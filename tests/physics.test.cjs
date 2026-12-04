'use strict';
// Independent, dependency-free numerical/behavior regression tests.
// Run: node tests/physics.test.cjs (in-process; also supports node --test outside pipe-restricted sandboxes).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  Simulation, TrailRing, rotateSource, seededRandom, DEFAULTS, RANGES,
  G, TIME_SCALE, FIXED_FRAME, C, D, INITIAL_POSITIONS
} = require('../physics.js');
const ORIGINAL = fs.readFileSync(path.join(__dirname, 'fixtures', 'Yos.js'), 'utf8');
const STATE_KEYS = ['x', 'y', 'z', 'vx', 'vy', 'vz'];
const MASS_KEYS = ['mass1', 'mass2', 'mass3', 'fourthMass'];

function near(actual, expected, options = {}) {
  const { abs = 2e-13, rel = 2e-12, label = '' } = options;
  assert.ok(Number.isFinite(actual) && Number.isFinite(expected), label + ' finite: ' + actual + ', ' + expected);
  const error = Math.abs(actual - expected);
  assert.ok(error <= abs + rel * Math.max(Math.abs(actual), Math.abs(expected)),
    label + ': expected ' + expected + ', actual ' + actual + ', |error| ' + error);
}
function sequence(seed = 12345) {
  let x = seed >>> 0;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
}
class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
function original(properties = {}, random = sequence(), sharedOverrides = {}) {
  const descriptors = {}, props = {};
  const builder = {};
  for (const kind of ['Checkbox', 'Slider', 'Color']) {
    builder['add' + kind] = function (o) {
      descriptors[o.name] = { ...o, kind }; props[o.name] = o.value; return this;
    };
  }
  builder.finish = () => {
    for (const [k, v] of Object.entries(properties)) props[k] = k.startsWith('color') ? new Vec3(...v) : v;
    return props;
  };
  const shared = { tx: 0, ty: 0, ...sharedOverrides };
  const engine = { frametime: FIXED_FRAME };
  const mockMath = Object.create(Math); mockMath.random = random;
  const context = vm.createContext({ createScriptProperties: () => builder, Vec3, shared, engine,
    thisScene: { createLayer: o => ({ ...o }) }, Math: mockMath });
  const code = ORIGINAL.replace(/^export\s+/gm, '') + '\n;globalThis.__yos = {' +
    'scriptProperties,bodies,init,update,resetSystem,computeAcceleration,computeAccelerations,' +
    'computeCenterOfMass,applyRotation,frameCount:()=>frameCount};';
  vm.runInContext(code, context, { filename: 'fixtures/Yos.js', timeout: 10000 });
  context.__yos.init(null);
  return { ...context.__yos, shared, engine, descriptors };
}
function newest(ring) {
  const result = []; ring.forEachNewest((x, y, z, age) => result.push([x, y, z, age])); return result;
}
function bodyState(b) { return Object.fromEntries(STATE_KEYS.map(k => [k, b[k]])); }
function assertFiniteSimulation(s) {
  assert.equal(s.isFinite(), true); assert.equal(s.fault, null);
  for (const b of s.bodies) {
    for (const key of STATE_KEYS) assert.ok(Number.isFinite(b[key]), key + ' finite');
    b.trail.forEachNewest((x, y, z) => [x, y, z].forEach(n => assert.ok(Number.isFinite(n))));
  }
  for (const k of ['zxx', 'zxy', 'zxz', 'xx1', 'yy1', 'zz1', 'xx2', 'yy2', 'zz2', 'xx3', 'yy3', 'zz3', 'xx4', 'yy4', 'zz4']) {
    assert.ok(Number.isFinite(s.shared[k]), k + ' finite');
  }
}

