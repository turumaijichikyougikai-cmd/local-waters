// 14-Mode Hydrophone-Grade Spatial Underwater & Scene-Reactive Soundscape Engine (Web Audio API)
// Modes (matching C++20 kSounds):
//   1. keiryu      - 源流・渓流（せせらぎ・石窟ゴボゴボ共鳴・滝壺・カジカガエル・カワセミ）
//   2. shitsugen    - 釧路湿原（泥炭川の緩流・バイカモの揺れ・葦の風・タンチョウ遠鳴き・ライズ）
//   3. mangrove    - 西表島紅樹林（汽水潮汐・マングローブ気根ラップ・アカショウビン・テッポウエビ）
//   4. coral       - 荒磯・珊瑚波（非対称砕波・岩窟ブローホール低鳴・小石引き波・密集スナップシュリンプ）
//   5. kelp        - 巨大ケルプ海中林（長周期太平洋うねり・昆布茎きしみ・光合成微気泡・アザラシ）
//   6. churaumi    - 南国珊瑚礁・大水槽（立体エアストーン気泡・ブダイの珊瑚かじり音・微電流）
//   7. whale       - 大洋巨鯨（ザトウクジラの歌・シロナガス超低周波パルス・イルカ＆シャチ生座標定位）
//   8. primeval    - 白亜紀の海（テティス海うねり・海生爬虫類推進パルス・アンモナイト噴射・海底遠雷）
//   9. ambient     - 夜の海（グラスアルモニカ癒音和音・発光クラゲ結晶パルス・イワシ玉の銀鱗揺れ）
//  10. trench      - 深海1500m熱水噴出孔（ブラックスモーカー噴流・地殻低鳴・鉱物クラック・探査ピン）
//  11. arctic      - 北極氷海（分散型流氷うなり・砕氷クリンク・イッカクのクリック列＆鳴声・シロイルカのさえずり・ホッキョクグマ掻水）
//  12. aquarium    - 水族館の大水槽（アクリル越しの深い水圧共鳴・循環水の層流・遠い気泡柱・澄んだきらめき）
//  13. antarctic   - 南氷洋（ウェッデルアザラシの下降FM・卓状氷山の重低音・砕氷の炭酸音・ペンギンの潜水泡）
//  14. suikinkutsu - 和の水琴窟（土中甕の倍音残響・鹿威し間隔の二連/三連水滴）

const SOUND_MODES = [
  "keiryu", "shitsugen", "mangrove", "coral", "kelp", "churaumi", "aquarium",
  "whale", "primeval", "ambient", "trench", "arctic", "antarctic", "suikinkutsu",
];

const LIGHTING_ACOUSTICS = {
  day:       { revLP: 5200, toneLP: 17500, surf: 1.00, bio: 0.25, fauna: 1.00, chordAmp: 0.90 },
  sunset:    { revLP: 4100, toneLP: 14500, surf: 0.88, bio: 0.45, fauna: 0.92, chordAmp: 1.00 },
  deepnight: { revLP: 2800, toneLP: 10800, surf: 0.72, bio: 0.75, fauna: 0.62, chordAmp: 1.08 },
  biolum:    { revLP: 4600, toneLP: 15200, surf: 0.78, bio: 1.25, fauna: 0.74, chordAmp: 1.15 },
};

const GIANT_SPECIES = new Set([
  "blue_whale", "mosasaurus", "whale_shark", "elasmosaurus", "kronosaurus",
  "orca", "narwhal", "archelon", "pirarucu", "kue", "itou", "hammerhead",
  "manta", "polar_bear", "barramundi", "beluga", "mola", "bluefin_tuna",
]);

const BIOLUM_SPECIES = new Set(["crystal_jelly", "comb_jelly", "hotaruika", "anglerfish"]);

function depthScaleAudio(z) {
  const t = Math.min(1, Math.max(0, (z - 0.18) / 0.87));
  return 0.34 + (1.28 - 0.34) * t;
}

const TAU_AUDIO = Math.PI * 2;

