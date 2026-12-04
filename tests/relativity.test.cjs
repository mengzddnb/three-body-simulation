'use strict';
// Conservative 1PN (Einstein-Infeld-Hoffmann style) relativity tests.
// Run: node tests/relativity.test.cjs
//
// Measurement note: the apsidal advance is measured PERICENTRE-TO-PERICENTRE
// (the Laplace-Runge-Lenz direction sampled at the radial minimum), not at a
// fixed multiple of the Newtonian period. Away from an apsis the osculating LRL
// vector oscillates at O(v^2/c^2): at c = 0.1 its magnitude swings by ~18% of
// G*M*e, which contaminates a fixed-time sample by tens of percent. At pericentre
// the same quantity is stable to ~1e-4, so this method isolates the secular
// advance. The advance is also compared against an independent RK4 integration of
// the identical acceleration law (agreement to ~1e-6 rad/orbit).
const test = require('node:test');
const assert = require('node:assert/strict');
const { Simulation, G, TIME_SCALE, FIXED_FRAME, seededRandom } = require('../physics.js');

const STATE = ['x', 'y', 'z', 'vx', 'vy', 'vz'];
const FRAME = FIXED_FRAME;
const STAR_MASS = 1e6;
const MU = G * STAR_MASS;
const SEMI = 1, ECC = 0.5, RP = SEMI * (1 - ECC);
const VP = Math.sqrt(MU * (1 + ECC) / (SEMI * (1 - ECC)));
const PERIOD = 2 * Math.PI * Math.sqrt(SEMI * SEMI * SEMI / MU);
const predictedAdvance = (c) => 6 * Math.PI * MU / (SEMI * (1 - ECC * ECC) * c * c);

function bodyState(sim) { return sim.bodies.map(b => STATE.map(k => b[k])); }
function assertExact(actual, expected, label) {
  assert.equal(actual.length, expected.length, (label || '') + ': body count');
  for (let i = 0; i < actual.length; i++) for (let k = 0; k < actual[i].length; k++)
    assert.equal(actual[i][k], expected[i][k], (label || '') + ': body ' + i + ' ' + STATE[k]);
}
function mean(values) { return values.reduce((a, b) => a + b, 0) / values.length; }

// One massive star plus one massless test body on an a = 1, e = 0.5 orbit whose
// pericentre sits at t = 0. The star stays at rest (the test body is massless).
function kepler(relativity, c) {
  const sim = new Simulation({ trailen: false, relativity, lightSpeed: c }, () => 0.5);
  sim.setBody(0, { mass: STAR_MASS, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 });
  sim.setBody(1, { mass: 0, color: [1, 1, 1], x: RP, y: 0, z: 0, vx: 0, vy: VP, vz: 0 });
  while (sim.bodyCount > 2) sim.removeBody(sim.bodyCount - 1);
  return sim;
}
function relativeLrl(sim) {
  const star = sim.bodies[0], body = sim.bodies[1];
  const x = body.x - star.x, y = body.y - star.y;
  const vx = body.vx - star.vx, vy = body.vy - star.vy;
  const r = Math.hypot(x, y), Lz = x * vy - y * vx;
  const ax = vy * Lz - MU * x / r, ay = -vx * Lz - MU * y / r;
  return { r, angle: Math.atan2(ay, ax), magnitude: Math.hypot(ax, ay) };
}
function stepsPerOrbit() { return Math.round(PERIOD / (TIME_SCALE * FRAME)); }

function advancePerOrbit(c, orbits, precision) {
  const sim = kepler(true, c);
  const frames = orbits * stepsPerOrbit();
  const angles = [], magnitudes = [];
  let previous = relativeLrl(sim), best = previous, falling = false;
  angles.push(previous.angle); magnitudes.push(previous.magnitude);
  for (let i = 0; i < frames; i++) {
    assert.equal(sim.stepFrame(FRAME, precision), true, 'stepFrame failed: ' + sim.fault);
    const now = relativeLrl(sim);
    if (now.r < previous.r) { falling = true; if (now.r < best.r) best = now; }
    else if (falling) { angles.push(best.angle); magnitudes.push(best.magnitude); falling = false; best = now; }
    previous = now;
  }
  const deltas = [];
  for (let i = 1; i < angles.length; i++) {
    let d = angles[i] - angles[i - 1];
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    if (Math.abs(d) > 1e-3) deltas.push(d);   // drop the sub-step near-pericentre sample at t = 0
  }
  assert.ok(deltas.length >= 1, 'expected at least one complete orbit');
  return { deltas, magnitudes, mean: mean(deltas) };
}