const BASELINE_CASES = [
  { name: 'defaults with variable frame duration', seed: 0x518, properties: {}, frames: 180 },
  { name: 'active constraint, middle softening and view rotation', seed: 0xCAFE,
    properties: { mass1: 5e7, mass2: 2e7, mass3: 8e7, fourthMass: 650,
      ras: .3, kSoft: 2.8, bz: .1, ky: 4, exy: .7, DD: .5, rxz: true }, frames: 120 },
  { name: 'unequal positive masses and disabled constraint', seed: 0x31415,
    properties: { mass1: 100, mass2: 7e7, mass3: 4e6, fourthMass: .5,
      ras: .45, kSoft: 4.7, ky: 0, trailen: false }, frames: 120 }
];
for (const c of BASELINE_CASES) test('1x matches original VM: ' + c.name, t => {
  const ref = original(c.properties, sequence(c.seed), { tx: .7, ty: -1.2 });
  const sim = new Simulation(c.properties, sequence(c.seed));
  // 行星起点现在每次重置随机生成：先对齐到原脚本初态，再逐帧对比原积分与力模型。
  const planetStart = ref.bodies[3], planet = sim.bodies[3];
  planet.x = planetStart.x; planet.y = planetStart.y; planet.z = planetStart.z;
  sim.center = sim.computeCenterOfMass();
  sim.updateShared(.7, -1.2, -9);
  let maxStateError = 0, maxSharedError = 0;
  for (let i = 0; i < 4; i++) for (const k of STATE_KEYS) assert.equal(sim.bodies[i][k], ref.bodies[i][k]);
  const dt = [1 / 60, 1 / 30, 1 / 144, .017, .011];
  let expectedTime = 0;
  for (let f = 0; f < c.frames; f++) {
    ref.engine.frametime = dt[f % dt.length]; expectedTime += TIME_SCALE * ref.engine.frametime;
    assert.equal(ref.update('unchanged-value'), 'unchanged-value');
    assert.equal(sim.stepFrame(ref.engine.frametime, 1), true);
    for (let i = 0; i < 4; i++) for (const k of STATE_KEYS) {
      const a = sim.bodies[i][k], b = ref.bodies[i][k]; maxStateError = Math.max(maxStateError, Math.abs(a - b));
      near(a, b, { abs: 2e-12, rel: 2e-12, label: 'frame ' + f + ' body ' + i + ' ' + k });
    }
    for (const k of ['zxx', 'zxy', 'zxz', 'xx1', 'yy1', 'zz1', 'xx2', 'yy2', 'zz2', 'xx3', 'yy3', 'zz3', 'xx4', 'yy4', 'zz4']) {
      maxSharedError = Math.max(maxSharedError, Math.abs(sim.shared[k] - ref.shared[k]));
      near(sim.shared[k], ref.shared[k], { abs: 4e-12, rel: 2e-12, label: 'frame ' + f + ' shared.' + k });
    }
    assert.equal(sim.shared.cfw, ref.shared.cfw); assert.equal(sim.shared.gj, ref.shared.gj);
    assert.equal(sim.shared.rxz, ref.shared.rxz); assertFiniteSimulation(sim);
  }
  near(sim.simulationTime, expectedTime, { abs: 1e-14, rel: 1e-14 });
  assert.equal(sim.frameCount, c.frames); assert.equal(sim.integrationSteps, c.frames);
  t.diagnostic('max state error=' + maxStateError + '; max exported-coordinate error=' + maxSharedError);
});

test('all 19 defaults and 13 slider ranges agree with original declarations', () => {
  const ref = original(); const names = Object.keys(ref.descriptors);
  assert.equal(names.length, 19); assert.deepEqual(Object.keys(DEFAULTS).sort(), names.sort());
  const sliders = Object.values(ref.descriptors).filter(o => o.kind === 'Slider');
  assert.equal(sliders.length, 13); assert.deepEqual(Object.keys(RANGES).sort(), sliders.map(o => o.name).sort());
  for (const o of Object.values(ref.descriptors)) {
    if (o.kind === 'Color') assert.deepEqual(DEFAULTS[o.name], [o.value.x, o.value.y, o.value.z]);
    else assert.equal(DEFAULTS[o.name], o.value, o.name);
    if (o.kind === 'Slider') assert.deepEqual(RANGES[o.name], [o.min, o.max], o.name);
  }
  assert.equal(G, 6.67430e-11); near(TIME_SCALE, .2); assert.equal(FIXED_FRAME, 1 / 60);
  // Convert the VM realm's outer Array into a host Array before strict prototype comparison.
  assert.deepEqual(INITIAL_POSITIONS, Array.from(ref.bodies, b => [b.x, b.y, b.z]));
});

test('all numeric range endpoints clamp correctly and stay finite after a small step', () => {
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const s = new Simulation({}, sequence());
    assert.equal(s.setProperty(key, min), min, key + ' minimum');
    assert.equal(s.setProperty(key, min - Math.max(1, Math.abs(min))), min, key + ' low clamp');
    assert.equal(s.stepFrame(1e-6, 2), true); assertFiniteSimulation(s);
    assert.equal(s.setProperty(key, max), max, key + ' maximum');
    assert.equal(s.setProperty(key, max + Math.max(1, Math.abs(max))), max, key + ' high clamp');
    assert.equal(s.stepFrame(1e-6, 2), true); assertFiniteSimulation(s);
    for (const invalid of [NaN, Infinity, -Infinity, '2']) assert.throws(() => s.setProperty(key, invalid));
  }
  const s = new Simulation(); assert.equal(s.setProperty('trailLength', 50.49), 50);
  assert.equal(s.setProperty('trailLength', 50.5), 51); assert.throws(() => s.setProperty('rr', 1), /Unknown parameter/);
});

test('color clamp/copy, checkbox parameters and invalid RGB validation', () => {
  const s = new Simulation({}, sequence());
  for (let i = 1; i <= 4; i++) {
    const supplied = [-1, .25, 2]; assert.deepEqual(s.setProperty('color' + i, supplied), [0, .25, 1]);
    supplied[1] = .9; assert.deepEqual(s.bodies[i - 1].color, [0, .25, 1]);
    for (const invalid of [[0, 1], [0, 1, 2, 3], [NaN, 0, 0], { x: 1, y: 1, z: 1 }]) {
      assert.throws(() => s.setProperty('color' + i, invalid), /Invalid RGB/);
    }
  }
  for (const key of ['rxz', 'trailen']) { assert.equal(s.setProperty(key, true), true); assert.equal(s.setProperty(key, false), false); }
});

