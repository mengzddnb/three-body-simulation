/* Independent v4 UI verification (integrator's own, separate from tests/browser.test.mjs).
 * Drives real Chrome over CDP and exercises the three user-visible v4 features:
 * custom star creation, the God-hand select/drag/release-with-velocity interaction,
 * and the relativity switch, against the frozen window.threeBodyApp contract.
 * Usage: node three-body-browser/tests/verify-v4-ui.mjs
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
let executable;
for (const c of candidates) { try { await fs.access(c); executable = c; break; } catch {} }
if (!executable) throw new Error('Chromium not found');

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : '')); };
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'three-body-verify-'));
const chrome = spawn(executable, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', '--hide-scrollbars', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const delay = ms => new Promise(r => setTimeout(r, ms));
let socket;
try {
  const deadline = Date.now() + 25000;
  let port;
  while (Date.now() < deadline) {
    try { port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); if (port) break; } catch {}
    if (chrome.exitCode !== null) throw new Error('browser exited: ' + chrome.exitCode);
    await delay(80);
  }
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const page = list.find(t => t.type === 'page');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let counter = 0; const pending = new Map();
  const exceptions = [], requests = [];
  socket.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id) { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description || ''));
    if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++counter; const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 20000);
    pending.set(id, { resolve: r => { clearTimeout(timer); resolve(r); }, reject: e => { clearTimeout(timer); reject(e); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };
  const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', clickCount: 1, buttons: type === 'mouseReleased' ? 0 : 1 }, extra));
  const key = async (type, code, keyName, windowsVirtualKeyCode) => cdp('Input.dispatchKeyEvent', { type, code, key: keyName, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode });
  const state = () => evaluate('JSON.stringify((window.threeBodyApp.simulation.bodies||[]).map(b=>({x:b.x,y:b.y,z:b.z,vx:b.vx,vy:b.vy,vz:b.vz,mass:b.mass,held:!!b.held})))');

  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: pathToFileURL(path.join(root, 'index.html')).href + '?seed=42' });
  const start = Date.now();
  while (Date.now() - start < 20000) {
    if (await evaluate('!!(window.threeBodyApp && window.threeBodyApp.simulation && window.threeBodyApp.godHand)')) break;
    await delay(120);
  }
  await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  check('app boots with the v4 public API', await evaluate('!!(window.threeBodyApp.simulation && window.threeBodyApp.renderer && window.threeBodyApp.godHand && typeof window.threeBodyApp.addStar === "function" && typeof window.threeBodyApp.godHand.pick === "function")'));
  // The startup overlay covers the canvas until the simulation is started; without this the
  // click / drag checks below press the form instead of the universe.
  await evaluate('document.getElementById("start-simulation").click()');
  for (let i = 0; i < 60; i++) { if (await evaluate('window.threeBodyApp.settings.started')) break; await delay(100); }
  await delay(300);
  // Auto framing is always on and re-fits the camera every frame; the pointer checks need a
  // static projection, so the camera is frozen the same way the other browser suites do it.
  await evaluate('window.threeBodyApp.setPaused(true); window.threeBodyApp.setPanel(true); window.threeBodyApp.view.autoFrame = false');
  await delay(150);

  // --- custom stars -------------------------------------------------------
  const before = JSON.parse(await state());
  await evaluate('window.threeBodyApp.addStar({x:1.5,y:-0.5,z:0.25,mass:3e5,color:[0.2,0.8,0.9],name:"验证星"})');
  const after = JSON.parse(await state());
  check('addStar increases the body count', after.length === before.length + 1, before.length + ' -> ' + after.length);
  const star = after[after.length - 1];
  check('the new star uses the requested coordinates', Math.abs(star.x - 1.5) < 1e-12 && Math.abs(star.y + 0.5) < 1e-12 && Math.abs(star.z - 0.25) < 1e-12, JSON.stringify(star));
  check('the new star uses the requested mass', Math.abs(star.mass - 3e5) < 1e-6, 'mass=' + star.mass);
  const listed = await evaluate('JSON.stringify(window.threeBodyApp.bodyList().map(b=>b.name))');
  check('the star list shows the new star', listed.includes('验证星'), listed);
  // The paused scene has no animation frames, so force one draw before reading renderer stats.
  const visible = await evaluate('window.threeBodyApp.render(); window.threeBodyApp.renderer.stats.visibleBodies');
  check('the renderer draws every body', visible >= after.length, 'visibleBodies=' + visible + ' of ' + after.length);
  await evaluate('window.threeBodyApp.removeStar(' + (after.length - 1) + ')');
  check('removeStar removes it again', JSON.parse(await state()).length === after.length - 1);
  await evaluate('window.threeBodyApp.addStar({x:-1.2,y:0.9,z:0,mass:4e5,color:[0.95,0.6,0.3]})');
  const withFive = JSON.parse(await state());
  check('a star can be added a second time', withFive.length === after.length, 'count=' + withFive.length);

  // --- God hand: pick, select, drag, release with velocity ---------------
  const findBody = async () => {
    const scan = async mode => evaluate('(() => {const r=document.getElementById("universe").getBoundingClientRect();const ox=' + (mode === 'client' ? '0' : 'r.left') + ',oy=' + (mode === 'client' ? '0' : 'r.top') + ';for(let y=(mode==="client"?r.top+6:6);y<(mode==="client"?r.bottom-6:r.height-6);y+=6){for(let x=(mode==="client"?r.left+6:6);x<(mode==="client"?r.right-6:r.width-6);x+=6){const i=window.threeBodyApp.godHand.pick(x,y);if(i>=0)return {x,y,i};}}return null;})()'.replace(/mode==="client"/g, mode === 'client' ? 'true' : 'false'));
    return (await scan('client')) || (await scan('local'));
  };
  const target = await findBody();
  check('godHand.pick finds a body under the cursor', !!target, JSON.stringify(target));
  if (target) {
    await mouse('mousePressed', target.x, target.y);
    await delay(40);
    await mouse('mouseReleased', target.x, target.y);
    await delay(80);
    const selected = await evaluate('window.threeBodyApp.selectedIndex()');
    check('a left click selects the body under the cursor', selected === target.i, 'selected=' + selected + ' expected=' + target.i);
    await key('keyDown', 'Escape', 'Escape', 27); await key('keyUp', 'Escape', 'Escape', 27);
    await delay(60);
    check('Escape clears the selection', (await evaluate('window.threeBodyApp.selectedIndex()')) === -1);
    await mouse('mousePressed', target.x, target.y); await delay(30); await mouse('mouseReleased', target.x, target.y); await delay(60);
    const beforeDrag = JSON.parse(await state())[target.i];
    await mouse('mousePressed', target.x, target.y);
    for (let step = 1; step <= 6; step++) { await mouse('mouseMoved', target.x + step * 14, target.y); await delay(28); }
    const dragging = await evaluate('window.threeBodyApp.godHand.isDragging()');
    await mouse('mouseReleased', target.x + 84, target.y);
    await delay(90);
    const afterDrag = JSON.parse(await state())[target.i];
    const dx = afterDrag.x - beforeDrag.x, dy = afterDrag.y - beforeDrag.y, dz = afterDrag.z - beforeDrag.z;
    const moved = Math.hypot(dx, dy, dz);
    check('holding the left button moves the body in real time', dragging === true && moved > 0.05, 'isDragging=' + dragging + ' moved=' + moved.toFixed(4));
    check('releasing the button stops holding the body', afterDrag.held === false, 'held=' + afterDrag.held);
    // A release overwrites the previous velocity, so compare the released velocity itself with the
    // drag direction (subtracting the old velocity would mix in the unrelated initial motion).
    const vx = afterDrag.vx, vy = afterDrag.vy, vz = afterDrag.vz;
    const vlen = Math.hypot(vx, vy, vz);
    const alignment = vlen > 0 && moved > 0 ? (dx * vx + dy * vy + dz * vz) / (moved * vlen) : 0;
    check('the body keeps the drag velocity after release', vlen > 0.01 && alignment > 0.7, 'v=' + vlen.toFixed(4) + ' alignment=' + alignment.toFixed(3));
    const reported = await evaluate('JSON.stringify(window.threeBodyApp.godHand.dragVelocity())');
    check('the released velocity is exposed to QA', /[1-9]/.test(reported), reported);
  }

  // --- relativity --------------------------------------------------------
  const snapshots = async () => JSON.parse(await state());
  // A reset re-draws random initial velocities (documented behaviour), so determinism is checked
  // on one frozen state: restore it, integrate again, and compare. This keeps the relativity
  // comparison below on the same scene instead of on two unrelated random draws.
  await evaluate('window.threeBodyApp.setRelativity(false); window.threeBodyApp.resetSimulation()');
  const startState = (await snapshots()).map(b => ({ x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz }));
  const restoreStart = () => evaluate('(function(){var app=window.threeBodyApp,s=' + JSON.stringify(startState) + ';s.forEach(function(b,i){app.simulation.setBody(i,{x:b.x,y:b.y,z:b.z,vx:b.vx,vy:b.vy,vz:b.vz});});return true;})()');
  await evaluate('window.threeBodyApp.advanceFrames(700)');
  const newtonRunA = await snapshots();
  await restoreStart();
  await evaluate('window.threeBodyApp.advanceFrames(700)');
  const newtonRunB = await snapshots();
  const deterministic = newtonRunA.every((b, i) => Math.abs(b.x - newtonRunB[i].x) < 1e-12 && Math.abs(b.y - newtonRunB[i].y) < 1e-12);
  check('the same frozen state integrates identically twice', deterministic, 'max deviation=' + Math.max(...newtonRunA.map((b, i) => Math.abs(b.x - newtonRunB[i].x))).toExponential(2));
  await restoreStart();
  const toggled = await evaluate('window.threeBodyApp.setRelativity(true); window.threeBodyApp.setLightSpeed(0.4); JSON.stringify({r:window.threeBodyApp.simulation.properties.relativity, c:window.threeBodyApp.simulation.properties.lightSpeed})');
  check('the relativity switch reaches the physics core', /"r":true/.test(toggled) && /"c":0.4/.test(toggled), toggled);
  await evaluate('window.threeBodyApp.advanceFrames(700)');
  const relativistic = await snapshots();
  const divergence = Math.max(...newtonRunA.map((b, i) => Math.hypot(b.x - relativistic[i].x, b.y - relativistic[i].y, b.z - relativistic[i].z)));
  check('relativity changes the trajectory', divergence > 1e-4, 'max divergence over 700 frames at c=0.4: ' + divergence.toExponential(3));
  const overC = await evaluate('window.threeBodyApp.simulation.maxSpeedOverC');
  check('maxSpeedOverC is a finite, positive readout', Number.isFinite(overC) && overC > 0, 'maxSpeedOverC=' + overC);
  await evaluate('window.threeBodyApp.setRelativity(false); window.threeBodyApp.resetSimulation()');

  // --- limits and hygiene -------------------------------------------------
  const removeAll = await evaluate('(() => {const app=window.threeBodyApp;let n=app.bodyList().length;while(n>1){app.removeStar(n-1);n--;}let message="none";try{app.removeStar(0);}catch(error){message=String(error.message||error);}return JSON.stringify({count:app.bodyList().length,message});})()');
  let limit = {}; try { limit = JSON.parse(removeAll); } catch {}
  check('the last remaining body cannot be removed', limit.count === 1 && /last remaining body/i.test(limit.message || ''), removeAll);
  await evaluate('window.threeBodyApp.resetSimulation()');
  check('resetting restores the default four bodies', JSON.parse(await state()).length === 4);
  await evaluate('window.threeBodyApp.setPanel(true)');
  await delay(120);
  await evaluate('document.getElementById("toast") && document.getElementById("toast").classList.remove("visible")');
  await evaluate('Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))).then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))');
  const shot = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
  await fs.writeFile(path.join(root, 'test-results', 'verify-v4-ui.png'), Buffer.from(shot.data, 'base64'));
  check('no uncaught page exception during the whole session', exceptions.length === 0, exceptions.slice(0, 3).join(' | '));
  const external = requests.filter(u => !u.startsWith('file:') && !u.startsWith('data:'));
  check('the page issues no network request', external.length === 0, external.slice(0, 3).join(' | '));
  await fs.writeFile(path.join(root, 'test-results', 'verify-v4-ui-report.json'), JSON.stringify({ tests: results, exceptions, requests: external, completed: true }, null, 2));
} finally {
  try { socket && socket.close(); } catch {}
  try { chrome.kill(); } catch {}
  await delay(200);
  await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
}
const failed = results.filter(r => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' independent v4 UI checks passed');
process.exit(failed.length ? 1 : 0);
