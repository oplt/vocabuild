#!/usr/bin/env bash
# Independent, continue-on-failure quality gate for Vocabuild.
# Run: bash scripts/check-all.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 2

ART="$ROOT/.audit-artifacts/$(date +%Y%m%d-%H%M%S)-$$"
mkdir -p "$ART/logs"

if [[ -x "$ROOT/.venv/bin/python" ]]; then
  PY="$ROOT/.venv/bin/python"
  BIN="$ROOT/.venv/bin"
elif [[ -x "$ROOT/backend/.venv/bin/python" ]]; then
  PY="$ROOT/backend/.venv/bin/python"
  BIN="$ROOT/backend/.venv/bin"
else
  PY="$(command -v python3 || true)"
  BIN=""
fi

EXT="$ROOT/extension"
RESULTS="$ART/results.tsv"
printf 'category\tname\tstatus\tseconds\tlog\n' > "$RESULTS"
failures=0; skips=0; passes=0

run() {
  local category="$1" name="$2"; shift 2
  local slug="${category}-${name}" start=$SECONDS rc status
  slug="${slug//[^a-zA-Z0-9_-]/_}"
  local logfile="$ART/logs/$slug.log"
  printf '\n===== [%s] %s =====\n' "$category" "$name"
  "$@" >"$logfile" 2>&1; rc=$?
  if (( rc == 0 )); then status=PASS; ((passes+=1)); else status=FAIL; ((failures+=1)); fi
  printf '%s: %s (%ss) -> %s\n' "$status" "$name" "$((SECONDS-start))" "$logfile"
  if (( rc != 0 )); then tail -n 25 "$logfile"; fi
  printf '%s\t%s\t%s\t%s\t%s\n' "$category" "$name" "$status" "$((SECONDS-start))" "$logfile" >> "$RESULTS"
  return 0
}

skip() {
  local category="$1" name="$2" reason="$3"
  printf 'SKIP [%s] %s: %s\n' "$category" "$name" "$reason"
  printf '%s\t%s\tSKIP\t0\t%s\n' "$category" "$name" "$reason" >> "$RESULTS"
  ((skips+=1))
}

run_bin() {
  local category="$1" name="$2" executable="$3"; shift 3
  if [[ -n "$executable" && -x "$executable" ]]; then
    run "$category" "$name" "$executable" "$@"
  else
    skip "$category" "$name" "Missing executable ${executable:-<none>}"
  fi
}

run_ext_npm() {
  local category="$1" name="$2" script="$3"
  if [[ ! -d "$EXT/node_modules" ]]; then
    skip "$category" "$name" 'extension/node_modules not installed'
    return
  fi
  if (cd "$EXT" && node -e '
    const scripts = require("./package.json").scripts || {};
    process.exit(Object.prototype.hasOwnProperty.call(scripts, process.argv[1]) ? 0 : 1);
  ' "$script"); then
    run "$category" "$name" bash -c 'cd "$1" && CI=true npm run "$2"' _ "$EXT" "$script"
  else
    skip "$category" "$name" "No extension npm script: $script"
  fi
}

# 1. Backend static checks & tests
run_bin backend ruff-lint "${BIN:+$BIN/ruff}" check backend
run_bin backend ruff-format "${BIN:+$BIN/ruff}" format --check backend
run_bin backend bandit "${BIN:+$BIN/bandit}" -q -r backend -x backend/tests
if [[ -n "$PY" && -x "$PY" ]]; then
  run backend pytest "$PY" -m pytest -q backend/tests --junitxml="$ART/backend-junit.xml"
else
  skip backend pytest 'Python environment missing'
fi

# 2. Extension static checks, tests, and build
run_ext_npm extension typescript typecheck
run_ext_npm extension unused-code check:unused
run_ext_npm extension unit-tests test
run_ext_npm extension production-build build
if [[ "${RUN_E2E:-0}" == 1 && -x "$EXT/node_modules/.bin/playwright" ]]; then
  run_ext_npm extension playwright test:e2e
else
  skip extension playwright 'Set RUN_E2E=1 to run loaded-MV3 Playwright tests'
fi

# 3. Security checks
if command -v npm >/dev/null && [[ -d "$EXT/node_modules" ]]; then
  run security npm-audit bash -c 'cd "$1" && npm audit --audit-level=high' _ "$EXT"
else
  skip security npm-audit 'extension/node_modules missing'
fi
run_bin security pip-audit "${BIN:+$BIN/pip-audit}"
if command -v gitleaks >/dev/null; then
  run security gitleaks gitleaks detect --source . --no-git --redact
else
  skip security gitleaks 'gitleaks not installed'
fi
if command -v trivy >/dev/null; then
  run security trivy-filesystem trivy fs --scanners vuln,misconfig --exit-code 1 --severity HIGH,CRITICAL .
else
  skip security trivy-filesystem 'trivy not installed'
fi

# 4. Machine-readable summary
if [[ -n "$PY" && -x "$PY" ]]; then
  "$PY" - "$RESULTS" "$ART/summary.json" <<'PYCODE' || true
import csv, json, sys
from collections import Counter
with open(sys.argv[1], newline='') as f:
    rows = list(csv.DictReader(f, delimiter='\t'))
counts = Counter(r['status'] for r in rows)
with open(sys.argv[2], 'w') as f:
    json.dump({'totals': dict(counts), 'checks': rows}, f, indent=2)
PYCODE
fi

printf '\n===== FINAL SUMMARY =====\nPASS=%d FAIL=%d SKIP=%d\nResults: %s\n' "$passes" "$failures" "$skips" "$ART"
column -t -s $'\t' "$RESULTS" 2>/dev/null || cat "$RESULTS"
if (( failures > 0 )); then exit 1; fi
if (( skips > 0 )); then echo 'WARNING: Some checks were skipped; this is not a complete release gate.'; exit 2; fi
exit 0
