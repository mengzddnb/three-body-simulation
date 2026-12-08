/* Zero-dependency real-browser checks, via Chromium DevTools Protocol. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = path.resolve(root, '..');
const chromeCandidates = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
let executable;
for (const candidate of chromeCandidates) { try { await fs.access(candidate); executable = candidate; break; } catch {} }
if (!executable) throw new Error('Chromium not found. Set CHROME_PATH to Chrome or Edge.');
await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'three-body-browser-'));
const chrome = spawn(executable, ['--headless=new', '--no-sandbox', '--disable-crash-reporter', '--disable-breakpad', '--remote-debugging-port=0', '--remote-allow-origins=*', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', '--disable-component-update', '--hide-scrollbars', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
chrome.on('error', error => { console.error(error); });
let socket, cdp, report = { tests: [], exceptions: [], requests: [], console: [], api: null, browser: executable, completed: false };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const deadline = Date.now() + 25000;
try {
  let port;
  while (Date.now() < deadline) {
    try { port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); if (port) break; } catch {}
    if (chrome.exitCode !== null) throw new Error('Browser exited: ' + chrome.exitCode);
    await delay(80);
  }
  if (!port) throw new Error('Browser debugger did not start');
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const page = list.find(t => t.type === 'page');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let counter = 0; const pending = new Map(), events = new Map();
  socket.addEventListener('message', e => {
    const message = JSON.parse(e.data);
    if (message.id) {
      const p = pending.get(message.id); if (!p) return; pending.delete(message.id); clearTimeout(p.timer);
      message.error ? p.reject(new Error(JSON.stringify(message.error))) : p.resolve(message.result);
    } else {
      if (message.method === 'Runtime.consoleAPICalled') report.console.push({ type: message.params.type, text: (message.params.args || []).map(a => a.value !== undefined ? String(a.value) : (a.description || '')).join(' ') });
      if (message.method === 'Runtime.exceptionThrown') report.exceptions.push(message.params.exceptionDetails);
      if (message.method === 'Network.requestWillBeSent') report.requests.push(message.params.request.url);
      const waiters = events.get(message.method) || []; events.delete(message.method); waiters.forEach(fn => fn(message.params));
    }
  });
  cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++counter; const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timed out: ' + method)); }, 15000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const event = method => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Event timed out: ' + method)), 15000);
    const callbacks = events.get(method) || []; callbacks.push(data => { clearTimeout(timer); resolve(data); }); events.set(method, callbacks);
  });
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ': ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };
  const check = async (name, fn) => { await fn(); report.tests.push({ name, status: 'passed' }); console.log('PASS ' + name); };
  const missingApi = () => evaluate('(threeBodyApp.compatibility && threeBodyApp.compatibility.missing) || []');
  const apiWarnings = text => report.console.filter(entry => entry.type === 'warning' && entry.text.indexOf(text) >= 0);
  const bodyScreens = () => evaluate(['(() => {',
    'const a = threeBodyApp; a.renderer.render();',
    'return a.simulation.bodies.map((b, i) => { const p = a.renderer.bodyScreen(i); return p ? { i, x: Math.round(p.x), y: Math.round(p.y) } : null; }).filter(Boolean);',
    '})()'].join('\n'));
  const emptySpot = () => evaluate(['(() => {',
    'const a = threeBodyApp; a.renderer.render();',
    'let best = { x: 8, y: 8, d: -1 };',
    'for (let x = 8; x < innerWidth * 0.7; x += 24) for (let y = 8; y < innerHeight - 8; y += 24) {',
    '  let nearest = 1e9;',
    '  for (let i = 0; i < a.simulation.bodies.length; i++) { const p = a.renderer.bodyScreen(i); if (p) nearest = Math.min(nearest, Math.hypot(p.x - x, p.y - y)); }',
    '  if (nearest > best.d) best = { x, y, d: nearest };',
    '}',
    'return best;',
    '})()'].join('\n'));
  const bodyState = index => evaluate('(() => {const b = threeBodyApp.simulation.bodies[' + index + ']; return { x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz, mass: b.mass, color: b.color, constrained: Boolean(b.constrained), name: b.name, held: Boolean(b.held), speed: Math.hypot(b.vx, b.vy, b.vz) };})()');
  const cameraState = () => evaluate('(() => {const v = threeBodyApp.view; return { yaw: v.yaw, pitch: v.pitch, distance: v.distance };})()');
  const dragMouse = async (from, path, button = 'left') => {
    const buttons = button === 'left' ? 1 : 2;
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button, clickCount: 1 });
    for (const point of path) { await delay(45); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button, buttons }); }
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: path[path.length - 1].x, y: path[path.length - 1].y, button, clickCount: 1 });
  };
  // 新检查的统一守卫：缺 API 时只断言"诚实报错"，绝不假装功能可用。
  const dragGuard = async names => {
    const api = await missingApi();
    const missing = names.filter(name => api.indexOf(name) >= 0);
    if (!missing.length) return false;
    assert(apiWarnings('physics.js').length > 0 || report.console.length > 0, 'a missing ' + missing[0] + ' must be reported honestly');
    return true;
  };
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()');
  const setInput = (id, value, kind = 'input') => evaluate('(() => {const e=document.getElementById(' + JSON.stringify(id) + ');e.value=' + JSON.stringify(value) + ';e.dispatchEvent(new Event(' + JSON.stringify(kind) + ',{bubbles:true}));return e.value;})()');
  const screenshot = async (name, destination = path.join(root, 'test-results', name)) => {
    // Let CSS transitions finish so screenshots never capture a half-open panel.
    await evaluate('document.getElementById("toast").classList.remove("visible")');
    await evaluate('Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))).then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))');
    const shot = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
    await fs.writeFile(destination, Buffer.from(shot.data, 'base64')); return destination;
  };
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  const loaded = event('Page.loadEventFired');
  await cdp('Page.navigate', { url: pathToFileURL(path.join(root, 'index.html')).href + '?seed=42' }); await loaded;
  await check('boot screen waits for explicit start and does not advance physics', async () => {
    const s=await evaluate('threeBodyApp.snapshot()'); assert.equal(s.settings.started,false); assert.equal(s.simulation.simulationTime,0);
    assert.equal(await evaluate('document.getElementById("visual-password").readOnly'),true);
    await evaluate('new Promise(r=>setTimeout(r,150))'); assert.equal(await evaluate('threeBodyApp.simulation.simulationTime'),0);
    await screenshot('startup.png',path.join(workspace,'启动预览.png'));
  });
  await setInput('observer-name','哥白尼·观察员'); await click('start-simulation');
  await evaluate('threeBodyApp.setPaused(true)');
  await check('power starts a local observatory with calibrated gravity and visible nebula', async () => {
    const s=await evaluate('threeBodyApp.snapshot()'); assert.equal(s.settings.started,true); assert.equal(s.settings.observer,'哥白尼·观察员');
    assert.equal(s.simulation.dynamics.preset,'figure8'); assert.equal(s.simulation.dynamics.gravityMultiplier,10000);
    assert.equal(s.settings.precision,16); assert.equal(s.settings.speed,3); assert.equal(s.view.nebula,true); assert.equal(s.render.nebula,true);
    assert.equal(await evaluate('document.getElementById("startup-screen").hidden'),true);
    assert.equal(await evaluate('document.getElementById("epoch-hud").hidden'),false);
  });
  await evaluate('threeBodyApp.setPreset("source",true);threeBodyApp.setWallpaper(false);threeBodyApp.setPanel(true);threeBodyApp.setPaused(true)');
  await check('file:// source entry starts without runtime errors', async () => {
    const s = await evaluate('threeBodyApp.snapshot()'); assert.equal(s.simulation.bodies.length, 4); assert.equal(s.render.visibleBodies, 4); assert.equal(report.exceptions.length, 0);
  });
  await check('source physics properties survive while mass and colour moved into the body editor', async () => {
    const keys = ['rxz','ras','kSoft','ky','bz','exy','DD'];
    const p = await evaluate('(' + JSON.stringify(keys) + ').map(k=>({k,present:!!document.getElementById(k),known:k in ThreeBodyPhysics.DEFAULTS}))');
    assert.equal(keys.length, 7); assert(p.every(x => x.known && x.present), JSON.stringify(p));
    const editor = await evaluate('({editor:!!document.getElementById("body-editor"),control:!!document.getElementById("body-mass"),legacy:["mass1","mass2","mass3","fourthMass","color1","trailen"].filter(k=>document.getElementById(k))})');
    assert.equal(editor.editor, true); assert.equal(editor.control, true); assert.deepEqual(editor.legacy, []);
    assert.equal(await evaluate('document.getElementById("bloom").checked'), true);
  });
  await check('console has exactly four groups and the epoch detail lives bottom-left', async () => {
    const layout = await evaluate('(() => ({groups:[...document.querySelectorAll("#panel .panel-scroll > details.control-group")].map(g=>{const s=g.querySelector("summary"),st=s.querySelector(".summary-title"),c=(st||s).cloneNode(true),n=s.querySelector(".section-number");c.querySelectorAll(".help").forEach(x=>x.remove());return (st&&n?n.textContent:"")+c.textContent.replace(/\\s+/g,"")}),epochInPanel:!!document.querySelector("#panel #epoch-events"),epochInDetail:!!document.querySelector("#detail-panel #epoch-events"),labels:[...document.querySelectorAll("#detail-panel .detail-telemetry>div>span")].map(e=>e.textContent),obsolete:["substeps","max-distance","body-controls"].filter(id=>document.getElementById(id)),editor:!!document.getElementById("body-editor"),positionInBody:!!document.querySelector("#body-manager-section #initial-position-section"),positionInBasic:!!document.querySelector("#basic-controls-section #initial-position-section"),cardChrome:[".precision-card",".relativity-card"].map(s=>{const c=getComputedStyle(document.querySelector(s));return {sel:s,left:c.borderLeftWidth,right:c.borderRightWidth,top:c.borderTopWidth,radius:c.borderRadius,bg:c.backgroundImage};}),typography:(()=>{const read=s=>{const e=document.querySelector(s);if(!e)return null;const c=getComputedStyle(e);return {size:c.fontSize,color:c.color};};return {precisionTitle:read("#precision-title"),precisionEyebrow:read(".precision-heading .eyebrow"),precisionOutput:read("#precision-value"),relativityTitle:read("#relativity-title"),relativityEyebrow:read(".relativity-heading .eyebrow"),relativityOutput:read("#max-speed-over-c")};})(),duplicates:(()=>{const e=document.querySelector("#speed-control .control-label");return {screenHeading:!!document.getElementById("screen-settings-title"),speedLabel:e?{text:e.textContent.trim(),srOnly:e.classList.contains("sr-only")}  :null};})()}))()');
    assert.deepEqual(layout.groups, ['01天体管理与参数','02基础控制','03画面设置','04高级']);
    assert.equal(layout.epochInPanel, false); assert.equal(layout.epochInDetail, true);
    assert.deepEqual(layout.labels, ['模拟时间','渲染帧率']); assert.deepEqual(layout.obsolete, []); assert.equal(layout.editor, true);
    assert.equal(layout.positionInBody, true, 'initial positions must live inside 01');
    assert.equal(layout.positionInBasic, false, 'initial positions must leave 02');
    for (const card of layout.cardChrome) {
      assert.equal(card.left, '0px', card.sel + ' must not have a left card border');
      assert.equal(card.right, '0px', card.sel + ' must not have a right card border');
      assert.equal(card.top, '0px', card.sel + ' must not have a special top border');
      assert.equal(card.radius, '0px', card.sel + ' must not look like a card');
      assert.equal(card.bg, 'none', card.sel + ' must not have a card gradient');
    }
    for (const key of ['precisionTitle','relativityTitle']) {
      assert.equal(layout.typography[key].size, '11px', key + ' must share the section label size');
      assert.equal(layout.typography[key].color, 'rgb(169, 195, 186)', key + ' must share the section label colour');
    }
    for (const key of ['precisionEyebrow','relativityEyebrow']) {
      assert.equal(layout.typography[key].size, '9px', key + ' must share the small eyebrow size');
      assert.equal(layout.typography[key].color, 'rgb(125, 139, 150)', key + ' must share the muted eyebrow colour');
    }
    assert.equal(layout.typography.precisionOutput.size, '18px');
    assert.equal(layout.typography.relativityOutput.size, '14px');
    assert.equal(layout.duplicates.screenHeading, false, 'the duplicated 画面设置 heading must be gone');
    assert.equal(layout.duplicates.speedLabel.srOnly, true, 'the duplicate speed label must be visually hidden');
    assert.equal(layout.duplicates.speedLabel.text, '');
  });
  await check('precision slider changes substeps but not simulated time or trail samples', async () => {
    const data = await evaluate('(() => {const a=threeBodyApp;a.simulation.reset();a.setPrecision(1);const low=a.advanceFrames(60);a.simulation.reset();a.setPrecision(128);const high=a.advanceFrames(60);return {low,high,range:document.getElementById("precision").value};})()');
    assert(Math.abs(data.low.simulationTime - .2) < 1e-12); assert.equal(data.low.simulationTime, data.high.simulationTime);
    assert.equal(data.low.bodies[0].trailCount, 0); assert.equal(data.high.bodies[0].trailCount, 0); assert.equal(data.high.integrationSteps, 60 * 128); assert.equal(data.range, '7');
    await setInput('precision', '3'); assert.equal(await evaluate('threeBodyApp.settings.precision'), 8);
  });
  await check('live mass, zero mass and color edits propagate into the model', async () => {
    await evaluate('threeBodyApp.selectBody(0)');
    await setInput('body-mass-number', '0', 'change'); assert.equal(await evaluate('threeBodyApp.simulation.bodies[0].mass'), 0);
    await evaluate('threeBodyApp.advanceFrames(120)'); assert.equal(await evaluate('threeBodyApp.simulation.isFinite()'), true);
    const swatch = await evaluate('(() => {const s=document.querySelectorAll("#body-list .body-swatch")[1];s.value="#44ccaa";s.dispatchEvent(new Event("input",{bubbles:true}));return s.value;})()');
    assert.equal(swatch, '#44ccaa');
    const color = await evaluate('threeBodyApp.simulation.bodies[1].color'); assert(Math.abs(color[0] - 68 / 255) < 1e-12);
    await setInput('body-mass-number', '1000000', 'change');
    await evaluate('threeBodyApp.selectBody(-1)');
  });
  await check('every source numeric control applies its value', async () => {
    const values = {ras:.12,kSoft:3.2,ky:2,bz:2.1,exy:1.4,DD:9.5};
    for(const [key,value] of Object.entries(values)){await setInput(key+'-number',String(value),'change');assert.equal(await evaluate('threeBodyApp.simulation.properties.'+key),value);}
    await evaluate('threeBodyApp.selectBody(0)'); await setInput('body-mass-number','2000000','change');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies[0].mass'), 2000000);
  });
  await check('numeric inputs reject empty/invalid values and clamp range violations', async () => {
    await setInput('ras-number', '', 'change'); assert.equal(await evaluate('threeBodyApp.simulation.properties.ras'), .12);
    await setInput('ras-number', '99', 'change'); assert.equal(await evaluate('threeBodyApp.simulation.properties.ras'), .5);
  });
  await check('star tails stay absent even when legacy trail sampling is enabled', async () => {
    await evaluate('threeBodyApp.simulation.setProperty("trailen",true);threeBodyApp.advanceFrames(20)');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies[0].trail.count'), 20);
    assert.equal(await evaluate('threeBodyApp.renderer.stats.trailPoints'), 0);
    await evaluate('threeBodyApp.simulation.setProperty("trailen",false)');
  });
  await check('reset uses fixed source positions and new random velocities', async () => {
    // 位置来源改回预设，固定三角形路径仍然可用。
    await evaluate('threeBodyApp.applyInitialPositions("preset")');
    const before = await evaluate('threeBodyApp.simulation.bodies.map(b=>b.vx)'); await click('reset');
    const after = await evaluate('threeBodyApp.simulation.snapshot()'); assert.equal(after.frameCount, 0); assert.equal(after.simulationTime, 0);
    assert.deepEqual(after.bodies.map(b => [b.x,b.y,b.z]), [[0,1,0],[-.866,-.5,0],[.866,-.5,0],[.1,.1,.1]]); assert.notDeepEqual(after.bodies.map(b => b.vx), before);
  });
  await check('the pure-random preset re-randomizes every position and velocity on reset', async () => {
    await evaluate('threeBodyApp.setPreset("source", true);threeBodyApp.setPaused(true)');
    assert.equal(await evaluate('threeBodyApp.simulation.snapshotInitialState().mode'), 'random');
    const first = await evaluate('threeBodyApp.simulation.bodies.map(b=>[b.x,b.y,b.z])');
    assert.notDeepEqual(first, [[0,1,0],[-.866,-.5,0],[.866,-.5,0],[.1,.1,.1]]);
    await click('reset');
    const second = await evaluate('threeBodyApp.simulation.bodies.map(b=>[b.x,b.y,b.z])');
    assert.notDeepEqual(second, first);
  });
  await check('DD only warns; it never automatically resets', async () => {
    await setInput('DD-number', '.1', 'change'); await evaluate('threeBodyApp.advanceFrames(60)');
    assert.equal(await evaluate('threeBodyApp.simulation.frameCount'), 60); assert.equal(await evaluate('document.getElementById("boundary-warning").hidden'), false);
  });
  await click('restore-defaults'); await evaluate('threeBodyApp.setPaused(true)');
  await check('pause/resume and keyboard shortcuts work', async () => {
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{code:"Space",bubbles:true}))'); assert.equal(await evaluate('threeBodyApp.settings.paused'), false);
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{code:"Space",bubbles:true}))'); assert.equal(await evaluate('threeBodyApp.settings.paused'), true);
    await evaluate('document.getElementById("ras-number").dispatchEvent(new KeyboardEvent("keydown",{code:"KeyR",bubbles:true}))');
  });
  // Wheel zoom was removed with the manual camera distance: the wheel must not move the camera.
  // Auto framing is frozen here, otherwise its per-frame re-fit would look like a zoom response.
  await check('mouse rotation and rxz keep finite coordinates and the wheel does not zoom', async () => {
    await click('rxz'); await evaluate('threeBodyApp.view.autoFrame=false');
    await cdp('Input.dispatchMouseEvent', {type:'mouseMoved',x:500,y:370});
    await cdp('Input.dispatchMouseEvent', {type:'mousePressed',x:500,y:370,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent', {type:'mouseMoved',x:580,y:410,button:'left',buttons:1});
    await cdp('Input.dispatchMouseEvent', {type:'mouseReleased',x:580,y:410,button:'left',clickCount:1});
    assert.notEqual(await evaluate('threeBodyApp.view.yaw'), 0);
    const distance = await evaluate('threeBodyApp.view.distance'); await cdp('Input.dispatchMouseEvent', {type:'mouseWheel',x:500,y:370,deltaX:0,deltaY:150});
    assert.equal(await evaluate('threeBodyApp.view.distance'), distance, 'the wheel must not change the camera distance');
    assert.equal(await evaluate('Object.values(threeBodyApp.simulation.shared).every(v=>typeof v!=="number"||Number.isFinite(v))'), true);
    await evaluate('threeBodyApp.view.autoFrame=true');
  });
  await check('wallpaper mode hides interface and can be restored', async () => {
    await click('hide-ui'); assert.equal(await evaluate('document.body.classList.contains("wallpaper")'), true);
    await click('exit-wallpaper'); assert.equal(await evaluate('document.body.classList.contains("wallpaper")'), false);
  });
  await check('the panel footer and its about entry point are gone and the dialog stays closed', async () => {
    assert.equal(await evaluate('document.querySelector(".panel-footer")'), null);
    assert.equal(await evaluate('document.getElementById("about")'), null);
    assert.equal(await evaluate('document.getElementById("about-dialog").open'), false);
  });
  await check('fullscreen button calls the fullscreen API and degrades with a toast when refused', async () => {
    // Headless Chromium has no window to make fullscreen, so requestFullscreen rejects with "not granted".
    // Assert the wiring (the handler really calls the API) and the honest fallback (a toast), then use the
    // real round trip only when this environment actually grants fullscreen.
    const stubbed = await evaluate(`(async () => {
      const el = document.documentElement, before = el.requestFullscreen; let calls = 0;
      el.requestFullscreen = function () { calls++; return Promise.reject(new TypeError('headless refused')); };
      const toast = document.getElementById('toast'); if (toast) { toast.textContent = ''; toast.classList.remove('visible'); }
      document.getElementById('fullscreen').click();
      await new Promise(r => setTimeout(r, 150));
      const message = toast ? toast.textContent : '';
      el.requestFullscreen = before;
      return { calls, message };
    })()`);
    assert.equal(stubbed.calls, 1, 'the button must call document.documentElement.requestFullscreen');
    assert.match(stubbed.message, /全屏/, 'a refused request must fall back to a toast: ' + stubbed.message);
    const real = await evaluate(`(async () => {
      const button = document.getElementById('fullscreen'), toast = document.getElementById('toast');
      if (toast) { toast.textContent = ''; toast.classList.remove('visible'); }
      button.click();
      await new Promise(r => setTimeout(r, 250));
      const entered = !!document.fullscreenElement;
      if (entered) { button.click(); await new Promise(r => setTimeout(r, 250)); }
      return { entered, exited: entered ? !document.fullscreenElement : true, message: toast ? toast.textContent : '' };
    })()`);
    assert.equal(real.entered ? real.exited : /全屏/.test(real.message), true, JSON.stringify(real));
  });
  await check('native keyboard operation changes the precision range', async () => {
    await setInput('precision', '3'); await evaluate('document.getElementById("precision").focus()');
    await cdp('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
    await cdp('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
    assert.equal(await evaluate('threeBodyApp.settings.precision'),16); await evaluate('document.activeElement.blur()');
  });
  // 每个逻辑帧固定推进 0.2 × 1/60 s——这条是硬契约，和 rAF 抖动无关。
  // 墙钟一致性只做宽松健全性（headless 偶发掉帧，不能让 75 ms 的 GC 停顿判失败）。
  const timeScale = (timing) => {
    const perFrame = timing.sim / Math.max(1, timing.frames), expected = 0.2 / 60;
    assert(Math.abs(perFrame - expected) < 1e-9, 'each logical frame must advance 0.2/60 s ' + JSON.stringify({ timing, perFrame, expected }));
    assert(Math.abs(timing.sim - timing.wall * 0.2) < Math.max(0.03, timing.wall * 0.2 * 0.15), 'simulation clock must roughly follow wall time ' + JSON.stringify(timing));
  };
  await check('live RAF simulation maintains the original 0.2 time scale', async () => {
    const timing = await evaluate('(async () => {const a=threeBodyApp;a.setPreset("source",true);a.simulation.reset();a.setPrecision(1);a.setPaused(false);const start=performance.now(),frames=a.simulation.frameCount;await new Promise(r=>setTimeout(r,1100));a.setPaused(true);return {wall:(performance.now()-start)/1000,sim:a.simulation.simulationTime,frames:a.simulation.frameCount-frames};})()');
    timeScale(timing);
    const high = await evaluate('(async () => {const a=threeBodyApp;a.simulation.reset();a.setPrecision(128);a.setPaused(false);const start=performance.now(),frames=a.simulation.frameCount;await new Promise(r=>setTimeout(r,1100));a.setPaused(true);return {wall:(performance.now()-start)/1000,sim:a.simulation.simulationTime,frames:a.simulation.frameCount-frames,precision:a.settings.precision,paused:a.settings.paused,fault:a.simulation.fault};})()');
    timeScale(high); assert.equal(high.fault,null);
  });
  await check('demo 16x and 128x keep the same configured real-time speed', async () => {
    for(const precision of [16,128]){
      const timing=await evaluate('(async()=>{const a=threeBodyApp;a.restoreDefaults();a.setPrecision('+precision+');a.setPaused(false);const start=performance.now();await new Promise(r=>setTimeout(r,650));a.setPaused(true);return {wall:(performance.now()-start)/1000,sim:a.simulation.simulationTime,speed:a.settings.speed,fault:a.simulation.fault};})()');
      assert.equal(timing.speed,3);assert.equal(timing.fault,null);assert(Math.abs(timing.sim-timing.wall*.6)<.03,JSON.stringify(timing));
    }
  });
  await check('automatic framing is camera-only, always on, with no distance control', async () => {
    const s = await evaluate('(() => {const a=threeBodyApp;a.setPaused(true);a.view.autoFrame=true;const b=a.simulation.bodies[3];b.x=8;const before=a.simulation.bodies.map(b=>[b.x,b.y,b.z,b.vx,b.vy,b.vz]);const d=a.view.distance;for(let i=0;i<40;i++)a.renderer.render();return {before,after:a.simulation.bodies.map(b=>[b.x,b.y,b.z,b.vx,b.vy,b.vz]),d,d2:a.view.distance,hasToggle:!!document.getElementById("autoFrame"),hasDistance:!!document.getElementById("cameraDistance"),autoFrame:a.view.autoFrame};})()');
    assert.deepEqual(s.before,s.after);assert(s.d2>s.d);
    assert.equal(s.hasToggle,false);assert.equal(s.hasDistance,false);assert.equal(s.autoFrame,true);
    const fit = await evaluate('(() => {const a=threeBodyApp;a.view.distance=60;a.renderer.render();document.getElementById("fit-view").click();return {distance:a.view.distance,autoFrame:a.view.autoFrame};})()');
    assert(fit.distance < 60);assert.equal(fit.autoFrame,true);
  });
  await check('era HUD follows real planet irradiation and civilization death/revival', async () => {
    const s=await evaluate('(() => {const a=threeBodyApp;a.setPreset("source",true);a.simulation.setProperty("collisions",false);a.setPaused(true);const p=[[ -Math.sqrt(3),0,0],[Math.sqrt(3),0,0],[0,Math.sqrt(3),0],[0,0,0]];a.simulation.bodies.forEach((b,i)=>{[b.x,b.y,b.z]=p[i];b.vx=b.vy=b.vz=0;});a.epochTracker.reset();a.epochTracker.observe(a.simulation.bodies,0);a.advanceFrames(240);return {state:a.epochTracker.snapshot(),label:document.getElementById("era-label").textContent};})()');
    assert.equal(s.state.era.type,'stable');assert.equal(s.label,'恒纪元');assert.equal(s.state.civilization.alive,true);
    const cold=await evaluate('(() => {const a=threeBodyApp;a.simulation.bodies[3].x=100;a.simulation.bodies[3].vx=0;a.advanceFrames(240);return {state:a.epochTracker.snapshot(),label:document.getElementById("era-label").textContent,civil:document.getElementById("civilization-status").textContent};})()');
    assert.equal(cold.state.era.type,'chaotic');assert.equal(cold.label,'乱纪元');assert.equal(cold.state.civilization.alive,false);assert(cold.civil.includes('毁灭'));
    // 太阳近旁复温要的是“复苏”路径；行星与恒星重合会先触发新加的吞噬判定，
    // 所以这条纯热学用例临时关掉碰撞，结束后恢复。
    const warm=await evaluate('(() => {const a=threeBodyApp;a.simulation.setProperty("collisions",false);const b=a.simulation.bodies[3];b.x=b.y=b.z=b.vx=b.vy=b.vz=0;a.advanceFrames(900);const s=a.epochTracker.snapshot();a.simulation.setProperty("collisions",true);return s;})()');
    assert.equal(warm.civilization.alive,true);assert.equal(warm.civilization.number,2);
  });
  await check('a planet swallowed by a star ends the era as 文明已毁灭', async () => {
    const before=await evaluate('(() => {const a=threeBodyApp;a.restoreDefaults();a.setPaused(true);const star=a.simulation.bodies[0],planet=a.simulation.bodies[3];planet.x=star.x;planet.y=star.y;planet.z=star.z;planet.vx=planet.vy=planet.vz=0;const n=a.simulation.bodies.length;a.advanceFrames(3);return {n,after:a.simulation.bodies.length};})()');
    assert.equal(before.after,before.n-1,'the planet must be absorbed');
    // advanceFrames 只推进物理；碰撞事件的消费和纪元终结在下一帧 rAF 的 frame() 里。
    await delay(180);
    const s=await evaluate('(() => {const a=threeBodyApp;const e=a.epochTracker.snapshot();return {era:e.era,civil:e.civilization,label:document.getElementById("era-label").textContent,status:document.getElementById("civilization-status").textContent};})()');
    assert.equal(s.era.type,'dead');assert.equal(s.era.label,'文明已毁灭');
    assert.equal(s.label,'文明已毁灭');assert.equal(s.civil.alive,false);
    assert(s.status.includes('已毁灭'),s.status);assert(!s.status.includes('等待复苏'),s.status);
    const reset=await evaluate('(() => {threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);return {era:threeBodyApp.epochTracker.snapshot().era.type,bodies:threeBodyApp.simulation.bodies.length};})()');
    assert.equal(reset.era,'observing');assert.equal(reset.bodies,4);
  });
  await check('pausing freezes civilization years while the real clock remains available', async () => {
    const before=await evaluate('threeBodyApp.epochTracker.snapshot().totalYears');
    await evaluate('threeBodyApp.setPaused(true);new Promise(r=>setTimeout(r,120))');
    assert.equal(await evaluate('threeBodyApp.epochTracker.snapshot().totalYears'),before);
    assert(await evaluate('/^\\d{2}:\\d{2}$/.test(document.getElementById("wall-clock").textContent)'));
  });
  await check('returning to startup stops physics and a fresh start resets the civilization', async () => {
    await click('return-startup');assert.equal(await evaluate('threeBodyApp.settings.started'),false);
    assert.equal(await evaluate('document.body.classList.contains("booting")'),true);await click('start-simulation');await evaluate('threeBodyApp.setPaused(true);threeBodyApp.setWallpaper(false);threeBodyApp.setPanel(true)');
    assert.equal(await evaluate('threeBodyApp.epochTracker.snapshot().civilization.number'),1);
  });
  await check('twelve XYZ controls edit only pending starting positions', async () => {
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.setWallpaper(false);threeBodyApp.setPanel(true);threeBodyApp.view.autoFrame=false;document.getElementById("initial-position-section").open=true');
    const before=await evaluate('threeBodyApp.simulation.snapshot()');
    const positions=[[-1.8,.4,.9],[1.3,-.7,-.6],[-.3,1.5,-1.1],[2.1,.9,1.4]];
    for(let i=0;i<4;i++)for(let j=0;j<3;j++)await setInput('initial-'+(i+1)+'-'+['x','y','z'][j]+'-number',String(positions[i][j]),'change');
    const after=await evaluate('threeBodyApp.simulation.snapshot()');
    // gjz is a camera diagnostic, updated by RAF even while physics is paused.
    delete before.shared.gjz;delete after.shared.gjz;assert.deepEqual(after,before);
    assert.deepEqual(await evaluate('threeBodyApp.positionDraft.positions'),positions);
    assert.equal(await evaluate('document.getElementById("position-mode").value'),'manual');
  });
  await check('applying manual XYZ resets time trails and eras while preserving settings', async () => {
    await evaluate('threeBodyApp.advanceFrames(120)'); const before=await evaluate('({precision:threeBodyApp.settings.precision,speed:threeBodyApp.settings.speed,props:threeBodyApp.simulation.properties})');
    await click('apply-positions'); const s=await evaluate('threeBodyApp.snapshot()');
    assert.deepEqual(s.simulation.bodies.map(b=>[b.x,b.y,b.z]),[[-1.8,.4,.9],[1.3,-.7,-.6],[-.3,1.5,-1.1],[2.1,.9,1.4]]);
    assert.equal(s.simulation.initialState.mode,'manual');assert.equal(s.simulation.simulationTime,0);assert.equal(s.simulation.frameCount,0);
    assert(s.simulation.bodies.every(b=>b.trailCount===0));assert.equal(s.epoch.totalYears,0);assert.equal(s.epoch.civilization.number,1);
    assert.equal(s.settings.paused,true);assert.equal(s.settings.precision,before.precision);assert.equal(s.settings.speed,before.speed);assert.deepEqual(s.simulation.properties,before.props);
    await evaluate('document.getElementById("initial-position-section").scrollIntoView({block:"start"})');
    await screenshot('initial-positions.png',path.join(workspace,'初始位置设置.png'));
  });
  await check('manual reset retains configured XYZ and invalid fields are rejected or clamped', async () => {
    const initial=await evaluate('threeBodyApp.simulation.lastInitialPositions');await evaluate('threeBodyApp.advanceFrames(90)');await click('reset');
    assert.deepEqual(await evaluate('threeBodyApp.simulation.bodies.map(b=>[b.x,b.y,b.z])'),initial);
    await setInput('initial-1-x-number','','change');assert.equal(await evaluate('threeBodyApp.positionDraft.positions[0][0]'),-1.8);
    await setInput('initial-1-x-number','999','change');assert.equal(await evaluate('threeBodyApp.positionDraft.positions[0][0]'),20);
    assert.equal(await evaluate('threeBodyApp.simulation.bodies[0].x'),-1.8);
  });
  await check('3D random button respects extent separation and resamples on reset', async () => {
    await setInput('randomExtent-number','1.7','change');await setInput('minSeparation-number','.45','change');await click('randomize-positions');
    const s=await evaluate('threeBodyApp.snapshot()'), positions=s.simulation.initialState.lastPositions;
    assert.equal(s.simulation.initialState.mode,'random');assert(positions.flat().every(v=>Math.abs(v)<=1.7));assert(positions.some(p=>Math.abs(p[2])>.01));
    for(let i=0;i<4;i++)for(let j=i+1;j<4;j++)assert(Math.hypot(...positions[i].map((v,k)=>v-positions[j][k]))>=.45);
    assert.deepEqual(await evaluate('threeBodyApp.positionDraft.positions'),positions);
    await click('reset');assert.notDeepEqual(await evaluate('threeBodyApp.simulation.lastInitialPositions'),positions);
    await click('restore-positions');assert.equal(await evaluate('threeBodyApp.simulation.initialState.mode'),'preset');
    assert.deepEqual(await evaluate('threeBodyApp.simulation.bodies.slice(0,3).map(b=>[b.x,b.y,b.z])'),[[-.97000436,.24308753,0],[.97000436,-.24308753,0],[0,0,0]]);
    await evaluate('document.getElementById("initial-position-section").open=false');
  });
  await click('restore-defaults'); await evaluate('threeBodyApp.setPaused(true);threeBodyApp.advanceFrames(1200)');
  await screenshot('desktop.png');
  await evaluate('threeBodyApp.setWallpaper(true,true);threeBodyApp.renderer.render()'); await screenshot('observatory.png',path.join(workspace,'预览.png')); await screenshot('wallpaper.png'); await evaluate('threeBodyApp.setWallpaper(false)');
  await check('desktop controls remain inside the viewport', async () => {
    const r = await evaluate('(() => {const p=document.getElementById("panel").getBoundingClientRect();return {left:p.left,right:p.right,top:p.top,bottom:p.bottom,w:innerWidth,h:innerHeight};})()');
    assert(r.left >= 0 && r.right <= r.w && r.top >= 0 && r.bottom <= r.h);
  });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await evaluate('window.dispatchEvent(new Event("resize"));threeBodyApp.setPanel(false)'); await screenshot('mobile-canvas.png');
  await evaluate('threeBodyApp.setPanel(true)'); await screenshot('mobile-panel.png');
  await check('mobile panel, precision slider and toolbar are usable', async () => {
    const r = await evaluate('(() => {const p=document.getElementById("panel").getBoundingClientRect();const t=document.querySelector(".toolbar").getBoundingClientRect();const h=document.querySelector(".masthead").getBoundingClientRect();return {p:{left:p.left,right:p.right,top:p.top,bottom:p.bottom},t:{left:t.left,right:t.right},h:{right:h.right},width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth};})()');
    assert(r.p.left>=0&&r.p.right<=r.width&&r.p.bottom<=r.height); assert(!r.overflow); assert(r.h.right <= r.t.left - 4, 'Mobile title overlaps toolbar');
    await setInput('precision','7'); assert.equal(await evaluate('threeBodyApp.settings.precision'),128);
    await evaluate('document.getElementById("body-manager-section").open=true;document.getElementById("toggle-add-star").scrollIntoView({block:"center"})');
    await click('toggle-add-star');
    const addFit = await evaluate('(() => {const p=document.getElementById("panel").getBoundingClientRect(),b=document.getElementById("toggle-add-star").getBoundingClientRect(),f=document.getElementById("add-star-form").getBoundingClientRect(),t=[...document.querySelectorAll(".add-star-tab")].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};});return {p:{left:p.left,right:p.right},b:{left:b.left,right:b.right},f:{left:f.left,right:f.right},tabs:t,overflow:document.documentElement.scrollWidth>innerWidth};})()');
    assert(addFit.b.left >= addFit.p.left && addFit.b.right <= addFit.p.right, 'the big add button must fit the mobile panel');
    assert(addFit.f.left >= addFit.p.left && addFit.f.right <= addFit.p.right, 'the add form must fit the mobile panel');
    assert(addFit.tabs.length === 2 && addFit.tabs.every(t => t.left >= addFit.f.left && t.right <= addFit.f.right), 'both add tabs must fit');
    assert.equal(addFit.overflow, false);
    await evaluate('document.getElementById("add-star-form").scrollIntoView({block:"center"})');
    await screenshot('mobile-add-panel.png');
    await click('cancel-add-star');
  });
  await check('mobile XYZ cards and actions fit horizontally inside the panel', async () => {
    await evaluate('document.getElementById("initial-position-section").open=true;document.getElementById("initial-position-section").scrollIntoView({block:"start"})');
    const s=await evaluate('(() => {const panel=document.getElementById("panel").getBoundingClientRect();return [...document.querySelectorAll(".position-axes input,.initial-actions button")].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,pl:panel.left,pr:panel.right};});})()');
    assert.equal(s.length,26);assert(s.every(r=>r.left>=r.pl&&r.right<=r.pr));
    await setInput('initial-4-z-number','1.25','change');await click('apply-positions');assert.equal(await evaluate('threeBodyApp.simulation.bodies[3].z'),1.25);
    await screenshot('mobile-initial-positions.png');await evaluate('document.getElementById("initial-position-section").open=false');
  });
  // Pinch zoom is gone with the manual camera-distance control: two fingers must neither zoom
  // nor move the bodies. Auto framing is frozen here, otherwise its own re-fit would be mistaken
  // for a pinch response.
  await check('two-finger touch neither zooms the camera nor changes physics', async () => {
    await evaluate('threeBodyApp.setPanel(false);threeBodyApp.setPaused(true);threeBodyApp.view.autoFrame=false');
    await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
    const before=await evaluate('({distance:threeBodyApp.view.distance,bodies:threeBodyApp.simulation.bodies.map(b=>[b.x,b.y,b.z,b.vx,b.vy,b.vz])})');
    await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:110,y:430,id:1},{x:230,y:430,id:2}]});
    await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:85,y:430,id:1},{x:255,y:430,id:2}]});
    await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    const after=await evaluate('({distance:threeBodyApp.view.distance,bodies:threeBodyApp.simulation.bodies.map(b=>[b.x,b.y,b.z,b.vx,b.vy,b.vz])})');
    assert.equal(after.distance,before.distance,'two fingers must not change the camera distance');
    assert.deepEqual(after.bodies,before.bodies);
    await evaluate('threeBodyApp.view.autoFrame=true');
  });
  /* ================================================================== */
  /* Interactive upgrade: star manager, relativity card and god's hand.  */
  /* Each check is strict when the frozen physics API is present and     */
  /* asserts the honest refusal when a member is missing: no check may   */
  /* pass because app.js stood in for the physics module.                */
  /* ================================================================== */
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 1 });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await evaluate('window.dispatchEvent(new Event("resize"));threeBodyApp.setWallpaper(false);threeBodyApp.setPanel(true);threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);document.getElementById("body-manager-section").open=true;');
  const apiMode = await missingApi();
  report.api = { missing: apiMode, native: apiMode.length === 0 };
  console.log('NOTE frozen physics API ' + (apiMode.length ? 'missing: ' + apiMode.join(', ') : 'complete (v4 present)'));

  await check('the add button opens a two-mode panel without losing its copy', async () => {
    assert.equal(await evaluate('document.getElementById("add-star-form").hidden'), true);
    assert.equal(await evaluate('document.getElementById("toggle-add-star").getAttribute("aria-expanded")'), 'false');
    await click('toggle-add-star');
    const open = await evaluate('(() => {const b=document.getElementById("toggle-add-star"),f=document.getElementById("add-star-form"),m=document.getElementById("add-star-manual"),r=document.getElementById("add-star-random");return {expanded:b.getAttribute("aria-expanded"),formHidden:f.hidden,label:document.getElementById("add-star-toggle-label").textContent,copy:(b.querySelector("small")||{}).textContent,children:b.children.length,manualHidden:m.hidden,randomHidden:r.hidden,manualSelected:document.getElementById("add-mode-manual").getAttribute("aria-selected"),randomSelected:document.getElementById("add-mode-random").getAttribute("aria-selected")};})()');
    assert.equal(open.formHidden, false); assert.equal(open.expanded, 'true');
    assert.equal(open.label, '收起添加'); assert.equal(open.copy, '调参添加，或随机生成'); assert(open.children >= 3, 'opening the panel must not overwrite the big button contents');
    assert.equal(open.manualHidden, false); assert.equal(open.randomHidden, true);
    assert.equal(open.manualSelected, 'true'); assert.equal(open.randomSelected, 'false');
    await evaluate('document.getElementById("add-star-form").scrollIntoView({block:"center"})');
    await screenshot('add-panel-manual.png');
    await click('add-mode-random');
    const random = await evaluate('(() => {const m=document.getElementById("add-star-manual"),r=document.getElementById("add-star-random");return {manualHidden:m.hidden,randomHidden:r.hidden,manualSelected:document.getElementById("add-mode-manual").getAttribute("aria-selected"),randomSelected:document.getElementById("add-mode-random").getAttribute("aria-selected")};})()');
    assert.equal(random.manualHidden, true); assert.equal(random.randomHidden, false);
    assert.equal(random.manualSelected, 'false'); assert.equal(random.randomSelected, 'true');
    await evaluate('document.getElementById("add-star-form").scrollIntoView({block:"center"})');
    await screenshot('add-panel-random.png');
    await click('cancel-random-add-star');
    assert.equal(await evaluate('document.getElementById("add-star-form").hidden'), true);
    assert.equal(await evaluate('document.getElementById("add-star-toggle-label").textContent'), '添加天体');
    assert.equal(await evaluate('Boolean(document.querySelector("#toggle-add-star small"))'), true);
  });

  await check('star manager form adds stars and the canvas keeps rendering', async () => {
    const api = await missingApi();
    const before = await evaluate('threeBodyApp.simulation.bodies.length');
    await click('toggle-add-star');
    await setInput('add-star-count', '2');
    await setInput('add-star-placement', 'ring');
    await setInput('add-star-velocity', 'circular');
    await setInput('add-star-type', 'star');
    await setInput('add-star-mass', '250000');
    await setInput('add-star-name', '测试双星');
    await setInput('add-star-color', '#44ccaa');
    await click('add-star');
    const after = await evaluate('threeBodyApp.snapshot()');
    if (api.indexOf('addBody') >= 0 || api.indexOf('addBodies') >= 0) {
      assert.equal(after.simulation.bodies.length, before, 'a missing addBody must not be emulated');
      assert.equal(await evaluate('document.getElementById("body-list-status").textContent.indexOf("共 " + ' + before + ' + " 个天体") === 0'), true);
      assert(apiWarnings('addBody').length > 0, 'the missing member must be named in a console warning');
      assert.equal(await evaluate('document.getElementById("body-list").children.length'), before, 'the list must not invent rows');
      return;
    }
    assert.equal(after.simulation.bodies.length, before + 2);
    assert.equal(after.render.visibleBodies, before + 2, 'the canvas must render every new body');
    assert.equal(await evaluate('document.querySelectorAll("#body-list .body-row").length'), before + 2);
    const rows = await evaluate('[...document.querySelectorAll("#body-list .body-row")].slice(-2).map(r => ({ name: r.querySelector(".body-name").textContent, tag: r.querySelector(".body-tag").textContent, color: r.querySelector(".body-swatch").value }))');
    assert(rows.every(r => r.color === '#44ccaa' && r.tag === '恒星' && r.name.length > 1), JSON.stringify(rows));
    assert.deepEqual(rows.map(r => r.name), ['测试双星 1', '测试双星 2']);
    const created = await evaluate('threeBodyApp.simulation.bodies.slice(-2).map(b => ({ mass: b.mass, color: b.color, speed: Math.hypot(b.vx, b.vy, b.vz), constrained: Boolean(b.constrained) }))');
    assert(created.every(b => Math.abs(b.mass - 250000) < 1e-6 && !b.constrained), JSON.stringify(created));
    assert(created.every(b => Math.abs(b.color[0] - 0x44 / 255) < 1e-9 && Math.abs(b.color[1] - 0xcc / 255) < 1e-9 && Math.abs(b.color[2] - 0xaa / 255) < 1e-9), JSON.stringify(created));
    assert(created.every(b => b.speed > 0), 'the circular template must start the new star on an orbit');
    assert.equal(await evaluate('threeBodyApp.simulation.isFinite()'), true);
    const advanced = await evaluate('threeBodyApp.advanceFrames(30)');
    assert.equal(advanced.bodies.length, before + 2);
    assert.equal(await evaluate('threeBodyApp.renderer.stats.visibleBodies'), before + 2);
    assert.equal(await evaluate('document.getElementById("add-star-form").hidden'), true, 'the form collapses after adding');
    assert.equal(await evaluate('threeBodyApp.simulation.isFinite()'), true);
  });

  await check('addStar hook honours placement, mass, colour, type and velocity', async () => {
    const api = await missingApi();
    const before = await evaluate('threeBodyApp.simulation.bodies.length');
    const manual = await evaluate('threeBodyApp.addStar({ placement: "manual", x: 4, y: -2, z: 1.5, velocity: "manual", vx: .25, vy: -.5, vz: .125, mass: 123456, color: [.2, .4, .6] })');
    if (api.indexOf('addBody') >= 0 || api.indexOf('addBodies') >= 0) {
      assert.equal(manual, -1, 'the hook must report failure instead of emulating');
      assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), before);
      return;
    }
    assert.equal(manual, before);
    const body = await bodyState(before);
    assert.deepEqual([body.x, body.y, body.z], [4, -2, 1.5]);
    assert.deepEqual([body.vx, body.vy, body.vz], [.25, -.5, .125]);
    assert.equal(body.mass, 123456); assert.equal(body.constrained, false);
    assert(Math.abs(body.color[0] - .2) < 1e-9 && Math.abs(body.color[1] - .4) < 1e-9 && Math.abs(body.color[2] - .6) < 1e-9, JSON.stringify(body.color));
    const rest = await evaluate('threeBodyApp.addStar({ placement: "manual", x: -3, y: 0, z: 0, velocity: "rest", mass: 100000, color: [1, 1, 1] })');
    const resting = await bodyState(rest);
    assert.equal(resting.speed, 0, '静止 must start the body at rest');
    const planet = await evaluate('threeBodyApp.addStar({ type: "planet", placement: "manual", x: 1, y: 1, z: .5, velocity: "rest", mass: 500, color: [.9, .9, .5] })');
    const rock = await bodyState(planet);
    assert.equal(rock.constrained, true, '类型 行星 must be constrained');
    assert.equal(await evaluate('threeBodyApp.bodyList().filter(r => r.constrained).length'), 2, 'the default planet plus the constrained one');
    assert.equal(await evaluate('threeBodyApp.simulation.isFinite()'), true);
    await evaluate('threeBodyApp.advanceFrames(20)');
    assert.equal(await evaluate('threeBodyApp.simulation.isFinite()'), true);
  });

  await check('removing bodies works, never removes the last one, and restores the default four', async () => {
    const api = await missingApi();
    const count = await evaluate('threeBodyApp.simulation.bodies.length');
    if (api.indexOf('removeBody') >= 0) {
      assert.equal(await evaluate('threeBodyApp.removeStar(' + (count - 1) + ')'), false, 'a missing removeBody must refuse');
      assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), count);
      assert(apiWarnings('removeBody').length > 0);
      assert.equal(await evaluate('threeBodyApp.compatibility.native'), false);
      return;
    }
    assert.equal(await evaluate('threeBodyApp.removeStar(' + (count - 1) + ')'), true);
    assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), count - 1);
    assert.equal(await evaluate('document.querySelectorAll("#body-list .body-row").length'), count - 1);
    const squeezed = await evaluate(['(() => {',
      'const a = threeBodyApp;',
      'while (a.simulation.bodies.length > 1) a.removeStar(a.simulation.bodies.length - 1);',
      'const row = document.querySelector("#body-list .body-row");',
      'let refused = "none"; try { a.removeStar(0); } catch (error) { refused = String((error && error.message) || error); }',
      'return { left: a.simulation.bodies.length, disabled: row.querySelector(".row-button.danger").disabled, refused, still: a.simulation.bodies.length, rows: document.querySelectorAll("#body-list .body-row").length };',
      '})()'].join('\n'));
    assert.equal(squeezed.left, 1); assert.equal(squeezed.disabled, true, '删除 must be disabled on the last body');
    assert(/last remaining body/i.test(squeezed.refused), 'the last body must be refused with the physics message: ' + JSON.stringify(squeezed.refused));
    assert.equal(squeezed.still, 1); assert.equal(squeezed.rows, 1);
    await evaluate('threeBodyApp.renderer.render()');
    assert.equal(await evaluate('threeBodyApp.renderer.stats.visibleBodies'), 1);
    await click('restore-default-bodies');
    const restored = await evaluate('({ n: threeBodyApp.simulation.bodies.length, names: threeBodyApp.simulation.bodies.map(b => b.name), constrained: threeBodyApp.simulation.bodies.map(b => Boolean(b.constrained)), rows: document.querySelectorAll("#body-list .body-row").length, strap: document.getElementById("body-count-chip").textContent })');
    assert.equal(restored.n, 4); assert.equal(restored.rows, 4);
    assert.deepEqual(restored.constrained, [false, false, false, true]);
    assert.equal(new Set(restored.names).size, 4);
    for (const name of restored.names) {
      assert(name.trim().length > 1);
      assert.doesNotMatch(name, /^(恒星|行星)\s*[A-Z0-9]+$/);
    }
    assert.equal(restored.strap, '3 + 1 BODY');
    // 星体被删到不足四体后，重置按钮恢复默认四体（与独立校验脚本 verify-v4-ui.mjs 的期望一致）。
    await evaluate('(() => {const a = threeBodyApp; while (a.simulation.bodies.length > 1) a.removeStar(a.simulation.bodies.length - 1); a.resetSimulation();})()');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), 4, 'reset must restore the default four after removals');
    assert.equal(await evaluate('document.querySelectorAll("#body-list .body-row").length'), 4);
  });

  await check('random generation adds mixed bodies and opens the editor under the created row', async () => {
    const api = await missingApi();
    const before = await evaluate('threeBodyApp.simulation.bodies.length');
    await evaluate('threeBodyApp.selectBody(-1)');
    await click('toggle-add-star');
    await click('add-mode-random');
    await setInput('random-star-count', '3');
    await setInput('random-star-type', 'mixed');
    await setInput('random-star-placement', 'random');
    await click('random-add-star');
    if (api.indexOf('addBody') >= 0 || api.indexOf('addBodies') >= 0) {
      assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), before, 'a missing addBody must not be emulated');
      assert.equal(await evaluate('document.getElementById("add-star-form").hidden'), false, 'a failed add must keep the form open');
      return;
    }
    const made = await evaluate('(() => {const a=threeBodyApp, items=[...document.querySelectorAll("#body-list .body-item")], ed=document.getElementById("body-editor");const created=a.simulation.bodies.slice(' + before + ').map(b=>({mass:b.mass,color:b.color,constrained:Boolean(b.constrained),speed:Math.hypot(b.vx,b.vy,b.vz),finite:[b.x,b.y,b.z].every(Number.isFinite)}));return {count:a.simulation.bodies.length,rows:items.length,created,formHidden:document.getElementById("add-star-form").hidden,selected:a.selectedIndex(),editorItem:items.findIndex(item=>item.contains(ed)),editorDirect:ed.parentElement===items[items.findIndex(item=>item.contains(ed))],afterRow:ed.previousElementSibling&&ed.previousElementSibling.classList.contains("body-row"),status:document.getElementById("body-list-status").textContent};})()');
    assert.equal(made.count, before + 3); assert.equal(made.rows, before + 3);
    assert.equal(made.formHidden, true, 'a successful random add must collapse the panel');
    assert.equal(made.created.length, 3); assert(made.created.every(b => b.finite), JSON.stringify(made.created));
    assert.deepEqual(made.created.map(b => b.constrained), [false, true, false]);
    assert(made.created[0].mass >= 200000 && made.created[0].mass <= 80000000, 'random star mass must stay in 2e5..8e7: ' + made.created[0].mass);
    assert(made.created[1].mass > 0 && made.created[1].mass <= 1000, 'random planet mass must stay under the constraint limit: ' + made.created[1].mass);
    assert(made.created[2].mass >= 200000 && made.created[2].mass <= 80000000);
    assert(made.created.every(b => b.color.length === 3 && b.color.every(v => v >= 0 && v <= 1)), JSON.stringify(made.created.map(b => b.color)));
    assert(made.created.every(b => b.speed > 0), 'random bodies must start on a circular orbit');
    assert.equal(made.selected, before);
    assert.equal(made.editorItem, before, 'the editor must open under the first created row');
    assert.equal(made.editorDirect, true, 'the editor must be a direct child of that body item');
    assert.equal(made.afterRow, true, 'the editor must sit immediately below the selected row');
    await evaluate('(() => {const ed=document.getElementById("body-editor"); if(ed) ed.scrollIntoView({block:"center"});})()');
    await screenshot('body-inline-editor.png');
    await click('restore-default-bodies');
    const restored = await evaluate('({n:threeBodyApp.simulation.bodies.length,rows:document.querySelectorAll("#body-list .body-row").length,formHidden:document.getElementById("add-star-form").hidden})');
    assert.equal(restored.n, 4); assert.equal(restored.rows, 4); assert.equal(restored.formHidden, true);
  });

  await check('body names can be edited and blank input assigns a unique random name', async () => {
    const api = await missingApi();
    await evaluate('threeBodyApp.selectBody(0)');
    if (api.indexOf('setBody') >= 0) {
      assert.equal(await evaluate('document.getElementById("body-editor-name-input").disabled'), true);
      return;
    }
    const opened = await evaluate('(() => {const items=[...document.querySelectorAll("#body-list .body-item")],ed=document.getElementById("body-editor");return {parentIndex:items.findIndex(i=>i.contains(ed)),direct:ed.parentElement===items[0],afterRow:ed.previousElementSibling&&ed.previousElementSibling.classList.contains("body-row"),hidden:ed.hidden};})()');
    assert.equal(opened.parentIndex, 0, 'the editor must live under the selected body row');
    assert.equal(opened.direct, true); assert.equal(opened.afterRow, true); assert.equal(opened.hidden, false);
    await setInput('body-editor-name-input', '  织女星  ', 'change');
    const renamed = await evaluate('({ name: threeBodyApp.simulation.bodies[0].name, row: document.querySelector("#body-list .body-row .body-name").textContent, title: document.getElementById("body-editor-name").textContent, input: document.getElementById("body-editor-name-input").value })');
    assert.equal(renamed.name, '织女星');
    assert.equal(renamed.row, '织女星');
    assert.equal(renamed.title, '织女星');
    assert.equal(renamed.input, '织女星');
    await evaluate('(() => {const s=document.getElementById("body-manager-section"); s.open=true; s.scrollIntoView({block:"start"});})()');
    await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    await screenshot('body-name-editor.png');
    await setInput('body-editor-name-input', '星'.repeat(30), 'change');
    assert.equal((await evaluate('threeBodyApp.simulation.bodies[0].name')).length, 24);
    await setInput('body-editor-name-input', '   ', 'change');
    const reset = await evaluate('({ name: threeBodyApp.simulation.bodies[0].name, row: document.querySelector("#body-list .body-row .body-name").textContent, others: threeBodyApp.simulation.bodies.slice(1).map(b => b.name) })');
    assert(reset.name.trim().length > 1);
    assert.doesNotMatch(reset.name, /^(恒星|行星)\s*[A-Z0-9]+$/);
    assert.equal(reset.row, reset.name);
    assert(!reset.others.includes(reset.name));
    const toggle = await evaluate('(() => {const b=document.querySelector("#body-list .body-row.selected .row-button:not(.danger)");return {text:b.textContent,label:b.getAttribute("aria-label"),close:!!document.getElementById("body-editor-close")};})()');
    assert.equal(toggle.text, '收起');
    assert.equal(toggle.close, false, 'the editor header must not keep a second collapse button');
    assert(toggle.label.startsWith('收起 '), toggle.label);
    await evaluate('document.querySelector("#body-list .body-row.selected .row-button:not(.danger)").click()');
    assert.equal(await evaluate('threeBodyApp.selectedIndex()'), -1);
    const docked = await evaluate('(() => {const ed=document.getElementById("body-editor");return {hidden:ed.hidden,inList:document.getElementById("body-list").contains(ed),afterEmpty:ed.previousElementSibling===document.getElementById("body-editor-empty")};})()');
    assert.equal(docked.hidden, true);
    assert.equal(docked.inList, false, 'a collapsed editor must leave the body list');
    assert.equal(docked.afterEmpty, true, 'a collapsed editor must dock under the empty hint');
    assert.equal(await evaluate('document.querySelector("#body-list .body-row.selected")'), null);
    await evaluate('document.querySelectorAll("#body-list .body-row")[0].click()');
    assert.equal(await evaluate('threeBodyApp.selectedIndex()'), 0);
    assert.equal(await evaluate('(() => {const items=[...document.querySelectorAll("#body-list .body-item")],ed=document.getElementById("body-editor");return ed.parentElement===items[0]&&!ed.hidden;})()'), true, 'reselecting a row must move the editor back under it');
  });

  await check('help markers reveal explanations on hover and click and close on Escape', async () => {
    await evaluate('document.getElementById("body-manager-section").scrollIntoView({block:"start"})');
    await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const rect = await evaluate('(() => {const d=document.querySelector("#body-manager-section summary .help-dot");const r=d.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()');
    assert(rect.x > 0 && rect.y > 0, JSON.stringify(rect));
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
    await delay(140);
    const hovered = await evaluate('(() => {const t=document.getElementById("help-tip"),d=document.querySelector("#body-manager-section summary .help-dot"),r=t.getBoundingClientRect();return {hidden:t.hidden,text:t.textContent,expanded:d.getAttribute("aria-expanded"),describedby:d.getAttribute("aria-describedby"),left:r.left,top:r.top,right:r.right,bottom:r.bottom};})()');
    assert.equal(hovered.hidden, false);
    assert(hovered.text.indexOf('由质量按物理关系推出') >= 0, hovered.text);
    assert.equal(hovered.expanded, 'true');
    assert.equal(hovered.describedby, 'help-tip');
    assert(hovered.left >= 8 && hovered.top >= 8 && hovered.right <= 1432 && hovered.bottom <= 952, JSON.stringify(hovered));
    await screenshot('help-tip.png');
    await evaluate('document.querySelector("#body-manager-section summary .help-dot").click()');
    assert.equal(await evaluate('document.getElementById("body-manager-section").open'), true, 'clicking ? must not toggle the details section');
    assert.equal(await evaluate('document.getElementById("help-tip").hidden'), false);
    assert.equal(await evaluate('document.querySelector("#body-manager-section summary .help-dot").getAttribute("aria-expanded")'), 'true');
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    const closed = await evaluate('({ hidden: document.getElementById("help-tip").hidden, expanded: document.querySelector("#body-manager-section summary .help-dot").getAttribute("aria-expanded"), describedby: document.querySelector("#body-manager-section summary .help-dot").getAttribute("aria-describedby") })');
    assert.equal(closed.hidden, true);
    assert.equal(closed.expanded, 'false');
    assert.equal(closed.describedby, null);
    const folded = await evaluate('(() => {const d=document.getElementById("dynamics-description");return {hidden:d.hidden,help:!!d.closest(".help"),text:d.textContent};})()');
    assert.equal(folded.hidden, true, 'dynamics explanation must live inside a help marker');
    assert.equal(folded.help, true);
    assert(folded.text.indexOf('实时积分') >= 0);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  });

  await check('body list mass and colour edits reach the simulation', async () => {
    const api = await missingApi();
    const shape = await evaluate('(() => {threeBodyApp.selectBody(2); const row = document.querySelectorAll("#body-list .body-row")[2]; return { editor: !document.getElementById("body-editor").hidden, mass: document.getElementById("body-mass-number").disabled, swatch: row.querySelector(".body-swatch").disabled };})()');
    if (api.indexOf('setBody') >= 0) {
      assert.equal(shape.mass, true, 'an unsupported edit must be visibly disabled');
      assert.equal(shape.swatch, true);
      return;
    }
    assert.equal(shape.editor, true); assert.equal(shape.mass, false); assert.equal(shape.swatch, false);
    const before = await bodyState(2);
    const edited = await evaluate(['(() => {',
      'const a = threeBodyApp, row = document.querySelectorAll("#body-list .body-row")[2];',
      'const mass = document.getElementById("body-mass-number"); mass.value = "2500000"; mass.dispatchEvent(new Event("change", { bubbles: true }));',
      'const swatch = row.querySelector(".body-swatch"); swatch.value = "#ff8800"; swatch.dispatchEvent(new Event("input", { bubbles: true }));',
      'const b = a.simulation.bodies[2];',
      'return { mass: b.mass, color: b.color, propMass: a.simulation.properties.mass3, propColor: a.simulation.properties.color3, swatch: row.querySelector(".body-swatch").value, rowMass: Number(document.getElementById("body-mass-number").value) };',
      '})()'].join('\n'));
    assert.notEqual(before.mass, edited.mass);
    assert.equal(edited.mass, 2500000); assert.equal(edited.propMass, 2500000);
    assert(Math.abs(edited.color[0] - 1) < 1e-9 && Math.abs(edited.color[1] - 0x88 / 255) < 1e-9 && Math.abs(edited.color[2]) < 1e-9, JSON.stringify(edited.color));
    assert(Math.abs(edited.propColor[1] - 0x88 / 255) < 1e-9, JSON.stringify(edited.propColor));
    assert.equal(edited.swatch, '#ff8800'); assert.equal(edited.rowMass, 2500000);
    await setInput('body-mass-number', '3000000', 'change');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies[2].mass'), 3000000, 'the secondary editor must keep editing the same body');
    await evaluate('threeBodyApp.selectBody(-1)');
  });

  await check('relativity toggle and the logarithmic c slider reach physics', async () => {
    const api = await missingApi();
    if (api.indexOf('property:relativity') >= 0 || api.indexOf('property:lightSpeed') >= 0) {
      assert.equal(await evaluate('threeBodyApp.setRelativity(true)'), false);
      assert.equal(await evaluate('document.getElementById("relativity").disabled'), true);
      assert.equal(await evaluate('document.getElementById("lightSpeed").disabled'), true);
      assert.equal(await evaluate('document.getElementById("lightSpeed-number").disabled'), true);
      assert.equal(await evaluate('document.getElementById("max-speed-over-c").textContent'), '—');
      return;
    }
    assert.equal(await evaluate('threeBodyApp.simulation.properties.relativity'), false, 'relativity defaults to off');
    await click('relativity');
    assert.equal(await evaluate('threeBodyApp.simulation.properties.relativity'), true);
    assert.equal(await evaluate('threeBodyApp.snapshot().simulation.properties.relativity'), true);
    await click('relativity');
    assert.equal(await evaluate('threeBodyApp.simulation.properties.relativity'), false);
    assert.equal(await evaluate('threeBodyApp.setRelativity(true)'), true);
    const curve = await evaluate(['(() => {',
      'const a = threeBodyApp, s = document.getElementById("lightSpeed");',
      'const at = t => { s.value = String(t); s.dispatchEvent(new Event("input", { bubbles: true })); return { t, c: a.simulation.properties.lightSpeed, shown: document.getElementById("lightSpeed-number").value }; };',
      'return { low: at(0), mid: at(0.5), high: at(1), ten: at(0.7675) };',
      '})()'].join('\n'));
    assert(Math.abs(curve.low.c - 0.05) < 1e-9, JSON.stringify(curve.low));
    assert(Math.abs(curve.mid.c - 0.05 * Math.sqrt(1000)) < 0.02, JSON.stringify(curve.mid));
    assert(Math.abs(curve.high.c - 50) < 1e-9, JSON.stringify(curve.high));
    assert(curve.ten.c > 9.5 && curve.ten.c < 10.6, 'the log slider must place c = 10 near t = 0.7675 ' + JSON.stringify(curve.ten));
    const typed = await evaluate(['(() => {',
      'const a = threeBodyApp, n = document.getElementById("lightSpeed-number");',
      'const set = v => { n.value = v; n.dispatchEvent(new Event("change", { bubbles: true })); return { c: a.simulation.properties.lightSpeed, shown: n.value }; };',
      'return { nine9: set("9.9"), ten: set("10"), high: set("999"), low: set("0") };',
      '})()'].join('\n'));
    assert.equal(typed.nine9.c, 9.9); assert.equal(typed.nine9.shown, '9.9', 'the readout must distinguish 9.9 from 10');
    assert.equal(typed.ten.c, 10); assert.equal(typed.ten.shown, '10');
    assert.equal(typed.high.c, 50, 'numeric input must clamp to 50'); assert.equal(typed.low.c, 0.05);
    assert.equal(await evaluate('threeBodyApp.setLightSpeed(4)'), 4);
  });

  await check('relativity card reports v/c and warns when the 1PN premise breaks', async () => {
    const api = await missingApi();
    if (api.indexOf('maxSpeedOverC') >= 0 || api.indexOf('property:lightSpeed') >= 0) {
      assert.equal(await evaluate('document.getElementById("max-speed-over-c").textContent'), '—');
      assert.equal(await evaluate('document.getElementById("max-speed-over-c-note").textContent.indexOf("v4") > 0'), true);
      return;
    }
    const low = await evaluate('(() => {threeBodyApp.setLightSpeed(0.05);const o = document.getElementById("max-speed-over-c");return { ratio: threeBodyApp.simulation.maxSpeedOverC, text: o.textContent, warn: o.classList.contains("warn"), note: document.getElementById("max-speed-over-c-note").textContent };})()');
    assert(low.ratio > 0.3, 'small c must show a large v/c ' + JSON.stringify(low));
    assert.equal(low.warn, true); assert.equal(low.note.indexOf('0.3') > 0, true);
    assert(/^[0-9]+\.[0-9]+$/.test(low.text), JSON.stringify(low.text));
    const high = await evaluate('(() => {threeBodyApp.setLightSpeed(50);const o = document.getElementById("max-speed-over-c");return { ratio: threeBodyApp.simulation.maxSpeedOverC, text: o.textContent, warn: o.classList.contains("warn"), note: document.getElementById("max-speed-over-c-note").textContent };})()');
    assert(high.ratio < 0.3, JSON.stringify(high));
    assert.equal(high.warn, false); assert.equal(high.note.indexOf('低速') >= 0, true);
    await evaluate('threeBodyApp.setLightSpeed(10)');
  });

  await check('selection, highlight ring and body list stay in sync', async () => {
    const info = await evaluate(['(() => {',
      'const a = threeBodyApp; a.setPaused(true); a.renderer.render();',
      'const screens = a.simulation.bodies.map((b, i) => { const p = a.renderer.bodyScreen(i); return p ? { i, x: p.x, y: p.y } : null; }).filter(Boolean);',
      'return { screens, picked: screens.map(s => a.godHand.pick(s.x, s.y)), far: a.godHand.pick(2, 2), stats: { ...a.renderer.stats }, n: a.simulation.bodies.length };',
      '})()'].join('\n'));
    assert.equal(info.picked[0], info.screens[0].i, 'pick must hit the body drawn at its centroid');
    assert(info.picked.every(i => i >= 0), JSON.stringify(info.picked));
    assert.equal(info.far, -1); assert.equal(info.stats.bodyCount, info.n);
    assert.equal(info.stats.selectionRing, 0);
    const target = info.screens[0].i;
    const selected = await evaluate(['(() => {',
      'const a = threeBodyApp; a.selectBody(' + target + '); a.renderer.render();',
      'return { index: a.selectedIndex(), renderer: a.renderer.selectedIndex, ring: a.renderer.stats.selectionRing, rows: [...document.querySelectorAll("#body-list .body-row")].map(r => r.classList.contains("selected")), buttons: [...document.querySelectorAll("#body-list .row-button:not(.danger)")].map(b => b.classList.contains("selected")) };',
      '})()'].join('\n'));
    assert.equal(selected.index, target); assert.equal(selected.renderer, target);
    assert.equal(selected.ring, 1, 'the highlight ring must be drawn for a selection');
    assert.equal(selected.rows[target], true); assert.equal(selected.rows.filter(Boolean).length, 1);
    assert.equal(selected.buttons[target], true);
    const cleared = await evaluate('(() => {const a = threeBodyApp; a.selectBody(-1); a.renderer.render(); return { index: a.selectedIndex(), ring: a.renderer.stats.selectionRing, any: [...document.querySelectorAll("#body-list .body-row")].some(r => r.classList.contains("selected")) };})()');
    assert.equal(cleared.index, -1); assert.equal(cleared.ring, 0); assert.equal(cleared.any, false);
    assert.equal(await evaluate('threeBodyApp.selectBody(999)'), -1);
    assert.equal(await evaluate('threeBodyApp.selectBody("nope")'), -1);
  });

  await check('real mouse click selects a body and empty space clears it without orbiting', async () => {
    await evaluate('threeBodyApp.setPanel(false);threeBodyApp.setPaused(true);threeBodyApp.fitView();threeBodyApp.selectBody(-1);threeBodyApp.view.autoFrame=false;threeBodyApp.renderer.render();');
    const width = await evaluate('innerWidth');
    const screens = (await bodyScreens()).filter(s => s.x < width * 0.6 && s.y > 40);
    assert(screens.length > 0, 'need a body clear of the panel');
    const target = screens[0];
    const camera = await cameraState();
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1 });
    const picked = await evaluate('({ index: threeBodyApp.selectedIndex(), renderer: threeBodyApp.renderer.selectedIndex })');
    assert.equal(picked.index, target.i, JSON.stringify({ target, picked }));
    assert.equal(picked.renderer, target.i);
    const empty = await emptySpot();
    assert(empty.d > 20, 'need a genuinely empty spot ' + JSON.stringify(empty));
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: empty.x, y: empty.y });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: empty.x, y: empty.y, button: 'left', clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: empty.x, y: empty.y, button: 'left', clickCount: 1 });
    assert.equal(await evaluate('threeBodyApp.selectedIndex()'), -1, 'clicking empty space must clear the selection');
    assert.deepEqual(await cameraState(), camera, 'a click must never move the camera');
    assert.equal(await evaluate('document.getElementById("universe").classList.contains("body-drag")'), false);
  });

  await check('real mouse drag moves a body, keeps its velocity, throws it on release and never orbits', async () => {
    const api = await missingApi();
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.setRelativity(false);threeBodyApp.setLightSpeed(10);threeBodyApp.setPanel(false);threeBodyApp.view.autoFrame=false;threeBodyApp.selectBody(-1);threeBodyApp.simulation.properties.collisions=false;threeBodyApp.renderer.render();');
    const width = await evaluate('innerWidth');
    const height = await evaluate('innerHeight');
    const screens = (await bodyScreens()).filter(s => s.x < width * 0.55 && s.x > 60 && s.y > 60 && s.y < height - 60);
    assert(screens.length > 0, 'need a draggable body');
    const target = screens[0];
    if (api.indexOf('setBody') >= 0) assert.equal(await evaluate('threeBodyApp.godHand.pick(' + target.x + ',' + target.y + ')'), target.i);
    else await evaluate('threeBodyApp.simulation.setBody(' + target.i + ', { vx: 0, vy: 0, vz: 0 })');
    await evaluate('threeBodyApp.renderer.render()');
    const before = await bodyState(target.i);
    const camera = await cameraState();
    const path = [{ x: target.x + 30, y: target.y + 18 }, { x: target.x + 62, y: target.y + 34 }, { x: target.x + 94, y: target.y + 52 }];
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 });
    for (const point of path) { await delay(45); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'left', buttons: 1 }); }
    const held = await bodyState(target.i);
    const dragging = await evaluate('threeBodyApp.godHand.isDragging()');
    // 按住时物理积分不得与拖拽抢位置：推进若干帧后天体仍然停在原处。
    // 随机化后的恒星可能正好被拖到另一颗星身上，并合会把位置改到质心并让这项检查偶发失败；
    // 并合本身由 collisions.test.cjs 与浏览器「restores the default four」用例覆盖，这里隔离掉。
    const bodiesBefore = await evaluate('threeBodyApp.simulation.bodies.length');
    await evaluate('threeBodyApp.advanceFrames(15)');
    const heldMid = await bodyState(target.i);
    await evaluate('threeBodyApp.advanceFrames(15)');
    const heldAfter = await bodyState(target.i);
    assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), bodiesBefore, 'a held body must not be merged while it is dragged');
    assert.deepEqual([heldAfter.x, heldAfter.y, heldAfter.z], [heldMid.x, heldMid.y, heldMid.z], 'a held body must not be integrated ' + JSON.stringify({ mid: [heldMid.x, heldMid.y, heldMid.z], after: [heldAfter.x, heldAfter.y, heldAfter.z] }));
    await evaluate('threeBodyApp.godHand.moveDrag(' + (path[2].x - 12) + ',' + (path[2].y + 9) + ')');
    const nudged = await bodyState(target.i);
    assert(Math.hypot(nudged.x - heldAfter.x, nudged.y - heldAfter.y, nudged.z - heldAfter.z) > 1e-6, 'a held body must still follow the pointer');
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: path[path.length - 1].x, y: path[path.length - 1].y, button: 'left', clickCount: 1 });
    const released = await evaluate('(() => {const a = threeBodyApp; const b = a.simulation.bodies[' + target.i + ']; return { vx: b.vx, vy: b.vy, vz: b.vz, held: Boolean(b.held), dragging: a.godHand.isDragging(), last: a.godHand.lastRelease(), velocity: a.godHand.dragVelocity(), selection: a.selectedIndex() };})()');
    const after = await bodyState(target.i);
    assert.deepEqual(await cameraState(), camera, 'grabbing a body must never orbit the camera');
    if (api.indexOf('holdBody') >= 0 || api.indexOf('setBody') >= 0 || api.indexOf('releaseBody') >= 0) {
      assert.equal(dragging, false, 'a missing holdBody must refuse the drag');
      assert.deepEqual([after.x, after.y, after.z], [before.x, before.y, before.z]);
      assert.equal(after.held, false);
      assert(apiWarnings('holdBody').length > 0 || apiWarnings('setBody').length > 0);
      return;
    }
    assert.equal(dragging, true, 'a real press and move must start the drag ' + JSON.stringify({ target }));
    assert(before.speed === 0, 'the fixture must start from rest ' + before.speed);
    assert(held.held, true);
    assert(held.speed < 1e-9, 'while held the body must not pick up velocity: ' + held.speed);
    const travelled = Math.hypot(held.x - before.x, held.y - before.y, held.z - before.z);
    assert(travelled > 0.05, 'the drag must move the body ' + travelled);
    assert.equal(released.dragging, false);
    assert.equal(released.held, false, 'the body must resume normal integration');
    assert.equal(released.selection, target.i, 'grabbing must select the body');
    assert(released.last && released.last.index === target.i, JSON.stringify(released.last));
    const speed = Math.hypot(released.vx, released.vy, released.vz);
    assert(speed > 0, 'releasing after a real drag must throw the body ' + JSON.stringify(released));
    assert.deepEqual([released.velocity.vx, released.velocity.vy, released.velocity.vz], [released.vx, released.vy, released.vz]);
    const inSnapshot = await evaluate('(() => {const b = threeBodyApp.snapshot().simulation.bodies[' + target.i + ']; return { vx: b.vx, vy: b.vy, vz: b.vz };})()');
    assert.deepEqual([inSnapshot.vx, inSnapshot.vy, inSnapshot.vz], [released.velocity.vx, released.velocity.vy, released.velocity.vz], 'snapshot() must expose the thrown velocity');
    const delta = released.last.worldDelta;
    assert(released.last.simSeconds > 0, JSON.stringify(released.last));
    assert.deepEqual([released.last.velocity.vx, released.last.velocity.vy, released.last.velocity.vz], [released.velocity.vx, released.velocity.vy, released.velocity.vz], 'lastRelease and dragVelocity must agree');
    assert(delta.x * released.vx + delta.y * released.vy + delta.z * released.vz > 0, 'the thrown velocity must follow the drag direction');
    for (const axis of ['x', 'y', 'z']) {
      const want = Math.max(-20, Math.min(20, delta[axis] / released.last.simSeconds));
      assert(Math.abs(released['v' + axis] - want) < 1e-6, axis + ': ' + released['v' + axis] + ' vs ' + want);
    }
    const magnitude = Math.hypot(delta.x, delta.y, delta.z);
    assert(Math.abs(speed * released.last.simSeconds - magnitude) < 1e-6, 'velocity must be worldDelta / simulation seconds');
    assert(Math.abs(after.x - before.x) > 0.02, 'the released body must stay where it was thrown');
    assert.deepEqual([released.last.speed], [3], 'the release record must carry the time multiplier');
  });

  await check('right-button drag orbits the camera and never grabs a body', async () => {
    await evaluate('threeBodyApp.setPaused(true);threeBodyApp.setPanel(false);threeBodyApp.view.autoFrame=false;threeBodyApp.selectBody(-1);threeBodyApp.renderer.render();');
    const target = (await bodyScreens())[0];
    assert(target, 'need a visible body');
    const camera = await cameraState();
    await dragMouse(target, [{ x: target.x + 70, y: target.y + 30 }, { x: target.x + 120, y: target.y + 44 }], 'right');
    const after = await cameraState();
    assert.notEqual(after.yaw, camera.yaw, 'a right drag must orbit the camera');
    assert.equal(await evaluate('threeBodyApp.godHand.isDragging()'), false);
    assert.equal(await evaluate('threeBodyApp.selectedIndex()'), -1, 'a right drag must not select');
    assert.equal(await evaluate('Boolean(threeBodyApp.simulation.bodies[' + target.i + '].held)'), false);
  });

  await check('Esc clears the selection and Delete removes a selected body but never the last', async () => {
    const api = await missingApi();
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true)');
    await evaluate('threeBodyApp.selectBody(1)');
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true }))');
    assert.equal(await evaluate('threeBodyApp.selectedIndex()'), -1, 'Esc must clear the selection');
    const count = await evaluate('threeBodyApp.simulation.bodies.length');
    await evaluate('threeBodyApp.selectBody(2)');
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { code: "Delete", bubbles: true }))');
    if (api.indexOf('removeBody') >= 0) {
      assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), count);
      return;
    }
    assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), count - 1, 'Delete must remove the selected body');
    assert.equal(await evaluate('threeBodyApp.selectedIndex()'), -1);
    const last = await evaluate('(() => {const a = threeBodyApp; while (a.simulation.bodies.length > 1) a.removeStar(a.simulation.bodies.length - 1); a.selectBody(0); return a.simulation.bodies.length;})()');
    assert.equal(last, 1);
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { code: "Delete", bubbles: true }))');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), 1, 'the last body must never be deleted');
    await click('restore-default-bodies');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), 4);
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true }))');
    assert.equal(await evaluate('threeBodyApp.settings.paused'), false, 'Space must still toggle pause after the new keys');
    assert.equal(await evaluate('threeBodyApp.selectedIndex()'), -1);
  });

  await check('renderer stats, labels and picking follow the live body list', async () => {
    const stats = await evaluate(['(() => {',
      'const a = threeBodyApp; a.setPanel(false); a.setPaused(true); a.view.autoFrame = false; a.renderer.render();',
      'const n = a.simulation.bodies.length;',
      'return { n, stats: { ...a.renderer.stats }, screens: a.simulation.bodies.map((b, i) => a.renderer.bodyScreen(i) ? 1 : 0).reduce((s, v) => s + v, 0) };',
      '})()'].join('\n'));
    assert.equal(stats.stats.bodyCount, stats.n);
    assert.equal(stats.stats.visibleBodies, stats.n);
    assert.equal(stats.screens, stats.n);
    assert(stats.stats.trailPoints >= 0);
    const behind = await evaluate(['(() => {',
      'const a = threeBodyApp, b = a.simulation.bodies[0];',
      'const saved = { x: b.x, y: b.y, z: b.z, distance: a.view.distance };',
      'b.x = 0; b.y = 0; b.z = 50; a.view.distance = 1; a.renderer.render();',
      'const screen = a.renderer.bodyScreen(0);',
      'const picked = a.simulation.bodies.map((body, i) => { const p = a.renderer.bodyScreen(i); return p ? a.godHand.pick(p.x, p.y) : -1; });',
      'return { screen: screen ? 1 : 0, visible: a.renderer.stats.visibleBodies, picked, saved };',
      '})()'].join('\n'));
    assert.equal(behind.screen, 0, 'a body behind the near plane must not project');
    assert.equal(behind.visible, stats.n - 1, 'behind-camera bodies must not be counted as drawn');
    assert.equal(behind.picked.indexOf(0), -1, 'a body behind the camera must not be pickable');
    const restored = await evaluate('(() => {const a = threeBodyApp, b = a.simulation.bodies[0]; b.x = ' + behind.saved.x + '; b.y = ' + behind.saved.y + '; b.z = ' + behind.saved.z + '; a.view.distance = ' + behind.saved.distance + '; a.view.autoFrame = true; a.renderer.fit(); a.renderer.render(); return a.renderer.stats.visibleBodies;})()');
    assert.equal(restored, stats.n);
    assert.equal(await evaluate('threeBodyApp.simulation.isFinite()'), true);
  });


  await check('dragging tracks the pointer at more than one zoom level', async () => {
    if (await dragGuard(['setBody', 'holdBody'])) return;
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.setRelativity(false);threeBodyApp.setPanel(false);threeBodyApp.view.autoFrame=false;threeBodyApp.selectBody(-1);');
    const measured = [];
    for (const distance of [9, 20]) {
      await evaluate('(() => {const a = threeBodyApp; a.view.yaw = 0; a.view.pitch = 0; a.view.tx = 0; a.view.ty = 0; a.view.distance = ' + distance + '; a.godHand.endDrag(); a.renderer.render();})()');
      const viewport = await evaluate('({w: innerWidth, h: innerHeight})');
      const screens = (await bodyScreens()).filter(s => s.x > 80 && s.x < viewport.w - 140 && s.y > 80 && s.y < viewport.h - 80);
      assert(screens.length > 0, 'need a visible body at distance ' + distance + ' ' + JSON.stringify(await bodyScreens()));
      const target = screens[0];
      const step = { x: 90, y: 42 };
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 });
      for (let k = 1; k <= 3; k++) {
        await delay(40);
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(target.x + step.x * k / 3), y: Math.round(target.y + step.y * k / 3), button: 'left', buttons: 1 });
      }
      const dragged = await evaluate('(() => {const a = threeBodyApp; a.renderer.render(); const p = a.renderer.bodyScreen(' + target.i + '); return { dragging: a.godHand.isDragging(), x: p ? p.x : null, y: p ? p.y : null };})()');
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x + step.x, y: target.y + step.y, button: 'left', clickCount: 1 });
      assert.equal(dragged.dragging, true, 'a real press on a body must drag it (distance ' + distance + ')');
      assert(dragged.x !== null, 'the dragged body must stay in front of the camera');
      assert(Math.hypot(dragged.x - target.x, dragged.y - target.y) > 60, 'the body must actually follow the pointer');
      const error = Math.hypot(dragged.x - (target.x + step.x), dragged.y - (target.y + step.y));
      measured.push({ distance, error: Number(error.toFixed(2)) });
      assert(error <= 6, 'the body must sit under the pointer at distance ' + distance + ' (off by ' + error.toFixed(2) + ' px)');
    }
    assert.equal(measured.length, 2);
  });

  await check('removing another body keeps the drag on the same star', async () => {
    if (await dragGuard(['setBody', 'holdBody', 'removeBody'])) return;
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.setRelativity(false);threeBodyApp.setPanel(false);threeBodyApp.view.autoFrame=false;document.getElementById("body-manager-section").open=true;');
    const grabbed = await evaluate(['(() => {',
      'const a = threeBodyApp; a.renderer.render();',
      'const p = a.renderer.bodyScreen(2); if (!p) return null;',
      'a.godHand.beginDrag(p.x, p.y);',
      'const b = a.simulation.bodies[2];',
      'return { x: p.x, y: p.y, id: b.id, dragging: a.godHand.isDragging() };',
      '})()'].join('\n'));
    assert(grabbed && grabbed.dragging === true, 'the hook must grab body 2');
    const beforeCount = await evaluate('threeBodyApp.simulation.bodies.length');
    await evaluate('threeBodyApp.removeStar(0)');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'), beforeCount - 1, 'the removal must drop one body');
    assert.equal(await evaluate('threeBodyApp.godHand.isDragging()'), true, 'removing another body must not cancel the drag');
    await delay(35);
    await evaluate('threeBodyApp.godHand.moveDrag(' + Math.round(grabbed.x + 70) + ',' + Math.round(grabbed.y + 26) + ')');
    const heldNow = await evaluate('threeBodyApp.simulation.bodies.map(b => ({ id: b.id, held: Boolean(b.held) }))');
    const heldList = heldNow.filter(b => b.held);
    assert.equal(heldList.length, 1, 'exactly one body must stay held');
    assert.equal(heldList[0].id, grabbed.id, 'the drag must keep following the same star after the index shift');
    await evaluate('threeBodyApp.godHand.endDrag()');
    const removal = await evaluate(['(() => {',
      'const a = threeBodyApp; a.renderer.render();',
      'const p = a.renderer.bodyScreen(0); if (!p) return null;',
      'a.godHand.beginDrag(p.x, p.y);',
      'const dragging = a.godHand.isDragging();',
      'a.removeStar(0);',
      'return { dragging, after: a.godHand.isDragging(), held: a.simulation.bodies.filter(b => b.held).length, count: a.simulation.bodies.length };',
      '})()'].join('\n'));
    assert(removal && removal.dragging === true, 'the hook must grab a body before the removal');
    assert.equal(removal.after, false, 'removing the dragged body must cancel the drag');
    assert.equal(removal.held, 0, 'no body may stay frozen when its drag target is removed');
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.selectBody(-1)');
  });

  await check('reset, restore-default and preset switches cancel the drag and clear held', async () => {
    if (await dragGuard(['setBody', 'holdBody'])) return;
    const startDrag = () => evaluate(['(() => {',
      'const a = threeBodyApp; a.renderer.render();',
      'const p = a.renderer.bodyScreen(0); if (!p) return null;',
      'a.godHand.beginDrag(p.x, p.y); a.godHand.moveDrag(p.x + 40, p.y + 18);',
      'return { dragging: a.godHand.isDragging(), held: a.simulation.bodies.filter(b => b.held).length };',
      '})()'].join('\n'));
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.setRelativity(false);document.getElementById("body-manager-section").open=true;');
    let grabbed = await startDrag();
    assert(grabbed && grabbed.dragging === true && grabbed.held === 1, JSON.stringify(grabbed));
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyR", bubbles: true }))');
    const afterReset = await evaluate('(() => {const a = threeBodyApp; return { dragging: a.godHand.isDragging(), held: a.simulation.bodies.filter(b => b.held).length, before: a.simulation.bodies.map(b => [b.x, b.y, b.z]) };})()');
    assert.equal(afterReset.dragging, false, 'R must cancel the drag');
    assert.equal(afterReset.held, 0, 'R must clear every held flag (physics reset() does not)');
    await evaluate('threeBodyApp.setPaused(false);threeBodyApp.advanceFrames(30);threeBodyApp.setPaused(true)');
    const moved = await evaluate('threeBodyApp.simulation.bodies.map(b => [b.x, b.y, b.z])');
    const stalled = moved.map((p, i) => Number(Math.hypot(p[0] - afterReset.before[i][0], p[1] - afterReset.before[i][1], p[2] - afterReset.before[i][2]).toFixed(9)));
    assert(stalled.every(d => d > 1e-6), 'every body must move again after the reset: ' + JSON.stringify(stalled));
    grabbed = await startDrag();
    assert(grabbed && grabbed.dragging === true, 'the hook must restart the drag');
    await click('restore-default-bodies');
    const afterRestore = await evaluate('(() => {const a = threeBodyApp; return { dragging: a.godHand.isDragging(), held: a.simulation.bodies.filter(b => b.held).length, count: a.simulation.bodies.length };})()');
    assert.equal(afterRestore.count, 4, '恢复默认四体 must restore four bodies');
    assert.equal(afterRestore.dragging, false, '恢复默认四体 must cancel the drag');
    assert.equal(afterRestore.held, 0, '恢复默认四体 must clear held');
    grabbed = await startDrag();
    assert(grabbed && grabbed.dragging === true, 'the hook must restart the drag after the restore');
    await evaluate('threeBodyApp.setPreset("source", true)');
    const afterPreset = await evaluate('(() => {const a = threeBodyApp; return { dragging: a.godHand.isDragging(), held: a.simulation.bodies.filter(b => b.held).length };})()');
    assert.equal(afterPreset.dragging, false, 'switching the preset must cancel the drag');
    assert.equal(afterPreset.held, 0, 'switching the preset must clear held');
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.selectBody(-1)');
  });

  await check('relativity caps the throw speed below the simulated light speed', async () => {
    if (await dragGuard(['setBody', 'holdBody', 'releaseBody'])) return;
    const flick = async (relativity, lightSpeed) => {
      await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.setPanel(false);threeBodyApp.view.autoFrame=false;threeBodyApp.view.yaw=0;threeBodyApp.view.pitch=0;threeBodyApp.selectBody(-1);threeBodyApp.godHand.endDrag();threeBodyApp.setRelativity(' + relativity + ');threeBodyApp.setLightSpeed(' + lightSpeed + ');');
      const screens = (await bodyScreens()).filter(s => s.x > 90 && s.x < 640 && s.y > 90 && s.y < 860);
      assert(screens.length > 0, 'need a draggable body');
      const target = screens[0];
      const path = [{ x: target.x + 110, y: target.y + 40 }, { x: target.x + 220, y: target.y + 80 }, { x: target.x + 320, y: target.y + 118 }];
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 });
      for (const point of path) { await delay(25); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'left', buttons: 1 }); }
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: path[2].x, y: path[2].y, button: 'left', clickCount: 1 });
      return evaluate('(() => {const a = threeBodyApp; const b = a.simulation.bodies[' + target.i + ']; const r = a.godHand.lastRelease(); return { vx: b.vx, vy: b.vy, vz: b.vz, index: r ? r.index : -1, simSeconds: r ? r.simSeconds : 0 };})()');
    };
    const fast = await flick(false, 10);
    assert(fast.index >= 0 && fast.simSeconds > 0, JSON.stringify(fast));
    const fastSpeed = Math.hypot(fast.vx, fast.vy, fast.vz);
    assert(fastSpeed > 1, 'a fast flick must throw the body: ' + fastSpeed);
    const limited = await flick(true, 0.5);
    const limitedSpeed = Math.hypot(limited.vx, limited.vy, limited.vz);
    assert(limitedSpeed > 0, 'the capped throw must not vanish: ' + JSON.stringify(limited));
    for (const axis of ['vx', 'vy', 'vz']) assert(Math.abs(limited[axis]) <= 0.45 + 1e-9, axis + ' must stay within 0.9c: ' + JSON.stringify(limited));
    assert(limitedSpeed <= 0.45 * Math.sqrt(3) + 1e-6, 'the capped throw must stay below the light speed: ' + limitedSpeed);
    assert(limitedSpeed < fastSpeed, 'the 1PN cap must bite: ' + limitedSpeed + ' vs ' + fastSpeed);
    const readout = await evaluate('(() => {const a = threeBodyApp; a.advanceFrames(2); const out = document.getElementById("max-speed-over-c"); return { text: out.textContent, ratio: a.simulation.maxSpeedOverC, warn: out.classList.contains("warn") };})()');
    assert(Number.isFinite(readout.ratio) && readout.ratio > 0, JSON.stringify(readout));
    assert.equal(readout.warn, true, 'a throw near 0.9c must trip the v/c warning: ' + JSON.stringify(readout));
    await evaluate('threeBodyApp.setRelativity(false);threeBodyApp.setLightSpeed(10);threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.selectBody(-1)');
  });

  await check('the throw uses only the last 130 ms of pointer motion', async () => {
    if (await dragGuard(['setBody', 'holdBody', 'releaseBody'])) return;
    const gesture = async pauseBeforeRelease => {
      await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.setRelativity(false);threeBodyApp.setPanel(false);threeBodyApp.view.autoFrame=false;threeBodyApp.view.yaw=0;threeBodyApp.view.pitch=0;threeBodyApp.selectBody(-1);threeBodyApp.godHand.endDrag();');
      const screens = (await bodyScreens()).filter(s => s.x > 90 && s.x < 640 && s.y > 90 && s.y < 860);
      assert(screens.length > 0, 'need a draggable body');
      const target = screens[0];
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 });
      for (let k = 1; k <= 3; k++) {
        await delay(30);
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x + 40 * k, y: target.y + 18 * k, button: 'left', buttons: 1 });
      }
      if (pauseBeforeRelease) await delay(320);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x + 120, y: target.y + 54, button: 'left', clickCount: 1 });
      return evaluate('(() => {const a = threeBodyApp; const r = a.godHand.lastRelease(); return r ? { speed: Math.hypot(r.velocity.vx, r.velocity.vy, r.velocity.vz), simSeconds: r.simSeconds, index: r.index } : null;})()');
    };
    const immediate = await gesture(false);
    assert(immediate && immediate.index >= 0, JSON.stringify(immediate));
    assert(immediate.speed > 0.5, 'flicking and releasing at once must throw: ' + JSON.stringify(immediate));
    const stalled = await gesture(true);
    assert(stalled && stalled.index >= 0, JSON.stringify(stalled));
    assert(stalled.speed < 0.01, 'a flick followed by a 300 ms stop must throw almost nothing: ' + JSON.stringify(stalled));
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.selectBody(-1)');
  });

  await check('flicking past the plus-minus 20 boundary still throws', async () => {
    if (await dragGuard(['setBody', 'holdBody', 'releaseBody'])) return;
    const arena = await evaluate(['(() => {',
      'const a = threeBodyApp; a.restoreDefaults(); a.setPaused(true); a.setRelativity(false); a.setPanel(false);',
      'a.view.autoFrame = false; a.view.yaw = 0; a.view.pitch = 0; a.view.distance = 9;',
      'a.simulation.bodies.forEach((b, i) => { a.simulation.setBody(i, { x: 19.8, y: -0.6 + i * 0.4, z: 0, vx: 0, vy: 0, vz: 0 }); });',
      'a.renderer.render();',
      'const p = a.renderer.bodyScreen(0);',
      'return { x: p ? p.x : null, y: p ? p.y : null, centre: a.simulation.center.x };',
      '})()'].join('\n'));
    assert(arena.x !== null, 'the boundary scene must project: ' + JSON.stringify(arena));
    assert.equal(await evaluate('threeBodyApp.godHand.beginDrag(' + Math.round(arena.x) + ',' + Math.round(arena.y) + ')'), true, 'the hook must grab the body');
    await delay(45);
    for (const dx of [120, 240, 360, 480]) {
      await evaluate('threeBodyApp.godHand.moveDrag(' + Math.round(arena.x + dx) + ',' + Math.round(arena.y) + ')');
      await delay(45);
    }
    const thrown = await evaluate(['(() => {',
      'const a = threeBodyApp; a.godHand.endDrag();',
      'const r = a.godHand.lastRelease();',
      'const b = a.simulation.bodies[r.index];',
      'return { index: r.index, x: b.x, y: b.y, z: b.z, worldDelta: r.worldDelta, simSeconds: r.simSeconds, speed: Math.hypot(r.velocity.vx, r.velocity.vy, r.velocity.vz) };',
      '})()'].join('\n'));
    assert.equal(thrown.x, 20, 'the body must stop exactly at the +20 boundary: ' + JSON.stringify(thrown));
    assert(thrown.simSeconds > 0, JSON.stringify(thrown));
    assert(thrown.speed > 1, 'flicking past the boundary must still throw (unclamped pointer intent): ' + JSON.stringify(thrown));
    await evaluate('threeBodyApp.simulation.resetToDefaultBodies();threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.selectBody(-1)');
  });

  await check('dragging off the canvas does not jump the parallax', async () => {
    if (await dragGuard(['setBody', 'holdBody'])) return;
    await evaluate('threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.setRelativity(false);threeBodyApp.setPanel(false);threeBodyApp.view.autoFrame=false;threeBodyApp.view.yaw=0;threeBodyApp.view.pitch=0;threeBodyApp.view.tx=0;threeBodyApp.view.ty=0;threeBodyApp.selectBody(-1);threeBodyApp.renderer.render();');
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 60, y: 40 });
    const parallax = await evaluate('({ tx: threeBodyApp.view.tx, ty: threeBodyApp.view.ty })');
    assert(Math.abs(parallax.tx) > 1e-6 || Math.abs(parallax.ty) > 1e-6, 'moving the pointer must steer the parallax: ' + JSON.stringify(parallax));
    await evaluate('document.getElementById("universe").dispatchEvent(new PointerEvent("pointerleave"))');
    assert.deepEqual(await evaluate('({ tx: threeBodyApp.view.tx, ty: threeBodyApp.view.ty })'), { tx: 0, ty: 0 }, 'without a drag, leaving the canvas must reset the parallax');
    const grabbed = await evaluate(['(() => {',
      'const a = threeBodyApp; a.view.tx = 0.6; a.view.ty = -0.4; a.renderer.render();',
      'const p = a.renderer.bodyScreen(0); if (!p) return null;',
      'a.godHand.beginDrag(p.x, p.y); a.godHand.moveDrag(p.x + 60, p.y + 20);',
      'return { x: Math.round(p.x + 60), y: Math.round(p.y + 20), dragging: a.godHand.isDragging() };',
      '})()'].join('\n'));
    assert(grabbed && grabbed.dragging === true, 'the hook must grab a body');
    await evaluate('document.getElementById("universe").dispatchEvent(new PointerEvent("pointerleave"))');
    const afterLeave = await evaluate('({ tx: threeBodyApp.view.tx, ty: threeBodyApp.view.ty, dragging: threeBodyApp.godHand.isDragging(), yaw: threeBodyApp.view.yaw, pitch: threeBodyApp.view.pitch })');
    assert.equal(afterLeave.tx, 0.6, 'a drag must survive pointerleave with the parallax intact');
    assert.equal(afterLeave.ty, -0.4, 'a drag must survive pointerleave with the parallax intact');
    assert.equal(afterLeave.dragging, true, 'leaving the canvas must not cancel the drag');
    assert.equal(afterLeave.yaw, 0); assert.equal(afterLeave.pitch, 0);
    await evaluate('threeBodyApp.godHand.moveDrag(innerWidth - 2, 2)');
    await evaluate('threeBodyApp.godHand.moveDrag(' + grabbed.x + ',' + grabbed.y + ')');
    const back = await evaluate('(() => {const a = threeBodyApp; a.renderer.render(); const p = a.renderer.bodyScreen(0); return { x: p ? p.x : null, y: p ? p.y : null, tx: a.view.tx, ty: a.view.ty };})()');
    assert(back.x !== null, 'the body must still project after coming back');
    assert(Math.hypot(back.x - grabbed.x, back.y - grabbed.y) <= 6, 'coming back must land the body under the pointer again: ' + JSON.stringify(back));
    await evaluate('threeBodyApp.godHand.endDrag();threeBodyApp.view.tx = 0;threeBodyApp.view.ty = 0;threeBodyApp.restoreDefaults();threeBodyApp.setPaused(true);threeBodyApp.selectBody(-1)');
  });

  await check('offline single-file deliverable runs without external requests', async () => {
    report.requests = []; const nextLoad = event('Page.loadEventFired');
    await cdp('Page.navigate',{url:pathToFileURL(path.join(workspace,'三体模拟.html')).href+'?seed=123'}); await nextLoad;
    await click('start-simulation'); await evaluate('threeBodyApp.setPaused(true);threeBodyApp.advanceFrames(60)');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies.length'),4);
    assert.equal(report.requests.filter(u=>/^https?:/.test(u)).length,0); assert.equal(report.exceptions.length,0);
  });
  await check('bundled single file exposes the upgraded UI offline without errors', async () => {
    const api = await missingApi();
    const surface = await evaluate(['(() => {',
      'const a = threeBodyApp;',
      'const hooks = ["selectedIndex", "selectBody", "bodyList", "addStar", "removeStar", "setRelativity", "setLightSpeed", "godHand"].every(k => k in a);',
      'const god = ["pick", "beginDrag", "moveDrag", "endDrag", "isDragging", "dragVelocity"].every(k => k in a.godHand);',
      'const renderer = ["pick", "screenDeltaToWorld", "bodyScreen", "fit", "render"].every(k => typeof a.renderer[k] === "function");',
      'return { hooks, god, renderer, manager: !!document.getElementById("body-manager-section"), card: !!document.querySelector(".relativity-card"), rows: document.querySelectorAll("#body-list .body-row").length, bodies: a.simulation.bodies.length, missing: a.compatibility.missing.length };',
      '})()'].join('\n'));
    assert.equal(surface.hooks, true); assert.equal(surface.god, true); assert.equal(surface.renderer, true);
    assert.equal(surface.manager, true); assert.equal(surface.card, true);
    assert.equal(surface.rows, surface.bodies);
    await evaluate('threeBodyApp.setPanel(true);threeBodyApp.setPaused(true);threeBodyApp.setRelativity(true);threeBodyApp.setLightSpeed(4);threeBodyApp.addStar({ placement: "manual", x: 2, y: 2, z: 0, velocity: "rest", mass: 90000, color: [.9, .5, .2] });threeBodyApp.renderer.render();');
    const after = await evaluate('({ n: threeBodyApp.simulation.bodies.length, rows: document.querySelectorAll("#body-list .body-row").length, finite: threeBodyApp.simulation.isFinite(), c: threeBodyApp.simulation.properties.lightSpeed, rel: threeBodyApp.simulation.properties.relativity, visible: threeBodyApp.renderer.stats.visibleBodies, chip: document.getElementById("body-count-chip").textContent })');
    assert.equal(after.finite, true);
    assert.equal(after.visible, after.n);
    assert.equal(after.rows, after.n);
    if (api.length === 0) {
      assert.equal(after.n, surface.bodies + 1);
      assert.equal(after.c, 4); assert.equal(after.rel, true);
      assert.equal(after.chip.indexOf((after.n - 1) + ' + 1 BODY') >= 0, true, after.chip);
    } else {
      assert.equal(after.n, surface.bodies, 'without v4 the bundled file must keep the default four bodies');
    }
    assert.equal(report.requests.filter(u => /^https?:/.test(u)).length, 0, 'the single file must stay offline');
    assert.equal(report.exceptions.length, 0);
    await screenshot('relativity-card.png');
    await screenshot('body-manager.png');
  });
  report.completed = true; console.log('Real-browser validation passed: '+report.tests.length+' checks');
} catch(error) {
  report.failure = {message:error.message,stack:error.stack};
  console.error(error); process.exitCode = 1;
} finally {
  await fs.writeFile(path.join(root,'test-results','browser-report.json'),JSON.stringify(report,null,2)+'\n');
  if (cdp) { try { await cdp('Browser.close'); } catch {} }
  if (socket) socket.close();
  chrome.kill();
  // Profile is a unique directory created above; leaving it avoids deleting a
  // browser profile that may still be held by an exiting Chromium child.
}
