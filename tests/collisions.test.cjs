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
  const starId = sim.bodies[0].id, planetId = sim.bodies[3].id;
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
  assert.equal(event.starId, starId);
  assert.equal(event.planetId, planetId);
  assert.equal(event.affectsObservedPlanet, true);
  assert.equal(sim.roles.planetIndex, -1);
});

const totals = sim => sim.bodies.reduce((sum, body) => {
  sum.mass += body.mass;
  for (const axis of ['x', 'y', 'z']) {
    sum[axis] += body.mass * body[axis];
    sum['v' + axis] += body.mass * body['v' + axis];
  }
  return sum;
}, { mass: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 });
const assertConserved = (before, after) => {
  for (const field of Object.keys(before)) {
    assert.ok(Math.abs(before[field] - after[field]) <= 1e-10 * Math.max(1, Math.abs(before[field])), field + ' is conserved');
  }
};
const tidalScene = (blackHole = false) => {
  const sim = makeSim({ ky: 0 });
  sim.setDynamics({ gravityMultiplier: 1 });
  sim.setBody(0, { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 1000, visualScale: 1, blackHole });
  sim.setBody(1, { x: -19, y: 0, z: 0, mass: 0 });
  sim.setBody(2, { x: 19, y: 0, z: 0, mass: 0 });
  sim.setBody(3, { x: .3, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 1, visualScale: 1 });
  const star = sim.bodies[0], planet = sim.bodies[3];
  planet.x = .7 * sim.getTidalRadius(planet, star);
  return { sim, star, planet };
};

test('two planets merge with conserved mass and momentum and never become a black hole', () => {
  const sim = makeSim(); isolate(sim);
  sim.setBody(0, { constrained: true, name: '初始行星', x: 0, y: 0, z: 0, vx: 1, vy: -2, vz: .5, mass: 1e8, visualScale: .25 });
  sim.setBody(1, { constrained: true, name: '较大行星', x: .004, y: 0, z: 0, vx: -2, vy: 3, vz: -.25, mass: 1e8, visualScale: .25 });
  const ids = sim.bodies.slice(0, 2).map(body => body.id), before = totals(sim);
  assert.equal(sim.resolveCollisions(), 1);
  assertConserved(before, totals(sim));
  assert.equal(sim.bodyCount, 3);
  assert.equal(sim.bodies[0].constrained, true);
  assert.equal(sim.bodies[0].blackHole, false);
  const event = sim.takeCollisionEvents()[0];
  assert.equal(event.kind, 'planet-collision');
  assert.equal(event.swallowed, false);
  assert.equal(event.affectsObservedPlanet, true);
  assert.deepEqual(event.planetIds, ids);
  assert.deepEqual(event.planetNames, ['初始行星', '较大行星']);
  assert.deepEqual([event.vx, event.vy, event.vz], [-.5, .5, .125]);
  assert.ok(event.radius > 0 && event.color.length === 3);
  assert.equal(sim.acceleration.length, sim.bodyCount * 3);
  assert.equal(sim.rollbackState.length, sim.bodyCount * 6);
  assert.equal(sim.resolveCollisions(), 0, 'the removed planet cannot collide twice');
});

test('a collision between other planets does not affect the observed first planet', () => {
  const { sim } = tidalScene();
  sim.bodies[3].x = 10;
  sim.addBody({ constrained: true, name: '外行星一', mass: 2, x: 5, y: 0, z: 0 });
  sim.addBody({ constrained: true, name: '外行星二', mass: 3, x: 5.01, y: 0, z: 0 });
  sim.resolveCollisions();
  const event = sim.takeCollisionEvents()[0];
  assert.equal(event.kind, 'planet-collision');
  assert.equal(event.affectsObservedPlanet, false);
  assert.equal(sim.roles.planetIndex, 3);
});

