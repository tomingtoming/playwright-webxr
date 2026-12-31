import { LOADS, SAMPLES, WARMUP, TARGET_HZ, sustained } from './performance.mjs';

export const instructions = 'A blue grid changes density. VR exits automatically after about 20 seconds.';

// Draw a grid of small, static triangles. Keep the covered area bounded as
// vertex count grows. The submission test uses one uniform update per draw.
function makeScene(gl) {
  const program = gl.createProgram();
  function attach(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  attach(gl.VERTEX_SHADER, `#version 300 es
    uniform int edge;
    uniform int first;
    void main() {
      int cell = first + gl_VertexID / 3;
      int corner = gl_VertexID % 3;
      vec2 p = vec2(cell % edge, cell / edge);
      p += corner == 0 ? vec2(.1,.1) : corner == 1 ? vec2(.9,.1) : vec2(.1,.9);
      gl_Position = vec4(2.0 * p / float(edge) - 1.0, 0., 1.);
    }`);
  attach(gl.FRAGMENT_SHADER, `#version 300 es
    precision mediump float;
    out vec4 color;
    void main() { color = vec4(.09,.24,.30,1.); }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const edge = gl.getUniformLocation(program, 'edge');
  const first = gl.getUniformLocation(program, 'first');
  gl.clearColor(.04, .14, .20, 1);
  return {
    draw(layer, pose, kind, load) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const calls = kind === 'drawCalls' ? load / 2 : 1;
      const triangles = kind === 'triangles' ? load / 2 : 1;
      gl.uniform1i(edge, Math.ceil(Math.sqrt(calls * triangles)));
      if (!pose || pose.views.length !== 2) throw new Error('Lost stereo tracking');
      for (const view of pose.views) {
        const vp = layer.getViewport(view);
        if (!vp?.width || !vp.height) throw new Error('Missing eye viewport');
        gl.viewport(vp.x, vp.y, vp.width, vp.height);
        for (let i = 0; i < calls; i++) {
          gl.uniform1i(first, i);
          gl.drawArrays(gl.TRIANGLES, 0, triangles * 3);
        }
      }
    },
    dispose() { gl.useProgram(null); gl.deleteProgram(program); },
  };
}

export async function probe(replay) {
  const emulated = !!(globalThis.IWER || globalThis.__xrDevice);
  if (replay && !emulated) throw new Error('Replay requires IWER');
  const session = await navigator.xr.requestSession('immersive-vr');
  let scene, ended = false;
  session.addEventListener('end', () => { ended = true; }, { once: true });
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { xrCompatible: true, antialias: false });
    if (!gl) throw new Error('WebGL 2 unavailable');
    const layer = new XRWebGLLayer(session, gl, { antialias: false });
    session.updateRenderState({ baseLayer: layer });
    const space = await session.requestReferenceSpace('viewer');
    scene = makeScene(gl);
    const stages = [];
    let rateRequested = false, startupError = null;
    if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL setup failed');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null;
    // One extra callback closes the last sample. Charge the interval after
    // each draw to its own load, never to the next stage.
    async function run(kind, load) {
      const stage = { kind, load, intervalMs: [], cpuTimeMs: [] };
      const warmup = kind === 'baseline' ? TARGET_HZ : WARMUP;
      await new Promise((resolve, reject) => {
        let id, previous, count = 0, finished = false;
        const finish = error => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          session.removeEventListener('end', onEnd);
          if (id !== undefined) session.cancelAnimationFrame(id);
          if (error) reject(error);
          else resolve();
        };
        const onEnd = () => finish(new Error('Session ended before calibration finished'));
        const timer = setTimeout(() => finish(new Error(`Timed out measuring ${kind} at ${load}${replay ? '. Check the host GPU backend' : ''}`)), replay ? 60_000 : 15_000);
        session.addEventListener('end', onEnd);
        function tick(time, frame) {
          id = undefined;
          try {
            if ((count >= warmup && session.visibilityState !== 'visible') || gl.isContextLost()) throw new Error('VR session interrupted');
            if (startupError === null) {
              // Quest Browser 158 on a 3S can set INVALID_OPERATION between
              // clean setup and the very first XR callback, before our draws.
              // Check a known clear pixel before accepting that one exception.
              startupError = gl.getError();
              if (startupError !== gl.NO_ERROR) {
                if (startupError !== gl.INVALID_OPERATION) throw new Error('WebGL error before first draw');
                scene.draw(layer, frame.getViewerPose(space), 'baseline', 0);
                const pixel = new Uint8Array(4);
                gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
                if (gl.getError() !== gl.NO_ERROR ||
                    [10, 36, 51, 255].some((v, i) => Math.abs(pixel[i] - v) > 2)) {
                  throw new Error('First XR framebuffer failed the clear pixel check');
                }
              }
            }
            // Quest Browser can initially report 0 Hz. Submit real frames
            // before requesting a rate, and keep submitting during the change.
            // The existing stage timeout also bounds rate negotiation.
            if (kind === 'baseline' && count === 0 && session.frameRate !== TARGET_HZ) {
              scene.draw(layer, frame.getViewerPose(space), kind, load);
              if (!rateRequested && session.frameRate > 0) {
                rateRequested = true;
                session.updateTargetFrameRate(TARGET_HZ).catch(finish);
              }
              id = session.requestAnimationFrame(tick);
              return;
            }
            if (previous !== undefined) stage.intervalMs.push(time - previous);
            if (stage.intervalMs.length === SAMPLES) {
              const error = gl.getError();
              if (error !== gl.NO_ERROR) throw new Error(`WebGL error 0x${error.toString(16)} at ${kind} ${load}`);
              return finish();
            }
            const start = performance.now();
            scene.draw(layer, frame.getViewerPose(space), kind, load);
            if (count++ >= warmup) {
              if (session.frameRate !== TARGET_HZ) throw new Error('Could not maintain a 72 Hz session setting');
              previous = time;
              stage.cpuTimeMs.push(performance.now() - start);
            }
            id = session.requestAnimationFrame(tick);
          } catch (error) { finish(error); }
        }
        id = session.requestAnimationFrame(tick);
      });
      stages.push(stage);
      return sustained(stage);
    }
    if (replay) {
      // Always replay the same steps, even on a host capped at 60 Hz.
      for (const { kind, load } of replay) await run(kind, load);
    } else if (emulated) {
      // Verify delivery with a small stereo workload. These samples cannot
      // calibrate a headset, so avoid running the full sweep in software.
      await run('baseline', 0);
      await run('drawCalls', 40);
      await run('triangles', 40);
    } else {
      for (const [kind, loads] of Object.entries(LOADS)) {
        for (const load of loads) {
          if (!await run(kind, load)) {
            if (kind === 'baseline' || load === loads[0]) throw new Error(`${kind} could not sustain 72 Hz. Close other apps and retry.`);
            break;
          }
        }
      }
    }
    return {
      version: 1, device: 'quest3s', targetHz: TARGET_HZ, source: emulated ? 'emulator' : 'headset',
      measuredAt: new Date().toISOString(), userAgent: navigator.userAgent, renderer,
      antialias: layer.antialias, startupError, framebuffer: { width: layer.framebufferWidth, height: layer.framebufferHeight }, stages,
    };
  } finally {
    scene?.dispose();
    if (!ended) await session.end();
  }
}
