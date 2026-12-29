// Rich 6-mode Stereo Underwater & Mountain Stream Soundscape Synthesizer (Web Audio API)
// Modes:
//   1. churaumi    - 大水槽の水流と立体エアストーン気泡（美ら海）
//   2. coral       - 荒磯・珊瑚礁の波と潮騒（珊瑚波）
//   3. keiryu      - 源流・湿原の澄んだせせらぎ＋カジカガエル遠景（渓流）
//   4. whale       - 広大な深海の静寂とザトウクジラの歌、遠いイルカのホイッスルとシャチの声（深海鯨）
//   5. suikinkutsu - 和の水琴窟と澄んだ水滴の響き（水琴窟）
//   6. ambient     - 夜間水族館ヒーリング・シマーパッド（癒音）

class AquariumAudioEngine {
  constructor(defaultOn = false, initialMode = "churaumi") {
    this.ctx = null;
    this.master = null;
    this.dryBus = null;
    this.wetBus = null;
    this.reverb = null;
    this.enabled = !!defaultOn;
    this.mode = initialMode;
    this.volume = 0.64;
    this.started = false;

    // 3-Mac physical spatial surround state (updated from server meta.order)
    this.spatial = { role: "center", screenX: 1600, screenW: 1600, worldW: 4400, isPortrait: false };
    this._panBias = 0;

    this._noiseBuf = null;
    this._brownBuf = null;
    this._pinkBuf = null;

    // Continuous layer gain nodes for smooth 1.2s crossfades between modes
    this.layers = {};
    this._timers = [];
    this._chordIdx = 0;
  }

  init() {
    if (this.started) {
      if (this.ctx && this.ctx.state === "suspended" && this.enabled) {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;

    this.ctx = new AC();
    const sr = this.ctx.sampleRate;

    // Master compressor & gain for warm, full, never-clipping sound
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 18;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.02;
    comp.release.value = 0.25;

    this.master = this.ctx.createGain();
    this.master.gain.value = this.enabled ? this.volume : 0.0001;
    this.master.connect(comp);
    comp.connect(this.ctx.destination);

    // Stereo Lush Hall / Underwater Convolver Reverb (3.4s procedural stereo IR)
    this.dryBus = this.ctx.createGain();
    this.dryBus.gain.value = 0.82;
    this.dryBus.connect(this.master);

    this.wetBus = this.ctx.createGain();
    this.wetBus.gain.value = 0.56;

    this.reverb = this.ctx.createConvolver();
    this.reverb.buffer = this._createReverbIR(3.4, 2.6);
    const revLP = this.ctx.createBiquadFilter();
    revLP.type = "lowpass";
    revLP.frequency.value = 4200;
    this.wetBus.connect(this.reverb);
    this.reverb.connect(revLP);
    revLP.connect(this.master);

    // Pre-generate 6s Stereo White, Pink, Brown noise buffers
    const len = sr * 6;
    this._noiseBuf = this.ctx.createBuffer(2, len, sr);
    this._pinkBuf = this.ctx.createBuffer(2, len, sr);
    this._brownBuf = this.ctx.createBuffer(2, len, sr);

    for (let ch = 0; ch < 2; ch++) {
      const w = this._noiseBuf.getChannelData(ch);
      const p = this._pinkBuf.getChannelData(ch);
      const b = this._brownBuf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, lastB = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        w[i] = white;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
        lastB = (lastB + 0.02 * white) / 1.02;
        b[i] = lastB * 3.3;
      }
    }

    this._buildContinuousBeds();
    this.started = true;
    this._applyModeMix(true);
    this._startSchedulers();

    if (this.enabled && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  _createReverbIR(seconds, decay) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const ir = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(1 - t, decay) * Math.min(1, i / (sr * 0.015));
        const n = Math.random() * 2 - 1;
        lp = lp * 0.45 + n * 0.55; // warm underwater damping
        d[i] = lp * env;
      }
    }
    return ir;
  }

