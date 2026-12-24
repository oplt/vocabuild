"""Unit and API tests for the Vocabuild backend (no live network calls)."""

from __future__ import annotations

import copy
import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from groq import RateLimitError

import main
from models import DEFAULT_EXAMPLE_LABELS, Meaning, WordEntry
from services import dictionary, groq_service

client = TestClient(main.app)


def _entry_payload(**overrides: Any) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "part_of_speech": "Werkwoord",
        "cefr": "B2",
        "mood": "indicative",
        "transitivity": "onovergankelijk",
        "register": "neutraal",
        "definition": "Genoeg zijn voor een bepaald doel; niet meer nodig hebben.",
        "equivalents": ["to suffice", "to be sufficient", "to be enough"],
        "conjugation": ["volstaat", "volstond", "heeft volstaan"],
        "collocations": ["niet volstaan", "op zich volstaan", "volstaan om"],
        "synonyms": ["voldoende zijn", "genoeg zijn"],
    }
    entry.update(overrides)
    return entry


def _example_payload(
    count: int = 5,
    *,
    translation: str = "translation",
    labels: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "sense_summary": "to be enough; to suffice",
        "part_of_speech": "verb",
        "entry": _entry_payload(),
        "examples": [
            {
                "label": labels[index] if labels is not None else "",
                "dutch": f"Voorbeeldzin nummer {index + 1} met volstaan.",
                "translation": f"{translation} {index + 1}",
            }
            for index in range(count)
        ],
    }


def _labelled_payload(count: int = 5, **kwargs: Any) -> dict[str, Any]:
    labels = [DEFAULT_EXAMPLE_LABELS[i % len(DEFAULT_EXAMPLE_LABELS)] for i in range(count)]
    return _example_payload(count, labels=labels, **kwargs)


def _fake_completion(payload: dict[str, Any] | str) -> SimpleNamespace:
    content = payload if isinstance(payload, str) else json.dumps(payload)
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=content, role="assistant"))],
        usage=SimpleNamespace(prompt_tokens=321, completion_tokens=123, total_tokens=444),
    )


class FakeCompletions:
    def __init__(self, responses: list[Any]) -> None:
        self._responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(copy.deepcopy(kwargs))
        response = self._responses.pop(0)
        if isinstance(response, BaseException):
            raise response
        return response


class FakeGroqClient:
    def __init__(self, responses: list[Any]) -> None:
        self.completions = FakeCompletions(responses)
        self.chat = SimpleNamespace(completions=self.completions)


@pytest.fixture(autouse=True)
def _clean_state(monkeypatch: pytest.MonkeyPatch) -> None:
    main.clear_cache()
    monkeypatch.setenv("GROQ_API_KEY", "test-key")
    monkeypatch.delenv("GROQ_MODEL", raising=False)
    monkeypatch.delenv("GROQ_BASE_URL", raising=False)
    yield
    main.clear_cache()


def _request_body(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "word": "volstaan",
        "sentence": "Een korte uitleg volstaat.",
        "context": "Een korte uitleg volstaat. We hoeven geen lang verslag te schrijven.",
        "target_lang": "en",
    }
    body.update(overrides)
    return body


# --------------------------------------------------------------------------- #
# Health                                                                      #
# --------------------------------------------------------------------------- #


def test_health_reports_configuration(monkeypatch: pytest.MonkeyPatch) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "groq_configured": True,
        "model": "openai/gpt-oss-120b",
    }

    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["groq_configured"] is False


# --------------------------------------------------------------------------- #
# /lookup                                                                     #
# --------------------------------------------------------------------------- #


