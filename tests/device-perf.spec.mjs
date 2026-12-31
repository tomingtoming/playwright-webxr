import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, expect, quest3sRemainingBudget } from '../src/index.mjs';
import { LOADS, SAMPLES, stats, quest3sBudget } from '../src/performance.mjs';
import { startEffectsScene, syntheticGallery, syntheticReport } from './fixtures/performance.mjs';

const effects = { skinnedVertices: 411714, shadowDrawCalls: 238, shadowTriangles: 243712, shadowMapPixels: 1048576 };

test('effect limits match the 238-caster run, including both eyes and the shadow pass', async () => {
  const { SphereGeometry, TorusGeometry } = await import('three');
  const meshes = [new SphereGeometry(1, 32, 17), new TorusGeometry(0.71, 0.29, 16, 32)];
  const unique = meshes.map(g => new Set(g.index.array).size);
  let vertices = 0, triangles = 0;
  for (let i = 0; i < 238; i++) {
    const shape = (i >> 1) % 2;
    vertices += unique[shape];
    triangles += meshes[shape].index.count / 3;
  }
  const budget = quest3sBudget('quest3s');
  expect(budget.skinnedVertices).toBe(vertices * 3);
  expect(budget.shadowTriangles).toBe(triangles);
  expect(budget.shadowDrawCalls * 3 + 5).toBe(budget.drawCalls);
  expect(triangles * 3 + 9).toBeLessThanOrEqual(budget.triangles);
});

test('first unsustainable step caps each budget, and incomplete runs never pass', () => {
  const report = syntheticReport();
  expect(quest3sBudget(report)).toEqual({ drawCalls: 56, triangles: 35000, ...effects });
  expect(quest3sBudget(report, { headroom: 0 })).toEqual({ drawCalls: 80, triangles: 50000, ...effects });
  expect(() => quest3sBudget(report, { headroom: 1 })).toThrow(/headroom/);
  expect(() => quest3sBudget({ ...report, source: 'emulator' })).toThrow(/headset/);
  expect(() => quest3sBudget({ ...report, targetHz: 90 })).toThrow(/72 Hz/);
  expect(() => quest3sBudget({ ...report, stages: report.stages.slice(0, -1) })).toThrow(/missing/);
  const cpuBound = syntheticReport();
  cpuBound.stages[2].cpuTimeMs.fill(20);
  cpuBound.stages.splice(3, 1);
  expect(quest3sBudget(cpuBound).drawCalls).toBe(28);
  report.stages[0].intervalMs.fill(1000 / 60);
  expect(() => quest3sBudget(report)).toThrow(/baseline/);
  report.stages[0].intervalMs[0] = null;
  expect(() => quest3sBudget(report)).toThrow(/bad interval/);
});

test('the Quest 3S preset bounds independent grid peaks before applying headroom', () => {
  const report = syntheticReport();
  report.stages = Object.entries(LOADS).flatMap(([kind, loads]) => loads.map(load => ({
    kind, load, intervalMs: Array(SAMPLES).fill(1000 / 72), cpuTimeMs: Array(SAMPLES).fill(2),
  })));
  expect(quest3sBudget('quest3s', { headroom: 0 })).toEqual({ drawCalls: 1028, triangles: 1048584, ...effects });
  expect(quest3sBudget('quest3s')).toEqual({ drawCalls: 719, triangles: 734008, ...effects });
  expect(quest3sBudget(report)).toEqual(quest3sBudget('quest3s'));
});

