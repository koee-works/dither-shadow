/* Golden tests for baked output.
 *
 * A dither regression does not throw — the picture just comes out slightly
 * wrong — so the only way to catch one is to pin the output and compare.
 *
 * What is hashed is the DECODED alpha channel, not the PNG bytes: that
 * fingerprints this library's dithering rather than the browser's PNG
 * encoder, which would otherwise make the goldens drift with Chromium.
 * Alongside the hash each case records its geometry and ink coverage, so a
 * failure says what moved instead of only that something did.
 *
 * Regenerate after an intentional change:  UPDATE_GOLDENS=1 node --test test/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.join(here, '..', 'dist', 'dither-shadow.js');
const GOLDEN = path.join(here, 'golden.json');
const UPDATE = process.env.UPDATE_GOLDENS === '1';

/* Every case pins dpr: 1 so results do not depend on the machine. */
const CASES = {
  'card-atkinson':  { width: 268, height: 140, radius: 10, offsetY: 14, blur: 38, pixel: 3 },
  'button-small':   { width: 104, height: 34,  radius: 7,  offsetY: 5,  blur: 12, pixel: 2 },
  'algo-floyd':     { width: 200, height: 100, radius: 8,  blur: 28, pixel: 3, algorithm: 'floyd' },
  'algo-bayer4':    { width: 200, height: 100, radius: 8,  blur: 28, pixel: 3, algorithm: 'bayer4' },
  'algo-bayer8':    { width: 200, height: 100, radius: 8,  blur: 28, pixel: 3, algorithm: 'bayer8' },
  'algo-blue':      { width: 200, height: 100, radius: 8,  blur: 28, pixel: 3, algorithm: 'blue' },
  'algo-white':     { width: 200, height: 100, radius: 8,  blur: 28, pixel: 3, algorithm: 'white' },
  'algo-lines':     { width: 200, height: 100, radius: 8,  blur: 28, pixel: 2, algorithm: 'lines' },
  'algo-halftone':  { width: 200, height: 100, radius: 8,  blur: 28, pixel: 2, algorithm: 'halftone' },
  'per-corner':     { width: 200, height: 60,  radius: [14, 14, 0, 0], offsetY: 10, blur: 22, pixel: 2 },
  'circle':         { width: 80,  height: 80,  radius: 40, offsetY: 10, blur: 24, pixel: 2 },
  'levels-4':       { width: 160, height: 80,  radius: 6,  blur: 24, pixel: 3, levels: 4 },
  'spread-negative':{ width: 200, height: 80,  radius: 8,  blur: 24, pixel: 3, spread: -8 },
  'offset-x':       { width: 160, height: 80,  radius: 8,  offsetX: -14, blur: 26, pixel: 2 },
  'inset-basic':    { width: 240, height: 90,  radius: 8,  offsetY: 10, blur: 22, pixel: 2, type: 'inset' },
  'inset-spread':   { width: 240, height: 90,  radius: 8,  blur: 18, pixel: 2, spread: 6, type: 'inset' },
  'pixel-1-fine':   { width: 120, height: 60,  radius: 6,  offsetY: 8, blur: 18, pixel: 1 },
  'gamma-high':     { width: 160, height: 80,  radius: 8,  blur: 30, pixel: 3, gamma: 4 },
  // Same box as 'per-corner' but uniformly rounded, so the two can be
  // compared: if per-corner radii were being flattened they would match.
  'per-corner-flat':{ width: 200, height: 60,  radius: 14, offsetY: 10, blur: 22, pixel: 2 },
};

