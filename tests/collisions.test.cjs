'use strict';
// Collision / merger regressions: completely inelastic merge with exact mass and
// linear-momentum conservation, the black-hole compactness threshold, and the
// zero-mass / collisions:false bypasses that keep the integrator suites valid.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Simulation, seededRandom, FIXED_FRAME } = require('../physics.js');

const makeSim = (properties = {}) => new Simulation({ ras: .06, ...properties }, seededRandom(7), { preset: 'figure8', gravityMultiplier: 10000 });
const isolate = sim => { sim.setBody(2, { x: 19, y: 0, z: 0 }); sim.setBody(3, { x: 19, y: 19, z: 0 }); };

test('two touching stars merge: mass adds, position is the centre of mass, momentum is exact', () => {
  const sim = makeSim(); isolate(sim);
  sim.setBody(0, { x: 0, y: 0, z: 0, vx: 0.8, vy: 0, vz: 0, mass: 1e6, visualScale: 1 });
  sim.setBody(1, { x: 0.02, y: 0, z: 0, vx: -0.4, vy: 0, vz: 0, mass: 2e6, visualScale: 1 });
  const px = 1e6 * 0.8 + 2e6 * -0.4;
  const x0 = (1e6 * 0 + 2e6 * 0.02) / 3e6;
  const before = sim.bodies.length;
  assert.equal(sim.resolveCollisions(), 1);
  assert.equal(sim.bodies.length, before - 1);
  const merged = sim.bodies[0];
  assert.equal(merged.mass, 3e6);
  assert.ok(Math.abs(merged.x - x0) < 1e-9, 'centre of mass x=' + merged.x);
  assert.ok(Math.abs(merged.mass * merged.vx - px) < 1e-9, 'momentum=' + merged.mass * merged.vx + ' expected ' + px);
  assert.ok(merged.visualScale > 1, 'volume-merged radius should grow: ' + merged.visualScale);
  const events = sim.takeCollisionEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'merge');
  assert.deepEqual(sim.takeCollisionEvents(), []);
});

test('stepFrame runs the collision pass after integrating a frame', () => {
  const sim = makeSim(); isolate(sim);
  sim.setBody(0, { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 1, visualScale: 1 });
  sim.setBody(1, { x: 0.02, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 1, visualScale: 1 });
  assert.equal(sim.stepFrame(FIXED_FRAME, 1), true);
  assert.equal(sim.bodies.length, 3);
  assert.equal(sim.takeCollisionEvents().length, 1);
});

test('merging a very compact pair collapses into a black hole with a shrunken visual radius', () => {
  const sim = makeSim(); isolate(sim);
  sim.setBody(0, { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 1e8, visualScale: .25 });
  sim.setBody(1, { x: 0.004, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 1e8, visualScale: .25 });
  assert.equal(sim.resolveCollisions(), 1);
  const hole = sim.bodies[0];
  assert.equal(hole.blackHole, true);
  assert.equal(hole.mass, 2e8);
  assert.ok(hole.visualScale < .5, 'collapsed radius should shrink, got ' + hole.visualScale);
  assert.match(hole.name, /^黑洞 /);
  assert.equal(sim.takeCollisionEvents()[0].kind, 'blackhole');
  assert.equal(sim.snapshot().bodies[0].blackHole, true);
});

test('massless test particles pass through each other instead of merging', () => {
  const sim = makeSim({ mass1: 0, mass2: 0, mass3: 0, fourthMass: 0 }); isolate(sim);
  sim.setBody(0, { x: 0, y: 0, z: 0 });
  sim.setBody(1, { x: 1e-6, y: 0, z: 0 });
  assert.equal(sim.resolveCollisions(), 0);
  assert.equal(sim.bodies.length, 4);
});

test('collisions:false fully restores the legacy multi-body path', () => {
  const sim = makeSim({ collisions: false }); isolate(sim);
  sim.setBody(0, { x: 0, y: 0, z: 0, mass: 1e6 });
  sim.setBody(1, { x: 0.001, y: 0, z: 0, mass: 1e6 });
  assert.equal(sim.resolveCollisions(), 0);
  assert.equal(sim.bodies.length, 4);
  assert.deepEqual(sim.takeCollisionEvents(), []);
});

test('collisions property round-trips through setProperty', () => {
  const sim = makeSim();
  assert.equal(sim.properties.collisions, true);
  sim.setProperty('collisions', false);
  assert.equal(sim.properties.collisions, false);
  sim.setProperty('collisions', true);
  assert.equal(sim.properties.collisions, true);
});

test('a star absorbs a constrained planet inside the collision radius and keeps its identity', () => {
  const sim = makeSim(); isolate(sim);
  sim.setBody(0, { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 5e6, visualScale: 1 });
  sim.setBody(3, { x: 0.01, y: 0, z: 0, vx: 0.3, vy: 0, vz: 0, mass: 10, visualScale: .5 });
  const starName = sim.bodies[0].name;
  const px = 5e6 * 0 + 10 * 0.3;
  assert.equal(sim.resolveCollisions(), 1);
  assert.equal(sim.bodies.length, 3);
  const star = sim.bodies[0];
  assert.equal(star.constrained, false);
  assert.equal(star.name, starName);
  assert.equal(star.mass, 5e6 + 10);
  assert.ok(Math.abs(star.mass * star.vx - px) < 1e-9);
  const event = sim.takeCollisionEvents()[0];
  assert.equal(event.swallowed, true);
  assert.equal(event.planetName, '行星 D');
  assert.equal(event.starName, starName);
  assert.equal(sim.roles.planetIndex, -1);
});

test('the star still survives when the constrained planet has the lower array index', () => {
  const sim = makeSim(); isolate(sim);
  sim.setBody(0, { x: 19, y: 5, z: 0 });
  sim.setBody(3, { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 10, visualScale: .5 });
  const extra = sim.addBody({ x: 0.01, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 5e6, color: [1, 1, 1], name: '吸收星' });
  const name = sim.bodies[extra].name;
  assert.equal(sim.resolveCollisions(), 1);
  const survivor = sim.bodies.find(b => b.name === name);
  assert.ok(survivor, 'the star should survive and keep its name');
  assert.equal(survivor.constrained, false);
  assert.equal(survivor.mass, 5e6 + 10);
  assert.equal(sim.roles.planetIndex, -1);
});
