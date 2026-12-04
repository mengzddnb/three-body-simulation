'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EpochTracker, EPOCH_RULES } = require('../epochs.js');
const source = fs.readFileSync(path.join(__dirname, '../epochs.js'), 'utf8');
const EPS = 1e-8;

function near(actual, expected, tolerance = EPS) {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' differs from ' + expected);
}
function finiteTree(value, location = 'snapshot') {
  if (typeof value === 'number') assert.ok(Number.isFinite(value), location + ' must be finite');
  else if (Array.isArray(value)) value.forEach((item, index) => finiteTree(item, location + '[' + index + ']'));
  else if (value && typeof value === 'object') Object.keys(value).forEach(key => finiteTree(value[key], location + '.' + key));
}
function body(x, y, z, mass) { return { x, y, z, mass, vx: 0.1, vy: -0.2, vz: 0.3 }; }
function forFlux(flux) {
  const r = flux > 0 ? Math.sqrt(3 / flux) : 2;
  const mass = flux > 0 ? 1e6 : 0;
  return [body(r, 0, 0, mass), body(0, r, 0, mass), body(0, 0, r, mass), body(0, 0, 0, 10)];
}
function nearStar(distance) {
  // Tiny star with F = 1: close-star risk is independent of luminosity.
  const mass = 1e6 * Math.pow(distance * distance, 1 / 3.5);
  return [body(distance, 0, 0, mass), body(0, 4, 0, 0), body(0, 0, 4, 0), body(0, 0, 0, 10)];
}
function observe(tracker, bodies, time) {
  const snapshot = tracker.observe(bodies, time);
  finiteTree(snapshot);
  return snapshot;
}
function feed(tracker, flux, from, until, step = 0.05) {
  let snapshot;
  for (let i = 0; i <= Math.round((until - from) / step); i++) {
    const time = Number((from + i * step).toFixed(12));
    snapshot = observe(tracker, typeof flux === 'function' ? flux(time, i) : forFlux(flux), time);
  }
  return snapshot;
}
function events(snapshot, type) { return snapshot.events.filter(event => event.type === type); }
function stableTracker(flux = 1) {
  const tracker = new EpochTracker();
  assert.equal(feed(tracker, flux, 0, 0.6).era.type, 'stable');
  return tracker;
}
function deadTracker() {
  const tracker = new EpochTracker();
  assert.equal(feed(tracker, 0, 0, 0.3).civilization.alive, false);
  return tracker;
}
function waveform(time) { return forFlux(time < 1 - EPS || time >= 1.4 - EPS ? 1 : 5); }
function atRate(step, repeats = 1) {
  const tracker = new EpochTracker();
  for (let i = 0; i <= Math.round(4 / step); i++) {
    const time = Number((i * step).toFixed(12));
    for (let repeat = 0; repeat < repeats; repeat++) observe(tracker, waveform(time), time);
  }
  return tracker.snapshot();
}

test('CommonJS exports immutable, explicit gameplay rules', () => {
  assert.equal(typeof EpochTracker, 'function');
  assert.ok(Object.isFrozen(EPOCH_RULES));
  assert.equal(EPOCH_RULES.yearsPerSimulationSecond, 10);
  assert.equal(EPOCH_RULES.sampleInterval, 0.05);
  assert.equal(EPOCH_RULES.windowSeconds, 1.2);
  assert.equal(EPOCH_RULES.minimumObservationSeconds, 0.3);
  assert.match(EPOCH_RULES.description, /游戏化.*并非精确气候模型/);
  finiteTree(EPOCH_RULES);
});

test('browser UMD attaches ThreeBodyEpochs without Node globals', () => {
  const sandbox = {};
  vm.runInNewContext(source, sandbox);
  assert.equal(typeof sandbox.ThreeBodyEpochs.EpochTracker, 'function');
  const tracker = new sandbox.ThreeBodyEpochs.EpochTracker();
  assert.equal(feed(tracker, 1, 0, 0.6).era.label, '恒纪元');
});

test('UMD supports an AMD loader without dependencies', () => {
  let api;
  const define = (dependencies, factory) => { assert.equal(dependencies.length, 0); api = factory(); };
  define.amd = {};
  vm.runInNewContext(source, { define });
  assert.equal(typeof api.EpochTracker, 'function');
  assert.equal(api.EPOCH_RULES.referenceFlux, 1);
});

