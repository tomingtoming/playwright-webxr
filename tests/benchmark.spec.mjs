import fs from 'node:fs/promises';
import { test, expect, quest3sBudget } from '../src/index.mjs';
import { stats } from '../src/performance.mjs';
import { syntheticReport } from './fixtures/performance.mjs';

const world = await fs.readFile(new URL('./fixtures/world.html', import.meta.url), 'utf8');
test.beforeEach(async ({ page, xr }) => {
  await page.route('https://xr.test/**', route => route.fulfill({ contentType: 'text/html', body: world }));
  await page.goto('https://xr.test/');
  await xr.enterVR();
});

// Add a second independent XR callback, with WebGL calls cached before measurement.
async function draw(page) {
  await page.evaluate(() => {
    const gl = document.querySelector('#world').getContext('webgl2');
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, 'void main() { gl_Position = vec4(0., 0., 0., 1.); }'],
      [gl.FRAGMENT_SHADER, 'void main() { gl_FragColor = vec4(1.); }'],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 3, 4, 5]), gl.STATIC_DRAW);
    const arrays = gl.drawArrays.bind(gl);
    window.copies = 1;
    window.active = true;
    function render() {
      if (!window.active) return;
      for (let eye = 0; eye < 2; eye++) {
        arrays(gl.TRIANGLES, 0, 6); // 2
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 5, 3); // 9
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, 4); // 8
        gl.drawRangeElements(gl.TRIANGLE_FAN, 0, 5, 6, gl.UNSIGNED_SHORT, 0); // 4
        for (let n = 0; n < window.copies; n++) gl.drawElements(gl.LINES, 2, gl.UNSIGNED_SHORT, 0);
      }
      window.session.requestAnimationFrame(render);
    }
    window.session.requestAnimationFrame(render);
  });
}

test('benchmark requires explicit opt-in before navigation', async ({ page, xr }) => {
  expect(await page.evaluate(() => !!window.__pwWebXR.benchmark)).toBe(false);
  expect(await page.evaluate(() => window.__THREE_DEVTOOLS__)).toBeUndefined();
  await expect(xr.benchmark()).rejects.toThrow(/xrPerformanceProfile/);
});

