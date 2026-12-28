/**
 * The Rational Keyboard
 * http://fritzo.org/keys
 * http://github.com/fritzo/rationalkeyboard
 *
 * Copyright (c) 2012, Fritz Obermeyer
 * Licensed under the MIT license:
 * http://www.opensource.org/licenses/mit-license.php
 */

/** @const */
var config = {
  harmony: {
    //maxRadius: 11.44, // 63 keys
    //maxRadius: 13, // 77 keys
    //maxRadius: 14.25, // 99 keys
    //maxRadius: 16.45, // 127 keys
    //maxRadius: 20, // 191 keys
    //maxRadius: 21, // 207 keys
    maxRadius: Math.sqrt(24*24 + 1*1 + 1e-4), // 279 keys
    priorSec: 8.0,
    acuity: 3,
    sustainSec: 1.0,
    attackSec: 0.1,
    backgroundGain: 0.3,
    holdMassPerSec: 1.4,
    pinMassPerSec: 0.55,
    defaultMetric: 'euclidean',
    updateHz: 60,
    randomizeRate: 0,
  },

  synth: {
    centerFreqHz: 261.625565, // middle C
    onsetGain: 1.0,
    sustainGain: 0.3,
    clickGain: 1.0,
    swipeGain: 0.3
  },

  keyboard: {
    updateHz: 30,
    piano: {
      keyThresh: 1e-4,
      temperature: 3,
      cornerRadius: 1/3
    },
    wedges: {
      keyThresh: 1e-4,
      temperature: 3,
      cornerRadius: 1/3,
      textHeight: 28
    },
    spiral: {
      keyThresh: 1e-4
    },
    defaultStyle: 'piano'
  }
};

var verifyBrowser = function () {
  var missing = [];
  if (!('HTMLCanvasElement' in window)) missing.push('canvas element');
  if (!('AudioContext' in window || 'webkitAudioContext' in window)) {
    missing.push('Web Audio API');
  }

  if (missing.length) {
    var message = [
        '<p>The Rational Keyboard ',
        'needs features not available in your browser: ',
        '<ul><li>',
        missing.join('</li><li>'),
        '</li></ul>',
        '</p>',
        '<p>',
        'User Agent String = ',
        navigator.userAgent,
        '</p>'].join('');

    document.body.innerHTML = message;
    document.body.className = 'warning';

    return false;
  } else {
    return true;
  }
};

//------------------------------------------------------------------------------
// Harmony

/** @constructor */
var Harmony = function (radius) {
  this.priorRateKhz = 1e-3 / config.harmony.priorSec;
  this.sustainRateKhz = 1e-3 / config.harmony.sustainSec;
  this.attackKhz = 1e-3 / config.harmony.attackSec;
  this.backgroundGain = config.harmony.backgroundGain;
  this.acuity = config.harmony.acuity;
  this.delayMs = 1000 / config.harmony.updateHz;
  this.randomizeRate = config.harmony.randomizeRate;

  this.points = Rational.ball(radius);
  this.length = this.points.length;
  this.energyMatrix = new Float64Array(this.length * this.length);
  this.metric = null;
  this.setMetric(config.harmony.defaultMetric);

  assert(this.length % 2, 'harmony does not have an odd number of points');
  this.mass = MassVector.degenerate((this.length - 1) / 2, this.length);
  this.dmass = MassVector.zero(this.length);
  this.pinned = new Set();
  this.pinMassPerSec = config.harmony.pinMassPerSec;
  this._energyBuf = new Float64Array(this.length);
  this._priorBuf = new MassVector(this.length);
  this.prior = MassVector.boltzmann(this.getEnergy(this.mass, this._energyBuf));

  this.running = false;
};

Harmony.prototype = {

  setMetric: function (metricName) {
    assert(metricName in Rational.metrics, 'unknown dissonance metric: ' + metricName);
    if (this.metric === metricName) return;
    this.metric = metricName;

    var fn = Rational.metrics[metricName];
    var N = this.length;
    var points = this.points;
    var energyMatrix = this.energyMatrix;
    for (var i = 0; i < N; ++i) {
      var rowOffset = i * N;
      var pi = points[i];
      for (var j = i; j < N; ++j) {
        var d = fn(pi, points[j]);
        energyMatrix[rowOffset + j] = d;
        energyMatrix[j * N + i] = d;
      }
    }
    log('setting dissonance metric = ' + metricName);
  },

  start: function (useOwnLoop) {
    if (this.running) return;
    this.running = true;

    this.profileTime = Date.now();
    this.profileCount = 0;

    this.lastTime = Date.now();
    this._useOwnLoop = !!useOwnLoop;
    this.updateTask = undefined;
    this.updateDiffusion();
  },
  stop: function () {
    this.running = false;
    if (this.updateTask !== undefined) {
      cancelAnimationFrame(this.updateTask);
      this.updateTask = undefined;
    }

    if (!testing && this.profileCount > 0) {
      var profileRate =
        this.profileCount * 1e3 / (Date.now() - this.profileTime);
      log('Harmony update rate = ' + profileRate + ' Hz');
    }
  },
  updateDiffusion: function () {
    var now = Date.now();
    assert(this.lastTime <= now, 'Harmony.lastTime is in future');
    var dt = Math.min(500, now - this.lastTime);
    this.lastTime = now;

    var priorRate = 1 - Math.exp(-dt * this.priorRateKhz);
    var energy = this.getEnergy(this.mass, this._energyBuf);
    var newPrior = MassVector.boltzmann(energy, 1, this._priorBuf);
    this.prior.shiftTowards(newPrior, priorRate);

    var sustainRate = 1 - Math.exp(-dt * this.sustainRateKhz);
    newPrior.scale(this.backgroundGain);
    this.mass.shiftTowards(newPrior, sustainRate);

    var attackDecay = Math.exp(-dt * this.attackKhz);
    var attackTransfer = 1 - attackDecay;
    var likes = this.mass.likes;
    var dlikes = this.dmass.likes;
    for (var i = 0, I = likes.length; i < I; ++i) {
      var d = dlikes[i];
      if (d !== 0) {
        likes[i] += attackTransfer * d;
        dlikes[i] = d * attackDecay;
      }
    }

    if (this.pinned.size > 0 && dt > 0) {
      var pinAdd = this.pinMassPerSec * (dt / 1000);
      this.pinned.forEach(function (idx) {
        likes[idx] += pinAdd;
      });
    }

    if (this.randomizeRate) {
      var sigma = this.randomizeRate * Math.sqrt(dt / 1000) * Math.sqrt(12);
      for (var i = 0, I = likes.length; i < I; ++i) {
        likes[i] *= Math.exp(sigma * (Math.random() - 0.5));
      }
    }

    if (this.running && this._useOwnLoop) {
      var harmony = this;
      this.updateTask = requestAnimationFrame(function () {
        harmony.updateTask = undefined;
        harmony.updateDiffusion();
      });
    }

    this.profileCount += 1;
  },

  updateAddMass: function (index, mass) {
    this.dmass.likes[index] += mass;
  },

  togglePin: function (index) {
    if (this.pinned.has(index)) {
      this.pinned.delete(index);
      return false;
    } else {
      this.pinned.add(index);
      return true;
    }
  },

  clearPins: function () {
    this.pinned.clear();
  },

  isPinned: function (index) {
    return this.pinned.has(index);
  },

  getEnergy: function (mass, out) {
    var N = this.length;
    var energyMatrix = this.energyMatrix;
    var likes = mass.likes;
    var radiusScale = 1 / mass.total() / this.acuity;
    var energy = out || new Float64Array(N);
    for (var i = 0; i < N; ++i) {
      var rowOffset = i * N;
      var sum = 0;
      for (var j = 0; j < N; ++j) {
        sum += likes[j] * energyMatrix[rowOffset + j];
      }
      energy[i] = radiusScale * sum;
    }
    return energy;
  }
};

test('Harmony.getEnergy', function(){
  var harmony = new Harmony(8);
  for (var i = 0; i < harmony.length; ++i) {
    harmony.mass.likes[i] = i;
  }
  harmony.mass.normalize();

  var energy = harmony.getEnergy(harmony.mass);
  assertEqual(energy.length, harmony.length, 'energy has wrong size');
  for (var i = 0; i < energy.length; ++i) {
    assert(-1/0 < energy[i], 'bad energy: ' + energy[i]);
    assert(energy[i] < 1/0, 'bad energy: ' + energy[i]);
  }
});

test('Harmony.updateDiffusion', function(){
  var harmony = new Harmony(8);
  var likes = harmony.mass.likes;
  assert(likes.length === harmony.length,
      'harmony.likes has wrong length before update');

  harmony.lastTime = Date.now() - 500;
  harmony.updateDiffusion();

  var likes = harmony.mass.likes;
  assert(likes.length === harmony.length,
      'harmony.likes has wrong length after update');
  for (var i = 0; i < likes.length; ++i) {
    assert(likes[i] > 0, 'likes is not positive: ' + JSON.stringify(likes));
  }
});

test('Harmony.pinned', function(){
  var harmony = new Harmony(4);
  var idx1 = 1, idx2 = 3;
  assert(harmony.togglePin(idx1) === true, 'pin should return true');
  assert(harmony.togglePin(idx2) === true, 'second pin should return true');
  assert(harmony.isPinned(idx1) && harmony.isPinned(idx2), 'both keys should be pinned');
  assert(harmony.pinned.size === 2, 'should have 2 pinned keys');

  var before = harmony.mass.likes[idx1];
  harmony.lastTime = Date.now() - 200;
  harmony.updateDiffusion();
  assert(harmony.mass.likes[idx1] > before, 'pinned key should gain mass');

  assert(harmony.togglePin(idx1) === false, 'unpin should return false');
  assert(!harmony.isPinned(idx1) && harmony.isPinned(idx2), 'only idx2 should remain pinned');
  harmony.clearPins();
  assert(harmony.pinned.size === 0, 'clearPins should remove all pins');
});