test('fixed stellar luminosity and inverse-square flux use only the first three bodies', () => {
  const bodies = [body(1, 0, 0, 1e6), body(0, 2, 0, 2e6), body(0, 0, 4, 0), body(0, 0, 0, 1e300)];
  const metrics = observe(new EpochTracker(), bodies, 0).metrics;
  near(metrics.flux, 1 + Math.pow(2, 3.5) / 4);
  assert.deepEqual(metrics.starLuminosities, [1, Math.pow(2, 3.5), 0]);
  near(metrics.minStarDistance, 1);
  near(metrics.referenceRatio, metrics.flux);
});

test('brightness is neither initially nor dynamically normalized', () => {
  const tracker = new EpochTracker();
  const bodies = [body(2, 0, 0, 1e6), body(0, 3, 0, 0), body(0, 0, 3, 0), body(0, 0, 0, 10)];
  near(observe(tracker, bodies, 0).metrics.flux, 0.25);
  bodies[0].mass = 2e6;
  near(observe(tracker, bodies, 0.05).metrics.flux, Math.pow(2, 3.5) / 4);
  bodies[0].x = 4;
  near(observe(tracker, bodies, 0.1).metrics.flux, Math.pow(2, 3.5) / 16);
});

test('temperature is 278 F^0.25 K and the flux distance floor is 0.02', () => {
  near(observe(new EpochTracker(), forFlux(1), 0).metrics.temperature, 278);
  near(observe(new EpochTracker(), forFlux(4), 0).metrics.temperature, 278 * Math.pow(4, 0.25));
  const bodies = [body(0, 0, 0, 1e6), body(0, 3, 0, 0), body(0, 0, 3, 0), body(0, 0, 0, 10)];
  const metrics = observe(new EpochTracker(), bodies, 0).metrics;
  assert.equal(metrics.minStarDistance, 0);
  near(metrics.flux, 2500);
});

test('zero mass emits exactly no light, including at a coincident position', () => {
  const bodies = forFlux(0);
  bodies[0].x = 0;
  const snapshot = observe(new EpochTracker(), bodies, 0);
  assert.equal(snapshot.metrics.flux, 0);
  assert.equal(snapshot.metrics.temperature, 0);
  assert.deepEqual(snapshot.metrics.starLuminosities, [0, 0, 0]);
  assert.equal(snapshot.era.type, 'chaotic');
  assert.match(snapshot.era.reason, /极端过冷/);
});

test('real warmup lasts 0.3 seconds, then stable entry requires 0.25 more seconds', () => {
  const tracker = new EpochTracker();
  assert.equal(tracker.snapshot().era.label, '观测中');
  assert.equal(feed(tracker, 1, 0, 0.25).era.type, 'observing');
  assert.equal(observe(tracker, forFlux(1), 0.3).era.type, 'observing');
  assert.equal(feed(tracker, 1, 0.35, 0.5).era.type, 'observing');
  const stable = observe(tracker, forFlux(1), 0.55);
  assert.equal(stable.era.type, 'stable');
  near(stable.era.durationYears, 0);
  near(stable.era.startedYear, 5.5);
  near(events(stable, 'era')[0].year, 5.5);
  near(observe(tracker, forFlux(1), 0.65).era.durationYears, 1);
});

test('inclusive stable-entry boundaries tolerate only machine roundoff', () => {
  for (const flux of [0.6, 1.8]) {
    const snapshot = feed(new EpochTracker(), flux, 0, 0.6);
    near(snapshot.metrics.flux, flux);
    assert.equal(snapshot.era.type, 'stable');
    assert.equal(snapshot.metrics.habitable, true);
  }
  assert.equal(feed(new EpochTracker(), () => nearStar(0.22), 0, 0.6).era.type, 'stable');
});

test('machine roundoff tolerance does not hide genuine tiny threshold crossings', () => {
  for (const flux of [0.2 - 1e-10, 4 + 1e-10]) {
    assert.equal(feed(new EpochTracker(), flux, 0, 0.3).civilization.alive, false);
  }
  assert.equal(feed(new EpochTracker(), () => nearStar(0.18 - 1e-10), 0, 0.3).civilization.alive, false);
  const risk = feed(new EpochTracker(), () => nearStar(0.22 - 1e-10), 0, 0.6);
  assert.equal(risk.metrics.closeStarRisk, true);
  assert.equal(risk.era.type, 'chaotic');
});

