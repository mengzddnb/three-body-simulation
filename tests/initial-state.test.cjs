'use strict';
// In-process node:test: node tests/initial-state.test.cjs (no child-process runner).
// Initial negative energy is a diagnostic, NOT a promise of permanently bound orbits.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Simulation, seededRandom, INITIAL_POSITIONS, FIXED_FRAME, TIME_SCALE } = require('../physics.js');
const XYZ = ['x', 'y', 'z'];
const VXYZ = ['vx', 'vy', 'vz'];
const FIELDS = [...XYZ, ...VXYZ];
const MANUAL = [[-20, 0, 20], [0, -2.125, 3.75], [-.5, 0, -0], [7.125, -9, .0625]];
const TETRA = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
const MASS_KEYS = ['mass1', 'mass2', 'mass3', 'fourthMass'];
const ZERO_MASSES = Object.fromEntries(MASS_KEYS.map(k => [k, 0]));
const clone = p => p.map(v => [...v]);
const positions = s => s.bodies.map(b => XYZ.map(k => b[k]));
const velocities = s => s.bodies.map(b => VXYZ.map(k => b[k]));
function counted(seed = 1) {
  const base = seededRandom(seed);
  const random = () => { random.calls++; return base(); };
  random.calls = 0;
  return random;
}
function make(preset = 'source', seed = 1, props = {}) {
  return new Simulation({ ky: 0, ...props }, seededRandom(seed), { preset });
}
function near(a, b, label = '', rel = 3e-12, abs = 1e-11) {
  assert.ok(Number.isFinite(a) && Number.isFinite(b), label + ': finite');
  assert.ok(Math.abs(a - b) <= abs + rel * Math.max(Math.abs(a), Math.abs(b)), label + ': ' + a + ' != ' + b);
}
function finite(s, label = '') {
  assert.equal(s.isFinite(), true, label);
  assert.equal(s.fault, null, label);
  for (const b of s.bodies) for (const k of FIELDS) assert.ok(Number.isFinite(b[k]), label + ' ' + k);
  for (const b of s.bodies) b.trail.forEachNewest((...p) => p.slice(0, 3).forEach(v => assert.ok(Number.isFinite(v), label)));
  for (const v of Object.values(s.center)) assert.ok(Number.isFinite(v), label + ' center');
}
function scattered(p, extent, separation, label = '') {
  assert.equal(p.length, 4, label);
  for (const row of p) {
    assert.equal(row.length, 3, label);
    for (const v of row) assert.ok(Number.isFinite(v) && Math.abs(v) <= extent, label + ': cube bound ' + v);
  }
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    const d = Math.hypot(...p[i].map((v, k) => v - p[j][k]));
    assert.ok(d >= separation - 1e-14, label + ': pair ' + i + ',' + j + ' distance=' + d);
  }
}
function energies(s) {
  const kinetic = s.bodies.reduce((v, b) => v + .5 * b.mass * (b.vx ** 2 + b.vy ** 2 + b.vz ** 2), 0);
  let potential = 0, newtonian = 0;
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    const a = s.bodies[i], b = s.bodies[j];
    const d = Math.hypot(...XYZ.map(k => a[k] - b[k]));
    potential += s.effectiveG * a.mass * b.mass / Math.max(s.properties.ras, d);
    newtonian += s.effectiveG * a.mass * b.mass / Math.max(1e-5, d);
  }
  return { kinetic, potential, total: kinetic - newtonian };
}
function zeroMomentum(s, label) {
  const scale = s.bodies.reduce((v, b) => v + b.mass * Math.hypot(b.vx, b.vy, b.vz), 0);
  for (const k of VXYZ) {
    const value = s.bodies.reduce((v, b) => v + b.mass * b[k], 0);
    assert.ok(Math.abs(value) <= 5e-15 * scale + 1e-8, label + ': ' + k + ' COM momentum=' + value);
  }
}
function move(s, frames = 8) {
  for (let f = 0; f < frames; f++) assert.equal(s.stepFrame(FIXED_FRAME * 3, 16), true);
}