//------------------------------------------------------------------------------
// Synthesis (Web Audio API + AudioWorklet)

/** @constructor */
var Synthesizer = function (harmony) {
  this.harmony = harmony;
  this.centerFreqHz = config.synth.centerFreqHz;
  this.sustainGain = config.synth.sustainGain;
  this.onsetGain = config.synth.onsetGain;

  var centerFreqHz = this.centerFreqHz;
  this.freqsHz = new Float64Array(harmony.length);
  for (var i = 0, I = harmony.length; i < I; ++i) {
    this.freqsHz[i] = centerFreqHz * harmony.points[i].toNumber();
  }
  this._massBuf = new Float32Array(harmony.length);

  this.running = false;
  this.context = null;
  this.node = null;
  this._ready = false;
  this._initPromise = null;
  this._pendingOnsets = [];
  this._audioPrompt = document.getElementById('audioPrompt');
  this.onTick = null;
};

Synthesizer.prototype = {

  _updateAudioPrompt: function () {
    if (!this._audioPrompt || testing) return;
    var needsUnlock = this.running && this.context &&
      this.context.state !== 'running' && this.context.state !== 'closed';
    this._audioPrompt.style.display = needsUnlock ? 'block' : 'none';
  },

  _createReverbImpulse: function (ctx, durationSec) {
    var sr = ctx.sampleRate;
    var length = Math.floor(sr * durationSec);
    var preDelay = Math.floor(sr * 0.012);
    var fadeIn = Math.floor(sr * 0.02);
    var impulse = ctx.createBuffer(2, length, sr);

    for (var ch = 0; ch < 2; ++ch) {
      var data = impulse.getChannelData(ch);
      // Warm diffuse hall tail with progressive high-frequency damping.
      // Normalize by unfiltered white*env RMS (Var(U[-1,1]) = 1/3) so passband
      // gain stays <= 1.0 across all sample rates (44.1/48/96 kHz).
      var lp = 0;
      var envEnergy = 0;
      for (var i = preDelay; i < length; ++i) {
        var t = (i - preDelay) / sr;
        var env = Math.exp(-t * 1.5);
        if (i - preDelay < fadeIn) {
          env *= (i - preDelay) / fadeIn;
        }
        envEnergy += env * env;
        // Darken cutoff from ~2200 Hz down to ~500 Hz over the decay tail
        var cutoffHz = 500 + 1700 * Math.exp(-t * 1.2);
        var alpha = 1 - Math.exp(-2 * Math.PI * cutoffHz / sr);
        var white = Math.random() * 2 - 1;
        lp += alpha * (white - lp);
        data[i] = lp * env;
      }
      var norm = envEnergy > 0 ? 1 / Math.sqrt(envEnergy / 3) : 1;
      for (var i = preDelay; i < length; ++i) {
        data[i] *= norm;
      }
    }
    return impulse;
  },

  _createSoftLimiter: function (ctx) {
    var shaper = ctx.createWaveShaper();
    var samples = 2048;
    var curve = new Float32Array(samples);
    for (var i = 0; i < samples; ++i) {
      var x = (i * 2) / (samples - 1) - 1; // [-1, 1]
      // Smooth tanh limiter mapped to input range [-2, 2] -> strictly inside [-0.78, 0.78]
      curve[i] = 0.78 * Math.tanh(2.0 * x);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    return shaper;
  },

  _ensureAudio: function () {
    if (this._initPromise) return this._initPromise;

    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return Promise.resolve();

    var synth = this;
    var ctx = this.context = new AudioCtx();
    ctx.addEventListener('statechange', function () {
      if (ctx.state === 'running' && synth.running) {
        synth.update();
      }
      synth._updateAudioPrompt();
    });
    this._updateAudioPrompt();

    if (!ctx.audioWorklet) {
      log('Synthesizer: AudioWorklet is not available in this context');
      this._initPromise = Promise.resolve();
      return this._initPromise;
    }

    this._initPromise = ctx.audioWorklet.addModule('synthprocessor.js')
      .then(function () {
        if (synth.context !== ctx || ctx.state === 'closed') return;
        var node = new AudioWorkletNode(ctx, 'rational-synth', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2]
        });

        // Route dry + wet reverb through a shared master soft-limiter so rapid
        // multi-key hits and swipes can never digitally clip ctx.destination.
        var masterBus = ctx.createGain();
        masterBus.gain.value = 0.5; // maps [-2, 2] bus range into [-1, 1] shaper domain
        if (ctx.createWaveShaper) {
          var limiter = synth._createSoftLimiter(ctx);
          masterBus.connect(limiter);
          limiter.connect(ctx.destination);
        } else {
          masterBus.connect(ctx.destination);
        }

        var dryGain = ctx.createGain();
        dryGain.gain.value = 0.68;
        node.connect(dryGain);
        dryGain.connect(masterBus);

        if (ctx.createConvolver) {
          var convolver = ctx.createConvolver();
          convolver.normalize = false;
          convolver.buffer = synth._createReverbImpulse(ctx, 4.0);
          var wetGain = ctx.createGain();
          wetGain.gain.value = 0.45;
          node.connect(convolver);
          convolver.connect(wetGain);
          wetGain.connect(masterBus);
        }

        node.port.postMessage({
          type: 'init',
          freqsHz: synth.freqsHz,
          centerFreqHz: synth.centerFreqHz,
          sustainGain: synth.sustainGain,
          onsetGain: synth.onsetGain
        });

        synth.node = node;
        synth._ready = true;
        node.port.onmessage = function (e) {
          if (e.data && e.data.type === 'tick' && synth.onTick) {
            synth.onTick();
          }
        };

        node.port.postMessage({ type: 'running', value: synth.running });
        if (synth.running) {
          synth.update();
        }
        for (var i = 0; i < synth._pendingOnsets.length; ++i) {
          var onset = synth._pendingOnsets[i];
          node.port.postMessage({
            type: 'onset',
            index: onset.index,
            gain: onset.volume
          });
        }
        synth._pendingOnsets.length = 0;
        synth._updateAudioPrompt();
      })
      .catch(function (err) {
        if (synth.context !== ctx || ctx.state === 'closed') return;
        log('Synthesizer Error: ' + err);
      });

    return this._initPromise;
  },

  unlock: function () {
    this._ensureAudio();
    if (this.context && this.context.state !== 'running' && this.context.state !== 'closed') {
      var synth = this;
      this.context.resume().then(function () {
        if (synth.running) synth.update();
        synth._updateAudioPrompt();
      }).catch(function () {});
    }
  },

  start: function () {
    if (this.running) return;
    this.running = true;

    this._ensureAudio();
    if (this.context && this.context.state !== 'running' && this.context.state !== 'closed') {
      this.context.resume().catch(function () {});
    }
    if (this._ready && this.node) {
      this.node.port.postMessage({ type: 'running', value: true });
      this.update();
    }
    this._updateAudioPrompt();
  },

  stop: function () {
    this.running = false;
    if (this._ready && this.node) {
      this.node.port.postMessage({ type: 'running', value: false });
    }
    if (testing && this.context) {
      var ctx = this.context;
      this.context = null;
      this.node = null;
      this._ready = false;
      this._initPromise = null;
      ctx.close().catch(function () {});
    }
    this._updateAudioPrompt();
  },

  update: function () {
    if (!this.running || !this._ready || !this.node) return;
    var likes = this.harmony.mass.likes;
    var buf = this._massBuf;
    for (var i = 0, I = buf.length; i < I; ++i) {
      buf[i] = likes[i];
    }
    this.node.port.postMessage({ type: 'mass', mass: buf });
  },

  playOnset: function (index, volume) {
    this.unlock();
    if (this._ready && this.node) {
      this.node.port.postMessage({
        type: 'onset',
        index: index,
        gain: volume
      });
    } else if (this._pendingOnsets.length < 16) {
      this._pendingOnsets.push({ index: index, volume: volume });
    }
  }
};

test('AudioWorklet synthesizer', function () {
  var harmony = new Harmony(4);
  var synth = new Synthesizer(harmony);
  assertEqual(synth.freqsHz.length, harmony.length, 'freqsHz length mismatch');
  assert(synth.freqsHz[(harmony.length - 1) / 2] === config.synth.centerFreqHz,
      'center frequency mismatch');

  var AudioCtx = window.AudioContext || window.webkitAudioContext;
  assert(!!AudioCtx, 'AudioContext not available');
  var ctx = new AudioCtx();
  assert(!!ctx.audioWorklet, 'AudioWorklet not available');

  log('deferring decision on AudioWorklet test...');
  ctx.audioWorklet.addModule('synthprocessor.js')
    .then(function () {
      var node = new AudioWorkletNode(ctx, 'rational-synth', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2]
      });
      node.port.postMessage({
        type: 'init',
        freqsHz: synth.freqsHz,
        centerFreqHz: synth.centerFreqHz,
        sustainGain: synth.sustainGain,
        onsetGain: synth.onsetGain
      });
      node.disconnect();
      return ctx.close();
    })
    .then(function () {
      log('PASSED AudioWorklet test');
    })
    .catch(function (err) {
      log('FAILED AudioWorklet test: ' + err);
      ctx.close().catch(function () {});
    });
});

