"""Endpoint tests for ``main.app`` with the network services mocked.

Run from the ``backend`` directory:

    python -m pytest -q

Groq is monkeypatched. Wiktionary is replaced at the HTTP layer, so the real
parser and the source-language filter are exercised.
"""

from __future__ import annotations

import json
from concurrent.futures import Future
from types import SimpleNamespace
from urllib.parse import unquote

import pytest
from fastapi.testclient import TestClient

import main
from models import DEFAULT_EXAMPLE_LABELS, Example, GroqSenseResponse, Meaning, WordEntry
from services import dictionary, groq_service
from services.groq_service import GroqServiceError


class FakeResponse:
    def __init__(self, status_code: int, payload: object) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self) -> object:
        return self._payload


class FakeWiktionary:
    """Stands in for the shared httpx client used by ``services.dictionary``."""

    def __init__(
        self, pages: dict[str, dict[str, list[dict[str, object]]]], status_code: int = 200
    ) -> None:
        self.pages = pages
        self.status_code = status_code
        self.requested: list[str] = []

    def get(self, url: str, headers: dict[str, str] | None = None) -> FakeResponse:
        title = unquote(url.rsplit("/", 1)[-1])
        self.requested.append(title)
        if self.status_code != 200:
            return FakeResponse(self.status_code, None)
        if title not in self.pages:
            return FakeResponse(404, None)
        return FakeResponse(200, self.pages[title])


def section(*definitions: tuple[str, str]) -> list[dict[str, object]]:
    """Build Wiktionary entries from (part of speech, definition) pairs."""
    grouped: dict[str, list[dict[str, str]]] = {}
    for part_of_speech, definition in definitions:
        grouped.setdefault(part_of_speech, []).append({"definition": definition})
    return [
        {"partOfSpeech": pos, "definitions": items} for pos, items in grouped.items()
    ]


@pytest.fixture()
def wiktionary(monkeypatch: pytest.MonkeyPatch) -> FakeWiktionary:
    fake = FakeWiktionary({})
    monkeypatch.setattr(dictionary, "_http", fake)
    dictionary._fetch_wiktionary_sections.cache_clear()
    return fake


@pytest.fixture()
def client(wiktionary: FakeWiktionary) -> TestClient:
    """Fresh client with empty lookup and Wiktionary caches for every test."""
    main.clear_cache()
    with TestClient(main.app) as test_client:
        yield test_client
    main.clear_cache()
    dictionary._fetch_wiktionary_sections.cache_clear()


def _generated(
    source_language: str = "nl",
    labels: tuple[str, ...] = DEFAULT_EXAMPLE_LABELS,
    lemma: str | None = None,
) -> GroqSenseResponse:
    return GroqSenseResponse(
        source_language=source_language,
        lemma=lemma,
        sense_summary="Convivial, pleasant atmosphere.",
        part_of_speech="adjective",
        entry=WordEntry(
            part_of_speech="Bijvoeglijk naamwoord",
            cefr="B1",
            definition="Pleasant and sociable.",
            equivalents=["cosy", "sociable"],
        ),
        examples=[
            Example(
                sentence=f"Sentence number {index}.",
                translation=f"Translation number {index}.",
                label=labels[index],
            )
            for index in range(5)
        ],
    )


def mock_groq(monkeypatch: pytest.MonkeyPatch, generated: GroqSenseResponse) -> list[str]:
    """Mock Groq and return the list of words it was asked about."""
    words: list[str] = []

    def fake_generate(word, sentence, target_lang, context=""):
        words.append(word)
        return generated

    monkeypatch.setattr(groq_service, "generate_examples", fake_generate)
    return words


def _lookup_payload(word: str = "gezellig") -> dict[str, str]:
    return {
        "word": word,
        "sentence": "Het was een gezellige avond met vrienden.",
        "target_lang": "en",
    }


def test_health_reports_configuration(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(groq_service, "is_configured", lambda: True)
    monkeypatch.setattr(groq_service, "get_model_name", lambda: "test-model")

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "groq_configured": True,
        "model": "test-model",
    }


