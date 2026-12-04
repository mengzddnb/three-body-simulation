/* Behavioral browser checks for random scenes and additions. No dependencies. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=path.join(root,'test-results');
await fs.mkdir(out,{recursive:true});
const baseline=process.argv.includes('--baseline');
const source=process.env.TEST_PAGE || path.join(root,'index.html');
const browser=process.env.CHROME_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'three-body-random-'));
const chrome=spawn(browser,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--disable-component-update','--hide-scrollbars','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe'],windowsHide:true});
const report={baseline,source,browser,tests:[],samples:[],exceptions:[],requests:[],completed:false};
let stderr='',socket,cdp;chrome.stderr.on('data',d=>{stderr+=String(d);});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
try {
  let port;
  const deadline=Date.now()+20000;
  while(Date.now()<deadline) {
    try {port=Number((await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);if(port)break;}catch{}
    if(chrome.exitCode!==null && chrome.exitCode!==0)throw new Error('Browser exited '+chrome.exitCode+': '+stderr);
    await delay(100);
  }
  if(!port)throw new Error('Browser debugger unavailable; exit='+chrome.exitCode+' stderr='+stderr);
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  const pending=new Map();let nextId=0;
  socket.addEventListener('message',event=>{
    const m=JSON.parse(event.data);
    if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result);}
    if(m.method==='Runtime.exceptionThrown')report.exceptions.push(m.params.exceptionDetails);
    if(m.method==='Network.requestWillBeSent')report.requests.push(m.params.request.url);
  });
  cdp=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout '+method));},20000);
    pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async expression=>{
    const result=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const navigate=async (file,seed=42)=>{
    await cdp('Page.navigate',{url:pathToFileURL(file).href+'?seed='+seed});
    for(let i=0;i<100;i++){if(await evaluate('!!window.threeBodyApp'))return;await delay(50);}
    throw new Error('Application did not initialize');
  };
  const check=async(name,fn)=>{await fn();report.tests.push(name);console.log('PASS '+name);};
  const shot=async name=>{await delay(200);const shot=await cdp('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(out,name),Buffer.from(shot.data,'base64'));};
  await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
  await navigate(source);
  const reset=async seed=>evaluate('(()=>{const a=threeBodyApp;a.simulation.random=ThreeBodyPhysics.seededRandom('+seed+');a.restoreDefaults();a.simulation.setProperty("relativity",false);if(!a.settings.started)a.startSimulation();a.setPaused(true);a.setWallpaper(true);a.setPanel(false);a.view.autoFrame=false;a.view.distance=9;return a.simulation.bodies.map(b=>({id:b.id,mass:b.mass,x:b.x,y:b.y,z:b.z,vx:b.vx,vy:b.vy,vz:b.vz}));})()');
  const add=async(count,type,placement)=>evaluate(`(() => {
    const app=threeBodyApp, sim=app.simulation;
    const ids=new Set(sim.bodies.map(body=>body.id));
    document.getElementById('random-star-count').value=${count};
    document.getElementById('random-star-type').value=${JSON.stringify(type)};
    document.getElementById('random-star-placement').value=${JSON.stringify(placement)};
    document.getElementById('random-add-star').click(); app.render();
    const added=sim.bodies.filter(body=>!ids.has(body.id)), center=sim.computeCenterOfMass();
    const totalMass=sim.bodies.reduce((sum,body)=>sum+body.mass,0);
    const drift={vx:0,vy:0,vz:0};
    for(const body of sim.bodies) for(const key of ['vx','vy','vz']) {
      drift[key]+=body[key]*(totalMass>0?body.mass/totalMass:1/sim.bodyCount);
    }
    let minDistance=Infinity,minStarDistance=Infinity,minClearance=Infinity,minProjected=Infinity,maxSpeed=0,maxEscapeRatio=0;
    const screens=sim.bodies.map((body,index)=>app.renderer.bodyScreen(index));
    const motions=[];
    for(const body of added) {
      const radial=[body.x-center.x,body.y-center.y,body.z-center.z];
      const velocity=[body.vx-drift.vx,body.vy-drift.vy,body.vz-drift.vz];
      const radius=Math.hypot(...radial),speed=Math.hypot(...velocity);
      const radialCos=radius>0&&speed>0?radial.reduce((sum,v,k)=>sum+v*velocity[k],0)/(radius*speed):null;
      motions.push({radius,speed,radialCos,constrained:body.constrained});
      maxSpeed=Math.max(maxSpeed,Math.hypot(body.vx,body.vy,body.vz));
      let potential=0;
      for(const other of sim.bodies) {
        if(body===other) continue;
        const distance=Math.hypot(body.x-other.x,body.y-other.y,body.z-other.z);
        minDistance=Math.min(minDistance,distance);
        if(!body.constrained&&!other.constrained) minStarDistance=Math.min(minStarDistance,distance);
        minClearance=Math.min(minClearance,distance/(sim.bodyCollisionRadius(body)+sim.bodyCollisionRadius(other)));
        potential+=sim.effectiveG*other.mass/Math.max(sim.properties.ras,distance);
        const p=screens[sim.bodies.indexOf(body)],q=screens[sim.bodies.indexOf(other)];
        if(p&&q) minProjected=Math.min(minProjected,Math.hypot(p.x-q.x,p.y-q.y));
      }
      const escape=Math.sqrt(2*potential);
      if(escape>0&&!body.constrained) maxEscapeRatio=Math.max(maxEscapeRatio,Math.hypot(body.vx,body.vy,body.vz)/escape);
    }
    const planets=added.filter(body=>body.constrained), orbitCandidates=[];
    if(planets.length) {
      const pair=new ThreeBodyPhysics.Simulation({...sim.properties,ky:0,
        relativity:sim.properties.relativity,lightSpeed:sim.properties.lightSpeed},
        ThreeBodyPhysics.seededRandom(1),{...sim.dynamics});
      for(const host of sim.bodies.filter(body=>!body.constrained&&!body.blackHole&&!body.held&&body.mass>0)) {
        const orbits=planets.map(planet=>{
          const r=[planet.x-host.x,planet.y-host.y,planet.z-host.z];
          const v=[planet.vx-host.vx,planet.vy-host.vy,planet.vz-host.vz];
          const radius=Math.hypot(...r),speed=Math.hypot(...v);
          pair.bodies=[{...host},{...planet}];
          const acceleration=pair.computeAccelerations(pair.computeCenterOfMass());
          const relative=r.map((_,i)=>acceleration[i+3]-acceleration[i]);
          const residual=Math.hypot(...relative.map((a,i)=>a+speed*speed*r[i]/radius**2));
          return {id:planet.id,radius,speed,radialCos:r.reduce((sum,x,i)=>sum+x*v[i],0)/(radius*speed),
            balanceError:residual/Math.max(1e-12,Math.hypot(...relative))};
        });
        orbitCandidates.push({id:host.id,name:host.name,newHost:!ids.has(host.id),orbits});
      }
    }
    const circularHosts=orbitCandidates.filter(host=>host.orbits.every(orbit=>
      Number.isFinite(orbit.radialCos)&&Math.abs(orbit.radialCos)<1e-8&&orbit.balanceError<1e-8));
    return {count:added.length,total:sim.bodyCount,finite:sim.isFinite(),minDistance,minStarDistance,minClearance,minProjected,
      maxSpeed,maxEscapeRatio,center,drift,motions,
      circularHosts,orbitCandidates,toast:document.getElementById('toast').textContent,
      added:added.map(body=>({id:body.id,constrained:body.constrained,mass:body.mass,
        x:body.x,y:body.y,z:body.z,vx:body.vx,vy:body.vy,vz:body.vz}))};
  })()`);
  await check('random button generates finite, separated bounded bodies for all types and layouts',async()=>{
    for(const type of ['mixed','star','planet'])for(const placement of ['random','ring']){
      await reset(100+report.samples.length);
      const result=await add(8,type,placement);report.samples.push({type,placement,...result});
      assert.equal(result.count,8);assert(result.finite);assert(result.minDistance>.08);
      for(const b of result.added){
        for(const key of ['x','y','z','vx','vy','vz','mass'])assert(Number.isFinite(b[key]),key);
        assert(Math.max(Math.abs(b.x),Math.abs(b.y),Math.abs(b.z))<=20);
        assert(b.mass>=0 && b.mass <= (b.constrained?1000:1e8));
      }
      if(!baseline){
        assert(result.minClearance>2,JSON.stringify(result));
        if(type!=='planet') assert(result.minStarDistance>=.5);
        assert(result.maxEscapeRatio<1.1,JSON.stringify(result));
        if(type!=='star') assert.equal(result.circularHosts.length,1,JSON.stringify(result.orbitCandidates));
      }
    }
  });
  await check('random additions remain finite during ten simulated seconds',async()=>{
    for(const seed of [3,17,42,108]){
      await reset(seed);const added=await add(10,'mixed','random');
      const result=await evaluate('(()=>{const a=threeBodyApp,s=a.simulation;const initial=s.bodyCount;let maxRadius=0;for(let i=0;i<3000;i++){if(!s.stepFrame(ThreeBodyPhysics.FIXED_FRAME,16))break;if(i%30===0){const c=a.renderer.getViewCenter();for(const b of s.bodies)maxRadius=Math.max(maxRadius,Math.hypot(b.x-c.x,b.y-c.y,b.z-c.z));}}return {initial,remaining:s.bodyCount,finite:s.isFinite(),fault:s.fault,maxRadius};})()');
      report.samples.push({evolutionSeed:seed,initialSpacing:added.minDistance,...result});assert(result.finite);assert.equal(result.fault,null);
    }
  });
  if(!baseline) {
    await check('random stars keep inward motion while each planet batch starts around one common star',async()=>{
      for(const count of [1,8,16]) for(const type of ['star','planet','mixed']) for(const placement of ['random','ring']) {
        const seed=709+count*13+['star','planet','mixed'].indexOf(type);
        await reset(seed);
        const result=await add(count,type,placement);
        const stars=result.motions.filter(body=>!body.constrained);
        const meanRadius=stars.reduce((sum,body)=>sum+body.radius,0)/Math.max(1,stars.length);
        const inward=stars.filter(body=>body.radialCos<0).length;
        report.samples.push({directionSeed:seed,count,type,placement,meanRadius,inward,motions:result.motions});
        assert.equal(result.count,count); assert(result.finite); assert(result.minClearance>2);
        if(type!=='planet') assert(result.minStarDistance>=.5);
        assert(meanRadius<4.6,JSON.stringify({count,type,placement,meanRadius}));
        assert(inward>=stars.length*.8,JSON.stringify({count,type,placement,motions:result.motions}));
        for(const motion of stars) {
          assert(motion.speed>0 && Number.isFinite(motion.radialCos));
          assert(Math.abs(motion.radialCos)<.8,JSON.stringify(motion));
        }
        const planetCount=result.added.filter(body=>body.constrained).length;
        if(planetCount) {
          assert.equal(result.circularHosts.length,1,JSON.stringify(result.orbitCandidates));
          assert.equal(result.circularHosts[0].orbits.length,planetCount);
          assert(result.toast.includes(result.circularHosts[0].name));
        }
      }
    });
    await check('planet velocity includes the moving host and balances its pair gravity with 1PN on or off',async()=>{
      for(const relativity of [false,true]) {
        await reset(2201);
        const host=await evaluate(`(() => {
          const app=threeBodyApp, sim=app.simulation;
          for(let i=sim.bodyCount-1;i>0;i--) app.removeStar(i);
          sim.setBody(0,{x:0,y:0,z:0,mass:1e6,vx:.4,vy:-.25,vz:.1});
          sim.setProperty('ky',0); sim.setProperty('lightSpeed',10);
          sim.setProperty('relativity',${relativity});
          return {id:sim.bodies[0].id,vx:sim.bodies[0].vx,vy:sim.bodies[0].vy,vz:sim.bodies[0].vz};
        })()`);
        const result=await add(3,'planet','random');
        assert.equal(result.count,3); assert.equal(result.circularHosts.length,1,JSON.stringify(result.orbitCandidates));
        assert.equal(result.circularHosts[0].id,host.id);
        const after=await evaluate('({id:threeBodyApp.simulation.bodies[0].id,vx:threeBodyApp.simulation.bodies[0].vx,vy:threeBodyApp.simulation.bodies[0].vy,vz:threeBodyApp.simulation.bodies[0].vz})');
        assert.deepEqual(after,host);
        report.samples.push({movingHost:host,relativity,orbits:result.circularHosts[0].orbits});
      }
    });
    await check('a planet-only scene rejects an orbit without a star and mixed generation can supply its own host',async()=>{
      await reset(2202);
      const before=await evaluate(`(() => {
        const app=threeBodyApp;
        for(let i=app.simulation.bodyCount-1;i>=0;i--)
          if(!app.simulation.bodies[i].constrained) app.removeStar(i);
        return JSON.stringify(app.simulation.bodies);
      })()`);
      const rejected=await add(3,'planet','random');
      assert.equal(rejected.count,0); assert.match(rejected.toast,/恒星|主星/);
      assert.equal(await evaluate('JSON.stringify(threeBodyApp.simulation.bodies)'),before);
      const mixed=await add(4,'mixed','random');
      assert.equal(mixed.count,4); assert.equal(mixed.circularHosts.length,1,JSON.stringify(mixed.orbitCandidates));
      assert(mixed.circularHosts[0].newHost);
    });
    await check('successive random batches remain finite and separated through the body limit',async()=>{
      await reset(212);
      for(const type of ['mixed','star','planet','mixed']) {
        const result=await add(16,type,'random');
        assert(result.count>0); assert(result.finite); assert(result.minClearance>2);
        const state=await evaluate(`(() => {
          const sim=threeBodyApp.simulation;
          for(let i=0;i<30;i++) if(!sim.stepFrame(ThreeBodyPhysics.FIXED_FRAME,16)) break;
          return {finite:sim.isFinite(),fault:sim.fault,count:sim.bodyCount};
        })()`);
        assert(state.finite); assert.equal(state.fault,null); assert(state.count<=64);
      }
    });
    await check('seeded random additions reproduce the same state',async()=>{
      await reset(5678);const a=await add(7,'mixed','random');
      await reset(5678);const b=await add(7,'mixed','random');
      const trim=items=>items.map(({id,...item})=>item);
      assert.deepEqual(trim(a.added),trim(b.added));
    });
    await check('the reduced starfield remains colorful, visible and independently switchable',async()=>{
      const sky=await evaluate(`(() => {
        const a=threeBodyApp, r=a.renderer, stars=r.backgroundStars;
        a.view.stars=true; a.render();
        const visible=r.stats.backgroundStars;
        a.view.stars=false; a.render();
        const hidden=r.stats.backgroundStars;
        a.view.stars=true; a.render();
        return {visible,hidden,total:stars.length,bright:stars.filter(s=>s.bright).length,
          colors:new Set(stars.map(s=>s.color)).size,maxSize:Math.max(...stars.map(s=>s.size)),
          extent:a.simulation.initialState.randomExtent};
      })()`);
      assert(sky.total>0 && sky.total<=22500); assert(sky.bright>0 && sky.bright<=4500);
      assert(sky.visible>100 && sky.visible<2000); assert.equal(sky.hidden,0);
      assert(sky.colors>=3); assert(sky.maxSize<=.78); assert.equal(sky.extent,2.6);
    });
    await check('mouse look rotates all four bodies about a fixed stellar barycentre while the distant sky catches up',async()=>{
      await reset(42);
      const moveMouse=(x,y)=>cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,buttons:0});
      await evaluate(`(() => {
        const a=threeBodyApp;
        Object.assign(a.view,{autoFrame:false,yaw:0,pitch:0,distance:12});
        const positions=[[3,3,3],[-2,0,-2],[2,0,2],[.5,2,.3]];
        positions.forEach(([x,y,z],i)=>a.simulation.setBody(i,{x,y,z,mass:i<3?1e6:1}));
        a.simulation.setProperty('rxz',false); a.render();
      })()`);
      await moveMouse(720,480);
      const start=await evaluate(`(() => {
        const a=threeBodyApp, r=a.renderer;
        a.simulation.setProperty('rxz',true); a.render();
        const star=r.backgroundStars.find(s=>{
          const p=r.projectBackgroundStar(s);
          return p && p.x>530 && p.x<900 && p.y>360 && p.y<640;
        });
        window.skyIdentity=r.backgroundStars;
        window.sampleMouseSky=()=>{
          const sky=r.projectBackgroundStar(star), body=r.project(star.x,star.y,star.z);
          const center=r.getViewCenter();
          const objects=a.simulation.bodies.map((b,i)=>{
            const p=r.bodyScreen(i), v=r.unproject(p.x,p.y,p.depth);
            return {screenX:p.x,screenY:p.y,depth:p.depth,world:[b.x,b.y,b.z],relative:r.formatRelative(b),
              inverseError:Math.hypot(v.x+center.x-b.x,v.y+center.y-b.y,v.z+center.z-b.z)};
          });
          const pivot=r.project(0,0,0);
          return {at:performance.now(),skyY:sky.y,rawY:body.y,tx:a.view.tx,ty:a.view.ty,
            pivot:[pivot.x,pivot.y,pivot.depth],origin:[r.originX,r.originY,a.view.distance],objects};
        };
        r.canvas.addEventListener('pointermove',()=>{
          r.updateProjection();
          window.atPointerMove=sampleMouseSky();
        },{once:true});
        return sampleMouseSky();
      })()`);
      await moveMouse(720,570);
      const timing=await evaluate(`(async () => {
        const a=threeBodyApp;
        await new Promise(resolve=>setTimeout(resolve,240));
        a.render(); const following=sampleMouseSky();
        await new Promise(resolve=>setTimeout(resolve,2900));
        a.render(); const settled=sampleMouseSky();
        return {first:atPointerMove,following,settled};
      })()`);
      const {first,following,settled}=timing;
      assert(Math.abs(first.tx)<.01 && first.ty<-.1);
      assert(first.rawY<start.rawY-20); assert(Math.abs(first.skyY-start.skyY)<1);
      assert.equal(start.objects.length,4);
      assert.deepEqual(start.pivot,start.origin);
      const checkOrbit=(sample,axis)=>{
        assert.deepEqual(sample.pivot,start.pivot);
        const shifts=sample.objects.map((body,i)=>{
          const before=start.objects[i];
          assert.deepEqual(body.world,before.world);
          assert.equal(body.relative,before.relative);
          assert(body.inverseError<1e-9);
          assert(Math.abs(body.depth-before.depth)>.01);
          return body[axis]-before[axis];
        });
        assert(shifts.every(shift=>Math.abs(shift)>1),JSON.stringify(shifts));
        assert(Math.min(...shifts)<0 && Math.max(...shifts)>0,JSON.stringify(shifts));
      };
      checkOrbit(first,'screenY');
      assert(Math.abs(settled.rawY-first.rawY)<.01);
      assert(following.skyY<first.skyY-1 && following.skyY>settled.skyY+1);
      const fraction=(following.skyY-first.skyY)/(first.rawY-first.skyY);
      const expected=1-Math.exp(-(following.at-first.at)/850);
      assert(Math.abs(fraction-expected)<.13,JSON.stringify({fraction,expected}));
      assert(Math.abs(settled.skyY-settled.rawY)<Math.abs(first.skyY-first.rawY)*.045);
      await moveMouse(850,480);
      const horizontal=await evaluate('threeBodyApp.render();sampleMouseSky()');
      assert(horizontal.tx>0 && Math.abs(horizontal.ty)<.01);
      checkOrbit(horizontal,'screenX');
      await moveMouse(760,390);
      const upper=await evaluate('({tx:threeBodyApp.view.tx,ty:threeBodyApp.view.ty})');
      assert(upper.tx>0 && upper.ty>0);
      const disabled=await evaluate(`(() => {
        const a=threeBodyApp; a.simulation.setProperty('rxz',false); a.render();
        return sampleMouseSky();
      })()`);
      assert(Math.abs(disabled.rawY-start.rawY)<.01);
      assert(Math.abs(disabled.skyY-start.skyY)<.01);
      assert.deepEqual(disabled.pivot,start.pivot);
      disabled.objects.forEach((body,i)=>{
        assert(Math.abs(body.screenX-start.objects[i].screenX)<.01);
        assert(Math.abs(body.screenY-start.objects[i].screenY)<.01);
      });
      report.samples.push({mouseParallax:{start,...timing,horizontal,upper,disabled}});
    });
    await check('drag rotation and zoom move the same sky points with parallax off',async()=>{
      await evaluate(`(() => {
        const r=threeBodyApp.renderer;
        window.skyBefore=r.backgroundStars.map((s,i)=>{
          const p=r.projectBackgroundStar(s); return p?{i,x:p.x,y:p.y}:null;
        }).filter(Boolean);
      })()`);
      await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:350,y:400,button:'right',buttons:2,clickCount:1});
      await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:385,y:418,button:'right',buttons:2});
      await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:385,y:418,button:'right',buttons:0,clickCount:1});
      const result=await evaluate(`(() => {
        const a=threeBodyApp, r=a.renderer; a.render();
        const drag=skyBefore.flatMap(p=>{
          const q=r.projectBackgroundStar(r.backgroundStars[p.i]);
          return q?[Math.hypot(q.x-p.x,q.y-p.y)]:[];
        });
        const yaw=a.view.yaw, pitch=a.view.pitch;
        const star=r.backgroundStars.find(s=>{
          const p=r.projectBackgroundStar(s);
          return p && p.x>330 && p.x<510 && p.y>240 && p.y<650;
        });
        const before=r.projectBackgroundStar(star);
        a.view.distance+=30; a.render();
        const after=r.projectBackgroundStar(star);
        const counts=[];
        for(let i=0;i<8;i++){
          a.view.yaw=i*Math.PI/4; a.view.pitch=0; a.render(); counts.push(r.stats.backgroundStars);
        }
        return {yaw,pitch,common:drag.length,dragMean:drag.reduce((s,v)=>s+v,0)/drag.length,
          zoom:Math.hypot(after.x-before.x,after.y-before.y),counts,same:skyIdentity===r.backgroundStars};
      })()`);
      assert(Math.abs(result.yaw)>.01 && Math.abs(result.pitch)>.01);
      assert(result.common>100 && result.dragMean>10);
      assert(result.zoom>.1); assert(result.counts.every(n=>n>100)); assert(result.same);
      report.samples.push({skyMotion:result});
    });
    await check('a paused bright background star has a steady halo around its core',async()=>{
      const lighting=await evaluate(`(async () => {
        const a=threeBodyApp, r=a.renderer;
        Object.assign(a.view,{yaw:0,pitch:0,stars:true,bloom:true,nebula:false}); a.render();
        const bodies=a.simulation.bodies.map((_,i)=>r.bodyScreen(i)).filter(Boolean);
        const star=r.backgroundStars.find(s=>{
          if(!s.bright || s.size<.68) return false;
          const p=r.projectBackgroundStar(s);
          return p && p.x>20 && p.x<r.width-20 && p.y>20 && p.y<r.height-20
            && bodies.every(b=>Math.hypot(b.x-p.x,b.y-p.y)>Math.max(130,b.radius*12));
        });
        const p=r.projectBackgroundStar(star);
        const ring=()=>{
          a.render();
          const x=Math.floor(p.x)-5, y=Math.floor(p.y)-5;
          const data=r.ctx.getImageData(x,y,11,11).data, pixels=[];
          for(let row=0;row<11;row++) for(let col=0;col<11;col++){
            const radius=Math.hypot(x+col+.5-p.x,y+row+.5-p.y);
            if(radius<1.3 || radius>2.7) continue;
            const i=4*(row*11+col); pixels.push(data[i],data[i+1],data[i+2]);
          }
          return pixels;
        };
        const first=ring();
        await new Promise(resolve=>setTimeout(resolve,430));
        const next=ring();
        a.view.bloom=false; const unlit=ring(); a.view.bloom=true;
        return {stable:first.every((v,i)=>v===next[i]),
          glow:first.reduce((sum,v,i)=>sum+Math.max(0,v-unlit[i]),0)};
      })()`);
      assert(lighting.stable); assert(lighting.glow>0);
    });
    await check('date and time glow follows the bloom switch and clock visibility',async()=>{
      await reset(42);
      const result=await evaluate(`(() => {
        const get=id=>document.getElementById(id);
        const shadows=()=>['wall-clock','wall-weekday','wall-date'].map(id=>getComputedStyle(get(id)).textShadow);
        const lit=shadows();
        get('bloom').click(); const off=shadows();
        get('bloom').click(); const on=shadows();
        get('showClock').click(); const hidden=getComputedStyle(get('clock-face')).display;
        get('showClock').click(); const visible=getComputedStyle(get('clock-face')).display;
        return {lit,off,on,hidden,visible};
      })()`);
      assert(result.lit.every(value=>value!=='none')); assert.deepEqual(result.on,result.lit);
      assert(result.off.every(value=>value==='none'));
      assert.equal(result.hidden,'none'); assert.notEqual(result.visible,'none');
    });
    await check('sixteen random bodies neither overlap nor collapse at the initial frame',async()=>{
      await reset(23);const before=await add(16,'star','random');
      const after=await evaluate('(()=>{const s=threeBodyApp.simulation;s.stepFrame(ThreeBodyPhysics.FIXED_FRAME,16);return {n:s.bodyCount,finite:s.isFinite()};})()');
      assert.equal(before.count,16);assert(before.minDistance>=.5);assert.equal(after.n,before.total);assert(after.finite);
    });
  }
  await reset(42);await add(10,'mixed','random');
  await evaluate('threeBodyApp.view.autoFrame=true;for(let i=0;i<45;i++)threeBodyApp.render();document.getElementById("toast").classList.remove("visible")');
  if(!baseline) {
    await shot('random-scene-desktop.png');
    await evaluate('threeBodyApp.setWallpaper(false);threeBodyApp.setPanel(true);document.getElementById("toggle-add-star").click();document.getElementById("add-mode-random").click();document.getElementById("add-star-random").scrollIntoView({block:"center"})');
    await shot('random-scene-controls.png');
    await evaluate('threeBodyApp.setWallpaper(true);threeBodyApp.setPanel(false)');
    await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await evaluate('threeBodyApp.renderer.resize();threeBodyApp.render();document.getElementById("toast").classList.remove("visible")');await shot('random-scene-mobile.png');
    await check('offline single-file build has the same working random action',async()=>{
      await navigate(path.resolve(root,'..','三体模拟.html'),12);await reset(12);assert.equal((await add(3,'mixed','random')).count,3);
    });
  }
  assert.equal(report.exceptions.length,0,JSON.stringify(report.exceptions));
  assert.equal(report.requests.filter(url=>/^https?:/.test(url)).length,0);
  report.completed=true;console.log('Random-generation checks complete: '+report.tests.length);
}catch(error){report.failure={message:error.message,stack:error.stack};console.error(error);process.exitCode=1;}
finally{
  await fs.writeFile(path.join(out,baseline?'random-baseline-report.json':'random-generation-report.json'),JSON.stringify(report,null,2)+'\n');
  if(cdp){try{await cdp('Browser.close');}catch{}}
  if(socket)socket.close();chrome.kill();
}

