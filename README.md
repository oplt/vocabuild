# Vocabuild — Dutch Word Tutor

Select or double-click a Dutch word on any web page and Vocabuild shows a contextual “dictionary card” for that word in that sentence:

- a header with the word, CEFR level/mood badge and Dutch metadata (`Werkwoord · onovergankelijk · neutraal`),
- **Betekenis** — a concise Dutch definition, English glosses (or simpler Dutch paraphrases), plus `Vervoeging`, `Synoniemen` and up to three `Woordcombinaties` (collocations),
- its dictionary meaning(s) (Wiktionary, with an optional Linguin fallback) as source/fallback,
- **five new, context-matched Dutch example sentences** (B1–C1) with translations into **English (`en`)** or **Dutch (`nl`)**, as selected in the popup settings.

The project contains two parts:

| Part | Location | Stack |
| --- | --- | --- |
| Chrome/Brave MV3 extension | `extension/` | React 18, TypeScript (strict), Vite, CRXJS, MUI v5, Lucide |
| Local FastAPI backend | `backend/` | FastAPI, Pydantic v2, Groq SDK, httpx, python-dotenv |

The Groq API key lives **only on the backend**; the extension talks to FastAPI.

---

## Quick start

**Prerequisites:** Python 3.10+ (tested on 3.12), Node.js 18+ (tested on 24), Google Chrome or Brave 116+, and a [Groq API key](https://console.groq.com/keys).

### 1. Start the backend

From the repository root:

```bash
python3 -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r backend/requirements.txt

cp backend/.env.example backend/.env
# Edit backend/.env and set GROQ_API_KEY=gsk_...

cd backend
uvicorn main:app --reload --port 8000
```

The API is now at `http://localhost:8000` (interactive docs at `/docs`).

Alternative from the repository root (with the virtualenv activated):

```bash
uvicorn backend.main:app --reload --port 8000
```

Check that it is alive:

```bash
curl -s http://localhost:8000/health
# {"status":"ok","groq_configured":true,"model":"openai/gpt-oss-120b"}
```

> If `groq_configured` is `false`, `GROQ_API_KEY` is missing from `backend/.env` or the environment. Lookups will return `503` with code `groq_not_configured`.

### 2. Build and load the extension

```bash
cd extension
npm install
npm run build                        # runs tsc --noEmit && vite build
```

Then in Chrome or Brave:

1. Open `chrome://extensions` (or `brave://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select **`extension/dist`** (not `extension/`).
4. Pin **Vocabuild** and click its icon to open the settings popup.

For development with HMR, run `npm run dev` in `extension/` (Vite serves on `:5173`) and load `extension/dist` as the unpacked extension. `npm run build` produces the standalone production build in `extension/dist`.

### 3. Try it

1. Open any page containing Dutch text.
2. **Double-click** a Dutch word, or drag-select a single word.
3. The floating card shows a skeleton/spinner, then the contextual word card: overline + CEFR/mood badge, word + metadata, **Betekenis** with the Dutch definition and translation line, lexical rows (`Vervoeging`, `Synoniemen`, `Woordcombinaties`), and **Contextuele voorbeelden** with five numbered examples and their translations/paraphrases. Long cards scroll inside the card.
4. Click the speaker icon next to the word or any example to hear its Dutch pronunciation. A spinner shows while playing; clicking another speaker icon stops the current clip and plays the new one.
5. Dismiss it with `Esc`, by clicking outside, or with the `X` button.

The popup lets you choose the default translation language (English or Dutch), change the backend base URL, save settings, and run **Test connection** (`GET /health`). Settings are stored in `chrome.storage.sync` and are used as the initial target language for new lookups.

A **History** button sits beside **Test connection**. It opens a right-side **History** drawer on the active web page listing up to **1000** successfully looked-up words, newest first, as words only. Clicking a word in the drawer shows that lookup's exact **Contextual word lookup** card beside the drawer; **Clear history** removes the saved history. History is stored only in this browser via `chrome.storage.local`.

---

## Environment variables (`backend/.env`)

Start from [`backend/.env.example`](backend/.env.example). Real environment variables take precedence over `.env`.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `GROQ_API_KEY` | **Yes** | — | Groq API key used to generate the sense summary and examples. |
| `GROQ_MODEL` | No | `openai/gpt-oss-120b` | Groq chat model. `openai/gpt-oss*` models use strict JSON schema mode with low reasoning effort; other models use JSON object mode. Groq retires models over time (for example `llama-3.3-70b-versatile` is no longer available on all accounts); set this to a model ID currently listed for your account at [console.groq.com/docs/models](https://console.groq.com/docs/models). |
| `GROQ_MAX_TOKENS` | No | `2048` | Max completion tokens, including reasoning tokens (clamped to 400–4096). |
| `GROQ_TEMPERATURE` | No | `0.4` | Sampling temperature (clamped to 0–2). |
| `GROQ_BASE_URL` | No | Groq default | Override the Groq API base URL (proxy, gateway, or local mock server). Leave empty for real Groq. |
| `LINGUIN_API_KEY` | No | — | Enables the Linguin dictionary fallback, used only when Wiktionary has no Dutch meaning for the word. |
| `LINGUIN_API_URL` | No | `https://api.linguin.co/v1/dictionary` | Linguin dictionary endpoint. Supports `{word}`/`{lang}` placeholders; otherwise `?lang=nl&word=<word>` is appended. |
| `WIKTIONARY_USER_AGENT` | No | `Vocabuild/1.0 (…)` | Descriptive User-Agent for Wikimedia requests. |
| `CORS_ORIGINS` | No | `*` | Comma-separated web origins allowed by CORS, or `*`. Chrome extension origins are always allowed (see [CORS](#cors-notes)). |
| `LOG_LEVEL` | No | `INFO` | `DEBUG`, `INFO`, `WARNING`, or `ERROR`. |

---

## API

### `GET /health`

```bash
curl -s http://localhost:8000/health
```

```json
{
  "status": "ok",
  "groq_configured": true,
  "model": "openai/gpt-oss-120b"
}
```

### `POST /lookup`

Request body:

| Field | Type | Rules |
| --- | --- | --- |
| `word` | string | 1–80 chars, must contain at least one letter. |
| `sentence` | string | 1–2000 chars; the sentence where the word appeared. |
| `context` | string | Optional, ≤ 3000 chars (surrounding text); defaults to `""`. |
| `target_lang` | `"en"` \| `"nl"` | Translation language; defaults to `"en"`. |

```bash
curl -s -X POST http://localhost:8000/lookup \
  -H 'Content-Type: application/json' \
  -d '{
    "word": "gezellig",
    "sentence": "Het was een gezellige avond met vrienden.",
    "context": "Het was een gezellige avond met vrienden. We aten en praatten tot laat.",
    "target_lang": "en"
  }'
```

Example response (Groq output is non-deterministic; `meanings` come from Wiktionary and `entry`/`examples` from Groq):

```json
{
  "word": "volstaan",
  "language": "nl",
  "meanings": [
    {
      "part_of_speech": "verb",
      "definition": "to suffice",
      "source": "wiktionary"
    }
  ],
  "examples": [
    {
      "label": "Semantic clarity",
      "dutch": "Een korte uitleg volstaat; we hoeven geen lang verslag te schrijven.",
      "translation": "A short explanation is enough; we do not need to write a long report."
    },
    {
      "label": "Everyday application",
      "dutch": "Voor de meeste taken volstaat één keer per week schoonmaken.",
      "translation": "For most tasks, cleaning once a week is sufficient."
    },
    {
      "label": "Common collocation",
      "dutch": "Zonder bewijsstukken volstaat een korte verklaring niet voor de aanvraag.",
      "translation": "Without supporting documents, a short statement is not sufficient for the application."
    },
    {
      "label": "Semantic boundaries",
      "dutch": "Deze korte versie voldoet, maar uitgebreidere uitleg is niet nodig.",
      "translation": "This short version suffices, but a more extensive explanation is not needed."
    },
    {
      "label": "Advanced application",
      "dutch": "Voor de aanvraag volstaat een digitale kopie van uw identiteitsbewijs.",
      "translation": "For the application, a digital copy of your ID is sufficient."
    }
  ],
  "sense_summary": "to be enough / to suffice — no more is needed for a particular purpose",
  "entry": {
    "part_of_speech": "Werkwoord",
    "cefr": "B2",
    "mood": "indicative",
    "transitivity": "onovergankelijk",
    "register": "neutraal",
    "definition": "Genoeg zijn voor een bepaald doel; niet meer nodig hebben.",
    "equivalents": ["to suffice", "to be sufficient", "to be enough"],
    "conjugation": ["volstaat", "volstond", "heeft volstaan"],
    "collocations": ["niet volstaan", "op zich volstaan", "volstaan om"],
    "synonyms": ["voldoende zijn", "genoeg zijn"]
  }
}
```

For Dutch translations, send `"target_lang": "nl"`; `entry.equivalents` and each `examples[].translation` are then written in simpler Dutch as a paraphrase. (The example sentences themselves are always Dutch; English is the default.)

Response fields:

- `word` — the requested word.
- `language` — always `"nl"` (the source language).
- `meanings` — up to four `{part_of_speech, definition, source}` objects from Wiktionary/Linguin, or `[]` when no dictionary entry was found.
- `examples` — exactly five `{label, dutch, translation}` objects in the pedagogical order above. Extra valid items from the model are trimmed to five; a missing label is filled by position.
- `sense_summary` — a short English gloss of the sense used in the supplied sentence (always returned).
- `entry` — the contextual lexical profile generated by Groq (always returned by the current backend; optional in the `LookupResponse` model for backwards-compatible cached data):
  - `part_of_speech` — Dutch category label (`Werkwoord`, `Zelfstandig naamwoord`, `Bijvoeglijk naamwoord`, …)
  - `cefr` — predicted CEFR level of the lexical unit (`A1`–`C2`)
  - `mood` — verb mood in the original sentence (`indicative`, `subjunctive`, `imperative`, `infinitive`, `participle`), or `""` for non-verbs
  - `transitivity` — `onovergankelijk`, `overgankelijk`, `wederkerend` or `koppelwerkwoord` for verbs, otherwise `""`
  - `register` — Dutch register label such as `neutraal`, `informeel`, `formeel`
  - `definition` — concise Dutch definition of the contextual sense for a B1–B2 learner
  - `equivalents` — up to four short glosses in the target language (English or simpler Dutch)
  - `conjugation` — up to three Dutch forms `[present singular, past singular, perfect]`, or `[]` for non-verbs
  - `collocations` — up to three frequent word combinations for this sense, prioritised over synonyms
  - `synonyms` — up to four short Dutch synonyms sharing the contextual sense/register

#### Dictionary lookup

1. Wiktionary REST API: `https://en.wiktionary.org/api/rest_v1/page/definition/{word}`, reading only the Dutch (`nl`) section.
2. If the exact title is missing, a lowercase title is tried (for example `Gezellig` → `gezellig`).
3. HTML/style/script markup is stripped and entities are decoded; definitions are whitespace-normalized and shortened to roughly 600 characters; at most four meanings are returned.
4. Form-of definitions are resolved back to their lemma where possible (for example `gezellige` → `gezellig`, `liep` → `lopen`), while keeping the part of speech of the selected form.
5. If Wiktionary yields nothing and `LINGUIN_API_KEY` is set, Linguin is queried as a fallback. Linguin's response shape is parsed flexibly from common keys (`meanings`, `definitions`, `results`, `data`, …).
6. Any dictionary failure is logged and treated as “no meanings”. It never blocks Groq from producing examples.

#### Groq generation

- System prompt: a senior Dutch tutor for contextual vocabulary acquisition (Standard Dutch with awareness of Flemish usage). It requests exactly five examples in the order *Semantic clarity (B1)*, *Everyday application (B1–B2)*, *Common collocation (B2)*, *Semantic boundaries (B2)*, *Advanced application (B2–C1)*; quality rules; translations; and the `entry` lexical profile (including “prioritise collocations over isolated synonyms” and at most three collocations relevant to this contextual sense). For `target_lang` = `nl`, the translation rule asks for a simpler Dutch paraphrase instead of English.
- User message format: JSON `{"word": "...", "sentence": "..."}` plus optional `"context": "..."` when helpful. The target language is carried by the system prompt, not the user JSON.
- Request options:
  - `openai/gpt-oss*` models (the default): strict `response_format` JSON schema for the `sense_summary` / `entry` / `examples` shape, plus `extra_body={"reasoning_effort": "low", "include_reasoning": false}`.
  - Other models: `response_format={"type": "json_object"}`.
  - `temperature` and `max_completion_tokens` from env; per-attempt HTTP timeout **9 s**; one network call per attempt.
- The parsed JSON must contain a non-empty `sense_summary` and `part_of_speech`, a complete `entry`, and exactly five distinct examples with non-empty Dutch/translation and a label (the backend fills the standard label by position if omitted). None may repeat the original sentence (ignoring case/whitespace/trailing punctuation).
- If parsing or validation fails, the backend makes **one corrective retry** that appends the model's previous answer and a corrective user message explaining the problem. If the second attempt is also unusable, the API returns `502 generation_failed`.
- Prompt, completion, and total token usage are logged for every Groq call (`groq usage … prompt_tokens=… completion_tokens=… total_tokens=…`).

#### Errors

Groq-related failures return an HTTP status with a structured detail:

```json
{
  "detail": {
    "code": "rate_limited",
    "message": "Groq rate limit reached. Wait a moment and try again."
  }
}
```

| HTTP | `code` | When |
| --- | --- | --- |
| `422` | — (FastAPI validation list) | Invalid request body (missing fields, word too long, unsupported `target_lang`, …). |
| `429` | `rate_limited` | Groq rate limit. Groq's `Retry-After` header is forwarded when present. |
| `503` | `groq_not_configured` | `GROQ_API_KEY` is not set. |
| `503` | `groq_auth_failed` | Groq rejected the API key (401/403). |
| `504` | `groq_unreachable` | The Groq request timed out. |
| `502` | `groq_unreachable` | Network error reaching Groq. |
| `502` | `generation_failed` | Groq rejected the request/model, or two attempts produced unusable output. |

### `GET /docs`

FastAPI's built-in Swagger UI is available at `http://localhost:8000/docs`.

---

## CORS notes

The browser extension's service worker calls the backend from its extension origin (`chrome-extension://<32-character-id>`). The backend configures `CORSMiddleware` as follows:

- `CORS_ORIGINS=*` (default, convenient for local development): any origin is allowed.
- `CORS_ORIGINS=https://app.example,https://staging.example`: only those web origins are allowed. Use a comma-separated list of scheme + host (+ port), without trailing slashes.
- Chrome extension origins matching `chrome-extension://[a-p]{32}` are **always** allowed via `allow_origin_regex`, even when `CORS_ORIGINS` restricts web origins.
- Allowed methods: `GET`, `POST`, `OPTIONS`; allowed headers: `*`; credentials are disabled (the API uses no cookies or auth headers from the browser).

The extension sends JSON (`Content-Type: application/json`) to `POST /lookup` and `GET /health`. If you put FastAPI behind a reverse proxy that adds its own CORS headers, remove one set to avoid duplicate `Access-Control-Allow-Origin` values. CORS is a browser-side policy: `curl` is unaffected by it.

---

## Caching

Two independent cache layers exist:

### 1. Extension cache — `chrome.storage.local`

- Key: `` `${word.trim()}|${sentence.trim()}|${targetLang}` `` (exactly: word + sentence + target language).
- Value: `{ data: LookupResult, cachedAt: epochMs, expiresAt: cachedAt + 7 days }`.
- TTL: **7 days**. Expired entries are removed when read and pruned on browser startup / extension install.
- Cache hits are returned immediately by the service worker without calling FastAPI; the card shows a **Cached** chip.
- Errors (offline, timeout, 429, 5xx, malformed responses) are never cached.
- Storage read/write failures are logged and ignored so a lookup still succeeds.
- A different target language produces a different cache entry and a fresh lookup.

### 2. Backend cache — in-memory LRU

- Key: `` `${word.strip().casefold()}|${sha256(sentence.strip())[:16]}|${target_lang}` ``.
- Capacity: **500** entries (least-recently-used evicted first), thread-safe `OrderedDict`.
- Process memory only: cleared on restart, no TTL. Prevents duplicate Groq calls when the same lookup reaches the backend repeatedly.
- Cache hits and misses are logged with timings.

---

## Lookup history

The **History** button in the popup asks the active page's content script to open an in-page, right-side **History** drawer in its own Shadow DOM overlay. The list is backed by `chrome.storage.local` under the key `vocabuild:history` (separate from cache entries).

- Each entry is `{ word, targetLang, lookedUpAt, result? }`: the word, the target language used for that lookup, the timestamp in epoch ms, and a validated snapshot of the successful `LookupResult` (meanings, definitions, examples, sense summary, and entry metadata) so clicking the word can replay the exact card content. Page sentences and surrounding context are **not** stored; only the current word and generated result snapshot are kept.
- Entries are recorded after a lookup succeeds — both fresh backend lookups and cache hits. Failed, offline, or rate-limited lookups are not recorded.
- Newest entries are first. Looking up a word again moves it to the top instead of adding a duplicate; words are compared case-insensitively with the Dutch locale (`nl-NL`).
- History is capped at **1000 words**. Recording a new word when the list is full drops the oldest entry.
- The drawer lists **only words** (no language badges or timestamps). Clicking a word displays its exact **Contextual word lookup** card to the left of the drawer without making a new backend/Groq call. Entries written by older versions without a snapshot fall back to a fresh lookup and save the resulting snapshot. Closing the card with `X` or `Esc` leaves the drawer open; clicking outside the drawer or pressing `Esc` when no card is open closes the drawer (with its card).
- The list lives only in this browser profile (not synced), updates live in an open drawer through `chrome.storage.onChanged`, and is removed by **Clear history** (or the trash button in the drawer), which deletes the `vocabuild:history` key and closes any open history card. A full list of 1000 snapshots is roughly 2 MB, well within the default 10 MB `chrome.storage.local` quota.
- Storage write failures are logged and never fail the lookup itself; if saving snapshots exceeds the quota, the extension retries by saving metadata-only entries.

---

## How the extension works

### Selection and sentence capture

- Content script listeners (`mouseup` and `dblclick`, capture phase) accept only a **single word** matching `^[A-Za-zÀ-ÿ'-]+$` that contains at least one letter. Multi-word or empty selections are ignored.
- The containing sentence is located with `Intl.Segmenter('nl', { granularity: 'sentence' })` (with punctuation fallback), and a context window of roughly **±120 characters** around the selected word is captured.
- A duplicate `mouseup` + `dblclick` pair for the same word within 900 ms reuses the existing card instead of remounting it.
- The card follows the selected word on scroll/resize; if the word leaves the viewport, the card hidden state is applied and it reappears when scrolled back into view.

### Shadow DOM card

- The card is mounted in a custom element host `<vocabuild-root>` with an **open Shadow DOM** and `all: initial`, `position: fixed`, full-viewport overlay, `pointer-events: none`, and `z-index: 2147483647`.
- Emotion styles are inserted into the Shadow DOM through `createCache({ container: shadowRoot })` + `CacheProvider`, so page CSS and MUI styles cannot leak into each other. MUI portals are not used inside the card.
- Card width is capped at **360px**; placement prefers below the selection, flips above when there is no room, otherwise uses the roomier side with an internal scroll area. The header stays fixed while the body scrolls.
- Design: warm paper card with a 3px gradient accent, **CONTEXTUAL WORD LOOKUP** overline, CEFR/mood badge (for example `B2 · indicative`), serif word title with listen button, Dutch metadata line (`Werkwoord · onovergankelijk · neutraal`), **Betekenis** section with the Dutch definition + translation line, compact `Vervoeging` / `Synoniemen` / `Woordcombinaties` rows, and **Contextuele voorbeelden** with five numbered examples. Each example shows its highlighted Dutch sentence with a speaker button beside it and its translation/paraphrase below; there is no pedagogical label above it. The card has no in-card language toggle or translation visibility checkbox; the target language (`en` or `nl`) comes from the popup settings when the lookup opens.
- States:
  - **Loading:** MUI skeleton + role `status` message, with the contextual header visible.
  - **Success:** optional `AI-inferred sense` chip (when Wiktionary has no entry) and `Cached` chip, plus all contextual fields above.
  - **Error:** MUI `Alert` in the same card shell. Offline/network failures use severity `error`; rate limits use severity `warning`. Every error offers a retry button with `RefreshCw`; while retrying, the error card stays mounted and the button shows a spinner.
- When `meanings` is empty, the card shows an `AI-inferred sense` chip and a muted “AI-inferred meaning” callout with `sense_summary`. When Wiktionary meanings exist, the Betekenis section shows `from Wiktionary` attribution; older cached results without `entry` fall back to the dictionary definitions/examples.

### Pronunciation

- Speaker buttons appear on the word title and on every example sentence. They pronounce the Dutch text only (never translations).
- **Native path:** if the browser exposes an installed Dutch (`nl-*`) speech voice, `SpeakButton` (via `src/lib/tts.ts`) uses the Web Speech API locally. If speech does not start within 1 s or errors, it falls back automatically.
- **Fallback path:** Chromium/Brave on Linux often has no speech voices at all. The content script then asks the service worker (`SPEAK_DUTCH`), which creates a single offscreen document (`public/offscreen.html` + `public/offscreen.js`) with the `AUDIO_PLAYBACK` reason. The offscreen player fetches Dutch audio from Google Translate TTS, splits long sentences into ≤180-character chunks, and plays them in order. Because playback runs in the offscreen extension document, it is not blocked by a host page's CSP (`media-src`/`connect-src`/`script-src`).
- Starting another pronunciation stops the previous one. While playing, the button shows a spinner (`aria-busy="true"`); if both native speech and remote audio fail, it briefly shows a `VolumeX` error state and an explanatory tooltip instead of failing silently.
- Remote pronunciation requires network access to `translate.google.com`; text is sent only when the user clicks a speaker icon.

### Messages

| Sender → receiver | Message | Response |
| --- | --- | --- |
| Content script → service worker | `{ type: "LOOKUP", word, sentence, context, targetLang }` | `{ ok: true, ...LookupResult, cached: boolean }` or `{ ok: false, error: { code, message, status?, retryAfterSeconds? } }` |
| Popup → service worker | `{ type: "TEST_CONNECTION", apiBaseUrl? }` | `{ ok: true, status, groq_configured?, model? }` or `{ ok: false, error }` |
| Popup → service worker | `{ type: "OPEN_HISTORY_DRAWER" }` | `{ ok: true }` or `{ ok: false, error: { code, message } }`; the worker forwards the request to the active tab |
| Service worker → content script | `{ type: "OPEN_HISTORY_DRAWER" }` | `{ ok: true }` after mounting the right-side history drawer, or `{ ok: false, error }` |
| Content script → service worker | `{ type: "SPEAK_DUTCH", text }` | `{ ok: true }` after playback finishes, or `{ ok: false, error: { code, message } }` |
| Content script → service worker | `{ type: "STOP_SPEAK_DUTCH" }` | `{ ok: true }` (used when switching from remote audio to a native voice) |
| Service worker → offscreen document | `{ type: "OFFSCREEN_SPEAK_DUTCH", text }`, `{ type: "OFFSCREEN_STOP_SPEAK" }` | `{ ok: true }` or `{ ok: false, error }` |

The service worker validates message shapes, caps input lengths, and returns `true` from the async `onMessage` listener so responses are delivered.

### Popup

- Target language: MUI `TextField select` with `en` and `nl`.
- Backend base URL: validated and normalized (`localhost:8000` becomes `http://localhost:8000`).
- **Save settings** stores `{ targetLang, apiBaseUrl }` in `chrome.storage.sync`.
- **Test connection** sends `TEST_CONNECTION`; the worker calls `GET {apiBaseUrl}/health` and the popup shows success (including model name) or an error/warning if Groq is not configured.
- **History** sits directly beside **Test connection**. It sends `OPEN_HISTORY_DRAWER`; the worker locates the active tab and forwards the message to its content script, then the popup closes. If the active tab cannot host the drawer (for example a browser-internal page or an unrestored tab), the popup shows an error. The right-side drawer lists only words and clicking one replays its stored card snapshot.

### Error messages and timeouts

All extension network calls use a **20 second** timeout (`REQUEST_TIMEOUT_MS`) and `cache: 'no-store'`. The backend gives each Groq attempt a 9 s timeout, so its single retry can fit inside the extension timeout.

| Situation | Message shown |
| --- | --- |
| Backend unreachable (`fetch` fails) | `Backend offline — is FastAPI running on :8000?` |
| Request exceeds 20 seconds | `Backend timed out — is FastAPI running on :8000?` |
| HTTP 429 | Server message (e.g. `Groq rate limit reached. Wait a moment and try again.`) with retry button |
| HTTP 503 `groq_not_configured` | `GROQ_API_KEY is not set on the backend. Add it to backend/.env and restart FastAPI.` |
| Backend returns malformed JSON / wrong shape | `The backend returned an unexpected response.` |
| Service worker unreachable | Message suggesting a page reload or extension reload |

---

## Project structure

```text
vocabuild/
├── README.md
├── .gitignore
├── backend/
│   ├── .env.example          # GROQ_API_KEY, optional LINGUIN_API_KEY, etc.
│   ├── requirements.txt
│   ├── main.py               # FastAPI app, CORS, /health, /lookup, in-memory LRU
│   ├── models.py             # Pydantic request/response/Groq-validation models
│   ├── services/
│   │   ├── dictionary.py     # Wiktionary + Linguin fallback + HTML/form-of parsing
│   │   └── groq_service.py   # Prompt, JSON-mode call, validation, corrective retry, errors
│   └── tests/
│       ├── conftest.py
│       └── test_api.py       # 26 mocked unit/API tests
└── extension/
    ├── package.json
    ├── manifest.config.ts    # MV3 manifest (CRXJS)
    ├── vite.config.ts
    ├── tsconfig.json
    ├── public/
    │   ├── icons/          # icon16/32/48/128.png
    │   ├── offscreen.html  # hidden extension page for pronunciation audio
    │   └── offscreen.js    # Google Translate TTS fetch/chunking/HTMLAudio playback
    └── src/
        ├── background/serviceWorker.ts
        ├── content/
        │   ├── index.tsx             # content script entry + history-drawer message listener
        │   ├── ContentScript.tsx     # shadow hosts, listeners, card + drawer mount state
        │   ├── HistoryOverlay.tsx    # right-side word-only history drawer + replayed card
        │   ├── selection.ts          # single-word + sentence + ±120 context capture
        │   └── layout.ts             # viewport placement/flip/scroll calculations
        ├── components/
        │   ├── WordCard.tsx
        │   ├── ExampleList.tsx
        │   ├── SpeakButton.tsx       # pronunciation control with spinner/error state
        │   ├── LoadingState.tsx
        │   └── ErrorState.tsx
        ├── lib/
        │   ├── api.ts                # fetch + timeout + response validation + error mapping
        │   ├── history.ts            # lookup history + card snapshots (storage.local, max 1000)
        │   ├── settings.ts           # chrome.storage.sync settings
        │   ├── tts.ts                # native voice attempt + remote fallback handoff
        │   └── types.ts
        ├── popup/
        │   ├── index.html
        │   ├── main.tsx
        │   └── Popup.tsx
        └── theme.ts
```

### Permissions

| Permission | Why |
| --- | --- |
| `storage` | `storage.sync` for popup settings; `storage.local` for the 7-day lookup cache and lookup history with result snapshots (max 1000 words). |
| `offscreen` | Creates the hidden `offscreen.html` document that plays pronunciation audio even when the host page has a restrictive CSP or the browser has no local Dutch voice. |
| Content script on `<all_urls>` | The word card can be opened on any page with Dutch text. |
| Host permissions (`http://localhost/*`, `http://127.0.0.1/*`, `http://*/*`, `https://*/*`) | The service worker may call the user-configured backend base URL, and the offscreen document may fetch Dutch pronunciation audio from `translate.google.com` when no local voice is available. |

No `tabs`, browsing `history`, `cookies`, or `clipboard` permissions are requested; the lookup history uses the existing `storage` permission and stays in `chrome.storage.local`. The **History** button asks the service worker to find the active tab and message its content script, which requires no additional permission.

---

## Privacy

- The selected **word**, its **sentence**, and the surrounding **context** are sent to your local FastAPI backend at the configured URL (`http://localhost:8000` by default). If you point the extension at a remote backend, that server receives them.
- The backend sends the word to Wiktionary (`en.wiktionary.org`), or Linguin if configured and Wiktionary has no entry.
- The backend sends the word, sentence, and target language to Groq to generate the sense summary and examples. The prompt asks only for JSON examples; do not select sensitive text if you do not want it processed by Groq.
- When you click a speaker icon and the browser has no local Dutch speech voice (common in Brave/Linux), the extension sends that word or example sentence to Google Translate TTS (`translate.google.com`) to fetch the audio clip. If a local Dutch voice is available, speech stays in the browser and no TTS request is made.
- `GROQ_API_KEY` and `LINGUIN_API_KEY` stay on the backend and are never sent to the extension.
- The only local persistence is settings in `chrome.storage.sync`, cached lookup results in `chrome.storage.local` (7-day TTL), and lookup history in `chrome.storage.local` (up to 1000 entries containing the word, target language, timestamp, and a snapshot of the displayed lookup result — definitions, examples, and entry metadata — with no original sentence or page context). **Clear history** in the History drawer removes the history key without affecting settings or the cache.

---

## Testing

### Backend

```bash
source .venv/bin/activate
pip install -r backend/requirements.txt pytest
cd backend
python -m pytest -q
```

The 26 tests use FastAPI's `TestClient`, mocked dictionary results, and fake Groq completions. They make **no live network or Groq calls** and cover:

- `/health` with and without `GROQ_API_KEY`
- successful `/lookup`, response shape, and in-memory LRU hits keyed by language
- dictionary miss/failure still returning Groq results
- missing key (`503`), Groq rate limit (`429` + `Retry-After`), and validation errors (`422`)
- CORS preflight for a `chrome-extension://…` origin
- new response fields (`entry` with CEFR, mood, transitivity, register, Dutch definition, equivalents, conjugation, collocations, synonyms; example labels; collocation cap at 3)
- prompt text and request shape (strict JSON schema + reasoning options for `openai/gpt-oss-120b`, JSON object mode for other models, JSON user message); the Dutch target prompt asks for Dutch paraphrases instead of English translations
- explicit Groq base URL handling (a blank `GROQ_BASE_URL=` must still hit `https://api.groq.com`, while an override is respected)
- missing-model `404` from Groq becoming `502 generation_failed` with a `GROQ_MODEL` hint
- one corrective retry for missing `entry`, too-few examples, malformed JSON, duplicate examples, and original-sentence reuse; labels filled by position when omitted
- trimming more than five examples and failure after two bad attempts
- Wiktionary HTML/style stripping, form-of lemma resolution, lowercase fallback, and Linguin fallback parsing

> For a quick manual smoke test without hitting Groq, start the backend with a mock: `GROQ_BASE_URL` can point at a local server that implements `POST /v1/chat/completions`. Real end-to-end use requires a valid `GROQ_API_KEY`.

### Extension

```bash
cd extension
npm run typecheck    # tsc --noEmit (strict)
npm run build        # typecheck + production bundle into dist/
```

Manual end-to-end checklist (after loading `extension/dist`):

1. Popup: **Test connection** shows `Connected to FastAPI · openai/gpt-oss-120b.`; changing language/URL saves; **Test connection** against an unused port shows `Backend offline — is FastAPI running on :8000?`.
2. Double-click a Dutch word on a page with hostile CSS; the card is isolated in Shadow DOM, ≤ 360px wide, and shows the contextual header with skeleton before the result.
3. Dictionary hit: **Betekenis** with Dutch definition + translation line, metadata/CEFR badge, `Vervoeging`/`Synoniemen`/`Woordcombinaties` rows when present, and five numbered examples with highlight and speak controls.
4. Click the speaker icon next to the word and next to an example: Dutch audio plays, the button shows a spinner while playing, and starting a second clip stops the first. If the browser has no Dutch speech voice (for example Brave on Linux), remote fallback audio still plays through the offscreen document, including on pages with a restrictive CSP.
5. Confirm the card shows all five numbered examples with translations directly under **Contextuele voorbeelden** — no EN/NL toggle, no **Show translations / paraphrases** row, and no pedagogical label above each sentence.
6. Change the target language in the popup settings and open a fresh page lookup: examples and equivalents use the newly selected language.
7. Unknown word: `AI-inferred sense` chip and “AI-inferred meaning” callout with the Dutch definition/examples still appear.
8. Repeat the same lookup: `Cached` chip appears and no backend/Groq call is made.
9. Rate limit (HTTP 429): warning alert plus retry button; retry succeeds when the limit clears.
10. Close via `X`, `Esc`, or an outside click; scroll the page and confirm the card follows or hides off-screen.
11. Near the bottom of the viewport the card flips above the word and stays inside the viewport.
12. History: after successful lookups (including cached hits), open the popup and click **History** beside **Test connection**. A drawer opens on the right side of the active page listing only the looked-up words, each once, newest first. Click a word: its exact earlier **Contextual word lookup** card appears beside the drawer without a new backend call. Closing the card leaves the drawer open; **Esc** or an outside click closes the drawer. **Clear history** empties the drawer and removes `vocabuild:history` from `chrome.storage.local`; failed/offline lookups do not appear. Opening History on a browser-internal page shows an error in the popup.

---

## Limitations and notes

- Wiktionary coverage for Dutch slang, neologisms, proper names, and highly idiomatic forms varies. When no entry is found, Groq still infers the sense from your sentence and generates examples; the UI clearly marks this with `AI-inferred sense`.
- The Linguin fallback is best-effort and disabled unless `LINGUIN_API_KEY` is set. Its public API documentation was not available when this was written, so the response parser accepts several common JSON shapes and the endpoint is configurable with `LINGUIN_API_URL`. Verify against the Linguin plan/endpoint you have access to.
- Wiktionary and Groq are third-party services with their own availability, rate limits, and terms. Groq usage may incur costs on your account.
- AI-generated definitions, lexical metadata and examples can contain mistakes; the card footer says “Examples generated by Groq · AI can make mistakes.”
- Pronunciation prefers a locally installed Dutch browser voice. When none is available, it relies on the unofficial Google Translate TTS endpoint (`translate.google.com/translate_tts`) via the offscreen document, so it requires network access and may be rate-limited or changed by Google. If both paths fail, the speaker icon briefly shows a `VolumeX` error state. Browsers may also require audio output to be enabled/unmuted; a system with no audio device will not produce sound even though playback events complete.
- The card is not available on browser-internal pages (`chrome://`, `brave://`, extension galleries, the Chrome Web Store) because browsers forbid content scripts there.
- Extension calls time out after 20 seconds. A backend lookup that needs a corrective Groq retry after a slow first response may finish after the extension has already shown a timeout; the backend still caches the result for a later attempt while the process is running.
- The backend caches results in memory only (lost on restart); the extension cache survives restarts for 7 days per key.
- `CORS_ORIGINS=*` is intended for local use. Restrict it if you deploy the backend for others.
- Verified versions during development: FastAPI 0.168.4, Uvicorn 0.58.0, groq 1.7.0, httpx 0.29.0, Pydantic 2.14.4, React 18.3.1, MUI 5.18.0, Vite 6.4.6, TypeScript 5.9.3, `@crxjs/vite-plugin` 3.0.0.
# vocabuild
