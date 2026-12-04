/*
 * Independent verification of the conservative 1PN (Einstein-Infeld-Hoffmann)
 * implementation. Written separately from physics.js by the integrator: it does
 * not read the implementation, only the frozen public API, and it measures the
 * relativistic apsidal advance from the rotation of the Laplace-Runge-Lenz (LRL)
 * vector AT SUCCESSIVE PERICENTRE PASSAGES - an entirely different method from
 * the developer tests.
 *
 * Why pericentre passages and not a fixed time: for a perturbed (non-Keplerian)
 * orbit the osculating LRL vector is not constant - it oscillates within each
 * orbit on top of the secular apsidal drift - so sampling its angle after a fixed
 * number of Newtonian periods mixes an arbitrary oscillation phase into the
 * answer. The apsidal line itself is only defined at pericentre, where the LRL
 * vector points along it by construction.
 *
 * Usage: node tests/verify-relativity.cjs   (exit code 0 = verified)
 */
'use strict';
const path = require('path');
const api = require(path.join(__dirname, '..', 'physics.js'));
const { Simulation, G, TIME_SCALE, FIXED_FRAME } = api;

const STAR_MASS = 1e6;
const GM = G * STAR_MASS;
const A = 1, ECC = 0.5;
const RP = A * (1 - ECC);
const VP = Math.sqrt(GM * (1 + ECC) / (A * (1 - ECC)));
const PERIOD = 2 * Math.PI * Math.sqrt(A * A * A / GM);
// One logical frame per integrator call (the shipped step), with precision 2 below:
// small enough that the Yoshida error is irrelevant, cheap enough to run two full
// revolutions for each light speed.
const STEP = FIXED_FRAME;
const FRAMES_PER_ORBIT = PERIOD / (TIME_SCALE * STEP);

function scenario(relativity, c) {
  const sim = new Simulation({ trailen: false, relativity, lightSpeed: c }, () => 0.5);
  sim.setBody(0, { mass: STAR_MASS, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 });
  sim.setBody(1, { mass: 0, color: [1, 1, 1], x: RP, y: 0, z: 0, vx: 0, vy: VP, vz: 0 });
  if (sim.bodyCount > 2) for (let i = sim.bodyCount - 1; i >= 2; i--) sim.removeBody(i);
  return sim;
}

function lrlAngle(sim) {
  const star = sim.bodies[0], body = sim.bodies[1];
  const rx = body.x - star.x, ry = body.y - star.y, rz = body.z - star.z;
  const vx = body.vx - star.vx, vy = body.vy - star.vy, vz = body.vz - star.vz;
  const r = Math.hypot(rx, ry, rz);
  const lx = ry * vz - rz * vy, ly = rz * vx - rx * vz, lz = rx * vy - ry * vx;
  const ax = vy * lz - vz * ly - GM * rx / r;
  const ay = vz * lx - vx * lz - GM * ry / r;
  const az = vx * ly - vy * lx - GM * rz / r;
  // The test orbit is confined to the z = 0 plane, so the apsidal line rotates there.
  return { angle: Math.atan2(ay, ax), magnitude: Math.hypot(ax, ay, az), r };
}

function separation(sim) {
  const star = sim.bodies[0], body = sim.bodies[1];
  return Math.hypot(body.x - star.x, body.y - star.y, body.z - star.z);
}

// Integrate for \`orbits\` revolutions, record the LRL vector at every pericentre
// passage, then least-squares fit its angle against the passage index.
function measurePrecession(relativity, c, precision, orbits) {
  const sim = scenario(relativity, c);
  const total = Math.ceil((orbits + 0.2) * FRAMES_PER_ORBIT);
  const passages = [];
  let prev = separation(sim), rising = false, steps = 0;
  for (let i = 0; i < total; i++) {
    if (!sim.stepFrame(STEP, precision)) throw new Error('stepFrame failed at step ' + i + ': ' + sim.fault);
    steps++;
    const r = separation(sim);
    if (r > prev) {
      if (!rising && (passages.length === 0 || i - passages[passages.length - 1].step > FRAMES_PER_ORBIT / 2)) {
        rising = true;
        const l = lrlAngle(sim);
        passages.push({ step: i, r, angle: l.angle, magnitude: l.magnitude });
      }
    } else if (r < prev) {
      rising = false;
    }
    prev = r;
  }
  const angles = passages.map(p => p.angle);
  for (let i = 1; i < angles.length; i++) {
    while (angles[i] - angles[i - 1] > Math.PI) angles[i] -= 2 * Math.PI;
    while (angles[i] - angles[i - 1] < -Math.PI) angles[i] += 2 * Math.PI;
  }
  const n = angles.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += angles[i]; sxx += i * i; sxy += i * angles[i]; }
  const slope = n > 1 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : 0;
  return { slope, passages: n, angles, magnitudes: passages.map(p => p.magnitude), radii: passages.map(p => p.r), steps, sim };
}

