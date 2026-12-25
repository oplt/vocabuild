"""Tests for the Groq schema, prompt and parsing contract."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from models import DEFAULT_EXAMPLE_LABELS, GroqSenseResponse
from services import groq_service


def _payload(source_language: str = "de") -> dict[str, object]:
    return {
        "source_language": source_language,
        "sense_summary": "Poison.",
        "part_of_speech": "noun",
        "entry": {
            "part_of_speech": "Substantiv",
            "cefr": "A2",
            "mood": "",
            "transitivity": "",
            "register": "neutral",
            "definition": "Poison.",
            "equivalents": ["poison"],
            "conjugation": [],
            "collocations": ["ein Gift nehmen"],
            "synonyms": ["Toxin"],
        },
        "examples": [
            {
                "label": DEFAULT_EXAMPLE_LABELS[index],
                "sentence": f"Das ist ein Gift Nummer {index}.",
                "translation": f"This is poison number {index}.",
            }
            for index in range(5)
        ],
    }


def test_source_language_must_be_a_lowercase_two_letter_code():
    assert GroqSenseResponse.model_validate(_payload("en")).source_language == "en"

    for invalid in ("EN", "eng", "", "e1", "en-US"):
        with pytest.raises(ValidationError):
            GroqSenseResponse.model_validate(_payload(invalid))


def test_source_language_is_required():
    payload = _payload()
    del payload["source_language"]

    with pytest.raises(ValidationError):
        GroqSenseResponse.model_validate(payload)


def test_prompt_and_schema_ask_for_the_source_language():
    prompt = groq_service._build_system_prompt("en")

    assert (
        '"source_language": detected source language as a lowercase ISO 639-1 '
        "two-letter code." in prompt
    )
    assert prompt.count('"source_language"') >= 2  # instruction and JSON example

    schema = groq_service._request_options("openai/gpt-oss-120b")["response_format"][
        "json_schema"
    ]["schema"]
    assert "source_language" in schema["properties"]
    assert "source_language" in schema["required"]


def test_prompt_and_schema_ask_for_canonical_lemma():
    prompt = groq_service._build_system_prompt("en")

    assert "canonical lemma or complete lexical unit" in prompt
    assert "use the selected word if no different lemma exists" in prompt
    assert prompt.count('"lemma"') >= 2

    schema = groq_service._request_options("openai/gpt-oss-120b")["response_format"][
        "json_schema"
    ]["schema"]
    assert schema["properties"]["lemma"] == {"type": "string"}
    assert "lemma" in schema["required"]


def test_corrective_prompt_keeps_the_source_language_instruction():
    prompt = groq_service._build_corrective_prompt("examples: too short")

    assert "source_language" in prompt
    assert "lowercase ISO 639-1 two-letter code" in prompt


def test_generate_examples_preserves_the_detected_source_language(monkeypatch):
    seen: list[dict[str, object]] = []

    def create(**kwargs):
        seen.append(kwargs)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(content=json.dumps(_payload("de")))
                )
            ],
            usage=None,
        )

    fake_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    generated = groq_service.generate_examples(
        "Gift", "Das Gift ist gefährlich.", "en", context=""
    )

    assert generated.source_language == "de"
    assert generated.sense_summary == "Poison."
    # The word is passed as quoted user data, not as an instruction.
    user_message = seen[0]["messages"][1]["content"]
    assert json.loads(user_message) == {"word": "Gift", "sentence": "Das Gift ist gefährlich."}