test('defaults expose preset mode, null manual draft, extent=2, separation=.35 and initial positions', () => {
  const s = make();
  assert.deepEqual(s.snapshotInitialState(), { mode: 'preset', positions: null, randomExtent: 2, minSeparation: .35, lastPositions: INITIAL_POSITIONS });
  assert.deepEqual(s.snapshot().initialState, s.snapshotInitialState());
});

test('valid config changes are staged atomically without moving bodies, resetting clocks/trails or consuming RNG', () => {
  const rng = counted(92), s = new Simulation({}, rng);
  move(s);
  const before = s.snapshot(), calls = rng.calls;
  const result = s.setInitialState({ mode: 'manual', positions: clone(MANUAL), randomExtent: 10, minSeparation: 1 });
  assert.equal(result.mode, 'manual');
  const after = s.snapshot(); delete before.initialState; delete after.initialState;
  assert.deepEqual(after, before);
  assert.equal(rng.calls, calls);
  assert.deepEqual(s.snapshotInitialState().lastPositions, INITIAL_POSITIONS);
  s.setInitialState({ mode: 'random', randomExtent: .5, minSeparation: .05 });
  assert.deepEqual(positions(s), before.bodies.map(b => XYZ.map(k => b[k])));
  assert.equal(rng.calls, calls);
});

const badPositions = [
  ['null', null], ['object', {}], ['string', 'xyz'], ['typed outer', new Float64Array(12)],
  ['three bodies', TETRA.slice(0, 3)], ['five bodies', [...clone(TETRA), [0, 0, 0]]],
  ['two coordinates', [[0, 0], ...TETRA.slice(1)]], ['four coordinates', [[0, 0, 0, 0], ...TETRA.slice(1)]],
  ['null triple', [null, ...TETRA.slice(1)]], ['object triple', [{ x: 0, y: 0, z: 0 }, ...TETRA.slice(1)]],
  ['typed triple', [new Float64Array(3), ...TETRA.slice(1)]],
  ['sparse bodies', new Array(4)], ['sparse triple', [new Array(3), ...TETRA.slice(1)]],
];
for (const [axis, bad] of [[0, NaN], [1, Infinity], [2, -Infinity], [0, Number.MAX_VALUE], [1, 20.000001], [2, -20.000001], [0, '1'], [1, null], [2, undefined]]) {
  const p = clone(TETRA); p[2][axis] = bad;
  badPositions.push(['coordinate ' + axis + '=' + String(bad), p]);
}
const invalidCases = [
  ...badPositions.map(([label, p]) => ['positions ' + label, { mode: 'random', positions: p, randomExtent: .5, minSeparation: .05 }]),
  ...['Manual', '', 0, null, {}].map(mode => ['mode ' + String(mode), { mode, positions: clone(TETRA), randomExtent: .5 }]),
  ...[NaN, Infinity, -Infinity, .499999, 10.000001, 0, -1, '2', null].map(randomExtent => ['extent ' + String(randomExtent), { mode: 'random', positions: clone(TETRA), randomExtent, minSeparation: .05 }]),
  ...[NaN, Infinity, -Infinity, .049999, 1.000001, 0, -1, '.35', null].map(minSeparation => ['separation ' + String(minSeparation), { mode: 'random', positions: clone(TETRA), randomExtent: .5, minSeparation }]),
];
for (const [name, options] of invalidCases) test('reject invalid ' + name + ' without any partial mutation', () => {
  const rng = counted(56), s = new Simulation({}, rng);
  s.setInitialState({ mode: 'manual', positions: clone(MANUAL), randomExtent: 3, minSeparation: .7 });
  s.reset(); move(s, 2);
  const before = s.snapshot(), calls = rng.calls, configRef = s.initialState;
  assert.throws(() => s.setInitialState(options));
  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.initialState, configRef);
  assert.equal(rng.calls, calls);
});

test('manual mode requires coordinates and rejection preserves the preset state', () => {
  const s = make(), before = s.snapshot();
  assert.throws(() => s.setInitialState({ mode: 'manual', randomExtent: 10, minSeparation: 1 }));
  assert.deepEqual(s.snapshot(), before);
});