def test_lookup_returns_generated_examples_and_meanings(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    mock_groq(monkeypatch, _generated("nl"))
    wiktionary.pages["gezellig"] = {
        "nl": section(
            ("noun", "A social gathering."),
            ("adjective", "Pleasant and sociable."),
        ),
        "en": section(("adjective", "An unrelated English sense.")),
    }

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 200
    body = response.json()
    assert body["word"] == "gezellig"
    assert body["language"] == "nl"
    assert body["sense_summary"] == "Convivial, pleasant atmosphere."
    assert body["entry"]["cefr"] == "B1"
    assert [example["label"] for example in body["examples"]] == list(DEFAULT_EXAMPLE_LABELS)
    # Only Dutch definitions, and the part of speech used in the sentence first.
    assert [meaning["definition"] for meaning in body["meanings"]] == [
        "Pleasant and sociable.",
        "A social gathering.",
    ]
    assert {meaning["part_of_speech"] for meaning in body["meanings"]} <= {
        "adjective",
        "noun",
    }


def test_lookup_fills_missing_example_labels(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    mock_groq(monkeypatch, _generated("nl", labels=("",) * 5))

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 200
    assert [example["label"] for example in response.json()["examples"]] == list(
        DEFAULT_EXAMPLE_LABELS
    )


def test_lookup_passes_request_fields_to_groq(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    captured: dict[str, object] = {}

    def fake_generate(word, sentence, target_lang, context=""):
        captured.update(
            word=word, sentence=sentence, target_lang=target_lang, context=context
        )
        return _generated()

    monkeypatch.setattr(groq_service, "generate_examples", fake_generate)

    payload = _lookup_payload()
    payload["context"] = "Extra context."
    response = client.post("/lookup", json=payload)

    assert response.status_code == 200
    assert captured == {
        "word": "gezellig",
        "sentence": payload["sentence"],
        "target_lang": "en",
        "context": "Extra context.",
    }


def test_lookup_rejects_invalid_body(client: TestClient):
    assert client.post("/lookup", json={"word": "", "sentence": "x"}).status_code == 422
    assert client.post("/lookup", json={"word": "123", "sentence": "123"}).status_code == 422
    assert (
        client.post(
            "/lookup", json={"word": "hello", "sentence": "hello", "target_lang": "xx"}
        ).status_code
        == 422
    )


def test_lookup_turns_groq_failure_into_http_error(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    def fail(*args, **kwargs):
        raise GroqServiceError(
            message="Too many requests.",
            code="rate_limited",
            status_code=429,
            headers={"Retry-After": "5"},
        )

    monkeypatch.setattr(groq_service, "generate_examples", fail)

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 429
    assert response.json()["detail"] == {
        "code": "rate_limited",
        "message": "Too many requests.",
    }
    assert response.headers["Retry-After"] == "5"


def test_lookup_still_answers_when_dictionary_fails(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    mock_groq(monkeypatch, _generated("nl"))
    wiktionary.status_code = 503

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 200
    assert response.json()["meanings"] == []
    assert len(response.json()["examples"]) == 5


def test_lookup_caches_complete_results(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    words = mock_groq(monkeypatch, _generated("nl"))
    wiktionary.pages["gezellig"] = {"nl": section(("adjective", "Pleasant and sociable."))}

    first = client.post("/lookup", json=_lookup_payload())
    second = client.post("/lookup", json=_lookup_payload())

    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert words == ["gezellig"]
    assert wiktionary.requested == ["gezellig"]


def test_lookup_does_not_cache_when_dictionary_is_down(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    words = mock_groq(monkeypatch, _generated("nl"))
    wiktionary.status_code = 503

    assert client.post("/lookup", json=_lookup_payload()).status_code == 200
    assert client.post("/lookup", json=_lookup_payload()).status_code == 200
    # An incomplete result must be looked up again.
    assert len(words) == 2


@pytest.mark.parametrize(
    ("language", "expected_definitions"),
    [
        ("en", ["A present given to someone."]),
        ("de", ["Poison."]),
        ("nl", ["Poison."]),
    ],
)
def test_lookup_uses_only_the_detected_language_section(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
    language: str,
    expected_definitions: list[str],
):
    mock_groq(monkeypatch, _generated(language))
    # "gift" is a homograph: a present in English, poison in German and Dutch.
    wiktionary.pages["gift"] = {
        "en": section(("noun", "A present given to someone.")),
        "de": section(("noun", "Poison.")),
        "nl": section(("noun", "Poison.")),
    }

    response = client.post("/lookup", json=_lookup_payload("gift"))

    assert response.status_code == 200
    body = response.json()
    assert body["language"] == language
    assert [meaning["definition"] for meaning in body["meanings"]] == expected_definitions


def test_lookup_returns_no_meanings_when_the_language_section_is_missing(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    mock_groq(monkeypatch, _generated("de"))
    wiktionary.pages["gift"] = {"en": section(("noun", "A present given to someone."))}

    response = client.post("/lookup", json=_lookup_payload("gift"))

    assert response.status_code == 200
    assert response.json()["language"] == "de"
    assert response.json()["meanings"] == []


def test_lookup_returns_no_meanings_for_an_unsupported_source_language(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    mock_groq(monkeypatch, _generated("ja"))
    wiktionary.pages["gift"] = {"en": section(("noun", "A present given to someone."))}

    response = client.post("/lookup", json=_lookup_payload("gift"))

    assert response.status_code == 200
    assert response.json()["language"] == "ja"
    # No unrelated definition from another language is returned.
    assert response.json()["meanings"] == []


def test_lookup_submits_language_specific_dictionary_to_pool(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    mock_groq(monkeypatch, _generated("de"))
    pool_calls: list[tuple[object, tuple[object, ...]]] = []
    lookup_calls: list[tuple[str, str, bool]] = []
    in_pool = False

    def fake_prefetch(word: str) -> None:
        return None

    def fake_lookup(word: str, language: str) -> list[Meaning]:
        lookup_calls.append((word, language, in_pool))
        return [
            Meaning(
                part_of_speech="noun",
                definition="Poison.",
                source="wiktionary",
            )
        ]

    class InlinePool:
        def submit(self, fn, *args):
            nonlocal in_pool
            pool_calls.append((fn, args))
            previous = in_pool
            in_pool = True
            try:
                result = fn(*args)
            except Exception as error:
                future: Future = Future()
                future.set_exception(error)
                return future
            finally:
                in_pool = previous
            future = Future()
            future.set_result(result)
            return future

    monkeypatch.setattr(main, "_dictionary_pool", InlinePool())
    monkeypatch.setattr(dictionary, "prefetch", fake_prefetch)
    monkeypatch.setattr(dictionary, "lookup_word", fake_lookup)

    response = client.post("/lookup", json=_lookup_payload("gift"))

    assert response.status_code == 200
    assert lookup_calls == [("gift", "de", True)]
    assert [call[0] for call in pool_calls] == [fake_prefetch, fake_lookup]


def test_lookup_preserves_lemma_through_validation(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    generated = _generated("nl", lemma="gezellig")
    content = json.dumps(generated.model_dump(mode="json"))
    requests: list[dict[str, object]] = []

    def create(**kwargs):
        requests.append(kwargs)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(content=content),
                )
            ],
            usage=None,
        )

    fake_client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=create))
    )
    monkeypatch.setattr(groq_service, "_build_client", lambda: fake_client)
    monkeypatch.setattr(
        groq_service, "get_model_name", lambda: "openai/gpt-oss-120b"
    )
    wiktionary.pages["gezellig"] = {
        "nl": section(("adjective", "Pleasant and sociable."))
    }

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 200
    assert response.json()["lemma"] == "gezellig"
    schema = requests[0]["response_format"]["json_schema"]["schema"]
    assert schema["properties"]["lemma"] == {"type": "string"}