test('moderately cold or hot early observations do not falsely claim a stable era', () => {
  for (const flux of [0.4, 2.5]) {
    const tracker = new EpochTracker();
    assert.equal(feed(tracker, flux, 0, 0.25).era.type, 'observing');
    assert.equal(observe(tracker, forFlux(flux), 0.3).era.type, 'chaotic');
    assert.equal(tracker.snapshot().civilization.alive, true);
  }
});

test('stable eras retain both upper and lower hysteresis bands', () => {
  for (const [entry, retained] of [[1.7, 1.9], [0.7, 0.55]]) {
    const tracker = stableTracker(entry);
    const snapshot = feed(tracker, retained, 0.65, 1.8);
    assert.equal(snapshot.era.type, 'stable');
    assert.equal(events(snapshot, 'era').length, 1);
    assert.equal(snapshot.civilization.alive, true);
  }
});

test('alternating short bad excursions do not flash era labels', () => {
  const tracker = stableTracker(1.7);
  const snapshot = feed(tracker, (time, index) => forFlux(index % 2 ? 1.75 : 2.05), 0.65, 1.65);
  assert.equal(snapshot.era.type, 'stable');
  assert.equal(events(snapshot, 'era').length, 1);
});

test('a continuously bad stable-era candidate exits only after 0.1 seconds', () => {
  const tracker = stableTracker(1.7);
  assert.equal(observe(tracker, forFlux(2.1), 0.65).era.type, 'stable');
  assert.equal(observe(tracker, forFlux(2.1), 0.7).era.type, 'stable');
  const snapshot = observe(tracker, forFlux(2.1), 0.75);
  assert.equal(snapshot.era.type, 'chaotic');
  near(snapshot.era.durationYears, 0);
  near(events(snapshot, 'era')[1].year, 7.5);
  assert.equal(snapshot.civilization.alive, true);
});

test('high CV alone makes a chaotic era without killing a civilization', () => {
  const snapshot = feed(new EpochTracker(), (time, index) => forFlux(index % 2 ? 0.7 : 1.7), 0, 2);
  assert.ok(snapshot.metrics.variation > EPOCH_RULES.stableVariationMax);
  assert.equal(snapshot.era.type, 'chaotic');
  assert.match(snapshot.era.reason, /CV 超限/);
  assert.equal(snapshot.civilization.alive, true);
  assert.equal(events(snapshot, 'extinction').length, 0);
});

test('the CV hysteresis band retains an already stable era', () => {
  const tracker = stableTracker();
  const snapshot = feed(tracker, (time, index) => forFlux(index % 2 ? 0.8 : 1.2), 0.65, 2);
  assert.ok(snapshot.metrics.variation > 0.18 && snapshot.metrics.variation < 0.28);
  assert.equal(snapshot.era.type, 'stable');
});

test('a low-mass star closer than 0.22 forces chaos but not extinction at 0.20', () => {
  const snapshot = feed(new EpochTracker(), () => nearStar(0.2), 0, 1);
  near(snapshot.metrics.flux, 1);
  assert.equal(snapshot.metrics.closeStarRisk, true);
  assert.equal(snapshot.metrics.habitable, false);
  assert.equal(snapshot.era.type, 'chaotic');
  assert.match(snapshot.era.reason, /近星风险/);
  assert.equal(snapshot.civilization.alive, true);
});

test('an existing stable era uses a 0.1-second dwell before close-star chaos', () => {
  const tracker = stableTracker();
  assert.equal(observe(tracker, nearStar(0.2), 0.65).era.type, 'stable');
  assert.equal(observe(tracker, nearStar(0.2), 0.7).era.type, 'stable');
  const snapshot = observe(tracker, nearStar(0.2), 0.75);
  assert.equal(snapshot.era.type, 'chaotic');
  assert.equal(snapshot.civilization.alive, true);
});

test('distance below 0.18 kills only after 0.25 seconds even at moderate flux', () => {
  const tracker = new EpochTracker();
  const first = observe(tracker, nearStar(0.17), 0);
  assert.equal(first.era.type, 'chaotic');
  assert.equal(first.civilization.alive, true);
  assert.equal(feed(tracker, () => nearStar(0.17), 0.05, 0.2).civilization.alive, true);
  const dead = observe(tracker, nearStar(0.17), 0.25);
  near(dead.metrics.flux, 1);
  assert.equal(dead.civilization.alive, false);
  assert.match(dead.civilization.extinctionReason, /近星危险/);
  near(events(dead, 'extinction')[0].year, 2.5);
});

