"""Privacy-safe JSON Lines logging for local backend development."""

from __future__ import annotations

import json
import logging
import math
import os
import re
import threading
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path

DEFAULT_LOG_PATH = Path(__file__).resolve().parent.parent / "logs.txt"
MAX_LOG_BYTES = 5 * 1024 * 1024  # 5 MB
LOG_BACKUP_COUNT = 1
_correlation_id: ContextVar[str | None] = ContextVar(
    "vocabuild_correlation_id", default=None
)
_write_lock = threading.Lock()
_console = logging.getLogger(__name__)
_file_handler: RotatingFileHandler | None = None
_file_handler_path: Path | None = None

# Only these fields may be written. Values must also have a safe shape; this
# prevents an accidentally passed URL, word, or raw error from reaching disk.
_STRING_FIELDS = frozenset(
    {"provider", "target_language", "source_language", "error_code"}
)
_INTEGER_FIELDS = frozenset(
    {"example_count", "meaning_count", "attempt", "http_status"}
)
_FLOAT_FIELDS = frozenset({"duration_ms"})
_BOOLEAN_FIELDS = frozenset({"cache_hit"})
_SAFE_STRING = re.compile(r"^[A-Za-z0-9_.-]{1,128}$")


def _safe_string(value: object) -> str | None:
    if isinstance(value, str) and _SAFE_STRING.fullmatch(value):
        return value
    return None


def _current_correlation_id() -> str:
    # Do not persist an ID in worker threads: later tasks must not inherit it.
    return _correlation_id.get() or uuid.uuid4().hex


@contextmanager
def correlation_context() -> Iterator[str]:
    """Reuse an enclosing ID, or create one for a top-level operation."""
    existing = _correlation_id.get()
    if existing is not None:
        yield existing
        return
    value = uuid.uuid4().hex
    token = _correlation_id.set(value)
    try:
        yield value
    finally:
        _correlation_id.reset(token)


def _safe_fields(fields: dict[str, object]) -> dict[str, object]:
    cleaned: dict[str, object] = {}
    for key, value in fields.items():
        if key in _STRING_FIELDS:
            safe = _safe_string(value)
            if safe is not None:
                cleaned[key] = safe
        elif key in _INTEGER_FIELDS:
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                cleaned[key] = value
        elif key in _FLOAT_FIELDS:
            if (
                isinstance(value, (int, float))
                and not isinstance(value, bool)
                and math.isfinite(value)
                and value >= 0
            ):
                cleaned[key] = round(float(value), 3)
        elif key in _BOOLEAN_FIELDS and isinstance(value, bool):
            cleaned[key] = value
    return cleaned


def _get_file_handler(path: Path) -> RotatingFileHandler | None:
    """Get or create a rotating file handler for the given path."""
    global _file_handler, _file_handler_path
    if _file_handler is not None and _file_handler_path == path:
        return _file_handler
    if _file_handler is not None:
        _file_handler.close()
        _file_handler = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handler = RotatingFileHandler(
            path,
            maxBytes=MAX_LOG_BYTES,
            backupCount=LOG_BACKUP_COUNT,
            encoding="utf-8",
        )
        _file_handler = handler
        _file_handler_path = path
        return handler
    except (OSError, ValueError):
        return None


def log_event(
    event: str,
    *,
    entry_point: str,
    status: str,
    level: str = "info",
    correlation_id: str | None = None,
    **fields: object,
) -> None:
    """Append one safe event without allowing logging to break a lookup."""
    safe_correlation_id = (
        _safe_string(correlation_id) if correlation_id is not None else None
    )
    record = {
        "timestamp": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "level": level,
        "event": event,
        "entry_point": entry_point,
        "correlation_id": safe_correlation_id or _current_correlation_id(),
        "status": status,
        **_safe_fields(fields),
    }
    path = Path(os.getenv("VOCABUILD_LOG_FILE") or DEFAULT_LOG_PATH)
    try:
        with _write_lock:
            handler = _get_file_handler(path)
            if handler is not None:
                handler.emit(
                    logging.LogRecord(
                        name=__name__,
                        level=getattr(logging, level.upper(), logging.INFO),
                        pathname="",
                        lineno=0,
                        msg=json.dumps(
                            record, ensure_ascii=False, separators=(",", ":")
                        ),
                        args=(),
                        exc_info=None,
                    )
                )
    except (OSError, ValueError) as error:
        # Do not include the path or exception message in development logs.
        _console.warning("Development log write failed (%s)", type(error).__name__)
