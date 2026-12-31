import { galleryPlan, galleryStages } from '../../src/three-profile.mjs';
import { LOADS, SAMPLES } from '../../src/performance.mjs';

export function syntheticReport() {
  const stages = [];
  for (const [kind, loads] of Object.entries(LOADS)) {
    for (const load of loads.slice(0, 3)) {
      stages.push({ kind, load,
        intervalMs: Array(SAMPLES).fill(load === loads[2] ? 1000 / 36 : 1000 / 72),
        cpuTimeMs: Array(SAMPLES).fill(1.2),
      });
    }
  }
  return { version: 1, source: 'headset', device: 'quest3s', targetHz: 72,
    measuredAt: '2026-01-01T00:00:00Z', userAgent: 'Synthetic OculusBrowser/1',
    framebuffer: { width: 960, height: 540 }, stages };
}

export function syntheticGallery() {
  const framebuffer = { width: 320, height: 160 };
  const stages = galleryStages().map(step => ({
    ...step, ...framebuffer, rate: 72,
    intervalMs: Array(step.samples).fill(1000 / 72),
    callbackMs: Array(step.samples).fill(1000 / 72),
    cpuTimeMs: Array(step.samples).fill(1.2),
  }));
  return { ...syntheticReport(), type: 'quest3s-three-gallery', three: '183', antialias: false,
    startupError: 0, firstPixel: [54, 63, 77, 255], foveation: 0, plan: galleryPlan(), framebuffer, stages };
}

// Runs on the page served by the Three.js calibration probe.
export async function startEffectsScene() {
  const T = await import('./three.module.min.js');
  const scene = new T.Scene(), camera = new T.PerspectiveCamera();
  const renderer = new T.WebGLRenderer();
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('viewer');
  const light = new T.DirectionalLight();
  light.castShadow = true;
  light.shadow.mapSize.set(64, 64);
  const geometry = new T.PlaneGeometry();
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(new Uint16Array(16), 4));
  geometry.setAttribute('skinWeight', new T.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const mesh = new T.SkinnedMesh(geometry, new T.MeshStandardMaterial());
  const bone = new T.Bone();
  mesh.add(bone);
  mesh.bind(new T.Skeleton([bone]));
  mesh.position.z = -2;
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  scene.add(light, mesh);
  window.effects = { T, renderer, mesh, light, scene };
  await renderer.xr.setSession(await navigator.xr.requestSession('immersive-vr'));
  renderer.xr.setAnimationLoop(() => {
    if (window.effects.animateIndex) {
      const index = mesh.geometry.index;
      index.setX(5, index.getX(5) === 3 ? 0 : 3);
      index.needsUpdate = true;
    }
    renderer.render(scene, camera);
  });
}
