'use strict';
// Arbitrary-body-count regression tests: structural API, validation, trail and
// shared-state consistency, and bit-exact legacy equality for the default scene.
// Run: node tests/nbody.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Simulation, TrailRing, G, TIME_SCALE, FIXED_FRAME, INITIAL_POSITIONS,
  GOLDEN_ANGLE, RING_RADIUS, seededRandom
} = require('../physics.js');

const STATE = ['x', 'y', 'z', 'vx', 'vy', 'vz'];
const MASS_KEYS = ['mass1', 'mass2', 'mass3', 'fourthMass'];
const COLOR_KEYS = ['color1', 'color2', 'color3', 'color4'];
const FRAME = FIXED_FRAME;

function bodyState(sim) { return sim.bodies.map(b => STATE.map(k => b[k])); }
function assertExact(actual, expected, label) {
  assert.equal(actual.length, expected.length, (label || '') + ': body count');
  for (let i = 0; i < actual.length; i++) for (let k = 0; k < actual[i].length; k++)
    assert.equal(actual[i][k], expected[i][k], (label || '') + ': body ' + i + ' ' + STATE[k]);
}
function near(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= (tolerance === undefined ? 1e-12 : tolerance),
    (label || '') + ': ' + actual + ' vs ' + expected);
}
function counting(base) { const f = () => { f.calls++; return base(); }; f.calls = 0; return f; }
function recording(seed) {
  const gen = seededRandom(seed); const f = () => { const v = gen(); f.values.push(v); return v; };
  f.values = []; return f;
}

test('default scene exposes the frozen four-body shape', () => {
  const sim = new Simulation({}, seededRandom(1));
  assert.equal(sim.bodyCount, 4);
  assert.deepEqual(sim.bodies.map(b => b.id), [1, 2, 3, 4]);
  assert.deepEqual(sim.bodies.map(b => b.name), ['恒星 A', '恒星 B', '恒星 C', '行星 D']);
  assert.deepEqual(sim.bodies.map(b => b.constrained), [false, false, false, true]);
  assert.deepEqual(sim.bodies.map(b => b.visualScale), [1, 1, 1, 1]);
  assert.deepEqual(sim.bodies.map(b => b.held), [false, false, false, false]);
  assert.deepEqual(sim.roles, { starIndices: [0, 1, 2], planetIndices: [3], planetIndex: 3 });
  for (let i = 0; i < 4; i++) {
    const body = sim.bodies[i];
    assert.ok(body.trail instanceof TrailRing);
    assert.equal(body.trail.capacity, sim.properties.trailLength);
    assert.equal(body.trail.count, 0);
    assert.equal(body.mass, sim.properties[MASS_KEYS[i]]);
    assert.deepEqual(body.color, sim.properties[COLOR_KEYS[i]]);
  }
  assert.ok(sim.acceleration instanceof Float64Array);
  assert.equal(sim.acceleration.length, 12);
  assert.equal(sim.rollbackState.length, 24);
});

