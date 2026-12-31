// Shared by the Three.js headset probe and the calibration reader. Counts are
// both eyes combined, including the two room planes. Each mesh has 4d² faces.
export function galleryCounts(count, detail) {
  return { drawCalls: 2 * count + 4, triangles: 8 * count * detail ** 2 + 8 };
}

const levels = {
  8: [384, 448, 512, 576, 640, 704],
  16: [384, 448, 512, 576, 640, 704],
  32: [320, 384, 416, 448, 480, 512],
};

export function galleryPlan() {
  const steps = [];
  for (const [phase, order, indices] of [
    ['ascending', [16, 32, 8], [0, 1, 2, 3, 4, 5]],
    ['descending', [32, 8, 16], [5, 4, 3, 2, 1, 0]],
    ['mixed', [8, 16, 32], [2, 4, 0, 5, 1, 3]],
  ]) {
    for (const detail of order) {
      for (const i of indices) steps.push([levels[detail][i], detail, phase]);
      steps.push([8, 16, 'recovery', 72, 72]);
    }
  }
  return { name: 'repeat', samples: 360, warmup: 72, steps };
}

export function galleryStages() {
  const plan = galleryPlan();
  return [[8, 16, 'before', 144, 144], ...plan.steps, [8, 16, 'after', 144, 72]]
    .map(([count, detail, phase, samples = plan.samples, warmup = plan.warmup]) =>
      ({ count, detail, phase, samples, warmup, ...galleryCounts(count, detail) }));
}
