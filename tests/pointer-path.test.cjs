'use strict';
// God-hand pointer-path harness.
//
// The browser suite (tests/browser.test.mjs) needs a real Chrome, which the current file sandbox
// refuses to start (crashpad launch denied, exit 0xFFFF7001) on both Chrome and Edge. This harness
// therefore lifts app.js's OWN canvas pointer wiring, its drag state machine and its godHand QA
// surface out of the source text and runs them against a stub DOM and a stub simulation, so the
// real event path -- pointerdown -> pending -> threshold -> drag -> release -- is exercised instead
// of only the arithmetic behind it. It is NOT a substitute for the real-browser suite.
const fs = require('node:fs');
const path = require('node:path');

const NL = String.fromCharCode(10);
const BS = String.fromCharCode(92);
const BT = String.fromCharCode(96);
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const missing = [];

function balanced(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (!depth) return text.slice(start, i + 1); }
    else if (c === '"' || c === "'" || c === BT) {
      const q = c; i++;
      while (i < text.length && text[i] !== q) { if (text[i] === BS) i++; i++; }
    }
    else if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== NL) i++; }
    else if (c === '/' && text[i + 1] === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; }
  }
  throw new Error('unbalanced braces at ' + start);
}
function fn(name) {
  const m = new RegExp(BS + 'bfunction' + BS + 's+' + name + BS + 's*' + BS + '(').exec(app);
  if (!m) throw new Error('no function ' + name);
  const par = app.indexOf('(', m.index);
  const open = app.indexOf('{', par);
  return 'function ' + name + app.slice(par, open) + balanced(app, open);
}
function decl(prefix) {
  const i = app.indexOf(prefix);
  if (i < 0) throw new Error('no declaration ' + prefix);
  const open = app.indexOf('{', i);
  return app.slice(i, open) + balanced(app, open);
}
function listener(type) {
  const i = app.indexOf("canvas.addEventListener('" + type + "'");
  if (i < 0) throw new Error('no listener ' + type);
  const end = app.indexOf(');', i);
  const open = app.indexOf('{', i);
  if (open < 0 || open > end) return app.slice(i, end + 2);
  return app.slice(i, open) + balanced(app, open) + ')';
}
function take(label, producer) {
  try { return producer(); }
  catch (e) { missing.push(label + ' (' + e.message + ')'); return ''; }
}

const FUNCTIONS = ['canvasPoint', 'dragGain', 'dragTarget', 'writeBodyPosition', 'releaseSpeedLimit',
  'clearDragState', 'pushDragSample', 'dragSpeedMultiplier', 'dragWindow', 'beginBodyDrag',
  'moveBodyDrag', 'endBodyDrag', 'cancelBodyDrag', 'releasePointer'];
const LISTENERS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave'];

const parts = [];
FUNCTIONS.forEach(function (name) { const src = take('function ' + name, function () { return fn(name); }); if (src) parts.push(src); });
['godDrag', 'godHand'].forEach(function (name) {
  const src = take('const ' + name, function () { return decl('const ' + name + ' = {'); });
  if (src) parts.push(src);
});
LISTENERS.forEach(function (type) { const src = take('listener ' + type, function () { return listener(type); }); if (src) parts.push(src); });
['const pointers = new Map();', 'let dragPoint = null;', 'const VELOCITY_WINDOW_MS = 130, SAMPLE_LIMIT = 240, RELEASE_SPEED_LIMIT = 20;'].forEach(function (line) {
  const src = take('statement ' + line, function () { if (app.indexOf(line) < 0) throw new Error('not found'); return line; });
  if (src) parts.push(src);
});
parts.push('return { godHand: godHand, godDrag: godDrag, clearDragState: clearDragState, canvasPoint: canvasPoint, dragWindow: dragWindow };');
const source = parts.join(NL);