test('source softening: three branches, inner continuity, exterior four-to-one jump, floor and overlap', t => {
  const s = new Simulation({ ras: .1, ky: 0 }); const m = 1e6, e = .1;
  for (const k of [1.5, 2, 2.8, 5]) {
    s.setProperty('kSoft', k);
    const evalAt = r => s.computeAcceleration({ x: 0, y: 0, z: 0, mass: 999 }, { x: r, y: 0, z: 0, mass: m }).x;
    for (const r of [1e-8, e / 2, e, e * (1 + k) / 2, k * e, 2 * k * e]) {
      const d = Math.max(r, 1e-5), beta = 3 / (k - 1), alpha = 1 - beta;
      const expected = d <= e ? G * m * d / e ** 3 :
        d < k * e ? (alpha + beta * (d / e)) * G * m / d ** 2 : G * m / d ** 2;
      near(evalAt(r), expected, { abs: 1e-17, rel: 2e-14, label: 'k=' + k + ' r=' + r });
    }
    const delta = e * 1e-10;
    near(evalAt(e - delta), evalAt(e + delta), { abs: 1e-10, rel: 1e-9 });
    near(evalAt(k * e - delta) / evalAt(k * e), 4, { abs: 3e-9, rel: 0, label: 'four-to-one jump' });
    assert.equal(evalAt(0), 0); assert.ok(evalAt(1e-12) > 0);
  }
  s.setProperty('kSoft', 2.8);
  t.diagnostic('default boundary a(left)=' + s.computeAcceleration({ x: 0, y: 0, z: 0 }, { x: .28 - 1e-9, y: 0, z: 0, mass: m }).x +
    '; a(at)=' + s.computeAcceleration({ x: 0, y: 0, z: 0 }, { x: .28, y: 0, z: 0, mass: m }).x);
});

test('gravity vector direction, source-mass scaling and pair momentum balance', () => {
  const s = new Simulation({ ras: .1, ky: 0 }); const dir = [3 / 13, 4 / 13, 12 / 13];
  for (const r of [.05, .2, .5]) {
    const a = { x: 0, y: 0, z: 0, mass: 2e6 };
    const b = { x: r * dir[0], y: r * dir[1], z: r * dir[2], mass: 7e6 };
    const f = s.computeAcceleration(a, b), back = s.computeAcceleration(b, a);
    const length = Math.hypot(f.x, f.y, f.z);
    for (const [i, key] of ['x', 'y', 'z'].entries()) {
      near(f[key], length * dir[i], { abs: 1e-17, rel: 1e-13 });
      near(a.mass * f[key] + b.mass * back[key], 0, { abs: 3e-10, rel: 0 });
    }
    const twice = s.computeAcceleration(a, { ...b, mass: b.mass * 2 });
    near(twice.x, 2 * f.x, { abs: 1e-17, rel: 1e-14 });
    assert.deepEqual(s.computeAcceleration(a, { ...b, mass: 0 }), { x: 0, y: 0, z: 0 });
  }
});

test('fourth-body constraint is thresholded, mass-independent including zero, and has no primary reaction', () => {
  const com = { x: 0, y: 0, z: 0 }, bz = .5, ky = 7;
  for (const fourthMass of [0, 10, 1000]) for (const exy of [.1, 1, 2, 5]) for (const distance of [.4, .5, .5001, 2.5]) {
    const s = new Simulation({ fourthMass, bz, exy, ky: 0 }, sequence());
    s.bodies[3].x = distance; s.bodies[3].y = s.bodies[3].z = 0;
    const gravity = Array.from(s.computeAccelerations(com)); s.setProperty('ky', ky);
    const total = Array.from(s.computeAccelerations(com));
    const mainMass = s.bodies.slice(0, 3).reduce((n, b) => n + b.mass, 0);
    const magnitude = distance > bz ? ky * G * mainMass * (distance - bz) ** exy : 0;
    for (let i = 0; i < 9; i++) assert.equal(total[i], gravity[i]);
    near(total[9] - gravity[9], -magnitude, { abs: 2e-16, rel: 2e-12 });
    near(total[10] - gravity[10], 0, { abs: 1e-16, rel: 0 });
    near(total[11] - gravity[11], 0, { abs: 1e-16, rel: 0 });
    total.forEach(v => assert.ok(Number.isFinite(v)));
  }
  const noMainMass = new Simulation({ mass1: 0, mass2: 0, mass3: 0, fourthMass: 1000, bz: .1, ky: 10 });
  const withConstraint = Array.from(noMainMass.computeAccelerations(com)); noMainMass.setProperty('ky', 0);
  assert.deepEqual(Array.from(noMainMass.computeAccelerations(com)), withConstraint);
});

