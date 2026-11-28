import { describe, it, expect } from 'vitest';
import {
  computeSwapSheetLayout,
  hasScrollableViewport,
  SWAP_LIST_BOTTOM_GAP,
  SWAP_SHEET_MIN_HEIGHT,
} from '../src/utils/swapSheetLayout';

// iPhone 13/14 logical size used for the mobile QA pass.
const IPHONE_390x844 = { width: 390, height: 844, insets: { top: 47, bottom: 34 } };

describe('exercise swap sheet layout', () => {
  it('uses the full window height instead of a 90-92% cap (390x844)', () => {
    const layout = computeSwapSheetLayout(IPHONE_390x844.height, IPHONE_390x844.insets);
    expect(layout.sheetHeight).toBe(844);
    // A ratio-capped sheet would have been ~760-776px and clipped the last card.
    expect(layout.sheetHeight).toBeGreaterThan(Math.round(844 * 0.95));
  });

  it('keeps the fixed header clear of the notch and pads the list above the home indicator', () => {
    const layout = computeSwapSheetLayout(IPHONE_390x844.height, IPHONE_390x844.insets);
    expect(layout.headerPaddingTop).toBeGreaterThanOrEqual(IPHONE_390x844.insets.top);
    expect(layout.listPaddingBottom).toBe(IPHONE_390x844.insets.bottom + SWAP_LIST_BOTTOM_GAP);
    expect(layout.listPaddingBottom).toBe(58);
  });

  it('leaves a scrollable viewport for 10+ candidate cards at 390x844', () => {
    const layout = computeSwapSheetLayout(IPHONE_390x844.height, IPHONE_390x844.insets);
    // Measured chrome: header (~210) + less-suitable section toggle (~60).
    const tenCardsHeight = 10 * 132 + 24 * 9;
    expect(hasScrollableViewport(layout, 210)).toBe(true);
    expect(tenCardsHeight).toBeGreaterThan(
      layout.sheetHeight - 210 - layout.listPaddingBottom
    );
    // The list is the only scroller: content taller than the viewport is reachable.
    const reachableBottom = layout.sheetHeight - layout.listPaddingBottom;
    expect(reachableBottom).toBe(786);
  });

  it('keeps a single-candidate sheet full height and bottom-padded (no floating gap)', () => {
    const layout = computeSwapSheetLayout(IPHONE_390x844.height, IPHONE_390x844.insets);
    expect(layout.sheetHeight).toBe(844);
    expect(layout.listPaddingBottom).toBeGreaterThan(0);
    expect(hasScrollableViewport(layout, 210)).toBe(true);
  });

  it('never shrinks below the minimum sheet height on a short screen', () => {
    const layout = computeSwapSheetLayout(200, { top: 0, bottom: 0 });
    expect(layout.sheetHeight).toBe(SWAP_SHEET_MIN_HEIGHT);
    expect(layout.listPaddingBottom).toBe(SWAP_LIST_BOTTOM_GAP);
  });

  it('tolerates missing / negative insets', () => {
    const layout = computeSwapSheetLayout(844, { top: -10, bottom: -5 });
    expect(layout.headerPaddingTop).toBeGreaterThanOrEqual(0);
    expect(layout.listPaddingBottom).toBe(SWAP_LIST_BOTTOM_GAP);
  });
});
