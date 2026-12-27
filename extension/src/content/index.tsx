import { isHostExcluded, loadUnifiedSettings } from '../lib/settings-repository';
import { isEditableTarget } from './selection';
import { captureReadablePage } from './read-capture';

let contentLoaded = false;

// Tiny bootstrap: React and MUI load only after the first text selection.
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
      import('./ContentScript')
        .then((module) => {
          contentLoaded = true;
          module.mountContentScript();
          module.lookupSelection();
        })
        .catch((error: unknown) => {
          console.warn('[Vocabuild] Could not load the word card.', error);
          if (!contentLoaded) {
            document.addEventListener('mouseup', onMouseUp, true);
          }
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

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    _sender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (typeof message === 'object' && message !== null &&
      (message as { type?: unknown }).type === 'CAPTURE_READABLE_PAGE') {
      void captureReadablePage().then(
        (draft) => sendResponse({ ok: true, draft }),
        (error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'Page capture failed.' }),
      );
      return true;
    }
    return undefined;
  },
);