test('all 16 zero/positive mass combinations remain finite and all-zero bodies move ballistically', () => {
  for (let mask = 0; mask < 16; mask++) {
    const p = Object.fromEntries(MASS_KEYS.map((key, i) => [key, mask & (1 << i) ? DEFAULTS[key] : 0]));
    const s = new Simulation({ ...p, ky: 10, bz: .1, exy: .5 }, sequence(911));
    const initial = s.bodies.map(bodyState); let time = 0;
    for (let f = 0; f < 20; f++) { assert.equal(s.stepFrame(1 / 60, 4), true); time += TIME_SCALE / 60; assertFiniteSimulation(s); }
    if (mask === 0) {
      assert.deepEqual(s.computeCenterOfMass(), { x: 0, y: 0, z: 0 });
      for (let i = 0; i < 4; i++) for (const [pos, vel] of [['x', 'vx'], ['y', 'vy'], ['z', 'vz']]) {
        near(s.bodies[i][pos], initial[i][pos] + initial[i][vel] * time, { abs: 3e-14, rel: 0 });
        assert.equal(s.bodies[i][vel], initial[i][vel]);
      }
    }
  }
});

test('mass-weighted COM includes the fourth body and returns origin for all-zero masses', () => {
  const s = new Simulation({ mass1: 1, mass2: 2, mass3: 3, fourthMass: 1000 }, sequence());
  const M = 1006, p = s.bodies.slice(0, 4).map(b => [b.x, b.y, b.z]);
  for (let i = 0; i < 3; i++) assert.deepEqual(p[i], INITIAL_POSITIONS[i], 'star ' + i + ' keeps the original triangle');
  assert.ok(Math.hypot(p[3][0], p[3][1], p[3][2]) >= 1.9, 'planet start is sampled outside the star triangle');
  const expected = Object.fromEntries(['x', 'y', 'z'].map((key, axis) => [key, (p[0][axis] + 2 * p[1][axis] + 3 * p[2][axis] + 1000 * p[3][axis]) / M]));
  for (const key of ['x', 'y', 'z']) near(s.center[key], expected[key]);
  MASS_KEYS.forEach(key => s.setProperty(key, 0)); assert.deepEqual(s.center, { x: 0, y: 0, z: 0 });
});

test('rotation uses source X-then-Y convention, preserves norm and sanitizes undefined/invalid angles', () => {
  const v = [1, 2, 3]; assert.deepEqual(rotateSource(...v, false, 100, -100), { x: 1, y: 2, z: 3 });
  const ninety = rotateSource(...v, true, 10, 10);
  near(ninety.x, -2); near(ninety.y, 3); near(ninety.z, -1);
  assert.deepEqual(rotateSource(...v, true), { x: 1, y: 2, z: 3 });
  assert.deepEqual(rotateSource(...v, true, NaN, Infinity), { x: 1, y: 2, z: 3 });
  const ref = original({ rxz: true }, sequence(), { tx: 2.25, ty: -.75 });
  const result = rotateSource(...v, true, ref.shared.tx, ref.shared.ty), expected = ref.applyRotation(...v);
  for (const key of ['x', 'y', 'z']) near(result[key], expected[key], { abs: 1e-14, rel: 1e-14 });
  near(Math.hypot(result.x, result.y, result.z), Math.hypot(...v));
  const s = new Simulation({ rxz: true }, sequence()); const before = s.bodies.map(bodyState);
  s.updateShared(3, -2, -9); assert.deepEqual(s.bodies.map(bodyState), before);
  s.updateShared(0, 0, 21); const coords = ['xx1', 'yy1', 'zz1'].map(k => s.shared[k]);
  s.updateShared(0, 0, -9); assert.deepEqual(['xx1', 'yy1', 'zz1'].map(k => s.shared[k]), coords);
});

test('1x retains pre-frame COM and higher precision refreshes only between substeps', () => {
  for (const precision of [1, 4]) {
    const s = new Simulation({ ky: 0 }, () => .75), initialCOM = { ...s.center }, anchors = [];
    const evaluate = s.computeAccelerations.bind(s);
    s.computeAccelerations = com => { anchors.push({ ...com }); return evaluate(com); };
    assert.equal(s.stepFrame(1 / 60, precision), true);
    assert.deepEqual(s.center, initialCOM); assert.deepEqual(anchors[0], initialCOM);
    const actualCOM = s.computeCenterOfMass();
    for (const key of ['x', 'y', 'z']) near(actualCOM[key] - initialCOM[key], .25 * TIME_SCALE / 60, { abs: 2e-15, rel: 0 });
    assert.equal(anchors.length, 3 * precision);
    for (let i = 0; i < precision; i++) { assert.deepEqual(anchors[3 * i + 1], anchors[3 * i]); assert.deepEqual(anchors[3 * i + 2], anchors[3 * i]); }
    if (precision > 1) assert.ok(anchors[3].x > anchors[0].x);
  }
});