//------------------------------------------------------------------------------
// Visualization

/** @constructor */
var Keyboard = function (harmony, synthesizer) {

  var mockSynthesizer = {playOnset : function(){}};

  this.harmony = harmony;
  this.synthesizer = synthesizer || mockSynthesizer;
  this.delayMs = 1000 / config.keyboard.updateHz;

  this.canvas = document.getElementById('canvas');
  this.context = this.canvas.getContext('2d');
  this._pointers = new Map();
  this._energyBuf = new Float64Array(harmony.length);
  this._boltzmannBuf = new MassVector(harmony.length);
  this.pinMode = false;
  this.onPinChange = null;
  this._lastUpdateTime = Date.now();

  this.running = false;
};

Keyboard.prototype = {

  start: function (useOwnLoop) {
    if (this.running) return;
    this.running = true;

    this.profileTime = Date.now();
    this.profileCount = 0;
    this._lastUpdateTime = Date.now();

    this._useOwnLoop = !!useOwnLoop;
    this.updateTask = undefined;
    this.update();

    var keyboard = this;
    if (this._onResize) {
      window.removeEventListener('resize', this._onResize);
    }
    this._onResize = function () {
      keyboard.updateGeometry(); // used by .draw() and .click()
      keyboard.draw();
    };
    window.addEventListener('resize', this._onResize);

    var canvas = this.canvas;
    this._pointers.clear();

    this._onContextMenu = function (e) {
      e.preventDefault();
    };
    this._onPointerDown = function (e) {
      var x = e.clientX / window.innerWidth;
      var y = e.clientY / window.innerHeight;

      // Right-click, Shift+click, or active Pin mode toggles a drone pin.
      if (e.button === 2 || e.shiftKey || keyboard.pinMode) {
        e.preventDefault();
        var pinIdx = keyboard.hitTest(x, y);
        if (pinIdx >= 0) {
          keyboard.togglePin(pinIdx);
        }
        return;
      }

      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault(); // avoid selecting buttons or scrolling

      if (canvas.setPointerCapture) {
        try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      }

      var idx = keyboard.hitTest(x, y);
      if (idx >= 0) {
        keyboard.onclick(idx);
      }

      keyboard._pointers.set(e.pointerId, {
        x0: x, y0: y, x1: x, y1: y,
        heldIndex: idx,
        downTime: Date.now(),
        swiped: false
      });
    };
    this._onPointerMove = function (e) {
      var p = keyboard._pointers.get(e.pointerId);
      if (!p) return;
      var x = e.clientX / window.innerWidth;
      var y = e.clientY / window.innerHeight;
      p.x1 = x;
      p.y1 = y;
      if (keyboard.updateSwipe === null) {
        var idx = keyboard.hitTest(x, y);
        if (idx !== p.heldIndex) {
          p.heldIndex = idx;
          if (idx >= 0) {
            keyboard.onswipe([idx]);
          }
        }
      }
    };
    this._onPointerUp = function (e) {
      keyboard._pointers.delete(e.pointerId);
      e.preventDefault();
    };
    this._onPointerCancel = function (e) {
      keyboard._pointers.delete(e.pointerId);
    };

    canvas.addEventListener('contextmenu', this._onContextMenu);
    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointermove', this._onPointerMove);
    canvas.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('pointercancel', this._onPointerCancel);
  },

  stop: function () {
    this.running = false;
    if (this.updateTask !== undefined) {
      cancelAnimationFrame(this.updateTask);
      this.updateTask = undefined;
    }

    if (!testing && this.profileCount > 0) {
      var profileRate =
        this.profileCount * 1e3 / (Date.now() - this.profileTime);
      log('Keyboard update rate = ' + profileRate + ' Hz');
    }

    var canvas = this.canvas;
    if (this._onPointerDown) {
      canvas.removeEventListener('contextmenu', this._onContextMenu);
      canvas.removeEventListener('pointerdown', this._onPointerDown);
      canvas.removeEventListener('pointermove', this._onPointerMove);
      canvas.removeEventListener('pointerup', this._onPointerUp);
      canvas.removeEventListener('pointercancel', this._onPointerCancel);
      this._onContextMenu = null;
      this._onPointerDown = null;
      this._onPointerMove = null;
      this._onPointerUp = null;
      this._onPointerCancel = null;
    }
    this._pointers.clear();
  },

  update: function () {
    var now = Date.now();
    var dtSec = Math.min(0.1, Math.max(0, (now - this._lastUpdateTime) / 1000));
    this._lastUpdateTime = now;

    if (this._pointers.size > 0) {
      var keyboard = this;
      var holdRate = config.harmony.holdMassPerSec;
      this._pointers.forEach(function (p) {
        if (keyboard.updateSwipe !== null) {
          keyboard.swipeX0 = p.x0;
          keyboard.swipeY0 = p.y0;
          keyboard.swipeX1 = p.x1;
          keyboard.swipeY1 = p.y1;
          keyboard._swiped = p.swiped;
          keyboard._lastSwipedIndex = -1;
          keyboard.updateSwipe();
          p.x0 = keyboard.swipeX0;
          p.y0 = keyboard.swipeY0;
          p.swiped = keyboard._swiped;
          if (keyboard._lastSwipedIndex >= 0) {
            p.heldIndex = keyboard._lastSwipedIndex;
          }
        }
        // Continuously inject sustain mass while a pointer is held on a key
        if (p.heldIndex >= 0 && now - p.downTime > 120 && dtSec > 0) {
          keyboard.harmony.updateAddMass(p.heldIndex, holdRate * dtSec);
        }
      });
    } else if (this.updateSwipe !== null && this.swipeX0 !== undefined) {
      this.updateSwipe();
    }
    this.updateGeometry();
    this.draw();

    if (this.running && this._useOwnLoop) {
      var keyboard = this;
      this.updateTask = requestAnimationFrame(function () {
        keyboard.updateTask = undefined;
        keyboard.update();
      });
    }

    this.profileCount += 1;
  },

  click: function (x01, y01) {
    var index = this.hitTest(x01, y01);
    if (index >= 0) {
      this.onclick(index);
    }
  },

  togglePin: function (index) {
    var pinned = this.harmony.togglePin(index);
    if (pinned) {
      var gain = config.synth.clickGain * 0.7;
      this.harmony.updateAddMass(index, gain);
      this.synthesizer.playOnset(index, gain);
    }
    if (this.onPinChange) {
      this.onPinChange();
    }
  },

  drawPinMarker: function (context, x, y, r) {
    var rad = Math.max(3, Math.min(5.5, r || 4.5));
    context.save();
    context.beginPath();
    context.arc(x, y, rad, 0, 2 * Math.PI);
    context.fillStyle = '#ff5252';
    context.fill();
    context.lineWidth = 1.5;
    context.strokeStyle = 'rgba(0,0,0,0.8)';
    context.stroke();
    context.restore();
  },

  onclick: function (index) {
    var gain = config.synth.clickGain;
    this.harmony.updateAddMass(index, gain);
    this.synthesizer.playOnset(index, gain);
  },
  onswipe: function (indices) {
    this._swiped = true;
    if (indices.length > 0) {
      this._lastSwipedIndex = indices[indices.length - 1];
    }
    var gain = config.synth.swipeGain;
    for (var i = 0, I = indices.length; i < I; ++i) {
      var index = indices[i];
      this.synthesizer.playOnset(index, gain);
      this.harmony.updateAddMass(index, gain);
    }
  },

  fracBars: '\u2013\u2014\u2015' // narrow, medium, wide
};

Keyboard.styles = {};

Keyboard.setStyle = function (style) {
  assert(style in Keyboard.styles, 'unknown keyboard style: ' + style);
  Object.assign(Keyboard.prototype, Keyboard.styles[style]);
  log('setting keyboard style = ' + style);
};

test('Keyboard.update', function(){
  var harmony = new Harmony(4);

  for (var style in Keyboard.styles) {
    Keyboard.setStyle(style);

    harmony.start();
    harmony.stop();

    var keyboard = new Keyboard(harmony);
    keyboard.update();
  }
});

test('Keyboard.click', function(){
  var harmony = new Harmony(4);

  for (var style in Keyboard.styles) {
    Keyboard.setStyle(style);

    var keyboard = new Keyboard(harmony);

    harmony.start();
    keyboard.start();
    keyboard.stop();
    harmony.stop();

    for (var i = 0; i < 10; ++i) {
      keyboard.click(Math.random(), Math.random());
      harmony.updateDiffusion();
      keyboard.update();
    }
  }
});

test('Keyboard.swipe', function(){
  var harmony = new Harmony(4);

  for (var style in Keyboard.styles) {
    if (Keyboard.styles[style].updateSwipe === null) continue;
    Keyboard.setStyle(style);

    var keyboard = new Keyboard(harmony);

    harmony.start();
    keyboard.start();
    keyboard.stop();
    harmony.stop();

    keyboard._swiped = false;
    keyboard.swipeX0 = keyboard.swipeX1 = Math.random();
    keyboard.swipeY0 = keyboard.swipeY1 = Math.random();

    for (var i = 0; i < 10; ++i) {

      keyboard._swiped = false;
      keyboard.swipeX1 = Math.random();
      keyboard.swipeY1 = Math.random();

      harmony.updateDiffusion();
      keyboard.update();
    }
  }
});

//----------------------------------------------------------------------------
// Visualization: Temperature

