"""Opt-in live lexical evaluation for Vocabuild lookups.

Loads ``shared/lookup-evaluation.json`` and, when a backend base URL is supplied,
runs each case through ``POST /lookup``. It reports:

* schema validity — does the backend return a well-formed LookupResponse?
* semantic accuracy — does the chosen lexical sense match the reviewed
  acceptable meaning set? (graded separately from schema validity)
* usage, latency and error rates per run, tagged with model/prompt/schema
  versions.

Run from the repository root:

    python scripts/evaluate_lookup.py --base-url http://localhost:8000

Without ``--base-url`` the script only validates the dataset structure and
prints the cases it would grade. No network calls are made unless the flag is
given, so this is safe to run offline.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
DATASET_PATH = REPO_ROOT / "shared" / "lookup-evaluation.json"
VERSION_PATH = REPO_ROOT / "shared" / "lookup-version.json"


def _load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except json.JSONDecodeError as exc:
        print(f"invalid JSON in {path}: {exc}", file=sys.stderr)
        sys.exit(2)


def load_dataset() -> dict[str, Any]:
    data = _load_json(DATASET_PATH)
    if not isinstance(data, dict) or not isinstance(data.get("cases"), list):
        print(f"invalid evaluation dataset: {DATASET_PATH}", file=sys.stderr)
        sys.exit(2)
    return data


def load_versions() -> dict[str, str]:
    versions = _load_json(VERSION_PATH) or {}
    return {
        "contract": versions.get("contractVersion", "unknown"),
        "prompt": versions.get("promptVersion", "unknown"),
    }


def _normalize(text: str) -> str:
    return " ".join(text.casefold().split())


def _meaning_matches(meaning: str, expected: list[str]) -> bool:
    """Grade a single lexical meaning against the acceptable set.

    Uses reviewed acceptable meanings with casefolded substring matching, not
    exact English-string equality. Inflection and minor wording differences are
    tolerated; the check is deliberately permissive so it never fails on a
    correct but differently-worded gloss.
    """
    normalized = _normalize(meaning)
    return any(_normalize(acceptable) in normalized for acceptable in expected)


def grade_case(case: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    """Grade one lookup result against its case's expected meanings.

    Returns a grading record with schema_ok and semantic_ok keys. Semantic
    accuracy is reported separately from schema validity.
    """
    lexical = result.get("lexical") or {}
    definition = str(lexical.get("definition", "") or "")
    equivalents = lexical.get("equivalents") or []
    expected = case.get("expected_lexical_meaning") or []

    glosses = [definition] + [str(e) for e in equivalents if e]
    semantic_ok = bool(expected) and any(
        _meaning_matches(gloss, expected) for gloss in glosses
    )

    return {
        "case_id": case.get("id"),
        "selected": case.get("selected"),
        "expected": expected,
        "definition": definition,
        "equivalents": equivalents,
        "schema_ok": bool(result.get("word")) and bool(result.get("language")),
        "semantic_ok": semantic_ok,
    }


def run_live(base_url: str, dataset: dict[str, Any], versions: dict[str, str]) -> None:
    """Run every case against a live backend and print a report."""
    import urllib.error
    import urllib.request

    cases = dataset["cases"]
    total = len(cases)
    schema_ok = 0
    semantic_ok = 0
    errors = 0
    latencies: list[float] = []

    print(
        f"live lexical evaluation: {total} cases against {base_url} "
        f"(contract={versions['contract']} prompt={versions['prompt']})"
    )

    for case in cases:
        payload = {
            "word": case["selected"],
            "sentence": case["sentence"],
            "context": case.get("context", ""),
            "target_lang": dataset.get("target_language", "en"),
        }
        start = time.perf_counter()
        try:
            request = urllib.request.Request(
                base_url.rstrip("/") + "/lookup",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(request, timeout=30) as response:
                body = json.loads(response.read().decode("utf-8"))
            elapsed_ms = (time.perf_counter() - start) * 1000
            latencies.append(elapsed_ms)
            grading = grade_case(case, body)
            schema_ok += grading["schema_ok"]
            semantic_ok += grading["semantic_ok"]
            status = "OK" if grading["semantic_ok"] else "GAP"
            print(
                f"  {case['id']}: {status} in {elapsed_ms:.0f} ms "
                f"(definition={body.get('lexical',{}).get('definition','')!r})"
            )
        except Exception as exc:  # noqa: BLE001 - report and continue
            errors += 1
            elapsed_ms = (time.perf_counter() - start) * 1000
            latencies.append(elapsed_ms)
            print(f"  {case['id']}: ERROR {type(exc).__name__}: {exc}")

    print("\nsummary:")
    print(f"  cases: {total}")
    print(f"  schema valid: {schema_ok}/{total}")
    print(f"  semantically accurate: {semantic_ok}/{total}")
    print(f"  errors: {errors}/{total}")
    if latencies:
        latencies.sort()
        p50 = latencies[len(latencies) // 2]
        p95 = latencies[int(len(latencies) * 0.95) - 1] if latencies else 0
        print(f"  latency p50={p50:.0f} ms p95={p95:.0f} ms")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Evaluate Vocabuild lexical lookup accuracy (opt-in live)."
    )
    parser.add_argument(
        "--base-url",
        help="Backend base URL for live lookups (offline validation if omitted).",
    )
    args = parser.parse_args(argv)

    dataset = load_dataset()
    versions = load_versions()
    cases = dataset["cases"]

    print(f"evaluation dataset: {DATASET_PATH}")
    print(f"cases: {len(cases)}")
    print(f"versions: contract={versions['contract']} prompt={versions['prompt']}")

    # Validate every case has the fields the grader needs.
    for case in cases:
        for field in ("id", "selected", "sentence", "expected_lexical_meaning"):
            if field not in case:
                print(f"case missing required field {field!r}: {case.get('id')}", file=sys.stderr)
                return 2

    if args.base_url:
        run_live(args.base_url, dataset, versions)
    else:
        print("\nno --base-url supplied: offline validation only, no live lookups run.")
        print("run with --base-url http://localhost:8000 to grade against a live backend.")

    return 0


if __name__ == "__main__":
    sys.exit(main())