test('reset matches original RNG progression, consumes rst once, clears clock/trails but retains settings/view', () => {
  // 行星起点会额外消耗 random()：先让原脚本的随机流跳过同样次数，再逐位对比重置结果。
  let constructionDraws = 0; const seedRng = sequence(700);
  const s = new Simulation({}, () => { constructionDraws++; return seedRng(); });
  const refRng = sequence(700); for (let i = 0; i < constructionDraws - 12; i++) refRng();
  const ref = original({}, refRng);
  ref.engine.frametime = 1 / 60; ref.update(null); s.stepFrame(1 / 60, 8);
  s.updateShared(3, -2, -11); s.setProperty('mass1', 8e7); s.setProperty('color2', [1, 0, .5]);
  s.setProperty('rxz', true); s.fault = 'temporary'; s.reset();
  ref.shared.rst = 1; ref.update(null);
  // 随机行星起点对齐回原脚本后，重置结果仍逐位等于原实现。
  s.bodies[3].x = ref.bodies[3].x; s.bodies[3].y = ref.bodies[3].y; s.bodies[3].z = ref.bodies[3].z;
  s.center = s.computeCenterOfMass();
  for (let i = 0; i < 4; i++) for (const key of STATE_KEYS) assert.equal(s.bodies[i][key], ref.bodies[i][key]);
  assert.equal(s.simulationTime, 0); assert.equal(s.frameCount, 0); assert.equal(s.integrationSteps, 0); assert.equal(s.fault, null);
  assert.equal(s.bodies[0].mass, 8e7); assert.deepEqual(s.bodies[1].color, [1, 0, .5]); assert.equal(s.properties.rxz, true);
  assert.equal(s.shared.tx, 3); assert.equal(s.shared.ty, -2); assert.equal(s.shared.gjz, -11);
  s.bodies.forEach(b => assert.equal(b.trail.count, 0));
  s.shared.rst = 1; assert.equal(s.stepFrame(1 / 60, 4), true);
  assert.equal(s.shared.rst, 0); assert.equal(s.simulationTime, 0); assert.equal(s.frameCount, 0);
  assert.equal(s.stepFrame(1 / 60, 4), true); assert.equal(s.frameCount, 1);
});

test('live mass/color repair is explicit: browser updates immediately whereas original runtime/reset does not', () => {
  const s = new Simulation({}, sequence(412)), ref = original({}, sequence(412));
  s.setProperty('mass1', 123); s.setProperty('color1', [.1, .2, .9]);
  ref.scriptProperties.mass1 = 123; ref.scriptProperties.color1 = new Vec3(.1, .2, .9);
  ref.shared.rst = 1; ref.update(null); s.reset();
  assert.equal(s.bodies[0].mass, 123); assert.equal(ref.bodies[0].mass, 1e6);
  assert.deepEqual(s.bodies[0].color, [.1, .2, .9]);
  assert.deepEqual([ref.bodies[0].color.x, ref.bodies[0].color.y, ref.bodies[0].color.z], [.7, .5, .4]);
  for (const key of ['x', 'y', 'z']) near(s.center[key], s.computeCenterOfMass()[key]);
});

test('TrailRing wrapping, shrink/grow migration and bounded storage preserve newest chronology', () => {
  const r = new TrailRing(3); for (let i = 0; i < 7; i++) r.push(i, i * 10, -i);
  assert.deepEqual(newest(r).map(p => p[0]), [6, 5, 4]); assert.equal(r.points.length, 9);
  r.resize(2); assert.deepEqual(newest(r).map(p => p[0]), [6, 5]);
  r.resize(5); assert.deepEqual(newest(r).map(p => p[0]), [6, 5]);
  r.push(7, 70, -7); r.push(8, 80, -8); assert.deepEqual(newest(r).map(p => p[0]), [8, 7, 6, 5]);
  const before = newest(r); r.resize(5); assert.deepEqual(newest(r), before);
  for (let i = 9; i < 100; i++) r.push(i, i, i);
  assert.equal(r.count, 5); assert.equal(r.points.length, 15); assert.deepEqual(newest(r).map(p => p[0]), [99, 98, 97, 96, 95]);
  r.clear(); assert.equal(r.count, 0); assert.equal(r.head, -1); assert.deepEqual(newest(r), []);
});

test('runtime trail resize including hidden state retains latest samples without leftovers; re-enable clears history', () => {
  const s = new Simulation({ mass1: 0, mass2: 0, mass3: 0, fourthMass: 0 }, sequence());
  for (let i = 0; i < 120; i++) s.stepFrame(1 / 60, 2);
  const latest = s.bodies.map(b => newest(b.trail).slice(0, 50));
  s.setProperty('trailLength', 50);
  s.bodies.forEach((b, i) => { assert.equal(b.trail.count, 50); assert.equal(b.trail.points.length, 150); assert.deepEqual(newest(b.trail), latest[i]); });
  s.setProperty('trailen', false); for (let i = 0; i < 10; i++) s.stepFrame(1 / 60, 8);
  s.bodies.forEach((b, i) => assert.deepEqual(newest(b.trail), latest[i]));
  s.setProperty('trailLength', 400); s.bodies.forEach(b => { assert.equal(b.trail.capacity, 400); assert.equal(b.trail.count, 50); });
  s.setProperty('trailen', true); s.bodies.forEach(b => assert.equal(b.trail.count, 0));
  for (let i = 0; i < 450; i++) s.stepFrame(1 / 60, 1);
  s.bodies.forEach(b => { assert.equal(b.trail.count, 400); assert.equal(b.trail.points.length, 1200); });
  s.setProperty('trailLength', 50); s.bodies.forEach(b => assert.equal(b.trail.count, 50));
});