def test_lookup_success_and_cache_hit(monkeypatch: pytest.MonkeyPatch) -> None:
    dictionary_calls: list[str] = []
    groq_calls: list[tuple[str, str, str, str]] = []

    def fake_dictionary(word: str) -> list[Meaning]:
        dictionary_calls.append(word)
        return [
            Meaning(
                part_of_speech="verb",
                definition="to be enough, to suffice",
                source="wiktionary",
            )
        ]

    def fake_groq(
        word: str,
        sentence: str,
        target_lang: str,
        context: str = "",
    ) -> groq_service.GroqSenseResponse:
        groq_calls.append((word, sentence, target_lang, context))
        return groq_service.GroqSenseResponse.model_validate(_labelled_payload())

    monkeypatch.setattr(dictionary, "lookup_word", fake_dictionary)
    monkeypatch.setattr(groq_service, "generate_examples", fake_groq)

    first = client.post("/lookup", json=_request_body())
    assert first.status_code == 200
    payload = first.json()
    assert payload["word"] == "volstaan"
    assert payload["language"] == "nl"
    assert payload["meanings"] == [
        {
            "part_of_speech": "verb",
            "definition": "to be enough, to suffice",
            "source": "wiktionary",
        }
    ]
    assert len(payload["examples"]) == 5
    assert payload["examples"][0]["dutch"].startswith("Voorbeeldzin nummer 1")
    assert [example["label"] for example in payload["examples"]] == list(
        DEFAULT_EXAMPLE_LABELS
    )
    assert payload["sense_summary"] == "to be enough; to suffice"
    assert payload["entry"] == _entry_payload()

    # Identical lookup is served from the in-memory LRU without calling Groq
    # or the dictionary again.
    second = client.post("/lookup", json=_request_body())
    assert second.status_code == 200
    assert second.json() == payload
    assert len(dictionary_calls) == 1
    assert len(groq_calls) == 1
    assert groq_calls[0][3].startswith("Een korte uitleg volstaat. We hoeven")

    # A different target language is a separate cache entry.
    third = client.post("/lookup", json=_request_body(target_lang="nl"))
    assert third.status_code == 200
    assert len(groq_calls) == 2
    assert groq_calls[-1][2] == "nl"


def test_lookup_without_dictionary_still_returns_groq_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(dictionary, "lookup_word", lambda word: [])
    monkeypatch.setattr(
        groq_service,
        "generate_examples",
        lambda word, sentence, target_lang, context="": (
            groq_service.GroqSenseResponse.model_validate(
                _labelled_payload(translation="vereiste")
            )
        ),
    )

    response = client.post("/lookup", json=_request_body())
    assert response.status_code == 200
    payload = response.json()
    assert payload["meanings"] == []
    assert payload["sense_summary"] == "to be enough; to suffice"
    assert payload["entry"]["definition"].startswith("Genoeg zijn")
    assert len(payload["examples"]) == 5
    assert payload["examples"][0]["translation"] == "vereiste 1"


