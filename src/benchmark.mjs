// Serialized into the page only for performance tests. Instrument contexts on
// creation so a renderer that caches a bound draw method still goes through it.
export function installBenchmark() {
  const contexts = new WeakSet();
  const extensions = new WeakSet();
  const requests = new WeakMap();
  let run = null;
  let current = null;

  // Three.js announces renderers through its devtools event target at
  // construction, before the application can cache renderer methods.
  const renderers = new WeakSet();
  const devtools = globalThis.__THREE_DEVTOOLS__ ??= new EventTarget();
  devtools.addEventListener?.('observe', ({ detail: renderer }) => {
    if (!renderer?.isWebGLRenderer || renderers.has(renderer) ||
        !renderer.renderBufferDirect || !renderer.shadowMap?.render) return;
    renderers.add(renderer);
    const gl = renderer.getContext();
    const direct = renderer.renderBufferDirect;
    const shadows = renderer.shadowMap.render;
    const clear = renderer.clear;
    renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      const frame = current;
      if (frame?.gl !== gl) return direct.apply(this, arguments);
      frame.three = true;
      const previous = frame.skinIndex;
      // undefined means no skinning. null means unindexed or a generated
      // wireframe index, for which we use the submitted count.
      frame.skinIndex = object.isSkinnedMesh ? (material.wireframe ? null : geometry.index) : undefined;
      try { return direct.apply(this, arguments); }
      finally { frame.skinIndex = previous; }
    };
    renderer.shadowMap.render = function () {
      const frame = current;
      if (frame?.gl !== gl) return shadows.apply(this, arguments);
      frame.three = true;
      const previous = frame.shadow;
      frame.shadow = true;
      try { return shadows.apply(this, arguments); }
      finally { frame.shadow = previous; }
    };
    // r183 clears once per updated map face, including empty faces and
    // each VSM blur target. Cached maps skip the clear and the draws.
    renderer.clear = function () {
      if (current?.gl === gl && current.shadow) {
        const target = renderer.getRenderTarget();
        if (target) current.counts.shadowMapPixels += target.width * target.height;
      }
      return clear.apply(this, arguments);
    };
  });

  // One vertex per distinct index in this subdraw. Cache counts for shared
  // geometry, invalidating them on the same version change as Three.js.
  function vertices(index, offset, n) {
    const array = index?.array;
    if (!array || offset === undefined) return n;
    let entry = run.indices.get(index);
    if (!entry || entry.version !== index.version || entry.array !== array) {
      entry = { version: index.version, array, ranges: new Map() };
      run.indices.set(index, entry);
    }
    const start = offset / array.BYTES_PER_ELEMENT;
    const key = start + ':' + n;
    if (!entry.ranges.has(key)) {
      entry.ranges.set(key, new Set(array.subarray(start, start + n)).size);
    }
    return entry.ranges.get(key);
  }

  function observeContext(gl) {
    if (contexts.has(gl)) return;
    contexts.add(gl);
    function count(mode, n, instances, offset) {
      const { counts, shadow, skinIndex } = current;
      let triangles = 0;
      if (mode === gl.TRIANGLES) triangles = Math.floor(n / 3) * instances;
      if (mode === gl.TRIANGLE_FAN || mode === gl.TRIANGLE_STRIP) {
        triangles = Math.max(0, n - 2) * instances;
      }
      counts.drawCalls++;
      counts.triangles += triangles;
      if (shadow) {
        counts.shadowDrawCalls++;
        counts.shadowTriangles += triangles;
      }
      if (skinIndex !== undefined) {
        counts.skinnedDrawCalls++;
        counts.skinnedVertices += vertices(skinIndex, offset, n) * instances;
      }
    }
    function wrap(target, method, record) {
      const original = target[method];
      if (!original) return;
      target[method] = function (...args) {
        const result = original.apply(this, args);
        if (current?.gl === gl) record(...args);
        return result;
      };
    }
    const arrays = (mode, first, n, instances = 1) => count(mode, n, instances);
    const elements = (mode, n, type, offset, instances = 1) => count(mode, n, instances, offset);
    wrap(gl, 'drawArrays', arrays);
    wrap(gl, 'drawElements', elements);
    wrap(gl, 'drawRangeElements', (mode, start, end, n, type, offset) => count(mode, n, 1, offset));
    wrap(gl, 'drawArraysInstanced', arrays);
    wrap(gl, 'drawElementsInstanced', elements);
    const getExtension = gl.getExtension;
    gl.getExtension = function (name) {
      const ext = getExtension.call(this, name);
      if (!ext || extensions.has(ext)) return ext;
      extensions.add(ext);
      wrap(ext, 'drawArraysInstancedANGLE', arrays);
      wrap(ext, 'drawElementsInstancedANGLE', elements);
      // Count logical subdraws, including each subdraw's instance multiplier.
      for (const method of ['multiDrawArraysWEBGL', 'multiDrawElementsWEBGL',
        'multiDrawArraysInstancedWEBGL', 'multiDrawElementsInstancedWEBGL']) {
        wrap(ext, method, (...args) => {
          const k = method.includes('Arrays') ? 3 : 1;
          const instanced = method.includes('Instanced');
          for (let i = 0; i < args.at(-1); i++) {
            count(args[0], args[k][args[k + 1] + i],
              instanced ? args.at(-3)[args.at(-2) + i] : 1,
              k === 1 ? args[4][args[5] + i] : undefined);
          }
        });
      }
      return ext;
    };
  }

  function observeSession(session) {
    const request = session.requestAnimationFrame.bind(session);
    requests.set(session, request);
    session.requestAnimationFrame = callback => request(function (time, frame) {
      if (run?.session !== session) return callback.call(this, time, frame);
      // All callbacks for one XRFrame contribute to the same counters.
      let sample = run.byFrame.get(frame);
      if (!sample) {
        sample = { gl: session.renderState.baseLayer?.context, cpuTime: 0, three: false,
          counts: { drawCalls: 0, triangles: 0, skinnedVertices: 0, skinnedDrawCalls: 0,
            shadowDrawCalls: 0, shadowTriangles: 0, shadowMapPixels: 0 } };
        run.byFrame.set(frame, sample);
      }
      const start = performance.now();
      current = sample;
      try {
        return callback.call(this, time, frame);
      } catch (error) {
        sample.error = String(error);
        throw error;
      } finally {
        current = null;
        sample.cpuTime += performance.now() - start;
      }
    });
  }

  function measure({ sessionId, frames, warmupFrames, timeout }) {
    const device = globalThis.__xrDevice;
    const session = device.activeSession;
    const record = session && globalThis.__pwWebXR.sessions.get(session);
    if (!record || record.ended || record.mode !== 'immersive-vr') throw new Error('benchmark: no active immersive-vr session');
    if (sessionId !== undefined && record.sessionId !== sessionId) throw new Error('benchmark: sessionId mismatch');
    if (run) throw new Error('benchmark: already measuring');
    if (!device.stereoEnabled) throw new Error('benchmark: Quest 3S requires stereo rendering');
    const request = requests.get(session);
    const samples = [];
    run = { session, byFrame: new WeakMap(), indices: new WeakMap() };
    return new Promise((resolve, reject) => {
      let id, done = false, previous, framebuffer, context, three = false;
      function finish(error) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        session.removeEventListener('end', onEnd);
        if (id !== undefined) session.cancelAnimationFrame(id);
        run = null;
        if (error) reject(new Error(`benchmark: ${record.sessionId}: ${error} (${samples.length}/${frames} frames)`));
        else resolve({ sessionId: record.sessionId, framebuffer, samples, three });
      }
      const onEnd = () => finish('session ended');
      const timer = setTimeout(() => finish(`timed out after ${timeout}ms`), timeout);
      session.addEventListener('end', onEnd);
      // Use the original request so our own observer is never an app sample.
      // IWER delivers one frame's callbacks synchronously. Inspect after the
      // batch, independent of the relative order of our callback and the app's.
      function tick(time, frame) {
        id = undefined;
        queueMicrotask(() => {
          if (done) return;
          try {
            if (record.ended || device.activeSession !== session) return finish('session changed');
            const sample = run.byFrame.get(frame);
            if (sample?.error) return finish(sample.error);
            if (warmupFrames > 0) warmupFrames--;
            else if (previous !== undefined) {
              if (!sample) return finish('no app XR callback observed');
              const { gl, cpuTime, counts } = sample;
              if (!contexts.has(gl) || gl.isContextLost()) return finish('no live WebGL base-layer context');
              for (const [name, value] of Object.entries(counts)) {
                if (!Number.isSafeInteger(value) || value < 0) return finish(`invalid ${name} count`);
              }
              const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
              framebuffer ??= { width, height };
              context ??= gl;
              if (context !== gl || width !== framebuffer.width || height !== framebuffer.height) {
                return finish('WebGL context or framebuffer size changed');
              }
              three ||= sample.three;
              samples.push({ cpuTime, ...counts, frameInterval: time - previous });
              if (samples.length === frames) return finish();
            }
            previous = time;
            id = request(tick);
          } catch (error) { finish(error.message); }
        });
      }
      try { id = request(tick); } catch (error) { finish(error.message); }
    });
  }
  return { observeContext, observeSession, measure };
}

export function runBenchmark(options) {
  if (!globalThis.__xrDevice) throw new Error('benchmark: IWER device missing');
  return globalThis.__pwWebXR.benchmark.measure(options);
}
