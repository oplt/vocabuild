"""Dictionary lookup against Wiktionary."""

from __future__ import annotations

import html
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from concurrent.futures import Future
from dataclasses import dataclass
from typing import Any, get_args
from urllib.parse import quote

import httpx

try:  # Package import (``uvicorn backend.main:app``) and script import both work.
    from .. import log_events
    from ..models import Meaning, TargetLang
except ImportError:  # pragma: no cover - exercised by ``uvicorn main:app``
    import log_events  # type: ignore[no-redef]
    from models import Meaning, TargetLang  # type: ignore[no-redef]

logger = logging.getLogger(__name__)

# Wiktionary sections are only used for languages the backend can name. Other
# detected source languages get no dictionary meanings instead of unrelated
# definitions from a different language.
SUPPORTED_SOURCE_LANGUAGES: frozenset[str] = frozenset(get_args(TargetLang))

WIKTIONARY_DEFINITION_URL = (
    "https://en.wiktionary.org/api/rest_v1/page/definition/{word}"
)
DEFAULT_USER_AGENT = (
    "Vocabuild/1.0 (Multilingual vocabulary browser extension; local development)"
)
HTTP_TIMEOUT_SECONDS = 4.0
MAX_MEANINGS = 6
MAX_DEFINITION_CHARS = 600

# Dictionary evidence cache. Positive entries live seven days; missing pages
# live only 15 minutes so a temporarily absent page is retried soon. Network
# failures are a distinct error state and are never cached as negative evidence.
DICTIONARY_POSITIVE_TTL_SECONDS = 7 * 24 * 60 * 60
DICTIONARY_MISSING_TTL_SECONDS = 15 * 60
DICTIONARY_MAX_ENTRIES = 512
DICTIONARY_MAX_BYTES = 512 * 1024

# One shared client reuses TLS connections between lookups.
_http = httpx.Client(timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=True)


class DictionaryUnavailable(Exception):
    """A temporary failure, as opposed to a word that has no entry."""


class DictionaryDeadlineExceeded(DictionaryUnavailable):
    """The lookup's shared deadline expired before enrichment completed."""


_BLOCK_TAG_RE = re.compile(r"</?(?:li|ol|ul|br|p|div|dl|dd|dt)\b[^>]*>", re.IGNORECASE)
_STYLE_BLOCK_RE = re.compile(r"<style\b[^>]*>.*?</style>", re.IGNORECASE | re.DOTALL)
_SCRIPT_BLOCK_RE = re.compile(r"<script\b[^>]*>.*?</script>", re.IGNORECASE | re.DOTALL)
_TAG_RE = re.compile(r"<[^>]+>")
_WHITESPACE_RE = re.compile(r"\s+")

