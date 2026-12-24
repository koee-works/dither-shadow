# dither-shadow

Dithered box shadows for the web. Configured in CSS, baked to a bitmap once.
No dependencies.

```sh
npm install dither-shadow
```

```js
import DitherShadow from 'dither-shadow';
import 'dither-shadow/css';

DitherShadow.init();
```

Or as a plain script, with no build step:

```html
<link rel="stylesheet" href="dist/dither-shadow.css">
<script src="dist/dither-shadow.js"></script>

<div class="card" data-dither-shadow>…</div>

<script>DitherShadow.init();</script>
```

ESM, CommonJS and a global build all ship in `dist/`, with TypeScript types in
`types/`. Importing the module in Node is safe — nothing touches the DOM until
you call something — though `bake()` itself still needs a browser canvas.

```css
.card {
  --ds-offset-y: 14px;
  --ds-blur: 38px;
  --ds-pixel: 3px;
  --ds-algorithm: atkinson;
  --ds-strength: 0.35;
}
```

## Spec

Every property is a CSS custom property, so it cascades, inherits, and can be
scoped or themed like anything else. Set them on the element, on a container,
or on `:root`.

The properties fall into two groups, and the division is worth keeping in
mind because it decides where each one belongs in your stylesheet.

**Character** — the material the shadow is made of. A set of components wants
one character throughout, or it looks assembled from different places.

| Property | Unit | Default | What it does |
| --- | --- | --- | --- |
| `--ds-algorithm` | keyword | `atkinson` | Which dither; see below |
| `--ds-pixel` | px | `3px` | Dither cell size — the visible pixel |
| `--ds-levels` | 2–8 | `2` | Alpha steps. `2` = pure on/off dots |
| `--ds-gamma` | 1–4 | `2` | Falloff curve exponent; higher is tighter |
| `--ds-screen` | 2–64 cells | `6` | Line or dot spacing, for `lines` and `halftone` |
| `--ds-angle` | degrees | `45` | Screen angle, for `lines` and `halftone` |
| `--ds-color` | any color | `#000` | Alpha is respected |
| `--ds-type` | `outset` \| `inset` | `outset` | Shadow outside or inside the element |

**Elevation** — how high the thing floats. Meant to differ per component;
giving a dialog a button's elevation throws the hierarchy away.

| Property | Unit | Default | What it does |
| --- | --- | --- | --- |
| `--ds-offset-x` | px | `0` | Horizontal shadow offset |
| `--ds-offset-y` | px | `12px` | Vertical shadow offset |
| `--ds-blur` | px | `32px` | Falloff distance past the shape |
| `--ds-spread` | px | `0` | Grow (+) or shrink (−) the shape |
| `--ds-strength` | 0–1 | `0.35` | Peak shadow density |

Two more sit in neither: one follows the element's shape, the other is about
output.

| Property | Unit | Default | What it does |
| --- | --- | --- | --- |
| `--ds-radius` | px | element's own | Corner radius; omit to read the element's |
| `--ds-print` | `auto` \| `off` | `auto` | Whether this shadow prints |

### Writing character once

These are ordinary custom properties, so they inherit — which means the split
is not just a way of talking. Put the character on a container and the
elevation on each component, and the system falls out of the cascade:

```css
:root {                      /* the material, written once */
  --ds-algorithm: atkinson;
  --ds-pixel: 3px;
  --ds-levels: 2;
  --ds-gamma: 2;
  --ds-color: #000;
}

.card   { --ds-offset-y: 14px; --ds-blur: 38px; --ds-strength: 0.35; }
.dialog { --ds-offset-y: 24px; --ds-blur: 60px; --ds-strength: 0.45; }
.btn    { --ds-offset-y:  5px; --ds-blur: 12px; --ds-strength: 0.4;  }
```

Changing `--ds-pixel` on `:root` then re-coarsens every shadow at once, while
each component keeps its own height. A theme can override character under a
class or a media query the same way.

Both lists are exported, so tooling can rely on the same split rather than
reinventing it:

```js
import { groups, cssName } from 'dither-shadow';

groups.character  // ['algorithm','pixel','levels','gamma','screen','angle','color','type']
groups.elevation  // ['offsetX','offsetY','blur','spread','strength']
cssName.pixel     // '--ds-pixel'
```

### Algorithms

| Value | Character |
| --- | --- |
| `atkinson` | Sparse and open. Error diffusion that spreads only 6/8 of the error, which keeps highlights and shadows clean. The classic Mac look. |
| `floyd` | Floyd–Steinberg. Denser, more even, preserves average density exactly. |
| `bayer4` | Ordered 4×4. Visible crosshatch, very regular. |
| `bayer8` | Ordered 8×8. Finer crosshatch, smoother ramp. |
| `blue` | Interleaved gradient noise. Even grain, no visible structure. |
| `white` | Plain random. Clumpy by nature. |
| `lines` | Angled lines that get thicker as the shadow darkens. |
| `halftone` | Print-style dots that grow until they merge. |

