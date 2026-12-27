import { describe, expect, it } from 'vitest';

import { computeCardLayout } from '../src/content/layout';
import type { AnchorRect } from '../src/lib/types';

function anchor(left: number, right: number, top = 300, bottom = 320): AnchorRect {
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

describe('computeCardLayout', () => {
  it('places the card to the right of the word with the full viewport height available', () => {
    const layout = computeCardLayout(anchor(100, 160), 500, 1200, 800);

    expect(layout.left).toBe(170);
    expect(layout.maxHeight).toBe(776);
  });

  it('places the card to the left when there is not enough room on the right', () => {
    const layout = computeCardLayout(anchor(900, 960), 500, 1200, 800);

    expect(layout.left).toBe(530);
    expect(layout.maxHeight).toBe(776);
  });

  it('uses the available side width when the full card is slightly too wide', () => {
    const layout = computeCardLayout(anchor(370, 430), 500, 800, 800);

    expect(layout.left).toBe(440);
    expect(layout.width).toBe(348);
    expect(layout.maxHeight).toBe(776);
  });

  it('keeps a tall card inside the viewport', () => {
    const layout = computeCardLayout(anchor(100, 160, 700, 720), 700, 1200, 800);

    expect(layout.maxHeight).toBe(776);
    expect(layout.top).toBeGreaterThanOrEqual(12);
    expect(layout.top + Math.min(700, layout.maxHeight)).toBeLessThanOrEqual(788);
  });
});
