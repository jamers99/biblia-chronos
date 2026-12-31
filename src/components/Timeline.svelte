<script lang="ts">
  // The timeline, Creation to the early church, full screen. Era names sit large in the
  // background; events rise above a gold time axis and people's lives run
  // below it. Click anyone to light up their connections. An overview strip at
  // the bottom shows where you are in the whole story. Just under the axis,
  // the kingdoms track shows who sat on each throne: the united monarchy
  // forking into Israel and Judah, each king coloured by his ruling house.
  //
  // d3-scale does the math, d3-zoom handles wheel/drag/pinch (d3-transition
  // animates jumps), Svelte renders the SVG. Lanes are re-packed on every
  // zoom (not on pan), heaviest first, so zooming in reveals more.
  //
  // Everything on the timeline is drawn in "world" pixels: the whole timeline
  // at the current zoom, from 0 at Creation. A drag then only slides the
  // drawing (`slide`) rather than redrawing it, which is what keeps it smooth.
  import { onMount, untrack } from "svelte"
  import { fade, scale } from "svelte/transition"
  import { cubicOut } from "svelte/easing"
  import { scaleLinear } from "d3-scale"
  import { zoom, zoomIdentity, zoomTransform, type ZoomBehavior, type ZoomTransform } from "d3-zoom"
  import { select } from "d3-selection"
  import "d3-transition"
  import { packLanes, type TimelineItem, type TimelinePeriod } from "../lib/timeline.ts"
  import { dynasties, placeLabels, reignNote, type KingdomRow, type KingdomTrack, type Reign } from "../lib/kingdoms.ts"
  import { formatSpan, formatYear, labelWidth } from "../lib/format.ts"
  import { entityUrl, setHash } from "../lib/url.ts"
  import { addInertia } from "../lib/inertia.ts"
  import { addOverscroll, stretch } from "../lib/overscroll.ts"
  import { remember } from "../lib/remember.ts"
  import { ms } from "../lib/motion.ts"

  let { items, periods, kingdoms }: { items: TimelineItem[]; periods: TimelinePeriod[]; kingdoms: KingdomTrack } =
    $props()

  // Layout, in px. Vertical positions follow the window height.
  const ERA_TOP = 96 // baseline area for the large era names
  const FIRST_LANE_TOP = 200 // nothing above this but era names
  const EVENT_GAP = 32
  const PERSON_GAP = 30
  const STRIP = 64 // overview strip area at the bottom
  const CARD_W = 340
  const CARD_TOP = 84 // below the site bar
  const INSET = 6 // window edge to a label stuck to it
  const TRACK_GAP = 40 // axis to the kingdoms track, below the tick labels
  const TRACK_LABEL = 14 // a row's label line: the kingdom, then its houses
  const TRACK_BLOCK = 18
  const TRACK_ROW = TRACK_LABEL + TRACK_BLOCK + 6

  const domain = $derived([periods[0].start, periods[periods.length - 1].end])
  // A first visit opens on Abraham onward, where most of the story is; the
  // eras before him are a pan (or a click on the overview strip) away.
  const opening = $derived(periods.find((p) => p.id === "patriarchs")?.start ?? periods[0].start)
  const byId = $derived(new Map(items.map((i) => [i.id, i])))
  const maxWeight = $derived(Math.max(...items.map((i) => i.weight)))

  let width = $state(1200)
  let height = $state(800)
  let transform = $state.raw<ZoomTransform>(zoomIdentity)
  let pull = $state(0) // how far it's being pulled past an end (see overscroll.ts)
  // Raw, not deeply reactive: these hold items from props, compared by identity.
  let selected = $state.raw<TimelineItem | TimelinePeriod>()
  let hovered = $state.raw<{ item: TimelineItem; x: number; y: number; note?: string }>()
  // The server draws the timeline at a guessed size with nothing restored;
  // it stays hidden until the first real view (this window's size, where you
  // left off) is in place, then fades in, so launching doesn't flash (see
  // .reveal in global.css).
  let ready = $state(false)
  let root: HTMLDivElement
  let svg: SVGSVGElement
  let behavior: ZoomBehavior<SVGSVGElement, unknown>
  let laidOut: number // the width the view was last laid out for

  const axisY = $derived(Math.max(FIRST_LANE_TOP + 2 * EVENT_GAP + 40, Math.round(height * 0.47)))
  const eventLanes = $derived(Math.floor((axisY - 40 - FIRST_LANE_TOP) / EVENT_GAP) + 1)
  const trackTop = $derived(axisY + TRACK_GAP)
  const peopleTop = $derived(kingdoms.kingdoms.length ? trackTop + kingdoms.rows * TRACK_ROW + 24 : axisY + 50)
  const peopleLanes = $derived(Math.max(1, Math.floor((height - STRIP - 30 - peopleTop) / PERSON_GAP) + 1))
  const itemY = (i: TimelineItem, lane: number) =>
    i.kind === "event" ? axisY - 40 - lane * EVENT_GAP : peopleTop + lane * PERSON_GAP

  const base = $derived(scaleLinear().domain(domain).range([0, width]))
  const k = $derived(transform.k)
  const x = $derived(scaleLinear().domain(domain).range([0, width * k]))

  // The window's left edge, in world pixels, and what slides the drawing there.
  // Pulled past an end, the drawing also stretches away from that end.
  const left = $derived(-transform.x)
  const slide = $derived.by(() => {
    const wide = stretch(pull, width)
    const end = pull < 0 ? width : 0
    return `matrix(${wide} 0 0 1 ${end - (left + end) * wide} 0)`
  })
  // What's drawn: the window and an eighth more, moving along in steps of an
  // eighth, so a drag only adds and removes things now and then. The steps count
  // from where the last zoom left off: from a fixed place, zooming would shift
  // them about, and things near the edges would come and go on every frame.
  const step = $derived(width / 8)
  const zoomedAt = $derived.by(() => (k, untrack(() => left)))
  const from = $derived(zoomedAt + Math.floor((left - zoomedAt) / step) * step)
  const to = $derived(from + width + step)
  const inWindow = ([x0, x1]: readonly number[]) => x1 > left && x0 < left + width
  // Where text starting at `start` goes: it sticks just inside the window's left
  // edge while its item runs off that side, up to `most`. Text that can't reach
  // the edge before the next step doesn't look at `left`, so drags leave it alone.
  const stick = (start: number, most: number) =>
    start >= from + step + INSET ? start : Math.max(start, Math.min(left + INSET, most))

  const ticks = $derived(
    scaleLinear()
      .domain([x.invert(from), x.invert(to)])
      .ticks(Math.max(2, Math.floor(width / 130)) * 1.125)
      .filter((t) => Number.isInteger(t) && t >= domain[0] && t <= domain[1]),
  )

  const isItem = (s: TimelineItem | TimelinePeriod | undefined): s is TimelineItem => !!s && "kind" in s
  const focus = $derived(isItem(selected) ? selected : undefined)
  // A selected kingdom also lights up its own line of kings.
  const related = $derived(new Set([...(focus?.related ?? []), ...(focus ? ownReigns(focus.id) : [])]))
  // Anything on the timeline (an item, a reign, a kingdom) by its id.
  const dimmed = (id: string) => !!focus && id !== focus.id && !related.has(id)

  // An item's footprint: its mark plus its label, which starts at the mark.
  // Attested people's traces fade out past their first and last sighting.
  const FADE = 16
  const pad = (i: TimelineItem) => (i.kind === "person" && !i.lifetime ? FADE : 6)
  function extent(i: TimelineItem): [number, number] {
    const x0 = x(i.start) - pad(i)
    return [x0, Math.max(x(i.end) + pad(i), x0 + labelWidth(i.name))]
  }
  // The selection and its connections jump the queue, so they're always shown.
  const priority = (i: TimelineItem) => (i === focus ? 2e9 : related.has(i.id) ? 1e9 + i.weight : i.weight)

  // Reigns and kingdoms are drawn in their own track, not in the event lanes.
  const onTrack = $derived(
    new Map(
      kingdoms.kingdoms.flatMap((k) => [
        [k.event, { kingdom: k }] as const,
        ...k.reigns.map((r) => [r.id, { kingdom: k, reign: r }] as const),
      ]),
    ),
  )
  // Lanes are packed for the whole timeline, not just what's in view, so
  // nothing changes lane mid-drag; lanes change only when the zoom does.
  const lanes = (kind: TimelineItem["kind"], maxLanes: number) =>
    packLanes(items.filter((i) => i.kind === kind && !onTrack.has(i.id)), priority, extent, maxLanes, 12).placed
  const eventLayout = $derived(lanes("event", eventLanes))
  const peopleLayout = $derived(lanes("person", peopleLanes))
  const drawn = $derived([eventLayout, peopleLayout].map((placed) => placed.filter(({ x0, x1 }) => x1 > from && x0 < to)))

  // --- Kingdoms track ----------------------------------------------------------

  // A kingdom's box: its label line, and the top and bottom of its blocks. The
  // united monarchy spans every row, so the track forks where the kingdom split.
  function rowBox(k: KingdomRow) {
    const [first, last] = k.row === "all" ? [0, kingdoms.rows - 1] : [k.row, k.row]
    const top = trackTop + first * TRACK_ROW
    return { label: top + 10, y0: top + TRACK_LABEL, y1: trackTop + last * TRACK_ROW + TRACK_LABEL + TRACK_BLOCK }
  }
  const kingdomLabel = (k: KingdomRow) => (k.region ? `${k.name} · ${k.region}` : k.name).toUpperCase()
  // Rough widths of the track's text, like labelWidth: spaced caps, italic serif.
  const capsWidth = (text: string) => text.length * 8
  const houseWidth = (text: string) => text.length * 6

  const trackView = $derived(
    kingdoms.kingdoms
      .filter((k) => x(k.end) > from && x(k.start) < to)
      .map((k) => ({
        k,
        box: rowBox(k),
        reigns: k.reigns.filter((r) => x(r.end) > from - 4 && x(r.start) < to + 4),
        labels: [
          { text: kingdomLabel(k), start: x(k.start), end: x(k.end), width: capsWidth(kingdomLabel(k)), tone: -1, year: k.start },
          ...k.houses
            .filter((h) => h.named)
            .map((h) => ({ text: h.name, start: x(h.start), end: x(h.end), width: houseWidth(h.name), tone: h.tone, year: h.start })),
        ],
      })),
  )
  // Where a reign's block is drawn. The main line is a segmented bar: a hairline
  // between kings, a wider gap where the house changes. A co-regent or rival
  // is a thin stripe just under the row.
  function reignBox(r: Reign, box: ReturnType<typeof rowBox>) {
    if (r.sub) {
      const x0 = x(r.start)
      return { x0, w: Math.max(3, x(r.end) - x0), y: box.y1 + 2 + (r.sub - 1) * 4, h: 3 }
    }
    const x0 = x(r.start) + (r.opens ? 1.5 : 0.5)
    const x1 = x(r.end) - (r.closes ? 1.5 : 0.5)
    return { x0, w: Math.max(3, x1 - x0), y: box.y0, h: box.y1 - box.y0 }
  }
  const tall = (k: KingdomRow) => k.row === "all" && kingdoms.rows > 1
  const kingWidth = (r: Reign, k: KingdomRow) => r.king.length * (tall(k) ? 7.6 : 6.4)

  function pickTrack(id: string) {
    const item = byId.get(id)
    if (item) selected = item
  }
  function ownReigns(id: string) {
    const at = onTrack.get(id)
    return at && !at.reign ? at.kingdom.reigns.map((r) => r.id) : []
  }
  const trackKind = (id: string) => {
    const at = onTrack.get(id)
    return at ? (at.reign ? "Reign" : "Kingdom") : "Event"
  }
  // What the card and tooltip say about a reign or kingdom.
  function trackNote(id: string) {
    const at = onTrack.get(id)
    if (!at) return undefined
    const { kingdom: k, reign } = at
    const name = k.region ? `${k.name} (${k.region.toLowerCase()})` : k.name
    const note = reign && reignNote(reign)
    if (reign) return `${name} · ${reign.house}${note ? ` · ${note}` : ""}`
    const houses = dynasties(k).length
    return `${k.reigns.length} kings · ${houses} royal ${houses === 1 ? "house" : "houses"}${k.fate ? ` · ${k.fate}` : ""}`
  }

  // Where links and the card attach to what's drawn: a mark's [left, right, y],
  // and its footprint, label included, which says whether it's in view.
  const anchors = $derived(
    new Map([
      ...drawn.flatMap((placed) =>
        placed.map(({ item, lane, x0, x1 }) => [item.id, [x(item.start), x(item.end), itemY(item, lane), [x0, x1]]] as const),
      ),
      ...trackView.flatMap(({ box, reigns }) =>
        reigns.map((r) => {
          const b = reignBox(r, box)
          return [r.id, [b.x0, b.x0 + b.w, b.y + b.h / 2, [b.x0, b.x0 + b.w]]] as const
        }),
      ),
    ]),
  )
  const anchor = (id: string) => {
    const a = anchors.get(id)
    return a && inWindow(a[3]) ? a : undefined
  }
  // A label never slides out of its item's footprint (where it could hit a neighbour).
  const labelX = (i: TimelineItem, xs: number, xe: number) => stick(xs, xe + 6 - labelWidth(i.name))

  // When an item is: a person we only see at a few dated moments says so, so
  // the span doesn't read as a lifetime.
  function when(i: TimelineItem) {
    const span = formatSpan(i.start, i.end)
    if (i.kind !== "person" || i.lifetime) return span
    const n = (i.marks ?? [i.start]).length
    return `Mentioned ${span} (${n} dated ${n === 1 ? "event" : "events"})`
  }

  const dotRadius = (i: TimelineItem) => 3 + 2.5 * Math.sqrt(i.weight / maxWeight)
  const ribbon = (i: TimelineItem) => 4 + 4 * Math.sqrt(i.weight / maxWeight)
  const strong = (i: TimelineItem) => i.weight > maxWeight * 0.12

  // Large era names, sized to the part of their band in view and clipped to it.
  const eraTitles = $derived(
    periods.flatMap((p) => {
      const [a, b] = [x(p.start), x(p.end)]
      const title = Math.max(a, left) + 20
      const size = Math.min(72, (Math.min(b, left + width) - title - 24) / (p.name.length * 0.85))
      return inWindow([a, b]) ? [{ p, a, b, title, size }] : []
    }),
  )
  const tickLabel = (year: number) => (year === 0 ? "BC | AD" : formatYear(year))

  // The years in view.
  const shown = $derived([x.invert(left), x.invert(left + width)])

  // --- Overview strip ---------------------------------------------------------

  const stripW = $derived(Math.max(200, Math.min(820, width - (width < 700 ? 32 : 380))))
  const stripX = $derived((width - stripW) / 2)
  const stripY = $derived(height - 44)
  const sx = $derived(scaleLinear().domain(domain).range([stripX, stripX + stripW]))
  const density = $derived.by(() => {
    const bins = new Map<number, number>()
    for (const i of items) {
      if (i.start < domain[0]) continue // starts before the first era
      const b = Math.floor(sx(i.start) / 4) * 4
      bins.set(b, (bins.get(b) ?? 0) + 1)
    }
    return [...bins]
  })
  function onStrip(e: PointerEvent) {
    if (e.type === "pointerdown") (e.currentTarget as Element).setPointerCapture(e.pointerId)
    else if (!(e.buttons & 1)) return
    behavior.translateTo(select(svg), base(sx.invert(e.offsetX)), height / 2)
  }

  // --- Zoom and navigation ----------------------------------------------------

  onMount(() => {
    // Measure now rather than waiting for the resize observer behind
    // bind:clientWidth, so the first view is laid out at the real size.
    width = laidOut = root.clientWidth
    height = root.clientHeight

    behavior = zoom<SVGSVGElement, unknown>()
      .scaleExtent([1, 800])
      // Sideways wheel (trackpads) pans instead (below); the strip handles its own drags.
      .filter(
        (e) =>
          !e.button &&
          !(e.target as Element).closest?.(".strip") &&
          (e.type !== "wheel" || Math.abs(e.deltaY) >= Math.abs(e.deltaX)),
      )
      .on("zoom", (e) => (transform = e.transform))
    select(svg).call(behavior)
    addInertia(behavior, svg, "x", addOverscroll(behavior, (px) => (pull = px)))

    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
      e.preventDefault()
      behavior.translateBy(select(svg), -e.deltaX / transform.k, 0)
    }
    svg.addEventListener("wheel", onWheel, { passive: false })

    const lookup = (id: string) => byId.get(id) ?? periods.find((p) => p.id === id)
    // A link to something on the timeline shows it; otherwise come back to
    // where you were.
    const view = remember<{ span: number[]; selected?: string }>("timeline")
    const fromHash = lookup(decodeURIComponent(location.hash.slice(1)))
    const saved = view.load()
    if (fromHash) choose(fromHash, false)
    else if (saved) {
      behavior.transform(select(svg), span(saved.span[0], saved.span[1]))
      selected = saved.selected ? lookup(saved.selected) : undefined
    } else behavior.transform(select(svg), span(opening, domain[1]))
    const forget = view.onLeave(() => ({ span: shown, selected: selected?.id }))
    // Show it once that view is drawn (two frames: past this update and its
    // layout), so nothing slides or fades into place on the way in.
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => (ready = true))))

    // The site search shows what's on the timeline here, in place.
    const onPick = (e: Event) => {
      const target = lookup((e as CustomEvent<{ id: string }>).detail.id)
      if (!target) return
      e.preventDefault()
      choose(target)
    }
    addEventListener("search-pick", onPick)
    return () => {
      cancelAnimationFrame(frame)
      svg.removeEventListener("wheel", onWheel)
      removeEventListener("search-pick", onPick)
      forget()
    }
  })

  // Keep zoom bounds in step with the window, and the same years in view when
  // its width changes (a phone turned on its side).
  $effect(() => {
    behavior
      ?.extent([
        [0, 0],
        [width, height],
      ])
      .translateExtent([
        [0, 0],
        [width, height],
      ])
    if (!width || width === laidOut) return
    const { x, k } = zoomTransform(svg)
    behavior.transform(select(svg), zoomIdentity.translate((x * width) / laidOut, 0).scale(k))
    laidOut = width
  })

  // A selection is shareable: it lives in the URL hash.
  $effect(() => {
    const hash = focus ? `#${focus.id}` : ""
    if (location.hash !== hash) setHash(hash.slice(1))
  })

  // The view that shows exactly [start, end], or as much of it as there is.
  function span(start: number, end: number) {
    const [x0, x1] = [base(Math.max(start, domain[0])), base(Math.min(end, domain[1]))]
    return zoomIdentity.scale(width / (x1 - x0)).translate(-x0, 0)
  }
  // Glide to show [start, end] with some room around it (or jump there).
  function flyTo(start: number, end: number, glide = true) {
    const pad = Math.max(8, (end - start) * 0.08)
    const view = span(start - pad, end + pad)
    if (glide) select(svg).transition().duration(ms(750)).call(behavior.transform, view)
    else behavior.transform(select(svg), view)
  }
  const zoomBy = (factor: number) => select(svg).transition().duration(ms(250)).call(behavior.scaleBy, factor)

  function pickPeriod(p: TimelinePeriod, glide = true) {
    flyTo(p.start, p.end, glide)
    selected = p
  }

  // Select an item and bring it into view, with enough context around it.
  function choose(target: TimelineItem | TimelinePeriod, glide = true) {
    if (!isItem(target)) return pickPeriod(target, glide)
    selected = target
    const mid = (target.start + target.end) / 2
    const half = Math.max(45, (target.end - target.start) * 0.75)
    flyTo(mid - half, mid + half, glide)
  }

  function onKey(e: KeyboardEvent) {
    if (e.target instanceof HTMLInputElement) return
    const step = width / 8 / transform.k
    if (e.key === "Escape") selected = undefined
    else if (e.key === "ArrowLeft") behavior.translateBy(select(svg), step, 0)
    else if (e.key === "ArrowRight") behavior.translateBy(select(svg), -step, 0)
    else if (e.key === "+" || e.key === "=") zoomBy(1.6)
    else if (e.key === "-") zoomBy(1 / 1.6)
    else return
    e.preventDefault()
  }

  // --- Selection card -----------------------------------------------------------

  const card = $derived.by(() => {
    if (!focus) return undefined
    const corner = { left: width - CARD_W - 24, top: CARD_TOP }
    const a = anchor(focus.id)
    if (!a) return corner
    // Beside the mark if there's room on either side; otherwise (a bar wider
    // than the window) tucked into the top right.
    const [x0, x1, y] = [a[0] - left, a[1] - left, a[2]]
    const top = Math.max(CARD_TOP, Math.min(y - 120, height - STRIP - 290))
    if (x1 + 28 + CARD_W < width - 16) return { left: x1 + 28, top }
    if (x0 - 28 - CARD_W > 16) return { left: x0 - 28 - CARD_W, top }
    return corner
  })
  const relatedPeople = $derived(
    (focus?.related ?? [])
      .map((id) => byId.get(id)!)
      .filter((i) => i.kind === "person")
      .sort((a, b) => b.weight - a.weight),
  )
  const relatedEvents = $derived((focus?.related ?? []).filter((id) => byId.get(id)?.kind === "event").length)