Keyboard.styles['thermal'] = {

  /** @this {Keyboard} */
  updateGeometry: function () {
    var X = this.harmony.length;
    var Y = Math.floor(2 + Math.sqrt(window.innerHeight));

    var energy = this.harmony.getEnergy(this.harmony.prior, this._energyBuf);

    // vertical bands with height-varying temperature
    var geometryYX = [];
    for (var y = 0; y < Y; ++y) {
      var temperature = 1 / (1 - 0.8 * y / (Y-1));
      var width = MassVector.boltzmann(energy, temperature, this._boltzmannBuf).likes;

      var geom = geometryYX[y] = [0];
      for (var x = 0; x < X; ++x) {
        geom[x+1] = geom[x] + width[x];
      }
      geom[X] = 1;
    }

    // transpose
    var geometryXY = this.geometry = [];
    for (var x = 0; x <= X; ++x) {
      var geom = geometryXY[x] = [];
      for (var y = 0; y < Y; ++y) {
        geom[y] = geometryYX[y][x];
      }
    }

    var colorParam = this.harmony.prior.likes.map(Math.sqrt);
    var colorScale = 1 / Math.max.apply(Math, colorParam);
    var activeParam = this.harmony.dmass.likes;
    var color = this.color = [];
    var active = this.active = [];
    for (var x = 0; x < X; ++x) {
      color[x] = Math.sqrt(colorScale * colorParam[x]);
      active[x] = 1 - Math.exp(-activeParam[x]);
    }
  },

  /** @this {Keyboard} */
  draw: function () {
    var geom = this.geometry;
    var color = this.color;
    var points = this.harmony.points;
    var context = this.context;

    var X = geom.length - 1;
    var Y = geom[0].length;
    var W = window.innerWidth - 1;
    var H = window.innerHeight - 1;

    context.clearRect(0, 0, W+1, H+1);

    for (var x = 0; x < X; ++x) {
      var r = Math.round(255 * Math.min(1, color[x] + this.active[x]));
      var g = Math.round(255 * Math.max(0, color[x] - this.active[x]));
      if (r < 2) continue;
      context.fillStyle = 'rgb(' + r + ',' + g + ',' + g + ')';

      var lhs = geom[x];
      var rhs = geom[x+1];
      if (rhs[Y-1] - lhs[Y-1] < 2 / W) continue;
      context.beginPath();
      context.moveTo(W * lhs[Y-1], 0);
      for (var y = Y-2; y > 0; --y) {
        context.lineTo(W * lhs[y], H * (1 - y / (Y - 1)));
      }
      context.bezierCurveTo(
          W * lhs[0], H * (1 + 1/3 / (Y - 1)),
          W * rhs[0], H * (1 + 1/3 / (Y - 1)),
          W * rhs[1], H * (1 - 1 / (Y - 1)));
      for (var y = 2; y < Y; ++y) {
        context.lineTo(W * rhs[y], H * (1 - y / (Y - 1)));
      }
      context.closePath();
      context.fill();
    }

    var textThresh = 0.4;
    var fracBars = this.fracBars;
    context.font = '10pt Helvetica';
    context.textAlign = 'center';
    for (var x = 0; x < X; ++x) {
      var c = color[x];
      if (c > textThresh) {
        var opacity = Math.sqrt((c - textThresh) / (1 - textThresh));
        context.fillStyle = 'rgba(0,0,0,' + opacity + ')';

        var posX0 = W * (geom[x][Y-1] + geom[x+1][Y-1]) / 2;
        var posdX = W * (geom[x][Y-2] + geom[x+1][Y-2]) / 2 - posX0;
        var posXnumer = posX0 + posdX * 0.3;
        var posXbar = posX0 + posdX * 0.8;
        var posXdenom = posX0 + posdX * 1.1;
        var posY = 18;

        var point = points[x];
        var bar = fracBars[(point.numer > 9) + (point.denom > 9)];
        context.fillText(point.numer, posXnumer, posY - 7);
        context.fillText(bar, posXbar, posY - 1);
        context.fillText(point.denom, posXdenom, posY + 7);
        if (this.harmony.isPinned(x)) {
          this.drawPinMarker(context, posXdenom, posY + 18, 4);
        }
      } else if (this.harmony.isPinned(x)) {
        var px = W * (geom[x][Y-1] + geom[x+1][Y-1]) / 2;
        this.drawPinMarker(context, px, 14, 4);
      }
    }
  },

  /** @this {Keyboard} */
  hitTest: function (x01, y01) {
    var geom = this.geometry;
    var X = geom.length - 1;
    var Y = geom[0].length;

    var y = (1 - y01) * (Y - 1);
    var y0 = Math.max(0, Math.min(Y - 2, Math.floor(y)));
    var y1 = y0 + 1;
    assert(y1 < Y);
    var w0 = y1 - y;
    var w1 = y - y0;

    for (var x = 0; x < X; ++x) {
      if (x01 <= w0 * geom[x+1][y0] + w1 * geom[x+1][y1]) {
        return x;
      }
    }
    return -1;
  },
  updateSwipe: null
};

//----------------------------------------------------------------------------
// Visualization: Flow graph

Keyboard.styles['flow'] = {

  /** @this {Keyboard} */
  updateGeometry: function () {
    var keyThresh = 1e-3;
    var keyExponent = 8;

    var X = this.harmony.length;
    var Y = Math.floor(
        2 + Math.sqrt(window.innerHeight + window.innerWidth));

    var energy = this.harmony.getEnergy(this.harmony.prior, this._energyBuf);
    var probs = MassVector.boltzmann(energy);

    var keys = this.keys = probs.truncate(keyThresh);
    var K = keys.length;
    probs.normalize();

    probs.scale((1 - 0.5 / keyExponent) / Math.max.apply(Math, probs.likes));
    probs = this.probs = probs.likes;

    // vertical bands of varying width
    var geometryYX = [];
    var width = new MassVector(K);
    var widthLikes = width.likes;
    for (var y = 0; y < Y; ++y) {
      var y01 = (y + 0.5) / Y * (1 - 0.5 / keyExponent);

      for (var k = 0; k < K; ++k) {
        var p = probs[k];
        widthLikes[k] = Math.pow(p, keyExponent * (1 - y01))
                      * Math.pow(1-p, keyExponent * y01);
      }
      width.normalize();

      var geom = geometryYX[y] = [0];
      for (var k = 0; k < K; ++k) {
        geom[k+1] = geom[k] + widthLikes[k];
      }
      geom[K] = 1;
    }

    // transpose
    var geometryXY = this.geometry = [];
    for (var k = 0; k <= K; ++k) {
      var geom = geometryXY[k] = [];
      for (var y = 0; y < Y; ++y) {
        geom[y] = geometryYX[y][k];
      }
    }

    var colorParam = this.harmony.prior.likes;
    var colorScale = 1 / Math.max.apply(Math, colorParam);
    var activeParam = this.harmony.dmass.likes;
    var color = this.color = [];
    var active = this.active = [];
    for (var k = 0; k < K; ++k) {
      var x = keys[k];
      color[k] = Math.sqrt(colorScale * colorParam[x]);
      active[k] = 1 - Math.exp(-activeParam[x]);
    }
  },

  /** @this {Keyboard} */
  draw: function () {
    var geom = this.geometry;
    var color = this.color;
    var active = this.active;
    var points = this.harmony.points;
    var context = this.context;
    var probs = this.probs;
    var keys = this.keys;

    var K = geom.length - 1;
    var Y = geom[0].length;
    var W = window.innerWidth - 1;
    var H = window.innerHeight - 1;

    context.clearRect(0, 0, W+1, H+1);
    var colorThresh = 2;

    for (var k = 0; k < K; ++k) {
      var r = Math.round(255 * Math.min(1, color[k] + active[k]));
      var g = Math.round(255 * Math.max(0, color[k] - active[k]));
      if (r < colorThresh) continue;
      context.fillStyle = 'rgb(' + r + ',' + g + ',' + g + ')';

      var lhs = geom[k];
      var rhs = geom[k+1];
      //if (rhs[Y-1] - lhs[Y-1] < 2 / W) continue;
      context.beginPath();
      context.moveTo(W * lhs[Y-1], 0);
      for (var y = Y-2; y >= 0; --y) {
        context.lineTo(W * lhs[y], H * (1 - y / (Y - 1)));
      }
      //context.bezierCurveTo(
      //    W * lhs[0], H * (1 + 1/3 / (Y - 1)),
      //    W * rhs[0], H * (1 + 1/3 / (Y - 1)),
      //    W * rhs[1], H * (1 - 1 / (Y - 1)));
      for (var y = 0; y < Y; ++y) {
        context.lineTo(W * rhs[y], H * (1 - y / (Y - 1)));
      }
      //context.closePath();
      context.fill();
    }

    var textThresh = 1/4;
    var fracBars = this.fracBars;
    context.font = '10pt Helvetica';
    context.textAlign = 'center';
    for (var k = 0; k < K; ++k) {
      var c = color[k];
      if (c < textThresh) continue;

      var opacity = Math.sqrt((c - textThresh) / (1 - textThresh));
      context.fillStyle = 'rgba(0,0,0,' + opacity + ')';

      var p = probs[k];
      var py = (1-p) * (Y-1);
      var y0 = Math.floor(py);
      var y1 = 1 + y0;
      var w0 = y1 - py;
      var w1 = py - y0;
      var lhs = (w0 * geom[k][y0] + w1 * geom[k][y1]);
      var rhs = (w0 * geom[k+1][y0] + w1 * geom[k+1][y1]);
      var posX = W * (lhs + rhs) / 2;
      var posY = H * p + 8;

      var point = points[keys[k]];
      var bar = fracBars[(point.numer > 9) + (point.denom > 9)];
      context.fillText(point.numer, posX, posY - 8);
      context.fillText(bar, posX, posY - 1);
      context.fillText(point.denom, posX, posY + 8);
      if (this.harmony.isPinned(keys[k])) {
        this.drawPinMarker(context, posX, posY + 18, 4);
      }
    }
  },

  /** @this {Keyboard} */
  hitTest: function (x01, y01) {
    var geom = this.geometry;
    var K = geom.length - 1;
    var Y = geom[0].length;

    var y = (1 - y01) * (Y - 1);
    var y0 = Math.max(0, Math.min(Y - 2, Math.floor(y)));
    var y1 = y0 + 1;
    assert(y1 < Y);
    var w0 = y1 - y;
    var w1 = y - y0;

    for (var k = 0; k < K; ++k) {
      if (x01 <= w0 * geom[k+1][y0] + w1 * geom[k+1][y1]) {
        return this.keys[k];
      }
    }
    return -1;
  },
  updateSwipe: null
};