test('addBody defaults and explicit options', () => {
  const sim = new Simulation({}, seededRandom(1));
  const emptyAcceleration = sim.acceleration, emptyRollback = sim.rollbackState;
  const index = sim.addBody();
  assert.equal(index, 4);
  assert.equal(sim.bodyCount, 5);
  const body = sim.bodies[4];
  assert.deepEqual([body.x, body.y, body.z, body.vx, body.vy, body.vz], [0, 0, 0, 0, 0, 0]);
  assert.equal(body.mass, 1e5);
  assert.deepEqual(body.color, [0.6, 0.7, 0.95]);
  assert.equal(body.name, '恒星 5');
  assert.equal(body.constrained, false);
  assert.equal(body.visualScale, 1);
  assert.equal(body.held, false);
  assert.equal(body.id, 5);
  assert.ok(body.trail instanceof TrailRing);
  assert.equal(body.trail.capacity, 200);
  assert.equal(body.trail.count, 0);
  // Buffers are reallocated from bodyCount; every shared coordinate exists and is finite.
  assert.notEqual(sim.acceleration, emptyAcceleration);
  assert.equal(sim.acceleration.length, 15);
  assert.equal(sim.rollbackState.length, 30);
  for (const key of ['xx5', 'yy5', 'zz5']) assert.ok(Number.isFinite(sim.shared[key]), key + ' finite');
  assert.equal(sim.snapshot().bodies.length, 5);
  assert.equal(sim.stepFrame(FRAME, 2), true);
  assert.ok(sim.bodies.every(b => STATE.every(k => Number.isFinite(b[k]))));
  const second = sim.addBody({ x: 1.5, y: -2, z: 3, vx: -1, vy: 0.5, vz: 0, mass: 42,
    color: [0.1, 0.2, 0.3], name: 'X', constrained: true, visualScale: 2.5 });
  assert.equal(second, 5);
  const added = sim.bodies[5];
  assert.deepEqual([added.x, added.y, added.z, added.vx, added.vy, added.vz], [1.5, -2, 3, -1, 0.5, 0]);
  assert.equal(added.mass, 42);
  assert.deepEqual(added.color, [0.1, 0.2, 0.3]);
  assert.equal(added.name, 'X');
  assert.equal(added.constrained, true);
  assert.equal(added.visualScale, 2.5);
  assert.equal(added.trail.capacity, sim.properties.trailLength);
  // Returning to four bodies restores the exact legacy buffer sizes.
  sim.removeBody(5); sim.removeBody(4);
  assert.equal(sim.bodyCount, 4);
  assert.equal(sim.acceleration.length, 12);
  assert.equal(sim.rollbackState.length, 24);
  assert.equal('xx5' in sim.shared, false);
  assert.equal('yy5' in sim.shared, false);
  assert.equal('zz5' in sim.shared, false);
});

test('addBody validation messages and clamping', () => {
  const sim = new Simulation({}, seededRandom(1));
  for (const key of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'mass', 'visualScale'])
    assert.throws(() => sim.addBody({ [key]: NaN }), new RegExp('Body property must be finite: ' + key));
  assert.throws(() => sim.addBody({ color: [0, NaN, 1] }), /Body property must be finite: color/);
  assert.throws(() => sim.addBody({ x: 20.5 }), /Body positions must lie within \[-20, 20\]/);
  assert.throws(() => sim.addBody({ z: -20.0001 }), /Body positions must lie within \[-20, 20\]/);
  assert.throws(() => sim.addBody({ vy: 21 }), /Body velocities must lie within \[-20, 20\]/);
  assert.throws(() => sim.addBody({ vx: -20.5 }), /Body velocities must lie within \[-20, 20\]/);
  assert.throws(() => sim.addBody({ color: [0, 1] }), /Invalid RGB color/);
  assert.throws(() => sim.addBody({ name: '' }), /Body name must be a non-empty string/);
  assert.equal(sim.bodyCount, 4, 'rejected adds must not change the scene');
  const heavy = sim.addBody({ mass: 1e12 });
  assert.equal(sim.bodies[heavy].mass, 1e8);
  const negative = sim.addBody({ mass: -5 });
  assert.equal(sim.bodies[negative].mass, 0);
  const saturated = sim.addBody({ color: [5, -1, 0.25], visualScale: 9 });
  assert.deepEqual(sim.bodies[saturated].color, [1, 0, 0.25]);
  assert.equal(sim.bodies[saturated].visualScale, 4);
  const tiny = sim.addBody({ visualScale: 0.01 });
  assert.equal(sim.bodies[tiny].visualScale, 0.25);
  const edge = sim.addBody({ x: 20, y: -20, vx: 20, vz: -20 });
  assert.deepEqual([sim.bodies[edge].x, sim.bodies[edge].y, sim.bodies[edge].vx, sim.bodies[edge].vz], [20, -20, 20, -20]);
});