test('zero-light cold is immediately chaotic but extinction has a 0.25-second dwell', () => {
  const tracker = new EpochTracker();
  const first = observe(tracker, forFlux(0), 0);
  assert.equal(first.era.type, 'chaotic');
  assert.equal(first.civilization.alive, true);
  assert.equal(feed(tracker, 0, 0.05, 0.2).civilization.alive, true);
  const dead = observe(tracker, forFlux(0), 0.25);
  assert.equal(dead.civilization.alive, false);
  assert.match(dead.civilization.extinctionReason, /极端过冷/);
  assert.equal(events(feed(tracker, 0, 0.3, 1), 'extinction').length, 1);
});

test('extreme heat has an explicit reason and the same extinction dwell', () => {
  const tracker = new EpochTracker();
  const first = observe(tracker, forFlux(5), 0);
  assert.equal(first.era.type, 'chaotic');
  assert.match(first.era.reason, /极端过热/);
  assert.equal(feed(tracker, 5, 0.05, 0.2).civilization.alive, true);
  const dead = observe(tracker, forFlux(5), 0.25);
  assert.equal(dead.civilization.alive, false);
  assert.match(dead.civilization.extinctionReason, /极端过热/);
});

test('short dangerous pulses reset the extinction timer when conditions improve', () => {
  const tracker = stableTracker();
  feed(tracker, 5, 0.65, 0.8);
  assert.equal(observe(tracker, forFlux(1), 0.85).civilization.alive, true);
  assert.equal(feed(tracker, 5, 0.9, 1.05).civilization.alive, true);
  const snapshot = observe(tracker, forFlux(1), 1.1);
  assert.equal(snapshot.civilization.alive, true);
  assert.equal(events(snapshot, 'extinction').length, 0);
});

test('flux inside the extreme boundaries and distance exactly 0.18 do not cause death', () => {
  for (const flux of [0.2, 4, 0.200000001, 3.999999999]) {
    const snapshot = feed(new EpochTracker(), flux, 0, 1);
    assert.equal(snapshot.civilization.alive, true);
    assert.equal(events(snapshot, 'extinction').length, 0);
  }
  const snapshot = feed(new EpochTracker(), () => nearStar(0.18), 0, 1);
  assert.equal(snapshot.civilization.alive, true);
  assert.equal(snapshot.era.type, 'chaotic');
});

test('extinct age freezes; stable habitable dwell revives a new civilization at the current time', () => {
  const tracker = deadTracker();
  near(feed(tracker, 0, 0.35, 0.5).civilization.ageYears, 2.5);
  let qualified;
  for (let i = 11; i <= 60; i++) {
    const time = i / 20;
    const snapshot = observe(tracker, forFlux(1), time);
    if (snapshot.era.type === 'stable' && snapshot.metrics.habitable) { qualified = time; break; }
    assert.equal(snapshot.civilization.alive, false);
  }
  assert.ok(qualified !== undefined);
  assert.equal(feed(tracker, 1, qualified + 0.05, qualified + 0.45).civilization.alive, false);
  const revived = observe(tracker, forFlux(1), qualified + 0.5);
  assert.equal(revived.civilization.alive, true);
  assert.equal(revived.civilization.number, 2);
  assert.equal(revived.civilization.extinctionReason, '');
  near(revived.civilization.ageYears, 0);
  near(revived.civilization.bornTime, qualified + 0.5);
  near(revived.civilization.bornYear, (qualified + 0.5) * 10);
  near(events(revived, 'revival')[0].year, revived.totalYears);
  near(observe(tracker, forFlux(1), qualified + 0.6).civilization.ageYears, 1);
});

test('stable but non-habitable hysteresis values interrupt the revival dwell', () => {
  const tracker = deadTracker();
  let time = 0.3;
  while (tracker.snapshot().era.type !== 'stable') {
    time = Number((time + 0.05).toFixed(12));
    observe(tracker, forFlux(1), time);
    assert.ok(time < 4);
  }
  feed(tracker, 1, time + 0.05, time + 0.4);
  let snapshot = observe(tracker, forFlux(1.9), time + 0.45);
  assert.equal(snapshot.era.type, 'stable');
  assert.equal(snapshot.metrics.habitable, false);
  assert.equal(snapshot.civilization.alive, false);
  snapshot = observe(tracker, forFlux(1), time + 0.5);
  assert.equal(snapshot.metrics.habitable, true);
  assert.equal(feed(tracker, 1, time + 0.55, time + 0.95).civilization.alive, false);
  assert.equal(observe(tracker, forFlux(1), time + 1).civilization.alive, true);
});

