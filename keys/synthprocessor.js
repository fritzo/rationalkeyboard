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

    // Smoothing & envelope constants (computed from AudioWorkletGlobalScope sampleRate)
    this.masterAlpha = 1 - Math.exp(-1 / (0.025 * sampleRate));
    this.sustainAlpha = 1 - Math.exp(-1 / (0.04 * sampleRate));
    this.onsetAttackAlpha = 1 - Math.exp(-1 / (0.002 * sampleRate));
    this.onsetDecayMul = Math.exp(-1 / (0.22 * sampleRate));

    // Gentle ~25 Hz DC-blocking high-pass filter state (L/R)
    this.dcAlpha = Math.exp(-2 * Math.PI * 25 / sampleRate);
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
    this.h2Gain = new Float32Array(F);
    this.h3Gain = new Float32Array(F);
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
        // Classic 1/f perceptual weighting with smooth sub-45 Hz rolloff so
        // inaudible infrasonic rationals (1/12..1/24) do not pump the clipper.
        const hp = (fHz * fHz) / (fHz * fHz + 45 * 45);
        this.weight[i] = (this.centerFreqHz / fHz) * hp;

        // Subtle warm 2nd harmonic in the low/mid register only, preserving
        // the velvety dark spectral tilt of the original 2012 instrument.
        this.h2Gain[i] = 2 * fHz < maxFreq ? 0.08 / (1 + fHz / 300) : 0;
        this.h3Gain[i] = 3 * fHz < maxFreq ? 0.03 / (1 + fHz / 220) : 0;
      } else {
        this.weight[i] = 0;
        this.h2Gain[i] = 0;
        this.h3Gain[i] = 0;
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

    // Smoothly focus on the top `maxVoices` consonant keys (matching the 2012
    // synth's voice limit) by subtracting the cutoff mass so voices enter and
    // leave continuously without background dissonant hash.
    let cutoff = 0;
    if (this.maxVoices < F) {
      scratch.sort();
      cutoff = scratch[F - this.maxVoices - 1];
    }

    // 1.15x balances continuous sustain level against onsets with ample headroom.
    const gain = this.sustainGain * 1.15;
    const weight = this.weight;
    const target = this.targetSustain;
    for (let i = 0; i < F; ++i) {
      const m = mass[i] - cutoff;
      target[i] = m > 0 ? gain * Math.sqrt(m) * weight[i] : 0;
    }
  }

  _triggerOnset(index, volume) {
    if (index < 0 || index >= this.F) return;
    const next = this.onsetEnergy[index] + volume * this.onsetGain * this.weight[index];
    this.onsetEnergy[index] = next > 4.0 ? 4.0 : next;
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
    const h2Gain = this.h2Gain;
    const h3Gain = this.h3Gain;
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
      const g2 = h2Gain[i];
      const g3 = h3Gain[i];
      const pL = panL[i];
      const pR = panR[i];

      for (let t = 0; t < N; ++t) {
        const nr = r * cw - m * sw;
        m = r * sw + m * cw;
        r = nr;

        cs += (ts - cs) * sustainAlpha;
        oe *= onsetDecayMul;
        oa += (oe - oa) * onsetAttackAlpha;

        // Fundamental + warm 2nd & 3rd harmonics via Chebyshev/double-angle identities:
        // sin(2θ) = 2*cos(θ)*sin(θ), sin(3θ) = sin(θ)*(3 - 4*sin²(θ))
        const wave = m + g2 * (2 * r * m) + g3 * (m * (3 - 4 * m * m));

        if (cs > 1e-7) {
          const s = cs * wave;
          susL[t] += s * pL;
          susR[t] += s * pR;
        }
        if (oa > 1e-7) {
          const o = oa * wave;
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

      // Soft-clip sustain and onset separately (as in the original architecture)
      // then gently limit the combined bus with generous headroom.
      const sl = susL[t];
      const ol = onsL[t];
      const mixL = sl * 0.42 / Math.sqrt(1 + sl * sl)
                 + ol * 0.42 / Math.sqrt(1 + ol * ol);
      const hpL = mixL - prevInL + dcAlpha * prevOutL;
      prevInL = mixL;
      prevOutL = hpL;
      chL[t] = mg * (hpL * 0.85 / Math.sqrt(1 + hpL * hpL));

      if (chR) {
        const sr = susR[t];
        const or = onsR[t];
        const mixR = sr * 0.42 / Math.sqrt(1 + sr * sr)
                   + or * 0.42 / Math.sqrt(1 + or * or);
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

    return true;
  }
}

registerProcessor('rational-synth', RationalSynthProcessor);
