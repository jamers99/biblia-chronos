// The stretch at the ends of a sideways d3-zoom view: dragging past an end, or
// gliding into it, stretches the drawing away from that end and lets it spring
// back, like a native scroll view. Browsers only do this for real scrolling.
//
// The stretch is kept out of the zoom transform, which never leaves its bounds,
// so nothing that reads the view (links, the saved view) can see it. Skipped
// when the reader prefers reduced motion.

import type { ZoomBehavior } from "d3-zoom"
import { reducedMotion } from "./motion.ts"

const MOST = 0.12 // the stretch it closes in on, as a share of the width
const SPRING_MS = 90 // how quickly it springs back
const SETTLED_MS = SPRING_MS * 8

// How wide to draw the view (1 = unstretched) when pulled `pull` px past an
// end: it follows easily at first, then holds more and more.
export const stretch = (pull: number, width: number) => 1 + MOST * (1 - Math.exp(-Math.abs(pull) / (width * 0.4)))

// Where a pull has sprung back to after `ms`, let go while moving at `speed`
// px/ms: a critically damped spring, so it returns without wobbling.
export const springBack = (pull: number, speed: number, ms: number) =>
  ms < SETTLED_MS ? (pull + (speed + pull / SPRING_MS) * ms) * Math.exp(-ms / SPRING_MS) : 0

// Attach to a zoom behavior. `show` gets the pull whenever it changes, in px:
// positive past the left end, negative past the right. Returns what to call
// when a glide runs into an end, with its speed (see inertia.ts).
export function addOverscroll<E extends Element>(behavior: ZoomBehavior<E, unknown>, show: (pull: number) => void) {
  if (reducedMotion()) return undefined
  let pull = 0
  let caught = 0 // the pull a drag began with, if it caught the view springing back
  let past = 0 // how far the last move would have gone past an end
  let dragging = false // by one finger or the mouse; a pinch, the wheel, and moves made in code don't stretch
  let frame = 0
  const set = (px: number) => px !== pull && show((pull = px))

  const hold = behavior.constrain()
  behavior.constrain((view, extent, bounds) => {
    const free = view.translate(caught / view.k, 0)
    const held = hold(free, extent, bounds)
    past = free.x - held.x
    return held
  })

  function letGo(speed = 0) {
    cancelAnimationFrame(frame)
    const from = pull
    let start: number | undefined
    const step = (now: number) => {
      start ??= now
      set(springBack(from, speed, now - start))
      if (now - start < SETTLED_MS) frame = requestAnimationFrame(step)
    }
    if (from || speed) frame = requestAnimationFrame(step)
  }

  behavior
    .on("start.overscroll", ({ sourceEvent }) => {
      if (!/^(mousedown|touchstart)$/.test(sourceEvent?.type)) return dragging && drop()
      dragging = true
      cancelAnimationFrame(frame)
      caught = pull
    })
    .on("zoom.overscroll", ({ sourceEvent }) => {
      if (!dragging) return
      if (sourceEvent?.type === "wheel" || sourceEvent?.touches?.length > 1) drop()
      else set(past)
    })
    // (A wheel zoom ends a moment after its last turn, perhaps mid-drag.)
    .on("end.overscroll", ({ sourceEvent }) => dragging && sourceEvent?.type !== "wheel" && drop())
  function drop() {
    dragging = false
    caught = 0
    letGo()
  }
  return letGo
}