test('repeated simulation timestamps are completely idempotent', () => {
  const tracker = stableTracker();
  const before = tracker.snapshot();
  for (let i = 0; i < 200; i++) assert.deepEqual(observe(tracker, forFlux(0), 0.6), before);
  assert.equal(observe(tracker, forFlux(1), 0.625).metrics.sampleCount, before.metrics.sampleCount);
  near(tracker.snapshot().totalYears, 6.25);
  near(tracker.snapshot().civilization.ageYears, 6.25);
});

test('rewinding the integration clock resets civilization number, timers and events', () => {
  const tracker = new EpochTracker();
  for (let i = 0; i <= 80; i++) observe(tracker, waveform(i / 20), i / 20);
  assert.equal(tracker.snapshot().civilization.number, 2);
  const rewind = observe(tracker, forFlux(1), 0.1);
  assert.equal(rewind.civilization.number, 1);
  assert.equal(rewind.civilization.alive, true);
  assert.equal(rewind.civilization.bornYear, 0);
  assert.equal(rewind.events.length, 0);
  assert.equal(rewind.metrics.sampleCount, 1);
  assert.equal(rewind.era.type, 'observing');
  near(rewind.totalYears, 1);
  near(rewind.civilization.ageYears, 1);
});

test('manual reset returns fresh zero-year observing state and clears history', () => {
  const tracker = deadTracker();
  const reset = tracker.reset();
  finiteTree(reset);
  assert.equal(reset.civilization.number, 1);
  assert.equal(reset.civilization.alive, true);
  assert.equal(reset.totalYears, 0);
  assert.equal(reset.metrics.sampleCount, 0);
  assert.equal(reset.events.length, 0);
  reset.civilization.number = 900;
  assert.equal(tracker.snapshot().civilization.number, 1);
});

test('nonfinite, absent or nonnumeric time never crashes or advances anything', () => {
  const tracker = stableTracker();
  const before = tracker.snapshot();
  for (const time of [NaN, Infinity, -Infinity, undefined, null, '1']) {
    assert.deepEqual(observe(tracker, forFlux(0), time), before);
  }
  const negative = observe(tracker, forFlux(1), -1);
  assert.equal(negative.totalYears, 0);
  assert.equal(negative.era.type, 'observing');
});

test('invalid body data clears observation evidence without falsely causing extinction', () => {
  const invalid = [null, [], {}, [body(NaN, 0, 0, 1e6), ...forFlux(1).slice(1)]];
  const badMass = forFlux(1); badMass[1].mass = Infinity; invalid.push(badMass);
  const badPlanet = forFlux(1); badPlanet[3].z = NaN; invalid.push(badPlanet);
  const tracker = stableTracker();
  invalid.forEach((bodies, index) => {
    const snapshot = observe(tracker, bodies, 0.65 + index * 0.5);
    assert.equal(snapshot.metrics.valid, false);
    assert.equal(snapshot.metrics.sampleCount, 0);
    assert.equal(snapshot.era.type, 'observing');
    assert.equal(snapshot.civilization.alive, true);
    assert.equal(events(snapshot, 'extinction').length, 0);
  });
});

test('sparse calls never fabricate historical samples or continuous dwell across unknown gaps', () => {
  const tracker = new EpochTracker();
  observe(tracker, forFlux(1), 0);
  const snapshot = observe(tracker, forFlux(1), 10);
  assert.equal(snapshot.metrics.sampleCount, 1);
  assert.equal(snapshot.metrics.observedSeconds, 0);
  assert.equal(snapshot.era.type, 'observing');
  assert.equal(snapshot.totalYears, 100);
  const cold = new EpochTracker();
  observe(cold, forFlux(0), 0);
  assert.equal(observe(cold, forFlux(0), 10).civilization.alive, true);
  assert.equal(observe(cold, forFlux(0), 10.25).civilization.alive, false);
});