`--ds-levels: 2` with a low `--ds-strength` is the authentic look: fully
opaque dots whose *coverage* carries the gradient, rather than dots that fade.
Raise `levels` if you want a softer ramp.

## How it works

A dithered gradient is not something CSS can express. Dithering needs a
per-pixel threshold comparison, and error diffusion is sequential — each
pixel's rounding error feeds the next — so it cannot run as a pure shader pass
either.

So the shadow is computed once and baked:

1. The element's size and corner radius give a rounded-rectangle signed
   distance field. Distance from the shape becomes shadow density.
2. The field is sampled once per dither cell, not once per pixel, so the cells
   stay visible at whatever `--ds-pixel` you set.
3. The chosen dither algorithm quantises that density grid.
4. The grid is painted to a canvas and scaled up with nearest-neighbour, then
   emitted as a PNG data URL.
5. The script writes the URL and the layer insets into private `--ds-_*`
   properties. All painting happens in `dither-shadow.css`, on a `::before`
   layer behind the element.

Bakes are cached by size plus spec, so identical components share one bitmap.
A typical bake is well under a millisecond, and after it there is no per-frame
cost at all — it is a background image like any other.

## API

```js
DitherShadow.init(root)      // find [data-dither-shadow], bake, watch for resize
DitherShadow.refresh(root)   // re-read every spec and re-bake (after a theme change)
DitherShadow.apply(el)       // one element
DitherShadow.bake(spec)      // → { url, insets, width, height, ms }
DitherShadow.toCSS(el, sel)  // → static CSS, see below
DitherShadow.stats           // { bakes, hits, lastMs, cells }
```

## Shipping without the runtime

If the shadow never changes size, you do not need the script in production.
Tune it, then call:

```js
DitherShadow.toCSS(document.querySelector('.card'), '.card')
```

which returns ready-to-paste CSS:

```css
.card { position: relative; }
.card::before {
  content: "";
  position: absolute;
  inset: -24px -38px -52px -38px;
  background-image: url("data:image/png;base64,…");
  background-size: 100% 100%;
  image-rendering: pixelated;
  z-index: -1;
  pointer-events: none;
}
```

That is bare CSS with no JavaScript at all. The cost is file size — a data URL
for a card-sized shadow runs about 19 kB — and the shadow is locked to that one
element size.

## Corner radii

Left alone, the shadow reads the element's own corners, and reads them
properly: each of the four separately, percentages resolved against the box,
and the CSS overlap rule applied when two radii on one side would exceed the
side's length. A tab with `border-radius: 14px 14px 0 0` casts a shadow with
square bottom corners; an avatar at `border-radius: 50%` gets a round one.

Passing `--ds-radius` overrides all four at once. Through the JavaScript API a
spec may also carry `radius: [topLeft, topRight, bottomRight, bottomLeft]`.

One approximation: the distance field models *circular* corners, so an
elliptical corner — `border-radius: 100px 20px`, or a percentage on a
non-square box — is approximated by its smaller radius. That is exact whenever
the two agree, which covers every uniform radius and every percentage on a
square.

## Inset shadows

`--ds-type: inset` puts the shadow inside the element, hugging the inner edge,
the way `box-shadow: inset` does. `--ds-offset-y: 10px` shifts the inner shape
down and so darkens the top edge; `--ds-spread` pulls the shadow further in.

It is painted differently, and the reason matters. An outset shadow lives on a
`::before` at `z-index: -1`, behind the element — which is exactly where an
inset shadow must *not* be, or the element's own background buries it. So an
inset shadow is set as a `background-image` on the element itself, where the
cascade already puts it above the background colour and below the content. The
library switches between the two by writing `data-ds-type` on the host, and
`dither-shadow.css` keys off it.

That brings two consequences worth knowing:

- **The host's own `background-image` is taken over.** A gradient or texture on
  an inset host will be replaced. Use a wrapper if you need both.
- **`image-rendering: pixelated` is inherited.** Content images inside an inset
  host render nearest-neighbour unless they set their own value.

In exchange, an inset shadow is simpler to ship than an outset one: no
pseudo-element, no `position: relative`, no stacking context to arrange, and
the bitmap is exactly the element's box with no overhang.

```css
.well {
  --ds-type: inset;
  --ds-offset-y: 8px;
  --ds-blur: 20px;
  --ds-pixel: 2px;
  --ds-strength: 0.4;
}
```

## Printing

