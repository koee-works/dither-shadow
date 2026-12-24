/*!
 * dither-shadow v0.1.0
 * Dithered box shadows for the web. Configured in CSS, baked to a bitmap once.
 * No dependencies. MIT.
 *
 *   <div class="card" data-dither-shadow>
 *
 *   .card {
 *     --ds-offset-y: 14px;
 *     --ds-blur: 36px;
 *     --ds-pixel: 3px;
 *     --ds-algorithm: atkinson;
 *     --ds-strength: 0.6;
 *   }
 *
 *   DitherShadow.init();
 */

// Single source. `node build.js` wraps this into dist/ as ESM, CJS and
// a global script. No imports, so wrapping is all the build does.

var root = typeof globalThis !== 'undefined' ? globalThis
         : typeof window !== 'undefined' ? window : {};


  /* ---------------------------------------------------------------- *
   * Spec
   * ---------------------------------------------------------------- */

  var DEFAULTS = {
    offsetX: 0,            // px   horizontal shadow offset
    offsetY: 12,           // px   vertical shadow offset
    blur: 32,              // px   falloff distance beyond the shape
    spread: 0,             // px   grow (+) or shrink (-) the shape
    radius: null,          // px   null = inherit the element's border-radius
    pixel: 3,              // px   dither cell size
    strength: 0.35,        // 0-1  peak shadow density
    levels: 2,             // 2-8  alpha steps (2 = pure on/off dots)
    gamma: 2,              // 1-4  falloff curve exponent
    algorithm: 'atkinson', // atkinson | floyd | bayer4 | bayer8 | blue | white
                           //   | lines | halftone
    screen: 6,             // cells  line / dot spacing, for lines and halftone
    angle: 45,             // deg    screen angle, for lines and halftone
    color: 'rgb(0,0,0)',   // any CSS color; its alpha is respected
    type: 'outset',        // outset | inset
    print: 'auto'          // auto | off
  };

  var NUMERIC = ['offsetX', 'offsetY', 'blur', 'spread', 'radius',
                 'pixel', 'strength', 'levels', 'gamma', 'screen', 'angle'];

  /* A spec divides in two, and the division is useful enough to name.
   *
   * CHARACTER is the material the shadow is made of. A set of components
   * wants one character throughout, or it looks assembled from different
   * places. Because these are ordinary custom properties they inherit, so
   * character belongs on a container and is written once.
   *
   * ELEVATION is how high a thing floats. It is meant to differ: giving a
   * dialog a button's elevation throws away the hierarchy. It belongs on
   * each component.
   *
   * Exported so tooling can rely on the same split rather than reinventing
   * it. `radius` and `print` sit in neither: one follows the element's
   * shape, the other is about output. */
  var GROUPS = {
    character: ['algorithm', 'pixel', 'levels', 'gamma', 'screen', 'angle', 'color', 'type'],
    elevation: ['offsetX', 'offsetY', 'blur', 'spread', 'strength']
  };

  var CSS_NAME = {
    offsetX: '--ds-offset-x',
    offsetY: '--ds-offset-y',
    blur: '--ds-blur',
    spread: '--ds-spread',
    radius: '--ds-radius',
    pixel: '--ds-pixel',
    strength: '--ds-strength',
    levels: '--ds-levels',
    gamma: '--ds-gamma',
    screen: '--ds-screen',
    angle: '--ds-angle',
    algorithm: '--ds-algorithm',
    color: '--ds-color',
    type: '--ds-type',
    print: '--ds-print'
  };

  /* === pure:start ===
     Everything between these markers is plain arithmetic over typed arrays:
     no DOM, no canvas, no module scope beyond itself. build.js lifts this
     block verbatim into the worker, so the main thread and the worker run
     byte-identical code. Keep it that way. */

  /* ---------------------------------------------------------------- *
   * Geometry
   * ---------------------------------------------------------------- */

  // Signed distance from a point to a rounded rectangle centred on the
  // origin. Negative inside, zero on the edge, positive outside.
  // `r` is [topLeft, topRight, bottomRight, bottomLeft]; y grows downward.
  function sdRoundRect(x, y, hw, hh, r) {
    var rr = x > 0 ? (y > 0 ? r[2] : r[1])
                   : (y > 0 ? r[3] : r[0]);
    rr = Math.max(0, Math.min(rr, Math.min(hw, hh)));
    var qx = Math.abs(x) - hw + rr;
    var qy = Math.abs(y) - hh + rr;
    var ax = Math.max(qx, 0);
    var ay = Math.max(qy, 0);
    return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - rr;
  }

  // A spec's radius may be a single number or a four-corner array.
  function toRadii(v) {
    if (v === null || v === undefined) return [0, 0, 0, 0];
    if (typeof v === 'number') return [v, v, v, v];
    return [+v[0] || 0, +v[1] || 0, +v[2] || 0, +v[3] || 0];
  }

  function growRadii(r, by) {
    return [Math.max(0, r[0] + by), Math.max(0, r[1] + by),
            Math.max(0, r[2] + by), Math.max(0, r[3] + by)];
  }

  // CSS scales every radius by one factor when two on a side would overlap
  // (CSS Backgrounds 3, section 5.5). getComputedStyle reports the unscaled
  // values, so the same rule has to be applied here or the shape comes out
  // rounder than the element.
  function scaleRadii(r, w, h) {
    var f = 1;
    var pairs = [[r[0] + r[1], w], [r[2] + r[3], w],
                 [r[0] + r[3], h], [r[1] + r[2], h]];
    for (var i = 0; i < 4; i++) {
      if (pairs[i][0] > 0) f = Math.min(f, pairs[i][1] / pairs[i][0]);
    }
    return f < 1 ? [r[0] * f, r[1] * f, r[2] * f, r[3] * f] : r;
  }

  /* ---------------------------------------------------------------- *
   * Threshold matrices
   * ---------------------------------------------------------------- */

  var BAYER4 = [
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5]
  ];

  var BAYER8 = [
    [0, 32, 8, 40, 2, 34, 10, 42],
    [48, 16, 56, 24, 50, 18, 58, 26],
    [12, 44, 4, 36, 14, 46, 6, 38],
    [60, 28, 52, 20, 62, 30, 54, 22],
    [3, 35, 11, 43, 1, 33, 9, 41],
    [51, 19, 59, 27, 49, 17, 57, 25],
    [15, 47, 7, 39, 13, 45, 5, 37],
    [63, 31, 55, 23, 61, 29, 53, 21]
  ];

  /* ---------------------------------------------------------------- *
   * Dithering
   * ---------------------------------------------------------------- */

  function hash21(x, y) {
    var s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
    return s - Math.floor(s);
  }

  // Interleaved gradient noise. Cheap, and distributed well enough to read
  // as blue noise at these cell sizes.
  function ign(x, y) {
    var v = 52.9829189 * ((x * 0.06711056 + y * 0.00583715) % 1);
    return v - Math.floor(v);
  }

  /* Screens. Two clustered patterns from print, as thresholds for the
     ordered dither, so they share its arithmetic and its stability: a cell
     changes only when its density crosses its own threshold.

     `screen` is the spacing in cells, `angle` the screen angle in degrees.
     Lines: each cell's threshold is its distance from the nearest line's
     centre, so the lines thicken as the shadow darkens. Halftone: distance
     from the nearest dot's centre, read as area, so a dot's coverage tracks
     the density — and past half, the gaps between dots shrink the same way. */

  function lineScreen(screen, angle) {
    var a = angle * Math.PI / 180, c = Math.cos(a) / screen, s = Math.sin(a) / screen;
    return function (x, y) {
      var u = (x + 0.5) * c + (y + 0.5) * s;
      var f = u - Math.floor(u);
      return 2 * Math.min(f, 1 - f);
    };
  }

  function dotScreen(screen, angle) {
    var a = angle * Math.PI / 180, c = Math.cos(a) / screen, s = Math.sin(a) / screen;
    return function (x, y) {
      var px = x + 0.5, py = y + 0.5;
      var u = px * c + py * s, v = py * c - px * s;
      var du = u - Math.round(u), dv = v - Math.round(v);
      var dot = Math.PI * (du * du + dv * dv);
      var eu = 0.5 - Math.abs(du), ev = 0.5 - Math.abs(dv);
      var gap = 1 - Math.PI * (eu * eu + ev * ev);
      return Math.max(0, Math.min(0.999, Math.min(dot, gap)));
    };
  }

  // Ordered dithering: compare against a per-cell threshold.
  function ditherOrdered(field, cols, rows, levels, thresholdAt) {
    var out = new Float32Array(cols * rows);
    var steps = levels - 1;
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var i = y * cols + x;
        var scaled = field[i] * steps;
        var lo = Math.floor(scaled);
        var frac = scaled - lo;
        var t = thresholdAt(x, y);
        out[i] = Math.min(steps, lo + (frac > t ? 1 : 0)) / steps;
      }
    }
    return out;
  }

  // Error diffusion: quantise, then push the rounding error to neighbours.
  // Sequential by nature, which is why this runs on the CPU and not in a shader.
  function ditherDiffuse(field, cols, rows, levels, taps, divisor) {
    var err = Float32Array.from(field);
    var out = new Float32Array(cols * rows);
    var steps = levels - 1;
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var i = y * cols + x;
        var v = err[i];
        var q = Math.max(0, Math.min(steps, Math.round(v * steps))) / steps;
        out[i] = q;
        var e = (v - q) / divisor;
        if (e === 0) continue;
        for (var k = 0; k < taps.length; k++) {
          var nx = x + taps[k][0];
          var ny = y + taps[k][1];
          if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
          err[ny * cols + nx] += e * taps[k][2];
        }
      }
    }
    return out;
  }

  // Atkinson spreads only 6/8 of the error, which keeps highlights and
  // shadows clean and gives the sparse, open look of the classic Mac dither.
  var ATKINSON_TAPS = [
    [1, 0, 1], [2, 0, 1],
    [-1, 1, 1], [0, 1, 1], [1, 1, 1],
    [0, 2, 1]
  ];

  var FLOYD_TAPS = [
    [1, 0, 7],
    [-1, 1, 3], [0, 1, 5], [1, 1, 1]
  ];

  // `s` carries `screen` and `angle` for the two screens; the other
  // algorithms ignore it.
  function applyDither(algorithm, field, cols, rows, levels, s) {
    var screen = Math.max(2, (s && s.screen) || 6);
    var angle = s && s.angle != null ? s.angle : 45;
    switch (algorithm) {
      case 'lines':
        return ditherOrdered(field, cols, rows, levels, lineScreen(screen, angle));
      case 'halftone':
        return ditherOrdered(field, cols, rows, levels, dotScreen(screen, angle));
      case 'floyd':
        return ditherDiffuse(field, cols, rows, levels, FLOYD_TAPS, 16);
      case 'bayer4':
        return ditherOrdered(field, cols, rows, levels, function (x, y) {
          return (BAYER4[y & 3][x & 3] + 0.5) / 16;
        });
      case 'bayer8':
        return ditherOrdered(field, cols, rows, levels, function (x, y) {
          return (BAYER8[y & 7][x & 7] + 0.5) / 64;
        });
      case 'blue':
        return ditherOrdered(field, cols, rows, levels, ign);
      case 'white':
        return ditherOrdered(field, cols, rows, levels, hash21);
      case 'atkinson':
      default:
        return ditherDiffuse(field, cols, rows, levels, ATKINSON_TAPS, 8);
    }
  }

  /* ---------------------------------------------------------------- *
   * Field and pixels
   * ---------------------------------------------------------------- */

  // Bitmap extent and dither grid for a normalised spec. Cheap.
  function geometry(s) {
    var isInset = s.type === 'inset';
    // An outset shadow reaches past the element, so the bitmap grows to
    // hold it. An inset one lives entirely inside, so the bitmap is the
    // element's own box and the insets are zero.
    var reach = isInset ? 0 : s.blur + Math.max(0, s.spread);
    var ox = isInset ? 0 : s.offsetX;
    var oy = isInset ? 0 : s.offsetY;
    var inset = {
      left:   Math.max(0, Math.ceil(reach - ox)),
      right:  Math.max(0, Math.ceil(reach + ox)),
      top:    Math.max(0, Math.ceil(reach - oy)),
      bottom: Math.max(0, Math.ceil(reach + oy))
    };
    var W = s.width + inset.left + inset.right;
    var H = s.height + inset.top + inset.bottom;
    return {
      isInset: isInset, inset: inset, W: W, H: H, cell: s.pixel,
      cols: Math.ceil(W / s.pixel), rows: Math.ceil(H / s.pixel)
    };
  }

  // The expensive half, and the only part worth sending to a worker:
  // density field, dither, one RGBA texel per cell. `col` is {r,g,b,a},
  // already resolved, because resolving a CSS colour needs a canvas.
  function computePixels(s, g, col) {
    var radii = toRadii(s.radius);
    var cols = g.cols, rows = g.rows, cell = g.cell;
    var field = new Float32Array(cols * rows);
    var x, y, px, py, d, v;

    if (g.isInset) {
      // The element's own half-extents, and the offset/shrunk shape whose
      // OUTSIDE is the shadowed band. Shifting that shape down leaves the
      // top edge uncovered, which is where the shadow lands — the same way
      // `box-shadow: inset 0 10px` darkens the top.
      var ex = s.width / 2, ey = s.height / 2;
      var ihw = Math.max(0.5, ex - s.spread);
      var ihh = Math.max(0.5, ey - s.spread);
      var ir  = growRadii(radii, -s.spread);

      for (y = 0; y < rows; y++) {
        py = (y + 0.5) * cell;
        for (x = 0; x < cols; x++) {
          px = (x + 0.5) * cell;
          // Nothing outside the element itself.
          if (sdRoundRect(px - ex, py - ey, ex, ey, radii) > 0) continue;
          d = sdRoundRect(px - ex - s.offsetX, py - ey - s.offsetY, ihw, ihh, ir);
          v = d >= 0 ? 1 : Math.pow(Math.max(0, 1 + d / s.blur), s.gamma);
          field[y * cols + x] = v * s.strength;
        }
      }
    } else {
      // Centre of the shadow shape, in bitmap space.
      var sx = g.inset.left + s.width / 2 + s.offsetX;
      var sy = g.inset.top + s.height / 2 + s.offsetY;
      var hw = s.width / 2 + s.spread;
      var hh = s.height / 2 + s.spread;
      var r = growRadii(radii, s.spread);

      for (y = 0; y < rows; y++) {
        py = (y + 0.5) * cell - sy;
        for (x = 0; x < cols; x++) {
          px = (x + 0.5) * cell - sx;
          d = sdRoundRect(px, py, hw, hh, r);
          if (d <= 0) v = 1;
          else if (d >= s.blur) v = 0;
          else v = Math.pow(1 - d / s.blur, s.gamma);
          field[y * cols + x] = v * s.strength;
        }
      }
    }

    var alpha = applyDither(s.algorithm, field, cols, rows, s.levels, s);

    var data = new Uint8ClampedArray(cols * rows * 4);
    for (var i = 0, n = cols * rows; i < n; i++) {
      var a = alpha[i] * col.a;
      if (a <= 0) continue;
      var o = i * 4;
      data[o] = col.r;
      data[o + 1] = col.g;
      data[o + 2] = col.b;
      data[o + 3] = Math.round(a * 255);
    }
    return data;
  }

  /* === pure:end === */

  /* ---------------------------------------------------------------- *
   * Colour parsing (let the browser do it)
   * ---------------------------------------------------------------- */

  var probe;

  function parseColor(css) {
    if (!probe) {
      probe = document.createElement('canvas');
      probe.width = probe.height = 1;
    }
    var ctx = probe.getContext('2d');
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000000';
    ctx.fillStyle = css; // an invalid value leaves the previous one in place
    ctx.fillRect(0, 0, 1, 1);
    var d = ctx.getImageData(0, 0, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
  }

  /* ---------------------------------------------------------------- *
   * Baking
   * ---------------------------------------------------------------- */

  var cache = new Map();
  var stats = { bakes: 0, hits: 0, lastMs: 0, cells: 0 };

  function normalise(spec) {
    var s = {};
    for (var k in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) {
        s[k] = spec[k] === undefined || spec[k] === null ? DEFAULTS[k] : spec[k];
      }
    }
    if (spec.radius === null || spec.radius === undefined) s.radius = DEFAULTS.radius;
    s.width = spec.width;
    s.height = spec.height;
    s.dpr = spec.dpr || (root.devicePixelRatio || 1);
    s.pixel = Math.max(1, s.pixel);
    s.levels = Math.max(2, Math.min(16, Math.round(s.levels)));
    s.strength = Math.max(0, Math.min(1, s.strength));
    s.blur = Math.max(0.01, s.blur);
    s.screen = Math.max(2, Math.min(64, s.screen));
    return s;
  }

  /**
   * Bake a dithered shadow to a PNG data URL.
   * Returns { url, insets, width, height, cols, rows, ms }.
   * `insets` are CSS px to inset the shadow layer by (already negative).
   */
  function now() { return (root.performance || Date).now(); }

  function cacheKey(s) {
    return [
      s.width, s.height, toRadii(s.radius).join(','), s.offsetX, s.offsetY,
      s.blur, s.spread, s.pixel, s.strength, s.levels, s.gamma,
      s.algorithm, s.color, s.type, s.dpr, s.screen, s.angle
    ].join('|');
  }

  // Insertion order makes Map an LRU: re-inserting on a hit moves an entry
  // to the end, and the oldest falls off the front. Without a cap, dragging
  // an element wider accumulates one bitmap per pixel of travel.
  var CACHE_MAX = 160;

  function touch(key) {
    var v = cache.get(key);
    cache.delete(key);
    cache.set(key, v);
    return v;
  }

  function remember(key, result) {
    cache.set(key, result);
    stats.bakes++;
    stats.lastMs = result.ms;
    stats.cells = result.cols * result.rows;
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return result;
  }

  // Paint one texel per cell, then scale up with nearest neighbour so every
  // cell stays a hard-edged block. This is the only part that needs a DOM.
  function encode(s, g, data, t0) {
    var small = document.createElement('canvas');
    small.width = g.cols;
    small.height = g.rows;
    small.getContext('2d').putImageData(new ImageData(data, g.cols, g.rows), 0, 0);

    var out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(g.W * s.dpr));
    out.height = Math.max(1, Math.round(g.H * s.dpr));
    var octx = out.getContext('2d');
    octx.imageSmoothingEnabled = false;
    octx.drawImage(small, 0, 0, g.cols, g.rows,
                   0, 0, g.cols * g.cell * s.dpr, g.rows * g.cell * s.dpr);

    return {
      url: out.toDataURL('image/png'),
      insets: {
        top: -g.inset.top, right: -g.inset.right,
        bottom: -g.inset.bottom, left: -g.inset.left
      },
      width: g.W,
      height: g.H,
      cols: g.cols,
      rows: g.rows,
      type: s.type,
      ms: now() - t0
    };
  }

  /**
   * Bake a dithered shadow to a PNG data URL, on this thread.
   * Returns { url, insets, width, height, cols, rows, type, ms }.
   */
  function bake(spec) {
    var s = normalise(spec);
    if (!(s.width > 0) || !(s.height > 0)) return null;

    var key = cacheKey(s);
    if (cache.has(key)) { stats.hits++; return touch(key); }

    var t0 = now();
    var g = geometry(s);
    return remember(key, encode(s, g, computePixels(s, g, parseColor(s.color)), t0));
  }

  /* ---------------------------------------------------------------- *
   * Worker
   * ---------------------------------------------------------------- */

  // build.js substitutes the pure region plus a message handler here, so
  // the worker runs the same arithmetic as the main thread rather than a
  // second copy that could drift.
  var WORKER_SRC = "/* dither-shadow worker — generated by build.js, do not edit. */\n'use strict';\n/* === pure:start ===\n     Everything between these markers is plain arithmetic over typed arrays:\n     no DOM, no canvas, no module scope beyond itself. build.js lifts this\n     block verbatim into the worker, so the main thread and the worker run\n     byte-identical code. Keep it that way. */\n\n  /* ---------------------------------------------------------------- *\n   * Geometry\n   * ---------------------------------------------------------------- */\n\n  // Signed distance from a point to a rounded rectangle centred on the\n  // origin. Negative inside, zero on the edge, positive outside.\n  // `r` is [topLeft, topRight, bottomRight, bottomLeft]; y grows downward.\n  function sdRoundRect(x, y, hw, hh, r) {\n    var rr = x > 0 ? (y > 0 ? r[2] : r[1])\n                   : (y > 0 ? r[3] : r[0]);\n    rr = Math.max(0, Math.min(rr, Math.min(hw, hh)));\n    var qx = Math.abs(x) - hw + rr;\n    var qy = Math.abs(y) - hh + rr;\n    var ax = Math.max(qx, 0);\n    var ay = Math.max(qy, 0);\n    return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - rr;\n  }\n\n  // A spec's radius may be a single number or a four-corner array.\n  function toRadii(v) {\n    if (v === null || v === undefined) return [0, 0, 0, 0];\n    if (typeof v === 'number') return [v, v, v, v];\n    return [+v[0] || 0, +v[1] || 0, +v[2] || 0, +v[3] || 0];\n  }\n\n  function growRadii(r, by) {\n    return [Math.max(0, r[0] + by), Math.max(0, r[1] + by),\n            Math.max(0, r[2] + by), Math.max(0, r[3] + by)];\n  }\n\n  // CSS scales every radius by one factor when two on a side would overlap\n  // (CSS Backgrounds 3, section 5.5). getComputedStyle reports the unscaled\n  // values, so the same rule has to be applied here or the shape comes out\n  // rounder than the element.\n  function scaleRadii(r, w, h) {\n    var f = 1;\n    var pairs = [[r[0] + r[1], w], [r[2] + r[3], w],\n                 [r[0] + r[3], h], [r[1] + r[2], h]];\n    for (var i = 0; i < 4; i++) {\n      if (pairs[i][0] > 0) f = Math.min(f, pairs[i][1] / pairs[i][0]);\n    }\n    return f < 1 ? [r[0] * f, r[1] * f, r[2] * f, r[3] * f] : r;\n  }\n\n  /* ---------------------------------------------------------------- *\n   * Threshold matrices\n   * ---------------------------------------------------------------- */\n\n  var BAYER4 = [\n    [0, 8, 2, 10],\n    [12, 4, 14, 6],\n    [3, 11, 1, 9],\n    [15, 7, 13, 5]\n  ];\n\n  var BAYER8 = [\n    [0, 32, 8, 40, 2, 34, 10, 42],\n    [48, 16, 56, 24, 50, 18, 58, 26],\n    [12, 44, 4, 36, 14, 46, 6, 38],\n    [60, 28, 52, 20, 62, 30, 54, 22],\n    [3, 35, 11, 43, 1, 33, 9, 41],\n    [51, 19, 59, 27, 49, 17, 57, 25],\n    [15, 47, 7, 39, 13, 45, 5, 37],\n    [63, 31, 55, 23, 61, 29, 53, 21]\n  ];\n\n  /* ---------------------------------------------------------------- *\n   * Dithering\n   * ---------------------------------------------------------------- */\n\n  function hash21(x, y) {\n    var s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;\n    return s - Math.floor(s);\n  }\n\n  // Interleaved gradient noise. Cheap, and distributed well enough to read\n  // as blue noise at these cell sizes.\n  function ign(x, y) {\n    var v = 52.9829189 * ((x * 0.06711056 + y * 0.00583715) % 1);\n    return v - Math.floor(v);\n  }\n\n  /* Screens. Two clustered patterns from print, as thresholds for the\n     ordered dither, so they share its arithmetic and its stability: a cell\n     changes only when its density crosses its own threshold.\n\n     `screen` is the spacing in cells, `angle` the screen angle in degrees.\n     Lines: each cell's threshold is its distance from the nearest line's\n     centre, so the lines thicken as the shadow darkens. Halftone: distance\n     from the nearest dot's centre, read as area, so a dot's coverage tracks\n     the density — and past half, the gaps between dots shrink the same way. */\n\n  function lineScreen(screen, angle) {\n    var a = angle * Math.PI / 180, c = Math.cos(a) / screen, s = Math.sin(a) / screen;\n    return function (x, y) {\n      var u = (x + 0.5) * c + (y + 0.5) * s;\n      var f = u - Math.floor(u);\n      return 2 * Math.min(f, 1 - f);\n    };\n  }\n\n  function dotScreen(screen, angle) {\n    var a = angle * Math.PI / 180, c = Math.cos(a) / screen, s = Math.sin(a) / screen;\n    return function (x, y) {\n      var px = x + 0.5, py = y + 0.5;\n      var u = px * c + py * s, v = py * c - px * s;\n      var du = u - Math.round(u), dv = v - Math.round(v);\n      var dot = Math.PI * (du * du + dv * dv);\n      var eu = 0.5 - Math.abs(du), ev = 0.5 - Math.abs(dv);\n      var gap = 1 - Math.PI * (eu * eu + ev * ev);\n      return Math.max(0, Math.min(0.999, Math.min(dot, gap)));\n    };\n  }\n\n  // Ordered dithering: compare against a per-cell threshold.\n  function ditherOrdered(field, cols, rows, levels, thresholdAt) {\n    var out = new Float32Array(cols * rows);\n    var steps = levels - 1;\n    for (var y = 0; y < rows; y++) {\n      for (var x = 0; x < cols; x++) {\n        var i = y * cols + x;\n        var scaled = field[i] * steps;\n        var lo = Math.floor(scaled);\n        var frac = scaled - lo;\n        var t = thresholdAt(x, y);\n        out[i] = Math.min(steps, lo + (frac > t ? 1 : 0)) / steps;\n      }\n    }\n    return out;\n  }\n\n  // Error diffusion: quantise, then push the rounding error to neighbours.\n  // Sequential by nature, which is why this runs on the CPU and not in a shader.\n  function ditherDiffuse(field, cols, rows, levels, taps, divisor) {\n    var err = Float32Array.from(field);\n    var out = new Float32Array(cols * rows);\n    var steps = levels - 1;\n    for (var y = 0; y < rows; y++) {\n      for (var x = 0; x < cols; x++) {\n        var i = y * cols + x;\n        var v = err[i];\n        var q = Math.max(0, Math.min(steps, Math.round(v * steps))) / steps;\n        out[i] = q;\n        var e = (v - q) / divisor;\n        if (e === 0) continue;\n        for (var k = 0; k < taps.length; k++) {\n          var nx = x + taps[k][0];\n          var ny = y + taps[k][1];\n          if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;\n          err[ny * cols + nx] += e * taps[k][2];\n        }\n      }\n    }\n    return out;\n  }\n\n  // Atkinson spreads only 6/8 of the error, which keeps highlights and\n  // shadows clean and gives the sparse, open look of the classic Mac dither.\n  var ATKINSON_TAPS = [\n    [1, 0, 1], [2, 0, 1],\n    [-1, 1, 1], [0, 1, 1], [1, 1, 1],\n    [0, 2, 1]\n  ];\n\n  var FLOYD_TAPS = [\n    [1, 0, 7],\n    [-1, 1, 3], [0, 1, 5], [1, 1, 1]\n  ];\n\n  // `s` carries `screen` and `angle` for the two screens; the other\n  // algorithms ignore it.\n  function applyDither(algorithm, field, cols, rows, levels, s) {\n    var screen = Math.max(2, (s && s.screen) || 6);\n    var angle = s && s.angle != null ? s.angle : 45;\n    switch (algorithm) {\n      case 'lines':\n        return ditherOrdered(field, cols, rows, levels, lineScreen(screen, angle));\n      case 'halftone':\n        return ditherOrdered(field, cols, rows, levels, dotScreen(screen, angle));\n      case 'floyd':\n        return ditherDiffuse(field, cols, rows, levels, FLOYD_TAPS, 16);\n      case 'bayer4':\n        return ditherOrdered(field, cols, rows, levels, function (x, y) {\n          return (BAYER4[y & 3][x & 3] + 0.5) / 16;\n        });\n      case 'bayer8':\n        return ditherOrdered(field, cols, rows, levels, function (x, y) {\n          return (BAYER8[y & 7][x & 7] + 0.5) / 64;\n        });\n      case 'blue':\n        return ditherOrdered(field, cols, rows, levels, ign);\n      case 'white':\n        return ditherOrdered(field, cols, rows, levels, hash21);\n      case 'atkinson':\n      default:\n        return ditherDiffuse(field, cols, rows, levels, ATKINSON_TAPS, 8);\n    }\n  }\n\n  /* ---------------------------------------------------------------- *\n   * Field and pixels\n   * ---------------------------------------------------------------- */\n\n  // Bitmap extent and dither grid for a normalised spec. Cheap.\n  function geometry(s) {\n    var isInset = s.type === 'inset';\n    // An outset shadow reaches past the element, so the bitmap grows to\n    // hold it. An inset one lives entirely inside, so the bitmap is the\n    // element's own box and the insets are zero.\n    var reach = isInset ? 0 : s.blur + Math.max(0, s.spread);\n    var ox = isInset ? 0 : s.offsetX;\n    var oy = isInset ? 0 : s.offsetY;\n    var inset = {\n      left:   Math.max(0, Math.ceil(reach - ox)),\n      right:  Math.max(0, Math.ceil(reach + ox)),\n      top:    Math.max(0, Math.ceil(reach - oy)),\n      bottom: Math.max(0, Math.ceil(reach + oy))\n    };\n    var W = s.width + inset.left + inset.right;\n    var H = s.height + inset.top + inset.bottom;\n    return {\n      isInset: isInset, inset: inset, W: W, H: H, cell: s.pixel,\n      cols: Math.ceil(W / s.pixel), rows: Math.ceil(H / s.pixel)\n    };\n  }\n\n  // The expensive half, and the only part worth sending to a worker:\n  // density field, dither, one RGBA texel per cell. `col` is {r,g,b,a},\n  // already resolved, because resolving a CSS colour needs a canvas.\n  function computePixels(s, g, col) {\n    var radii = toRadii(s.radius);\n    var cols = g.cols, rows = g.rows, cell = g.cell;\n    var field = new Float32Array(cols * rows);\n    var x, y, px, py, d, v;\n\n    if (g.isInset) {\n      // The element's own half-extents, and the offset/shrunk shape whose\n      // OUTSIDE is the shadowed band. Shifting that shape down leaves the\n      // top edge uncovered, which is where the shadow lands — the same way\n      // `box-shadow: inset 0 10px` darkens the top.\n      var ex = s.width / 2, ey = s.height / 2;\n      var ihw = Math.max(0.5, ex - s.spread);\n      var ihh = Math.max(0.5, ey - s.spread);\n      var ir  = growRadii(radii, -s.spread);\n\n      for (y = 0; y < rows; y++) {\n        py = (y + 0.5) * cell;\n        for (x = 0; x < cols; x++) {\n          px = (x + 0.5) * cell;\n          // Nothing outside the element itself.\n          if (sdRoundRect(px - ex, py - ey, ex, ey, radii) > 0) continue;\n          d = sdRoundRect(px - ex - s.offsetX, py - ey - s.offsetY, ihw, ihh, ir);\n          v = d >= 0 ? 1 : Math.pow(Math.max(0, 1 + d / s.blur), s.gamma);\n          field[y * cols + x] = v * s.strength;\n        }\n      }\n    } else {\n      // Centre of the shadow shape, in bitmap space.\n      var sx = g.inset.left + s.width / 2 + s.offsetX;\n      var sy = g.inset.top + s.height / 2 + s.offsetY;\n      var hw = s.width / 2 + s.spread;\n      var hh = s.height / 2 + s.spread;\n      var r = growRadii(radii, s.spread);\n\n      for (y = 0; y < rows; y++) {\n        py = (y + 0.5) * cell - sy;\n        for (x = 0; x < cols; x++) {\n          px = (x + 0.5) * cell - sx;\n          d = sdRoundRect(px, py, hw, hh, r);\n          if (d <= 0) v = 1;\n          else if (d >= s.blur) v = 0;\n          else v = Math.pow(1 - d / s.blur, s.gamma);\n          field[y * cols + x] = v * s.strength;\n        }\n      }\n    }\n\n    var alpha = applyDither(s.algorithm, field, cols, rows, s.levels, s);\n\n    var data = new Uint8ClampedArray(cols * rows * 4);\n    for (var i = 0, n = cols * rows; i < n; i++) {\n      var a = alpha[i] * col.a;\n      if (a <= 0) continue;\n      var o = i * 4;\n      data[o] = col.r;\n      data[o + 1] = col.g;\n      data[o + 2] = col.b;\n      data[o + 3] = Math.round(a * 255);\n    }\n    return data;\n  }\n\n  /* === pure:end === */\nself.onmessage = function (e) {\n  var m = e.data;\n  try {\n    var g = geometry(m.spec);\n    var data = computePixels(m.spec, g, m.color);\n    self.postMessage({ id: m.id, data: data.buffer }, [data.buffer]);\n  } catch (err) {\n    self.postMessage({ id: m.id, error: String(err && err.message || err) });\n  }\n};\n";

  // Below this the postMessage round trip costs more than the bake does.
  var WORKER_MIN_CELLS = 20000;

  var worker = null, workerDead = false, nextJob = 1;
  var jobs = new Map();

  function getWorker() {
    if (worker || workerDead) return worker;
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined' ||
        !root.URL || !root.URL.createObjectURL ||
        WORKER_SRC.charAt(0) === '_') {     // placeholder never substituted
      workerDead = true;
      return null;
    }
    try {
      var url = root.URL.createObjectURL(
        new Blob([WORKER_SRC], { type: 'text/javascript' }));
      worker = new Worker(url);
      root.URL.revokeObjectURL(url);
      worker.onmessage = function (e) {
        var job = jobs.get(e.data.id);
        if (!job) return;
        jobs.delete(e.data.id);
        job.resolve(e.data);
      };
      worker.onerror = function () {
        // One failure retires the worker; every caller falls back to the
        // main thread rather than hanging on a promise that never settles.
        workerDead = true;
        worker = null;
        jobs.forEach(function (j) { j.reject(new Error('dither-shadow: worker failed')); });
        jobs.clear();
      };
    } catch (err) {
      workerDead = true;
      worker = null;
    }
    return worker;
  }

  /**
   * Bake off the main thread when the job is big enough to be worth it.
   * Always resolves: a missing or broken worker falls back to bake().
   */
  function bakeAsync(spec) {
    var s = normalise(spec);
    if (!(s.width > 0) || !(s.height > 0)) return Promise.resolve(null);

    var key = cacheKey(s);
    if (cache.has(key)) { stats.hits++; return Promise.resolve(touch(key)); }

    var g = geometry(s);
    var w = (g.cols * g.rows >= WORKER_MIN_CELLS) ? getWorker() : null;
    if (!w) return Promise.resolve(bake(spec));

    var t0 = now();
    var col = parseColor(s.color);
    var id = nextJob++;

    return new Promise(function (resolve, reject) {
      jobs.set(id, { resolve: resolve, reject: reject });
      w.postMessage({ id: id, spec: s, color: col });
    }).then(function (msg) {
      if (cache.has(key)) return touch(key);
      return remember(key, encode(s, g, new Uint8ClampedArray(msg.data), t0));
    }, function () {
      return bake(spec);
    });
  }

  /* ---------------------------------------------------------------- *
   * Reading the spec off an element
   * ---------------------------------------------------------------- */

  function lengthFrom(token, basis) {
    if (!token) return 0;
    var v = parseFloat(token);
    if (isNaN(v)) return 0;
    return token.indexOf('%') >= 0 ? basis * v / 100 : v;
  }

  // A computed corner is "14px", "50%", or an elliptical pair "100px 20px".
  // This SDF models circular corners, so an elliptical one is approximated
  // by its smaller radius — exact whenever the two agree, which covers
  // every uniform radius and every percentage on a square box.
  function cornerFrom(value, w, h) {
    var parts = String(value || '').trim().split(/\s+/);
    var rx = lengthFrom(parts[0], w);
    var ry = lengthFrom(parts.length > 1 ? parts[1] : parts[0], h);
    return Math.min(rx, ry);
  }

  function readSpec(el) {
    var cs = getComputedStyle(el);
    var spec = {};

    NUMERIC.forEach(function (k) {
      var raw = cs.getPropertyValue(CSS_NAME[k]).trim();
      if (raw === '') return;
      var v = parseFloat(raw);
      if (!isNaN(v)) spec[k] = v;
    });

    var algo = cs.getPropertyValue(CSS_NAME.algorithm).trim();
    if (algo) spec.algorithm = algo.replace(/^["']|["']$/g, '');

    var type = cs.getPropertyValue(CSS_NAME.type).trim().replace(/^["']|["']$/g, '');
    if (type === 'inset' || type === 'outset') spec.type = type;

    var print = cs.getPropertyValue(CSS_NAME.print).trim().replace(/^["']|["']$/g, '');
    if (print === 'off' || print === 'auto') spec.print = print;

    var color = cs.getPropertyValue(CSS_NAME.color).trim();
    if (color) spec.color = color;

    // offsetWidth/Height are layout sizes. getBoundingClientRect() would
    // fold in any ancestor transform, baking an oversized bitmap that
    // background-size then squashes — resampling the very dither it exists
    // to keep crisp. Fall back only where offset sizes are unavailable.
    var w = el.offsetWidth, h = el.offsetHeight;
    if (!w || !h) {
      var rect = el.getBoundingClientRect();
      w = Math.round(rect.width);
      h = Math.round(rect.height);
    }
    spec.width = w;
    spec.height = h;

    // Fall back to the element's own corners so the shadow matches the
    // shape without being told about it twice. Percentages resolve against
    // the box, and each corner is read separately.
    if (spec.radius === undefined) {
      spec.radius = scaleRadii([
        cornerFrom(cs.borderTopLeftRadius, w, h),
        cornerFrom(cs.borderTopRightRadius, w, h),
        cornerFrom(cs.borderBottomRightRadius, w, h),
        cornerFrom(cs.borderBottomLeftRadius, w, h)
      ], w, h);
    }

    return spec;
  }

  /* ---------------------------------------------------------------- *
   * Applying
   * ---------------------------------------------------------------- */

  function paint(el, baked, spec) {
    var st = el.style;
    // The stylesheet keys off this: an outset shadow paints on the ::before
    // layer behind the element, an inset one as a background image on the
    // element itself, where it sits above the background and below content.
    el.setAttribute('data-ds-type', baked.type === 'inset' ? 'inset' : 'outset');
    el.setAttribute('data-ds-print', spec && spec.print === 'off' ? 'off' : 'auto');
    st.setProperty('--ds-_img', 'url("' + baked.url + '")');
    st.setProperty('--ds-_top', baked.insets.top + 'px');
    st.setProperty('--ds-_right', baked.insets.right + 'px');
    st.setProperty('--ds-_bottom', baked.insets.bottom + 'px');
    st.setProperty('--ds-_left', baked.insets.left + 'px');
    return baked;
  }

  /** Bake and apply one element on this thread. */
  function apply(el) {
    var spec = readSpec(el);
    var baked = bake(spec);
    return baked ? paint(el, baked, spec) : null;
  }

  /**
   * Bake and apply one element, off the main thread where that is worth
   * it. Always resolves; the shadow may land a tick after the call.
   */
  function applyAsync(el) {
    var spec = readSpec(el);
    return bakeAsync(spec).then(function (baked) {
      return baked ? paint(el, baked, spec) : null;
    });
  }

  /* ---------------------------------------------------------------- *
   * Lifecycle
   * ---------------------------------------------------------------- */

  var SELECTOR = '[data-dither-shadow]';
  var observed = new WeakSet();
  var pending = new Set();
  var frame = null;
  var ro = null;

  function schedule(el) {
    pending.add(el);
    if (frame !== null) return;
    frame = requestAnimationFrame(function () {
      frame = null;
      var list = Array.from(pending);
      pending.clear();
      list.forEach(applyAsync);
    });
  }

  function observe(el) {
    if (observed.has(el)) return;
    observed.add(el);
    if (!ro && root.ResizeObserver) {
      ro = new ResizeObserver(function (entries) {
        entries.forEach(function (e) { schedule(e.target); });
      });
    }
    if (ro) ro.observe(el);
  }

  function init(where) {
    var scope = where || document;
    var els = Array.prototype.slice.call(scope.querySelectorAll(SELECTOR));
    if (scope.matches && scope.matches(SELECTOR)) els.unshift(scope);
    els.forEach(function (el) {
      observe(el);
      applyAsync(el);
    });
    return els.length;
  }

  // Re-read every spec and re-bake. Call this after changing any --ds-*
  // property, or on a theme change.
  function refresh(where) {
    var scope = where || document;
    var els = Array.prototype.slice.call(scope.querySelectorAll(SELECTOR));
    if (scope.matches && scope.matches(SELECTOR)) els.unshift(scope);
    els.forEach(applyAsync);
    return els.length;
  }

  /* ---------------------------------------------------------------- *
   * Static export — tune once, ship CSS with no runtime JS
   * ---------------------------------------------------------------- */

  // Bake straight from a spec object. Needs width/height (and usually
  // radius), since a baked shadow is locked to one element size.
  function cssFor(spec, selector) {
    var baked = bake(spec);
    if (!baked) return '';
    var i = baked.insets;
    var sel = selector || '.your-element';
    // An inset shadow needs no pseudo-element and no stacking games: as a
    // background image it already paints above the background colour and
    // below the content.
    if (baked.type === 'inset') {
      return sel + ' {\n' +
        '  background-image: url("' + baked.url + '");\n' +
        '  background-size: 100% 100%;\n' +
        '  background-repeat: no-repeat;\n' +
        '  image-rendering: pixelated;\n' +
        '}\n';
    }
    return sel + ' {\n' +
      '  position: relative;\n' +
      '}\n' +
      sel + '::before {\n' +
      '  content: "";\n' +
      '  position: absolute;\n' +
      '  inset: ' + i.top + 'px ' + i.right + 'px ' + i.bottom + 'px ' + i.left + 'px;\n' +
      '  background-image: url("' + baked.url + '");\n' +
      '  background-size: 100% 100%;\n' +
      '  image-rendering: pixelated;\n' +
      '  z-index: -1;\n' +
      '  pointer-events: none;\n' +
      '}\n';
  }

  function toCSS(el, selector) {
    var baked = bake(readSpec(el));
    if (!baked) return '';
    var i = baked.insets;
    var sel = selector || '.your-element';
    // An inset shadow needs no pseudo-element and no stacking games: as a
    // background image it already paints above the background colour and
    // below the content.
    if (baked.type === 'inset') {
      return sel + ' {\n' +
        '  background-image: url("' + baked.url + '");\n' +
        '  background-size: 100% 100%;\n' +
        '  background-repeat: no-repeat;\n' +
        '  image-rendering: pixelated;\n' +
        '}\n';
    }
    return sel + ' {\n' +
      '  position: relative;\n' +
      '}\n' +
      sel + '::before {\n' +
      '  content: "";\n' +
      '  position: absolute;\n' +
      '  inset: ' + i.top + 'px ' + i.right + 'px ' + i.bottom + 'px ' + i.left + 'px;\n' +
      '  background-image: url("' + baked.url + '");\n' +
      '  background-size: 100% 100%;\n' +
      '  image-rendering: pixelated;\n' +
      '  z-index: -1;\n' +
      '  pointer-events: none;\n' +
      '}\n';
  }

  /* ---------------------------------------------------------------- */

  // Pure geometry and dithering, exported for tests. Not a public API.
  var internals = {
    sdRoundRect: sdRoundRect, toRadii: toRadii, growRadii: growRadii,
    scaleRadii: scaleRadii, lengthFrom: lengthFrom, cornerFrom: cornerFrom,
    geometry: geometry, computePixels: computePixels,
    applyDither: applyDither, BAYER4: BAYER4, BAYER8: BAYER8
  };

  var API = {
    _internals: internals,
    init: init,
    refresh: refresh,
    apply: apply,
    applyAsync: applyAsync,
    bake: bake,
    bakeAsync: bakeAsync,
    readSpec: readSpec,
    toCSS: toCSS,
    cssFor: cssFor,
    defaults: DEFAULTS,
    groups: GROUPS,
    cssName: CSS_NAME,
    stats: stats,
    clearCache: function () { cache.clear(); }
  };


export { init, refresh, apply, applyAsync, bake, bakeAsync, readSpec, toCSS, cssFor, stats };
export { DEFAULTS as defaults, GROUPS as groups, CSS_NAME as cssName };
export const clearCache = API.clearCache;
export default API;