test('samples respect the interval and the 1.2-second rolling window', () => {
  const tracker = new EpochTracker();
  const snapshot = feed(tracker, 1, 0, 2, 0.01);
  assert.equal(snapshot.metrics.sampleCount, 25);
  near(snapshot.metrics.observedSeconds, 1.2);
  near(snapshot.metrics.meanFlux, 1);
  near(snapshot.metrics.variation, 0);
  assert.equal(feed(new EpochTracker(), 1, 0, 0.04, 0.01).metrics.sampleCount, 1);
});

test('aligned fine observe rates give identical era, extinction and revival markers', () => {
  const baseline = atRate(0.05);
  assert.equal(baseline.civilization.number, 2);
  for (const step of [0.01, 0.025]) {
    const snapshot = atRate(step);
    assert.deepEqual(snapshot.events, baseline.events);
    assert.deepEqual(snapshot.civilization, baseline.civilization);
    assert.deepEqual(snapshot.era, baseline.era);
    assert.equal(snapshot.metrics.sampleCount, baseline.metrics.sampleCount);
    near(snapshot.totalYears, baseline.totalYears);
  }
});

test('coarser real observations preserve ages and limit marker delay to sampling resolution', () => {
  const fine = atRate(0.05), coarse = atRate(0.1);
  near(coarse.totalYears, fine.totalYears);
  assert.equal(coarse.civilization.number, fine.civilization.number);
  assert.equal(coarse.civilization.alive, true);
  assert.equal(coarse.events.length, fine.events.length);
  coarse.events.forEach((event, index) => {
    assert.equal(event.type, fine.events[index].type);
    assert.ok(Math.abs(event.simulationTime - fine.events[index].simulationTime) <= 0.2 + EPS);
  });
  assert.ok(coarse.metrics.sampleCount < fine.metrics.sampleCount);
  near(coarse.civilization.ageYears, (4 - coarse.civilization.bornTime) * 10);
});

test('integration substep repetition cannot change years; optional year scaling only affects display units', () => {
  assert.deepEqual(atRate(0.05, 8), atRate(0.05));
  const tracker = new EpochTracker({ yearsPerSimulationSecond: 2 });
  const snapshot = feed(tracker, 1, 0, 0.6);
  assert.equal(snapshot.era.type, 'stable');
  near(snapshot.totalYears, 1.2);
  near(snapshot.era.startedYear, 1.1);
  for (const options of [null, {}, { yearsPerSimulationSecond: NaN }, { yearsPerSimulationSecond: 0 }, { yearsPerSimulationSecond: -1 }]) {
    near(feed(new EpochTracker(options), 1, 0, 0.1).totalYears, 1);
  }
});

test('observe and snapshot deeply copy every nested object and array without aliases', () => {
  const tracker = stableTracker();
  const before = tracker.snapshot();
  const exposed = tracker.snapshot();
  exposed.era.type = 'fake';
  exposed.civilization.number = 999;
  exposed.metrics.flux = -1;
  exposed.metrics.starLuminosities[0] = 999;
  exposed.events[0].label = 'fake';
  exposed.events.push({ type: 'fake' });
  assert.deepEqual(tracker.snapshot(), before);
  const returned = observe(tracker, forFlux(1), 0.65);
  const current = tracker.snapshot();
  returned.events[0].reason = 'fake';
  returned.metrics.starLuminosities.length = 0;
  assert.deepEqual(tracker.snapshot(), current);
});

test('tracking never mutates physical bodies, velocities or masses', () => {
  const bodies = forFlux(1);
  const before = JSON.stringify(bodies);
  bodies.forEach(Object.freeze);
  Object.freeze(bodies);
  const tracker = new EpochTracker();
  feed(tracker, () => bodies, 0, 2);
  assert.equal(JSON.stringify(bodies), before);
});

test('event history is capped at the newest 40 events, with finite monotonic year markers', () => {
  const tracker = new EpochTracker();
  let time = 0;
  for (let cycle = 0; cycle < 24; cycle++) {
    feed(tracker, 1, time, time + 2.5);
    feed(tracker, 3, time + 2.55, time + 3.5);
    time += 3.55;
  }
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.events.length, 40);
  assert.ok(snapshot.events[0].year > 5.5);
  snapshot.events.forEach((event, index) => {
    if (index) assert.ok(event.year >= snapshot.events[index - 1].year);
    assert.equal(event.type, 'era');
  });
  assert.equal(snapshot.civilization.alive, true);
  finiteTree(snapshot);
});