</script>

<svelte:window onkeydown={onKey} />

<div class="timeline reveal" class:ready bind:this={root} bind:clientWidth={width} bind:clientHeight={height}>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <svg
    class="veiled"
    bind:this={svg}
    viewBox="0 0 {width} {height}"
    role="application"
    aria-label="Timeline from Creation to the early church. Arrow keys pan, plus and minus zoom, slash searches."
    onclick={(e) => {
      if (e.target === svg || (e.target as Element).classList.contains("band")) selected = undefined
    }}
  >
    <defs>
      <linearGradient id="tl-axis" gradientUnits="userSpaceOnUse" x1="0" x2={width} y1="0" y2="0">
        <stop offset="0" style="stop-color: var(--gold); stop-opacity: 0" />
        <stop offset="0.12" style="stop-color: var(--gold)" />
        <stop offset="0.88" style="stop-color: var(--gold)" />
        <stop offset="1" style="stop-color: var(--gold); stop-opacity: 0" />
      </linearGradient>
      {#each [["tl-person", "--people"], ["tl-focus", "--accent"]] as [id, color] (id)}
        <linearGradient {id}>
          <stop offset="0" style="stop-color: var({color}); stop-opacity: 0.35" />
          <stop offset="0.15" style="stop-color: var({color})" />
          <stop offset="0.85" style="stop-color: var({color})" />
          <stop offset="1" style="stop-color: var({color}); stop-opacity: 0.35" />
        </linearGradient>
      {/each}
      <!-- An attested person's trace: no hard ends, since we don't know when they lived -->
      {#each [["tl-trace", "--people"], ["tl-trace-focus", "--accent"]] as [id, color] (id)}
        <linearGradient {id}>
          <stop offset="0" style="stop-color: var({color}); stop-opacity: 0" />
          <stop offset="0.3" style="stop-color: var({color}); stop-opacity: 0.7" />
          <stop offset="0.7" style="stop-color: var({color}); stop-opacity: 0.7" />
          <stop offset="1" style="stop-color: var({color}); stop-opacity: 0" />
        </linearGradient>
      {/each}
      <filter id="tl-glow" x="-20%" y="-300%" width="140%" height="700%">
        <feGaussianBlur stdDeviation="3" result="blur" />
        <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
      <radialGradient id="tl-vignette" cx="0.5" cy="0.45" r="0.8">
        <stop offset="0.55" style="stop-color: var(--edge); stop-opacity: 0" />
        <stop offset="1" style="stop-color: var(--edge)" />
      </radialGradient>
      {#each eraTitles as { p, a, b } (p.id)}
        <clipPath id="tl-clip-{p.id}"><rect x={a} y="0" width={b - a} height={height} /></clipPath>
      {/each}
      <clipPath id="tl-above-axis"><rect x={from} y="0" width={to - from} height={axisY} /></clipPath>
    </defs>

    <!-- Eras: alternating bands, a dotted edge, and the era's name writ large -->
    <g transform={slide}>
      {#each eraTitles as { p, a, b, title, size } (p.id)}
        <rect class="band" class:alt={periods.indexOf(p) % 2 === 1} x={a} y="0" width={b - a} {height} />
        <line class="era-edge" x1={a} x2={a} y1="70" y2={height - STRIP - 10} />
        {#if size >= 14}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <g class="era" onclick={() => pickPeriod(p)}>
            <text
              class="era-name"
              clip-path="url(#tl-clip-{p.id})"
              x={title - 4}
              y={ERA_TOP + size * 0.55}
              style="font-size: {size}px">{p.name.toUpperCase()}</text
            >
            <text class="era-dates" x={title} y={ERA_TOP + size * 0.55 + 24}>{p.when}</text>
          </g>
        {/if}
      {/each}
    </g>

    <!-- The time axis -->
    <line x1="0" x2={width} y1={axisY} y2={axisY} stroke="url(#tl-axis)" stroke-width="1.5" />
    <g transform={slide}>
      {#each ticks as t (t)}
        <line class="tick-mark" x1={x(t)} x2={x(t)} y1={axisY - 5} y2={axisY + 5} />
        <text class="tick" x={x(t)} y={axisY + 22} text-anchor="middle">{tickLabel(t)}</text>
      {/each}

      <!-- Kingdoms: who sat on each throne, each king coloured by his house -->
      {#each trackView as { k, box, reigns, labels } (k.id)}
        <g class="kingdom">
          {#each reigns as r (r.id)}
            {@const b = reignBox(r, box)}
            {@const w = kingWidth(r, k)}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <g
              class="reign tone-{r.tone}"
              class:sub={r.sub > 0}
              class:tall={tall(k)}
              class:dim={dimmed(r.id)}
              class:focus={focus?.id === r.id}
              onclick={(e) => {
                e.stopPropagation()
                pickTrack(r.id)
              }}
              onpointerenter={(e) => {
                if (e.pointerType !== "mouse") return
                const item = byId.get(r.id)
                if (item) hovered = { item, x: e.clientX, y: b.y + b.h, note: `${r.king} · ${r.note ?? r.house}` }
              }}
              onpointerleave={() => (hovered = undefined)}
            >
              {#if r.sub}<rect class="hit" x={b.x0} y={b.y - 3} width={b.w} height={b.h + 6} />{/if}
              <rect class="block" x={b.x0} y={b.y} width={b.w} height={b.h} rx={r.sub ? 1.5 : 2.5} />
              {#if !r.sub && b.w > w + 10}
                <text x={stick(b.x0 + 5, b.x0 + b.w - 5 - w)} y={b.y + b.h / 2 + (tall(k) ? 5 : 4)}>{r.king}</text>
              {/if}
            </g>
          {/each}
          {#each placeLabels(labels, left + INSET) as l (l.text + l.year)}
            {#if l.tone === -1}
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
              <text
                class="kingdom-name"
                class:dim={dimmed(k.event)}
                x={l.x}
                y={box.label}
                onclick={(e) => {
                  e.stopPropagation()
                  pickTrack(k.event)
                }}>{l.text}</text
              >
            {:else}
              <text class="house tone-{l.tone}" class:dim={!!focus} x={l.x} y={box.label}>{l.text}</text>
            {/if}
          {/each}
          {#if k.fate && x(k.end) + 8 < to}
            <text class="fate" x={x(k.end) + 8} y={(box.y0 + box.y1) / 2 + 4}>{k.fate}</text>
          {/if}
        </g>
      {/each}

      <!-- Links from the selection to its connections -->
      {#if focus && anchor(focus.id)}
        {@const [fx0, fx1, fy] = anchor(focus.id)!}
        {@const fx = (Math.max(fx0, left) + Math.min(fx1, left + width)) / 2}
        {#each focus.related as id (id)}
          {#if anchor(id)}
            {@const [tx0, tx1, ty] = anchor(id)!}
            {@const tx = (Math.max(tx0, left) + Math.min(tx1, tx0 + 60, left + width)) / 2}
            <path
              pathLength="1"
              class="link"
              class:to-event={byId.get(id)?.kind === "event"}
              d="M{fx},{fy} C{fx},{(fy + ty) / 2} {tx},{(fy + ty) / 2} {tx},{ty}"
            />
          {/if}
        {/each}
      {/if}

      <!-- Events above the axis, people below. Each item sits at its lane via a
           CSS transform, so a lane change on zoom glides rather than jumps. Events
           are clipped at the axis, so their stems can simply run long. -->
      {#each drawn as placed, section (section)}
        <g clip-path={section === 0 ? "url(#tl-above-axis)" : undefined}>
          {#each placed as { item, lane } (item.id)}
            {@const xs = x(item.start)}
            {@const xe = x(item.end)}
            {@const y = itemY(item, lane)}
            {@const span = item.end > item.start}
            <!-- Pointer layer; every item also has its own page and index entry. -->
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <g
              class="item {item.kind}"
              class:dim={dimmed(item.id)}
              class:focus={item === focus}
              style="transform: translateY({y}px)"
              onclick={(e) => {
                e.stopPropagation()
                selected = item
              }}
              onpointerenter={(e) => {
                if (e.pointerType === "mouse") hovered = { item, x: e.clientX, y }
              }}
              onpointerleave={() => (hovered = undefined)}
            >
              {#if item.kind === "event"}
                <line class="stem" x1={xs} x2={xs} y1="0" y2={axisY} />
                <rect class="hit" x={xs - 8} y="-22" width={Math.max(xe - xs, labelWidth(item.name)) + 16} height="30" />
                {#if span}
                  <rect class="bar" x={xs} y="-2.5" width={xe - xs} height="5" rx="2.5" />
                {/if}
                <circle class="dot" cx={xs} cy="0" r={dotRadius(item)} />
                <text class:strong={strong(item)} x={span ? labelX(item, xs, xe) : xs + dotRadius(item) + 5} y={span ? -9 : 4}
                  >{item.name}</text
                >
              {:else if !item.lifetime}
                <!-- Lifespan unknown: a dot for each dated sighting on a faded trace -->
                <rect class="hit" x={xs - FADE} y="-20" width={Math.max(xe - xs + 2 * FADE, labelWidth(item.name) + FADE)} height="30" />
                <rect
                  class="trace"
                  x={xs - FADE}
                  y="-1"
                  width={xe - xs + 2 * FADE}
                  height="2"
                  fill="url(#{item === focus ? 'tl-trace-focus' : 'tl-trace'})"
                />
                {#each item.marks ?? [item.start] as year (year)}
                  <circle class="sighting" cx={x(year)} cy="0" r={dotRadius(item) - 0.5} />
                {/each}
                <text class:strong={strong(item)} x={labelX(item, xs, xe)} y="-9">{item.name}</text>
              {:else}
                {@const h = ribbon(item)}
                <rect class="hit" x={xs - 6} y="-20" width={Math.max(xe - xs, labelWidth(item.name)) + 12} height="30" />
                <rect
                  class="ribbon"
                  x={xs}
                  y={-h / 2}
                  width={Math.max(6, xe - xs)}
                  height={h}
                  rx={h / 2}
                  style={xe - xs > 40 ? `fill: url(#${item === focus ? "tl-focus" : "tl-person"})` : ""}
                  filter={item === focus ? "url(#tl-glow)" : undefined}
                />
                <text class:strong={strong(item)} x={labelX(item, xs, xe)} y={-h / 2 - 5}>{item.name}</text>
              {/if}
            </g>
          {/each}
        </g>
      {/each}
    </g>

    <!-- Overview strip: the whole story, with a window on what's in view -->
    <g class="strip" onpointerdown={onStrip} onpointermove={onStrip} role="slider" aria-label="Overview" aria-valuenow={Math.round((shown[0] + shown[1]) / 2)} tabindex="-1">
      <rect class="strip-hit" x={stripX - 8} y={stripY - 10} width={stripW + 16} height="40" />
      {#each periods as p, n (p.id)}
        <rect class="strip-era" class:alt={n % 2 === 1} x={sx(p.start)} y={stripY} width={Math.max(0, sx(p.end) - sx(p.start) - 1.5)} height="18" rx="2" />
      {/each}
      {#each density as [bx, count] (bx)}
        <rect class="strip-bin" x={bx} y={stripY + 18 - Math.min(14, count * 1.3)} width="3" height={Math.min(14, count * 1.3)} />
      {/each}
      <rect
        class="strip-window"
        x={Math.max(stripX, sx(shown[0]))}
        y={stripY - 4}
        width={Math.max(4, Math.min(stripX + stripW, sx(shown[1])) - Math.max(stripX, sx(shown[0])))}
        height="26"
        rx="4"
      />
      <text class="strip-label" x={stripX} y={stripY + 36}>Creation</text>
      <text class="strip-label" x={stripX + stripW} y={stripY + 36} text-anchor="end">Early church</text>
    </g>

    <rect class="vignette" {width} {height} fill="url(#tl-vignette)" />
  </svg>

  {#if hovered && hovered.item !== focus}
    <div class="tooltip" style="left: {hovered.x + 14}px; top: {hovered.y + 10}px" in:fade={{ duration: 120 }}>
      <strong>{when(hovered.item)}</strong>
      <span>{hovered.note ?? hovered.item.name}</span>
    </div>
  {/if}

  {#if selected && card}
    <div class="card" style="left: {card.left}px; top: {card.top}px" aria-live="polite" in:scale={{ start: 0.96, duration: 200, easing: cubicOut }} out:fade={{ duration: 120 }}>
      <button type="button" class="close" aria-label="Close" onclick={() => (selected = undefined)}>×</button>
      {#if isItem(selected)}
        <p class="kind">
          {selected.kind === "person" ? (selected.lifetime ? "Person" : "Person · lifespan unknown") : trackKind(selected.id)}
        </p>
        <h2>{selected.name}</h2>
        <p class="when">{when(selected)}{selected.eras ? ` · ${selected.eras}` : ""}</p>
        {#if trackNote(selected.id)}<p class="when throne">{trackNote(selected.id)}</p>{/if}
        {#if selected.summary}<p class="summary">{selected.summary}</p>{/if}
        {#if relatedPeople.length}
          <div class="chips">
            <span class="label">{selected.kind === "person" ? "Family" : onTrack.get(selected.id)?.reign ? "King" : "People"}</span>
            {#each relatedPeople.slice(0, 5) as p (p.id)}
              <button type="button" class="chip" onclick={() => choose(p)}>{p.name}</button>
            {/each}
            {#if relatedPeople.length > 5}<span class="more">+{relatedPeople.length - 5} more</span>{/if}
          </div>
        {/if}
        {#if relatedEvents}
          <p class="events">{relatedEvents} {relatedEvents === 1 ? "event" : "events"} on the timeline</p>
        {/if}
        <a href={entityUrl(selected)}>Open {selected.kind === "person" ? "person" : trackKind(selected.id).toLowerCase()} →</a>
      {:else}
        <p class="kind">Era</p>
        <h2>{selected.name}</h2>
        <p class="when">{selected.when}</p>
        {#if selected.summary}<p class="summary">{selected.summary}</p>{/if}
      {/if}
    </div>
  {/if}

  <div class="corner">
    <p>Scroll to zoom · drag to move · click anyone</p>
  </div>
  <div class="zoom-buttons" role="group" aria-label="Zoom">
    <button type="button" class="icon-button" aria-label="Zoom out" onclick={() => zoomBy(1 / 1.6)}>−</button>
    <button type="button" class="icon-button" aria-label="Zoom in" onclick={() => zoomBy(1.6)}>+</button>
  </div>
</div>

<style>
  .timeline {
    position: relative;
    height: 100%;
    overflow: hidden;
    background: var(--paper);
  }
  svg {
    display: block;
    width: 100%;
    height: 100%;
    cursor: grab;
    user-select: none;
    touch-action: none; /* every pinch and drag is the timeline's, never the browser's */
    font-family: var(--sans);
  }
  svg:active {
    cursor: grabbing;
  }

  .band {
    fill: transparent;
  }
  .band.alt {
    fill: var(--band);
  }
  .era-edge {
    stroke: var(--gold);
    stroke-opacity: 0.25;
    stroke-dasharray: 2 6;
  }
  .era {
    cursor: pointer;
  }
  .era-name {
    font-family: var(--serif);
    font-weight: 600;
    letter-spacing: 0.1em;
    fill: var(--title);
    transition: fill 0.2s;
  }
  .era:hover .era-name {
    fill: var(--gold);
    fill-opacity: 0.35;
  }
  .era-dates {
    font-size: 11px;
    letter-spacing: 0.18em;
    fill: var(--ink-3);
  }
  .tick-mark {
    stroke: var(--gold);
    stroke-opacity: 0.6;
  }
  .tick {
    font-size: 11px;
    fill: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }

  .item {
    cursor: pointer;
    transition:
      opacity 0.2s,
      transform 0.28s cubic-bezier(0.2, 0.7, 0.3, 1);
    /* Fade in when added: CSS, as a zoom can add dozens of items a frame */
    animation: appear 0.18s;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }
  .item.dim {
    opacity: 0.18;
  }
  .hit {
    fill: transparent;
  }
  .item text {
    font-size: 12px;
    fill: var(--ink-2);
  }
  .item text.strong {
    fill: var(--ink);
    font-weight: 600;
  }
  .person text.strong {
    font: 600 14px var(--serif);
  }
  .item:hover text {
    fill: var(--ink);
  }
  .item.focus text {
    fill: var(--accent);
    font: 600 16px var(--serif);
  }
  .stem {
    stroke: var(--rule);
  }
  .item.focus .stem,
  .item:hover .stem {
    stroke: var(--gold);
  }
  .bar,
  .dot {
    fill: var(--events);
  }
  .dot {
    stroke: var(--paper);
    stroke-width: 2;
    paint-order: stroke;
  }
  .ribbon {
    fill: var(--people);
  }
  .sighting {
    fill: var(--people);
    stroke: var(--paper);
    stroke-width: 1.5;
    paint-order: stroke;
  }
  .item.focus .ribbon,
  .item.focus .sighting {
    fill: var(--accent);
  }
  .link {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.2;
    opacity: 0.6;
  }
  /* Links draw themselves out from the selection (pathLength="1"). */
  .link:not(.to-event) {
    stroke-dasharray: 1;
    stroke-dashoffset: 1;
    animation: draw 0.6s ease-out forwards;
  }
  @keyframes draw {
    to {
      stroke-dashoffset: 0;
    }
  }
  .link.to-event {
    animation: appear 0.6s ease-out;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }
  .link.to-event {
    stroke-dasharray: 3 3;
    opacity: 0.45;
  }

  /* Kingdoms track. Each house has a tone (.tone-N in global.css): David's
     line is gold, so it reads at a glance through Judah. */
  .reign {
    cursor: pointer;
    transition: opacity 0.2s;
  }
  .reign .block {
    fill: var(--tone);
    fill-opacity: 0.26;
    transition: fill-opacity 0.15s;
  }
  .reign.tone-0 .block {
    fill-opacity: 0.36;
  }
  .reign.sub .block {
    fill-opacity: 0.85;
  }
  .reign:hover .block {
    fill-opacity: 0.5;
  }
  .reign.focus .block {
    fill-opacity: 0.55;
    stroke: var(--accent);
    stroke-width: 1.5;
  }
  .reign text {
    font-size: 11.5px;
    fill: var(--ink-2);
    pointer-events: none;
  }
  .reign:hover text,
  .reign.focus text {
    fill: var(--ink);
  }
  .reign.tall text {
    font: 600 13px var(--serif);
    fill: var(--ink);
  }
  .reign.dim,
  .house.dim,
  .kingdom-name.dim {
    opacity: 0.3;
  }
  .kingdom-name {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.16em;
    fill: var(--ink-3);
    cursor: pointer;
  }
  .kingdom-name:hover {
    fill: var(--accent);
  }
  .house {
    font: italic 11.5px var(--serif);
    fill: color-mix(in srgb, var(--tone) 65%, var(--ink));
    pointer-events: none;
  }
  .fate {
    font: italic 11.5px var(--serif);
    fill: var(--ink-3);
    pointer-events: none;
  }
  .card .throne {
    color: var(--gold);
  }

  .strip {
    cursor: pointer;
  }
  .strip-hit {
    fill: transparent;
  }
  .strip-era {
    fill: var(--band);
    stroke: var(--rule);
  }
  .strip-era.alt {
    fill: var(--rule);
  }
  .strip-bin {
    fill: var(--events);
    opacity: 0.55;
  }
  .strip-window {
    fill: var(--gold);
    fill-opacity: 0.12;
    stroke: var(--gold);
    stroke-width: 1.5;
  }
  .strip-label {
    font-size: 11px;
    fill: var(--ink-3);
  }
  .vignette {
    pointer-events: none;
  }

  .card {
    position: absolute;
    width: 340px;
    padding: 1rem 1.15rem 1.1rem;
    border-radius: 12px;
    background: var(--surface);
    border: 1px solid color-mix(in srgb, var(--gold) 45%, transparent);
    box-shadow: 0 14px 40px rgb(40 30 15 / 0.18);
    transition:
      left 0.3s,
      top 0.3s;
  }
  .card .kind {
    margin: 0;
    font: 600 0.65rem var(--sans);
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--gold);
  }
  .card h2 {
    margin: 0.2rem 0 0.1rem;
    font-size: 1.5rem;
  }
  .card .when {
    margin: 0;
    font-size: 0.82rem;
    color: var(--ink-2);
  }
  .card .summary {
    margin: 0.6rem 0;
    font: 0.95rem/1.5 var(--serif);
    color: var(--ink-2);
  }
  .card .close {
    position: absolute;
    top: 0.5rem;
    right: 0.6rem;
    border: 0;
    background: none;
    font-size: 1.2rem;
    color: var(--ink-3);
    cursor: pointer;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
    margin: 0.5rem 0;
    font-size: 0.78rem;
  }
  .chips .label {
    width: 3.5rem;
    color: var(--ink-3);
  }
  .chip {
    font: inherit;
    padding: 0.1rem 0.55rem;
    border: 0;
    border-radius: 999px;
    background: var(--wash);
    color: var(--ink);
    cursor: pointer;
  }
  .chip:hover {
    background: var(--rule);
  }
  .more,
  .events {
    color: var(--ink-3);
    font-size: 0.78rem;
  }
  .events {
    margin: 0 0 0.6rem;
  }
  .card a {
    font-size: 0.85rem;
  }

  .corner {
    position: absolute;
    left: max(1.5rem, env(safe-area-inset-left));
    bottom: max(1.4rem, env(safe-area-inset-bottom));
    font-size: 0.75rem;
    color: var(--ink-3);
  }
  .corner p {
    margin: 0;
  }

  /* Phones: the card becomes a bottom sheet; the corner hint gives way to the strip. */
  @media (max-width: 700px) {
    .card {
      left: 0.75rem !important;
      right: 0.75rem;
      top: auto !important;
      bottom: 5.5rem;
      width: auto;
    }
    .corner {
      display: none;
    }
  }
</style>