function predicted(c) { return 6 * Math.PI * GM / (A * (1 - ECC * ECC) * c * c); }

const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + ' :: ' + detail); }

// 1. Newtonian control. The residual floor is the jitter of recording the LRL
// vector one step after the true pericentre, ~1e-4 rad per passage.
const newton = measurePrecession(false, 0.1, 2, 1);
check('newtonian control has no apsidal advance', Math.abs(newton.slope) < 2e-3,
  'slope=' + newton.slope.toExponential(3) + ' rad/orbit over ' + newton.passages + ' pericentre passages (' + newton.steps + ' steps)');

// 2. Relativistic advance against 6*pi*G*M/(a(1-e^2)c^2). That analytic formula is
// first order in 1/c^2, so it is only compared where the expansion parameter really is
// small: c = 0.3 and c = 0.6 give v/c <= 0.047, i.e. (v/c)^2 <= 0.2%. At c = 0.1/0.2 the
// osculating orbit measurably expands (the naive energy swings by 20% / 4.7%, the
// pericentre period shifts by 42% / 8%, both verified against independent RK4), so a
// formula written for the initial a = 1 is no longer a fair reference there; those
// speeds are used for the sign and the 1/c^2 scaling only.
const cFast = 0.3, cSlow = 0.6;
const relFast = measurePrecession(true, cFast, 2, 1);
const relSlow = measurePrecession(true, cSlow, 2, 1);
check('1PN advance is prograde', relFast.slope > 0 && relSlow.slope > 0,
  'slope(c=0.3)=' + relFast.slope.toExponential(4) + ' slope(c=0.6)=' + relSlow.slope.toExponential(4) + ' rad/orbit');
const errFast = Math.abs(relFast.slope - predicted(cFast)) / predicted(cFast);
check('1PN advance matches analytic prediction (c=0.3)', errFast < 0.05,
  'measured=' + relFast.slope.toFixed(6) + ' rad/orbit predicted=' + predicted(cFast).toFixed(6) + ' rel.err=' + (errFast * 100).toFixed(2) + '%');
const errSlow = Math.abs(relSlow.slope - predicted(cSlow)) / predicted(cSlow);
check('1PN advance matches analytic prediction (c=0.6)', errSlow < 0.03,
  'measured=' + relSlow.slope.toFixed(6) + ' predicted=' + predicted(cSlow).toFixed(6) + ' rel.err=' + (errSlow * 100).toFixed(2) + '%');
const expectedMag = GM * ECC;
const magDeviation = Math.max(...relFast.magnitudes.map(m => Math.abs(m - expectedMag) / expectedMag));
check('LRL magnitude at pericentre stays ~G*M*e with 1PN', magDeviation < 0.05,
  'max deviation=' + (magDeviation * 100).toFixed(3) + '% over ' + relFast.passages + ' passages, pericentre radii=' + relFast.radii.map(r => r.toFixed(4)).join(', ') + ' (expected rp=' + RP + ')');

// 3. Scaling with 1/c^2.
const observedRatio = relFast.slope / relSlow.slope;
check('1PN advance scales like 1/c^2', Math.abs(observedRatio - 4) / 4 < 0.10,
  'slope(0.3)/slope(0.6)=' + observedRatio.toFixed(4) + ' (expected 4)');

