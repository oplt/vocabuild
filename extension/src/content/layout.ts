import type { AnchorRect } from '../lib/types';

const CARD_MAX_WIDTH = 360;
const CARD_MARGIN = 12;
const CARD_ANCHOR_GAP = 10;
const MIN_PARTIAL_SIDE_SPACE = 140;
const ESTIMATED_CARD_HEIGHT = 420;

export interface CardLayout {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  hidden: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Places the card beside the selected word, choosing the side with enough
 * room and using the full viewport height. Narrow viewports retain the
 * vertical fallback. All values are viewport coordinates for `position:
 * fixed`.
 */
export function computeCardLayout(
  anchor: AnchorRect,
  cardHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): CardLayout {
  const vw = Math.max(1, viewportWidth);
  const vh = Math.max(1, viewportHeight);
  const marginX = Math.min(CARD_MARGIN, Math.max(0, vw * 0.04));
  const marginY = Math.min(CARD_MARGIN, Math.max(0, vh * 0.04));

  const width = Math.max(0, Math.min(CARD_MAX_WIDTH, vw - marginX * 2));
  const defaultLeft = clamp(
    anchor.left,
    marginX,
    Math.max(marginX, vw - marginX - width),
  );
  const fullMaxHeight = Math.max(120, vh - marginY * 2);

  const hidden =
    anchor.bottom <= 0 ||
    anchor.top >= vh ||
    anchor.right <= 0 ||
    anchor.left >= vw;

  if (hidden) {
    return {
      left: defaultLeft,
      top: marginY,
      width,
      maxHeight: fullMaxHeight,
      hidden: true,
    };
  }

  const measuredHeight =
    cardHeight > 0
      ? Math.min(cardHeight, fullMaxHeight)
      : Math.min(ESTIMATED_CARD_HEIGHT, fullMaxHeight);

  const gap = CARD_ANCHOR_GAP;
  const availableRight = Math.max(0, vw - marginX - anchor.right - gap);
  const availableLeft = Math.max(0, anchor.left - gap - marginX);
  const placeRight = availableRight >= availableLeft;
  const sideSpace = placeRight ? availableRight : availableLeft;
  const horizontalWidth = Math.min(width, sideSpace);

  if (horizontalWidth >= MIN_PARTIAL_SIDE_SPACE) {
    const left = clamp(
      placeRight
        ? anchor.right + gap
        : anchor.left - gap - horizontalWidth,
      marginX,
      Math.max(marginX, vw - marginX - horizontalWidth),
    );
    const top = clamp(
      anchor.top + (anchor.height - measuredHeight) / 2,
      marginY,
      Math.max(
        marginY,
        vh - marginY - Math.min(measuredHeight, fullMaxHeight),
      ),
    );

    return {
      left,
      top,
      width: horizontalWidth,
      maxHeight: fullMaxHeight,
      hidden: false,
    };
  }

  // Fallback for viewports where the card cannot fit beside the word.
  const belowTop = anchor.bottom + gap;
  const availableBelow = Math.max(0, vh - marginY - belowTop);
  const availableAbove = Math.max(0, anchor.top - gap - marginY);

  let top: number;
  let maxHeight: number;

  if (measuredHeight <= availableBelow) {
    top = belowTop;
    maxHeight = availableBelow;
  } else if (measuredHeight <= availableAbove) {
    top = anchor.top - gap - measuredHeight;
    maxHeight = availableAbove;
  } else if (
    availableBelow >= MIN_PARTIAL_SIDE_SPACE &&
    availableBelow >= availableAbove
  ) {
    top = belowTop;
    maxHeight = availableBelow;
  } else if (availableAbove >= MIN_PARTIAL_SIDE_SPACE) {
    top = marginY;
    maxHeight = availableAbove;
  } else {
    top = marginY;
    maxHeight = fullMaxHeight;
  }

  maxHeight = Math.max(1, Math.min(maxHeight, fullMaxHeight));
  top = clamp(
    top,
    marginY,
    Math.max(marginY, vh - marginY - Math.min(measuredHeight, maxHeight)),
  );

  return { left: defaultLeft, top, width, maxHeight, hidden: false };
}

export function sameLayout(a: CardLayout, b: CardLayout): boolean {
  return (
    a.hidden === b.hidden &&
    Math.abs(a.left - b.left) < 0.25 &&
    Math.abs(a.top - b.top) < 0.25 &&
    Math.abs(a.width - b.width) < 0.25 &&
    Math.abs(a.maxHeight - b.maxHeight) < 0.25
  );
}

export function sameAnchor(a: AnchorRect, b: AnchorRect): boolean {
  return (
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.bottom - b.bottom) < 0.5 &&
    Math.abs(a.right - b.right) < 0.5
  );
}