test.use({ xrStereoEnabled: true });
async function withProbe(callback, ...options) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'device-perf-'));
  const output = path.join(dir, 'report.json');
  const server = spawn(process.execPath, ['scripts/device-perf/server.mjs', output, ...options], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '0' },
  });
  try {
    const [data] = await Promise.race([
      once(server.stdout, 'data'), once(server, 'exit').then(() => { throw new Error('Probe failed to start'); }),
    ]);
    const url = String(data).trim();
    await callback(url, output);
  } finally {
    server.kill();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('probe runs through IWER, rejects emulation, and the server only saves a valid report once', async ({ page, xr }) => {
  await withProbe(async (url, output) => {
    expect((await fetch(new URL('/', url))).status).toBe(404);
    await page.goto(url);
    let report;
    page.on('request', request => {
      if (request.url() === url + 'result') report = request.postDataJSON();
    });
    // A Quest may report 0 until its first XR frame. The rate request
    // must not block the render loop that makes the change possible.
    await page.evaluate(() => {
      const original = navigator.xr.requestSession.bind(navigator.xr);
      navigator.xr.requestSession = async (...args) => {
        const session = await original(...args);
        let hz = 0;
        Object.defineProperty(session, 'frameRate', { get: () => hz });
        session.requestAnimationFrame(() => { hz = 90; });
        session.updateTargetFrameRate = target => new Promise(resolve => {
          if (!hz) throw new Error('requested rate before first frame');
          session.requestAnimationFrame(() => { hz = target; resolve(); });
        });
        return session;
      };
    });
    await page.keyboard.press('F8');
    await expect(page.locator('#status')).toHaveText(/Failed.*headset/, { timeout: 30000 });
    expect(report.source).toBe('emulator');
    expect(report.antialias).toBe(false);
    expect(report.stages.map(s => s.kind)).toEqual(['baseline', 'drawCalls', 'triangles']);
    expect(report.stages.every(s => s.intervalMs.length === SAMPLES && s.cpuTimeMs.length === SAMPLES)).toBe(true);
    expect(await xr.sessionMode()).toBeNull();
    await expect(fs.stat(output)).rejects.toThrow(/ENOENT/);
    const send = body => fetch(url + 'result', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect((await send('{}')).status).toBe(400);
    const valid = syntheticReport();
    const response = await send(JSON.stringify(valid));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(quest3sBudget(valid));
    expect((await send(JSON.stringify({ ...valid, measuredAt: new Date().toISOString() }))).status).toBe(409);
    expect(JSON.parse(await fs.readFile(output, 'utf8'))).toEqual(valid);
  });
});

test('replay a Quest 3S calibration on this host', async ({ page, xr }, testInfo) => {
  const input = process.env.QUEST3S_CALIBRATION;
  test.skip(!input, 'Set QUEST3S_CALIBRATION to a headset report');
  test.setTimeout(900000);
  const report = JSON.parse(await fs.readFile(input, 'utf8'));
  test.skip(report.type === 'quest3s-three-gallery', 'Use the Three.js gallery replay for this capture');
  const budget = quest3sBudget(report);
  await page.setViewportSize(report.framebuffer);
  await withProbe(async url => {
    await page.goto(url);
    expect(await xr.runtimeInstalled()).toBe(true);
    const host = await page.evaluate(async loads => {
      const { probe } = await import('./probe.mjs');
      return probe(loads);
    }, report.stages.map(({ kind, load }) => ({ kind, load })));
    expect(host.source).toBe('emulator');
    expect(host.framebuffer).toEqual(report.framebuffer);
    const comparison = report.stages.map(({ kind, load, intervalMs, cpuTimeMs }, i) => ({
      kind, load,
      headsetIntervalP95: stats(intervalMs).p95,
      hostIntervalP95: stats(host.stages[i].intervalMs).p95,
      headsetSubmitP95: stats(cpuTimeMs).p95,
      hostSubmitP95: stats(host.stages[i].cpuTimeMs).p95,
    }));
    console.log('Host renderer', host.renderer);
    console.table(comparison);
    await testInfo.attach('quest3s-comparison', { contentType: 'application/json',
      body: Buffer.from(JSON.stringify({ budget, comparison, report, host }, null, 2)) });
  });
});

async function renderGallery(page) {
  await page.evaluate(async () => {
    const T = await import('./three.module.min.js');
    const { gallery } = await import('./gallery.mjs');
    const world = gallery();
    const renderer = new T.WebGLRenderer({ antialias: false });
    renderer.setSize(innerWidth, innerHeight);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('viewer');
    window.configure = (count, detail) => world.configure(count, detail);
    window.configure(8, 16);
    await renderer.xr.setSession(await navigator.xr.requestSession('immersive-vr'));
    renderer.xr.setAnimationLoop(time => {
      world.update(time / 1000);
      renderer.render(world.scene, world.camera);
    });
  });
}

// Optional headset capture: exercise the automatic limits on both sides of
// the measured boundary with Three.js drawing the actual gallery in IWER.
const capture = process.env.QUEST3S_CALIBRATION;
const galleryReport = capture && JSON.parse(await fs.readFile(capture, 'utf8'));
if (galleryReport?.type === 'quest3s-three-gallery') {
  test.describe('Three.js gallery replay', () => {
    test.use({ xrPerformanceProfile: galleryReport, viewport: galleryReport.framebuffer, deviceScaleFactor: 1 });
    test('replay a Quest 3S gallery budget on this host', async ({ page, xr }) => {
      const budget = quest3sBudget(galleryReport);
      const count = Math.min(Math.floor((budget.drawCalls - 4) / 2), Math.floor((budget.triangles - 8) / 2048));
      await withProbe(async url => {
        const response = await fetch(url + 'result', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(galleryReport) });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(budget);
        await page.goto(url);
        await renderGallery(page);
        const measure = async (n, d) => {
          await page.evaluate(([count, detail]) => window.configure(count, detail), [n, d]);
          return xr.benchmark({ frames: 6, warmupFrames: 4 });
        };
        const result = await measure(count, 16);
        expect(result.budget).toEqual(budget);
        expect(result.drawCalls.max).toBe(count * 2 + 4);
        expect(result.triangles.max).toBe(count * 2048 + 8);
        await expect(measure(count + 1, 8)).rejects.toThrow(/drawCalls.max/);
        await expect(measure(count, 32)).rejects.toThrow(/triangles.max/);
        await xr.endSession();
      }, '--three');
    });
  });
}

test.describe('Three.js gallery', () => {
  test.use({ xrPerformanceProfile: 'quest3s', viewport: { width: 320, height: 160 } });

  test('charges actual SkinnedMesh draws and only updated shadow maps', async ({ page, xr }) => {
    await withProbe(async url => {
      await page.goto(url);
      await page.evaluate(startEffectsScene);
      const measure = budget => xr.benchmark({ frames: 2, warmupFrames: 2, budget });
      const exact = { skinnedVertices: 12, shadowDrawCalls: 1, shadowTriangles: 2, shadowMapPixels: 4096 };
      const result = await measure(exact);
      expect(result.adaptive).toMatchObject({ enforced: false, failedFrames: 0 });
      expect(result.remaining).toMatchObject({ skinnedVertices: 0, shadowCasters: 0, shadowMapPixels: 0 });
      expect(result.drawCalls.max).toBe(3);
      expect(result.skinnedDrawCalls.max).toBe(3);
      expect(result.triangles.max).toBe(6);
      for (const [key, value] of Object.entries(exact)) expect(result[key].max).toBe(value);
      await expect(measure({ skinnedVertices: 11, shadowDrawCalls: 0, shadowTriangles: 1, shadowMapPixels: 4095 }))
        .rejects.toThrow(/skinnedVertices.max = 12 > 11.*shadowDrawCalls.max = 1 > 0.*shadowTriangles.max = 2 > 1.*shadowMapPixels.max = 4096 > 4095/);

      await page.evaluate(() => { window.effects.animateIndex = true; });
      expect((await measure()).skinnedVertices).toMatchObject({ mean: 10.5, max: 12 });
      await page.evaluate(() => {
        const { mesh, renderer } = window.effects;
        window.effects.animateIndex = false;
        mesh.geometry.index.setX(0, 1);
        mesh.geometry.index.setX(5, 3);
        mesh.geometry.index.needsUpdate = true;
        mesh.geometry.setDrawRange(3, 3);
        renderer.shadowMap.autoUpdate = false;
      });
      expect(await measure()).toMatchObject({ skinnedVertices: { max: 6 }, skinnedDrawCalls: { max: 2 }, shadowDrawCalls: { max: 0 },
        shadowTriangles: { max: 0 }, shadowMapPixels: { max: 0 } });

      await page.evaluate(() => {
        const { T, scene, light, mesh, renderer } = window.effects;
        mesh.geometry = mesh.geometry.toNonIndexed();
        scene.remove(light);
        const point = new T.PointLight();
        point.castShadow = true;
        point.shadow.mapSize.set(512, 512);
        scene.add(point);
        renderer.shadowMap.autoUpdate = true;
      });
      // Six cube faces exceed the automatic pixel budget with only eight draws.
      await expect(measure()).rejects.toThrow(/shadowMapPixels.max = 1572864 > 1048576/);
      const adaptive = await xr.benchmark({ frames: 2, warmupFrames: 2, adaptive: true });
      expect(adaptive.adaptive).toMatchObject({ enforced: true, headroom: 0.3, failedFrames: 0 });
      expect(adaptive.remaining).toEqual(quest3sRemainingBudget({
        drawCalls: 8, triangles: 16, skinnedVertices: 48, skinnedDrawCalls: 8, shadowDrawCalls: 6,
        shadowTriangles: 12, shadowMapPixels: 1572864,
      }).remaining);
      const cube = await measure({ shadowMapPixels: 1572864 });
      expect(cube.budget.skinnedVertices).toBe(effects.skinnedVertices);
      expect(cube).toMatchObject({ skinnedVertices: { max: 48 }, skinnedDrawCalls: { max: 8 }, shadowDrawCalls: { max: 6 },
        shadowTriangles: { max: 12 }, drawCalls: { max: 8 }, triangles: { max: 16 } });

      // A single unindexed instanced draw per eye can pass both old limits.
      await page.evaluate(() => {
        const { T, mesh, renderer } = window.effects;
        renderer.shadowMap.enabled = false;
        mesh.scale.setScalar(0.0001);
        mesh.geometry = new T.InstancedBufferGeometry().copy(mesh.geometry);
        mesh.geometry.instanceCount = 35000;
      });
      await expect(measure()).rejects.toMatchObject({
        message: expect.stringContaining('skinnedVertices.max = 420000 > 411714'),
        result: { skinnedVertices: { max: 420000 }, skinnedDrawCalls: { max: 2 }, drawCalls: { max: 2 }, triangles: { max: 140000 } },
      });
      const options = { frames: 2, warmupFrames: 1 };
      expect((await xr.benchmark({ ...options, adaptive: true })).remaining.skinnedVertices).toBe(555072);
      await expect(xr.benchmark({ ...options, adaptive: { headroom: 0.8 } })).rejects.toMatchObject({
        message: expect.stringContaining('adaptive frame 1: skinnedVertices = 420000 > 278592'),
        result: { adaptive: { failedFrames: 2 }, remaining: { skinnedVertices: 0 } },
      });
      expect(await page.evaluate(() => window.effects.renderer.getContext().getError())).toBe(0);
      await xr.endSession();
    }, '--three');
  });

  test('rejects emulated calibration but counts real Three.js draws in CI', async ({ page, xr }) => {
    await withProbe(async (url, output) => {
      await page.goto(url);
      await expect(page.locator('#workload')).toContainText('Three.js');
      await page.click('#start');
      await expect(page.locator('#status')).toHaveText(/Failed.*headset/);
      await expect(fs.stat(output)).rejects.toThrow(/ENOENT/);
      await renderGallery(page);
      const result = await xr.benchmark({ frames: 2, warmupFrames: 2 });
      expect(result.drawCalls.max).toBe(20);
      expect(result.triangles.max).toBe(16392);
      for (const key of Object.keys(effects)) expect(result[key].max).toBe(0);
      expect(result.budget).toEqual(quest3sBudget('quest3s'));
      await xr.endSession();
      const send = body => fetch(url + 'result', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body) });
      expect((await send(syntheticReport())).status).toBe(400);
      expect((await send('quest3s')).status).toBe(400);
      const report = syntheticGallery();
      const response = await send(report);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(quest3sBudget(report));
    }, '--three');
  });
});