test('even overflowing finite masses, positions and year products leave all outputs finite', () => {
  const huge = Number.MAX_VALUE;
  const bodies = [body(huge, 0, 0, huge), body(-huge, 0, 0, huge), body(0, huge, 0, huge), body(-huge, 0, 0, 10)];
  const tracker = new EpochTracker({ yearsPerSimulationSecond: huge });
  observe(tracker, bodies, 0);
  observe(tracker, forFlux(0), 0.05);
  observe(tracker, bodies, 0.1);
  const snapshot = observe(tracker, bodies, huge);
  finiteTree(snapshot);
  assert.equal(snapshot.totalYears, huge);
  assert.equal(snapshot.metrics.valid, true);
  const tiny = forFlux(1); tiny.forEach((body, index) => { if (index < 3) body.mass = Number.MIN_VALUE; });
  assert.equal(observe(new EpochTracker(), tiny, 0).metrics.flux, 0);
});

test('tracking is deterministic and never consults wall clocks or randomness', () => {
  function forbidden() { throw new Error('forbidden clock or randomness'); }
  const fakeMath = Object.create(Math); fakeMath.random = forbidden;
  const sandbox = { Math: fakeMath, Date: forbidden, performance: { now: forbidden } };
  sandbox.Date.now = forbidden;
  vm.runInNewContext(source, sandbox);
  const tracker = new sandbox.ThreeBodyEpochs.EpochTracker();
  for (let i = 0; i <= 80; i++) observe(tracker, waveform(i / 20), i / 20);
  assert.deepEqual(JSON.parse(JSON.stringify(tracker.snapshot())), atRate(0.05));
});

test('scene reference mode keeps randomized star masses habitable and scale-free', () => {
  const triangle = masses => [
    body(-Math.sqrt(3), 0, 0, masses[0]), body(Math.sqrt(3), 0, 0, masses[1]),
    body(0, Math.sqrt(3), 0, masses[2]), body(0, 0, 0, 1)
  ];
  const run = (mode, masses) => {
    const tracker = new EpochTracker({ referenceMode: mode });
    let snapshot;
    for (let i = 0; i <= 40; i++) snapshot = observe(tracker, triangle(masses), Number((i * 0.03).toFixed(12)));
    return snapshot;
  };
  assert.equal(new EpochTracker().referenceMode, 'absolute', 'the documented default stays absolute');
  const spread = [8e7, 2e5, 4e6];
  const absolute = run('absolute', spread);
  const scene = run('scene', spread);
  assert.ok(absolute.metrics.flux > 1e5, 'absolute mode must keep the 1e6 reference mass: ' + absolute.metrics.flux);
  near(scene.metrics.flux, 1, 1e-6);
  near(scene.metrics.temperature, 278, 1e-3);
  assert.equal(scene.era.type, 'stable');
  const scaled = run('scene', spread.map(mass => mass * 40));
  near(scaled.metrics.flux, scene.metrics.flux, 1e-9);
  assert.ok(run('absolute', spread.map(mass => mass * 40)).metrics.flux > absolute.metrics.flux * 1e5);
  near(run('scene', [0, 1e6, 4e6]).metrics.flux, 1, 1e-6, 'a zero-mass star contributes no light in scene mode');
});

test('destroy freezes era and civilization at 文明已毁灭 until reset', () => {
  const tracker = stableTracker();
  const destroyed = tracker.destroy('行星 D 进入 恒星 A 的碰撞半径并被吞噬', 0.7);
  assert.equal(destroyed.era.type, 'dead');
  assert.equal(destroyed.era.label, '文明已毁灭');
  assert.equal(destroyed.civilization.alive, false);
  assert.match(destroyed.civilization.extinctionReason, /行星 D/);
  assert.equal(events(destroyed, 'extinction').length, 1);
  const later = observe(tracker, forFlux(0), 1.6);
  assert.equal(later.era.type, 'dead');
  assert.equal(later.era.label, '文明已毁灭');
  assert.equal(later.civilization.alive, false);
  assert.equal(later.civilization.number, 1);
  assert.equal(events(later, 'extinction').length, 1);
  const revived = tracker.reset();
  assert.equal(revived.era.type, 'observing');
  assert.equal(revived.civilization.alive, true);
});
