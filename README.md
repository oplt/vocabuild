# Vocabuild — Multilingual Word Tutor

Select or double-click a word on any web page to open a contextual dictionary card showing:

- **Contextual sense** (`sense_summary`) in your chosen **Translation language**,
- **Dictionary meanings** from Wiktionary (when targeting English), optional Google Cloud Translate, or Groq's contextual definition,
- **5 context-matched example sentences** in the detected source language with translations in your chosen language (`en`, `nl`, `de`, `fr`, `es`, `it`, `pt`, `ar`, `zh`, `ru`),
- **Pronunciation** via Google Translate TTS in the detected source language (with local browser voice fallback),
- **Lookup history** (up to 1000 words) in an in-page drawer.

| Part | Location | Stack | Purpose |
| --- | --- | --- | --- |
| Chrome/Brave MV3 extension | `extension/` | React 18, TypeScript, Vite, CRXJS, MUI v5 | In-page word card, popup settings, offscreen TTS, direct Groq/Wiktionary calls |
| Standalone FastAPI backend (optional) | `backend/` | FastAPI, Pydantic v2, Groq SDK, httpx | Optional HTTP API (`GET /health`, `POST /lookup`) with in-memory LRU cache |

> **Current mode:** The extension calls Groq (`openai/gpt-oss-120b`), Wiktionary, and optional Google Cloud Translate directly from the MV3 service worker using API keys saved in the extension popup. The `backend/` server is optional and can be run independently.

---

## Quick start

**Prerequisites:** Node.js 18+, Chrome or Brave 116+, and a [Groq API key](https://console.groq.com/keys). (Python 3.10+ is only needed if running `backend/`.)

### 1. Build and load the extension

```bash
cd extension
npm install
npm run build   # runs tsc --noEmit && vite build
```

1. Open `chrome://extensions` (or `brave://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select **`extension/dist`**.
3. Click the **Vocabuild** toolbar icon, choose **Translation language** (`en`, `nl`, `de`, `fr`, `es`, `it`, `pt`, `ar`, `zh`, `ru`), paste your **Groq API key** (and optional **Google Translate API key**), and click **Save and test**.

For development with HMR, run `npm run dev` in `extension/`.

### 2. Try it

1. Double-click or drag-select a single word on any regular web page.
2. Click the speaker icon next to the word or any example sentence to hear pronunciation in the word's language.
3. Dismiss the card with `Esc`, an outside click, or `X`.
4. Open the popup and click **History** to view and replay up to 1000 previous lookups in a right-side drawer.

### 3. Optional: Run the FastAPI backend

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt

cp backend/.env.example backend/.env
# Set GROQ_API_KEY=gsk_... in backend/.env

cd backend
uvicorn main:app --reload --port 8000
```

Endpoints: `GET /health`, `POST /lookup`, and interactive docs at `http://localhost:8000/docs`.

---

## How it works

- **Selection & card UI:** Content script listeners capture a single word, its containing sentence (`Intl.Segmenter`), and ±120 characters of surrounding context, then render `<vocabuild-root>` inside an isolated Shadow DOM.
- **Lookup & caching:** The service worker (`serviceWorker.ts`) checks a 7-day `chrome.storage.local` cache keyed by `word|sentence|targetLang`. On a miss, `lookupDirect()` (`direct.ts`) calls Groq (`openai/gpt-oss-120b` in strict JSON schema mode) to auto-detect `source_language`, generate `sense_summary` + 5 example sentences, and translate into `target_lang`. Meanings come from `en.wiktionary.org` (when `target_lang === 'en'`), optional Google Translate v2 (auto-detect), or Groq's contextual definition.
- **Pronunciation:** `SpeakButton` sends `SPEAK` with the detected `lang` to the service worker, which creates an `offscreen` document (`offscreen.html` + `offscreen.js`). The offscreen player fetches `audio/mpeg` from `https://translate.google.com/translate_tts` (`tl=<lang>`) in ≤180-character chunks and plays them in order, avoiding host-page CSP restrictions. If remote TTS fails, it falls back to an installed browser voice matching `lang` if available.
- **History:** Successful lookups are saved in `chrome.storage.local` (`vocabuild:history`, max 1000 entries) with their `LookupResult` snapshot so clicking a word in the **History** drawer replays the card without another API call.

---

## Project structure

```text
vocabuild/
├── .gitignore
├── README.md
├── backend/
│   ├── .env.example
│   ├── requirements.txt
│   ├── main.py                  # FastAPI app, CORS, /health, /lookup, in-memory LRU
│   ├── models.py                # Pydantic request/response models
│   ├── services/
│   │   ├── dictionary.py        # Wiktionary + Linguin fallback
│   │   └── groq_service.py      # Groq prompt, JSON validation, retry
│   └── tests/
│       ├── conftest.py
│       └── test_api.py
└── extension/
    ├── manifest.config.ts       # MV3 manifest (storage, offscreen, host permissions)
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    ├── public/
    │   ├── icons/
    │   ├── offscreen.html       # Hidden offscreen document for audio playback
    │   └── offscreen.js         # Google Translate TTS fetch, chunking & Audio playback
    └── src/
        ├── background/serviceWorker.ts
        ├── components/          # WordCard, ExampleList, SpeakButton, LoadingState, ErrorState
        ├── content/             # index.tsx, ContentScript.tsx, HistoryOverlay.tsx, selection.ts, layout.ts
        ├── lib/                 # direct.ts, api.ts, history.ts, settings.ts, types.ts
        ├── popup/               # Popup.tsx, main.tsx, index.html
        └── theme.ts
```

---

## Permissions & privacy

- `storage`: `chrome.storage.sync` for translation language; `chrome.storage.local` for API keys, 7-day lookup cache, and up to 1000 history entries.
- `offscreen`: Plays Google Translate TTS audio in `offscreen.html` so host-page CSPs cannot block playback.
- `host_permissions` (`http://*/*`, `https://*/*`, `https://translate.google.com/*`): Allows the service worker/offscreen document to call Groq, Wiktionary, and Google Translate.
- Selected words, sentences, and surrounding context are sent to Groq only when you trigger a lookup; text is sent to `translate.google.com` only when you click a speaker icon.

---

## Testing

**Extension:**

```bash
cd extension
npm run typecheck
npm run build
```

**Backend (mocked, no live network calls):**

```bash
source .venv/bin/activate
cd backend
python -m pytest -q
```