test('input, returned config, both snapshots and lastPositions share no mutable arrays', () => {
  const s = make(), input = clone(MANUAL);
  const result = s.setInitialState({ mode: 'manual', positions: input });
  input[0][0] = 19; input[1] = [19, 19, 19]; input.push([1, 1, 1]);
  result.positions[0][0] = 18; result.positions[2] = [18, 18, 18]; result.lastPositions[0][0] = 18;
  assert.deepEqual(s.snapshotInitialState().positions, MANUAL);
  s.reset();
  const snapshot = s.snapshotInitialState(), full = s.snapshot();
  snapshot.positions[0][0] = 17; snapshot.lastPositions[1][1] = 17; snapshot.mode = 'random';
  full.initialState.positions[2][2] = 16; full.initialState.lastPositions[3][2] = 16;
  assert.deepEqual(s.snapshotInitialState().positions, MANUAL);
  assert.deepEqual(s.snapshotInitialState().lastPositions, MANUAL);
  assert.deepEqual(positions(s), MANUAL);
  move(s, 2);
  assert.notDeepEqual(positions(s), MANUAL);
  assert.deepEqual(s.snapshotInitialState().lastPositions, MANUAL);
});

for (const preset of ['source', 'figure8', 'bound']) test(preset + ' manual reset preserves exact XYZ, negatives, zero, signed zero and inclusive +/-20 bounds', () => {
  const s = make(preset);
  s.setInitialState({ mode: 'manual', positions: clone(MANUAL) });
  s.reset(); assert.deepEqual(positions(s), MANUAL); finite(s);
  assert.ok(Object.is(s.bodies[2].z, -0));
  move(s, 3); s.reset();
  assert.deepEqual(positions(s), MANUAL);
  assert.deepEqual(s.snapshotInitialState().lastPositions, MANUAL);
});

for (const preset of ['source', 'figure8', 'bound']) test(preset + ' explicit preset mode keeps seeded legacy initialization/reset/integration behavior', () => {
  const implicit = make(preset, 731), explicit = make(preset, 731);
  explicit.setInitialState({ mode: 'random', positions: clone(MANUAL), randomExtent: .5, minSeparation: 1 });
  explicit.setInitialState({ mode: 'preset' });
  for (let round = 0; round < 3; round++) {
    implicit.reset(); explicit.reset();
    assert.deepEqual(positions(explicit), positions(implicit));
    assert.deepEqual(velocities(explicit), velocities(implicit));
    assert.equal(explicit.initialEnergy, implicit.initialEnergy);
    move(implicit); move(explicit);
    assert.deepEqual(explicit.bodies.map(b => FIELDS.map(k => b[k])), implicit.bodies.map(b => FIELDS.map(k => b[k])));
  }
});

test('source preset uses exactly 12 original RNG velocities without COM subtraction', () => {
  const expectedRng = seededRandom(101), rng = counted(101), s = new Simulation({}, rng);
  assert.equal(rng.calls, 12);
  assert.deepEqual(positions(s), INITIAL_POSITIONS);
  assert.deepEqual(velocities(s), Array.from({ length: 4 }, () => Array.from({ length: 3 }, () => expectedRng() - .5)));
  s.reset(); assert.equal(rng.calls, 24);
  assert.deepEqual(velocities(s), Array.from({ length: 4 }, () => Array.from({ length: 3 }, () => expectedRng() - .5)));
});

for (const mode of ['manual', 'random']) test('custom source ' + mode + ' uses exactly 12 velocity RNG samples and does not subtract COM', () => {
  const s = make(); s.setInitialState({ mode, positions: clone(MANUAL) });
  let calls = 0;
  s.random = () => { calls++; return .8; };
  s.reset();
  assert.equal(calls, mode === 'manual' ? 12 : 3 * (1 + 256) + 12);
  assert.deepEqual(velocities(s), Array.from({ length: 4 }, () => [.8 - .5, .8 - .5, .8 - .5]));
  assert.ok(s.bodies.reduce((p, b) => p + b.mass * b.vx, 0) > 0);
});