test('precision preserves virtual time, logical frame count and one trail sample per frame', () => {
  const duration = [1 / 30, 1 / 60, 1 / 144, .0125, .031];
  for (const precision of [1, 2, 4, 8, 64, 128]) {
    const s = new Simulation({ mass1: 0, mass2: 0, mass3: 0, fourthMass: 0 }, sequence(99));
    const initial = s.bodies.map(bodyState); let elapsed = 0;
    for (let f = 0; f < 100; f++) { const dt = duration[f % duration.length]; elapsed += dt; assert.equal(s.stepFrame(dt, precision), true); }
    near(s.simulationTime, TIME_SCALE * elapsed, { abs: 5e-14, rel: 2e-14 });
    assert.equal(s.frameCount, 100); assert.equal(s.integrationSteps, 100 * precision);
    s.bodies.forEach((b, i) => {
      assert.equal(b.trail.count, 100);
      for (const [pos, vel] of [['x', 'vx'], ['y', 'vy'], ['z', 'vz']]) near(b[pos], initial[i][pos] + initial[i][vel] * TIME_SCALE * elapsed, { abs: 8e-12, rel: 0 });
    });
  }
});

test('same active wall time at 30/60/144Hz produces equal virtual time and ballistic displacement', t => {
  const finals = [];
  for (const fps of [30, 60, 144]) {
    const s = new Simulation({ mass1: 0, mass2: 0, mass3: 0, fourthMass: 0 }, sequence(333));
    for (let f = 0; f < fps * 2; f++) s.stepFrame(1 / fps, 4);
    near(s.simulationTime, .4, { abs: 5e-15, rel: 0 }); finals.push(s.bodies.map(bodyState));
  }
  // Up to 4608 drift additions: allow unit-scale IEEE-754 accumulated roundoff, not truncation error.
  let maxCrossFPSRoundoff = 0;
  for (const value of finals.slice(1)) for (let i = 0; i < 4; i++) for (const k of STATE_KEYS) {
    maxCrossFPSRoundoff = Math.max(maxCrossFPSRoundoff, Math.abs(value[i][k] - finals[0][i][k]));
    near(value[i][k], finals[0][i][k], { abs: 1e-12, rel: 0 });
  }
  t.diagnostic('maximum cross-FPS ballistic roundoff=' + maxCrossFPSRoundoff);
});

test('negative Yoshida stages are retained; smooth linear-core orbit converges at fourth order', t => {
  assert.ok(C[1] < 0 && C[2] < 0 && D[1] < 0); near(C.reduce((a, b) => a + b, 0), 1); near(D.reduce((a, b) => a + b, 0), 1);
  const errors = [], radius = .1, mass = 3e8 + 1000, omega = Math.sqrt(G * mass / (.5 ** 3));
  const positions = [[radius, 0, 0], [-radius / 2, radius * Math.sqrt(3) / 2, 0], [-radius / 2, -radius * Math.sqrt(3) / 2, 0], [0, 0, 0]];
  for (const precision of [1, 2, 4, 8]) {
    const s = new Simulation({ mass1: 1e8, mass2: 1e8, mass3: 1e8, fourthMass: 1000, ras: .5, ky: 0 }, () => .5);
    s.bodies.forEach((b, i) => {
      [b.x, b.y, b.z] = positions[i]; b.vx = -omega * b.y; b.vy = omega * b.x; b.vz = 0;
    });
    for (let f = 0; f < 20; f++) {
      assert.equal(s.stepFrame(2.5, precision), true); assertFiniteSimulation(s);
      for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
        const a = s.bodies[i], b = s.bodies[j], d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        assert.ok(d > 1e-5 && d < s.properties.ras, 'stay in smooth linear core');
      }
    }
    near(s.simulationTime, 10, { abs: 2e-14, rel: 0 });
    let squaredError = 0;
    const cos = Math.cos(omega * 10), sin = Math.sin(omega * 10);
    s.bodies.forEach((b, i) => {
      const x = positions[i][0] * cos - positions[i][1] * sin;
      const y = positions[i][0] * sin + positions[i][1] * cos;
      const exact = { x, y, z: 0, vx: -omega * y, vy: omega * x, vz: 0 };
      for (const key of STATE_KEYS) squaredError += (b[key] - exact[key]) ** 2;
    });
    errors.push(Math.sqrt(squaredError));
  }
  const ratios = errors.slice(0, -1).map((e, i) => e / errors[i + 1]);
  ratios.forEach(r => assert.ok(r > 12 && r < 20, 'fourth-order error ratio near 16, got ' + r));
  t.diagnostic('smooth analytic-orbit errors N=1,2,4,8: ' + errors.join(', ') + '; ratios: ' + ratios.join(', '));
});