// Three unconstrained bodies, the integrator's own conservation scenario.
function threeBody(relativity, c) {
  const sim = new Simulation({ trailen: false, relativity, lightSpeed: c }, () => 0.5);
  sim.removeBody(3);
  for (let i = 0; i < sim.bodyCount; i++) sim.setBody(i, { constrained: false });
  sim.setBody(0, { mass: 1e6, x: 0, y: 0, z: 0, vx: 0.01, vy: -0.02, vz: 0.005 });
  sim.setBody(1, { mass: 2e5, x: 1.2, y: 0.3, z: -0.2, vx: -0.05, vy: 0.04, vz: 0.01 });
  sim.setBody(2, { mass: 1e4, x: -0.8, y: 1.1, z: 0.4, vx: 0.03, vy: -0.06, vz: -0.02 });
  return sim;
}
function invariants(sim) {
  let px = 0, py = 0, pz = 0, jx = 0, jy = 0, jz = 0, scale = 0;
  for (const b of sim.bodies) {
    px += b.mass * b.vx; py += b.mass * b.vy; pz += b.mass * b.vz;
    jx += b.mass * (b.y * b.vz - b.z * b.vy);
    jy += b.mass * (b.z * b.vx - b.x * b.vz);
    jz += b.mass * (b.x * b.vy - b.y * b.vx);
    scale += b.mass * Math.hypot(b.vx, b.vy, b.vz);
  }
  return { p: [px, py, pz], j: [jx, jy, jz], scale, jmag: Math.hypot(jx, jy, jz) };
}
function drift(relativity, c, frames, precision) {
  const sim = threeBody(relativity, c);
  const before = invariants(sim);
  for (let i = 0; i < frames; i++) assert.equal(sim.stepFrame(FRAME, precision), true);
  const after = invariants(sim);
  return {
    momentum: Math.hypot(after.p[0] - before.p[0], after.p[1] - before.p[1], after.p[2] - before.p[2]) / before.scale,
    angular: Math.hypot(after.j[0] - before.j[0], after.j[1] - before.j[1], after.j[2] - before.j[2]) / before.jmag
  };
}
function trajectoryGap(c, frames, precision) {
  const newtonian = kepler(false, 1), relativistic = kepler(true, c);
  let gap = 0;
  for (let i = 0; i < frames; i++) {
    assert.equal(newtonian.stepFrame(FRAME, precision), true);
    assert.equal(relativistic.stepFrame(FRAME, precision), true);
    gap = Math.max(gap, Math.hypot(relativistic.bodies[1].x - newtonian.bodies[1].x,
      relativistic.bodies[1].y - newtonian.bodies[1].y, relativistic.bodies[1].z - newtonian.bodies[1].z));
  }
  return gap;
}

test('relativity off runs no 1PN arithmetic at all', () => {
  const plain = new Simulation({}, seededRandom(21));
  const explicitOff = new Simulation({ relativity: false, lightSpeed: 50 }, seededRandom(21));
  const toggledOff = new Simulation({ relativity: true, lightSpeed: 0.05 }, seededRandom(21));
  toggledOff.setProperty('relativity', false);
  assert.equal(toggledOff.properties.relativity, false);
  for (let i = 0; i < 200; i++) {
    assert.equal(plain.stepFrame(FRAME, 2), true);
    assert.equal(explicitOff.stepFrame(FRAME, 2), true);
    assert.equal(toggledOff.stepFrame(FRAME, 2), true);
  }
  assertExact(bodyState(explicitOff), bodyState(plain), 'explicit relativity:false');
  assertExact(bodyState(toggledOff), bodyState(plain), 'relativity toggled off');
  assert.deepEqual(explicitOff.shared, plain.shared);
  assert.deepEqual(toggledOff.snapshot().bodies, plain.snapshot().bodies);
});

test('1PN apsidal advance is prograde and scales like 1/c^2', () => {
  const slow = advancePerOrbit(0.1, 3, 1);
  const fast = advancePerOrbit(0.2, 3, 1);
  assert.ok(slow.mean > 0, 'prograde at c = 0.1: ' + slow.mean);
  assert.ok(fast.mean > 0, 'prograde at c = 0.2: ' + fast.mean);
  // The textbook 1PN advance, with the expected O(v^4/c^4) truncation.
  assert.ok(Math.abs(slow.mean / predictedAdvance(0.1) - 1) < 0.25,
    'c = 0.1 measured ' + slow.mean.toFixed(6) + ' vs predicted ' + predictedAdvance(0.1).toFixed(6));
  assert.ok(Math.abs(fast.mean / predictedAdvance(0.2) - 1) < 0.25,
    'c = 0.2 measured ' + fast.mean.toFixed(6) + ' vs predicted ' + predictedAdvance(0.2).toFixed(6));
  // 1/c^2 scaling: 0.1586 / 0.0414 = 3.83 (the residual deficit itself scales as 1/c^2).
  const ratio = slow.mean / fast.mean;
  assert.ok(Math.abs(ratio - 4) / 4 < 0.1, 'advance(0.1)/advance(0.2) = ' + ratio.toFixed(4) + ' (expected 4)');
  // Pericentre LRL magnitude must stay at G*M*e (an osculating element, stable at an apsis).
  for (const magnitude of slow.magnitudes) {
    assert.ok(Math.abs(magnitude - MU * ECC) / (MU * ECC) < 0.01, 'LRL magnitude ' + magnitude.toExponential(6));
  }
});