test('gallery requires three passes in both draw-heavy and medium detail scenes', () => {
  const report = syntheticGallery();
  const raw = () => quest3sBudget(report, { headroom: 0 });
  expect(raw()).toEqual({ drawCalls: 1412, triangles: 1441800, ...effects });
  const trial = (d, n) => report.stages.find(s => s.phase === 'mixed' && s.detail === d && s.count === n);
  trial(16, 640).intervalMs.fill(1000 / 71);
  expect(raw()).toEqual({ drawCalls: 1156, triangles: 1179656, ...effects });
  trial(8, 512).callbackMs.fill(1000 / 70);
  expect(raw()).toEqual({ drawCalls: 900, triangles: 917512, ...effects });
  expect(quest3sBudget(report)).toEqual({ drawCalls: 630, triangles: 642258, ...effects });
  trial(16, 384).cpuTimeMs.fill(16);
  expect(raw).toThrow(/no stable/);
});

test('gallery rejects missing or altered stages, counts and invalid timing data', () => {
  for (const edit of [
    r => r.stages.pop(),
    r => r.stages[0].intervalMs.fill(20),
    r => r.stages[1].drawCalls++,
    r => r.stages[1].triangles++,
    r => r.stages[1].rate = 90,
    r => r.stages[1].width++,
    r => r.stages[2].phase = 'mixed',
    r => r.stages.find(s => s.detail === 32).callbackMs.pop(),
    r => r.stages.at(-1).cpuTimeMs[0] = NaN,
    r => r.source = 'emulator',
    r => r.three = '182',
    r => r.firstPixel.fill(0),
  ]) {
    const r = syntheticGallery();
    edit(r);
    expect(() => quest3sBudget(r)).toThrow(/Invalid Quest 3S/);
  }
});