test('DD is a strict all-body pre-frame flag, not an automatic reset or force', () => {
  const s = new Simulation({ mass1: 0, mass2: 0, mass3: 0, fourthMass: 0, DD: 8 }, () => .5);
  s.bodies.forEach(b => { b.x = b.y = b.z = b.vx = b.vy = b.vz = 0; });
  s.bodies[3].x = 8; s.center = s.computeCenterOfMass(); assert.equal(s.checkBoundary(), 0);
  s.bodies[3].x = 8 * (1 + 1e-12); assert.equal(s.checkBoundary(), 1);
  assert.equal(s.stepFrame(1 / 60, 4), true); assert.ok(s.bodies[3].x > 8); assert.equal(s.frameCount, 1);
  s.bodies[3].x = 8 - .001; s.bodies[3].vx = .5;
  assert.equal(s.stepFrame(.02, 1), true); assert.ok(s.bodies[3].x > 8); assert.equal(s.shared.cfw, 0);
  assert.equal(s.stepFrame(.02, 1), true); assert.equal(s.shared.cfw, 1);
});

test('invalid elapsed time, precision clamp and numerical fault/reset behavior', () => {
  const s = new Simulation({}, sequence()); const before = s.snapshot();
  for (const elapsed of [0, -1, NaN, Infinity]) assert.equal(s.stepFrame(elapsed, 4), false);
  assert.deepEqual(s.snapshot(), before);
  assert.throws(() => s.stepFrame(1 / 60, NaN), /Precision/);
  assert.equal(s.stepFrame(1 / 60, 0), true); assert.equal(s.integrationSteps, 1);
  assert.equal(s.stepFrame(1 / 60, 1000), true); assert.equal(s.integrationSteps, 129);
  const huge = new Simulation({}, sequence()); huge.bodies[0].vx = 1e308;
  // A one-second wall step is still finite (~2e307 position); 100 seconds provably overflows.
  assert.equal(huge.stepFrame(100, 1), false); assert.equal(typeof huge.fault, 'string');
  assert.equal(huge.frameCount, 0); assert.equal(huge.simulationTime, 0); assert.equal(huge.stepFrame(1 / 60, 8), false);
  huge.reset(); assertFiniteSimulation(huge); assert.equal(huge.stepFrame(1 / 60, 8), true);
});

test('seededRandom gives repeatable independent streams in [0,1), snapshots do not alias state', () => {
  const a = seededRandom(123), b = seededRandom(123), c = seededRandom(124); let differs = false;
  for (let i = 0; i < 256; i++) { const x = a(), y = b(), z = c(); assert.equal(x, y); assert.ok(x >= 0 && x < 1); if (x !== z) differs = true; }
  assert.equal(differs, true);
  const s = new Simulation({}, sequence()), snap = s.snapshot();
  snap.bodies[0].x = 999; snap.bodies[0].color[0] = 0; snap.properties.color2[1] = 0; snap.center.x = 999;
  assert.notEqual(s.bodies[0].x, 999); assert.equal(s.bodies[0].color[0], .7); assert.equal(s.properties.color2[1], .5); assert.notEqual(s.center.x, 999);
});

test('reset command is consumed before fault/dt guards and never advances a reset frame', () => {
  for (const { wall, faulted } of [
    { wall: 1 / 60, faulted: true }, { wall: 0, faulted: false }, { wall: 0, faulted: true }
  ]) {
    let draws = 0;
    const s = new Simulation({ rxz: true }, () => { draws++; return .25; });
    assert.equal(s.stepFrame(1 / 60, 4), true); s.updateShared(2, -3, -11);
    s.bodies[0].x = 19;
    if (faulted) s.fault = 'injected visible fault';
    s.shared.rst = 1;
    assert.equal(s.stepFrame(wall, 4), true);
    assert.equal(s.shared.rst, 0); assert.equal(s.fault, null); assert.equal(draws, 30);
    assert.equal(s.frameCount, 0); assert.equal(s.integrationSteps, 0); assert.equal(s.simulationTime, 0);
    assert.equal(s.shared.tx, 2); assert.equal(s.shared.ty, -3); assert.equal(s.shared.gjz, -11);
    s.bodies.forEach((b, i) => {
      if (i < 3) assert.deepEqual([b.x, b.y, b.z], INITIAL_POSITIONS[i]);
      else assert.ok(Math.hypot(b.x, b.y, b.z) >= 1.9, 'planet start is sampled outside the star triangle');
      assert.deepEqual([b.vx, b.vy, b.vz], [-.25, -.25, -.25]);
      assert.equal(b.trail.count, 0);
    });
    assertFiniteSimulation(s);
    assert.equal(s.stepFrame(1 / 60, 4), true); assert.equal(draws, 30);
    assert.equal(s.frameCount, 1); assert.equal(s.integrationSteps, 4);
  }
});

