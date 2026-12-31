import { test, expect, quest3sBudget, quest3sRemainingBudget } from '../src/index.mjs';
import { benchmarkPolicy, benchmarkResult } from '../src/performance.mjs';
import { syntheticReport } from './fixtures/performance.mjs';
import { previousMixes, validationMixes } from './fixtures/quest3s-mixed.mjs';

const raw = frame => quest3sRemainingBudget(frame, { headroom: 0 });
function gallery(count, casters, edge = 1024) {
  return { drawCalls: 2 * count + 4 + casters, triangles: (2 * count + casters) * 1024 + 8,
    shadowDrawCalls: casters, shadowTriangles: casters * 1024, shadowMapPixels: edge ** 2 };
}

test('reproduces the 72 Hz boundaries from the independent Quest 3S sweeps', () => {
  const dense = { drawCalls: 708, triangles: 2883592 };
  for (const skinnedVertices of [0, 417888, 835776, 1253664, 1392960, 1462608, 1532256]) {
    const result = raw({ ...dense, skinnedVertices });
    expect(result.fits).toBe(skinnedVertices <= 1392960);
    expect(result.remaining.skinnedVertices).toBe(Math.max(0, 1392960 - skinnedVertices));
  }
  // Use the longer repeat at 448 visible meshes. The first, shorter
  // sweep only passed 2/3 times at both zero and 448 casters.
  for (const n of [0, 112, 224, 336, 392, 448]) {
    expect(raw(gallery(448, n)).remaining.shadowCasters).toBe(448 - n);
  }
  for (const n of [0, 128, 192, 224, 256, 384, 512]) {
    const result = raw(gallery(512, n));
    expect(result.fits).toBe(n <= 192);
    expect(result.remaining.shadowCasters).toBe(Math.max(0, 192 - n));
  }
  for (const edge of [512, 1024, 2048, 3072, 4096, 5120, 6144, 6656, 6912, 7168]) {
    const result = raw(gallery(320, 320, edge));
    expect(result.fits).toBe(edge <= 6912);
    expect(result.remaining.shadowMapPixels).toBe(Math.max(0, 6912 ** 2 - edge ** 2));
  }
});

test('draws and triangles independently constrain both effects, with no extrapolation', () => {
  const base = raw({ drawCalls: 850, triangles: 600000 }).remaining;
  for (const frame of [{ drawCalls: 964, triangles: 600000 }, { drawCalls: 850, triangles: 3340000 }]) {
    for (const key of ['skinnedVertices', 'shadowCasters', 'shadowMapPixels']) {
      expect(raw(frame).remaining[key]).toBeLessThan(base[key]);
    }
  }
  expect(raw(gallery(480, 128)).remaining.shadowCasters).toBe(320 - 128);
  expect(raw(gallery(480, 320)).fits).toBe(true);
  expect(raw(gallery(480, 321)).fits).toBe(false);
  const over = raw({ drawCalls: 2000, triangles: 4000000 });
  expect(over.fits).toBe(false);
  expect(Object.values(over.remaining).every(n => n === 0)).toBe(true);
});

test('a mixed scene cannot spend two individually available allowances together', () => {
  const combined = { ...gallery(238, 238), drawCalls: 719, triangles: 731145, skinnedVertices: 411714 };
  expect(raw(combined).fits).toBe(true);
  expect(quest3sRemainingBudget({ ...combined, skinnedVertices: 411715 },
    { headroom: 0, budget: quest3sBudget('quest3s') }).fits).toBe(false);
  expect(raw(gallery(357, 357)).fits).toBe(true);
  expect(raw({ ...gallery(357, 0, 0), skinnedVertices: 411652 }).fits).toBe(true);
  expect(raw({ ...gallery(357, 357), skinnedVertices: 617478 }).fits).toBe(false);
  const base = { drawCalls: 400, triangles: 400000 };
  const { remaining } = quest3sRemainingBudget(base);
  expect(remaining.skinnedVertices).toBe(975072);
  expect(remaining.shadowCasters).toBeGreaterThan(0);
  expect(quest3sRemainingBudget({ ...base, skinnedVertices: remaining.skinnedVertices }).remaining.shadowCasters).toBe(0);
});