test('fast small planets that cross between frame endpoints still collide', () => {
  const sim = makeSim({ mass1: 0, mass2: 0, mass3: 0, ky: 0 });
  sim.setDynamics({ gravityMultiplier: 1 });
  for (let i = 0; i < 3; i++) sim.setBody(i, { x: 10 + i, y: 0, z: 0 });
  sim.setBody(3, { x: -.04, y: 0, z: 0, vx: 20, vy: 0, vz: 0, mass: 2, visualScale: .25 });
  const extra = sim.addBody({ constrained: true, name: '迎面行星', x: .04, y: 0, z: 0, vx: -20, vy: 0, vz: 0, mass: 2, visualScale: .25 });
  const ids = [sim.bodies[3].id, sim.bodies[extra].id];
  assert.equal(sim.stepFrame(FIXED_FRAME, 1), true);
  assert.equal(sim.bodyCount, 4);
  const event = sim.takeCollisionEvents()[0];
  assert.equal(event.kind, 'planet-collision');
  assert.deepEqual(event.planetIds, ids);
  assert.ok(Math.abs(event.x) < 1e-10, 'impact is at the trajectory crossing');
  assert.ok(Math.abs(sim.bodies[3].vx) < 1e-10);
});

test('a fast near miss outside the collision radius is not merged', () => {
  const sim = makeSim({ mass1: 0, mass2: 0, mass3: 0, ky: 0 });
  sim.setDynamics({ gravityMultiplier: 1 });
  sim.setBody(3, { x: -.04, y: 0, z: 0, vx: 20, vy: 0, vz: 0, mass: 2, visualScale: .25 });
  sim.addBody({ constrained: true, name: '擦肩行星', x: .04, y: .03, z: 0, vx: -20, vy: 0, vz: 0, mass: 2, visualScale: .25 });
  assert.equal(sim.stepFrame(FIXED_FRAME, 1), true);
  assert.equal(sim.bodyCount, 5);
  assert.deepEqual(sim.takeCollisionEvents(), []);
});

test('tidal radius follows the rigid Roche law below the host-radius cap and never exceeds it', () => {
  const { sim, star, planet } = tidalScene();
  const cap = 12 * sim.bodyCollisionRadius(star);
  assert.ok(Math.abs(sim.getTidalRadius(planet, star) - cap) < 1e-12, 'a light planet is limited by the host radius');
  const small = { ...planet, visualScale: .25 }, smallRadius = sim.getTidalRadius(small, star);
  assert.ok(smallRadius < cap);
  assert.ok(Math.abs(smallRadius - 1.26 * sim.bodyCollisionRadius(small) * Math.cbrt(1000)) < 1e-12);
  assert.ok(Math.abs(sim.getTidalRadius(small, { ...star, mass: 8000 }) - 2 * smallRadius) < 1e-12, 'the mass ratio still scales the Roche limit');
  assert.ok(Math.abs(sim.getTidalRadius({ ...small, visualScale: .5 }, star) - 1.26 * .009 * Math.cbrt(1000)) < 1e-12);
  assert.equal(sim.getTidalRadius(star, planet), 0);
  assert.equal(sim.getTidalRadius({ ...planet, mass: 0 }, star), 0);
});

test('spawn clearance keeps a new planet outside the tidal zone and the contact distance', () => {
  const { sim, star, planet } = tidalScene();
  const clearance = sim.spawnClearance(planet, star);
  assert.ok(clearance >= 1.6 * sim.getTidalRadius(planet, star));
  assert.ok(clearance >= 4 * (sim.bodyCollisionRadius(planet) + sim.bodyCollisionRadius(star)));
  assert.equal(sim.spawnClearance(star, planet), 0);
  assert.ok(sim.requiredSeparation(3, 0, .05) >= clearance, 'planet/star pairs use the clearance even at the smallest separation');
  assert.equal(sim.requiredSeparation(0, 1, .05), .05, 'star/star pairs keep the plain separation');
  assert.equal(sim.requiredSeparation(0, 3, .05), sim.requiredSeparation(3, 0, .05), 'the rule is symmetric');
});

test('random initial positions never start a planet inside a tidal zone', () => {
  for (let seed = 1; seed <= 24; seed++) {
    for (const preset of ['figure8', 'source']) {
      const sim = new Simulation({ ras: .06, fourthMass: 10 }, seededRandom(seed), { preset, gravityMultiplier: preset === 'source' ? 1 : 10000 });
      sim.setInitialState({ mode: 'random', randomExtent: 2.6, minSeparation: .05 }); sim.reset();
      const planet = sim.bodies.find(body => body.constrained);
      for (const star of sim.bodies) {
        if (star.constrained) continue;
        const distance = Math.hypot(star.x - planet.x, star.y - planet.y, star.z - planet.z);
        assert.ok(distance >= sim.spawnClearance(planet, star) - 1e-9,
          preset + ' seed ' + seed + ' starts ' + distance.toFixed(4) + ' from a star');
      }
    }
  }
});

