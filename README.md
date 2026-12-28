# Vocabuild — Multilingual Word Tutor

Select or double-click a word on any web page to open a contextual dictionary card showing:

- **Contextual sense** (`sense_summary`) in your chosen **Translation language**,
- **Dictionary meanings** from Wiktionary (when targeting English), optional Google Cloud Translate, or the selected model's contextual definition,
- **5 context-matched example sentences** in the detected source language with translations in your chosen language (`en`, `nl`, `de`, `fr`, `es`, `it`, `pt`, `ar`, `zh`, `ru`),
- **Pronunciation** via Google Translate TTS in the detected source language (with local browser voice fallback),
- **Lookup history** (up to 1000 words) in the dashboard.

| Part | Location | Stack | Purpose |
| --- | --- | --- | --- |
| Chrome/Brave MV3 extension | `extension/` | React 18, TypeScript, Vite, CRXJS, MUI v5 | In-page word card, provider routing, popup settings, offscreen TTS |
| Standalone FastAPI backend (optional) | `backend/` | FastAPI, Pydantic v2, httpx | Optional HTTP API (`GET /health`, `POST /lookup`) with in-memory LRU cache |

> **Current mode:** The extension's MV3 service worker calls the selected OpenAI-compatible provider (Groq, a hosted endpoint, or a local endpoint), Wiktionary, and optional Google Cloud Translate directly. The `backend/` FastAPI server is an optional, independently runnable HTTP API for external clients and opt-in live evaluation. Neither path switches providers automatically.

---

## Quick start

**Prerequisites:** Node.js 22+ (CI uses Node 22; local validation used Node 24.22.3), Chrome or Brave 116+, and a compatible model endpoint. Groq and hosted endpoints need an API key; local endpoints can run without one. Python 3.12 is used for the tested backend environment and CI.

### 1. Build and load the extension

```bash
cd extension
npm ci
npm run build   # runs tsc --noEmit && vite build
```

