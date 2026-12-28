"""Provider-independent lookup prompt, validation and retry tests."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from models import LookupSenseResponse
from providers import ProviderCapabilities, ProviderConfig, ProviderError
from providers.openai_compatible import Completion
from pydantic import ValidationError
from services import lookup_service


def payload(source_language: str = "de", count: int = 5) -> dict:
    return {
        "source_language": source_language,
        "lexical": {
            "lemma": "Gift",
            "unit": "Gift",
            "unit_kind": "word",
            "part_of_speech": "noun",
            "definition": "Poison.",
            "equivalents": ["poison"],
            "candidate_id": None,
        },
        "sense_note": "",
        "entry": {"cefr": "A2"},
        "examples": [
            {
                "sentence": f"Das Gift ist gefährlich {i}.",
                "translation": f"The poison is dangerous {i}.",
            }
            for i in range(count)
        ],
    }


def install_adapter(monkeypatch, responses):
    calls = []
    config = ProviderConfig(
        "local",
        "http://127.0.0.1:11434/v1",
        "local-model",
        "",
        ProviderCapabilities("none", False, False, "max_tokens"),
    )

    class FakeAdapter:
        def complete(self, _config, **kwargs):
            calls.append(kwargs)
            return responses.pop(0)

    monkeypatch.setattr(
        lookup_service, "configured_provider", lambda: (config, FakeAdapter())
    )
    return calls


def test_shared_prompt_and_schema():
    assert "target_language" in lookup_service.SYSTEM_PROMPT_TEMPLATE
    assert "fortuinlijke" in lookup_service.SYSTEM_PROMPT_TEMPLATE
    assert "different tenses" in lookup_service.SYSTEM_PROMPT_TEMPLATE
    assert "verb_forms" in lookup_service.SYSTEM_PROMPT_TEMPLATE
    assert "lexical" in lookup_service.LOOKUP_SCHEMA["required"]
    assert "source_language" in lookup_service.LOOKUP_SCHEMA["required"]
    entry_properties = lookup_service.LOOKUP_SCHEMA["properties"]["entry"]["properties"]
    assert "verb_forms" in entry_properties
    example_properties = lookup_service.LOOKUP_SCHEMA["properties"]["examples"][
        "items"
    ]["properties"]
    assert "tense" in example_properties


def test_lookup_schema_is_strict_compatible():
    entry = lookup_service.LOOKUP_SCHEMA["properties"]["entry"]
    example = lookup_service.LOOKUP_SCHEMA["properties"]["examples"]["items"]
    assert "verb_forms" in entry["required"]
    assert "null" in entry["properties"]["verb_forms"]["type"]
    assert "tense" in example["required"]
    assert "null" in example["properties"]["tense"]["type"]


def test_nullable_strict_fields_are_normalized():
    value = payload()
    value["entry"]["verb_forms"] = None
    for example in value["examples"]:
        example["tense"] = None

    parsed = LookupSenseResponse.model_validate(value)

    assert parsed.entry.verb_forms == []
    assert [example.tense for example in parsed.examples] == [""] * 5


def test_verb_forms_and_tense_labels_are_validated():
    value = payload()
    value["lexical"]["part_of_speech"] = "verb"
    value["entry"]["verb_forms"] = [{"label": "present", "form": "ga"}]
    tenses = ["present", "past", "present perfect", "past perfect", "future"]
    for example, tense in zip(value["examples"], tenses):
        example["tense"] = tense

    parsed = LookupSenseResponse.model_validate(value)

    assert parsed.entry.model_dump().get("verb_forms") == [
        {"label": "present", "form": "ga"}
    ]
    assert [getattr(example, "tense", "") for example in parsed.examples] == tenses


@pytest.mark.parametrize("language", ["EN", "eng", "", "e1", "en-US", "zz"])
def test_invalid_source_language_rejected(language):
    with pytest.raises(ValidationError):
        LookupSenseResponse.model_validate(payload(language))


def test_lookup_retry_excludes_rejected_output(monkeypatch):
    rejected = "untrusted-marker"
    calls = install_adapter(monkeypatch, [
        Completion(json.dumps(payload(rejected)), "stop", None),
        Completion(json.dumps(payload()), "stop", None),
    ])
    result = lookup_service.generate_examples("Gift", "Das Gift ist gefährlich.", "en")
    assert result.source_language == "de"
    assert len(calls) == 2
    messages = calls[1]["messages"]
    assert messages[-1]["content"] == lookup_service.LOOKUP_RETRY_PROMPT
    assert all(rejected not in message["content"] for message in messages)


def test_retry_delay_honors_numeric_retry_after():
    assert lookup_service._retry_delay("5") == 5.0


def test_generation_uses_selected_provider_and_validates_examples(monkeypatch):
    calls = install_adapter(
        monkeypatch, [Completion(json.dumps(payload()), "stop", None)]
    )
    result = lookup_service.generate_examples("Gift", "Das Gift ist gefährlich.", "en")
    assert result.source_language == "de"
    assert len(result.examples) == 5
    assert (
        json.loads(calls[0]["messages"][1]["content"])["target_language"] == "English"
    )
    assert calls[0]["schema"] == lookup_service.LOOKUP_SCHEMA


def test_two_example_mode_and_duplicate_rejection(monkeypatch):
    valid = payload(count=2)
    duplicate = payload(count=2)
    duplicate["examples"][1] = duplicate["examples"][0]
    calls = install_adapter(
        monkeypatch,
        [
            Completion(json.dumps(duplicate), "stop", None),
            Completion(json.dumps(valid), "stop", None),
        ],
    )
    result = lookup_service.generate_examples(
        "Gift", "Das Gift ist gefährlich.", "en", example_count=2
    )
    assert len(result.examples) == 2
    assert len(calls) == 2


def test_retry_stops_at_shared_deadline(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(
        lookup_service, "time", SimpleNamespace(monotonic=lambda: clock[0])
    )
    config = ProviderConfig(
        "local",
        "http://127.0.0.1:11434/v1",
        "local-model",
        "",
        ProviderCapabilities("none", False, False, "max_tokens"),
    )
    calls = [0]

    class SlowAdapter:
        def complete(self, *_args, **_kwargs):
            calls[0] += 1
            clock[0] = 8.5
            return Completion("{}", "length", None)

    monkeypatch.setattr(
        lookup_service, "configured_provider", lambda: (config, SlowAdapter())
    )
    with pytest.raises(ProviderError) as caught:
        lookup_service.generate_examples(
            "Gift", "Das Gift ist gefährlich.", "en", request_deadline=9.0
        )
    assert caught.value.code == "timeout"
    assert calls == [1]


def test_generation_retries_provider_http_400(monkeypatch):
    calls = []
    sleeps = []
    config = ProviderConfig(
        "local",
        "http://127.0.0.1:11434/v1",
        "local-model",
        "",
        ProviderCapabilities("none", False, False, "max_tokens"),
    )

    class FakeAdapter:
        def complete(self, _config, **kwargs):
            calls.append(kwargs)
            if len(calls) == 1:
                raise ProviderError("generation_failed", "bad request", 400, "0")
            return Completion(json.dumps(payload()), "stop", None)

    monkeypatch.setattr(
        lookup_service, "configured_provider", lambda: (config, FakeAdapter())
    )
    monkeypatch.setattr(lookup_service.time, "sleep", sleeps.append)

    result = lookup_service.generate_examples(
        "Gift", "Das Gift ist gefährlich.", "en"
    )

    assert len(result.examples) == 5
    assert len(calls) == 2
    assert sleeps == [0.0]


def _read_log_events(tmp_path):
    path = tmp_path / "logs.txt"
    if not path.exists():
        pytest.fail("Expected backend AI events in logs.txt")
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def test_generation_writes_safe_success_event(monkeypatch, tmp_path):
    install_adapter(monkeypatch, [Completion(json.dumps(payload()), "stop", None)])

    result = lookup_service.generate_examples("Gift", "Das Gift ist gefährlich.", "en")

    assert len(result.examples) == 5
    events = _read_log_events(tmp_path)
    event = next(
        event for event in events if event["event"] == "ai_generation_succeeded"
    )
    assert event["provider"] == "local"
    assert event["target_language"] == "en"
    assert event["example_count"] == 5
    assert event["attempt"] == 1
    raw = (tmp_path / "logs.txt").read_text(encoding="utf-8")
    assert "Gift" not in raw
    assert "Das Gift" not in raw
    assert "127.0.0.1" not in raw


def test_generation_logs_provider_error_without_raw_message(monkeypatch, tmp_path):
    config = ProviderConfig(
        "local",
        "http://127.0.0.1:11434/v1",
        "local-model",
        "",
        ProviderCapabilities("none", False, False, "max_tokens"),
    )

    class FailingAdapter:
        def complete(self, *_args, **_kwargs):
            raise ProviderError("generation_failed", "raw provider secret", 502)

    monkeypatch.setattr(
        lookup_service, "configured_provider", lambda: (config, FailingAdapter())
    )

    with pytest.raises(ProviderError):
        lookup_service.generate_examples("Gift", "Das Gift ist gefährlich.", "en")

    events = _read_log_events(tmp_path)
    attempt = next(
        event for event in events if event["event"] == "ai_provider_attempt_failed"
    )
    failure = next(
        event for event in events if event["event"] == "ai_generation_failed"
    )
    assert attempt["error_code"] == "generation_failed"
    assert attempt["provider"] == "local"
    assert attempt["correlation_id"] == failure["correlation_id"]
    assert failure["error_code"] == "generation_failed"
    raw = (tmp_path / "logs.txt").read_text(encoding="utf-8")
    assert "raw provider secret" not in raw
    assert "Gift" not in raw
    assert "127.0.0.1" not in raw
