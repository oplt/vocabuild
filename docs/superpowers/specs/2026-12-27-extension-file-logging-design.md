# Backend development logging

## Intent

Critical backend operations should be diagnosable during local development without exposing user data. The questions are: which operation failed, what safe error class occurred, and can related retries be correlated?

## Approved approach

Write structured JSON Lines events to `logs.txt` at the repository root from the FastAPI backend. Normal extension lookups are routed through FastAPI so they produce these events. The extension does not write files directly, and there is no log export button, browser storage logger, or backend log-ingestion endpoint.

- Use a thread-safe append-only writer with an optional `VOCABUILD_LOG_FILE` override for tests and local diagnostics.
- Give each event a UTC timestamp, level, stable event name, entry point, correlation ID, status, and only allowlisted safe fields.
- Safe fields are limited to provider/target/source language codes, example and meaning counts, attempt, HTTP status, duration, cache state, and stable error codes.
- Never include raw error messages, prompts, page text, words, URLs, backup file names, credentials, or personal vocabulary data.
- Instrument the `/lookup` request boundary, AI generation and provider attempts, and dictionary request failures. A request-scoped correlation ID connects lookup and AI events; dictionary worker events remain safe when they have no request context.
- Logging failures must not change lookup behavior.

## Alternatives considered

- Extension download/export was rejected because logs are for local development observation only.
- Backend ingestion would require a new authenticated, validated, rate-limited endpoint and was not selected.

## Validation

Test structured event shape, correlation IDs, safe field filtering, lookup/AI/dictionary success and failure instrumentation, and file creation at a test-controlled path. Run the backend suite and inspect an actual generated file for accidental sensitive fields.
