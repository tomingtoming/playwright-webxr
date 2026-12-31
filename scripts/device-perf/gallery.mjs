import * as T from './three.module.min.js';

function texture(normal) {
  const edge = 512,
    data = new Uint8Array(edge * edge * 4);
  for (let y = 0; y < edge; y++)
    for (let x = 0; x < edge; x++) {
      const i = 4 * (x + y * edge);
      const v = 139 + (((x >> 5) ^ (y >> 5)) & 1) * 96;
      data[i] = normal ? 128 + Math.round(Math.sin((x * Math.PI) / 8) * 18) : v;
      data[i + 1] = normal ? 128 + Math.round(Math.sin((y * Math.PI) / 8) * 18) : v;
      data[i + 2] = normal ? 250 : v;
      data[i + 3] = 255;
    }
  const map = new T.DataTexture(data, edge, edge);
  if (!normal) map.colorSpace = T.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function gallery() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(70, 1, 0.05, 40);
  scene.background = new T.Color(0x142132);
  scene.add(new T.HemisphereLight(0xfff7ef, 0x6080a0, 1.5));
  const key = new T.DirectionalLight(0xffe5cf, 2.3);
  key.position.set(3, 5, 4);
  const accent = new T.PointLight(0xaaceff, 12, 8);
  accent.position.set(-2, 1, -1);
  scene.add(key, accent);
  const map = texture(false),
    normalMap = texture(true);
  const materials = [0x4dc6a8, 0x88bff0, 0xffb75b, 0xd67c70, 0x62ceef, 0xdd9efb, 0xa6c779, 0x72cbde].map(
    (color, i) =>
      new T.MeshStandardMaterial({
        map,
        normalMap,
        color,
        roughness: 0.28 + i * 0.07,
        metalness: 0.25,
        transparent: i === 7,
        opacity: i === 7 ? 0.64 : 1,
        depthWrite: i !== 7,
      }),
  );
  const room = new T.MeshLambertMaterial({ map, color: 0x475669 });
  const plane = new T.PlaneGeometry(14, 12);
  const wall = new T.Mesh(plane, room),
    floor = new T.Mesh(plane, room);
  wall.position.set(0, 0, -6);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -2.95, -3);
  scene.add(wall, floor);
  const geometry = new Map();
  for (const detail of [8, 16, 32]) {
    geometry.set(detail, [
      new T.SphereGeometry(1, detail * 2, detail + 1),
      new T.TorusGeometry(0.71, 0.29, detail, detail * 2),
    ]);
  }
  const meshes = [];
  return {
    scene,
    camera,
    configure(count, detail) {
      for (const mesh of meshes) scene.remove(mesh);
      meshes.length = 0;
      const cols = Math.ceil(Math.sqrt(count * 1.28));
      const rows = Math.ceil(count / cols);
      const scale = 0.44 * Math.min(6 / cols, 4.8 / rows);
      for (let i = 0; i < count; i++) {
        const mesh = new T.Mesh(geometry.get(detail)[(i >> 1) % 2], materials[i % 8]);
        mesh.scale.setScalar(scale);
        mesh.position.set(
          (((i % cols) + 0.5) / cols - 0.5) * 6,
          ((Math.floor(i / cols) + 0.5) / rows - 0.5) * 4.8,
          -4,
        );
        meshes.push(mesh);
        scene.add(mesh);
      }
    },
    update(t) {
      for (let i = 0; i < meshes.length; i++) {
        const m = meshes[i];
        m.position.z = -4 + 0.26 * Math.sin(t * 1.25 + i);
        m.rotation.set(0.35 * Math.sin(t + i), t * 0.6 + i, t * 0.22);
      }
      accent.position.x = Math.sin(t) * 2;
    },
    dispose() {
      for (const item of [map, normalMap, room, plane, ...materials, ...[...geometry.values()].flat()])
        item.dispose();
    },
  };
}
