/* Pure geometry and dithering. No DOM, no browser — these run in Node and
   cover the parts where a wrong answer is silent rather than loud. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import DS from '../dist/dither-shadow.mjs';

const {
  sdRoundRect, toRadii, growRadii, scaleRadii,
  lengthFrom, cornerFrom, applyDither
} = DS._internals;

const SQUARE = [0, 0, 0, 0];

/* ------------------------------------------------------------------ *
 * Signed distance field
 * ------------------------------------------------------------------ */

test('sdRoundRect: sign follows inside / edge / outside', () => {
  assert.ok(sdRoundRect(0, 0, 50, 25, SQUARE) < 0, 'centre is inside');
  assert.equal(sdRoundRect(50, 0, 50, 25, SQUARE), 0, 'right edge is zero');
  assert.ok(sdRoundRect(60, 0, 50, 25, SQUARE) > 0, 'beyond the edge is outside');
});

test('sdRoundRect: distance outside is euclidean', () => {
  // 10px to the right of a square-cornered box
  assert.equal(sdRoundRect(60, 0, 50, 25, SQUARE), 10);
  // diagonally off the corner: 3-4-5
  assert.ok(Math.abs(sdRoundRect(53, 29, 50, 25, SQUARE) - 5) < 1e-9);
});

test('sdRoundRect: a rounded corner cuts the corner off', () => {
  const sharp = sdRoundRect(49, 24, 50, 25, SQUARE);
  const round = sdRoundRect(49, 24, 50, 25, [20, 20, 20, 20]);
  assert.ok(sharp < 0, 'point sits inside the square box');
  assert.ok(round > sharp, 'the same point is further out once rounded');
});

test('sdRoundRect: each corner uses its own radius', () => {
  // radius only on the top-left; y grows downward, so top is negative y.
  const r = [20, 0, 0, 0];
  const topLeft = sdRoundRect(-49, -24, 50, 25, r);
  const topRight = sdRoundRect(49, -24, 50, 25, r);
  const bottomLeft = sdRoundRect(-49, 24, 50, 25, r);
  assert.ok(topLeft > 0, 'rounded corner excludes the point');
  assert.ok(topRight < 0, 'square corner still contains it');
  assert.ok(bottomLeft < 0, 'square corner still contains it');
});

test('sdRoundRect: radius is clamped to the half-extent', () => {
  // An absurd radius must not invert the field.
  const huge = sdRoundRect(0, 0, 50, 25, [9999, 9999, 9999, 9999]);
  assert.ok(huge < 0, 'centre stays inside');
  assert.ok(Number.isFinite(huge));
});

/* ------------------------------------------------------------------ *
 * Radius handling
 * ------------------------------------------------------------------ */

test('toRadii normalises every accepted shape', () => {
  assert.deepEqual(toRadii(null), [0, 0, 0, 0]);
  assert.deepEqual(toRadii(undefined), [0, 0, 0, 0]);
  assert.deepEqual(toRadii(8), [8, 8, 8, 8]);
  assert.deepEqual(toRadii([1, 2, 3, 4]), [1, 2, 3, 4]);
  assert.deepEqual(toRadii([1, 2]), [1, 2, 0, 0], 'short arrays fill with zero');
});

test('growRadii never goes negative', () => {
  assert.deepEqual(growRadii([10, 10, 10, 10], 5), [15, 15, 15, 15]);
  assert.deepEqual(growRadii([4, 4, 4, 4], -10), [0, 0, 0, 0]);
});

test('scaleRadii applies the CSS overlap rule', () => {
  // 100x40 with 60px corners: the top pair sums to 120 > 100, the left pair
  // to 120 > 40. CSS scales everything by the smallest factor, 40/120.
  const out = scaleRadii([60, 60, 60, 60], 100, 40);
  assert.ok(Math.abs(out[0] - 20) < 1e-9, `expected 20, got ${out[0]}`);
  assert.ok(out.every(v => Math.abs(v - 20) < 1e-9), 'one factor for all four');
});

test('scaleRadii leaves radii that fit alone', () => {
  const r = [10, 10, 10, 10];
  assert.deepEqual(scaleRadii(r, 100, 40), r);
});

