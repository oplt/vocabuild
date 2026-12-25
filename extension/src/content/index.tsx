import { isHostExcluded, loadUnifiedSettings } from '../lib/settings-repository';
import type { OpenHistoryDrawerResponse } from '../lib/types';
import { isEditableTarget } from './selection';

let contentLoaded = false;

// Tiny bootstrap: React and MUI load only after the first text selection or history request.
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
    sendResponse: (response: OpenHistoryDrawerResponse) => void,
  ) => {
    if (
      typeof message !== 'object' ||
      message === null ||
      (message as { type?: unknown }).type !== 'OPEN_HISTORY_DRAWER'
    ) {
      return undefined;
    }

    document.removeEventListener('mouseup', onMouseUp, true);
    import('./ContentScript')
      .then((module) => {
        contentLoaded = true;
        module.mountContentScript();
        module.openHistoryDrawer();
        sendResponse({ ok: true });
      })
      .catch((error: unknown) => {
        console.warn('[Vocabuild] Could not open the history drawer.', error);
        if (!contentLoaded) {
          document.addEventListener('mouseup', onMouseUp, true);
        }
        sendResponse({
          ok: false,
          error: {
            code: 'unknown',
            message: 'Could not load the history drawer on this page.',
          },
        });
      });

    return true;
  },
);
