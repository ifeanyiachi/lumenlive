import { describe, expect, it } from "vitest"
import { insertIndexAt, rowIndexAt, type RowBox } from "./schedule-hit-test"

// The linear scans these replace, verbatim in behaviour.
function linearRowAt(boxes: RowBox[], y: number): number | null {
  for (const b of boxes) if (y >= b.top && y < b.bottom) return b.index
  return null
}
function linearInsertAt(boxes: RowBox[], y: number): number {
  for (const b of boxes) {
    if (y < b.top + (b.bottom - b.top) / 2) return b.index
  }
  return boxes.length
}

/** List view: stacked rows of varying height with small gaps. */
function listBoxes(heights: number[], gap: number): RowBox[] {
  let y = 0
  return heights.map((h, index) => {
    const box = { index, top: y, bottom: y + h }
    y += h + gap
    return box
  })
}

/** Grid view: `cols` cells per band; a band can be followed by a strip gap. */
function gridBoxes(count: number, cols: number, extraGapAfter = -1): RowBox[] {
  const boxes: RowBox[] = []
  let top = 0
  for (let i = 0; i < count; i++) {
    boxes.push({ index: i, top, bottom: top + 100 })
    if (i % cols === cols - 1) {
      top += 108
      // An expanded slide strip (not a hit target) below this band.
      if (Math.floor(i / cols) === extraGapAfter) top += 250
    }
  }
  return boxes
}

const layouts: [string, RowBox[]][] = [
  ["empty", []],
  ["one row", listBoxes([32], 2)],
  ["list", listBoxes([32, 36, 32, 280, 32, 40, 32], 2)],
  ["list, no gaps", listBoxes([20, 20, 20, 20], 0)],
  ["grid 3 cols", gridBoxes(10, 3)],
  ["grid with strip", gridBoxes(11, 4, 1)],
]

describe("schedule hit-testing parity with the linear DOM scan", () => {
  for (const [name, boxes] of layouts) {
    it(`matches for every y across "${name}"`, () => {
      const end = (boxes.at(-1)?.bottom ?? 0) + 50
      for (let y = -50; y <= end; y += 0.5) {
        expect(rowIndexAt(boxes, y)).toBe(linearRowAt(boxes, y))
        expect(insertIndexAt(boxes, y)).toBe(linearInsertAt(boxes, y))
      }
    })
  }
})