// ------------------------------------------------------------------ stub DOM, renderer and simulation
const SCALE = 100, CX = 400, CY = 300, PICK = 14;
const clock = { t: 1000 };
const clockNow = function () { return clock.t; };
const canvas = {
  handlers: {},
  addEventListener: function (type, handler) { this.handlers[type] = handler; },
  setPointerCapture: function () {}, releasePointerCapture: function () {},
  classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } },
  getBoundingClientRect: function () { return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }; },
  dispatch: function (type, event) { const h = this.handlers[type]; if (!h) throw new Error('no ' + type + ' handler'); return h(event); },
};
const calls = { hold: [], release: [], set: [], select: [], physics: [], render: 0 };
const sim = {
  bodies: [],
  center: { x: 0, y: 0, z: 0 },
  properties: { relativity: false, lightSpeed: 10 },
  setBody: function (index, patch) { calls.set.push([index, Object.assign({}, patch)]); Object.assign(this.bodies[index], patch); },
  holdBody: function (index, on) { calls.hold.push([index, !!on]); this.bodies[index].held = !!on; },
  releaseBody: function (index, velocity) { calls.release.push([index, Object.assign({}, velocity)]); Object.assign(this.bodies[index], velocity, { held: false }); },
};
const renderer = {
  selectedIndex: -1,
  getViewCenter: function () { return sim.center; },
  getViewCenterWeight: function (index) {
    const stars = sim.bodies.filter(b => !b.constrained);
    const total = stars.reduce((sum, b) => sum + Math.max(0, b.mass), 0);
    const body = sim.bodies[index];
    return !body || body.constrained ? 0 : total > 0 ? body.mass / total : 1 / stars.length;
  },
  bodyScreen: function (index) {
    const b = sim.bodies[index];
    if (!b) return null;
    return { x: (b.x - sim.center.x) * SCALE + CX, y: (b.y - sim.center.y) * SCALE + CY, depth: b.z - sim.center.z };
  },
  unproject: function (x, y, depth) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: (x - CX) / SCALE + sim.center.x, y: (y - CY) / SCALE + sim.center.y, z: Number(depth) || 0 };
  },
  pick: function (x, y) {
    for (let i = sim.bodies.length - 1; i >= 0; i--) {
      const s = this.bodyScreen(i);
      if (s && Math.hypot(s.x - x, s.y - y) <= PICK) return i;
    }
    return -1;
  },
  requestRender: function () { calls.render++; },
  setHover: function (index) { this.hoverIndex = index; },
};
const view = { tx: 0, ty: 0, yaw: 0.6, pitch: -0.35, distance: 9, autoFrame: false };
const settings = { speed: 1, paused: true };
const stubEl = function () { return { checked: false, textContent: '', style: {}, classList: canvas.classList, addEventListener: function () {} }; };
const deps = {
  canvas: canvas, renderer: renderer, sim: sim, view: view, settings: settings,
  performance: { now: clockNow },
  clamp: function (v, lo, hi) { return Math.min(Math.max(v, lo), hi); },
  $: stubEl,
  document: { getElementById: stubEl, addEventListener: function () {}, body: stubEl() },
  TIME_SCALE: 0.2, RELEASE_SPEED_LIMIT: 20, SAMPLE_LIMIT: 64, DRAG_START_LIMIT: 6,
  selectBody: function (index) { calls.select.push(index); renderer.selectedIndex = index; view.autoFrame = false; },
  physicsUnavailable: function (what, action) { calls.physics.push([what, action]); },
  supportsMember: function (name) { return typeof sim[name] === 'function'; },
  distanceBetweenPointers: function () { return 0; },
  requestAnimationFrame: function () { return 0; },
  updateHUD: function () {},
  setTimeout: setTimeout, console: console,
};
const built = new Function('deps', 'with (deps) {' + NL + source + NL + '}')(deps);