  _buildContinuousBeds() {
    const ctx = this.ctx;

    // 1) Deep Aquarium Current bed (used in churaumi, whale, suikinkutsu, ambient)
    const curSrc = ctx.createBufferSource();
    curSrc.buffer = this._brownBuf;
    curSrc.loop = true;
    const curLP = ctx.createBiquadFilter();
    curLP.type = "lowpass";
    curLP.frequency.value = 220;
    curLP.Q.value = 0.9;
    const curLfo = ctx.createOscillator();
    curLfo.frequency.value = 0.13;
    const curLfoG = ctx.createGain();
    curLfoG.gain.value = 72;
    curLfo.connect(curLfoG);
    curLfoG.connect(curLP.frequency);
    curLfo.start();
    const curGain = ctx.createGain();
    curGain.gain.value = 0.0001;
    curSrc.connect(curLP);
    curLP.connect(curGain);
    curGain.connect(this.dryBus);
    curGain.connect(this.wetBus);
    curSrc.start();
    this.layers.current = curGain;

    // 2) Fine Air-stone Micro-Hiss bed (gentle fizzy tank oxygenator)
    const fizzSrc = ctx.createBufferSource();
    fizzSrc.buffer = this._pinkBuf;
    fizzSrc.loop = true;
    const fizzBP = ctx.createBiquadFilter();
    fizzBP.type = "bandpass";
    fizzBP.frequency.value = 1350;
    fizzBP.Q.value = 1.1;
    const fizzGain = ctx.createGain();
    fizzGain.gain.value = 0.0001;
    fizzSrc.connect(fizzBP);
    fizzBP.connect(fizzGain);
    fizzGain.connect(this.dryBus);
    fizzGain.connect(this.wetBus);
    fizzSrc.start();
    this.layers.fizz = fizzGain;

    // 3) Coral Reef Ocean Waves (dual-band slow surf swell: deep body + airy foam wash)
    const waveBodySrc = ctx.createBufferSource();
    waveBodySrc.buffer = this._pinkBuf;
    waveBodySrc.loop = true;
    const waveLP = ctx.createBiquadFilter();
    waveLP.type = "lowpass";
    waveLP.frequency.value = 460;
    const waveMod = ctx.createGain();
    waveMod.gain.value = 0.52;

    const waveLfo = ctx.createOscillator();
    waveLfo.type = "sine";
    waveLfo.frequency.value = 0.115; // ~8.7s gentle Okinawa reef surf cycle
    const waveLfoG = ctx.createGain();
    waveLfoG.gain.value = 0.42;
    waveLfo.connect(waveLfoG);
    waveLfoG.connect(waveMod.gain);
    const waveFreqG = ctx.createGain();
    waveFreqG.gain.value = 340;
    waveLfo.connect(waveFreqG);
    waveFreqG.connect(waveLP.frequency);
    waveLfo.start();

    const waveGain = ctx.createGain();
    waveGain.gain.value = 0.0001;
    waveBodySrc.connect(waveLP);
    waveLP.connect(waveMod);
    waveMod.connect(waveGain);
    waveGain.connect(this.dryBus);
    waveGain.connect(this.wetBus);
    waveBodySrc.start();
    this.layers.waves = waveGain;

    // 4) Deep Ocean Abyss Sub-Drone (rich warm 55Hz/82Hz underwater resonance for whale mode)
    const droneGain = ctx.createGain();
    droneGain.gain.value = 0.0001;
    for (const [freq, amp] of [[55.0, 0.16], [82.41, 0.10], [110.0, 0.06]]) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      const og = ctx.createGain();
      og.gain.value = amp;
      osc.connect(og);
      og.connect(droneGain);
      osc.start();
    }
    droneGain.connect(this.wetBus);
    droneGain.connect(this.dryBus);
    this.layers.abyss = droneGain;

    // 5) Night Aquarium Healing Shimmer Pad (warm resonant filter over soft voices)
    const padGain = ctx.createGain();
    padGain.gain.value = 0.0001;
    padGain.connect(this.wetBus);
    padGain.connect(this.dryBus);
    this.layers.pad = padGain;