// The gallery assigns both effects by the same permutation. Both eyes and
// the intersection of the two sets contribute to skinning.
function mixed(count, skins, casters) {
  const skinnedDrawCalls = 2 * skins + Math.min(skins, casters);
  return { ...gallery(count, casters), skinnedDrawCalls, skinnedVertices: skinnedDrawCalls * 576.5 };
}

// Each group has its own floor for agreement and ceiling for false accepts.
// The reserved check may reject valid loads, but must still let some through.
for (const [label, frames, minCorrect, maxUnsafe, minReserved] of [
  ['earlier', previousMixes, 24, 3, 3],
  ['validation', validationMixes, 15, 0, 3],
]) {
  test(`checks adaptive budgets against ${label} Quest 3S mixed workloads`, () => {
    let correct = 0, reserved = 0;
    const unsafe = [], unsafeReserved = [];
    for (const [count, skins, casters, passes] of frames) {
      const frame = mixed(count, skins, casters);
      const sustained = passes === 3;
      const allowed = raw(frame).fits;
      const withReserve = quest3sRemainingBudget(frame).fits;
      if (allowed === sustained) correct++;
      if (allowed && !sustained) unsafe.push({ count, skins, casters });
      if (withReserve) {
        reserved++;
        if (!sustained) unsafeReserved.push({ count, skins, casters });
      }
    }
    expect(unsafeReserved).toEqual([]);
    expect(reserved).toBeGreaterThanOrEqual(minReserved);
    expect(unsafe.length, JSON.stringify(unsafe)).toBeLessThanOrEqual(maxUnsafe);
    expect(correct).toBeGreaterThanOrEqual(minCorrect);
  });
}

test('distinguishes a few skinned draws among 352 casters from a fully skinned gallery', () => {
  for (const [count, skins, casters, fits] of [
    [352, 4, 352, true], [352, 8, 352, false], [352, 32, 352, false], [352, 108, 352, false],
    [296, 296, 296, true], [304, 304, 304, false], [320, 320, 264, true],
  ]) {
    const frame = mixed(count, skins, casters);
    const { skinnedDrawCalls, ...legacy } = frame;
    expect(raw(frame)).toMatchObject({ fits, mix: { estimated: false, skinnedDrawCalls } });
    expect(raw(legacy)).toMatchObject({ fits, mix: { estimated: true, skinnedDrawCalls } });
  }
  const frame = mixed(352, 4, 352);
  expect(raw(frame)).toMatchObject({
    mix: { drawLimit: 1060, maxMinorityDrawCalls: 12 },
    remaining: { drawCalls: 0, shadowCasters: 0 },
  });
  expect(raw(gallery(352, 352)).remaining.skinnedVertices).toBe(6918);
  expect(quest3sRemainingBudget(frame).fits).toBe(false);
});

test('charges partial skinning at lower draw counts and reports spendable capacity', () => {
  // In the 256-caster sweep these cases sustained 72 Hz in 2, 0 and 0
  // of three trials. A per-draw linear discount accepted all three.
  for (const skins of [32, 56, 216]) {
    const frame = mixed(256, skins, 256);
    const { skinnedDrawCalls, ...vertexOnly } = frame;
    expect(raw(frame).fits).toBe(false);
    expect(raw(vertexOnly).fits).toBe(false);
  }
  const frame = mixed(256, 20, 256);
  const { remaining, mix } = raw(frame);
  expect(mix.maxMinorityDrawCalls).toBe(63);
  expect(remaining.drawCalls).toBeGreaterThan(0);
  const drawCalls = frame.drawCalls + remaining.drawCalls;
  expect(raw({ ...frame, drawCalls }).fits).toBe(true);
  expect(raw({ ...frame, drawCalls: drawCalls + 1 }).fits).toBe(false);
  // A nearly homogeneous mix can fit again at the same total.
  expect(raw(mixed(256, 240, 256)).fits).toBe(true);
});

