"""Privacy and file-format tests for backend development logging."""

from __future__ import annotations

from datetime import datetime
import importlib
import json

import pytest


def _load_logger():
    try:
        return importlib.import_module("log_events")
    except ModuleNotFoundError as error:
        if error.name == "log_events":
            pytest.fail("Backend log_events module is missing")
        raise


def _read_events(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def test_log_event_writes_structured_json_lines(tmp_path, monkeypatch):
    logger = _load_logger()
    path = tmp_path / "logs.txt"
    monkeypatch.setenv("VOCABUILD_LOG_FILE", str(path))

    logger.log_event(
        "lookup_succeeded",
        entry_point="main.lookup",
        status="success",
        correlation_id="corr-123",
        target_language="en",
        example_count=5,
        attempt=1,
        duration_ms=12.5,
    )
    logger.log_event(
        "lookup_succeeded",
        entry_point="main.lookup",
        status="success",
        correlation_id="corr-123",
        target_language="en",
        example_count=5,
    )

    events = _read_events(path)
    assert len(events) == 2
    event = events[0]
    assert event["event"] == "lookup_succeeded"
    assert event["entry_point"] == "main.lookup"
    assert event["correlation_id"] == "corr-123"
    assert event["status"] == "success"
    assert event["level"] == "info"
    assert event["target_language"] == "en"
    assert event["example_count"] == 5
    assert event["attempt"] == 1
    assert event["duration_ms"] == 12.5
    assert datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")).tzinfo is not None


def test_correlation_context_links_nested_events(tmp_path):
    logger = _load_logger()
    path = tmp_path / "logs.txt"

    with logger.correlation_context() as correlation_id:
        assert correlation_id
        logger.log_event(
            "ai_generation_succeeded",
            entry_point="lookup_service.generate_examples",
            status="success",
        )
        logger.log_event(
            "lookup_succeeded",
            entry_point="main.lookup",
            status="success",
        )

    events = _read_events(path)
    assert [event["correlation_id"] for event in events] == [correlation_id, correlation_id]


def test_nested_correlation_context_reuses_existing_id(tmp_path):
    logger = _load_logger()

    with logger.correlation_context() as outer:
        with logger.correlation_context() as inner:
            assert inner == outer


def test_events_outside_context_do_not_reuse_worker_correlation(tmp_path):
    logger = _load_logger()
    path = tmp_path / "logs.txt"

    logger.log_event(
        "dictionary_request_failed",
        entry_point="dictionary._fetch_wiktionary_sections",
        status="error",
    )
    logger.log_event(
        "dictionary_request_failed",
        entry_point="dictionary._fetch_wiktionary_sections",
        status="error",
    )

    events = _read_events(path)
    assert events[0]["correlation_id"] != events[1]["correlation_id"]


def test_log_event_filters_sensitive_fields_and_values(tmp_path, monkeypatch):
    logger = _load_logger()
    path = tmp_path / "logs.txt"
    monkeypatch.setenv("VOCABUILD_LOG_FILE", str(path))

    logger.log_event(
        "ai_generation_failed",
        entry_point="lookup_service.generate_examples",
        status="error",
        correlation_id="corr-safe",
        target_language="en",
        word="private-word",
        sentence="private sentence",
        url="https://example.com/private",
        error_message="raw secret failure",
        provider="https://user:password@example.com",
    )

    raw = path.read_text(encoding="utf-8")
    event = _read_events(path)[0]
    assert "private-word" not in raw
    assert "private sentence" not in raw
    assert "example.com" not in raw
    assert "raw secret failure" not in raw
    assert "password" not in raw
    assert "word" not in event
    assert "sentence" not in event
    assert "url" not in event
    assert "error_message" not in event
    assert "provider" not in event
    assert event["target_language"] == "en"
