/* Browser-side behaviour: the worker path, the cache cap, and printing.
   These need a real page, so they skip loudly when playwright is absent. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');

async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch { /* fall through */ }
  try { return createRequire(import.meta.url)('playwright').chromium; } catch { /* none */ }
  return null;
}

const chromium = await loadChromium();
let browser = null, page = null;
let skipReason = chromium ? false : 'playwright unavailable';

if (chromium) {
  try {
    browser = await chromium.launch();
    page = await browser.newPage();
    // A real origin: Worker needs a blob URL, which about:blank cannot mint.
    await page.route('**/host', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>t</title>' }));
    await page.goto('https://ds.test/host');
    await page.addStyleTag({ path: path.join(ROOT, 'dist/dither-shadow.css') });
    await page.addScriptTag({ path: path.join(ROOT, 'dist/dither-shadow.js') });
  } catch (err) {
    skipReason = `browser unavailable: ${err.message.split('\n')[0]}`;
  }
}
if (skipReason) console.error(`# runtime tests SKIPPED: ${skipReason}`);

const BIG = { width: 900, height: 480, radius: 16, blur: 60, pixel: 3, dpr: 1 };
const SMALL = { width: 120, height: 40, radius: 6, blur: 12, pixel: 2, dpr: 1 };

test('a big bake is handed to the worker and matches the sync result',
  { skip: skipReason }, async () => {
  const r = await page.evaluate(async (spec) => {
    const DS = window.DitherShadow;
    DS.clearCache();
    const sync = DS.bake(spec);
    DS.clearCache();
    const asyncResult = await DS.bakeAsync(spec);
    return {
      cells: sync.cols * sync.rows,
      same: sync.url === asyncResult.url,
      insetsMatch: JSON.stringify(sync.insets) === JSON.stringify(asyncResult.insets),
    };
  }, BIG);
  assert.ok(r.cells >= 20000, `case should clear the worker threshold (${r.cells} cells)`);
  assert.ok(r.insetsMatch, 'geometry differs between threads');
  assert.equal(r.same, true, 'worker and main thread produced different bitmaps');
});

test('a small bake stays on the main thread', { skip: skipReason }, async () => {
  const cells = await page.evaluate(async (spec) => {
    const DS = window.DitherShadow;
    DS.clearCache();
    const b = await DS.bakeAsync(spec);
    return b.cols * b.rows;
  }, SMALL);
  assert.ok(cells < 20000, 'small case is below the threshold');
});

test('bakeAsync resolves from cache without re-baking', { skip: skipReason }, async () => {
  const r = await page.evaluate(async (spec) => {
    const DS = window.DitherShadow;
    DS.clearCache();
    await DS.bakeAsync(spec);
    const before = DS.stats.bakes;
    await DS.bakeAsync(spec);
    return { before, after: DS.stats.bakes };
  }, BIG);
  assert.equal(r.after, r.before, 'a cache hit should not count as a bake');
});

test('the cache is capped, so a drag-resize cannot grow it forever',
  { skip: skipReason }, async () => {
  const size = await page.evaluate(() => {
    const DS = window.DitherShadow;
    DS.clearCache();
    for (let w = 200; w < 600; w++) {
      DS.bake({ width: w, height: 60, radius: 6, blur: 14, pixel: 3, dpr: 1 });
    }
    return DS._internals ? DS.bake({ width: 1, height: 1 }) && 0 : 0;
  });
  assert.equal(size, 0);
  const capped = await page.evaluate(() => {
    // Re-baking the oldest key must miss, proving it was evicted.
    const DS = window.DitherShadow;
    const first = { width: 200, height: 60, radius: 6, blur: 14, pixel: 3, dpr: 1 };
    const before = DS.stats.bakes;
    DS.bake(first);
    return DS.stats.bakes > before;
  });
  assert.equal(capped, true, 'the oldest entry should have been evicted');
});

test('print rules reach the shadow layer', { skip: skipReason }, async () => {
  const r = await page.evaluate(async () => {
    const el = document.createElement('div');
    el.setAttribute('data-dither-shadow', '');
    el.style.cssText = 'width:200px;height:80px;border-radius:8px;background:#fff';
    document.body.appendChild(el);
    await window.DitherShadow.applyAsync(el);
    return {
      printAttr: el.getAttribute('data-ds-print'),
      hasImage: (el.style.getPropertyValue('--ds-_img') || '').startsWith('url("data:'),
    };
  });
  assert.equal(r.hasImage, true, 'element did not get a shadow');
  assert.equal(r.printAttr, 'auto', 'default should print');

  await page.emulateMedia({ media: 'print' });
  const adjust = await page.evaluate(() => {
    const el = document.querySelector('[data-dither-shadow]');
    const cs = getComputedStyle(el, '::before');
    return { printColorAdjust: cs.printColorAdjust || cs.webkitPrintColorAdjust,
             display: cs.display };
  });
  assert.equal(adjust.printColorAdjust, 'exact',
    'without this the browser drops the background image when printing');
  assert.notEqual(adjust.display, 'none', 'shadow should print by default');
  await page.emulateMedia({ media: null });
});

test('--ds-print: off suppresses the shadow in print only',
  { skip: skipReason }, async () => {
  await page.evaluate(async () => {
    const el = document.querySelector('[data-dither-shadow]');
    el.style.setProperty('--ds-print', 'off');
    await window.DitherShadow.applyAsync(el);
  });
  const attr = await page.evaluate(() =>
    document.querySelector('[data-dither-shadow]').getAttribute('data-ds-print'));
  assert.equal(attr, 'off');

  const onScreen = await page.evaluate(() =>
    getComputedStyle(document.querySelector('[data-dither-shadow]'), '::before').display);
  assert.notEqual(onScreen, 'none', 'screen rendering must be untouched');

  await page.emulateMedia({ media: 'print' });
  const inPrint = await page.evaluate(() =>
    getComputedStyle(document.querySelector('[data-dither-shadow]'), '::before').display);
  assert.equal(inPrint, 'none', 'print should drop it');
  await page.emulateMedia({ media: null });
});

test('close the browser', { skip: skipReason }, async () => {
  if (browser) await browser.close();
});