/* ------------------------------------------------------------------ *
 * Computed-style parsing
 * ------------------------------------------------------------------ */

test('lengthFrom reads px and percentages', () => {
  assert.equal(lengthFrom('14px', 200), 14);
  assert.equal(lengthFrom('50%', 200), 100);
  assert.equal(lengthFrom('0', 200), 0);
  assert.equal(lengthFrom('', 200), 0);
  assert.equal(lengthFrom('auto', 200), 0, 'unparseable is zero, not NaN');
});

test('cornerFrom resolves percentages against the box', () => {
  // This was the bug: "50%" used to be read as 50px.
  assert.equal(cornerFrom('50%', 80, 80), 40, 'circle on a square box');
  assert.equal(cornerFrom('50%', 240, 48), 24, 'pill on a wide box');
  assert.equal(cornerFrom('14px', 240, 48), 14);
});

test('cornerFrom approximates an elliptical corner by its smaller radius', () => {
  assert.equal(cornerFrom('100px 20px', 240, 48), 20);
  assert.equal(cornerFrom('50% 25%', 240, 48), 12, 'both axes resolved first');
});

/* ------------------------------------------------------------------ *
 * Dithering
 * ------------------------------------------------------------------ */

const ALGOS = ['atkinson', 'floyd', 'bayer4', 'bayer8', 'blue', 'white'];
const grid = (cols, rows, fn) => {
  const f = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) f[y * cols + x] = fn(x, y);
  }
  return f;
};

for (const algo of ALGOS) {
  test(`${algo}: output stays within [0,1]`, () => {
    const out = applyDither(algo, grid(40, 40, (x) => x / 39), 40, 40, 2);
    assert.ok(out.every(v => v >= 0 && v <= 1), 'no value escaped the range');
  });

  test(`${algo}: an empty field dithers to nothing`, () => {
    const out = applyDither(algo, grid(32, 32, () => 0), 32, 32, 2);
    assert.ok(out.every(v => v === 0), 'zero density must produce zero ink');
  });

  test(`${algo}: a saturated field dithers to solid`, () => {
    const out = applyDither(algo, grid(32, 32, () => 1), 32, 32, 2);
    assert.ok(out.every(v => v === 1), 'full density must produce full ink');
  });

  test(`${algo}: two levels give pure on/off`, () => {
    const out = applyDither(algo, grid(48, 48, () => 0.5), 48, 48, 2);
    assert.ok(out.every(v => v === 0 || v === 1), 'no midtones at levels=2');
  });

  test(`${algo}: coverage tracks requested density`, () => {
    // The whole point of dithering: mean coverage approximates the input.
    for (const d of [0.25, 0.5, 0.75]) {
      const out = applyDither(algo, grid(64, 64, () => d), 64, 64, 2);
      const mean = out.reduce((a, b) => a + b, 0) / out.length;
      assert.ok(Math.abs(mean - d) < 0.09,
        `${algo} at density ${d} covered ${mean.toFixed(3)}`);
    }
  });

  test(`${algo}: deterministic`, () => {
    const f = () => grid(32, 32, (x, y) => ((x * 7 + y * 13) % 11) / 10);
    const a = applyDither(algo, f(), 32, 32, 2);
    const b = applyDither(algo, f(), 32, 32, 2);
    assert.deepEqual(Array.from(a), Array.from(b));
  });
}

test('levels above two produce intermediate steps', () => {
  const out = applyDither('floyd', grid(64, 64, (x) => x / 63), 64, 64, 4);
  const seen = new Set(Array.from(out).map(v => v.toFixed(4)));
  assert.ok(seen.size > 2, `expected several steps, saw ${seen.size}`);
  assert.ok(out.every(v => v >= 0 && v <= 1));
});

test('an unknown algorithm falls back rather than throwing', () => {
  const out = applyDither('no-such-algorithm', grid(16, 16, () => 0.5), 16, 16, 2);
  assert.equal(out.length, 256);
  assert.ok(out.some(v => v > 0), 'still produced ink');
});
