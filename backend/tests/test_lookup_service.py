"""Provider-independent lookup prompt, validation and retry tests."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from models import LookupSenseResponse
from providers import ProviderCapabilities, ProviderConfig, ProviderError
from providers.openai_compatible import Completion
from services import lookup_service


def payload(source_language: str = "de", count: int = 5) -> dict:
    return {
        "source_language": source_language,
        "lexical": {"lemma": "Gift", "unit": "Gift", "unit_kind": "word",
                    "part_of_speech": "noun", "definition": "Poison.",
                    "equivalents": ["poison"], "candidate_id": None},
        "sense_note": "", "entry": {"cefr": "A2"},
        "examples": [{"sentence": f"Das Gift ist gefährlich {i}.",
                      "translation": f"The poison is dangerous {i}."} for i in range(count)],
    }


def install_adapter(monkeypatch, responses):
    calls = []
    config = ProviderConfig("local", "http://127.0.0.1:11434/v1", "local-model", "",
                            ProviderCapabilities("none", False, False, "max_tokens"))

    class FakeAdapter:
        def complete(self, _config, **kwargs):
            calls.append(kwargs)
            return responses.pop(0)

    monkeypatch.setattr(lookup_service, "configured_provider", lambda: (config, FakeAdapter()))
    return calls


def test_shared_prompt_and_schema():
    assert "target_language" in lookup_service.SYSTEM_PROMPT_TEMPLATE
    assert "fortuinlijke" in lookup_service.SYSTEM_PROMPT_TEMPLATE
    assert "lexical" in lookup_service.LOOKUP_SCHEMA["required"]
    assert "source_language" in lookup_service.LOOKUP_SCHEMA["required"]


@pytest.mark.parametrize("language", ["EN", "eng", "", "e1", "en-US", "zz"])
def test_invalid_source_language_rejected(language):
    with pytest.raises(ValidationError):
        LookupSenseResponse.model_validate(payload(language))


def test_corrective_prompt_is_bounded():
    prompt = lookup_service._build_corrective_prompt("x" * 10_000)
    assert len(prompt) < 500
    assert "source_language" in prompt


def test_generation_uses_selected_provider_and_validates_examples(monkeypatch):
    calls = install_adapter(monkeypatch, [Completion(json.dumps(payload()), "stop", None)])
    result = lookup_service.generate_examples("Gift", "Das Gift ist gefährlich.", "en")
    assert result.source_language == "de"
    assert len(result.examples) == 5
    assert json.loads(calls[0]["messages"][1]["content"])["target_language"] == "English"
    assert calls[0]["schema"] == lookup_service.LOOKUP_SCHEMA


def test_two_example_mode_and_duplicate_rejection(monkeypatch):
    valid = payload(count=2)
    duplicate = payload(count=2)
    duplicate["examples"][1] = duplicate["examples"][0]
    calls = install_adapter(monkeypatch, [Completion(json.dumps(duplicate), "stop", None),
                                        Completion(json.dumps(valid), "stop", None)])
    result = lookup_service.generate_examples("Gift", "Das Gift ist gefährlich.", "en", example_count=2)
    assert len(result.examples) == 2
    assert len(calls) == 2


def test_retry_stops_at_shared_deadline(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(lookup_service, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    config = ProviderConfig("local", "http://127.0.0.1:11434/v1", "local-model", "",
                            ProviderCapabilities("none", False, False, "max_tokens"))
    calls = [0]
    class SlowAdapter:
        def complete(self, *_args, **_kwargs):
            calls[0] += 1
            clock[0] = 8.5
            return Completion("{}", "length", None)
    monkeypatch.setattr(lookup_service, "configured_provider", lambda: (config, SlowAdapter()))
    with pytest.raises(ProviderError) as caught:
        lookup_service.generate_examples("Gift", "Das Gift ist gefährlich.", "en", request_deadline=9.0)
    assert caught.value.code == "timeout"
    assert calls == [1]
