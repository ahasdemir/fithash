/**
 * Layout math for the exercise-substitution bottom sheet.
 *
 * Pure and unit-testable so the "last card is cut off" regression is covered
 * without mounting React Native. The sheet is full height, the header is fixed,
 * and the list owns the remaining space with a bottom inset that clears the
 * home indicator.
 */
export const SWAP_LIST_BOTTOM_GAP = 24;
export const SWAP_HEADER_TOP_GAP = 8;
export const SWAP_SHEET_MIN_HEIGHT = 320;

export interface SwapSheetInsets {
  top: number;
  bottom: number;
}

export interface SwapSheetLayout {
  /** Full viewport height — no max-height ratio, no clipped bottom edge. */
  sheetHeight: number;
  /** Status-bar / notch clearance for the fixed header. */
  headerPaddingTop: number;
  /** Scroll content padding: safe-area bottom + 24. */
  listPaddingBottom: number;
}

export function computeSwapSheetLayout(
  windowHeight: number,
  insets: SwapSheetInsets
): SwapSheetLayout {
  return {
    sheetHeight: Math.max(SWAP_SHEET_MIN_HEIGHT, windowHeight),
    headerPaddingTop: Math.max(insets.top, 0) + SWAP_HEADER_TOP_GAP,
    listPaddingBottom: Math.max(insets.bottom, 0) + SWAP_LIST_BOTTOM_GAP,
  };
}

/**
 * True when the chrome + bottom padding leave a positive scrollable viewport,
 * i.e. the list can reach its final card at the given device height.
 */
export function hasScrollableViewport(
  layout: SwapSheetLayout,
  chromeHeight: number
): boolean {
  return layout.sheetHeight - chromeHeight - layout.listPaddingBottom > 0;
}
