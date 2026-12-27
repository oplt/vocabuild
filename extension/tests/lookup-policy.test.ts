import { describe, expect, it } from 'vitest';

import { providerLookupInput } from '../src/lib/lookup-policy';
import type { LookupRequestPayload } from '../src/lib/types';

function makePayload(overrides: Partial<LookupRequestPayload> = {}): LookupRequestPayload {
  return {
    word: 'fortuinlijke',
    sentence: 'De minder fortuinlijke jeugd.',
    context: 'De minder fortuinlijke jeugd krijgt steun.',
    target_lang: 'en',
    ...overrides,
  };
}

describe('providerLookupInput', () => {
  it('strips sentence and context when sendContext is false', () => {
    const result = providerLookupInput(makePayload(), { sendContext: false });
    expect(result.sentence).toBe('');
    expect(result.context).toBe('');
    expect(result.word).toBe('fortuinlijke');
    expect(result.target_lang).toBe('en');
  });

  it('preserves sentence and context when sendContext is true', () => {
    const result = providerLookupInput(makePayload(), { sendContext: true });
    expect(result.sentence).toBe('De minder fortuinlijke jeugd.');
    expect(result.context).toBe('De minder fortuinlijke jeugd krijgt steun.');
  });

  it('drops context that is entirely contained in the sentence', () => {
    const payload = makePayload({
      sentence: 'De minder fortuinlijke jeugd.',
      context: 'De minder fortuinlijke jeugd.',
    });
    const result = providerLookupInput(payload, { sendContext: true });
    expect(result.sentence).toBe('De minder fortuinlijke jeugd.');
    expect(result.context).toBe('');
  });

  it('drops context that matches after removing ellipses', () => {
    const payload = makePayload({
      sentence: 'De minder fortuinlijke jeugd.',
      context: '…De minder fortuinlijke jeugd…',
    });
    const result = providerLookupInput(payload, { sendContext: true });
    expect(result.sentence).toBe('De minder fortuinlijke jeugd.');
    expect(result.context).toBe('');
  });

  it('preserves context that adds information beyond the sentence', () => {
    const payload = makePayload({
      sentence: 'De jeugd.',
      context: 'De minder fortuinlijke jeugd krijgt steun.',
    });
    const result = providerLookupInput(payload, { sendContext: true });
    expect(result.sentence).toBe('De jeugd.');
    expect(result.context).toBe('De minder fortuinlijke jeugd krijgt steun.');
  });

  it('normalizes NFC and trims whitespace', () => {
    const payload = makePayload({
      sentence: '  De minder fortuinlijke jeugd.  ',
      context: '  Extra context.  ',
    });
    const result = providerLookupInput(payload, { sendContext: true });
    expect(result.sentence).toBe('De minder fortuinlijke jeugd.');
    expect(result.context).toBe('Extra context.');
  });

  it('handles empty context gracefully', () => {
    const payload = makePayload({ context: '' });
    const result = providerLookupInput(payload, { sendContext: true });
    expect(result.sentence).toBe('De minder fortuinlijke jeugd.');
    expect(result.context).toBe('');
  });

  it('handles empty sentence gracefully', () => {
    const payload = makePayload({ sentence: '', context: 'Some context.' });
    const result = providerLookupInput(payload, { sendContext: true });
    expect(result.sentence).toBe('');
    expect(result.context).toBe('Some context.');
  });

  it('bounds long context to a complete relevant sentence', () => {
    const relevant = 'This is not a river bank.';
    const payload = makePayload({
      word: 'bank',
      sentence: `${'Filler. '.repeat(400)}${relevant} More detail.`,
      context: '',
    });
    const result = providerLookupInput(payload, { sendContext: true });

    expect(result.sentence).toBe(relevant);
    expect(result.sentence.length).toBeLessThanOrEqual(2000);
  });

  it('omits an overlong sentence instead of cutting off its negation', () => {
    const payload = makePayload({
      word: 'bank',
      sentence: `not ${'x'.repeat(2100)} bank`,
      context: '',
    });
    const result = providerLookupInput(payload, { sendContext: true });

    expect(result.sentence).toBe('');
  });

  it('preserves sourceLanguageHint when present', () => {
    const payload = makePayload({ sourceLanguageHint: 'nl' });
    const result = providerLookupInput(payload, { sendContext: false });
    expect(result.sourceLanguageHint).toBe('nl');
  });
});
