"""Deadline, cache, language and lifecycle regressions for the optional backend."""

from __future__ import annotations

import threading
from concurrent.futures import Future, ThreadPoolExecutor
from types import SimpleNamespace

import main
import pytest
from fastapi.testclient import TestClient
from models import Example, GeneratedEntry, LexicalSense, LookupSenseResponse, Meaning
from services import dictionary, lookup_service
from services.lookup_cache import LookupCache


def generated(target_translation: str = "pleasant") -> LookupSenseResponse:
    return LookupSenseResponse(
        source_language="nl",
        lexical=LexicalSense(
            lemma="gezellig",
            unit="gezellig",
            unit_kind="word",
            part_of_speech="adjective",
            definition="pleasant atmosphere",
            equivalents=[target_translation],
            candidate_id=None,
        ),
        entry=GeneratedEntry(cefr="B1"),
        examples=[
            Example(sentence=f"Zin {index}.", translation=f"Traduction {index}.")
            for index in range(5)
        ],
    )


def done(value: object) -> Future:
    future: Future = Future()
    future.set_result(value)
    return future


def test_ready_dictionary_after_seven_seconds_is_used(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = [100.0]
    monkeypatch.setattr(
        main, "time", SimpleNamespace(monotonic=lambda: clock[0], time=lambda: 1000.0)
    )

    def fake_generate(*args, **kwargs):
        clock[0] = 107.0
        return generated()

    monkeypatch.setattr(lookup_service, "generate_examples", fake_generate)
    monkeypatch.setattr(
        main,
        "_submit_dictionary",
        lambda word, language=None, deadline=None: done(
            None
            if language is None
            else [
                Meaning(
                    part_of_speech="adjective",
                    definition="English evidence",
                    source="wiktionary",
                    definition_language="en",
                )
            ]
        ),
    )
    main.clear_cache()
    with TestClient(main.app) as client:
        body = client.post(
            "/lookup", json={"word": "gezellig", "sentence": "Een gezellige avond."}
        ).json()
    assert body["enrichmentStatus"] == "complete"
    assert body["meanings"][0]["definition"] == "English evidence"


def test_provider_result_after_total_deadline_returns_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = [100.0]
    monkeypatch.setattr(
        main, "time", SimpleNamespace(monotonic=lambda: clock[0], time=lambda: 1000.0)
    )

    def fake_generate(*args, **kwargs):
        clock[0] = 120.0
        return generated()

    monkeypatch.setattr(lookup_service, "generate_examples", fake_generate)
    monkeypatch.setattr(main, "_submit_dictionary", lambda *a, **k: done(None))
    main.clear_cache()
    with TestClient(main.app) as client:
        response = client.post(
            "/lookup", json={"word": "gezellig", "sentence": "Een gezellige avond."}
        )
    assert response.status_code == 504
    assert response.json()["detail"]["code"] == "timeout"


def test_non_english_target_labels_english_evidence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        lookup_service, "generate_examples", lambda *a, **k: generated("convivial")
    )
    monkeypatch.setattr(
        main,
        "_submit_dictionary",
        lambda word, language=None, deadline=None: done(
            None
            if language is None
            else [
                Meaning(
                    part_of_speech="adjective",
                    definition="English evidence",
                    source="wiktionary",
                    definition_language="en",
                )
            ]
        ),
    )
    main.clear_cache()
    with TestClient(main.app) as client:
        body = client.post(
            "/lookup",
            json={
                "word": "gezellig",
                "sentence": "Een gezellige avond.",
                "target_lang": "fr",
            },
        ).json()
    assert body["meanings"][0]["definition_language"] == "en"
    assert body["lexical"]["equivalents"] == ["convivial"]
    assert body["examples"][0]["translation"] == "Traduction 0."


class Copyable:
    def __init__(self, value: str) -> None:
        self.value = value

    def model_copy(self, deep: bool = False) -> Copyable:
        return Copyable(self.value)


