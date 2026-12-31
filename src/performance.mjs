// Shared by the headset probe, its receiver and the Playwright fixture.
// Counts are frame totals across both eyes.
import { galleryCounts, galleryStages } from './three-profile.mjs';
import { checkHeadroom, frameBudgets } from './remaining-budget.mjs';

// Quest 3S, Browser 158, r183.2, 3360×1760 stereo, 2026-12-30 UTC.
// 512 animated meshes sustained the target across all orders in both the
// 256- and 1024-triangle scenes. 576 did not. See README for the protocol.
const reference = galleryCounts(512, 16);

// One 71.99 fps follow-up at the existing 30%-reserved gallery budget:
// 238 animated casters, two eyes, one PCF map and one final screen draw.
// Each indexed draw references 592 sphere or 561 torus vertices in r183.
// These are fixed scenario limits. Neither calibration sweeps these effects.
const effectLimits = {
  skinnedVertices: (120 * 592 + 118 * 561) * 3,
  shadowDrawCalls: 238,
  shadowTriangles: 238 * 1024,
  shadowMapPixels: 1024 * 1024,
};

export const TARGET_HZ = 72;
export const WARMUP = 18;
export const SAMPLES = 72;
export const LOADS = {
  baseline: [0],
  drawCalls: [40, 80, 160, 320, 640, 1280, 2560],
  triangles: [25000, 50000, 100000, 200000, 400000, 800000, 1600000],
};

export function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(p * sorted.length) - 1];
  return {
    mean: sorted.reduce((sum, v) => sum + v, 0) / sorted.length,
    p50: percentile(0.50), p95: percentile(0.95), max: sorted.at(-1),
  };
}

// A missed refresh usually stretches an interval to two or more periods.
// Check the mean as well, so sustained underspeed and long stalls count.
export function sustained(stage) {
  const period = 1000 / TARGET_HZ;
  const intervals = stats(stage.intervalMs);
  return intervals.p95 < 1.5 * period && intervals.mean <= 1.05 * period &&
    stats(stage.cpuTimeMs).p95 <= period;
}

function checkSamples(stage, field, length, fail) {
  const series = stage[field];
  if (!Array.isArray(series) || series.length !== length ||
      !Array.from(series).every(v => Number.isFinite(v) && (field === 'cpuTimeMs' ? v >= 0 : v > 0))) {
    fail(`bad ${field} samples at ${stage.kind ?? stage.phase} ${stage.load ?? stage.count}`);
  }
}

// Verify the complete sequence against our own plan. Both clocks have to
// average at least 71.5 fps. A stable XRSession.frameRate alone is insufficient.
function galleryLimits(report, fail) {
  const expected = galleryStages();
  if (report.three !== '183' || report.antialias !== false || report.foveation !== 0 ||
      report.plan?.name !== 'repeat' || report.stages.length !== expected.length) {
    fail('expected a complete Three.js r183 gallery repeat');
  }
  const pixel = report.firstPixel;
  if (![0, 1282].includes(report.startupError) || !Array.isArray(pixel) || pixel.length !== 4 ||
      !pixel.every(c => Number.isInteger(c) && c >= 0 && c <= 255) || !pixel[3] || !pixel.slice(0, 3).some(Boolean)) {
    fail('missing Three.js first-frame check');
  }
  const passed = new Map();
  for (const [i, step] of expected.entries()) {
    const stage = report.stages[i];
    if (!stage || Object.keys(step).some(k => step[k] !== stage[k]) || stage.rate !== TARGET_HZ ||
        stage.width !== report.framebuffer.width || stage.height !== report.framebuffer.height) {
      fail(`unexpected Three.js stage ${i + 1}`);
    }
    for (const field of ['intervalMs', 'callbackMs', 'cpuTimeMs']) checkSamples(stage, field, step.samples, fail);
    if (step.count === 8) {
      if (!sustained(stage)) fail('unstable Three.js baseline');
      continue;
    }
    // Use a real pair at medium detail. The cheaper geometry must also pass
    // at that draw count. Never combine the draw and geometry peaks.
    // Even the smallest 4096-face case exceeds the largest medium-detail
    // triangle count. Keep those timings for comparison outside this budget.
    if (step.detail === 32) continue;
    const ok = sustained(stage) && stats(stage.intervalMs).mean <= 1000 / 71.5 &&
      stats(stage.callbackMs).mean <= 1000 / 71.5;
    passed.set(step.count, ok && (passed.get(step.count) ?? true));
  }
  let highest = 0;
  // The first series is ascending. Isolated passes above a failure do not count.
  for (const [count, ok] of passed) {
    if (!ok) break;
    highest = count;
  }
  if (!highest) fail('no stable Three.js stage across all three orders');
  return galleryCounts(highest, 16);
}

