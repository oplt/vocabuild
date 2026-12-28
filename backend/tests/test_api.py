"""Endpoint tests for ``main.app`` with the network services mocked.

Run from the ``backend`` directory:

    python -m pytest -q

Groq is monkeypatched. Wiktionary is replaced at the HTTP layer, so the real
parser and the source-language filter are exercised.
"""

from __future__ import annotations

import json
from concurrent.futures import Future
from urllib.parse import unquote

import main
import pytest
from fastapi.testclient import TestClient
from models import (
    DEFAULT_EXAMPLE_LABELS,
    Example,
    GeneratedEntry,
    LexicalSense,
    LookupSenseResponse,
    Meaning,
    VerbForm,
)
from providers import ProviderError
from services import dictionary, lookup_service


class FakeResponse:
    def __init__(self, status_code: int, payload: object) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self) -> object:
        return self._payload


class FakeWiktionary:
    """Stands in for the shared httpx client used by ``services.dictionary``."""

    def __init__(
        self,
        pages: dict[str, dict[str, list[dict[str, object]]]],
        status_code: int = 200,
    ) -> None:
        self.pages = pages
        self.status_code = status_code
        self.requested: list[str] = []

    def get(
        self,
        url: str,
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> FakeResponse:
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
def client(wiktionary: FakeWiktionary, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """Fresh client with empty lookup and Wiktionary caches for every test."""
    main.clear_cache()
    monkeypatch.setenv("GROQ_API_KEY", "test-key")
    with TestClient(main.app) as test_client:
        yield test_client
    main.clear_cache()
    dictionary._fetch_wiktionary_sections.cache_clear()


def _generated(
    source_language: str = "nl",
    labels: tuple[str, ...] = DEFAULT_EXAMPLE_LABELS,
    lemma: str | None = None,
) -> LookupSenseResponse:
    return LookupSenseResponse(
        source_language=source_language,
        lexical=LexicalSense(
            lemma=lemma or "gezellig",
            unit="gezellig",
            unit_kind="word",
            part_of_speech="adjective",
            definition="Pleasant and sociable.",
            equivalents=["cosy", "sociable"],
            candidate_id=None,
        ),
        sense_note="Convivial, pleasant atmosphere.",
        entry=GeneratedEntry(cefr="B1"),
        examples=[
            Example(
                sentence=f"Sentence number {index}.",
                translation=f"Translation number {index}.",
                label=labels[index],
            )
            for index in range(5)
        ],
    )


def mock_groq(
    monkeypatch: pytest.MonkeyPatch, generated: LookupSenseResponse
) -> list[str]:
    """Mock Groq and return the list of words it was asked about."""
    words: list[str] = []

    def fake_generate(
        word, sentence, target_lang, context="", example_count=5, request_deadline=None
    ):
        words.append(word)
        return generated

    monkeypatch.setattr(lookup_service, "generate_examples", fake_generate)
    return words


def _lookup_payload(word: str = "gezellig") -> dict[str, str]:
    return {
        "word": word,
        "sentence": "Het was een gezellige avond met vrienden.",
        "target_lang": "en",
    }


def test_health_reports_configuration(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(lookup_service, "is_configured", lambda: True)
    monkeypatch.setattr(lookup_service, "get_model_name", lambda: "test-model")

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
    assert body["sense_summary"] == "Pleasant and sociable."
    assert body["senseNote"] == "Convivial, pleasant atmosphere."
    assert body["lexical"]["partOfSpeech"] == "adjective"
    assert body["entry"]["cefr"] == "B1"
    assert [example["label"] for example in body["examples"]] == list(
        DEFAULT_EXAMPLE_LABELS
    )
    # Only Dutch definitions, and the part of speech used in the sentence first.
    assert [meaning["definition"] for meaning in body["meanings"]] == [
        "Pleasant and sociable.",
        "A social gathering.",
    ]
    assert {meaning["part_of_speech"] for meaning in body["meanings"]} <= {
        "adjective",
        "noun",
    }


def test_lookup_preserves_verb_forms_and_example_tenses(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    generated = _generated()
    generated.lexical.part_of_speech = "verb"
    generated.entry.verb_forms = [VerbForm(label="present", form="ga")]
    tenses = ["present", "past", "present perfect", "past perfect", "future"]
    for example, tense in zip(generated.examples, tenses):
        example.tense = tense
    mock_groq(monkeypatch, generated)

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 200
    body = response.json()
    assert body["entry"]["verb_forms"] == [{"label": "present", "form": "ga"}]
    assert [example.get("tense", "") for example in body["examples"]] == tenses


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

    def fake_generate(
        word, sentence, target_lang, context="", example_count=5, request_deadline=None
    ):
        captured.update(
            word=word, sentence=sentence, target_lang=target_lang, context=context
        )
        return _generated()

    monkeypatch.setattr(lookup_service, "generate_examples", fake_generate)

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


def test_lookup_accepts_word_only_request(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    mock_groq(monkeypatch, _generated("nl"))

    response = client.post(
        "/lookup",
        json={"word": "gezellig", "sentence": "", "target_lang": "en"},
    )

    assert response.status_code == 200


def test_lookup_rejects_invalid_body(client: TestClient):
    assert client.post("/lookup", json={"word": "", "sentence": "x"}).status_code == 422
    assert (
        client.post("/lookup", json={"word": "123", "sentence": "123"}).status_code
        == 422
    )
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
        raise ProviderError("rate_limited", "Too many requests.", 429, "5")

    monkeypatch.setattr(lookup_service, "generate_examples", fail)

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
    wiktionary.pages["gezellig"] = {
        "nl": section(("adjective", "Pleasant and sociable."))
    }

    first = client.post("/lookup", json=_lookup_payload())
    second = client.post("/lookup", json=_lookup_payload())

    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert words == ["gezellig"]
    assert wiktionary.requested == ["gezellig"]


def test_lookup_retries_incomplete_enrichment_after_short_ttl(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    words = mock_groq(monkeypatch, _generated("nl"))
    wiktionary.status_code = 503

    assert client.post("/lookup", json=_lookup_payload()).status_code == 200
    assert client.post("/lookup", json=_lookup_payload()).status_code == 200
    # A valid lexical core is reused briefly while enrichment is unavailable.
    assert len(words) == 1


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
    assert [
        meaning["definition"] for meaning in body["meanings"]
    ] == expected_definitions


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
    mock_groq(monkeypatch, _generated("de", lemma="gift"))
    pool_calls: list[tuple[object, tuple[object, ...]]] = []
    lookup_calls: list[tuple[str, str, bool]] = []
    in_pool = False

    def fake_prefetch(word: str, deadline: float | None = None) -> None:
        return None

    def fake_lookup(
        word: str, language: str, deadline: float | None = None
    ) -> list[Meaning]:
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
            except Exception as error:  # noqa: BLE001 - mimic ThreadPoolExecutor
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
    mock_groq(monkeypatch, generated)
    wiktionary.pages["gezellig"] = {
        "nl": section(("adjective", "Pleasant and sociable."))
    }

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 200
    assert response.json()["lemma"] == "gezellig"
    schema = lookup_service.LOOKUP_SCHEMA
    assert schema["properties"]["lexical"]["properties"]["lemma"] == {"type": "string"}


def _read_log_events(tmp_path):
    path = tmp_path / "logs.txt"
    if not path.exists():
        pytest.fail("Expected backend lookup events in logs.txt")
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def test_lookup_writes_correlated_safe_logs(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
):
    mock_groq(monkeypatch, _generated("nl"))
    wiktionary.pages["gezellig"] = {
        "nl": section(("adjective", "Pleasant and sociable.")),
    }

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 200
    events = _read_log_events(tmp_path)
    lookup_events = [event for event in events if event["entry_point"] == "main.lookup"]
    assert [event["event"] for event in lookup_events] == [
        "lookup_started",
        "lookup_succeeded",
    ]
    assert len({event["correlation_id"] for event in lookup_events}) == 1
    assert lookup_events[-1]["target_language"] == "en"
    assert lookup_events[-1]["example_count"] == 5
    raw = (tmp_path / "logs.txt").read_text(encoding="utf-8")
    assert "gezellig" not in raw
    assert "Het was een gezellige avond" not in raw


def test_lookup_failure_logs_safe_error_code(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
):
    def fail(*args, **kwargs):
        raise ProviderError("rate_limited", "raw provider secret", 429)

    monkeypatch.setattr(lookup_service, "generate_examples", fail)

    response = client.post("/lookup", json=_lookup_payload())

    assert response.status_code == 429
    events = _read_log_events(tmp_path)
    failure = next(event for event in events if event["event"] == "lookup_failed")
    assert failure["error_code"] == "rate_limited"
    assert failure["http_status"] == 429
    raw = (tmp_path / "logs.txt").read_text(encoding="utf-8")
    assert "raw provider secret" not in raw
    assert "gezellig" not in raw


def test_lookup_requires_api_key_when_configured(
    client: TestClient,
    wiktionary: FakeWiktionary,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setenv("BACKEND_API_KEY", "secret-backend-token")
    monkeypatch.setattr(
        lookup_service, "generate_examples", lambda *args, **kwargs: _generated()
    )
    wiktionary.pages["gezellig"] = {
        "nl": section(("adjective", "Pleasant and sociable."))
    }

    # /health stays open
    assert client.get("/health").status_code == 200

    # Missing or wrong credentials fail closed
    missing = client.post("/lookup", json=_lookup_payload())
    assert missing.status_code == 401
    assert missing.json()["detail"]["code"] == "unauthorized"
    assert missing.headers.get("www-authenticate") == "Bearer"

    wrong = client.post(
        "/lookup",
        json=_lookup_payload(),
        headers={"Authorization": "Bearer wrong-token"},
    )
    assert wrong.status_code == 401

    # Valid Bearer token or X-API-Key succeeds
    bearer = client.post(
        "/lookup",
        json=_lookup_payload(),
        headers={"Authorization": "Bearer secret-backend-token"},
    )
    assert bearer.status_code == 200

    header_key = client.post(
        "/lookup",
        json=_lookup_payload(),
        headers={"X-API-Key": "secret-backend-token"},
    )
    assert header_key.status_code == 200
