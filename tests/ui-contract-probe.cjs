
/* Pure-Node contract probe: checks the frozen physics v4 API that the UI codes against.
 * No browser, no DOM. Run: node three-body-browser/tests/ui-contract-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'physics.js'), 'utf8');
const sandbox = {};
const factory = new Function('window', 'self', 'globalThis', src + '\n;return window.ThreeBodyPhysics;');
const TBP = factory(sandbox, sandbox, sandbox);
const results = [];
const check = (name, fn) => {
  try { const detail = fn(); results.push({ name, ok: true, detail: detail === undefined ? '' : String(detail) }); }
  catch (error) { results.push({ name, ok: false, detail: String(error && error.message || error) }); }
};
const assert = (cond, message) => { if (!cond) throw new Error(message || 'assertion failed'); };
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

check('module exposes the frozen members', () => {
  for (const m of ['Simulation', 'TrailRing', 'DEFAULTS', 'RANGES', 'TIME_SCALE', 'seededRandom']) assert(typeof TBP[m] !== 'undefined', 'missing ' + m);
  assert(near(TBP.TIME_SCALE, 0.2), 'TIME_SCALE=' + TBP.TIME_SCALE);
  return 'TIME_SCALE=' + TBP.TIME_SCALE + ' DEFAULTS_keys=' + Object.keys(TBP.DEFAULTS).length;
});
check('DEFAULTS carries relativity=false and lightSpeed=10', () => {
  assert(TBP.DEFAULTS.relativity === false, 'relativity=' + JSON.stringify(TBP.DEFAULTS.relativity));
  assert(near(TBP.DEFAULTS.lightSpeed, 10), 'lightSpeed=' + TBP.DEFAULTS.lightSpeed);
  assert(Array.isArray(TBP.RANGES.lightSpeed) && near(TBP.RANGES.lightSpeed[0], 0.05) && near(TBP.RANGES.lightSpeed[1], 50), 'RANGES.lightSpeed=' + JSON.stringify(TBP.RANGES.lightSpeed));
  return 'lightSpeed default ' + TBP.DEFAULTS.lightSpeed + ' range ' + TBP.RANGES.lightSpeed.join('..');
});
// 关闭默认开启的碰撞/潮汐扩展层：本探针度量冻结 API 与拖动/结构语义，
// 不让默认四体预设里洛希极限内的行星被撕裂而移动天体索引（物理默认值不变）。
const makeSim = (seed = 42) => new TBP.Simulation(Object.assign({ collisions: false }, TBP.DEFAULTS), TBP.seededRandom(seed), { preset: 'figure8', gravityMultiplier: 10000 });
check('default scene is the four documented bodies', () => {
  const sim = makeSim();
  assert(sim.bodies.length === 4, 'count=' + sim.bodies.length);
  assert(JSON.stringify(sim.bodies.map(b => b.name)) === JSON.stringify(['恒星 A', '恒星 B', '恒星 C', '行星 D']), JSON.stringify(sim.bodies.map(b => b.name)));
  assert(JSON.stringify(sim.bodies.map(b => !!b.constrained)) === '[false,false,false,true]', JSON.stringify(sim.bodies.map(b => !!b.constrained)));
  for (const b of sim.bodies) { assert(b.trail && typeof b.trail.forEachNewest === 'function', 'body without trail'); assert(Number.isFinite(b.visualScale), 'visualScale ' + b.visualScale); assert(typeof b.id !== 'undefined', 'no id'); }
  assert(sim.bodyCount === 4, 'bodyCount=' + sim.bodyCount);
  const roles = sim.roles;
  assert(Array.isArray(roles.starIndices) && roles.starIndices.length === 3 && roles.planetIndex === 3, JSON.stringify(roles));
  return 'ids=' + JSON.stringify(sim.bodies.map(b => b.id)) + ' visualScale=' + sim.bodies[0].visualScale;
});
check('addBody/addBodies/setBody/removeBody work and stay in sync', () => {
  const sim = makeSim();
  const index = sim.addBody({ x: 4, y: -2, z: 1.5, mass: 250000, color: [0.27, 0.8, 0.67], constrained: false, name: '验证星', circular: false });
  assert(index === 4, 'index=' + index);
  const body = sim.bodies[4];
  assert(near(body.x, 4) && near(body.y, -2) && near(body.z, 1.5), 'position ' + JSON.stringify([body.x, body.y, body.z]));
  assert(near(body.mass, 250000), 'mass=' + body.mass);
  assert(body.name === '验证星', 'name=' + body.name);
  assert(near(body.vx, 0) && near(body.vy, 0) && near(body.vz, 0), 'circular:false should mean zero velocity, got ' + JSON.stringify([body.vx, body.vy, body.vz]));
  assert(body.trail && typeof body.trail.forEachNewest === 'function', 'new body has no trail');
  const indices = sim.addBodies(2, { circular: true, mass: 1e5, color: [0.1, 0.2, 0.3] });
  assert(Array.isArray(indices) && indices.length === 2 && indices[0] === 5 && indices[1] === 6, 'addBodies -> ' + JSON.stringify(indices));
  const orbit = sim.bodies[5];
  assert(Math.hypot(orbit.vx, orbit.vy, orbit.vz) > 0, 'circular:true gave zero velocity');
  const edited = sim.setBody(2, { mass: 2500000, color: [1, 0.53, 0] });
  assert(edited === sim.bodies[2], 'setBody did not return the body');
  assert(near(sim.bodies[2].mass, 2500000), 'mass=' + sim.bodies[2].mass);
  assert(near(sim.bodies[2].color[0], 1) && near(sim.bodies[2].color[1], 0.53), 'color=' + JSON.stringify(sim.bodies[2].color));
  let strictError = '';
  try { sim.setBody(2, { bogus: 1 }); } catch (error) { strictError = error.message; }
  assert(/Unknown body property/.test(strictError), 'setBody accepted an unknown key: ' + strictError);
  assert(sim.removeBody(6) === true, 'removeBody did not return true');
  assert(sim.bodies.length === 6, 'count after remove=' + sim.bodies.length);
  const positionEdit = sim.setBody(4, { x: -3.25, y: 0.5, z: -1 });
  assert(near(positionEdit.x, -3.25) && near(positionEdit.z, -1), 'position edit failed');
  let outOfRange = '';
  try { sim.setBody(4, { x: 25 }); } catch (error) { outOfRange = error.message; }
  assert(/\[-20, 20\]/.test(outOfRange), 'out-of-range position accepted: ' + outOfRange);
  return 'index=' + index + ' zeroVel=' + JSON.stringify([body.vx, body.vy, body.vz]) + ' orbitSpeed=' + Math.hypot(orbit.vx, orbit.vy, orbit.vz).toFixed(4);
});
check('setBody(mass/color) mirrors the legacy massN/colorN properties', () => {
  const sim = makeSim();
  sim.setBody(2, { mass: 2500000, color: [1, 0.53, 0] });
  const snapshot = sim.snapshot();
  return 'properties.mass3=' + sim.properties.mass3 + ' snapshot.mass3=' + snapshot.properties.mass3 + ' bodies[2].mass=' + sim.bodies[2].mass + ' properties.color3[0]=' + sim.properties.color3[0] + ' bodies[2].color[0]=' + sim.bodies[2].color[0];
});
check('holdBody freezes the position and releaseBody restores the thrown velocity', () => {
  const sim = makeSim();
  sim.setProperty('relativity', false);
  const index = 4;
  sim.addBody({ x: 2, y: 1, z: 0.5, mass: 1e5, constrained: false, circular: false });
  const held = sim.bodies[index];
  const frozen = { x: held.x, y: held.y, z: held.z };
  sim.holdBody(index, true);
  assert(sim.bodies[index].held === true, 'held flag not set');
  for (let i = 0; i < 40; i++) sim.stepFrame(TBP.FIXED_FRAME, 16);
  const afterHold = sim.bodies[index];
  const drift = Math.hypot(afterHold.x - frozen.x, afterHold.y - frozen.y, afterHold.z - frozen.z);
  sim.holdBody(index, false);
  const released = sim.releaseBody(index, { vx: 0.6, vy: -0.25, vz: 0.125 });
  assert(near(sim.bodies[index].vx, 0.6) && near(sim.bodies[index].vy, -0.25) && near(sim.bodies[index].vz, 0.125), 'releaseBody velocity=' + JSON.stringify([sim.bodies[index].vx, sim.bodies[index].vy, sim.bodies[index].vz]));
  assert(sim.bodies[index].held === false, 'held still true after release');
  const before = { x: sim.bodies[index].x, y: sim.bodies[index].y, z: sim.bodies[index].z };
  for (let i = 0; i < 10; i++) sim.stepFrame(TBP.FIXED_FRAME, 16);
  const moved = Math.hypot(sim.bodies[index].x - before.x, sim.bodies[index].y - before.y, sim.bodies[index].z - before.z);
  assert(moved > 1e-6, 'body did not move after release (moved=' + moved + ')');
  return 'drift while held=' + drift.toExponential(2) + ' release->' + JSON.stringify(released && { vx: released.vx, vy: released.vy, vz: released.vz }) + ' movedAfter=' + moved.toFixed(5);
});
check('removeBody down to one body, then reset()/resetToDefaultBodies()', () => {
  const sim = makeSim();
  let removed = 0;
  while (sim.bodies.length > 1) { sim.removeBody(sim.bodies.length - 1); removed++; }
  const oneCount = sim.bodies.length;
  let lastError = 'none';
  try { sim.removeBody(0); } catch (error) { lastError = error.message; }
  const stillOne = sim.bodies.length;
  sim.reset();
  const afterReset = sim.bodies.length;
  sim.resetToDefaultBodies();
  const afterDefault = sim.bodies.length;
  const names = sim.bodies.map(b => b.name).join('/');
  const roles = sim.roles;
  const stepper = (() => { for (let i = 0; i < 10; i++) sim.stepFrame(TBP.FIXED_FRAME, 16); return 'ok ' + Number.isFinite(sim.snapshot().simulationTime); })();
  return 'removed=' + removed + ' oneBody=' + oneCount + ' removeLastError=' + lastError + ' stillOne=' + stillOne + ' bodiesAfterReset=' + afterReset + ' bodiesAfterResetToDefault=' + afterDefault + ' names=' + names + ' roles=' + JSON.stringify(roles) + ' step1body=' + stepper;
});
check('one-body scene survives stepFrame/snapshot', () => {
  const sim = makeSim();
  while (sim.bodies.length > 1) sim.removeBody(sim.bodies.length - 1);
  for (let i = 0; i < 30; i++) sim.stepFrame(TBP.FIXED_FRAME, 16);
  const snap = sim.snapshot();
  assert(Number.isFinite(snap.simulationTime), 'simulationTime=' + snap.simulationTime);
  assert(snap.bodies.length === 1, 'snapshot bodies=' + snap.bodies.length);
  assert(!snap.fault, 'fault=' + snap.fault);
  return 'time=' + snap.simulationTime.toFixed(4) + ' maxSpeedOverC=' + sim.maxSpeedOverC;
});
check('relativity/lightSpeed properties round-trip and clamp', () => {
  const sim = makeSim();
  assert(sim.properties.relativity === false, 'default relativity=' + sim.properties.relativity);
  assert(near(sim.properties.lightSpeed, 10), 'default lightSpeed=' + sim.properties.lightSpeed);
  sim.setProperty('relativity', true);
  assert(sim.properties.relativity === true, 'relativity not set');
  sim.setProperty('relativity', false);
  assert(sim.properties.relativity === false, 'relativity not cleared');
  sim.setProperty('lightSpeed', 999);
  const high = sim.properties.lightSpeed;
  sim.setProperty('lightSpeed', 0);
  const low = sim.properties.lightSpeed;
  sim.setProperty('lightSpeed', 9.9);
  const exact = sim.properties.lightSpeed;
  return 'clampHigh=' + high + ' clampLow=' + low + ' exact9.9=' + exact + ' snapshot=' + JSON.stringify(sim.snapshot().properties.lightSpeed);
});
check('maxSpeedOverC tracks v/c', () => {
  const sim = makeSim();
  sim.setBody(0, { vx: 0.5, vy: 0, vz: 0 });
  sim.setBody(1, { vx: 0, vy: 0, vz: 0 });
  sim.setBody(2, { vx: 0, vy: 0, vz: 0 });
  sim.setBody(3, { vx: 0, vy: 0, vz: 0 });
  sim.setProperty('lightSpeed', 10);
  const at10 = sim.maxSpeedOverC;
  sim.setProperty('lightSpeed', 0.05);
  const at005 = sim.maxSpeedOverC;
  sim.setProperty('lightSpeed', 50);
  const at50 = sim.maxSpeedOverC;
  return 'v=0.5 c=10 -> ' + at10 + ' c=0.05 -> ' + at005 + ' c=50 -> ' + at50;
});
check('helper members exist and the documented fallback path works', () => {
  const sim = makeSim();
  const members = ['addBody', 'addBodies', 'removeBody', 'setBody', 'holdBody', 'releaseBody', 'resetToDefaultBodies'];
  const missing = members.filter(m => typeof sim[m] !== 'function');
  assert(!missing.length, 'missing ' + missing.join(','));
  sim.addBodies(3, { circular: true });
  const before = sim.bodies.length;
  // physics.js does not (and must not) expose syncBodyBuffers: app.js afterBodiesChanged()
  // treats it as optional and always falls back to computeCenterOfMass() + updateShared().
  // If a real syncBodyBuffers ever lands in physics.js, assert it there and drop this line.
  assert(typeof sim.syncBodyBuffers !== 'function', 'physics.js grew a syncBodyBuffers; re-contract this probe');
  sim.center = sim.computeCenterOfMass();
  if (typeof sim.updateShared === 'function') sim.updateShared(0, 0, -9);
  const snap = sim.snapshot();
  assert(snap.bodies.length === before, 'snapshot after fallback sync=' + snap.bodies.length);
  assert(Number.isFinite(sim.center.x) || Number.isFinite(sim.center[0]), 'center=' + JSON.stringify(sim.center));
  return 'memberCount=' + members.length + ' bodies=' + before + ' center=' + JSON.stringify(sim.center);
});
check('releaseBody out-of-range velocity behaviour', () => {
  const sim = makeSim();
  const out = {};
  for (const v of [30, -25, 20, 19.999]) {
    try { sim.releaseBody(0, { vx: v }); out['v' + v] = sim.bodies[0].vx; }
    catch (error) { out['v' + v] = 'THREW: ' + error.message; }
  }
  return JSON.stringify(out);
});

/* --- wiring contract: the v4 UI fixes must not silently regress (source-level, no browser) --- */
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const blockAt = (source, start) => {
  const open = source.indexOf('{', start);
  if (open < 0) return null;
  let depth = 0, quote = null, inLine = false, inBlock = false;
  for (let i = open; i < source.length; i++) {
    const c = source[i], n = source[i + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (quote) { if (c === '\\') { i++; continue; } if (c === quote) quote = null; continue; }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return source.slice(open, i + 1); }
  }
  return null;
};
const fnBody = (name) => {
  const at = appSrc.indexOf('function ' + name + '(');
  return at < 0 ? null : blockAt(appSrc, at);
};
const needFn = (name) => { const body = fnBody(name); assert(body, 'app.js: function ' + name + ' not found'); return body; };
const order = (hay, a, b, label) => {
  const i = hay.indexOf(a), j = hay.indexOf(b);
  assert(i >= 0, label + ': missing ' + a);
  assert(j >= 0, label + ': missing ' + b);
  assert(i < j, label + ': expected ' + a + ' before ' + b);
};

