import pytest
from pydantic import ValidationError
from models import LookupRequest


def test_lookup_normalizes_apostrophe():
    req = LookupRequest(word="l’amour", sentence="l’amour", target_lang="en")
    assert req.word == "l'amour"


def test_lookup_rejects_nonletters():
    with pytest.raises(ValidationError):
        LookupRequest(word="123", sentence="123")


def test_lookup_rejects_unknown_language():
    with pytest.raises(ValidationError):
        LookupRequest(word="hello", sentence="hello", target_lang="xx")
