import { describe, expect, it } from 'vitest';

import { createAppTheme } from '../src/theme';

describe('createAppTheme', () => {
  it('uses #FFF7EA for primary text in dark mode only', () => {
    expect(createAppTheme('dark').palette.text.primary).toBe('#FFF7EA');
    expect(createAppTheme('light').palette.text.primary).toBe('#0F172A');
  });
});