test('addBodies places a deterministic ring and consumes no random()', () => {
  const random = counting(seededRandom(2));
  const sim = new Simulation({}, random);
  const drawsBefore = random.calls;
  const centre = sim.computeCenterOfMass();
  const totalMass = sim.bodies.reduce((sum, b) => sum + b.mass, 0);
  const speed = Math.sqrt(sim.effectiveG * totalMass / RING_RADIUS);
  const indices = sim.addBodies(3);
  assert.equal(random.calls, drawsBefore, 'addBodies must not consume random()');
  assert.deepEqual(indices, [4, 5, 6]);
  for (let k = 0; k < 3; k++) {
    const angle = (k + 0.5) * 2 * Math.PI / 3 + GOLDEN_ANGLE * 4;
    const body = sim.bodies[4 + k];
    near(body.x, centre.x + RING_RADIUS * Math.cos(angle), 1e-12, 'ring x ' + k);
    assert.equal(body.y, 0);
    near(body.z, centre.z + RING_RADIUS * Math.sin(angle), 1e-12, 'ring z ' + k);
    near(body.vx, -Math.sin(angle) * speed, 1e-12, 'ring vx ' + k);
    assert.equal(body.vy, 0, 'ring velocity must stay in the XZ placement plane');
    near(body.vz, Math.cos(angle) * speed, 1e-12, 'ring vz ' + k);
    // A ring body has to start on a true circular orbit: v perpendicular to r.
    // A ring body has to start on a true circular orbit: v perpendicular to r. The
    // orbit centre is the pre-existing centre of mass (not the origin), so r must be
    // measured from 'centre' or the tiny COM offset shows up as a fake 1.7e-9 bias.
    near((body.x - centre.x) * body.vx + (body.z - centre.z) * body.vz, 0, 1e-12, 'ring v dot r ' + k);
    assert.equal(body.mass, 1e5);
  }
  // radius override and circular: false
  const still = sim.addBodies(2, { radius: 5, circular: false });
  for (const index of still) {
    const body = sim.bodies[index];
    const com = centre;   // pre-existing centre of mass of the four legacy bodies
    near(Math.hypot(body.x - com.x, body.z - com.z), 5, 1e-9, 'radius override');
    assert.deepEqual([body.vx, body.vy, body.vz], [0, 0, 0]);
  }
  // Two independent sims with different RNGs place identical rings.
  const a = new Simulation({}, seededRandom(3)).addBodies(4);
  const b = new Simulation({}, () => 0.9).addBodies(4);
  assert.deepEqual(a, b);
});

test('observable presets put extra bodies on a coplanar circular ring', () => {
  const sim = new Simulation({}, seededRandom(11), { preset: 'figure8', gravityMultiplier: 10000 });
  sim.addBodies(3);
  sim.placeExtraBodiesOnRing();          // called by initializeObservableOrbit() in production
  const totalMass = sim.bodies.slice(0, 4).reduce((sum, b) => sum + b.mass, 0);
  const speed = Math.sqrt(sim.effectiveG * totalMass / RING_RADIUS);
  assert.equal(sim.bodies.length, 7);
  for (let i = 4; i < sim.bodies.length; i++) {
    const body = sim.bodies[i], angle = GOLDEN_ANGLE * (i + 1);
    near(body.x, RING_RADIUS * Math.cos(angle), 1e-12, 'observable ring x');
    assert.equal(body.y, 0, 'observable ring lies in the XZ plane');
    near(body.z, RING_RADIUS * Math.sin(angle), 1e-12, 'observable ring z');
    assert.equal(body.vy, 0, 'observable ring velocity stays in the XZ placement plane');
    near(body.vx, -Math.sin(angle) * speed, 1e-12, 'observable ring vx');
    near(body.vz, Math.cos(angle) * speed, 1e-12, 'observable ring vz');
    // Coplanar circular start: r (from the ring centre, here the origin) perpendicular to v.
    near(body.x * body.vx + body.z * body.vz, 0, 1e-12, 'observable ring v dot r');
  }
});

