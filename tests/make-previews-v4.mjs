// make-previews-v4.mjs - drives the real app in headless Chrome over CDP and captures
// the v4 feature screenshots. Independent of the UI agent's test file.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PAGE = 'file:///H:/rm_codex/three-body-browser/index.html?seed=42';
const OUTDIR = 'H:/rm_codex';
const W = 1440, H = 960;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = await mkdtemp(tmpdir() + '/tbprev-');
let chrome, ws;
const cleanup = async () => { try { if (ws && ws.readyState === 1) ws.close(); } catch {} try { chrome && chrome.kill(); } catch {} await sleep(300); try { await rm(dir, { recursive: true, force: true }); } catch {} };

try {
  // Launch exactly like the working harness does: about:blank first, navigate over CDP.
  // Passing a URL on the command line makes this Chrome exit with
  // "Multiple targets are not supported in headless mode."
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-extensions', '--disable-component-update', '--hide-scrollbars',
    '--user-data-dir=' + dir, 'about:blank'], { stdio: 'ignore' });
  let port = null;
  for (let i = 0; i < 120; i++) {
    try { const t = await readFile(dir + '/DevToolsActivePort', 'utf8'); port = t.split('\n')[0].trim(); if (port) break; } catch {}
    await sleep(250);
  }
  if (!port) throw new Error('no DevToolsActivePort');
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
    } catch {}
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('no page target');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
  });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('page exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  const shot = async (name) => {
    await ev("document.querySelectorAll('[class*=toast]').forEach(function(e){e.remove();}); true");
    await sleep(260);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(OUTDIR + '/' + name, Buffer.from(r.data, 'base64'));
    console.log('captured ' + name);
  };

  await send('Page.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: PAGE });
  for (let i = 0; i < 120; i++) {
    if (await ev('!!(window.threeBodyApp && window.threeBodyApp.renderer)').catch(() => false)) break;
    await sleep(250);
  }
  await sleep(600);
  const api = await ev('Object.keys(window.threeBodyApp).sort().join(",")');
  console.log('QA API:', api);
  await ev('window.threeBodyApp.setPanel(true); true');

  // --- 1. custom stars -------------------------------------------------------
  const added = await ev(`(() => {
    const a = window.threeBodyApp; if (typeof a.addStar !== 'function') return 'no addStar';
    a.setPaused(true);
    const colors = [[1,.62,.32],[.42,.8,1],[.93,.45,.72],[.55,1,.62],[1,.9,.42],[.72,.6,1],[.34,.92,.92],[1,.52,.52]];
    const out = [];
    for (let k = 0; k < 8; k++) {
      const ang = k * 2.399963229728653, r = 3.0 + 0.8 * (k % 3);
      out.push(a.addStar({ x: r * Math.cos(ang), y: r * Math.sin(ang), z: (k % 2 ? .6 : -.6), mass: 2e5 + 2.5e5 * k, color: colors[k] }));
    }
    a.setPrecision(8); a.advanceFrames(140);
    return JSON.stringify({ n: a.bodyList ? a.bodyList().length : null, added: out });
  })()`);
  console.log('stars:', added);
  await sleep(700);
  await shot('添加恒星预览.png');

  // --- 2. god's hand --------------------------------------------------------
  const hit = await ev(`(() => {
    const a = window.threeBodyApp, c = document.getElementById('universe');
    const b = c.getBoundingClientRect();
    for (const local of [false, true]) {
      for (let y = b.top + 12; y < b.bottom - 12; y += 14) {
        for (let x = b.left + 12; x < b.right - 12; x += 14) {
          const i = a.godHand.pick(local ? x - b.left : x, local ? y - b.top : y);
          if (i >= 0 && i < (a.bodyList ? a.bodyList().length : 99)) return JSON.stringify({ i: i, x: x, y: y, local: local });
        }
      }
    }
    return null;
  })()`);
  console.log('pick hit:', hit);
  if (hit) {
    const { i, x, y } = JSON.parse(hit);
    await ev('window.threeBodyApp.selectBody(' + i + '); true');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    for (let s = 1; s <= 8; s++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + s * 7, y: y - s * 4, button: 'left', buttons: 1 });
      await sleep(30);
    }
    const st = await ev('JSON.stringify({dragging: window.threeBodyApp.godHand.isDragging(), v: window.threeBodyApp.godHand.dragVelocity()})');
    console.log('mid-drag:', st);
    await sleep(200);
    await shot('上帝之手预览.png');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 56, y: y - 32, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 56, y: y - 32, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(120);
    console.log('released:', await ev('JSON.stringify({held: window.threeBodyApp.simulation.bodies[' + i + '].held, v: window.threeBodyApp.godHand.dragVelocity()})'));
  }

  // --- 3. relativity card ---------------------------------------------------
  const rel = await ev(`(() => {
    const a = window.threeBodyApp;
    a.resetSimulation();
    a.setRelativity(true); a.setLightSpeed(3);
    a.setPrecision(16); a.setPaused(true);
    a.advanceFrames(900);
    return JSON.stringify({ c: a.simulation.properties.lightSpeed, over: a.simulation.maxSpeedOverC });
  })()`);
  console.log('relativity:', rel);
  await sleep(700);
  await shot('广义相对论预览.png');
} catch (err) {
  console.error('FAILED:', err && err.message);
  process.exitCode = 1;
} finally {
  await cleanup();
}