//----------------------------------------------------------------------------
// Visualization: piano

Keyboard.styles['piano'] = {

  /** @this {Keyboard} */
  updateGeometry: function () {
    var keyThresh = config.keyboard['piano'].keyThresh;
    var temperature = config.keyboard['piano'].temperature;

    var X = this.harmony.length;
    var Y = Math.floor(
        2 + Math.sqrt(window.innerHeight + window.innerWidth));

    var energy = this.harmony.getEnergy(this.harmony.prior, this._energyBuf);
    var probs = MassVector.boltzmann(energy);

    var keys = probs.truncate(keyThresh);
    var K = keys.length;
    if (testing) {
      assert(probs.likes.length === keys.length, 'probs,keys length mismatch');
      for (var k = 0; k < K; ++k) {
        assert(0 <= probs.likes[k],
            'bad prob: probs.likes[' + k + '] = ' + probs.likes[k]);
      }
    }

    var ypos = probs.likes.map(function(p){
          return Math.log(p + keyThresh);
          //return Math.pow(p, 1/temperature);
        });
    var ymin = Math.log(keyThresh);
    var ymax = Math.max.apply(Math, ypos); // TODO use soft max
    ypos = ypos.map(function(y){ return (y - ymin) / (ymax - ymin); });
    if (testing) {
      for (var k = 0; k < K; ++k) {
        assert(0 <= ypos[k] && ypos[k] <= 1,
            'bad y position: ypos[' + k + '] = ' + ypos[k]);
      }
    }

    var radii = ypos.map(function(y){ return 1 - Math.pow(1 - y, 3); });

    // Pass 1: hard constrain to left
    var xposLeft = [];
    var xmaxLeft = 0;
    for (var k = 0; k < K; ++k) {
      var r = radii[k];
      var x = r;
      var y = ypos[k];

      for (var k2 = 0; k2 < k; ++k2) {
        var r2 = radii[k2];
        var x2 = xposLeft[k2];
        var y2 = ypos[k2];

        var t = 2 / (y2 / y + y / y2);
        t *= t;
        t *= t;
        t *= t;
        var padding = (r2 + r) * t;
        x = Math.max(x, x2 + padding);
      }

      xposLeft[k] = x;
      xmaxLeft = Math.max(xmaxLeft, x + r);
    }

    // Pass 2: hard constrain to right
    var xposRight = [];
    var xmaxRight = 0;
    for (var k = K-1; k >= 0; --k) {
      var r = radii[k];
      var x = r;
      var y = ypos[k];

      for (var k2 = K-1; k2 > k; --k2) {
        var r2 = radii[k2];
        var x2 = xposRight[k2];
        var y2 = ypos[k2];

        var t = 2 / (y2 / y + y / y2);
        t *= t;
        t *= t;
        t *= t;
        var padding = (r2 + r) * t;
        x = Math.max(x, x2 + padding);
      }

      xposRight[k] = x;
      xmaxRight = Math.max(xmaxRight, x + r);
    }

    // Fuse passes 1 & 2
    var xpos = xposLeft;
    var radiusScale = 0.5 / xmaxLeft + 0.5 / xmaxRight;
    for (var k = 0; k < K; ++k) {
      radii[k] = radii[k] * radiusScale;
      xpos[k] = 0.5 * (1 + xposLeft[k] / xmaxLeft - xposRight[k] / xmaxRight);
    }
    if (testing) {
      for (var k = 0; k < K; ++k) {
        assert(0 <= xpos[k] && xpos[k] <= 1,
            'bad x position: xpos[' + k + '] = ' + xpos[k]);
        assert(0 <= radii[k] && radii[k] <= 1,
            'bad radius: radii[' + k + '] = ' + radii[k]);
      }
    }

    var depthSorted = [];
    for (var k = 0; k < K; ++k) {
      depthSorted[k] = k;
    }
    depthSorted.sort(function(k1,k2){ return ypos[k2] - ypos[k1]; });

    this.keys = keys;
    this.depthSorted = depthSorted;
    this.radii = radii;
    this.xpos = xpos;
    this.ypos = ypos;

    var colorParam = this.harmony.prior.likes;
    var colorScale = 1 / Math.max.apply(Math, colorParam);
    var activeParam = this.harmony.dmass.likes;
    var color = this.color = [];
    var active = this.active = [];
    for (var k = 0; k < K; ++k) {
      var i = keys[k];
      color[k] = Math.sqrt(colorScale * colorParam[i]);
      active[k] = 1 - Math.exp(-activeParam[i]);
    }
  },

  /** @this {Keyboard} */
  draw: function () {
    var keys = this.keys;
    var depthSorted = this.depthSorted;
    var radii = this.radii;
    var xpos = this.xpos;
    var ypos = this.ypos;

    var color = this.color;
    var active = this.active;

    var points = this.harmony.points;
    var context = this.context;
    var probs = this.probs;
    var keys = this.keys;

    var K = keys.length;
    var W = window.innerWidth;
    var H = window.innerHeight;
    var R = config.keyboard['piano'].cornerRadius;

    context.clearRect(0, 0, W, H);
    var fracBars = this.fracBars;
    context.font = '10pt Helvetica';
    context.textAlign = 'center';
    context.strokeStyle = 'rgba(0,0,0,0.25)';

    for (var d = 0; d < K; ++d) {
      var k = depthSorted[d];

      var r = Math.round(255 * Math.min(1, color[k] + active[k]));
      var g = Math.round(255 * Math.max(0, color[k] - active[k]));
      context.fillStyle = 'rgb(' + r + ',' + g + ',' + g + ')';
      var Wx = W * xpos[k];
      var Hy = H * ypos[k];
      var Wr = W * radii[k];

      // Version 1. box w/outline
      //context.fillRect(Wx - Wr, 0, Wr + Wr, Hy);
      //context.strokeRect(Wx - Wr, 0, Wr + Wr, Hy);

      // Version 2. curved region
      //context.fillRect(Wx - Wr, 0 - Wr, Wr + Wr, Hy);

      //context.beginPath();
      //context.moveTo(Wx - Wr, Hy - Wr - 2);
      //context.lineTo(Wx - Wr, Hy - Wr);
      //context.bezierCurveTo(
      //    Wx - Wr, Hy + Wr/3,
      //    Wx + Wr, Hy + Wr/3,
      //    Wx + Wr, Hy - Wr);
      //context.lineTo(Wx + Wr, Hy - Wr - 2);
      //context.fill();

      //context.beginPath();
      //context.moveTo(Wx - Wr, 0);
      //context.lineTo(Wx - Wr, Hy - Wr);
      //context.bezierCurveTo(
      //    Wx - Wr, Hy + Wr/3,
      //    Wx + Wr, Hy + Wr/3,
      //    Wx + Wr, Hy - Wr);
      //context.lineTo(Wx + Wr, 0);
      //context.stroke();

      // Piano key with rounded bottom corners
      var corner = Math.max(0, Math.min(Wr * R, Hy, Wr));
      context.beginPath();
      if (context.roundRect) {
        context.roundRect(Wx - Wr, 0, Wr + Wr, Hy, [0, 0, corner, corner]);
      } else {
        context.moveTo(Wx - Wr, 0);
        context.lineTo(Wx - Wr, Hy - corner);
        context.quadraticCurveTo(Wx - Wr, Hy, Wx - Wr + corner, Hy);
        context.lineTo(Wx + Wr - corner, Hy);
        context.quadraticCurveTo(Wx + Wr, Hy, Wx + Wr, Hy - corner);
        context.lineTo(Wx + Wr, 0);
        context.closePath();
      }
      context.fill();
      context.stroke();

      if (this.harmony.isPinned(keys[k])) {
        this.drawPinMarker(context, Wx, Math.max(10, Hy - (Wr < 6 ? 8 : 34 + 2/3 * (Wr - 6))), Math.min(5, Wr * 0.45));
      }

      if (Wr < 6) continue;
      Hy -= 2/3 * (Wr - 6);
      var point = points[keys[k]];
      var bar = fracBars[(point.numer > 9) + (point.denom > 9)];
      context.fillStyle = 'rgb(0,0,0)';
      context.fillText(point.numer, Wx, Hy - 16);
      context.fillText(bar, Wx, Hy - 10);
      context.fillText(point.denom, Wx, Hy - 2);
    }
  },

  /** @this {Keyboard} */
  hitTest: function (x01, y01) {
    var keys = this.keys;
    var depthSorted = this.depthSorted;
    var radii = this.radii;
    var xpos = this.xpos;
    var ypos = this.ypos;

    for (var d = depthSorted.length - 1; d >= 0; --d) {
      var k = depthSorted[d];

      if (y01 <= ypos[k]) {
        var r = Math.abs(x01 - xpos[k]);
        if (r <= radii[k]) {
          return keys[k];
        }
      }
    }
    return -1;
  },
  /** @this {Keyboard} */
  updateSwipe: function () {
    var x0 = this.swipeX0;
    var y0 = this.swipeY0;
    var x1 = this.swipeX1;
    var y1 = this.swipeY1;
    this.swipeX0 = x1;
    this.swipeY0 = y1;

    // TODO compute old,new vectors using old,new geometry (not new,new)
    if (x0 === x1) return; // only works for new,new geometry

    var keys = this.keys;
    var ypos = this.ypos;
    var xpos = this.xpos
    var radii = this.radii;
    var dir = x0 < x1 ? -1 : 1;

    var indices = [];
    for (var k = 0, K = keys.length; k < K; ++k) {
      var y = ypos[k];
      var x = xpos[k];
      var r = radii[k];

      if (y0 <= y && y1 <= y) { // approximate
        x += dir * r;
        if ((x0 - x) * (x - x1) > 0) {
          indices.push(keys[k]); // sideways swipe
        }
      } else if (x - r <= x1 && x1 <= x + r && y1 <= y && y < y0) {
        indices.push(keys[k]); // upward swipe
      }
    }

    if (indices.length > 0) {
      this.onswipe(indices);
    }
  }
};

