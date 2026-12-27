"""Keep development log output isolated from the developer's real file."""

from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def isolate_development_logs(tmp_path, monkeypatch):
    monkeypatch.setenv("VOCABUILD_LOG_FILE", str(tmp_path / "logs.txt"))
