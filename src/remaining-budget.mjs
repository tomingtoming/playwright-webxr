// Quest 3S, Three.js r183, 72 Hz. Each row is ONE passing stereo workload.
// Columns: non-shadow draws, non-shadow triangles, skinned vertices across
// all passes, 1,024-triangle shadow draws, updated shadow pixels.
const map = 1024 ** 2;
const references = [
  [708,  2883592, 1392960,   0,         0], // 320 of 352 skinned (4,096 faces)
  [900,   917512,       0, 448,       map], // 448 visible, 720 intervals
  [1028, 1048584,       0, 192,       map], // 512 visible, 360 intervals
  [644,   655368,       0, 320, 6912 ** 2], // map sweep
  [900,  3670024,       0,   0,         0], // unskinned high-detail gallery
  [1029, 1048585,       0,   0,         0], // 512 visible + full-screen pass
  [719,   731145,  411652,   0,         0], // skin + full-screen pass
  [481,   487433,  411714, 238,       map], // combined follow-up, one trial
  [596,   606216,  511932, 296,       map], // all skinned and casting, 304 passed 2/3
  [644,   655368,  521156, 264,       map], // 320 skinned, 264 casters
  [708,   720904,    6918, 352,       map], // 352 casters, 4 skinned
];

const keys = ['drawCalls', 'triangles', 'skinnedVertices', 'shadowDrawCalls', 'shadowTriangles', 'shadowMapPixels'];

export function checkHeadroom(headroom) {
  if (!Number.isFinite(headroom) || headroom < 0 || headroom >= 1) {
    throw new Error('headroom must be in [0, 1)');
  }
}

function checkCounts(counts, name) {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) throw new Error(name + ' must be an object');
  for (const [key, value] of Object.entries(counts)) {
    if (!keys.includes(key) && !(name === 'frame' && key === 'skinnedDrawCalls')) {
      throw new Error('Unknown ' + name + ' key: ' + key);
    }
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(key + ' must be a non-negative safe integer');
  }
}

// Keep the bounds used for comparisons and reporting consistent when a
// decimal reserve lands just below an integer (e.g. 55% of 1,392,960).
function snapInteger(value, scale) {
  const integer = Math.round(value);
  return Math.abs(integer - value) <= 4 * Number.EPSILON * scale ? integer : value;
}

// For a single resource, hold the other four fixed. On the segment A→B
// each fixed demand bounds the SAME interpolation fraction from one side.
// Empty intersections cannot fund the frame. Never extrapolate past a row.
function capacity(points, demand, target) {
  let best = -1;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    for (let j = i + 1; j < points.length; j++) {
      const b = points[j];
      let low = 0, high = 1;
      for (let k = 0; k < demand.length; k++) {
        if (k === target) continue;
        const need = demand[k];
        if (need > Math.max(a[k], b[k])) { high = -1; break; }
        if (need > a[k]) low = Math.max(low, (need - a[k]) / (b[k] - a[k]));
        if (need > b[k]) high = Math.min(high, (a[k] - need) / (a[k] - b[k]));
      }
      if (low > high + 4 * Number.EPSILON) continue;
      const delta = b[target] - a[target];
      const limit = a[target] + delta * (delta > 0 ? high : low);
      best = Math.max(best, snapInteger(limit, Math.max(a[target], b[target])));
    }
  }
  return best;
}

// Mixed passes can stall long before their vertex ceiling. In a 1,060-draw
// frame (352 casters), the last sustained mixed step had 12 skinned draws
// and median p95 submission time 7.9 ms. Knots are [minority draws, ms].
// Fit the change in submission time below 1,060 draws using 18 partial
// mixes at 580, 772 and 964 draws. Log-space slope = 0.547 (0.512 to
// 0.556 leaving out each size). Keep linear scaling above the reference.
const mixCosts = [[0, 6.2], [12, 7.9], [24, 8.7], [96, 10], [324, 12.4], [484, 13]];
const verticesPerDraw = (592 + 561) / 2;

function minorityLimit(draws, keep) {
  if (!draws) return Infinity;
  const ratio = 1060 * keep / draws;
  const cost = 7.9 * (ratio > 1 ? ratio ** 0.55 : ratio);
  if (cost < mixCosts[0][1]) return 0;
  for (let i = 1; i < mixCosts.length; i++) {
    const [n, ms] = mixCosts[i];
    if (cost > ms) continue;
    const [prev, time] = mixCosts[i - 1];
    return snapInteger(keep * (prev + (n - prev) * (cost - time) / (ms - time)), n);
  }
  return Infinity;
}

