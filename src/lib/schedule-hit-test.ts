/**
 * Vertical hit-testing for schedule drag-and-drop, over a snapshot of row
 * boxes instead of live DOM measurement.
 *
 * Reordering used to `querySelectorAll` every row and call
 * `getBoundingClientRect` on each — a forced layout of the whole list — on
 * every pointer move. The tab now measures the rows once when a drag starts
 * (positions relative to the list's own top, so scrolling mid-drag stays
 * correct) and these binary-search that snapshot: O(log n) per move.
 *
 * Boxes must be in DOM order. In both the list and the thumbnail grid, DOM
 * order is top-to-bottom with tops and bottoms non-decreasing (cells sharing a
 * grid row share a band), which is what makes the binary search equal to the
 * old first-match linear scan — see the parity tests. Pure.
 */

export interface RowBox {
  /** The row's schedule index (`data-schedule-idx`). */
  index: number
  top: number
  bottom: number
}

/** Index of the first box whose `bottom` exceeds `y` (boxes.length if none). */
function firstBottomAbove(boxes: readonly RowBox[], y: number): number {
  let lo = 0
  let hi = boxes.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (boxes[mid].bottom > y) hi = mid
    else lo = mid + 1
  }
  return lo
}

/**
 * The schedule index of the first row whose vertical span contains `y`
 * (`top <= y < bottom`), or null when `y` falls in a gap or outside the list.
 */
export function rowIndexAt(boxes: readonly RowBox[], y: number): number | null {
  const i = firstBottomAbove(boxes, y)
  const box = boxes[i]
  return box && box.top <= y ? box.index : null
}

/**
 * Insertion position for a drop at `y`: the index of the first row whose
 * vertical midpoint is below `y`, or `boxes.length` (append) past them all.
 */
export function insertIndexAt(boxes: readonly RowBox[], y: number): number {
  let lo = 0
  let hi = boxes.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const box = boxes[mid]
    if (y < box.top + (box.bottom - box.top) / 2) hi = mid
    else lo = mid + 1
  }
  return lo < boxes.length ? boxes[lo].index : boxes.length
}