/* Runs inside the page. */
async function measure(cases) {
  const out = {};
  for (const [name, spec] of Object.entries(cases)) {
    const baked = window.DitherShadow.bake(Object.assign({ dpr: 1 }, spec));
    if (!baked) { out[name] = { error: 'bake returned null' }; continue; }

    // Decode, so the fingerprint is the dither and not the PNG encoding.
    const img = new Image();
    img.src = baked.url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;

    const alpha = new Uint8Array(data.length / 4);
    let ink = 0;
    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      alpha[j] = data[i + 3];
      if (data[i + 3] > 127) ink++;
    }
    // Hand the alpha channel back as base64 and hash it in Node.
    // crypto.subtle is unavailable here: about:blank is not a secure
    // context, and serving over localhost just to get a hash is not worth
    // the moving parts.
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < alpha.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, alpha.subarray(i, i + CHUNK));
    }

    out[name] = {
      alpha64: btoa(bin),
      bitmap: `${baked.width}x${baked.height}`,
      grid: `${baked.cols}x${baked.rows}`,
      pixels: `${c.width}x${c.height}`,
      insets: [baked.insets.top, baked.insets.right,
               baked.insets.bottom, baked.insets.left].join(','),
      type: baked.type,
      coverage: +(ink / alpha.length).toFixed(4),
    };
  }
  return out;
}

/* Resolve playwright through ESM first, then CommonJS — a globally
   installed copy is reachable on NODE_PATH, which ESM does not consult.
   The measurement runs at module load, not in a before() hook, so the skip
   reason is known by the time the tests register. */
async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch { /* fall through */ }
  try { return createRequire(import.meta.url)('playwright').chromium; } catch { /* none */ }
  return null;
}

const chromium = await loadChromium();
let measured = null;
let skipReason = chromium ? false : 'playwright unavailable';

if (chromium) {
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto('about:blank');
    await page.addScriptTag({ path: LIB });
    measured = await page.evaluate(measure, CASES);
    // Fingerprint here, then drop the payload so goldens stay readable.
    for (const row of Object.values(measured)) {
      if (!row.alpha64) continue;
      row.hash = createHash('sha256').update(row.alpha64).digest('hex').slice(0, 32);
      delete row.alpha64;
    }
  } catch (err) {
    skipReason = `browser unavailable: ${err.message.split('\n')[0]}`;
  } finally {
    if (browser) await browser.close();
  }

  if (measured && UPDATE) {
    fs.writeFileSync(GOLDEN, JSON.stringify(measured, null, 2) + '\n');
    console.log(`# wrote ${Object.keys(measured).length} goldens`);
  }
}

// A silently skipped suite looks exactly like a passing one, which is the
// failure mode these tests exist to prevent. Say why.
if (skipReason) console.error(`# golden tests SKIPPED: ${skipReason}`);

const golden = fs.existsSync(GOLDEN)
  ? JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))
  : null;

test('goldens exist', { skip: skipReason }, () => {
  assert.ok(golden, 'test/golden.json missing — run UPDATE_GOLDENS=1 node --test test/');
});

for (const name of Object.keys(CASES)) {
  test(`golden: ${name}`, { skip: skipReason }, () => {
    const got = measured && measured[name];
    const want = golden && golden[name];
    assert.ok(got, `no measurement for ${name}`);
    assert.ok(!got.error, got.error);
    assert.ok(want, `no golden for ${name}`);

    // Geometry first: these say what changed in plain terms.
    for (const field of ['bitmap', 'grid', 'pixels', 'insets', 'type']) {
      assert.equal(got[field], want[field], `${name}: ${field} changed`);
    }
    // Coverage drifting is the readable symptom of a dithering change.
    assert.ok(Math.abs(got.coverage - want.coverage) < 0.0005,
      `${name}: ink coverage ${want.coverage} -> ${got.coverage}`);
    // And the exact fingerprint.
    assert.equal(got.hash, want.hash,
      `${name}: dither output changed (geometry and coverage held, so the ` +
      `pattern itself moved)`);
  });
}

test('per-corner radii actually reach the output', { skip: skipReason }, () => {
  // Identical boxes, one with [14,14,0,0] and one uniformly 14. If corner
  // radii were still being flattened to the top-left value, as they were
  // before, these two would bake to the same bitmap.
  assert.equal(measured['per-corner'].bitmap, measured['per-corner-flat'].bitmap);
  assert.notEqual(measured['per-corner'].hash, measured['per-corner-flat'].hash,
    'square bottom corners produced the same shadow as rounded ones');
});

test('inset bakes the element box with no overhang', { skip: skipReason }, () => {
  assert.equal(measured['inset-basic'].bitmap, '240x90');
  assert.equal(measured['inset-basic'].insets, '0,0,0,0');
  assert.equal(measured['inset-basic'].type, 'inset');
});