//----------------------------------------------------------------------------
// Visualization: wedges

Keyboard.styles['wedges'] = {

  /** @this {Keyboard} */
  updateGeometry: function () {
    var keyThresh = config.keyboard['wedges'].keyThresh;
    var temperature = config.keyboard['wedges'].temperature;

    var X = this.harmony.length;
    var Y = Math.floor(
        2 + Math.sqrt(window.innerHeight + window.innerWidth));

    var energy = this.harmony.getEnergy(this.harmony.prior, this._energyBuf);
    var probs = MassVector.boltzmann(energy);

    if (this.pitches === undefined) {
      var pitches = this.harmony.points.map(function(q){
            return Math.log(q.toNumber());
          });
      var minPitch = pitches[0];
      var maxPitch = pitches[pitches.length - 1];
      this.pitches = pitches.map(function(p){
            return (p - minPitch) / (maxPitch - minPitch);
          });
    }
    var pitches = this.pitches;

    var keys = probs.truncate(keyThresh);
    var K = keys.length;
    if (testing) {
      assert(probs.likes.length === keys.length, 'probs,keys length mismatch');
      for (var k = 0; k < K; ++k) {
        assert(0 <= probs.likes[k],
            'bad prob: probs.likes[' + k + '] = ' + probs.likes[k]);
      }
    }

    var ypos = probs.likes.map(function(p){
          return Math.log(p + keyThresh);
        });
    var ymin = Math.log(keyThresh);
    var ymax = Math.max.apply(Math, ypos);
    ypos = ypos.map(function(y){ return (y - ymin) / (ymax - ymin) + 1e-20; });
    if (testing) {
      for (var k = 0; k < K; ++k) {
        assert(0 <= ypos[k] && ypos[k] <= 1,
            'bad y position: ypos[' + k + '] = ' + ypos[k]);
      }
    }

    var makeRoomForText = 1 - config.keyboard['wedges'].textHeight / innerHeight;
    for (var k = 0; k < K; ++k) {
      ypos[k] *= makeRoomForText;
    }

    var depthSorted = [];
    for (var k = 0; k < K; ++k) {
      depthSorted[k] = k;
    }
    depthSorted.sort(function(k1,k2){ return ypos[k1] - ypos[k2]; });

    var xtop = keys.map(function(f){ return pitches[f]; });
    if (testing) {
      for (var k = 0; k < K; ++k) {
        assert(0 <= xtop[k] && xtop[k] <= 1,
            'bad y position: xtop[' + k + '] = ' + xtop[k]);
      }
    }

    var radii = [];
    var width = 0;
    for (var k = 0; k < K; ++k) {
      width += radii[k] = Math.pow(probs.likes[k], 1 / temperature);
    }
    for (var k = 0; k < K; ++k) {
      radii[k] *= 0.5 / width;
    }

    var xbot = [radii[0]];
    for (var k = 1; k < K; ++k) {
      xbot[k] = xbot[k-1] + radii[k-1] + radii[k];
    }

    for (var k = 0; k < K; ++k) {
      var y = ypos[k];
      xbot[k] = xtop[k] + y * (xbot[k] - xtop[k]);
      radii[k] *= y;
    }

    this.keys = keys;
    this.depthSorted = depthSorted;
    this.radii = radii;
    this.xtop = xtop;
    this.xbot = xbot;
    this.ypos = ypos;

    var colorParam = this.harmony.prior.likes;
    var colorScale = 1 / Math.max.apply(Math, colorParam);
    var activeParam = this.harmony.dmass.likes;
    var color = this.color = [];
    var active = this.active = [];
    for (var k = 0; k < K; ++k) {
      var i = keys[k];
      color[k] = Math.sqrt(colorScale * colorParam[i]);
      active[k] = 1 - Math.exp(-activeParam[i]);
    }
  },

  /** @this {Keyboard} */
  draw: function () {
    var keys = this.keys;
    var depthSorted = this.depthSorted;
    var radii = this.radii;
    var xtop = this.xtop;
    var xbot = this.xbot;
    var ypos = this.ypos;

    var color = this.color;
    var active = this.active;

    var points = this.harmony.points;
    var context = this.context;
    var probs = this.probs;
    var keys = this.keys;

    var K = keys.length;
    var W = window.innerWidth;
    var H = window.innerHeight;
    var R = config.keyboard['wedges'].cornerRadius;

    context.clearRect(0, 0, W, H);
    var fracBars = this.fracBars;
    context.font = '10pt Helvetica';
    context.textAlign = 'center';

    for (var d = 0; d < K; ++d) {
      var k = depthSorted[d];

      var r = Math.round(255 * Math.min(1, color[k] + active[k]));
      var g = Math.round(255 * Math.max(0, color[k] - active[k]));
      context.fillStyle = 'rgb(' + r + ',' + g + ',' + g + ')';

      var Hy = H * ypos[k];
      var Wxt = W * xtop[k];
      var Wxb = W * xbot[k];
      var Wr = W * radii[k];

      // Version 1: triangles
      context.beginPath();
      context.moveTo(Wxt, 0);
      context.lineTo(Wxb - Wr, Hy);
      context.lineTo(Wxb + Wr, Hy);
      context.lineTo(Wxt, 0);
      context.fill();

      // Version 2: curved triangles
      //var Wxl = Wxb - Wr;
      //var Wxr = Wxb + Wr;
      //var Rx = R;
      //var Ry = Rx * Wr / Hy;
      //context.beginPath();
      //context.moveTo(Wxt - 0.5, 0);
      //context.lineTo(Wxl + (Wxt - Wxl) * Ry, Hy * (1-Ry));
      //context.quadraticCurveTo(Wxl, Hy, Wxl + Wr * Rx, Hy);
      //context.lineTo(Wxr - Wr * Rx, Hy);
      //context.quadraticCurveTo(Wxr, Hy, Wxr + (Wxt - Wxr) * Ry, Hy * (1-Ry));
      //context.lineTo(Wxt + 0.5, 0);
      //context.fill();

      if (this.harmony.isPinned(keys[k])) {
        this.drawPinMarker(context, Wxb, Math.max(10, Hy - 10), Math.min(5, Math.max(3, Wr * 0.45)));
      }

      if (color[k] < 0.1) continue;
      var point = points[keys[k]];
      var bar = fracBars[(point.numer > 9) + (point.denom > 9)];
      context.fillText(point.numer, Wxb, Hy + 12);
      context.fillText(bar, Wxb, Hy + 18);
      context.fillText(point.denom, Wxb, Hy + 26);
    }
  },

  /** @this {Keyboard} */
  hitTest: function (x01, y01) {
    var keys = this.keys;
    var depthSorted = this.depthSorted;
    var radii = this.radii;
    var xtop = this.xtop;
    var xbot = this.xbot;
    var ypos = this.ypos;

    for (var d = depthSorted.length - 1; d >= 0; --d) {
      var k = depthSorted[d];

      if (y01 <= ypos[k]) {
        var y = y01 / ypos[k];
        var r = Math.abs(y * xbot[k] + (1-y) * xtop[k] - x01);
        if (r <= y * radii[k]) {
          return keys[k];
        }
      }
    }
    return -1;
  },
  /** @this {Keyboard} */
  updateSwipe: function () {
    var x0 = this.swipeX0;
    var y0 = this.swipeY0;
    var x1 = this.swipeX1;
    var y1 = this.swipeY1;
    this.swipeX0 = x1;
    this.swipeY0 = y1;

    // TODO compute old,new vectors using old,new geometry (not new,new)
    if ((x0 === x1) && (y0 === y1)) return; // only works for new,new geometry

    var keys = this.keys;
    var ypos = this.ypos;
    var xtop = this.xtop;
    var xbot = this.xbot;

    var indices = [];
    for (var k = 0, K = keys.length; k < K; ++k) {
      var y = ypos[k];
      if ((y0 > y) || (y1 > y)) continue; // approximate

      var xt = xtop[k];
      var xb = xbot[k];
      var a = (xb - xt) / y;
      var a0 = (x0 - xt) / y0;
      var a1 = (x1 - xt) / y1;
      if ((a0 - a) * (a - a1) > 0) {
        indices.push(keys[k]);
      }
    }

    if (indices.length > 0) {
      this.onswipe(indices);
    }
  }
};