test('addBodies template passthrough and count validation', () => {
  const sim = new Simulation({}, seededRandom(4));
  const indices = sim.addBodies(2, { mass: 7, color: [0, 1, 0], constrained: true, visualScale: 3, radius: 1.5 });
  for (const index of indices) {
    const body = sim.bodies[index];
    assert.equal(body.mass, 7);
    assert.deepEqual(body.color, [0, 1, 0]);
    assert.equal(body.constrained, true);
    assert.equal(body.visualScale, 3);
    assert.match(body.name, /^恒星 /);
  }
  assert.throws(() => sim.addBodies(0), /Body count must be an integer/);
  assert.throws(() => sim.addBodies(65), /Body count must be an integer/);
  assert.throws(() => sim.addBodies(2.5), /Body count must be an integer/);
  assert.throws(() => sim.addBodies(1, { radius: Number.NaN }), /Body property must be finite: radius/);
  assert.equal(sim.bodyCount, 6);
  const before = sim.bodyCount;
  assert.throws(() => sim.addBodies(1, { x: 99 }));
  assert.equal(sim.bodyCount, before, 'a rejected ring body leaves no partial scene');
});

test('removeBody validation and other trails are untouched', () => {
  const sim = new Simulation({ trailen: true, trailLength: 40 }, seededRandom(5));
  for (let i = 0; i < 15; i++) sim.stepFrame(FRAME, 2);
  const trails = sim.bodies.map(b => b.trail), buffers = trails.map(t => t.points);
  const samples = trails.map(t => [t.points[0], t.points[1], t.points[2]]);
  const counts = trails.map(t => t.count);
  const added = sim.addBodies(2);
  for (let i = 0; i < 5; i++) sim.stepFrame(FRAME, 2);
  assert.equal(sim.removeBody(added[0]), true);
  assert.equal(sim.bodyCount, 5);
  for (let i = 0; i < 4; i++) {
    assert.equal(sim.bodies[i].trail, trails[i], 'trail object identity');
    assert.equal(sim.bodies[i].trail.points, buffers[i], 'trail buffer identity');
    assert.equal(sim.bodies[i].trail.count, counts[i] + 5, 'trail sample count');
    assert.deepEqual([buffers[i][0], buffers[i][1], buffers[i][2]], samples[i], 'oldest sample untouched');
  }
  assert.throws(() => sim.removeBody(-1), /Body index out of range/);
  assert.throws(() => sim.removeBody(5), /Body index out of range/);
  assert.throws(() => sim.removeBody(1.5), /Body index out of range/);
  const solo = new Simulation({}, seededRandom(5));
  while (solo.bodyCount > 1) solo.removeBody(solo.bodyCount - 1);
  assert.equal(solo.bodyCount, 1);
  assert.throws(() => solo.removeBody(0), /Cannot remove the last remaining body/);
});

test('removeBody shifts the property mirrors down', () => {
  const sim = new Simulation({}, seededRandom(6));
  sim.setBody(0, { mass: 11 }); sim.setBody(1, { mass: 22 });
  sim.setBody(2, { mass: 33 }); sim.setBody(3, { mass: 44 });
  assert.deepEqual(MASS_KEYS.map(k => sim.properties[k]), [11, 22, 33, 44]);
  assert.deepEqual(COLOR_KEYS.map(k => sim.properties[k]), sim.bodies.map(b => b.color));
  sim.removeBody(0);
  assert.equal(sim.bodyCount, 3);
  assert.deepEqual(MASS_KEYS.map(k => sim.properties[k]), [22, 33, 44, 44],
    'survivors shift down; the now-missing fourth slot keeps its last value');
  sim.setProperty('mass2', 555);
  assert.equal(sim.bodies[1].mass, 555);
  sim.reset();
  assert.equal(sim.bodies[1].mass, 555, 'setProperty survives reset');
  assert.equal(sim.bodyCount, 3, 'no bodies are created by property writes');
});