test('seeded random XYZ is reproducible, genuinely nonplanar and has scatter variance on all three axes', () => {
  const samples = [[], [], []];
  for (let seed = 1; seed <= 64; seed++) {
    const a = make('source', seed), b = make('source', seed);
    for (const s of [a, b]) { s.setInitialState({ mode: 'random' }); s.reset(); }
    const p = positions(a); assert.deepEqual(p, positions(b)); assert.deepEqual(velocities(a), velocities(b));
    scattered(p, 2, .35, 'seed ' + seed);
    assert.ok(p.every(row => row[2] !== 0), 'not the old z=0 preset');
    const [u, v, w] = p.slice(1).map(row => row.map((x, k) => x - p[0][k]));
    const det = u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
    assert.ok(Math.abs(det) > 1e-10, 'seed ' + seed + ': tetrahedral volume');
    p.forEach(row => row.forEach((x, k) => samples[k].push(x)));
  }
  samples.forEach((values, axis) => {
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
    assert.ok(Math.abs(mean) < .3 && variance > .8 && variance < 1.8, 'axis ' + axis + ': mean=' + mean + ', variance=' + variance);
    assert.ok(values.some(x => x < -1) && values.some(x => x > 1));
  });
});

test('extent and minimum-separation inclusive endpoints work for 64 seeds including tight .5/1 packing', () => {
  for (const [extent, separation] of [[.5, 1], [.5, .05], [10, 1], [10, .05]]) for (let seed = 1; seed <= 64; seed++) {
    const s = make('source', seed);
    s.setInitialState({ mode: 'random', randomExtent: extent, minSeparation: separation }); s.reset();
    scattered(positions(s), extent, separation, 'seed ' + seed + ' extent=' + extent); finite(s);
  }
});

for (const value of [0, .5, 1]) test('degenerate RNG=' + value + ' finishes with whole-tetrahedron fallback within 256 rejection attempts', () => {
  const s = make(); s.setInitialState({ mode: 'random', randomExtent: .5, minSeparation: 1 });
  let calls = 0;
  s.random = () => { calls++; assert.ok(calls <= 783, 'fallback must terminate'); return value; };
  s.reset();
  assert.equal(calls, 3 * (1 + 256) + 12);
  assert.deepEqual(positions(s), TETRA.map(row => row.map(v => v * .5)));
  scattered(positions(s), .5, 1); finite(s);
});

for (const preset of ['figure8', 'bound']) test(preset + ' custom speeds use actual XYZ potential, unit 3D directions, mass-weighted COM and uniform kinetic cap', () => {
  const s = make(preset, 77, { mass1: 4000, mass2: 9000, mass3: 23000, fourthMass: 800 });
  const p = [[-.1, .2, -.3], [1.2, -.7, 2], [-3, .4, .5], [.7, 1.2, -2.3]];
  s.setInitialState({ mode: 'manual', positions: p });
  const expectedRng = seededRandom(912), rng = counted(912); s.random = rng;
  const masses = s.bodies.map(b => b.mass);
  const expected = p.map((row, i) => {
    const potential = p.reduce((sum, other, j) => j === i ? sum : sum + s.effectiveG * masses[j] / Math.max(s.properties.ras, Math.hypot(...row.map((v, k) => v - other[k]))), 0);
    const direction = Array.from({ length: 3 }, () => expectedRng() - .5);
    return direction.map(v => v / Math.hypot(...direction) * .45 * Math.sqrt(2 * potential));
  });
  const total = masses.reduce((a, b) => a + b, 0);
  const com = VXYZ.map((_, k) => expected.reduce((sum, v, i) => sum + masses[i] * v[k], 0) / total);
  expected.forEach(v => v.forEach((x, k) => { v[k] = x - com[k]; }));
  let potential = 0;
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) potential += s.effectiveG * masses[i] * masses[j] / Math.max(s.properties.ras, Math.hypot(...p[i].map((v, k) => v - p[j][k])));
  const kinetic = expected.reduce((sum, v, i) => sum + .5 * masses[i] * v.reduce((a, b) => a + b * b, 0), 0);
  const factor = kinetic > .35 * potential ? Math.sqrt(.35 * potential / kinetic) : 1;
  s.reset(); assert.equal(rng.calls, 12);
  velocities(s).forEach((v, i) => v.forEach((x, k) => near(x, expected[i][k] * factor, preset + ' v' + i + ',' + k)));
  zeroMomentum(s, preset); assert.ok(s.initialEnergy < 0);
});