test('uses observed skin draw counts even for identical vertex totals', () => {
  const frame = mixed(352, 4, 352);
  const split = { ...frame, skinnedDrawCalls: 24 };
  expect(raw(frame).fits).toBe(true);
  expect(raw(split).fits).toBe(false);
  expect(raw({ ...gallery(352, 0, 0), skinnedVertices: 6918, skinnedDrawCalls: 24 }).fits).toBe(true);
  let error;
  try { measure([frame, split], { headroom: 0 }); } catch (e) { error = e; }
  expect(error?.message).toContain('24 skinned draws among 1060 with shadows');
  expect(error.result).toMatchObject({
    skinnedDrawCalls: { mean: 18, max: 24 },
    adaptive: { failedFrames: 1, firstFailure: { frame: 2, used: { skinnedDrawCalls: 24 },
      mix: { estimated: false, maxMinorityDrawCalls: 12 } } },
  });
});

test('applies the reserve to mixed frames and allows deltas up to the first failing mix', () => {
  const fixed = gallery(352, 352);
  const { remaining } = raw(fixed);
  expect(raw({ ...fixed, skinnedVertices: remaining.skinnedVertices }).fits).toBe(true);
  expect(raw({ ...fixed, skinnedVertices: remaining.skinnedVertices + 1 }).fits).toBe(false);
  expect(raw(mixed(296, 296, 296)).fits).toBe(true);
  expect(quest3sRemainingBudget(mixed(296, 296, 296)).fits).toBe(false);
  expect(quest3sRemainingBudget(mixed(164, 164, 164)).fits).toBe(true);
  expect(quest3sRemainingBudget(mixed(164, 164, 164), { budget: { shadowDrawCalls: 163 } }).fits).toBe(false);
});

test('a vertex-only plan can spend the reported draw allowance when the initial estimate is capped', () => {
  const frame = { ...gallery(80, 36), triangles: 600000, skinnedVertices: 200000 };
  const plan = raw(frame);
  expect(plan.mix).toMatchObject({ estimated: true, skinnedDrawCalls: frame.drawCalls });
  const drawCalls = frame.drawCalls + plan.remaining.drawCalls;
  expect(drawCalls).toBeGreaterThan(frame.drawCalls);
  expect(raw({ ...frame, drawCalls }).fits).toBe(true);
  expect(raw({ ...frame, drawCalls: drawCalls + 1 }).fits).toBe(false);
});

test('shadow increments cost one draw, their triangles and the first map update', () => {
  const frame = gallery(120, 12);
  const left = budget => quest3sRemainingBudget(frame, { budget }).remaining;
  expect(left({ drawCalls: frame.drawCalls + 7 }).shadowCasters).toBe(7);
  expect(left({ triangles: frame.triangles + 2047 }).shadowCasters).toBe(1);
  expect(left({ shadowTriangles: frame.shadowTriangles + 1023 }).shadowCasters).toBe(0);
  expect(left({ shadowDrawCalls: 17 }).shadowCasters).toBe(5);
  const noMap = gallery(120, 0, 0);
  expect(quest3sRemainingBudget(noMap, { budget: { shadowMapPixels: 512 ** 2 } }).remaining.shadowCasters).toBe(0);
  const heavy = { ...gallery(512, 192), shadowDrawCalls: 1, drawCalls: 1029 };
  expect(raw(heavy).remaining.shadowCasters).toBe(0);
  expect(raw({ ...heavy, triangles: heavy.triangles + 1, shadowTriangles: heavy.shadowTriangles + 1 }).fits).toBe(false);
});