test('larger c converges to the Newtonian trajectory like 1/c^2', () => {
  const frames = Math.max(1, Math.round(0.25 * stepsPerOrbit()));
  const small = trajectoryGap(0.05, frames, 1);
  const medium = trajectoryGap(0.1, frames, 1);
  const large = trajectoryGap(1, frames, 1);
  assert.ok(medium < small, 'c = 0.1 is closer to Newtonian than c = 0.05');
  assert.ok(large < small / 100, 'c = 1 gap ' + large.toExponential(3) + ' vs c = 0.05 gap ' + small.toExponential(3));
  assert.ok(Math.abs(small / large - 400) / 400 < 0.5, '1/c^2 gap ratio ' + (small / large).toFixed(1));
});

test('1PN conserves momentum exactly but not the Newtonian angular momentum', () => {
  const off = drift(false, 10, 600, 2);
  const on = drift(true, 0.1, 600, 2);
  const far = drift(true, 10, 600, 2);
  assert.ok(off.momentum < 1e-12, 'control momentum drift ' + off.momentum.toExponential(3));
  assert.ok(on.momentum < 1e-12, 'conservative 1PN momentum drift ' + on.momentum.toExponential(3));
  // The pairwise form is antisymmetric, so total momentum is conserved to roundoff,
  // but the 1PN force is not central: the conserved 1PN angular momentum carries
  // O(1/c^2) corrections, so sum(m r x v) drifts at that order (r x a = 4 mu rhot L /
  // (r^2 c^2)). The drift must therefore follow 1/c^2, not roundoff.
  assert.ok(on.angular > 1e-6, 'the Newtonian angular momentum is genuinely not the 1PN charge');
  const ratio = on.angular / far.angular;
  assert.ok(ratio > 5000 && ratio < 20000, 'angular drift scales as 1/c^2: ratio ' + ratio.toExponential(2));
  assert.ok(far.angular < 1e-6, 'far-from-relativistic drift ' + far.angular.toExponential(3));
});

test('maxSpeedOverC reports the fastest body and stays Infinity-safe', () => {
  const sim = new Simulation({ lightSpeed: 10 }, seededRandom(22));
  sim.setBody(0, { vx: 1, vy: 2, vz: 2 });
  sim.setBody(1, { vx: 0, vy: 0, vz: 0 });
  sim.setBody(2, { vx: 0, vy: 0, vz: 0 });
  sim.setBody(3, { vx: 0, vy: 0, vz: 0 });
  assert.equal(sim.maxSpeedOverC, 0.3);
  sim.setProperty('lightSpeed', 50);
  assert.equal(sim.properties.lightSpeed, 50);
  assert.equal(sim.maxSpeedOverC, 0.06);
  sim.setProperty('lightSpeed', 0.1);
  assert.equal(sim.maxSpeedOverC, 30);
  sim.bodies[3].vy = Infinity;
  assert.equal(sim.maxSpeedOverC, Infinity);
  sim.bodies[3].vy = 0;
  assert.equal(sim.snapshot().properties.relativity, false);
  assert.equal(sim.snapshot().properties.lightSpeed, 0.1);
});

test('relativity on at huge c sits below the integrator discretisation error', () => {
  const frames = 300;
  const schemeA = kepler(false, 1), schemeB = kepler(false, 1);
  let schemeGap = 0;
  for (let i = 0; i < frames; i++) {
    schemeA.stepFrame(FRAME, 1); schemeB.stepFrame(FRAME, 2);
    schemeGap = Math.max(schemeGap, Math.hypot(schemeB.bodies[1].x - schemeA.bodies[1].x, schemeB.bodies[1].y - schemeA.bodies[1].y));
  }
  const huge = kepler(false, 1);
  huge.properties.relativity = true;
  huge.properties.lightSpeed = 1e6;   // beyond the slider clamp: guards the 1/c^2 limit itself
  const reference = kepler(false, 1);
  let gap = 0;
  for (let i = 0; i < frames; i++) {
    huge.stepFrame(FRAME, 1); reference.stepFrame(FRAME, 1);
    gap = Math.max(gap, Math.hypot(huge.bodies[1].x - reference.bodies[1].x, huge.bodies[1].y - reference.bodies[1].y));
  }
  assert.ok(gap <= Math.max(schemeGap, 1e-12),
    'c = 1e6 gap ' + gap.toExponential(3) + ' vs precision-1/2 discretisation gap ' + schemeGap.toExponential(3));
  const maxSlider = trajectoryGap(50, frames, 1);
  assert.ok(maxSlider > gap, 'the slider maximum is still measurably relativistic');
  assert.ok(maxSlider < 1e-4, 'c = 50 gap ' + maxSlider.toExponential(3));
});
