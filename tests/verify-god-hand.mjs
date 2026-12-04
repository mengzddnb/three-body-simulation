// verify-god-hand.mjs - independent, pixel-level verification of the "god's hand" drag.
// Written by the integrator (not by the UI author) and driven through real CDP mouse
// events, so it does not share the assumptions of tests/browser.test.mjs.
// Run: node three-body-browser/tests/verify-god-hand.mjs
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const candidates = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].filter(Boolean);
let CHROME = null;
for (const candidate of candidates) { try { await access(candidate); CHROME = candidate; break; } catch {} }
if (!CHROME) throw new Error('Chrome or Edge not found');
const PAGE = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html')).href + '?seed=42';
const W = 1440, H = 960;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const report = (name, ok, detail) => { results.push({ name, ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + ' :: ' + detail); };

const dir = await mkdtemp(tmpdir() + '/tbgod-');
let chrome, ws;
const cleanup = async () => { try { ws && ws.readyState === 1 && ws.close(); } catch {} try { chrome && chrome.kill(); } catch {} await sleep(300); try { await rm(dir, { recursive: true, force: true }); } catch {} };

try {
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-extensions', '--disable-component-update', '--hide-scrollbars',
    '--user-data-dir=' + dir, 'about:blank'], { stdio: 'ignore' });
  let port = null;
  for (let i = 0; i < 120; i++) { try { const t = await readFile(dir + '/DevToolsActivePort', 'utf8'); port = t.split('\n')[0].trim(); if (port) break; } catch {} await sleep(250); }
  if (!port) throw new Error('no DevToolsActivePort');
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    try { const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json(); target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null; } catch {}
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('no page target');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); } });
  const errors = [];
  ws.addEventListener('message', (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || '')); });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('page exception: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
  const mouse = (type, x, y, buttons) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
  const key = async (k, vk) => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, code: k.length === 1 ? 'Key' + k.toUpperCase() : k });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, code: k.length === 1 ? 'Key' + k.toUpperCase() : k }); };

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: PAGE });
  for (let i = 0; i < 120; i++) { if (await ev('!!(window.threeBodyApp && window.threeBodyApp.godHand)').catch(() => false)) break; await sleep(250); }
  await sleep(700);
  // autoFrame re-fits view.distance every frame, which would cancel the wheel zoom below and
  // let the camera creep while a body is dragged. Freeze the camera the way the UI suite does.
  const freezeView = 'window.threeBodyApp.view.autoFrame = false; ' +
    'window.threeBodyApp.view.yaw = .6; window.threeBodyApp.view.pitch = -.35; window.threeBodyApp.view.distance = 9; ' +
    'window.threeBodyApp.view.tx = 0; window.threeBodyApp.view.ty = 0; true';
  // The startup overlay covers the canvas until the simulation is started; every later
  // pointer check would land on the form instead of the universe without this click.
  await ev('(function(){ if (window.threeBodyApp.settings.started) return true; document.getElementById("start-simulation").click(); return true; })()');
  for (let i = 0; i < 60; i++) { if (await ev('window.threeBodyApp.settings.started').catch(() => false)) break; await sleep(200); }
  await sleep(300);
  await ev('window.threeBodyApp.setPanel(false); window.threeBodyApp.setPaused(true); ' + freezeView);

  const rect = await ev('JSON.stringify((function(){var b=document.getElementById("universe").getBoundingClientRect();return {left:b.left,top:b.top,width:b.width,height:b.height};})())').then(JSON.parse);
  const pickSpace = await ev('(function(){ var a=window.threeBodyApp, b=document.getElementById("universe").getBoundingClientRect();' +
    ' for (var y=b.top+20; y<b.bottom-20; y+=9) for (var x=b.left+20; x<b.right-20; x+=9) { if (a.godHand.pick(x-b.left,y-b.top)>=0) return "local"; if (a.godHand.pick(x,y)>=0) return "page"; } return "none"; })()');
  report('picking is available in the default scene', pickSpace !== 'none', 'pick coordinate space = ' + pickSpace);
  const px = (x, y) => (pickSpace === 'local' ? [x - rect.left, y - rect.top] : [x, y]);
  const pickHit = async (x, y) => ev('window.threeBodyApp.godHand.pick(' + px(x, y)[0] + ',' + px(x, y)[1] + ')');

  // Find a draggable body: the heaviest star (default scene: three stars then a planet).
  const findBody = async () => {
    for (let y = Math.round(rect.top + 24); y < rect.top + rect.height - 24; y += 7) {
      for (let x = Math.round(rect.left + 24); x < rect.left + rect.width - 24; x += 7) {
        const i = await pickHit(x, y); if (i >= 0) return { index: i, x, y };
      }
    }
    return null;
  };
  // Screen centroid of one body, found by scanning the pick buffer around a guess.
  const centroid = async (index, gx, gy, reach = 30, step = 4) => {
    let sx = 0, sy = 0, n = 0;
    for (let dy = -reach; dy <= reach; dy += step) for (let dx = -reach; dx <= reach; dx += step) {
      const x = gx + dx, y = gy + dy; if (x < rect.left || y < rect.top || x > rect.left + rect.width || y > rect.top + rect.height) continue;
      if (await pickHit(x, y) === index) { sx += x; sy += y; n++; }
    }
    return n ? { x: sx / n, y: sy / n, n } : null;
  };

  // Self-diagnosing dump: when a drag check fails we need to know whether the app never
  // entered the drag state, whether it moved the wrong body, or whether this harness is
  // simply measuring the wrong pixels.
  const diag = async (label) => {
    const raw = await ev('JSON.stringify((function(){ var a=window.threeBodyApp, g=a.godHand, s=a.snapshot().simulation, bs=[];' +
      ' for (var i=0;i<s.bodies.length;i++) { var b=s.bodies[i], sc=a.renderer.bodyScreen(i);' +
      ' bs.push({ i:i, id:b.id, x:+b.x.toFixed(3), y:+b.y.toFixed(3), z:+b.z.toFixed(3), held:!!b.held, vx:+b.vx.toFixed(4),' +
      ' sx: sc?Math.round(sc.x):null, sy: sc?Math.round(sc.y):null }); }' +
      ' return { pending:g.isPending(), dragging:g.isDragging(), sel:a.renderer.selectedIndex, samples:(g.history()||[]).length,' +
      ' view:{ distance:+a.view.distance.toFixed(2), yaw:+a.view.yaw.toFixed(3), pitch:+a.view.pitch.toFixed(3), tx:+a.view.tx.toFixed(1), ty:+a.view.ty.toFixed(1) },' +
      ' bodies:bs }; })())');
    console.log('  [diag] ' + label + ' ' + raw);
    return JSON.parse(raw);
  };

  // Every interaction check starts from the same deterministic scene; restoreDefaults() also
  // cancels any leftover drag, so a stale capture from the previous check cannot leak in.
  const resetScene = async (label) => {
    await ev('window.threeBodyApp.restoreDefaults(); window.threeBodyApp.setPaused(true); window.threeBodyApp.setPanel(false); ' + freezeView);
    await sleep(220);
    await diag('scene reset for ' + label);
  };

  // ---------------------------------------------------------------- 1. tracking
  let body = await findBody();
  if (!body) throw new Error('no pickable body found in the default scene');
  await ev('window.threeBodyApp.selectBody(' + body.index + '); true');
  await diag('found body index=' + body.index + ' at ' + body.x + ',' + body.y + ' pickSpace=' + pickSpace + ' rect=' + JSON.stringify(rect));
  const start = await centroid(body.index, body.x, body.y);
  await mouse('mousePressed', body.x, body.y, 1);
  await sleep(60);
  await diag('after mousePressed');
  const DX = 120, DY = -48, STEPS = 8;
  let cx = body.x, cy = body.y;
  for (let s = 1; s <= STEPS; s++) { cx = body.x + DX * s / STEPS; cy = body.y + DY * s / STEPS; await mouse('mouseMoved', cx, cy, 1); await sleep(40); if (s === 1) await diag('after first move'); }
  await sleep(120);
  await diag('after ' + STEPS + ' moves to ' + Math.round(cx) + ',' + Math.round(cy));
  const after = await centroid(body.index, cx, cy);
  await diag('centroid(after)=' + JSON.stringify(after));
  const dragging = await ev('window.threeBodyApp.godHand.isDragging()');
  if (!start || !after) report('dragged body follows the pointer', false, 'centroid scan failed (start=' + JSON.stringify(start) + ' after=' + JSON.stringify(after) + ')');
  else {
    // Two different numbers matter. The absolute offset from the pointer is the grab offset
    // (where inside the sprite the user pressed) and is not a defect. The displacement error
    // is the real tracking metric: without the centre-of-mass compensation the body would
    // advance only (1 - m_i/M_total) of the pointer travel, i.e. ~0.33 * 130px of lag here.
    const offset = Math.hypot(after.x - cx, after.y - cy);
    const track = Math.hypot((after.x - start.x) - DX, (after.y - start.y) - DY);
    report('dragged body follows the pointer', track <= 9 && dragging, 'pointer moved ' + DX + ',' + DY + 'px; body centre moved ' + (after.x - start.x).toFixed(1) + ',' + (after.y - start.y).toFixed(1) + 'px; tracking error ' + track.toFixed(1) + 'px (uncompensated lag would be ~' + (Math.abs(DX) * 0.33).toFixed(0) + 'px); centre sits ' + offset.toFixed(1) + 'px from the pointer (grab offset)');
  }
  await mouse('mouseReleased', cx, cy, 0); await sleep(120);
  await diag('after mouseReleased');

  // ------------------------------------------------- 2. tracking while zoomed in
  await ev('window.threeBodyApp.setPaused(true); true');
  const zoomBefore = await ev('window.threeBodyApp.view.distance');
  // The wheel zoom was removed by design; set the camera distance directly instead so this
  // check still measures tracking at a second zoom level.
  await ev('window.threeBodyApp.view.distance = Math.max(3, ' + Number(zoomBefore) + ' * 0.6); window.threeBodyApp.renderer.render(); true');
  await sleep(120);
  const zoomAfter = await ev('window.threeBodyApp.view.distance');
  await diag('after direct zoom');
  const zoomed = await findBody();
  if (!zoomed) report('dragged body follows the pointer when zoomed', false, 'no pickable body after zoom');
  else {
    await ev('window.threeBodyApp.selectBody(' + zoomed.index + '); true');
    const zstart = await centroid(zoomed.index, zoomed.x, zoomed.y);
    await mouse('mousePressed', zoomed.x, zoomed.y, 1);
    let zx = zoomed.x, zy = zoomed.y;
    for (let s = 1; s <= 6; s++) { zx = zoomed.x + 60 * s / 6; zy = zoomed.y - 30 * s / 6; await mouse('mouseMoved', zx, zy, 1); await sleep(40); }
    await sleep(120);
    const zafter = await centroid(zoomed.index, zx, zy);
    const ztrack = zstart && zafter ? Math.hypot((zafter.x - zstart.x) - 60, (zafter.y - zstart.y) + 30) : NaN;
    const zoffset = zstart && zafter ? Math.hypot(zafter.x - zx, zafter.y - zy) : NaN;
    report('dragged body follows the pointer when zoomed', Number.isFinite(ztrack) && ztrack <= 9, 'distance ' + Number(zoomBefore).toFixed(2) + ' -> ' + Number(zoomAfter).toFixed(2) + ', drag 60,-30px tracking error ' + (Number.isFinite(ztrack) ? ztrack.toFixed(1) : 'n/a') + 'px (grab offset ' + (Number.isFinite(zoffset) ? zoffset.toFixed(1) : 'n/a') + 'px)');
    await mouse('mouseReleased', zx, zy, 0); await sleep(120);
    await ev('window.threeBodyApp.view.distance = ' + Number(zoomBefore) + '; window.threeBodyApp.renderer.render(); true');
    await sleep(80);
  }

  // ------------------------------------------------------------- 3. throw speed
  // A deliberately moderate flick, so the released speed stays below the clamp and the
  // arithmetic below is a real check rather than a saturated one.
  await resetScene('check 3');
  const grab = await findBody();
  await ev('window.threeBodyApp.selectBody(' + grab.index + '); true');
  await mouse('mousePressed', grab.x, grab.y, 1);
  // Small steps with short pauses: every step must land inside the 130 ms velocity window even
  // when the CDP round trip is slow, and +40px is fast enough to clear the +/-20 world clamp.
  for (let s = 1; s <= 8; s++) { await mouse('mouseMoved', grab.x + 5 * s, grab.y, 1); await sleep(25); }
  await mouse('mouseReleased', grab.x + 40, grab.y, 0);
  await sleep(150);
  const thrown = await ev('JSON.stringify(window.threeBodyApp.snapshot().simulation.bodies[' + grab.index + '])').then(JSON.parse);
  const rel = await ev('JSON.stringify(window.threeBodyApp.godHand.lastRelease())').then(JSON.parse);
  const tscale = await ev('window.ThreeBodyPhysics.TIME_SCALE');
  const releaseOk = rel && rel.index === grab.index && rel.simSeconds > 0;
  // Independent arithmetic: simSeconds must be TIME_SCALE * wallSeconds * speed, and the applied
  // velocity must be worldDelta / simSeconds (clamped to +/-20). This verifies the unit conversion
  // and that the throw *sets* the velocity instead of adding to it.
  const raw = releaseOk ? rel.worldDelta.x / rel.simSeconds : NaN;
  const expected = Math.max(-20, Math.min(20, raw));
  const applied = releaseOk && Math.abs(thrown.vx - rel.velocity.vx) < 1e-9 && thrown.held === false;
  const clockOk = releaseOk && Math.abs(rel.simSeconds - tscale * rel.wallSeconds * rel.speed) < 1e-12;
  const mathOk = releaseOk && Math.abs(expected - rel.velocity.vx) < 1e-6 * Math.max(1, Math.abs(expected));
  report('releasing after a flick throws the body with the measured drag velocity',
    releaseOk && applied && clockOk && mathOk && rel.velocity.vx > 0.1 && Math.sign(rel.velocity.vx) === 1,
    'drag +36px in ' + (releaseOk ? (rel.wallSeconds * 1000).toFixed(0) : '?') + 'ms -> worldDelta.x=' + (releaseOk ? rel.worldDelta.x.toFixed(4) : '?') + ', simSeconds=' + (releaseOk ? rel.simSeconds.toFixed(5) : '?') + ' (TIME_SCALE*speed=' + Number(tscale * (releaseOk ? rel.speed : 1)).toFixed(4) + '), worldDelta/simSeconds=' + (Number.isFinite(raw) ? raw.toFixed(3) : 'n/a') + ' -> applied vx=' + Number(thrown.vx).toFixed(3) + ' [set-not-added=' + applied + ', clock=' + clockOk + ', arithmetic=' + mathOk + ']');

  // ------------------------------------------- 4. flick, stop, then release = 0
  await resetScene('check 4');
  const hold = await findBody();
  await ev('window.threeBodyApp.selectBody(' + hold.index + '); true');
  await mouse('mousePressed', hold.x, hold.y, 1);
  for (let s = 1; s <= 5; s++) { await mouse('mouseMoved', hold.x + 20 * s, hold.y, 1); await sleep(16); }
  await sleep(420);
  await mouse('mouseReleased', hold.x + 100, hold.y, 0);
  await sleep(120);
  const stopped = await ev('JSON.stringify(window.threeBodyApp.snapshot().simulation.bodies[' + hold.index + '])').then(JSON.parse);
  const stale = await ev('JSON.stringify(window.threeBodyApp.godHand.lastRelease())');
  report('a flick that stops before release throws with ~zero velocity', Math.abs(stopped.vx) < 0.25, 'body.vx=' + Number(stopped.vx).toFixed(4) + ' lastRelease=' + String(stale).slice(0, 160));

  // ------------------------------------------------- 5. delete while dragging
  await resetScene('check 5');
  const before5 = await ev('window.threeBodyApp.snapshot().simulation.bodies.length');
  const del = await findBody();
  await ev('window.threeBodyApp.selectBody(' + del.index + '); true');
  const others = await ev('JSON.stringify(window.threeBodyApp.snapshot().simulation.bodies.map(function(b){return [b.id,b.x,b.y,b.z];}))').then(JSON.parse);
  const othersById = new Map(others.map(function(b){return [b[0], b];}));
  await mouse('mousePressed', del.x, del.y, 1);
  for (let s = 1; s <= 4; s++) { await mouse('mouseMoved', del.x + 12 * s, del.y + 8 * s, 1); await sleep(30); }
  await key('Delete', 46); await sleep(180);
  const after5 = await ev('window.threeBodyApp.snapshot().simulation.bodies.length');
  const dragging5 = await ev('window.threeBodyApp.godHand.isDragging()');
  const held5 = await ev('window.threeBodyApp.snapshot().simulation.bodies.filter(function(b){return b.held;}).length');
  const moved = await ev('JSON.stringify(window.threeBodyApp.snapshot().simulation.bodies.map(function(b){return [b.id,b.x,b.y,b.z];}))').then(JSON.parse);
  // Compare by body id: removeBody splices the array, so an index-wise diff is a false positive.
  let teleported = 0, maxShift = 0;
  for (const b of moved) { const o = othersById.get(b[0]); if (!o) continue;
    const d = Math.hypot(b[1] - o[1], b[2] - o[2], b[3] - o[3]); if (d > maxShift) maxShift = d; if (d > 0.5) teleported++; }
  await mouse('mouseReleased', del.x + 48, del.y + 32, 0); await sleep(120);
  report('deleting the dragged body cancels the drag and never teleports a neighbour',
    after5 === before5 - 1 && !dragging5 && !held5 && teleported === 0,
    'bodies ' + before5 + ' -> ' + after5 + ', dragging=' + dragging5 + ', held=' + held5 + ', displaced bodies=' + teleported + ' (max ' + maxShift.toFixed(3) + ' world units)');

  // --------------------------------------------------- 6. reset while dragging
  await resetScene('check 6');
  const rst = await findBody();
  await ev('window.threeBodyApp.selectBody(' + rst.index + '); true');
  await mouse('mousePressed', rst.x, rst.y, 1);
  for (let s = 1; s <= 4; s++) { await mouse('mouseMoved', rst.x + 14 * s, rst.y - 10 * s, 1); await sleep(30); }
  await key('r', 82); await sleep(400);
  const dragging6 = await ev('window.threeBodyApp.godHand.isDragging()');
  const held6 = await ev('window.threeBodyApp.snapshot().simulation.bodies.filter(function(b){return b.held;}).length');
  await mouse('mouseReleased', rst.x + 56, rst.y - 40, 0); await sleep(120);
  await ev('window.threeBodyApp.setPaused(false); true'); await sleep(700);
  const drift = await ev('(function(){ var a=window.threeBodyApp; var s1=a.snapshot().simulation.bodies.map(function(b){return [b.x,b.y,b.z];}); a.setPaused(true); return JSON.stringify({before:s1}); })()');
  const after6 = await ev('window.threeBodyApp.snapshot().simulation.bodies.filter(function(b){return b.held;}).length');
  report('reset during a drag cancels the drag and leaves no frozen body', !dragging6 && held6 === 0 && after6 === 0, 'dragging=' + dragging6 + ', held right after reset=' + held6 + ', held later=' + after6);

  // ------------------------------------------------------- 7. world clamp edge
  await resetScene('check 7');
  await ev('window.threeBodyApp.setPaused(true); true');
  const edge = await findBody();
  await ev('window.threeBodyApp.selectBody(' + edge.index + '); true');
  await mouse('mousePressed', edge.x, edge.y, 1);
  for (let s = 1; s <= 10; s++) { await mouse('mouseMoved', edge.x + 60 * s, edge.y, 1); await sleep(18); }   // far beyond the +/-20 world clamp
  const edgePos = await ev('JSON.stringify([window.threeBodyApp.snapshot().simulation.bodies[' + edge.index + '].x])').then(JSON.parse);
  await mouse('mouseReleased', edge.x + 600, edge.y, 0); await sleep(120);
  const edgeV = await ev('window.threeBodyApp.snapshot().simulation.bodies[' + edge.index + '].vx');
  // dragVelocity() only reports the *previous* release, so read the release record itself.
  const rel7 = await ev('JSON.stringify(window.threeBodyApp.godHand.lastRelease())').then(JSON.parse);
  report('shoving a body past the world clamp still throws it', !!rel7 && rel7.index === edge.index && Math.abs(edgeV) > 0.2, 'clamped x=' + Number(edgePos[0]).toFixed(2) + ', release vx=' + (rel7 ? Number(rel7.velocity.vx).toFixed(2) : 'null') + ', released vx=' + Number(edgeV).toFixed(3));

  // -------------------------------------------- 8. dragging far outside the canvas
  await resetScene('check 8');
  const out = await findBody();
  await ev('window.threeBodyApp.selectBody(' + out.index + '); true');
  const beforeOut = await ev('JSON.stringify(window.threeBodyApp.snapshot().simulation.bodies[' + out.index + '])').then(JSON.parse);
  await mouse('mousePressed', out.x, out.y, 1);
  // The first move only crosses the 6 px threshold and arms the drag; the body starts
  // following from the second one, so the leave check needs a second step here.
  await mouse('mouseMoved', out.x + 20, out.y + 10, 1); await sleep(80);
  await mouse('mouseMoved', out.x + 40, out.y + 20, 1); await sleep(120);
  const midOut = await ev('JSON.stringify(window.threeBodyApp.snapshot().simulation.bodies[' + out.index + '])').then(JSON.parse);  // after the drag, before the leave
  await ev('(function(){ var c=document.getElementById("universe"); c.dispatchEvent(new PointerEvent("pointerleave", {bubbles:true, pointerId:1, pointerType:"mouse"})); return true; })()');
  await sleep(200);
  const afterOut = await ev('JSON.stringify(window.threeBodyApp.snapshot().simulation.bodies[' + out.index + '])').then(JSON.parse);
  await mouse('mouseReleased', out.x + 40, out.y + 20, 0); await sleep(120);
  const rel8 = await ev('JSON.stringify(window.threeBodyApp.godHand.lastRelease())').then(JSON.parse);
  // Only the extra shift caused by leaving matters; the pointer travel before it is the drag.
  const jump = Math.hypot(afterOut.x - midOut.x, afterOut.y - midOut.y, afterOut.z - midOut.z);
  const dragged8 = Math.hypot(midOut.x - beforeOut.x, midOut.y - beforeOut.y, midOut.z - beforeOut.z);
  report('a pointer leaving the canvas does not make the dragged body jump', !!rel8 && rel8.index === out.index && dragged8 > 0.05 && jump < 0.5, 'drag moved ' + dragged8.toFixed(3) + ' world units, extra shift across pointerleave: ' + jump.toFixed(6) + ' (x ' + Number(midOut.x).toFixed(3) + ' -> ' + Number(afterOut.x).toFixed(3) + ', z ' + Number(midOut.z).toFixed(3) + ' -> ' + Number(afterOut.z).toFixed(3) + '); dragged from ' + Number(beforeOut.x).toFixed(3));

  // ------------------------------------------- 9. throw speed respects light speed
  await resetScene('check 9');
  await ev('window.threeBodyApp.setRelativity(true); window.threeBodyApp.setLightSpeed(0.5); window.threeBodyApp.setPaused(true); true');
  const fast = await findBody();
  await ev('window.threeBodyApp.selectBody(' + fast.index + '); true');
  await mouse('mousePressed', fast.x, fast.y, 1);
  for (let s = 1; s <= 5; s++) { await mouse('mouseMoved', fast.x + 80 * s, fast.y, 1); await sleep(8); }
  await mouse('mouseReleased', fast.x + 400, fast.y, 0); await sleep(150);
  const vc = await ev('JSON.stringify({v: window.threeBodyApp.snapshot().simulation.bodies[' + fast.index + '].vx, ratio: window.threeBodyApp.snapshot().simulation.maxSpeedOverC, c: window.threeBodyApp.simulation.properties.lightSpeed})').then(JSON.parse);
  const rel9 = await ev('JSON.stringify(window.threeBodyApp.godHand.lastRelease())').then(JSON.parse);
  await ev('window.threeBodyApp.setRelativity(false); true');
  report('a hard throw cannot exceed 0.9 c when 1PN is on', !!rel9 && rel9.index === fast.index && Math.abs(vc.v) <= 0.9 * vc.c + 1e-9, 'vx=' + Number(vc.v).toFixed(4) + ' at c=' + vc.c + ' (v/c=' + Number(vc.v / vc.c).toFixed(3) + '), release=' + (rel9 ? 'yes' : 'null'));

  report('no uncaught page exceptions during the whole run', errors.length === 0, errors.length ? errors.slice(0, 3).join(' | ') : 'clean');
} catch (error) {
  report('harness completed', false, String(error && error.stack || error));
} finally {
  await cleanup();
}
const failed = results.filter((r) => !r.ok).length;
console.log('\ngod-hand verification: ' + (results.length - failed) + '/' + results.length + ' checks passed');
process.exit(failed ? 1 : 0);
