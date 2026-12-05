export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type TourAnchor = { left: number; top: number; bottom: number }

const MARGIN = 12
const GAP = 14

export function keepTourInView(point: Point, viewport: Size, card: Size): Point {
  return {
    x: Math.max(MARGIN, Math.min(point.x, viewport.width - card.width - MARGIN)),
    y: Math.max(MARGIN, Math.min(point.y, viewport.height - card.height - MARGIN)),
  }
}

export function placeTourCard(anchor: TourAnchor | null, viewport: Size, card: Size): Point {
  const dock = { x: viewport.width - card.width - MARGIN, y: viewport.height - card.height - MARGIN }
  if (!anchor || viewport.width < 640) return keepTourInView(dock, viewport, card)

  const below = anchor.bottom + GAP
  if (below + card.height <= viewport.height - MARGIN) {
    return keepTourInView({ x: anchor.left, y: below }, viewport, card)
  }
  const above = anchor.top - GAP - card.height
  if (above >= MARGIN) return keepTourInView({ x: anchor.left, y: above }, viewport, card)
  return keepTourInView(dock, viewport, card)
}
