/* Browser controller. Classic script also works when opened via file://. */
(function () {
  'use strict';
  const { Simulation, DEFAULTS, TIME_SCALE, FIXED_FRAME, seededRandom } = window.ThreeBodyPhysics;
  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const MASS_KEYS = ['mass1', 'mass2', 'mass3', 'fourthMass'];
  const COLOR_KEYS = ['color1', 'color2', 'color3', 'color4'];
  const LIGHT_SPEED_RANGE = [.05, 50], LIGHT_SPEED_DEFAULT = 10, MAX_SPEED_WARNING = .3;
  const BODY_MASS_LIMIT = 1e8, PLANET_MASS_LIMIT = 1e3;
  const CLICK_MOVE_LIMIT = 6, CLICK_TIME_LIMIT = 350, DRAG_START_LIMIT = 6;
  // 释放速度上限对齐 physics 的速度值域 [-20, 20]（v4 的 releaseBody 会把速度夹到该区间）。
  const VELOCITY_WINDOW_MS = 130, SAMPLE_LIMIT = 240, RELEASE_SPEED_LIMIT = 20;
  const bodyListRows = [];
  const bodySelection = { index: -1 };
  let lastEditorIndex = -1;
  // ? 帮助提示的状态放在最前面：面板 / 观测模式切换时也能安全收起。
  let helpTip = null, helpActive = null, helpPinned = false, helpCloseTimer = 0;
  const godDrag = { active: false, pending: null, empty: null, pointerId: null, index: -1, last: null, lastClient: null, samples: [], path: [], velocity: { vx: 0, vy: 0, vz: 0 }, release: null, screenOffset: { x: 0, y: 0 }, lastIntended: null };
  let ringPhase = Math.PI * .25;
  const query = new URLSearchParams(location.search);
  const seed = query.has('seed') ? Number(query.get('seed')) : null;
  // 观测行星取演示行星质量上限：质量 10 的旧测试粒子洛希极限约 2.0，会吞掉整个宜居轨道；
  // 质量 1000 时洛希极限约 0.4–0.5，行星在 2.2 外轨上稳定，只有真正近星掠过才会被撕裂。
  const DEMO_DEFAULTS = { ...DEFAULTS, rxz: true, trailen: false, ras: .06, ky: .12, bz: 3.2, fourthMass: 1000,
    color1: [.83, .9, .95], color2: [.95, .49, .24], color3: [.94, .73, .48], color4: [.34, .64, .9] };
  const sim = new Simulation(DEMO_DEFAULTS, Number.isFinite(seed) && seed !== null ? seededRandom(seed) : Math.random,
    { preset: 'figure8', gravityMultiplier: 10000 });
  const compat = auditPhysicsAPI(sim);
  sim.setInitialState({ randomExtent: 2.6, minSeparation: .6 });
  // 恒星质量每次开始都会随机，辐照按本场景平均光度归一，否则示意温度永远爆表。
  const epochTracker = new window.ThreeBodyEpochs.EpochTracker({ referenceMode: 'scene' });
  epochTracker.observe(sim.bodies, 0, sim.roles);
  const VIEW_DEFAULTS = { distance: 9, yaw: 0, pitch: 0, tx: 0, ty: 0, labels: false, grid: false, stars: true, bloom: true,
    nebula: true, nebulaStrength: .72, showClock: true, showEpoch: true, autoFrame: true };
  const view = { ...VIEW_DEFAULTS };
  const settings = { precision: 16, speed: 3, paused: true, panelOpen: false, wallpaper: false, started: false, observer: '哥白尼' };
  const controls = new Map(), colorInputs = [];
  let accumulator = 0, previousTime = null, fps = 60, lastHud = 0, toastTimer, peekTimer;
  const canvas = $('universe');
  let renderer;
  function toast(message) {
    $('toast').textContent = message; $('toast').classList.add('visible');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 2900);
  }
  try { renderer = new window.ThreeBodyRenderer(canvas, sim, view); }
  catch (error) { $('warning-text').textContent = error.message; $('boundary-warning').hidden = false; throw error; }

  function paintRange(input) {
    const percent = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100;
    input.style.setProperty('--fill', percent + '%');
  }
  function compactNumber(value) {
    if (Math.abs(value) >= 100000) return value.toExponential(0).replace('e+', 'e');
    return String(value);
  }
  function createControl(parent, config, bodyHeader) {
    const { key, label, min, max, step = 'any' } = config;
    const wrapper = document.createElement('div'); wrapper.className = bodyHeader ? 'body-control' : 'slider-control';
    const top = document.createElement('div'); top.className = 'control-top';
    const labelEl = document.createElement('label'); labelEl.className = 'control-label'; labelEl.htmlFor = key;
    if (bodyHeader) {
      const number = document.createElement('span'); number.className = 'body-number'; number.textContent = '0' + bodyHeader.index;
      const color = document.createElement('input'); color.type = 'color'; color.className = 'color-input'; color.id = bodyHeader.colorKey;
      color.setAttribute('aria-label', label + '颜色'); color.title = label + '颜色';
      color.value = toHex(sim.properties[bodyHeader.colorKey]);
      color.addEventListener('input', () => { sim.setProperty(bodyHeader.colorKey, fromHex(color.value)); });
      labelEl.append(number, color); colorInputs.push({ key: bodyHeader.colorKey, input: color });
    }
    if (config.hideLabel) labelEl.classList.add('sr-only');
    else {
      const text = document.createElement('span'); text.textContent = label; labelEl.append(text);
      if (!bodyHeader && config.source !== false) { const code = document.createElement('code'); code.textContent = key; labelEl.append(code); }
    }
    const numeric = document.createElement('input'); numeric.type = 'number'; numeric.className = 'number-input';
    numeric.id = key + '-number'; numeric.min = min; numeric.max = max; numeric.step = config.integer ? '1' : 'any';
    numeric.setAttribute('aria-label', (config.ariaLabel || label) + '数值');
    const slider = document.createElement('input'); slider.type = 'range'; slider.id = key;
    slider.min = min; slider.max = max; slider.step = step; slider.setAttribute('aria-label', config.ariaLabel || label);
    top.append(labelEl, numeric); wrapper.append(top, slider);
    if (!bodyHeader) {
      const limits = document.createElement('div'); limits.className = 'slider-limits';
      const a = document.createElement('span'), b = document.createElement('span'); a.textContent = compactNumber(min); b.textContent = compactNumber(max);
      limits.append(a, b); wrapper.append(limits);
    }
    parent.append(wrapper);
    const get = config.get || (() => sim.properties[key]);
    const set = config.set || (v => sim.setProperty(key, v));
    const sync = () => { const v = get(); slider.value = v; numeric.value = v; paintRange(slider); };
    const apply = value => {
      if (!Number.isFinite(value)) { sync(); return; }
      let v = clamp(value, min, max); if (config.integer) v = Math.round(v);
      set(v); sync(); updatePrecision(); updateHUD();
    };
    slider.addEventListener('input', () => apply(Number(slider.value)));
    numeric.addEventListener('change', () => apply(numeric.value === '' ? NaN : Number(numeric.value)));
    numeric.addEventListener('keydown', e => { if (e.key === 'Enter') { apply(numeric.value === '' ? NaN : Number(numeric.value)); numeric.blur(); } });
    numeric.addEventListener('blur', sync);
    controls.set(key, { sync, get, set, slider, numeric }); sync();
  }
  function toHex(color) { return '#' + color.map(v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join(''); }
  function fromHex(hex) { return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255); }
  // 天体列表只显示名称与颜色；质量 / 位置 / 大小放在选中天体的二级界面。
  function editorBody() {
    const index = bodySelection.index;
    return index >= 0 && index < sim.bodies.length ? sim.bodies[index] : null;
  }
  function writeEditorBody(patch, label) {
    const body = editorBody(); if (!body) return false;
    if (!supportsMember('setBody')) { physicsUnavailable('setBody', label); return false; }
    try { sim.setBody(bodySelection.index, patch); }
    catch (error) { physicsUnavailable('setBody', label); return false; }
    syncBodyList(); updateHUD();
    return true;
  }
  const BODY_EDIT_KEYS = ['body-mass', 'body-x', 'body-y', 'body-z', 'body-size'];
  createControl($('body-editor-controls'), { key: 'body-mass', label: '质量', min: 0, max: BODY_MASS_LIMIT, step: 1000, source: false, ariaLabel: '所选天体质量',
    get: () => { const body = editorBody(); return body ? Number(body.mass) || 0 : 0; },
    set: value => { if (editorBody()) applyBodyMass(bodySelection.index, value); } });
  for (const axis of ['x', 'y', 'z']) {
    createControl($('body-editor-controls'), { key: 'body-' + axis, label: '位置 ' + axis.toUpperCase(), min: -20, max: 20, step: .01, source: false, ariaLabel: '所选天体 ' + axis.toUpperCase() + ' 坐标',
      get: () => { const body = editorBody(); return body ? Number(body[axis]) || 0 : 0; },
      set: value => { if (editorBody()) writeEditorBody({ [axis]: value }, '修改天体位置'); } });
  }
  createControl($('body-editor-controls'), { key: 'body-size', label: '视觉大小', min: .25, max: 4, step: .01, source: false, ariaLabel: '所选天体视觉大小',
    get: () => { const body = editorBody(); return body && Number.isFinite(Number(body.visualScale)) ? Number(body.visualScale) : 1; },
    set: value => { if (editorBody()) writeEditorBody({ visualScale: value }, '修改天体大小'); } });
  [['ras', '软化距离', .01, .5, .001], ['kSoft', '软化倍数', 1.5, 5, .01]]
    .forEach(([key, label, min, max, step]) => createControl($('gravity-controls'), { key, label, min, max, step }));
  [['ky', '约束力系数', 0, 10, .01], ['bz', '约束距离阈值', .1, 5, .01], ['exy', '约束力指数', .1, 5, .01]]
    .forEach(([key, label, min, max, step]) => createControl($('constraint-controls'), { key, label, min, max, step }));
  createControl($('runtime-controls'), { key: 'DD', label: '质心距离阈值', min: .1, max: 20, step: .1 });
  createControl($('speed-control'), { key: 'speed', label: '时间倍率', hideLabel: true, min: .1, max: 5, step: .1, source: false,
    get: () => settings.speed, set: v => { settings.speed = v; } });
  const backgroundMusic = $('background-music'), musicStatus = $('music-status');
  const DEFAULT_MUSIC_VOLUME = 50;
  // 音频受版权保护，默认不入库：成品单文件可能在构建时被剥掉 src，或本地缺少音频文件。
  // 没有音轨时不注册任何播放逻辑，并把控制台里的音乐块藏起来，避免显示一句加载失败。
  const musicSection = backgroundMusic && backgroundMusic.closest('section');
  const hasMusicTrack = Boolean(backgroundMusic && backgroundMusic.getAttribute('src'));
  if (!hasMusicTrack && musicSection) musicSection.hidden = true;
  backgroundMusic.volume = DEFAULT_MUSIC_VOLUME / 100;
  backgroundMusic.muted = false;
  let musicPlayPending = false;
  function showMusicStatus(message = '') {
    musicStatus.textContent = message;
    musicStatus.hidden = !message;
  }
  async function playBackgroundMusic() {
    if (musicPlayPending || !backgroundMusic.paused || backgroundMusic.error) return;
    musicPlayPending = true;
    try {
      await backgroundMusic.play();
      showMusicStatus();
    } catch (error) {
      if (error.name === 'NotAllowedError') {
        if (backgroundMusic.volume > 0) showMusicStatus('点击页面或调整音量即可开始播放。');
      } else if (error.name !== 'AbortError') {
        showMusicStatus('音乐暂时无法播放，请重新打开页面。');
      }
    } finally {
      musicPlayPending = false;
    }
  }
  function setMusicVolume(value) {
    backgroundMusic.volume = value / 100;
    backgroundMusic.muted = value === 0;
    $('music-volume').setAttribute('aria-valuetext', value + '%');
    playBackgroundMusic();
  }
  if (hasMusicTrack) {
    createControl($('music-volume-control'), { key: 'music-volume', label: '音乐音量（%）', min: 0, max: 100, step: 1, integer: true, source: false,
      get: () => Math.round(backgroundMusic.volume * 100), set: setMusicVolume });
    $('music-volume').setAttribute('aria-valuetext', DEFAULT_MUSIC_VOLUME + '%');
    backgroundMusic.addEventListener('playing', () => showMusicStatus());
    // 文件缺失或格式不支持时把整块藏掉，不留一行红色错误。
    backgroundMusic.addEventListener('error', () => { if (musicSection) musicSection.hidden = true; });
    document.addEventListener('pointerdown', playBackgroundMusic, { capture: true });
    document.addEventListener('keydown', playBackgroundMusic, { capture: true });
    playBackgroundMusic();
  }
  for (const key of ['rxz']) {
    $(key).checked = sim.properties[key]; $(key).addEventListener('change', () => { sim.setProperty(key, $(key).checked); });
  }
  const VIEW_TOGGLES = ['labels', 'grid', 'stars', 'bloom', 'nebula', 'showClock', 'showEpoch'];
  for (const key of VIEW_TOGGLES) { $(key).checked = view[key]; $(key).addEventListener('change', () => { view[key] = $(key).checked; updateEpochHUD(); }); }
  createControl($('dynamics-controls'), { key: 'gravityMultiplier', label: '引力倍率', min: 1, max: 100000, step: 1, source: false,
    get: () => sim.dynamics.gravityMultiplier, set: v => { sim.setDynamics({ gravityMultiplier: v }); syncDynamics(); } });
  createControl($('view-controls'), { key: 'nebulaStrength', label: '星云亮度', min: .15, max: 1, step: .01, source: false,
    get: () => view.nebulaStrength, set: v => { view.nebulaStrength = v; } });
  $('orbit-preset').addEventListener('change', () => setPreset($('orbit-preset').value));
  const positionDraft = { mode: 'preset', positions: sim.lastInitialPositions.map(p => [...p]), randomExtent: 2.6, minSeparation: .6, dirty: false };
  for (let i = 0; i < 4; i++) {
    const card = document.createElement('div'); card.className = 'position-card';
    const heading = document.createElement('h4'); heading.textContent = i === 3 ? '04 · 行星' : '0' + (i + 1) + ' · 恒星';
    const axes = document.createElement('div'); axes.className = 'position-axes'; card.append(heading, axes); $('position-controls').append(card);
    ['x', 'y', 'z'].forEach((axis, j) => createControl(axes, { key: 'initial-' + (i + 1) + '-' + axis, label: axis.toUpperCase(), ariaLabel: '天体 ' + (i + 1) + ' 起始 ' + axis.toUpperCase(),
      min: -20, max: 20, step: .01, source: false,
      get: () => positionDraft.positions[i]?.[j] ?? 0,
      set: value => { const row = positionDraft.positions[i]; if (!row) return; row[j] = value; positionDraft.mode = 'manual'; markPositionsDirty(); } }));
  }
  createControl($('position-random-controls'), { key: 'randomExtent', label: '随机范围 ±', min: .5, max: 10, step: .05, source: false,
    get: () => positionDraft.randomExtent, set: value => { positionDraft.randomExtent = value; markPositionsDirty(); } });
  createControl($('position-random-controls'), { key: 'minSeparation', label: '最小初始间距', min: .05, max: 1, step: .01, source: false,
    get: () => positionDraft.minSeparation, set: value => { positionDraft.minSeparation = value; markPositionsDirty(); } });
  function markPositionsDirty() {
    positionDraft.dirty = true; $('position-mode').value = positionDraft.mode;
    $('initial-position-status').textContent = '有待应用的修改。当前演算未改变，点击“应用初态”。';
  }
  function syncInitialControls() {
    // The four indexed position editors only apply to the default four-body scene.
    try { syncInitialControlsLegacy(); } catch (error) { /* fewer than four bodies */ }
    syncBodyControlsAvailability();
  }
  function syncInitialControlsLegacy() {
    const config = sim.snapshotInitialState();
    positionDraft.mode = config.mode; positionDraft.positions = config.lastPositions.map(p => [...p]);
    positionDraft.randomExtent = config.randomExtent; positionDraft.minSeparation = config.minSeparation; positionDraft.dirty = false;
    $('position-mode').value = config.mode;
    for (let i = 1; i <= 4; i++) for (const axis of ['x', 'y', 'z']) controls.get('initial-' + i + '-' + axis).sync();
    controls.get('randomExtent').sync(); controls.get('minSeparation').sync();
    const pairDistances = [];
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) pairDistances.push(Math.hypot(...config.lastPositions[i].map((v, k) => v - config.lastPositions[j][k])));
    const nearest = Math.min(...pairDistances);
    $('initial-position-status').textContent = (config.mode === 'random' ? '随机 XYZ 已应用；R 会重新随机。' : config.mode === 'manual' ? '手动 XYZ 已应用；R 保留这些起始坐标。' : '使用当前轨道预设的起始位置。') +
      (nearest < sim.properties.ras ? ' 注意：天体初始距离小于软化距离，可能重叠或发生激烈近遇。' : ' 最近间距 ' + nearest.toFixed(3) + '。');
  }
  function applyInitialPositions(mode = positionDraft.mode) {
    try {
      clearDragState();
      sim.setInitialState({ mode, positions: positionDraft.positions.slice(0, 4), randomExtent: positionDraft.randomExtent, minSeparation: positionDraft.minSeparation });
      const wasPaused = settings.paused;
      sim.reset(); renderer.clearCollisionEffects(); epochTracker.reset(); epochTracker.observe(sim.bodies, 0, sim.roles); accumulator = 0; previousTime = null;
      syncInitialControls(); syncDynamics(); syncBodyList(); syncBodyControlsAvailability();
      renderer.fit(); renderer.render(); sim.updateShared(view.tx, view.ty, -view.distance);
      setPaused(wasPaused);
      toast(mode === 'random' ? '已生成并应用新的三维位置' : mode === 'manual' ? '三维起始坐标已应用' : '已恢复当前预设位置');
      return true;
    } catch (error) { toast(error.message); return false; }
  }
  $('position-mode').addEventListener('change', () => { positionDraft.mode = $('position-mode').value; markPositionsDirty(); });
  $('randomize-positions').addEventListener('click', () => applyInitialPositions('random'));
  $('apply-positions').addEventListener('click', () => applyInitialPositions());
  $('restore-positions').addEventListener('click', () => applyInitialPositions('preset'));
  syncInitialControls();

  function syncDynamics() {
    const source = sim.dynamics.preset === 'source'; $('orbit-preset').value = sim.dynamics.preset;
    controls.get('gravityMultiplier').sync();
    controls.get('gravityMultiplier').slider.disabled = source; controls.get('gravityMultiplier').numeric.disabled = source;
    $('dynamics-description').textContent = source
      ? (sim.initialState.mode === 'random' ? '原 G；位置与初速都随机生成，每次重置都会重新随机。'
        : sim.initialState.mode === 'manual' ? '原 G 与原始随机初速 + 手动三维位置，不再是完整原初态。'
        : '原 G 与原始随机初速，固定三角形初态；原模式可能飞散。')
      : 'G × ' + sim.dynamics.gravityMultiplier.toLocaleString() + (sim.initialState.mode === 'preset' ? '，预设初态；' : '，位置匹配的三维初速；') + '轨迹由实时积分产生，不是固定动画。';
  }
  function syncAllControls() {
    for (const control of controls.values()) control.sync();
    for (const { key, input } of colorInputs) input.value = toHex(sim.properties[key]);
    for (const key of ['rxz']) $(key).checked = sim.properties[key];
    for (const key of VIEW_TOGGLES) $(key).checked = view[key];
    syncDynamics();
    syncBodyControlsAvailability(); syncBodyList(); syncRelativityControls();
  }
  function setPreset(preset, silent = false) {
    clearDragState();
    sim.setDynamics({ preset });
    // 纯随机生成：位置和初速都重新随机。位置来源仍可在“三维起始位置”里改回固定三角形。
    sim.setInitialState({ mode: preset === 'source' ? 'random' : 'preset' });
    const properties = preset === 'source' ? DEFAULTS : DEMO_DEFAULTS;
    for (const [key, value] of Object.entries(properties)) sim.setProperty(key, Array.isArray(value) ? [...value] : value);
    sim.setProperty('trailen', false);
    sim.setProperty('rxz', DEMO_DEFAULTS.rxz);
    settings.speed = preset === 'source' ? 1 : 3; setPrecision(preset === 'source' ? 1 : 16);
    randomizeStars(preset === 'figure8' || preset === 'bound');
    sim.reset(); renderer.clearCollisionEffects(); epochTracker.reset(); epochTracker.observe(sim.bodies, 0, sim.roles); accumulator = 0; previousTime = null;
    syncInitialControls(); syncAllControls(); updateHUD();
    if (!silent) toast(preset === 'source' ? '已切换纯随机生成：位置与初速都重新随机' : preset === 'figure8' ? '八字三体与外轨行星已启动' : '束缚随机三体已重新生成');
  }
  syncDynamics();

  function updatePrecision() {
    const precision = settings.precision;
    $('precision-value').innerHTML = precision + '<span>×</span>';
    $('precision').value = Math.log2(precision); paintRange($('precision'));
    $('precision').setAttribute('aria-valuetext', precision + ' 倍，' + precision + ' 个积分子步' + (precision === 1 ? '，原版精度' : ''));
    const h = TIME_SCALE * FIXED_FRAME / precision;
    const [mantissa, exponent] = h.toExponential(3).split('e');
    const superscript = { '-': '⁻', '+': '⁺', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
    $('step-size').textContent = mantissa + ' × 10' + [...String(Number(exponent))].map(c => superscript[c]).join('') + ' s';
  }
  function setPrecision(n) {
    if (!Number.isFinite(n)) return;
    settings.precision = 2 ** clamp(Math.round(Math.log2(Math.max(1, n))), 0, 7); updatePrecision();
  }
  $('precision').addEventListener('input', () => setPrecision(2 ** Number($('precision').value)));
  updatePrecision();

  function setPaused(paused) {
    settings.paused = Boolean(paused); accumulator = 0; previousTime = null;
    $('pause-label').textContent = paused ? '继续' : '暂停';
    $('pause').setAttribute('aria-label', paused ? '继续模拟' : '暂停模拟');
    $('pause').querySelector('use').setAttribute('href', paused ? '#i-play' : '#i-pause'); updateHUD();
  }
  function resetSimulation() {
    clearDragState();
    const faulted = Boolean(sim.fault);
    const depleted = (sim.bodies.length < 4 || sim.bodies.some(body => body.tidalFragment)) && typeof sim.resetToDefaultBodies === 'function';
    if (depleted) { sim.resetToDefaultBodies(); nameDefaultBodies(); selectBody(-1); }
    sim.reset(); renderer.clearCollisionEffects(); accumulator = 0; previousTime = null;
    epochTracker.reset(); epochTracker.observe(sim.bodies, 0, sim.roles);
    syncInitialControls(); syncDynamics(); syncBodyList(); syncBodyControlsAvailability();
    if (faulted && settings.started) setPaused(false); updateHUD();
    if (depleted) { toast('已恢复默认四体并重置，文明记录已重新开始'); return; }
    toast(sim.initialState.mode === 'random' ? '已重新随机三维位置，文明记录已重置' : sim.initialState.mode === 'manual' ? '手动坐标已复位，文明记录已重置' : sim.dynamics.preset === 'figure8' ? '八字三体已复位，文明记录已重新开始' : '初态已重新生成，文明记录已重置');
  }
  function setPanel(open) {
    if (helpActive) hideHelp();
    settings.panelOpen = Boolean(open); $('panel').classList.toggle('closed', !open);
    document.body.classList.toggle('panel-closed', !open);
    $('toggle-panel').classList.toggle('selected', open); $('toggle-panel').setAttribute('aria-expanded', String(open));
    $('panel').setAttribute('aria-hidden', String(!open)); $('panel').inert = !open;
  }
  function setWallpaper(active, silent = false) {
    if (helpActive) hideHelp();
    settings.wallpaper = Boolean(active); document.body.classList.toggle('wallpaper', active);
    $('interface').inert = active; $('exit-wallpaper').inert = !active;
    if (active && !silent) { toast('观测模式 · 按 H 或左下角按钮显示控制台'); showPeek(); canvas.focus({ preventScroll: true }); }
    updateEpochHUD();
  }
  function showPeek() {
    document.body.classList.add('controls-peek'); clearTimeout(peekTimer);
    peekTimer = setTimeout(() => document.body.classList.remove('controls-peek'), 2300);
  }
  function resetView() {
    Object.assign(view, VIEW_DEFAULTS);
    sim.setProperty('rxz', DEMO_DEFAULTS.rxz); $('rxz').checked = sim.properties.rxz;
    for (const key of VIEW_TOGGLES) $(key).checked = view[key];
    sim.updateShared(0, 0, -9); toast('视角已复位');
  }
  function fitView() { renderer.fit(); renderer.render(); sim.updateShared(view.tx, view.ty, -view.distance); toast('已让所有天体进入视野'); }
  function restoreDefaults() {
    clearDragState();
    Object.assign(view, VIEW_DEFAULTS);
    if (typeof sim.resetToDefaultBodies === 'function' && sim.bodies.length !== 4) { sim.resetToDefaultBodies(); nameDefaultBodies(); selectBody(-1); }
    setPreset('figure8', true); syncAllControls();
    setPaused(!settings.started); toast('默认观测系统已恢复：10000× 引力 / 16× 精度');
  }
  function startSimulation() {
    const name = $('observer-name').value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24);
    settings.observer = name || '哥白尼'; $('observer-name').value = settings.observer;
    settings.started = true; $('startup-screen').hidden = true; document.body.classList.remove('booting');
    clearDragState(); randomizeStars(presetSharesMass()); sim.reset(); renderer.clearCollisionEffects(); epochTracker.reset(); epochTracker.observe(sim.bodies, 0, sim.roles);
    syncInitialControls(); syncAllControls(); syncBodyControlsAvailability();
    $('interface').inert = false; setPanel(false); setWallpaper(true, true); setPaused(false);
    updateClock(); updateHUD(); canvas.focus({ preventScroll: true });
  }
  function returnToStartup() {
    setPaused(true); settings.started = false; settings.wallpaper = false;
    document.body.classList.remove('wallpaper'); document.body.classList.add('booting');
    $('startup-screen').hidden = false; $('interface').inert = true; $('exit-wallpaper').inert = true; $('epoch-hud').hidden = true;
    clearHover();
    $('observer-name').focus({ preventScroll: true });
  }
  $('startup-form').addEventListener('submit', e => { e.preventDefault(); startSimulation(); });
  $('return-startup').addEventListener('click', returnToStartup);
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
      else toast('当前浏览器不支持页面全屏，可使用浏览器的全屏功能');
    } catch (_) { toast('无法进入全屏，可使用浏览器的全屏快捷键'); }
  }
  $('pause').addEventListener('click', () => setPaused(!settings.paused));
  $('reset').addEventListener('click', resetSimulation); $('warning-reset').addEventListener('click', resetSimulation);
  $('toggle-panel').addEventListener('click', () => setPanel(!settings.panelOpen));
  $('hide-ui').addEventListener('click', () => setWallpaper(true)); $('exit-wallpaper').addEventListener('click', () => { setWallpaper(false); setPanel(true); });
  $('restore-defaults').addEventListener('click', restoreDefaults); $('reset-view').addEventListener('click', resetView);
  $('fit-view').addEventListener('click', fitView); $('fullscreen').addEventListener('click', toggleFullscreen);
  $('close-about').addEventListener('click', () => $('about-dialog').close());
  $('about-dialog').addEventListener('click', e => { if (e.target === $('about-dialog')) { const b = $('about-dialog').getBoundingClientRect(); if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) $('about-dialog').close(); } });

  window.addEventListener('keydown', e => {
    if (!settings.started || e.ctrlKey || e.metaKey || e.altKey || e.repeat || $('about-dialog').open) return;
    if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]')) return;
    const actions = { Space: () => setPaused(!settings.paused), KeyR: resetSimulation, KeyH: () => setWallpaper(!settings.wallpaper),
      KeyP: () => setPanel(!settings.panelOpen), KeyF: toggleFullscreen, KeyC: fitView,
      Escape: () => selectBody(-1), Delete: () => removeStarSafely(bodySelection.index) };
    if (actions[e.code]) { e.preventDefault(); try { actions[e.code](); } catch (error) { toast('操作未完成：' + (error && error.message ? error.message : error)); } }
  });
  const pointers = new Map(); let dragPoint = null;
    canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.button !== 2 && e.pointerType !== 'touch') return;
    if (e.button === 2) e.preventDefault();
    if (godDrag.pending || godDrag.active) { if (e.pointerType === 'touch') cancelBodyDrag(true); else return; }
    const point = canvasPoint(e);
    canvas.setPointerCapture(e.pointerId);
    if ((e.button === 0 || e.pointerType === 'touch') && !pointers.size) {
      const index = renderer.pick(point.x, point.y);
      if (index >= 0) {
        godDrag.pending = { index, point, pointerId: e.pointerId, time: performance.now(), clientX: e.clientX, clientY: e.clientY };
        godDrag.lastClient = { x: e.clientX, y: e.clientY };
        canvas.classList.add('body-hover');
        return;
      }
      godDrag.empty = { point, pointerId: e.pointerId, time: performance.now() };
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragPoint = { x: e.clientX, y: e.clientY }; canvas.classList.add('dragging');
  });
    canvas.addEventListener('pointermove', e => {
    if (settings.wallpaper) showPeek();
    const point = canvasPoint(e);
    if (godDrag.pending && godDrag.pending.pointerId === e.pointerId) {
      godDrag.lastClient = { x: e.clientX, y: e.clientY };
      if (Math.hypot(point.x - godDrag.pending.point.x, point.y - godDrag.pending.point.y) >= DRAG_START_LIMIT) beginBodyDrag(godDrag.pending.index, godDrag.pending.point, e.pointerId);
      return;
    }
    if (godDrag.active && godDrag.pointerId === e.pointerId) { godDrag.lastClient = { x: e.clientX, y: e.clientY }; moveBodyDrag(point); return; }
    if (pointers.has(e.pointerId)) {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size < 2 && dragPoint) {
        view.yaw += (e.clientX - dragPoint.x) * .006;
        view.pitch = clamp(view.pitch + (e.clientY - dragPoint.y) * .006, -Math.PI * .49, Math.PI * .49);
      }
      dragPoint = { x: e.clientX, y: e.clientY };
      return;
    }
    const b = canvas.getBoundingClientRect();
    view.tx = clamp(((e.clientX - b.left) / b.width * 2 - 1) * 3, -3, 3);
    view.ty = clamp((1 - (e.clientY - b.top) / b.height * 2) * 3, -3, 3);
    if (!pointers.size && !godDrag.active && !godDrag.pending) {
      renderer.setHover(settings.started ? renderer.pickHover(point.x, point.y) : -1);
      canvas.classList.toggle('body-hover', renderer.hoverIndex >= 0);
    }
  });
    function releasePointer(e) {
    const point = canvasPoint(e);
    const endedDrag = godDrag.active && godDrag.pointerId === e.pointerId;
    const pending = godDrag.pending && godDrag.pending.pointerId === e.pointerId ? godDrag.pending : null;
    const empty = godDrag.empty && godDrag.empty.pointerId === e.pointerId ? godDrag.empty : null;
    pointers.delete(e.pointerId);
    dragPoint = pointers.size === 1 ? [...pointers.values()][0] : null;
    if (endedDrag) endBodyDrag();
    else if (pending) {
      const elapsed = performance.now() - pending.time;
      const moved = Math.hypot(point.x - pending.point.x, point.y - pending.point.y);
      if (moved < CLICK_MOVE_LIMIT && elapsed < CLICK_TIME_LIMIT) selectBody(pending.index);
      godDrag.pending = null; canvas.classList.remove('body-hover');
    } else if (empty) {
      const elapsed = performance.now() - empty.time;
      const moved = Math.hypot(point.x - empty.point.x, point.y - empty.point.y);
      if (moved < CLICK_MOVE_LIMIT && elapsed < CLICK_TIME_LIMIT && !pointers.size) selectBody(-1);
      godDrag.empty = null;
    }
    if (!pointers.size) canvas.classList.remove('dragging');
  }
  canvas.addEventListener('pointerup', releasePointer);
  canvas.addEventListener('pointercancel', e => { cancelBodyDrag(false); releasePointer(e); });
  canvas.addEventListener('lostpointercapture', e => { cancelBodyDrag(false); releasePointer(e); });
  canvas.addEventListener('pointerleave', () => { if (!pointers.size && !godDrag.active && !godDrag.pending) { view.tx = 0; view.ty = 0; } renderer.setHover(-1); canvas.classList.remove('body-hover'); });
  // 镜头距离由自动取景独占控制，滚轮与双指都不再缩放。
  window.addEventListener('resize', () => renderer.resize());
  document.addEventListener('visibilitychange', () => { previousTime = null; accumulator = 0; updateHUD(); });

  function updateClock() {
    const now = new Date(), pad = n => String(n).padStart(2, '0');
    const date = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
    $('wall-clock').textContent = pad(now.getHours()) + ':' + pad(now.getMinutes());
    $('wall-weekday').textContent = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][now.getDay()];
    $('wall-date').textContent = date; $('wall-date').dateTime = date;
    $('startup-etp').textContent = '// LOCAL ' + date; $('startup-ucp').textContent = '// YOSHIDA / ' + settings.precision;
  }
  let lastEventSignature = '';
  function updateEpochHUD() {
    const state = epochTracker.snapshot(), era = state.era, civilization = state.civilization, metrics = state.metrics;
    $('epoch-hud').hidden = !settings.started || (!view.showClock && !view.showEpoch);
    $('clock-face').hidden = !view.showClock; $('epoch-readout').hidden = !view.showEpoch;
    $('clock-face').classList.toggle('has-glow', view.bloom);
    $('epoch-hud').classList.toggle('extinct', !civilization.alive);
    if (renderer && Number.isFinite(renderer.originX)) $('epoch-hud').style.left = renderer.originX + 'px';
    const destroyedEra = era.type === 'dead';
    $('civilization-status').textContent = '第 ' + civilization.number + ' 号文明' + (civilization.alive ? '正在运行' : destroyedEra ? '已毁灭' : '已毁灭，等待复苏');
    $('civilization-status').title = '观察者：' + settings.observer;
    $('era-label').textContent = era.type === 'observing' ? '纪元观测中' : era.label;
    $('era-label').className = 'era-label ' + era.type;
    const detailEra = $('detail-era');
    if (detailEra) {
      detailEra.textContent = era.type === 'observing' ? '纪元观测中' : era.label;
      detailEra.className = 'detail-era ' + era.type;
      detailEra.hidden = !view.showEpoch;
    }
    const detailEpoch = $('detail-epoch');
    if (detailEpoch) detailEpoch.hidden = !view.showEpoch;
    $('civilization-age').textContent = '文明已存活 ' + Math.floor(civilization.ageYears) + ' 年';
    $('era-reason').textContent = era.reason + (era.type === 'observing' ? '' : ' · 持续 ' + era.durationYears.toFixed(1) + ' 年');
    const lastEvent = state.events[state.events.length - 1];
    $('epoch-last-event').textContent = lastEvent ? '第 ' + Math.floor(lastEvent.year) + ' 年，' + lastEvent.label : '第 0 年，第一号文明启动';
    $('flux-value').textContent = metrics.valid ? metrics.flux.toFixed(2) + ' F₀' : '—';
    $('temperature-value').textContent = metrics.valid ? metrics.temperature.toFixed(0) + ' K' : '—';
    $('variation-value').textContent = metrics.valid ? (metrics.variation * 100).toFixed(1) + '%' : '—';
    $('nearest-star-value').textContent = metrics.valid ? metrics.minStarDistance.toFixed(2) : '—';
    const signature = JSON.stringify(state.events);
    if (signature !== lastEventSignature) {
      lastEventSignature = signature; $('epoch-events').replaceChildren();
      for (const event of state.events.slice(-8).reverse()) { const li = document.createElement('li'); li.textContent = '第 ' + Math.floor(event.year) + ' 年 · ' + event.label; $('epoch-events').append(li); }
    }
  }
  function stepLogicalFrame() {
    const identities = {
      selected: sim.bodies[bodySelection.index],
      dragged: godDrag.active ? sim.bodies[godDrag.index] : null,
      pending: godDrag.pending ? sim.bodies[godDrag.pending.index] : null,
      observedId: sim.bodies[sim.roles.planetIndex]?.id
    };
    const advanced = sim.stepFrame(FIXED_FRAME, settings.precision);
    consumeCollisionEvents(identities);
    if (advanced) epochTracker.observe(sim.bodies, sim.simulationTime, sim.roles);
    return advanced;
  }

  function consumeCollisionEvents(identities) {
    const events = sim.takeCollisionEvents ? sim.takeCollisionEvents() : [];
    if (!events.length) return;
    renderer.addCollisionEffects(events);
    // 数组中的索引会在并合后改变，选中与拖动必须继续跟随原天体。
    if (identities) {
      if (identities.dragged) godDrag.index = sim.bodies.indexOf(identities.dragged);
      if (identities.pending && godDrag.pending) {
        const index = sim.bodies.indexOf(identities.pending);
        if (index < 0) cancelBodyDrag(false);
        else godDrag.pending.index = index;
      }
      selectBody(identities.selected ? sim.bodies.indexOf(identities.selected) : -1);
    } else if (bodySelection.index >= sim.bodies.length) selectBody(-1);
    syncBodyList(); syncBodyControlsAvailability();
    const observedId = identities?.observedId;
    const fatal = events.find(event => {
      const destructive = event.swallowed || event.kind === 'planet-collision' || event.kind === 'tidal-disruption';
      const affected = event.affectsObservedPlanet ?? (observedId != null &&
        (event.planetId === observedId || event.planetIds?.includes(observedId)));
      return destructive && affected;
    });
    const describe = event => {
      if (event.kind === 'planet-collision') return (event.planetNames || ['两颗行星']).join(' 与 ') + ' 相碰并合';
      if (event.kind === 'tidal-disruption') return (event.planetName || '行星') + ' 被 ' + (event.starName || '恒星') + ' 的潮汐力撕裂' + (event.fragmentCount ? '成两块更小的残片' : '并吞噬');
      if (event.swallowed) return (event.planetName || '行星') + ' 被 ' + (event.starName || '恒星') + ' 吞噬';
      return event.kind === 'blackhole' ? event.name + ' 坍缩成黑洞（质量 ' + Math.round(event.mass).toLocaleString() + '）'
        : '恒星并合为 ' + event.name + '（质量 ' + Math.round(event.mass).toLocaleString() + '）';
    };
    if (fatal) { epochTracker.destroy(describe(fatal), sim.simulationTime); updateEpochHUD(); }
    toast(describe(fatal || events[events.length - 1]) + (fatal ? '：文明已毁灭' : ''));
  }

  function updateHUD() {
    $('sim-time').innerHTML = sim.simulationTime.toFixed(2) + '<small>s</small>';
    $('fps').innerHTML = Math.round(fps) + '<small>FPS</small>';
    const fault = Boolean(sim.fault), paused = settings.paused || document.hidden;
    $('live-indicator').classList.toggle('paused', paused && !fault); $('live-indicator').classList.toggle('fault', fault);
    $('live-label').textContent = fault ? '数值异常，已暂停' : document.hidden ? '后台暂停' : paused ? '演算已暂停' : '实时演算中';
    $('boundary-warning').hidden = !fault && !sim.shared.cfw;
    $('boundary-warning').classList.toggle('fault', fault);
    $('warning-text').textContent = fault ? sim.fault : '天体已超出 DD 范围，继续演算中';
    updateBodyReadouts(); updateClock(); updateEpochHUD();
  }
  function frame(now) {
    if (previousTime !== null && !document.hidden) {
      const elapsed = Math.max(0, (now - previousTime) / 1000);
      if (elapsed > 0) fps += (1 / elapsed - fps) * .08;
      if (settings.started && !settings.paused && !sim.fault) {
        if (elapsed > .5) {
          setPaused(true); toast('页面响应中断，已暂停；点击继续以恢复演算');
        } else {
          accumulator += elapsed * settings.speed;
          let ticks = 0;
          while (accumulator + 1e-12 >= FIXED_FRAME && ticks < 120) {
            if (!stepLogicalFrame()) { setPaused(true); break; }
            accumulator -= FIXED_FRAME; ticks++;
          }
        }
      }
    }
    consumeCollisionEvents();
    previousTime = now;
    renderer.render(); sim.updateShared(view.tx, view.ty, -view.distance);
    if (now - lastHud > 150) { updateHUD(); lastHud = now; }
    requestAnimationFrame(frame);
  }
  setPanel(settings.panelOpen); $('interface').inert = true; $('exit-wallpaper').inert = true; renderer.render(); updateHUD();

  /* ================================================================== */
  /* 天体管理：任意数量的恒星 / 受约束行星                                */
  /* ================================================================== */
  function letterName(index) {
    let text = '', n = Math.max(0, Math.round(index));
    do { text = String.fromCharCode(65 + (n % 26)) + text; n = Math.floor(n / 26) - 1; } while (n >= 0);
    return text;
  }
  function bodyLabel(index, constrained) { return (constrained ? '行星 ' : '恒星 ') + letterName(index); }
  const STAR_NAMES = [
    '紫微', '太微', '天市', '北辰', '天枢', '天璇', '天玑', '天权',
    '玉衡', '开阳', '摇光', '少微', '太乙', '天一', '轩辕', '帝座',
    '勾陈', '华盖', '天阙', '天钺', '天关', '天潢', '天璜', '天垣',
    '河鼓', '天津', '天梁', '天柱', '天阶', '天纪', '天棓', '天弁',
    '天桴', '天樽', '天庙', '天廪', '天仓', '天苑', '天囷', '天稷',
    '天驷', '天船', '天节', '天渊', '天瀚', '天河', '玄戈', '招摇',
    '星纪', '昭明', '景曜', '灵辰', '熠辰', '霄衡', '宸极', '曜灵',
    '南门', '北落师门', '参宿', '天狼', '南河', '北河', '昴宿', '长庚'
  ];
  const PLANET_NAMES = [
    '沧溟', '云岫', '霜序', '玄圃', '玉京', '昆吾', '扶桑', '归墟',
    '瑶池', '蓬莱', '瀛洲', '方壶', '琅嬛', '碧落', '寒洲', '青丘',
    '澄渊', '溯光', '临渊', '望舒', '曦和', '栖霞', '流霜', '雾海',
    '听澜', '雪汀', '暮汐', '晨屿', '静川', '灵墟', '琉璃', '沧澜',
    '墨渊', '素问', '玄都', '玄洲', '赤水', '白榆', '丹丘', '云泽',
    '天镜', '明夷', '清商', '霁月', '蘅芜', '沉璧', '远岫', '碧霄',
    '尘寰', '青冥', '沧浪', '星槎', '灵曜', '云汉', '霜华', '月魄',
    '长离', '空桑', '落衡', '岁寒', '归鸿', '澄霁', '逐曦', '玄霄'
  ];
  function randomBodyName(constrained, reserved = new Set(sim.bodies.map(body => body.name))) {
    const pool = constrained ? PLANET_NAMES : STAR_NAMES;
    const available = pool.filter(name => !reserved.has(name));
    // Names use a separate draw so naming never changes seeded physics.
    const choices = available.length ? available : pool;
    const base = choices[Math.floor(Math.random() * choices.length)];
    let name = base, suffix = 2;
    while (reserved.has(name)) name = base + '·' + suffix++;
    reserved.add(name);
    return name;
  }
  function nameDefaultBodies() {
    const reserved = new Set();
    sim.bodies.forEach((body, index) => {
      sim.setBody(index, { name: randomBodyName(Boolean(body.constrained), reserved) });
    });
  }
  function bodyDisplayName(body, index) {
    return body && typeof body.name === 'string' && body.name ? body.name : bodyLabel(index, Boolean(body && body.constrained));
  }
  // 名称允许中文、空格与标点；去掉控制字符、压缩首尾空白，并按 Unicode 码点截到 24 字。
  function cleanBodyName(value) {
    return Array.from(String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, '').trim()).slice(0, 24).join('');
  }
  function bodyRGB(body) { return Array.isArray(body && body.color) && body.color.length === 3 ? body.color : [.8, .85, .9]; }
  function massCeiling(index) {
    const body = sim.bodies[index];
    return body && body.constrained ? PLANET_MASS_LIMIT : BODY_MASS_LIMIT;
  }
  function randomUnit() {
    const value = typeof sim.random === 'function' ? sim.random() : Math.random();
    return Number.isFinite(value) ? clamp(value, 0, 1 - Number.EPSILON) : .5;
  }
  function orbitalFrame(bodies = sim.bodies) {
    const total = bodies.reduce((sum, b) => sum + b.mass, 0);
    const frame = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
    for (const b of bodies) {
      const weight = total > 0 ? b.mass / total : 1 / Math.max(1, bodies.length);
      for (const key of Object.keys(frame)) frame[key] += (Number(b[key]) || 0) * weight;
    }
    return frame;
  }
  function localPotential(position, bodies = sim.bodies) {
    return bodies.reduce((sum, b) => b === position ? sum : sum + sim.effectiveG * b.mass /
      Math.max(sim.properties.ras, Math.hypot(position.x - b.x, position.y - b.y, position.z - b.z)), 0);
  }
  function ringPoint(index, count) {
    // 与物理核心的环带模板同一约定：位置与速度都在 XZ 平面（y = 0），半径 2.6。
    const center = sim.center || { x: 0, y: 0, z: 0 }, radius = 2.6;
    const angle = ringPhase + index * (Math.PI * 2 / Math.max(1, count));
    return { x: center.x + Math.cos(angle) * radius, y: center.y, z: center.z + Math.sin(angle) * radius };
  }
  function tangentialVelocity(position, mass, sources = sim.bodies, orbit = {}) {
    const bounded = velocity => {
      const magnitude = Math.hypot(velocity.vx, velocity.vy, velocity.vz);
      const limit = sim.properties.relativity ? Math.min(20, sim.properties.lightSpeed * .22) : 20;
      if (magnitude > limit) for (const key of ['vx', 'vy', 'vz']) velocity[key] *= limit / magnitude;
      return velocity;
    };
    const probe = { x: position.x, y: position.y, z: position.z, mass: Number.isFinite(mass) ? mass : 0 };
    const center = orbitalFrame(sources);
    const rx = position.x - center.x, ry = position.y - center.y, rz = position.z - center.z;
    const radius = Math.hypot(rx, ry, rz);
    const drift = { vx: center.vx, vy: center.vy, vz: center.vz };
    if (!(radius > 1e-6)) return bounded(drift);
    let radial = 0;
    for (const body of sources) {
      if (body === position) continue;
      const acceleration = sim.computeAcceleration(probe, body);
      radial -= (acceleration.x * rx + acceleration.y * ry + acceleration.z * rz) / radius;
    }
    let constraint = 0;
    if ((position.constrained || orbit.constrained) && radius > sim.properties.bz) {
      const mainMass = sources.slice(0, 3).reduce((sum, body) => sum + body.mass, 0);
      constraint = sim.properties.ky * sim.effectiveG * mainMass * (radius - sim.properties.bz) ** sim.properties.exy;
      radial += constraint;
    }
    const potential = localPotential(position, sources);
    // A nearby outer star can momentarily pull away from the centre. Keep a random
    // addition moving across that local field, using the surrounding potential.
    const circularSquared = Math.max(0, radial * radius, orbit.radial < 0 ? potential * .65 : 0);
    if (!(circularSquared > 0)) return bounded(drift);
    const escape = Math.sqrt(2 * potential + 2 * constraint * radius);
    const radialMix = orbit.radial || 0;
    const escapeFraction = position.constrained || orbit.constrained ? .90 : orbit.radial < 0 ? .84 : .78;
    const speed = Math.min(Math.sqrt(circularSquared) * (orbit.factor ?? .98),
      escape * escapeFraction / Math.hypot(1, radialMix));
    const axis = orbit.axis || [0, -1, 0];
    let tangent = [axis[1] * rz - axis[2] * ry, axis[2] * rx - axis[0] * rz, axis[0] * ry - axis[1] * rx];
    let norm = Math.hypot(...tangent);
    if (norm < 1e-8) { tangent = Math.abs(rx) < radius * .9 ? [0, -rz, ry] : [-ry, rx, 0]; norm = Math.hypot(...tangent); }
    const velocity = { vx: center.vx + speed * (tangent[0] / norm + radialMix * rx / radius),
      vy: center.vy + speed * (tangent[1] / norm + radialMix * ry / radius),
      vz: center.vz + speed * (tangent[2] / norm + radialMix * rz / radius) };
    return bounded(velocity);
  }
  function randomPositions(count, placement = 'random', planetFlags = []) {
    const frame = orbitalFrame(), center = { x: clamp(frame.x, -7, 7), y: clamp(frame.y, -7, 7), z: clamp(frame.z, -7, 7) };
    const radii = sim.bodies.map(b => Math.hypot(b.x - center.x, b.y - center.y, b.z - center.z)).sort((a, b) => a - b);
    const inner = clamp((radii[Math.floor(radii.length * .65)] || 1.5) * .95, 2, 5);
    const outer = Math.min(8, inner + 1 + Math.sqrt(count) * .28);
    const taken = sim.bodies.map(body => ({ x: body.x, y: body.y, z: body.z, constrained: Boolean(body.constrained), mass: body.mass, visualScale: body.visualScale })), placed = [];
    // 行星候选点必须落在每颗恒星的潮汐撕裂距离之外，否则一出生就被撕碎。
    const planetProbe = { constrained: true, mass: 100, visualScale: 1.2 };
    renderer.updateProjection();
    const viewCenter = renderer.getViewCenter();
    const project = p => renderer.project(p.x - viewCenter.x, p.y - viewCenter.y, p.z - viewCenter.z);
    const phase = randomUnit() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
      let point = null, bestScore = -Infinity;
      // Keep planets in the quicker inner band and stagger all bodies within the compact volume.
      const limit = planetFlags[i] && sim.properties.ky > 0 ? Math.min(outer, Math.max(1.5, sim.properties.bz * .82)) : outer;
      const startRadius = Math.min(inner, limit * .64);
      // Best of many candidates, including a deterministic spread for a constant RNG.
      for (let attempt = 0; attempt < 96; attempt++) {
        const u = attempt < 64 ? randomUnit() : ((attempt - 64) * .61803398875 + i * .38196601125) % 1;
        const angle = phase + (attempt < 64 ? randomUnit() * Math.PI * 2 : attempt * 2.39996322973 + i);
        const depth = placement === 'ring' ? 0 : (attempt < 64 ? randomUnit() * 2 - 1 : ((attempt * .41421356237 + i * .3) % 1) * 2 - 1) * .65;
        const radius = Math.cbrt(startRadius ** 3 + u * (limit ** 3 - startRadius ** 3));
        const flat = Math.sqrt(1 - depth * depth);
        const candidate = { x: center.x + Math.cos(angle) * flat * radius, y: center.y + Math.sin(angle) * flat * radius, z: center.z + depth * radius };
        const screen = project(candidate);
        let separation = Infinity, projectedGap = Infinity, tidalSafe = !planetFlags[i];
        for (const other of taken.concat(placed)) {
          const distance = Math.hypot(candidate.x - other.x, candidate.y - other.y, candidate.z - other.z);
          separation = Math.min(separation, distance);
          if (!tidalSafe && !other.constrained && distance < sim.spawnClearance(planetProbe, other)) tidalSafe = false;
          const q = project(other);
          if (screen && q) projectedGap = Math.min(projectedGap, Math.hypot(screen.x - q.x, screen.y - q.y) / Math.sqrt(screen.scale * q.scale));
        }
        const score = Math.min(separation, projectedGap * 1.35) + Math.min(separation, 2) * .15 - (screen ? 0 : 100) - (tidalSafe ? 0 : 1000);
        if (score > bestScore) { point = candidate; bestScore = score; }
      }
      placed.push({ ...point, constrained: Boolean(planetFlags[i]), mass: planetFlags[i] ? planetProbe.mass : 0, visualScale: planetFlags[i] ? planetProbe.visualScale : 1 });
    }
    return placed.map(({ x, y, z }) => ({ x, y, z }));
  }
  // Manual placement turns the [x, y, z] triple the UI form produces (or, for
  // programmatic callers, an array of triples) into one point per body. Bodies beyond
  // the supplied triples step around a small deterministic XZ circle instead of
  // stacking on identical coordinates, which the physics immediately blows apart.
  // This is the only placement that never consumes randomUnit().
  function manualPoints(coordinates, count) {
    const SPREAD = .6;
    const raw = Array.isArray(coordinates) ? coordinates : [];
    const triples = raw.length && raw.every(item => Array.isArray(item))
      ? raw.map(item => item.slice(0, 3).map(value => clamp(Number(value) || 0, -20, 20)))
      : raw.length >= 3 ? [raw.slice(0, 3).map(value => clamp(Number(value) || 0, -20, 20))]
      : [[3, 0, 0]];
    const points = [];
    for (let i = 0; i < count; i++) {
      if (i < triples.length) { const triple = triples[i]; points.push({ x: triple[0], y: triple[1], z: triple[2] }); continue; }
      const base = triples[triples.length - 1], angle = (i / Math.max(count, 1)) * Math.PI * 2;
      points.push({ x: clamp(base[0] + Math.cos(angle) * SPREAD, -20, 20), y: base[1], z: clamp(base[2] + Math.sin(angle) * SPREAD, -20, 20) });
    }
    return points;
  }
  function bodySpecs(spec) {
    const count = clamp(Math.round(Number(spec.count) || 1), 1, 16);
    const placement = ['ring', 'random', 'manual'].indexOf(spec.placement) >= 0 ? spec.placement : 'ring';
    const velocity = ['circular', 'rest', 'manual'].indexOf(spec.velocity) >= 0 ? spec.velocity : 'circular';
    const constrained = spec.constrained !== undefined ? Boolean(spec.constrained) : spec.type === 'planet';
    const mass = clamp(Number(spec.mass) || 0, 0, BODY_MASS_LIMIT);
    const color = Array.isArray(spec.color) ? spec.color.map(v => clamp(Number(v) || 0, 0, 1)) : fromHex(String(spec.color || '#8fd4ff'));
    const manual = manualPoints(spec.coordinates, count);
    const manualSpeed = Array.isArray(spec.speed) ? spec.speed.map(v => Number(v) || 0) : [0, 0, 0];
    const useRingTemplate = placement === 'ring' && velocity === 'circular';
    const positions = placement === 'manual' ? manual
      : placement === 'random' ? randomPositions(count, 'random', Array(count).fill(constrained))
      : new Array(count).fill(0).map((unused, i) => ringPoint(i, count));
    const specs = [];
    const reservedNames = new Set(sim.bodies.map(body => body.name));
    for (let i = 0; i < count; i++) {
      const custom = cleanBodyName(spec.name);
      const named = custom && count > 1 ? cleanBodyName(custom + ' ' + (i + 1)) : custom;
      const options = { mass, color, constrained, name: custom ? named : randomBodyName(constrained, reservedNames) };
      if (useRingTemplate) options.circular = true;
      else {
        const point = positions[Math.min(i, positions.length - 1)] || ringPoint(i, count);
        if (point) { options.x = point.x; options.y = point.y; options.z = point.z; }
        if (velocity === 'circular' && point) { const v = tangentialVelocity(point, mass, sim.bodies, { constrained }); options.vx = v.vx; options.vy = v.vy; options.vz = v.vz; }
        else if (velocity === 'manual') { options.vx = manualSpeed[0]; options.vy = manualSpeed[1]; options.vz = manualSpeed[2]; }
        else { options.vx = 0; options.vy = 0; options.vz = 0; }
      }
      specs.push(options);
    }
    return specs;
  }
  function addBodySpecs(specs) {
    const created = [];
    if (!specs.length) return created;
    if (!supportsMember('addBody') && !supportsMember('addBodies')) { physicsUnavailable('addBody/addBodies', '添加天体'); return created; }
    const identical = specs.length > 1 && specs.every(options => options.circular === true);
    if (identical && typeof sim.addBodies === 'function') {
      const indices = sim.addBodies(specs.length, specs[0]);
      if (Array.isArray(indices)) {
        created.push.apply(created, indices);
        const named = specs.some((options, i) => i < indices.length && options.name && options.name !== specs[0].name);
        if (named && typeof sim.setBody === 'function') {
          for (let i = 0; i < indices.length && i < specs.length; i++) {
            try { sim.setBody(indices[i], { name: specs[i].name }); } catch (error) { /* 批量克隆后改名失败时保留克隆名 */ }
          }
        }
      }
    } else {
      for (const options of specs) { const index = sim.addBody(options); if (Number.isInteger(index)) created.push(index); }
    }
    afterBodiesChanged();
    return created;
  }
  function afterBodiesChanged() {
    if (typeof sim.computeCenterOfMass === 'function') sim.center = sim.computeCenterOfMass();
    if (typeof sim.syncBodyBuffers === 'function') sim.syncBodyBuffers();
    if (typeof sim.updateShared === 'function') sim.updateShared(view.tx, view.ty, -view.distance);
    syncBodyList(); syncBodyControlsAvailability(); updateBodyReadouts();
    updateHUD();
  }
  function bodyList() {
    return sim.bodies.map((body, index) => ({
      index, id: body.id !== undefined ? body.id : index, name: bodyDisplayName(body, index),
      mass: Number(body.mass) || 0, color: bodyRGB(body).slice(0, 3), constrained: Boolean(body.constrained),
      x: Number(body.x) || 0, y: Number(body.y) || 0, z: Number(body.z) || 0, visualScale: Number(body.visualScale) || 1
    }));
  }
  function buildBodyRow(index) {
    const item = document.createElement('div');
    item.className = 'body-item'; item.setAttribute('role', 'listitem');
    const row = document.createElement('div');
    row.className = 'body-row';
    const swatch = document.createElement('input');
    swatch.type = 'color'; swatch.className = 'color-input body-swatch'; swatch.setAttribute('aria-label', '天体颜色');
    const name = document.createElement('span'); name.className = 'body-name';
    const tag = document.createElement('span'); tag.className = 'body-tag';
    const selectButton = document.createElement('button');
    selectButton.type = 'button'; selectButton.className = 'row-button'; selectButton.textContent = '编辑';
    const removeButton = document.createElement('button');
    removeButton.type = 'button'; removeButton.className = 'row-button danger'; removeButton.textContent = '删除';
    row.append(swatch, name, tag, selectButton, removeButton);
    item.append(row);
    row.addEventListener('click', event => { if (event.target.closest('button,input')) return; selectBody(index); });
    swatch.addEventListener('input', () => applyBodyColor(index, fromHex(swatch.value)));
    selectButton.addEventListener('click', () => selectBody(bodySelection.index === index ? -1 : index));
    removeButton.addEventListener('click', () => removeStarSafely(index));
    const entry = { item, row, swatch, name, tag, selectButton, removeButton };
    bodyListRows[index] = entry;
    return item;
  }
  function syncBodyEditor() {
    const panel = $('body-editor'), empty = $('body-editor-empty');
    if (!panel) return;
    const body = editorBody(), index = bodySelection.index;
    if (!body) {
      panel.hidden = true;
      if (empty) {
        empty.hidden = false;
        if (panel.parentElement !== empty.parentElement) empty.after(panel);
      }
      lastEditorIndex = -1;
      return;
    }
    const entry = bodyListRows[index];
    if (entry && entry.item && panel.parentElement !== entry.item) entry.item.append(panel);
    panel.hidden = false;
    if (empty) empty.hidden = true;
    const name = $('body-editor-name'), nameInput = $('body-editor-name-input'), tag = $('body-editor-tag'), dot = $('body-editor-dot');
    if (name) name.textContent = bodyDisplayName(body, index);
    if (nameInput && document.activeElement !== nameInput) nameInput.value = bodyDisplayName(body, index);
    if (tag) { tag.textContent = body.constrained ? '行星' : '恒星'; tag.classList.toggle('planet', Boolean(body.constrained)); }
    if (dot) dot.style.backgroundColor = toHex(bodyRGB(body));
    const mass = controls.get('body-mass');
    if (mass) { const limit = massCeiling(index); mass.slider.max = String(limit); mass.numeric.max = String(limit); }
    const changed = lastEditorIndex !== index; lastEditorIndex = index;
    for (const key of BODY_EDIT_KEYS) {
      const control = controls.get(key); if (!control) continue;
      if (!changed && (document.activeElement === control.numeric || document.activeElement === control.slider)) continue;
      control.sync();
    }
    const status = $('body-editor-status');
    if (status) {
      const parts = ['质量 ' + Math.round(Number(body.mass) || 0).toLocaleString('zh-CN'),
        '视觉大小 ' + (Number.isFinite(Number(body.visualScale)) ? Number(body.visualScale) : 1).toFixed(2) + '×'];
      if (!body.constrained) {
        if (body.blackHole) parts.push('黑洞');
        else { const temperature = stellarTemperature(body.mass); parts.push(spectralType(temperature) + ' · ' + Math.round(temperature) + ' K'); }
      }
      status.textContent = parts.join(' · ');
    }
  }
  function syncBodyList() {
    const list = $('body-list');
    if (!list || !Array.isArray(bodyListRows)) return;
    const bodies = sim.bodies;
    // 计数条跟随天体数量：添加 / 删除 / 恢复默认都会立刻反映，不必等下一帧 HUD。
    const chip = $('body-count-chip');
    if (chip) {
      const starCount = bodies.filter(body => !body.constrained).length;
      chip.textContent = starCount + ' + ' + (bodies.length - starCount) + ' BODY';
    }
    if (bodyListRows.length !== bodies.length) {
      const panel = $('body-editor'), empty = $('body-editor-empty');
      if (panel && list.contains(panel)) { if (empty) empty.after(panel); else list.after(panel); }
      bodyListRows.length = 0;
      while (list.firstChild) list.removeChild(list.firstChild);
      for (let i = 0; i < bodies.length; i++) list.append(buildBodyRow(i));
    }
    for (let i = 0; i < bodies.length; i++) {
      const entry = bodyListRows[i]; if (!entry) continue;
      const body = bodies[i];
      if (document.activeElement !== entry.swatch) entry.swatch.value = toHex(bodyRGB(body));
      entry.swatch.disabled = !supportsMember('setBody');
      entry.name.textContent = bodyDisplayName(body, i);
      entry.tag.textContent = body.constrained ? '行星' : '恒星';
      entry.tag.classList.toggle('planet', Boolean(body.constrained));
      const selected = bodySelection.index === i;
      entry.selectButton.textContent = selected ? '收起' : '编辑';
      entry.selectButton.setAttribute('aria-label', (selected ? '收起 ' : '编辑 ') + bodyDisplayName(body, i) + ' 的参数');
      entry.row.classList.toggle('selected', selected);
      entry.selectButton.classList.toggle('selected', selected);
      entry.removeButton.disabled = bodies.length <= 1;
      entry.removeButton.title = bodies.length <= 1 ? '至少保留一个天体' : '删除该天体';
    }
    const status = $('body-list-status');
    if (status) {
      const stars = bodies.filter(body => !body.constrained).length;
      status.textContent = '共 ' + bodies.length + ' 个天体（' + stars + ' 恒星 · ' + (bodies.length - stars) + ' 行星）。';
    }
    syncBodyEditor();
  }
  function applyBodyMass(index, value) {
    const body = sim.bodies[index]; if (!body) return false;
    if (!supportsMember('setBody')) { physicsUnavailable('setBody', '修改天体质量'); return false; }
    const mass = clamp(Number(value), 0, massCeiling(index));
    if (!Number.isFinite(mass)) return false;
    if (index < 4) sim.setProperty(MASS_KEYS[index], mass);
    // 恒星的质量改动会按物理关系重算颜色与视觉大小；黑洞与行星保持原样。
    const stellar = !body.constrained && !body.blackHole;
    const patch = { mass: index < 4 ? sim.properties[MASS_KEYS[index]] : mass };
    if (stellar) {
      patch.color = starColor(mass); patch.visualScale = starVisualScale(mass);
      if (index < COLOR_KEYS.length) sim.setProperty(COLOR_KEYS[index], patch.color);
    }
    try { sim.setBody(index, patch); }
    catch (error) { physicsUnavailable('setBody', '修改天体质量'); return false; }
    syncBodyList(); updateHUD();
    return true;
  }
  function applyBodyColor(index, value) {
    const body = sim.bodies[index]; if (!body) return false;
    const rgb = Array.isArray(value) ? [0, 1, 2].map(i => clamp(Number(value[i]) || 0, 0, 1)) : fromHex(String(value || '#ffffff'));
    if (!supportsMember('setBody')) { physicsUnavailable('setBody', '修改天体颜色'); return false; }
    if (index < 4) sim.setProperty(COLOR_KEYS[index], rgb);
    try { sim.setBody(index, { color: rgb }); } catch (error) { physicsUnavailable('setBody', '修改天体颜色'); return false; }
    syncBodyList();
    return true;
  }
  function applyBodyName(index, value) {
    const body = sim.bodies[index]; if (!body) return false;
    if (!supportsMember('setBody')) { physicsUnavailable('setBody', '修改天体名称'); return false; }
    const name = cleanBodyName(value) || randomBodyName(Boolean(body.constrained));
    try { sim.setBody(index, { name }); } catch (error) { physicsUnavailable('setBody', '修改天体名称'); return false; }
    syncBodyList(); updateHUD(); renderer.render();
    return true;
  }
  // 恒星建模：质量 → 光度 → 半径 → 有效温度 → 黑体颜色与光谱型。
  // 1e6 模拟质量对应 1 太阳质量；光度沿用纪元辐照的同一条律 (m/1e6)^3.5，
  // 半径取主序质量-半径关系 R ∝ M^0.8，温度由 T ∝ L^1/4 / R^1/2 推出。
  const SOLAR_MASS = 1e6, SOLAR_TEFF = 5772, MIN_STELLAR_MASS = SOLAR_MASS * .05;
  const MASS_LUMINOSITY_EXPONENT = 3.5, MASS_RADIUS_EXPONENT = .8;
  const STAR_MASS_RANGE = [6.5e5, 1.8e6];
  function stellarLuminosity(mass) { return Math.pow(Math.max(Number(mass) || 0, MIN_STELLAR_MASS) / SOLAR_MASS, MASS_LUMINOSITY_EXPONENT); }
  function stellarRadius(mass) { return Math.pow(Math.max(Number(mass) || 0, MIN_STELLAR_MASS) / SOLAR_MASS, MASS_RADIUS_EXPONENT); }
  function stellarTemperature(mass) {
    return clamp(SOLAR_TEFF * Math.pow(stellarLuminosity(mass), .25) / Math.sqrt(stellarRadius(mass)), 2400, 40000);
  }
  // 普朗克谱 × CIE 1931 配色函数（Wyman 等 2013 的多高斯拟合）积分出 XYZ，再转 sRGB。
  function cieLobe(lambda, mean, sigmaLow, sigmaHigh) {
    const t = (lambda - mean) / (lambda < mean ? sigmaLow : sigmaHigh);
    return Math.exp(-.5 * t * t);
  }
  function blackbodyRGB(temperature) {
    let X = 0, Y = 0, Z = 0;
    for (let lambda = 380; lambda <= 780; lambda += 5) {
      const metres = lambda * 1e-9;
      const planck = 1 / (Math.pow(metres, 5) * (Math.exp(1.438777e-2 / (metres * temperature)) - 1));
      X += planck * (1.056 * cieLobe(lambda, 599.8, 37.9, 31.0) + .362 * cieLobe(lambda, 442.0, 16.0, 26.7) - .065 * cieLobe(lambda, 501.1, 20.4, 26.2));
      Y += planck * (.821 * cieLobe(lambda, 568.8, 46.9, 40.5) + .286 * cieLobe(lambda, 530.9, 16.3, 31.1));
      Z += planck * (1.217 * cieLobe(lambda, 437.0, 11.8, 36.0) + .681 * cieLobe(lambda, 459.0, 26.0, 13.8));
    }
    const r = Math.max(0, 3.2406 * X - 1.5372 * Y - .4986 * Z);
    const g = Math.max(0, -.9689 * X + 1.8758 * Y + .0415 * Z);
    const b = Math.max(0, .0557 * X - .2040 * Y + 1.0570 * Z);
    const peak = Math.max(r, g, b, 1e-12);
    const encode = value => { const v = value / peak; return v <= .0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - .055; };
    return [encode(r), encode(g), encode(b)];
  }
  const SPECTRAL_CLASSES = [['O', 30000, 50000], ['B', 10000, 30000], ['A', 7500, 10000], ['F', 6000, 7500], ['G', 5200, 6000], ['K', 3700, 5200], ['M', 2400, 3700]];
  function spectralType(temperature) {
    const entry = SPECTRAL_CLASSES.find(([, low]) => temperature >= low) || SPECTRAL_CLASSES[SPECTRAL_CLASSES.length - 1];
    return entry[0] + clamp(Math.round(9 * (entry[2] - temperature) / (entry[2] - entry[1])), 0, 9) + 'V';
  }
  function starVisualScale(mass) { return clamp(stellarRadius(mass), .65, 1.7); }
  function starColor(mass) { return blackbodyRGB(stellarTemperature(mass)); }
  function randomStarMass() {
    const value = STAR_MASS_RANGE[0] * Math.pow(STAR_MASS_RANGE[1] / STAR_MASS_RANGE[0], randomUnit());
    return Math.round(value / 1000) * 1000;
  }
  // 八字周期解与束缚三体构型只在三星等质量时成立：质量差达到 1.2 倍时一分钟内就会并合。
  // 所以自动随机时让演示构型的三颗恒星共用一个质量，只有手动点「随机恒星」才逐颗独立随机。
  const SHARED_MASS_PRESETS = ['figure8', 'bound'];
  function presetSharesMass() {
    return SHARED_MASS_PRESETS.includes(sim.dynamics && sim.dynamics.preset);
  }
  function randomizeStars(uniform = false) {
    if (!supportsMember('setBody')) return;
    const before = sim.bodies.map(body => ({ ...body })), drift = orbitalFrame();
    const oldPotentials = before.map(body => localPotential(body, before));
    const sharedMass = randomStarMass();
    sim.bodies.forEach((body, index) => {
      if (body.constrained) return;
      const mass = uniform ? sharedMass : Math.round(sharedMass * (.8 + randomUnit() * .4) / 1000) * 1000;
      const color = starColor(mass), visualScale = starVisualScale(mass);
      if (index < MASS_KEYS.length) sim.setProperty(MASS_KEYS[index], mass);
      if (index < COLOR_KEYS.length) sim.setProperty(COLOR_KEYS[index], color);
      try { sim.setBody(index, { mass, color, visualScale, blackHole: false }); } catch (error) { /* 只读快照时忽略 */ }
    });
    // Live mass randomisation also matches orbital speed to the changed field.
    // Startup/preset callers reset afterwards; the live button keeps position and motion direction.
    if (!uniform) {
      const velocities = sim.bodies.map((body, i) => {
        if (!(oldPotentials[i] > 0)) return tangentialVelocity(body, body.mass, sim.bodies, { axis: [0, 0, 1] });
        const factor = Math.sqrt(localPotential(body) / oldPotentials[i]);
        return { vx: drift.vx + (before[i].vx - drift.vx) * factor,
          vy: drift.vy + (before[i].vy - drift.vy) * factor, vz: drift.vz + (before[i].vz - drift.vz) * factor };
      });
      const nextFrame = orbitalFrame(sim.bodies.map((body, i) => ({ ...body, ...velocities[i] })));
      sim.bodies.forEach((body, i) => {
        const velocity = velocities[i];
        for (const key of ['vx', 'vy', 'vz']) velocity[key] += drift[key] - nextFrame[key];
        const norm = Math.hypot(velocity.vx, velocity.vy, velocity.vz);
        const limit = sim.properties.relativity ? Math.min(20, sim.properties.lightSpeed * .22) : 20;
        if (norm > limit) for (const key of ['vx', 'vy', 'vz']) velocity[key] *= limit / norm;
        sim.setBody(i, velocity);
      });
    }
  }
  function removeStar(index) {
    const target = Math.round(Number(index));
    if (!Number.isInteger(target) || target < 0 || target >= sim.bodies.length) return false;
    if (sim.bodies.length <= 1) throw new Error('Cannot remove the last remaining body');
    const label = bodyDisplayName(sim.bodies[target], target);
    if (!supportsMember('removeBody')) { physicsUnavailable('removeBody', '删除天体'); return false; }
    // 删除会让后面的天体索引左移：正在拖动的目标要么跟着左移，要么被取消，
    // 绝不能悄悄换成旁边那颗星。
    if (godDrag.active || godDrag.pending) {
      const dragged = godDrag.active ? godDrag.index : godDrag.pending.index;
      if (dragged === target) cancelBodyDrag(false);
      else if (dragged > target) { if (godDrag.active) godDrag.index -= 1; if (godDrag.pending) godDrag.pending.index -= 1; }
    }
    let removed = false;
    try { removed = sim.removeBody(target) === true; } catch (error) { removed = false; }
    if (!removed) { toast('删除失败：至少要保留一个天体'); return false; }
    if (bodySelection.index === target) selectBody(-1);
    else if (bodySelection.index > target) selectBody(bodySelection.index - 1);
    afterBodiesChanged();
    toast('已删除 ' + label);
    return true;
  }
  // UI 路径（列表按钮 / Delete 键）永不抛异常；QA 钩子 removeStar 保持与 physics 一致的抛错语义。
  function removeStarSafely(index) {
    try { removeStar(index); } catch (error) { toast('至少要保留一个天体'); }
  }
  function readAddStarForm() {
    const axis = (id, fallback) => { const input = $(id); const value = input ? Number(input.value) : NaN; return Number.isFinite(value) ? clamp(value, -20, 20) : fallback; };
    return {
      name: $('add-star-name') ? $('add-star-name').value : '',
      count: Number($('add-star-count').value) || 1,
      placement: $('add-star-placement').value,
      velocity: $('add-star-velocity').value,
      type: $('add-star-type').value,
      mass: Number($('add-star-mass').value) || 0,
      color: fromHex($('add-star-color').value),
      coordinates: [axis('add-star-x', 3), axis('add-star-y', 0), axis('add-star-z', 0)],
      speed: [axis('add-star-vx', 0), axis('add-star-vy', 0), axis('add-star-vz', 0)]
    };
  }
  function addStar(options) {
    const input = options && typeof options === 'object' ? options : {};
    const numbers = [input.x, input.y, input.z].map(Number).filter(Number.isFinite);
    const speeds = [input.vx, input.vy, input.vz].map(Number).filter(Number.isFinite);
    const spec = {
      count: input.count !== undefined ? input.count : 1,
      type: input.type !== undefined ? input.type : (input.constrained ? 'planet' : 'star'),
      constrained: input.constrained,
      placement: input.placement !== undefined ? input.placement : (numbers.length ? 'manual' : 'ring'),
      velocity: input.velocity !== undefined ? input.velocity : (speeds.length ? 'manual' : input.circular === false ? 'rest' : 'circular'),
      mass: input.mass !== undefined ? input.mass : 1e5,
      color: input.color !== undefined ? input.color : [.56, .83, 1],
      name: typeof input.name === 'string' ? input.name : undefined,
      coordinates: [Number(input.x) || 0, Number(input.y) || 0, Number(input.z) || 0],
      speed: [Number(input.vx) || 0, Number(input.vy) || 0, Number(input.vz) || 0]
    };
    const created = addBodySpecs(bodySpecs(spec));
    return created.length ? created[0] : -1;
  }
  function syncAddStarFields() {
    const coordinateFields = $('add-star-coordinate-fields'), velocityFields = $('add-star-velocity-fields');
    if (coordinateFields) coordinateFields.hidden = $('add-star-placement').value !== 'manual';
    if (velocityFields) velocityFields.hidden = $('add-star-velocity').value !== 'manual';
  }
  function randomPlanetMass() {
    return Math.max(10, Math.round((100 + randomUnit() * (PLANET_MASS_LIMIT - 100)) / 10) * 10);
  }
  function randomPlanetColor() {
    const base = randomUnit() < .5 ? [.64, .74, .88] : [.86, .76, .64];
    return base.map(value => clamp(value + (randomUnit() - .5) * .10, 0, 1));
  }
  function circularPlanetVelocity(planet, host, axis) {
    const offset = [planet.x - host.x, planet.y - host.y, planet.z - host.z];
    const radius = Math.hypot(...offset);
    const towardHost = sim.computeAcceleration(planet, host), towardPlanet = sim.computeAcceleration(host, planet);
    let speedSquared = radius * Math.hypot(towardHost.x - towardPlanet.x, towardHost.y - towardPlanet.y, towardHost.z - towardPlanet.z);
    if (sim.properties.relativity) {
      const mass = host.mass + planet.mass, eta = host.mass * planet.mass / (mass * mass);
      const potential = sim.effectiveG * mass / radius, c2 = sim.properties.lightSpeed ** 2;
      speedSquared = (speedSquared - 2 * (2 + eta) * potential * potential / c2) / (1 - (1 + 3 * eta) * potential / c2);
    }
    if (!(speedSquared > 0) || !Number.isFinite(speedSquared)) return null;
    let tangent = [axis[1] * offset[2] - axis[2] * offset[1], axis[2] * offset[0] - axis[0] * offset[2], axis[0] * offset[1] - axis[1] * offset[0]];
    if (Math.hypot(...tangent) < 1e-8) tangent = Math.abs(offset[0]) < radius * .9 ? [0, -offset[2], offset[1]] : [-offset[1], offset[0], 0];
    const factor = Math.sqrt(speedSquared) / Math.hypot(...tangent);
    const velocity = { vx: host.vx + tangent[0] * factor, vy: host.vy + tangent[1] * factor, vz: host.vz + tangent[2] * factor };
    if (Object.values(velocity).some(value => !Number.isFinite(value) || Math.abs(value) > 20)) return null;
    if (sim.properties.relativity && Math.hypot(...Object.values(velocity)) > sim.properties.lightSpeed * .22) return null;
    return velocity;
  }
  function placeOrbitingPlanets(planets, host, stars, placement, axis) {
    const taken = sim.bodies.concat(stars);
    const nearestStar = taken.filter(body => body !== host && !body.constrained && body.mass > 0)
      .reduce((distance, body) => Math.min(distance, Math.hypot(body.x - host.x, body.y - host.y, body.z - host.z)
        * Math.cbrt(host.mass / (3 * body.mass))), Infinity);
    for (const planet of planets) {
      const minimum = Math.max(.35, sim.properties.ras * sim.properties.kSoft * 1.05,
        sim.spawnClearance(planet, host),
        sim.properties.relativity ? 50 * sim.effectiveG * (host.mass + planet.mass) / sim.properties.lightSpeed ** 2 : 0);
      const maximum = Math.max(minimum * 1.5, Math.min(1.4, nearestStar * .45));
      let best = null, bestGap = -Infinity;
      for (let attempt = 0; attempt < 128; attempt++) {
        const phase = attempt < 64 ? randomUnit() * Math.PI * 2 : attempt * 2.39996322973;
        const depth = placement === 'ring' ? 0 : ((attempt < 64 ? randomUnit() : attempt * .41421356237 % 1) - .5) * 1.2;
        const fraction = attempt < 64 ? randomUnit() : attempt * .61803398875 % 1;
        const radius = minimum + fraction * (maximum - minimum), flat = Math.sqrt(1 - depth * depth);
        const point = { ...planet, x: host.x + Math.cos(phase) * flat * radius, y: host.y + Math.sin(phase) * flat * radius, z: host.z + depth * radius };
        if (Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) > 20) continue;
        let gap = Infinity;
        for (const other of taken) {
          // 恒星按潮汐安全距离让开，行星之间保持原有的接触余量。
          const clearance = other.constrained
            ? Math.max(.12, 2.5 * (sim.bodyCollisionRadius(point) + sim.bodyCollisionRadius(other)))
            : sim.spawnClearance(planet, other);
          gap = Math.min(gap, Math.hypot(point.x - other.x, point.y - other.y, point.z - other.z) - clearance);
        }
        if (gap < 0 || gap <= bestGap) continue;
        const velocity = circularPlanetVelocity(point, host, axis);
        if (!velocity) continue;
        best = { ...point, ...velocity }; bestGap = gap;
      }
      if (!best) return false;
      Object.assign(planet, best); taken.push(planet);
    }
    return true;
  }
  function readRandomAddForm() {
    const countValue = $('random-star-count') ? Number($('random-star-count').value) : 3;
    return {
      count: clamp(Math.round(Number.isFinite(countValue) ? countValue : 3), 1, 16),
      type: $('random-star-type') ? $('random-star-type').value : 'mixed',
      placement: $('random-star-placement') ? $('random-star-placement').value : 'random'
    };
  }
  function addRandomBodies() {
    const form = readRandomAddForm();
    form.count = Math.min(form.count, 64 - sim.bodies.length);
    if (form.count <= 0) { toast('天体数量已达 64 个上限'); return []; }
    const planetFlags = Array.from({ length: form.count }, (_, i) => form.type === 'planet' || (form.type === 'mixed' && i % 2 === 1));
    const points = randomPositions(form.count, form.placement, planetFlags);
    const specs = [];
    const reservedNames = new Set(sim.bodies.map(body => body.name));
    const starCount = form.type === 'planet' ? 0 : form.type === 'mixed' ? Math.ceil(form.count / 2) : form.count;
    const stellarMass = sim.bodies.reduce((sum, body) => sum + (body.constrained ? 0 : body.mass), 0);
    const budget = stellarMass > 0 ? Math.min(3e6, stellarMass * .32) : randomStarMass() * Math.max(1, starCount);
    const weights = Array.from({ length: starCount }, () => .75 + randomUnit() * .5);
    const weightTotal = weights.reduce((sum, value) => sum + value, 0);
    let starIndex = 0;
    for (let i = 0; i < form.count; i++) {
      const type = form.type === 'mixed' ? (i % 2 ? 'planet' : 'star') : form.type;
      const constrained = type === 'planet';
      const point = points[i] || ringPoint(i, form.count);
      const mass = constrained ? randomPlanetMass() : Math.max(1, Math.round(budget * weights[starIndex++] / weightTotal));
      const color = constrained ? randomPlanetColor() : starColor(mass);
      specs.push({ ...point, mass, color, constrained, name: randomBodyName(constrained, reservedNames),
        visualScale: constrained ? .7 + randomUnit() * .5 : starVisualScale(mass) });
    }
    // Shared circulation with individual inclinations and inward bias gives glancing passes.
    const axis = form.placement === 'ring' ? [0, 0, 1] : [(randomUnit() - .5) * .5, (randomUnit() - .5) * .5, 1];
    const sources = sim.bodies.concat(specs);
    const drift = orbitalFrame();
    for (const spec of specs) Object.assign(spec, { vx: drift.vx, vy: drift.vy, vz: drift.vz });
    const stars = specs.filter(spec => !spec.constrained), planets = specs.filter(spec => spec.constrained);
    const velocities = stars.map(spec => {
      const localAxis = form.placement === 'ring' ? axis : [axis[0] + (randomUnit() - .5) * .3, axis[1] + (randomUnit() - .5) * .3, 1];
      return tangentialVelocity(spec, spec.mass, sources, {
        axis: localAxis, factor: 1.08 + randomUnit() * .10,
        radial: -.22 - randomUnit() * .18
      });
    });
    stars.forEach((spec, i) => Object.assign(spec, velocities[i]));
    let host = null;
    if (planets.length) {
      const hosts = sim.bodies.concat(stars).filter(body => !body.constrained && !body.blackHole && !body.held && body.mass > 0);
      if (!hosts.length) { toast('请先添加一颗有质量的恒星，作为行星的主星'); return []; }
      host = hosts[Math.floor(randomUnit() * hosts.length)];
      if (!placeOrbitingPlanets(planets, host, stars, form.placement, axis)) {
        toast('当前主星周围无法安排圆轨道，请调整星体间距或模拟光速后重试'); return [];
      }
    }
    if (!specs.length) { toast('随机生成失败：请检查物理模块状态'); return; }
    const created = addBodySpecs(specs);
    if (!created.length) { toast('随机生成失败：请检查物理模块状态'); return; }
    view.autoFrame = true; if ($('autoFrame')) $('autoFrame').checked = true; renderer.fit();
    setAddStarFormOpen(false);
    selectBody(created[0]);
    renderer.render();
    const label = form.type === 'mixed' ? '混合天体' : form.type === 'planet' ? '行星（受约束）' : '恒星';
    toast('已随机生成 ' + created.length + ' 个天体（' + label + '）' + (host ? '，行星主星为 ' + host.name : ''));
    return created;
  }
  function syncBodyControlsAvailability() {
    const count = sim.bodies.length;
    const writable = Boolean(editorBody()) && supportsMember('setBody');
    for (const key of BODY_EDIT_KEYS) {
      const control = controls.get(key);
      if (control && control.slider && control.numeric) { control.slider.disabled = !writable; control.numeric.disabled = !writable; }
    }
    const nameInput = $('body-editor-name-input');
    if (nameInput) nameInput.disabled = !writable;
    for (let i = 0; i < 4; i++) {
      for (const axis of ['x', 'y', 'z']) {
        const positionControl = controls.get('initial-' + (i + 1) + '-' + axis);
        if (positionControl && positionControl.slider && positionControl.numeric) { positionControl.slider.disabled = count !== 4; positionControl.numeric.disabled = count !== 4; }
      }
    }
    for (const entry of bodyListRows) if (entry && entry.swatch) entry.swatch.disabled = !supportsMember('setBody');
    const editable = count === 4;
    for (const id of ['randomize-positions', 'apply-positions', 'restore-positions', 'position-mode']) {
      const element = $(id); if (element) element.disabled = !editable;
    }
  }
  function syncRelativityControls() {
    const toggle = $('relativity');
    const supported = Number.isFinite(Number(sim.properties.relativity));
    if (toggle) { toggle.checked = supported ? Boolean(sim.properties.relativity) : false; toggle.disabled = !supported; }
    const control = controls.get('lightSpeed');
    if (control && control.sync) control.sync();
  }
  function setRelativity(enabled) {
    if (!Number.isFinite(Number(sim.properties.relativity))) { physicsUnavailable('property:relativity', '相对论开关'); return false; }
    try { sim.setProperty('relativity', Boolean(enabled)); } catch (error) { physicsUnavailable('property:relativity', '相对论开关'); return false; }
    if (Boolean(sim.properties.relativity) !== Boolean(enabled)) { physicsUnavailable('property:relativity', '相对论开关'); return false; }
    syncRelativityControls(); updateHUD();
    return Boolean(sim.properties.relativity);
  }
  function setLightSpeed(value) {
    if (!Number.isFinite(Number(sim.properties.lightSpeed))) { physicsUnavailable('property:lightSpeed', '模拟光速'); return null; }
    const speed = clamp(Number(value), LIGHT_SPEED_RANGE[0], LIGHT_SPEED_RANGE[1]);
    if (!Number.isFinite(speed)) return null;
    try { sim.setProperty('lightSpeed', speed); } catch (error) { physicsUnavailable('property:lightSpeed', '模拟光速'); return null; }
    const stored = Number(sim.properties.lightSpeed);
    if (!Number.isFinite(stored)) { physicsUnavailable('property:lightSpeed', '模拟光速'); return null; }
    syncRelativityControls(); updateHUD();
    return stored;
  }
  function createLogScaleControl(parent, config) {
    const key = config.key, minimum = config.min, maximum = config.max;
    const wrapper = document.createElement('div'); wrapper.className = 'slider-control log-control';
    const top = document.createElement('div'); top.className = 'control-top';
    const label = document.createElement('label'); label.className = 'control-label'; label.htmlFor = key;
    const text = document.createElement('span'); text.textContent = config.label;
    const code = document.createElement('code'); code.textContent = key;
    label.append(text, code);
    const numeric = document.createElement('input');
    numeric.type = 'number'; numeric.className = 'number-input'; numeric.id = key + '-number';
    numeric.min = String(minimum); numeric.max = String(maximum); numeric.step = 'any';
    numeric.setAttribute('aria-label', config.label + '数值');
    const slider = document.createElement('input');
    slider.type = 'range'; slider.id = key; slider.min = '0'; slider.max = '1'; slider.step = '.001';
    slider.setAttribute('aria-label', config.label + '（对数刻度）');
    top.append(label, numeric);
    const limits = document.createElement('div'); limits.className = 'slider-limits';
    const low = document.createElement('span'); low.textContent = compactNumber(minimum);
    const high = document.createElement('span'); high.textContent = compactNumber(maximum);
    limits.append(low, high);
    wrapper.append(top, slider, limits);
    parent.append(wrapper);
    const toSlider = value => clamp(Math.log(clamp(value, minimum, maximum) / minimum) / Math.log(maximum / minimum), 0, 1);
    const fromSlider = position => minimum * Math.pow(maximum / minimum, clamp(position, 0, 1));
    const supported = () => Number.isFinite(Number(sim.properties[key]));
    const sync = () => {
      const value = Number(sim.properties[key]);
      const useable = Number.isFinite(value);
      const safe = useable ? clamp(value, minimum, maximum) : LIGHT_SPEED_DEFAULT;
      slider.value = String(toSlider(safe));
      numeric.value = useable ? String(Number(safe.toPrecision(4))) : '';
      slider.disabled = !useable; numeric.disabled = !useable;
      paintRange(slider);
    };
    const apply = value => {
      if (!supported()) { physicsUnavailable('property:' + key, config.label); sync(); return; }
      if (!Number.isFinite(value)) { sync(); return; }
      try { sim.setProperty(key, clamp(value, minimum, maximum)); } catch (error) { physicsUnavailable('property:' + key, config.label); sync(); return; }
      sync(); updateHUD();
    };
    slider.addEventListener('input', () => apply(fromSlider(Number(slider.value))));
    numeric.addEventListener('change', () => apply(numeric.value === '' ? NaN : Number(numeric.value)));
    numeric.addEventListener('keydown', event => { if (event.key === 'Enter') { apply(numeric.value === '' ? NaN : Number(numeric.value)); numeric.blur(); } });
    numeric.addEventListener('blur', () => sync());
    controls.set(key, { sync, get: () => sim.properties[key], set: value => sim.setProperty(key, value), slider, numeric });
    sync();
  }
  function updateBodyReadouts() {
    const ratio = Number(sim.maxSpeedOverC);
    const valid = Number.isFinite(ratio);
    const warn = valid && ratio > MAX_SPEED_WARNING;
    const output = $('max-speed-over-c');
    if (output) {
      output.textContent = valid ? (ratio >= 1 ? ratio.toFixed(2) : ratio.toFixed(3)) : '—';
      output.classList.toggle('warn', warn);
    }
    const note = $('max-speed-over-c-note');
    if (note) {
      note.textContent = !valid ? '物理模块未提供 v/c 诊断（maxSpeedOverC），等待 v4' : warn ? 'v/c > 0.3：1PN 前提 v ≪ c 已被破坏' : '低速区：1PN 近似适用';
      note.classList.toggle('warn', warn);
    }
    const toggle = $('relativity');
    if (toggle) toggle.checked = Boolean(sim.properties.relativity);
    syncBodyList();
  }

  /* ================================================================== */
  /* 上帝之手：选择 / 拖拽 / 以速度释放                                   */
  /* ================================================================== */
  function canvasPoint(event) {
    const bounds = canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }
  function selectedIndex() { return bodySelection.index; }
  // 坐标卡已改为画布内的悬停标注；这里只在退出观测时清掉悬停状态。
  function clearHover() { renderer.setHover(-1); canvas.classList.remove('body-hover'); }
  function selectBody(index) {
    const next = Number.isInteger(index) && index >= 0 && index < sim.bodies.length ? index : -1;
    bodySelection.index = next;
    renderer.selectedIndex = next;
    syncBodyList(); syncBodyControlsAvailability();
    return next;
  }
  // 视图只跟随恒星质心；行星的移动不改变视中心，恒星的贡献为 m/M。
  // 于是天体的屏幕位移只有世界位移的 (1 - m/M) 倍。这里把除数补回来。
  // 当 m/M ≥ 0.85（例如只剩一颗星）时质心几乎就是这颗星，补偿再也追不上指针，
  // 退化为绝对定位：天体落到指针反投影出的世界点上，视图跟着质心走，指针追踪会变钝。
  function dragGain(index) {
    const share = renderer.getViewCenterWeight(index);
    return share < .85 ? 1 / (1 - share) : 1;
  }
  // 指针意图的世界位置：把屏幕目标点按天体当前深度反投影回世界坐标，再按质心补偿放大增量。
  function dragTarget(index, desired, gain) {
    const body = sim.bodies[index];
    const screen = renderer.bodyScreen(index);
    if (!body || !screen) return null;
    const center = renderer.getViewCenter();
    const world = renderer.unproject(desired.x, desired.y, screen.depth);
    if (!world) return null;
    const dx = world.x - (body.x - center.x), dy = world.y - (body.y - center.y), dz = world.z - (body.z - center.z);
    return { x: body.x + dx * gain, y: body.y + dy * gain, z: body.z + dz * gain };
  }
  function writeBodyPosition(index, target) {
    try {
      sim.setBody(index, { x: clamp(target.x, -20, 20), y: clamp(target.y, -20, 20), z: clamp(target.z, -20, 20) });
      return true;
    } catch (error) { physicsUnavailable('setBody', '拖拽天体'); cancelBodyDrag(false); return false; }
  }
  // 中-4：相对论开启时不能把天体甩到 v > c，释放速度上夹到 min(20, 0.9c)。
  function releaseSpeedLimit() {
    let limit = RELEASE_SPEED_LIMIT;
    const properties = sim.properties || {};
    if (properties.relativity === true) {
      const light = Number(properties.lightSpeed);
      if (Number.isFinite(light) && light > 0) limit = Math.min(limit, light * .9);
    }
    return limit;
  }
  // 高-3：重建场景或改变天体数组之前调用。结束拖拽，并清掉物理模块 reset()
  // 不会清理的 held 标记，否则会留下永远冻结的天体。
  function clearDragState() {
    if (godDrag.pending || godDrag.active) cancelBodyDrag(false);
    if (!supportsMember('holdBody')) return;
    for (let i = 0; i < sim.bodies.length; i++) {
      const body = sim.bodies[i];
      if (!body || !body.held) continue;
      try { sim.holdBody(i, false); } catch (error) { /* 物理模块拒绝时保持原状 */ }
    }
  }
  // 中-5：采样记录"指针意图"的世界位置（未 clamp），顶到 ±20 边界后继续甩
  // 仍然是手的速度，而不是被夹住后的零位移。
  function pushDragSample(intended) {
    const body = sim.bodies[godDrag.index];
    if (!body || !godDrag.last) return;
    const world = intended || { x: body.x, y: body.y, z: body.z };
    godDrag.samples.push({ t: performance.now(), x: godDrag.last.x, y: godDrag.last.y, wx: world.x, wy: world.y, wz: world.z });
    if (godDrag.samples.length > SAMPLE_LIMIT) godDrag.samples.splice(0, godDrag.samples.length - SAMPLE_LIMIT);
  }
  // While the scene is paused no simulation time elapses, so a paused grab would otherwise
  // always throw at exactly zero speed. The configured time multiplier is used as the
  // reference instead, so a paused throw is scaled by the same clock the integrator uses.
  function dragSpeedMultiplier() {
    const value = Number(settings.speed);
    return Number.isFinite(value) && value > 0 ? clamp(value, .01, 1000) : 1;
  }
  // 中-6：只使用距松手时刻 ≤ VELOCITY_WINDOW_MS 的采样，且 endBodyDrag 会在松手时补一个
  // 采样，于是"甩一下→停住→松手"窗口里只剩停住后的点（速度 0），"甩出去立刻松手"仍拿到整段甩动。
  function dragWindow(windowMs) {
    const limit = Number.isFinite(windowMs) ? windowMs : VELOCITY_WINDOW_MS;
    const newest = godDrag.samples.length ? godDrag.samples[godDrag.samples.length - 1] : null;
    if (!newest) return null;
    const recent = godDrag.samples.filter(sample => newest.t - sample.t <= limit);
    if (recent.length < 2) return null;
    const first = recent[0], last = recent[recent.length - 1];
    const wallSeconds = (last.t - first.t) / 1000;
    if (!(wallSeconds > 1e-6)) return null;
    const speed = dragSpeedMultiplier();
    const simSeconds = TIME_SCALE * wallSeconds * speed;
    const worldDelta = { x: last.wx - first.wx, y: last.wy - first.wy, z: last.wz - first.wz };
    const bound = releaseSpeedLimit();
    const limitSpeed = value => clamp(value, -bound, bound);
    const velocity = simSeconds > 1e-6
      ? { vx: limitSpeed(worldDelta.x / simSeconds), vy: limitSpeed(worldDelta.y / simSeconds), vz: limitSpeed(worldDelta.z / simSeconds) }
      : { vx: 0, vy: 0, vz: 0 };
    return { wallSeconds, simSeconds, worldDelta, velocity, speed };
  }
  function beginBodyDrag(index, point, pointerId) {
    const body = sim.bodies[index];
    if (!body) return false;
    if (!supportsMember('holdBody')) { physicsUnavailable('holdBody', '拖拽天体'); return false; }
    try { sim.holdBody(index, true); } catch (error) { physicsUnavailable('holdBody', '拖拽天体'); return false; }
    godDrag.active = true; godDrag.pending = null; godDrag.index = index; godDrag.pointerId = pointerId;
    godDrag.last = { x: point.x, y: point.y };
    // 抓取时天体未必正好在指针下：保留这段屏幕偏移，拖动中天体才不会跳到指针中心。
    const screen = renderer.bodyScreen(index);
    godDrag.screenOffset = screen ? { x: screen.x - point.x, y: screen.y - point.y } : { x: 0, y: 0 };
    godDrag.lastIntended = null;
    godDrag.samples = []; godDrag.path = [];
    selectBody(index);
    canvas.classList.add('body-drag'); canvas.classList.remove('body-hover');
    pushDragSample();
    return true;
  }
  function moveBodyDrag(point) {
    const body = sim.bodies[godDrag.index];
    if (!body || !godDrag.last) return false;
    if (!supportsMember('setBody')) { physicsUnavailable('setBody', '拖拽天体'); cancelBodyDrag(false); return false; }
    const gain = dragGain(godDrag.index);
    const desired = { x: point.x + godDrag.screenOffset.x, y: point.y + godDrag.screenOffset.y };
    let intended = dragTarget(godDrag.index, desired, gain);
    if (!intended) return false;
    if (!writeBodyPosition(godDrag.index, intended)) return false;
    // 第二遍：位置一变深度也变，再收敛一次，屏幕位置才真正贴住指针。
    const refined = dragTarget(godDrag.index, desired, gain);
    if (refined && writeBodyPosition(godDrag.index, refined)) intended = refined;
    godDrag.last = { x: point.x, y: point.y };
    godDrag.lastIntended = intended;
    pushDragSample(intended);
    const moved = sim.bodies[godDrag.index] || intended;
    godDrag.path.push({ x: moved.x, y: moved.y, z: moved.z });
    if (godDrag.path.length > 90) godDrag.path.shift();
    renderer.dragPath = godDrag.path;
    renderer.dragCursor = { x: point.x, y: point.y };
    return true;
  }
  function endBodyDrag() {
    if (!godDrag.active) return null;
    const index = godDrag.index;
    // 松手时刻补一个采样：速度窗口以松手时刻为准，而不是最后一次 pointermove。
    pushDragSample(godDrag.lastIntended);
    const info = dragWindow();
    const velocity = info ? info.velocity : { vx: 0, vy: 0, vz: 0 };
    godDrag.velocity = { vx: velocity.vx, vy: velocity.vy, vz: velocity.vz };
    godDrag.release = {
      index, velocity: { vx: velocity.vx, vy: velocity.vy, vz: velocity.vz },
      worldDelta: info ? info.worldDelta : { x: 0, y: 0, z: 0 },
      wallSeconds: info ? info.wallSeconds : 0, simSeconds: info ? info.simSeconds : 0,
      speed: dragSpeedMultiplier()
    };
    godDrag.active = false; godDrag.pointerId = null; godDrag.samples = []; godDrag.path = []; godDrag.lastIntended = null;
    renderer.dragPath = []; renderer.dragCursor = null;
    canvas.classList.remove('body-drag');
    if (sim.bodies[index]) {
      if (!supportsMember('releaseBody')) physicsUnavailable('releaseBody', '投掷天体');
      else { try { sim.releaseBody(index, velocity); } catch (error) { physicsUnavailable('releaseBody', '投掷天体'); } }
    }
    updateHUD();
    return { vx: velocity.vx, vy: velocity.vy, vz: velocity.vz };
  }
  function cancelBodyDrag(restorePointer) {
    if (godDrag.pending) {
      if (restorePointer) pointers.set(godDrag.pending.pointerId, { x: godDrag.pending.clientX, y: godDrag.pending.clientY });
      godDrag.pending = null; canvas.classList.remove('body-hover');
    }
    if (godDrag.active) {
      if (restorePointer && godDrag.lastClient) pointers.set(godDrag.pointerId, { x: godDrag.lastClient.x, y: godDrag.lastClient.y });
      if (sim.bodies[godDrag.index]) sim.holdBody(godDrag.index, false);
      godDrag.active = false; godDrag.pointerId = null; godDrag.samples = []; godDrag.path = []; godDrag.lastIntended = null;
      renderer.dragPath = []; renderer.dragCursor = null;
      canvas.classList.remove('body-drag');
    }
  }
  const godHand = {
    pick(x, y) { return renderer.pick(Number(x), Number(y)); },
    beginDrag(x, y) { const index = renderer.pick(Number(x), Number(y)); return index >= 0 ? beginBodyDrag(index, { x: Number(x), y: Number(y) }, 'qa') : false; },
    moveDrag(x, y) { return godDrag.active ? moveBodyDrag({ x: Number(x), y: Number(y) }) : false; },
    endDrag() { return endBodyDrag(); },
    isDragging() { return godDrag.active; },
    dragVelocity() { return { vx: godDrag.velocity.vx, vy: godDrag.velocity.vy, vz: godDrag.velocity.vz }; },
    isPending() { return Boolean(godDrag.pending); },
    lastRelease() { return godDrag.release ? JSON.parse(JSON.stringify(godDrag.release)) : null; },
    history() { return godDrag.samples.map(sample => ({ t: sample.t, x: sample.x, y: sample.y, wx: sample.wx, wy: sample.wy, wz: sample.wz })); }
  };

  /* ================================================================== */
  /* 物理模块 API 审计：缺什么就报告什么，绝不模拟物理语义                 */
  /* ================================================================== */
  function auditPhysicsAPI(simulation) {
    const members = ['addBody', 'addBodies', 'removeBody', 'setBody', 'holdBody', 'releaseBody', 'resetToDefaultBodies'];
    const missing = [];
    for (const member of members) if (typeof simulation[member] !== 'function') missing.push(member);
    for (const key of ['relativity', 'lightSpeed']) if (!Number.isFinite(Number(simulation.properties && simulation.properties[key]))) missing.push('property:' + key);
    if (!Number.isInteger(simulation.bodyCount)) missing.push('bodyCount');
    const roles = simulation.roles;
    if (!(roles && Array.isArray(roles.starIndices) && roles.starIndices.length)) missing.push('roles');
    if (!Number.isFinite(Number(simulation.maxSpeedOverC))) missing.push('maxSpeedOverC');
    const audit = { missing, native: missing.length === 0, warned: {} };
    audit.warnOnce = message => {
      if (audit.warned[message]) return;
      audit.warned[message] = true;
      if (typeof console !== 'undefined' && console.warn) console.warn(message);
    };
    if (missing.length) {
      audit.warnOnce('[three-body] physics.js 缺少冻结 API：' + missing.join(', '));
      audit.warnOnce('[three-body] 相关界面保持可见但会明确报错；此处不做任何等效模拟，等待物理模块 v4。');
    } else {
      audit.warnOnce('[three-body] physics.js 冻结 API 完整，全部功能原生可用。');
    }
    return audit;
  }
  function supportsMember(member) {
    return compat ? compat.missing.indexOf(member) < 0 : typeof sim[member] === 'function';
  }
  function physicsUnavailable(member, label) {
    const message = '[three-body] 缺少 physics.js 的 ' + member + '（' + label + '）：操作已取消，不做等效模拟。';
    if (compat && compat.warnOnce) compat.warnOnce(message);
    else if (typeof console !== 'undefined' && console.warn) console.warn(message);
    toast(label + '不可用：物理模块缺少 ' + member);
    return false;
  }

  /* ================================================================== */
  /* 解释标记 ?：悬停或点击查看，正文保留在 .help-copy 中                   */
  /* ================================================================== */
  function helpCopyFor(dot) {
    const wrap = dot.closest('.help');
    const copy = wrap ? wrap.querySelector('.help-copy') : null;
    return copy ? copy.innerHTML : '';
  }

  function placeHelpTip(dot) {
    if (!helpTip || !dot) return;
    helpTip.hidden = false;
    helpTip.style.visibility = 'hidden';
    const rect = dot.getBoundingClientRect();
    const width = helpTip.offsetWidth;
    const height = helpTip.offsetHeight;
    const margin = 8;
    let left = rect.left + rect.width / 2 - width / 2;
    left = clamp(left, margin, Math.max(margin, window.innerWidth - width - margin));
    let top = rect.top - height - 7;
    if (top < margin) top = rect.bottom + 7;
    top = clamp(top, margin, Math.max(margin, window.innerHeight - height - margin));
    const panel = dot.closest('#panel');
    if (panel) {
      const panelRect = panel.getBoundingClientRect();
      const beside = panelRect.left - width - 12;
      if (beside >= margin) { left = beside; top = clamp(rect.top + rect.height / 2 - height / 2, margin, Math.max(margin, window.innerHeight - height - margin)); }
    }
    helpTip.style.left = Math.round(left) + 'px';
    helpTip.style.top = Math.round(top) + 'px';
    helpTip.style.visibility = 'visible';
  }

  function showHelp(dot, pinned) {
    if (!helpTip || !dot) return;
    clearTimeout(helpCloseTimer); helpCloseTimer = 0;
    if (helpActive && helpActive !== dot) hideHelp(helpActive);
    const copy = helpCopyFor(dot);
    if (!copy) return;
    helpActive = dot;
    helpPinned = Boolean(pinned);
    helpTip.innerHTML = copy;
    helpTip.hidden = false;
    dot.setAttribute('aria-expanded', 'true');
    dot.setAttribute('aria-describedby', 'help-tip');
    placeHelpTip(dot);
  }

  function hideHelp(dot) {
    const target = dot || helpActive;
    clearTimeout(helpCloseTimer); helpCloseTimer = 0;
    if (!target || target !== helpActive) return;
    if (helpTip) {
      helpTip.hidden = true;
      helpTip.innerHTML = '';
      helpTip.style.visibility = '';
    }
    target.setAttribute('aria-expanded', 'false');
    target.removeAttribute('aria-describedby');
    helpActive = null;
    helpPinned = false;
  }

  function scheduleHideHelp(dot) {
    clearTimeout(helpCloseTimer);
    helpCloseTimer = setTimeout(() => {
      helpCloseTimer = 0;
      if (helpPinned || helpActive !== dot) return;
      hideHelp(dot);
    }, 160);
  }

  function initHelpTips() {
    if (helpTip || !document.body) return;
    helpTip = document.createElement('div');
    helpTip.id = 'help-tip';
    helpTip.className = 'help-tip';
    helpTip.setAttribute('role', 'tooltip');
    helpTip.hidden = true;
    document.body.append(helpTip);
    helpTip.addEventListener('mouseenter', () => { clearTimeout(helpCloseTimer); helpCloseTimer = 0; });
    helpTip.addEventListener('mouseleave', () => { if (helpActive) scheduleHideHelp(helpActive); });

    for (const dot of document.querySelectorAll('.help-dot')) {
      dot.addEventListener('mouseenter', () => { if (!helpPinned) showHelp(dot, false); });
      dot.addEventListener('mouseleave', () => { if (helpActive === dot) scheduleHideHelp(dot); });
      dot.addEventListener('focus', () => { if (!helpPinned) showHelp(dot, false); });
      dot.addEventListener('blur', () => { if (helpActive === dot) scheduleHideHelp(dot); });
      dot.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (helpPinned && helpActive === dot) hideHelp(dot);
        else showHelp(dot, true);
      });
    }

    document.addEventListener('pointerdown', event => {
      if (!helpActive) return;
      if (!(event.target instanceof Element)) return;
      if (event.target.closest('.help-dot') || event.target.closest('#help-tip')) return;
      hideHelp();
    }, true);

    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !helpActive) return;
      hideHelp();
      event.stopPropagation();
    });

    window.addEventListener('resize', () => { if (helpActive) placeHelpTip(helpActive); });
    document.addEventListener('scroll', () => { if (helpActive) placeHelpTip(helpActive); }, true);
  }

  /* ================================================================== */
  /* 面板接线                                                            */
  /* ================================================================== */
  const addStarFormElement = $('add-star-form');
  const addStarToggleButton = $('toggle-add-star');
  const addStarToggleLabel = $('add-star-toggle-label');
  const addModeManual = $('add-mode-manual'), addModeRandom = $('add-mode-random');
  const addStarManual = $('add-star-manual'), addStarRandom = $('add-star-random');
  function setAddStarMode(mode) {
    const random = mode === 'random';
    if (addStarManual) addStarManual.hidden = random;
    if (addStarRandom) addStarRandom.hidden = !random;
    if (addModeManual) {
      addModeManual.setAttribute('aria-selected', String(!random));
      addModeManual.tabIndex = random ? -1 : 0;
    }
    if (addModeRandom) {
      addModeRandom.setAttribute('aria-selected', String(random));
      addModeRandom.tabIndex = random ? 0 : -1;
    }
  }
  function setAddStarFormOpen(open) {
    if (!addStarFormElement) return;
    addStarFormElement.hidden = !open;
    if (addStarToggleButton) addStarToggleButton.setAttribute('aria-expanded', String(open));
    if (addStarToggleLabel) addStarToggleLabel.textContent = open ? '收起添加' : '添加天体';
    if (open) setAddStarMode('manual');
  }
  if (addStarToggleButton) addStarToggleButton.addEventListener('click', () => setAddStarFormOpen(addStarFormElement.hidden));
  if (addModeManual) addModeManual.addEventListener('click', () => setAddStarMode('manual'));
  if (addModeRandom) addModeRandom.addEventListener('click', () => setAddStarMode('random'));
  if ($('cancel-add-star')) $('cancel-add-star').addEventListener('click', () => {
    setAddStarFormOpen(false);
    if (addStarToggleButton) addStarToggleButton.focus();
  });
  if ($('cancel-random-add-star')) $('cancel-random-add-star').addEventListener('click', () => {
    setAddStarFormOpen(false);
    if (addStarToggleButton) addStarToggleButton.focus();
  });
  if ($('random-add-star')) $('random-add-star').addEventListener('click', addRandomBodies);
  const bodyNameInput = $('body-editor-name-input');
  if (bodyNameInput) {
    bodyNameInput.addEventListener('change', () => {
      if (!editorBody()) return;
      applyBodyName(bodySelection.index, bodyNameInput.value);
    });
    bodyNameInput.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      bodyNameInput.blur();
    });
    bodyNameInput.addEventListener('blur', () => syncBodyEditor());
  }
  if ($('randomize-stars')) $('randomize-stars').addEventListener('click', () => {
    randomizeStars(); syncAllControls(); renderer.render();
    toast('已重新随机恒星质量，并按物理关系重算色温、颜色与大小');
  });
  if ($('add-star')) $('add-star').addEventListener('click', () => {
    const spec = readAddStarForm();
    const created = addBodySpecs(bodySpecs(spec));
    if (!created.length) { toast('添加失败：请检查数量与物理模块状态'); return; }
    setAddStarFormOpen(false);
    if ($('add-star-name')) $('add-star-name').value = '';
    selectBody(created[0]);
    renderer.render();
    toast('已添加 ' + created.length + ' 个天体（' + (spec.type === 'planet' ? '行星（受约束）' : '恒星') + '）');
  });
  if ($('add-star-placement')) { $('add-star-placement').addEventListener('change', syncAddStarFields); syncAddStarFields(); }
  if ($('add-star-velocity')) $('add-star-velocity').addEventListener('change', syncAddStarFields);
  if ($('restore-default-bodies')) $('restore-default-bodies').addEventListener('click', () => {
    if (!supportsMember('resetToDefaultBodies')) { physicsUnavailable('resetToDefaultBodies', '恢复默认四体'); return; }
    setAddStarFormOpen(false);
    clearDragState();
    sim.resetToDefaultBodies();
    nameDefaultBodies();
    randomizeStars(presetSharesMass());
    sim.reset(); renderer.clearCollisionEffects();
    epochTracker.reset(); epochTracker.observe(sim.bodies, 0, sim.roles);
    accumulator = 0; previousTime = null;
    selectBody(-1);
    syncAllControls(); syncBodyList(); syncBodyControlsAvailability(); syncInitialControls();
    renderer.fit(); renderer.render();
    toast('已恢复三颗恒星与一颗行星，并为它们生成新名字');
  });
  if ($('relativity')) $('relativity').addEventListener('change', () => { if (setRelativity($('relativity').checked) === false) $('relativity').checked = false; });
  if ($('relativity-controls')) createLogScaleControl($('relativity-controls'), { key: 'lightSpeed', label: '模拟光速 c', min: LIGHT_SPEED_RANGE[0], max: LIGHT_SPEED_RANGE[1] });
  syncRelativityControls();
  initHelpTips();
  nameDefaultBodies();
  randomizeStars(presetSharesMass());
  syncAllControls();
  syncBodyControlsAvailability();
  console.info('[three-body] 天体管理 / 上帝之手 / 相对论面板已就绪，共 ' + sim.bodies.length + ' 个天体。');

  // Small public diagnostics API also enables deterministic integration tests.
  window.threeBodyApp = {
    selectedIndex, selectBody, bodyList, addStar, addStars: addBodySpecs, addRandomBodies, removeStar, setRelativity, setLightSpeed, godHand, compatibility: compat,
    simulation: sim, renderer, view, settings, epochTracker, setPrecision, setPaused, resetSimulation, setPanel, setWallpaper, restoreDefaults, setPreset, startSimulation, returnToStartup, applyInitialPositions, positionDraft, fitView, resetView, render: () => renderer.render(),
    advanceFrames(count) {
      count = clamp(Math.floor(count), 0, 10000);
      for (let i = 0; i < count; i++) if (!stepLogicalFrame()) break;
      renderer.render(); sim.updateShared(view.tx, view.ty, -view.distance); updateHUD();
      return sim.snapshot();
    },
    snapshot() { return { simulation: sim.snapshot(), epoch: epochTracker.snapshot(), settings: { ...settings }, view: { ...view }, render: { ...renderer.stats } }; }
  };
  requestAnimationFrame(frame);
})();
