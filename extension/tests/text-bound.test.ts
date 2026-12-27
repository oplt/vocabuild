import { describe, expect, it } from 'vitest';

import { boundText } from '../src/lib/text-bound';

describe('boundText', () => {
  it('keeps all complete relevant sentences when they fit together', () => {
    const financial = 'The bank is a financial institution.';
    const negated = 'The bank is not a river bank.';
    const text = `${'Filler. '.repeat(20)}${financial} ${negated}`;

    expect(boundText(text, 'bank', 200)).toBe(`${financial} ${negated}`);
  });

  it('omits relevant text when all relevant sentences cannot fit safely', () => {
    const first = `The bank is ${'x'.repeat(30)}.`;
    const second = `The bank is not ${'y'.repeat(30)}.`;
    const maxLength = first.length + second.length;

    expect(boundText(`${first} ${second}`, 'bank', maxLength)).toBe('');
  });
});