test('setBody validates keys, clamps, is atomic and returns the body', () => {
  const sim = new Simulation({}, seededRandom(7));
  const returned = sim.setBody(1, { mass: -3, color: [5, -1, 0.5], name: 'Z', constrained: true,
    visualScale: 9, x: 1, y: 2, z: 3, vx: -0.5, vy: 0, vz: 0.25 });
  assert.equal(returned, sim.bodies[1]);
  assert.equal(returned.mass, 0);
  assert.deepEqual(returned.color, [1, 0, 0.5]);
  assert.equal(returned.name, 'Z');
  assert.equal(returned.constrained, true);
  assert.equal(returned.visualScale, 4);
  assert.deepEqual([returned.x, returned.y, returned.z], [1, 2, 3]);
  assert.deepEqual([returned.vx, returned.vy, returned.vz], [-0.5, 0, 0.25]);
  assert.equal(sim.properties.mass2, 0, 'mirror follows the body');
  assert.deepEqual(sim.properties.color2, [1, 0, 0.5]);
  assert.throws(() => sim.setBody(1, { mass: 77, bogus: 1 }), /Unknown body property: bogus/);
  assert.equal(sim.bodies[1].mass, 0, 'rejected patch must not mutate');
  assert.throws(() => sim.setBody(1, { mass: 77, x: 25 }), /Body positions must lie within \[-20, 20\]/);
  assert.equal(sim.bodies[1].mass, 0, 'validation happens before mutation');
  assert.throws(() => sim.setBody(1, { mass: 77, vy: -21 }), /Body velocities must lie within \[-20, 20\]/);
  assert.equal(sim.bodies[1].mass, 0);
  assert.throws(() => sim.setBody(4, { mass: 1 }), /Body index out of range/);
  assert.throws(() => sim.setBody(1.5, { mass: 1 }), /Body index out of range/);
});

test('roles tracks the constrained flags', () => {
  const sim = new Simulation({}, seededRandom(8));
  assert.deepEqual(sim.roles, { starIndices: [0, 1, 2], planetIndices: [3], planetIndex: 3 });
  sim.setBody(0, { constrained: true });
  assert.deepEqual(sim.roles, { starIndices: [1, 2], planetIndices: [0, 3], planetIndex: 0 });
  sim.setBody(3, { constrained: false });
  assert.deepEqual(sim.roles, { starIndices: [1, 2, 3], planetIndices: [0], planetIndex: 0 });
  sim.setBody(0, { constrained: false });
  assert.deepEqual(sim.roles, { starIndices: [0, 1, 2, 3], planetIndices: [], planetIndex: -1 });
  sim.addBody({ constrained: true });
  assert.deepEqual(sim.roles, { starIndices: [0, 1, 2, 3], planetIndices: [4], planetIndex: 4 });
});

test('holdBody freezes a body during stepFrame', () => {
  const sim = new Simulation({}, seededRandom(9));
  for (let i = 0; i < 5; i++) sim.stepFrame(FRAME, 2);
  const frozen = sim.bodies[1];
  const held = sim.holdBody(1);
  assert.equal(held, frozen);
  assert.equal(held.held, true);
  const before = STATE.map(k => frozen[k]);
  const otherBefore = STATE.map(k => sim.bodies[0][k]);
  for (let i = 0; i < 60; i++) assert.equal(sim.stepFrame(FRAME, 2), true);
  assert.deepEqual(STATE.map(k => frozen[k]), before, 'held body must not drift or gain velocity');
  const moved = Math.hypot(...['x', 'y', 'z'].map((k, i) => sim.bodies[0][k] - otherBefore[i]));
  assert.ok(moved > 1e-6, 'the other bodies keep moving (' + moved + ')');
  assert.equal(sim.holdBody(1, false).held, false);
  const afterRelease = STATE.map(k => frozen[k]);
  for (let i = 0; i < 10; i++) sim.stepFrame(FRAME, 2);
  assert.notDeepEqual(STATE.map(k => frozen[k]), afterRelease, 'a released body moves again');
  assert.throws(() => sim.holdBody(9), /Body index out of range/);
});

