# playwright-webxr

Playwright fixture for testing **WebXR apps in CI** — no headset required. Wraps Meta's [IWER](https://github.com/meta-quest/immersive-web-emulation-runtime) (Immersive Web Emulation Runtime) into a `@playwright/test` fixture: enter `immersive-vr` sessions in headless Chromium, drive headset/controller poses from test code, and capture frames for visual assertion.

First real-world catch on day one: a billboard shader that follows head-roll — the class of bug that normally requires putting on a Quest to notice. Since then it has been driven by feedback from projects with about 100 scripts each.

**Use it when** you see any of these:

- `navigator.xr.isSessionSupported('immersive-vr')` resolves `false`, or `requestSession()` rejects with `NotSupportedError`, in headless Chromium or CI.
- The app's "Enter VR" button never appears or does nothing under Playwright.
- You need to move the headset or controllers, press trigger/squeeze/A/B, tilt a thumbstick, grab and drag, or simulate a controller disconnect from a test.
- A press sent with `updateButtonValue()` sometimes never reaches the app on a loaded machine.

For coding agents, [`llms.txt`](llms.txt) (also in the npm package) summarises the API and the mistakes earlier users made.

## Where it fits

This package is for **repeatable tests**: a Playwright fixture that enters VR
headlessly, drives input frame by frame and asserts, in CI or locally. To let a
coding agent poke at a live page interactively through the Immersive Web Emulator
browser extension, Meta's own [`@iwer/extension-bridge`](https://www.npmjs.com/package/@iwer/extension-bridge)
(an MCP server) is the tool. The two combine well: explore with the bridge, then
pin what you found in a test here.

## Why

Every project that tests WebXR in CI today hand-rolls the same glue (Babylon.js, VTK, elizaOS all built private variants). This package aims to be the turnkey version: install, import, write a test.

## Install

```sh
npm i -D playwright-webxr @playwright/test
```

## Usage

```js
// tests/my-world.spec.mjs
import { test, expect } from 'playwright-webxr';

test('my world in emulated VR', async ({ page, xr }, testInfo) => {
  await page.goto('https://example.com/my-webxr-app/');
  await xr.enterVR();                                   // clicks the app's own VR button
  await xr.setHeadPose({ euler: [0, 0, 25 * Math.PI / 180] });  // roll the head 25°
  await xr.setAxes('left', 0, -1);                      // push left thumbstick
  await xr.pressButton('right', 'trigger');
  await xr.screenshot(testInfo.outputPath('rolled.png'));                 // robust WebGL canvas capture
});
```

Choose a rendering configuration for your environment. A local Chrome run can
use the machine's GPU without forcing a software backend:

```js
// playwright.config.mjs — local Chrome
import { defineConfig } from '@playwright/test';

export default defineConfig({
  use: {
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 960 },
  },
});
```

For a CI runner without a GPU, explicitly select SwiftShader:

```js
// playwright.config.mjs — software rendering
import { defineConfig } from '@playwright/test';

export default defineConfig({
  use: {
    headless: true,
    viewport: { width: 1280, height: 960 },
    launchOptions: {
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
  },
});
```

The actual backend depends on the OS, browser and driver. Check
`(await xr.diagnostics({ canvas: '#world' })).gpu` instead of inferring it from
launch flags. Software rendering is allowed; its performance and supported
extensions may differ from a hardware GPU.

## API