This is the one place a dithered shadow is strictly better than a blurred
one. A printer has no grey: it halftones a gradient, and a soft shadow comes
out as mud. A dithered shadow is already one bit — the same kind of thing the
printer would have made, except the cell size was chosen rather than guessed —
so it prints as drawn.

The only obstacle is that browsers drop background images when printing
unless asked not to, and this shadow is a background image on both paths.
`dither-shadow.css` asks, with `print-color-adjust: exact` inside
`@media print`. Nothing to configure.

Shadows you would rather not spend ink on:

```css
.card { --ds-print: off; }    /* screen unchanged, hidden when printing */
```

At 300 dpi a bitmap baked at 1× is scaled about 3.1×, so cells land on three
or four printer dots rather than a whole number. At that size the unevenness
is not visible, and `image-rendering: pixelated` keeps the edges hard.

## Baking off the main thread

`bake()` runs where you call it. `bakeAsync()` hands the expensive half to a
Web Worker once a job passes roughly 20,000 dither cells, below which the
round trip costs more than the work. `init()`, `refresh()` and the resize
observer use the async path already; `applyAsync()` is the per-element form.

```js
await DitherShadow.bakeAsync(spec);   // same bitmap, off-thread
```

Measured on a 900×480 hero, worst frame gap during the bake:

| | sync | via worker |
| --- | --- | --- |
| `pixel: 3` | 27.2 ms | 19.2 ms |
| `pixel: 1` | 52.5 ms | 17.1 ms |

Three dropped frames become about one. The residue is the encode — painting
cells into a canvas and reading out a PNG — which needs a DOM and so stays on
the main thread; only the density field and the dither move.

The worker is inlined in the bundle as a blob URL, so there is no second file
to serve and no path to configure. Its source is lifted verbatim out of
`src/core.js` at build time rather than written twice, so the two threads
cannot drift; a test asserts they produce identical bitmaps. If `Worker` is
unavailable, the page has no origin to mint a blob URL from, or the worker
throws, everything falls back to the synchronous path and nothing is lost but
the latency.

Bakes are cached by size and spec, capped at 160 entries, and evicted
least-recently-used. Without the cap, dragging an element wider would keep one
bitmap for every pixel of travel.

## Dynamic layouts

Baking a bitmap does not mean the shadow is static. The *exported* CSS is
frozen, but the library re-bakes: every host is watched by a `ResizeObserver`,
and a size change schedules a fresh bake on the next frame. What matters is
what that costs.

Measured in Chromium, one bake, cache cold:

| Element | Bitmap | Cells | Bake |
| --- | --- | --- | --- |
| Button 104×34, pixel 2 | 128×60 | 1.9k | 0.7 ms |
| Card 268×140, pixel 3 | 344×216 | 8.3k | 1.8 ms |
| Dialog 320×170, pixel 4 | 440×290 | 8.0k | 1.6 ms |
| Hero 900×480, pixel 3 | 1020×600 | 68k | 9 ms |
| Hero 900×480, pixel 1 | 1020×600 | 612k | 35 ms |

A cache hit costs about 2.8 µs, so a list of two hundred same-sized rows pays
for one bake. A simulated drag-resize — sixty distinct widths, nothing reused —
ran at 1.69 ms per frame for a card, roughly a tenth of a 60 fps budget.

Cost tracks cell count, which is bitmap area over `pixel²`:

```
cells ≈ (w + 2·reach) · (h + 2·reach) / pixel²      where reach = blur + spread
```

That is the whole story of the last two rows: same element, `pixel` 3 → 1, nine
times the cells, 35 ms and a dropped frame. Large *and* fine is the expensive
corner. PNG encoding is not the bottleneck — 0.3 ms of the card's 1.8 ms — so
the dither loop itself is what you are paying for.

**Fine as-is:** components mounting and unmounting (call `apply()` on mount and
the observer takes it from there), content-driven height changes, responsive
breakpoints, theme switches through `refresh()`, long lists of uniform rows.

**Not this:** a shadow that has to change every frame — a pulsing glow, a spring
animation on a large panel, a drag-resize of something hero-sized. Re-baking
sixty times a second is the wrong shape for the problem; render it in a
fragment shader instead, where the cost is per-frame on the GPU and the size is
free.

### Hover and press states

These look dynamic but are not: there are two fixed shadows, not a continuum.
Bake both and swap layers rather than re-baking on pointer events. The library
owns `::before`, so a hand-written two-state rule uses `::before` and `::after`,
each with its own insets — the states have different blur and offset, so they
cannot share one inset.