test('demo applies kinetic cap at .35 of softened pair potential when the uncapped tetrahedron exceeds it', () => {
  const s = make('bound', 3, Object.fromEntries(MASS_KEYS.map(k => [k, 1000])));
  s.setInitialState({ mode: 'manual', positions: TETRA.map(row => row.map(v => v * .01)) });
  const values = TETRA.flat().map(v => .5 + v * .3); let index = 0;
  s.random = () => values[index++]; s.reset();
  assert.equal(index, 12); const { kinetic, potential } = energies(s);
  near(kinetic, .35 * potential, 'active softened kinetic cap');
  zeroMomentum(s, 'active cap'); assert.ok(s.initialEnergy < 0); finite(s);
});

for (const preset of ['figure8', 'bound']) test(preset + ' demo random initial diagnostics and finite-horizon integration pass 64 seeds, equal and unequal masses', () => {
  for (const properties of [{}, { mass1: 17, mass2: 7e7, mass3: 4e6, fourthMass: 999 }]) for (let seed = 1; seed <= 64; seed++) {
    const s = make(preset, seed, properties); s.setInitialState({ mode: 'random' }); s.reset();
    const label = preset + ' seed=' + seed + ' masses=' + s.bodies.map(b => b.mass).join(',');
    scattered(positions(s), 2, .35, label); zeroMomentum(s, label);
    const e = energies(s); assert.ok(e.potential > 0 && e.total < 0, label + ': initial negative energy');
    assert.ok(e.kinetic <= .46 * e.potential * (1 + 1e-12), label + ': random orbital kinetic cap');
    near(s.initialEnergy, e.total, label + ': energy diagnostic');
    move(s, 24); finite(s, label); // finite horizon only; no permanent-orbit assertion.
  }
});

for (const preset of ['source', 'figure8', 'bound']) test(preset + ' all-zero masses stay finite and ballistic; degenerate demo direction is safe', () => {
  const s = make(preset, 321, ZERO_MASSES); s.setInitialState({ mode: 'random', randomExtent: .5, minSeparation: 1 });
  s.random = () => .5; s.reset(); finite(s); assert.equal(s.initialEnergy, 0);
  if (preset !== 'source') velocities(s).flat().forEach(v => assert.ok(v === 0, 'zero speed permits signed zero'));
  s.bodies.forEach((b, i) => { b.vx = .03 * (i + 1); b.vy = -.01 * i; b.vz = .02; });
  const p = positions(s), v = velocities(s); move(s, 32);
  positions(s).forEach((row, i) => row.forEach((x, k) => near(x, p[i][k] + v[i][k] * 32 * TIME_SCALE * FIXED_FRAME * 3, 'zero masses ballistic')));
  finite(s);
});

for (const preset of ['source', 'figure8', 'bound']) test(preset + ' coincident manual positions are allowed, have zero pair force and do not crash', () => {
  const s = make(preset, 10); s.setInitialState({ mode: 'manual', positions: Array.from({ length: 4 }, () => [-.3, 0, .2]) });
  s.random = () => .5; s.reset();
  assert.deepEqual(s.computeAcceleration(s.bodies[0], s.bodies[1]), { x: 0, y: 0, z: 0 });
  move(s, 12); finite(s);
});

