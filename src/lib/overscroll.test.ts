import { test } from "node:test"
import assert from "node:assert/strict"
import { zoom, zoomIdentity, zoomTransform } from "d3-zoom"
import { select } from "d3-selection"
import { addInertia } from "./inertia.ts"
import { addOverscroll, springBack, stretch } from "./overscroll.ts"

test("stretch grows with the pull either way, ever more slowly, and stays small", () => {
  assert.equal(stretch(0, 400), 1)
  assert.equal(stretch(80, 400), stretch(-80, 400))
  const [a, b, c] = [40, 80, 120].map((pull) => stretch(pull, 400))
  assert.ok(a > 1 && b > a && c > b && c - b < b - a)
  assert.ok(stretch(1e6, 400) <= 1.12)
})

test("springBack returns to rest without crossing it, from a pull or a glide's speed", () => {
  assert.equal(springBack(100, 0, 0), 100)
  const pulled = [0, 50, 100, 200, 400].map((ms) => springBack(100, 0, ms))
  assert.deepEqual(pulled, [...pulled].sort((a, b) => b - a))
  assert.ok(springBack(0, -2, 60) < -10) // a glide carries on past the end first
  assert.equal(springBack(100, 3, 5000), 0)
})

// A real d3-zoom on a stand-in 400px wide element, driven by a clock and a mouse.
function timeline() {
  let now = 0
  let frames: ((now: number) => void)[] = []
  Object.assign(globalThis, {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (f: (now: number) => void) => frames.push(f),
    cancelAnimationFrame: () => (frames = []),
  })
  performance.now = () => now
  const wait = (ms: number) => {
    for (const end = now + ms; now < end; ) {
      now += 16
      for (const f of frames.splice(0)) f(now)
    }
  }
  const element = new EventTarget() as Element
  // A fresh window for each drag: Node doesn't remove capturing listeners given as `true`, as d3 does.
  const newWindow = () => Object.assign(new EventTarget(), { document: { documentElement: { onselectstart: null } } })
  let view = newWindow()
  const mouse = (type: string, pageX: number) => {
    if (type === "mousedown") view = newWindow()
    const e = Object.assign(new Event(type), { pageX, pageY: 0, clientX: pageX, clientY: 0, view })
    ;(type === "mousedown" ? element : view).dispatchEvent(e)
  }
  const wheel = (deltaY: number) =>
    element.dispatchEvent(Object.assign(new Event("wheel"), { deltaY, deltaMode: 0, pageX: 200, pageY: 0 }))
  const behavior = zoom<Element, unknown>()
    .extent([[0, 0], [400, 100]])
    .translateExtent([[0, 0], [400, 100]])
    .touchable(false)
  const at = { pull: 0, most: 0 }
  select(element).call(behavior)
  addInertia(behavior, element, "x", addOverscroll(behavior, (px) => {
    at.pull = px
    at.most = Math.max(at.most, Math.abs(px))
  }))
  const go = (k: number, x: number) => behavior.transform(select(element), zoomIdentity.translate(x, 0).scale(k))
  return { at, mouse, wheel, wait, go, x: () => zoomTransform(element).x }
}

test("dragging past the right end pulls, holds the view at the end, and springs back", () => {
  const { at, mouse, wait, go, x } = timeline()
  go(2, -390) // 10px short of the right end
  mouse("mousedown", 200)
  mouse("mousemove", 150)
  assert.deepEqual([at.pull, x()], [-40, -400])
  mouse("mousemove", 180) // back the way it came: the pull goes first
  assert.deepEqual([at.pull, x()], [-10, -400])
  mouse("mousemove", 150)
  wait(100)
  mouse("mouseup", 150)
  wait(100)
  assert.ok(at.pull < 0 && at.pull > -40)
  wait(1000)
  assert.deepEqual([at.pull, x()], [0, -400])
})

test("zoomed all the way out, a drag pulls both ways", () => {
  const { at, mouse, x } = timeline()
  mouse("mousedown", 200)
  mouse("mousemove", 230)
  assert.equal(at.pull, 30)
  mouse("mousemove", 170)
  assert.equal(at.pull, -30)
  assert.equal(x(), 0)
})

test("catching the view as it springs back doesn't make it jump", () => {
  const { at, mouse, wait } = timeline()
  mouse("mousedown", 200)
  mouse("mousemove", 300)
  mouse("mouseup", 300)
  wait(64)
  const caught = at.pull
  assert.ok(caught > 0 && caught < 100)
  mouse("mousedown", 100)
  mouse("mousemove", 105)
  assert.ok(Math.abs(at.pull - (caught + 5)) < 1e-6)
})

test("a glide that runs into an end stretches it and settles", () => {
  const { at, mouse, wait, go, x } = timeline()
  go(4, -200)
  mouse("mousedown", 100)
  for (const px of [120, 140, 160]) {
    wait(16)
    mouse("mousemove", px)
  }
  mouse("mouseup", 160)
  assert.equal(at.most, 0)
  wait(2000)
  assert.ok(at.most > 10)
  assert.deepEqual([at.pull, x()], [0, 0])
})

test("a drag begun just after a wheel zoom still lets go, whatever moves the view meanwhile", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { at, mouse, wheel, wait, go } = timeline()
  wheel(-100)
  mouse("mousedown", 200)
  mouse("mousemove", 500)
  assert.ok(at.pull > 0)
  t.mock.timers.tick(200) // d3-zoom ends the wheel zoom, and forgets the drag with it
  go(1, 0)
  mouse("mouseup", 500)
  wait(1000)
  assert.equal(at.pull, 0)
})
