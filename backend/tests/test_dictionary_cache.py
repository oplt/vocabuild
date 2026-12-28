"""Tests for the dictionary evidence cache: TTL, missing-page vs failure,
bounded entries, and cache isolation between tests."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from services import dictionary


class FakeResponse:
    def __init__(self, status_code: int, payload: object) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self) -> object:
        return self._payload


class FakeWiktionary:
    def __init__(
        self, pages: dict[str, dict[str, object]], status_code: int = 200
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
        title = url.rsplit("/", 1)[-1]
        self.requested.append(title)
        if self.status_code != 200:
            return FakeResponse(self.status_code, None)
        if title not in self.pages:
            return FakeResponse(404, None)
        return FakeResponse(200, self.pages[title])


def _section(language: str, *definitions: tuple[str, str]) -> dict[str, object]:
    grouped: dict[str, list[dict[str, str]]] = {}
    for part_of_speech, definition in definitions:
        grouped.setdefault(part_of_speech, []).append({"definition": definition})
    return {
        language: [
            {"partOfSpeech": pos, "definitions": items}
            for pos, items in grouped.items()
        ]
    }


def _install(monkeypatch: pytest.MonkeyPatch, fake: FakeWiktionary) -> FakeWiktionary:
    monkeypatch.setattr(dictionary, "_http", fake)
    dictionary._fetch_wiktionary_sections.cache_clear()
    return fake


def test_positive_cache_reuses_sections_without_refetch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = _install(
        monkeypatch,
        FakeWiktionary(_section("nl", ("noun", "sofa"), ("noun", "couch"))),
    )

    first = dictionary._fetch_wiktionary_sections("bank")
    second = dictionary._fetch_wiktionary_sections("bank")

    assert first == second
    assert fake.requested == ["bank"]


def test_missing_page_cached_briefly(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, FakeWiktionary({}))

    assert dictionary._fetch_wiktionary_sections("no-such-word") == {}
    # A cached missing page is not refetched within its short TTL.
    assert dictionary._fetch_wiktionary_sections("no-such-word") == {}
    assert fake.requested == ["no-such-word"]


def test_network_failure_is_not_cached_as_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeWiktionary({}, status_code=500)
    _install(monkeypatch, fake)

    with pytest.raises(dictionary.DictionaryUnavailable):
        dictionary._fetch_wiktionary_sections("bank")
    # A network failure is a distinct error state: the next call retries
    # instead of serving a cached negative entry.
    with pytest.raises(dictionary.DictionaryUnavailable):
        dictionary._fetch_wiktionary_sections("bank")
    assert fake.requested == ["bank", "bank"]


def test_cache_clear_forces_refetch(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(
        monkeypatch,
        FakeWiktionary(_section("nl", ("noun", "sofa"))),
    )

    dictionary._fetch_wiktionary_sections("bank")
    dictionary._fetch_wiktionary_sections.cache_clear()
    dictionary._fetch_wiktionary_sections("bank")

    assert fake.requested == ["bank", "bank"]


def test_missing_page_expires_on_short_ttl(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [0.0]
    monkeypatch.setattr(dictionary, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    fake = _install(monkeypatch, FakeWiktionary({}))
    dictionary._fetch_wiktionary_sections("missing")
    clock[0] = dictionary.DICTIONARY_MISSING_TTL_SECONDS - 1
    dictionary._fetch_wiktionary_sections("missing")
    clock[0] += 1
    dictionary._fetch_wiktionary_sections("missing")
    assert fake.requested == ["missing", "missing"]


def test_expired_deadline_does_not_fetch_or_cache_missing_page(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = [10.0]
    monkeypatch.setattr(dictionary, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    fake = _install(monkeypatch, FakeWiktionary({}))
    with pytest.raises(dictionary.DictionaryDeadlineExceeded):
        dictionary._fetch_wiktionary_sections("bank", deadline=9.0)
    assert fake.requested == []
    assert dictionary._fetch_wiktionary_sections("bank") == {}
    assert fake.requested == ["bank"]


def test_multi_title_prefetch_shares_deadline(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [10.0]
    monkeypatch.setattr(dictionary, "time", SimpleNamespace(monotonic=lambda: clock[0]))

    class SlowMissing(FakeWiktionary):
        def get(self, url, headers=None, timeout=None):
            response = super().get(url, headers=headers, timeout=timeout)
            clock[0] = 11.0
            return response

    fake = _install(monkeypatch, SlowMissing({}))
    with pytest.raises(dictionary.DictionaryDeadlineExceeded):
        dictionary.prefetch("Bank", deadline=11.0)
    assert fake.requested == ["bank"]


def test_lemma_network_failure_remains_incomplete(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def entries(word: str, language: str, deadline=None):
        if word == "huis":
            raise dictionary.DictionaryUnavailable("network outage")
        return (dictionary._WiktionaryEntry("noun", ["plural of huis"]),)

    monkeypatch.setattr(dictionary, "_get_entries", entries)
    with pytest.raises(dictionary.DictionaryUnavailable):
        dictionary.lookup_word("huizen", "nl")


def test_dictionary_failure_writes_safe_event(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    _install(monkeypatch, FakeWiktionary({}, status_code=500))

    with pytest.raises(dictionary.DictionaryUnavailable):
        dictionary._fetch_wiktionary_sections("private-word")

    path = tmp_path / "logs.txt"
    if not path.exists():
        pytest.fail("Expected backend dictionary events in logs.txt")
    events = [
        json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
    ]
    event = next(
        event for event in events if event["event"] == "dictionary_request_failed"
    )
    assert event["error_code"] == "dictionary_unavailable"
    assert event["http_status"] == 500
    raw = path.read_text(encoding="utf-8")
    assert "private-word" not in raw
    assert "https://" not in raw