// Extra ordinary or static shadow draws leave the skinned draw count
// unchanged. Their minority count cannot decrease, so search one interval.
function mixedDrawLimit(skinned, keep) {
  if (!skinned) return Infinity;
  let lo = 0, hi = Math.floor(1348 * keep);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const minority = Math.min(skinned, Math.max(0, mid - skinned));
    if (minority <= minorityLimit(mid, keep)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function evaluate({ points, keep }, frame, budget) {
  const { drawCalls, triangles, skinnedVertices = 0, shadowDrawCalls = 0,
    shadowTriangles = 0, shadowMapPixels = 0 } = frame;
  const mainDraws = drawCalls - shadowDrawCalls;
  const mainTriangles = triangles - shadowTriangles;
  if (mainDraws < 0 || mainTriangles < 0) throw new Error('Shadow counts cannot exceed frame totals');
  const measured = frame.skinnedDrawCalls !== undefined;
  const skinDemand = frame.skinnedDrawCalls ?? skinnedVertices / verticesPerDraw;
  if (measured && (skinDemand > drawCalls || (!skinDemand && skinnedVertices))) {
    throw new Error('skinnedDrawCalls must fit the frame and include draws with skinned vertices');
  }
  // Clamp the estimate to each candidate total, including future totals
  // when finding how many ordinary draws or casters can be added.
  const skinned = Math.min(drawCalls, skinDemand);
  const mixLimit = mixedDrawLimit(skinDemand, keep);
  // Every measured shadow draw had 1,024 triangles. Charge whichever
  // constraint is tighter, without charging both for the same work.
  const demand = [mainDraws, mainTriangles, skinnedVertices,
    Math.max(shadowDrawCalls, shadowTriangles / 1024), shadowMapPixels];
  const [draws, faces, skin, shadows, pixels] = demand.map((_, k) => capacity(points, demand, k));
  const used = { drawCalls, triangles, skinnedVertices, shadowDrawCalls, shadowTriangles, shadowMapPixels };
  if (measured) used.skinnedDrawCalls = skinned;
  // For each total, an ordinary draw/triangle leaves the shadow subset fixed.
  // Conversely every extra shadow draw/triangle must also fit its total cap.
  const drawsLeft = (budget.drawCalls ?? Infinity) - drawCalls;
  const trianglesLeft = (budget.triangles ?? Infinity) - triangles;
  const limits = {
    drawCalls: draws < 0 ? null : draws + shadowDrawCalls,
    triangles: faces < 0 ? null : faces + shadowTriangles,
    skinnedVertices: skin < 0 ? null : skin,
    shadowDrawCalls: shadows < 0 ? null : Math.min(shadows, shadowDrawCalls + Math.max(0, drawsLeft)),
    shadowTriangles: shadows < 0 ? null : Math.min(shadows * 1024, shadowTriangles + Math.max(0, trianglesLeft)),
    shadowMapPixels: pixels < 0 ? null : pixels,
  };
  // The mixed constraint applies from the first shadow submission. For
  // legacy vertex-only plans, stop at the first infeasible mix even if a
  // later, nearly homogeneous scene could fit again.
  if (limits.shadowDrawCalls !== null) {
    limits.shadowDrawCalls = Math.min(limits.shadowDrawCalls, Math.max(0, mixLimit - mainDraws));
  }
  const minority = minorityLimit(drawCalls, keep);
  if (shadowDrawCalls) {
    if (limits.drawCalls !== null) limits.drawCalls = Math.min(limits.drawCalls, mixLimit);
    if ((!measured || !skinned) && limits.skinnedVertices !== null) {
      if (minority < drawCalls / 2 && skinned <= drawCalls / 2) {
        limits.skinnedVertices = Math.min(limits.skinnedVertices, minority * verticesPerDraw);
      }
    }
  }
  const exceeded = [];
  for (const key of keys) {
    // null means even zero of this resource cannot fix the other demands.
    if (limits[key] !== null) limits[key] = Math.floor(Math.min(limits[key], budget[key] ?? Infinity));
    if (used[key] > (limits[key] ?? budget[key] ?? Infinity)) exceeded.push(key);
  }
  const fits = !exceeded.length && keys.every(key => limits[key] !== null);
  const remaining = {};
  for (const key of keys) remaining[key] = fits ? limits[key] - used[key] : 0;
  // Additional 1,024-triangle casters reuse the current map. With no map,
  // reserve the first 1,024² update before looking up caster capacity.
  let casters = Math.min(remaining.shadowDrawCalls, Math.floor(remaining.shadowTriangles / 1024));
  if (casters && !shadowMapPixels) {
    demand[4] = map;
    const withMap = capacity(points, demand, 3);
    casters = remaining.shadowMapPixels < map ? 0 : Math.max(0, Math.min(casters, Math.floor(withMap - demand[3])));
  }
  remaining.shadowCasters = casters;
  const mix = { skinnedDrawCalls: skinned, estimated: !measured,
    maxMinorityDrawCalls: shadowDrawCalls ? Math.floor(Math.min(drawCalls / 2, minority)) : null,
    drawLimit: shadowDrawCalls && skinned ? mixLimit : null };
  return { fits, used, limits, remaining, exceeded, mix };
}

function scaledPoints(headroom) {
  checkHeadroom(headroom);
  return { points: references.map(row => row.map(n => snapInteger(n - n * headroom, n))), keep: 1 - headroom };
}

// For planning a frame without Playwright. Totals already include shadows.
export function quest3sRemainingBudget(frame, { headroom = 0.3, budget = {} } = {}) {
  checkCounts(frame, 'frame');
  checkCounts(budget, 'budget');
  if (!Object.hasOwn(frame, 'drawCalls') || !Object.hasOwn(frame, 'triangles')) {
    throw new Error('frame requires drawCalls and triangles');
  }
  return evaluate(scaledPoints(headroom), frame, budget);
}

// Use a real frame for each minimum. Per-counter maxima can occur in
// different frames and would describe a load that the app never submitted.
export function frameBudgets(samples, headroom, budget) {
  const points = scaledPoints(headroom);
  const remaining = {}, limitingFrames = {};
  let firstFailure = null, failedFrames = 0;
  for (const [index, sample] of samples.entries()) {
    const result = evaluate(points, sample, budget);
    if (!result.fits) {
      failedFrames++;
      firstFailure ??= { frame: index + 1, ...result };
    }
    for (const [key, value] of Object.entries(result.remaining)) {
      if (!(key in remaining) || value < remaining[key]) {
        remaining[key] = value;
        limitingFrames[key] = index + 1;
      }
    }
  }
  return { headroom, remaining, limitingFrames, failedFrames, firstFailure };
}