// 3b. Strongest check: re-implement the frozen pairwise formula directly and integrate it
// with plain RK4 - no sim code, no Yoshida splitting, no shared helpers. In the test
// particle limit (m2 = 0 -> eta = 0, star at rest) the specification is
//   a = -(mu/r^3) d (1 + A) + (4 mu / (c^2 r^3)) (d.V) V,   A = (V^2 - 4 mu / r) / c^2
// and its apsidal advance must equal the shipped integrator's.
function specAccel(x, y, vx, vy, c) {
  const r2 = x * x + y * y, r = Math.sqrt(r2), dV = x * vx + y * vy, v2 = vx * vx + vy * vy;
  const rel = (v2 - 4 * GM / r) / (c * c);
  const k1 = -GM / (r2 * r) * (1 + rel), k2 = 4 * GM / (c * c * r2 * r) * dV;
  return [k1 * x + k2 * vx, k1 * y + k2 * vy];
}
function specRk4(s, dt, c) {
  const f = (st) => { const a = specAccel(st[0], st[1], st[2], st[3], c); return [st[2], st[3], a[0], a[1]]; };
  const k1 = f(s), s2 = s.map((v, i) => v + dt / 2 * k1[i]), k2 = f(s2);
  const s3 = s.map((v, i) => v + dt / 2 * k2[i]), k3 = f(s3);
  const s4 = s.map((v, i) => v + dt * k3[i]), k4 = f(s4);
  return s.map((v, i) => v + dt / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
}
function lrlFromState(s) {
  const L = s[0] * s[3] - s[1] * s[2], r = Math.hypot(s[0], s[1]);
  return Math.atan2(-s[2] * L / GM - s[1] / r, s[3] * L / GM - s[0] / r);
}
function specPrecession(c) {
  const dt = PERIOD / 200000, total = Math.round(1.2 * PERIOD / dt);
  let s = [RP, 0, 0, VP], prev = RP, rising = false, angles = [], last = -1e9;
  for (let i = 0; i <= total; i++) {
    const r = Math.hypot(s[0], s[1]);
    if (r > prev) {
      if (!rising && i - last > total / 2.4) { angles.push(lrlFromState(s)); last = i; rising = true; }
    } else if (r < prev) { rising = false; }
    prev = r;
    s = specRk4(s, dt, c);
  }
  for (let i = 1; i < angles.length; i++) {
    while (angles[i] - angles[i - 1] > Math.PI) angles[i] -= 2 * Math.PI;
    while (angles[i] - angles[i - 1] < -Math.PI) angles[i] += 2 * Math.PI;
  }
  const slope = angles.length > 1 ? (angles[angles.length - 1] - angles[0]) / (angles.length - 1) : 0;
  return { slope, passages: angles.length };
}
const spec = specPrecession(cFast);
const specGap = Math.abs(relFast.slope - spec.slope) / Math.abs(spec.slope);
check('shipped integrator matches independent RK4 of the frozen 1PN formula (c=0.3)', specGap < 1e-3,
  'sim=' + relFast.slope.toExponential(7) + ' rad/orbit  RK4=' + spec.slope.toExponential(7) + ' (' + spec.passages + ' passages)  rel.diff=' + (specGap * 100).toExponential(2) + '%');

// 4. Newtonian limit: the trajectory itself converges to the non-relativistic one as c grows.
function trajectoryGap(c, precision) {
  const a = scenario(false, 1), b = scenario(true, c);
  const frames = Math.round(0.25 * PERIOD / (TIME_SCALE * FIXED_FRAME));
  let gap = 0;
  for (let i = 0; i < frames; i++) {
    a.stepFrame(FIXED_FRAME, precision); b.stepFrame(FIXED_FRAME, precision);
    gap = Math.max(gap, Math.hypot(a.bodies[1].x - b.bodies[1].x, a.bodies[1].y - b.bodies[1].y, a.bodies[1].z - b.bodies[1].z));
  }
  return gap;
}
const gapSmall = trajectoryGap(0.1, 2), gapLarge = trajectoryGap(1.0, 2);
check('larger c converges to the Newtonian trajectory', gapLarge < gapSmall * 0.05,
  'max gap c=0.1: ' + gapSmall.toExponential(3) + '  c=1.0: ' + gapLarge.toExponential(3) + '  ratio=' + (gapLarge / gapSmall).toExponential(2));

// 5. Conservation with three unconstrained bodies. The pairwise 1PN form is exactly
// antisymmetric, so total momentum must stay conserved to roundoff. Naive angular
// momentum L = sum m r x v is NOT the conserved Noether charge of a 1PN Lagrangian
// (the conserved charge carries an O(1/c^2) correction), so a bounded O((v/c)^2)
// drift there is expected physics, not a bug - only its size is checked.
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
  for (let i = 0; i < sim.bodyCount; i++) {
    const b = sim.bodies[i];
    px += b.mass * b.vx; py += b.mass * b.vy; pz += b.mass * b.vz;
    jx += b.mass * (b.y * b.vz - b.z * b.vy);
    jy += b.mass * (b.z * b.vx - b.x * b.vz);
    jz += b.mass * (b.x * b.vy - b.y * b.vx);
    scale += b.mass * Math.hypot(b.vx, b.vy, b.vz);
  }
  return { px, py, pz, jx, jy, jz, scale };
}
function conservation(relativity, c, frames) {
  const sim = threeBody(relativity, c);
  const before = invariants(sim);
  for (let i = 0; i < frames; i++) if (!sim.stepFrame(FIXED_FRAME, 2)) throw new Error('stepFrame failed: ' + sim.fault);
  const after = invariants(sim);
  return {
    momentum: Math.hypot(after.px - before.px, after.py - before.py, after.pz - before.pz) / before.scale,
    angular: Math.hypot(after.jx - before.jx, after.jy - before.jy, after.jz - before.jz) / Math.hypot(before.jx, before.jy, before.jz)
  };
}
const consOff = conservation(false, 10, 600);
check('momentum conserved without relativity (control)', consOff.momentum < 1e-12,
  'relative drift=' + consOff.momentum.toExponential(3) + ' over 600 frames');
const consOn = conservation(true, 0.1, 600);
check('momentum conserved with 1PN enabled', consOn.momentum < 1e-12,
  'relative drift=' + consOn.momentum.toExponential(3) + ' over 600 frames at c=0.1');
check('naive angular momentum drift with 1PN stays O((v/c)^2)', consOn.angular < 5e-2,
  'relative drift=' + consOn.angular.toExponential(3) + ' (control without relativity: ' + consOff.angular.toExponential(3) + ')');

const failed = results.filter(r => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' independent relativity checks passed');
process.exit(failed.length ? 1 : 0);
