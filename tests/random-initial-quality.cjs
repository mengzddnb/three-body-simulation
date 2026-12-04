'use strict';
// Reproducible finite-horizon comparison. Pass the backed-up physics.js as argv[2].
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const current = require('../physics.js');
const baseline = process.argv[2] ? require(path.resolve(process.argv[2])) : null;
function sweep(api) {
  const runs = [];
  for (let seed = 1; seed <= 40; seed++) {
    const sim = new api.Simulation({ ras: .06, ky: .12, bz: 3.2, trailen: false }, api.seededRandom(seed), { preset: 'figure8', gravityMultiplier: 10000 });
    sim.setInitialState({ mode: 'random', randomExtent: 2, minSeparation: .35 }); sim.reset();
    let nearest = Infinity, maxRadius = 0;
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) nearest = Math.min(nearest, Math.hypot(sim.bodies[i].x - sim.bodies[j].x, sim.bodies[i].y - sim.bodies[j].y, sim.bodies[i].z - sim.bodies[j].z));
    for (let frame = 0; frame < 1000; frame++) {
      assert(sim.stepFrame(api.FIXED_FRAME * 3, 16));
      const center = sim.computeCenterOfMass();
      for (const body of sim.bodies) maxRadius = Math.max(maxRadius, Math.hypot(body.x - center.x, body.y - center.y, body.z - center.z));
    }
    assert(sim.isFinite());
    runs.push({ seed, nearest, maxRadius, stars: sim.bodies.filter(b => !b.constrained).length, planets: sim.bodies.filter(b => b.constrained).length });
  }
  const median = key => { const sorted = runs.map(r => r[key]).sort((a, b) => a - b); return (sorted[19] + sorted[20]) / 2; };
  return { summary: { trials: runs.length, medianInitialGap: median('nearest'), medianMaxRadius: median('maxRadius'), allStarsSurvived: runs.filter(r => r.stars === 3).length, planetSurvived: runs.filter(r => r.planets === 1).length }, runs };
}
const result = { parameters: { seeds: '1–40', simulatedSeconds: 10, precision: 16, collisions: true, initialMode: 'random', extent: 2, minSeparation: .35, gravityMultiplier: 10000, ras: .06, ky: .12, bz: 3.2 }, current: sweep(current) };
if (baseline) result.baseline = sweep(baseline);
fs.mkdirSync(path.join(__dirname, '../test-results'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '../test-results/random-initial-comparison.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ current: result.current.summary, baseline: result.baseline?.summary }, null, 2));