test('sustained tides split a planet into two smaller fragments and conserve mass, centre and momentum', () => {
  const { sim, star, planet } = tidalScene();
  Object.assign(star, { vx: .3, vy: -.2, vz: .1 });
  Object.assign(planet, { vx: -.4, vy: .6, vz: .2 });
  const before = totals(sim), start = { ...planet, color: [...planet.color] };
  assert.equal(sim.resolveTidalDisruptions(.02), 0);
  assert.ok(planet.tidalStress > 0 && planet.tidalStress < 1);
  assert.deepEqual(planet.tidalDirection, { x: -1, y: 0, z: 0 });
  assert.equal(sim.resolveTidalDisruptions(.12), 1);
  assertConserved(before, totals(sim));
  assert.equal(star.mass, 1000.3);
  assert.equal(star.name, '恒星 A');
  assert.equal(sim.bodies.includes(planet), false);
  const fragments = sim.bodies.filter(body => body.constrained);
  assert.equal(fragments.length, 2);
  assert.ok(Math.abs(fragments.reduce((n, f) => n + f.mass, 0) - .7) < 1e-12, 'fragment mass sum is 0.7 < 1');
  for (const f of fragments) {
    assert.ok(f.mass > 0 && f.mass < start.mass, 'each fragment is smaller than the parent');
    assert.ok(f.visualScale < 1, 'each fragment is visually smaller');
    assert.ok(Math.hypot(f.x - star.x, f.y - star.y, f.z - star.z) > sim.getTidalRadius(f, star), 'fragment spawns outside its Roche limit');
  }
  assert.equal(sim.roles.planetIndex, 3);
  assert.equal(sim.acceleration.length, sim.bodyCount * 3);
  assert.equal(sim.rollbackState.length, sim.bodyCount * 6);
  const event = sim.takeCollisionEvents()[0];
  assert.equal(event.kind, 'tidal-disruption');
  assert.equal(event.swallowed, false);
  assert.equal(event.affectsObservedPlanet, true);
  assert.equal(event.planetId, start.id);
  assert.equal(event.starId, star.id);
  assert.equal(event.planetName, start.name);
  for (const field of ['x', 'y', 'z', 'vx', 'vy', 'vz']) assert.equal(event[field], start[field]);
  assert.deepEqual(event.color, start.color);
  assert.deepEqual(event.direction, { x: -1, y: 0, z: 0 });
  assert.equal(sim.resolveTidalDisruptions(10), 0);
  assert.deepEqual(sim.takeCollisionEvents(), []);
});

test('the regular frame entry point accumulates tides and destroys the planet once', () => {
  const { sim, planet } = tidalScene();
  for (let frame = 0; frame < 50; frame++) assert.equal(sim.stepFrame(FIXED_FRAME, 4), true);
  assert.equal(sim.bodies.includes(planet), false);
  assert.equal(sim.takeCollisionEvents().filter(event => event.kind === 'tidal-disruption').length, 1);
  assert.equal(sim.fault, null);
});

test('leaving the Roche region clears partial exposure instead of retaining invisible damage', () => {
  const { sim, star, planet } = tidalScene();
  sim.resolveTidalDisruptions(.02);
  assert.ok(planet.tidalStress > 0);
  planet.x = 1.2 * sim.getTidalRadius(planet, star);
  assert.equal(sim.resolveTidalDisruptions(100), 0);
  assert.equal(planet.tidalStress, 0);
  assert.equal(planet.tidalExposure, 0);
  assert.deepEqual(planet.tidalDirection, { x: 0, y: 0, z: 0 });
  assert.deepEqual(sim.takeCollisionEvents(), []);
});

test('black holes tear planets too while free stars are never treated as tearable planets', () => {
  const { sim, star } = tidalScene(true);
  const otherStar = sim.addBody({ name: '近旁恒星', mass: 1, constrained: false, x: .15, y: .15, z: 0 });
  const otherId = sim.bodies[otherStar].id;
  assert.equal(sim.resolveTidalDisruptions(.2), 1);
  assert.equal(star.blackHole, true);
  assert.ok(sim.bodies.some(body => body.id === otherId));
  assert.equal(sim.takeCollisionEvents()[0].starId, star.id);
});

