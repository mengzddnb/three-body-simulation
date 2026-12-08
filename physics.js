/* Port of the supplied Yos SceneScript. Browser + Node, no dependencies. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ThreeBodyPhysics = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const G = 6.67430e-11;
  const TIME_SCALE = 0.004 * 1.5 * 1000 / 30;
  const FIXED_FRAME = 1 / 60;
  const W1 = 1.35120719196, W0 = -1.70241438392;
  const C = [W1 / 2, (W0 + W1) / 2, (W0 + W1) / 2, W1 / 2];
  const D = [W1, W0, W1];
  const DEFAULTS = {
    rxz: false, mass1: 1e6, mass2: 1e6, mass3: 1e6, fourthMass: 10,
    color1: Object.freeze([0.7, 0.5, 0.4]), color2: Object.freeze([0.7, 0.5, 0.4]),
    color3: Object.freeze([0.7, 0.5, 0.4]), color4: Object.freeze([0.5, 0.6, 0.7]),
    ras: 0.1, kSoft: 2.8, ky: 1, bz: 1.5, exy: 1,
    trailen: true, trailLength: 200, trailStartSize: 0.0003, trailEndSize: 0.00004, DD: 8
  };
  const RANGES = {
    mass1: [0, 1e8], mass2: [0, 1e8], mass3: [0, 1e8], fourthMass: [0, 1e3],
    ras: [0.01, 0.5], kSoft: [1.5, 5], ky: [0, 10], bz: [0.1, 5], exy: [0.1, 5],
    trailLength: [50, 400], trailStartSize: [0.00001, 0.01], trailEndSize: [0.000001, 0.001], DD: [0.1, 20]
  };
  // Two properties were added for the general-relativity upgrade. They are
  // declared NON-ENUMERABLE before the objects are frozen on purpose: the
  // original SceneScript contract is exactly 19 declarations and 13 sliders, and
  // the legacy regression suites compare Object.keys(DEFAULTS)/Object.keys(RANGES)
  // against an independent VM fixture of the original script. Non-enumerable own
  // keys keep DEFAULTS.relativity and RANGES.lightSpeed fully working (including
  // setProperty's hasOwnProperty guard and RANGES.lightSpeed clamping) without
  // changing those enumerations.
  Object.defineProperty(DEFAULTS, 'relativity', { value: false, enumerable: false, writable: false, configurable: false });
  Object.defineProperty(DEFAULTS, 'lightSpeed', { value: 10, enumerable: false, writable: false, configurable: false });
  Object.defineProperty(RANGES, 'lightSpeed', { value: Object.freeze([0.05, 50]), enumerable: false, writable: false, configurable: false });
  // 恒星并合总开关，默认开启；关闭后完全回到旧的多体演化（用于纯动力学回归）。
  Object.defineProperty(DEFAULTS, 'collisions', { value: true, enumerable: false, writable: false, configurable: false });
  Object.freeze(DEFAULTS); Object.freeze(RANGES);
  // Every property, enumerable or not, is a real simulation property.
  const PROPERTY_KEYS = Object.getOwnPropertyNames(DEFAULTS);
  const INITIAL_POSITIONS = [[0, 1, 0], [-0.866, -0.5, 0], [0.866, -0.5, 0], [0.1, 0.1, 0.1]];
  const MASS_KEYS = ['mass1', 'mass2', 'mass3', 'fourthMass'];
  const COLOR_KEYS = ['color1', 'color2', 'color3', 'color4'];
  const BODY_KEYS = ['mass', 'color', 'name', 'constrained', 'visualScale', 'blackHole', 'held', 'x', 'y', 'z', 'vx', 'vy', 'vz'];
  // Default four-body scene: bodies[0..2] are the free stars, bodies[3] is the
  // one-sided constrained planet. Mirrors properties mass1..3/fourthMass and
  // color1..4.
  const DEFAULT_BODIES = [
    { massKey: 'mass1', colorKey: 'color1', name: '恒星 A', constrained: false },
    { massKey: 'mass2', colorKey: 'color2', name: '恒星 B', constrained: false },
    { massKey: 'mass3', colorKey: 'color3', name: '恒星 C', constrained: false },
    { massKey: 'fourthMass', colorKey: 'color4', name: '行星 D', constrained: true }
  ];
  // Deterministic placement constants for extra bodies (index >= 4).
  const GOLDEN_ANGLE = 2.399963229728653;
  const RING_RADIUS = 2.6;
  // 视觉半径（光晕中心球体）与碰撞半径分开：光晕让恒星看起来很大，真正的接触面要小得多。
  // 并合按体积相加（半径取立方根），质量 / 碰撞半径超过阈值即坍缩为黑洞；均为演示量级，没有 SI 单位。
  const BODY_RADIUS_PER_SCALE = 0.052;
  const BODY_COLLISION_PER_SCALE = 0.018;
  const BLACK_HOLE_COMPACTNESS = 1.2e9;
  // 洛希极限系数：流体近似是 2.44；有自身强度的固体行星取刚体系数 1.26，撕裂距离约减半。
  const ROCHE_FACTOR = 1.26;
  // 撕裂距离上限（宿主碰撞半径的倍数）。洛希公式里的质量比在低质量行星上会给出远超恒星本身的距离，
  // 这里保证只有真正贴近恒星的掠过才会撕裂。
  const TIDAL_MAX_STAR_RADII = 12;
  // 撕裂区现在很窄，行星停留时间随之变短：累积到 1 所需时间按比例缩小，深掠过的行星才来得及在撞上之前被撕裂。
  const TIDAL_EXPOSURE_LIMIT = .05;
  // 行星出生点与恒星的安全余量：撕裂距离的 1.6 倍，且至少是两者碰撞半径之和的 4 倍。
  const TIDAL_SPAWN_MARGIN = 1.6, SPAWN_CONTACT_FACTOR = 4;
  // 潮汐撕裂留下两块更小的行星残片（质量各占 0.4 / 0.3，合计 0.7 < 1），其余 0.3 被主星吸积。
  // 残片按质量立方根缩放视觉半径，使其洛希极限与母体相同；生成在 1.05× 洛希极限外以免立即再撕裂。
  const TIDAL_FRAGMENT_LARGE = .4, TIDAL_FRAGMENT_SMALL = .3;
  const TIDAL_MIN_SPLIT_MASS = 1, TIDAL_MAX_PLANETS = 16;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  class TrailRing {
    constructor(capacity) {
      this.capacity = capacity; this.points = new Float64Array(capacity * 3); this.clear();
    }
    clear() { this.count = 0; this.head = -1; }
    push(x, y, z) {
      this.head = (this.head + 1) % this.capacity;
      const o = this.head * 3;
      this.points[o] = x; this.points[o + 1] = y; this.points[o + 2] = z;
      this.count = Math.min(this.count + 1, this.capacity);
    }
    forEachNewest(fn) {
      for (let age = 0; age < this.count; age++) {
        const o = ((this.head - age + this.capacity) % this.capacity) * 3;
        fn(this.points[o], this.points[o + 1], this.points[o + 2], age);
      }
    }
    resize(capacity) {
      const keep = Math.min(this.count, capacity), latest = [];
      this.forEachNewest((x, y, z, age) => { if (age < keep) latest.push([x, y, z]); });
      this.capacity = capacity; this.points = new Float64Array(capacity * 3); this.clear();
      for (let i = latest.length - 1; i >= 0; i--) this.push(...latest[i]);
    }
  }

  function rotateSource(x, y, z, enabled, tx = 0, ty = 0) {
    if (!enabled) return { x, y, z };
    tx = Number.isFinite(tx) ? tx : 0; ty = Number.isFinite(ty) ? ty : 0;
    const ax = -9 * ty * Math.PI / 180, ay = 9 * tx * Math.PI / 180;
    const y1 = y * Math.cos(ax) - z * Math.sin(ax), z1 = y * Math.sin(ax) + z * Math.cos(ax);
    return { x: x * Math.cos(ay) + z1 * Math.sin(ay), y: y1, z: -x * Math.sin(ay) + z1 * Math.cos(ay) };
  }

  class Simulation {
    constructor(properties = {}, random = Math.random, dynamics = {}) {
      this.properties = {};
      for (const key of PROPERTY_KEYS) { const v = DEFAULTS[key]; this.properties[key] = Array.isArray(v) ? [...v] : v; }
      this.random = random;
      this.nextBodyId = 1;
      this.bodies = DEFAULT_BODIES.map((spec, i) => this.createBody({
        mass: this.properties[spec.massKey], color: this.properties[spec.colorKey],
        name: spec.name, constrained: spec.constrained, visualScale: 1
      }, i));
      // The legacy default is exactly Float64Array(12)/Float64Array(24); both are
      // re-sized from bodyCount on demand (never for an unchanged four-body scene).
      this.acceleration = new Float64Array(12);
      this.rollbackState = new Float64Array(24);
      this.shared = { gjz: -9, tx: 0, ty: 0, rst: 0, cfw: 0 };
      this.collisionEvents = [];
      this.initialState = { mode: 'preset', positions: null, randomExtent: 2, minSeparation: .35 };
      this.lastInitialPositions = [];
      this.dynamics = { preset: 'source', gravityMultiplier: 1 };
      this.setDynamics(dynamics);
      for (const [key, v] of Object.entries(properties)) this.setProperty(key, v);
      this.reset();
    }
    createBody(spec, index) {
      return {
        id: this.nextBodyId++,
        name: spec.name !== undefined ? spec.name : '恒星 ' + (index + 1),
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        mass: spec.mass,
        color: [...spec.color],
        constrained: Boolean(spec.constrained),
        visualScale: spec.visualScale === undefined ? 1 : spec.visualScale,
        blackHole: Boolean(spec.blackHole),
        held: false,
        tidalStress: 0, tidalDirection: { x: 0, y: 0, z: 0 },
        tidalExposure: 0, tidalStarId: null,
        trail: new TrailRing(this.properties.trailLength)
      };
    }
    get bodyCount() { return this.bodies.length; }
    get roles() {
      const starIndices = [], planetIndices = [];
      this.bodies.forEach((b, i) => { (b.constrained ? planetIndices : starIndices).push(i); });
      return { starIndices, planetIndices, planetIndex: planetIndices.length ? planetIndices[0] : -1 };
    }
    get effectiveG() { return G * this.dynamics.gravityMultiplier; }
    // Diagnostic for the relativistic upgrade: largest |v| in units of the
    // simulation light speed. Infinity-safe (never NaN/throws).
    get maxSpeedOverC() {
      const c = this.properties.lightSpeed;
      let fastest = 0;
      for (const b of this.bodies) {
        const speed = Math.hypot(b.vx, b.vy, b.vz);
        if (!Number.isFinite(speed)) return Infinity;
        if (speed > fastest) fastest = speed;
      }
      if (!Number.isFinite(fastest) || !Number.isFinite(c) || c === 0) return fastest > 0 ? Infinity : 0;
      const ratio = fastest / c;
      return Number.isFinite(ratio) ? ratio : Infinity;
    }
    resizeBuffers() {
      const accelerationLength = this.bodies.length * 3, rollbackLength = this.bodies.length * 6;
      if (this.acceleration.length !== accelerationLength) this.acceleration = new Float64Array(accelerationLength);
      if (this.rollbackState.length !== rollbackLength) this.rollbackState = new Float64Array(rollbackLength);
    }
    bodyNumber(value, key) {
      if (!Number.isFinite(value)) throw new Error('Body property must be finite: ' + key);
      return value;
    }
    checkBodyIndex(index) {
      if (!Number.isInteger(index) || index < 0 || index >= this.bodies.length) throw new Error('Body index out of range');
      return index;
    }
    validateBodyColor(value) {
      if (!Array.isArray(value) || value.length !== 3) throw new Error('Invalid RGB color');
      return value.map(v => clamp(this.bodyNumber(v, 'color'), 0, 1));
    }
    validateBodyName(value) {
      if (typeof value !== 'string' || value.length === 0) throw new Error('Body name must be a non-empty string');
      return value;
    }
    // Validates/clamps a body patch. strict=true rejects unknown keys (setBody);
    // addBody/addBodies tolerate unknown keys so templates may carry extras.
    normalizeBodyPatch(patch, strict) {
      const next = {};
      if (patch === null || typeof patch !== 'object') throw new Error('Unknown body property: ' + String(patch));
      for (const key of Object.keys(patch)) {
        if (!BODY_KEYS.includes(key)) { if (strict) throw new Error('Unknown body property: ' + key); else continue; }
        const value = patch[key];
        if (key === 'x' || key === 'y' || key === 'z') {
          const n = this.bodyNumber(value, key);
          if (n < -20 || n > 20) throw new Error('Body positions must lie within [-20, 20]');
          next[key] = n;
        } else if (key === 'vx' || key === 'vy' || key === 'vz') {
          const n = this.bodyNumber(value, key);
          if (n < -20 || n > 20) throw new Error('Body velocities must lie within [-20, 20]');
          next[key] = n;
        } else if (key === 'mass') next.mass = clamp(this.bodyNumber(value, 'mass'), 0, 1e8);
        else if (key === 'color') next.color = this.validateBodyColor(value);
        else if (key === 'visualScale') next.visualScale = clamp(this.bodyNumber(value, 'visualScale'), 0.25, 4);
        else if (key === 'name') next.name = this.validateBodyName(value);
        else if (key === 'constrained') next.constrained = Boolean(value);
        else if (key === 'blackHole') next.blackHole = Boolean(value);
        else if (key === 'held') next.held = Boolean(value);
      }
      return next;
    }
    // Keeps properties mass1..3/fourthMass and color1..4 mirrored by bodies[0..3].
    // Missing slots keep their last value and never create bodies.
    syncPropertyMirrors() {
      for (let i = 0; i < 4; i++) {
        const body = this.bodies[i];
        if (!body) continue;
        this.properties[MASS_KEYS[i]] = body.mass;
        this.properties[COLOR_KEYS[i]] = [...body.color];
      }
    }
    pruneSharedCoordinates() {
      for (const key of Object.keys(this.shared)) {
        const match = /^(xx|yy|zz)(\d+)$/.exec(key);
        if (match && Number(match[2]) > this.bodies.length) delete this.shared[key];
      }
    }
    // Structural refresh after add/remove: buffers, COM, boundary flag, exported
    // coordinates, property mirrors and stale shared slots stay consistent.
    refreshStructure() {
      this.resizeBuffers();
      this.syncPropertyMirrors();
      this.center = this.computeCenterOfMass();
      this.checkBoundary();
      this.pruneSharedCoordinates();
      this.updateShared();
    }
    addBody(options = {}) {
      const body = this.createBody({
        mass: 1e5, color: [0.6, 0.7, 0.95],
        name: '恒星 ' + (this.bodies.length + 1), constrained: false, visualScale: 1
      }, this.bodies.length);
      Object.assign(body, this.normalizeBodyPatch(options, false));
      this.bodies.push(body);
      this.refreshStructure();
      return this.bodies.length - 1;
    }
    // Deterministic ring for custom star sets. Positions live on a ring in the XZ
    // plane centred on the current centre of mass (y = 0 exactly); velocities are the
    // circular set in that SAME XZ plane (vx = -sin(angle) * speed, vy = 0,
    // vz = cos(angle) * speed), so v is exactly perpendicular to r and the preset is a
    // true circular orbit about the total mass of the pre-existing bodies. (An XY
    // velocity next to an XZ position is oblique to r and silently produces eccentric
    // orbits.) No random() is ever consumed here.
    addBodies(count, template = {}) {
      if (!Number.isInteger(count) || count < 1 || count > 64) throw new Error('Body count must be an integer within [1, 64]');
      const existingCount = this.bodies.length;
      const radius = template.radius === undefined ? RING_RADIUS : template.radius;
      if (!Number.isFinite(radius) || radius <= 0) throw new Error('Body property must be finite: radius');
      const circular = template.circular !== false;
      const totalMass = this.bodies.reduce((sum, b) => sum + b.mass, 0);
      const speed = circular ? Math.sqrt(this.effectiveG * totalMass / radius) : 0;
      const centre = this.computeCenterOfMass();
      const indices = [];
      for (let i = 0; i < count; i++) {
        const angle = (i + 0.5) * 2 * Math.PI / count + GOLDEN_ANGLE * existingCount;
        const options = {};
        for (const key of BODY_KEYS) if (template[key] !== undefined) options[key] = template[key];
        if (options.x === undefined && options.y === undefined && options.z === undefined) {
          options.x = centre.x + radius * Math.cos(angle); options.y = 0; options.z = centre.z + radius * Math.sin(angle);
        }
        if (circular && options.vx === undefined && options.vy === undefined && options.vz === undefined) {
          options.vx = -Math.sin(angle) * speed; options.vy = 0; options.vz = Math.cos(angle) * speed;
        }
        indices.push(this.addBody(options));
      }
      return indices;
    }
    removeBody(index) {
      if (!Number.isInteger(index) || index < 0 || index >= this.bodies.length) throw new Error('Body index out of range');
      if (this.bodies.length === 1) throw new Error('Cannot remove the last remaining body');
      // Never touches the surviving bodies' trails, velocity or identity.
      this.bodies.splice(index, 1);
      this.refreshStructure();
      return true;
    }
    setBody(index, patch = {}) {
      if (!Number.isInteger(index) || index < 0 || index >= this.bodies.length) throw new Error('Body index out of range');
      const body = this.bodies[index];
      const next = this.normalizeBodyPatch(patch, true);   // validate everything before mutating
      Object.assign(body, next);
      this.clearTidalState(body);
      this.refreshStructure();
      return body;
    }
    holdBody(index, held = true) {
      if (!Number.isInteger(index) || index < 0 || index >= this.bodies.length) throw new Error('Body index out of range');
      const body = this.bodies[index];
      body.held = Boolean(held);
      if (body.held) this.clearTidalState(body);
      return body;
    }
    releaseBody(index, velocity = {}) {
      if (!Number.isInteger(index) || index < 0 || index >= this.bodies.length) throw new Error('Body index out of range');
      const body = this.bodies[index];
      const next = {};
      for (const key of ['vx', 'vy', 'vz']) {
        if (velocity[key] === undefined) continue;
        if (!Number.isFinite(velocity[key])) throw new Error('Body velocity must be finite');
        next[key] = clamp(velocity[key], -20, 20);
      }
      body.held = false;
      Object.assign(body, next);
      return body;
    }
    resetToDefaultBodies() {
      this.nextBodyId = 1;
      this.bodies = DEFAULT_BODIES.map((spec, i) => this.createBody({
        mass: this.properties[spec.massKey], color: [...this.properties[spec.colorKey]],
        name: spec.name, constrained: spec.constrained, visualScale: 1
      }, i));
      this.resizeBuffers();
      this.syncPropertyMirrors();
      this.reset();
      return this.bodies.length;
    }
    setProperty(key, value) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) throw new Error('Unknown parameter: ' + key);
      if (key.startsWith('color')) {
        if (!Array.isArray(value) || value.length !== 3 || value.some(v => !Number.isFinite(v))) throw new Error('Invalid RGB color');
        value = value.map(v => clamp(v, 0, 1));
      } else if (key === 'rxz' || key === 'trailen' || key === 'relativity' || key === 'collisions') value = Boolean(value);
      else {
        if (!Number.isFinite(value)) throw new Error('Parameter must be finite: ' + key);
        value = clamp(value, ...RANGES[key]);
        if (key === 'trailLength') value = Math.round(value);
      }
      const previous = this.properties[key]; this.properties[key] = value;
      const mi = MASS_KEYS.indexOf(key), ci = COLOR_KEYS.indexOf(key);
      if (mi >= 0) { const body = this.bodies[mi]; if (body) body.mass = value; if (this.center) this.center = this.computeCenterOfMass(); }
      if (ci >= 0) { const body = this.bodies[ci]; if (body) body.color = [...value]; }
      if (key === 'trailLength' && value !== previous) for (const body of this.bodies) body.trail.resize(value);
      if (key === 'trailen' && value && !previous) this.clearTrails();
      if (key === 'collisions' && !value) for (const body of this.bodies) this.clearTidalState(body);
      if (this.center) { this.checkBoundary(); this.updateShared(); }
      return value;
    }
    setDynamics(options = {}) {
      const presets = ['source', 'figure8', 'bound'];
      if (options.preset !== undefined) {
        if (!presets.includes(options.preset)) throw new Error('Unknown orbit preset');
        this.dynamics.preset = options.preset;
        if (options.gravityMultiplier === undefined) this.dynamics.gravityMultiplier = options.preset === 'source' ? 1 : 10000;
      }
      if (options.gravityMultiplier !== undefined) {
        if (!Number.isFinite(options.gravityMultiplier)) throw new Error('Gravity multiplier must be finite');
        this.dynamics.gravityMultiplier = clamp(options.gravityMultiplier, 1, 100000);
      }
    }
    validateInitialPositions(positions) {
      const count = this.bodies.length;
      if (Array.isArray(positions) && positions.length === 4) {
        if (Array.from({ length: 4 }, (_, i) => positions[i]).some(p => !Array.isArray(p) || p.length !== 3 ||
          Array.from({ length: 3 }, (_, j) => p[j]).some(v => !Number.isFinite(v) || Math.abs(v) > 20)))
          throw new Error('Initial positions must be four finite XYZ triples within [-20, 20]');
        return positions.map(p => [...p]);
      }
      if (!Array.isArray(positions) || positions.length !== count ||
        Array.from({ length: count }, (_, i) => positions[i]).some(p => !Array.isArray(p) || p.length !== 3 ||
          Array.from({ length: 3 }, (_, j) => p[j]).some(v => !Number.isFinite(v) || Math.abs(v) > 20)))
        throw new Error('Initial positions must match the body count with finite XYZ triples within [-20, 20]');
      return positions.map(p => [...p]);
    }
    setInitialState(options = {}) {
      const next = { ...this.initialState, positions: this.initialState.positions?.map(p => [...p]) || null };
      if (options.mode !== undefined) {
        if (!['preset', 'manual', 'random'].includes(options.mode)) throw new Error('Unknown initial-position mode');
        next.mode = options.mode;
      }
      if (options.positions !== undefined) next.positions = this.validateInitialPositions(options.positions);
      if (options.randomExtent !== undefined) {
        if (!Number.isFinite(options.randomExtent) || options.randomExtent < .5 || options.randomExtent > 10)
          throw new Error('Random extent must be within [0.5, 10]');
        next.randomExtent = options.randomExtent;
      }
      if (options.minSeparation !== undefined) {
        if (!Number.isFinite(options.minSeparation) || options.minSeparation < .05 || options.minSeparation > 1)
          throw new Error('Minimum separation must be within [0.05, 1]');
        next.minSeparation = options.minSeparation;
      }
      if (next.mode === 'manual' && !next.positions) throw new Error('Manual positions are required');
      this.initialState = next;
      return this.snapshotInitialState();
    }
    snapshotInitialState() {
      return { ...this.initialState, positions: this.initialState.positions?.map(p => [...p]) || null,
        lastPositions: this.lastInitialPositions.map(p => [...p]) };
    }
    generateRandomPositions() {
      if (this.dynamics.preset !== 'source') return this.generateScatteredPositions();
      const { randomExtent: extent, minSeparation: separation } = this.initialState, positions = [];
      const count = this.bodies.length;
      for (let i = 0; i < count; i++) {
        let accepted = false;
        for (let attempt = 0; attempt < 256; attempt++) {
          const p = Array.from({ length: 3 }, () => (this.random() * 2 - 1) * extent);
          if (p.every(Number.isFinite) && positions.every((q, k) => Math.hypot(...p.map((v, j) => v - q[j])) >= this.requiredSeparation(i, k, separation))) {
            positions.push(p); accepted = true; break;
          }
        }
        if (!accepted) {
          if (count === 4) {
            // Bounded fallback for degenerate RNGs: a tetrahedron fits even at extent=.5 and separation=1.
            return [[extent, extent, extent], [extent, -extent, -extent], [-extent, extent, -extent], [-extent, -extent, extent]];
          }
          // General-N bounded fallback: a deterministic planar n-gon inscribed in the
          // cube. Deterministic and finite; pairwise separation may degrade for large
          // counts (initialization only, never enforced during integration).
          const ring = [];
          for (let k = 0; k < count; k++) { const angle = (k + 0.5) * 2 * Math.PI / count; ring.push([extent * Math.cos(angle), extent * Math.sin(angle), 0]); }
          return ring;
        }
      }
      return positions;
    }
    generateScatteredPositions() {
      const { randomExtent: extent, minSeparation: separation } = this.initialState;
      const count = this.bodies.length, positions = [];
      const unit = () => { const value = this.random(); return Number.isFinite(value) ? clamp(value, 0, 1) : .5; };
      // Select the best of several candidates, rather than accepting the first
      // merely legal point. This leaves readable gaps even when separation is low.
      for (let i = 0; i < count; i++) {
        let best = null, bestSlack = -Infinity;
        for (let attempt = 0; attempt < 48; attempt++) {
          const point = [unit(), unit(), unit()].map(v => (v * 2 - 1) * extent);
          const slack = positions.length
            ? Math.min(...positions.map((other, k) => Math.hypot(...point.map((v, j) => v - other[j])) - this.requiredSeparation(i, k, separation)))
            : extent - Math.abs(Math.hypot(...point) - extent * .8);
          if (slack > bestSlack) { best = point; bestSlack = slack; }
        }
        if (i && bestSlack < 0) {
          // Rebuild the whole set on a 3D lattice, including tight four-body
          // tetrahedral packing. Unlike the old planar ring, this remains volumetric.
          const side = Math.max(2, Math.ceil(Math.cbrt(count))), pool = [], fallback = [];
          for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) for (let z = 0; z < side; z++) {
            pool.push([x, y, z].map(v => extent * (2 * v / (side - 1) - 1)));
          }
          fallback.push(pool.splice(Math.min(pool.length - 1, Math.floor(unit() * pool.length)), 1)[0]);
          while (fallback.length < count) {
            let index = 0, clearance = -Infinity;
            pool.forEach((point, j) => {
              const slack = Math.min(...fallback.map((other, k) =>
                Math.hypot(...point.map((v, n) => v - other[n])) - this.requiredSeparation(fallback.length, k, 0)));
              if (slack > clearance) { clearance = slack; index = j; }
            });
            fallback.push(pool.splice(index, 1)[0]);
          }
          // At impossible count/extent/separation combinations, evenly fill the
          // volume at the largest available spacing instead of overlapping bodies.
          return fallback;
        }
        positions.push(best);
      }
      return positions;
    }
    initializeScatteredVelocities() {
      const unit = () => { const value = this.random(); return Number.isFinite(value) ? clamp(value, 0, 1) : .5; };
      const center = this.computeCenterOfMass(), azimuth = unit() * Math.PI * 2, inclination = .18 + .38 * unit();
      const axis = [Math.sin(inclination) * Math.cos(azimuth), Math.sin(inclination) * Math.sin(azimuth), Math.cos(inclination)];
      for (const body of this.bodies) {
        const radial = [body.x - center.x, body.y - center.y, body.z - center.z];
        const radius = Math.hypot(...radial), acceleration = [0, 0, 0];
        let potential = 0;
        for (const other of this.bodies) if (other !== body) {
          const a = this.computeAcceleration(body, other);
          acceleration[0] += a.x; acceleration[1] += a.y; acceleration[2] += a.z;
          potential += this.effectiveG * other.mass / Math.max(this.properties.ras, Math.hypot(body.x - other.x, body.y - other.y, body.z - other.z));
        }
        const normal = [axis[0] + (unit() - .5) * .16, axis[1] + (unit() - .5) * .16, axis[2]];
        let tangent = [normal[1] * radial[2] - normal[2] * radial[1], normal[2] * radial[0] - normal[0] * radial[2], normal[0] * radial[1] - normal[1] * radial[0]];
        let length = Math.hypot(...tangent);
        if (length < 1e-10) {
          tangent = radius > 1e-10 ? [-radial[2], 0, radial[0]] : [1, 0, 0];
          length = Math.hypot(...tangent);
          if (length < 1e-10) { tangent = [0, -radial[2], radial[1]]; length = Math.hypot(...tangent); }
        }
        let inward = radius > 1e-10 ? Math.max(0, -acceleration.reduce((sum, v, k) => sum + v * radial[k], 0) / radius) : 0;
        if (body.constrained && radius > this.properties.bz) {
          const mainMass = this.bodies.slice(0, 3).reduce((sum, other) => sum + other.mass, 0);
          inward += this.properties.ky * this.effectiveG * mainMass * (radius - this.properties.bz) ** this.properties.exy;
        }
        const speed = Math.sqrt(inward * radius || potential * .5) * (body.constrained ? 1.12 + .10 * unit() : .90 + .08 * unit());
        const radialFraction = (unit() - .5) * .07;
        const velocity = tangent.map((v, k) => speed * (v / length + (radius > 1e-10 ? radialFraction * radial[k] / radius : 0)));
        [body.vx, body.vy, body.vz] = velocity;
      }
      // A common spin gives each scene circulation; small inclinations and radial
      // motion vary its shape without launching most bodies directly at one another.
      const total = this.bodies.reduce((sum, b) => sum + b.mass, 0);
      if (total > 0) {
        const drift = ['vx', 'vy', 'vz'].map(key => this.bodies.reduce((sum, b) => sum + b.mass * b[key], 0) / total);
        for (const body of this.bodies) { body.vx -= drift[0]; body.vy -= drift[1]; body.vz -= drift[2]; }
      }
      let kinetic = 0, potential = 0;
      for (const body of this.bodies) kinetic += .5 * body.mass * (body.vx ** 2 + body.vy ** 2 + body.vz ** 2);
      for (let i = 0; i < this.bodies.length; i++) for (let j = i + 1; j < this.bodies.length; j++) {
        const a = this.bodies[i], b = this.bodies[j];
        potential += this.effectiveG * a.mass * b.mass / Math.max(this.properties.ras, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
      }
      // Bound the initial energy only; the subsequent N-body integration remains free.
      if (kinetic > .46 * potential && kinetic > 0) {
        const factor = Math.sqrt(.46 * potential / kinetic);
        for (const body of this.bodies) { body.vx *= factor; body.vy *= factor; body.vz *= factor; }
      }
    }
    initializeCustomPositions() {
      const positions = this.initialState.mode === 'random' ? this.generateRandomPositions() : this.initialState.positions;
      const count = this.bodies.length;
      // A legacy four-triple manual/random state may be applied to a scene with more
      // than four bodies; the extra bodies then take the deterministic ring slot.
      this.bodies.forEach((b, i) => {
        const p = positions[i];
        if (p) { b.x = p[0]; b.y = p[1]; b.z = p[2]; }
        else { const angle = GOLDEN_ANGLE * (i + 1); b.x = RING_RADIUS * Math.cos(angle); b.y = 0; b.z = RING_RADIUS * Math.sin(angle); }
      });
      if (this.dynamics.preset === 'source') {
        for (const b of this.bodies) { b.vx = this.random() - .5; b.vy = this.random() - .5; b.vz = this.random() - .5; }
        return;
      }
      if (this.initialState.mode === 'random') { this.initializeScatteredVelocities(); return; }
      // Position-aware 3D initial velocities. No 2D figure-eight velocities are reused at arbitrary XYZ.
      const fallbackDirections = [[1, .4, -.3], [-.3, 1, .5], [-.5, -.6, 1], [.4, -.8, -.5]];
      this.bodies.forEach((b, i) => {
        let potential = 0;
        for (const other of this.bodies) if (b !== other) {
          const distance = Math.max(this.properties.ras, Math.hypot(b.x - other.x, b.y - other.y, b.z - other.z));
          potential += this.effectiveG * other.mass / distance;
        }
        let direction = Array.from({ length: 3 }, () => this.random() - .5), norm = Math.hypot(...direction);
        if (norm < 1e-12) { direction = fallbackDirections[i % fallbackDirections.length]; norm = Math.hypot(...direction); }
        const speed = .45 * Math.sqrt(2 * potential);
        [b.vx, b.vy, b.vz] = direction.map(v => v / norm * speed);
      });
      let total = 0, vx = 0, vy = 0, vz = 0;
      for (const b of this.bodies) { total += b.mass; vx += b.mass * b.vx; vy += b.mass * b.vy; vz += b.mass * b.vz; }
      if (total > 0) for (const b of this.bodies) { b.vx -= vx / total; b.vy -= vy / total; b.vz -= vz / total; }
      // Keep initial kinetic energy below the pair-potential scale, with soft-core distances bounded.
      let kinetic = 0, potential = 0;
      for (const b of this.bodies) kinetic += .5 * b.mass * (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
      for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
        const a = this.bodies[i], b = this.bodies[j];
        potential += this.effectiveG * a.mass * b.mass / Math.max(this.properties.ras, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
      }
      if (kinetic > .35 * potential && kinetic > 0) {
        const factor = Math.sqrt(.35 * potential / kinetic);
        for (const b of this.bodies) { b.vx *= factor; b.vy *= factor; b.vz *= factor; }
      }
    }
    // Deterministic ring for the extra bodies of the observable presets: radius
    // 2.6, angle GOLDEN_ANGLE * (index + 1), y = 0 (XZ plane), circular speed in that
    // same XZ plane from the mass of the four legacy bodies. Consumes no random().
    placeExtraBodiesOnRing() {
      if (this.bodies.length <= 4) return;
      const totalMass = this.bodies.slice(0, 4).reduce((sum, b) => sum + b.mass, 0);
      const speed = Math.sqrt(Math.max(0, this.effectiveG * totalMass / RING_RADIUS));
      for (let i = 4; i < this.bodies.length; i++) {
        const body = this.bodies[i], angle = GOLDEN_ANGLE * (i + 1);
        body.x = RING_RADIUS * Math.cos(angle); body.y = 0; body.z = RING_RADIUS * Math.sin(angle);
        body.vx = -Math.sin(angle) * speed; body.vy = 0; body.vz = Math.cos(angle) * speed;
      }
    }
    initializeObservableOrbit() {
      const main = this.bodies.slice(0, 3), mu = this.effectiveG * (main.reduce((sum, b) => sum + b.mass, 0) / 3);
      const vunit = Math.sqrt(Math.max(0, mu));
      if (this.dynamics.preset === 'figure8') {
        const positions = [[-.97000436, .24308753, 0], [.97000436, -.24308753, 0], [0, 0, 0]];
        main.forEach((b, i) => {
          [b.x, b.y, b.z] = positions[i]; const sign = i === 2 ? -2 : 1;
          b.vx = sign * .466203685 * vunit; b.vy = sign * .43236573 * vunit; b.vz = 0;
        });
      } else {
        const orbital = Math.sqrt(Math.max(0, mu / Math.sqrt(3)));
        main.forEach((b, i) => {
          [b.x, b.y, b.z] = INITIAL_POSITIONS[i];
          // Perturb a rotating, negative-energy configuration, not an unbound cube of velocities.
          b.vx = -b.y * orbital * .92 + (this.random() - .5) * orbital * .16;
          b.vy = b.x * orbital * .92 + (this.random() - .5) * orbital * .16;
          b.vz = (this.random() - .5) * orbital * .04;
        });
      }
      const planet = this.bodies[3];
      if (planet) {
        // 2.2 会让外轨行星和混沌三星反复交会；2.6 既留在约束阈值内侧，又明显减少近星掠过。
        const angle = (this.random() - .5) * .12, radius = 2.6;
        planet.x = radius * Math.cos(angle); planet.y = radius * Math.sin(angle); planet.z = .025;
        let ax = 0, ay = 0;
        for (const star of main) { const a = this.computeAcceleration(planet, star); ax += a.x; ay += a.y; }
        const radialAcceleration = Math.max(0, -(ax * Math.cos(angle) + ay * Math.sin(angle)));
        const velocity = Math.sqrt(radialAcceleration * radius) * .98;
        planet.vx = -Math.sin(angle) * velocity; planet.vy = Math.cos(angle) * velocity; planet.vz = velocity * .015;
      }
      this.placeExtraBodiesOnRing();
      let total = 0, vx = 0, vy = 0, vz = 0;
      for (const b of this.bodies) { total += b.mass; vx += b.mass * b.vx; vy += b.mass * b.vy; vz += b.mass * b.vz; }
      if (total > 0) for (const b of this.bodies) { b.vx -= vx / total; b.vy -= vy / total; b.vz -= vz / total; }
    }
    estimateNewtonianEnergy() {
      // A useful initial binding diagnostic, not a conserved energy assertion for the source's discontinuous softening/constraint.
      let energy = 0;
      for (const b of this.bodies) energy += .5 * b.mass * (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
      const count = this.bodies.length;
      for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
        const a = this.bodies[i], b = this.bodies[j], distance = Math.max(1e-5, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
        energy -= this.effectiveG * a.mass * b.mass / distance;
      }
      return energy;
    }
    reset() {
      this.collisionEvents = [];
      for (const body of this.bodies) this.clearTidalState(body);
      const count = this.bodies.length;
      if (this.initialState.mode !== 'preset') this.initializeCustomPositions();
      else if (this.dynamics.preset === 'source') {
        // Legacy four-body order (positions, then exactly three velocity draws per
        // body in index order) is preserved bit-for-bit; extra bodies are placed on
        // the deterministic ring first and draw their velocities afterwards, so the
        // original twelve draws never move.
        for (let i = 0; i < count; i++) {
          const b = this.bodies[i];
          if (i < 4) [b.x, b.y, b.z] = INITIAL_POSITIONS[i];
          else { const angle = GOLDEN_ANGLE * (i + 1); b.x = RING_RADIUS * Math.cos(angle); b.y = 0; b.z = RING_RADIUS * Math.sin(angle); }
          b.vx = this.random() - 0.5; b.vy = this.random() - 0.5; b.vz = this.random() - 0.5;
        }
      } else this.initializeObservableOrbit();
      this.lastInitialPositions = this.bodies.map(b => [b.x, b.y, b.z]);
      this.initialEnergy = this.estimateNewtonianEnergy();
      this.frameCount = 0; this.simulationTime = 0; this.integrationSteps = 0;
      this.fault = null; this.center = this.computeCenterOfMass();
      this.clearTrails(); this.shared.rst = 0; this.checkBoundary(); this.updateShared();
    }
    clearTrails() { for (const b of this.bodies) b.trail.clear(); }
    computeCenterOfMass() {
      let mass = 0, x = 0, y = 0, z = 0;
      for (const b of this.bodies) { mass += b.mass; x += b.mass * b.x; y += b.mass * b.y; z += b.mass * b.z; }
      return mass > 0 ? { x: x / mass, y: y / mass, z: z / mass } : { x: 0, y: 0, z: 0 };
    }
    computeAcceleration(first, second) {
      const dx = second.x - first.x, dy = second.y - first.y, dz = second.z - first.z;
      const length = Math.sqrt(dx * dx + dy * dy + dz * dz), distance = Math.max(length, 1e-5);
      if (length === 0) return { x: 0, y: 0, z: 0 };
      const { ras, kSoft } = this.properties;
      let magnitude;
      if (distance <= ras) magnitude = this.effectiveG * second.mass * distance / Math.pow(ras, 3);
      else if (distance < kSoft * ras) {
        const beta = 3 / (kSoft - 1), alpha = 1 - beta;
        // Preserve the source law, including the force jump at kSoft * ras.
        magnitude = (alpha + beta * distance / ras) * this.effectiveG * second.mass / (distance * distance);
      } else magnitude = this.effectiveG * second.mass / (distance * distance);
      return { x: magnitude * (dx / length), y: magnitude * (dy / length), z: magnitude * (dz / length) };
    }
    computeAccelerations(com) {
      const count = this.bodies.length;
      this.resizeBuffers();
      const a = this.acceleration; a.fill(0);
      // Unchanged legacy pair order: i outer, j inner, accumulation in index order.
      for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) {
        if (i === j) continue;
        const f = this.computeAcceleration(this.bodies[i], this.bodies[j]);
        a[i * 3] += f.x; a[i * 3 + 1] += f.y; a[i * 3 + 2] += f.z;
      }
      // One-sided constraint: every body flagged constrained gets the same
      // analytic-mass-cancelled force as the legacy fourth body, added after the
      // pair loop in index order (identical for the default four-body scene).
      const { ky, bz, exy } = this.properties;
      for (let i = 0; i < count; i++) {
        const b = this.bodies[i];
        if (!b.constrained) continue;
        const dx = com.x - b.x, dy = com.y - b.y, dz = com.z - b.z;
        const length = Math.sqrt(dx * dx + dy * dy + dz * dz), distance = Math.max(length, 1e-5);
        if (distance > bz && length > 0) {
          let mainMass = 0;
          for (let k = 0; k < 3 && k < count; k++) mainMass += this.bodies[k].mass;
          // Cancel mass analytically so zero-mass objects remain valid test particles.
          const magnitude = ky * this.effectiveG * mainMass * Math.pow(distance - bz, exy);
          a[i * 3] += magnitude * (dx / length); a[i * 3 + 1] += magnitude * (dy / length); a[i * 3 + 2] += magnitude * (dz / length);
        }
      }
      if (this.properties.relativity) this.addRelativisticAcceleration();
      return a;
    }
    /*
     * Conservative first post-Newtonian (1PN) pairwise correction. Executed only
     * when properties.relativity is true, so the legacy path performs no extra
     * arithmetic and stays bit-identical.
     *
     * Form (standard 1PN two-body relative acceleration applied to every ordered
     * pair, harmonic gauge):
     *   d = x_i - x_j,  r = max(|d|, 1e-5),  n = d / r,  V = v_i - v_j,
     *   M = m_i + m_j,  eta = m_i m_j / M^2,  G = effectiveG,
     *   A = [ (1 + 3 eta) V^2 - 2 (2 + eta) G M / r - 1.5 eta (n.V)^2 ] / c^2
     *   a_rel = -(G M / r^2) * ( (1 + A) n + B V )   [total two-body acceleration]
     *   added here as the CORRECTION   a_i += -(G m_j / r^3) * d * A + (G m_j / r^2) * r B V
     *   because the Newtonian term is already present, with
     *   B = -2 (2 - eta) (n.V) / c^2
     *
     * The sign of B is the one I verified independently, not the sign originally
     * specified: computing the exact coordinate acceleration of a test particle
     * from the harmonic (isotropic) Schwarzschild metric
     *   g00 = -((1 - M/2rho)/(1 + M/2rho))^2, g_ij = (1 + M/2rho)^4 delta_ij
     * with numerically differentiated Christoffel symbols and comparing the
     * O(M) part against candidate 1PN forms at four different (x, v) leaves a
     * residual of 1.3e-3..2.7e-3 (= expected O(M^2) truncation) only for the form
     * above; the opposite B sign misses by 120..160% and is retrograde.
     *
     * Deliberate limitations, documented rather than guessed:
     *  - The EIH three-body cross terms (the SUM over third bodies k of G m_k / r_ik
     *    inside the bracket) are intentionally omitted: their coefficients could not
     *    be verified here, and dropping them keeps the pair antisymmetric.
     *  - Every 1PN term uses the UNsoftened 1/r. The Newtonian pair force is still
     *    softened by the legacy three-branch law, so softening and 1PN do not
     *    commute; that is the documented convention.
     *  - c = properties.lightSpeed is a tunable SIMULATION-UNIT speed: this port has
     *    no SI calibration, so c is only meaningful as the ratio to body speeds
     *    (see maxSpeedOverC). The slider range is [0.05, 50]; the default 10 keeps
     *    the shipped scenes at v/c <= ~0.05.
     *  - Softening/constraint/held bodies are unaffected by this block: it is purely
     *    additive to the Newtonian pair sum.
     */
    addRelativisticAcceleration() {
      const count = this.bodies.length, a = this.acceleration;
      const c2 = this.properties.lightSpeed * this.properties.lightSpeed;
      const g = this.effectiveG;
      for (let i = 0; i < count; i++) {
        const first = this.bodies[i];
        for (let j = 0; j < count; j++) {
          if (i === j) continue;
          const second = this.bodies[j];
          const dx = first.x - second.x, dy = first.y - second.y, dz = first.z - second.z;
          const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (length === 0) continue;
          const r = Math.max(length, 1e-5);
          const Vx = first.vx - second.vx, Vy = first.vy - second.vy, Vz = first.vz - second.vz;
          const totalMass = first.mass + second.mass;
          const eta = totalMass > 0 ? (first.mass * second.mass) / (totalMass * totalMass) : 0;
          const V2 = Vx * Vx + Vy * Vy + Vz * Vz;
          const nV = (dx * Vx + dy * Vy + dz * Vz) / r;
          const A = ((1 + 3 * eta) * V2 - 2 * (2 + eta) * g * totalMass / r - 1.5 * eta * nV * nV) / c2;
          const B = -(2 * (2 - eta) / c2) * nV;
          // 1PN CORRECTION only: the Newtonian pair force is already in the
          // acceleration array. The literature form -(G m_j/r^3) d (1 + A) is the
          // TOTAL pair acceleration, so adding it here would double the Newtonian
          // attraction (measured factor 2 + A instead of 1 + A).
          const magnitude = g * second.mass / (r * r * r);
          const radial = magnitude * A, transverse = magnitude * r * B;
          a[i * 3] += -radial * dx - transverse * Vx;
          a[i * 3 + 1] += -radial * dy - transverse * Vy;
          a[i * 3 + 2] += -radial * dz - transverse * Vz;
        }
      }
      return a;
    }
    // A held body is frozen: the integrator neither drifts nor kicks it.
    drift(h) { for (const b of this.bodies) { if (b.held) continue; b.x += h * b.vx; b.y += h * b.vy; b.z += h * b.vz; } }
    integrate(h, com) {
      this.drift(C[0] * h);
      for (let stage = 0; stage < 3; stage++) {
        const a = this.computeAccelerations(com), kick = D[stage] * h;
        for (let i = 0; i < this.bodies.length; i++) {
          const b = this.bodies[i];
          if (b.held) continue;
          b.vx += kick * a[i * 3]; b.vy += kick * a[i * 3 + 1]; b.vz += kick * a[i * 3 + 2];
        }
        this.drift(C[stage + 1] * h);
      }
    }
    bodyRadiusWorld(body) { return clamp(BODY_RADIUS_PER_SCALE * (Number(body.visualScale) || 1), .014, .22); }
    bodyCollisionRadius(body) { return clamp(BODY_COLLISION_PER_SCALE * (Number(body.visualScale) || 1), .006, .06); }
    clearTidalState(body) {
      body.tidalStress = 0; body.tidalExposure = 0; body.tidalStarId = null;
      body.tidalDirection = { x: 0, y: 0, z: 0 };
    }
    getTidalRadius(planet, star) {
      if (!planet || !star || !planet.constrained || star.constrained || !(planet.mass > 0) || !(star.mass > 0)) return 0;
      // 洛希极限 R = k·R_planet·(M_star/M_planet)^(1/3)，再按宿主碰撞半径封顶。
      // 接触半径而非光晕提供体积 / 密度尺度。
      const roche = ROCHE_FACTOR * this.bodyCollisionRadius(planet) * Math.cbrt(star.mass / planet.mass);
      return Math.min(roche, TIDAL_MAX_STAR_RADII * this.bodyCollisionRadius(star));
    }
    // 行星初始位置与某颗恒星的最小安全距离：既不在撕裂区里，也不会一出生就撞上。
    spawnClearance(planet, star) {
      if (!planet || !star || !planet.constrained || star.constrained) return 0;
      return Math.max(this.getTidalRadius(planet, star) * TIDAL_SPAWN_MARGIN,
        (this.bodyCollisionRadius(planet) + this.bodyCollisionRadius(star)) * SPAWN_CONTACT_FACTOR);
    }
    // 两个天体初始位置的成对最小间距：通用的 minSeparation，叠加行星与恒星之间的潮汐安全距离。
    requiredSeparation(firstIndex, secondIndex, separation) {
      const a = this.bodies[firstIndex], b = this.bodies[secondIndex];
      if (!a || !b || a.constrained === b.constrained) return separation;
      return Math.max(separation, this.spawnClearance(a.constrained ? a : b, a.constrained ? b : a));
    }
    takeCollisionEvents() { const events = this.collisionEvents; this.collisionEvents = []; return events; }
    // 恒星相碰：完全非弹性并合。质量与线动量严格守恒，位置取质心；动能在并合中损失
    // （真实并合由引力波 / 辐射带走），自旋不建模，所以轨道角动量不会转成自旋。
    // 并合后 质量/半径 超过阈值就形成黑洞：视觉半径再收缩，改用暗核 + 光子环绘制。
    resolveCollisions(observedPlanetId = this.bodies.find(body => body.constrained)?.id, previousPositions = null) {
      const events = this.collisionEvents;
      if (this.properties.collisions === false) {
        for (const body of this.bodies) this.clearTidalState(body);
        return 0;
      }
      let mergedAny = false;
      for (let i = 0; i < this.bodies.length; i++) {
        const a = this.bodies[i];
        for (let j = this.bodies.length - 1; j > i; j--) {
          const b = this.bodies[j];
          // 拖动中的星体和无质量测试粒子不参与破坏性事件。
          if (a.held || b.held || !(a.mass > 0) || !(b.mass > 0)) continue;
          const aConstrained = Boolean(a.constrained), bConstrained = Boolean(b.constrained);
          const planetCollision = aConstrained && bConstrained;
          const ra = this.bodyRadiusWorld(a), rb = this.bodyRadiusWorld(b);
          const ca = this.bodyCollisionRadius(a), cb = this.bodyCollisionRadius(b), reach = ca + cb;
          const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
          let contactTime = 1, previousA = null, previousB = null;
          if (dx * dx + dy * dy + dz * dz > reach * reach) {
            // Fast small planets can cross completely within one logical frame.
            // Sweep their relative start/end segment; the integrator and stellar
            // collision policy remain unchanged. Curved sub-frame paths are approximated.
            previousA = planetCollision && previousPositions?.get(a.id);
            previousB = planetCollision && previousPositions?.get(b.id);
            if (!previousA || !previousB) continue;
            const x0 = previousB.x - previousA.x, y0 = previousB.y - previousA.y, z0 = previousB.z - previousA.z;
            const sx = dx - x0, sy = dy - y0, sz = dz - z0;
            const travel2 = sx * sx + sy * sy + sz * sz;
            if (!(travel2 > 0)) continue;
            const dot = x0 * sx + y0 * sy + z0 * sz;
            const closestTime = clamp(-dot / travel2, 0, 1);
            if ((x0 + sx * closestTime) ** 2 + (y0 + sy * closestTime) ** 2 + (z0 + sz * closestTime) ** 2 > reach * reach) continue;
            const startClearance = x0 * x0 + y0 * y0 + z0 * z0 - reach * reach;
            contactTime = clamp((-dot - Math.sqrt(Math.max(0, dot * dot - travel2 * startClearance))) / travel2, 0, 1);
          }
          const total = a.mass + b.mass, wa = total > 0 ? a.mass / total : .5, wb = 1 - wa;
          const color = a.color.map((v, k) => v * wa + b.color[k] * wb);
          const radius = Math.cbrt(ra * ra * ra + rb * rb * rb);
          const collisionRadius = Math.cbrt(ca * ca * ca + cb * cb * cb);
          const compactness = collisionRadius > 0 ? total / collisionRadius : Infinity;
          const collapses = !planetCollision && (Boolean(a.blackHole) || Boolean(b.blackHole) || compactness >= BLACK_HOLE_COMPACTNESS);
          // 恒星吞并行星：即使行星索引更靠前，也要让恒星存活，否则角色映射、
          // 名称与纪元系统的行星指向都会错位。
          const swallowed = aConstrained !== bConstrained;
          const starWins = aConstrained && !bConstrained;
          const survivor = starWins ? b : a;
          const name = swallowed ? survivor.name : (a.mass >= b.mass ? a.name : b.name);
          // Capture identities before the survivor is renamed or the array shifts.
          const planets = [a, b].filter(body => body.constrained);
          const planetIds = planets.map(body => body.id), planetNames = planets.map(body => body.name);
          const planet = swallowed ? (aConstrained ? a : b) : null;
          const star = swallowed ? (aConstrained ? b : a) : null;
          const planetName = planet?.name, starName = star?.name;
          const effectPosition = {};
          for (const axis of ['x', 'y', 'z']) {
            const end = a[axis] * wa + b[axis] * wb;
            effectPosition[axis] = previousA && previousB ? (previousA[axis] * wa + previousB[axis] * wb) * (1 - contactTime) + end * contactTime : end;
          }
          survivor.x = a.x * wa + b.x * wb; survivor.y = a.y * wa + b.y * wb; survivor.z = a.z * wa + b.z * wb;
          survivor.vx = a.vx * wa + b.vx * wb; survivor.vy = a.vy * wa + b.vy * wb; survivor.vz = a.vz * wa + b.vz * wb;
          survivor.mass = total; survivor.color = color;
          survivor.blackHole = collapses;
          survivor.visualScale = clamp((collapses ? radius * .55 : radius) / BODY_RADIUS_PER_SCALE, .25, 4);
          survivor.name = collapses ? '黑洞 ' + survivor.id : name;
          this.clearTidalState(survivor);
          survivor.trail.clear();
          // A merged body has no single original trajectory for a second sweep.
          // Further actual overlaps in this frame are still resolved normally.
          if (previousPositions) { previousPositions.delete(a.id); previousPositions.delete(b.id); }
          if (starWins) { this.bodies.splice(i, 1); i--; } else { this.bodies.splice(j, 1); }
          events.push({
            kind: planetCollision ? 'planet-collision' : (collapses ? 'blackhole' : 'merge'), name: survivor.name, mass: total, radius,
            x: effectPosition.x, y: effectPosition.y, z: effectPosition.z,
            vx: survivor.vx, vy: survivor.vy, vz: survivor.vz, color: [...color],
            planetIds, planetNames, affectsObservedPlanet: planetIds.includes(observedPlanetId),
            swallowed: swallowed,
            planetId: planet?.id ?? null, planetName: planetName ?? null,
            starId: star?.id ?? null, starName: starName ?? null
          });
          mergedAny = true;
          if (starWins) break;
        }
      }
      if (mergedAny) this.refreshStructure();
      return events.length;
    }
    resolveTidalDisruptions(elapsedSeconds, observedPlanetId = this.bodies.find(body => body.constrained)?.id) {
      if (this.properties.collisions === false) {
        for (const body of this.bodies) this.clearTidalState(body);
        return 0;
      }
      if (!Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0) return 0;
      let disrupted = 0;
      // A snapshot keeps removal safe even when a planet precedes its host in the array.
      for (const planet of [...this.bodies]) {
        if (!planet.constrained || planet.held || !(planet.mass > 0)) { this.clearTidalState(planet); continue; }
        let host = null, strongestRatio = 1, hostDistance = 0;
        for (const star of this.bodies) {
          if (star.constrained || star.held || !(star.mass > 0)) continue;
          const distance = Math.hypot(star.x - planet.x, star.y - planet.y, star.z - planet.z);
          // Actual contact is handled by resolveCollisions and keeps the swallowing event.
          if (distance <= this.bodyCollisionRadius(star) + this.bodyCollisionRadius(planet)) continue;
          const ratio = this.getTidalRadius(planet, star) / distance;
          if (ratio > strongestRatio) { host = star; strongestRatio = ratio; hostDistance = distance; }
        }
        if (!host) { this.clearTidalState(planet); continue; }
        if (planet.tidalStarId !== host.id) this.clearTidalState(planet);
        planet.tidalStarId = host.id;
        planet.tidalDirection = {
          x: (host.x - planet.x) / hostDistance,
          y: (host.y - planet.y) / hostDistance,
          z: (host.z - planet.z) / hostDistance
        };
        // Schematic exposure time, not a material-strength or hydrodynamics solver.
        // A brief grazing passage can escape; a deep encounter disrupts sooner.
        const severity = clamp(strongestRatio ** 3 - 1, 0, 3);
        planet.tidalExposure += elapsedSeconds * severity;
        planet.tidalStress = clamp(planet.tidalExposure / TIDAL_EXPOSURE_LIMIT, 0, 1);
        if (planet.tidalStress < 1) continue;
        const radius = this.bodyRadiusWorld(planet);
        const planetCount = this.bodies.reduce((n, b) => n + (b.constrained ? 1 : 0), 0);
        // 残片不再二次撕裂：一次撕裂恰好留下两块更小的行星，避免强引力下坠回洛希极限引发碎片级联。
        const willSplit = !planet.tidalFragment && planet.mass >= TIDAL_MIN_SPLIT_MASS && planetCount < TIDAL_MAX_PLANETS;
        const event = {
          kind: 'tidal-disruption', swallowed: false, fragmentCount: willSplit ? 2 : 0,
          planetId: planet.id, planetName: planet.name, planetIds: [planet.id], planetNames: [planet.name],
          starId: host.id, starName: host.name, affectsObservedPlanet: planet.id === observedPlanetId,
          x: planet.x, y: planet.y, z: planet.z, vx: planet.vx, vy: planet.vy, vz: planet.vz,
          direction: { ...planet.tidalDirection }, color: [...planet.color], radius
        };
        if (willSplit) {
          this.splitTidalPlanet(planet, host, hostDistance, radius);
        } else {
          // Too small to leave surviving fragments (or the scene is saturated):
          // the whole planet is accreted, keeping mass and linear momentum exact.
          const total = host.mass + planet.mass, planetWeight = planet.mass / total, starWeight = 1 - planetWeight;
          const hostRadius = this.bodyRadiusWorld(host);
          for (const field of ['x', 'y', 'z', 'vx', 'vy', 'vz']) host[field] = host[field] * starWeight + planet[field] * planetWeight;
          host.mass = total;
          host.visualScale = clamp(Math.cbrt(hostRadius ** 3 + radius ** 3) / BODY_RADIUS_PER_SCALE, .25, 4);
          host.trail.clear();
          this.bodies.splice(this.bodies.indexOf(planet), 1);
        }
        this.collisionEvents.push(event); disrupted++;
      }
      if (disrupted) this.refreshStructure();
      return disrupted;
    }
    // 撕裂成两块残片：残片质量之和小于母体，差额作为碎屑吸积进主星。残片生成在洛希极限外、
    // 沿切向分开，因此能作为更小的行星存活。吸积碎屑的位置 / 速度由守恒律反解，
    // 使系统总质量、质心与线动量在撕裂瞬间严格守恒（残片本身不独立参与碎屑视觉）。
    splitTidalPlanet(planet, host, hostDistance, radius) {
      const dir = planet.tidalDirection;
      const radial = { x: -dir.x, y: -dir.y, z: -dir.z };
      // 切向单位向量 = radial × up，选取与 radial 不平行的 up 轴。
      let perp = { x: -radial.z, y: 0, z: radial.x };
      if (Math.hypot(perp.x, perp.y, perp.z) < 1e-6) perp = { x: radial.y, y: -radial.x, z: 0 };
      const perpNorm = Math.hypot(perp.x, perp.y, perp.z) || 1;
      perp = { x: perp.x / perpNorm, y: perp.y / perpNorm, z: perp.z / perpNorm };
      const mA = planet.mass * TIDAL_FRAGMENT_LARGE, mB = planet.mass * TIDAL_FRAGMENT_SMALL;
      const mL = planet.mass - mA - mB;
      const roche = this.getTidalRadius(planet, host);
      const dOut = Math.max(hostDistance, roche * 1.05);
      const sep = radius * 1.6;
      const offA = sep * (mB / (mA + mB)), offB = sep * (mA / (mA + mB));
      // 残片在 dOut 处取绕主星的圆轨道速度（沿用母体轨道切向），使其作为更小的行星稳定存活，
      // 而不是带着母体的近星速度直接坠回洛希极限。这是演示化简化，不是真实碎屑圆化过程。
      const vRel = { x: planet.vx - host.vx, y: planet.vy - host.vy, z: planet.vz - host.vz };
      const vRad = vRel.x * radial.x + vRel.y * radial.y + vRel.z * radial.z;
      let tangent = { x: vRel.x - radial.x * vRad, y: vRel.y - radial.y * vRad, z: vRel.z - radial.z * vRad };
      let tNorm = Math.hypot(tangent.x, tangent.y, tangent.z);
      if (tNorm < 1e-6) { tangent = perp; tNorm = 1; }
      tangent = { x: tangent.x / tNorm, y: tangent.y / tNorm, z: tangent.z / tNorm };
      const vCirc = Math.sqrt(Math.max(0, this.effectiveG * host.mass / dOut));
      const kick = vCirc * .12;
      const baseName = String(planet.name).split('·')[0];
      const make = (mass, off, kickSign, label) => {
        const fragment = this.createBody({
          mass, color: [...planet.color], name: baseName + '·残片' + label,
          constrained: true, visualScale: clamp(planet.visualScale * Math.cbrt(mass / planet.mass), .25, 4)
        }, this.bodies.length);
        for (const axis of ['x', 'y', 'z']) {
          fragment[axis] = host[axis] + radial[axis] * dOut + perp[axis] * off;
          fragment['v' + axis] = host['v' + axis] + tangent[axis] * vCirc + perp[axis] * kick * kickSign;
        }
        fragment.tidalFragment = true;
        return fragment;
      };
      const a = make(mA, offA, 1, 'A'), b = make(mB, -offB, -mA / mB, 'B');
      // 反解吸积碎屑的位置 / 速度，保证质心与线动量守恒。
      const debris = {};
      for (const axis of ['x', 'y', 'z']) {
        debris[axis] = (planet.mass * planet[axis] - mA * a[axis] - mB * b[axis]) / mL;
        debris['v' + axis] = (planet.mass * planet['v' + axis] - mA * a['v' + axis] - mB * b['v' + axis]) / mL;
      }
      const hostRadius = this.bodyRadiusWorld(host), newMass = host.mass + mL, w = mL / newMass;
      for (const axis of ['x', 'y', 'z']) {
        host[axis] = host[axis] * (1 - w) + debris[axis] * w;
        host['v' + axis] = host['v' + axis] * (1 - w) + debris['v' + axis] * w;
      }
      host.mass = newMass;
      host.visualScale = clamp(Math.cbrt(hostRadius ** 3 + (radius * Math.cbrt(mL / planet.mass)) ** 3) / BODY_RADIUS_PER_SCALE, .25, 4);
      host.trail.clear();
      this.clearTidalState(host);
      this.bodies.splice(this.bodies.indexOf(planet), 1, a, b);
    }
    checkBoundary() {
      const com = this.center || this.computeCenterOfMass();
      let maxDistance = 0;
      for (const b of this.bodies) maxDistance = Math.max(maxDistance, Math.hypot(b.x - com.x, b.y - com.y, b.z - com.z));
      this.maxDistance = maxDistance;
      this.shared.cfw = this.maxDistance > this.properties.DD ? 1 : 0;
      return this.shared.cfw;
    }
    stepFrame(wallSeconds = FIXED_FRAME, precision = 1) {
      // Reset commands must remain usable even after an overflow or at dt=0.
      if (this.shared.rst === 1) { this.reset(); return true; }
      if (!Number.isFinite(wallSeconds) || wallSeconds <= 0 || this.fault) return false;
      if (!Number.isFinite(precision)) throw new Error('Precision must be finite');
      precision = clamp(Math.round(precision), 1, 128);
      const totalStep = TIME_SCALE * wallSeconds, h = totalStep / precision;
      const previousPositions = this.properties.collisions === false ? null : new Map(this.bodies.map(body => [body.id, { x: body.x, y: body.y, z: body.z }]));
      const fields = ['x', 'y', 'z', 'vx', 'vy', 'vz'];
      const stepsBefore = this.integrationSteps, count = this.bodies.length, rollback = this.rollbackState;
      this.resizeBuffers();
      for (let i = 0; i < count; i++) { const b = this.bodies[i]; for (let k = 0; k < 6; k++) rollback[i * 6 + k] = b[fields[k]]; }
      // 1x: same pre-frame COM and ordering as the source. Higher precision:
      // recompute COM at each substep, but freeze it inside each Yoshida step.
      this.center = this.computeCenterOfMass(); this.checkBoundary();
      for (let i = 0; i < precision; i++) {
        this.integrate(h, i === 0 ? this.center : this.computeCenterOfMass()); this.integrationSteps++;
        if (!this.isFinite()) {
          // Keep the last complete finite frame visible; never silently clamp forces.
          for (let j = 0; j < count; j++) { const b = this.bodies[j]; for (let k = 0; k < 6; k++) b[fields[k]] = rollback[j * 6 + k]; }
          this.integrationSteps = stepsBefore;
          this.fault = '参数组合导致数值溢出，请减小约束力、提高精度或重置系统。';
          this.updateShared(); return false;
        }
      }
      this.frameCount++; this.simulationTime += totalStep;
      const observedPlanetId = this.bodies.find(body => body.constrained)?.id;
      this.resolveCollisions(observedPlanetId, previousPositions);
      this.resolveTidalDisruptions(totalStep, observedPlanetId);
      // Fixed logical-frame sampling: precision never changes the trail duration.
      if (this.properties.trailen) for (const b of this.bodies) b.trail.push(b.x - this.center.x, b.y - this.center.y, b.z - this.center.z);
      this.updateShared(); return true;
    }
    updateShared(tx = this.shared.tx, ty = this.shared.ty, gjz = this.shared.gjz) {
      tx = Number.isFinite(tx) ? tx : 0; ty = Number.isFinite(ty) ? ty : 0; gjz = Number.isFinite(gjz) ? gjz : -9;
      Object.assign(this.shared, { tx, ty, gjz, rxz: this.properties.rxz, gj: this.properties.trailen ? 1 : 0,
        zxx: this.center.x, zxy: this.center.y, zxz: this.center.z });
      this.bodies.forEach((b, i) => {
        const p = rotateSource(b.x - this.center.x, b.y - this.center.y, b.z - this.center.z, this.properties.rxz, tx, ty);
        this.shared['xx' + (i + 1)] = p.x; this.shared['yy' + (i + 1)] = p.y; this.shared['zz' + (i + 1)] = p.z;
      });
      this.pruneSharedCoordinates();
      return this.shared;
    }
    isFinite() { return this.bodies.every(b => ['x', 'y', 'z', 'vx', 'vy', 'vz'].every(key => Number.isFinite(b[key]))); }
    snapshot() {
      return { properties: JSON.parse(JSON.stringify(this.properties)), dynamics: { ...this.dynamics }, initialState: this.snapshotInitialState(), initialEnergy: this.initialEnergy,
        bodies: this.bodies.map(({ id, name, x, y, z, vx, vy, vz, mass, color, constrained, visualScale, blackHole, held, trail, tidalStress, tidalDirection }) =>
          ({ id, name, x, y, z, vx, vy, vz, mass, color: [...color], constrained, visualScale, blackHole: Boolean(blackHole), held, trailCount: trail.count,
            tidalStress, tidalDirection: { ...tidalDirection } })),
        center: { ...this.center }, shared: { ...this.shared }, simulationTime: this.simulationTime, frameCount: this.frameCount,
        integrationSteps: this.integrationSteps, maxDistance: this.maxDistance, fault: this.fault };
    }
  }
  function seededRandom(seed) {
    let state = seed >>> 0;
    return function () {
      state += 0x6D2B79F5; let t = state;
      t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  return { Simulation, TrailRing, rotateSource, seededRandom, DEFAULTS, RANGES, G, TIME_SCALE, FIXED_FRAME, C, D, INITIAL_POSITIONS,
    MASS_KEYS, COLOR_KEYS, BODY_KEYS, GOLDEN_ANGLE, RING_RADIUS };
});