```css
.btn { position: relative; }

.btn::before,
.btn::after {
  content: "";
  position: absolute;
  background-size: 100% 100%;
  image-rendering: pixelated;
  z-index: -1;
  pointer-events: none;
  transition: opacity 120ms ease;
}

/* resting */
.btn::before {
  inset: -6px -10px -14px -10px;
  background-image: url("data:image/png;base64,…");
  opacity: 1;
}

/* raised */
.btn::after {
  inset: -14px -24px -34px -24px;
  background-image: url("data:image/png;base64,…");
  opacity: 0;
}

.btn:hover::before { opacity: 0; }
.btn:hover::after  { opacity: 1; }
```

Take both data URLs and both `inset` values from the Studio: set the two states
up as separate specs with the same target size, then export.

A cross-fade is worth thinking about. Halfway through it both layers are at
partial opacity, so the dots stop being fully opaque — the property that makes
a dither read as a dither. Dropping the `transition` gives a hard swap, which is
truer to the aesthetic and also cheaper. Keep the fade only if you want the
softness and do not mind the brief mush.

### Never let a baked shadow stretch

`background-size: 100% 100%` means a bitmap on an element of another size gets
resampled. With `image-rendering: pixelated` and a non-integer ratio, some cells
land two pixels wide and their neighbours one — the grid goes uneven, which is
precisely what the dither exists to avoid. Either keep the element at its baked
size, or use the runtime so it re-bakes.

## Development

```sh
npm run build        # wrap src/core.js into dist/ (ESM, CJS, global, worker)
npm test             # unit, golden and runtime tests
npm run test:update  # re-record goldens after an intended change
```

`src/core.js` is the only source. The build wraps it three ways — it has no
imports of its own — and lifts the region between the `pure:start` and
`pure:end` markers into the worker. Everything in that region is plain
arithmetic over typed arrays: no DOM, no canvas. Keep it that way, or the
worker breaks.

The tests exist because a dithering regression is silent — nothing throws, the
picture is just slightly wrong. So there are two layers. The unit tests cover
the pure parts in Node: the signed distance field, radius parsing and the CSS
overlap rule, and every dither algorithm (range, determinism, and whether mean
coverage actually tracks requested density). The golden tests bake a fixed
matrix of specs in Chromium and compare each against a recorded fingerprint.

What gets hashed is the *decoded alpha channel*, not the PNG bytes — that
fingerprints this library's dithering rather than the browser's PNG encoder,
which would otherwise make the goldens drift with Chromium. Each case also
records its geometry and ink coverage, so a failure reports what moved rather
than only that something did.

A third file, `test/runtime.test.js`, covers what only a real page can show:
that the worker and the main thread produce byte-identical bitmaps, that the
cache evicts, and that the print rules land.

Both layers are mutation-checked. Changing Atkinson's error divisor from 8 to 7
fails 12 goldens and reports `coverage 0.1869 -> 0.2017`; flattening per-corner
radii fails exactly the two tests aimed at it; removing the CSS radius scaling
fails its unit test.

## Caveats

- **The host must not be a stacking context.** It needs `position: relative`,
  and a `transform`, `filter`, `opacity` below 1 or an explicit `z-index` on it
  will pull the shadow in front of the element instead of behind it. Put those
  on a wrapper or an inner element.
- **An opaque ancestor will hide the shadow.** The layer paints into the
  negative band of the nearest *ancestor* stacking context, so a panel with its
  own background sitting between the host and that context covers it. Give the
  panel `isolation: isolate` and the shadow is contained inside it, painting
  above its background. A plain page background on `<body>` is fine as it is.
  This is the failure mode you are most likely to hit: the shadow simply does
  not appear, with nothing in the console.
- **`overflow: hidden` on the host clips the shadow away.** The layer is a
  `::before` positioned *outside* the element's box, so clipping the host clips
  the shadow with it — and like the stacking trap above, it fails silently. Put
  the clip on an inner wrapper instead:

  ```css
  .card        { /* no overflow here */ }
  .card-inner  { overflow: hidden; border-radius: inherit; }
  ```
- **The host should be opaque.** The shadow layer spans the whole element, so a
  transparent background lets the dither show through from underneath.
- **A full-width host will widen the page.** The shadow reaches past the
  element on every side, so an element near the viewport width pushes a
  horizontal scrollbar. `overflow-x: clip` on `html` and `body` contains it
  without making either a scroll container.
- **`::before` is taken.** The library owns it on every host.
- **Re-bakes on resize.** Fluid-width elements re-bake as they resize, via a
  `ResizeObserver` coalesced to one frame. Cheap, but not free — prefer fixed
  sizes for very large shadows.
- **Dark mode needs more strength.** Black dots on a dark background read as
  roughly half as strong. Bump `--ds-strength` in your dark block and call
  `DitherShadow.refresh()` on the scheme change.
