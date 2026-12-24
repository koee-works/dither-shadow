/** dither-shadow — dithered box shadows for the web. */

export type Algorithm =
  | 'atkinson'   // sparse, open; error diffusion that spreads only 6/8
  | 'floyd'      // Floyd–Steinberg; denser, preserves average density
  | 'bayer4'     // ordered 4x4, visible crosshatch
  | 'bayer8'     // ordered 8x8, finer crosshatch
  | 'blue'       // interleaved gradient noise, even grain
  | 'white'      // plain random, clumpy
  | 'lines'      // angled lines that thicken with density
  | 'halftone';  // dots that grow with density

export type ShadowType = 'outset' | 'inset';

export type PrintMode = 'auto' | 'off';

/** One radius for all corners, or [topLeft, topRight, bottomRight, bottomLeft]. */
export type Radius = number | [number, number, number, number];

export interface Spec {
  /** Element width in CSS px. Required for {@link bake}. */
  width: number;
  /** Element height in CSS px. Required for {@link bake}. */
  height: number;
  /** Corner radius. `null` means read it from the element. */
  radius?: Radius | null;
  offsetX?: number;
  offsetY?: number;
  /** Falloff distance past the shape (outset) or inward from it (inset). */
  blur?: number;
  /** Grows (+) or shrinks (-) the shadow shape. */
  spread?: number;
  /** Dither cell size in CSS px — the visible pixel. */
  pixel?: number;
  /** Peak shadow density, 0–1. */
  strength?: number;
  /** Alpha steps, 2–8. 2 gives pure on/off dots. */
  levels?: number;
  /** Falloff curve exponent, 1–4. Higher is tighter. */
  gamma?: number;
  algorithm?: Algorithm;
  /** Line or dot spacing in dither cells, for `lines` and `halftone`. Default 6. */
  screen?: number;
  /** Screen angle in degrees, for `lines` and `halftone`. Default 45. */
  angle?: number;
  /** Any CSS colour; its alpha is respected. */
  color?: string;
  type?: ShadowType;
  /** `'off'` hides this shadow when printing. Default `'auto'`. */
  print?: PrintMode;
  /** Device pixel ratio to bake at. Defaults to the current screen's. */
  dpr?: number;
}

export interface Insets {
  top: number; right: number; bottom: number; left: number;
}

export interface Baked {
  /** PNG data URL of the shadow. */
  url: string;
  /** CSS px to inset the shadow layer by; already negative. All zero for inset. */
  insets: Insets;
  /** Bitmap size in CSS px. */
  width: number;
  height: number;
  /** Dither grid size. */
  cols: number;
  rows: number;
  type: ShadowType;
  /** Time this bake took, in ms. Zero for a cache hit. */
  ms: number;
}

export interface Stats {
  bakes: number;
  hits: number;
  lastMs: number;
  cells: number;
}

/** Find `[data-dither-shadow]` elements, bake them, and watch for resizes. */
export function init(root?: ParentNode): number;
/** Re-read every spec and re-bake. Call after changing any `--ds-*`. */
export function refresh(root?: ParentNode): number;
/** Bake and apply one element, on this thread. */
export function apply(el: HTMLElement): Baked | null;
/**
 * Bake and apply one element, off the main thread where the job is big
 * enough to be worth the round trip. Always resolves — a missing or broken
 * worker falls back to the synchronous path — so the shadow may land a tick
 * after the call.
 */
export function applyAsync(el: HTMLElement): Promise<Baked | null>;
/** Bake a spec to a PNG data URL. Returns null if width or height is zero. */
export function bake(spec: Spec): Baked | null;
/**
 * Bake off the main thread past roughly 20k dither cells, where the worker
 * round trip costs less than the work. Produces the same bitmap as
 * {@link bake}; both run the identical compute.
 */
export function bakeAsync(spec: Spec): Promise<Baked | null>;
/** Read an element's `--ds-*` properties, size and corner radii. */
export function readSpec(el: HTMLElement): Spec;
/** Static CSS for an element's current shadow — no runtime needed. */
export function toCSS(el: HTMLElement, selector?: string): string;
/** Static CSS from a plain spec. Needs `width`/`height`. */
export function cssFor(spec: Spec, selector?: string): string;
export const defaults: Required<Omit<Spec, 'width' | 'height' | 'dpr'>>;

/**
 * The two halves of a spec. `character` is the material — shared across a
 * set, and inherits well from a container. `elevation` is how high the
 * element floats, and is meant to differ per component. `radius` and
 * `print` are in neither.
 */
export const groups: {
  character: ReadonlyArray<keyof Spec>;
  elevation: ReadonlyArray<keyof Spec>;
};
/** Maps a spec field to the custom property it is read from. */
export const cssName: Readonly<Record<string, string>>;
export const stats: Stats;
export function clearCache(): void;

declare const DitherShadow: {
  init: typeof init; refresh: typeof refresh;
  apply: typeof apply; applyAsync: typeof applyAsync;
  bake: typeof bake; bakeAsync: typeof bakeAsync;
  readSpec: typeof readSpec; toCSS: typeof toCSS;
  groups: typeof groups; cssName: typeof cssName;
  cssFor: typeof cssFor; defaults: typeof defaults; stats: typeof stats;
  clearCache: typeof clearCache;
};
export default DitherShadow;
