"""Dictionary lookup against Wiktionary."""

from __future__ import annotations

import html
import logging
import os
import re
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, get_args
from urllib.parse import quote

import httpx

try:  # Package import (``uvicorn backend.main:app``) and script import both work.
    from ..models import Meaning, TargetLang
except ImportError:  # pragma: no cover - exercised by ``uvicorn main:app``
    from models import Meaning, TargetLang  # type: ignore[no-redef]

logger = logging.getLogger(__name__)

# Wiktionary sections are only used for languages the backend can name. Other
# detected source languages get no dictionary meanings instead of unrelated
# definitions from a different language.
SUPPORTED_SOURCE_LANGUAGES: frozenset[str] = frozenset(get_args(TargetLang))

WIKTIONARY_DEFINITION_URL = "https://en.wiktionary.org/api/rest_v1/page/definition/{word}"
DEFAULT_USER_AGENT = "Vocabuild/1.0 (Multilingual vocabulary browser extension; local development)"
HTTP_TIMEOUT_SECONDS = 4.0
MAX_MEANINGS = 6
MAX_DEFINITION_CHARS = 600

# One shared client reuses TLS connections between lookups.
_http = httpx.Client(timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=True)


class DictionaryUnavailable(Exception):
    """A temporary failure, as opposed to a word that has no entry."""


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
            pos = _shorten_pos(part_of_speech if isinstance(part_of_speech, str) else "unknown")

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
                entries.append(_WiktionaryEntry(part_of_speech=pos, definitions=definitions))

        if entries:
            sections[language.casefold()] = tuple(entries)

    return sections


@lru_cache(maxsize=2048)
def _fetch_wiktionary_sections(title: str) -> dict[str, tuple[_WiktionaryEntry, ...]]:
    """Fetch one title and return its definitions per language section.

    The result is language independent, so the detected source language can be
    applied after the (parallel) fetch. Failures raise, so they are not cached.
    """
    url = WIKTIONARY_DEFINITION_URL.format(word=quote(title, safe=""))
    headers = {"User-Agent": _user_agent(), "Accept": "application/json"}
    try:
        response = _http.get(url, headers=headers)
        if response.status_code == 404:
            return {}
        if response.status_code >= 400:
            raise DictionaryUnavailable(f"Wiktionary HTTP {response.status_code}")
        return _parse_wiktionary_payload(response.json())
    except (httpx.HTTPError, ValueError) as exc:
        raise DictionaryUnavailable(f"Wiktionary request failed: {exc}") from exc


def _candidate_titles(word: str) -> list[str]:
    key = word.strip().replace("\u2019", "'")
    if not key:
        return []
    if key != key.lower():
        # A sentence-initial "Ben" is far more often "ben" than the name.
        return [key.lower(), key] if key.istitle() else [key, key.lower()]
    return [key]


def _get_entries(word: str, language: str) -> tuple[_WiktionaryEntry, ...]:
    for title in _candidate_titles(word):
        entries = _fetch_wiktionary_sections(title).get(language, ())
        if entries:
            return entries
    return ()


def prefetch(word: str) -> None:
    """Fetch and cache Wiktionary titles so the language filter needs no IO.

    Called in the background while Groq detects the source language. Raises
    ``DictionaryUnavailable`` on a temporary failure.
    """
    for title in _candidate_titles(word):
        if _fetch_wiktionary_sections(title):
            return


def _resolve_wiktionary_meanings(
    entries: tuple[_WiktionaryEntry, ...],
    language: str,
) -> list[Meaning]:
    meanings: list[Meaning] = []
    seen: set[str] = set()
    # Leave room for other parts of speech when there are several.
    per_entry = MAX_MEANINGS if len(entries) == 1 else 3

    for entry in entries:
        definitions = entry.definitions
        lemma = _extract_lemma(definitions)
        if lemma:
            try:
                lemma_entries = _get_entries(lemma, language)
            except DictionaryUnavailable:
                lemma_entries = ()
            matching = [c for c in lemma_entries if c.part_of_speech == entry.part_of_speech]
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
                    source="wiktionary",
                )
            )
            if len(meanings) >= MAX_MEANINGS:
                return meanings

    return meanings


def lookup_word(word: str, language: str) -> list[Meaning]:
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

    return _resolve_wiktionary_meanings(_get_entries(query, code), code)