def test_cache_ttl_and_failed_flight_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    from services import lookup_cache

    clock = [0.0]
    monkeypatch.setattr(
        lookup_cache, "time", SimpleNamespace(monotonic=lambda: clock[0])
    )
    cache = LookupCache()
    calls = [0]

    def produce():
        calls[0] += 1
        return Copyable(str(calls[0])), 5.0

    assert cache.run("version-a", produce).value == "1"
    clock[0] = 4.0
    assert cache.run("version-a", produce).value == "1"
    assert cache.run("version-b", produce).value == "2"
    clock[0] = 5.0
    assert cache.run("version-a", produce).value == "3"

    def fail():
        raise ValueError("provider failed")

    with pytest.raises(ValueError):
        cache.run("failed", fail)
    assert cache.run("failed", produce).value == "4"


def test_cache_key_changes_with_contract_prompt_and_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AI_PROVIDER", "groq")
    monkeypatch.setenv("AI_MODEL", "model-a")
    first = main._cache_key("bank", "De bank staat hier.", "fr")
    monkeypatch.setitem(main.LOOKUP_VERSIONS, "contractVersion", "next-contract")
    assert main._cache_key("bank", "De bank staat hier.", "fr") != first
    monkeypatch.setitem(main.LOOKUP_VERSIONS, "promptVersion", "next-prompt")
    second = main._cache_key("bank", "De bank staat hier.", "fr")
    monkeypatch.setenv("AI_MODEL", "model-b")
    assert main._cache_key("bank", "De bank staat hier.", "fr") != second


def test_incomplete_response_uses_short_retry_ttl(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from services import lookup_cache

    clock = [0.0]
    monkeypatch.setattr(
        lookup_cache, "time", SimpleNamespace(monotonic=lambda: clock[0])
    )
    monkeypatch.setattr(main, "_lookup_cache", LookupCache())
    calls = [0]

    def fake_generate(*args, **kwargs):
        calls[0] += 1
        return generated()

    failed: Future = Future()
    failed.set_exception(dictionary.DictionaryUnavailable("network outage"))
    monkeypatch.setattr(lookup_service, "generate_examples", fake_generate)
    monkeypatch.setattr(main, "_submit_dictionary", lambda *a, **k: failed)
    payload = {"word": "gezellig", "sentence": "Een gezellige avond."}
    with TestClient(main.app) as client:
        first = client.post("/lookup", json=payload).json()
        assert client.post("/lookup", json=payload).status_code == 200
        clock[0] = main.INCOMPLETE_CACHE_TTL_SECONDS
        assert client.post("/lookup", json=payload).status_code == 200
    assert first["enrichmentStatus"] == "incomplete"
    assert first["dictionaryRetryAt"] is not None
    assert calls == [2]


def test_concurrent_misses_share_generation_and_failure_releases_key() -> None:
    cache = LookupCache()
    entered, release = threading.Event(), threading.Event()
    calls = [0]

    def produce():
        calls[0] += 1
        entered.set()
        assert release.wait(2)
        return Copyable("ready"), 60.0

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(cache.run, "same", produce)
        assert entered.wait(2)
        second = pool.submit(cache.run, "same", produce)
        release.set()
        assert (
            first.result(timeout=2).value == second.result(timeout=2).value == "ready"
        )
    assert calls == [1]


def test_waiter_deadline_does_not_cancel_owner() -> None:
    cache = LookupCache()
    entered, release = threading.Event(), threading.Event()

    def produce():
        entered.set()
        assert release.wait(2)
        return Copyable("ready"), 60.0

    with ThreadPoolExecutor(max_workers=1) as pool:
        owner = pool.submit(cache.run, "same", produce)
        assert entered.wait(2)
        with pytest.raises(TimeoutError):
            cache.run("same", produce, wait_timeout=0)
        release.set()
        assert owner.result(timeout=2).value == "ready"
    assert cache.run("same", produce).value == "ready"


def test_lifespan_closes_owned_resources(monkeypatch: pytest.MonkeyPatch) -> None:
    closed: list[str] = []
    monkeypatch.setattr(dictionary, "close_client", lambda: closed.append("dictionary"))
    monkeypatch.setattr(main, "close_providers", lambda: closed.append("providers"))
    with TestClient(main.app) as client:
        assert client.get("/health").status_code == 200
    assert closed == ["dictionary", "providers"]
    assert main._dictionary_pool is None