//----------------------------------------------------------------------------
// Visualization: spiral (log-pitch polar spiral; octaves align along rays)

Keyboard.styles['spiral'] = {

  /** @this {Keyboard} */
  _ensureSpiralCoords: function () {
    if (this._spiralTheta !== undefined && this._spiralTheta.length === this.harmony.length) {
      return;
    }
    var points = this.harmony.points;
    var N = points.length;
    var uMin = Math.log2(points[0].toNumber());
    var uMax = Math.log2(points[N - 1].toNumber());
    var uSpan = Math.max(Math.abs(uMin), Math.abs(uMax), 1e-6);
    var tanhScale = Math.tanh(uSpan / 3.4);

    var theta = this._spiralTheta = new Float64Array(N);
    var radNorm = this._spiralRadNorm = new Float64Array(N);
    for (var i = 0; i < N; ++i) {
      var u = Math.log2(points[i].toNumber());
      var frac = ((u % 1) + 1) % 1; // pitch class in [0, 1)
      theta[i] = -Math.PI * 0.5 + 2 * Math.PI * frac; // 12 o'clock = 1/1
      radNorm[i] = 0.5 + 0.5 * Math.tanh(u / 3.4) / tanhScale;
    }
    this._spiralUMin = uMin;
    this._spiralUMax = uMax;
    this._spiralTanhScale = tanhScale;
  },

  /** @this {Keyboard} */
  updateGeometry: function () {
    var keyThresh = config.keyboard['spiral'].keyThresh;
    this._ensureSpiralCoords();

    var energy = this.harmony.getEnergy(this.harmony.prior, this._energyBuf);
    var probs = MassVector.boltzmann(energy);

    var keys = probs.truncate(keyThresh);
    var K = keys.length;

    var ymin = Math.log(keyThresh);
    var scores = new Float64Array(K);
    var ymax = ymin + 1e-12;
    for (var k = 0; k < K; ++k) {
      var s = Math.log(probs.likes[k] + keyThresh);
      scores[k] = s;
      if (s > ymax) ymax = s;
    }
    var invSpan = 1 / (ymax - ymin);
    for (var k = 0; k < K; ++k) {
      scores[k] = (scores[k] - ymin) * invSpan;
    }

    var W = window.innerWidth;
    var H = window.innerHeight;
    var availW = Math.max(120, W - 16);
    var availH = Math.max(120, H - 52);
    var cx = W * 0.5;
    var cy = (H - 36) * 0.5;
    var rMax = 0.48 * Math.min(availW, availH);
    var rMin = 0.13 * rMax;
    var rRange = rMax - rMin;

    var theta = this._spiralTheta;
    var radNorm = this._spiralRadNorm;
    var px = new Float64Array(K);
    var py = new Float64Array(K);
    var pr = new Float64Array(K);

    for (var k = 0; k < K; ++k) {
      var idx = keys[k];
      var r = rMin + radNorm[idx] * rRange;
      var a = theta[idx];
      px[k] = cx + r * Math.cos(a);
      py[k] = cy + r * Math.sin(a);
      pr[k] = rMax * (0.015 + 0.088 * Math.pow(scores[k], 1.25));
    }

    // Draw smallest/dimmest first, largest/most-consonant on top
    var depthSorted = [];
    for (var k = 0; k < K; ++k) {
      depthSorted[k] = k;
    }
    depthSorted.sort(function (k1, k2) { return scores[k1] - scores[k2]; });

    this.keys = keys;
    this.depthSorted = depthSorted;
    this.spiralCx = cx;
    this.spiralCy = cy;
    this.spiralRMin = rMin;
    this.spiralRMax = rMax;
    this.spiralPx = px;
    this.spiralPy = py;
    this.spiralPr = pr;

    var colorParam = this.harmony.prior.likes;
    var colorScale = 1 / Math.max.apply(Math, colorParam);
    var activeParam = this.harmony.dmass.likes;
    var color = this.color = [];
    var active = this.active = [];
    for (var k = 0; k < K; ++k) {
      var i = keys[k];
      color[k] = Math.sqrt(colorScale * colorParam[i]);
      active[k] = 1 - Math.exp(-activeParam[i]);
    }
  },

  /** @this {Keyboard} */
  draw: function () {
    var keys = this.keys;
    var depthSorted = this.depthSorted;
    var px = this.spiralPx;
    var py = this.spiralPy;
    var pr = this.spiralPr;
    var color = this.color;
    var active = this.active;
    var points = this.harmony.points;
    var context = this.context;

    var K = keys.length;
    var W = window.innerWidth;
    var H = window.innerHeight;
    var cx = this.spiralCx;
    var cy = this.spiralCy;
    var rMin = this.spiralRMin;
    var rMax = this.spiralRMax;
    var rRange = rMax - rMin;

    context.clearRect(0, 0, W, H);

    // Subtle background spiral guide & 1/1 octave ray
    context.save();
    context.strokeStyle = 'rgba(255,255,255,0.09)';
    context.lineWidth = 1;
    context.beginPath();
    var steps = 240;
    var uMin = this._spiralUMin;
    var uMax = this._spiralUMax;
    var tanhScale = this._spiralTanhScale;
    for (var s = 0; s <= steps; ++s) {
      var u = uMin + (uMax - uMin) * (s / steps);
      var t = 0.5 + 0.5 * Math.tanh(u / 3.4) / tanhScale;
      var r = rMin + t * rRange;
      var a = -Math.PI * 0.5 + 2 * Math.PI * u;
      var gx = cx + r * Math.cos(a);
      var gy = cy + r * Math.sin(a);
      if (s === 0) context.moveTo(gx, gy);
      else context.lineTo(gx, gy);
    }
    context.stroke();

    // 1/1 octave vertical ray (12 o'clock)
    context.strokeStyle = 'rgba(255,255,255,0.14)';
    context.beginPath();
    context.moveTo(cx, cy - rMin);
    context.lineTo(cx, cy - rMax);
    context.stroke();
    context.restore();

    var fracBars = this.fracBars;
    context.textAlign = 'center';
    context.textBaseline = 'middle';

    for (var d = 0; d < K; ++d) {
      var k = depthSorted[d];
      var idx = keys[k];
      var x = px[k];
      var y = py[k];
      var rad = pr[k];
      if (rad < 1.5) continue;

      var rCol = Math.round(255 * Math.min(1, color[k] + active[k]));
      var gCol = Math.round(255 * Math.max(0, color[k] - active[k]));
      context.fillStyle = 'rgb(' + rCol + ',' + gCol + ',' + gCol + ')';
      context.strokeStyle = this.harmony.isPinned(idx)
        ? '#ff5252'
        : 'rgba(0,0,0,0.45)';
      context.lineWidth = this.harmony.isPinned(idx) ? 2.5 : 1;

      context.beginPath();
      context.arc(x, y, rad, 0, 2 * Math.PI);
      context.fill();
      context.stroke();

      if (this.harmony.isPinned(idx)) {
        this.drawPinMarker(context, x, y - rad + 2, Math.min(4.5, Math.max(3, rad * 0.2)));
      }

      if (rad < 10.5) continue;
      var fontSize = Math.round(Math.max(8, Math.min(13, rad * 0.46)));
      context.font = fontSize + 'px Helvetica';
      context.fillStyle = 'rgb(0,0,0)';
      var point = points[idx];
      var bar = fracBars[(point.numer > 9) + (point.denom > 9)];
      var dy = fontSize * 0.56;
      context.fillText(point.numer, x, y - dy);
      context.fillText(bar, x, y);
      context.fillText(point.denom, x, y + dy);
    }

    context.textBaseline = 'alphabetic';
  },

  /** @this {Keyboard} */
  hitTest: function (x01, y01) {
    var keys = this.keys;
    var depthSorted = this.depthSorted;
    var px = this.spiralPx;
    var py = this.spiralPy;
    var pr = this.spiralPr;

    var mx = x01 * window.innerWidth;
    var my = y01 * window.innerHeight;

    // Pass 1: exact circle hit (front-to-back)
    for (var d = depthSorted.length - 1; d >= 0; --d) {
      var k = depthSorted[d];
      var dx = mx - px[k];
      var dy = my - py[k];
      var r = pr[k];
      if (dx * dx + dy * dy <= r * r) {
        return keys[k];
      }
    }
    // Pass 2: forgiving touch target (12px min) for smaller keys
    for (var d = depthSorted.length - 1; d >= 0; --d) {
      var k = depthSorted[d];
      var dx = mx - px[k];
      var dy = my - py[k];
      var r = Math.max(pr[k], 12);
      if (dx * dx + dy * dy <= r * r) {
        return keys[k];
      }
    }
    return -1;
  },

  /** @this {Keyboard} */
  updateSwipe: function () {
    var x0 = this.swipeX0;
    var y0 = this.swipeY0;
    var x1 = this.swipeX1;
    var y1 = this.swipeY1;
    this.swipeX0 = x1;
    this.swipeY0 = y1;

    if (x0 === x1 && y0 === y1) return;

    var W = window.innerWidth;
    var H = window.innerHeight;
    var ax = x0 * W, ay = y0 * H;
    var bx = x1 * W, by = y1 * H;
    var segX = bx - ax, segY = by - ay;
    var segLen2 = segX * segX + segY * segY;
    if (segLen2 < 1e-6) return;

    var keys = this.keys;
    var px = this.spiralPx;
    var py = this.spiralPy;
    var pr = this.spiralPr;

    var indices = [];
    for (var k = 0, K = keys.length; k < K; ++k) {
      var r = pr[k];
      if (r < 4) continue;
      var cx = px[k], cy = py[k];
      var r2 = r * r;

      // Skip if the swipe started already inside this key
      var d0x = ax - cx, d0y = ay - cy;
      if (d0x * d0x + d0y * d0y <= r2) continue;

      // Closest point on segment [a, b] to circle center
      var t = ((cx - ax) * segX + (cy - ay) * segY) / segLen2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      var qx = ax + t * segX - cx;
      var qy = ay + t * segY - cy;
      if (qx * qx + qy * qy <= r2) {
        indices.push(keys[k]);
      }
    }

    if (indices.length > 0) {
      this.onswipe(indices);
    }
  }
};

