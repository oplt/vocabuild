"""Pydantic models shared by the FastAPI routes and services."""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

SOURCE_LANGUAGES = set(
    json.loads(
        (
            Path(__file__).resolve().parent.parent / "shared" / "source-languages.json"
        ).read_text(encoding="utf-8")
    )
)

TargetLang = Literal["en", "nl", "de", "fr", "es", "it", "pt", "ar", "zh", "ru"]

# The five pedagogical example types, in the order the prompt requests them.
# The UI uses these labels and falls back to them when an older cached example
# has no label yet.
DEFAULT_EXAMPLE_LABELS: tuple[str, ...] = (
    "Semantic clarity",
    "Everyday application",
    "Common collocation",
    "Semantic boundaries",
    "Advanced application",
)

MAX_EQUIVALENTS = 4
MAX_CONJUGATIONS = 6
MAX_COLLOCATIONS = 3  # collocations are deliberately prioritised over synonyms
MAX_SYNONYMS = 4
MAX_TERM_CHARS = 120


def _clean_terms(value: Any, *, limit: int) -> list[str]:
    """Trim, de-duplicate and cap a list of short lexical terms.

    Models occasionally return a bare string instead of a one-item array, so a
    string is accepted as a single term. Extras beyond ``limit`` are dropped:
    the prompt already asks for at most ``limit`` relevant items, and keeping
    the first ones is better than failing an otherwise useful lookup.
    """
    if value is None:
        return []
    if isinstance(value, str):
        raw_values: list[Any] = [value]
    elif isinstance(value, (list, tuple)):
        raw_values = list(value)
    else:
        return []

    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in raw_values:
        if not isinstance(raw, str):
            continue
        term = re.sub(r"\s+", " ", raw).strip(" ;,.")
        if not term:
            continue
        term = term[:MAX_TERM_CHARS].rstrip(" ;,.")
        key = term.casefold()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(term)
        if len(cleaned) >= limit:
            break
    return cleaned


class LookupRequest(BaseModel):
    """Body of ``POST /lookup``."""

    model_config = ConfigDict(str_strip_whitespace=True, extra="ignore")

    word: str = Field(min_length=1, max_length=80, examples=["gezellig"])
    # Word-only lookups intentionally have no source sentence.
    sentence: str = Field(
        default="",
        max_length=2000,
        examples=["Het was een gezellige avond met vrienden."],
    )
    context: str = Field(default="", max_length=3000)
    target_lang: TargetLang = Field(default="en", examples=["en"])
    example_count: Literal[2, 5] = 5

    @field_validator("word")
    @classmethod
    def word_must_contain_a_letter(cls, value: str) -> str:
        # Browsers often send typographic apostrophes; Wiktionary titles do not.
        value = value.replace("\u2019", "'").replace("\u2018", "'")
        if not any(character.isalpha() for character in value):
            raise ValueError("word must contain at least one letter")
        return value


class Meaning(BaseModel):
    """One dictionary definition from Wiktionary."""

    model_config = ConfigDict(str_strip_whitespace=True)

    part_of_speech: str = Field(min_length=1, max_length=64)
    definition: str = Field(min_length=1, max_length=1200)
    source: str = Field(min_length=1, max_length=32)
    definition_language: str = Field(default="en", pattern=r"^[a-z]{2}$")


class Example(BaseModel):
    """An example sentence, its translation and its pedagogical focus."""

    model_config = ConfigDict(str_strip_whitespace=True)

    sentence: str = Field(min_length=1, max_length=600)
    translation: str = Field(min_length=1, max_length=600)
    # e.g. "Semantic clarity". Older cached results may not have a label; the
    # backend fills the standard label by position in that case.
    label: str = Field(default="", max_length=64)
    # Optional tense label used when verb examples cover different tenses.
    tense: str = Field(default="", max_length=64)

    @field_validator("tense", mode="before")
    @classmethod
    def normalize_null_tense(cls, value: Any) -> Any:
        # Groq strict schemas represent non-applicable fields as null.
        return "" if value is None else value


