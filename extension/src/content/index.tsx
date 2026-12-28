import { isHostExcluded, loadUnifiedSettings } from '../lib/settings-repository';
import { isEditableTarget } from './selection';
import { captureReadablePage } from './read-capture';

let contentLoaded = false;
let contentModulePromise: Promise<typeof import('./ContentScript')> | null = null;

function loadContentScript(): Promise<typeof import('./ContentScript')> {
  if (!contentModulePromise) {
    contentModulePromise = import('./ContentScript')
      .then((module) => {
        contentLoaded = true;
        document.removeEventListener('mouseup', onMouseUp, true);
        module.mountContentScript();
        return module;
      })
      .catch((error: unknown) => {
        contentModulePromise = null;
        if (!contentLoaded) {
          document.addEventListener('mouseup', onMouseUp, true);
        }
        throw error;
      });
  }
  return contentModulePromise;
}

// Tiny bootstrap: React and MUI load only after the first text selection
// or when the popup asks to open the word drawer.
function onMouseUp(event: MouseEvent): void {
  if (event.button !== 0 || isEditableTarget(event)) return;
  window.setTimeout(() => {
    if (!window.getSelection()?.toString().trim()) return;
    void loadUnifiedSettings().then((settings) => {
      if (
        !settings.enabled ||
        isHostExcluded(window.location.hostname, settings.excludedDomains) ||
        contentLoaded
      ) {
        return;
      }
      if (!window.getSelection()?.toString().trim()) return;
      document.removeEventListener('mouseup', onMouseUp, true);
      void loadContentScript()
        .then((module) => {
          module.lookupSelection();
        })
        .catch((error: unknown) => {
          console.warn('[Vocabuild] Could not load the word card.', error);
        });
    }).catch((error: unknown) => {
      console.warn('[Vocabuild] Could not read lookup settings.', error);
      if (!contentLoaded) {
        document.addEventListener('mouseup', onMouseUp, true);
      }
    });
  }, 0);
}

document.addEventListener('mouseup', onMouseUp, true);

async function openWordDrawerFromPopup(): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const settings = await loadUnifiedSettings();
    if (
      !settings.enabled ||
      isHostExcluded(window.location.hostname, settings.excludedDomains)
    ) {
      return { ok: false, error: 'Vocabuild is disabled on this page.' };
    }
    const module = await loadContentScript();
    const opened = await module.openWordDrawer();
    return opened
      ? { ok: true }
      : { ok: false, error: 'Vocabuild is disabled on this page.' };
  } catch (error) {
    console.warn('[Vocabuild] Could not open the word drawer.', error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not open recent lookups on this page.',
    };
  }
}

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    _sender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (typeof message !== 'object' || message === null) return undefined;
    const type = (message as { type?: unknown }).type;
    if (type === 'CAPTURE_READABLE_PAGE') {
      void captureReadablePage().then(
        (draft) => sendResponse({ ok: true, draft }),
        (error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'Page capture failed.' }),
      );
      return true;
    }
    if (type === 'OPEN_WORD_DRAWER') {
      void openWordDrawerFromPopup().then(sendResponse);
      return true;
    }
    return undefined;
  },
);
