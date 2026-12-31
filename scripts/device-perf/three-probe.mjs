import * as T from './three.module.min.js';
import { gallery } from './gallery.mjs';
import { galleryPlan, galleryStages } from './three-profile.mjs';
import { TARGET_HZ as hz } from './performance.mjs';

export const instructions = 'The animated Three.js gallery takes about six minutes. VR exits automatically.';

export async function probe() {
  if (globalThis.IWER || globalThis.__xrDevice) throw new Error('Three.js calibration requires a headset');
  if (T.REVISION !== '183') throw new Error('Install three@0.183.2 to match the reference scene');
  const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['layers'] });
  const plan = galleryPlan();
  let renderer, world, ended = false;
  session.addEventListener('end', () => { ended = true; }, { once: true });
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { xrCompatible: true, antialias: false, alpha: true });
    if (!gl) throw new Error('WebGL 2 unavailable');
    renderer = new T.WebGLRenderer({ canvas, context: gl, antialias: false, alpha: true });
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('viewer');
    renderer.xr.setFoveation(0);
    world = gallery();
    if (gl.getError()) throw new Error('GL setup');
    await renderer.xr.setSession(session);
    const layer = renderer.xr.getBaseLayer();
    const width = layer.textureWidth ?? layer.framebufferWidth;
    const height = layer.textureHeight ?? layer.framebufferHeight;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const report = {
      type: 'quest3s-three-gallery',
      version: 1,
      device: 'quest3s',
      targetHz: hz,
      source: 'headset',
      userAgent: navigator.userAgent,
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
      three: T.REVISION,
      layer: layer.constructor.name,
      framebuffer: { width, height },
      antialias: gl.getContextAttributes().antialias,
      foveation: layer.fixedFoveation,
      plan,
      stages: [],
    };
    if (!width || !height) throw new Error('Missing XR framebuffer dimensions');
    let requested = false, frame = 0, startup = true;
    for (const step of galleryStages()) {
      const { count, detail, samples, warmup } = step;
      const stage = { ...step, width, height, rate: hz, intervalMs: [], callbackMs: [], cpuTimeMs: [] };
      world.configure(count, detail);
      await new Promise((resolve, reject) => {
        let last, wall, n = 0, done = false;
        const timer = setTimeout(() => finish(new Error('XR timeout ' + count)), 15000 + samples * 34);
        const onEnd = () => finish(new Error('XR session ended'));
        session.addEventListener('end', onEnd);
        function finish(err) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          session.removeEventListener('end', onEnd);
          renderer.xr.setAnimationLoop(null);
          if (err) reject(err);
          else resolve();
        }
        renderer.xr.setAnimationLoop(time => {
          try {
            const now = performance.now();
            if (gl.isContextLost() || (n >= warmup && session.visibilityState !== 'visible'))
              throw new Error('Lost GL or XR visibility');
            if (startup) {
              report.startupError = gl.getError();
              if (report.startupError !== 0 && report.startupError !== gl.INVALID_OPERATION)
                throw new Error('Startup GL error ' + report.startupError);
            }
            // Attribute each interval to the preceding draw, including the final sample.
            if (last !== undefined) {
              stage.intervalMs.push(time - last);
              stage.callbackMs.push(now - wall);
            }
            if (stage.intervalMs.length === samples) {
              stage.end = Date.now();
              const error = gl.getError();
              if (error) throw new Error('GL error ' + error);
              return finish();
            }
            if (n >= warmup) {
              if (session.frameRate !== hz) throw new Error('Session rate ' + session.frameRate);
              if (last === undefined) stage.start = Date.now();
              last = time;
              wall = now;
            }
            world.update(frame++ / hz);
            renderer.render(world.scene, world.camera);
            const elapsed = performance.now() - now;
            const { calls, triangles } = renderer.info.render;
            if (startup) {
              const pixel = new Uint8Array(4);
              gl.readPixels(Math.floor(width / 4), Math.floor(height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
              const err = gl.getError();
              if (err || !pixel[3] || !pixel.slice(0, 3).some(Boolean))
                throw new Error('Could not verify rendered frame');
              report.firstPixel = Array.from(pixel);
              startup = false;
            }
            if (n === 0 && session.frameRate !== hz) {
              if (session.frameRate > 0 && !requested) {
                requested = true;
                session.updateTargetFrameRate(hz).catch(finish);
              }
              return;
            }
            if (calls !== stage.drawCalls || triangles !== stage.triangles ||
                renderer.xr.getCamera().cameras.length !== 2) {
              throw new Error(`Unexpected stereo counts ${calls}/${triangles}, expected ${stage.drawCalls}/${stage.triangles}`);
            }
            if (n++ >= warmup) stage.cpuTimeMs.push(elapsed);
          } catch (e) {
            finish(e);
          }
        });
      });
      report.stages.push(stage);
    }
    report.measuredAt = new Date().toISOString();
    return report;
  } finally {
    if (!ended) await session.end();
    world?.dispose();
    renderer?.dispose();
  }
}
