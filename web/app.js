// Client: subscribes to the simulation, replays it on a shared clock and drives the renderer + dock.
(() => {
  "use strict";

  const TAU = Math.PI * 2;
  const DELAY = 0.10;        // seconds behind the server; every Mac shows the same past instant
  const params = new URLSearchParams(location.search);
  const requested = params.get("screen");
  const SCREEN = ["spock", "scotty", "picard"].includes(requested) ? requested : "scotty";
  const HOLD_DOCK = params.get("dock") === "1";

  const $ = id => document.getElementById(id);
  const canvas = $("reef"), dock = $("dock"), syncDot = $("sync-dot");
  const btnOrder = $("btn-order"), btnFeed = $("btn-feed"), btnAudio = $("btn-audio");
  const btnPin = $("btn-pin"), btnQuit = $("btn-quit"), btnCast = $("btn-cast");
  const volume = $("volume"), caption = $("caption");

  const HOME = "genryu";
  const showStill = habitat => {
    const url = `assets/${habitat === "reef" ? "tank" : habitat}_${SCREEN}.webp`;
    if ($("tank-bg").getAttribute("src") !== url) $("tank-bg").src = url;
  };
  showStill(HOME);
  $("screen-badge").textContent = `艦隊大水槽 · ${SCREEN}`;

  // Sound: ?mute=1 is off, ?audio=1 is on, otherwise only spock (the Mac with active speakers) plays.
  const audioOn = params.get("mute") !== "1" && (params.get("audio") === "1" || SCREEN === "spock");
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
  const snapshots = [];        // { t, c: Map(id -> row), f: Map(id -> [x, y, floats]) }
  const ripples = [];
  const fishing = [];          // moments of the fishing, waiting for their instant on screen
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
      for (const e of fishing) e.wx = shift(e.wx);
    }
    if (meta && meta.habitat !== next.habitat) {
      motion.clear();
      ripples.length = fishing.length = 0;
      hideCaption();
    }
    const first = meta === null;
    meta = next;
    info.clear();
    for (const c of meta.creatures_meta) info.set(c.id, c);
    renderer?.setView(meta.screens[SCREEN], meta.screens, meta.flow);
    renderer?.setLighting(meta.lighting, first);
    renderer?.setTank(SCREEN, meta.habitat).catch(err => console.error(err));   // applyMeta runs again on reconnect
    showStill(meta.habitat);
    audio.setMode(meta.sound);

    const mark = (attr, value) => document.querySelectorAll(`[data-${attr}]`).forEach(el => {
      const on = el.dataset[attr] === value;
      el.classList.toggle("active", on);
      el.setAttribute("aria-pressed", String(on));
    });
    mark("light", meta.lighting);
    mark("habitat", meta.habitat);
    mark("sound", meta.sound);
    btnFeed.textContent = meta.flow ? "虫流し" : meta.lure ? "撒き餌" : "餌やり";
    btnCast.textContent = meta.lure === "aoriika" ? "イカ投入" : "フライ投入";
    btnCast.title = CAST_TITLES[meta.lure] || "この海では釣りをしません";
    showCast();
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
  }

  function applyFrame(frame) {
    const last = snapshots[snapshots.length - 1];
    if (last && (frame.t < last.t || frame.t - last.t > 2)) snapshots.length = 0;   // server restarted or we slept
    clock.sample(frame.t);
    snapshots.push({
      t: frame.t,
      c: new Map(frame.c.map(row => [row[0], row])),
      f: new Map(frame.f.map(([id, x, y, floats]) => [id, [x, y, floats]])),
      rig: frame.rig || null,
    });
    if (snapshots.length > 45) snapshots.shift();
    showCast();
  }

  let lastMessage = 0;
  function setOnline(on) {
    if (syncDot.classList.contains("online") === on) return;
    syncDot.classList.toggle("online", on);
    syncDot.setAttribute("aria-label", on ? "同期中" : "再接続中");
  }

  let source = null;
  function connect() {
    source?.close();
    source = new EventSource("/events");
    const on = (name, fn) => source.addEventListener(name, e => {
      lastMessage = performance.now();
      setOnline(true);
      fn(JSON.parse(e.data));
    });
    on("meta", applyMeta);
    on("frame", applyFrame);
    on("ripple", r => ripples.push({ x: r.wx, y: r.wy, t: r.t }));
    on("fishing", e => { if (renderer) fishing.push(e); else sound(e); });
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
      await fetch("/api/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    } catch (err) {
      console.warn("action not delivered", err);
    }
  }

  // ------------------------------------------------------------------ fishing
  function sound(ev) {
    if (!audio.enabled) return;
    if (ev.kind === "splash") audio.triggerRigSplash();
    else if (ev.kind === "strike") audio.triggerKueStrike();
    else if (ev.kind === "fly_cast") audio.triggerFlyCast();
    else if (ev.kind === "fly_take") audio.triggerFlyTake(!!ev.big);
  }

  // Moments are held until the delayed picture reaches them, so sight and sound land together.
  function dueMoments(t) {
    const due = [];
    for (let i = 0; i < fishing.length;) {
      const e = fishing[i];
      if (e.t > t && e.t - t < 5) { i++; continue; }
      fishing.splice(i, 1);
      if (Math.abs(t - e.t) > 1) continue;      // the window was asleep
      sound(e);
      due.push({ kind: e.kind, big: !!e.big, x: e.wx, y: e.wy, t: e.t });
    }
    return due;
  }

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
  function narrate(rig) {
    let key = "";
    if (rig) {
      const stage = rig.st === "STRIKE" && !rig.bait ? "TAKEN" : rig.st;
      key = STORY[rig.lure]?.[stage]?.(rig) ?? captionFor;
    }
    if (key === captionFor) return;
    captionFor = key;
    if (!key) return;
    // Only the monitor where it happens tells the story; the neighbours stay calm.
    const v = meta.screens[SCREEN];
    if (rig.tx < v.x || rig.tx >= v.x + v.w) return;
    caption.textContent = key;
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

  function sceneAt(t, dt) {
    const scene = { time: t, dt, fish: [], foods: [], ripples: [], bursts: [], rig: null };
    if (!meta || !snapshots.length) return scene;
    let i = snapshots.length - 1;
    while (i > 0 && snapshots[i].t > t) i--;
    const A = snapshots[i], B = snapshots[i + 1] || A;
    const h = B.t - A.t;
    const k = h > 0 ? Math.min(1, Math.max(0, (t - A.t) / h)) : 0;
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
      if (!m) motion.set(id, m = { effort: 1, pitch: 0, frenzy: 0 });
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
        const limit = id === kid && frenzy ? 1.25 : 0.75;    // a hooked fish is stood on its tail by the line
        m.pitch += (Math.max(-limit, Math.min(limit, climb)) * 0.9 - m.pitch) * (1 - Math.exp(-dt / 0.14));
      }
      m.frenzy += ((id === kid ? frenzy : 0) - m.frenzy) * (1 - Math.exp(-dt / 0.18));
      scene.fish.push({
        id, sp: c.sp, size: c.sz, x, y, z: mix(a[3], b[3], k),
        phase, bend: mix(a[7], b[7], k), yaw, pitch: m.pitch, effort: m.effort, frenzy: m.frenzy,
      });
    }
    for (const [id, p] of A.f) {
      const q = B.f.get(id) || p;
      scene.foods.push([id, mix(p[0], q[0], k), mix(p[1], q[1], k), p[2]]);
    }
    scene.rig = rigAt(scene, A, B, k, t);
    for (let j = ripples.length - 1; j >= 0; j--) {
      const age = t + DELAY - ripples[j].t;   // the splash answers the click immediately
      if (age > 1.8 || age < -2) ripples.splice(j, 1);
      else if (age >= 0) scene.ripples.push({ x: ripples[j].x, y: ripples[j].y, age });
    }
    return scene;
  }

  // ------------------------------------------------------------------ frame loop
  const slow = { sum: 0, n: 0 };
  function adaptQuality(dt) {
    if (document.hidden || dt > 0.2) return;
    slow.sum += dt;
    if (++slow.n < 120) return;
    const mean = slow.sum / slow.n;
    slow.sum = slow.n = 0;
    if (mean > 1 / 42 && renderer.quality > 0.55) renderer.quality = Math.max(0.55, renderer.quality * 0.85);
  }

  let lastTs = performance.now();
  function render(now) {
    const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
    adaptQuality((now - lastTs) / 1000);
    lastTs = now;
    for (const key in meta?.species_names) renderer.ensureSprite(key);
    if (meta?.lure) renderer.ensureSprite(meta.lure);
    renderer.resize(innerWidth, innerHeight, Math.min(devicePixelRatio || 1, 2));
    const scene = sceneAt(clock.time(dt), dt);
    scene.bursts = dueMoments(scene.time);
    renderer.draw(scene);
    if (meta) narrate(scene.rig);
    if (meta && renderer.tankTexture) document.body.classList.add("ready");
  }
  function tick(now) {
    render(now);
    requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------------ controls
  let hideTimer = 0;
  function reveal() {
    dock.classList.remove("hidden");
    document.body.classList.remove("idle");
    clearTimeout(hideTimer);
    if (HOLD_DOCK) return;
    hideTimer = setTimeout(() => {
      if (dock.matches(":hover")) return;
      dock.classList.add("hidden");
      document.body.classList.add("idle");
    }, 3800);
  }
  const toWorld = (sx, sy) => {
    const v = meta.screens[SCREEN];
    return { wx: v.x + (sx / innerWidth) * v.w, wy: v.y + (sy / innerHeight) * v.h };
  };
  function feed(sx, sy) {
    if (!meta) return;
    send({ action: "feed", ...toWorld(sx, sy) });
    if (audio.enabled) audio.triggerDrop();
  }

  addEventListener("mousemove", reveal, { passive: true });
  dock.addEventListener("mouseleave", reveal);
  dock.addEventListener("focusin", reveal);

  $("stage").addEventListener("pointerdown", e => feed(e.clientX, e.clientY));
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
    else if (e.key === "i" || e.key === "I") btnCast.click();
    else if (e.key === "Escape") btnQuit.click();
  });

  // ------------------------------------------------------------------ start
  if (HOLD_DOCK) dock.classList.remove("hidden");
  showAudio();
  if (audio.enabled) audio.init();
  connect();
  if (renderer) requestAnimationFrame(tick);

  // Lets automated checks render a frame without a visible window.
  window.__aquarium = { renderer, render, sceneAt, now: () => clock.time(0), state: () => ({ meta, snapshots: snapshots.length, info }) };
})();
