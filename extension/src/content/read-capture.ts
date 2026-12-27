import { isHostExcluded, loadUnifiedSettings } from '../lib/settings-repository';
import { MAX_READ_CHARS, type ReadDraft } from '../lib/saved-reads';

/** Capture visible article-like blocks only after an explicit toolbar action. */
export async function captureReadablePage(): Promise<ReadDraft> {
  const settings = await loadUnifiedSettings();
  if (!settings.enabled || isHostExcluded(location.hostname, settings.excludedDomains)) {
    throw new Error('Vocabuild is disabled on this site.');
  }
  const root = document.querySelector('article, main, [role="main"]') ?? document.body;
  const blocks = Array.from(root.querySelectorAll('p, h2, h3, blockquote, li'));
  let text = '';
  for (const block of blocks) {
    if (!(block instanceof HTMLElement) || block.getClientRects().length === 0) continue;
    const part = (block.innerText ?? block.textContent ?? '').replace(/\s+/gu, ' ').trim();
    if (part.length < 25) continue;
    if (text.length + part.length + 2 > MAX_READ_CHARS) break;
    text += `${text ? '\n\n' : ''}${part}`;
  }
  if (text.length < 80) throw new Error('No readable article text was found on this page.');
  return { title: document.title.trim().slice(0, 200) || location.hostname, url: location.href, text };
}