test('releaseBody clamps velocity and rejects non-finite components', () => {
  const sim = new Simulation({}, seededRandom(10));
  sim.holdBody(2);
  const body = sim.releaseBody(2, { vx: 50, vy: -50, vz: 0.25 });
  assert.equal(body, sim.bodies[2]);
  assert.deepEqual([body.vx, body.vy, body.vz], [20, -20, 0.25]);
  assert.equal(body.held, false);
  sim.holdBody(2);
  const kept = [body.vx, body.vy, body.vz, body.held];
  assert.throws(() => sim.releaseBody(2, { vx: Number.NaN }), /Body velocity must be finite/);
  assert.throws(() => sim.releaseBody(2, { vz: Infinity }), /Body velocity must be finite/);
  assert.deepEqual([body.vx, body.vy, body.vz, body.held], kept, 'rejected release must not mutate');
  assert.equal(sim.releaseBody(2).held, false, 'release without velocity only clears the flag');
  assert.deepEqual([body.vx, body.vy, body.vz], [kept[0], kept[1], kept[2]]);
  assert.throws(() => sim.releaseBody(9), /Body index out of range/);
});

test('reset persists a custom body set and keeps the legacy twelve draws first', () => {
  const legacyRandom = recording(11);
  const legacy = new Simulation({}, legacyRandom);
  legacyRandom.values.length = 0;      // compare reset against reset: both streams sit at draw 13
  legacy.reset();
  assert.ok(legacyRandom.values.length >= 15, 'the legacy four-body reset draws twelve velocities, then the planet start');
  const sixRandom = recording(11);
  const sim = new Simulation({}, sixRandom);
  sim.addBodies(2);
  sim.setBody(4, { name: 'custom-four', mass: 12345, constrained: true, visualScale: 2 });
  sixRandom.values.length = 0;
  sim.reset();
  assert.ok(sixRandom.values.length >= 20, 'three velocity draws per body, then the planet start');
  for (let i = 0; i < 12; i++)
    assert.equal(sixRandom.values[i], legacyRandom.values[i], 'legacy draw ' + i + ' must not move');
  assert.equal(sim.bodyCount, 6);
  assert.equal(sim.bodies[4].name, 'custom-four');
  assert.equal(sim.bodies[4].mass, 12345);
  assert.equal(sim.bodies[4].constrained, true);
  assert.equal(sim.bodies[4].visualScale, 2);
  assert.deepEqual(sim.bodies.slice(0, 3).map(b => [b.x, b.y, b.z]), INITIAL_POSITIONS.slice(0, 3));
  assert.ok(Math.hypot(sim.bodies[3].x, sim.bodies[3].y, sim.bodies[3].z) >= 1.9, 'planet start is sampled outside the star triangle');
  assert.notDeepEqual([sim.bodies[3].x, sim.bodies[3].y, sim.bodies[3].z], INITIAL_POSITIONS[3]);
  for (let i = 4; i < 6; i++) {
    const angle = GOLDEN_ANGLE * (i + 1);
    near(sim.bodies[i].x, RING_RADIUS * Math.cos(angle), 1e-12, 'reset ring x');
    assert.equal(sim.bodies[i].y, 0);
    near(sim.bodies[i].z, RING_RADIUS * Math.sin(angle), 1e-12, 'reset ring z');
  }
  for (let i = 0; i < 6; i++) assert.equal(sim.bodies[i].vx, sixRandom.values[i * 3] - 0.5);
  assert.equal(legacy.bodyCount, 4);
});