class VerbForm(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    label: str = Field(min_length=1, max_length=64)
    form: str = Field(min_length=1, max_length=120)


class WordEntry(BaseModel):
    """AI-generated lexical profile for the word in its sentence context."""

    model_config = ConfigDict(str_strip_whitespace=True, populate_by_name=True)

    #  display label, e.g. "Werkwoord", "Zelfstandig naamwoord".
    part_of_speech: str = Field(min_length=1, max_length=64)
    cefr: str = Field(min_length=2, max_length=2)
    # English grammatical mood for verbs ("indicative", ...) or "" if n/a.
    mood: str = Field(default="", max_length=64)
    #  transitivity label ("onovergankelijk", ...) or "" if n/a.
    transitivity: str = Field(default="", max_length=64)
    #  register label ("neutraal", "informeel", "formeel", ...).
    register_label: str = Field(default="", max_length=64, alias="register")
    # Concise  definition of the contextual sense.
    definition: str = Field(min_length=1, max_length=600)
    # English glosses (en) or simpler paraphrases (nl).
    equivalents: list[str] = Field(default_factory=list)
    # Present singular, past singular, perfect (verbs only; [] otherwise).
    conjugation: list[str] = Field(default_factory=list)
    verb_forms: list[VerbForm] = Field(
        default_factory=list, max_length=MAX_CONJUGATIONS
    )
    collocations: list[str] = Field(default_factory=list)
    synonyms: list[str] = Field(default_factory=list)

    @field_validator("cefr", mode="before")
    @classmethod
    def normalize_cefr(cls, value: Any) -> str:
        match = re.search(r"\b([ABC][12])\b", str(value or "").strip().upper())
        if not match:
            raise ValueError("cefr must be one of A1, A2, B1, B2, C1, C2")
        return match.group(1)

    @field_validator("mood", "transitivity", "register_label", mode="before")
    @classmethod
    def normalize_optional_label(cls, value: Any) -> str:
        if value is None:
            return ""
        return re.sub(r"\s+", " ", str(value)).strip()[:64]

    @field_validator("equivalents", mode="before")
    @classmethod
    def clean_equivalents(cls, value: Any) -> list[str]:
        return _clean_terms(value, limit=MAX_EQUIVALENTS)

    @field_validator("conjugation", mode="before")
    @classmethod
    def clean_conjugation(cls, value: Any) -> list[str]:
        return _clean_terms(value, limit=MAX_CONJUGATIONS)

    @field_validator("collocations", mode="before")
    @classmethod
    def clean_collocations(cls, value: Any) -> list[str]:
        # Hard cap: at most three collocations, the most useful ones first.
        return _clean_terms(value, limit=MAX_COLLOCATIONS)

    @field_validator("synonyms", mode="before")
    @classmethod
    def clean_synonyms(cls, value: Any) -> list[str]:
        return _clean_terms(value, limit=MAX_SYNONYMS)


class LookupResponse(BaseModel):
    """Body returned by ``POST /lookup``."""

    word: str
    lemma: str | None = Field(default=None, max_length=120)
    language: str = "nl"
    meanings: list[Meaning] = Field(default_factory=list)
    examples: list[Example]
    # Extra, backwards-compatible field: the English gloss of the sense used
    # in the user's sentence. The card uses it when Wiktionary has no entry.
    sense_summary: str | None = Field(default=None, max_length=500)
    # Rich contextual profile generated by Groq. Optional so responses/cached
    # data from older backend versions remain valid.
    entry: WordEntry | None = None
    lexical: LexicalSense | None = None
    senseNote: str | None = None
    contractVersion: str | None = None
    promptVersion: str | None = None
    enrichmentStatus: Literal["complete", "incomplete"] = "complete"
    dictionaryRetryAt: float | None = None


class LexicalSense(BaseModel):
    lemma: str = Field(min_length=1, max_length=120)
    unit: str = Field(min_length=1, max_length=120)
    unit_kind: Literal[
        "word", "selected_phrase", "fixed_expression", "separable_verb"
    ] = Field(serialization_alias="unitKind")
    part_of_speech: str = Field(
        min_length=1, max_length=64, serialization_alias="partOfSpeech"
    )
    definition: str = Field(min_length=1, max_length=600)
    equivalents: list[str] = Field(min_length=1, max_length=4)
    candidate_id: str | None = Field(default=None, serialization_alias="candidateId")
    provenance: Literal["dictionary-grounded", "ai-generated"] = "ai-generated"

    @field_validator("equivalents")
    @classmethod
    def validate_equivalents(cls, values: list[str]) -> list[str]:
        if any(
            not item.strip()
            or len(item) > MAX_TERM_CHARS
            or re.search(r"[.!?\n]", item)
            for item in values
        ):
            raise ValueError("equivalents must be short lexical terms")
        return values


class GeneratedEntry(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    cefr: str
    mood: str = Field(default="", max_length=64)
    transitivity: str = Field(default="", max_length=64)
    register_label: str = Field(default="", max_length=64, alias="register")
    conjugation: list[str] = Field(default_factory=list, max_length=MAX_CONJUGATIONS)
    verb_forms: list[VerbForm] = Field(
        default_factory=list, max_length=MAX_CONJUGATIONS
    )
    collocations: list[str] = Field(default_factory=list, max_length=MAX_COLLOCATIONS)
    synonyms: list[str] = Field(default_factory=list, max_length=MAX_SYNONYMS)

    @field_validator("cefr", mode="before")
    @classmethod
    def normalize_cefr(cls, value: Any) -> str:
        return WordEntry.normalize_cefr(value)

    @field_validator("verb_forms", mode="before")
    @classmethod
    def normalize_null_verb_forms(cls, value: Any) -> Any:
        # Groq strict schemas represent non-applicable fields as null.
        return [] if value is None else value

    @field_validator("conjugation", "collocations", "synonyms")
    @classmethod
    def validate_terms(cls, values: list[str]) -> list[str]:
        if any(not item.strip() or len(item) > MAX_TERM_CHARS for item in values):
            raise ValueError("profile terms must be short and nonempty")
        return values


class LookupSenseResponse(BaseModel):
    """Validated lexical response from the model. Provenance is assigned by code."""

    model_config = ConfigDict(str_strip_whitespace=True)

    source_language: str = Field(pattern=r"^[a-z]{2}$")
    lexical: LexicalSense

    @field_validator("source_language")
    @classmethod
    def source_language_must_exist(cls, value: str) -> str:
        if value not in SOURCE_LANGUAGES:
            raise ValueError("unknown source language")
        return value

    sense_note: str = Field(default="", max_length=500)
    entry: GeneratedEntry
    examples: list[Example] = Field(min_length=2, max_length=5)

    @field_validator("examples")
    @classmethod
    def examples_must_be_distinct(cls, examples: list[Example]) -> list[Example]:
        if len(examples) not in (2, 5):
            raise ValueError("examples must contain exactly two or five items")
        normalized = [
            " ".join(unicodedata.normalize("NFC", example.sentence).casefold().split())
            for example in examples
        ]
        if len(set(normalized)) != len(normalized):
            raise ValueError("examples must be different sentences")
        return examples


class HealthResponse(BaseModel):
    """Body returned by ``GET /health``."""

    status: Literal["ok"] = "ok"
    groq_configured: bool
    model: str