def test_dictionary_failure_does_not_block_groq(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken_dictionary(word: str) -> list[Meaning]:
        raise RuntimeError("Wiktionary exploded")

    monkeypatch.setattr(dictionary, "lookup_word", broken_dictionary)
    monkeypatch.setattr(
        groq_service,
        "generate_examples",
        lambda word, sentence, target_lang, context="": (
            groq_service.GroqSenseResponse.model_validate(_labelled_payload())
        ),
    )

    response = client.post("/lookup", json=_request_body())
    assert response.status_code == 200
    assert response.json()["meanings"] == []
    assert len(response.json()["examples"]) == 5


def test_lookup_missing_groq_key_returns_503(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.setattr(dictionary, "lookup_word", lambda word: [])

    response = client.post("/lookup", json=_request_body())
    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail["code"] == "groq_not_configured"
    assert "GROQ_API_KEY" in detail["message"]


def test_lookup_rate_limit_returns_429_with_retry_after(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions")
    rate_limit = RateLimitError(
        "Rate limit exceeded",
        response=httpx.Response(429, headers={"retry-after": "7"}, request=request),
        body=None,
    )
    fake_client = FakeGroqClient([rate_limit])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)
    monkeypatch.setattr(dictionary, "lookup_word", lambda word: [])

    response = client.post("/lookup", json=_request_body())
    assert response.status_code == 429
    assert response.headers.get("retry-after") == "7"
    detail = response.json()["detail"]
    assert detail["code"] == "rate_limited"
    assert "rate limit" in detail["message"].lower()
    assert len(fake_client.completions.calls) == 1


def test_lookup_validation_errors_return_422() -> None:
    response = client.post("/lookup", json=_request_body(target_lang="fr"))
    assert response.status_code == 422

    response = client.post("/lookup", json=_request_body(word="   ", sentence=""))
    assert response.status_code == 422

    response = client.post("/lookup", json=_request_body(word="123"))
    assert response.status_code == 422


def test_cors_allows_extension_origin() -> None:
    origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
    response = client.options(
        "/lookup",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert response.status_code == 200
    assert response.headers.get("access-control-allow-origin") in ("*", origin)


def test_word_entry_caps_collocations_and_cleans_terms() -> None:
    entry = WordEntry.model_validate(
        {
            "part_of_speech": " Werkwoord ",
            "cefr": "b2",
            "mood": "indicative",
            "transitivity": "onovergankelijk",
            "register": "neutraal",
            "definition": "Genoeg zijn.",
            "equivalents": ["to suffice", "to be sufficient", "to be enough", "enough", "extra"],
            "conjugation": ["volstaat", "volstond", "heeft volstaan"],
            "collocations": [
                "niet volstaan",
                "op zich volstaan",
                "volstaan om",
                "een vierde collocatie",
            ],
            "synonyms": ["voldoende zijn", "voldoende zijn", "genoeg zijn", "volstaan", "x", "y"],
        }
    )
    assert entry.cefr == "B2"
    assert entry.equivalents == ["to suffice", "to be sufficient", "to be enough", "enough"]
    assert entry.collocations == ["niet volstaan", "op zich volstaan", "volstaan om"]
    assert len(entry.collocations) == 3
    assert entry.synonyms == ["voldoende zijn", "genoeg zijn", "volstaan", "x"]


# --------------------------------------------------------------------------- #
# Groq service: prompt, validation, corrective retry                          #
# --------------------------------------------------------------------------- #


def test_groq_prompt_and_request_shape(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_client = FakeGroqClient([_fake_completion(_labelled_payload())])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    result = groq_service.generate_examples(
        "volstaan",
        "Een korte uitleg volstaat.",
        "en",
        context="Een korte uitleg volstaat. We hebben geen lang verslag nodig.",
    )
    assert len(result.examples) == 5
    assert result.entry is not None
    assert result.entry.collocations == [
        "niet volstaan",
        "op zich volstaan",
        "volstaan om",
    ]

    assert len(fake_client.completions.calls) == 1
    call = fake_client.completions.calls[0]
    assert call["model"] == "openai/gpt-oss-120b"
    response_format = call["response_format"]
    assert response_format["type"] == "json_schema"
    schema = response_format["json_schema"]["schema"]
    assert schema["json_schema"] if "json_schema" in schema else True
    props = schema["properties"]
    assert set(props) == {"sense_summary", "part_of_speech", "entry", "examples"}
    assert set(props["entry"]["properties"]) == {
        "part_of_speech",
        "cefr",
        "mood",
        "transitivity",
        "register",
        "definition",
        "equivalents",
        "conjugation",
        "collocations",
        "synonyms",
    }
    assert "label" in props["examples"]["items"]["properties"]
    assert call["extra_body"] == {"reasoning_effort": "low", "include_reasoning": False}

    assert call["messages"][0]["role"] == "system"
    assert call["messages"][1]["role"] == "user"
    user_payload = json.loads(call["messages"][1]["content"])
    assert user_payload == {
        "word": "volstaan",
        "sentence": "Een korte uitleg volstaat.",
        "context": "Een korte uitleg volstaat. We hebben geen lang verslag nodig.",
    }

    system_prompt = call["messages"][0]["content"]
    assert "You are a senior Dutch tutor" in system_prompt
    assert "3. Common collocation (B2)" in system_prompt
    assert "3. Translate each example sentence into en." not in system_prompt
    assert "a natural English translation that stays faithful to the Dutch" in system_prompt
    assert "LEXICAL PROFILE" in system_prompt
    assert "Prioritise collocations over isolated synonyms" in system_prompt
    assert "at most 3 frequent, natural word combinations" in system_prompt
    assert "Semantic clarity" in system_prompt
    assert "Advanced application" in system_prompt


def test_groq_dutch_prompt_asks_for_dutch_paraphrases(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_client = FakeGroqClient([_fake_completion(_labelled_payload())])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "nl")

    call = fake_client.completions.calls[0]
    system_prompt = call["messages"][0]["content"]
    assert "a simpler Dutch paraphrase of the sentence (not English)" in system_prompt
    assert "natural English translation" not in system_prompt
    assert 'when target_lang is "nl"' in system_prompt


def test_non_gpt_oss_model_uses_json_object_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GROQ_MODEL", "llama-3.1-8b-instant")
    fake_client = FakeGroqClient([_fake_completion(_labelled_payload())])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")

    call = fake_client.completions.calls[0]
    assert call["model"] == "llama-3.1-8b-instant"
    assert call["response_format"] == {"type": "json_object"}
    assert "extra_body" not in call


def test_groq_client_always_gets_an_explicit_base_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Regression: a blank GROQ_BASE_URL= line in backend/.env used to make the
    # Groq SDK build requests without a scheme (UnsupportedProtocol).
    monkeypatch.setenv("GROQ_BASE_URL", "")
    default_client = groq_service._build_client()
    assert str(default_client.base_url).rstrip("/") == "https://api.groq.com"

    monkeypatch.setenv("GROQ_BASE_URL", "http://127.0.0.1:9001")
    override_client = groq_service._build_client()
    assert str(override_client.base_url).rstrip("/") == "http://127.0.0.1:9001"


def test_groq_missing_model_returns_502(monkeypatch: pytest.MonkeyPatch) -> None:
    from groq import NotFoundError

    request = httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions")
    not_found = NotFoundError(
        "The model does not exist or you do not have access to it.",
        response=httpx.Response(404, request=request),
        body=None,
    )
    fake_client = FakeGroqClient([not_found])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    with pytest.raises(groq_service.GroqServiceError) as exc_info:
        groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")

    assert exc_info.value.code == "generation_failed"
    assert exc_info.value.status_code == 502
    assert "GROQ_MODEL" in exc_info.value.message


def test_groq_retries_once_with_corrective_prompt(monkeypatch: pytest.MonkeyPatch) -> None:
    too_few = _labelled_payload(count=3)
    fake_client = FakeGroqClient([_fake_completion(too_few), _fake_completion(_labelled_payload())])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    result = groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")
    assert len(result.examples) == 5

    assert len(fake_client.completions.calls) == 2
    second_messages = fake_client.completions.calls[1]["messages"]
    assert [message["role"] for message in second_messages] == [
        "system",
        "user",
        "assistant",
        "user",
    ]
    corrective = second_messages[-1]["content"]
    assert "could not be used" in corrective
    assert "expected 5 examples" in corrective
    assert "Return corrected JSON only" in corrective


def test_groq_missing_entry_triggers_corrective_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    missing_entry = _labelled_payload()
    del missing_entry["entry"]
    fake_client = FakeGroqClient(
        [_fake_completion(missing_entry), _fake_completion(_labelled_payload())]
    )
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    result = groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")
    assert result.entry is not None
    assert len(fake_client.completions.calls) == 2
    assert "entry with the contextual lexical profile" in (
        fake_client.completions.calls[1]["messages"][-1]["content"]
    )


def test_groq_fills_example_labels_when_omitted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = _example_payload()  # all labels empty
    fake_client = FakeGroqClient([_fake_completion(payload)])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    result = groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")
    assert [example.label for example in result.examples] == list(DEFAULT_EXAMPLE_LABELS)
    assert len(fake_client.completions.calls) == 1


def test_groq_accepts_json_inside_markdown_fences(monkeypatch: pytest.MonkeyPatch) -> None:
    fenced = "```json\n" + json.dumps(_labelled_payload()) + "\n```"
    fake_client = FakeGroqClient([_fake_completion(fenced)])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    result = groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")
    assert len(result.examples) == 5


def test_groq_trims_more_than_five_examples(monkeypatch: pytest.MonkeyPatch) -> None:
    extra = _labelled_payload(count=6)
    # Six examples violate the exact-five rule and get one corrective retry.
    fake_client = FakeGroqClient(
        [_fake_completion(extra), _fake_completion(_labelled_payload())]
    )
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    result = groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")
    assert len(result.examples) == 5
    assert len(fake_client.completions.calls) == 2


def test_groq_rejects_original_sentence_and_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    original = "Een korte uitleg volstaat."
    payload = _labelled_payload()
    payload["examples"][2]["dutch"] = original
    fake_client = FakeGroqClient(
        [_fake_completion(payload), _fake_completion(_labelled_payload())]
    )
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    result = groq_service.generate_examples("volstaan", original, "en")
    assert len(result.examples) == 5
    assert len(fake_client.completions.calls) == 2
    assert "repeats the user's original sentence" in (
        fake_client.completions.calls[1]["messages"][-1]["content"]
    )


def test_groq_fails_cleanly_after_second_invalid_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_client = FakeGroqClient(
        [
            _fake_completion("not json at all"),
            _fake_completion(_labelled_payload(count=4)),
        ]
    )
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    with pytest.raises(groq_service.GroqServiceError) as exc_info:
        groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")

    assert exc_info.value.code == "generation_failed"
    assert exc_info.value.status_code == 502
    assert len(fake_client.completions.calls) == 2


def test_groq_duplicate_examples_are_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = _labelled_payload()
    payload["examples"][4]["dutch"] = payload["examples"][0]["dutch"]
    fake_client = FakeGroqClient([_fake_completion(payload), _fake_completion(payload)])
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)

    with pytest.raises(groq_service.GroqServiceError):
        groq_service.generate_examples("volstaan", "Een korte uitleg volstaat.", "en")


# --------------------------------------------------------------------------- #
# Dictionary parsing                                                          #
# --------------------------------------------------------------------------- #


def test_wiktionary_payload_parsing_strips_html_and_style_blocks() -> None:
    payload = {
        "nl": [
            {
                "partOfSpeech": "Adjective",
                "definitions": [
                    {
                        "definition": (
                            '<span class="usage-label-sense"></span> Having a '
                            '<a href="/wiki/cosy">cosy</a> &amp; pleasant atmosphere.'
                            "<style>.mw-parser-output{display:none}</style>"
                        )
                    },
                    {"definition": "<span></span>"},
                ],
            }
        ]
    }
    entries = dictionary._parse_wiktionary_payload(payload)
    assert len(entries) == 1
    assert entries[0].part_of_speech == "adjective"
    assert entries[0].definitions == ["Having a cosy & pleasant atmosphere."]


def test_form_of_definitions_resolve_to_lemma(monkeypatch: pytest.MonkeyPatch) -> None:
    pages = {
        "gezellige": [
            dictionary._WiktionaryEntry(
                part_of_speech="adjective",
                definitions=[
                    "inflection of gezellig: masculine/feminine singular attributive definite neuter singular attributive plural attributive",
                    "masculine/feminine singular attributive",
                ],
            )
        ],
        "gezellig": [
            dictionary._WiktionaryEntry(
                part_of_speech="adjective",
                definitions=["having an inviting and friendly ambiance; cosy, pleasant"],
            )
        ],
    }

    monkeypatch.setattr(
        dictionary, "_fetch_wiktionary_entries", lambda word: pages.get(word, [])
    )
    meanings = dictionary.lookup_word("gezellige")
    assert len(meanings) == 1
    assert meanings[0].definition == (
        "gezellig: having an inviting and friendly ambiance; cosy, pleasant"
    )
    assert meanings[0].source == "wiktionary"


def test_capitalized_word_falls_back_to_lowercase_page(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = {
        "gezellig": [
            dictionary._WiktionaryEntry(
                part_of_speech="adjective", definitions=["cosy, convivial"]
            )
        ]
    }
    monkeypatch.setattr(
        dictionary, "_fetch_wiktionary_entries", lambda word: pages.get(word, [])
    )
    meanings = dictionary.lookup_word("Gezellig")
    assert [meaning.definition for meaning in meanings] == ["cosy, convivial"]


def test_wiktionary_miss_returns_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(dictionary, "_fetch_wiktionary_entries", lambda word: [])
    assert dictionary.lookup_word("volstrektonbekendwoord") == []