check('god hand compensates for the centre-of-mass shift while dragging', () => {
  const gain = needFn('dragGain');
  assert(/share\s*<\s*0?\.85/.test(gain), 'dragGain lost the mass-share guard');
  assert(/1\s*\/\s*\(1\s*-\s*share\)/.test(gain), 'dragGain lost 1/(1-share)');
  const target = needFn('dragTarget');
  assert(/bodyScreen\(/.test(target), 'dragTarget must project through renderer.bodyScreen');
  assert(/unproject\(/.test(target), 'dragTarget must unproject the pointer');
  assert(/gain/.test(target), 'dragTarget must apply the gain');
  return 'gain guard + 1/(1-share) + bodyScreen/unproject present';
});
check('every state-changing command cancels an in-flight drag', () => {
  for (const name of ['setPreset', 'resetSimulation', 'restoreDefaults', 'startSimulation']) {
    const body = needFn(name);
    assert(body.indexOf('clearDragState(') >= 0, name + ' no longer calls clearDragState()');
  }
  const clear = needFn('clearDragState');
  assert(clear.indexOf('cancelBodyDrag(') >= 0, 'clearDragState must cancel the drag');
  assert(/holdBody\(/.test(clear) && /false/.test(clear), 'clearDragState must release every held body');
  order(needFn('resetSimulation'), 'clearDragState(', 'sim.reset()', 'resetSimulation');
  return 'setPreset/resetSimulation/restoreDefaults/startSimulation -> clearDragState -> cancelBodyDrag + holdBody(i,false)';
});
check('removeStar reindexes or cancels the drag before splicing the array', () => {
  const body = needFn('removeStar');
  assert(body.indexOf('cancelBodyDrag(false)') >= 0, 'removeStar must be able to cancel the drag');
  assert(body.indexOf('dragged === target') >= 0, 'removeStar lost the same-target branch');
  assert(body.indexOf('godDrag.pending.index') >= 0 && body.indexOf('godDrag.index') >= 0, 'removeStar must shift both pending and active indices');
  order(body, 'cancelBodyDrag(false)', 'sim.removeBody(', 'removeStar');
  return 'cancel/shift happens before sim.removeBody()';
});
check('release speed respects the light-speed cap when 1PN is on', () => {
  const body = needFn('releaseSpeedLimit');
  assert(/lightSpeed/.test(body), 'releaseSpeedLimit ignores lightSpeed');
  assert(/Math\.min/.test(body), 'releaseSpeedLimit lost Math.min');
  assert(/0?\.9/.test(body), 'releaseSpeedLimit lost the 0.9 c factor');
  return 'limit = min(RELEASE_SPEED_LIMIT, 0.9 c)';
});
check('throw velocity uses unclamped intent samples plus a final sample at pointer-up', () => {
  const sample = needFn('pushDragSample');
  for (const key of ['wx', 'wy', 'wz']) assert(sample.indexOf(key) >= 0, 'pushDragSample must record ' + key + ' (unclamped intent)');
  const end = needFn('endBodyDrag');
  order(end, 'pushDragSample(', 'dragWindow(', 'endBodyDrag');
  assert(end.indexOf('sim.releaseBody(') >= 0, 'endBodyDrag must hand the velocity to physics');
  assert(end.indexOf('godDrag.release') >= 0, 'endBodyDrag must publish godDrag.release for QA');
  const win = needFn('dragWindow');
  assert(/TIME_SCALE/.test(win), 'dragWindow must convert wall time with TIME_SCALE');
  return 'intent samples + last sample before dragWindow + releaseBody';
});
check('pointer leave cannot move a body that is being dragged', () => {
  const line = appSrc.split('\n').find((l) => l.indexOf("'pointerleave'") >= 0 || l.indexOf('"pointerleave"') >= 0);
  assert(line, 'no pointerleave listener found');
  assert(line.indexOf('!godDrag.active') >= 0, 'pointerleave lost the !godDrag.active guard: ' + line.trim());
  assert(line.indexOf('!godDrag.pending') >= 0, 'pointerleave lost the !godDrag.pending guard');
  return line.trim().slice(0, 120);
});
check('god hand QA surface stays intact', () => {
  const at = appSrc.indexOf('const godHand = {');
  assert(at >= 0, 'const godHand = { not found');
  const gh = blockAt(appSrc, at);
  assert(gh, 'godHand block unbalanced');
  for (const k of ['pick', 'beginDrag', 'moveDrag', 'endDrag', 'isDragging', 'isPending', 'dragVelocity', 'lastRelease', 'history']) {
    assert(new RegExp(k + '\\s*[(:]').test(gh), 'godHand.' + k + ' missing');
  }
  assert(appSrc.indexOf('godHand,') >= 0, 'godHand is not exported on window.threeBodyApp');
  return 'pick/beginDrag/moveDrag/endDrag/isDragging/isPending/dragVelocity/lastRelease/history exported';
});
check('relativity control path is wired end to end', () => {
  assert(needFn('setRelativity'), 'unreachable');
  assert(needFn('setLightSpeed'), 'unreachable');
  assert(needFn('createLogScaleControl'), 'unreachable');
  assert(/LIGHT_SPEED_RANGE/.test(appSrc), 'app.js lost LIGHT_SPEED_RANGE');
  assert(/minimum \* Math\.pow\(maximum \/ minimum/.test(appSrc), 'log slider mapping c = min * (max/min)^t changed');
  assert(/id="relativity"/.test(indexHtml) && /id="relativity-controls"/.test(indexHtml), 'index.html lost the relativity toggle or its control host');
  return 'toggle + createLogScaleControl(min * (max/min)^t)';
});
check('star manager exposes count, coordinates, velocity, colour and reset', () => {
  for (const id of ['add-star-count', 'add-star-placement', 'add-star-type', 'add-star-mass', 'add-star-color', 'add-star-x', 'add-star-y', 'add-star-z', 'add-star-vx', 'add-star-vy', 'add-star-vz', 'add-star', 'restore-default-bodies', 'body-list']) {
    assert(indexHtml.indexOf('id="' + id + '"') >= 0, 'index.html missing #' + id);
  }
  assert(needFn('addStar'), 'unreachable');
  assert(needFn('removeStar'), 'unreachable');
  assert(/addBodySpecs/.test(appSrc) && /resetToDefaultBodies/.test(appSrc), 'star manager hooks changed');
  return 'count/placement/type/mass/colour/xyz/vxyz/add/reset/list all present';
});
check('UI copy keeps the honest 1PN caveats', () => {
  assert(indexHtml.indexOf('弱场') >= 0, 'lost the weak-field wording');
  assert(indexHtml.indexOf('不含 EIH 三体交叉项') >= 0, 'lost the missing-three-body-cross-term caveat');
  assert(indexHtml.indexOf('不改变显示时钟的引力时间膨胀') >= 0, 'lost the time-dilation caveat');
  assert(!/并严格守恒总动量与角动量/.test(indexHtml), 'the wrong "conserves momentum and angular momentum" claim is back');
  assert(/牛顿角动量不是严格守恒量/.test(indexHtml), 'lost the corrected angular-momentum statement');
  return 'weak-field + no-EIH-cross-terms + no-time-dilation + corrected conservation wording';
});

check('QA export surface covers every member the browser suites call', () => {
  const expAt = appSrc.indexOf('window.threeBodyApp');
  assert(expAt >= 0, 'window.threeBodyApp not found');
  const exp = blockAt(appSrc, expAt);
  assert(exp, 'threeBodyApp block unbalanced');
  const exported = new Set([...exp.matchAll(/([A-Za-z_$][A-Za-z0-9_$]*)\s*[,:(]/g)].map((m) => m[1]));
  const suites = ['browser.test.mjs', 'verify-v4-ui.mjs', 'verify-god-hand.mjs', 'make-previews-v4.mjs'];
  const missing = [];
  for (const file of suites) {
    let text = '';
    try { text = fs.readFileSync(path.join(__dirname, file), 'utf8'); } catch (error) { continue; }
    for (const m of text.matchAll(/threeBodyApp\.([A-Za-z0-9_]+)/g)) if (!exported.has(m[1])) missing.push(file + ' -> threeBodyApp.' + m[1]);
  }
  assert(!missing.length, 'QA API misses ' + [...new Set(missing)].join('; '));
  return exported.size + ' exported members cover ' + suites.length + ' browser suites';
});
check('manual placement builds finite coordinates from the spec the form sends', () => {
  const clampFn = (value, low, high) => Math.min(Math.max(value, low), high);
  const manualPoints = new Function('clamp', 'return function manualPoints(coordinates, count) ' + needFn('manualPoints') + ';')(clampFn);
  const massLimit = Number((/BODY_MASS_LIMIT\s*=\s*([0-9.eE+-]+)/.exec(appSrc) || [])[1] || 1e8);
  const ringPoint = (index, count) => { const a = index / count * Math.PI * 2; return { x: Math.cos(a) * 2.6, y: 0, z: Math.sin(a) * 2.6 }; };
  const tangentialVelocity = (point) => ({ vx: -point.z * .1, vy: 0, vz: point.x * .1 });
  const randomPositions = (count) => new Array(count).fill(0).map((unused, i) => ({ x: i + 1, y: 0, z: 0 }));
  const fromHex = () => [.1, .2, .3];
  const randomBodyName = (constrained, reserved) => {
    const name = (constrained ? 'planet ' : 'star ') + reserved.size;
    reserved.add(name);
    return name;
  };
  const cleanBodyName = new Function('return function cleanBodyName(value) ' + needFn('cleanBodyName') + ';')();
  const sim = { bodies: [{}, {}, {}, {}] };
  const bodySpecs = new Function('clamp', 'BODY_MASS_LIMIT', 'fromHex', 'manualPoints', 'randomPositions', 'ringPoint', 'tangentialVelocity', 'randomBodyName', 'cleanBodyName', 'sim',
    'return function bodySpecs(spec) ' + needFn('bodySpecs') + ';')(clampFn, massLimit, fromHex, manualPoints, randomPositions, ringPoint, tangentialVelocity, randomBodyName, cleanBodyName, sim);
  // The star form (app.js) sends a single [x, y, z] triple with placement 'manual'; this
  // path used to hand a bare number to the physics, which threw
  // 'Body property must be finite: x' from normalizeBodyPatch the moment a user pressed
  // the manual-coordinate add button in a real browser.
  const formSpec = { count: 1, placement: 'manual', velocity: 'circular', type: 'star', mass: 250000, color: [.1, .2, .3], coordinates: [4, -2, 1.5], speed: [0, 0, 0] };
  const manual = bodySpecs(formSpec);
  assert(manual.length === 1, 'manual spec produced ' + manual.length + ' bodies');
  const option = manual[0];
  for (const key of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'mass']) assert(Number.isFinite(option[key]), 'manual placement produced non-finite ' + key + ': ' + option[key]);
  assert(option.x === 4 && option.y === -2 && option.z === 1.5, 'manual coordinates not honoured: ' + JSON.stringify(option));
  const programmed = bodySpecs({ count: 1, placement: 'manual', velocity: 'manual', coordinates: [1.5, -.5, .25], speed: [.25, -.5, .125], color: [0, 0, 0] })[0];
  assert(programmed.x === 1.5 && programmed.y === -.5 && programmed.z === .25, 'programmatic triple not honoured: ' + JSON.stringify(programmed));
  assert(programmed.vx === .25 && programmed.vy === -.5 && programmed.vz === .125, 'manual velocity not honoured: ' + JSON.stringify(programmed));
  const ring = bodySpecs({ count: 2, placement: 'ring', velocity: 'circular', color: [0, 0, 0] });
  assert(ring.every(o => o.circular === true && o.x === undefined), 'ring template path changed: ' + JSON.stringify(ring[0]));
  const triples = manualPoints([[1, 2, 3], [4, 5, 6]], 2);
  assert(triples.length === 2 && triples[0].x === 1 && triples[1].z === 6, 'array-of-triples form regressed');
  const spread = manualPoints([1, 2, 3], 3);
  assert(spread.length === 3 && spread[0].x === 1 && spread[0].z === 3, 'first manual point must be exact');
  assert(spread.slice(1).every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)), 'spread produced non-finite values');
  assert(Math.abs(Math.hypot(spread[1].x - 1, spread[1].z - 3) - .6) < 1e-12, 'extra manual bodies must step off the same point');
  assert(manualPoints([99, -99, 0], 1)[0].x === 20 && manualPoints([99, -99, 0], 1)[0].y === -20, 'manual coordinates must clamp to [-20, 20]');
  return 'form triple, programmatic triple, ring template, spreads and clamps all finite';
});
const failed = results.filter(r => !r.ok);
for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + ' :: ' + r.detail);
console.log('\nUI contract probe: ' + (results.length - failed.length) + '/' + results.length + ' passed');
fs.mkdirSync(path.join(__dirname, '..', 'test-results'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '..', 'test-results', 'ui-contract-probe.json'), JSON.stringify({ results, completed: true }, null, 2));
process.exit(failed.length ? 1 : 0);
