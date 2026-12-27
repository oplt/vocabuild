# Verb tense examples and forms

## Intent

When the looked-up unit is a verb, each of the five word-card examples should demonstrate a different tense. The card should also show a few important verb forms in small text directly below the meaning.

## Approved approach

Extend the existing lookup response with optional structured data rather than making a second AI request:

- Add optional `verb_forms` entries with `label` and `form` to the lexical entry.
- Add an optional `tense` label to each example.
- For verbs, prefer present, past, present perfect, past perfect, and future examples, with distinct tenses across all five; use another genuine tense when one is not natural in the source language.
- For the fast 2+3 flow, request complementary tenses and provide the existing examples to the additional-example generator.
- Render verb forms beneath Meaning and small tense captions above examples.
- Keep fields optional for non-verbs and older cached responses. Bump the lookup contract and prompt versions so stale responses regenerate.

## Alternatives considered

- A separate conjugation/examples request would add latency, cost, and failure paths.
- Local conjugation rules would be fast but unreliable across the supported languages and would add dependency and maintenance work.

## Constraints

Preserve the existing lexical sense, translations, example count, provider behavior, backward compatibility, and non-verb output. Do not include credentials or settings in lookup data. Validate provider output and keep malformed responses on the existing retry/error path.

## Validation

Add focused tests for schema normalization, verb and non-verb prompts, fast additional examples, and word-card rendering. Run frontend and backend tests, typecheck/build, and inspect the rendered card.