test('a fractional reserve permits spending exactly the advertised remainder', () => {
  const frame = { drawCalls: 100, triangles: 200000, skinnedVertices: 50000 };
  for (const headroom of [0, 0.3, 0.55, 0.675]) {
    const plan = f => quest3sRemainingBudget(f, { headroom });
    const { remaining } = plan(frame);
    const skinnedVertices = frame.skinnedVertices + remaining.skinnedVertices;
    expect(skinnedVertices).toBe(1392960 * (1000 - headroom * 1000) / 1000);
    expect(plan({ ...frame, skinnedVertices }).fits).toBe(true);
    expect(plan({ ...frame, skinnedVertices: skinnedVertices + 1 }).fits).toBe(false);
  }
});

test('rejects invalid counts, subsets, caps and reserves', () => {
  const frame = { drawCalls: 1, triangles: 2 };
  for (const bad of [null, {}, { drawCalls: 1 }, { ...frame, typo: 0 }, { ...frame, triangles: NaN },
    { ...frame, shadowDrawCalls: 2 }, { ...frame, shadowTriangles: 3 }, { ...frame, skinnedVertices: -1 },
    { ...frame, skinnedDrawCalls: 2 }, { ...frame, skinnedDrawCalls: 0.5 },
    { ...frame, skinnedVertices: 1, skinnedDrawCalls: 0 }]) {
    expect(() => raw(bad)).toThrow();
  }
  expect(() => quest3sRemainingBudget(frame, { budget: { drawCalls: 1.1 } })).toThrow(/integer/);
  for (const headroom of [-1, NaN, Infinity, 1, null]) {
    expect(() => quest3sRemainingBudget(frame, { headroom })).toThrow(/headroom/);
  }
});

function measure(frames, adaptive, budget, profile = 'quest3s') {
  const samples = frames.map(frame => ({ ...raw(frame).used, cpuTime: 2, frameInterval: 14 }));
  return benchmarkResult({ samples, sessionId: 'xr', three: true },
    benchmarkPolicy(profile, quest3sBudget(profile), adaptive), budget);
}

test('checks actual frames and reports the minimum remaining per resource', () => {
  const frames = [gallery(448, 200), { drawCalls: 708, triangles: 2883592, skinnedVertices: 1000000 }];
  const result = measure(frames, { headroom: 0 });
  expect(result.adaptive).toMatchObject({ failedFrames: 0, firstFailure: null,
    limitingFrames: { skinnedVertices: 1, shadowCasters: 2 } });
  for (const [key, value] of Object.entries(result.remaining)) {
    expect(value).toBe(Math.min(...frames.map(f => raw(f).remaining[key])));
  }
  expect(() => measure([frames[0], gallery(512, 224), frames[1]], { headroom: 0 }))
    .toThrow(/adaptive frame 2: .*shadowDrawCalls = 224 > 192/);
});

test('preserves fixed checks, explicit caps, calibrated totals and p95 timing checks', () => {
  const big = gallery(512, 192);
  expect(() => measure([big], false)).toThrow(/drawCalls.max/);
  expect(measure([big], { headroom: 0 }).budget).toEqual({});
  const report = syntheticReport();
  const small = { drawCalls: 10, triangles: 200 };
  const calibrated = measure([small], { headroom: 0.5 }, { skinnedVertices: 10 }, report);
  expect(calibrated.budget).toEqual({ drawCalls: 40, triangles: 25000, skinnedVertices: 10 });
  expect(calibrated.remaining).toMatchObject({ drawCalls: 30, shadowCasters: 24, skinnedVertices: 10 });
  expect(() => measure([small], true, { drawCalls: 9 })).toThrow(/drawCalls.*10 > 9/);
  expect(() => measure([small], true, { cpuTimeMs: 1 })).toThrow(/cpuTimeMs.p95/);
});