    // 6) Clear Mountain Stream / Headwater Babbling Brook bed (dual stereo filtered flow)
    const streamGain = ctx.createGain();
    streamGain.gain.value = 0.0001;
    for (const [freq, q, panVal, amp, lfoHz] of [
      [620, 1.4, -0.45, 0.34, 0.23],
      [1480, 1.8, 0.45, 0.22, 0.31],
      [260, 0.9, 0.0, 0.38, 0.14],
    ]) {
      const sSrc = ctx.createBufferSource();
      sSrc.buffer = this._pinkBuf;
      sSrc.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = freq < 350 ? "lowpass" : "bandpass";
      bp.frequency.value = freq;
      bp.Q.value = q;
      const sLfo = ctx.createOscillator();
      sLfo.frequency.value = lfoHz;
      const sLfoG = ctx.createGain();
      sLfoG.gain.value = freq * 0.22;
      sLfo.connect(sLfoG);
      sLfoG.connect(bp.frequency);
      sLfo.start();
      const sg = ctx.createGain();
      sg.gain.value = amp;
      const sp = this._pan(panVal);
      sSrc.connect(bp); bp.connect(sg); sg.connect(sp); sp.connect(streamGain);
      sSrc.start(0, Math.random() * 4);
    }
    streamGain.connect(this.dryBus);
    streamGain.connect(this.wetBus);
    this.layers.stream = streamGain;
  }

  setSpatial(cfg) {
    if (!cfg) return;
    this.spatial = { ...this.spatial, ...cfg };
    this._panBias = cfg.role === "left" ? -0.22 : cfg.role === "right" ? 0.22 : 0;
    if (this.started) this._applyModeMix(false);
  }

  // Computes physical distance attenuation, water low-pass damping, and pan for a world-x event
  _eventBus(wx) {
    const ctx = this.ctx;
    if (typeof wx !== "number" || !Number.isFinite(wx)) {
      const g = ctx.createGain();
      g.gain.value = 1;
      g.connect(this.dryBus);
      g.connect(this.wetBus);
      return g;
    }
    const { screenX, screenW, worldW } = this.spatial;
    const cx = screenX + screenW * 0.5;
    const dx = wx - cx;
    const normDist = Math.abs(dx) / Math.max(1, worldW * 0.45);
    const prox = Math.max(0.20, 1.0 / (1.0 + normDist * normDist * 1.55));
    const localPan = Math.max(-0.85, Math.min(0.85, (dx / Math.max(400, screenW)) * 0.7 + this._panBias));

    const input = ctx.createGain();
    input.gain.value = prox;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    // Far sounds lose high-frequency crispness as they travel underwater across the desk
    lp.frequency.value = Math.max(1400, 16000 * Math.pow(prox, 1.25));
    const pan = this._pan(localPan);
    const drySend = ctx.createGain();
    drySend.gain.value = 0.35 + 0.65 * prox;
    const wetSend = ctx.createGain();
    wetSend.gain.value = 0.65 + 0.55 * (1 - prox);

    input.connect(lp);
    lp.connect(pan);
    pan.connect(drySend); drySend.connect(this.dryBus);
    pan.connect(wetSend); wetSend.connect(this.wetBus);
    return input;
  }

  _applyModeMix(instant = false) {
    if (!this.ctx || !this.started) return;
    const now = this.ctx.currentTime;
    const tc = instant ? 0.05 : 0.65;
    const base = {
      churaumi:    { current: 0.42, fizz: 0.13, waves: 0.0001, abyss: 0.0001, pad: 0.0001, stream: 0.0001 },
      coral:       { current: 0.16, fizz: 0.04, waves: 0.58,   abyss: 0.0001, pad: 0.0001, stream: 0.0001 },
      keiryu:      { current: 0.13, fizz: 0.04, waves: 0.0001, abyss: 0.0001, pad: 0.0001, stream: 0.64   },
      whale:       { current: 0.30, fizz: 0.03, waves: 0.0001, abyss: 0.38,   pad: 0.0001, stream: 0.0001 },
      suikinkutsu: { current: 0.21, fizz: 0.05, waves: 0.0001, abyss: 0.0001, pad: 0.0001, stream: 0.14   },
      ambient:     { current: 0.20, fizz: 0.05, waves: 0.0001, abyss: 0.15,   pad: 0.76,   stream: 0.0001 },
    }[this.mode] || { current: 0.38, fizz: 0.11, waves: 0.0001, abyss: 0.0001, pad: 0.0001, stream: 0.0001 };

    // Per-Mac surround voicing: waterfall/aeration sparkle strongest on portrait/right (picard),
    // deep ocean bass & focal warmth anchored in center (scotty), expansive surf/ambience on left (spock).
    const roleMul = this.spatial.isPortrait
      ? { current: 0.78, fizz: 1.45, waves: 0.92, abyss: 0.72, pad: 0.85, stream: 1.25 }
      : this.spatial.role === "left"
      ? { current: 1.05, fizz: 0.65, waves: 1.12, abyss: 0.92, pad: 0.96, stream: 0.92 }
      : this.spatial.role === "right"
      ? { current: 0.88, fizz: 1.25, waves: 1.02, abyss: 0.82, pad: 0.90, stream: 1.12 }
      : { current: 0.95, fizz: 0.75, waves: 0.90, abyss: 1.15, pad: 1.04, stream: 0.86 };

    for (const [k, v] of Object.entries(base)) {
      const node = this.layers[k];
      if (!node) continue;
      const target = v <= 0.0002 ? 0.0001 : v * (roleMul[k] || 1);
      node.gain.cancelScheduledValues(now);
      node.gain.setTargetAtTime(target, now, tc);
    }

    // Play an immediate signature cue when switching modes (staggered slightly per Mac for wide surround!)
    const stagger = this.spatial.role === "left" ? 0 : this.spatial.role === "center" ? 280 : 560;
    if (this.enabled && !instant) {
      if (this.mode === "whale" && this.spatial.role === "center") setTimeout(() => this._playWhaleSong(), 260);
      else if (this.mode === "suikinkutsu") setTimeout(() => this._playSuikinkutsuDrop(true), 120 + stagger);
      else if (this.mode === "ambient") setTimeout(() => this._playAmbientChord(), 120 + stagger * 0.5);
      else if (this.mode === "keiryu" && this.spatial.role !== "center") setTimeout(() => this._playKajikaFrog(), 350 + stagger);
      else if (this.mode === "churaumi") setTimeout(() => this._playBubbleCluster(), 100 + stagger);
    }
  }

  setMode(mode) {
    if (!["churaumi", "coral", "keiryu", "whale", "suikinkutsu", "ambient"].includes(mode)) return;
    const changed = this.mode !== mode;
    this.mode = mode;
    if (this.started && changed) this._applyModeMix(false);
  }

  setEnabled(flag) {
    this.enabled = !!flag;
    if (this.enabled && !this.started) this.init();
    if (!this.ctx || !this.master) return;
    if (this.enabled && this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(this.enabled ? this.volume : 0.0001, now, 0.16);
  }

  setVolume(val) {
    this.volume = Math.max(0.05, Math.min(1.0, val));
    if (!this.ctx || !this.master || !this.enabled) return;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(this.volume, now, 0.08);
  }

  // --- Event Voices ---
  _pan(val) {
    if (this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-0.88, Math.min(0.88, val + (this._panBias || 0)));
      return p;
    }
    return this.ctx.createGain();
  }

  _playBubble(pitchMul = 1.0, ampScale = 1.0, panPos = null) {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    const f0 = (260 + Math.random() * 480) * pitchMul;
    const dur = 0.055 + Math.random() * 0.055;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f0 * (1.55 + Math.random() * 0.45), now + dur);

    const g = this.ctx.createGain();
    const peak = (0.065 + Math.random() * 0.045) * ampScale;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.010);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.012);

    const pan = this._pan(panPos !== null ? panPos : (Math.random() * 1.4 - 0.7));
    osc.connect(g);
    g.connect(pan);
    pan.connect(this.dryBus);
    pan.connect(this.wetBus);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  _playBubbleCluster() {
    const pan = Math.random() * 1.3 - 0.65;
    const n = 2 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      setTimeout(() => this._playBubble(0.85 + i * 0.14, 0.9, pan + (Math.random() - 0.5) * 0.15), i * (65 + Math.random() * 55));
    }
  }

  _playReefShrimpSnap() {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 3200 + Math.random() * 3400;
    bp.Q.value = 3.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.06 + Math.random() * 0.05, now + 0.0012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.012);
    const pan = this._pan(Math.random() * 1.6 - 0.8);
    src.connect(bp); bp.connect(g); g.connect(pan); pan.connect(this.dryBus);
    src.start(now, Math.random() * 4, 0.018);
  }

  _playWhaleSong() {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    // Authentic humpback whale eerie haunting phrase (fundamental + warm harmonics + vibrato)
    const motifs = [
      { f1: 196, f2: 294, f3: 175, dur: 4.6 },
      { f1: 246, f2: 164, f3: 138, dur: 5.2 },
      { f1: 147, f2: 220, f3: 330, dur: 4.8 },
      { f1: 311, f2: 233, f3: 185, dur: 4.2 },
    ];
    const m = motifs[Math.floor(Math.random() * motifs.length)];
    const pan = this._pan(Math.random() * 1.2 - 0.6);

    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 920;
    lp.Q.value = 2.0;
    lp.connect(pan);
    pan.connect(this.wetBus);
    pan.connect(this.dryBus);

    const vib = this.ctx.createOscillator();
    vib.frequency.value = 3.2 + Math.random() * 1.6;
    const vibG = this.ctx.createGain();
    vibG.gain.value = 4.5;
    vib.connect(vibG);
    vib.start(now);
    vib.stop(now + m.dur + 0.3);

    for (const [mult, amp, type] of [[1, 0.14, "sine"], [2, 0.055, "triangle"], [3, 0.02, "sine"]]) {
      const osc = ctx_osc(this.ctx, type);
      osc.frequency.setValueAtTime(m.f1 * mult, now);
      osc.frequency.exponentialRampToValueAtTime(m.f2 * mult, now + m.dur * 0.42);
      osc.frequency.exponentialRampToValueAtTime(m.f3 * mult, now + m.dur);
      vibG.connect(osc.frequency);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(amp, now + m.dur * 0.28);
      env.gain.setValueAtTime(amp * 0.85, now + m.dur * 0.62);
      env.gain.exponentialRampToValueAtTime(0.0001, now + m.dur);

      osc.connect(env);
      env.connect(lp);
      osc.start(now);
      osc.stop(now + m.dur + 0.15);
    }
  }

  // A route into the reverb for something far away: muffled, panned, mostly echo.
  _distant(cutoff, dry = 0.25) {
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = cutoff;
    const pan = this._pan(Math.random() * 1.5 - 0.75), near = this.ctx.createGain();
    near.gain.value = dry;
    lp.connect(pan);
    pan.connect(this.wetBus);
    pan.connect(near);
    near.connect(this.dryBus);
    return lp;
  }

  // Bottlenose dolphin: a signature whistle, the same looping contour repeated two or three times with its
  // overtones, sometimes closed by a rattle of echolocation clicks.
  _playDolphinWhistle() {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const ctx = this.ctx, out = this._distant(9000), now = ctx.currentTime + 0.02;
    const contours = [      // kHz-scale contours, as multiples of the base
      [1.00, 1.55, 1.95, 1.60, 1.10],
      [1.60, 1.05, 1.30, 1.90, 2.05],
      [1.00, 1.25, 1.10, 1.70, 1.35],
    ];
    const shape = contours[Math.floor(Math.random() * contours.length)];
    const base = 3300 + Math.random() * 1500, loops = 2 + Math.floor(Math.random() * 2), dur = 0.42 + Math.random() * 0.26;
    let t0 = now;
    for (let l = 0; l < loops; l++) {
      for (const [mult, amp] of [[1, 0.052], [2, 0.014], [3, 0.0044]]) {
        const osc = ctx_osc(ctx, "sine"), g = ctx.createGain();
        const curve = new Float32Array(48);
        for (let i = 0; i < curve.length; i++) {
          const x = i / (curve.length - 1) * (shape.length - 1), j = Math.min(shape.length - 2, Math.floor(x)), k = x - j, e = k * k * (3 - 2 * k);
          curve[i] = Math.min(ctx.sampleRate * 0.46, base * mult * (shape[j] + (shape[j + 1] - shape[j]) * e));
        }
        osc.frequency.setValueCurveAtTime(curve, t0, dur);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(amp, t0 + dur * 0.18);
        g.gain.setValueAtTime(amp * 0.8, t0 + dur * 0.70);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g);
        g.connect(out);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      }
      t0 += dur + 0.10 + Math.random() * 0.06;
    }
    if (Math.random() < 0.5) {
      const clicks = 14 + Math.floor(Math.random() * 14);
      for (let i = 0; i < clicks; i++) {
        t0 += 0.045 * (1 - i / clicks * 0.7);           // the train speeds up as it homes in
        const src = ctx.createBufferSource(), hp = ctx.createBiquadFilter(), g = ctx.createGain();
        src.buffer = this._noiseBuf;
        hp.type = "bandpass"; hp.frequency.value = 5200; hp.Q.value = 1.4;
        g.gain.setValueAtTime(0.055, t0);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.006);
        src.connect(hp); hp.connect(g); g.connect(out);
        src.start(t0, Math.random() * 4, 0.008);
      }
    }
  }

  // Orca: a pulsed call. A buzzing low voice and a clear high one glide together, bend and snap upward.
  _playOrcaCall() {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const ctx = this.ctx, out = this._distant(3600, 0.16), now = ctx.currentTime + 0.02;
    const calls = 1 + Math.floor(Math.random() * 2);
    for (let c = 0; c < calls; c++) {
      const t0 = now + c * (1.25 + Math.random() * 0.4), dur = 0.75 + Math.random() * 0.35, f = 560 + Math.random() * 180;
      const g = ctx.createGain(), formant = ctx.createBiquadFilter();
      formant.type = "bandpass"; formant.frequency.value = 1500; formant.Q.value = 0.8;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.150, t0 + 0.07);
      g.gain.setValueAtTime(0.120, t0 + dur * 0.72);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      for (const [mult, amp, type] of [[1, 0.55, "sawtooth"], [4.02, 0.30, "sine"], [2, 0.18, "triangle"]]) {
        const osc = ctx_osc(ctx, type), og = ctx.createGain();
        og.gain.value = amp;
        osc.frequency.setValueAtTime(f * mult * 0.86, t0);
        osc.frequency.exponentialRampToValueAtTime(f * mult * 1.12, t0 + dur * 0.22);
        osc.frequency.exponentialRampToValueAtTime(f * mult, t0 + dur * 0.70);
        osc.frequency.exponentialRampToValueAtTime(f * mult * 1.62, t0 + dur);
        osc.connect(og); og.connect(formant);
        osc.start(t0); osc.stop(t0 + dur + 0.03);
      }
      formant.connect(g); g.connect(out);
    }
  }

  _playSuikinkutsuDrop(strong = false) {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    // Japanese Hirajoshi / Yo pentatonic resonant water-harp notes
    const scale = [392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66];
    const base = scale[Math.floor(Math.random() * scale.length)];
    const pan = this._pan(Math.random() * 1.1 - 0.55);
    pan.connect(this.wetBus);
    pan.connect(this.dryBus);

    // 1) Initial ceramic water droplet "plip"
    const plip = this.ctx.createOscillator();
    plip.type = "sine";
    plip.frequency.setValueAtTime(base * 0.72, now);
    plip.frequency.exponentialRampToValueAtTime(base * 1.42, now + 0.045);
    const pg = this.ctx.createGain();
    pg.gain.setValueAtTime(0.0001, now);
    pg.gain.linearRampToValueAtTime(strong ? 0.11 : 0.07, now + 0.006);
    pg.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    plip.connect(pg); pg.connect(pan);
    plip.start(now); plip.stop(now + 0.07);

    // 2) Crystalline subterranean jar harmonic ring ("Kin...")
    for (const [ratio, amp, dur] of [[1.0, 0.13, 2.6], [2.01, 0.055, 1.8], [3.14, 0.022, 1.1]]) {
      const osc = this.ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = base * ratio;
      const g = this.ctx.createGain();
      const peak = amp * (strong ? 1.15 : (0.65 + Math.random() * 0.5));
      g.gain.setValueAtTime(0.0001, now + 0.015);
      g.gain.linearRampToValueAtTime(peak, now + 0.032);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g); g.connect(pan);
      osc.start(now + 0.015);
      osc.stop(now + dur + 0.1);
    }
  }

  _playAmbientChord() {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    if (this.mode !== "ambient") return;
    const now = this.ctx.currentTime;
    // Lush nocturnal aquarium progression: Dmaj9 -> Bm11 -> Gmaj9 -> Asus4
    const chords = [
      [146.83, 220.00, 277.18, 329.63, 440.00],
      [123.47, 220.00, 293.66, 369.99, 440.00],
      [196.00, 246.94, 293.66, 369.99, 493.88],
      [110.00, 220.00, 293.66, 329.63, 440.00],
    ];
    const notes = chords[this._chordIdx++ % chords.length];
    const dur = 9.5;

    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(480, now);
    lp.frequency.linearRampToValueAtTime(1180, now + dur * 0.45);
    lp.frequency.linearRampToValueAtTime(520, now + dur);
    lp.connect(this.layers.pad);

    notes.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx === 0 ? "sine" : "triangle";
      osc.frequency.value = f * (1 + (Math.random() - 0.5) * 0.003);
      const g = this.ctx.createGain();
      const peak = idx === 0 ? 0.095 : 0.048;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(peak, now + 2.8);
      g.gain.setValueAtTime(peak * 0.85, now + 6.2);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      const pan = this._pan((idx - 2) * 0.28);
      osc.connect(g); g.connect(pan); pan.connect(lp);
      osc.start(now);
      osc.stop(now + dur + 0.1);
    });
  }

  triggerDrop(wx) {
    this.init();
    if (!this.ctx || !this.enabled) return;
    if (typeof wx === "number") {
      const { screenX, screenW, worldW } = this.spatial;
      const dist = Math.abs(wx - (screenX + screenW * 0.5)) / Math.max(1, worldW * 0.45);
      const prox = Math.max(0.18, 1.0 / (1.0 + dist * dist * 1.8));
      if (this.mode === "suikinkutsu") {
        if (prox > 0.45) this._playSuikinkutsuDrop(true);
      } else {
        for (let i = 0; i < 4; i++) {
          setTimeout(() => this._playBubble(1.25 - i * 0.11, 1.15 * prox), i * 52);
        }
      }
      return;
    }
    if (this.mode === "suikinkutsu") {
      this._playSuikinkutsuDrop(true);
    } else {
      for (let i = 0; i < 4; i++) {
        setTimeout(() => this._playBubble(1.25 - i * 0.11, 1.15), i * 52);
      }
    }
  }

  // Deep underwater splash when angler drops live squid rig from surface
  triggerRigSplash(wx) {
    this.init();
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
    const src = this.ctx.createBufferSource();
    src.buffer = this._pinkBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(920, now);
    bp.frequency.exponentialRampToValueAtTime(240, now + 0.55);
    bp.Q.value = 1.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.28, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.62);
    src.connect(bp); bp.connect(g); g.connect(out);
    src.start(now, Math.random() * 2, 0.65);
    for (let i = 0; i < 6; i++) {
      setTimeout(() => this._playBubble(0.8 + i * 0.14, 1.1 * out.gain.value), 60 + i * 55);
    }
  }

  // Heavy underwater Kue grouper strike ("Zudon!") + singing heavy reel drag ("Jijijijiii!")
  triggerKueStrike(wx) {
    this.init();
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
    // 1) Low underwater suction-thump of a giant Kue engulfing the squid
    const thump = this.ctx.createOscillator();
    thump.type = "sine";
    thump.frequency.setValueAtTime(118, now);
    thump.frequency.exponentialRampToValueAtTime(34, now + 0.36);
    const tg = this.ctx.createGain();
    tg.gain.setValueAtTime(0.0001, now);
    tg.gain.linearRampToValueAtTime(0.42, now + 0.015);
    tg.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
    thump.connect(tg); tg.connect(out);
    thump.start(now); thump.stop(now + 0.45);

    // 2) Heavy big-game spinning/lever-drag reel screaming clicks ("Jiiiii-jijijiii!")
    for (let i = 0; i < 22; i++) {
      const t0 = now + 0.14 + i * (0.032 + (i > 12 ? (i - 12) * 0.004 : 0));
      const click = this.ctx.createOscillator();
      click.type = "triangle";
      click.frequency.setValueAtTime(2200 + (i % 3) * 180, t0);
      click.frequency.exponentialRampToValueAtTime(1150, t0 + 0.014);
      const cg = this.ctx.createGain();
      cg.gain.setValueAtTime(0.0001, t0);
      cg.gain.linearRampToValueAtTime(0.075, t0 + 0.002);
      cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.018);
      click.connect(cg); cg.connect(out);
      click.start(t0); click.stop(t0 + 0.022);
    }

    // 3) Burst of fighting bubbles
    for (let i = 0; i < 8; i++) {
      setTimeout(() => this._playBubble(0.65 + Math.random() * 0.7, 1.2 * out.gain.value), 80 + i * 70);
    }
  }

  // Mosasaurus breaks the surface: a chest-deep blow, a guttural roar under water, then the crash and hiss of falling water
  triggerMosasaurusStrike(wx) {
    this.init();
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const ctx = this.ctx, now = ctx.currentTime;
    const out = this._eventBus(wx);
    // 1) Impact
    const blow = ctx.createOscillator(), bg = ctx.createGain();
    blow.type = "sine";
    blow.frequency.setValueAtTime(96, now);
    blow.frequency.exponentialRampToValueAtTime(27, now + 0.75);
    bg.gain.setValueAtTime(0.0001, now);
    bg.gain.linearRampToValueAtTime(0.50, now + 0.02);
    bg.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
    blow.connect(bg); bg.connect(out);
    blow.start(now); blow.stop(now + 1.0);

    // 2) Roar: two rough voices beating against each other behind a moving throat
    const throat = ctx.createBiquadFilter(), rg = ctx.createGain();
    throat.type = "lowpass";
    throat.Q.value = 3.2;
    throat.frequency.setValueAtTime(190, now + 0.08);
    throat.frequency.linearRampToValueAtTime(560, now + 0.42);
    throat.frequency.exponentialRampToValueAtTime(130, now + 1.7);
    rg.gain.setValueAtTime(0.0001, now + 0.08);
    rg.gain.linearRampToValueAtTime(0.13, now + 0.34);
    rg.gain.exponentialRampToValueAtTime(0.0001, now + 1.8);
    for (const f of [58, 61.5]) {
      const osc = ctx_osc(ctx, "sawtooth");
      osc.frequency.setValueAtTime(f, now + 0.08);
      osc.frequency.linearRampToValueAtTime(f * 1.35, now + 0.45);
      osc.frequency.exponentialRampToValueAtTime(f * 0.72, now + 1.75);
      osc.connect(throat);
      osc.start(now + 0.08); osc.stop(now + 1.85);
    }
    throat.connect(rg); rg.connect(out);

    // 3) Water thrown up, then the hiss of a cloud of air
    for (const [delay, from, to, dur, amp, q] of [[0, 1500, 260, 0.9, 0.42, 0.7], [0.22, 3400, 900, 2.3, 0.10, 0.5]]) {
      const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain(), t0 = now + delay;
      src.buffer = this._pinkBuf;
      src.loop = true;
      bp.type = "bandpass";
      bp.Q.value = q;
      bp.frequency.setValueAtTime(from, t0);
      bp.frequency.exponentialRampToValueAtTime(to, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(bp); bp.connect(g); g.connect(out);
      src.start(t0, Math.random()); src.stop(t0 + dur + 0.05);
    }
    for (let i = 0; i < 16; i++) setTimeout(() => this._playBubble(0.45 + Math.random() * 0.8, 1.2 * out.gain.value), 160 + i * 85);
  }

  // Delicate fly-line cast landing ("Chapo!") on mountain river surface
  triggerFlyCast(wx) {
    this.init();
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.06);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.09, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
    osc.connect(g); g.connect(out);
    osc.start(now); osc.stop(now + 0.10);
  }

  // Trout / Itou explosive surface rise & crisp click-pawl fly reel scream!
  triggerFlyTake(bigFish = false, wx) {
    this.init();
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
    // 1) Surface splash burst ("Basha!")
    const src = this.ctx.createBufferSource();
    src.buffer = this._pinkBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(bigFish ? 860 : 1380, now);
    bp.frequency.exponentialRampToValueAtTime(420, now + 0.32);
    bp.Q.value = 1.1;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(bigFish ? 0.34 : 0.24, now + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
    src.connect(bp); bp.connect(g); g.connect(out);
    src.start(now, Math.random() * 2, 0.38);

    // 2) Classic click-and-pawl fly reel singing ("Chililililiii!")
    const clicks = bigFish ? 26 : 16;
    for (let i = 0; i < clicks; i++) {
      const t0 = now + 0.09 + i * (bigFish ? 0.026 : 0.022);
      const c = this.ctx.createOscillator();
      c.type = "triangle";
      c.frequency.setValueAtTime(3400 + (i % 2) * 320, t0);
      c.frequency.exponentialRampToValueAtTime(1950, t0 + 0.011);
      const cg = this.ctx.createGain();
      cg.gain.setValueAtTime(0.0001, t0);
      cg.gain.linearRampToValueAtTime(0.055, t0 + 0.0015);
      cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.014);
      c.connect(cg); cg.connect(out);
      c.start(t0); c.stop(t0 + 0.018);
    }
    for (let i = 0; i < 6; i++) {
      setTimeout(() => this._playBubble(1.0 + Math.random() * 0.6, 1.0 * out.gain.value), 50 + i * 65);
    }
  }

  // Water change: fresh water poured in from above, then a long surge of bubbles rising through the tank
  triggerWaterChange() {
    this.init();
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const ctx = this.ctx, now = ctx.currentTime, dur = 4.2;
    for (const [from, to, q, peak, panTo] of [[1500, 620, 0.8, 0.20, -0.4], [520, 260, 0.7, 0.26, 0.35]]) {
      const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain(), pan = this._pan(panTo);
      src.buffer = this._pinkBuf;
      src.loop = true;
      bp.type = "bandpass"; bp.Q.value = q;
      bp.frequency.setValueAtTime(from, now);
      bp.frequency.exponentialRampToValueAtTime(to, now + dur);
      const gurgle = ctx_osc(ctx, "sine"), depth = ctx.createGain();      // the stream never pours quite evenly
      gurgle.frequency.value = 5.3 + Math.random() * 2;
      depth.gain.value = from * 0.16;
      gurgle.connect(depth); depth.connect(bp.frequency);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(peak, now + 0.45);
      g.gain.setValueAtTime(peak * 0.85, now + dur * 0.55);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      src.connect(bp); bp.connect(g); g.connect(pan); pan.connect(this.dryBus); pan.connect(this.wetBus);
      src.start(now, Math.random() * 2); src.stop(now + dur + 0.05);
      gurgle.start(now); gurgle.stop(now + dur + 0.05);
    }
    for (let i = 0; i < 34; i++) {
      setTimeout(() => this._playBubble(0.62 + i * 0.022 + Math.random() * 0.25, 0.95), 260 + i * 100 + Math.random() * 70);
    }
  }

  // A pufferfish swallows water and is suddenly round: one soft rubbery "bloop"
  triggerPuff(wx) {
    this.init();
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const ctx = this.ctx, now = ctx.currentTime, out = this._eventBus(wx);
    for (const [delay, f1, f2, f3, dur, amp] of [[0, 210, 130, 390, 0.26, 0.17], [0.19, 420, 330, 760, 0.12, 0.07]]) {
      const osc = ctx_osc(ctx, "sine"), g = ctx.createGain(), t0 = now + delay;
      osc.frequency.setValueAtTime(f1, t0);
      osc.frequency.exponentialRampToValueAtTime(f2, t0 + dur * 0.30);
      osc.frequency.exponentialRampToValueAtTime(f3, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + dur * 0.22);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.05);
      osc.connect(g); g.connect(out);
      osc.start(t0); osc.stop(t0 + dur + 0.07);
    }
  }

  // Distant Japanese Kajika river frog ("Fi-fi-fi-fi..." crystalline mountain stream trill)
  _playKajikaFrog() {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const pan = this._pan(Math.random() * 1.4 - 0.7);
    pan.connect(this.wetBus);
    const notes = 5 + Math.floor(Math.random() * 4);
    for (let i = 0; i < notes; i++) {
      const t0 = now + i * 0.13;
      const osc = this.ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1680 + i * 28, t0);
      osc.frequency.exponentialRampToValueAtTime(1920 + i * 25, t0 + 0.085);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.032, t0 + 0.016);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.11);
      osc.connect(g); g.connect(pan);
      osc.start(t0); osc.stop(t0 + 0.12);
    }
  }

  // --- The player's rod (iPhone app) ---
  _ready() {
    this.init();
    return !!this.ctx && this.enabled && this.ctx.state === "running";
  }
  // One pawl click of the drag; the closer the line is to breaking, the higher and harder it rings.
  playDragClick(tension = 0.5) {
    if (!this._ready()) return;
    const k = Math.max(0, Math.min(1, Number(tension) || 0)), now = this.ctx.currentTime;
    const osc = ctx_osc(this.ctx, "triangle"), top = 1500 + 2700 * k * k + Math.random() * 90;
    osc.frequency.setValueAtTime(top, now);
    osc.frequency.exponentialRampToValueAtTime(top * 0.55, now + 0.014);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.07 + 0.11 * k, now + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.020);
    osc.connect(g); g.connect(this.dryBus);
    osc.start(now); osc.stop(now + 0.026);
    if (k < 0.8) return;                       // near the limit the line itself begins to sing
    const line = ctx_osc(this.ctx, "sine"), lg = this.ctx.createGain();
    line.frequency.setValueAtTime(620 + 900 * (k - 0.8), now);
    lg.gain.setValueAtTime(0.0001, now);
    lg.gain.linearRampToValueAtTime(0.05 * (k - 0.8) * 5, now + 0.02);
    lg.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    line.connect(lg); lg.connect(this.wetBus);
    line.start(now); line.stop(now + 0.14);
  }
  // The take: a gulp of water, then three quick bells from the rod tip.
  playBiteAlert() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), sg = this.ctx.createGain();
    src.buffer = this._pinkBuf;
    bp.type = "bandpass";
    bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(1250, now);
    bp.frequency.exponentialRampToValueAtTime(300, now + 0.26);
    sg.gain.setValueAtTime(0.0001, now);
    sg.gain.linearRampToValueAtTime(0.34, now + 0.012);
    sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
    src.connect(bp); bp.connect(sg); sg.connect(this.dryBus); sg.connect(this.wetBus);
    src.start(now, Math.random() * 2, 0.32);
    for (let i = 0; i < 3; i++) for (const [ratio, level] of [[1, 0.13], [2.76, 0.045]]) {
      const t0 = now + 0.05 + i * 0.105;
      const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
      osc.frequency.value = 1568 * ratio;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(level, t0 + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
      osc.connect(g); g.connect(this.dryBus); g.connect(this.wetBus);
      osc.start(t0); osc.stop(t0 + 0.28);
    }
  }
  // Landed: a soft pentatonic shimmer that rises out of the water and hangs in the reverb.
  playCatchFanfare() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((hz, i) => {
      const t0 = now + 0.04 + i * 0.095, last = i === 5;
      for (const [ratio, level] of [[1, 0.115], [2, 0.035], [3.01, 0.012]]) {
        const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain(), pan = this._pan((i - 2.5) * 0.18);
        osc.frequency.value = hz * ratio;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(level, t0 + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + (last ? 1.9 : 0.95));
        osc.connect(g); g.connect(pan); pan.connect(this.dryBus); pan.connect(this.wetBus);
        osc.start(t0); osc.stop(t0 + (last ? 2.0 : 1.0));
      }
    });
    for (let i = 0; i < 5; i++) setTimeout(() => this._playBubble(1.1 + i * 0.12, 0.8), 90 + i * 85);
  }

  _startSchedulers() {
    // 1) Bubbles & Coral reef crackle scheduler
    const tickBubble = () => {
      if (this.enabled && this.ctx && this.ctx.state === "running") {
        if (this.mode === "churaumi") {
          if (Math.random() < 0.42) this._playBubbleCluster();
          else this._playBubble(0.95, 0.85);
        } else if (this.mode === "coral") {
          this._playReefShrimpSnap();
          if (Math.random() < 0.3) this._playBubble(1.1, 0.55);
        } else if (this.mode === "keiryu") {
          if (Math.random() < 0.65) this._playBubble(1.25 + Math.random() * 0.5, 0.52);
        } else if (this.mode === "ambient" || this.mode === "whale") {
          if (Math.random() < 0.45) this._playBubble(0.85, 0.48);
        }
      }
      const next = this.mode === "churaumi" ? 320 + Math.random() * 880
        : this.mode === "keiryu" ? 260 + Math.random() * 620
        : 520 + Math.random() * 1400;
      this._timers.push(setTimeout(tickBubble, next));
    };
    tickBubble();

    // 5) Distant Kajika river frog trill for keiryu mode
    const tickKajika = () => {
      if (this.enabled && this.mode === "keiryu") this._playKajikaFrog();
      this._timers.push(setTimeout(tickKajika, 12000 + Math.random() * 16000));
    };
    this._timers.push(setTimeout(tickKajika, 4200));

    // 2) Whale song scheduler
    const tickWhale = () => {
      if (this.enabled && this.mode === "whale") this._playWhaleSong();
      this._timers.push(setTimeout(tickWhale, 8500 + Math.random() * 9500));
    };
    this._timers.push(setTimeout(tickWhale, 1800));

    // 2b) Far-off company for the whales: dolphins now and then, orcas more rarely
    const tickDolphin = () => {
      if (this.enabled && this.mode === "whale") this._playDolphinWhistle();
      this._timers.push(setTimeout(tickDolphin, 11000 + Math.random() * 17000));
    };
    this._timers.push(setTimeout(tickDolphin, 7000));
    const tickOrca = () => {
      if (this.enabled && this.mode === "whale") this._playOrcaCall();
      this._timers.push(setTimeout(tickOrca, 24000 + Math.random() * 26000));
    };
    this._timers.push(setTimeout(tickOrca, 15000));

    // 3) Suikinkutsu water-harp droplet scheduler
    const tickSuikin = () => {
      if (this.enabled && this.mode === "suikinkutsu") {
        this._playSuikinkutsuDrop(false);
        if (Math.random() < 0.32) {
          setTimeout(() => { if (this.mode === "suikinkutsu") this._playSuikinkutsuDrop(false); }, 280 + Math.random() * 480);
        }
      }
      this._timers.push(setTimeout(tickSuikin, 1100 + Math.random() * 2600));
    };
    this._timers.push(setTimeout(tickSuikin, 900));

    // 4) Ambient night-aquarium harmonic pad scheduler
    const tickPad = () => {
      if (this.enabled && this.mode === "ambient") this._playAmbientChord();
      this._timers.push(setTimeout(tickPad, 7600));
    };
    this._timers.push(setTimeout(tickPad, 600));
  }
}

function ctx_osc(ctx, type) {
  const o = ctx.createOscillator();
  o.type = type;
  return o;
}

window.AquariumAudioEngine = AquariumAudioEngine;