test('reset keeps body, trail and buffer identity for N bodies', () => {
  const sim = new Simulation({}, seededRandom(12));
  sim.addBodies(3);
  for (let i = 0; i < 7; i++) sim.stepFrame(FRAME, 2);
  const bodies = sim.bodies.slice();
  const trails = bodies.map(b => b.trail);
  const buffers = trails.map(t => t.points);
  sim.reset();
  for (let i = 0; i < sim.bodyCount; i++) {
    assert.equal(sim.bodies[i], bodies[i]);
    assert.equal(sim.bodies[i].trail, trails[i]);
    assert.equal(sim.bodies[i].trail.points, buffers[i]);
    assert.equal(sim.bodies[i].trail.count, 0);
    assert.equal(sim.bodies[i].trail.head, -1);
  }
});

test('resetToDefaultBodies restores the legacy four bit-exactly', () => {
  const properties = { mass1: 7e5, fourthMass: 3, kSoft: 3.1, DD: 6 };
  const constant = () => 0.25;
  const sim = new Simulation(properties, constant);
  sim.addBodies(2, { mass: 5e4 });
  sim.setBody(5, { color: [0, 1, 0], constrained: true });
  for (let i = 0; i < 20; i++) sim.stepFrame(FRAME, 2);
  assert.equal(sim.resetToDefaultBodies(), 4);
  assert.equal(sim.bodyCount, 4);
  assert.deepEqual(sim.bodies.map(b => b.id), [1, 2, 3, 4]);
  assert.deepEqual(sim.bodies.map(b => b.name), ['恒星 A', '恒星 B', '恒星 C', '行星 D']);
  assert.deepEqual(sim.bodies.map(b => b.constrained), [false, false, false, true]);
  assert.deepEqual(sim.bodies.map(b => b.mass), [properties.mass1, 1e6, 1e6, properties.fourthMass]);
  assert.deepEqual(sim.bodies.map(b => b.visualScale), [1, 1, 1, 1]);
  assert.deepEqual(sim.bodies.map(b => b.trail.count), [0, 0, 0, 0]);
  const fresh = new Simulation(properties, constant);
  for (let i = 0; i < 150; i++) {
    assert.equal(sim.stepFrame(FRAME, 2), true);
    assert.equal(fresh.stepFrame(FRAME, 2), true);
  }
  assertExact(bodyState(sim), bodyState(fresh), 'legacy four after resetToDefaultBodies');
  assert.deepEqual(sim.shared, fresh.shared);
});

test('bit-exact legacy equality after structural churn', () => {
  const properties = { mass1: 4e5, mass2: 2e5, kSoft: 2.2, exy: 1.4 };
  const constant = () => 0.4;
  const sim = new Simulation(properties, constant);
  const added = sim.addBodies(3, { mass: 9e3 });
  sim.setBody(added[2], { name: 'temp', constrained: true });
  for (let i = 0; i < 25; i++) sim.stepFrame(FRAME, 2);
  sim.holdBody(added[0]);
  sim.stepFrame(FRAME, 3);
  sim.releaseBody(added[0], { vx: 0.3, vy: -0.2 });
  sim.removeBody(added[2]);
  sim.removeBody(added[1]);
  sim.removeBody(added[0]);
  assert.equal(sim.bodyCount, 4);
  sim.reset();
  const fresh = new Simulation(properties, constant);
  for (let i = 0; i < 120; i++) {
    assert.equal(sim.stepFrame(FRAME, 2), true);
    assert.equal(fresh.stepFrame(FRAME, 2), true);
  }
  assertExact(bodyState(sim), bodyState(fresh), 'legacy four after churn');
  assert.deepEqual(sim.shared, fresh.shared);
  assert.deepEqual(sim.bodies.map(b => b.held), [false, false, false, false]);
});

test('TrailRing capacity follows trailLength for added bodies', () => {
  const sim = new Simulation({ trailLength: 60 }, seededRandom(13));
  const index = sim.addBody();
  assert.equal(sim.bodies[index].trail.capacity, 60);
  assert.equal(sim.bodies[index].trail.points.length, 180);
  sim.setProperty('trailLength', 120);
  assert.equal(sim.properties.trailLength, 120);
  for (const body of sim.bodies) {
    assert.equal(body.trail.capacity, 120);
    assert.equal(body.trail.points.length, 360);
  }
  for (let i = 0; i < 140; i++) sim.stepFrame(FRAME, 2);
  for (const body of sim.bodies) assert.equal(body.trail.count, 120, 'ring caps at capacity');
});