test('substep failure rolls back all 24 body fields and whole-frame counters/trails while retaining a visible fault', () => {
  const s = new Simulation({ ky: 0, rxz: true }, sequence(621));
  for (let i = 0; i < 3; i++) assert.equal(s.stepFrame(1 / 60, 4), true);
  s.updateShared(1.5, -2, -11);
  const before = s.snapshot(), bodiesBefore = s.bodies.map(bodyState), trailsBefore = s.bodies.map(b => newest(b.trail));
  const finiteFrameCOM = s.computeCenterOfMass();
  let calls = 0;
  const realIntegrate = s.integrate.bind(s);
  s.integrate = (h, com) => {
    realIntegrate(h, com); calls++;
    if (calls === 3) s.bodies[2].vy = Infinity; // Two complete finite substeps have already advanced state.
  };
  assert.equal(s.stepFrame(1 / 60, 8), false); assert.equal(calls, 3);
  assert.deepEqual(s.bodies.map(bodyState), bodiesBefore); assert.equal(s.isFinite(), true);
  assert.equal(s.integrationSteps, before.integrationSteps); assert.equal(s.frameCount, before.frameCount);
  assert.equal(s.simulationTime, before.simulationTime); assert.equal(typeof s.fault, 'string');
  assert.ok(s.fault.length > 0);
  assert.deepEqual(s.bodies.map(b => newest(b.trail)), trailsBefore);
  assert.deepEqual(s.snapshot().properties, before.properties);
  assert.deepEqual(s.center, finiteFrameCOM);
  for (const [key, axis] of [['zxx', 'x'], ['zxy', 'y'], ['zxz', 'z']]) assert.equal(s.shared[key], finiteFrameCOM[axis]);
  s.bodies.forEach((b, i) => {
    const expected = rotateSource(b.x - s.center.x, b.y - s.center.y, b.z - s.center.z, true, 1.5, -2);
    for (const [prefix, axis] of [['xx', 'x'], ['yy', 'y'], ['zz', 'z']]) {
      assert.equal(s.shared[prefix + (i + 1)], expected[axis]); assert.ok(Number.isFinite(s.shared[prefix + (i + 1)]));
    }
  });
  const stopped = s.snapshot(); assert.equal(s.stepFrame(1 / 60, 8), false); assert.deepEqual(s.snapshot(), stopped);
  s.integrate = realIntegrate; s.reset(); assertFiniteSimulation(s);
  assert.equal(s.stepFrame(1 / 60, 8), true);

  // Also exercise a real floating-point overflow after multiple successful substeps, not just fault injection.
  const overflow = new Simulation({ mass1: 0, mass2: 0, mass3: 0, fourthMass: 0, ky: 0 }, sequence(622));
  assert.equal(overflow.stepFrame(1 / 60, 2), true); overflow.bodies[0].vx = 1e308;
  const overflowBefore = overflow.snapshot(), stateBefore = overflow.bodies.map(bodyState), ringBefore = overflow.bodies.map(b => newest(b.trail));
  let overflowCalls = 0; const integrateOverflow = overflow.integrate.bind(overflow);
  overflow.integrate = (h, com) => { integrateOverflow(h, com); overflowCalls++; };
  assert.equal(overflow.stepFrame(100, 128), false); assert.ok(overflowCalls > 1);
  assert.deepEqual(overflow.bodies.map(bodyState), stateBefore); assert.equal(overflow.isFinite(), true);
  assert.equal(overflow.integrationSteps, overflowBefore.integrationSteps);
  assert.equal(overflow.frameCount, overflowBefore.frameCount); assert.equal(overflow.simulationTime, overflowBefore.simulationTime);
  assert.deepEqual(overflow.bodies.map(b => newest(b.trail)), ringBefore); assert.equal(typeof overflow.fault, 'string');
});

test('shared view state sanitizes nonfinite inputs independently without mutating physics or trail history', () => {
  const s = new Simulation({ rxz: true }, sequence(623)); assert.equal(s.stepFrame(1 / 60, 4), true);
  const physicalBefore = s.bodies.map(bodyState), trailsBefore = s.bodies.map(b => newest(b.trail));
  for (const bad of [NaN, Infinity, -Infinity, '2', null]) {
    s.updateShared(2, -3, -7); s.updateShared(bad, bad, bad);
    assert.deepEqual([s.shared.tx, s.shared.ty, s.shared.gjz], [0, 0, -9]);
    assertFiniteSimulation(s);
  }
  for (const [input, expected] of [
    [[3, NaN, -7], [3, 0, -7]], [[Infinity, -2, -8], [0, -2, -8]], [[1, -3, NaN], [1, -3, -9]]
  ]) {
    s.updateShared(...input); assert.deepEqual([s.shared.tx, s.shared.ty, s.shared.gjz], expected);
    s.bodies.forEach((b, i) => {
      const p = rotateSource(b.x - s.center.x, b.y - s.center.y, b.z - s.center.z, true, expected[0], expected[1]);
      for (const [prefix, axis] of [['xx', 'x'], ['yy', 'y'], ['zz', 'z']]) assert.equal(s.shared[prefix + (i + 1)], p[axis]);
    });
  }
  s.shared.tx = undefined; s.shared.ty = Infinity; s.shared.gjz = NaN; s.updateShared();
  assert.deepEqual([s.shared.tx, s.shared.ty, s.shared.gjz], [0, 0, -9]);
  s.updateShared(2, -4, -12); s.updateShared();
  assert.deepEqual([s.shared.tx, s.shared.ty, s.shared.gjz], [2, -4, -12]);
  assert.deepEqual(s.bodies.map(bodyState), physicalBefore); assert.deepEqual(s.bodies.map(b => newest(b.trail)), trailsBefore);
});

