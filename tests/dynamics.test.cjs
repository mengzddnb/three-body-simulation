'use strict';
// Dimensionless, finite-horizon regressions: no promise of perpetual binding.
// Run directly with bundled Node: node tests/dynamics.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { Simulation, seededRandom, G, TIME_SCALE, FIXED_FRAME, INITIAL_POSITIONS } = require('../physics.js');
const PROPS = Object.freeze({ ras: .06, ky: .12, bz: 3.2 });
const FIELDS = ['x', 'y', 'z', 'vx', 'vy', 'vz'];
const MASS_KEYS = ['mass1', 'mass2', 'mass3', 'fourthMass'];
const WALL = FIXED_FRAME * 3; // Actual app default speed=3, precision=16.
function sim(preset = 'figure8', seed = 2026, properties = {}, gain = 10000) {
  // Collisions are switched off here on purpose: this suite pins the pure integrator
  // behaviour of the original four-body presets, which can genuinely collide.
  return new Simulation({ collisions: false, ...PROPS, ...properties }, seededRandom(seed), { preset, gravityMultiplier: gain });
}
function near(actual, expected, label = '', abs = 2e-12, rel = 2e-11) {
  assert.ok(Number.isFinite(actual) && Number.isFinite(expected), label + ': nonfinite');
  assert.ok(Math.abs(actual - expected) <= abs + rel * Math.max(Math.abs(actual), Math.abs(expected)),
    label + ': actual=' + actual + ' expected=' + expected);
}
function state(s) { return s.bodies.map(b => FIELDS.map(k => b[k])); }
function finite(s, label) {
  assert.equal(s.fault, null, label);
  assert.equal(s.isFinite(), true, label);
  for (const b of s.bodies) for (const k of FIELDS) assert.ok(Number.isFinite(b[k]), label + ' ' + k);
}
function momentum(s) {
  return ['vx', 'vy', 'vz'].map(k => s.bodies.reduce((sum, b) => sum + b.mass * b[k], 0));
}
function zeroMomentum(s, label) {
  const scale = s.bodies.reduce((sum, b) => sum + b.mass * Math.hypot(b.vx, b.vy, b.vz), 0);
  for (const p of momentum(s)) assert.ok(Math.abs(p) <= 2e-15 * scale + 1e-8, label + ': COM momentum=' + p);
}
// Independent Newtonian diagnostic, valid as a conserved quantity only outside
// all softened interactions and with the one-sided planet constraint inactive.
function energy(s) {
  let value = s.bodies.reduce((sum, b) => sum + .5 * b.mass * (b.vx ** 2 + b.vy ** 2 + b.vz ** 2), 0);
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    const a = s.bodies[i], b = s.bodies[j];
    value -= G * s.dynamics.gravityMultiplier * a.mass * b.mass /
      Math.max(1e-5, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
  }
  return value;
}
function referenceAcceleration(first, second, properties, gain) {
  const delta = ['x', 'y', 'z'].map(k => second[k] - first[k]);
  const length = Math.hypot(...delta), d = Math.max(length, 1e-5);
  if (length === 0) return [0, 0, 0];
  let factor;
  if (d <= properties.ras) factor = d / properties.ras ** 3;
  else if (d < properties.kSoft * properties.ras) {
    const beta = 3 / (properties.kSoft - 1);
    factor = (1 - beta + beta * d / properties.ras) / d ** 2;
  } else factor = 1 / d ** 2;
  return delta.map(v => G * gain * second.mass * factor * v / length);
}
function assertVector(actual, expected, label) { actual.forEach((v, i) => near(v, expected[i], label + '[' + i + ']')); }
function cosine(a, b) {
  return a.reduce((sum, v, i) => sum + v * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
}

test('gravity gain scales all three force branches, both boundaries, distance floor and coincident positions', () => {
  const s = sim();
  const first = { x: -.2, y: .3, z: -.7, mass: 3 };
  for (const d of [0, 1e-7, .03, .06, .09, .168 * (1 - 1e-8), .168, .3, 3]) {
    const second = { x: first.x + d * 2 / 3, y: first.y - d / 3, z: first.z + d * 2 / 3, mass: 7e5 };
    let base;
    for (const gain of [1, 7, 10000, 100000]) {
      s.setDynamics({ gravityMultiplier: gain });
      const a = s.computeAcceleration(first, second), actual = [a.x, a.y, a.z];
      assertVector(actual, referenceAcceleration(first, second, s.properties, gain), 'd=' + d + ', gain=' + gain);
      if (gain === 1) base = actual;
      else assertVector(actual, base.map(v => v * gain), 'linear gain ' + gain);
    }
  }
});

test('gain scales the full acceleration including nonzero constraint, without changing its activation radius', () => {
  const s = sim('figure8', 1, { exy: 1.7 });
  const com = { x: -.4, y: .2, z: .3 }, p = s.bodies[3];
  for (const distance of [s.properties.bz - 1e-8, s.properties.bz, s.properties.bz + .5, 6]) {
    Object.assign(p, { x: com.x + distance, y: com.y, z: com.z });
    let base;
    for (const gain of [1, 23, 10000]) {
      s.setDynamics({ gravityMultiplier: gain });
      const actual = Array.from(s.computeAccelerations(com));
      const expected = [];
      for (let i = 0; i < 4; i++) {
        const a = [0, 0, 0];
        for (let j = 0; j < 4; j++) if (i !== j) {
          const pair = referenceAcceleration(s.bodies[i], s.bodies[j], s.properties, gain);
          pair.forEach((v, k) => { a[k] += v; });
        }
        if (i === 3 && distance > s.properties.bz) a[0] -= s.properties.ky * G * gain *
          s.bodies.slice(0, 3).reduce((m, b) => m + b.mass, 0) * (distance - s.properties.bz) ** s.properties.exy;
        expected.push(...a);
      }
      assertVector(actual, expected, 'constraint d=' + distance + ', gain=' + gain);
      if (gain === 1) base = actual;
      else assertVector(actual, base.map(v => v * gain), 'full-force linear gain');
    }
  }
  s.setProperty('fourthMass', 0);
  assert.ok(Array.from(s.computeAccelerations(com)).every(Number.isFinite));
  s.setProperty('ky', 0);
  const unconstrained = Array.from(s.computeAccelerations(com));
  s.setProperty('ky', .12);
  assert.ok(s.computeAccelerations(com)[9] < unconstrained[9], 'zero-mass planet still receives constraint');
});

test('precision q changes numerical substeps, not simulated time, frame count or trail duration', () => {
  for (const preset of ['source', 'figure8', 'bound']) {
    const sims = [1, 4, 16, 128].map(q => ({ q, s: sim(preset, 51) }));
    const frames = 40, durations = [WALL, 1 / 144, .017, .03];
    let expectedTime = 0;
    for (let f = 0; f < frames; f++) {
      const dt = durations[f % durations.length]; expectedTime += TIME_SCALE * dt;
      for (const { q, s } of sims) assert.equal(s.stepFrame(dt, q), true);
    }
    for (const { q, s } of sims) {
      near(s.simulationTime, expectedTime, 'q=' + q + ' time', 1e-14, 1e-14);
      assert.equal(s.frameCount, frames); assert.equal(s.integrationSteps, frames * q);
      s.bodies.forEach(b => assert.equal(b.trail.count, frames)); finite(s, preset);
    }
  }
});

test('figure8 uses classic dimensionless initial data, Gm=.66743, actual radial planet force and whole-system COM subtraction', () => {
  const seed = 147, rng = seededRandom(seed), angle = (rng() - .5) * .12;
  const s = sim('figure8', seed), vunit = Math.sqrt(.66743);
  near(s.effectiveG * s.bodies[0].mass, .66743, 'Gm');
  const positions = [[-.97000436, .24308753, 0], [.97000436, -.24308753, 0], [0, 0, 0]];
  positions.forEach((p, i) => assertVector(['x', 'y', 'z'].map(k => s.bodies[i][k]), p, 'classic position'));
  // Relative star velocities eliminate the common COM subtraction exactly.
  for (const k of ['vx', 'vy', 'vz']) near(s.bodies[0][k], s.bodies[1][k], 'symmetric star velocities');
  near(s.bodies[0].vx - s.bodies[2].vx, 3 * .466203685 * vunit, 'classic relative vx');
  near(s.bodies[0].vy - s.bodies[2].vy, 3 * .43236573 * vunit, 'classic relative vy');
  const planet = s.bodies[3];
  near(Math.hypot(planet.x, planet.y), 2.2, 'planet xy radius'); near(planet.z, .025, 'planet z');
  near(planet.x, 2.2 * Math.cos(angle)); near(planet.y, 2.2 * Math.sin(angle));
  const acceleration = [0, 0, 0];
  for (const star of s.bodies.slice(0, 3)) referenceAcceleration(planet, star, s.properties, 10000).forEach((v, k) => { acceleration[k] += v; });
  const radial = -(acceleration[0] * Math.cos(angle) + acceleration[1] * Math.sin(angle));
  const speed = .98 * Math.sqrt(Math.max(0, radial) * 2.2);
  const raw = s.bodies.slice(0, 3).map((b, i) => {
    const sign = i === 2 ? -2 : 1; return [sign * .466203685 * vunit, sign * .43236573 * vunit, 0];
  });
  raw.push([-Math.sin(angle) * speed, Math.cos(angle) * speed, .015 * speed]);
  const totalMass = s.bodies.reduce((m, b) => m + b.mass, 0);
  const shift = [0, 1, 2].map(k => raw.reduce((sum, v, i) => sum + s.bodies[i].mass * v[k], 0) / totalMass);
  s.bodies.forEach((b, i) => assertVector([b.vx, b.vy, b.vz], raw[i].map((v, k) => v - shift[k]), 'COM-corrected velocity'));
  zeroMomentum(s, 'figure8');
});

test('bound is the seeded mildly perturbed rotating triangle, not random cube velocities', () => {
  const seed = 913, rng = seededRandom(seed), s = sim('bound', seed);
  const orbital = Math.sqrt(.66743 / Math.sqrt(3));
  const raw = INITIAL_POSITIONS.slice(0, 3).map(([x, y]) => [
    -y * orbital * .92 + (rng() - .5) * orbital * .16,
    x * orbital * .92 + (rng() - .5) * orbital * .16,
    (rng() - .5) * orbital * .04
  ]);
  const angle = (rng() - .5) * .12, planet = s.bodies[3], acceleration = [0, 0, 0];
  s.bodies.slice(0, 3).forEach((b, i) => assertVector([b.x, b.y, b.z], INITIAL_POSITIONS[i], 'bound triangle'));
  for (const star of s.bodies.slice(0, 3)) referenceAcceleration(planet, star, s.properties, 10000).forEach((v, k) => { acceleration[k] += v; });
  const radial = -(acceleration[0] * Math.cos(angle) + acceleration[1] * Math.sin(angle));
  const speed = .98 * Math.sqrt(Math.max(0, radial) * 2.2);
  raw.push([-Math.sin(angle) * speed, Math.cos(angle) * speed, .015 * speed]);
  const mass = s.bodies.reduce((m, b) => m + b.mass, 0);
  const shift = [0, 1, 2].map(k => raw.reduce((sum, v, i) => sum + s.bodies[i].mass * v[k], 0) / mass);
  s.bodies.forEach((b, i) => assertVector([b.vx, b.vy, b.vz], raw[i].map((v, k) => v - shift[k]), 'bound actual velocity'));
  s.bodies.slice(0, 3).forEach(b => assert.ok(b.x * b.vy - b.y * b.vx > 0, 'stars rotate with common positive orientation'));
  for (const [preset, expected] of [['figure8', 1], ['bound', 10]]) {
    let draws = 0; const random = seededRandom(seed);
    const counted = new Simulation(PROPS, () => { draws++; return random(); }, { preset, gravityMultiplier: 10000 });
    assert.equal(draws, expected); counted.reset(); assert.equal(draws, 2 * expected);
  }
  {
    let draws = 0; const random = seededRandom(seed);
    const counted = new Simulation(PROPS, () => { draws++; return random(); }, { preset: 'source', gravityMultiplier: 10000 });
    assert.ok(draws >= 15, 'source draws twelve velocities, then the planet start');
    const first = draws; counted.reset();
    assert.ok(draws - first >= 15, 'reset resamples twelve velocities plus the planet start');
  }
});

test('positive masses start with negative Newton energy and near-zero total momentum over 64 seeds per preset', () => {
  for (const preset of ['figure8', 'bound']) for (let seed = 0; seed < 64; seed++) {
    const s = sim(preset, seed);
    assert.ok(s.bodies.every(b => b.mass > 0));
    assert.ok(energy(s) < 0, preset + ', seed=' + seed + ' initial binding diagnostic');
    near(s.initialEnergy, energy(s), 'independent Newton energy'); zeroMomentum(s, preset);
    const twin = sim(preset, seed); assert.deepEqual(state(s), state(twin));
  }
  assert.notDeepEqual(state(sim('bound', 1)).slice(0, 3), state(sim('bound', 2)).slice(0, 3), 'bound seeds perturb stars');
});

// Run the supplied original script in a VM as an independent source-mode oracle.
function originalSource(seed, properties = {}) {
  const builder = {}, props = {};
  class Vec3 { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }
  for (const kind of ['Checkbox', 'Slider', 'Color']) builder['add' + kind] = o => { props[o.name] = o.value; return builder; };
  builder.finish = () => { Object.assign(props, properties); return props; };
  const shared = { tx: 0, ty: 0 }, engine = { frametime: FIXED_FRAME };
  const mockMath = Object.create(Math); mockMath.random = seededRandom(seed);
  const context = vm.createContext({ createScriptProperties: () => builder, Vec3, shared, engine,
    thisScene: { createLayer: o => ({ ...o }) }, Math: mockMath });
  const source = fs.readFileSync(path.join(__dirname, 'fixtures', 'Yos.js'), 'utf8').replace(/^export\s+/gm, '') +
    '\n;globalThis.api={bodies,init,update};';
  vm.runInContext(source, context, { timeout: 10000 }); context.api.init(null);
  return { ...context.api, shared, engine };
}
test('source keeps the original twelve velocity draws and randomizes only the planet start', () => {
  const seed = 0xCAFE, rng = seededRandom(seed); let draws = 0;
  const s = new Simulation({}, () => { draws++; return rng(); });
  assert.deepEqual(s.dynamics, { preset: 'source', gravityMultiplier: 1 });
  const expectedRng = seededRandom(seed);
  s.bodies.forEach((b, i) => {
    if (i < 3) assertVector([b.x, b.y, b.z], INITIAL_POSITIONS[i], 'original star position');
    for (const key of ['vx', 'vy', 'vz']) assert.equal(b[key], expectedRng() - .5);
  });
  assert.ok(draws >= 14, 'the planet start is sampled after the twelve velocity draws');
  const planet = s.bodies[3];
  assert.ok([0, 1, 2].every(i => Math.hypot(planet.x - INITIAL_POSITIONS[i][0], planet.y - INITIAL_POSITIONS[i][1], planet.z - INITIAL_POSITIONS[i][2]) >= .55), 'planet never spawns inside a star');
  assert.ok(Math.hypot(planet.x, planet.y, planet.z) >= 1.9, 'planet starts outside the star triangle');
  assert.notDeepEqual([planet.x, planet.y, planet.z], INITIAL_POSITIONS[3]);
  const beforeReset = draws; s.reset();
  assert.ok(draws - beforeReset >= 14, 'reset resamples the twelve velocities plus the planet start');
  for (const props of [{}, { ras: .3, ky: 4, bz: .1, mass1: 5e7, mass2: 2e7, mass3: 8e7, fourthMass: 650 }]) {
    const implicit = new Simulation(props, seededRandom(seed));
    const explicit = new Simulation(props, seededRandom(seed), { preset: 'source', gravityMultiplier: 1 });
    const reference = originalSource(seed, props);
    // 行星起点现在每次随机生成：把起点对齐回原脚本后，逐帧对比的仍是原算法本身。
    for (const candidate of [implicit, explicit]) {
      const start = reference.bodies[3], body = candidate.bodies[3];
      body.x = start.x; body.y = start.y; body.z = start.z;
    }
    for (let frame = 0; frame < 180; frame++) {
      const dt = [FIXED_FRAME, .017, .011, 1 / 144][frame % 4]; reference.engine.frametime = dt;
      reference.update(null); assert.equal(implicit.stepFrame(dt, 1), true); assert.equal(explicit.stepFrame(dt, 1), true);
      assert.deepEqual(state(implicit), state(explicit));
      implicit.bodies.forEach((b, i) => FIELDS.forEach(k => near(b[k], reference.bodies[i][k], 'source VM ' + k, 4e-12, 4e-12)));
    }
  }
});

test('mass and gain adjustments affect actual forces, reset velocity scale, and preserve finite zero-mass cases', () => {
  const s = sim(); const before = state(s), first = s.bodies[0], second = s.bodies[1];
  const baseline = s.computeAcceleration(first, second);
  s.setProperty('mass2', second.mass * 3);
  const massScaled = s.computeAcceleration(first, second);
  assertVector([massScaled.x, massScaled.y, massScaled.z], [baseline.x, baseline.y, baseline.z].map(v => 3 * v), 'source mass scale');
  s.setDynamics({ gravityMultiplier: 20000 });
  const gainScaled = s.computeAcceleration(first, second);
  assertVector([gainScaled.x, gainScaled.y, gainScaled.z], [baseline.x, baseline.y, baseline.z].map(v => 6 * v), 'mass times gain');
  assert.deepEqual(state(s), before, 'mass/gain setter does not secretly reset coordinates or clamp velocities');
  for (const preset of ['figure8', 'bound']) {
    const low = sim(preset, 37, {}, 100), high = sim(preset, 37, {}, 10000);
    low.bodies.forEach((b, i) => FIELDS.slice(3).forEach(k => near(high.bodies[i][k], b[k] * 10, 'sqrt gain initial velocity')));
    const m = sim(preset, 37, { mass1: 1e8, mass2: 0, mass3: 5e5, fourthMass: 0 });
    zeroMomentum(m, 'unequal positive/zero masses');
    for (let f = 0; f < 200; f++) assert.equal(m.stepFrame(WALL, 16), true); finite(m, 'unequal masses');
    MASS_KEYS.forEach(k => m.setProperty(k, 0)); m.reset();
    assert.equal(m.initialEnergy, 0); assert.deepEqual(m.computeCenterOfMass(), { x: 0, y: 0, z: 0 });
    assert.ok(Array.from(m.computeAccelerations(m.computeCenterOfMass())).every(v => v === 0));
    const initial = state(m);
    for (let f = 0; f < 200; f++) assert.equal(m.stepFrame(WALL, 16), true);
    state(m).forEach((values, i) => values.forEach((v, k) => near(v, initial[i][k], 'all-zero stationary state', 0, 0)));
    finite(m, 'all zero masses');
  }
});

test('mass/gain clamps, nonfinite input rejection, preset defaults and invalid presets', () => {
  const s = sim();
  for (const key of MASS_KEYS) {
    assert.equal(s.setProperty(key, -17), 0);
    assert.equal(s.setProperty(key, 1e99), key === 'fourthMass' ? 1000 : 1e8);
    const saved = s.properties[key];
    for (const value of [NaN, Infinity, -Infinity]) { assert.throws(() => s.setProperty(key, value), /finite/); assert.equal(s.properties[key], saved); }
  }
  for (const [input, expected] of [[-100, 1], [0, 1], [1, 1], [17, 17], [100000, 100000], [1e99, 100000]]) {
    s.setDynamics({ gravityMultiplier: input }); assert.equal(s.dynamics.gravityMultiplier, expected);
  }
  for (const value of [NaN, Infinity, -Infinity, '10000', null]) {
    const saved = s.dynamics.gravityMultiplier; assert.throws(() => s.setDynamics({ gravityMultiplier: value }), /finite/);
    assert.equal(s.dynamics.gravityMultiplier, saved);
  }
  for (const preset of ['', 'FIGURE8', 'unknown', null, 17, {}, []]) {
    const saved = { ...s.dynamics }; assert.throws(() => s.setDynamics({ preset }), /preset/); assert.deepEqual(s.dynamics, saved);
    assert.throws(() => new Simulation({}, seededRandom(1), { preset }), /preset/);
  }
  for (const preset of ['source', 'bound', 'figure8']) {
    s.setDynamics({ preset }); assert.equal(s.dynamics.gravityMultiplier, preset === 'source' ? 1 : 10000);
    const constructed = new Simulation(PROPS, seededRandom(1), { preset });
    assert.deepEqual(constructed.dynamics, s.dynamics);
  }
});

test('repeated reset/preset switching keeps fixed storage, clears counters/trails/fault, and does not accumulate state', () => {
  const s = sim(); const bodies = s.bodies, bodyRefs = [...bodies], acceleration = s.acceleration, rollback = s.rollbackState;
  const trails = s.bodies.map(b => b.trail), buffers = trails.map(t => t.points);
  for (let round = 0; round < 120; round++) {
    const preset = ['figure8', 'bound', 'source'][round % 3], seed = round + 71;
    s.setDynamics({ preset }); s.random = seededRandom(seed);
    s.fault = 'synthetic stale fault'; s.shared.rst = 1;
    assert.equal(s.stepFrame(0, 16), true, 'reset command works at dt=0');
    const fresh = new Simulation(PROPS, seededRandom(seed), { preset });
    assert.deepEqual(state(s), state(fresh)); near(s.initialEnergy, fresh.initialEnergy);
    assert.equal(s.bodies, bodies); assert.equal(s.acceleration, acceleration); assert.equal(s.rollbackState, rollback);
    assert.equal(s.frameCount, 0); assert.equal(s.integrationSteps, 0); assert.equal(s.simulationTime, 0); assert.equal(s.shared.rst, 0);
    s.bodies.forEach((b, i) => {
      assert.equal(b, bodyRefs[i]); assert.equal(b.trail, trails[i]); assert.equal(b.trail.points, buffers[i]);
      assert.equal(b.trail.count, 0); assert.equal(b.trail.head, -1); assert.equal(b.trail.points.length, b.trail.capacity * 3);
    });
    finite(s, 'reset'); for (let f = 0; f < 3; f++) assert.equal(s.stepFrame(WALL, 16), true);
  }
  const snapshot = s.snapshot(); snapshot.dynamics.preset = 'not-live'; assert.notEqual(s.dynamics.preset, 'not-live');
});

test('32 seeds each of figure8/bound remain finite and visibly depart from ballistic motion over 50 simulated seconds', t => {
  const started = performance.now(), summary = {};
  for (const preset of ['figure8', 'bound']) {
    let leastStarDeviation = Infinity, leastPlanetDeviation = Infinity, weakestPlanetTurn = -Infinity;
    for (let seed = 0; seed < 32; seed++) {
      const s = sim(preset, seed), initial = state(s); let maxStarDeviation = 0, maxPlanetDeviation = 0, minCosine = 1;
      for (let f = 0; f < 5000; f++) {
        assert.equal(s.stepFrame(WALL, 16), true, preset + ', seed=' + seed + ', frame=' + f); finite(s, preset);
        const time = s.simulationTime;
        s.bodies.forEach((b, i) => {
          const deviation = Math.hypot(...['x', 'y', 'z'].map((k, axis) => b[k] - initial[i][axis] - time * initial[i][axis + 3]));
          if (i < 3) maxStarDeviation = Math.max(maxStarDeviation, deviation); else maxPlanetDeviation = Math.max(maxPlanetDeviation, deviation);
        });
        const b = s.bodies[3]; minCosine = Math.min(minCosine, cosine([b.vx, b.vy, b.vz], initial[3].slice(3)));
      }
      assert.ok(maxStarDeviation > .25, preset + ' stars must curve, seed=' + seed);
      assert.ok(maxPlanetDeviation > .25, preset + ' planet must curve, seed=' + seed);
      assert.ok(minCosine < .8, preset + ' planet velocity must visibly turn, seed=' + seed);
      leastStarDeviation = Math.min(leastStarDeviation, maxStarDeviation); leastPlanetDeviation = Math.min(leastPlanetDeviation, maxPlanetDeviation);
      weakestPlanetTurn = Math.max(weakestPlanetTurn, minCosine);
    }
    summary[preset] = { seeds: 32, framesPerSeed: 5000, simulatedSeconds: 50, leastStarBallisticDeviation: leastStarDeviation,
      leastPlanetBallisticDeviation: leastPlanetDeviation, weakestPlanetTurnCosine: weakestPlanetTurn };
  }
  t.diagnostic('SEED_SWEEP ' + JSON.stringify({ ...summary, elapsedMs: performance.now() - started }));
});

function diagnoseTrajectory(s, frames, seed) {
  const started = performance.now(), initialEnergy = energy(s), initialCenter = s.computeCenterOfMass();
  const metrics = { seed, frames, precision: 16, speed: 3, simulatedSeconds: 0,
    starMaxCOMDistance: 0, planetMaxCOMDistance: 0, planetMinCOMDistance: Infinity,
    minimumForceEvaluationPairDistance: Infinity, maxRelativeNewtonEnergyChange: 0,
    newtonDomainFrames: 0, nonNewtonDomainFrames: 0, longestNewtonDomainRunFrames: 0,
    maxNewtonDomainRunRelativeEnergyDrift: 0, maxCOMDisplacement: 0, planetAngleChangeRadians: 0,
    maxPlanetSpeed: 0, firstStarDistanceOver4: null, firstPlanetDistanceOver8: null };
  const originalCompute = s.computeAccelerations;
  let inDomain = true, runStartEnergy = null, runLength = 0, angleBefore = Math.atan2(s.bodies[3].y - initialCenter.y, s.bodies[3].x - initialCenter.x);
  function domain(com) {
    let yes = true;
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
      const a = s.bodies[i], b = s.bodies[j], d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      metrics.minimumForceEvaluationPairDistance = Math.min(metrics.minimumForceEvaluationPairDistance, d);
      if (a.mass > 0 && b.mass > 0 && d < s.properties.kSoft * s.properties.ras) yes = false;
    }
    const p = s.bodies[3];
    if (s.properties.ky > 0 && Math.hypot(p.x - com.x, p.y - com.y, p.z - com.z) > s.properties.bz) yes = false;
    return yes;
  }
  // Observe every force evaluation, not just frame endpoints. This avoids
  // falsely treating a softened/constraint crossing as Newtonian conservation.
  s.computeAccelerations = function(com) { inDomain = domain(com) && inDomain; return originalCompute.call(this, com); };
  try {
    for (let f = 0; f < frames; f++) {
      inDomain = domain(s.computeCenterOfMass()); const energyBefore = energy(s);
      assert.equal(s.stepFrame(WALL, 16), true, 'default long trajectory frame=' + f); finite(s, 'default long trajectory');
      const com = s.computeCenterOfMass(); inDomain = domain(com) && inDomain;
      const e = energy(s); metrics.maxRelativeNewtonEnergyChange = Math.max(metrics.maxRelativeNewtonEnergyChange, Math.abs((e - initialEnergy) / initialEnergy));
      if (inDomain) {
        metrics.newtonDomainFrames++; if (runStartEnergy === null) runStartEnergy = energyBefore; runLength++;
        metrics.longestNewtonDomainRunFrames = Math.max(metrics.longestNewtonDomainRunFrames, runLength);
        metrics.maxNewtonDomainRunRelativeEnergyDrift = Math.max(metrics.maxNewtonDomainRunRelativeEnergyDrift, Math.abs((e - runStartEnergy) / initialEnergy));
      } else { metrics.nonNewtonDomainFrames++; runStartEnergy = null; runLength = 0; }
      s.bodies.forEach((b, i) => {
        const d = Math.hypot(b.x - com.x, b.y - com.y, b.z - com.z);
        if (i < 3) {
          metrics.starMaxCOMDistance = Math.max(metrics.starMaxCOMDistance, d);
          if (d > 4 && metrics.firstStarDistanceOver4 === null) metrics.firstStarDistanceOver4 = s.simulationTime;
        } else {
          metrics.planetMaxCOMDistance = Math.max(metrics.planetMaxCOMDistance, d); metrics.planetMinCOMDistance = Math.min(metrics.planetMinCOMDistance, d);
          metrics.maxPlanetSpeed = Math.max(metrics.maxPlanetSpeed, Math.hypot(b.vx, b.vy, b.vz));
          if (d > 8 && metrics.firstPlanetDistanceOver8 === null) metrics.firstPlanetDistanceOver8 = s.simulationTime;
          const angle = Math.atan2(b.y - com.y, b.x - com.x), change = angle - angleBefore;
          metrics.planetAngleChangeRadians += Math.atan2(Math.sin(change), Math.cos(change)); angleBefore = angle;
        }
      });
      metrics.maxCOMDisplacement = Math.max(metrics.maxCOMDisplacement, Math.hypot(com.x - initialCenter.x, com.y - initialCenter.y, com.z - initialCenter.z));
    }
  } finally { s.computeAccelerations = originalCompute; }
  metrics.simulatedSeconds = s.simulationTime; metrics.finalNewtonEnergy = energy(s); metrics.initialNewtonEnergy = initialEnergy;
  metrics.elapsedMs = performance.now() - started; return metrics;
}

