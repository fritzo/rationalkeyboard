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

    // Smoothing & envelope constants (computed from AudioWorkletGlobalScope sampleRate)
    this.masterAlpha = 1 - Math.exp(-1 / (0.02 * sampleRate));
    this.sustainAlpha = 1 - Math.exp(-1 / (0.025 * sampleRate));
    this.onsetAttackAlpha = 1 - Math.exp(-1 / (0.003 * sampleRate));
    this.onsetDecayMul = Math.exp(-1 / (0.18 * sampleRate));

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

    this.cosW = new Float64Array(F);
    this.sinW = new Float64Array(F);
    this.re = new Float64Array(F);
    this.im = new Float64Array(F);
    this.weight = new Float32Array(F);

    this.curSustain = new Float32Array(F);
    this.targetSustain = new Float32Array(F);
    this.onsetAmp = new Float32Array(F);
    this.onsetEnergy = new Float32Array(F);

    const twoPiOverSr = (2 * Math.PI) / sampleRate;
    const maxFreq = 0.45 * sampleRate;
    for (let i = 0; i < F; ++i) {
      const fHz = freqsHz[i];
      const w = fHz * twoPiOverSr;
      this.cosW[i] = Math.cos(w);
      this.sinW[i] = Math.sin(w);
      this.re[i] = 1;
      this.im[i] = 0;
      this.weight[i] = fHz > 0 && fHz < maxFreq ? (this.centerFreqHz / fHz) : 0;
    }

    this.initialized = true;
  }

  _updateMass(mass) {
    const F = this.F;
    const gain = this.sustainGain;
    const weight = this.weight;
    const target = this.targetSustain;
    for (let i = 0; i < F; ++i) {
      const m = mass[i];
      target[i] = m > 0 ? gain * Math.sqrt(m) * weight[i] : 0;
    }
  }

  _triggerOnset(index, volume) {
    if (index < 0 || index >= this.F) return;
    this.onsetEnergy[index] += volume * this.onsetGain * this.weight[index];
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const ch0 = output[0];
    const N = ch0.length;

    if (!this.initialized || (!this.running && this.masterGain < 1e-5)) {
      for (let c = 0; c < output.length; ++c) {
        output[c].fill(0);
      }
      return true;
    }

    ch0.fill(0);

    const F = this.F;
    const cosW = this.cosW;
    const sinW = this.sinW;
    const re = this.re;
    const im = this.im;
    const curSustain = this.curSustain;
    const targetSustain = this.targetSustain;
    const onsetAmp = this.onsetAmp;
    const onsetEnergy = this.onsetEnergy;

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

      for (let t = 0; t < N; ++t) {
        const nr = r * cw - m * sw;
        m = r * sw + m * cw;
        r = nr;

        cs += (ts - cs) * sustainAlpha;
        oe *= onsetDecayMul;
        oa += (oe - oa) * onsetAttackAlpha;

        ch0[t] += (cs + oa) * m;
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
    for (let t = 0; t < N; ++t) {
      mg += (tmg - mg) * mAlpha;
      const x = ch0[t];
      // Soft-clip smoothly into (-0.5, 0.5), matching the original waveshaper
      ch0[t] = mg * (x * 0.5 / Math.sqrt(1 + x * x));
    }
    this.masterGain = mg < 1e-12 && tmg === 0 ? 0 : mg;

    for (let c = 1; c < output.length; ++c) {
      output[c].set(ch0);
    }

    return true;
  }
}

registerProcessor('rational-synth', RationalSynthProcessor);
