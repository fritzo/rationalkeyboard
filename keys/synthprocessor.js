/**
 * The Rational Keyboard - Web Audio AudioWorklet Synthesizer
 * https://fritzo.org/keys
 * https://github.com/fritzo/rationalkeyboard
 *
 * Continuous-phase additive synthesizer using complex phasor oscillators.
 *
 * Copyright (c) 2012, Fritz Obermeyer
 * Licensed under the MIT license:
 * https://opensource.org/licenses/MIT
 */

class RationalSynthProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    this.initialized = false;
    this.running = false;
    this.masterGain = 0;
    this.targetMasterGain = 0;
    this.maxVoices = 32;
    this._tickSampleCount = 0;
    this._tickIntervalSamples = Math.round(0.05 * sampleRate); // ~20 Hz background clock

    // Smoothing & envelope constants (computed from AudioWorkletGlobalScope sampleRate)
    // 200ms sustain smoothing matches the organic bloom of the original 200ms
    // overlapping windows and smoothly fades voices entering/leaving the top 32.
    this.masterAlpha = 1 - Math.exp(-1 / (0.025 * sampleRate));
    this.sustainAlpha = 1 - Math.exp(-1 / (0.20 * sampleRate));
    this.onsetAttackAlpha = 1 - Math.exp(-1 / (0.002 * sampleRate));
    this.onsetDecayMul = Math.exp(-1 / (0.28 * sampleRate));

    // Gentle ~10 Hz DC-blocking high-pass filter state (L/R)
    this.dcAlpha = Math.exp(-2 * Math.PI * 10 / sampleRate);
    this.dcPrevInL = 0;
    this.dcPrevOutL = 0;
    this.dcPrevInR = 0;
    this.dcPrevOutR = 0;

    this.port.onmessage = (e) => {
      const msg = e.data;
      switch (msg.type) {
        case 'init':
          this._init(msg);
          break;
        case 'mass':
          if (this.initialized) {
            this._updateMass(msg.mass);
          }
          break;
        case 'onset':
          if (this.initialized) {
            this._triggerOnset(msg.index, msg.gain);
          }
          break;
        case 'running':
          this.running = !!msg.value;
          this.targetMasterGain = this.running ? 1 : 0;
          break;
      }
    };
  }

  _init(msg) {
    const freqsHz = msg.freqsHz;
    const F = freqsHz.length;

    this.F = F;
    this.sustainGain = msg.sustainGain;
    this.onsetGain = msg.onsetGain;
    this.centerFreqHz = msg.centerFreqHz;
    if (msg.numVoices) {
      this.maxVoices = Math.min(F, msg.numVoices);
    }

    this.cosW = new Float64Array(F);
    this.sinW = new Float64Array(F);
    this.re = new Float64Array(F);
    this.im = new Float64Array(F);
    this.weight = new Float32Array(F);
    this.panL = new Float32Array(F);
    this.panR = new Float32Array(F);

    this.curSustain = new Float32Array(F);
    this.targetSustain = new Float32Array(F);
    this.onsetAmp = new Float32Array(F);
    this.onsetEnergy = new Float32Array(F);
    this._scratchMass = new Float32Array(F);
    this._sustainBufL = new Float32Array(128);
    this._sustainBufR = new Float32Array(128);
    this._onsetBufL = new Float32Array(128);
    this._onsetBufR = new Float32Array(128);

    const twoPiOverSr = (2 * Math.PI) / sampleRate;
    const maxFreq = 0.45 * sampleRate;
    const minLog = Math.log(freqsHz[0] || this.centerFreqHz);
    const maxLog = Math.log(freqsHz[F - 1] || this.centerFreqHz);
    const logSpan = Math.max(1e-6, maxLog - minLog);

    // Deterministic golden-ratio phase spread avoids constructive zero-phase
    // impulse alignment across rational multiples (every LCM(q) / f0).
    const goldenAngle = 2.399963229728653;

    for (let i = 0; i < F; ++i) {
      const fHz = freqsHz[i];
      const w = fHz * twoPiOverSr;
      this.cosW[i] = Math.cos(w);
      this.sinW[i] = Math.sin(w);

      // Independent initial phase per rational oscillator
      const phi = (i * goldenAngle + Math.random() * 2 * Math.PI) % (2 * Math.PI);
      this.re[i] = Math.cos(phi);
      this.im[i] = Math.sin(phi);

      if (fHz > 0 && fHz < maxFreq) {
        // Classic 1/f perceptual weighting with a very gentle 20 Hz rolloff so
        // bass notes (1/3..1/8) stay full while sub-audible DC/infrasonics stay tame.
        const hp = (fHz * fHz) / (fHz * fHz + 20 * 20);
        this.weight[i] = (this.centerFreqHz / fHz) * hp;
      } else {
        this.weight[i] = 0;
      }

      // Subtle stereo spread matching left-to-right pitch layout
      const normPitch = (Math.log(Math.max(1, fHz)) - minLog) / logSpan; // [0, 1]
      const pan = (normPitch - 0.5) * 0.5; // [-0.25, +0.25]
      const angle = (pan + 0.5) * (Math.PI * 0.5);
      this.panL[i] = Math.cos(angle) * Math.SQRT2;
      this.panR[i] = Math.sin(angle) * Math.SQRT2;
    }

    this.initialized = true;
  }

  _updateMass(mass) {
    const F = this.F;
    const scratch = this._scratchMass;
    for (let i = 0; i < F; ++i) {
      scratch[i] = mass[i];
    }

    // Focus on the top `maxVoices` consonant keys (matching the 2012 synth's
    // 32-voice limit) using exact Math.sqrt(mass[i]) so diffusion dynamics are
    // not warped; `sustainAlpha` (200ms) handles smooth entry/exit crossfades.
    let cutoff = 0;
    if (this.maxVoices < F) {
      scratch.sort();
      cutoff = scratch[F - this.maxVoices];
    }

    // 1.15x balances continuous sustain level against onsets with ample headroom.
    const gain = this.sustainGain * 1.15;
    const weight = this.weight;
    const target = this.targetSustain;
    for (let i = 0; i < F; ++i) {
      const m = mass[i];
      target[i] = m >= cutoff && m > 0 ? gain * Math.sqrt(m) * weight[i] : 0;
    }
  }

  _triggerOnset(index, volume) {
    if (index < 0 || index >= this.F) return;
    const next = this.onsetEnergy[index] + volume * this.onsetGain * this.weight[index];
    this.onsetEnergy[index] = next > 12.0 ? 12.0 : next;
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const chL = output[0];
    const chR = output.length > 1 ? output[1] : null;
    const N = chL.length;

    if (!this.initialized || (!this.running && this.masterGain < 1e-5)) {
      for (let c = 0; c < output.length; ++c) {
        output[c].fill(0);
      }
      return true;
    }

    if (this._sustainBufL.length < N) {
      this._sustainBufL = new Float32Array(N);
      this._sustainBufR = new Float32Array(N);
      this._onsetBufL = new Float32Array(N);
      this._onsetBufR = new Float32Array(N);
    }

    const susL = this._sustainBufL;
    const susR = this._sustainBufR;
    const onsL = this._onsetBufL;
    const onsR = this._onsetBufR;
    susL.fill(0, 0, N);
    susR.fill(0, 0, N);
    onsL.fill(0, 0, N);
    onsR.fill(0, 0, N);

    const F = this.F;
    const cosW = this.cosW;
    const sinW = this.sinW;
    const re = this.re;
    const im = this.im;
    const curSustain = this.curSustain;
    const targetSustain = this.targetSustain;
    const onsetAmp = this.onsetAmp;
    const onsetEnergy = this.onsetEnergy;
    const panL = this.panL;
    const panR = this.panR;

    const sustainAlpha = this.sustainAlpha;
    const onsetAttackAlpha = this.onsetAttackAlpha;
    const onsetDecayMul = this.onsetDecayMul;

    for (let i = 0; i < F; ++i) {
      let cs = curSustain[i];
      const ts = targetSustain[i];
      let oa = onsetAmp[i];
      let oe = onsetEnergy[i];

      if (cs < 1e-6 && ts < 1e-6 && oa < 1e-6 && oe < 1e-6) {
        if (cs !== 0) curSustain[i] = 0;
        if (oa !== 0) onsetAmp[i] = 0;
        if (oe !== 0) onsetEnergy[i] = 0;
        continue;
      }

      const cw = cosW[i];
      const sw = sinW[i];
      let r = re[i];
      let m = im[i];
      const pL = panL[i];
      const pR = panR[i];

      for (let t = 0; t < N; ++t) {
        const nr = r * cw - m * sw;
        m = r * sw + m * cw;
        r = nr;

        cs += (ts - cs) * sustainAlpha;
        oe *= onsetDecayMul;
        oa += (oe - oa) * onsetAttackAlpha;

        if (cs > 1e-7) {
          const s = cs * m;
          susL[t] += s * pL;
          susR[t] += s * pR;
        }
        if (oa > 1e-7) {
          // Soft-clip each onset voice individually (matching 2012 onsetworker.js)
          // so low bass notes (1/4, 1/6, 1/8) gain warm odd harmonics without
          // intermodulating other simultaneously ringing voices.
          const rawO = oa * m;
          const o = rawO * 0.5 / Math.sqrt(1 + rawO * rawO);
          onsL[t] += o * pL;
          onsR[t] += o * pR;
        }
      }

      // Single Newton-Raphson step keeps |r + i*m| = 1 to machine precision
      const inv = 0.5 * (3 - (r * r + m * m));
      re[i] = r * inv;
      im[i] = m * inv;
      curSustain[i] = cs < 1e-12 ? 0 : cs;
      onsetAmp[i] = oa < 1e-12 ? 0 : oa;
      onsetEnergy[i] = oe < 1e-12 ? 0 : oe;
    }

    let mg = this.masterGain;
    const tmg = this.targetMasterGain;
    const mAlpha = this.masterAlpha;
    const dcAlpha = this.dcAlpha;
    let prevInL = this.dcPrevInL;
    let prevOutL = this.dcPrevOutL;
    let prevInR = this.dcPrevInR;
    let prevOutR = this.dcPrevOutR;

    for (let t = 0; t < N; ++t) {
      mg += (tmg - mg) * mAlpha;

      // Soft-clip sustain and gently bound summed per-voice onsets.
      const sl = susL[t];
      const ol = onsL[t];
      const mixL = sl * 0.45 / Math.sqrt(1 + sl * sl)
                 + ol / Math.sqrt(1 + 2.2 * ol * ol);
      const hpL = mixL - prevInL + dcAlpha * prevOutL;
      prevInL = mixL;
      prevOutL = hpL;
      chL[t] = mg * (hpL * 0.85 / Math.sqrt(1 + hpL * hpL));

      if (chR) {
        const sr = susR[t];
        const or = onsR[t];
        const mixR = sr * 0.45 / Math.sqrt(1 + sr * sr)
                   + or / Math.sqrt(1 + 2.2 * or * or);
        const hpR = mixR - prevInR + dcAlpha * prevOutR;
        prevInR = mixR;
        prevOutR = hpR;
        chR[t] = mg * (hpR * 0.85 / Math.sqrt(1 + hpR * hpR));
      }
    }

    this.masterGain = mg < 1e-12 && tmg === 0 ? 0 : mg;
    this.dcPrevInL = prevInL;
    this.dcPrevOutL = prevOutL;
    this.dcPrevInR = prevInR;
    this.dcPrevOutR = prevOutR;

    for (let c = 2; c < output.length; ++c) {
      output[c].set(chL);
    }

    if (this.running) {
      this._tickSampleCount += N;
      if (this._tickSampleCount >= this._tickIntervalSamples) {
        this._tickSampleCount = 0;
        this.port.postMessage({ type: 'tick' });
      }
    }

    return true;
  }
}

registerProcessor('rational-synth', RationalSynthProcessor);
