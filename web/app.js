// Client: subscribes to the simulation, replays it on a shared clock and drives the renderer + dock.
(() => {
  "use strict";

  const TAU = Math.PI * 2;
  const DELAY = 0.10;        // seconds behind the server; every Mac shows the same past instant
  const params = new URLSearchParams(location.search);
  const requested = params.get("screen");
  let SCREEN = ["spock", "scotty", "picard"].includes(requested) ? requested : "scotty";      // only the iPhone app ever changes it
  const HOLD_DOCK = params.get("dock") === "1";
  const HOLD_DRAWER = params.get("drawer") === "1";
  // Inside the iPhone app (?ios=1) the controls are native: this page is the picture, the sound and the messenger.
  // ?server= then names the aquarium to show, while the page itself always comes from the phone.
  const IOS = params.get("ios") === "1";
  const LOWMEM = params.get("lowmem") === "1";
  const MAX_DPR = LOWMEM ? 1.25 : 2;
  const SERVER = IOS && /^https?:\/\/[^/]+/.test(params.get("server") || "") ? params.get("server").replace(/\/+$/, "") : "";
  const bridge = IOS ? window.webkit?.messageHandlers?.iosBridge : null;
  const tell = message => { bridge?.postMessage(message); };
  if (IOS) {
    document.documentElement.classList.add("ios");
    document.querySelector("meta[name=viewport]").content = "width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover";
  }

  const $ = id => document.getElementById(id);
  const canvas = $("reef"), dock = $("dock"), syncDot = $("sync-dot");
  const btnOrder = $("btn-order"), btnFeed = $("btn-feed"), btnAudio = $("btn-audio");
  const btnPin = $("btn-pin"), btnQuit = $("btn-quit"), btnCast = $("btn-cast"), btnHunt = $("btn-hunt"), btnMermaid = $("btn-mermaid");
  const volume = $("volume"), caption = $("caption");

  const HOME = "genryu";
  const showStill = habitat => {
    const is3d = !!window.ReefRenderer.isWorld3D?.(habitat);
    document.body.classList.toggle("world-3d", is3d);
    if (is3d) return;
    const url = window.ReefRenderer.still(habitat, SCREEN);
    if ($("tank-bg").getAttribute("src") !== url) $("tank-bg").src = url;
  };
  showStill(HOME);
  $("screen-badge").textContent = `艦隊大水槽 · ${SCREEN}`;

  // 3-Mac spatial surround: ON by default across all Macs unless ?mute=1 is passed.
  const audioOn = params.get("mute") !== "1";
  const audio = new window.AquariumAudioEngine(audioOn, "keiryu");
  try {
    const saved = parseFloat(localStorage.getItem("aquarium.volume"));
    if (saved >= 0.1 && saved <= 1) audio.setVolume(saved);
  } catch { /* storage may be blocked */ }

  let renderer = null;
  try {
    renderer = new window.ReefRenderer(canvas);
  } catch (err) {
    console.error(err);
  }

  // ------------------------------------------------------------------ shared clock
  // The smallest (local - server) offset seen recently belongs to the least delayed frame.
  const clock = {
    samples: [], offset: null,
    sample(serverT) {
      const now = performance.now() / 1000, o = now - serverT;
      if (this.offset !== null && Math.abs(o - this.offset) > 1.5) this.reset();
      this.samples.push(o);
      if (this.samples.length > 240) this.samples.shift();
      if (this.offset === null) this.offset = o;
    },
    reset() { this.samples.length = 0; this.offset = null; },
    time(dt) {
      const now = performance.now() / 1000;
      if (this.offset === null) return now;
      const best = Math.min(...this.samples);
      const gap = best - this.offset;
      // Slew gently so a correction is never visible as a jump.
      this.offset += Math.abs(gap) > 0.25 ? gap : Math.max(-0.02 * dt, Math.min(0.02 * dt, gap));
      return now - this.offset - DELAY;
    },
  };

  // ------------------------------------------------------------------ state from the server
  let meta = null;
  const info = new Map();      // id -> creature metadata
  const snapshots = [];        // { t, c: Map(id -> row), f: Map(id -> [x, y, floats | 10 + food, vx]), rig, tank }
  const ripples = [];
  const moments = [];          // events of the fishing and of the raised tank, waiting for their instant on screen
  const motion = new Map();    // id -> values derived on this side (effort, pitch, frenzy)

  function applyMeta(next) {
    // When monitors trade places, move buffered history with them so nothing blinks.
    if (meta && meta.order.join() !== next.order.join()) {
      const old = Object.values(meta.screens);
      const shift = x => {
        const s = old.reduce((hit, q) => (x >= q.x && q.x >= hit.x ? q : hit), old.find(q => q.x === 0));
        return x - s.x + next.screens[s.name].x;
      };
      for (const snap of snapshots) {
        for (const row of snap.c.values()) row[1] = shift(row[1]);
        for (const p of snap.f.values()) p[0] = shift(p[0]);
        if (snap.rig) { snap.rig.x = shift(snap.rig.x); snap.rig.tx = shift(snap.rig.tx); }
      }
      for (const r of ripples) r.x = shift(r.x);
      for (const e of moments) e.wx = shift(e.wx);
    }
    if (meta && meta.habitat !== next.habitat) {
      motion.clear();
      ripples.length = moments.length = 0;
      hideCaption();
    }
    const first = meta === null;
    const leaving = [...info.values()].find(c => c.sp === "mermaid");      // sent away, she still fades for a moment
    meta = next;
    info.clear();
    if (leaving) info.set(leaving.id, leaving);
    for (const c of meta.creatures_meta) info.set(c.id, c);
    showCare(meta.raising);
    renderer?.setView(meta.screens[SCREEN], meta.screens, meta.flow);
    if (IOS) tell({
      type: "meta", habitat: meta.habitat, lighting: meta.lighting, screen: SCREEN,
      view: meta.screens[SCREEN],
      total: meta.total_catches ?? -1,         // -1: a server that does not know the game yet
    });
    renderer?.setLighting(meta.lighting, first);
    renderer?.setTank(SCREEN, meta.habitat).catch(err => console.error(err));   // applyMeta runs again on reconnect
    showStill(meta.habitat);
    const scr = meta.screens[SCREEN];
    const roleIdx = meta.order.indexOf(SCREEN);
    audio.setSpatial({
      role: ["left", "center", "right"][roleIdx] || "center",
      screenX: scr.x,
      screenW: scr.w,
      worldW: meta.world.w,
      isPortrait: scr.orient === "portrait",
    });
    audio.setMode(meta.sound);

    const mark = (attr, value) => document.querySelectorAll(`[data-${attr}]`).forEach(el => {
      const on = el.dataset[attr] === value;
      el.classList.toggle("active", on);
      el.setAttribute("aria-pressed", String(on));
    });
    mark("light", meta.lighting);
    mark("habitat", meta.habitat);
    mark("sound", meta.sound);
    btnFeed.textContent = meta.flow ? "虫流し" : meta.habitat === "amazon" ? "餌やり" : "撒き餌";
    btnCast.textContent = meta.lure === "aoriika" ? "イカ投入" : "フライ投入";
    btnCast.title = CAST_TITLES[meta.lure] || "この海では釣りをしません";
    btnCast.hidden = !meta.lure;     // hide cast button on non-angled habitats
    btnHunt.hidden = meta.habitat !== "cretaceous";
    showCast();
    btnMermaid.classList.toggle("active", !!meta.mermaid);
    btnMermaid.setAttribute("aria-pressed", String(!!meta.mermaid));
    btnMermaid.hidden = meta.mermaid === undefined;      // a server that does not know her yet
    btnOrder.title = `3台の左右の並び順を切り替えます（いま: ${meta.order.join(" → ")}）`;
    $("engine-badge").textContent = `${meta.engine} · ${meta.sim_hz}Hz`;
    $("engine-badge").title = `${Object.values(meta.species_names).join("・")}（${meta.species_count}種 ${meta.creature_count}匹）`;
  }

  const CAST_TITLES = {
    dry_fly: "ドライフライを流してライズを誘う (I)",
    streamer_fly: "ストリーマーを引いてイトウを誘う (I)",
    aoriika: "生きたイカを沈めてクエを誘う (I)",
  };
  // The angler has one rod: the button rests while a line is in the water and on the coral reef.
  function showCast() {
    const off = !meta?.lure || !!snapshots[snapshots.length - 1]?.rig;
    if (btnCast.disabled !== off) btnCast.disabled = off;
    const busy = !!snapshots[snapshots.length - 1]?.hunt;
    if (btnHunt.disabled !== busy) btnHunt.disabled = busy;
  }

  function applyFrame(frame) {
    const last = snapshots[snapshots.length - 1];
    if (last && (frame.t < last.t || frame.t - last.t > 2)) snapshots.length = 0;   // server restarted or we slept
    clock.sample(frame.t);
    snapshots.push({
      t: frame.t,
      c: new Map(frame.c.map(row => [row[0], row])),
      f: new Map(frame.f.map(([id, x, y, floats, vx]) => [id, [x, y, floats, vx]])),
      rig: frame.rig || null,
      tank: frame.raising?.tank || null,
      hunt: frame.hunt || null,
      game: frame.game || null,
    });
    if (snapshots.length > 45) snapshots.shift();
    if (frame.raising) showCare(frame.raising);
    showCast();
    if (IOS) report(frame.game || null);
  }

  // The gauges of the app need about 20 updates a second; a bite, a run or a snapped line is told at once.
  const told = { key: null, next: 0 };
  function report(game) {
    const now = performance.now(), key = game ? `${game.st}|${game.running}|${game.reeling}|${game.catches}` : "off";
    const still = !game || game.st === "IDLE";
    if (key === told.key && (still || now < told.next)) return;
    told.key = key;
    told.next = Math.max(told.next + 50, now + 16);
    tell({ type: "game", game });
  }

  let lastMessage = 0;
  function setOnline(on) {
    if (syncDot.classList.contains("online") === on) return;
    syncDot.classList.toggle("online", on);
    syncDot.setAttribute("aria-label", on ? "同期中" : "再接続中");
    if (IOS) tell({ type: "online", on });
  }

  let source = null;
  function connect() {
    source?.close();
    source = new EventSource(`${SERVER}/events`);
    const on = (name, fn) => source.addEventListener(name, e => {
      lastMessage = performance.now();
      setOnline(true);
      fn(JSON.parse(e.data));
    });
    on("meta", applyMeta);
    on("frame", applyFrame);
    on("ripple", r => ripples.push({ x: r.wx, y: r.wy, t: r.t, power: r.power || 1 }));
    for (const name of ["fishing", "tank"]) on(name, e => { if (renderer) moments.push(e); else sound(e); });
    source.onerror = () => {
      setOnline(false);
      if (source.readyState === EventSource.CLOSED) setTimeout(connect, 1500);
    };
    lastMessage = performance.now();
  }
  // A link that died silently (sleep, cable pulled) never raises an error by itself.
  setInterval(() => {
    if (performance.now() - lastMessage < 5000) return;
    setOnline(false);
    connect();
  }, 2500);

  async function send(payload) {
    try {
      await fetch(`${SERVER}/api/action`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    } catch (err) {
      console.warn("action not delivered", err);
    }
  }

  // ------------------------------------------------------------------ fishing
  function sound(ev) {
    if (!audio.enabled) return;
    const wx = typeof ev.wx === "number" ? ev.wx : undefined;
    if (ev.kind === "splash") audio.triggerRigSplash(wx);
    else if (ev.kind === "strike") audio.triggerKueStrike(wx);
    else if (ev.kind === "fly_cast") audio.triggerFlyCast(wx);
    else if (ev.kind === "fly_take") audio.triggerFlyTake(!!ev.big, wx);
    else if (ev.kind === "water_change") audio.triggerWaterChange();
    else if (ev.kind === "puff") audio.triggerPuff(wx);
    else if (ev.kind === "gulp") audio.triggerDrop(wx);
    else if (ev.kind === "bait_raid") audio.triggerBaitRaid(wx);
    else if (ev.kind === "struggle") audio.triggerFightStruggle(wx);
    else if (ev.kind === "mosasaurus_strike") audio.triggerMosasaurusStrike(wx);
    else if (ev.kind === "mosasaurus_prey" && ev.big) audio.triggerRigSplash(wx);
  }

  // Moments are held until the delayed picture reaches them, so sight and sound land together.
  function dueMoments(t) {
    const due = [];
    for (let i = 0; i < moments.length;) {
      const e = moments[i];
      if (e.t > t && e.t - t < 5) { i++; continue; }
      moments.splice(i, 1);
      if (Math.abs(t - e.t) > 1) continue;      // the window was asleep
      sound(e);
      if (e.kind === "mosasaurus_strike") announce("モササウルス急襲！", e.wx);
      else if (e.kind === "mosasaurus_prey" && e.big) announce("水面に獲物の気配…", e.wx);
      if (IOS && inView(e.wx)) tell({ type: "fishing", kind: e.kind, big: !!e.big });
      due.push({ kind: e.kind, big: !!e.big, x: e.wx, y: e.wy, t: e.t });
    }
    return due;
  }

  const RAGE = { SURGE: 0.8, STRIKE: 1, RETREAT: 0.25 };      // the mosasaur's ambush
  const FRENZY = { STRIKE: 0.8, FIGHTING: 1, LANDED: 0.75, BROKE_OFF: 0.35 };

  // Pose of whatever hangs free on the line; the caller moves it so that its nose sits on the knot.
  const LURES = {
    aoriika(rig, t, phase) {
      const wild = rig.st === "DROPPING" ? 0.45 : 1;
      return {
        size: 106, phase, effort: 1.3, frenzy: wild, bend: 0.35 * wild * Math.sin(phase + 0.9),
        yaw: 0.45 * Math.sin(t * 0.9) + 0.25 * wild * Math.sin(t * 5.1),
        pitch: 1.24 + 0.20 * wild * Math.sin(phase) + 0.08 * Math.sin(t * 1.3),   // hangs by the tip of its mantle
      };
    },
    dry_fly(rig, t) {     // rides the film, rocking with each wavelet
      const lifted = rig.st === "LANDED" || rig.st === "BROKE_OFF";
      return {
        size: 48, phase: 0, effort: 0, frenzy: 0, bend: 0,
        yaw: (rig.tx < rig.x ? Math.PI : 0) + 0.22 * Math.sin(t * 0.7),
        pitch: lifted ? 0.9 : 0.05 + 0.10 * Math.sin(t * 2.9 + 0.8) + 0.05 * Math.sin(t * 5.3),
      };
    },
    streamer_fly(rig, t, phase) {     // darts nose-up on the pull, then stalls and lets its feathers breathe
      const pull = Math.min(1, Math.max(0, (rig.ten - 0.22) / 0.34));
      const lifted = rig.st === "LANDED" || rig.st === "BROKE_OFF";
      return {
        size: 82, phase, effort: 1, frenzy: 0.12 + 0.30 * (1 - pull), bend: 0.12 * Math.sin(t * 1.9),
        yaw: (rig.tx < rig.x ? Math.PI : 0) + 0.16 * Math.sin(t * 1.1),
        pitch: lifted ? 1.0 : -0.20 + 0.42 * pull + 0.05 * Math.sin(t * 2.3),
      };
    },
  };

  // Adds the bait to the fish and ties the line to whatever is on the hook.
  function rigAt(scene, A, B, k, t) {
    const a = A.rig;
    if (!a) return null;
    const b = B.rig && B.rig.kid === a.kid ? B.rig : a;
    const rig = {
      st: a.st, lure: a.lure, age: a.age + Math.max(0, t - A.t), bait: !!a.bait, ten: mix(a.ten, b.ten, k),
      tx: mix(a.tx, b.tx, k), ty: a.ty, x: mix(a.x, b.x, k), y: mix(a.y, b.y, k), z: a.z, body: null,
      played: !!A.game,       // a player may send the fly anywhere in the water, not only onto the film
    };
    const taker = scene.fish.find(f => f.id === a.kid);
    if (rig.bait) {
      const lure = { id: -1, sp: rig.lure, x: rig.x, y: rig.y, z: rig.z, ...LURES[rig.lure](rig, t, angle(a.sp, b.sp, k)[0]) };
      const [mx, my] = window.ReefRenderer.mouth(lure);
      lure.x += rig.x - mx;
      lure.y += rig.y - my;
      scene.fish.push(lure);
    } else if (taker && a.on) {
      [rig.x, rig.y] = window.ReefRenderer.mouth(taker);
      rig.z = taker.z;
      taker.held = true;
      rig.body = { x: taker.x, y: taker.y, len: window.ReefRenderer.drawnLength(taker), yaw: taker.yaw };
    }
    rig.near = taker ? Math.hypot(taker.x - rig.x, taker.y - rig.y) : Infinity;
    rig.taker = info.get(a.kid)?.name || "";
    return rig;
  }

  let captionFor = "", captionTimer = 0;
  function hideCaption() { caption.classList.remove("on"); }
  // What each tackle says at each stage; null keeps the line that is already up.
  const STORY = {
    aoriika: {
      DROPPING: () => "生きイカ投入…",
      DANGLING: r => (r.near < 520 || r.age > 2.6 ? "クエ接近" : null),
      TAKEN: () => "ヒット！ 巨大クエ掛かる",
      BROKE_OFF: () => "根ズレ・ラインブレイク",
      LANDED: () => "釣り上げ！",
    },
    dry_fly: {
      DROPPING: () => "ドライフライ着水…",
      DANGLING: r => (r.age > 1.7 && r.near < 300 ? `${r.taker}浮上` : r.age > 0.4 ? "ライズ接近…" : null),
      TAKEN: () => "ライズ！",
      BROKE_OFF: () => "フックアウト",
      LANDED: () => "キャッチ＆リリース",
    },
    streamer_fly: {
      DROPPING: () => "ストリーマー投入…",
      DANGLING: r => (r.near < 620 || r.age > 1.6 ? `${r.taker}追尾…` : null),
      TAKEN: r => `ヒット！ ${r.taker === "イトウ" ? "幻のイトウ" : r.taker}`,
      BROKE_OFF: () => "フックアウト",
      LANDED: () => "ランディング・リリース",
    },
  };
  // The same rod in the hands of a player.
  const PLAYED = {
    CASTING: () => "キャスト！",
    BITE: () => "アタリ！",
    FIGHTING: g => `ヒット！ ${g.name}`,
    LANDED: g => `${g.name} ${g.cm.toFixed(1)}cm${g.record ? " 新記録！" : ""}`,
    BROKE_OFF: () => "ラインブレイク",
    ESCAPED: () => "バレた…",
    MISS: () => "アワセ遅れ…",
  };
  function narrate(rig, game) {
    let key = "";
    if (game) {
      key = PLAYED[game.st]?.(game) ?? (game.st === "IDLE" ? "" : captionFor);
      if (key !== captionFor && key) announce(key, rig?.tx ?? meta.screens[SCREEN].x);
      captionFor = key;
      return;
    }
    if (rig) {
      const stage = rig.st === "STRIKE" && !rig.bait ? "TAKEN" : rig.st;
      key = STORY[rig.lure]?.[stage]?.(rig) ?? captionFor;
    }
    if (key === captionFor) return;
    captionFor = key;
    if (!key) return;
    announce(key, rig.tx);
  }
  function inView(wx) {
    const v = meta.screens[SCREEN];
    return wx >= v.x && wx < v.x + v.w;
  }
  // Only the monitor where it happens tells the story; the neighbours stay calm.
  function announce(text, wx) {
    if (IOS || !inView(wx)) return;
    caption.textContent = text;
    caption.classList.add("on");
    clearTimeout(captionTimer);
    captionTimer = setTimeout(hideCaption, 3000);
  }

  // ------------------------------------------------------------------ interpolation
  const angle = (a, b, k) => {
    let d = (b - a) % TAU;
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    return [a + d * k, d];
  };
  const mix = (a, b, k) => a + (b - a) * k;
  // Cubic through both positions and velocities: no corner at a snapshot.
  const hermite = (p0, v0, p1, v1, h, k) => {
    const k2 = k * k, k3 = k2 * k;
    return p0 * (2 * k3 - 3 * k2 + 1) + v0 * h * (k3 - 2 * k2 + k) + p1 * (3 * k2 - 2 * k3) + v1 * h * (k3 - k2);
  };

  const LEVEL_SPECIES = new Set(["ammonite", "crystal_jelly", "comb_jelly", "starfish", "crab", "iseebi", "cleaner_shrimp"]);
  const FLAT_SPECIES = new Set(["hirame", "karei"]);
  const EEL_SPECIES = new Set(["utsubo", "anago", "unagi"]);

  function sceneAt(t, dt) {
    const scene = { time: t, dt, fish: [], foods: [], ripples: [], bursts: [], rig: null, tank: null, game: null };
    if (!meta || !snapshots.length) return scene;
    let i = snapshots.length - 1;
    while (i > 0 && snapshots[i].t > t) i--;
    const A = snapshots[i], B = snapshots[i + 1] || A;
    const h = B.t - A.t;
    const k = h > 0 ? Math.min(1, Math.max(0, (t - A.t) / h)) : 0;
    const wild = A.tank ? Math.min(1, A.tank.frenzy / 1.5) : 0;      // feeding frenzy of the piranhas
    const kid = A.rig?.kid, loose = A.rig && !A.rig.on && A.rig.lure !== "aoriika";
    const beaten = A.rig?.st === "LANDED" && A.rig.lure !== "aoriika";
    const frenzy = loose ? 0 : beaten ? 0.2 : FRENZY[A.rig?.st] || 0;
    const ahead = h > 0 ? 0 : Math.min(0.25, Math.max(0, t - A.t));   // starved: coast briefly

    for (const [id, a] of A.c) {
      const c = info.get(id);
      if (!c) continue;
      const b = B.c.get(id) || a;
      let x, y;
      if (Math.hypot(b[1] - a[1], b[2] - a[2]) > 300) {      // left the water or came back elsewhere: a cut, not a move
        x = a[1];
        y = a[2];
      } else if (h > 0) {
        x = hermite(a[1], a[4], b[1], b[4], h, k);
        y = hermite(a[2], a[5], b[2], b[5], h, k);
      } else {
        x = a[1] + a[4] * ahead;
        y = a[2] + a[5] * ahead;
      }
      const [phase, dPhase] = angle(a[6], b[6], k);
      const [yaw] = angle(a[8], b[8], k);
      const vx = mix(a[4], b[4], k), vy = mix(a[5], b[5], k);

      let m = motion.get(id);
      if (!m) motion.set(id, m = { effort: 1, pitch: 0, frenzy: 0, clear: 0 });
      if (h > 0) {
        // Beat frequency relative to the species' cruise tells how hard the fish is working.
        const hz = Math.max(0, dPhase) / TAU / h;
        const want = Math.min(1.8, hz / (renderer?.beatHz(c.sp) || 1));
        m.effort += (want - m.effort) * (1 - Math.exp(-dt / 0.16));
      }
      const facing = Math.abs(Math.cos(yaw));
      if (facing > 0.3) {
        const own = vx - meta.flow * 0.8;        // through the water, not over the ground
        const climb = Math.atan2(-vy, Math.max(meta.flow ? 40 : 24, Math.abs(own) / facing));
        // A hooked fish is stood on its tail by the line; a mosasaur surges up steeply; medusae/benthic stay level; flatfish stay flat.
        const limit = id === kid && A.game?.st === "LANDED" ? 0.16      // held up level, to be looked at
          : (id === kid && frenzy) || c.sp === "mosasaurus" ? 1.25
          : LEVEL_SPECIES.has(c.sp) ? 0.10
          : FLAT_SPECIES.has(c.sp) ? 0.20
          : c.sp === "polar_bear" ? 0.24
          : EEL_SPECIES.has(c.sp) ? 0.55 : 0.75;
        m.pitch += (Math.max(-limit, Math.min(limit, climb)) * 0.9 - m.pitch) * (1 - Math.exp(-dt / 0.14));
      }
      const puff = mix(a[9] || 0, b[9] || 0, k);
      const wantFrenzy = id === kid ? frenzy
        : c.sp === "piranha" ? wild
        : c.sp === "mosasaurus" ? RAGE[A.hunt?.st] || 0
        : c.sp === "sardine" ? puff : 0;
      m.frenzy += (wantFrenzy - m.frenzy) * (1 - Math.exp(-dt / 0.18));
      // Once a fish that wants the lure has come forward, no rock hides it any more.
      m.clear += ((id === kid && a[3] > 0.80 ? 0.4 : 0) - m.clear) * (1 - Math.exp(-dt / 0.25));
      scene.fish.push({
        id, sp: c.sp, size: c.sz, x, y, z: mix(a[3], b[3], k),
        phase, bend: mix(a[7], b[7], k), yaw, pitch: m.pitch, effort: m.effort, frenzy: m.frenzy,
        puff, clear: m.clear,
      });
    }
    for (const [id, p] of A.f) {
      const q = B.f.get(id) || p;
      scene.foods.push([id, mix(p[0], q[0], k), mix(p[1], q[1], k), p[2], p[3]]);
    }
    scene.tank = tankAt(A, B, k, t);
    scene.rig = rigAt(scene, A, B, k, t);
    scene.game = A.game;
    for (let j = ripples.length - 1; j >= 0; j--) {
      const age = t + DELAY - ripples[j].t;   // the splash answers the click immediately
      if (age > 1.8 || age < -2) ripples.splice(j, 1);
      else if (age >= 0) scene.ripples.push({ x: ripples[j].x, y: ripples[j].y, age, power: ripples[j].power });
    }
    return scene;
  }

  // The countdown of a water change tells when it began, also to a viewer who joins in the middle.
  let surgeFrom = -Infinity;
  function tankAt(A, B, k, t) {
    if (!A.tank) return null;
    const b = B.tank || A.tank, left = A.tank.water_change_fx;
    if (left > 0) {
      const from = A.t - (4 - left);
      if (Math.abs(from - surgeFrom) > 0.1) surgeFrom = from;
    }
    return { clarity: mix(A.tank.clarity, b.clarity, k), aeration: A.tank.aeration, surge: t >= surgeFrom ? t - surgeFrom : null };
  }

  // ------------------------------------------------------------------ frame loop
  const slow = { sum: 0, n: 0 };
  function adaptQuality(dt) {
    if (document.hidden || dt > 0.2) return;
    slow.sum += dt;
    if (++slow.n < 120) return;
    const mean = slow.sum / slow.n;
    slow.sum = slow.n = 0;
    if (mean > 1 / 42 && renderer.quality > (LOWMEM ? 0.50 : 0.55)) renderer.quality = Math.max(LOWMEM ? 0.50 : 0.55, renderer.quality * 0.85);
  }

  let lastTs = performance.now();
  function render(now) {
    const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
    adaptQuality((now - lastTs) / 1000);
    lastTs = now;
    for (const key in meta?.species_names) renderer.ensureSprite(key);
    if (meta?.lure) renderer.ensureSprite(meta.lure);
    if (snapshots[snapshots.length - 1]?.game) for (const key of ["aoriika", "streamer_fly"]) renderer.ensureSprite(key);   // the player's tackle where nobody else fishes
    renderer.resize(innerWidth, innerHeight, Math.min(devicePixelRatio || 1, MAX_DPR));
    const scene = sceneAt(clock.time(dt), dt);
    if (meta) audio.updateScene(scene, meta);
    if (IOS && meta) aimCamera(scene, dt);
    scene.bursts = dueMoments(scene.time);
    renderer.draw(scene);
    if (meta) narrate(scene.rig, scene.game);
    if (meta && renderer.tankTexture) {
      if (IOS && !document.body.classList.contains("ready")) tell({ type: "ready" });
      document.body.classList.add("ready");
    }
  }

  // ------------------------------------------------------------------ the phone's window
  // A phone has other proportions than the monitors. It shows an undistorted part of one of them, a little
  // smaller than would fit, so the picture has room to shift when the phone is tilted, and follows the lure.
  const camera = { x: null, y: null, zoom: 1, screen: "", view: null };
  const CLOSE_UP = { BITE: 0.86, FIGHTING: 0.78, LANDED: 0.48 };      // the camera moves in on the fish
  function aimCamera(scene, dt) {
    const s = meta.screens[SCREEN], aspect = innerWidth / Math.max(1, innerHeight), full = s.w / s.h;
    const r = scene.rig, tracked = r && scene.game && r.x >= s.x && r.x < s.x + s.w;
    const all = (aspect < full ? s.h : s.w / aspect) * 0.95, body = tracked && r.body;
    // Never so close that a big one does not fit.
    const close = tracked ? Math.min(1, Math.max(CLOSE_UP[scene.game.st] || 1, body ? body.len * 1.5 / (all * aspect) : 0)) : 1;
    camera.zoom += (close - camera.zoom) * (1 - Math.exp(-dt / 0.7));
    const h = all * camera.zoom, w = h * aspect;
    // Portrait: the open water left of the rock face. Landscape: from just above the surface downward.
    let x = s.x + s.w * (s.orient === "portrait" ? 0.43 : 0.5), y = s.y + s.h * 0.5;
    if (body && scene.game.st === "LANDED") {      // beside the card with its measurements
      x = body.x + (aspect < 1 ? 0 : 0.14 * w);
      y = body.y + (aspect < 1 ? 0.17 * h : 0);
    } else if (tracked) { x = mix(x, r.x, 0.8); y = mix(y, r.y, 0.8); }
    const within = (v, lo, span, all) => Math.min(lo + all - span / 2 - all * 0.018, Math.max(lo + span / 2 + all * 0.018, v));
    x = within(x, s.x, w, s.w);
    y = within(y, s.y, h, s.h);
    const id = `${SCREEN}@${s.x}`;
    if (camera.screen !== id) { camera.screen = id; camera.x = x; camera.y = y; }
    const k = 1 - Math.exp(-dt / 0.9);
    camera.x = within(camera.x + (x - camera.x) * k, s.x, w, s.w);
    camera.y = within(camera.y + (y - camera.y) * k, s.y, h, s.h);
    camera.view = { x: camera.x - w / 2, y: camera.y - h / 2, w, h };
    renderer.setWindow(camera.view);
  }
  function tick(now) {
    render(now);
    requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------------ raising: the care panel
  const drawer = $("drawer"), btnCare = $("btn-care");
  let care = null, shownAt = 0, wasRaising = false;

  function openDrawer(on) {
    const open = on && meta?.habitat === "amazon";
    drawer.classList.toggle("open", open);
    drawer.inert = !open;
    document.body.classList.toggle("drawer-open", open);
    btnCare.classList.toggle("active", open);
    btnCare.setAttribute("aria-expanded", String(open));
    if (open) { shownAt = 0; showCare(care); }
  }

  const METERS = {       // [low end, high end, comfortable from, to] of each scale
    temp_c: [20, 32, 25, 28], ph: [5.8, 8.0, 6.6, 7.0], no2: [0, 2, 0, 0.3],
    o2: [45, 100, 75, 100], clarity: [0, 100, 70, 100], filter_health: [0, 100, 40, 100],
  };
  const FORMAT = {
    temp_c: v => v.toFixed(1), ph: v => v.toFixed(2), no2: v => v.toFixed(2),
    o2: v => v.toFixed(0), clarity: v => v.toFixed(0), filter_health: v => v.toFixed(0),
  };
  const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };

  const cards = [];
  function buildCards(fish) {
    const list = $("fish-cards");
    list.replaceChildren();
    cards.length = 0;
    for (const f of fish) {
      const card = document.createElement("li");
      card.className = "fish-card";
      card.innerHTML = `<div class="fish-head"><img alt="" draggable="false" src="assets/fish/${f.species}.png"><b></b><span class="stage"></span></div>
        <div class="length"><span class="cm"></span><small></small><i class="bar grow"><i></i></i></div>
        <dl>${["満腹", "健康", "なつき"].map(k => `<div><dt>${k}</dt><dd></dd><i class="bar"><i></i></i></div>`).join("")}</dl>`;
      const [grow, ...bars] = card.querySelectorAll(".bar > i");
      cards.push({ card, stage: card.querySelector(".stage"), cm: card.querySelector(".cm"), max: card.querySelector("small"), grow, bars, values: card.querySelectorAll("dd") });
      put(card.querySelector("b"), f.name + (f.count > 1 ? ` ×${f.count}` : ""));
      list.append(card);
    }
  }

  function showCare(next) {
    if (!next) return;
    care = next;
    const raising = meta?.habitat === "amazon";
    if (raising !== wasRaising) {
      wasRaising = raising;
      btnCare.hidden = !raising;
      if (!raising || HOLD_DRAWER) openDrawer(raising);
    }
    if (!raising) return;
    resize(next.fish);
    const now = performance.now();
    if (!drawer.classList.contains("open") || now - shownAt < 200) return;    // text needs no 30 updates a second
    shownAt = now;
    const { tank, fish } = next;
    for (const [key, [lo, hi, from, to]] of Object.entries(METERS)) {
      const el = drawer.querySelector(`[data-meter="${key}"]`), v = tank[key];
      put(el.querySelector("output"), FORMAT[key](v));
      el.classList.toggle("off", v < from || v > to);
      el.style.setProperty("--at", `${Math.min(100, Math.max(0, (v - lo) / (hi - lo) * 100))}%`);
      el.style.setProperty("--from", `${(from - lo) / (hi - lo) * 100}%`);
      el.style.setProperty("--to", `${(to - lo) / (hi - lo) * 100}%`);
    }
    put($("heater-value"), `設定 ${tank.heater_c.toFixed(1)}`);
    put($("day-count"), `飼育 ${Math.floor(tank.day_count) + 1} 日目`);
    const calm = tank.warning || (tank.water_change_fx > 0 ? "換水中" : "水質良好");
    put($("tank-status"), calm);
    $("tank-status").classList.toggle("warn", !!tank.warning);
    drawer.querySelectorAll("[data-food]").forEach(b => {
      const on = b.dataset.food === tank.feed_mode;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    put($("btn-air"), tank.aeration ? "エア ON" : "エア OFF");
    $("btn-air").classList.toggle("active", tank.aeration);
    $("btn-air").setAttribute("aria-pressed", String(tank.aeration));
    if (cards.length !== fish.length) buildCards(fish);
    fish.forEach((f, i) => {
      const c = cards[i];
      put(c.stage, f.stage);
      put(c.cm, f.length_cm.toFixed(1));
      put(c.max, `cm / ${f.max_cm}`);
      c.grow.style.width = `${f.length_cm / f.max_cm * 100}%`;
      [f.hunger, f.health, f.bond].forEach((v, n) => {
        c.bars[n].style.width = `${v}%`;
        c.bars[n].classList.toggle("low", n < 2 && v < 25);
        put(c.values[n], v.toFixed(0));
      });
    });
  }

  // Growth reaches the picture at once: every animal follows the length in its record.
  function resize(fish) {
    for (const f of fish) for (let id = f.id; f.id && id < f.id + f.count; id++) {
      const c = info.get(id);
      if (!c) continue;
      c.build ??= c.sz / f.sz;
      c.sz += (f.sz * c.build - c.sz) * 0.08;
    }
  }

  btnCare.addEventListener("click", () => openDrawer(!drawer.classList.contains("open")));
  $("drawer-close").addEventListener("click", () => openDrawer(false));
  drawer.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.food) feed(innerWidth * (0.25 + 0.35 * Math.random()), innerHeight * 0.17, b.dataset.food);
    else if (b.dataset.heat) send({ type: "set_heater", temp: Math.round((care.tank.heater_c + Number(b.dataset.heat)) * 2) / 2 });
    else if (b.dataset.care) send({ type: b.dataset.care });
  });

  // ------------------------------------------------------------------ controls
  let hideTimer = 0;
  function reveal() {
    dock.classList.remove("hidden");
    document.body.classList.remove("idle");
    clearTimeout(hideTimer);
    if (HOLD_DOCK) return;
    hideTimer = setTimeout(() => {
      if (dock.matches(":hover") || drawer.matches(":hover")) return;
      dock.classList.add("hidden");
      document.body.classList.add("idle");
    }, 3800);
  }
  const toWorld = (sx, sy) => {
    const v = (IOS && camera.view) || meta.screens[SCREEN];
    return { wx: v.x + (sx / innerWidth) * v.w, wy: v.y + (sy / innerHeight) * v.h };
  };
  function feed(sx, sy, food) {
    if (!meta) return;
    const at = toWorld(sx, sy);
    if (meta.habitat === "amazon") send({ type: "feed_type", food: food || care?.tank.feed_mode || "pellet", x: at.wx, y: at.wy });
    else send({ action: "feed", ...at });
    if (audio.enabled) audio.triggerDrop(at.wx);
  }
  // A tap on any puffer or harisenbon frightens it; everywhere else it drops food.
  function touch(sx, sy) {
    if (snapshots.length) {
      const { wx, wy } = toWorld(sx, sy);
      const hit = sceneAt(clock.time(0), 0.001).fish.find(f =>
        (f.sp === "puffer" || f.sp === "harisenbon")
        && Math.hypot(f.x - wx, (f.y - wy) * 1.4) < f.size * 0.75
      );
      if (hit) return send({ type: "puff", x: hit.x, y: hit.y });
    }
    feed(sx, sy);
  }

  let ptrResetTimer = 0;
  addEventListener("mousemove", reveal, { passive: true });
  addEventListener("pointermove", e => {
    if (IOS || !renderer?.setPointerParallax) return;
    renderer.setPointerParallax((e.clientX / Math.max(1, innerWidth) - 0.5) * 2, (e.clientY / Math.max(1, innerHeight) - 0.5) * 2);
    clearTimeout(ptrResetTimer);
    ptrResetTimer = setTimeout(() => renderer?.setPointerParallax(0, 0), 4200);
  }, { passive: true });
  dock.addEventListener("mouseleave", reveal);
  drawer.addEventListener("mouseleave", reveal);
  dock.addEventListener("focusin", reveal);

  // The app decides what a tap means: a cast, the hookset, food or a fright for the pufferfish.
  function forwardTap(e) {
    if (!meta || !e.isPrimary) return;
    const { wx, wy } = toWorld(e.clientX, e.clientY), v = meta.screens[SCREEN];
    const puffer = !!snapshots.length && sceneAt(clock.time(0), 0.001).fish.find(f => (f.sp === "puffer" || f.sp === "harisenbon") && Math.hypot(f.x - wx, (f.y - wy) * 1.4) < Math.max(70, f.size * 0.75));
    tell({ type: "canvas_tap", nx: (wx - v.x) / v.w, ny: (wy - v.y) / v.h, wx: puffer ? puffer.x : wx, wy: puffer ? puffer.y : wy, puffer: !!puffer });
  }
  $("stage").addEventListener("pointerdown", e => { if (IOS) forwardTap(e); else touch(e.clientX, e.clientY); });
  document.querySelectorAll("[data-light]").forEach(btn => {
    btn.addEventListener("click", () => send({ action: "lighting", lighting: btn.dataset.light }));
  });
  document.querySelectorAll("[data-habitat]").forEach(btn => {
    btn.addEventListener("click", () => send({ action: "habitat", habitat: btn.dataset.habitat }));
  });
  document.querySelectorAll("[data-sound]").forEach(btn => {
    btn.addEventListener("click", () => send({ action: "sound", sound: btn.dataset.sound }));
  });
  btnCast.addEventListener("click", () => send({ action: "cast_fly" }));
  btnHunt.addEventListener("click", () => send({ type: "mosasaurus_hunt" }));
  btnMermaid.addEventListener("click", () => send({ action: "mermaid" }));
  btnOrder.addEventListener("click", () => send({ action: "cycle_order" }));
  btnFeed.addEventListener("click", () => feed(innerWidth * (0.3 + 0.4 * Math.random()), innerHeight * 0.16));

  function showAudio() {
    btnAudio.classList.toggle("active", audio.enabled);
    btnAudio.setAttribute("aria-pressed", String(audio.enabled));
    btnAudio.textContent = audio.enabled ? "音・入" : "音・切";
  }
  btnAudio.addEventListener("click", () => { audio.setEnabled(!audio.enabled); showAudio(); });

  const showVolume = () => volume.style.setProperty("--fill", `${(volume.value - 0.1) / 0.9 * 100}%`);
  volume.value = audio.volume;
  showVolume();
  volume.addEventListener("input", () => {
    audio.setVolume(Number(volume.value));
    showVolume();
    try { localStorage.setItem("aquarium.volume", volume.value); } catch { /* storage may be blocked */ }
  });
  // A browser that blocks autoplay lets the sound start with the first touch.
  for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { if (audio.enabled) audio.init(); });

  const host = window.webkit?.messageHandlers?.aquariumHost;
  btnPin.addEventListener("click", () => host?.postMessage({ action: "togglePin" }));
  window.__setPinned = on => {
    btnPin.classList.toggle("active", !!on);
    btnPin.setAttribute("aria-pressed", String(!!on));
    btnPin.textContent = on ? "固定中" : "固定";
  };
  btnQuit.addEventListener("click", () => {
    if (host) host.postMessage({ action: "quit" });
    else window.close();
  });

  addEventListener("keydown", e => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "m" || e.key === "M") btnAudio.click();
    else if (e.key === "f" || e.key === "F") btnFeed.click();
    else if (e.key === "n" || e.key === "N") btnMermaid.click();
    else if (e.key === "i" || e.key === "I") (btnHunt.hidden ? btnCast : btnHunt).click();
    else if ((e.key === "k" || e.key === "K") && !btnCare.hidden) btnCare.click();
    else if (e.key === "Escape") {
      if (drawer.classList.contains("open")) openDrawer(false);
      else btnQuit.click();
    }
  });

  // ------------------------------------------------------------------ start
  if (HOLD_DOCK) dock.classList.remove("hidden");
  showAudio();
  if (audio.enabled) audio.init();
  connect();
  if (renderer) requestAnimationFrame(tick);

  // What the iPhone app may ask of this page.
  if (IOS) window.LocalWatersIOS = {
    setGyroTilt(gx, gy) { renderer?.setGyroTilt(gx, gy); },
    setAudioEnabled(on) { audio.setEnabled(!!on); showAudio(); },
    setVolume(v) { if (Number.isFinite(v)) audio.setVolume(v); },
    playDragClick(tension) { audio.playDragClick(tension); },
    playBiteAlert() { audio.playBiteAlert(); },
    playCatchFanfare() { audio.playCatchFanfare(); },
    // Turning the phone changes the monitor it looks at.
    setScreen(name) {
      if (!["spock", "scotty", "picard"].includes(name) || name === SCREEN) return;
      SCREEN = name;
      if (meta) applyMeta(meta);
      else showStill(HOME);
    },
    // Back from the background: do not wait for the watchdog.
    resume() { connect(); if (audio.enabled) audio.init(); },
  };

  // Lets automated checks render a frame without a visible window.
  window.__aquarium = { renderer, render, sceneAt, now: () => clock.time(0), state: () => ({ meta, snapshots: snapshots.length, info }) };
})();