test('snapshot and updateShared stay consistent for seven bodies', () => {
  const sim = new Simulation({ trailen: false }, seededRandom(14));
  sim.addBodies(3);
  assert.equal(sim.bodyCount, 7);
  for (let i = 0; i < 10; i++) assert.equal(sim.stepFrame(FRAME, 2), true);
  const snapshot = sim.snapshot();
  assert.equal(snapshot.bodies.length, 7);
  assert.equal(snapshot.properties.relativity, false);
  assert.equal(snapshot.properties.lightSpeed, 10);
  assert.equal(snapshot.shared.gj, 0);
  for (let i = 0; i < 7; i++) {
    const body = sim.bodies[i], entry = snapshot.bodies[i];
    assert.equal(entry.id, body.id);
    assert.equal(entry.name, body.name);
    assert.equal(entry.constrained, body.constrained);
    assert.equal(entry.held, body.held);
    assert.equal(entry.visualScale, body.visualScale);
    assert.equal(entry.trailCount, body.trail.count);
    near(sim.shared['xx' + (i + 1)], body.x - sim.center.x, 1e-12, 'shared xx' + (i + 1));
    near(sim.shared['yy' + (i + 1)], body.y - sim.center.y, 1e-12, 'shared yy' + (i + 1));
    near(sim.shared['zz' + (i + 1)], body.z - sim.center.z, 1e-12, 'shared zz' + (i + 1));
  }
  snapshot.bodies[0].x = 123;
  snapshot.properties.mass1 = 0;
  assert.notEqual(sim.bodies[0].x, 123);
  assert.equal(sim.properties.mass1, 1e6);
});

test('setInitialState generalises to the body count', () => {
  const sim = new Simulation({}, () => 0.5);
  sim.addBody();
  assert.equal(sim.bodyCount, 5);
  const five = [[0, 0, 0], [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0]];
  sim.setInitialState({ mode: 'manual', positions: five });
  sim.reset();
  assert.deepEqual(sim.bodies.map(b => [b.x, b.y, b.z]), five);
  assert.equal(sim.lastInitialPositions.length, 5);
  sim.setInitialState({ mode: 'manual', positions: INITIAL_POSITIONS.map(p => p.slice()) });
  sim.reset();
  assert.deepEqual(sim.bodies.slice(0, 4).map(b => [b.x, b.y, b.z]), INITIAL_POSITIONS);
  assert.ok(Number.isFinite(sim.bodies[4].x) && Math.abs(sim.bodies[4].x) <= 20);
  assert.throws(() => sim.setInitialState({ mode: 'manual', positions: five.slice(0, 3) }),
    /Initial positions must match the body count with finite XYZ triples within \[-20, 20\]/);
  assert.throws(() => sim.setInitialState({ mode: 'manual', positions: five.concat([[0, 0, 0]]) }),
    /Initial positions must match the body count with finite XYZ triples within \[-20, 20\]/);
  assert.throws(() => sim.setInitialState({ mode: 'manual', positions: [[0, 0, 0], [1, 1, 0], [-1, 1, 0], [1, -1, 0], [30, 0, 0]] }),
    /Initial positions must match the body count with finite XYZ triples within \[-20, 20\]/);
});

test('random initialization terminates for N bodies with a degenerate RNG', () => {
  const sim = new Simulation({}, () => 0);
  sim.addBodies(2);
  sim.setInitialState({ mode: 'random', randomExtent: 2, minSeparation: 0.35 });
  sim.reset();
  assert.equal(sim.bodyCount, 6);
  for (const body of sim.bodies) {
    for (const key of ['x', 'y', 'z']) {
      assert.ok(Number.isFinite(body[key]), key + ' finite');
      assert.ok(Math.abs(body[key]) <= 2, key + ' inside the random extent');
    }
  }
});
