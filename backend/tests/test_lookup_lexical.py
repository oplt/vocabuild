"""Canonical lexical validation shared in intent with the extension normalizer."""

import pytest
from models import LookupSenseResponse
from pydantic import ValidationError
from services.lookup_service import _validate_examples


def payload():
    return {
        "source_language": "nl",
        "lexical": {
            "lemma": "fortuinlijk",
            "unit": "fortuinlijk",
            "unit_kind": "word",
            "part_of_speech": "adjective",
            "definition": "fortunate",
            "equivalents": ["fortunate", "lucky"],
            "candidate_id": None,
        },
        "sense_note": "Minder modifies the word.",
        "entry": {
            "cefr": "B2",
            "mood": "",
            "transitivity": "",
            "register": "neutral",
            "conjugation": [],
            "collocations": [],
            "synonyms": [],
        },
        "examples": [
            {
                "sentence": f"Minder fortuinlijke leerling {i} krijgt steun.",
                "translation": f"Less fortunate student {i} gets support.",
            }
            for i in range(5)
        ],
    }


def test_original_sentence_is_allowed_and_canonical_meaning_is_separate():
    value = LookupSenseResponse.model_validate(payload())
    assert (
        _validate_examples(value, original_sentence=value.examples[0].sentence) is value
    )
    assert value.lexical.equivalents == ["fortunate", "lucky"]


@pytest.mark.parametrize(
    "field,value",
    [("source_language", "bad"), ("source_language", "NL"), ("source_language", "zz")],
)
def test_invalid_language_rejected(field, value):
    data = payload()
    data[field] = value
    with pytest.raises(ValidationError):
        LookupSenseResponse.model_validate(data)


def test_duplicate_examples_and_invented_candidate_rejected():
    data = payload()
    data["examples"][1] = data["examples"][0]
    with pytest.raises(ValidationError):
        LookupSenseResponse.model_validate(data)
    data = payload()
    data["lexical"]["candidate_id"] = "invented"
    with pytest.raises(ValueError):
        _validate_examples(
            LookupSenseResponse.model_validate(data), original_sentence=""
        )
