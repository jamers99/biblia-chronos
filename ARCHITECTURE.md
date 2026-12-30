# Architecture

This is the technical plan for Biblia Chronos and the reasoning behind it, so contributors start from the same place. The first version (the History of Israel timeline, map, and record pages) is built on it; [What's built](#whats-built) maps the plan to the code. If you want to change a decision, open an issue that takes the reasoning here into account.

## Constraints

Four things shape the decisions below. When a trade-off isn't obvious, favor the one higher in this list:

1. Desktop-first, mobile-capable. The main experience is large screens with dense visualizations. Mobile should work and feel good, but it's secondary.
2. Fast. Quick to load, light on JavaScript, visualizations that feel responsive.
3. Simple. Readable code, easy to understand and maintain.
4. Static. No server, no runtime database, no per-user state. The whole site is files you can host on GitHub Pages or any container.

## The shape of the project

Biblia Chronos is a read-only reference site. There are no accounts and nothing to save; the same curated data ships to everyone. That's what lets it stay static and fast.

## Stack

- Astro for the site. It ships no JavaScript by default and only hydrates the interactive pieces (a timeline, a map), which keeps pages light. Static output drops straight onto GitHub Pages.
- Svelte for those interactive pieces. Small, little boilerplate, easy to read.
- TypeScript everywhere.
- D3 modules (`d3-scale`, `d3-time`, `d3-hierarchy`, `d3-geo`) for the math behind charts and layouts, with Svelte rendering the SVG. This avoids D3's more awkward DOM API.
- MapLibre GL for real maps, or plain SVG/GeoJSON for stylized kingdom borders. We went with the latter: a stylized SVG basemap from Natural Earth data, so the site needs no tile server.
- Tailwind, or plain CSS with design tokens, for styling. We went with plain CSS: tokens in `src/styles/global.css` and scoped component styles.
- Zod for validating data and generating its TypeScript types.

We considered SvelteKit as a single framework for everything but chose Astro because the site is mostly static content with a few rich widgets, which is what Astro is best at.

## Data

The data is the heart of the project, and it lives as human-readable files (YAML/JSON) in git. That's deliberate: contributors add a king, fix a date, or attach a source through normal pull requests, and those changes diff and review cleanly. A binary database file wouldn't.

At build time we validate the files with Zod, run integrity checks (every reference points to a real record, no orphans, citations present, dates that make sense), and compile everything into small JSON bundles, one per visualization. The site loads each bundle only when it's needed. In practice each visualization's page computes its slice at build time and hands it to its island as props, so the bundle is inlined into the one page that needs it and there's no fetch or loading state.

So there's no database in the browser. Shipping SQLite to the client would mean a large WebAssembly download just to query a few thousand records, with no real benefit over plain JSON.

### Exploring connections

"How do these people, places, and events connect?" is a graph question, and graphs are easy to handle in memory at this size. Each record has a stable id, and relationships are edges like `{ from, to, type }`, where type is something like `parent-of`, `reigned-over`, or `traveled-to`. At runtime we build an index once and walk the graph for things like a person's ancestors, everyone alive in a given period, or the path between two people. The [graphology](https://graphology.github.io/) library gives us traversal and shortest-path for free if we want them. So far a plain adjacency index (`src/lib/data/graph.ts`) has been enough. The Connections page finds the path between any two records in the browser: the links ship as one small file (`/connections.json`, about 55 KB gzipped, each id written once) and a weighted shortest-path search (`src/lib/connections.ts`) walks them. It's weighted because the plain shortest path cheats, running nearly everything through a hub like Jerusalem or the Genealogy of Jesus: family links are cheap, passing through a busy record costs more, and groups, regions, God, and the Holy Spirit are a last resort. Places are timeless, so stepping through one also costs about a step for every generation between the dated records on either side: Abraham at Hebron doesn't lead straight to David at Hebron.

If the integrity checks ever outgrow simple scripts, SQLite is a fine tool to run them at build time. It just never ships to the browser.

### Dates and modeling

Biblical chronology is contested, and we want to present the evidence fairly, so a date is a range with a citation rather than a single number, optionally tagged with the chronology it comes from (for example Thiele or Albright). The core records are Person, Event, Place, Kingdom or Empire, Period, ScriptureRef, and the relationships that connect them.

Every record still points at where it came from, but we keep that cheap. Sources live in their own small table (title, author, url, license), and each record just references one by a short key like `source: "theographic"`. Since nearly everything starts from the same import, that key repeats harmlessly and the per-record cost is a single string. When a record has its own citation (a specific scholar's date, a particular dictionary entry), it references a different source key instead.

### Seed data

[Theographic Bible Metadata](https://github.com/robertrouse/theographic-bible-metadata) (CC-BY-SA 4.0) is our starting dataset. It already covers people, places, events, people-groups, and verses with the relationships between them, which lines up closely with the model above. It's an Airtable export, though, so we don't use it raw. We vendor a pinned snapshot of it into the repo and run it through an import step that converts it into our shape. That step is where the data becomes ours and stays clean.

The import does roughly this:

- Re-keys records to human-readable ids. Theographic provides lookup slugs like `aaron_1`; we make those canonical and keep the Airtable `rec…` ids only as a temporary mapping during import. This gives clean URLs and data that survives a future re-export.
- Flattens their typed relationship fields (`father`, `mother`, `children`, `partners`, `memberOf`) into the generic `{ from, to, type }` edges our graph uses.
- Normalizes the rest: dates from strings like `"-1573"` into numbers and date ranges, and dropping Airtable bookkeeping.
- Validates the output with Zod so a bad re-sync fails the build instead of reaching the browser.

Two things to plan around. Their dates follow a single chronology (Floyd Nolen Jones's, with Todd Atwood's timelines for Acts) with no per-record citations, so the import points everything at one `theographic` source key by default, and we override individual records later when we want to cite a specific scholar or show an alternative date. And a couple of our entities aren't first-class in their data: periods may need to be derived (or pulled from their CSV folder), and kingdoms/empires we model ourselves as a layer over places, periods, and events.

Because the data is CC-BY-SA, we attribute it in the `data/` directory and in the app's credits, and re-sync deliberately by re-running the importer and reviewing the diff.

## Rust and WebAssembly

I considered using Rust and WebAssembly as I'd love to dig into that personally more, but WebAssembly isn't ready for gui stuff yet, so we're sticking with TypeScript. The visualizations are DOM- and SVG-heavy, and JavaScript is the best at that for now, plus keeping one language keeps the bar low for contributors. If a specific calculation ever turns out to be slow (a large genealogy layout, say), we can move just that piece into a WebAssembly module behind a plain function call. That's the only place Rust would earn its keep at runtime, and only once a profiler points at it.

## What "fast" means

Concretely: on a desktop everything should feel smooth and immediate, with no visible lag while panning a map or scrubbing a timeline. On an older phone a little slowdown is acceptable as long as the site stays usable. It's okay if side load is a little slower at first, as long as the site feels light once it's loaded.

## What's built

| Piece | Where |
|---|---|
| Schema, loading, overrides merge, graph index | `src/lib/data/` |
| Integrity checks (run before every build) | `scripts/check-data.ts` |
| Dates and eras, scripture citations, genealogy | `src/lib/chronology.ts`, `scripture.ts`, `family.ts` |
| Timeline: data + lane packing / island | `src/lib/timeline.ts` / `src/components/Timeline.svelte` |
| Panning: the glide after a swipe / the stretch at the timeline's ends | `src/lib/inertia.ts` / `src/lib/overscroll.ts` |
| Map: projection + basemap / data / island | `src/lib/geo.ts` / `src/lib/map.ts` / `src/components/PlaceMap.svelte` |
| Pages for every person, place, event, and group | `src/pages/` |
| Site bar, menu, and settings (theme, review mode) | `src/layouts/Page.astro` |
| Review mode: verdict buttons, the submit bar, the issue link, reports to Theographic | `src/components/ReviewMode.astro`, `src/lib/review.ts`, `src/lib/upstream.ts` |
| The review queue: filters, groups, most severe first | `src/pages/review/`, `src/components/ReviewQueue.svelte`, `src/lib/review-filter.ts`, `src/lib/data/review-queue.ts` |
| Connections: links bundle + weighted path search / `/connections.json` / page | `src/lib/connections.ts` / `src/pages/connections.json.ts` / `src/pages/connections/` |
| Site search: index + ranking / `/search.json` / box | `src/lib/search.ts` / `src/pages/search.json.ts` / `src/components/SiteSearch.astro` |
| Views remember where you were (on this device), and the app reopens on the last one | `src/lib/remember.ts`, `src/layouts/Page.astro` |
| Hand-authored eras | `data/overrides/periods.json` |
| Kingdoms track: kings by kingdom and house | `data/overrides/kingdoms.json` / `src/lib/kingdoms.ts` |
| Basemap geography | `data/geo/` |

The logic lives in pure modules under `src/lib/` with tests next to them (`npm test`); the Svelte islands only render and handle input. Everything that can run at build time does: places are projected and timeline items are computed during the build, so the browser gets plain numbers and never loads d3-geo or the full dataset. The one exception is the search index, a trimmed list of names (about 60 KB gzipped) fetched the first time someone searches.