// Derive again at consumption time. Never trust limits supplied by a client.
export function quest3sBudget(report, { headroom = 0.3 } = {}) {
  checkHeadroom(headroom);
  const reserve = ({ drawCalls, triangles }) => ({
    drawCalls: Math.floor(drawCalls - drawCalls * headroom),
    triangles: Math.floor(triangles - triangles * headroom),
    ...effectLimits,
  });
  if (report === 'quest3s') return reserve(reference);
  const fail = detail => { throw new Error(`Invalid Quest 3S calibration: ${detail}`); };
  if (report?.version !== 1 || report.device !== 'quest3s' || report.targetHz !== TARGET_HZ ||
      report.source !== 'headset' || !/OculusBrowser\//i.test(report.userAgent) ||
      !Number.isFinite(Date.parse(report.measuredAt))) fail('expected a 72 Hz Quest Browser headset capture');
  for (const side of ['width', 'height']) {
    const n = report.framebuffer?.[side];
    if (!Number.isSafeInteger(n) || n < 1) fail('missing framebuffer dimensions');
  }
  if (!Array.isArray(report.stages)) fail('missing stages');
  if (report.type === 'quest3s-three-gallery') return reserve(galleryLimits(report, fail));
  if (report.type !== undefined) fail('unknown workload');
  const budget = {};
  let i = 0;
  for (const [kind, loads] of Object.entries(LOADS)) {
    let highest = 0;
    for (const load of loads) {
      const stage = report.stages[i++];
      if (stage?.kind !== kind || stage.load !== load) fail(`missing or unexpected ${kind} stage at ${load}`);
      for (const field of ['intervalMs', 'cpuTimeMs']) checkSamples(stage, field, SAMPLES, fail);
      if (!sustained(stage)) {
        if (kind === 'baseline' || highest === 0) fail(`${kind} did not sustain 72 Hz. Retry with the headset awake and idle`);
        break;
      }
      highest = load;
    }
    if (kind !== 'baseline') budget[kind] = Math.min(highest, reference[kind]);
  }
  if (i !== report.stages.length) fail('unexpected extra stages');
  return reserve(budget);
}

const limits = {
  drawCalls: ['drawCalls', 'max'], triangles: ['triangles', 'max'],
  ...Object.fromEntries(Object.keys(effectLimits).map(key => [key, [key, 'max']])),
  cpuTimeMs: ['cpuTime', 'p95'], frameIntervalMs: ['frameInterval', 'p95'],
};

export function checkBudget(budget) {
  if (!budget || typeof budget !== 'object' || Array.isArray(budget) || !Object.keys(budget).length) {
    throw new Error('budget must contain at least one limit');
  }
  for (const [key, value] of Object.entries(budget)) {
    if (!Object.hasOwn(limits, key)) throw new Error(`Unknown performance budget: ${key}`);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${key} must be a non-negative finite number`);
  }
}

export function benchmarkPolicy(profile, fixed, adaptive) {
  if (adaptive === false) return { defaults: fixed, enforced: false, headroom: 0 };
  if (adaptive !== true && (!adaptive || typeof adaptive !== 'object' || Array.isArray(adaptive) ||
      Object.keys(adaptive).some(k => k !== 'headroom'))) {
    throw new Error('adaptive must be a boolean or { headroom }');
  }
  const { headroom = 0.3 } = adaptive;
  checkHeadroom(headroom);
  // Explicit headset calibrations still bound total draws/triangles.
  const defaults = {};
  if (profile !== 'quest3s') {
    const { drawCalls, triangles } = quest3sBudget(profile, { headroom });
    Object.assign(defaults, { drawCalls, triangles });
  }
  return { defaults, enforced: true, headroom };
}

export function benchmarkResult({ sessionId, framebuffer, samples, three }, policy, overrides = {}) {
  const { defaults, enforced, headroom } = policy;
  const budget = { ...defaults, ...overrides };
  const result = { device: 'quest3s', targetHz: TARGET_HZ, sessionId, framebuffer, frames: samples.length, budget };
  for (const [field] of Object.values(limits)) {
    // Do not report an unsupported engine as a scene with zero skinning.
    result[field] = !three && Object.hasOwn(effectLimits, field) ? null : stats(samples.map(sample => sample[field]));
  }
  const failures = [];
  const unavailable = [];
  // A workload descriptor, not a separate preset ceiling.
  result.skinnedDrawCalls = three && samples.every(s => s.skinnedDrawCalls !== undefined)
    ? stats(samples.map(sample => sample.skinnedDrawCalls)) : null;
  result.remaining = null;
  result.adaptive = null;
  if (three) {
    const { remaining, ...summary } = frameBudgets(samples, headroom, budget);
    result.remaining = remaining;
    result.adaptive = { enforced, ...summary };
    if (enforced && summary.firstFailure) {
      const { frame, used, limits, exceeded, mix } = summary.firstFailure;
      const causes = exceeded.map(key => `${key} = ${used[key]} > ${limits[key] ?? budget[key]}`);
      if (mix.drawLimit !== null && used.drawCalls > mix.drawLimit) {
        causes.push(`${mix.skinnedDrawCalls} skinned draws among ${used.drawCalls} with shadows`);
      }
      failures.push(`adaptive frame ${frame}: ${causes.join(', ') || 'combined load outside measured range'}`);
    }
  } else if (enforced) {
    unavailable.push('adaptive requires an observed Three.js WebGLRenderer');
  }
  for (const [key, limit] of Object.entries(budget)) {
    const [field, statistic] = limits[key];
    if (result[field] === null) {
      if (Object.hasOwn(overrides, key)) unavailable.push(`${key} requires an observed Three.js WebGLRenderer`);
      continue;
    }
    const actual = result[field][statistic];
    if (actual > limit && !(enforced && result.adaptive?.firstFailure?.exceeded.includes(key))) {
      failures.push(`${key}.${statistic} = ${actual} > ${limit}`);
    }
  }
  if (failures.length || unavailable.length) {
    const reason = failures.length ? 'exceeded' : 'unavailable';
    const details = [...failures, ...unavailable].join(', ');
    const error = new Error(`Quest 3S performance budget ${reason} (${sessionId}, ${samples.length} frames): ${details}`);
    error.result = result;
    throw error;
  }
  return result;
}
