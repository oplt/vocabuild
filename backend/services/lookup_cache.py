"""Process-local TTL/LRU lookup cache with one producer per key."""

from __future__ import annotations

import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from concurrent.futures import Future
from typing import TypeVar

T = TypeVar("T")


class LookupCache:
    def __init__(self, max_entries: int = 500) -> None:
        self._entries: OrderedDict[str, tuple[float, T]] = OrderedDict()
        self._pending: dict[str, Future[T]] = {}
        self._lock = threading.Lock()
        self._max_entries = max_entries

    def run(
        self,
        key: str,
        produce: Callable[[], tuple[T, float]],
        wait_timeout: float | None = None,
    ) -> T:
        """Return a fresh copy from a hit or share a complete in-flight miss."""
        with self._lock:
            cached = self._entries.get(key)
            if cached is not None and cached[0] > time.monotonic():
                self._entries.move_to_end(key)
                return cached[1].model_copy(deep=True)
            self._entries.pop(key, None)
            existing = self._pending.get(key)
            if existing is None:
                pending: Future[T] = Future()
                self._pending[key] = pending
                owner = True
            else:
                pending = existing
                owner = False

        if not owner:
            return pending.result(timeout=wait_timeout).model_copy(deep=True)

        try:
            value, ttl = produce()
            stored = value.model_copy(deep=True)
            with self._lock:
                if ttl > 0:
                    self._entries[key] = (time.monotonic() + ttl, stored)
                    self._entries.move_to_end(key)
                    while len(self._entries) > self._max_entries:
                        self._entries.popitem(last=False)
            pending.set_result(stored)
            return value.model_copy(deep=True)
        except BaseException as error:
            pending.set_exception(error)
            raise
        finally:
            with self._lock:
                if self._pending.get(key) is pending:
                    del self._pending[key]

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
