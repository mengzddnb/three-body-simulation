/*
 * Deterministic, dependency-free gameplay environment rules, NOT a definition
 * of astronomical eras or a precision climate model. Reads (never mutates)
 * bodies[0..2] as stars and bodies[3] as the planet by default; observe() may
 * instead receive an explicit { starIndices, planetIndex } role map so custom
 * scenes with any number of stars keep working. All clocks are integration
 * seconds supplied by the caller: no wall clock, randomness, or substep count.
 *
 * Samples are actual observe() states at least 0.05 simulation seconds apart.
 * A late call records ONE present sample; it never backfills missing history.
 * Repeated timestamps are idempotent. Rewinds reset history/civilization.
 * options.yearsPerSimulationSecond may change the displayed year scale only.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof define === 'function' && define.amd) define([], factory);
  else root.ThreeBodyEpochs = factory();
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EPOCH_RULES = Object.freeze({
    yearsPerSimulationSecond: 10,
    sampleInterval: 0.05,
    windowSeconds: 1.2,
    minimumObservationSeconds: 0.3,
    stableFluxMin: 0.6,
    stableFluxMax: 1.8,
    stableVariationMax: 0.18,
    stableCandidateSeconds: 0.25,
    stableExitFluxMin: 0.5,
    stableExitFluxMax: 2.0,
    stableExitVariationMax: 0.28,
    chaoticCandidateSeconds: 0.10,
    closeStarDistance: 0.22,
    extinctionFluxMin: 0.2,
    extinctionFluxMax: 4,
    extinctionStarDistance: 0.18,
    extinctionSeconds: 0.25,
    recoverySeconds: 0.5,
    referenceMass: 1e6,
    luminosityExponent: 3.5,
    distanceFloor: 0.02,
    referenceFlux: 1,
    equilibriumTemperature: 278,
    maximumEvents: 40,
    description: '声明的游戏化环境规则；278 × F^0.25 K 为示意平衡温度，并非精确气候模型或真实恒乱纪元定义。'
  });
  const RULES = EPOCH_RULES;
  const LABELS = Object.freeze({ observing: '观测中', stable: '恒纪元', chaotic: '乱纪元', dead: '文明已毁灭' });
  const EPSILON = 1e-9;
  const NUMERIC_EPSILON = 16 * Number.EPSILON;
  const MAXIMUM = Number.MAX_VALUE;

  // Only tolerate machine-rounding at inclusive/strict physical boundaries.
  function lowerThan(value, boundary) {
    return value < boundary && boundary - value > NUMERIC_EPSILON * Math.max(1, Math.abs(value), Math.abs(boundary));
  }
  function higherThan(value, boundary) { return lowerThan(boundary, value); }
  function inRange(value, low, high) { return !lowerThan(value, low) && !higherThan(value, high); }

  function finitePositive(value) {
    return Number.isFinite(value) ? Math.max(0, value) : value === Infinity ? MAXIMUM : 0;
  }
  function clone(value) {
    if (Array.isArray(value)) return value.map(clone);
    if (value && typeof value === 'object') {
      const copy = {};
      Object.keys(value).forEach(function (key) { copy[key] = clone(value[key]); });
      return copy;
    }
    return value;
  }
  function elapsed(time, since, seconds) {
    return since !== null && time - since + EPSILON >= seconds;
  }
  function validPosition(body) {
    return body && Number.isFinite(body.x) && Number.isFinite(body.y) && Number.isFinite(body.z);
  }
  function emptyMetrics(starCount) {
    const count = Number.isInteger(starCount) && starCount > 0 ? starCount : 3;
    return {
      flux: 0, temperature: 0, variation: 0, minStarDistance: 0,
      sampleCount: 0, referenceRatio: 0, meanFlux: 0,
      observedSeconds: 0, windowSeconds: RULES.windowSeconds,
      valid: false, closeStarRisk: false, habitable: false,
      starLuminosities: new Array(count).fill(0)
    };
  }
  // Explicit role maps let custom scenes use any number of stars and planets.
  function resolveRoles(bodies, roles) {
    if (!roles || !Array.isArray(roles.starIndices) || !roles.starIndices.length || !Number.isInteger(roles.planetIndex)) return null;
    if (roles.planetIndex < 0 || roles.planetIndex >= bodies.length) return null;
    const planets = Array.isArray(roles.planetIndices) && roles.planetIndices.length ? roles.planetIndices : [roles.planetIndex];
    for (const index of planets) if (!Number.isInteger(index) || index < 0 || index >= bodies.length) return null;
    const stars = [];
    for (const index of roles.starIndices) {
      if (!Number.isInteger(index) || index < 0 || index >= bodies.length || planets.indexOf(index) >= 0) return null;
      if (stars.indexOf(index) < 0) stars.push(index);
    }
    if (!stars.length) return null;
    return { starIndices: stars, planetIndex: roles.planetIndex };
  }
  function measure(bodies, roles, referenceMode) {
    if (!Array.isArray(bodies) || bodies.length === 0) return null;
    if (!roles) {
      // Legacy default: bodies[0..2] are stars and bodies[3] is the planet.
      if (bodies.length < 4 || !validPosition(bodies[3])) return null;
      roles = { starIndices: [0, 1, 2], planetIndex: 3 };
    }
    const planet = bodies[roles.planetIndex], luminosities = [], starMasses = [], starDistances = [];
    if (!validPosition(planet)) return null;
    for (let starIndex = 0; starIndex < roles.starIndices.length; starIndex++) {
      const star = bodies[roles.starIndices[starIndex]];
      if (!validPosition(star) || !Number.isFinite(star.mass)) return null;
      const mass = Math.max(0, star.mass);
      starMasses.push(mass);
      starDistances.push(finitePositive(Math.hypot(star.x - planet.x, star.y - planet.y, star.z - planet.z)));
      luminosities.push(finitePositive(Math.pow(mass / RULES.referenceMass, RULES.luminosityExponent)));
    }
    // referenceMode 'scene' divides every luminosity by this scene's mean luminosity
    // (measured against the brightest star so extreme masses cannot overflow).
    // Irradiation then depends only on mass ratios and distances: random star masses
    // no longer pin the readout at thousands of kelvin and extinct civilization.
    const sceneReference = referenceMode === 'scene';
    let brightest = 1, meanRatio = 1;
    if (sceneReference) {
      brightest = 0;
      for (let index = 0; index < luminosities.length; index++) if (luminosities[index] > brightest) brightest = luminosities[index];
      if (!(brightest > 0) || !Number.isFinite(brightest)) meanRatio = 0;
      else {
        let ratioSum = 0;
        for (let index = 0; index < luminosities.length; index++) ratioSum += luminosities[index] / brightest;
        meanRatio = ratioSum / luminosities.length;
      }
    }
    let flux = 0, minStarDistance = MAXIMUM;
    for (let starIndex = 0; starIndex < luminosities.length; starIndex++) {
      const mass = starMasses[starIndex], distance = starDistances[starIndex];
      minStarDistance = Math.min(minStarDistance, distance);
      if (mass === 0 || !(meanRatio > 0)) continue; // Zero mass emits no light, even at zero distance.
      // Scene mode: each star relative to this scene's mean luminosity.
      const relative = sceneReference ? (luminosities[starIndex] / brightest) / meanRatio : luminosities[starIndex];
      const safeDistance = Math.max(distance, RULES.distanceFloor);
      const square = safeDistance * safeDistance;
      // Log fallback preserves a finite result for otherwise overflowing inputs.
      const incident = Number.isFinite(relative) && Number.isFinite(square)
        ? relative / square
        : Math.exp(RULES.luminosityExponent * (Math.log(mass) - Math.log(RULES.referenceMass)) - Math.log(brightest) - Math.log(meanRatio) - 2 * Math.log(safeDistance));
      flux = finitePositive(flux + finitePositive(incident));
    }
    return {
      flux: flux,
      temperature: finitePositive(RULES.equilibriumTemperature * Math.pow(flux, 0.25)),
      minStarDistance: minStarDistance,
      referenceRatio: finitePositive(flux / RULES.referenceFlux),
      starLuminosities: luminosities
    };
  }
  function statistics(samples) {
    if (!samples.length) return { meanFlux: 0, variation: 0, observedSeconds: 0 };
    const scale = samples.reduce(function (maximum, sample) { return Math.max(maximum, sample.flux); }, 0);
    let mean = 0, variance = 0;
    if (scale > 0) {
      samples.forEach(function (sample) { mean += sample.flux / scale / samples.length; });
      samples.forEach(function (sample) { variance += Math.pow(sample.flux / scale - mean, 2) / samples.length; });
    }
    return {
      meanFlux: finitePositive(scale * mean),
      variation: mean > 0 ? finitePositive(Math.sqrt(variance) / mean) : 0,
      observedSeconds: finitePositive(samples[samples.length - 1].time - samples[0].time)
    };
  }
  function dangerReason(metrics) {
    const reasons = [];
    if (lowerThan(metrics.minStarDistance, RULES.extinctionStarDistance)) reasons.push('近星危险：距离小于 0.18');
    if (lowerThan(metrics.flux, RULES.extinctionFluxMin)) {
      reasons.push(metrics.flux === 0 ? '极端过冷：无恒星光照（F = 0）' : '极端过冷：辐照低于地球基准的 0.20 倍');
    }
    if (higherThan(metrics.flux, RULES.extinctionFluxMax)) reasons.push('极端过热：辐照高于地球基准的 4.00 倍');
    return reasons.join('；');
  }
  function environmentReason(metrics, low, high, maxVariation) {
    const danger = dangerReason(metrics);
    if (danger) return danger;
    const reasons = [];
    if (metrics.closeStarRisk) reasons.push('近星风险：距离小于 0.22');
    if (lowerThan(metrics.flux, low)) reasons.push('辐照偏低');
    else if (higherThan(metrics.flux, high)) reasons.push('辐照偏高');
    if (higherThan(metrics.variation, maxVariation)) reasons.push('辐照波动过大（CV 超限）');
    return reasons.length ? reasons.join('；') : '辐照温和且稳定（示意环境判据）';
  }

  class EpochTracker {
    constructor(options = {}) {
      const requested = options && options.yearsPerSimulationSecond;
      this.yearsPerSimulationSecond = Number.isFinite(requested) && requested > 0 ? requested : RULES.yearsPerSimulationSecond;
      // 'absolute' (default) keeps the documented 10^6 reference mass; 'scene'
      // normalizes by the current stars so randomized masses stay playable.
      this.referenceMode = options && options.referenceMode === 'scene' ? 'scene' : 'absolute';
      this.reset();
    }
    reset() {
      this._starCount = 3;
      this._lastTime = null;
      this._lastSampleTime = null;
      this._samples = [];
      this._eraSince = 0;
      this._bornTime = 0;
      this._extinctTime = 0;
      this._destroyed = false;
      this._clearCandidates();
      this._state = {
        simulationTime: 0, totalYears: 0,
        era: { type: 'observing', label: LABELS.observing, reason: '真实观测窗口不足，正在收集历史', durationYears: 0, startedYear: 0 },
        civilization: { number: 1, alive: true, ageYears: 0, bornYear: 0, bornTime: 0, extinctionReason: '', extinctionYear: 0 },
        metrics: emptyMetrics(3), events: []
      };
      return this.snapshot();
    }
    _clearCandidates() {
      this._stableSince = null;
      this._badSince = null;
      this._dangerSince = null;
      this._recoverySince = null;
    }
    _years(time) { return finitePositive(time * this.yearsPerSimulationSecond); }
    _advanceClock(time) {
      const state = this._state, civilization = state.civilization;
      state.simulationTime = time;
      state.totalYears = this._years(time);
      state.era.durationYears = this._years(Math.max(0, time - this._eraSince));
      civilization.ageYears = this._years(Math.max(0, (civilization.alive ? time : this._extinctTime) - this._bornTime));
    }
    _event(time, type, label, details) {
      this._state.events.push(Object.assign({ year: this._years(time), simulationTime: time, type: type, label: label }, details));
      if (this._state.events.length > RULES.maximumEvents) this._state.events.splice(0, this._state.events.length - RULES.maximumEvents);
    }
    _setEra(type, time, reason) {
      const era = this._state.era;
      if (era.type !== type) {
        this._eraSince = time;
        era.startedYear = this._years(time);
        era.durationYears = 0;
        era.type = type;
        era.label = LABELS[type];
        this._event(time, 'era', era.label, { era: type, reason: reason });
      }
      era.reason = reason;
    }
    _updateEra(time, ready) {
      const metrics = this._state.metrics, era = this._state.era;
      const danger = dangerReason(metrics);
      const entry = inRange(metrics.flux, RULES.stableFluxMin, RULES.stableFluxMax) && !higherThan(metrics.variation, RULES.stableVariationMax) && !metrics.closeStarRisk;
      const reason = environmentReason(metrics, RULES.stableFluxMin, RULES.stableFluxMax, RULES.stableVariationMax);
      const waiting = '真实观测窗口不足（至少需要 0.30 模拟秒历史）' + (metrics.closeStarRisk ? '；近星风险：距离小于 0.22' : '');
      if (era.type === 'stable') {
        this._stableSince = null;
        if (!ready) {
          this._badSince = null;
          this._setEra(danger ? 'chaotic' : 'observing', time, danger || waiting);
          return;
        }
        const retained = inRange(metrics.flux, RULES.stableExitFluxMin, RULES.stableExitFluxMax) && !higherThan(metrics.variation, RULES.stableExitVariationMax) && !metrics.closeStarRisk;
        if (retained) {
          this._badSince = null;
          era.reason = entry ? reason : '仍在恒纪元滞回留存带内（允许短期辐照或波动偏离）';
        } else {
          if (this._badSince === null) this._badSince = time;
          const badReason = environmentReason(metrics, RULES.stableExitFluxMin, RULES.stableExitFluxMax, RULES.stableExitVariationMax);
          era.reason = badReason + '；坏候选确认中（需持续 0.10 模拟秒）';
          if (elapsed(time, this._badSince, RULES.chaoticCandidateSeconds)) {
            this._setEra('chaotic', time, badReason);
            this._badSince = null;
          }
        }
        return;
      }
      this._badSince = null;
      if (danger) {
        this._stableSince = null;
        this._setEra('chaotic', time, danger);
      } else if (!ready) {
        this._stableSince = null;
        era.reason = era.type === 'observing' ? waiting : waiting + '；等待温和稳定的复核';
      } else if (entry) {
        if (this._stableSince === null) this._stableSince = time;
        era.reason = '温和稳定候选确认中（需持续 0.25 模拟秒）';
        if (elapsed(time, this._stableSince, RULES.stableCandidateSeconds)) {
          this._setEra('stable', time, reason);
          this._stableSince = null;
        }
      } else {
        this._stableSince = null;
        this._setEra('chaotic', time, reason);
      }
    }
    _updateCivilization(time) {
      const civilization = this._state.civilization, metrics = this._state.metrics;
      const danger = dangerReason(metrics);
      if (danger && civilization.alive) {
        if (this._dangerSince === null) this._dangerSince = time;
        if (elapsed(time, this._dangerSince, RULES.extinctionSeconds)) {
          civilization.alive = false;
          this._extinctTime = time;
          civilization.extinctionReason = danger;
          civilization.extinctionYear = this._years(time);
          this._event(time, 'extinction', '文明灭绝', { civilizationNumber: civilization.number, reason: danger });
        }
      } else if (!danger) this._dangerSince = null;
      const canRecover = !civilization.alive && this._state.era.type === 'stable' && metrics.habitable;
      if (canRecover) {
        if (this._recoverySince === null) this._recoverySince = time;
        if (elapsed(time, this._recoverySince, RULES.recoverySeconds)) {
          civilization.number += 1;
          civilization.alive = true;
          this._bornTime = time;
          civilization.bornTime = time;
          civilization.bornYear = this._years(time);
          civilization.extinctionReason = '';
          civilization.extinctionYear = 0;
          this._dangerSince = null;
          this._recoverySince = null;
          this._event(time, 'revival', '文明复苏', { civilizationNumber: civilization.number, reason: '恒纪元且宜居窗口持续 0.50 模拟秒' });
        }
      } else this._recoverySince = null;
    }
    destroy(reason, simulationTime) {
      const state = this._state, civilization = state.civilization;
      const time = Number.isFinite(simulationTime) && simulationTime >= 0 ? simulationTime : (this._lastTime || 0);
      const text = typeof reason === 'string' && reason.trim() ? reason.trim() : '行星被恒星吞噬';
      if (civilization.alive) {
        civilization.alive = false;
        this._extinctTime = time;
        civilization.extinctionReason = text;
        civilization.extinctionYear = this._years(time);
        this._event(time, 'extinction', LABELS.dead, { civilizationNumber: civilization.number, reason: text });
      }
      this._destroyed = true;
      this._lastTime = time;
      this._setEra('dead', time, text);
      this._dangerSince = null;
      this._recoverySince = null;
      this._advanceClock(time);
      return this.snapshot();
    }
    observe(bodies, simulationTime, roles) {
      const explicitRoles = arguments.length >= 3 && roles !== undefined;
      const resolvedRoles = explicitRoles && Array.isArray(bodies) ? resolveRoles(bodies, roles) : null;
      if (!Number.isFinite(simulationTime)) return this.snapshot();
      const time = Math.max(0, simulationTime);
      if (this._lastTime !== null && time < this._lastTime) this.reset();
      if (this._lastTime !== null && time === this._lastTime) return this.snapshot();
      // 行星被吞噬后文明已经终结：继续推进时钟，但纪元和文明状态冻结在“文明已毁灭”，
      // 不再让冷/热/近星判据把标签改写回观测中或乱纪元。
      if (this._destroyed) {
        this._lastTime = time;
        this._advanceClock(time);
        return this.snapshot();
      }
      if (this._lastTime === null) {
        this._eraSince = time;
        this._state.era.startedYear = this._years(time);
      } else if (time - this._lastTime > RULES.windowSeconds) {
        this._clearCandidates(); // Unknown gaps cannot stand in for continuous dwell.
      }
      this._lastTime = time;
      this._advanceClock(time);
      const measured = measure(bodies, explicitRoles ? resolvedRoles : null, this.referenceMode);
      if (!measured) {
        this._samples = [];
        this._lastSampleTime = null;
        this._clearCandidates();
        if (!explicitRoles) this._starCount = 3;
        else if (resolvedRoles) this._starCount = resolvedRoles.starIndices.length;
        this._state.metrics = emptyMetrics(this._starCount);
        this._setEra('observing', time, explicitRoles
          ? '观测数据无效：需要至少一颗恒星与一颗行星的有限坐标以及恒星有限质量'
          : '观测数据无效：需要四个天体的有限坐标以及恒星有限质量');
        this._advanceClock(time);
        return this.snapshot();
      }
      if (this._lastSampleTime === null || elapsed(time, this._lastSampleTime, RULES.sampleInterval)) {
        this._samples.push({ time: time, flux: measured.flux });
        this._lastSampleTime = time;
        const cutoff = time - RULES.windowSeconds;
        while (this._samples.length && this._samples[0].time < cutoff - EPSILON) this._samples.shift();
      }
      this._starCount = measured.starLuminosities.length;
      const stats = statistics(this._samples);
      const ready = this._samples.length >= 2 && stats.observedSeconds + EPSILON >= RULES.minimumObservationSeconds;
      const closeStarRisk = lowerThan(measured.minStarDistance, RULES.closeStarDistance);
      const habitable = ready && !closeStarRisk && inRange(measured.flux, RULES.stableFluxMin, RULES.stableFluxMax) && !higherThan(stats.variation, RULES.stableVariationMax);
      this._state.metrics = Object.assign(measured, stats, {
        sampleCount: this._samples.length, windowSeconds: RULES.windowSeconds,
        valid: true, closeStarRisk: closeStarRisk, habitable: habitable
      });
      this._updateEra(time, ready);
      this._updateCivilization(time);
      this._advanceClock(time);
      return this.snapshot();
    }
    snapshot() { return clone(this._state); }
  }

  return { EpochTracker: EpochTracker, EPOCH_RULES: EPOCH_RULES };
});