1. Open `chrome://extensions` (or `brave://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select **`extension/dist`**.
3. Open the dashboard **Settings** from the toolbar, choose a provider, its model and base URL, then enter an API key if required. Set **Translation language** (`en`, `nl`, `de`, `fr`, `es`, `it`, `pt`, `ar`, `zh`, `ru`) and save.

For development with HMR, run `npm run dev` in `extension/`.

### 2. Try it

1. Double-click or drag-select a single word on any regular web page.
2. Click the speaker icon next to the word or any example sentence to hear pronunciation in the word's language.
3. Dismiss the card with `Esc`, an outside click, or `X`.
4. Open the popup and choose **Recent lookups** to view previous lookups in the dashboard.

### 3. Optional: Run the FastAPI backend

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt

cp backend/.env.example backend/.env
# Set AI_PROVIDER, AI_MODEL and AI_API_KEY in backend/.env.
# For local, use AI_PROVIDER=local and a local AI_BASE_URL; the key is optional.

cd backend
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

Endpoints: `GET /health`, `POST /lookup`, and interactive docs at `http://127.0.0.1:8000/docs`.

> **Trust boundary:** The optional backend binds to loopback (`127.0.0.1`) for local use only. CORS is not authentication. Do not bind to `0.0.0.0` or expose it beyond the trusted host without setting `BACKEND_API_KEY` (required on `POST /lookup` via `Authorization: Bearer <key>` or `X-API-Key: <key>` while `/health` remains open) and placing TLS, firewall rules, and rate limiting in front of it.

### Direct extension lookup vs optional backend

- **Direct (extension worker):** selections are sanitized according to `sendContext`, then sent to the selected provider endpoint. Wiktionary evidence is fetched with a bounded deadline; Google Translate is used only for its explicitly configured TTS/missing-dictionary roles. No credentials are sent to the optional backend.
- **Optional backend:** run `backend/` when you need the FastAPI `POST /lookup` API for another client or the opt-in live evaluator. The extension does not silently switch to this server when it is offline or when a backend URL is present.

---

## How it works

- **Selection & card UI:** Content script listeners capture a single word, its containing sentence (`Intl.Segmenter`), and ±120 characters of surrounding context, then render `<vocabuild-root>` inside an isolated Shadow DOM.
- **Lookup & caching:** The service worker (`serviceWorker.ts`) checks a 7-day, versioned `chrome.storage.local` cache whose identity includes sanitized context, target language, provider, endpoint, model, contract/prompt versions, effective generation settings, and task (`full`, `core`, or `examples`). On a miss, `lookupDirect()` (`direct.ts`) calls the selected endpoint to auto-detect `source_language`, generates the lexical sense, and translates into `target_lang`. JSON schema mode is used only where supported; every response is checked against the application contract. The default is five examples; opt-in fast mode starts with two and generates the remaining three only through **More examples**. Meanings come from `en.wiktionary.org` (when `target_lang === 'en'`), optional Google Translate v2 as a missing-dictionary fallback, or the selected model's contextual definition.
- **Canonical meaning vs sentence translation:** `lexical` describes the selected unit and its lemma, not the whole phrase. For example, selecting `fortuinlijke` can produce `fortunate`/`lucky`, while the full phrase `minder fortuinlijke` is translated as `less fortunate`; negation and degree modifiers remain in the sentence/example translation. History stores the saved result snapshot so the dashboard can show it without another provider call. Legacy history entries are normalized to stable source/target/sense identities, and legacy `lookup:v2:` cache entries are invalidated once rather than reused.
- **Pronunciation:** `SpeakButton` sends `SPEAK` with the detected `lang` to the service worker, which creates an `offscreen` document (`offscreen.html` + `offscreen.js`). The offscreen player fetches `audio/mpeg` from `https://translate.google.com/translate_tts` (`tl=<lang>`) in ≤180-character chunks and plays them in order, avoiding host-page CSP restrictions. If remote TTS fails, it falls back to an installed browser voice matching `lang` if available.
- **History:** Successful lookups are saved with their `LookupResult` snapshot (IndexedDB with a bounded storage fallback, max 1000 entries) so the dashboard's **Lookup history** page can show saved details without another provider call. Cached popup opens throttle history touches.
- **Daily stories:** Story paragraphs are generated and coverage-repaired before one exercise request is made for the final story. Cached stories are keyed by date, language, level, vocabulary selection/version, provider endpoint, model and generation settings; **Regenerate story** is always explicit.
- **Local diagnostics:** Aggregate request, queue, latency, token, retry, truncation, and cache counters are process-local and contain no prompts, page text, or API keys. The diagnostics preference controls access to the local snapshot; there is no remote telemetry or unmeasured speed/token-savings claim.

---

## Project structure

```text
vocabuild/
├── README.md
├── pytest.ini
├── backend/
│   ├── .env.example
│   ├── requirements.txt
│   ├── requirements-dev.txt
│   ├── main.py                  # FastAPI app, CORS, /health, /lookup
│   ├── models.py                # Pydantic request/response models
│   ├── providers/               # registry and OpenAI-compatible transport
│   ├── services/
│   │   ├── dictionary.py        # bounded Wiktionary evidence
│   │   ├── lookup_cache.py      # process-local TTL/LRU cache
│   │   └── lookup_service.py    # prompt, lexical validation, retry
│   └── tests/
├── extension/
│   ├── e2e/                     # loaded-MV3 Playwright scenarios
│   ├── manifest.config.ts
│   ├── package.json
│   ├── package-lock.json
│   ├── playwright.config.ts
│   ├── public/
│   └── src/
│       ├── background/serviceWorker.ts
│       ├── components/
│       ├── content/
│       └── lib/
├── scripts/
│   ├── benchmark_lookup.ts      # mocked lookup/cache benchmark
│   └── evaluate_lookup.py       # opt-in live backend evaluation
└── shared/
    ├── lookup-evaluation.json
    ├── lookup-prompt.txt
    ├── lookup-schema.json
    └── lookup-version.json
```

---

## Permissions & privacy

- `storage`: `chrome.storage.sync` retains legacy translation-language settings; `chrome.storage.local` retains API keys and the lookup cache. History uses the extension-origin IndexedDB database (`vocabuild-vocab`) with `vocabuild:history` as a bounded fallback, shared by the dashboard and service worker.
- **Lookup cache namespaces:** persistent entries are `lookup:v3:<sha256>` with a 7-day TTL, bounded to 200 entries/2 MiB; `vocabuild:lookup-cache-index` tracks expiry/LRU metadata, and a 50-entry worker-memory cache sits in front. Legacy `lookup:v2:` entries are removed once, with completion recorded in `vocabuild:lookup-cache-v2-migrated`. Wiktionary evidence uses the process-local `wiktionary:1:` namespace (7-day positive/15-minute missing-page TTLs). The optional backend has its own process-local 500-entry TTL/LRU cache, not a Chrome storage namespace. Writing feedback uses `vocabuild:feedback-cache`.
- **Context privacy (`sendContext`):** when off, the worker removes both sentence and surrounding context before provider input and cache identity; the selected word, source-language hint, and target language remain. When on, it sends the NFC-normalized sentence and only non-redundant context. Local card display and saved history are unaffected. Denied text is checked to stay out of provider bodies, diagnostics, cache envelopes, and cache keys.
- **Provider support:** Groq and OpenAI-compatible hosted/local endpoints use the shared chat-completions adapter. Select `groq`, `openai`, or `local` in settings; configure the base URL up to `/v1`, model, and a key for hosted services. Local endpoints must be on a private/local address and need no key unless that endpoint requires one. Hosted and local keys are stored separately. **Save and test connection** sends a short prompt through the selected model's chat route; it does not evaluate vocabulary quality. Anthropic and Google generation are disabled until dedicated adapters exist. Unsupported provider IDs return `provider_unsupported`. Google Translate retains its configured TTS/missing-dictionary roles.
- `offscreen`: plays Google Translate TTS audio in `offscreen.html` so host-page CSPs cannot block playback.
- `host_permissions` (`http://*/*`, `https://*/*`): allows the service worker/offscreen document to call the selected provider, Wiktionary, Google Translate, and a user-configured backend.

---

## Testing and benchmarks

### Extension

Install dependencies and a Chromium build for Playwright, then run the Phase 8 validation sequence from the repository root:

```bash
cd extension
npm ci
npx playwright install --with-deps chromium
npm run typecheck
npm test
npm run check:unused
npm run build
npm run test:e2e
```

`npm run test:e2e` reads the built `dist/` directory, so run `npm run build` first. The loaded-MV3 scenario uses a persistent browser profile and intercepts provider/dictionary HTTPS traffic; it does not need a real Groq key.

Run the reproducible mocked lookup/cache benchmark with:

```bash
cd extension
npm run benchmark:lookup
```

The benchmark reads `shared/lookup-evaluation.json` and reports all ten required scenarios. Its HTTP responses, delays, and token usage are synthetic: it is not a live model latency, token-savings, or semantic-quality measurement. Use the same evaluation dataset for any before/after comparison, and do not describe its results as live-model outcomes.

### Backend (mocked tests)

Create and activate a Python 3.12 virtual environment, then install the tested lock set:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements-dev.txt
```

Both supported import layouts are covered by the root pytest configuration:

```bash
# From the repository root
python -m pytest -q backend/tests

# From the backend working directory used by CI
cd backend
python -m pytest -q
```

These tests mock network services and do not make live provider calls.

### Opt-in live evaluation

Live evaluation is separate from ordinary CI and requires an explicitly running backend and credentials:

```bash
# From the repository root, with the backend running
python scripts/evaluate_lookup.py --base-url http://localhost:8000
```

Without `--base-url`, the evaluator only validates the dataset structure and makes no network calls. Live results must be reported separately from mocked CI and benchmark results.