- `xr.enterVR({ button?, force?, timeout? })` — wait for a visible app entry button, click it and confirm a **new, live immersive-vr session**. `button` is a Playwright selector; defaults cover three.js `#VRButton` and common ENTER VR text. One timeout covers discovery, clicking and session entry (default 10,000 ms). Normal [Playwright actionability checks](https://playwright.dev/docs/actionability) apply; `force: true` is opt-in. Errors distinguish absent/hidden buttons, click failures, rejected requests and sessions that immediately ended.
- `xr.waitForSession(timeout?)` — wait for any currently live session (default 10,000 ms).
- `xr.endSession({ sessionId?, timeout? })` — call the current session's `end()` and wait for both its promise and its `end` event (default 10,000 ms). Returns `{ sessionId }`. A missing/ended session or mismatched ID is an error; a stale ID never ends a newer session.
- `xr.waitForFrames(count, { sessionId?, timeout? })` — wait for `count` new XR animation frames on the current session (default timeout 10,000 ms). Returns `{ sessionId, frames }`. `count` must be a non-negative safe integer; zero checks the session and returns immediately. See the frame-wait example below.
- `xr.sessionMode()` — current session's requested mode, or `null` before entry/after end. The fixture associates `requestSession(mode)` with its returned session; it does not rely on a nonstandard `XRSession.mode` property.
- `xr.sessionLog()` / `xr.sessionCursor()` / `xr.waitForSessionEvent(event, options?)` — lifecycle history and scoped waits; see below.
- `xr.setHeadPose({ position, euler, quaternion })` — headset position in meters and XYZ Euler angles in radians, or a quaternion.
- `xr.headPose()` — current headset `{ position, quaternion }` in tracking space.
- `xr.setControllerPose(hand, { position, quaternion })` — place the controller's **target ray**.
- `xr.setGripPose(hand, { position, quaternion? })` / `xr.controllerPose(hand)` — place or read the **grip** (the point a hand holds); see below.
- `xr.pressButton(hand, id, { holdMs?, frames? })` — press and release. The press lasts at least `holdMs` (default 120 ms) **and** `frames` XR frames (default 2); the release is confirmed in a further frame.
- `xr.hold(hand, id, { value?, frames? })` / `xr.release(hand, id)` — keep a button down across other calls (grab, move, let go).
- `xr.drag(hand, { from, to, ms?, steps?, button?, quaternion?, toQuaternion?, space?, release?, settleFrames? })` — hover, grab (`squeeze` by default), move along a straight path, hold the end pose and release in one call.
- `xr.setAxes(hand, x, y)` — set the thumbstick immediately; it stays until changed.
- `xr.holdAxes(hand, x, y, { ms?, frames?, release? })` / `xr.flick(hand, 'left' | 'right' | 'up' | 'down', { magnitude?, frames? })` — tilt, then centre (`release: false` leaves it tilted, frame-synchronised).
- `xr.sequence(steps, { sessionId?, timeout? })` — a timed input script across both hands; see below.
- `xr.disconnect(hand)` / `xr.reconnect(hand)` — controller sleep or tracking loss; resolves after the session's input sources changed.
- `xr.haptics(hand?, { after? })` / `xr.hapticsCursor()` — haptic pulses the app requested: `[{ sequence, hand, actuator, value, duration, t }]`.
- `xr.projectPoint(point, { eye?, space?, size?, device? })` — where a point lands in the view, in degrees, and in a headset's field of view; see below.
- `xr.benchmark({ frames?, warmupFrames?, timeout?, sessionId?, budget? })` — sample a stereo XR scene and enforce [Quest 3S performance budgets](#quest-3s-performance-budgets).
- `xr.diagnostics({ canvas?, timeout? })` — runtime, current session, render state, input sources, selected canvas and GPU; see below.
- `xr.screenshot(path, { canvas?, timeout?, metadata?, device? })` — PNG canvas capture; see below.
- `xr.attachCapture(testInfo, name, { canvas?, timeout?, device? })` — PNG and JSON sidecar, both attached to the report; see below.
- `xr.runtimeInstalled()` — whether the emulated device is installed.
- `xr.settle(ms = 500)` — wait that many milliseconds. It does **not** count frames or guarantee rendering, physics or asset readiness; assert the app state separately.

Fixture options (set with `test.use()` or Playwright config `use`):

| Option | Default | Meaning |
| --- | --- | --- |
| `xrDeviceName` | `'metaQuest3'` | IWER device profile |
| `xrStereoEnabled` | `false` | Mono or side-by-side stereo. Defaults to true for performance tests. |
| `xrPerformanceProfile` | `null` | `'quest3s'` for built-in Three.js limits or a parsed Quest 3S calibration |
| `xrIpd` | `null` | Eye separation in meters; `null` selects 0 for mono and 0.064 for stereo. Explicit non-negative values, including 0, are preserved. |

### Entry, exit and re-entry

Events contain `event`, `detail`, `t` (milliseconds since document initialization),
`sequence`, `requestId`, `sessionId` and `mode`. `sequence` increases with every
event; `sessionId` is assigned only on grant. Requests and rejections have
`sessionId: null` and can be correlated with grants by `requestId`.

```js
await xr.enterVR();
const [granted] = await xr.waitForSessionEvent('granted');
const beforeExit = await xr.sessionCursor();
await page.getByRole('button', { name: 'Exit VR' }).click(); // your app's exit control
await xr.waitForSessionEvent('end', {
  after: beforeExit,
  sessionId: granted.sessionId,
  timeout: 5_000,
});
expect(await xr.sessionMode()).toBeNull();

const beforeReentry = await xr.sessionCursor();
await xr.enterVR();
const [next] = await xr.waitForSessionEvent('granted', { after: beforeReentry });
expect(next.sessionId).not.toBe(granted.sessionId);
```

`after` is exclusive. Without it, waits search all history in the current
document, preserving the original behavior for short-lived sessions.
`waitForSessionEvent('end', 5000)` still accepts a numeric timeout and returns
an array of matching events. Supported events are `request`, `granted`,
`rejected`, `end-called` and `end`. The `end-called` stack and optional
`window.__xrEndProbe` remain available. IDs/cursors reset on navigation and
must not be reused across documents. To examine a session that immediately
ends, click the app button yourself and wait on its events; `enterVR()`
intentionally reports that it is no longer live.

To end a session directly when the app has no exit control, use the fixture API:

```js
await xr.enterVR();
const { sessionId } = await xr.waitForFrames(2);
await xr.endSession({ sessionId, timeout: 5_000 });
expect(await xr.sessionMode()).toBeNull();
```

Both operations bind to the active session **once, at the start of the page
evaluation**. With `sessionId`, a mismatch fails before any exit or frame request.
Without it, they select whichever session is active at that moment. They do not
wait for a future session. Repeating `endSession()` after the session has ended
is an error. Its timeout stops waiting; it cannot undo an already requested exit.
Asynchronous app cleanup must be asserted separately. To test the app's exit UI
itself, keep the click-and-event approach above.

### Waiting for XR frames after a pose change

```js
const { sessionId } = await xr.waitForFrames(0); // capture the active session ID
await xr.setHeadPose({ euler: [0, 0, Math.PI / 8] });
await xr.waitForFrames(2, { sessionId, timeout: 5_000 });
// Assert your app's loaded assets, hover state or simulation readiness here.
await xr.screenshot('head-rolled.png');
```

This schedules successive `XRSession.requestAnimationFrame` callbacks. It counts
only frames after the wait begins, on that same session; DOM animation frames
and frames from a later session do not count. If the session ends or navigation
replaces the document, the wait rejects. Stalled XR rendering (for example, a
session without a configured layer) times out with the observed/requested count.
Pending callbacks and listeners are removed on completion, timeout or exit.

Frame progress does **not** guarantee that the app has rendered, loaded assets,
finished physics, or presented pixels on a headset. Keep application-specific
assertions. `settle(ms)` remains available for tests that intentionally need
elapsed time.

### Aiming a controller at a tracking-space point

The dependency-free [aiming sample](examples/aim-controller.mjs) is included in
the package and can also be copied into your tests:

```js
import { aimQuaternion } from 'playwright-webxr/examples/aim-controller';

const position = [0.3, 1.3, -0.4]; // ray origin, in tracking-space meters
const target = [0, 1.4, -2];       // target in the SAME tracking coordinates
await xr.setControllerPose('right', {
  position,
  quaternion: aimQuaternion(position, target),
});
await xr.waitForFrames(2);
// Assert your app's hover/hit-test result before pressing, if applicable.
await xr.pressButton('right', 'trigger');
```

WebXR's [target ray](https://immersive-web.github.io/webxr/#dom-xrinputsource-targetrayspace)
points along local **-Z**. IWER controller poses position/orient that target ray;
the controller's grip can have a profile-specific offset. The sample returns an
`[x, y, z, w]` quaternion with the shortest rotation from -Z, including the
opposite (+Z) direction. It does not preserve wrist roll. Coincident points and
non-finite coordinates are errors.

For a scene-world target, first apply the inverse of your app's complete
tracking-to-world transform, including the camera rig and any reference-space
offset. For example, in Three.js, if `trackingToWorld` is that `Matrix4`:

```js
const targetTracking = targetWorld.clone()
  .applyMatrix4(trackingToWorld.clone().invert()).toArray();
const quaternion = aimQuaternion(position, targetTracking);
```

Do not pass a world-space or viewer-relative point directly. In IWER, `local`
space is based on the headset transform when the reference space is requested;
it need not equal the tracking coordinates used by `setControllerPose()`.

### Controller input on slow pages

IWER applies a button value at the start of the **next XR frame**, and only the
last value written before that frame counts. A press and release written
between two frames — easily the case on a loaded machine, where one frame can
take longer than a fixed hold — reach the app as no press at all.

All controller input helpers therefore run as one page evaluation driven by XR
animation frames: values are written, then the helper waits until IWER has
applied them in the requested number of frames. Neither a slow page nor a slow
test process can drop or merge steps. An active session is required; unknown
hands, button IDs and axes are errors (IWER itself only logs a warning).

```js
// Press: at least 2 XR frames down, then released in a later frame.
await xr.pressButton('right', 'trigger');

// Grab, move, let go — the app sees intermediate poses, never a teleport.
await xr.drag('right', { from: [0.2, 1.3, -0.4], to: [0.4, 1.3, -0.4], ms: 300 });

// Or step by step when something else must happen while held.
await xr.hold('left', 'squeeze');
await xr.setControllerPose('left', { position: [-0.1, 1.4, -0.5] });
await xr.waitForFrames(2);
await xr.release('left', 'squeeze');

// "One tilt, one action" and repeat-rate behaviour.
await xr.flick('right', 'right');                 // x = 1 for 2 frames, then centre
await xr.holdAxes('right', 0, -1, { ms: 600 });   // up for at least 600 ms
```

`drag()` sets the start pose and waits a frame (hover), presses, interpolates
over at least `ms` **and** at least `steps` frames (default 5), holds the end
pose for `settleFrames` frames (default 2, so apps that follow the hand a frame
late still arrive) and releases (`release: false` keeps the button down). With
`quaternion`/`toQuaternion` it also rotates. Durations are minimums: on a
slow page the same path takes more wall time, not fewer frames.

For input that spans both hands or needs timing between steps, write the
script once; it runs in the same frame-driven evaluation:

```js
// Record what the app sees for 30 XR frames while the script runs. A recorder
// that throws inside a frame callback must reject; otherwise the promise never
// settles and the test waits silently until its timeout.
const recording = page.evaluate(count => new Promise((resolve, reject) => {
  const session = window.mySession;            // however your app exposes it
  const frames = [];
  const timer = setTimeout(() => reject(new Error(`recorder: ${frames.length}/${count} frames`)), 10_000);
  const tick = (_time, frame) => {
    try {
      frames.push(window.myApp.snapshot(frame)); // your app state
      if (frames.length === count) { clearTimeout(timer); resolve(frames); }
      else session.requestAnimationFrame(tick);
    } catch (error) {
      clearTimeout(timer);
      reject(error);                            // surface it instead of hanging
    }
  };
  session.requestAnimationFrame(tick);
}), 30);

// Let go with the left hand, then tilt the right stick about 50 ms later.
await xr.sequence([
  { button: ['left', 'squeeze', 0] }, { frames: 1 },
  { wait: 50 },
  { axes: ['right', 0, -1] }, { frames: 2 },
  { axes: ['right', 0, 0] }, { frames: 1 },
]);
const frames = await recording;
```

IWER catches exceptions from XR frame callbacks and only logs them to the
console. A recorder without the `try`/`catch` therefore either stops
requesting frames or keeps throwing in every frame; in both cases its promise
never settles. Neither the fixture nor `sequence()` can see that.
Keep the recorder's own timeout shorter than the test's.

Steps are `{ button: [hand, id, value] }`, `{ axes: [hand, x, y], id? }`
(`id` defaults to `'thumbstick'`), `{ pose: hand, position?, quaternion? }`,
`{ connected: [hand, boolean] }`, `{ frames: n, ms? }` and `{ wait: ms }`.
Value steps are written immediately and take effect at the start of the next
XR frame, so follow a value the app must see with a `frames` or `wait` step.
Waits are checked once per XR frame: timing resolution is one frame, which is
also the finest resolution at which the app can observe input.

Read back app state in **one** `page.evaluate()` per snapshot. Several
evaluations in a row can straddle XR frames and mix values from different
frames.

### Grip and target ray

`setControllerPose()` places the **target ray** (WebXR `targetRaySpace`). The
grip (`gripSpace`) is a child of it, offset by the device profile. For IWER's
Meta Quest profiles the grip sits about 5 cm from the target ray origin
(about (±0.4, −1.6, +5.0) cm in the ray's own axes) and is pitched about 45°
with about 7° of yaw, so it **rotates with the hand**: the grip's −X is not
the world's −X once the hand turns. Apps that grab or sculpt at the grip
otherwise need a per-test calibration.

```js
// Put the grip itself on a vertex; the current hand orientation is kept.
await xr.setGripPose('right', { position: [0.1, 1.2, -0.3] });
// Or give the grip an orientation as well.
await xr.setGripPose('right', { position: [0.1, 1.2, -0.3], quaternion: [0, 0, 0, 1] });
// Drag in grip coordinates.
await xr.drag('right', { from: [0.1, 1.2, -0.3], to: [0.1, 1.4, -0.3], space: 'grip' });
// With space: 'grip', quaternion/toQuaternion are GRIP orientations.
await xr.drag('right', { from, to, space: 'grip', quaternion: gripQuaternion });
const { targetRay, grip, connected } = await xr.controllerPose('right');
```

All positions are in IWER tracking coordinates, the same as `setControllerPose()`.
Orientation follows the same rule as positions: with `space: 'grip'` (and in
`setGripPose()`), a quaternion is the grip's orientation. When it is omitted,
the **target ray's** current orientation is kept, so the grip keeps its
profile tilt relative to it.

### Disconnects and haptics

```js
await xr.disconnect('right');   // session.inputSources no longer has it
// assert that the app did not commit a half-finished edit, etc.
await xr.reconnect('right');

await xr.pressButton('right', 'trigger');   // an app that pulses on press
expect(await xr.haptics('right')).toHaveLength(1);
```

`haptics()` records `pulse()` calls on every actuator, including those reached
through `gamepad.vibrationActuator`. It records requests; nothing vibrates.
To look only at pulses caused by one action, save a cursor first:

```js
const before = await xr.hapticsCursor();
await xr.pressButton('right', 'trigger');
await expect.poll(async () => (await xr.haptics('right', { after: before })).length).toBe(2);
```

Apps often schedule a second pulse with a timer; poll instead of reading once.

### Will people be able to read it?

A label can look fine in an emulator screenshot and still be hard to see on a
headset. Three things differ:

- **The emulator's frustum is not a headset's.** IWER uses a 90° vertical field
  of view and takes the horizontal one from the canvas aspect ratio, so a 16:9
  canvas shows about 121° across. A Quest 3 eye was measured at 94° × 99°.
  `inView` only means "inside the emulator's frustum".
- **Pixels are not comparable, and spec sheets do not describe WebXR.** 960 × 540
  gives about 4.7 px per degree at the centre. Quest 3 is specified at 25, but
  Meta Quest Browser's default framebuffer renders about 12.8 there.
- **Each eye sees a different angle**, and the frustums are asymmetric.

So check head-locked UI in degrees, against a device:

```js
// A head-locked 3 cm icon, low and to the left. space: 'viewer' = relative to the head.
const icon = await xr.projectPoint([-0.3, -0.22, -0.5], {
  space: 'viewer', size: 0.03, device: 'quest3s',
});
icon.angles;                // { horizontal: -30.96, vertical: -23.75 }
icon.degreesFromCenter;     // 36.65
icon.angularSize;           // 2.76
icon.inView;                // true, in the emulator only
icon.device.right;          // { horizontal: -33.5, vertical: -23.75, inView: true, margin: 11.5 }
icon.device.inBothEyes;     // true
icon.device.apparentPixels; // 37, at the default framebuffer scale
expect(Math.abs(icon.angles.horizontal)).toBeLessThan(20); // your own limit: fails here
```

`margin` is the distance in degrees to the nearest edge of that eye's **render
frustum** (negative outside), not to the edge of what a person can see. Being
inside it does not make something visible, let alone comfortable to read: the
package reports geometry and sets **no comfort threshold**. Choose your own
limit and pin it in a test, ideally after checking on a headset once. Lens
sharpness away from the centre is not modelled.

`XR_DEVICE_SPECS` holds frustums measured with `scripts/device-fov` on one unit
of each headset (2026-11-05, Meta Quest Browser 154). Values are degrees from
the left eye's point of view; the right eye mirrors them.

| Device | Lens setting | Outer | Inner | Up | Down | Rendered px/° at centre |
| --- | --- | --- | --- | --- | --- | --- |
| `quest3` | 58 and 69 mm gave the same result | 54 | 40 | 44 | 55 | 12.83 |
| `quest3s58` | 58 mm stop | 52 | 42 | 48 | 50 | 13.34 |
| `quest3s` | 63 mm stop | 49 | 45 | 48 | 50 | 13.34 |
| `quest3s68` | 68 mm stop | 43 | 45 | 48 | 50 | 13.34 |

These are the frustums the browser gives the app, **not the area a person sees**.
On a Quest 3, one person checked the same frustum with a chart of red edge lines
and degree marks. The outermost **readable** marks were well inside it:

| Quest 3, on the axes through each eye's centre | Up | Down | Outer | Inner |
| --- | --- | --- | --- | --- |
| Render frustum | 44 | 55 | 54 | 40 |
| Outermost readable mark, left eye | 30 | 40 | 45 | 35 |
| Outermost readable mark, right eye | 30 | 50 | 40 | 35 |

That is one person, one fit and 5° marks. Something was still visible a little
beyond the marks vertically, and the outer side bulged slightly below the axis,
so the visible area is not a rectangle and diagonals were not measured. Do not
use these numbers as limits for everyone; treat them as evidence that an item a
few degrees inside the frustum may be unreadable. Quest 3S was not checked this
way.

The specs may change with browser or OS updates. On Quest 3S, the projection
matrix differed slightly between the first and last of 120 sampled frames (by
about 0.1, for an unknown reason); the table uses the last frame, whose angles
were whole degrees. Quest 3 showed no difference.

To measure another device, run `node scripts/device-fov/server.mjs results.jsonl`,
expose it over HTTPS and open the printed path on the headset; add `edges` to the
path for the chart. Pass your own spec (`pixelsPerDegree` should match your
framebuffer scale):

```js
const device = { fov: { outer: 50, inner: 40, up: 42, down: 50 }, pixelsPerDegree: 13, ipd: 0.063 };
await xr.projectPoint(point, { space: 'viewer', size: 0.03, device });
```

Without `space: 'viewer'`, the point is in tracking coordinates. Projection uses
one XR frame's viewer pose and projection matrix. `pixel` is in canvas pixels
with a top-left origin and is `null` without a base-layer viewport (for example,
with projection layers). `eye` defaults to the first eye with a non-empty
viewport. `size` assumes the object faces the viewer.

### Mono and stereo capture dimensions

The fixture does not resize the app's canvas. Keep the intended **per-eye**
aspect ratio by setting the total viewport/canvas size appropriately. For an
app that sizes its canvas to the Playwright viewport at device scale factor 1:

| Configuration | Total canvas | Left viewport | Right viewport | IPD |
| --- | --- | --- | --- | --- |
| Mono (default) | 1280 × 960 | 1280 × 960 | 0 × 960 | 0 m |
| Stereo | 2560 × 960 | 1280 × 960 | 1280 × 960 | 0.064 m |

IWER 2.3.0 through 2.9.2 returns **two views even in mono**, with a zero-width right
viewport. `views.length` is not the number of rendered eyes. Turning on stereo
while keeping a 1280 × 960 total canvas gives each eye 640 × 960.

```js
import { test, expect } from 'playwright-webxr';

test.use({
  xrStereoEnabled: true, // false for mono; use width: 1280 below
  xrIpd: 0.064,          // 0 for mono; omit to use the mode-dependent default
  viewport: { width: 2560, height: 960 },
  deviceScaleFactor: 1,
});

test('inspect stereo dimensions', async ({ page, xr }) => {
  await page.goto('https://example.com/my-webxr-app/');
  await xr.enterVR();
  const d = await xr.diagnostics({ canvas: '#world' });
  console.log({ canvas: d.rendering.canvas, views: d.rendering.views, ipd: d.runtime.ipd });
  for (const view of d.rendering.views ?? []) {
    if (view.viewport?.width > 0) {
      expect(view.viewport.width / view.viewport.height).toBeCloseTo(4 / 3);
    }
  }
});
```

### Quest 3S performance budgets

Opt in **before navigation**. `xrPerformanceProfile: 'quest3s'` enables
a 72 Hz reference budget of **719 draws and 734,008 triangles per frame**
across both eyes. For Three.js WebGLRenderer it also checks
[skinning and shadow work](#skinning-and-shadow-budgets) and reports
[remaining capacity](#remaining-capacity-for-threejs).
`benchmark()` checks the maximum of each available count automatically.
A violation throws with all exceeded limits and the
summary in `error.result`. Ordinary tests do not install the instrumentation.

```js
import { test } from 'playwright-webxr';

test.use({ xrPerformanceProfile: 'quest3s' });

test('busy view stays within our budget', async ({ page, xr }) => {
  await page.goto('http://localhost:5173/');
  await xr.enterVR();
  // Wait for the assets and move to a reproducible, expensive view here.
  const result = await xr.benchmark({
    warmupFrames: 30, frames: 120,
  });
  console.log(result.drawCalls.max, result.triangles.max, result.cpuTime.p95);
  if (result.skinnedVertices) {
    console.log(result.skinnedVertices.max, result.shadowDrawCalls.max,
      result.shadowTriangles.max, result.shadowMapPixels.max);
  }
});
```

The profile uses IWER's `metaQuest3` in stereo, defaults to 63 mm IPD and
sets the initial nominal rate to 72 Hz. The preset checks counts at any
viewport. Use `viewport: { width: 3360, height: 1760 }, deviceScaleFactor: 1`
to match the reference. Pin the GPU backend and scene for comparisons.
`xr.diagnostics()` reports the actual backend. Override individual limits
with `xr.benchmark({ budget: { drawCalls: 150 } })`. This keeps the triangle
limit. Use `quest3sBudget('quest3s', { headroom: 0.4 })` for a wider margin.

#### How the reference budget was measured

One USB-connected Quest 3S ran Three.js 0.183.2 in Quest Browser 158
at 72 Hz (WebGL 2, stereo XRProjectionLayer, 3360 × 1760, no MSAA,
fixed foveation 0). The scene animates individual spheres and tori in
front of a wall and floor. It uses eight shared standard materials, color
and normal maps, hemisphere, directional and moving point lights, and
one transparent mesh in eight. It has no shadows or post-processing.
The gallery keeps projected coverage roughly constant as mesh count rises.

| Triangles per mesh | Last count passing all three orders | Stereo draws / triangles | Next count | Passes there |
| ---: | ---: | ---: | ---: | ---: |
| 256 | 512 | 1,028 / 262,152 | 576 | 1/3 |
| 1,024 | 512 | 1,028 / 1,048,584 | 576 | 2/3 |
| 4,096 | 448 | 900 / 3,670,024 | 480 | 0/3 |

After 72 warmup frames each trial records 360 intervals. Both XR timestamps
and callback arrivals must average at least 71.5 fps, with p95 XR interval
below 1.5 periods and p95 synchronous update/render time at most one period.
This tolerates occasional late frames. The 1,024-triangle scene with 512
meshes averaged 71.97–71.99 fps and had one interval ≥ 20.83 ms in 1,080.

For the preset, use the last consecutive mesh count that passes in both the
256 and 1,024 groups in ascending, descending and mixed order. Take both
counts from that **same** 1,024-triangle scene and reserve 30% of each,
rounding down. The 4,096 group shows how much detail changes the result
and is outside this preset's triangle range. This is a starting point for
CI. Recheck your own scene on device, especially for sustained use.

#### Skinning and shadow budgets

The preset and both calibration formats include these provisional per-frame
limits. A Three.js app needs no extra setup. To tighten two limits, use
`xr.benchmark({ budget: { skinnedVertices: 200000, shadowMapPixels: 512 * 512 } })`.
Each key overrides only its own maximum. For example, `shadowDrawCalls: 0`
rejects a frame that draws even one shadow caster.

| Budget key | Maximum | What is counted in one XR frame |
| --- | ---: | --- |
| `skinnedVertices` | 411,714 | Vertices referenced by SkinnedMesh draws, including each eye, instance and shadow draw |
| `shadowDrawCalls` | 238 | WebGL submissions during shadow rendering |
| `shadowTriangles` | 243,712 | Submitted triangles in those draws, including instances |
| `shadowMapPixels` | 1,048,576 | Sum of width × height for each shadow target cleared, including cube faces and VSM blur passes |

Shadow submissions already contribute to `drawCalls` and `triangles`.
A cached map costs zero on frames without an update. A 512 × 512 point
light updated on all six faces costs 1,572,864 pixels. The pixel count
describes updated target area. It excludes receiver shading and overdraw.

For indexed geometry each distinct index in the actual draw range counts
once per draw. Two draws of a shared geometry count separately. Unindexed
draws, generated wireframes and GPU-only index buffers use the submitted
element count. This estimates vertex work. GPU cache behavior and shader
execution time can vary. Changing the index buffer version invalidates
the cached count and may increase measured host callback time.

**Evidence.** In the same gallery at 1,024 triangles per mesh, the median
of three runs at 357 meshes was 72.01 fps with skinning, 71.99 fps with
shadows and 67.88 fps with both. At 512 meshes, shadows alone reduced
72.00 fps to 63.01 fps. The test used four influences per vertex, eight
shared 32-bone skeletons and one 1,024 × 1,024 directional PCF map per frame.

A follow-up used 238 animated casters with both effects and a final
full-screen triangle. This was the largest whole mesh count inside the
existing 30%-reserved budget (719 draws, 731,145 triangles). **One**
360-interval trial averaged 71.99 fps. The limits describe that workload.
The two eyes and shared shadow pass reference
`(120 spheres × 592 + 118 tori × 561) × 3 = 411,714` skinned vertices.
The shadow pass draws `238 × 1,024 = 243,712` triangles. These counts
come from the scene geometry and pass layout. The trials did not establish
independent hardware maximums. The calibration probes vary total draws
and triangles only, so `headroom` adjusts those two limits and leaves
the four effect limits fixed.

The fixture observes Three.js renderer construction via `__THREE_DEVTOOLS__`
and counts draws during `renderBufferDirect` and `shadowMap.render`
(tested with r183). Only observed renderers on the XR base-layer context
contribute. Custom skinning shaders on ordinary meshes and custom shadow
pipelines are outside this scope. If no Three.js rendering is observed in
the sample, all effect results are `null`. Automatic effect checks are skipped
and any explicit effect budget fails with an explanation. A measured zero
means the renderer was observed and submitted no work of that kind.

`result.skinnedDrawCalls` reports how many draws used a SkinnedMesh, including
both eyes and every shadow pass. Instancing multiplies the vertex count while
the draw still counts once. This statistic helps the adaptive model distinguish
a few dense meshes from many small ones. It has no separate fixed ceiling.

#### Remaining capacity for Three.js

With the Quest 3S profile above, read `result.remaining` after a benchmark.
Each value is the **smallest extra amount** available across sampled frames,
holding the other work in each frame constant. The default check still uses
the fixed limits above. Its estimate applies those limits and the measured
workloads below without a second reserve. It is advisory.

To fail a test when a frame exceeds the estimated capacity, use

```js
const result = await xr.benchmark({ adaptive: true });
console.log(result.remaining.skinnedVertices, result.remaining.shadowCasters);
console.log(result.adaptive.limitingFrames); // first frame at each minimum, starting at 1
```

Adaptive mode replaces the preset ceilings with a per-frame check and
reserves 30% of every reference count. Use `adaptive: { headroom: 0 }`
to compare with the original measurements. A calibration report still
limits total draws and triangles at the chosen reserve. Explicit `budget`
keys can override those fixed limits, and the adaptive check still applies.
`result.budget` lists only fixed limits, so it can be empty. Host timing
checks still use p95.

To plan a change without running a browser, pass one complete stereo frame.
The two totals include shadows. Omitted effect counters default to zero
except for `skinnedDrawCalls`, which the helper can estimate.

```js
import { quest3sRemainingBudget } from 'playwright-webxr';

const frame = {
  drawCalls: 1156, triangles: 1179656,
  shadowDrawCalls: 128, shadowTriangles: 131072, shadowMapPixels: 1024 ** 2,
};
const plan = quest3sRemainingBudget(frame, { headroom: 0 });
console.log(plan.fits, plan.remaining.shadowCasters); // true, 64
```

The helper defaults to 30% reserve. Pass `budget` for additional integer
count limits. It returns `used`, conditional `limits`, `remaining`, `mix`, `fits`
and `exceeded`. A null limit means other demands already prevent a fit.
An over-budget frame has zero remaining capacity. The benchmark records
`adaptive.failedFrames` and `adaptive.firstFailure` (including the frame
number and plan) in the result, also available via `error.result`.
Without observed Three.js rendering, `remaining` and `adaptive` are null
and explicitly enabling adaptive mode throws.

- `remaining.drawCalls` and `remaining.triangles` describe extra non-shadow
  work. Shadow increments also consume any fixed limits on frame totals.
- With a measured skin draw count, `remaining.skinnedVertices` describes
  more vertices in the existing skinned draws. When adding or converting
  meshes, pass the new draw counts as well as the new vertex count.
- `shadowCasters` estimates how many existing static meshes can start
  casting shadows at one draw and 1,024 triangles each. They share the
  current updated map or require a first 1,024 × 1,024 update.
- Treat each allowance separately. To add skinned casters, recompute the
  proposed frame with all changes together, including skinning in the
  shadow pass. Never add up the independent allowances.

**Basis of the estimate.** The same Quest 3S gallery at 72 Hz gave these
results when varying one effect at a time. Each row held the visible scene
fixed. The last passing step passed three trials.

| Non-shadow draws / triangles | Last passing step | Next tested step |
| --- | --- | --- |
| 708 / 2,883,592 | 1,392,960 skinned vertices | 1,462,608 (0/3) |
| 900 / 917,512 | 448 of 448 casters, 1,024² map | All objects cast |
| 1,028 / 1,048,584 | 192 of 512 casters, 1,024² map | 224 (1/3) |
| 644 / 655,368 | 6,912² map, 320 casters | 7,168² (0/3) |

For 448 visible meshes we used 720 intervals per trial. An earlier
360-interval sweep passed only twice at both zero and 448 casters.
The other rows used 360 intervals. Additional references include the
448-mesh high-detail gallery, 512 meshes with a final screen pass, 357
with skinning and that pass, and the single combined 238-mesh trial above.

The estimate subtracts shadow draws and triangles from the totals, then
tracks the larger of shadow draws and shadow triangles divided by 1,024.
It also tracks skinned vertices across all passes and updated map pixels.
A frame must fit one measured workload or a linear interpolation between
two, using the same fraction for all five counts. For example, halfway
between the two caster rows, 964 ordinary draws and 983,048 triangles
allow an estimated 320 casters before reserve. Interpolation, different
map layouts and changes in shader cost all need on-device verification.

**Mixing skinning and shadows.** At 352 casters, four skinned objects
passed all three trials and eight failed all three. Both scenes submitted
1,060 draws. A nearly fully skinned gallery behaved differently. All 296
objects could use both effects, and 320 skinned objects could include 264
casters. These three passing frames provide additional reference points.
One run at 320 with both effects passed, but 304 passed only twice in
three trials, so the model keeps the lower reference.

With shadow draws, a second check estimates submission cost from total
draws and the smaller of the skinned and other draw counts. It interpolates
the measured p95 times from the 352-caster sweep and scales by total draws.
This is a heuristic for the gallery's mix of materials, rigs and passes.
It can reject a partial mix and accept a more homogeneous one. Check each
proposed scene separately.

```js
const mixed = {
  drawCalls: 1060, triangles: 1081352, skinnedDrawCalls: 24, skinnedVertices: 13836,
  shadowDrawCalls: 352, shadowTriangles: 360448, shadowMapPixels: 1024 ** 2,
};
const estimate = quest3sRemainingBudget(mixed, { headroom: 0 });
console.log(estimate.fits, estimate.mix.maxMinorityDrawCalls); // false, 12
```

`mix.maxMinorityDrawCalls` bounds the smaller group at the given total.
`mix.drawLimit` bounds total draws for the given skinned draw count.
Inactive constraints are `null`. If the helper receives no `skinnedDrawCalls`,
it estimates one draw per 576.5 skinned vertices (the gallery average),
capped at total draws, and sets `mix.estimated` to true. In that case the
vertex allowance stops at the first disallowed mix. Supply the actual
count for different geometry, instancing or pass layouts.

**Checking the mixed estimate on one Quest 3S.** In the earlier gallery
sweep, reducing the draw count did not reduce submission time proportionally.
We used 18 partial mixes at 580, 772 and 964 draws to fit the timing curve.
Below 1,060 draws the model scales the reference time by
`(draws / 1060) ** 0.55` at zero reserve. Above that it retains linear
scaling. The fixed profile and calibration caps stay the same.

We froze both sets of predictions and then tested 20 new configurations
with 176, 208, 240, 272 or 304 casters. The two checks disagreed on
eleven configurations. This grid tests the decision boundary.
It cannot give an accuracy rate for arbitrary applications.

| Submission cost at zero reserve | Agreements | Allowed but failed | Rejected but passed |
| --- | ---: | ---: | ---: |
| Linear scaling | 14/20 | 6 | 0 |
| Revised scaling | 15/20 | 0 | 5 |

All three trials had to pass. Each used 180 warmup frames and 360
measured intervals at 72 Hz. Both XR and callback clocks had to average
at least 71.5 fps, p95 XR intervals had to stay below 1.5 frame periods
and p95 synchronous submission time had to stay within one period.

The revised model rejected five sustainable loads, including 16 and 32
skinned objects among 272 casters. With the default 30% reserve, it
admitted only 3 of 20 cases. All three passed.
The regression tests replay these 20 outcomes separately
from the 30 earlier configurations. Keep headroom in CI and verify
critical scenes on hardware. The estimate cannot certify a frame rate.

#### Calibrate on a physical Quest 3S

From this repository, connect one Quest 3S over USB, enable developer mode,
authorize ADB and choose a new output filename in an existing directory.

```sh
mkdir -p out
npm run calibrate:quest3s -- out/quest3s-three.json --adb --three
```

The gallery takes about six minutes. The repository pins Three.js as a dev
dependency. For an installed package, install `three@0.183.2` in your project
and run `node node_modules/playwright-webxr/scripts/device-perf/server.mjs quest3s-three.json --adb --three`.
Omit `--three` to run the short independent grid tests without Three.js.
The optional `--adb` checks the USB model, forwards a free loopback port,
opens the probe in Quest Browser and removes the forwarding on Ctrl+C.
Without it, forward the printed port with `adb reverse tcp:PORT tcp:PORT`
and open the printed localhost URL yourself. Confirm the model yourself in
this mode. Quest 3 and 3S can share a browser user agent.

Press **Start on Quest 3S**. When the probe tab is focused, F8 also starts it
(e.g. `adb -d shell input keyevent KEYCODE_F8` with one USB headset). Quest
Browser may ask for permission to enter VR. Stay seated and keep the headset awake until
VR exits and the page says **Saved**. Stop the server with Ctrl+C. It only
listens on loopback, uses a random path and refuses to overwrite a file.
The versioned JSON records raw timings, framebuffer size, browser, renderer
when available and measurement date. Review it before sharing. IWER captures,
incomplete stages and an unstable baseline are rejected. Repeat after major
OS/browser changes and compare several captures before adopting limits.

Use a parsed capture to derive the total draw and triangle limits on your headset.

```js
import { readFileSync } from 'node:fs';
import { quest3sBudget } from 'playwright-webxr';

const report = JSON.parse(readFileSync('out/quest3s-three.json', 'utf8'));
test.use({ xrPerformanceProfile: report, viewport: report.framebuffer, deviceScaleFactor: 1 });
console.log(quest3sBudget(report)); // calibrated totals and four fixed Three.js limits
```

The actual framebuffer must match the capture. Each `budget` entry overrides
that limit only. To change the margin on any WebGL app, pass the two totals.

```js
const { drawCalls, triangles } = quest3sBudget(report, { headroom: 0.4 });
await xr.benchmark({ budget: { drawCalls, triangles } });
```

#### Short grid calibration

Without `--three` the probe draws a simple grid into both eyes with antialiasing off. It
requests 72 Hz once the first XR frames arrive. Quest Browser 158 on a 3S
can initially report 0 Hz and set a WebGL error before the first draw.
The report records this as `startupError`. Only an initial INVALID_OPERATION
(1282) followed by a successful pixel check is tolerated. Draw errors fail
the run. After a light baseline, one series increases submissions with one uniform change
per draw. Another increases triangles in two draws. Each step warms up for
18 frames (72 for the baseline) then measures 72 intervals. A step passes
when mean interval ≤ 1.05 refresh periods, p95 interval < 1.5 periods and
p95 synchronous submission time ≤ one period (13.89 ms). Each series stops
at the first failure. The peaks are independent. For each metric the grid
uses the smaller of its highest passing step and the reference scene count
before reserving headroom. This also applies to older grid reports.

#### Desktop verification

To exercise the same scene on your desktop, run this repository's optional
replay with a hardware GPU. Software rendering can be prohibitively slow.

```sh
QUEST3S_CALIBRATION=out/quest3s-three.json XR_GPU=vulkan PW_CHANNEL=chrome \
  npm test -- tests/device-perf.spec.mjs -g 'replay a Quest'
```

This example selects ANGLE Vulkan. Use `XR_GPU=hardware` for Chrome's
default backend on other systems. The gallery test checks a scene inside
the budget and verifies separate draw and triangle violations. With a grid
capture the test prints the renderer and p95 timings side by side and
attaches the measurements to the Playwright report.

#### What the checks cover

`benchmark({ frames = 120, warmupFrames = 30, timeout = 20000, sessionId?, budget?, adaptive = false })`
returns `mean`, `p50`, `p95` (nearest rank) and `max` for each available metric,
plus the session ID, frame count, target device/rate, framebuffer and limits.
All bounds are inclusive.

| Budget key | Statistic | Scope |
| --- | --- | --- |
| `drawCalls` | `drawCalls.max` | Logical WebGL submissions across both eyes |
| `triangles` | `triangles.max` | Submitted triangles including instances, strips and fans |
| [Three.js effects](#skinning-and-shadow-budgets) | Each field's `max` | Observed Three.js skinning and shadow passes |
| `cpuTimeMs` | `cpuTime.p95` | Host wall time inside synchronous XR callbacks, including driver waits and instrumentation |
| `frameIntervalMs` | `frameInterval.p95` | Host XR callback interval, independent of the nominal rate |

The counters observe WebGL 1/2 draws on the IWER base-layer context during
XR callbacks, including ANGLE instancing and individual WEBGL_multi_draw
subdraws. They count submitted primitives before clipping, including
degenerates, and ignore primitive restart. Clears can legitimately yield
zero draws. Check scene readiness separately. Workers, WebGPU, asynchronous
work after a callback returns, other contexts and compositor layers are
outside this measurement. A missing callback, lost context, timeout or
session change fails the measurement.

A pass cannot guarantee 72 FPS. Shader cost, texture bandwidth, overdraw,
thermal throttling and compositor drops require on-device verification.
Check a representative session with [Meta's WebXR performance tools](https://developers.meta.com/vr/documentation/web/webxr-perf-tools/).

### Diagnostics

`await xr.diagnostics({ canvas: '#world', timeout: 2000 })` returns:

| Field | Evidence |
| --- | --- |
| `runtime` | Installed package/IWER versions, device profile, stereo flag, actual IPD, browser version, emulated user agent and original user agent |
| `session` | Current session ID/mode, visibility and exposed `enabledFeatures`; `null` when inactive |
| `rendering.baseLayer` | Active base-layer type and framebuffer dimensions, or `null` |
| `rendering.layers` | Layers in the session's render state; `null` when the runtime does not expose this property |
| `rendering.projectionLayerCount` | Count of identified projection layers; `null` when the layer list or a layer type is unknown |
| `rendering.canvas` | Selected canvas's actual pixel dimensions and whether it matches IWER's base-layer canvas |
| `rendering.views` | A sampled XR frame's eyes and `baseLayer.getViewport(view)` rectangles; unavailable viewports stay `null` |
| `inputSources` | Handedness, target ray mode and profiles |
| `gpu` | Renderer/vendor and unmasked values where available, from the selected canvas's existing WebGL context |

Unavailable data is `null` with an accompanying `reason`/`*Reason`, rather than
being treated as zero, false or success. In plain IWER, `renderState.layers`
is not exposed: that is **unknown**, not evidence that zero projection layers
were used. An exposed empty array does prove the render state has no layers.
The presence of a binding API or a granted `layers` feature alone does not
prove the app is using projection layers.

Layer types are identified through runtime constructors. The layers polyfill
does not expose all such constructors, so its unidentified layers have type
`'unknown'` and an unknown projection count. The list still records how many
layers the app put in its render state; it does not invent a layer type.

Diagnostics observes app-created canvas contexts; it does not call
`getContext()` to create one. A canvas with no observed WebGL context reports
an unknown GPU. XR frame sampling is bounded by `timeout` and stops on session
end. Projection-layer subimage viewports are not sampled; a missing base-layer
viewport is reported explicitly. This is a snapshot of render configuration,
not a proof that every layer's pixels were displayed by the compositor.

### Screenshots

```js
const path = testInfo.outputPath('vr.png');
await xr.screenshot(path); // first canvas; returns path, as before
const capture = await xr.screenshot(path, {
  canvas: '#world',
  timeout: 5_000,
  metadata: true,
});
// { path, width, height, canvas, sessionId, capture: 'canvas', view, viewReason }
```

The parent directory must exist. Capture uses `canvas.toDataURL()`, with errors
for missing/empty/tainted canvases and a bounded wait if frames stop. It captures
the selected canvas only: **composition layers may not reach that canvas**.
Saving a PNG does not verify layer textures or the final headset image. Keep
app-specific texture/FBO evidence alongside it when needed. Eye cropping is not
provided; use actual diagnosed viewports, not an assumed half-image split.

### Explaining a screenshot

A PNG alone cannot tell you whether a cut-off panel is a layout bug or just where
the camera was. With `metadata: true`, a capture carries what explains its view.
`attachCapture()` also saves it as a JSON sidecar and attaches both files to the
Playwright report:

```js
test('panel layout', async ({ xr }, testInfo) => {
  // ...enter VR, set a pose, assert the app is ready...
  const capture = await xr.attachCapture(testInfo, 'panel', { canvas: '#world', device: 'quest3s' });
  // Writes panel.png and panel.json in testInfo.outputPath().
  capture.view.head;            // { position, quaternion }
  capture.view.views[0].frustum; // { left, right, up, down } in degrees
});
```

| `view` field | Meaning |
| --- | --- |
| `coordinateSpace` | `'iwer-tracking'`: all poses below, the same as `setHeadPose()` |
| `sampling`, `frame` | `'same-xr-frame'`; `frame.time` is the XR frame time, `frame.capturedAt` is `performance.now()` |
| `head`, `controllers.left/right` | Head pose; each controller's `connected`, `targetRay` and `grip` |
| `stereoEnabled`, `ipd`, `deviceProfile` | Emulator configuration |
| `projection` | `'emulator'`: the pixels were rendered with the projection below |
| `views[]` | Each eye's `projectionMatrix`, `frustum`, `viewport` and `fromHead` offset |

**Pose and pixels.** During a live session, metadata captures read the pixels in
an XR frame callback, alongside that frame's poses. The app's own frame callback
normally ran earlier in the same frame, so the image shows that pose. An app that
requests its frame callback later than the capture, or renders outside its XR
frame callback, can show the previous frame; check with a marker if it matters.

**Emulator and device.** `view.views` is what rendered the image. `device` adds a
separate `reference` (`{ kind: 'device-reference', device, fov, pixelsPerDegree, note }`)
from `XR_DEVICE_SPECS`. It does not change the rendering.

**Unavailable values.** `view` is `null` with a `viewReason` when there is no
session, or when no XR frame arrives within half of `timeout`; the image is then
captured from a window frame. A missing viewport is `null` with `viewportReason`,
and a missing grip is `null` with `gripReason`.

### Photographing a target from several viewpoints

One frontal screenshot of a cut can show its edge and hide its interior. The
packaged [`inspect-views`](examples/inspect-views.mjs) example photographs a shared
target from named viewpoints, attaches each image with its metadata, and restores
the starting head pose even if a view fails:

```js
import { captureViews } from 'playwright-webxr/examples/inspect-views';

const oblique = 35 * Math.PI / 180;
const shots = await captureViews(xr, testInfo, [
  { name: 'front', target: cut, distance: 1.2 },
  { name: 'left-oblique', target: cut, distance: 1.2, yaw: -oblique },
  { name: 'right-oblique', target: cut, distance: 1.2, yaw: oblique },
  { name: 'close-up', target: detail, distance: 0.45 },
  { name: 'full-panel', target: panelCentre, distance: 1.1 },
], {
  canvas: '#world',
  // XR frames do not prove your app has settled; assert that here.
  ready: () => expect(page.getByTestId('status')).toHaveText('ready'),
});
// shots['left-oblique'] is { pose, capture }; left-oblique.png and .json are in the report.
```

Each view takes `target`, `distance`, `yaw`, `pitch`, `roll`, `up` and `front`.
Angles are radians. With the default `up` of `[0, 1, 0]` and `front` of `[0, 0, 1]`,
positive `yaw` moves the camera towards +X and positive `pitch` moves it above the
target. Positive `roll` turns the head counter-clockwise around its own +Z, like
the third value of `setHeadPose({ euler })`, so the image appears rotated clockwise.
A view looking along `up` is an error; pass a different `up`. `lookAtHeadPose()` is
exported for your own sequences. It differs from `aimQuaternion()`, which picks the
shortest rotation and leaves roll undefined.

Targets are in IWER tracking coordinates. If your scene sits on a rig, pass
`worldToTracking: { position, quaternion }`, the inverse of your rig's
tracking-to-world transform; `target`, `up` and `front` are then in scene
coordinates. It is rigid, without scale.

A test can check that a target projects into a view (`xr.projectPoint(target)` in
`ready`). Whether the chosen views actually show the surfaces you care about is
judged from the images.

## Installing from a local checkout

`file:` dependencies and `npm link` symlink this package. Node then resolves
`@playwright/test` from the symlink's **real path**, finds the copy in this
repository's own `node_modules`, and Playwright fails because it was loaded
twice. Install a packed tarball instead:

```sh
(cd ../playwright-webxr && npm pack)              # writes playwright-webxr-<version>.tgz
npm i -D ../playwright-webxr/playwright-webxr-<version>.tgz   # or: bun add -d <same path>
```

The symptom is `Playwright Test did not expect test() to be called here` (or a
similar duplicate-load error). `NODE_OPTIONS=--preserve-symlinks` does not
avoid it. Repack after each change to the checkout.

## Development and regression tests

```sh
npm ci
npx playwright install chromium
npm test                                  # self-contained, software GL
PW_CHANNEL=chrome XR_GPU=hardware npm test # installed Chrome; inspect GPU diagnostics
```

The fixture tests use a local routed WebXR page, with no app server or headset.
They cover lifecycle/re-entry, rejection and entry failures, mono/stereo
viewports, diagnostics and canvas capture. GitHub Actions runs the suite with
IWER 2.3.0 and 2.9.2. Optional app integration tests require `CAELUM_URL` or
`STAGING_URL`; they are skipped in the default suite.

## Gotchas learned the hard way

- **The `select` event moved to the release in newer IWER.** IWER 2.3.0 dispatches `select` together with `selectstart` when the trigger goes down; IWER 2.9.2 follows the WebXR order (`selectstart` on press, `select` then `selectend` on release). `pressButton()` covers both, but a test that waits for `select` while `hold()` keeps the trigger down passes or hangs depending on the IWER version. Wait for `selectstart` instead, or release first.
- **Request `xr` before the first `page.goto()`.** Fixtures are lazy: the runtime is installed with `page.addInitScript()` when `xr` is first requested, which only affects documents loaded afterwards. A `beforeEach(({ page }) => page.goto(...))` that does not take `xr` loads the page without the runtime. Write `test.beforeEach(async ({ page, xr }) => ...)`. Helpers now say so when the runtime is missing.
- **`forceInstall` is mandatory in headless Chromium**: it exposes a stub `navigator.xr` that always answers "not supported", and IWER ≥2.3 politely refuses to clobber anything that looks like a native runtime. The fixture passes `{ forceInstall: true }` for you.
- **`--use-angle=vulkan` unlocks a real GPU *and* OVR_multiview2 in headless Chromium** (verified on AMD Radeon 780M via RADV; even SwiftShader's Vulkan backend exposes multiview, unlike its GL backend). Apps whose VR path gates on multiview (single-pass stereo) only work with this backend.
- **IWER 2.3.0 `polyfillLayers` ordering bug**: `installRuntime` instantiates `WebXRLayerPolyfill` *and then* overwrites the global `XRWebGLBinding` with its own class — so `binding.createProjectionLayer` is missing and layers-dependent apps fall back or die. Workaround: `installRuntime({ forceInstall: true })` **without** `polyfillLayers`, then re-apply `new WebXRLayersPolyfill()` (from `webxr-layers-polyfill`) *after* install. Also add `'layers'` to the device profile's `supportedFeatures` so sessions grant the optional feature. (Both worth upstream issues.) Seen with IWER 2.3.0 and not rechecked on later versions.
- Layer composition under the polyfill does not reach the visible canvas — don't screenshot the canvas to verify quad-layer content; read the layer texture / app-side FBO hooks instead.
- `stereoEnabled = false` + `ipd = 0` renders mono — screenshots become one judgeable image instead of a stereo pair.
- Two CLI-roundtrip clicks are too slow to register as `dblclick`; dispatch real events or use element-targeted actions.
- Assertions on UI text must be locale-aware (`locale` in config), or they silently wait forever on the "wrong" language.

## What emulation can and cannot prove

**The emulator is a child of the spec; the real device is a child of its
implementation.** A green run here proves your app math agrees with the spec —
as IWER and the layers polyfill read it. It cannot prove the device agrees.

The case that taught us this: on Quest, an app's aim reticle drifted off the
ray everywhere except the board's centre. Five rounds of app-side audits under
emulation kept returning "self-consistent" — pose math, quad transforms, hit
tests, ray reprojection, all agreed to within 1.3mm. They were all correct:
Quest Browser's compositor displays an `XRQuadLayer` at **2× its declared
`width`/`height`** (a half-extent reading), while the spec text — and therefore
IWER + polyfill — reads them as full extents. The emulator agreed with the app
because both were children of the same spec; the bug lived in the divergent
implementation, where no amount of emulated testing could see it.

What resolved it was measuring the device itself: a diagnostic URL knob that
scales only the *declared* layer size (`?vrlayerscale=`), A/B'd on the headset.
At `0.5` the reticle matched the ray across the whole board → the device
applies 2×. One session, conclusive.

Practical rules:

- Use this fixture to pin down **your** math. When it passes and the symptom is
  device-only, stop re-auditing the app — the remaining suspect is the
  implementation, and the next test must run on the device.
- Ship diagnostic knobs in the app (scale factors, layer toggles) so a headset
  A/B takes one URL edit instead of a rebuild. That is what actually converts
  "works in CI, broken on device" into a verdict.
- When emulator and device disagree, one of them diverges from the spec —
  either way it is upstream-reportable, and your app-side "fix" is a
  workaround to annotate as such.

## Limitations / roadmap

- IWER does not emulate multiview / MSAA>1 — bugs specific to those paths cannot be caught here ([IWER #196](https://github.com/meta-quest/immersive-web-emulation-runtime/issues/196))
- Frame-boundary determinism is best-effort; visual comparison should use diff tolerances
- Planned: ActionRecorder session replay (record on a real Quest, replay in CI), GitHub Actions template, framework sample matrix (three.js / Babylon / react-three/xr)

## License

MIT