test.describe('Quest 3S', () => {
  test.use({ xrPerformanceProfile: 'quest3s' });

  test('plain WebGL reports unavailable effect counts and rejects explicit checks', async ({ page, xr }) => {
    await draw(page);
    const options = { frames: 2, warmupFrames: 1 };
    expect(await xr.benchmark(options)).toMatchObject({
      skinnedVertices: null, skinnedDrawCalls: null, shadowDrawCalls: null, shadowTriangles: null, shadowMapPixels: null,
      remaining: null, adaptive: null,
    });
    await expect(xr.benchmark({ ...options, adaptive: true })).rejects.toThrow(/adaptive requires an observed Three/);
    await expect(xr.benchmark({ ...options, budget: { skinnedVertices: 0 } }))
      .rejects.toThrow(/skinnedVertices requires an observed Three.js WebGLRenderer/);
    await expect(xr.benchmark({ budget: { shadowMapPixels: -1 } })).rejects.toThrow(/non-negative/);
  });

  test('enforces the gallery preset by default and preserves unmodified limits', async ({ page, xr }) => {
    const budget = quest3sBudget('quest3s');
    await draw(page);
    const options = { frames: 2, warmupFrames: 1 };
    expect((await xr.benchmark(options)).budget).toEqual(budget);
    await page.evaluate(n => { window.copies = n; }, Math.ceil(budget.drawCalls / 2));
    await expect(xr.benchmark(options)).rejects.toThrow(/drawCalls.max/);
    const adjusted = await xr.benchmark({ ...options, budget: { drawCalls: 2000 } });
    expect(adjusted.budget).toEqual({ ...budget, drawCalls: 2000 });
  });

  test('counts frame totals, enforces inclusive limits and reports all overruns', async ({ page, xr }) => {
    await draw(page);
    const { sessionId } = await xr.waitForFrames(1);
    const result = await xr.benchmark({ sessionId, warmupFrames: 1, frames: 6, budget: { drawCalls: 10, triangles: 46 } });
    expect(result).toMatchObject({ device: 'quest3s', frames: 6, sessionId, targetHz: 72,
      drawCalls: { mean: 10, p95: 10, max: 10 }, triangles: { mean: 46, p50: 46, max: 46 } });
    expect(result.cpuTime.p95).toBeGreaterThanOrEqual(0);
    expect(result.frameInterval.mean).toBeGreaterThan(0);
    expect((await xr.diagnostics()).runtime).toMatchObject({ stereoEnabled: true, ipd: 0.063 });
    expect(await page.evaluate(() => window.session.frameRate)).toBe(72);
    expect(await page.evaluate(() => document.querySelector('#world').getContext('webgl2').getError())).toBe(0);
    await expect(xr.benchmark({ frames: 2, warmupFrames: 0, budget: { drawCalls: 9, triangles: 45, frameIntervalMs: 0 } }))
      .rejects.toThrow(/drawCalls.max = 10 > 9.*triangles.max = 46 > 45.*frameIntervalMs.p95/);
    await page.evaluate(() => { window.active = false; });
    expect((await xr.benchmark({ frames: 1, warmupFrames: 1 })).triangles.max).toBe(0);
  });

  test('rejects invalid requests, aborts on end and releases its observer after timeout', async ({ xr }) => {
    await expect(xr.benchmark({ frames: 0 })).rejects.toThrow(/frames/);
    await expect(xr.benchmark({ warmupFrames: -1 })).rejects.toThrow(/warmupFrames/);
    await expect(xr.benchmark({ budget: { drawCall: 10 } })).rejects.toThrow(/Unknown/);
    await expect(xr.benchmark({ budget: { cpuTimeMs: NaN } })).rejects.toThrow(/finite/);
    await expect(xr.benchmark({ adaptive: { reserve: 0 } })).rejects.toThrow(/adaptive/);
    await expect(xr.benchmark({ adaptive: { headroom: 1 } })).rejects.toThrow(/headroom/);
    await expect(xr.benchmark({ sessionId: 'wrong' })).rejects.toThrow(/mismatch/);
    await expect(xr.benchmark({ timeout: 50, frames: 10000 })).rejects.toThrow(/timed out/);
    const aborted = expect(xr.benchmark({ frames: 10000 })).rejects.toThrow(/session ended/);
    await xr.waitForFrames(2);
    await expect(xr.benchmark()).rejects.toThrow(/already measuring/);
    await xr.endSession();
    await aborted;
    await expect(xr.benchmark()).rejects.toThrow(/no active/);
  });
});

test.describe('calibrated', () => {
  const report = syntheticReport();
  test.use({ xrPerformanceProfile: report, viewport: report.framebuffer });
  test('detects a framebuffer that differs from calibration', async ({ page, xr }) => {
    await page.evaluate(() => { document.querySelector('#world').width = 192; });
    await expect(xr.benchmark({ frames: 1, warmupFrames: 0 })).rejects.toThrow(/expected calibrated framebuffer/);
  });
  test('applies measured limits on every call, explicit overrides merge with them', async ({ page, xr }) => {
    await draw(page);
    const result = await xr.benchmark({ frames: 3, warmupFrames: 2 });
    expect(result.framebuffer).toEqual(report.framebuffer);
    expect(result.budget).toEqual(quest3sBudget(report));
    await page.evaluate(() => { window.copies = 30; });
    await expect(xr.benchmark({ frames: 3, warmupFrames: 1 })).rejects.toThrow(/drawCalls.max = 68 > 56/);
    const adjusted = await xr.benchmark({ frames: 3, warmupFrames: 1, budget: { drawCalls: 70 } });
    expect(adjusted.budget).toEqual({ ...quest3sBudget(report), drawCalls: 70 });
  });
});

test('nearest-rank statistics include spikes in max', () => {
  expect(stats([100, ...Array(19).fill(0)])).toEqual({ mean: 5, p50: 0, p95: 0, max: 100 });
});