test('held bodies and massless particles bypass collisions and tides', () => {
  const { sim, planet, star } = tidalScene();
  sim.holdBody(3, true);
  assert.equal(sim.resolveTidalDisruptions(10), 0);
  planet.x = .01;
  assert.equal(sim.resolveCollisions(), 0);
  sim.holdBody(3, false); sim.holdBody(0, true);
  planet.x = .3;
  assert.equal(sim.resolveTidalDisruptions(10), 0);
  sim.holdBody(0, false);
  planet.mass = 0; planet.x = .01;
  assert.equal(sim.resolveCollisions(), 0);
  assert.equal(sim.resolveTidalDisruptions(10), 0);
  assert.equal(planet.tidalStress, 0);
  assert.equal(star.mass, 1000);
  assert.deepEqual(sim.takeCollisionEvents(), []);
});

test('reset and disabling collisions clear transient tides and reset also clears queued events', () => {
  const { sim, planet } = tidalScene();
  sim.resolveTidalDisruptions(.02);
  assert.ok(planet.tidalStress > 0);
  sim.setProperty('collisions', false);
  assert.equal(planet.tidalStress, 0);
  assert.equal(sim.resolveTidalDisruptions(10), 0);
  assert.ok(sim.bodies.includes(planet));
  sim.setProperty('collisions', true);
  sim.resolveTidalDisruptions(.02);
  assert.ok(planet.tidalStress > 0);
  sim.reset();
  assert.equal(planet.tidalStress, 0);
  assert.equal(planet.tidalExposure, 0);
  assert.deepEqual(planet.tidalDirection, { x: 0, y: 0, z: 0 });
  assert.deepEqual(sim.takeCollisionEvents(), []);
  planet.x = .7 * sim.getTidalRadius(planet, sim.bodies[0]); planet.y = 0; planet.z = 0;
  Object.assign(sim.bodies[0], { x: 0, y: 0, z: 0 });
  sim.resolveTidalDisruptions(1);
  assert.equal(sim.collisionEvents.length, 1);
  sim.reset();
  assert.deepEqual(sim.takeCollisionEvents(), []);
});

test('multiple tidal splits preserve indices and only the original observed planet affects civilisation', () => {
  const { sim, star, planet } = tidalScene();
  const inside = .7 * sim.getTidalRadius(planet, star);
  sim.addBody({ constrained: true, name: '第二行星', mass: 1, visualScale: 1, x: -inside, y: 0, z: 0 });
  const before = totals(sim);
  assert.equal(sim.resolveTidalDisruptions(1), 2);
  assertConserved(before, totals(sim));
  assert.ok(Math.abs(star.mass - 1000.6) < 1e-9, 'star accretes 0.3 from each split: ' + star.mass);
  assert.equal(sim.bodies.filter(body => body.constrained).length, 4);
  assert.equal(sim.roles.planetIndex, 3);
  const events = sim.takeCollisionEvents();
  assert.equal(events.find(event => event.planetId === planet.id).affectsObservedPlanet, true);
  assert.equal(events.find(event => event.planetId !== planet.id).affectsObservedPlanet, false);
});

test('a sub-threshold planet is fully accreted instead of splitting', () => {
  const { sim, star, planet } = tidalScene();
  planet.mass = .5;
  planet.x = .7 * sim.getTidalRadius(planet, star);
  const before = totals(sim);
  assert.equal(sim.resolveTidalDisruptions(1), 1);
  assertConserved(before, totals(sim));
  assert.equal(sim.bodies.includes(planet), false);
  assert.equal(sim.bodies.filter(body => body.constrained).length, 0);
  assert.ok(Math.abs(star.mass - 1000.5) < 1e-9);
  assert.equal(sim.roles.planetIndex, -1);
  assert.equal(sim.takeCollisionEvents()[0].kind, 'tidal-disruption');
});

test('tidal fragments survive subsequent frames without an immediate cascade', () => {
  const { sim, planet } = tidalScene();
  for (let frame = 0; frame < 60; frame++) assert.equal(sim.stepFrame(FIXED_FRAME, 4), true);
  assert.equal(sim.bodies.includes(planet), false);
  const fragments = sim.bodies.filter(body => body.constrained);
  assert.equal(fragments.length, 2, 'two fragments persist, no runaway re-splitting');
  assert.ok(Math.abs(fragments.reduce((n, f) => n + f.mass, 0) - .7) < 1e-9);
  assert.equal(sim.takeCollisionEvents().filter(event => event.kind === 'tidal-disruption').length, 1);
  assert.equal(sim.fault, null);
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