// ------------------------------------------------------------------------------- mini runner
const results = [];
function check(name, ok, detail) {
  results.push({ name: name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
}
const near = function (a, b, tol) { return Number.isFinite(a) && Math.abs(a - b) <= tol; };

function scene() {
  clock.t = 1000;
  calls.hold.length = 0; calls.release.length = 0; calls.set.length = 0; calls.select.length = 0;
  sim.bodies = [
    { id: 1, x: -1, y: 0.5, z: 0, vx: 0, vy: 0, vz: 0, mass: 1e6, held: false },
    { id: 2, x: 1, y: -0.5, z: 0, vx: 0, vy: 0, vz: 0, mass: 1e6, held: false },
    { id: 3, x: 0, y: 1.5, z: 0, vx: 0, vy: 0, vz: 0, mass: 1e6, held: false },
    { id: 4, x: 0.2, y: -1.5, z: 0, vx: 0, vy: 0, vz: 0, mass: 10, held: false },
  ];
  sim.center = { x: 0, y: 0, z: 0 };
  sim.properties = { relativity: false, lightSpeed: 10 };
  settings.paused = true; settings.speed = 1;
  built.clearDragState();
  built.godDrag.release = null;
  built.godDrag.velocity = { vx: 0, vy: 0, vz: 0 };
  built.godDrag.pending = null;
  built.godDrag.active = false;
}
function pointer(type, x, y, buttons, extra) {
  return Object.assign({
    type: type, clientX: x, clientY: y, button: 0, buttons: buttons,
    pointerId: 1, pointerType: 'mouse', isPrimary: true,
    preventDefault: function () {}, stopPropagation: function () {}, target: canvas,
  }, extra || {});
}
const screenOf = function (i) { return renderer.bodyScreen(i); };

console.log('pointer-path harness: extracted ' + (parts.length - 1) + ' pieces from app.js' + (missing.length ? ' | MISSING: ' + missing.join(', ') : ''));
if (missing.length) { console.log('pointer-path harness cannot run: app.js changed shape'); process.exit(2); }

// ------------------------------------------------------------------------ 1. press -> pending
scene();
const target = screenOf(0);
canvas.dispatch('pointerdown', pointer('pointerdown', target.x, target.y, 1));
check('pointerdown on a body only arms a pending drag (click-to-select still works)',
  built.godHand.isPending() === true && built.godHand.isDragging() === false,
  'pending=' + built.godHand.isPending() + ' dragging=' + built.godHand.isDragging());

// ------------------------------------------------------------- 2. small move vs threshold
function step(dx, dy, ms) { clock.t += ms; canvas.dispatch('pointermove', pointer('pointermove', target.x + dx, target.y + dy, 1)); }
step(3, 0, 20);
check('a move below the 6px threshold does not start a drag', built.godHand.isDragging() === false,
  'dragging=' + built.godHand.isDragging());
step(20, 0, 20);
check('crossing the threshold starts the drag and holds the body',
  built.godHand.isDragging() === true && sim.bodies[0].held === true && calls.hold.some(function (c) { return c[0] === 0 && c[1] === true; }),
  'dragging=' + built.godHand.isDragging() + ' held=' + sim.bodies[0].held + ' holdBody calls=' + JSON.stringify(calls.hold));
step(40, 10, 25);
const afterMove = screenOf(0);
const oneMove = Math.hypot(afterMove.x - (target.x + 40), afterMove.y - (target.y + 10));
check('a drag move pulls the body toward the pointer (two-pass fixed point)',
  oneMove < 0.5 * Math.hypot(40, 10),
  'residual after one move=' + oneMove.toFixed(2) + 'px for ' + Math.hypot(40, 10).toFixed(1) + 'px of pointer travel (gain 1.5 at a 1/3 mass share)');
for (let s = 0; s < 3; s++) { clock.t += 25; canvas.dispatch('pointermove', pointer('pointermove', target.x + 40, target.y + 10, 1)); }
const settled = screenOf(0);
const settledError = Math.hypot(settled.x - (target.x + 40), settled.y - (target.y + 10));
check('once the pointer rests the body sits under it (centre-of-mass compensated)',
  settledError <= 1.5,
  'settled error=' + settledError.toFixed(3) + 'px, setBody calls=' + calls.set.length);

// ------------------------------------------------------------- 3. drag then release throws
const t0 = clock.t;
for (let s = 1; s <= 6; s++) step(20 + s * 5, s * 2, 25);
check('drag history records the pointer path while the drag is live',
  built.godHand.history().length >= 5,
  'samples=' + built.godHand.history().length + ' (endBodyDrag clears them on release)');
clock.t += 10;
canvas.dispatch('pointerup', pointer('pointerup', target.x + 50, target.y + 12, 0));
const rel = built.godHand.lastRelease();
check('releasing after a drag records a release for the dragged body', !!rel && rel.index === 0, 'lastRelease=' + JSON.stringify(rel));
check('the release converts wall time with the simulation time scale',
  !!rel && near(rel.simSeconds, 0.2 * rel.wallSeconds * settings.speed, 1e-12),
  'simSeconds=' + (rel ? rel.simSeconds : 'n/a') + ' wallSeconds=' + (rel ? rel.wallSeconds : 'n/a') + ' TIME_SCALE=0.2 speed=' + settings.speed);
check('the release sets the body velocity instead of adding to it',
  !!rel && near(sim.bodies[0].vx, rel.velocity.vx, 1e-9) && near(sim.bodies[0].vy, rel.velocity.vy, 1e-9) && sim.bodies[0].held === false,
  'body v=(' + sim.bodies[0].vx.toFixed(4) + ',' + sim.bodies[0].vy.toFixed(4) + ') release v=(' +
  (rel ? rel.velocity.vx.toFixed(4) + ',' + rel.velocity.vy.toFixed(4) : 'n/a') + ') held=' + sim.bodies[0].held);
check('the thrown velocity stays within the release limit and reports the time multiplier',
  !!rel && Math.abs(rel.velocity.vx) <= 20 + 1e-9 && Math.abs(rel.velocity.vy) <= 20 + 1e-9 && rel.speed === 1 && rel.wallSeconds > 0,
  '|v|=' + (rel ? Math.hypot(rel.velocity.vx, rel.velocity.vy, rel.velocity.vz).toFixed(4) : 'n/a') + ' time multiplier=' + (rel ? rel.speed : 'n/a') + ' wallSeconds=' + (rel ? rel.wallSeconds : 'n/a'));
check('releasing clears the live drag history', built.godHand.history().length === 0, 'samples=' + built.godHand.history().length);

// -------------------------------------------------------- 4. flick that stops before release
scene();
const b4 = screenOf(1);
canvas.dispatch('pointerdown', pointer('pointerdown', b4.x, b4.y, 1));
for (let s = 1; s <= 4; s++) { clock.t += 25; canvas.dispatch('pointermove', pointer('pointermove', b4.x + s * 10, b4.y, 1)); }
clock.t += 500;
canvas.dispatch('pointerup', pointer('pointerup', b4.x + 40, b4.y, 0));
const rel4 = built.godHand.lastRelease();
check('a flick that stops before release throws with ~zero velocity',
  !!rel4 && Math.hypot(rel4.velocity.vx, rel4.velocity.vy, rel4.velocity.vz) < 0.25,
  'release speed=' + (rel4 ? rel4.speed.toFixed(4) : 'n/a'));

// ------------------------------------------------- 5. clamping position, not the throw speed
scene();
const b5 = screenOf(0);
canvas.dispatch('pointerdown', pointer('pointerdown', b5.x, b5.y, 1));
for (let s = 1; s <= 10; s++) { clock.t += 16; canvas.dispatch('pointermove', pointer('pointermove', b5.x + s * 300, b5.y, 1)); }
check('dragging past the +/-20 world clamp pins the body at the clamp',
  sim.bodies[0].x === 20 && built.godDrag.lastIntended && built.godDrag.lastIntended.x > 20,
  'body x=' + sim.bodies[0].x.toFixed(4) + ' intended x=' + (built.godDrag.lastIntended ? built.godDrag.lastIntended.x.toFixed(3) : 'n/a'));
clock.t += 8;
canvas.dispatch('pointerup', pointer('pointerup', b5.x + 600, b5.y, 0));
const rel5 = built.godHand.lastRelease();
check('a shove past the clamp still throws (samples keep the unclamped intent)',
  !!rel5 && Math.hypot(rel5.velocity.vx, rel5.velocity.vy, rel5.velocity.vz) > 0.5,
  '|v|=' + (rel5 ? Math.hypot(rel5.velocity.vx, rel5.velocity.vy, rel5.velocity.vz).toFixed(3) : 'n/a') + ' worldDelta.x=' + (rel5 ? rel5.worldDelta.x.toFixed(3) : 'n/a'));

// ------------------------------------------------------------- 6. relativity lowers the cap
scene();
const b6 = screenOf(0);
canvas.dispatch('pointerdown', pointer('pointerdown', b6.x, b6.y, 1));
for (let s = 1; s <= 8; s++) { clock.t += 10; canvas.dispatch('pointermove', pointer('pointermove', b6.x + s * 70, b6.y, 1)); }
clock.t += 5;
canvas.dispatch('pointerup', pointer('pointerup', b6.x + 560, b6.y, 0));
const rel6a = built.godHand.lastRelease();
check('a fast flick is capped at the 20 unit release limit',
  !!rel6a && Math.abs(rel6a.velocity.vx) <= 20 + 1e-9 && Math.abs(rel6a.velocity.vy) <= 20 + 1e-9 && Math.hypot(rel6a.velocity.vx, rel6a.velocity.vy, rel6a.velocity.vz) > 5,
  'v=(' + (rel6a ? rel6a.velocity.vx.toFixed(3) + ',' + rel6a.velocity.vy.toFixed(3) : 'n/a') + ')');
scene();
sim.properties = { relativity: true, lightSpeed: 0.5 };
const b6b = screenOf(0);
canvas.dispatch('pointerdown', pointer('pointerdown', b6b.x, b6b.y, 1));
for (let s = 1; s <= 8; s++) { clock.t += 10; canvas.dispatch('pointermove', pointer('pointermove', b6b.x + s * 70, b6b.y, 1)); }
clock.t += 5;
canvas.dispatch('pointerup', pointer('pointerup', b6b.x + 560, b6b.y, 0));
const rel6b = built.godHand.lastRelease();
check('1PN light speed lowers the throw cap to 0.9c (component-wise)',
  !!rel6b && rel6b !== rel6a && Math.abs(rel6b.velocity.vx) <= 0.45 + 1e-9 && Math.abs(sim.bodies[0].vx) <= 0.45 + 1e-9,
  'vx=' + (rel6b ? rel6b.velocity.vx.toFixed(4) : 'n/a') + ' body vx=' + sim.bodies[0].vx.toFixed(4) + ' cap=' + (0.9 * 0.5));

// ------------------------------------------------------ 7. pointerleave must not teleport
scene();
const b7 = screenOf(0);
canvas.dispatch('pointerdown', pointer('pointerdown', b7.x, b7.y, 1));
clock.t += 20; canvas.dispatch('pointermove', pointer('pointermove', b7.x + 40, b7.y + 20, 1));
const mid = { x: sim.bodies[0].x, y: sim.bodies[0].y, z: sim.bodies[0].z };
clock.t += 200; canvas.dispatch('pointerleave', pointer('pointerleave', b7.x + 40, b7.y + 20, 1));
const jump = Math.hypot(sim.bodies[0].x - mid.x, sim.bodies[0].y - mid.y, sim.bodies[0].z - mid.z);
check('a pointer leaving the canvas does not move the dragged body',
  built.godHand.isDragging() === true && jump < 1e-12,
  'jump=' + jump.toExponential(3) + ' dragging=' + built.godHand.isDragging());

// ------------------------------------------------- 8. pointercancel and reset cancel cleanly
canvas.dispatch('pointercancel', pointer('pointercancel', b7.x + 40, b7.y + 20, 0));
check('pointercancel ends the drag and clears held',
  built.godHand.isDragging() === false && built.godHand.isPending() === false && sim.bodies[0].held === false,
  'dragging=' + built.godHand.isDragging() + ' pending=' + built.godHand.isPending() + ' held=' + sim.bodies[0].held);
scene();
const b8 = screenOf(2);
canvas.dispatch('pointerdown', pointer('pointerdown', b8.x, b8.y, 1));
clock.t += 20; canvas.dispatch('pointermove', pointer('pointermove', b8.x + 30, b8.y + 10, 1));
built.clearDragState();
check('clearDragState (used by reset and every scene command) drops the whole drag',
  built.godHand.isDragging() === false && built.godHand.isPending() === false && sim.bodies.every(function (b) { return !b.held; }),
  'dragging=' + built.godHand.isDragging() + ' pending=' + built.godHand.isPending() + ' held=' + sim.bodies.filter(function (b) { return b.held; }).length);

// ------------------------------------------------- 9. pressing empty space is not a drag
scene();
canvas.dispatch('pointerdown', pointer('pointerdown', 10, 10, 1));
clock.t += 20; canvas.dispatch('pointermove', pointer('pointermove', 80, 60, 1));
check('pressing empty space never arms a body drag',
  built.godHand.isDragging() === false && built.godHand.isPending() === false,
  'dragging=' + built.godHand.isDragging() + ' pending=' + built.godHand.isPending());

const failed = results.filter(function (r) { return !r.ok; });
console.log(NL + 'pointer-path: ' + results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
if (failed.length) process.exitCode = 1;
