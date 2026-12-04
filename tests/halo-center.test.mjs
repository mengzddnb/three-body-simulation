/* End-to-end checks for the star-only reference frame, halo and hover readout. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'test-results');
await fs.mkdir(out, { recursive: true });
const candidates = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].filter(Boolean);
let executable;
for (const candidate of candidates) { try { await fs.access(candidate); executable = candidate; break; } catch {} }
if (!executable) throw new Error('Chrome or Edge not found');
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'three-body-halo-'));
const chrome = spawn(executable, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', '--disable-component-update', '--hide-scrollbars', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
const report = { tests: [], exceptions: [], requests: [], completed: false };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const close = (a, b, tolerance = 1e-9) => assert(Math.abs(a - b) <= tolerance, a + ' != ' + b);
const xyz = p => ['x', 'y', 'z'].map(k => p[k]);
let socket, cdp;
try {
  let port;
  for (let i = 0; i < 250; i++) {
    try { port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); if (port) break; } catch {}
    if (chrome.exitCode !== null) throw new Error('Browser exited: ' + chrome.exitCode);
    await delay(100);
  }
  if (!port) throw new Error('Browser debugger did not start');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  const pending = new Map(); let nextId = 0;
  socket.addEventListener('message', event => {
    const m = JSON.parse(event.data);
    if (m.id) { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    if (m.method === 'Runtime.exceptionThrown') report.exceptions.push(m.params.exceptionDetails);
    if (m.method === 'Network.requestWillBeSent') report.requests.push(m.params.request.url);
  });
  cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 15000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const check = async (name, fn) => { await fn(); report.tests.push(name); console.log('PASS ' + name); };
  const shot = async name => { await delay(350); const image = await cdp('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(out, name), Buffer.from(image.data, 'base64')); };
  const center = () => evaluate('threeBodyApp.renderer.getViewCenter()');
  const rel = index => evaluate('threeBodyApp.renderer.formatRelative(threeBodyApp.simulation.bodies[' + index + '])');
  const settleHover = async index => {
    const p = await evaluate('threeBodyApp.renderer.bodyScreen(' + index + ')');
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    for (let n = 0; n < 12; n++) { await delay(28); await evaluate('threeBodyApp.render()'); }
    return evaluate('(() => {const a=threeBodyApp,b=a.simulation.bodies[' + index + '];return {p:a.renderer.bodyScreen(' + index + '),index:a.renderer.hoverIndex,alpha:a.renderer.hoverAlphas.get(b)||0};})()');
  };
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: pathToFileURL(path.join(root, 'index.html')).href + '?seed=42' });
  for (let i = 0; i < 100; i++) { if (await evaluate('!!window.threeBodyApp')) break; await delay(50); }
  await check('startup keeps coordinates out of the DOM and shows no hover readout', async () => {
    assert.equal(await evaluate('!!document.getElementById("selected-body-info")'), false);
    assert.equal(await evaluate('!!document.getElementById("selected-relative-x")'), false);
    await evaluate('threeBodyApp.selectBody(0)');
    assert.equal(await evaluate('threeBodyApp.renderer.hoverIndex'), -1);
  });
  await evaluate('threeBodyApp.startSimulation();threeBodyApp.setPaused(true);threeBodyApp.setPanel(false);threeBodyApp.view.autoFrame=false');
  await check('all presets disable historical tail sampling and remove its controls', async () => {
    for (const preset of ['source', 'bound', 'figure8']) {
      assert.equal(await evaluate('threeBodyApp.setPreset("' + preset + '",true);threeBodyApp.simulation.properties.trailen'), false);
    }
    assert.equal(await evaluate('["trailen","trailLength","trailStartSize","trailEndSize"].some(k=>document.getElementById(k))'), false);
  });
  const scene = async () => evaluate('(() => {' +
    'const a=threeBodyApp;a.restoreDefaults();a.setPaused(true);a.setWallpaper(true);a.setPanel(false);' +
    'a.simulation.setProperty("rxz",false);' +
    'Object.assign(a.view,{autoFrame:false,distance:18,yaw:0,pitch:0,tx:0,ty:0});' +
    '[[-2,1,4,1],[2,5,0,3],[10,-3,8,0],[20,-20,20,1000]].forEach(([x,y,z,mass],i)=>a.simulation.setBody(i,{x,y,z,mass,vx:0,vy:0,vz:0}));' +
    'a.selectBody(-1);a.renderer.setHover(-1);a.renderer.hoverAlphas=new WeakMap();a.render();return a.renderer.getViewCenter();})()');
  await scene();
  await check('view center weighs stars by mass and excludes a much heavier planet', async () => {
    assert.deepEqual(xyz(await center()), [1, 4, 1]);
    await evaluate('threeBodyApp.simulation.setBody(3,{x:-20,y:20,z:-20,mass:999});threeBodyApp.render()');
    assert.deepEqual(xyz(await center()), [1, 4, 1]);
    assert.equal(await evaluate('threeBodyApp.renderer.getViewCenterWeight(3)'), 0);
  });
  await check('a zero-mass star at the center projects to the camera origin', async () => {
    const p = await evaluate('(() => {const a=threeBodyApp;const i=a.simulation.addBody({x:1,y:4,z:1,mass:0,constrained:false});a.render();const p=a.renderer.bodyScreen(a.simulation.bodies.length-1);const result={p,x:a.renderer.originX,y:a.renderer.originY};a.removeStar(a.simulation.bodies.length-1);return result;})()');
    close(p.p.x, p.x); close(p.p.y, p.y);
  });
  await check('mass edits and star addition/deletion immediately update the reference frame', async () => {
    await evaluate('threeBodyApp.simulation.setBody(0,{mass:3});threeBodyApp.render()');
    assert.deepEqual(xyz(await center()), [0, 3, 2]);
    await evaluate('threeBodyApp.addStar({placement:"manual",x:4,y:-3,z:6,mass:2,velocity:"rest"});threeBodyApp.render()');
    assert.deepEqual(xyz(await center()), [1, 1.5, 3]);
    await evaluate('threeBodyApp.removeStar(4);threeBodyApp.render()');
    assert.deepEqual(xyz(await center()), [0, 3, 2]);
  });
  await scene();
  await check('hovering a star fades in the HUD readout with signed relative XYZ', async () => {
    const h = await settleHover(0);
    assert.equal(h.index, 0); assert(h.alpha > .75);
    assert.equal(await rel(0), '-3.00,-3.00,3.00');
    const name = await evaluate('threeBodyApp.simulation.bodies[0].name');
    assert(name.trim().length > 1);
    assert.doesNotMatch(name, /^(恒星|行星)\s*[A-Z0-9]+$/);
    await shot('halo-hover-closeup.png');
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 8 });
    for (let n = 0; n < 30; n++) { await delay(35); await evaluate('threeBodyApp.render()'); }
    assert.equal(await evaluate('threeBodyApp.renderer.hoverIndex'), -1);
    assert((await evaluate('threeBodyApp.renderer.hoverAlphas.get(threeBodyApp.simulation.bodies[0])||0')) < .05);
  });
  await check('relative coordinates ignore camera rotation', async () => {
    await scene();
    const before = await rel(0);
    await evaluate('Object.assign(threeBodyApp.view,{yaw:.7,pitch:-.4,tx:0,ty:0});threeBodyApp.render()');
    assert.equal(await rel(0), before);
  });
  await check('removing the hovered star clears the readout without errors', async () => {
    await scene();
    await settleHover(0);
    await evaluate('threeBodyApp.removeStar(0);threeBodyApp.render()');
    assert.equal(await evaluate('threeBodyApp.renderer.hoverIndex'), -1);
  });
  await check('zero stellar mass falls back to a geometric center and empty stars to the origin', async () => {
    await scene();
    await evaluate('for(let i=0;i<3;i++)threeBodyApp.simulation.setBody(i,{mass:0});threeBodyApp.render()');
    xyz(await center()).forEach((v, i) => close(v, [10/3, 1, 4][i]));
    assert.equal(await evaluate('threeBodyApp.renderer.getViewCenterWeight(0)'), 1/3);
    assert.equal(await rel(0), '-5.33,0.00,0.00');
    await evaluate('for(let i=0;i<3;i++)threeBodyApp.removeStar(0);threeBodyApp.render()');
    assert.deepEqual(xyz(await center()), [0, 0, 0]);
    assert.equal(await rel(0), '20.00,-20.00,20.00');
  });
  await check('returning to startup clears hover state', async () => {
    await scene();
    await settleHover(0);
    await evaluate('threeBodyApp.returnToStartup()');
    assert.equal(await evaluate('threeBodyApp.renderer.hoverIndex'), -1);
    assert.equal(await evaluate('!!document.getElementById("selected-body-info")'), false);
    await evaluate('threeBodyApp.startSimulation();threeBodyApp.setPaused(true)');
  });
  await check('star dragging tracks the pointer despite a planet dominating system mass', async () => {
    await scene();
    await evaluate('Object.assign(threeBodyApp.view,{distance:24,yaw:0,pitch:0});threeBodyApp.render()');
    const p = await evaluate('threeBodyApp.renderer.bodyScreen(0)');
    await cdp('Input.dispatchMouseEvent', { type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1 });
    for(let n=1;n<=4;n++) { await delay(35); await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x+15*n,y:p.y+5*n,button:'left',buttons:1}); }
    const after = await evaluate('threeBodyApp.renderer.bodyScreen(0)');
    assert(Math.hypot(after.x-p.x-60,after.y-p.y-20)<2,JSON.stringify({p,after}));
    await cdp('Input.dispatchMouseEvent', { type:'mouseReleased',x:p.x+60,y:p.y+20,button:'left',clickCount:1 });
  });
  await check('a paused star glints over its halo and the bloom switch controls both', async () => {
    await scene();
    await evaluate('Object.assign(threeBodyApp.view,{stars:false,nebula:false});threeBodyApp.simulation.setBody(0,{visualScale:2});threeBodyApp.render()');
    const haloLight = () => evaluate(`(() => {
      const renderer = threeBodyApp.renderer;
      const p = renderer.bodyScreen(0), dpr = renderer.dpr;
      const cx = p.x * dpr, cy = p.y * dpr, radius = p.radius * dpr;
      const left = Math.floor(cx - radius * 3), top = Math.floor(cy - radius * 3);
      const side = Math.ceil(radius * 6) + 1;
      const pixels = renderer.ctx.getImageData(left, top, side, side).data;
      let light = 0;
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
          const distance = Math.hypot(left + x + .5 - cx, top + y + .5 - cy);
          if (distance < radius * 1.5 || distance > radius * 3) continue;
          const i = (y * side + x) * 4;
          light += pixels[i] + pixels[i + 1] + pixels[i + 2];
        }
      }
      return light;
    })()`);
    const litSamples = [];
    for (let sample = 0; sample < 6; sample++) {
      await delay(110);
      await evaluate('threeBodyApp.render()');
      litSamples.push(await haloLight());
    }
    assert(new Set(litSamples).size > 1, 'the diffraction spikes should change brightness');
    await evaluate('document.getElementById("bloom").click();threeBodyApp.render()');
    const dark = await haloLight();
    assert(dark < Math.min(...litSamples), 'the annulus should be darker with bloom off');
    await delay(190);
    assert.equal(await haloLight(), dark);
    await evaluate('document.getElementById("bloom").click();threeBodyApp.render()');
    assert((await haloLight()) > dark);
  });
  await check('stellar halo and spikes grow and shrink together while other sprites keep their sizes', async () => {
    await scene();
    const frames = await evaluate(`(async () => {
      const app = threeBodyApp, renderer = app.renderer, sim = app.simulation;
      Object.assign(app.view, { stars:false, nebula:false, bloom:true });
      sim.setBody(0, { color:[1,.52,.19] });
      sim.setBody(2, { blackHole:true, x:-1, y:2, z:1 });
      sim.setBody(3, { x:0, y:3, z:0 });
      const star = renderer.makeSprites(sim.bodies[0].color, false);
      const planet = renderer.makeSprites(sim.bodies[3].color, true);
      const sprites = new Map([[star.sphere,'core'], [star.glow,'halo'],
        [renderer.makeFlare(sim.bodies[0].color),'spikes'], [planet.glow,'planet'], [renderer.photonRingHalo,'ring']]);
      const ctx = renderer.ctx, draw = ctx.drawImage;
      const frames = [];
      for (let i = 0; i < 24; i++) {
        await new Promise(resolve => setTimeout(resolve, 125));
        const frame = {};
        ctx.drawImage = function(image, ...args) {
          if (sprites.has(image)) frame[sprites.get(image)] = args[2];
          return draw.call(this, image, ...args);
        };
        try { app.render(); } finally { delete ctx.drawImage; }
        frames.push(frame);
      }
      return frames;
    })()`);
    const first = frames[0];
    for (const key of ['core','halo','spikes','planet','ring']) assert(first[key] > 0, key);
    for (const frame of frames) {
      close(frame.spikes / first.spikes, frame.halo / first.halo);
      for (const key of ['core','planet','ring']) close(frame[key], first[key]);
    }
    const radii = frames.map(frame => frame.halo);
    assert(Math.max(...radii) / Math.min(...radii) > 1.15);
    assert(radii.some((v,i) => i && v > radii[i-1]) && radii.some((v,i) => i && v < radii[i-1]));
  });
  await check('legacy trail storage never produces rendered tails', async () => {
    await evaluate('threeBodyApp.simulation.setProperty("trailen",true);threeBodyApp.advanceFrames(60)');
    assert.equal(await evaluate('threeBodyApp.simulation.bodies[0].trail.count'),60);
    assert.equal(await evaluate('threeBodyApp.renderer.stats.trailPoints'),0);
  });
  await check('hover readout renders in wallpaper, console and mobile viewports', async () => {
    await scene();
    const a = await settleHover(1); assert(a.alpha > .7);
    await shot('halo-hover-wallpaper.png');
    await evaluate('threeBodyApp.setWallpaper(false);threeBodyApp.setPanel(true);threeBodyApp.render()');
    const b = await settleHover(1); assert(b.alpha > .7);
    await shot('halo-hover-console.png');
    await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await evaluate('threeBodyApp.setPanel(false);threeBodyApp.setWallpaper(true);threeBodyApp.renderer.resize();threeBodyApp.render()');
    const c = await settleHover(1); assert(c.alpha > .5);
    await shot('halo-hover-mobile.png');
    const size = await evaluate('(()=>{const c=document.getElementById("universe");return {cssW:c.clientWidth,cssH:c.clientHeight};})()');
    assert.equal(size.cssW,390); assert.equal(size.cssH,844);
  });
  assert.equal(report.exceptions.length,0,JSON.stringify(report.exceptions));
  assert.equal(report.requests.filter(url=>/^https?:/.test(url)).length,0);
  report.completed=true; console.log('Halo/hover/reference-frame validation passed: ' + report.tests.length + ' checks');
} catch(error) { report.failure={message:error.message,stack:error.stack}; console.error(error); process.exitCode=1; }
finally {
  await fs.writeFile(path.join(out,'halo-center-report.json'),JSON.stringify(report,null,2)+'\n');
  if(cdp) {try {await cdp('Browser.close');}catch{}}
  if(socket)socket.close();chrome.kill();
}