test('app-default figure8, 16x/speed3: 120 simulated seconds, measured extent and domain-qualified energy drift', t => {
  for (const seed of [2026, 42]) {
  const s = sim('figure8', seed), metrics = diagnoseTrajectory(s, 12000, seed);
  // Print before assertions so a regression leaves actionable escape diagnostics.
  t.diagnostic('DEFAULT_TRAJECTORY ' + JSON.stringify(metrics));
  near(s.simulationTime, 120, '120 sim seconds', 5e-10, 1e-12);
  assert.ok(metrics.starMaxCOMDistance < 4, 'finite-horizon regression: star leaves expected viewing region');
  assert.ok(metrics.planetMaxCOMDistance < 8, 'finite-horizon regression: planet leaves expected viewing region');
  assert.ok(metrics.planetMaxCOMDistance - metrics.planetMinCOMDistance > .01, 'planet orbit must evolve, not use a fixed circle');
  assert.ok(Math.abs(metrics.planetAngleChangeRadians) > Math.PI, 'planet must turn around COM');
  if (metrics.newtonDomainFrames > 0) assert.ok(metrics.maxNewtonDomainRunRelativeEnergyDrift < 1e-5,
    'Newton energy drift only within consecutive fully Newtonian force-evaluation domains');
  // Deliberately no global conservation assertion: the source softening force
  // jumps, and the one-sided constraint exchanges Newtonian diagnostic energy.
  }
});