class AquariumAudioEngine {
  constructor(defaultOn = false, initialMode = "keiryu") {
    this.ctx = null;
    this.master = null;
    this.dryBus = null;
    this.wetBus = null;
    this.reverb = null;
    this._revLP = null;
    this._masterToneLP = null;
    this.enabled = !!defaultOn;
    this.mode = SOUND_MODES.includes(initialMode) ? initialMode : "keiryu";
    this.lighting = "day";
    this.volume = 0.64;
    this.started = false;

    // 3-Mac physical spatial surround state (updated from server meta.order / meta.screens)
    this.spatial = {
      role: "center",
      screenX: 1600,
      screenW: 1600,
      worldW: 4400,
      isPortrait: false,
      portraitX: 3800,
      portraitW: 1200,
    };
    this._panBias = 0;

    this._noiseBuf = null;
    this._brownBuf = null;
    this._pinkBuf = null;

    // Continuous beds & live-reactive handles
    this.layers = {};
    this._wakeLP = null;
    this._wakePan = null;
    this._shoalBP = null;
    this._shoalPan = null;
    this._lineOsc1 = null;
    this._lineOsc2 = null;
    this._ventPan = null;
    this._streamPan = null;

    // Live scene telemetry cache (updated at <= 16 Hz from app.js)
    this._lastSceneMs = 0;
    this._aerationOn = true;
    this._tankFrenzy = 0;
    this._lastFrenzyPopMs = 0;
    this._lastBioPingMs = 0;
    this._lastBearSin = 0;
    this._lastBearStrokeMs = 0;
    this._liveWx = new Map();       // species -> { x, z, seenMs }
    this._chordIdx = 0;
    this._timers = [];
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

    // Gentle acoustic tone-shaping LP (shifts smoothly with lighting/time-of-day)
    this._masterToneLP = this.ctx.createBiquadFilter();
    this._masterToneLP.type = "lowpass";
    this._masterToneLP.frequency.value = Math.min(sr * 0.45, LIGHTING_ACOUSTICS[this.lighting].toneLP);
    this._masterToneLP.Q.value = 0.55;

    // Master dynamics compressor & gain for warm, full, never-clipping playback
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -15;
    comp.knee.value = 20;
    comp.ratio.value = 3.2;
    comp.attack.value = 0.018;
    comp.release.value = 0.24;

    this.master = this.ctx.createGain();
    this.master.gain.value = this.enabled ? this.volume : 0.0001;
    this.master.connect(this._masterToneLP);
    this._masterToneLP.connect(comp);
    comp.connect(this.ctx.destination);

    // Multi-tap early-reflection + lush underwater convolver reverb (3.6s stereo IR)
    this.dryBus = this.ctx.createGain();
    this.dryBus.gain.value = 0.84;
    this.dryBus.connect(this.master);

    this.wetBus = this.ctx.createGain();
    this.wetBus.gain.value = 0.58;

    this.reverb = this.ctx.createConvolver();
    this.reverb.buffer = this._createReverbIR(3.6, 2.55);
    this._revLP = this.ctx.createBiquadFilter();
    this._revLP.type = "lowpass";
    this._revLP.frequency.value = Math.min(sr * 0.45, LIGHTING_ACOUSTICS[this.lighting].revLP);
    this.wetBus.connect(this.reverb);
    this.reverb.connect(this._revLP);
    this._revLP.connect(this.master);

    // Pre-generate 6s stereo White, Pink, Brown noise buffers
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
    this._applyLightingAcoustics(true);
    this._startSchedulers();

    if (this.enabled && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  // Discrete early rock/water-surface reflections (11/23/39/61 ms decorrelated) + warm diffuse tail
  _createReverbIR(seconds, decay) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const ir = this.ctx.createBuffer(2, len, sr);
    const tapsL = [[0.011, 0.58], [0.023, 0.42], [0.039, 0.31], [0.061, 0.24]];
    const tapsR = [[0.013, 0.55], [0.027, 0.39], [0.043, 0.29], [0.067, 0.22]];
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(1 - t, decay) * Math.min(1, i / (sr * 0.018));
        const n = Math.random() * 2 - 1;
        lp = lp * 0.46 + n * 0.54;
        d[i] = lp * env * 0.72;
      }
      const taps = ch === 0 ? tapsL : tapsR;
      for (const [sec, amp] of taps) {
        const idx = Math.floor(sec * sr);
        if (idx >= 0 && idx < len - 16) {
          for (let k = 0; k < 10; k++) {
            d[idx + k] += (Math.random() * 2 - 1) * amp * Math.pow(1 - k / 10, 1.8) * 0.45;
          }
        }
      }
    }
    return ir;
  }

  _buildContinuousBeds() {
    const ctx = this.ctx;
    const randOff = () => Math.random() * 4.5;

    // 1) Deep Aquarium / Ocean Current bed
    const curSrc = ctx.createBufferSource();
    curSrc.buffer = this._brownBuf;
    curSrc.loop = true;
    const curLP = ctx.createBiquadFilter();
    curLP.type = "lowpass";
    curLP.frequency.value = 215;
    curLP.Q.value = 0.85;
    const curLfo = ctx.createOscillator();
    curLfo.frequency.value = 0.11;
    const curLfoG = ctx.createGain();
    curLfoG.gain.value = 68;
    curLfo.connect(curLfoG); curLfoG.connect(curLP.frequency); curLfo.start();
    const curGain = ctx.createGain();
    curGain.gain.value = 0.0001;
    curSrc.connect(curLP); curLP.connect(curGain);
    curGain.connect(this.dryBus); curGain.connect(this.wetBus);
    curSrc.start(0, randOff());
    this.layers.current = curGain;

    // 2) Fine Air-Stone / Photosynthesis Micro-Fizz bed (modulated live by tank.aeration!)
    const fizzSrc = ctx.createBufferSource();
    fizzSrc.buffer = this._pinkBuf;
    fizzSrc.loop = true;
    const fizzBP = ctx.createBiquadFilter();
    fizzBP.type = "bandpass";
    fizzBP.frequency.value = 1420;
    fizzBP.Q.value = 1.05;
    const fizzGain = ctx.createGain();
    fizzGain.gain.value = 0.0001;
    fizzSrc.connect(fizzBP); fizzBP.connect(fizzGain);
    fizzGain.connect(this.dryBus); fizzGain.connect(this.wetBus);
    fizzSrc.start(0, randOff());
    this.layers.fizz = fizzGain;

    // 3) Asymmetric Ocean Surf base bed (paired with event-driven _tickSurf crash & blowhole!)
    const waveSrc = ctx.createBufferSource();
    waveSrc.buffer = this._pinkBuf;
    waveSrc.loop = true;
    const waveLP = ctx.createBiquadFilter();
    waveLP.type = "lowpass";
    waveLP.frequency.value = 380;
    const waveLfo = ctx.createOscillator();
    waveLfo.type = "sine";
    waveLfo.frequency.value = 0.088;
    const waveLfoG = ctx.createGain();
    waveLfoG.gain.value = 210;
    waveLfo.connect(waveLfoG); waveLfoG.connect(waveLP.frequency); waveLfo.start();
    const waveGain = ctx.createGain();
    waveGain.gain.value = 0.0001;
    waveSrc.connect(waveLP); waveLP.connect(waveGain);
    waveGain.connect(this.dryBus); waveGain.connect(this.wetBus);
    waveSrc.start(0, randOff());
    this.layers.waves = waveGain;

    // 4) Deep Ocean Abyss Sub-Drone (55/82.4/110 Hz warm resonance)
    const droneGain = ctx.createGain();
    droneGain.gain.value = 0.0001;
    for (const [freq, amp] of [[55.0, 0.16], [82.41, 0.095], [110.0, 0.055]]) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      const og = ctx.createGain();
      og.gain.value = amp;
      osc.connect(og); og.connect(droneGain); osc.start();
    }
    droneGain.connect(this.wetBus); droneGain.connect(this.dryBus);
    this.layers.abyss = droneGain;

    // 5) Nocturnal Glass-Armonica Shimmer Pad (ambient / night sea)
    const padGain = ctx.createGain();
    padGain.gain.value = 0.0001;
    padGain.connect(this.wetBus); padGain.connect(this.dryBus);
    this.layers.pad = padGain;

    // 6) Clear Mountain Stream / Marshland River bed (steerable toward picard's waterfall!)
    const streamGain = ctx.createGain();
    streamGain.gain.value = 0.0001;
    this._streamPan = this._pan(0);
    for (const [freq, q, panVal, amp, lfoHz] of [
      [620, 1.35, -0.45, 0.32, 0.23],
      [1520, 1.75, 0.45, 0.22, 0.31],
      [250, 0.90, 0.0, 0.38, 0.13],
    ]) {
      const sSrc = ctx.createBufferSource();
      sSrc.buffer = this._pinkBuf;
      sSrc.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = freq < 340 ? "lowpass" : "bandpass";
      bp.frequency.value = freq;
      bp.Q.value = q;
      const sLfo = ctx.createOscillator();
      sLfo.frequency.value = lfoHz;
      const sLfoG = ctx.createGain();
      sLfoG.gain.value = freq * 0.22;
      sLfo.connect(sLfoG); sLfoG.connect(bp.frequency); sLfo.start();
      const sg = ctx.createGain();
      sg.gain.value = amp;
      const sp = this._pan(panVal);
      sSrc.connect(bp); bp.connect(sg); sg.connect(sp); sp.connect(this._streamPan);
      sSrc.start(0, randOff());
    }
    this._streamPan.connect(streamGain);
    streamGain.connect(this.dryBus); streamGain.connect(this.wetBus);
    this.layers.stream = streamGain;

    // 7) Hollow-Stone / Mangrove Root Cavity Gurgle Formant Resonators
    const gurgleGain = ctx.createGain();
    gurgleGain.gain.value = 0.0001;
    for (const [f0, q, lfoHz, depth, panVal, amp] of [
      [340, 3.8, 0.61, 145, -0.35, 0.42],
      [590, 4.4, 0.89, 210, 0.35, 0.30],
    ]) {
      const gs = ctx.createBufferSource();
      gs.buffer = this._pinkBuf;
      gs.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = f0;
      bp.Q.value = q;
      const glfo = ctx.createOscillator();
      glfo.frequency.value = lfoHz;
      const gg = ctx.createGain();
      gg.gain.value = depth;
      glfo.connect(gg); gg.connect(bp.frequency); glfo.start();
      const ag = ctx.createGain();
      ag.gain.value = amp;
      const gp = this._pan(panVal);
      gs.connect(bp); bp.connect(ag); ag.connect(gp); gp.connect(gurgleGain);
      gs.start(0, randOff());
    }
    gurgleGain.connect(this.dryBus); gurgleGain.connect(this.wetBus);
    this.layers.gurgle = gurgleGain;

    // 8) Hydrothermal Black-Smoker Vent Roar (steerable toward chimney screens!)
    const ventGain = ctx.createGain();
    ventGain.gain.value = 0.0001;
    this._ventPan = this._pan(0);
    const vSrc = ctx.createBufferSource();
    vSrc.buffer = this._brownBuf;
    vSrc.loop = true;
    const vBP = ctx.createBiquadFilter();
    vBP.type = "bandpass";
    vBP.frequency.value = 310;
    vBP.Q.value = 0.65;
    const vLfo = ctx.createOscillator();
    vLfo.frequency.value = 0.19;
    const vLfoG = ctx.createGain();
    vLfoG.gain.value = 95;
    vLfo.connect(vLfoG); vLfoG.connect(vBP.frequency); vLfo.start();
    const vHiss = ctx.createBufferSource();
    vHiss.buffer = this._pinkBuf;
    vHiss.loop = true;
    const vHissBP = ctx.createBiquadFilter();
    vHissBP.type = "bandpass";
    vHissBP.frequency.value = 1080;
    vHissBP.Q.value = 0.85;
    const vHG = ctx.createGain();
    vHG.gain.value = 0.24;
    vSrc.connect(vBP); vBP.connect(this._ventPan);
    vHiss.connect(vHissBP); vHissBP.connect(vHG); vHG.connect(this._ventPan);
    this._ventPan.connect(ventGain);
    ventGain.connect(this.dryBus); ventGain.connect(this.wetBus);
    vSrc.start(0, randOff()); vHiss.start(0, randOff());
    this.layers.vent = ventGain;

    // 9) Tectonic Mantle & Primeval Earth Rumble (36-62 Hz sub-tremor)
    const tecGain = ctx.createGain();
    tecGain.gain.value = 0.0001;
    const tSrc = ctx.createBufferSource();
    tSrc.buffer = this._brownBuf;
    tSrc.loop = true;
    const tLP = ctx.createBiquadFilter();
    tLP.type = "lowpass";
    tLP.frequency.value = 78;
    tLP.Q.value = 1.6;
    const tOsc = ctx.createOscillator();
    tOsc.type = "sine";
    tOsc.frequency.value = 39;
    const tOG = ctx.createGain();
    tOG.gain.value = 0.14;
    const tMod = ctx.createOscillator();
    tMod.frequency.value = 0.09;
    const tMG = ctx.createGain();
    tMG.gain.value = 6.5;
    tMod.connect(tMG); tMG.connect(tOsc.frequency); tMod.start();
    tSrc.connect(tLP); tLP.connect(tecGain);
    tOsc.connect(tOG); tOG.connect(tecGain);
    tecGain.connect(this.dryBus); tecGain.connect(this.wetBus);
    tSrc.start(0, randOff()); tOsc.start();
    this.layers.tectonic = tecGain;

    // 10) Arctic Sub-Ice Flexural Resonance
    const iceGain = ctx.createGain();
    iceGain.gain.value = 0.0001;
    const iSrc = ctx.createBufferSource();
    iSrc.buffer = this._pinkBuf;
    iSrc.loop = true;
    const iBP = ctx.createBiquadFilter();
    iBP.type = "bandpass";
    iBP.frequency.value = 290;
    iBP.Q.value = 2.6;
    const iLfo = ctx.createOscillator();
    iLfo.frequency.value = 0.065;
    const iLG = ctx.createGain();
    iLG.gain.value = 120;
    iLfo.connect(iLG); iLG.connect(iBP.frequency); iLfo.start();
    const iHigh = ctx.createBufferSource();
    iHigh.buffer = this._noiseBuf;
    iHigh.loop = true;
    const iHP = ctx.createBiquadFilter();
    iHP.type = "bandpass";
    iHP.frequency.value = 2900;
    iHP.Q.value = 4.2;
    const iHG = ctx.createGain();
    iHG.gain.value = 0.04;
    iSrc.connect(iBP); iBP.connect(iceGain);
    iHigh.connect(iHP); iHP.connect(iHG); iHG.connect(iceGain);
    iceGain.connect(this.wetBus); iceGain.connect(this.dryBus);
    iSrc.start(0, randOff()); iHigh.start(0, randOff());
    this.layers.ice = iceGain;

    // 10b) Acrylic gallery: the standing hum of a hall-sized body of water behind a 60 cm window, and its circulation pumps.
    const galGain = ctx.createGain();
    galGain.gain.value = 0.0001;
    for (const [freq, q, amp, lfoHz] of [[47, 9, 0.95, 0.041], [71, 11, 0.55, 0.057], [118, 13, 0.26, 0.073]]) {
      const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain(), lfo = ctx.createOscillator(), depth = ctx.createGain();
      src.buffer = this._brownBuf; src.loop = true;
      bp.type = "bandpass"; bp.frequency.value = freq; bp.Q.value = q;
      g.gain.value = amp; lfo.frequency.value = lfoHz; depth.gain.value = amp * 0.35;
      lfo.connect(depth); depth.connect(g.gain); lfo.start();
      src.connect(bp); bp.connect(g); g.connect(galGain); src.start(0, randOff());
    }
    const lam = ctx.createBufferSource(), lamLP = ctx.createBiquadFilter(), lamG = ctx.createGain();      // laminar flow past the glass
    lam.buffer = this._pinkBuf; lam.loop = true;
    lamLP.type = "lowpass"; lamLP.frequency.value = 420; lamLP.Q.value = 0.4; lamG.gain.value = 0.20;
    lam.connect(lamLP); lamLP.connect(lamG); lamG.connect(galGain); lam.start(0, randOff());
    galGain.connect(this.wetBus); galGain.connect(this.dryBus);
    this.layers.gallery = galGain;

    // 10c) Brash ice: thousands of bubbles of ancient air popping out of melting ice, like soda.
    const brashGain = ctx.createGain();
    brashGain.gain.value = 0.0001;
    const popBuf = ctx.createBuffer(2, ctx.sampleRate * 5, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = popBuf.getChannelData(ch);
      for (let n = 0; n < 1700; n++) {
        const at = Math.floor(Math.random() * (d.length - 90)), amp = 0.10 + 0.75 * Math.random() ** 5, hz = 0.35 + 0.55 * Math.random();
        for (let i = 0; i < 80; i++) d[at + i] += amp * Math.sin(i * hz) * Math.exp(-i / 13);
      }
    }
    const pops = ctx.createBufferSource(), popHP = ctx.createBiquadFilter();
    pops.buffer = popBuf; pops.loop = true;
    popHP.type = "highpass"; popHP.frequency.value = 1700;
    pops.connect(popHP); popHP.connect(brashGain); pops.start(0, randOff());
    brashGain.connect(this.dryBus); brashGain.connect(this.wetBus);
    this.layers.brash = brashGain;

    // 11) Live Giant Creature Hydrodynamic Pass-By Wake (steered in updateScene)
    const wakeSrc = ctx.createBufferSource();
    wakeSrc.buffer = this._brownBuf;
    wakeSrc.loop = true;
    this._wakeLP = ctx.createBiquadFilter();
    this._wakeLP.type = "lowpass";
    this._wakeLP.frequency.value = 78;
    this._wakeLP.Q.value = 1.25;
    this._wakePan = this._pan(0);
    const wakeGain = ctx.createGain();
    wakeGain.gain.value = 0.0001;
    wakeSrc.connect(this._wakeLP);
    this._wakeLP.connect(wakeGain);
    wakeGain.connect(this._wakePan);
    this._wakePan.connect(this.dryBus);
    this._wakePan.connect(this.wetBus);
    wakeSrc.start(0, randOff());
    this.layers.wake = wakeGain;

    // 12) Live Sardine Bait-Ball Shoal Murmuration (steered + modulated in updateScene)
    const shoalSrc = ctx.createBufferSource();
    shoalSrc.buffer = this._pinkBuf;
    shoalSrc.loop = true;
    this._shoalBP = ctx.createBiquadFilter();
    this._shoalBP.type = "bandpass";
    this._shoalBP.frequency.value = 640;
    this._shoalBP.Q.value = 1.45;
    const shoalAm = ctx.createGain();
    shoalAm.gain.value = 0.65;
    const shoalLfo = ctx.createOscillator();
    shoalLfo.frequency.value = 11.0; // rapid baitfish fin-flutter shimmer
    const shoalLfoG = ctx.createGain();
    shoalLfoG.gain.value = 0.28;
    shoalLfo.connect(shoalLfoG); shoalLfoG.connect(shoalAm.gain); shoalLfo.start();
    this._shoalPan = this._pan(0);
    const shoalGain = ctx.createGain();
    shoalGain.gain.value = 0.0001;
    shoalSrc.connect(this._shoalBP);
    this._shoalBP.connect(shoalAm);
    shoalAm.connect(shoalGain);
    shoalGain.connect(this._shoalPan);
    this._shoalPan.connect(this.dryBus);
    this._shoalPan.connect(this.wetBus);
    shoalSrc.start(0, randOff());
    this.layers.shoal = shoalGain;

    // 13) Live Fishing-Line Tension Singing Resonance (380-880 Hz taut fluorocarbon hum)
    const lineGain = ctx.createGain();
    lineGain.gain.value = 0.0001;
    this._lineOsc1 = ctx.createOscillator();
    this._lineOsc1.type = "sine";
    this._lineOsc1.frequency.value = 420;
    this._lineOsc2 = ctx.createOscillator();
    this._lineOsc2.type = "triangle";
    this._lineOsc2.frequency.value = 840;
    const l2g = ctx.createGain();
    l2g.gain.value = 0.26;
    this._lineOsc1.connect(lineGain);
    this._lineOsc2.connect(l2g); l2g.connect(lineGain);
    lineGain.connect(this.dryBus); lineGain.connect(this.wetBus);
    this._lineOsc1.start(); this._lineOsc2.start();
    this.layers.lineHum = lineGain;
  }

  setSpatial(cfg) {
    if (!cfg) return;
    this.spatial = { ...this.spatial, ...cfg };
    this._panBias = cfg.role === "left" ? -0.22 : cfg.role === "right" ? 0.22 : 0;
    this._updateLocalizedBedPans();
    if (this.started) this._applyModeMix(false);
  }

  _panForWorldX(wx) {
    const { screenX, screenW } = this.spatial;
    const cx = screenX + screenW * 0.5;
    return Math.max(-0.88, Math.min(0.88, ((wx - cx) / Math.max(420, screenW)) * 0.72 + this._panBias));
  }

  _updateLocalizedBedPans() {
    if (!this.ctx || !this.started) return;
    const now = this.ctx.currentTime;
    const px = this.spatial.portraitX ?? 3800;
    const pPan = this._panForWorldX(px);
    if (this._streamPan?.pan) this._streamPan.pan.setTargetAtTime(pPan * 0.65, now, 0.45);
    if (this._ventPan?.pan) this._ventPan.pan.setTargetAtTime(this.spatial.isPortrait ? 0 : pPan * 0.75, now, 0.45);
  }

  _applyLightingAcoustics(instant = false) {
    if (!this.ctx || !this.started) return;
    const a = LIGHTING_ACOUSTICS[this.lighting] || LIGHTING_ACOUSTICS.day;
    const sr = this.ctx.sampleRate;
    const now = this.ctx.currentTime;
    const tc = instant ? 0.05 : 0.75;
    if (this._revLP) this._revLP.frequency.setTargetAtTime(Math.min(sr * 0.45, a.revLP), now, tc);
    if (this._masterToneLP) this._masterToneLP.frequency.setTargetAtTime(Math.min(sr * 0.45, a.toneLP), now, tc);
  }

  // Physical distance attenuation, underwater low-pass absorption & stereo pan for a world-x event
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
    lp.frequency.value = Math.min(ctx.sampleRate * 0.45, Math.max(1300, 16000 * Math.pow(prox, 1.25)));
    const pan = this._panRaw(localPan);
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
    const tc = instant ? 0.05 : 0.70;
    const L = LIGHTING_ACOUSTICS[this.lighting] || LIGHTING_ACOUSTICS.day;
    const airScale = this._aerationOn ? 1.0 : 0.08;

    const table = {
      keiryu:      { current: 0.12, fizz: 0.04, waves: 0.0001, abyss: 0.0001, pad: 0.0001, stream: 0.62, gurgle: 0.30, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
      shitsugen:   { current: 0.22, fizz: 0.02, waves: 0.0001, abyss: 0.0001, pad: 0.0001, stream: 0.34, gurgle: 0.20, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
      mangrove:    { current: 0.24, fizz: 0.03, waves: 0.08,   abyss: 0.0001, pad: 0.0001, stream: 0.12, gurgle: 0.34, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
      coral:       { current: 0.16, fizz: 0.04, waves: 0.42,   abyss: 0.0001, pad: 0.0001, stream: 0.0001, gurgle: 0.0001, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
      kelp:        { current: 0.22, fizz: 0.05, waves: 0.30,   abyss: 0.10,   pad: 0.0001, stream: 0.0001, gurgle: 0.06, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
      churaumi:    { current: 0.42, fizz: 0.14 * airScale, waves: 0.0001, abyss: 0.0001, pad: 0.0001, stream: 0.0001, gurgle: 0.0001, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
      whale:       { current: 0.30, fizz: 0.03, waves: 0.0001, abyss: 0.40,   pad: 0.0001, stream: 0.0001, gurgle: 0.0001, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
      primeval:    { current: 0.28, fizz: 0.03, waves: 0.10,   abyss: 0.22,   pad: 0.0001, stream: 0.0001, gurgle: 0.0001, vent: 0.08,   tectonic: 0.36,   ice: 0.0001 },
      ambient:     { current: 0.18, fizz: 0.04, waves: 0.0001, abyss: 0.16,   pad: 0.78 * L.chordAmp, stream: 0.0001, gurgle: 0.0001, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
      trench:      { current: 0.26, fizz: 0.04, waves: 0.0001, abyss: 0.24,   pad: 0.0001, stream: 0.0001, gurgle: 0.06, vent: 0.48,   tectonic: 0.42,   ice: 0.0001 },
      arctic:      { current: 0.22, fizz: 0.03, waves: 0.06,   abyss: 0.20,   pad: 0.0001, stream: 0.0001, gurgle: 0.0001, vent: 0.0001, tectonic: 0.0001, ice: 0.44, brash: 0.05 },
      aquarium:    { current: 0.34, fizz: 0.05 * airScale, waves: 0.0001, abyss: 0.10, pad: 0.0001, stream: 0.0001, gurgle: 0.0001, vent: 0.0001, tectonic: 0.0001, ice: 0.0001, gallery: 0.62 },
      antarctic:   { current: 0.20, fizz: 0.0001, waves: 0.04, abyss: 0.22,   pad: 0.0001, stream: 0.0001, gurgle: 0.0001, vent: 0.0001, tectonic: 0.10,   ice: 0.24,   brash: 0.17 },
      suikinkutsu: { current: 0.19, fizz: 0.04, waves: 0.0001, abyss: 0.0001, pad: 0.0001, stream: 0.16, gurgle: 0.14, vent: 0.0001, tectonic: 0.0001, ice: 0.0001 },
    };
    const base = { gallery: 0.0001, brash: 0.0001, ...(table[this.mode] || table.churaumi) };

    // 3-Mac physical surround voicing
    const roleMul = this.spatial.isPortrait
      ? { current: 0.80, fizz: 1.42, waves: 0.90, abyss: 0.75, pad: 0.88, stream: 1.28, gurgle: 1.22, vent: 1.38, tectonic: 0.90, ice: 1.18 }
      : this.spatial.role === "left"
      ? { current: 1.05, fizz: 0.70, waves: 1.14, abyss: 0.94, pad: 0.98, stream: 0.90, gurgle: 0.96, vent: 0.92, tectonic: 1.02, ice: 1.06 }
      : this.spatial.role === "right"
      ? { current: 0.90, fizz: 1.26, waves: 1.04, abyss: 0.84, pad: 0.92, stream: 1.14, gurgle: 1.12, vent: 1.22, tectonic: 0.96, ice: 1.12 }
      : { current: 0.96, fizz: 0.78, waves: 0.92, abyss: 1.16, pad: 1.06, stream: 0.86, gurgle: 0.94, vent: 0.84, tectonic: 1.16, ice: 0.96 };

    for (const [k, v] of Object.entries(base)) {
      const node = this.layers[k];
      if (!node) continue;
      const surfMul = k === "waves" ? L.surf : 1.0;
      const target = v <= 0.0002 ? 0.0001 : Math.max(0.0001, v * (roleMul[k] || 1) * surfMul);
      node.gain.cancelScheduledValues(now);
      node.gain.setTargetAtTime(target, now, tc);
    }

    // Immediate staggered spatial signature cue when switching modes
    const stagger = this.spatial.role === "left" ? 0 : this.spatial.role === "center" ? 260 : 520;
    if (this.enabled && !instant) {
      if (this.mode === "whale" && this.spatial.role === "center") setTimeout(() => this._playWhaleSong(), 240);
      else if (this.mode === "suikinkutsu") setTimeout(() => this._playSuikinkutsuDrop(true), 120 + stagger);
      else if (this.mode === "ambient") setTimeout(() => this._playAmbientChord(), 120 + stagger * 0.5);
      else if (this.mode === "keiryu" && this.spatial.role !== "center") setTimeout(() => this._playKajikaFrog(), 300 + stagger);
      else if (this.mode === "shitsugen") setTimeout(() => this._playRedCrownedCrane(), 350 + stagger);
      else if (this.mode === "mangrove") setTimeout(() => this._playRootLap(), 220 + stagger);
      else if (this.mode === "kelp") setTimeout(() => this._playKelpCreak(), 240 + stagger);
      else if (this.mode === "primeval" && this.spatial.role === "center") setTimeout(() => this._playReptilePulse(), 260);
      else if (this.mode === "trench") setTimeout(() => this._playBathyPing(), 220 + stagger);
      else if (this.mode === "arctic") setTimeout(() => this._playIceGroan(), 200 + stagger);
      else if (this.mode === "churaumi") setTimeout(() => this._playBubbleCluster(), 100 + stagger);
      else if (this.mode === "aquarium") setTimeout(() => this._playAcrylicShimmer(), 160 + stagger);
      else if (this.mode === "antarctic") setTimeout(() => this._playWeddellTrill(), 220 + stagger);
    }
  }

  setMode(mode) {
    if (!SOUND_MODES.includes(mode)) return;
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

  // --- Live 16Hz Scene-Reactive Telemetry Engine ---
  updateScene(scene, meta) {
    if (!scene || !meta) return;
    if (meta.lighting && meta.lighting !== this.lighting && LIGHTING_ACOUSTICS[meta.lighting]) {
      this.lighting = meta.lighting;
      this._applyLightingAcoustics(false);
      if (this.started) this._applyModeMix(false);
    }
    if (meta.screens?.picard) {
      const px = meta.screens.picard.x + meta.screens.picard.w * 0.5;
      if (Math.abs(px - this.spatial.portraitX) > 2) {
        this.spatial.portraitX = px;
        this.spatial.portraitW = meta.screens.picard.w;
        this._updateLocalizedBedPans();
      }
    }

    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (nowMs - this._lastSceneMs < 60) return; // <= 16.6 Hz throttle
    this._lastSceneMs = nowMs;

    if (!this.started || !this.ctx || !this.enabled || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const sr = this.ctx.sampleRate;
    const { screenX, screenW } = this.spatial;
    const viewMid = screenX + screenW * 0.5;

    // (a) Giant creature hydrodynamic pass-by wake + (b) Sardine bait-ball + (c) Polar bear strokes + live wx map
    let bestWake = 0;
    let bestWakePan = 0;
    let bestWakeFreq = 72;

    let sarCount = 0, sarX = 0, sarZ = 0, sarFrenzy = 0;
    let bearNear = null;
    let nearBio = null;

    const fish = scene.fish || [];
    for (let i = 0; i < fish.length; i++) {
      const f = fish[i];
      if (!f || !Number.isFinite(f.x)) continue;
      if (f.sp === "sardine") {
        sarCount++;
        sarX += f.x;
        sarZ += f.z || 0.7;
        sarFrenzy += f.frenzy || 0;
      } else {
        this._liveWx.set(f.sp, { x: f.x, z: f.z || 0.7, seenMs: nowMs });
        if (f.sp === "polar_bear") {
          if (Math.abs(f.x - viewMid) < screenW * 0.95) bearNear = f;
        }
        if (BIOLUM_SPECIES.has(f.sp) && (f.z || 0) > 0.78 && Math.abs(f.x - viewMid) < screenW * 0.75) {
          nearBio = f;
        }
      }

      if (GIANT_SPECIES.has(f.sp) && (f.z || 0) >= 0.62) {
        const appLen = (f.size || 0) * depthScaleAudio(f.z || 0.7);
        if (appLen >= 210) {
          const dist = Math.abs(f.x - viewMid) / Math.max(480, screenW * 0.75);
          const prox = Math.max(0, 1.0 - dist * dist * 0.65) * Math.min(1.0, (f.z - 0.56) / 0.35);
          const mass = Math.min(1.35, appLen / 520);
          const beat = 0.65 + 0.35 * Math.abs(Math.cos(f.phase || 0)) * Math.min(1.4, f.effort || 1);
          const w = prox * mass * beat;
          if (w > bestWake) {
            bestWake = w;
            bestWakePan = this._panForWorldX(f.x);
            bestWakeFreq = Math.max(55, Math.min(180, 62 + 96 * prox * Math.min(1.2, f.effort || 1)));
          }
        }
      }
    }

    if (this.layers.wake) {
      this.layers.wake.gain.setTargetAtTime(Math.max(0.0001, Math.min(0.42, bestWake * 0.32)), now, 0.14);
      if (this._wakeLP) this._wakeLP.frequency.setTargetAtTime(Math.min(sr * 0.45, bestWakeFreq), now, 0.16);
      if (this._wakePan?.pan) this._wakePan.pan.setTargetAtTime(bestWakePan, now, 0.16);
    }

    if (this.layers.shoal) {
      if (sarCount >= 4) {
        const cx = sarX / sarCount;
        const cz = sarZ / sarCount;
        const mf = sarFrenzy / sarCount;
        const dist = Math.abs(cx - viewMid) / Math.max(500, screenW * 0.9);
        const prox = Math.max(0.12, 1.0 / (1.0 + dist * dist * 1.4));
        const density = Math.min(1.0, sarCount / 36);
        const g = Math.max(0.0001, (0.045 + 0.16 * mf) * prox * density * (0.65 + 0.35 * cz));
        this.layers.shoal.gain.setTargetAtTime(g, now, 0.12);
        if (this._shoalBP) this._shoalBP.frequency.setTargetAtTime(Math.min(sr * 0.45, 520 + 1080 * mf), now, 0.12);
        if (this._shoalPan?.pan) this._shoalPan.pan.setTargetAtTime(this._panForWorldX(cx), now, 0.15);
      } else {
        this.layers.shoal.gain.setTargetAtTime(0.0001, now, 0.25);
      }
    }

    // (c) Polar bear synchronized paw-stroke water push
    if (bearNear && this.mode === "arctic") {
      const s = Math.sin(bearNear.phase || 0);
      if (((this._lastBearSin < 0 && s >= 0) || (this._lastBearSin >= 0 && s < 0)) && nowMs - this._lastBearStrokeMs > 420) {
        this._lastBearStrokeMs = nowMs;
        this._playBearStroke(bearNear.x);
      }
      this._lastBearSin = s;
    }

    // (d) Soft crystalline bioluminescent ping when pulsing creatures pass close in dark/biolum modes
    const L = LIGHTING_ACOUSTICS[this.lighting] || LIGHTING_ACOUSTICS.day;
    if (nearBio && (this.lighting === "biolum" || this.mode === "ambient" || this.mode === "trench")) {
      if (nowMs - this._lastBioPingMs > (this.lighting === "biolum" ? 3200 : 5400)) {
        this._lastBioPingMs = nowMs;
        this._playBiolumPing(nearBio.x, L.bio);
      }
    }

    // (e) Live amazon tank aeration & piranha frenzy coupling
    if (scene.tank) {
      const airOn = scene.tank.aeration !== false;
      if (airOn !== this._aerationOn) {
        this._aerationOn = airOn;
        if (this.mode === "churaumi" || this.mode === "aquarium") this._applyModeMix(false);
      }
      this._tankFrenzy = Math.min(1.5, scene.tank.frenzy || 0);
      if (this._tankFrenzy > 0.35 && nowMs - this._lastFrenzyPopMs > 280) {
        this._lastFrenzyPopMs = nowMs;
        const pInfo = this._liveWx.get("piranha");
        this._playFrenzyChurn(pInfo ? pInfo.x : viewMid);
      }
    } else if (!this._aerationOn) {
      this._aerationOn = true;
    }

    // (f) Live fishing-line tension singing resonance
    if (this.layers.lineHum) {
      const fighting = scene.rig && (scene.rig.st === "STRIKE" || scene.rig.st === "FIGHTING" || scene.game?.st === "FIGHTING");
      const ten = fighting ? Math.max(0, scene.rig.ten || 0) : 0;
      if (fighting && ten > 0.52) {
        const k = Math.min(1, (ten - 0.52) / 0.48);
        const f1 = 380 + 500 * k;
        this._lineOsc1.frequency.setTargetAtTime(f1, now, 0.06);
        this._lineOsc2.frequency.setTargetAtTime(f1 * 2.0, now, 0.06);
        this.layers.lineHum.gain.setTargetAtTime(Math.max(0.0001, 0.022 + 0.095 * k * k), now, 0.07);
      } else {
        this.layers.lineHum.gain.setTargetAtTime(0.0001, now, 0.14);
      }
    }
  }

  _liveCreatureX(speciesList, maxAgeMs = 15000) {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    for (const sp of speciesList) {
      const rec = this._liveWx.get(sp);
      if (rec && nowMs - rec.seenMs < maxAgeMs) return rec.x;
    }
    return undefined;
  }

  // --- Helpers ---
  _panRaw(val) {
    if (this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-0.88, Math.min(0.88, val));
      return p;
    }
    return this.ctx.createGain();
  }

  _pan(val) {
    return this._panRaw(val + (this._panBias || 0));
  }

  _ready() {
    return !!this.ctx && this.enabled && this.ctx.state === "running";
  }

  // --- Core Event & Biome Voices ---
  _playBubble(pitchMul = 1.0, ampScale = 1.0, panPos = null) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    const f0 = (260 + Math.random() * 480) * pitchMul;
    const dur = 0.055 + Math.random() * 0.055;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(Math.min(this.ctx.sampleRate * 0.45, f0 * (1.55 + Math.random() * 0.45)), now + dur);

    const g = this.ctx.createGain();
    const peak = (0.062 + Math.random() * 0.042) * ampScale;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.010);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.012);

    const pan = this._pan(panPos !== null ? panPos : (Math.random() * 1.4 - 0.7));
    osc.connect(g); g.connect(pan);
    pan.connect(this.dryBus); pan.connect(this.wetBus);
    osc.start(now); osc.stop(now + dur + 0.02);
  }

  _playBubbleCluster() {
    const pan = Math.random() * 1.3 - 0.65;
    const n = 2 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      setTimeout(() => this._playBubble(0.85 + i * 0.14, 0.9, pan + (Math.random() - 0.5) * 0.15), i * (62 + Math.random() * 52));
    }
  }

  // Asymmetric breaking surf wave: crest build -> crash -> rock blowhole sub-boom (coral) -> cobble wash
  _playSurfWave(withBlowhole = false) {
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const L = LIGHTING_ACOUSTICS[this.lighting] || LIGHTING_ACOUSTICS.day;
    const amp = (withBlowhole ? 0.34 : 0.24) * L.surf;
    const pan = this._pan(Math.random() * 0.8 - 0.4);
    pan.connect(this.dryBus); pan.connect(this.wetBus);

    // 1) Cresting & whitewater crash
    const src = ctx.createBufferSource();
    src.buffer = this._pinkBuf;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(190, now);
    lp.frequency.exponentialRampToValueAtTime(withBlowhole ? 1280 : 680, now + 1.55);
    lp.frequency.exponentialRampToValueAtTime(220, now + 5.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(amp, now + 1.48);
    g.gain.exponentialRampToValueAtTime(amp * 0.48, now + 2.55);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 5.8);
    src.connect(lp); lp.connect(g); g.connect(pan);
    src.start(now, Math.random() * 1.5, 5.95);

    // 2) Cavernous rocky-shore blowhole sub-boom (42-68 Hz)
    if (withBlowhole) {
      const boom = ctx_osc(ctx, "sine"), bg = ctx.createGain();
      const f = 42 + Math.random() * 26;
      boom.frequency.setValueAtTime(f * 1.25, now + 1.38);
      boom.frequency.exponentialRampToValueAtTime(f * 0.72, now + 2.35);
      bg.gain.setValueAtTime(0.0001, now + 1.38);
      bg.gain.linearRampToValueAtTime(0.18 * L.surf, now + 1.52);
      bg.gain.exponentialRampToValueAtTime(0.0001, now + 2.50);
      boom.connect(bg); bg.connect(pan);
      boom.start(now + 1.38); boom.stop(now + 2.58);

      // 3) Receding cobble/pebble wash micro-clatter
      for (let i = 0; i < 6; i++) {
        const t0 = now + 2.8 + i * 0.28 + Math.random() * 0.14;
        const ps = ctx.createBufferSource(), pbp = ctx.createBiquadFilter(), pg = ctx.createGain();
        ps.buffer = this._noiseBuf;
        pbp.type = "bandpass";
        pbp.frequency.value = 1800 + Math.random() * 2400;
        pbp.Q.value = 3.0;
        pg.gain.setValueAtTime(0.0001, t0);
        pg.gain.exponentialRampToValueAtTime(0.022 * L.surf, t0 + 0.004);
        pg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.036);
        ps.connect(pbp); pbp.connect(pg); pg.connect(pan);
        ps.start(t0, Math.random() * 3, 0.045);
      }
    }
  }

  _playReefShrimpSnap(wx) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = wx !== undefined ? this._eventBus(wx) : this._pan(Math.random() * 1.6 - 0.8);
    if (wx === undefined) out.connect(this.dryBus);
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 2800 + Math.random() * 4400;
    bp.Q.value = 3.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.055 + Math.random() * 0.048, now + 0.0012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.011);
    src.connect(bp); bp.connect(g); g.connect(out);
    src.start(now, Math.random() * 4, 0.016);
  }

  // Parrotfish coral-graze crisp crunch inside reef / churaumi tanks
  _playCoralCrunch() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const pan = this._pan(Math.random() * 1.4 - 0.7);
    pan.connect(this.dryBus); pan.connect(this.wetBus);
    const n = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < n; i++) {
      const t0 = now + i * (0.045 + Math.random() * 0.035);
      const src = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
      src.buffer = this._noiseBuf;
      bp.type = "bandpass"; bp.frequency.value = 1400 + Math.random() * 1100; bp.Q.value = 2.1;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.052, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.052);
      src.connect(bp); bp.connect(g); g.connect(pan);
      src.start(t0, Math.random() * 4, 0.06);
    }
  }

  // Mountain Kingfisher (カワセミ) high crisp metallic double whistle
  _playKingfisher() {
    if (!this._ready()) return;
    const L = LIGHTING_ACOUSTICS[this.lighting] || LIGHTING_ACOUSTICS.day;
    if (Math.random() > L.fauna) return;
    const now = this.ctx.currentTime;
    const pan = this._pan(Math.random() * 1.4 - 0.7);
    const lp = this.ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 4600;
    lp.connect(pan); pan.connect(this.wetBus);
    for (let i = 0; i < 2; i++) {
      const t0 = now + i * 0.24;
      const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
      osc.frequency.setValueAtTime(3420 + i * 110, t0);
      osc.frequency.exponentialRampToValueAtTime(3180, t0 + 0.14);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.022 * L.fauna, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      osc.connect(g); g.connect(lp);
      osc.start(t0); osc.stop(t0 + 0.18);
    }
  }

  // Kushiro Red-crowned Crane (タンチョウ) resonant distant call through water surface
  _playRedCrownedCrane() {
    if (!this._ready()) return;
    const L = LIGHTING_ACOUSTICS[this.lighting] || LIGHTING_ACOUSTICS.day;
    const now = this.ctx.currentTime;
    const out = this._distant(1800, 0.14);
    for (let i = 0; i < 3; i++) {
      const t0 = now + i * 0.56, dur = 0.36;
      const osc = ctx_osc(this.ctx, "triangle"), osc2 = ctx_osc(this.ctx, "sine");
      const bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
      bp.type = "bandpass"; bp.frequency.value = 980; bp.Q.value = 2.6;
      osc.frequency.setValueAtTime(760 + i * 28, t0);
      osc.frequency.exponentialRampToValueAtTime(920, t0 + 0.10);
      osc.frequency.exponentialRampToValueAtTime(640, t0 + dur);
      osc2.frequency.value = 1520 + i * 56;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.055 * L.fauna, t0 + 0.045);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(bp); osc2.connect(bp); bp.connect(g); g.connect(out);
      osc.start(t0); osc2.start(t0); osc.stop(t0 + dur + 0.04); osc2.stop(t0 + dur + 0.04);
    }
  }

  // Soft natural trout surface-rise "chapn"
  _playTroutRise() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._distant(2400, 0.30);
    const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
    osc.frequency.setValueAtTime(360, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.055);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.068, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    osc.connect(g); g.connect(out); osc.start(now); osc.stop(now + 0.10);
    setTimeout(() => this._playBubble(1.15, 0.55), 55);
  }

  // Hollow wooden mangrove prop-root tidal lap knock
  _playRootLap() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const pan = this._pan(Math.random() * 1.4 - 0.7);
    pan.connect(this.dryBus); pan.connect(this.wetBus);
    const f = 148 + Math.random() * 64;
    const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
    osc.frequency.setValueAtTime(f, now);
    osc.frequency.exponentialRampToValueAtTime(f * 1.72, now + 0.058);
    osc.frequency.exponentialRampToValueAtTime(f * 0.85, now + 0.18);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.095, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.21);
    osc.connect(g); g.connect(pan);
    osc.start(now); osc.stop(now + 0.24);
  }

  // Subtropical Ryukyu Ruddy Kingfisher (アカショウビン) descending flute trill
  _playRyukyuKingfisher() {
    if (!this._ready()) return;
    const L = LIGHTING_ACOUSTICS[this.lighting] || LIGHTING_ACOUSTICS.day;
    if (Math.random() > L.fauna) return;
    const now = this.ctx.currentTime;
    const out = this._distant(2600, 0.12);
    const notes = 8 + Math.floor(Math.random() * 4);
    for (let i = 0; i < notes; i++) {
      const t0 = now + i * (0.14 + i * 0.006);
      const base = 1780 - i * 82;
      const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
      osc.frequency.setValueAtTime(base, t0);
      osc.frequency.exponentialRampToValueAtTime(base * 0.90, t0 + 0.11);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.028 * L.fauna * (1 - i / (notes + 3)), t0 + 0.018);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);
      osc.connect(g); g.connect(out); osc.start(t0); osc.stop(t0 + 0.15);
    }
  }

  // Organic rubbery giant kelp stipe underwater creak
  _playKelpCreak() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._distant(1100, 0.35);
    const src = ctx_osc(this.ctx, "sawtooth"), bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    const f = 92 + Math.random() * 46;
    bp.type = "bandpass"; bp.frequency.value = f * 3.1; bp.Q.value = 6.5;
    src.frequency.setValueAtTime(f, now);
    src.frequency.linearRampToValueAtTime(f * 1.18, now + 0.25);
    src.frequency.exponentialRampToValueAtTime(f * 0.82, now + 0.85);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.048, now + 0.18);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.92);
    src.connect(bp); bp.connect(g); g.connect(out);
    src.start(now); src.stop(now + 0.96);
  }

  // Spotted seal underwater bark/chirp spatialized to live seal
  _playSealBark() {
    if (!this._ready()) return;
    const wx = this._liveCreatureX(["seal"]);
    const out = wx !== undefined ? this._eventBus(wx) : this._distant(2100, 0.25);
    const now = this.ctx.currentTime;
    const count = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < count; i++) {
      const t0 = now + i * 0.28;
      const osc = ctx_osc(this.ctx, "triangle"), bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
      bp.type = "bandpass"; bp.frequency.value = 620; bp.Q.value = 1.9;
      osc.frequency.setValueAtTime(240 + i * 35, t0);
      osc.frequency.exponentialRampToValueAtTime(490, t0 + 0.08);
      osc.frequency.exponentialRampToValueAtTime(195, t0 + 0.19);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.085, t0 + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.21);
      osc.connect(bp); bp.connect(g); g.connect(out);
      osc.start(t0); osc.stop(t0 + 0.23);
    }
  }

  // 18-54 Hz Blue Whale infrasonic pulse anchored to live blue_whale
  _playBlueWhalePulse() {
    if (!this._ready()) return;
    const wx = this._liveCreatureX(["blue_whale"]);
    const out = wx !== undefined ? this._eventBus(wx) : this._distant(380, 0.35);
    const now = this.ctx.currentTime;
    const osc = ctx_osc(this.ctx, "sine"), sub = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
    osc.frequency.setValueAtTime(54, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 3.8);
    sub.frequency.setValueAtTime(27, now);
    sub.frequency.exponentialRampToValueAtTime(18, now + 3.8);
    const sg = this.ctx.createGain(); sg.gain.value = 0.55;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.75);
    g.gain.setValueAtTime(0.21, now + 2.4);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 4.4);
    osc.connect(g); sub.connect(sg); sg.connect(g); g.connect(out);
    osc.start(now); sub.start(now); osc.stop(now + 4.5); sub.stop(now + 4.5);
  }

  // Heavy primeval marine-reptile water-displacement thrum (never modern whale song!)
  _playReptilePulse() {
    if (!this._ready()) return;
    const wx = this._liveCreatureX(["mosasaurus", "kronosaurus", "elasmosaurus"]);
    const out = wx !== undefined ? this._eventBus(wx) : this._distant(460, 0.30);
    const now = this.ctx.currentTime;
    const osc = ctx_osc(this.ctx, "sawtooth"), lp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    lp.type = "lowpass"; lp.frequency.value = 165; lp.Q.value = 2.8;
    osc.frequency.setValueAtTime(64, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 2.1);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.20, now + 0.32);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 2.4);
    osc.connect(lp); lp.connect(g); g.connect(out);
    osc.start(now); osc.stop(now + 2.5);
  }

  _playAmmoniteJet() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._distant(1600, 0.35);
    const src = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    src.buffer = this._pinkBuf;
    bp.type = "bandpass"; bp.frequency.setValueAtTime(680, now); bp.frequency.exponentialRampToValueAtTime(310, now + 0.24); bp.Q.value = 2.0;
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.068, now + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
    src.connect(bp); bp.connect(g); g.connect(out);
    src.start(now, Math.random() * 4, 0.28);
  }

  _playVolcanicThunder() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const pan = this._pan(Math.random() * 1.1 - 0.55);
    pan.connect(this.wetBus); pan.connect(this.dryBus);
    const src = this.ctx.createBufferSource(), lp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    src.buffer = this._brownBuf; src.loop = true;
    lp.type = "lowpass"; lp.frequency.setValueAtTime(140, now); lp.frequency.exponentialRampToValueAtTime(48, now + 3.8);
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.28, now + 0.45); g.gain.exponentialRampToValueAtTime(0.0001, now + 4.2);
    src.connect(lp); lp.connect(g); g.connect(pan);
    src.start(now, Math.random() * 2); src.stop(now + 4.3);
  }

  // Hydrothermal vent mineral percolation crackles
  _playVentCrackle() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const px = this.spatial.portraitX ?? 3800;
    const out = this._eventBus(px + (Math.random() - 0.5) * 900);
    const n = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      const t0 = now + i * (0.03 + Math.random() * 0.06);
      const s = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
      s.buffer = this._noiseBuf;
      bp.type = "bandpass"; bp.frequency.value = 1800 + Math.random() * 2800; bp.Q.value = 3.8;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.065, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.022);
      s.connect(bp); bp.connect(g); g.connect(out);
      s.start(t0, Math.random() * 4, 0.028);
    }
  }

  // Deep bathyscaphe sonar harmonic ping (subtle, atmospheric)
  _playBathyPing() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const pan = this._pan(Math.random() * 1.2 - 0.6);
    pan.connect(this.wetBus); pan.connect(this.dryBus);
    for (const [ratio, amp, dur] of [[1.0, 0.045, 2.2], [2.0, 0.014, 1.4]]) {
      const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
      osc.frequency.value = 880 * ratio;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(amp, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g); g.connect(pan); osc.start(now); osc.stop(now + dur + 0.05);
    }
  }

  // Dispersive Arctic sea-ice thermal fracture groan (420 Hz -> 48 Hz downward sweep!)
  _playIceGroan() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dur = 1.4 + Math.random() * 1.2;
    const out = this._distant(1800, 0.28);
    const osc = ctx_osc(this.ctx, "sawtooth"), bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(420 + Math.random() * 90, now);
    bp.frequency.exponentialRampToValueAtTime(64, now + dur);
    bp.Q.value = 3.8;
    osc.frequency.setValueAtTime(420 + Math.random() * 60, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + dur);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.14);
    g.gain.setValueAtTime(0.085, now + dur * 0.62);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(bp); bp.connect(g); g.connect(out);
    osc.start(now); osc.stop(now + dur + 0.08);
  }

  // Surface brash-ice crystalline clink
  _playIceClink() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const pan = this._pan(Math.random() * 1.5 - 0.75);
    pan.connect(this.wetBus); pan.connect(this.dryBus);
    const base = 1850 + Math.random() * 1600;
    for (const [r, amp, dur] of [[1.0, 0.042, 0.18], [2.41, 0.018, 0.11]]) {
      const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
      osc.frequency.value = Math.min(this.ctx.sampleRate * 0.45, base * r);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(amp, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g); g.connect(pan); osc.start(now); osc.stop(now + dur + 0.03);
    }
  }

  // Narwhal echolocation click-train & high Arctic whistle anchored to live narwhal
  _playNarwhalCall() {
    if (!this._ready()) return;
    const wx = this._liveCreatureX(["narwhal"]);
    const out = wx !== undefined ? this._eventBus(wx) : this._distant(7600, 0.24);
    const now = this.ctx.currentTime;
    const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
    osc.frequency.setValueAtTime(2400 + Math.random() * 600, now);
    osc.frequency.exponentialRampToValueAtTime(4200, now + 0.35);
    osc.frequency.exponentialRampToValueAtTime(2900, now + 0.78);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.042, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.84);
    osc.connect(g); g.connect(out); osc.start(now); osc.stop(now + 0.88);
    const clicks = 10 + Math.floor(Math.random() * 10);
    let t0 = now + 0.45;
    for (let i = 0; i < clicks; i++) {
      t0 += 0.036 + Math.random() * 0.015;
      const src = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), cg = this.ctx.createGain();
      src.buffer = this._noiseBuf;
      bp.type = "bandpass"; bp.frequency.value = 5400 + Math.random() * 1400; bp.Q.value = 2.0;
      cg.gain.setValueAtTime(0.048, t0); cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.005);
      src.connect(bp); bp.connect(cg); cg.connect(out);
      src.start(t0, Math.random() * 4, 0.008);
    }
  }

  // Beluga, the canary of the sea: sweet whistles that bend, warble and break off into quick chirps
  _playBelugaSong() {
    if (!this._ready()) return;
    const ctx = this.ctx, wx = this._liveCreatureX(["beluga"]), out = wx !== undefined ? this._eventBus(wx) : this._distant(8200, 0.26);
    let t0 = ctx.currentTime + 0.02;
    const phrases = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < phrases; i++) {
      const chirp = Math.random() < 0.45, dur = chirp ? 0.09 + Math.random() * 0.07 : 0.34 + Math.random() * 0.42;
      const base = 1450 + Math.random() * 1900, osc = ctx_osc(ctx, "sine"), g = ctx.createGain();
      osc.frequency.setValueAtTime(base, t0);
      if (chirp) osc.frequency.exponentialRampToValueAtTime(base * (1.5 + Math.random() * 0.6), t0 + dur);
      else {
        osc.frequency.exponentialRampToValueAtTime(base * (1.22 + Math.random() * 0.35), t0 + dur * 0.38);
        osc.frequency.exponentialRampToValueAtTime(base * (0.84 + Math.random() * 0.30), t0 + dur);
        const trill = ctx_osc(ctx, "sine"), depth = ctx.createGain();
        trill.frequency.value = 16 + Math.random() * 15; depth.gain.value = base * 0.035;
        trill.connect(depth); depth.connect(osc.frequency); trill.start(t0); trill.stop(t0 + dur + 0.05);
      }
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(chirp ? 0.036 : 0.044, t0 + Math.min(0.04, dur * 0.3));
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.02);
      osc.connect(g); g.connect(out); osc.start(t0); osc.stop(t0 + dur + 0.05);
      t0 += dur + (chirp ? 0.05 : 0.12) + Math.random() * 0.16;
    }
  }

  // Weddell seal under fast ice: a long glide from 2.4 kHz to 180 Hz whose frequency modulation slows as it falls, then chugs
  _playWeddellTrill() {
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, wx = this._liveCreatureX(["seal"]), out = wx !== undefined ? this._eventBus(wx) : this._distant(5200, 0.20);
    const dur = 3.4 + Math.random() * 1.8, osc = ctx_osc(ctx, "sine"), fm = ctx_osc(ctx, "sine"), depth = ctx.createGain(), g = ctx.createGain();
    osc.frequency.setValueAtTime(2400, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + dur);
    fm.frequency.setValueAtTime(34, now); fm.frequency.exponentialRampToValueAtTime(6.5, now + dur);
    depth.gain.setValueAtTime(260, now); depth.gain.exponentialRampToValueAtTime(26, now + dur);
    fm.connect(depth); depth.connect(osc.frequency);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.058, now + 0.22);
    g.gain.setValueAtTime(0.058, now + dur * 0.70);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.10);
    osc.connect(g); g.connect(out); osc.start(now); fm.start(now); osc.stop(now + dur + 0.14); fm.stop(now + dur + 0.14);
    for (let i = 0; i < 4; i++) {
      const t0 = now + dur + 0.16 + i * (0.19 + i * 0.03), c = ctx_osc(ctx, "sine"), cg = ctx.createGain();
      c.frequency.setValueAtTime(300 - i * 22, t0); c.frequency.exponentialRampToValueAtTime(150, t0 + 0.12);
      cg.gain.setValueAtTime(0.0001, t0); cg.gain.linearRampToValueAtTime(0.052, t0 + 0.012); cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.15);
      c.connect(cg); cg.connect(out); c.start(t0); c.stop(t0 + 0.17);
    }
  }

  // A tabular iceberg grinding on the sea floor or flexing in the swell: a groan felt more than heard
  _playIcebergGroan() {
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, out = this._distant(900, 0.34), dur = 5.5 + Math.random() * 3, f0 = 31 + Math.random() * 12;
    for (const [ratio, amp] of [[1, 0.21], [2.02, 0.085], [3.07, 0.034], [4.9, 0.014]]) {
      const osc = ctx_osc(ctx, "sine"), g = ctx.createGain();
      osc.frequency.setValueAtTime(f0 * ratio, now);
      osc.frequency.linearRampToValueAtTime(f0 * ratio * 1.20, now + dur * 0.42);
      osc.frequency.linearRampToValueAtTime(f0 * ratio * 0.82, now + dur);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(amp, now + dur * 0.30);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g); g.connect(out); osc.start(now); osc.stop(now + dur + 0.05);
    }
  }

  // A penguin plunges in: a soft slap, then the long hiss and patter of the air leaving its feathers
  _playPenguinDive() {
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, wx = this._liveCreatureX(["emperor_penguin"]), out = this._eventBus(wx);
    const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = this._pinkBuf; bp.type = "bandpass"; bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(700, now); bp.frequency.exponentialRampToValueAtTime(2600, now + 0.18); bp.frequency.exponentialRampToValueAtTime(900, now + 1.3);
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.115, now + 0.03); g.gain.exponentialRampToValueAtTime(0.024, now + 0.34); g.gain.exponentialRampToValueAtTime(0.0001, now + 1.5);
    src.connect(bp); bp.connect(g); g.connect(out); src.start(now, Math.random() * 3, 1.55);
    const pan = wx !== undefined ? this._panForWorldX(wx) : null;
    for (let i = 0; i < 9; i++) setTimeout(() => this._playBubble(1.5 + Math.random() * 0.8, 0.46, pan), 90 + i * (46 + Math.random() * 40));
  }

  // Light broken by the surface, turned into sound: a few glassy partials far back in the hall
  _playAcrylicShimmer() {
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, root = [392.0, 440.0, 523.25, 587.33][Math.floor(Math.random() * 4)];
    [1, 1.5, 2.25, 3].forEach((ratio, i) => {
      const t0 = now + i * (0.22 + Math.random() * 0.20), dur = 2.8 + Math.random() * 1.6, osc = ctx_osc(ctx, "sine"), g = ctx.createGain(), pan = this._pan(Math.random() * 1.5 - 0.75);
      osc.frequency.value = root * ratio * (1 + (Math.random() - 0.5) * 0.004);
      g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.017 / (1 + i * 0.35), t0 + 0.55); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g); g.connect(pan); pan.connect(this.wetBus); osc.start(t0); osc.stop(t0 + dur + 0.05);
    });
  }

  // A column of air rising somewhere across the hall, muffled by the water between
  _playDistantColumn() {
    if (!this._ready()) return;
    const pan = Math.random() * 1.6 - 0.8, n = 5 + Math.floor(Math.random() * 5);
    for (let i = 0; i < n; i++) setTimeout(() => this._playBubble(0.55 + 0.05 * i + Math.random() * 0.12, 0.34, pan), i * (70 + Math.random() * 46));
  }

  // Soft low-passed polar bear paw-stroke water slosh
  _playBearStroke(wx) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
    const src = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    src.buffer = this._brownBuf;
    bp.type = "bandpass"; bp.frequency.setValueAtTime(340, now); bp.frequency.exponentialRampToValueAtTime(140, now + 0.34); bp.Q.value = 0.9;
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.14, now + 0.055); g.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
    src.connect(bp); bp.connect(g); g.connect(out);
    src.start(now, Math.random() * 3, 0.42);
  }

  // Crystalline harmonic ping emitted gently by pulsing bioluminescent creatures
  _playBiolumPing(wx, bioAmt = 1.0) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
    const notes = [523.25, 659.25, 783.99, 987.77, 1174.66, 1318.51];
    const hz = notes[Math.floor(Math.random() * notes.length)];
    const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
    osc.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.022 * bioAmt, now + 0.035);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 1.55);
    osc.connect(g); g.connect(out);
    osc.start(now); osc.stop(now + 1.6);
  }

  // Piranha feeding frenzy churn & snap
  _playFrenzyChurn(wx) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx + (Math.random() - 0.5) * 260);
    const src = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    src.buffer = this._pinkBuf;
    bp.type = "bandpass"; bp.frequency.setValueAtTime(1180, now); bp.frequency.exponentialRampToValueAtTime(420, now + 0.14); bp.Q.value = 1.3;
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.15, now + 0.014); g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    src.connect(bp); bp.connect(g); g.connect(out);
    src.start(now, Math.random() * 4, 0.18);
    this._playBubble(1.25 + Math.random() * 0.4, 0.65);
  }

  _playWhaleSong() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const wx = this._liveCreatureX(["blue_whale", "orca"]);
    const out = wx !== undefined ? this._eventBus(wx) : this._pan(Math.random() * 1.2 - 0.6);
    if (wx === undefined) { out.connect(this.wetBus); out.connect(this.dryBus); }
    const motifs = [
      { f1: 196, f2: 294, f3: 175, dur: 4.6 },
      { f1: 246, f2: 164, f3: 138, dur: 5.2 },
      { f1: 147, f2: 220, f3: 330, dur: 4.8 },
      { f1: 311, f2: 233, f3: 185, dur: 4.2 },
    ];
    const m = motifs[Math.floor(Math.random() * motifs.length)];
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 920; lp.Q.value = 2.0;
    lp.connect(out);

    const vib = this.ctx.createOscillator();
    vib.frequency.value = 3.2 + Math.random() * 1.6;
    const vibG = this.ctx.createGain(); vibG.gain.value = 4.5;
    vib.connect(vibG); vib.start(now); vib.stop(now + m.dur + 0.3);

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
      osc.connect(env); env.connect(lp);
      osc.start(now); osc.stop(now + m.dur + 0.15);
    }
  }

  _distant(cutoff, dry = 0.25) {
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = Math.min(this.ctx.sampleRate * 0.45, cutoff);
    const pan = this._pan(Math.random() * 1.5 - 0.75), near = this.ctx.createGain();
    near.gain.value = dry;
    lp.connect(pan); pan.connect(this.wetBus); pan.connect(near); near.connect(this.dryBus);
    return lp;
  }

  _playDolphinWhistle() {
    if (!this._ready()) return;
    const ctx = this.ctx, wx = this._liveCreatureX(["dolphin"]);
    const out = wx !== undefined ? this._eventBus(wx) : this._distant(9000);
    const now = ctx.currentTime + 0.02;
    const contours = [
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
          curve[i] = Math.min(ctx.sampleRate * 0.45, base * mult * (shape[j] + (shape[j + 1] - shape[j]) * e));
        }
        osc.frequency.setValueCurveAtTime(curve, t0, dur);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(amp, t0 + dur * 0.18);
        g.gain.setValueAtTime(amp * 0.8, t0 + dur * 0.70);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g); g.connect(out); osc.start(t0); osc.stop(t0 + dur + 0.02);
      }
      t0 += dur + 0.10 + Math.random() * 0.06;
    }
    if (Math.random() < 0.5) {
      const clicks = 14 + Math.floor(Math.random() * 14);
      for (let i = 0; i < clicks; i++) {
        t0 += 0.045 * (1 - i / clicks * 0.7);
        const src = ctx.createBufferSource(), hp = ctx.createBiquadFilter(), g = ctx.createGain();
        src.buffer = this._noiseBuf;
        hp.type = "bandpass"; hp.frequency.value = 5200; hp.Q.value = 1.4;
        g.gain.setValueAtTime(0.055, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.006);
        src.connect(hp); hp.connect(g); g.connect(out);
        src.start(t0, Math.random() * 4, 0.008);
      }
    }
  }

  _playOrcaCall() {
    if (!this._ready()) return;
    const ctx = this.ctx, wx = this._liveCreatureX(["orca"]);
    const out = wx !== undefined ? this._eventBus(wx) : this._distant(3600, 0.16);
    const now = ctx.currentTime + 0.02;
    const calls = 1 + Math.floor(Math.random() * 2);
    for (let c = 0; c < calls; c++) {
      const t0 = now + c * (1.25 + Math.random() * 0.4), dur = 0.75 + Math.random() * 0.35, f = 560 + Math.random() * 180;
      const g = ctx.createGain(), formant = ctx.createBiquadFilter();
      formant.type = "bandpass"; formant.frequency.value = 1500; formant.Q.value = 0.8;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.145, t0 + 0.07);
      g.gain.setValueAtTime(0.115, t0 + dur * 0.72);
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
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const scale = [392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66];
    const base = scale[Math.floor(Math.random() * scale.length)];
    const pan = this._pan(Math.random() * 1.1 - 0.55);
    pan.connect(this.wetBus); pan.connect(this.dryBus);

    // 1) Water droplet plip
    const plip = this.ctx.createOscillator();
    plip.type = "sine";
    plip.frequency.setValueAtTime(base * 0.72, now);
    plip.frequency.exponentialRampToValueAtTime(base * 1.42, now + 0.045);
    const pg = this.ctx.createGain();
    pg.gain.setValueAtTime(0.0001, now);
    pg.gain.linearRampToValueAtTime(strong ? 0.11 : 0.072, now + 0.006);
    pg.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    plip.connect(pg); pg.connect(pan);
    plip.start(now); plip.stop(now + 0.07);

    // 2) Earthenware subterranean jar harmonic ring
    for (const [ratio, amp, dur] of [[1.0, 0.13, 2.7], [2.01, 0.058, 1.9], [3.14, 0.024, 1.15]]) {
      const osc = this.ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = base * ratio;
      const g = this.ctx.createGain();
      const peak = amp * (strong ? 1.15 : (0.65 + Math.random() * 0.5));
      g.gain.setValueAtTime(0.0001, now + 0.015);
      g.gain.linearRampToValueAtTime(peak, now + 0.032);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g); g.connect(pan);
      osc.start(now + 0.015); osc.stop(now + dur + 0.1);
    }
  }

  _playAmbientChord() {
    if (!this._ready() || this.mode !== "ambient") return;
    const now = this.ctx.currentTime;
    const L = LIGHTING_ACOUSTICS[this.lighting] || LIGHTING_ACOUSTICS.day;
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
    lp.frequency.linearRampToValueAtTime(1240, now + dur * 0.45);
    lp.frequency.linearRampToValueAtTime(520, now + dur);
    lp.connect(this.layers.pad);

    notes.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx === 0 ? "sine" : "triangle";
      osc.frequency.value = f * (1 + (Math.random() - 0.5) * 0.003);
      const g = this.ctx.createGain();
      const peak = (idx === 0 ? 0.095 : 0.048) * L.chordAmp;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(peak, now + 2.8);
      g.gain.setValueAtTime(peak * 0.85, now + 6.2);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      const pan = this._pan((idx - 2) * 0.28);
      osc.connect(g); g.connect(pan); pan.connect(lp);
      osc.start(now); osc.stop(now + dur + 0.1);
    });
  }

  _playKajikaFrog() {
    if (!this._ready()) return;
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

  // --- Public Action & Reactive Event Triggers ---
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
        for (let i = 0; i < 4; i++) setTimeout(() => this._playBubble(1.25 - i * 0.11, 1.15 * prox), i * 52);
      }
      return;
    }
    if (this.mode === "suikinkutsu") this._playSuikinkutsuDrop(true);
    else for (let i = 0; i < 4; i++) setTimeout(() => this._playBubble(1.25 - i * 0.11, 1.15), i * 52);
  }

  // Sardine bait-ball vacuole split shockwave + multi-panned silver fin-scatter burst
  triggerBaitRaid(wx) {
    this.init();
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
    const thump = ctx_osc(this.ctx, "sine"), tg = this.ctx.createGain();
    thump.frequency.setValueAtTime(112, now);
    thump.frequency.exponentialRampToValueAtTime(38, now + 0.28);
    tg.gain.setValueAtTime(0.0001, now);
    tg.gain.linearRampToValueAtTime(0.32, now + 0.014);
    tg.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
    thump.connect(tg); tg.connect(out);
    thump.start(now); thump.stop(now + 0.38);

    // Silver scatter burst
    const src = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), sg = this.ctx.createGain();
    src.buffer = this._pinkBuf;
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(1750, now + 0.02);
    bp.frequency.exponentialRampToValueAtTime(520, now + 0.42);
    bp.Q.value = 1.2;
    sg.gain.setValueAtTime(0.0001, now + 0.02);
    sg.gain.linearRampToValueAtTime(0.24, now + 0.045);
    sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.48);
    src.connect(bp); bp.connect(sg); sg.connect(out);
    src.start(now + 0.02, Math.random() * 2, 0.50);

    for (let i = 0; i < 8; i++) {
      setTimeout(() => this._playBubble(1.1 + Math.random() * 0.65, 0.95), 40 + i * 38);
    }
  }

  // Fighting fish underwater tail-thrash thump + short drag scream
  triggerFightStruggle(wx) {
    this.init();
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
    const thump = ctx_osc(this.ctx, "sine"), tg = this.ctx.createGain();
    thump.frequency.setValueAtTime(132, now);
    thump.frequency.exponentialRampToValueAtTime(46, now + 0.22);
    tg.gain.setValueAtTime(0.0001, now);
    tg.gain.linearRampToValueAtTime(0.24, now + 0.012);
    tg.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
    thump.connect(tg); tg.connect(out);
    thump.start(now); thump.stop(now + 0.28);
    for (let i = 0; i < 6; i++) {
      const t0 = now + 0.03 + i * 0.028;
      const c = ctx_osc(this.ctx, "triangle"), cg = this.ctx.createGain();
      c.frequency.setValueAtTime(2400 + (i % 2) * 260, t0);
      c.frequency.exponentialRampToValueAtTime(1300, t0 + 0.012);
      cg.gain.setValueAtTime(0.0001, t0); cg.gain.linearRampToValueAtTime(0.05, t0 + 0.002); cg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.015);
      c.connect(cg); cg.connect(out); c.start(t0); c.stop(t0 + 0.018);
    }
  }

  triggerRigSplash(wx) {
    this.init();
    if (!this._ready()) return;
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
    for (let i = 0; i < 6; i++) setTimeout(() => this._playBubble(0.8 + i * 0.14, 1.1 * out.gain.value), 60 + i * 55);
  }

  triggerKueStrike(wx) {
    this.init();
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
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
    for (let i = 0; i < 8; i++) setTimeout(() => this._playBubble(0.65 + Math.random() * 0.7, 1.2 * out.gain.value), 80 + i * 70);
  }

  triggerMosasaurusStrike(wx) {
    this.init();
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const out = this._eventBus(wx);
    const blow = ctx.createOscillator(), bg = ctx.createGain();
    blow.type = "sine";
    blow.frequency.setValueAtTime(96, now);
    blow.frequency.exponentialRampToValueAtTime(27, now + 0.75);
    bg.gain.setValueAtTime(0.0001, now);
    bg.gain.linearRampToValueAtTime(0.50, now + 0.02);
    bg.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
    blow.connect(bg); bg.connect(out);
    blow.start(now); blow.stop(now + 1.0);

    const throat = ctx.createBiquadFilter(), rg = ctx.createGain();
    throat.type = "lowpass"; throat.Q.value = 3.2;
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
      osc.connect(throat); osc.start(now + 0.08); osc.stop(now + 1.85);
    }
    throat.connect(rg); rg.connect(out);

    for (const [delay, from, to, dur, amp, q] of [[0, 1500, 260, 0.9, 0.42, 0.7], [0.22, 3400, 900, 2.3, 0.10, 0.5]]) {
      const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain(), t0 = now + delay;
      src.buffer = this._pinkBuf; src.loop = true;
      bp.type = "bandpass"; bp.Q.value = q;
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

  triggerFlyCast(wx) {
    this.init();
    if (!this._ready()) return;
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
    osc.connect(g); g.connect(out); osc.start(now); osc.stop(now + 0.10);
  }

  triggerFlyTake(bigFish = false, wx) {
    this.init();
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const out = this._eventBus(wx);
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
    for (let i = 0; i < 6; i++) setTimeout(() => this._playBubble(1.0 + Math.random() * 0.6, 1.0 * out.gain.value), 50 + i * 65);
  }

  triggerWaterChange() {
    this.init();
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, dur = 4.2;
    for (const [from, to, q, peak, panTo] of [[1500, 620, 0.8, 0.20, -0.4], [520, 260, 0.7, 0.26, 0.35]]) {
      const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain(), pan = this._pan(panTo);
      src.buffer = this._pinkBuf; src.loop = true;
      bp.type = "bandpass"; bp.Q.value = q;
      bp.frequency.setValueAtTime(from, now);
      bp.frequency.exponentialRampToValueAtTime(to, now + dur);
      const gurgle = ctx_osc(ctx, "sine"), depth = ctx.createGain();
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
    for (let i = 0; i < 34; i++) setTimeout(() => this._playBubble(0.62 + i * 0.022 + Math.random() * 0.25, 0.95), 260 + i * 100 + Math.random() * 70);
  }

  triggerPuff(wx) {
    this.init();
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, out = this._eventBus(wx);
    for (const [delay, f1, f2, f3, dur, amp] of [[0, 210, 130, 390, 0.26, 0.17], [0.19, 420, 330, 760, 0.12, 0.07]]) {
      const osc = ctx_osc(ctx, "sine"), g = ctx.createGain(), t0 = now + delay;
      osc.frequency.setValueAtTime(f1, t0);
      osc.frequency.exponentialRampToValueAtTime(f2, t0 + dur * 0.30);
      osc.frequency.exponentialRampToValueAtTime(f3, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + dur * 0.22);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.05);
      osc.connect(g); g.connect(out); osc.start(t0); osc.stop(t0 + dur + 0.07);
    }
  }

  // --- Foley of the strike, the fight and the feeding show ---
  // A big mouth opens and the sea falls in: a hollow gulp, the inrush of water, the clap of the jaws.
  triggerSuctionStrike(big = false, wx) {
    this.init();
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, out = this._eventBus(wx), m = big ? 1 : 0.62, f0 = big ? 150 : 265;
    const rush = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), rg = ctx.createGain();
    rush.buffer = this._pinkBuf; bp.type = "bandpass"; bp.Q.value = 2.2;
    bp.frequency.setValueAtTime(f0 * 1.6, now); bp.frequency.exponentialRampToValueAtTime(f0 * 9, now + 0.085); bp.frequency.exponentialRampToValueAtTime(f0 * 1.4, now + 0.24);
    rg.gain.setValueAtTime(0.0001, now); rg.gain.exponentialRampToValueAtTime(0.42 * m, now + 0.075); rg.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
    rush.connect(bp); bp.connect(rg); rg.connect(out); rush.start(now, Math.random() * 3, 0.34);
    const gulp = ctx_osc(ctx, "sine"), gg = ctx.createGain(), t1 = now + 0.080;
    gulp.frequency.setValueAtTime(f0 * 0.42, t1); gulp.frequency.exponentialRampToValueAtTime(f0 * 1.35, t1 + 0.055); gulp.frequency.exponentialRampToValueAtTime(f0 * 0.34, t1 + 0.26);
    gg.gain.setValueAtTime(0.0001, t1); gg.gain.linearRampToValueAtTime(0.38 * m, t1 + 0.018); gg.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.32);
    gulp.connect(gg); gg.connect(out); gulp.start(t1); gulp.stop(t1 + 0.36);
    const clap = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), cg = ctx.createGain(), t2 = now + 0.135;
    clap.buffer = this._noiseBuf; lp.type = "lowpass"; lp.frequency.value = big ? 900 : 1900;
    cg.gain.setValueAtTime(0.0001, t2); cg.gain.linearRampToValueAtTime(0.30 * m, t2 + 0.002); cg.gain.exponentialRampToValueAtTime(0.0001, t2 + 0.045);
    clap.connect(lp); lp.connect(cg); cg.connect(out); clap.start(t2, Math.random() * 4, 0.06);
    const pan = typeof wx === "number" ? this._panForWorldX(wx) : null;
    for (let i = 0; i < (big ? 8 : 4); i++) setTimeout(() => this._playBubble((big ? 0.62 : 1.05) + Math.random() * 0.4, 0.9, pan), 170 + i * 42);
  }

  // The spool gives line: ratchet clicks that race away and slow again as the run ends
  triggerDragScream(wx) {
    this.init();
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, out = this._eventBus(wx), dur = 1.25;
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * (dur + 0.1)), ctx.sampleRate), d = buf.getChannelData(0), sr = ctx.sampleRate;
    for (let t = 0.01, i = 0; t < dur; i++) {
      const k = t / dur, rate = 46 + 128 * Math.sin(Math.PI * Math.min(1, k * 1.5 + 0.06) * 0.5) * (1 - 0.72 * Math.max(0, k - 0.55) / 0.45), at = Math.floor(t * sr);
      for (let j = 0; j < 150 && at + j < d.length; j++) d[at + j] += (0.65 + 0.35 * (i % 2)) * Math.exp(-j / 24) * (Math.sin(j * TAU_AUDIO * 3350 / sr) + 0.5 * Math.sin(j * TAU_AUDIO * 5120 / sr));
      t += 1 / rate;
    }
    const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = buf; bp.type = "bandpass"; bp.frequency.value = 3400; bp.Q.value = 0.8;
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.125, now + 0.05); g.gain.setValueAtTime(0.125, now + dur * 0.6); g.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.05);
    src.connect(bp); bp.connect(g); g.connect(out); src.start(now);
    const line = ctx_osc(ctx, "sine"), lg = ctx.createGain();      // the line sings as it cuts the water
    line.frequency.setValueAtTime(540, now); line.frequency.exponentialRampToValueAtTime(930, now + 0.42); line.frequency.exponentialRampToValueAtTime(610, now + dur);
    lg.gain.setValueAtTime(0.0001, now); lg.gain.linearRampToValueAtTime(0.034, now + 0.16); lg.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    line.connect(lg); lg.connect(out); line.start(now); line.stop(now + dur + 0.03);
  }

  // The hook tears free: a tick of steel on bone, the slack line's falling twang, a last swirl
  triggerHookSlip(wx) {
    this.init();
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, out = this._eventBus(wx);
    for (const [hz, amp, dur, delay] of [[4180, 0.085, 0.035, 0], [2630, 0.060, 0.055, 0.006]]) {
      const osc = ctx_osc(ctx, "triangle"), g = ctx.createGain(), t0 = now + delay;
      osc.frequency.value = hz; g.gain.setValueAtTime(amp, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g); g.connect(out); osc.start(t0); osc.stop(t0 + dur + 0.01);
    }
    const twang = ctx_osc(ctx, "triangle"), tg = ctx.createGain(), t1 = now + 0.02;
    twang.frequency.setValueAtTime(720, t1); twang.frequency.exponentialRampToValueAtTime(92, t1 + 0.46);
    tg.gain.setValueAtTime(0.0001, t1); tg.gain.linearRampToValueAtTime(0.115, t1 + 0.008); tg.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.52);
    twang.connect(tg); tg.connect(out); twang.start(t1); twang.stop(t1 + 0.55);
    const src = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), g = ctx.createGain(), t2 = now + 0.10;
    src.buffer = this._pinkBuf; lp.type = "lowpass"; lp.frequency.setValueAtTime(900, t2); lp.frequency.exponentialRampToValueAtTime(180, t2 + 0.6);
    g.gain.setValueAtTime(0.0001, t2); g.gain.linearRampToValueAtTime(0.17, t2 + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t2 + 0.68);
    src.connect(lp); lp.connect(g); g.connect(out); src.start(t2, Math.random() * 3, 0.72);
  }

  // Feeding time: two soft chimes in the hall, food pattering on the surface, then hundreds of fish turning at once
  triggerFeedingShow(wx) {
    this.init();
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, out = this._eventBus(wx);
    [659.25, 987.77].forEach((hz, i) => {
      for (const [ratio, amp] of [[1, 0.072], [2.76, 0.018]]) {
        const osc = ctx_osc(ctx, "sine"), g = ctx.createGain(), t0 = now + i * 0.30;
        osc.frequency.value = hz * ratio; g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(amp, t0 + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.9 / ratio);
        osc.connect(g); g.connect(this.wetBus); g.connect(out); osc.start(t0); osc.stop(t0 + 2);
      }
    });
    for (let i = 0; i < 22; i++) setTimeout(() => this._playBubble(1.2 + Math.random() * 0.9, 0.5), 620 + i * 58 + Math.random() * 60);
    const t1 = now + 1.0, src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain(), am = ctx_osc(ctx, "sine"), depth = ctx.createGain(), beat = ctx.createGain();
    src.buffer = this._pinkBuf; bp.type = "bandpass"; bp.Q.value = 0.8;
    bp.frequency.setValueAtTime(420, t1); bp.frequency.exponentialRampToValueAtTime(1350, t1 + 1.1); bp.frequency.exponentialRampToValueAtTime(480, t1 + 3.4);
    g.gain.setValueAtTime(0.0001, t1); g.gain.linearRampToValueAtTime(0.21, t1 + 0.9); g.gain.exponentialRampToValueAtTime(0.0001, t1 + 3.6);
    beat.gain.value = 0.70; am.frequency.value = 9.5; depth.gain.value = 0.28; am.connect(depth); depth.connect(beat.gain);
    src.connect(bp); bp.connect(beat); beat.connect(g); g.connect(out); src.start(t1, Math.random() * 2, 3.7); am.start(t1); am.stop(t1 + 3.7);
  }

  // A live bait that has seen its hunter: a few quick, dry flicks of a small tail
  triggerBaitPanic(wx) {
    this.init();
    if (!this._ready()) return;
    const ctx = this.ctx, now = ctx.currentTime, out = this._eventBus(wx);
    for (let i = 0; i < 6; i++) {
      const t0 = now + i * (0.058 + Math.random() * 0.02), src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
      src.buffer = this._noiseBuf; bp.type = "bandpass"; bp.frequency.value = 620 + (i % 2) * 240; bp.Q.value = 3.2;
      g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.16, t0 + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.042);
      src.connect(bp); bp.connect(g); g.connect(out); src.start(t0, Math.random() * 4, 0.05);
    }
  }

  // --- Player Rod (iPhone App) ---
  playDragClick(tension = 0.5) {
    this.init();
    if (!this._ready()) return;
    const k = Math.max(0, Math.min(1, Number(tension) || 0)), now = this.ctx.currentTime;
    const osc = ctx_osc(this.ctx, "triangle"), top = 1500 + 2700 * k * k + Math.random() * 90;
    osc.frequency.setValueAtTime(top, now);
    osc.frequency.exponentialRampToValueAtTime(top * 0.55, now + 0.014);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.07 + 0.11 * k, now + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.020);
    osc.connect(g); g.connect(this.dryBus); osc.start(now); osc.stop(now + 0.026);
    if (k < 0.8) return;
    const line = ctx_osc(this.ctx, "sine"), lg = this.ctx.createGain();
    line.frequency.setValueAtTime(620 + 900 * (k - 0.8), now);
    lg.gain.setValueAtTime(0.0001, now);
    lg.gain.linearRampToValueAtTime(0.05 * (k - 0.8) * 5, now + 0.02);
    lg.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    line.connect(lg); lg.connect(this.wetBus); line.start(now); line.stop(now + 0.14);
  }

  playBiteAlert() {
    this.init();
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource(), bp = this.ctx.createBiquadFilter(), sg = this.ctx.createGain();
    src.buffer = this._pinkBuf; bp.type = "bandpass"; bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(1250, now); bp.frequency.exponentialRampToValueAtTime(300, now + 0.26);
    sg.gain.setValueAtTime(0.0001, now); sg.gain.linearRampToValueAtTime(0.34, now + 0.012); sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
    src.connect(bp); bp.connect(sg); sg.connect(this.dryBus); sg.connect(this.wetBus);
    src.start(now, Math.random() * 2, 0.32);
    for (let i = 0; i < 3; i++) for (const [ratio, level] of [[1, 0.13], [2.76, 0.045]]) {
      const t0 = now + 0.05 + i * 0.105;
      const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain();
      osc.frequency.value = 1568 * ratio;
      g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(level, t0 + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
      osc.connect(g); g.connect(this.dryBus); g.connect(this.wetBus); osc.start(t0); osc.stop(t0 + 0.28);
    }
  }

  playCatchFanfare() {
    this.init();
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((hz, i) => {
      const t0 = now + 0.04 + i * 0.095, last = i === 5;
      for (const [ratio, level] of [[1, 0.115], [2, 0.035], [3.01, 0.012]]) {
        const osc = ctx_osc(this.ctx, "sine"), g = this.ctx.createGain(), pan = this._pan((i - 2.5) * 0.18);
        osc.frequency.value = hz * ratio;
        g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(level, t0 + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t0 + (last ? 1.9 : 0.95));
        osc.connect(g); g.connect(pan); pan.connect(this.dryBus); pan.connect(this.wetBus); osc.start(t0); osc.stop(t0 + (last ? 2.0 : 1.0));
      }
    });
    for (let i = 0; i < 5; i++) setTimeout(() => this._playBubble(1.1 + i * 0.12, 0.8), 90 + i * 85);
  }

  // --- Biome Event Schedulers ---
  _startSchedulers() {
    // 1) Asymmetric Ocean Surf Cycle (coral & kelp)
    const tickSurf = () => {
      if (this._ready()) {
        if (this.mode === "coral") this._playSurfWave(true);
        else if (this.mode === "kelp") this._playSurfWave(false);
      }
      const next = this.mode === "coral" ? 6800 + Math.random() * 3200
        : this.mode === "kelp" ? 10500 + Math.random() * 4200 : 4000;
      this._timers.push(setTimeout(tickSurf, next));
    };
    this._timers.push(setTimeout(tickSurf, 900));

    // 2) Micro-bubbles, Reef Snaps, Coral Crunch & Vent Percolation
    const tickDetail = () => {
      if (this._ready()) {
        if (this.mode === "churaumi") {
          if (this._aerationOn) {
            if (Math.random() < 0.45) this._playBubbleCluster();
            else this._playBubble(0.95, 0.85);
          }
          if (Math.random() < 0.09) this._playCoralCrunch();
        } else if (this.mode === "coral") {
          this._playReefShrimpSnap();
          if (Math.random() < 0.35) this._playReefShrimpSnap();
          if (Math.random() < 0.28) this._playBubble(1.1, 0.55);
        } else if (this.mode === "mangrove") {
          this._playReefShrimpSnap();
          if (Math.random() < 0.35) this._playRootLap();
        } else if (this.mode === "kelp") {
          if (Math.random() < 0.55) this._playBubble(1.2 + Math.random() * 0.4, 0.42);
          if (Math.random() < 0.16) this._playKelpCreak();
        } else if (this.mode === "keiryu") {
          if (Math.random() < 0.65) this._playBubble(1.25 + Math.random() * 0.5, 0.52);
        } else if (this.mode === "shitsugen") {
          if (Math.random() < 0.32) this._playBubble(1.0 + Math.random() * 0.35, 0.40);
          if (Math.random() < 0.12) this._playTroutRise();
        } else if (this.mode === "trench") {
          if (Math.random() < 0.48) this._playVentCrackle();
          if (Math.random() < 0.25) this._playBubble(0.65, 0.55);
        } else if (this.mode === "arctic") {
          if (Math.random() < 0.38) this._playIceClink();
          if (Math.random() < 0.24) this._playBubble(0.9, 0.42);
        } else if (this.mode === "antarctic") {
          if (Math.random() < 0.22) this._playIceClink();
          if (Math.random() < 0.07) this._playPenguinDive();
        } else if (this.mode === "aquarium") {
          if (this._aerationOn && Math.random() < 0.20) this._playDistantColumn();
          if (Math.random() < 0.09) this._playAcrylicShimmer();
        } else if (this.mode === "ambient" || this.mode === "whale" || this.mode === "primeval") {
          if (Math.random() < 0.42) this._playBubble(0.85, 0.45);
        }
      }
      const next = this.mode === "churaumi" ? 300 + Math.random() * 820
        : this.mode === "coral" ? 260 + Math.random() * 580
        : this.mode === "keiryu" ? 250 + Math.random() * 580
        : this.mode === "trench" ? 360 + Math.random() * 760
        : 480 + Math.random() * 1200;
      this._timers.push(setTimeout(tickDetail, next));
    };
    tickDetail();

    // 3) Biome Fauna & Rare Signature Moments
    const tickFauna = () => {
      if (this._ready()) {
        if (this.mode === "keiryu") {
          if (Math.random() < 0.62) this._playKajikaFrog();
          else this._playKingfisher();
        } else if (this.mode === "shitsugen") {
          if (Math.random() < 0.58) this._playRedCrownedCrane();
          else this._playTroutRise();
        } else if (this.mode === "mangrove") {
          if (Math.random() < 0.52) this._playRyukyuKingfisher();
          else this._playRootLap();
        } else if (this.mode === "kelp") {
          if (Math.random() < 0.52) this._playSealBark();
          else this._playKelpCreak();
        } else if (this.mode === "trench") {
          this._playBathyPing();
        } else if (this.mode === "arctic") {
          const cue = Math.random();
          if (cue < 0.36) this._playIceGroan();
          else if (cue < 0.62) this._playNarwhalCall();
          else this._playBelugaSong();
        } else if (this.mode === "antarctic") {
          const cue = Math.random();
          if (cue < 0.50) this._playWeddellTrill();
          else if (cue < 0.80) this._playIcebergGroan();
          else this._playPenguinDive();
        } else if (this.mode === "aquarium") {
          this._playAcrylicShimmer();
          if (this._liveCreatureX(["beluga"]) !== undefined && Math.random() < 0.5) this._playBelugaSong();
        } else if (this.mode === "primeval") {
          if (Math.random() < 0.45) this._playReptilePulse();
          else if (Math.random() < 0.78) this._playVolcanicThunder();
          else this._playAmmoniteJet();
        }
      }
      const next = this.mode === "primeval" ? 9500 + Math.random() * 9000
        : this.mode === "arctic" || this.mode === "antarctic" ? 8500 + Math.random() * 8500
        : this.mode === "trench" ? 13000 + Math.random() * 11000
        : 10000 + Math.random() * 13000;
      this._timers.push(setTimeout(tickFauna, next));
    };
    this._timers.push(setTimeout(tickFauna, 3200));

    // 4) Pelagic Ocean Whale / Blue Whale / Dolphin / Orca live-positioned voices
    const tickWhale = () => {
      if (this._ready() && this.mode === "whale") {
        if (Math.random() < 0.38) this._playBlueWhalePulse();
        else this._playWhaleSong();
      }
      this._timers.push(setTimeout(tickWhale, 8500 + Math.random() * 9500));
    };
    this._timers.push(setTimeout(tickWhale, 1800));

    const tickDolphin = () => {
      if (this._ready() && this.mode === "whale") this._playDolphinWhistle();
      this._timers.push(setTimeout(tickDolphin, 11000 + Math.random() * 16000));
    };
    this._timers.push(setTimeout(tickDolphin, 6500));

    const tickOrca = () => {
      if (this._ready() && this.mode === "whale") this._playOrcaCall();
      this._timers.push(setTimeout(tickOrca, 22000 + Math.random() * 24000));
    };
    this._timers.push(setTimeout(tickOrca, 14000));

    // 5) Suikinkutsu water-harp cadence
    const tickSuikin = () => {
      if (this._ready() && this.mode === "suikinkutsu") {
        this._playSuikinkutsuDrop(false);
        if (Math.random() < 0.34) {
          setTimeout(() => { if (this.mode === "suikinkutsu") this._playSuikinkutsuDrop(false); }, 280 + Math.random() * 480);
        }
        if (Math.random() < 0.14) {
          setTimeout(() => { if (this.mode === "suikinkutsu") this._playSuikinkutsuDrop(false); }, 820 + Math.random() * 320);
        }
      }
      this._timers.push(setTimeout(tickSuikin, 1100 + Math.random() * 2600));
    };
    this._timers.push(setTimeout(tickSuikin, 900));

    // 6) Ambient nocturnal glass-armonica pad progression
    const tickPad = () => {
      if (this._ready() && this.mode === "ambient") this._playAmbientChord();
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