//------------------------------------------------------------------------------
// Main

test('main', function(){
  var harmony = new Harmony(8);
  var synthesizer = new Synthesizer(harmony);
  var keyboard = new Keyboard(harmony, synthesizer);

  harmony.start();
  synthesizer.start();
  keyboard.start();

  keyboard.stop();
  synthesizer.stop();
  harmony.stop();
});

var main = function () {

  var styleEl = document.getElementById('style');
  var metricEl = document.getElementById('metric');
  var pauseButton = document.getElementById('pauseButton');
  var randomizeButton = document.getElementById('randomizeButton');
  var pinButton = document.getElementById('pinButton');
  var pinnedBar = document.getElementById('pinnedBar');
  var style = config.keyboard.defaultStyle;
  var metric = config.harmony.defaultMetric;

  var parseHash = function () {
    return new URLSearchParams(window.location.hash.replace(/^#/, ''));
  };
  var setHashParam = function (key, value) {
    var params = parseHash();
    params.set(key, value);
    window.location.hash = params.toString();
  };

  if (window.location.hash) {
    var params = parseHash();
    var hashStyle = params.get('style');
    if (hashStyle && hashStyle in Keyboard.styles) {
      style = hashStyle;
    }
    var hashMetric = params.get('metric');
    if (hashMetric && hashMetric in Rational.metrics) {
      metric = hashMetric;
    }
    if (params.has('random')) {
      var randomizeRate = parseFloat(params.get('random'));
      if (!isNaN(randomizeRate)) {
        log('setting randomize rate = ' + randomizeRate);
        config.harmony.randomizeRate = randomizeRate;
      }
    }
  }

  styleEl.value = style;
  if (metricEl) metricEl.value = metric;
  setHashParam('style', style);
  Keyboard.setStyle(style);

  var harmony = new Harmony(config.harmony.maxRadius);
  harmony.setMetric(metric);
  var synthesizer = new Synthesizer(harmony);
  var keyboard = new Keyboard(harmony, synthesizer);

  log('using ' + harmony.length + ' keys');

  var running = false;
  var rafId = null;
  var lastRafTime = 0;
  var tick = function () {
    if (!running) return;
    lastRafTime = Date.now();
    harmony.updateDiffusion();
    synthesizer.update();
    keyboard.update();
    rafId = requestAnimationFrame(tick);
  };
  // When the tab is hidden or occluded, requestAnimationFrame pauses, so the
  // AudioWorklet's unthrottled ~20 Hz clock keeps harmony diffusion & randomize
  // drift evolving smoothly without wasting GPU/CPU on off-screen canvas draws.
  synthesizer.onTick = function () {
    if (!running) return;
    if (document.hidden || Date.now() - lastRafTime > 80) {
      harmony.updateDiffusion();
      synthesizer.update();
    }
  };
  var startRunning = function () {
    if (!running) {
      document.title = 'The Rational Keyboard';
      lastRafTime = Date.now();
      harmony.start(false);
      keyboard.start(false);
      synthesizer.start();
      running = true;
      rafId = requestAnimationFrame(tick);
    }
  };
  var stopRunning = function () {
    if (running) {
      document.title = 'The Rational Keyboard (paused)';
      running = false;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      synthesizer.stop();
      keyboard.stop();
      harmony.stop();
    }
  };

  var bgUp = '#444444';
  var bgDown = '#662222';
  if (harmony.randomizeRate !== 0.0) {
    randomizeButton.style.backgroundColor = bgDown;
  }
  var toggleRunning = function () {
    if (running) {
      stopRunning();
      pauseButton.style.backgroundColor = bgDown;
    } else {
      startRunning();
      pauseButton.style.backgroundColor = bgUp;
    }
  };
  var toggleRandom = function () {
    if (harmony.randomizeRate === 0.0) {
      harmony.randomizeRate = 1.0;
      randomizeButton.style.backgroundColor = bgDown;
    } else {
      harmony.randomizeRate = 0.0;
      randomizeButton.style.backgroundColor = bgUp;
    }
  };
  var renderPinnedBar = function () {
    if (!pinnedBar) return;
    if (harmony.pinned.size === 0) {
      pinnedBar.style.display = 'none';
      pinnedBar.innerHTML = '';
      return;
    }
    var indices = Array.from(harmony.pinned).sort(function (a, b) { return a - b; });
    pinnedBar.innerHTML = '';
    var label = document.createElement('span');
    label.textContent = '\u25C9';
    label.style.color = '#ff6b6b';
    pinnedBar.appendChild(label);

    for (var i = 0; i < indices.length; ++i) {
      (function (idx) {
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'pin-chip';
        chip.textContent = harmony.points[idx].toString();
        chip.title = 'Unpin ' + chip.textContent;
        chip.addEventListener('click', function () {
          harmony.togglePin(idx);
          renderPinnedBar();
        });
        pinnedBar.appendChild(chip);
      })(indices[i]);
    }

    var clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'pin-clear';
    clearBtn.textContent = '\u00D7';
    clearBtn.title = 'Clear all pinned drones (Esc)';
    clearBtn.addEventListener('click', function () {
      harmony.clearPins();
      renderPinnedBar();
    });
    pinnedBar.appendChild(clearBtn);
    pinnedBar.style.display = 'flex';
  };
  keyboard.onPinChange = renderPinnedBar;

  var togglePinMode = function () {
    keyboard.pinMode = !keyboard.pinMode;
    pinButton.style.backgroundColor = keyboard.pinMode ? bgDown : bgUp;
  };

  pauseButton.addEventListener('click', toggleRunning);
  randomizeButton.addEventListener('click', toggleRandom);
  if (pinButton) {
    pinButton.addEventListener('click', togglePinMode);
  }
  document.addEventListener('keyup', function (e) {
    switch (e.key) {
      case 'Escape':
        if (harmony.pinned.size > 0) {
          harmony.clearPins();
          renderPinnedBar();
        } else {
          toggleRunning();
        }
        break;
      case ' ': toggleRandom(); break;
    }
  });

  var applyStyle = function (newStyle) {
    if (!(newStyle in Keyboard.styles)) return;
    var wasRunning = running;
    stopRunning();

    styleEl.value = newStyle;
    Keyboard.setStyle(newStyle);

    if (wasRunning) {
      startRunning();
    } else {
      window.dispatchEvent(new Event('resize'));
    }
  };

  var applyMetric = function (newMetric) {
    if (!(newMetric in Rational.metrics)) return;
    if (metricEl) metricEl.value = newMetric;
    harmony.setMetric(newMetric);
    if (!running) {
      harmony.prior = MassVector.boltzmann(harmony.getEnergy(harmony.mass, harmony._energyBuf));
      keyboard.updateGeometry();
      keyboard.draw();
    }
  };

  window.addEventListener('hashchange', function () {
    var params = parseHash();
    var hashStyle = params.get('style');
    if (hashStyle && hashStyle in Keyboard.styles && styleEl.value !== hashStyle) {
      applyStyle(hashStyle);
    }
    var hashMetric = params.get('metric');
    if (hashMetric && hashMetric in Rational.metrics && harmony.metric !== hashMetric) {
      applyMetric(hashMetric);
    }
  });

  styleEl.addEventListener('change', function () {
    var newStyle = styleEl.value;
    setHashParam('style', newStyle);
    applyStyle(newStyle);
  });

  if (metricEl) {
    metricEl.addEventListener('change', function () {
      var newMetric = metricEl.value;
      setHashParam('metric', newMetric);
      applyMetric(newMetric);
    });
  }

  var unlockAudio = function () {
    synthesizer.unlock();
  };
  window.addEventListener('pointerdown', unlockAudio, { capture: true });
  window.addEventListener('touchend', unlockAudio, { capture: true });
  window.addEventListener('click', unlockAudio, { capture: true });
  window.addEventListener('keydown', unlockAudio, { capture: true });
  var audioPrompt = document.getElementById('audioPrompt');
  if (audioPrompt) {
    audioPrompt.addEventListener('click', unlockAudio);
  }

  startRunning();
};

document.addEventListener('DOMContentLoaded', function () {

  if (!verifyBrowser()) return;

  var canvas = document.getElementById('canvas');
  var context = canvas.getContext('2d');
  var resizeCanvas = function () {
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  if (window.location.hash && window.location.hash.slice(1) === 'test') {

    document.title = 'The Rational Keyboard - Unit Test';
    test.runAll(function () {
      document.title = 'The Rational Keyboard';
      window.location.hash = '';
      main();
    });

  } else {

    main();

  }
});