test('Newton-domain figure8 without planet backreaction/constraint conserves energy and momentum for 100 simulated seconds', t => {
  const s = sim('figure8', 2026, { fourthMass: 0, ky: 0 });
  const initial = energy(s); let maxDrift = 0, minStarSeparation = Infinity;
  const started = performance.now();
  for (let f = 0; f < 10000; f++) {
    assert.equal(s.stepFrame(WALL, 16), true); finite(s, 'Newton-only figure8');
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const a = s.bodies[i], b = s.bodies[j]; minStarSeparation = Math.min(minStarSeparation, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
    }
    maxDrift = Math.max(maxDrift, Math.abs((energy(s) - initial) / initial));
  }
  t.diagnostic('NEWTON_DOMAIN_CONTROL ' + JSON.stringify({ simulatedSeconds: s.simulationTime, maxRelativeEnergyDrift: maxDrift,
    minStarSeparation, elapsedMs: performance.now() - started }));
  assert.ok(minStarSeparation > s.properties.kSoft * s.properties.ras, 'control stays outside source softening');
  assert.ok(maxDrift < 1e-7, 'Newton-domain long-run energy drift');
  const scale = s.bodies.reduce((sum, b) => sum + b.mass * Math.hypot(b.vx, b.vy, b.vz), 0);
  for (const p of momentum(s)) assert.ok(Math.abs(p) < 1e-10 * scale, 'pair force total momentum conservation');
});
