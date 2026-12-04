/* Perspective Canvas renderer, procedural textures; no missing engine assets. */
(function () {
  'use strict';
  const { rotateSource, seededRandom } = window.ThreeBodyPhysics;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const rgb = c => c.map(v => Math.round(clamp(v, 0, 1) * 255));
  // 恒星潮汐隆起的视觉上限；短轴取 1/√长轴 以保持视面积不变。
  // 四极近似在两星接近接触时低估形变（真实恒星会充满洛希瓣），故乘一个视觉增益。
  const TIDAL_MAX_STRETCH = .7, TIDAL_VISIBLE_EXCESS = 1e-3, TIDAL_VISUAL_GAIN = 2.5;
  // 行星受光沿用纪元判定的辐照度律：1e6 质量 ≡ 1 M☉，L ∝ M^3.5，F = L / d²。
  const LIGHT_REFERENCE_MASS = 1e6, LIGHT_EXPONENT = 3.5, LIGHT_DISTANCE_FLOOR = .02;
  const PLANET_NIGHT_ALPHA = .62, PLANET_LIGHT_GAIN = .62;
  // 恒星爆发：平静时平均 7 秒一次；潮汐形变越强，物质越容易被拉出，爆发越频繁。
  const ERUPTION_MIN_INTERVAL = 4, ERUPTION_INTERVAL_SPREAD = 6, ERUPTION_TIDAL_GAIN = 16, ERUPTION_TIDAL_MAX = 12;
  // 以下四项是纯装饰效果（并合闪光 / 吸积盘 / 背景星闪烁 / 暗角），随泛光开关一起关闭，不代表物理量。
  const MERGE_FLASH_SCALE = 2.6, MERGE_FLASH_LIFE = 1.4, MERGE_RING_LIFE = 1.9, MERGE_PARTICLE_COUNT = 72;
  const ACCRETION_RADIUS = 4.4, ACCRETION_TILT = .30, ACCRETION_BLOBS = 9, ACCRETION_SPIN = 1.4;
  const TWINKLE_DEPTH = .26, VIGNETTE_STRENGTH = .42;
  function makeHalo(color) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const light = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    light.addColorStop(0, color + 'de');
    light.addColorStop(.17, color + '99');
    light.addColorStop(.36, color + '47');
    light.addColorStop(.61, color + '18');
    light.addColorStop(.83, color + '06');
    light.addColorStop(1, color + '00');
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas;
  }
  class Renderer {
    constructor(canvas, simulation, view) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d', { alpha: false });
      if (!this.ctx) throw new Error('当前浏览器不支持 Canvas 2D。请使用新版 Chrome、Edge 或 Firefox。');
      this.simulation = simulation; this.view = view; this.sprites = new Map();
      this.hoverAlphas = new WeakMap(); this.hoverBody = null; this.lastFrameTime = performance.now();
      this.collisionEffects = []; this.collisionEffectSeed = 0; this.lastEffectSimulationTime = simulation.simulationTime;
      this.skyTx = 0; this.skyTy = 0;
      // Independent sky RNG: a fresh starfield never changes the physical initial conditions.
      const random = seededRandom(Math.floor(Math.random() * 4294967296));
      this.flareRandom = random;
      this.flares = new Map(); this.stellarFlares = new WeakMap(); this.eruptions = new WeakMap(); this.nextFlarePhase = 0;
      const starColors = ['#f7fbff', '#bcdfff', '#ffe9b5', '#ded4ff', '#d5f6ff'];
      this.skyHalos = new Map(starColors.map(color => [color, makeHalo(color)]));
      this.photonRingHalo = makeHalo('#ffaf70');
      // Fill the entire celestial sphere so turning the camera never reaches a seam.
      this.backgroundStars = Array.from({ length: 14000 }, (_, i) => {
        const bright = i >= 11200;
        const z = 1 - 2 * random(), angle = random() * Math.PI * 2, ring = Math.sqrt(1 - z * z), radius = 800 + random() * 800;
        return { x: ring * Math.cos(angle) * radius, y: ring * Math.sin(angle) * radius, z: z * radius,
          size: bright ? .36 + random() * .42 : .18 + Math.pow(random(), 2) * .38,
          alpha: bright ? .65 + random() * .35 : .22 + random() * .42, color: starColors[Math.floor(random() * starColors.length)],
          twinkleSpeed: .5 + random() * 2.4, twinklePhase: random() * Math.PI * 2, bright };
      });
      this.selectedIndex = -1; this.hoverIndex = -1; this.dragPath = []; this.dragCursor = null;
      this.stats = { visibleBodies: 0, trailPoints: 0, selectionRing: 0, bodyCount: 0 }; this.resize();
    }
    resize() {
      const bounds = this.canvas.getBoundingClientRect();
      this.width = Math.max(1, bounds.width); this.height = Math.max(1, bounds.height);
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.width * this.dpr); this.canvas.height = Math.round(this.height * this.dpr);
      this.generateNebula();
    }
    generateNebula() {
      // Deterministic fractal value noise: an original, offline star-cloud texture,
      // not the reference screenshot with its clock/planets baked into the image.
      const w = Math.min(900, Math.round(this.width)), h = Math.max(1, Math.round(w * this.height / this.width));
      const sky = document.createElement('canvas'); sky.width = w; sky.height = h;
      const context = sky.getContext('2d'), image = context.createImageData(w, h);
      function hash(x, y) {
        let t = Math.imul(x, 374761393) + Math.imul(y, 668265263) + 175113;
        t = Math.imul(t ^ t >>> 13, 1274126177); return ((t ^ t >>> 16) >>> 0) / 4294967295;
      }
      function noise(x, y) {
        const ix = Math.floor(x), iy = Math.floor(y); let fx = x - ix, fy = y - iy;
        fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
        const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
        return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
      }
      function fbm(x, y, octaves) {
        let v = 0, weight = .5, sum = 0;
        for (let i = 0; i < octaves; i++) { v += noise(x, y) * weight; sum += weight; x = x * 2.07 + 3.7; y = y * 2.07 - 7.3; weight *= .52; }
        return v / sum;
      }
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const nx = x / w, ny = y / h, u = (nx - .5) * 1.7;
        const warp = (fbm(nx * 5.2, ny * 4.7, 3) - .5) * .17;
        const v = ny - .51 + u * .085 + warp;
        const band = Math.exp(-(v * v) / .0105), broad = Math.exp(-(v * v) / .053);
        const detail = fbm(nx * 18, ny * 15, 5), dust = fbm(nx * 32 + 14, ny * 24, 3);
        const cloud = Math.pow(Math.max(0, detail - .19) * 1.4, 1.65);
        const lane = Math.max(0, dust - .35) * .88;
        const density = band * cloud * (1 - lane) * .97 + broad * detail * .072;
        const cool = clamp((nx - .46) * 2.7 + (fbm(nx * 3, ny * 3, 2) - .5) * .55, 0, 1);
        const grain = (hash(x + 31, y + 13) - .5) * 2.2, o = (y * w + x) * 4;
        image.data[o] = 3 + density * (105 - 35 * cool) + grain;
        image.data[o + 1] = 5 + density * (82 + 1 * cool) + grain;
        image.data[o + 2] = 7 + density * (60 + 47 * cool) + grain;
        image.data[o + 3] = 255;
      }
      context.putImageData(image, 0, 0); this.nebulaCanvas = sky;
    }
    updateProjection() {
      const panel = document.getElementById('panel');
      const panelOpen = !document.body.classList.contains('wallpaper') && !panel.classList.contains('closed');
      const sidebarWidth = panelOpen && this.width > 600 ? panel.getBoundingClientRect().width + 40 : 0;
      this.availableWidth = Math.max(180, this.width - sidebarWidth);
      this.originX = this.availableWidth / 2;
      this.originY = this.height * (this.width <= 600 ? .65 : .63);
      this.focal = Math.min(this.availableWidth, this.height) * 1.42;
      this.camera = this.makeCamera(this.view.tx, this.view.ty);
      this.skyCamera = this.makeCamera(this.skyTx, this.skyTy);
    }
    makeCamera(tx, ty) {
      const { yaw, pitch } = this.view;
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      const enabled = this.simulation.properties.rxz;
      // Both rotations act on positions relative to the stellar barycentre.
      const look = (x, y, z) => rotateSource(x, y, z, enabled, tx, ty);
      return {
        axisX: look(cy, sy * sp, -sy * cp),
        axisY: look(0, cp, sp),
        axisZ: look(sy, -cy * sp, cy * cp)
      };
    }
    projectBackgroundStar(star) {
      return this.project(star.x, star.y, star.z, this.skyCamera, true);
    }
    project(x, y, z, camera = this.camera, clipToViewport = false) {
      const { axisX, axisY, axisZ } = camera;
      const depth = this.view.distance - (x * axisX.z + y * axisY.z + z * axisZ.z);
      if (!Number.isFinite(depth) || depth <= .15) return null;
      const cameraX = x * axisX.x + y * axisY.x + z * axisZ.x;
      const cameraY = x * axisX.y + y * axisY.y + z * axisZ.y;
      const scale = this.focal / depth, sx = this.originX + cameraX * scale, sy = this.originY - cameraY * scale;
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
      if (clipToViewport && (sx < -4 || sx > this.width + 4 || sy < -4 || sy > this.height + 4)) return null;
      return { x: sx, y: sy, depth, scale };
    }
    bodyScale(body) { const scale = Number(body.visualScale); return Number.isFinite(scale) && scale > 0 ? scale : 1; }
    bodyRadius(projection, body) { return clamp(projection.scale * (body.constrained ? .025 : .052) * this.bodyScale(body), 1.1, 110); }
    // The camera follows the current stellar barycentre, independently of the
    // all-body centre used by the physics integrator and planetary constraints.
    getViewCenter() {
      let mass = 0, count = 0, x = 0, y = 0, z = 0, sx = 0, sy = 0, sz = 0;
      for (const body of this.simulation.bodies) {
        if (body.constrained) continue;
        const weight = Math.max(0, Number(body.mass) || 0);
        mass += weight; count++;
        x += weight * body.x; y += weight * body.y; z += weight * body.z;
        sx += body.x; sy += body.y; sz += body.z;
      }
      if (mass > 0) return { x: x / mass, y: y / mass, z: z / mass };
      // A zero-mass star set has no physical barycentre; keep a stable view of it.
      return count ? { x: sx / count, y: sy / count, z: sz / count } : { x: 0, y: 0, z: 0 };
    }
    getViewCenterWeight(index) {
      const body = this.simulation.bodies[index];
      if (!body || body.constrained) return 0;
      let mass = 0, count = 0;
      for (const star of this.simulation.bodies) {
        if (star.constrained) continue;
        mass += Math.max(0, Number(star.mass) || 0); count++;
      }
      return mass > 0 ? Math.max(0, Number(body.mass) || 0) / mass : 1 / count;
    }
    // Drawn centroid of one body in CSS pixels; null when it is behind the camera.
    bodyScreen(index) {
      const body = this.simulation.bodies[index];
      if (!body) return null;
      const center = this.getViewCenter();
      const p = this.project(body.x - center.x, body.y - center.y, body.z - center.z);
      if (!p) return null;
      return { x: p.x, y: p.y, depth: p.depth, scale: p.scale, radius: this.bodyRadius(p, body), index };
    }
    // Exact inverse of project() at a fixed depth: the world point that lands on
    // (sx, sy) in the camera plane. The god's hand uses it to map pointer motion
    // onto world space at the body's own depth without moving the camera.
    unproject(sx, sy, depth) {
      const scale = this.focal / depth;
      const { axisX, axisY, axisZ } = this.camera;
      const x = (sx - this.originX) / scale, y = (this.originY - sy) / scale;
      const z = this.view.distance - depth;
      return {
        x: x * axisX.x + y * axisX.y + z * axisX.z,
        y: x * axisY.x + y * axisY.y + z * axisY.z,
        z: x * axisZ.x + y * axisZ.y + z * axisZ.z
      };
    }
    screenDeltaToWorld(index, dx, dy) {
      const screen = this.bodyScreen(index);
      if (!screen) return { x: 0, y: 0, z: 0 };
      const from = this.unproject(screen.x, screen.y, screen.depth), to = this.unproject(screen.x + dx, screen.y + dy, screen.depth);
      return { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
    }
    // Nearest drawn body within a minimum 14 CSS px pick radius, or -1.
    pick(x, y) {
      let best = -1, bestDistance = Infinity;
      this.simulation.bodies.forEach((body, index) => {
        const screen = this.bodyScreen(index);
        if (!screen) return;
        const distance = Math.hypot(screen.x - x, screen.y - y);
        if (distance > Math.max(14, screen.radius)) return;
        if (distance < bestDistance) { bestDistance = distance; best = index; }
      });
      return best;
    }
    // Softer, larger hover target than pick(): the pointer may rest inside the halo ring.
    pickHover(x, y) {
      this.camera = this.makeCamera(this.view.tx, this.view.ty);
      let best = -1, bestDistance = Infinity;
      this.simulation.bodies.forEach((body, index) => {
        const screen = this.bodyScreen(index);
        if (!screen) return;
        const distance = Math.hypot(screen.x - x, screen.y - y);
        if (distance > Math.max(20, screen.radius + 8)) return;
        if (distance < bestDistance) { bestDistance = distance; best = index; }
      });
      return best;
    }
    // Keep the hovered body by identity so removals/merges never leave a stale readout.
    setHover(index) {
      this.hoverIndex = Number.isInteger(index) && index >= 0 && index < this.simulation.bodies.length ? index : -1;
      this.hoverBody = this.hoverIndex >= 0 ? this.simulation.bodies[this.hoverIndex] : null;
    }
    makeSprites(color, planet) {
      const key = color.join(',') + ':' + planet;
      if (this.sprites.has(key)) return this.sprites.get(key);
      // Cache only current/recent colors; color dragging cannot grow memory forever.
      if (this.sprites.size > 64) this.sprites.clear();
      const sphere = document.createElement('canvas'); sphere.width = sphere.height = 160;
      const ctx = sphere.getContext('2d'), image = ctx.createImageData(160, 160), data = image.data;
      const base = rgb(color);
      for (let y = 0; y < 160; y++) for (let x = 0; x < 160; x++) {
        const nx = (x - 79.5) / 78, ny = (y - 79.5) / 78, r2 = nx * nx + ny * ny;
        if (r2 > 1) continue;
        const nz = Math.sqrt(1 - r2), o = (y * 160 + x) * 4;
        const noise = (Math.sin(nx * 69 + Math.sin(ny * 53) * 3) * Math.cos(ny * 83 + nz * 28) + Math.sin(nx * 133 + ny * 91) * .35) / 1.35;
        if (planet) {
          const continent = Math.sin(nx * 11 + ny * 3) + Math.sin(ny * 19 + nz * 5) * .6 + Math.sin(nx * 27 - ny * 17) * .3;
          // 行星贴图只存反照率；昼夜半球由 drawPlanetLighting 按真实光源方向逐帧绘制。
          const tint = continent > .35 ? [.62, .73, .60] : [1.02, 1.08, 1.16];
          for (let k = 0; k < 3; k++) data[o + k] = clamp(base[k] * tint[k] + noise * 11, 0, 255);
        } else {
          const heat = 1.10 + nz * .4 + noise * .27;
          for (let k = 0; k < 3; k++) data[o + k] = clamp(base[k] * heat + 26 * nz + 13 * noise, 0, 255);
        }
        data[o + 3] = Math.round(clamp((1 - r2) * 150, 0, 1) * 255);
      }
      ctx.putImageData(image, 0, 0);
      const haloColor = '#' + base.map(channel => channel.toString(16).padStart(2, '0')).join('');
      const glow = makeHalo(haloColor);
      const result = { sphere, glow, rgb: base }; this.sprites.set(key, result); return result;
    }
    // Four-point glint sprite: long cardinal needles, shorter diagonals, soft core.
    makeFlare(color) {
      const key = color.join(',');
      if (this.flares.has(key)) return this.flares.get(key);
      if (this.flares.size > 32) this.flares.clear();
      const size = 256, half = size / 2, base = rgb(color);
      // Diffraction spikes stay nearly white even when the star itself is deeply coloured.
      const gcolor = base.map(v => Math.round(clamp(.62 + v / 255 * .48, 0, 1) * 255)).join(',');
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      const core = ctx.createRadialGradient(half, half, 0, half, half, half * .30);
      core.addColorStop(0, 'rgba(' + gcolor + ',.95)'); core.addColorStop(.35, 'rgba(' + gcolor + ',.42)');
      core.addColorStop(1, 'rgba(' + gcolor + ',0)');
      ctx.fillStyle = core; ctx.fillRect(0, 0, size, size);
      const spike = (angle, length, width, alpha) => {
        ctx.save(); ctx.translate(half, half); ctx.rotate(angle);
        const fill = ctx.createLinearGradient(0, 0, length, 0);
        fill.addColorStop(0, 'rgba(' + gcolor + ',' + alpha + ')');
        fill.addColorStop(.34, 'rgba(' + gcolor + ',' + alpha * .34 + ')');
        fill.addColorStop(1, 'rgba(' + gcolor + ',0)');
        ctx.fillStyle = fill;
        ctx.beginPath(); ctx.moveTo(0, -width);
        ctx.quadraticCurveTo(length * .40, -width * .10, length, 0);
        ctx.quadraticCurveTo(length * .40, width * .10, 0, width);
        ctx.closePath(); ctx.fill(); ctx.restore();
      };
      spike(-Math.PI / 2, half * .96, 11, .95); spike(0, half * .96, 11, .95);
      spike(Math.PI / 2, half * .96, 11, .95); spike(Math.PI, half * .96, 11, .95);
      for (let i = 0; i < 4; i++) spike(Math.PI * .25 + i * Math.PI * .5, half * .46, 5, .58);
      this.flares.set(key, canvas); return canvas;
    }
    sampleStellarLight(body, seconds, dt) {
      let state = this.stellarFlares.get(body);
      const random = this.flareRandom;
      if (!state) {
        state = {
          phase: this.nextFlarePhase++ * 2.399963229728653, shimmerPhase: random() * Math.PI * 2,
          angle: (random() - .5) * .9, value: 1, target: 1, speed: 6, next: seconds + random() * .8
        };
        this.stellarFlares.set(body, state);
      }
      if (seconds >= state.next) {
        const roll = random();
        state.target = roll < .46 ? 1.55 + random() * 1.05 : roll < .74 ? .38 + random() * .34 : .9 + random() * .3;
        state.speed = 2.6 + random() * 9;
        state.next = seconds + (state.target > 1 ? .09 + random() * .42 : .16 + random() * .82);
      }
      state.value += (state.target - state.value) * -Math.expm1(-dt * state.speed);
      const shimmer = .07 * Math.sin(seconds * 9.3 + state.shimmerPhase) + .05 * Math.sin(seconds * 15.1 + state.shimmerPhase * 2.7);
      const flick = clamp(state.value + shimmer, .12, 2.6);
      const pulse = .5 + .30 * Math.sin(seconds * 2.3 + state.phase) + .20 * Math.sin(seconds * 4.7 + state.phase * 1.7);
      return {
        scale: .66 + .66 * pulse + .075 * (flick - 1),
        angle: state.angle + .035 * Math.sin(seconds * .7 + state.phase),
        alpha: clamp(.22 + .34 * (flick - .45), .07, .72)
      };
    }
    drawStellarFlare(body, x, y, radius, light) {
      const size = radius * 8.8 * light.scale;
      const ctx = this.ctx;
      ctx.save();
      ctx.translate(x, y); ctx.rotate(light.angle);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = light.alpha;
      ctx.drawImage(this.makeFlare(body.color), -size / 2, -size / 2, size, size);
      ctx.restore();
    }
    // 恒星潮汐形变（仅视觉）：四极隆起 ∝ Σ (M_j/M_i)(R_i/d)³，方向指向最强扰动源。
    stellarTidal(body, bodies) {
      if (!body || body.blackHole || !(body.mass > 0)) return null;
      const radius = this.simulation.bodyRadiusWorld(body);
      let strongest = 0, total = 0, x = 0, y = 0, z = 0;
      for (const other of bodies) {
        if (other === body || other.constrained || !(other.mass > 0)) continue;
        const dx = other.x - body.x, dy = other.y - body.y, dz = other.z - body.z;
        const distance = Math.hypot(dx, dy, dz);
        if (!(distance > 0)) continue;
        const strength = TIDAL_VISUAL_GAIN * (other.mass / body.mass) * Math.pow(radius / distance, 3);
        if (!Number.isFinite(strength)) continue;
        total += strength;
        if (strength > strongest) { strongest = strength; x = dx / distance; y = dy / distance; z = dz / distance; }
      }
      if (!(total > 0)) return null;
      const stretch = 1 + clamp(total, 0, TIDAL_MAX_STRETCH);
      return stretch - 1 > TIDAL_VISIBLE_EXCESS ? { stretch, x, y, z } : null;
    }
    planetLightSources(body, bodies) {
      const sources = [];
      for (const star of bodies) {
        if (star === body || star.constrained || !(star.mass > 0)) continue;
        const dx = star.x - body.x, dy = star.y - body.y, dz = star.z - body.z;
        const distance = Math.hypot(dx, dy, dz);
        if (!(distance > 0)) continue;
        const flux = Math.pow(star.mass / LIGHT_REFERENCE_MASS, LIGHT_EXPONENT) / Math.pow(Math.max(distance, LIGHT_DISTANCE_FLOOR), 2);
        if (!(flux > 0) || !Number.isFinite(flux)) continue;
        sources.push({ x: dx / distance, y: dy / distance, z: dz / distance, flux,
          color: Array.isArray(star.color) && star.color.length === 3 ? star.color : [1, 1, 1] });
      }
      return sources;
    }
    // 夜半球先压暗，再按每颗恒星的辐照度叠加受光面；多颗星从两侧照来时两侧都会亮。
    drawPlanetLighting(body, x, y, radius) {
      const ctx = this.ctx, { axisX, axisY, axisZ } = this.camera;
      ctx.save();
      ctx.beginPath(); ctx.arc(x, y, radius * .99, 0, Math.PI * 2); ctx.clip();
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(2,4,8,' + PLANET_NIGHT_ALPHA + ')';
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      ctx.globalCompositeOperation = 'lighter';
      for (const source of this.planetLightSources(body, this.simulation.bodies)) {
        const camX = source.x * axisX.x + source.y * axisX.y + source.z * axisX.z;
        const camY = source.x * axisY.x + source.y * axisY.y + source.z * axisY.z;
        const camZ = source.x * axisZ.x + source.y * axisZ.y + source.z * axisZ.z;
        const side = Math.hypot(camX, camY);
        // 恒星在行星背后时受光半球背对镜头，可见亮度按 (1 + cos) 衰减。
        const strength = clamp(PLANET_LIGHT_GAIN * Math.pow(source.flux, .25), 0, PLANET_LIGHT_GAIN) * clamp((1 + camZ) / 2, 0, 1);
        if (strength < .01) continue;
        const px = x + (side > 1e-6 ? camX / side : 0) * radius * .9;
        const py = y - (side > 1e-6 ? camY / side : 0) * radius * .9;
        const tint = rgb(source.color).join(',');
        const glow = ctx.createRadialGradient(px, py, radius * .1, px, py, radius * 1.8);
        glow.addColorStop(0, 'rgba(' + tint + ',' + strength.toFixed(3) + ')');
        glow.addColorStop(1, 'rgba(' + tint + ',0)');
        ctx.fillStyle = glow;
        ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }
      ctx.restore();
    }
    // 恒星活动：平静时偶尔爆发；两星靠近时潮汐把物质拉向伴星，爆发频率随形变量上升。
    sampleStellarActivity(body, seconds, dt, tidalExcess, axis) {
      const random = this.flareRandom;
      let state = this.eruptions.get(body);
      if (!state) { state = { next: 2 + random() * 6, bursts: [], boost: 0 }; this.eruptions.set(body, state); }
      state.next -= dt * (1 + clamp(tidalExcess * ERUPTION_TIDAL_GAIN, 0, ERUPTION_TIDAL_MAX));
      if (state.next <= 0) {
        state.next = ERUPTION_MIN_INTERVAL + random() * ERUPTION_INTERVAL_SPREAD;
        const angle = axis ? Math.atan2(axis.y, axis.x) + (random() - .5) * 1.1 : random() * Math.PI * 2;
        state.bursts.push({ born: seconds, life: 1.1 + random() * .9, strength: .55 + random() * .55, angle,
          particles: Array.from({ length: 7 }, () => ({ offset: (random() - .5) * 1.1, speed: 3.2 + random() * 4.5, size: .5 + random() * .7, delay: random() * .12 })) });
        if (state.bursts.length > 3) state.bursts.shift();
      }
      state.bursts = state.bursts.filter(burst => seconds - burst.born < burst.life);
      state.boost = 0;
      for (const burst of state.bursts) {
        state.boost = Math.max(state.boost, burst.strength * Math.pow(1 - clamp((seconds - burst.born) / burst.life, 0, 1), 1.6));
      }
      return state;
    }
    // 一次爆发 = 恒星整体闪亮 + 沿抛射方向甩出的等离子体条纹。
    drawStellarEruptions(body, x, y, radius, state, seconds) {
      const ctx = this.ctx, glow = this.makeSprites(body.color, false).glow;
      const tint = rgb(body.color.map(v => .55 + v * .45)).join(',');
      for (const burst of state.bursts) {
        const progress = clamp((seconds - burst.born) / burst.life, 0, 1), fade = Math.pow(1 - progress, 1.6);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
        const size = radius * (3.5 + 14 * Math.pow(progress, .55));
        ctx.globalAlpha = clamp(burst.strength * fade, 0, 1);
        ctx.drawImage(glow, x - size, y - size, size * 2, size * 2);
        ctx.globalAlpha = clamp(burst.strength * fade, 0, 1);
        ctx.strokeStyle = ctx.fillStyle = 'rgb(' + tint + ')';
        for (const particle of burst.particles) {
          const elapsed = Math.max(0, progress * burst.life - particle.delay);
          if (!(elapsed > 0)) continue;
          const angle = burst.angle + particle.offset, directionX = Math.cos(angle), directionY = Math.sin(angle);
          const head = radius * (1 + particle.speed * elapsed), tail = radius * (1 + particle.speed * Math.max(0, elapsed - .22));
          ctx.lineWidth = Math.max(1.2, radius * .2 * particle.size);
          ctx.beginPath(); ctx.moveTo(x + directionX * tail, y + directionY * tail); ctx.lineTo(x + directionX * head, y + directionY * head); ctx.stroke();
          ctx.beginPath(); ctx.arc(x + directionX * head, y + directionY * head, Math.max(1, radius * .1 * particle.size), 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }
    }
    // 黑洞吸积盘（纯装饰）：远侧半环先画、近侧半环在事件视界之后画，形成"盘从黑洞前掠过"的观感。
    drawAccretionDisk(x, y, radius, seconds, front) {
      const ctx = this.ctx, rx = radius * ACCRETION_RADIUS, ry = rx * ACCRETION_TILT;
      const tone = ctx.createLinearGradient(x - rx, y, x + rx, y);
      tone.addColorStop(0, 'rgba(255,150,70,.30)');
      tone.addColorStop(.5, 'rgba(255,190,120,.55)');
      tone.addColorStop(1, 'rgba(255,226,180,.90)');
      const start = front ? 0 : Math.PI, end = front ? Math.PI : Math.PI * 2;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let band = 0; band < 4; band++) {
        const k = 1 - band * .17;
        ctx.globalAlpha = .2 + band * .09;
        ctx.strokeStyle = tone; ctx.lineWidth = radius * (.46 - band * .05);
        ctx.beginPath(); ctx.ellipse(x, y, rx * k, ry * k, 0, start, end); ctx.stroke();
      }
      // 沿盘面公转的亮团，表现物质在轨道上运动。
      for (let blob = 0; blob < ACCRETION_BLOBS; blob++) {
        const angle = seconds * ACCRETION_SPIN + blob * Math.PI * 2 / ACCRETION_BLOBS;
        if ((Math.sin(angle) > 0) !== front) continue;
        const k = .86 - (blob % 3) * .14, size = radius * (.5 + (blob % 3) * .16);
        ctx.globalAlpha = .34;
        ctx.drawImage(this.photonRingHalo, x + Math.cos(angle) * rx * k - size, y + Math.sin(angle) * ry * k - size, size * 2, size * 2);
      }
      ctx.restore();
    }
    // 暗角（纯装饰）：压暗画面四角，把视线收向中心。
    drawVignette() {
      const ctx = this.ctx, w = this.width, h = this.height, edge = Math.hypot(w, h) / 2;
      const shade = ctx.createRadialGradient(w / 2, h / 2, edge * .42, w / 2, h / 2, edge);
      shade.addColorStop(0, 'rgba(0,0,0,0)');
      shade.addColorStop(1, 'rgba(0,0,0,' + VIGNETTE_STRENGTH + ')');
      ctx.save();
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
      ctx.fillStyle = shade; ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
    formatRelative(body) {
      const center = this.getViewCenter();
      return [body.x - center.x, body.y - center.y, body.z - center.z]
        .map(v => Math.abs(v) < .005 ? '0.00' : v.toFixed(2)).join(',');
    }
    // HUD-style hover label: hairline ring, leader line, [x,y,z] then the body name.
    drawHoverCallout(screen, body, alpha) {
      const ctx = this.ctx, x = screen.x, y = screen.y;
      const ring = Math.max(19, screen.radius * 3.5);
      const coords = '[' + this.formatRelative(body) + ']';
      const name = typeof body.name === 'string' && body.name ? body.name : '天体 ' + (screen.index + 1);
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      const wash = ctx.createRadialGradient(x, y, ring * .52, x, y, ring);
      wash.addColorStop(0, 'rgba(206,217,229,0)');
      wash.addColorStop(1, 'rgba(206,217,229,' + (alpha * .075).toFixed(3) + ')');
      ctx.fillStyle = wash; ctx.beginPath(); ctx.arc(x, y, ring, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(212,222,234,' + (alpha * .13).toFixed(3) + ')'; ctx.lineWidth = 3.2;
      ctx.beginPath(); ctx.arc(x, y, ring, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = 'rgba(226,234,244,' + (alpha * .62).toFixed(3) + ')'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(x, y, ring, 0, Math.PI * 2); ctx.stroke();
      ctx.font = '11px "Cascadia Code", "SFMono-Regular", Consolas, monospace';
      const coordWidth = ctx.measureText(coords).width;
      ctx.font = '10px "Segoe UI", "Microsoft YaHei", sans-serif';
      const textWidth = Math.max(coordWidth, ctx.measureText(name).width);
      const right = x + ring * .5 + 26 + textWidth < this.width - 16;
      const angle = right ? -Math.PI * .27 : -Math.PI * .73;
      const ex = x + Math.cos(angle) * ring, ey = y + Math.sin(angle) * ring;
      const textX = right ? ex + 22 : ex - 22 - textWidth;
      const coordY = ey - 26, nameY = coordY + 15;
      ctx.strokeStyle = 'rgba(210,221,233,' + (alpha * .5).toFixed(3) + ')'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x + Math.cos(angle) * (ring - 1), y + Math.sin(angle) * (ring - 1));
      ctx.lineTo(right ? textX : textX + textWidth, coordY + 4); ctx.stroke();
      ctx.font = '11px "Cascadia Code", "SFMono-Regular", Consolas, monospace';
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = 'rgba(226,234,243,' + (alpha * .86).toFixed(3) + ')';
      ctx.fillText(coords, textX, coordY);
      ctx.strokeStyle = 'rgba(214,226,238,' + (alpha * .40).toFixed(3) + ')';
      ctx.beginPath(); ctx.moveTo(textX, coordY + 4); ctx.lineTo(textX + coordWidth, coordY + 4); ctx.stroke();
      ctx.font = '10px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(171,186,200,' + (alpha * .74).toFixed(3) + ')';
      ctx.fillText(name, textX, nameY);
      ctx.restore();
    }
    drawGrid() {
      const ctx = this.ctx; ctx.lineWidth = .65;
      for (let i = -6; i <= 6; i++) {
        ctx.strokeStyle = i === 0 ? '#25413955' : '#17212850';
        for (const pair of [[[i, -6, 0], [i, 6, 0]], [[-6, i, 0], [6, i, 0]]]) {
          const a = this.project(...pair[0]), b = this.project(...pair[1]);
          if (!a || !b) continue;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
    }
    clearCollisionEffects() {
      this.collisionEffects.length = 0;
      this.lastEffectSimulationTime = this.simulation.simulationTime;
      if (this.stats) { this.stats.collisionEffects = 0; this.stats.debrisParticles = 0; }
    }
    addCollisionEffects(events) {
      const born = performance.now();
      for (const event of events || []) {
        if (!event || !['planet-collision', 'tidal-disruption', 'merge', 'blackhole'].includes(event.kind)) continue;
        if (![event.x, event.y, event.z].every(Number.isFinite)) continue;
        // A private seed keeps debris completely independent of the simulation RNG.
        const random = seededRandom(++this.collisionEffectSeed * 2654435761);
        const tidal = event.kind === 'tidal-disruption';
        const stellar = event.kind === 'merge' || event.kind === 'blackhole';
        const color = Array.isArray(event.color) && event.color.length === 3 && event.color.every(Number.isFinite) ? event.color : [.65, .82, 1];
        const tint = rgb(color.map(c => .45 + clamp(c, 0, 1) * .55));
        const radius = clamp(Number(event.radius) || .025, .014, .3);
        const sourceDirection = event.direction || { x: 1, y: 0, z: 0 };
        const norm = Math.hypot(sourceDirection.x, sourceDirection.y, sourceDirection.z);
        const direction = norm > 0 && Number.isFinite(norm) ? { x: sourceDirection.x / norm, y: sourceDirection.y / norm, z: sourceDirection.z / norm } : { x: 1, y: 0, z: 0 };
        const drift = { x: Number.isFinite(event.vx) ? event.vx * .12 : 0, y: Number.isFinite(event.vy) ? event.vy * .12 : 0, z: Number.isFinite(event.vz) ? event.vz * .12 : 0 };
        const particles = Array.from({ length: tidal ? 48 : stellar ? MERGE_PARTICLE_COUNT : 40 }, () => {
          const z = random() * 2 - 1, angle = random() * Math.PI * 2, ring = Math.sqrt(1 - z * z);
          const unit = { x: Math.cos(angle) * ring, y: Math.sin(angle) * ring, z };
          const speed = radius * (tidal ? 1.3 + random() * 3 : stellar ? 2.5 + random() * 9 : 3 + random() * 12);
          return { x: unit.x * radius * random(), y: unit.y * radius * random(), z: unit.z * radius * random(),
            vx: unit.x * speed, vy: unit.y * speed, vz: unit.z * speed,
            pull: tidal ? radius * (1.5 + random() * 8) : 0,
            size: .35 + random() * .8, life: tidal ? 3.3 + random() * 1.5 : stellar ? 2.2 + random() * 1.6 : 1.8 + random() * 1.3 };
        });
        this.collisionEffects.push({ x: event.x, y: event.y, z: event.z, born, tidal, stellar, direction, drift, radius, tint,
          glow: this.makeSprites(color, true).glow, particles, life: tidal ? 4.8 : stellar ? 5.2 : 3.1 });
      }
      // A simultaneous multi-body event must not accumulate unbounded particles.
      if (this.collisionEffects.length > 10) this.collisionEffects.splice(0, this.collisionEffects.length - 10);
    }
    drawCollisionEffects(now, center) {
      const ctx = this.ctx;
      this.collisionEffects = this.collisionEffects.filter(effect => now - effect.born < effect.life * 1000);
      this.stats.collisionEffects = this.collisionEffects.length;
      this.stats.debrisParticles = 0;
      ctx.save();
      ctx.lineCap = 'round';
      for (const effect of this.collisionEffects) {
        const age = Math.max(0, (now - effect.born) / 1000), origin = {
          x: effect.x + effect.drift.x * age - center.x,
          y: effect.y + effect.drift.y * age - center.y,
          z: effect.z + effect.drift.z * age - center.z
        };
        const p = this.project(origin.x, origin.y, origin.z);
        const flash = Math.max(0, 1 - age / (effect.tidal ? .9 : effect.stellar ? MERGE_FLASH_LIFE : .6));
        if (p && this.view.bloom && flash > 0) {
          const size = clamp(p.scale * effect.radius * (5 + age * 15) * (effect.stellar ? MERGE_FLASH_SCALE : 1), 8, 260);
          ctx.globalAlpha = flash * .85; ctx.globalCompositeOperation = 'lighter';
          ctx.drawImage(effect.glow, p.x - size, p.y - size, size * 2, size * 2);
        }
        // A three-dimensional expanding shock front, sampled in three world planes.
        const ringLife = effect.stellar ? MERGE_RING_LIFE : 1.25;
        if (!effect.tidal && age < ringLife) {
          const size = effect.radius * (1 + age * (effect.stellar ? 14 : 18));
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = (1 - age / ringLife) * .5;
          ctx.strokeStyle = 'rgb(' + effect.tint.join(',') + ')'; ctx.lineWidth = effect.stellar ? 1.6 : 1;
          for (let plane = 0; plane < 3; plane++) {
            ctx.beginPath(); let penDown = false;
            for (let step = 0; step <= 40; step++) {
              const angle = step / 40 * Math.PI * 2, a = Math.cos(angle) * size, b = Math.sin(angle) * size;
              const point = this.project(origin.x + (plane === 2 ? 0 : a), origin.y + (plane === 0 ? b : plane === 2 ? a : 0), origin.z + (plane === 0 ? 0 : b));
              if (!point) { penDown = false; continue; }
              if (penDown) ctx.lineTo(point.x, point.y); else ctx.moveTo(point.x, point.y);
              penDown = true;
            }
            ctx.stroke();
          }
        }
        for (const particle of effect.particles) {
          if (age >= particle.life) continue;
          const position = t => this.project(
            origin.x + particle.x + particle.vx * t + effect.direction.x * particle.pull * t * t,
            origin.y + particle.y + particle.vy * t + effect.direction.y * particle.pull * t * t,
            origin.z + particle.z + particle.vz * t + effect.direction.z * particle.pull * t * t);
          const head = position(age);
          if (!head || head.x < -30 || head.x > this.width + 30 || head.y < -30 || head.y > this.height + 30) continue;
          const tail = position(Math.max(0, age - (effect.tidal ? .18 : .055)));
          const alpha = Math.pow(1 - age / particle.life, 1.4);
          const size = clamp(head.scale * effect.radius * .14 * particle.size, .45, 3.2);
          this.stats.debrisParticles++;
          if (this.view.bloom) {
            const glowSize = size * (effect.tidal ? 7 : 5);
            ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = alpha * .65;
            ctx.drawImage(effect.glow, head.x - glowSize, head.y - glowSize, glowSize * 2, glowSize * 2);
          }
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = alpha;
          ctx.strokeStyle = ctx.fillStyle = 'rgb(' + effect.tint.join(',') + ')';
          if (tail) { ctx.lineWidth = size; ctx.beginPath(); ctx.moveTo(tail.x, tail.y); ctx.lineTo(head.x, head.y); ctx.stroke(); }
          ctx.beginPath(); ctx.arc(head.x, head.y, size, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.restore();
    }
    render() {
      const now = performance.now();
      if (this.simulation.simulationTime < this.lastEffectSimulationTime) this.clearCollisionEffects();
      this.lastEffectSimulationTime = this.simulation.simulationTime;
      const elapsed = Math.max(0, (now - this.lastFrameTime) / 1000);
      const dt = Math.min(elapsed, .1); this.lastFrameTime = now;
      if (this.simulation.properties.rxz) {
        const blend = -Math.expm1(-elapsed / .85);
        this.skyTx += (this.view.tx - this.skyTx) * blend;
        this.skyTy += (this.view.ty - this.skyTy) * blend;
      } else {
        this.skyTx = 0; this.skyTy = 0;
      }
      this.updateProjection(); const ctx = this.ctx, center = this.getViewCenter();
      if (this.view.autoFrame) {
        const radius = Math.max(1, ...this.simulation.bodies.map(b => Math.hypot(b.x - center.x, b.y - center.y, b.z - center.z)));
        const safePixels = Math.min(this.availableWidth * .40, this.height * .29);
        const target = clamp(this.focal * radius * 1.06 / Math.max(80, safePixels) + radius * .5, 9, 80);
        this.view.distance += (target - this.view.distance) * .13;
      }
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#030405'; ctx.fillRect(0, 0, this.width, this.height);
      if (this.view.nebula && this.nebulaCanvas) {
        const marginX = this.width * .015, marginY = this.height * .015;
        const shiftX = -this.skyTx / 3 * marginX, shiftY = this.skyTy / 3 * marginY;
        ctx.globalAlpha = this.view.nebulaStrength ?? .72;
        ctx.drawImage(this.nebulaCanvas, shiftX - marginX, shiftY - marginY, this.width + 2 * marginX, this.height + 2 * marginY);
        ctx.globalAlpha = 1;
      }
      let visibleBackgroundStars = 0;
      if (this.view.stars) {
        for (const star of this.backgroundStars) {
          const screen = this.projectBackgroundStar(star);
          if (!screen) continue;
          visibleBackgroundStars++;
          ctx.globalAlpha = this.view.bloom
            ? star.alpha * (1 - TWINKLE_DEPTH * (.5 + .5 * Math.sin(now / 1000 * star.twinkleSpeed + star.twinklePhase)))
            : star.alpha;
          if (this.view.bloom) {
            const haloRadius = Math.max(1.15, star.size * 3.55);
            ctx.drawImage(this.skyHalos.get(star.color), screen.x - haloRadius, screen.y - haloRadius, haloRadius * 2, haloRadius * 2);
          }
          ctx.fillStyle = star.color;
          ctx.beginPath(); ctx.arc(screen.x, screen.y, star.size, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      if (this.view.grid) this.drawGrid();
      if (!document.body.classList.contains('wallpaper')) {
        ctx.strokeStyle = '#8fa99e27'; ctx.lineWidth = .7;
        ctx.beginPath(); ctx.moveTo(this.originX - 5, this.originY); ctx.lineTo(this.originX + 5, this.originY);
        ctx.moveTo(this.originX, this.originY - 5); ctx.lineTo(this.originX, this.originY + 5); ctx.stroke();
      }
      const commands = [], bodies = this.simulation.bodies;
      this.stats = { visibleBodies: 0, trailPoints: 0, selectionRing: 0, bodyCount: bodies.length, nebula: Boolean(this.view.nebula), backgroundStars: visibleBackgroundStars, backgroundStarCount: this.view.stars ? this.backgroundStars.length : 0 };
      bodies.forEach((body, i) => {
        const sprites = this.makeSprites(body.color, Boolean(body.constrained));
        const p = this.project(body.x - center.x, body.y - center.y, body.z - center.z);
        if (!p) return;
        const radius = this.bodyRadius(p, body);
        const margin = radius * 9.1; // The stellar halo can expand to 6.3 × 1.44 body radii.
        if (p.x < -margin || p.x > this.width + margin || p.y < -margin || p.y > this.height + margin) return;
        commands.push({ ...p, sprites, radius, index: i, constrained: Boolean(body.constrained) }); this.stats.visibleBodies++;
      });
      commands.sort((a, b) => b.depth - a.depth);
      for (const item of commands) {
        const { x, y, radius: r, sprites } = item;
        const body = bodies[item.index], hole = Boolean(body && body.blackHole);
        let stellarLight = this.view.bloom && !hole && !item.constrained ? this.sampleStellarLight(body, now / 1000, dt) : null;
        const tidalStress = item.constrained ? clamp(Number(body.tidalStress) || 0, 0, 1) : 0;
        const deformation = item.constrained
          ? (tidalStress > 0 && body.tidalDirection ? { stretch: 1 + tidalStress * 1.8, x: body.tidalDirection.x, y: body.tidalDirection.y, z: body.tidalDirection.z } : null)
          : this.stellarTidal(body, bodies);
        let axis = null;
        ctx.save();
        if (deformation) {
          const toward = this.project(body.x - center.x + deformation.x, body.y - center.y + deformation.y, body.z - center.z + deformation.z);
          if (toward) {
            const projectedLength = Math.hypot(toward.x - x, toward.y - y);
            if (projectedLength > 1e-6) axis = { x: (toward.x - x) / projectedLength, y: (toward.y - y) / projectedLength };
            // Foreshortening suppresses elongation when the tidal axis points at the camera.
            const stretch = 1 + (deformation.stretch - 1) * clamp(projectedLength / Math.max(1, item.scale), 0, 1);
            ctx.translate(x, y); ctx.rotate(Math.atan2(toward.y - y, toward.x - x));
            ctx.scale(stretch, 1 / Math.sqrt(stretch)); ctx.translate(-x, -y);
          }
        }
        const activity = !hole && !item.constrained && body.mass > 0
          ? this.sampleStellarActivity(body, now / 1000, dt, deformation ? deformation.stretch - 1 : 0, axis) : null;
        if (stellarLight && activity && activity.boost > 0) {
          stellarLight = { scale: stellarLight.scale * (1 + activity.boost * .55), angle: stellarLight.angle, alpha: clamp(stellarLight.alpha + activity.boost * .3, 0, .95) };
        }
        if (this.view.bloom) {
          const haloRadius = r * (stellarLight ? 6.3 * stellarLight.scale : hole ? 5.2 : 2.8 + tidalStress * 2.2);
          const glow = hole ? this.photonRingHalo : sprites.glow;
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = item.constrained && !hole ? .48 + tidalStress * .42 : .92;
          ctx.drawImage(glow, x - haloRadius, y - haloRadius, haloRadius * 2, haloRadius * 2);
          ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
        }
        if (hole) {
          if (this.view.bloom) this.drawAccretionDisk(x, y, r, now / 1000, false);
          // The opaque event horizon eclipses the light inside the photon ring.
          ctx.fillStyle = '#020307';
          ctx.beginPath(); ctx.arc(x, y, r * 1.75, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = 'rgba(255,170,104,.30)'; ctx.lineWidth = Math.min(4, r * .55);
          ctx.beginPath(); ctx.arc(x, y, r * 2.15, 0, Math.PI * 2); ctx.stroke();
          ctx.strokeStyle = 'rgba(255,231,196,.9)'; ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(x, y, r * 1.75, 0, Math.PI * 2); ctx.stroke();
          if (this.view.bloom) this.drawAccretionDisk(x, y, r, now / 1000, true);
        } else {
          ctx.drawImage(sprites.sphere, x - r, y - r, r * 2, r * 2);
          if (item.constrained) this.drawPlanetLighting(body, x, y, r);
        }
        if (item.constrained) {
          // Constrained planets read as small outlined worlds, stars keep their glow.
          ctx.strokeStyle = 'rgba(196,222,240,.55)'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(x, y, Math.max(2, r + .5), 0, Math.PI * 2); ctx.stroke();
        }
        ctx.restore();
        // 衍射星芒是镜头效应，不随潮汐形变一起拉伸。
        if (stellarLight) this.drawStellarFlare(body, x, y, r, stellarLight);
        if (activity) this.drawStellarEruptions(body, x, y, r, activity, now / 1000);
        if (this.view.labels && !document.body.classList.contains('wallpaper') && !this.hoverAlphas.has(body)) {
          const label = body && typeof body.name === 'string' && body.name ? body.name : (item.constrained ? '行星 ' : '恒星 ') + (item.index + 1);
          ctx.font = '9px "Segoe UI", "Microsoft YaHei", sans-serif'; ctx.fillStyle = '#94a6b38a';
          ctx.fillText(label, x + r + 9, y + 3);
        }
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      this.drawCollisionEffects(now, center);
      if (this.view.bloom) this.drawVignette();
      const selected = this.selectedIndex;
      if (Number.isInteger(selected) && selected >= 0 && selected < bodies.length) {
        const screen = this.bodyScreen(selected);
        if (screen) {
          const ring = Math.max(7, screen.radius + 9);
          ctx.setLineDash([]); ctx.strokeStyle = 'rgba(3,7,9,.72)'; ctx.lineWidth = 3.4;
          ctx.beginPath(); ctx.arc(screen.x, screen.y, ring, 0, Math.PI * 2); ctx.stroke();
          ctx.strokeStyle = '#86e1c8'; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(screen.x, screen.y, ring, 0, Math.PI * 2); ctx.stroke();
          ctx.setLineDash([4, 5]); ctx.strokeStyle = 'rgba(134,225,200,.66)'; ctx.lineWidth = 1.1;
          ctx.beginPath(); ctx.arc(screen.x, screen.y, ring + 5, 0, Math.PI * 2); ctx.stroke();
          ctx.setLineDash([]);
          this.stats.selectionRing = 1;
        }
      }
      if (this.dragPath && this.dragPath.length) {
        // Dashed guide over the recent dragged path plus the live pointer.
        const guide = [];
        for (const point of this.dragPath) {
          const p = this.project(point.x - center.x, point.y - center.y, point.z - center.z);
          if (p) guide.push(p);
        }
        if (this.dragCursor) guide.push(this.dragCursor);
        if (guide.length > 1) {
          ctx.setLineDash([7, 6]); ctx.lineWidth = 1.3; ctx.strokeStyle = 'rgba(240,180,124,.85)';
          ctx.beginPath(); ctx.moveTo(guide[0].x, guide[0].y);
          for (let i = 1; i < guide.length; i++) ctx.lineTo(guide[i].x, guide[i].y);
          ctx.stroke(); ctx.setLineDash([]);
          const tip = guide[guide.length - 1];
          ctx.fillStyle = '#f0b47c'; ctx.beginPath(); ctx.arc(tip.x, tip.y, 2.6, 0, Math.PI * 2); ctx.fill();
        }
      }
      // Hover readout: hairline ring, leader line, relative coordinates and the body name.
      if (this.hoverBody) {
        const moved = bodies.indexOf(this.hoverBody);
        this.hoverIndex = moved;
        if (moved < 0) this.hoverBody = null;
      } else if (this.hoverIndex >= bodies.length) this.hoverIndex = -1;
      bodies.forEach((body, index) => {
        let alpha = this.hoverAlphas.get(body) || 0;
        const target = index === this.hoverIndex ? 1 : 0;
        alpha += (target - alpha) * (1 - Math.exp(-dt * (target ? 11 : 3.4)));
        if (alpha < .004) { this.hoverAlphas.delete(body); return; }
        this.hoverAlphas.set(body, alpha);
        const screen = this.bodyScreen(index);
        if (screen) this.drawHoverCallout(screen, body, alpha);
      });
    }
    fit() {
      const center = this.getViewCenter();
      const radius = Math.max(.5, ...this.simulation.bodies.map(b => Math.hypot(b.x - center.x, b.y - center.y, b.z - center.z)));
      this.view.distance = clamp(radius * 4.4, 3, 80);
    }
  }
  window.ThreeBodyRenderer = Renderer;
})();