# Matches Wiktionary "form-of" definitions such as:
#   "inflection of gezellig: masculine/feminine singular attributive ..."
#   "singular past indicative of lopen"
#   "plural of huis"
_FORM_OF_RE = re.compile(
    r"^(?:(?:first|second|third)(?:-person|-)?(?:\s*(?:,|/|and|or)\s*|\s+))*"
    r"(?:singular|plural|masculine|feminine|neuter|past|present|future|"
    r"indicative|subjunctive|imperative|conditional|attributive|predicative|"
    r"definite|indefinite|comparative|superlative|diminutive|inflection|inflected|"
    r"conjugation|declension|verbal\s+noun|participle|gerund|"
    r"alternative\s+(?:form|spelling)|archaic\s+(?:form|spelling)|"
    r"obsolete\s+(?:form|spelling)|dated\s+form|nonstandard\s+form|"
    r"misspelling|eye\s+dialect)\b"
    r"[^.;:]*?\bof\s+([^\s:,;()\[\]]+)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class _WiktionaryEntry:
    part_of_speech: str
    definitions: list[str]


def _user_agent() -> str:
    return os.getenv("WIKTIONARY_USER_AGENT", "").strip() or DEFAULT_USER_AGENT


def _clean_definition(raw: str) -> str:
    """Turn Wiktionary's HTML definition into plain text."""
    text = _STYLE_BLOCK_RE.sub(" ", raw)
    text = _SCRIPT_BLOCK_RE.sub(" ", text)
    text = _BLOCK_TAG_RE.sub(" ", text)
    text = _TAG_RE.sub("", text)
    text = html.unescape(text).replace("\u00a0", " ")
    return _WHITESPACE_RE.sub(" ", text).strip(" ;,")


def _shorten(text: str, limit: int = MAX_DEFINITION_CHARS) -> str:
    if len(text) <= limit:
        return text
    shortened = text[: limit - 1].rsplit(" ", 1)[0].rstrip(" ,;:")
    return f"{shortened}…"


def _shorten_pos(part_of_speech: str) -> str:
    cleaned = _WHITESPACE_RE.sub(" ", part_of_speech).strip().lower()
    if not cleaned:
        return "unknown"
    return cleaned[:64]


def _extract_lemma(definitions: list[str]) -> str | None:
    """Return the lemma referenced by a form-of definition, if any."""
    for definition in definitions[:1]:
        match = _FORM_OF_RE.match(definition)
        if match:
            lemma = match.group(1).rstrip(".:;,!?…")
            if lemma and lemma.casefold() != definition.casefold():
                return lemma
    return None


def _parse_wiktionary_payload(payload: Any) -> dict[str, tuple[_WiktionaryEntry, ...]]:
    """Group the Wiktionary definitions by their language section."""
    if not isinstance(payload, dict):
        return {}

    sections: dict[str, tuple[_WiktionaryEntry, ...]] = {}
    for language, raw_entries in payload.items():
        if not isinstance(language, str) or not isinstance(raw_entries, list):
            continue

        entries: list[_WiktionaryEntry] = []
        for raw_entry in raw_entries:
            if not isinstance(raw_entry, dict):
                continue

            part_of_speech = raw_entry.get("partOfSpeech")
            pos = _shorten_pos(
                part_of_speech if isinstance(part_of_speech, str) else "unknown"
            )

            raw_definitions = raw_entry.get("definitions")
            if not isinstance(raw_definitions, list):
                continue

            definitions: list[str] = []
            for raw_definition in raw_definitions:
                if not isinstance(raw_definition, dict):
                    continue
                definition = raw_definition.get("definition")
                if not isinstance(definition, str):
                    continue
                cleaned = _clean_definition(definition)
                if cleaned:
                    definitions.append(cleaned)

            if definitions:
                entries.append(
                    _WiktionaryEntry(part_of_speech=pos, definitions=definitions)
                )

        if entries:
            sections[language.casefold()] = tuple(entries)

    return sections


@dataclass(frozen=True)
class _CacheEntry:
    sections: dict[str, tuple[_WiktionaryEntry, ...]] | None  # None == missing page
    fetched_at: float
    ttl_seconds: int
    size_bytes: int

    def expired(self, now: float) -> bool:
        return now - self.fetched_at >= self.ttl_seconds


class _DictionaryCache:
    """Time-aware, bounded cache of Wiktionary definition sections.

    Keyed by title (language independent). Positive hits use a long TTL;
    missing pages use a short TTL so they are retried. Network failures raise
    ``DictionaryUnavailable`` and are never stored as negative evidence.
    """

    def __init__(
        self,
        *,
        max_entries: int = DICTIONARY_MAX_ENTRIES,
        max_bytes: int = DICTIONARY_MAX_BYTES,
    ) -> None:
        self._entries: OrderedDict[str, _CacheEntry] = OrderedDict()
        self._max_entries = max_entries
        self._max_bytes = max_bytes
        # Sentinel returned by :meth:`get` when a title is not cached, distinct
        # from a legitimately cached missing page (which stores ``None``).
        self._NOT_CACHED = object()

    def _size(self, sections: dict[str, tuple[_WiktionaryEntry, ...]] | None) -> int:
        if sections is None:
            return 64
        total = 64 * len(sections)
        for language, entries in sections.items():
            total += len(language.encode("utf-8"))
            for entry in entries:
                total += len(entry.part_of_speech.encode("utf-8"))
                for definition in entry.definitions:
                    total += len(definition.encode("utf-8"))
        return total

    def _evict(self, needed_bytes: int) -> None:
        while (
            len(self._entries) >= self._max_entries
            or self._total_bytes() + needed_bytes > self._max_bytes
        ):
            if not self._entries:
                break
            self._entries.popitem(last=False)

    def _total_bytes(self) -> int:
        return sum(entry.size_bytes for entry in self._entries.values())

    def get(
        self, title: str, now: float
    ) -> dict[str, tuple[_WiktionaryEntry, ...]] | None | object:
        entry = self._entries.get(title)
        if entry is None or entry.expired(now):
            return self._NOT_CACHED
        self._entries.move_to_end(title)
        return entry.sections

    def set(
        self,
        title: str,
        sections: dict[str, tuple[_WiktionaryEntry, ...]] | None,
        now: float,
    ) -> None:
        ttl = (
            DICTIONARY_MISSING_TTL_SECONDS
            if (sections is None or not sections)
            else DICTIONARY_POSITIVE_TTL_SECONDS
        )
        size = self._size(sections)
        if size > self._max_bytes:
            return
        self._evict(size)
        self._entries[title] = _CacheEntry(
            sections=sections,
            fetched_at=now,
            ttl_seconds=ttl,
            size_bytes=size,
        )

    def clear(self) -> None:
        self._entries.clear()


_dictionary_cache = _DictionaryCache()
_cache_lock = threading.Lock()
_pending: dict[str, Future[dict[str, tuple[_WiktionaryEntry, ...]]]] = {}


def _remaining(deadline: float | None) -> float:
    if deadline is None:
        return HTTP_TIMEOUT_SECONDS
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise DictionaryDeadlineExceeded("Dictionary deadline exhausted")
    return min(HTTP_TIMEOUT_SECONDS, remaining)


def _fetch_wiktionary_sections(
    title: str, deadline: float | None = None
) -> dict[str, tuple[_WiktionaryEntry, ...]]:
    """Fetch one title and return its definitions per language section.

    The result is language independent, so the detected source language can be
    applied after the (parallel) fetch. Results are cached with a TTL; missing
    pages live briefly and network failures are never cached as evidence.
    """
    with _cache_lock:
        cached = _dictionary_cache.get(title, time.monotonic())
        if cached is not _dictionary_cache._NOT_CACHED:
            return cached or {}
        existing = _pending.get(title)
        if existing is None:
            pending: Future[dict[str, list[dict[str, object]]]] = Future()
            _pending[title] = pending
            owner = True
        else:
            pending = existing
            owner = False

    if not owner:
        try:
            return pending.result(timeout=_remaining(deadline))
        except TimeoutError as error:
            raise DictionaryDeadlineExceeded("Dictionary deadline exhausted") from error

    started_at = time.monotonic()
    http_status: int | None = None
    try:
        url = WIKTIONARY_DEFINITION_URL.format(word=quote(title, safe=""))
        headers = {"User-Agent": _user_agent(), "Accept": "application/json"}
        try:
            response = _http.get(url, headers=headers, timeout=_remaining(deadline))
            http_status = response.status_code
        except (httpx.HTTPError, ValueError) as exc:
            raise DictionaryUnavailable(f"Wiktionary request failed: {exc}") from exc
        if response.status_code == 404:
            sections = {}
        elif response.status_code >= 400:
            raise DictionaryUnavailable(f"Wiktionary HTTP {response.status_code}")
        else:
            try:
                sections = _parse_wiktionary_payload(response.json())
            except ValueError as exc:
                raise DictionaryUnavailable(
                    f"Wiktionary returned invalid JSON: {exc}"
                ) from exc
        with _cache_lock:
            _dictionary_cache.set(title, sections or None, time.monotonic())
        pending.set_result(sections)
        return sections
    except BaseException as error:
        if isinstance(error, Exception):
            if isinstance(error, DictionaryDeadlineExceeded):
                error_code = "deadline_exceeded"
            elif isinstance(error, DictionaryUnavailable):
                error_code = "dictionary_unavailable"
            else:
                error_code = "dictionary_error"
            log_events.log_event(
                "dictionary_request_failed",
                entry_point="dictionary._fetch_wiktionary_sections",
                status="error",
                level="warning",
                error_code=error_code,
                http_status=http_status,
                duration_ms=(time.monotonic() - started_at) * 1000,
            )
        pending.set_exception(error)
        raise
    finally:
        with _cache_lock:
            if _pending.get(title) is pending:
                del _pending[title]


def _cache_clear() -> None:
    """Clear the in-memory dictionary cache (used by tests for isolation)."""
    with _cache_lock:
        _dictionary_cache.clear()


_fetch_wiktionary_sections.cache_clear = _cache_clear


def _candidate_titles(word: str) -> list[str]:
    key = word.strip().replace("\u2019", "'")
    if not key:
        return []
    if key != key.lower():
        # A sentence-initial "Ben" is far more often "ben" than the name.
        return [key.lower(), key] if key.istitle() else [key, key.lower()]
    return [key]


def _get_entries(
    word: str, language: str, deadline: float | None = None
) -> tuple[_WiktionaryEntry, ...]:
    for title in _candidate_titles(word):
        entries = _fetch_wiktionary_sections(title, deadline).get(language, ())
        if entries:
            return entries
    return ()


def prefetch(word: str, deadline: float | None = None) -> None:
    """Fetch and cache Wiktionary titles so the language filter needs no IO.

    Called in the background while Groq detects the source language. Raises
    ``DictionaryUnavailable`` on a temporary failure.
    """
    for title in _candidate_titles(word):
        if _fetch_wiktionary_sections(title, deadline):
            return


def _resolve_wiktionary_meanings(
    entries: tuple[_WiktionaryEntry, ...],
    language: str,
    deadline: float | None = None,
) -> list[Meaning]:
    meanings: list[Meaning] = []
    seen: set[str] = set()
    # Leave room for other parts of speech when there are several.
    per_entry = MAX_MEANINGS if len(entries) == 1 else 3

    for entry in entries:
        definitions = entry.definitions
        lemma = _extract_lemma(definitions)
        if lemma:
            lemma_entries = _get_entries(lemma, language, deadline)
            matching = [
                c for c in lemma_entries if c.part_of_speech == entry.part_of_speech
            ]
            resolved = [d for c in (matching or lemma_entries) for d in c.definitions]
            if resolved:
                # Show the base form, which is what a learner needs to remember.
                definitions = [f"{lemma}: {d}" for d in resolved]

        for definition in definitions[:per_entry]:
            if definition.casefold() in seen:
                continue
            seen.add(definition.casefold())
            meanings.append(
                Meaning(
                    part_of_speech=entry.part_of_speech,
                    definition=_shorten(definition),
                    definition_language="en",
                    source="wiktionary",
                )
            )
            if len(meanings) >= MAX_MEANINGS:
                return meanings

    return meanings


def lookup_word(
    word: str, language: str, deadline: float | None = None
) -> list[Meaning]:
    """Return up to six meanings for a word in its detected source language.

    ``language`` is the ISO 639-1 code reported by the model; it is never
    guessed from the spelling. An empty list means there is no entry, or the
    source language is not supported. ``DictionaryUnavailable`` means the
    lookup failed temporarily and the result should not be cached.
    """
    query = word.strip()
    code = language.strip().casefold()
    if not query or code not in SUPPORTED_SOURCE_LANGUAGES:
        return []

    return _resolve_wiktionary_meanings(
        _get_entries(query, code, deadline), code, deadline
    )


def close_client() -> None:
    """Release the shared HTTP connection pool at app shutdown."""
    close = getattr(_http, "close", None)
    if callable(close):
        close()


def open_client() -> None:
    """Recreate the shared client if a lifespan starts after a shutdown."""
    global _http
    if getattr(_http, "is_closed", False):
        _http = httpx.Client(timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=True)