for (const mode of ['manual', 'random']) test(mode + ' reset preserves body/trail/buffer references, clears clocks/trails/fault, and lastPositions never follows motion', () => {
  const s = make('source', 434);
  s.setInitialState({ mode, positions: clone(MANUAL) }); s.reset();
  const bodies = [...s.bodies], trails = s.bodies.map(b => b.trail), buffers = trails.map(t => t.points);
  const initial = s.snapshotInitialState().lastPositions; move(s, 10);
  assert.equal(s.frameCount, 10); assert.equal(s.integrationSteps, 160); assert.ok(s.simulationTime > 0);
  assert.ok(trails.every(t => t.count === 10)); assert.notDeepEqual(positions(s), initial);
  assert.deepEqual(s.snapshotInitialState().lastPositions, initial);
  s.fault = 'test fault'; s.shared.rst = 1;
  assert.equal(s.stepFrame(0), true);
  assert.equal(s.frameCount, 0); assert.equal(s.integrationSteps, 0); assert.equal(s.simulationTime, 0);
  assert.equal(s.fault, null); assert.equal(s.shared.rst, 0);
  s.bodies.forEach((b, i) => { assert.equal(b, bodies[i]); assert.equal(b.trail, trails[i]); assert.equal(b.trail.points, buffers[i]); assert.equal(b.trail.count, 0); assert.equal(b.trail.head, -1); });
  const next = positions(s); assert.deepEqual(s.snapshotInitialState().lastPositions, next);
  if (mode === 'manual') assert.deepEqual(next, MANUAL); else { assert.notDeepEqual(next, initial); scattered(next, 2, .35); }
  s.reset();
  if (mode === 'manual') assert.deepEqual(positions(s), next); else assert.notDeepEqual(positions(s), next);
});

test('random minSeparation is only initialization: zero-mass integration can cross it without artificial repulsion', () => {
  const s = make('source', 81, ZERO_MASSES); s.setInitialState({ mode: 'random', minSeparation: 1 }); s.reset();
  scattered(positions(s), 2, 1);
  const a = s.bodies[0], b = s.bodies[1], p = XYZ.map(k => (a[k] + b[k]) / 2);
  const h = .25;
  for (const body of [a, b]) VXYZ.forEach((k, i) => { body[k] = (p[i] - body[XYZ[i]]) / h; });
  const before = velocities(s); s.integrate(h, s.computeCenterOfMass());
  assert.ok(Math.hypot(...XYZ.map(k => a[k] - b[k])) < 1e-10);
  assert.deepEqual(velocities(s), before); finite(s);
});

test('ordinary source random cube consumes 12 XYZ draws followed by the original 12 velocity draws', () => {
  const s = make(); s.setInitialState({ mode: 'random', randomExtent: 2, minSeparation: .35 });
  const expectedPositions = TETRA.map(row => row.map(v => v * 1.2));
  const values = [...TETRA.flat().map(v => .5 + v * .3), ...Array.from({ length: 12 }, (_, i) => (i + 1) / 20)];
  let calls = 0; s.random = () => values[calls++]; s.reset();
  assert.equal(calls, 24);
  positions(s).forEach((row, i) => row.forEach((v, k) => near(v, expectedPositions[i][k], 'cube draw')));
  assert.deepEqual(velocities(s), Array.from({ length: 4 }, (_, i) => Array.from({ length: 3 }, (_, k) => values[12 + i * 3 + k] - .5)));
});

for (const preset of ['figure8', 'bound']) test(preset + ' partially zero unequal masses have finite custom 3D initial state and integration across 64 seeds', () => {
  for (const props of [{ mass1: 0, mass2: 2000, mass3: 7e6, fourthMass: 0 }, { mass1: 0, mass2: 0, mass3: 1e6, fourthMass: 0 }]) {
    for (let seed = 1; seed <= 64; seed++) {
      const s = make(preset, seed, props); s.setInitialState({ mode: 'random' }); s.reset();
      finite(s); zeroMomentum(s, preset + ' partial-zero seed=' + seed);
      const { kinetic, potential } = energies(s);
      assert.ok(kinetic <= .46 * potential * (1 + 1e-12) + 1e-18);
      move(s, 12); finite(s);
    }
  }
});
