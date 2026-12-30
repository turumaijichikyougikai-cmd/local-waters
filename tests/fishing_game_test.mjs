// End-to-end test of the fishing game against real servers on temporary ports.
//   node tests/fishing_game_test.mjs [path/to/aquarium_server]
// Every scenario has a server and a state file of its own, and all of them run at the same time.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binary = resolve(process.argv[2] || join(root, "aquarium_server"));
const dir = mkdtempSync(join(tmpdir(), "local-waters-test-"));
const live = new Set();
const wait = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((ok, no) => {
  const s = createServer();
  s.on("error", no);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
});

class Aquarium {
  static async start(state, seed = 5) {
    const a = new Aquarium();
    a.port = await freePort();
    a.base = `http://127.0.0.1:${a.port}`;
    a.child = spawn(binary, [], { env: { ...process.env, AQUARIUM_PORT: a.port, AQUARIUM_WEB_DIR: join(root, "web"), AQUARIUM_STATE_PATH: state, AQUARIUM_SEED: String(seed) }, stdio: "ignore" });
    live.add(a.child);
    a.exited = new Promise(r => a.child.once("exit", code => { live.delete(a.child); r(code); }));
    for (let i = 0; i < 100; i++) { try { await a.meta(); return a; } catch { await wait(50); } }
    throw new Error("server did not start");
  }
  async meta() { return (await fetch(`${this.base}/api/meta`)).json(); }
  async act(body) {
    const res = await fetch(`${this.base}/api/action`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  }
  async ok(body) { const r = await this.act(body); assert.equal(r.status, 200, `${JSON.stringify(body)} -> ${JSON.stringify(r)}`); return r; }
  // Follows the frames; `see` returns something truthy to finish.
  async watch(see, seconds, what) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), seconds * 1000);
    try {
      const res = await fetch(`${this.base}/events`, { signal: stop.signal });
      let text = "";
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        text += chunk;
        for (let end; (end = text.indexOf("\n\n")) >= 0; text = text.slice(end + 2)) {
          const m = /^event: (\w+)\ndata: (.*)$/s.exec(text.slice(0, end));
          if (!m) continue;
          const hit = await see(m[1], JSON.parse(m[2]));
          if (hit) return hit;
        }
      }
    } catch (err) {
      if (stop.signal.aborted && err.name === "AbortError") throw new Error(`timed out waiting for ${what}`);
      throw err;
    } finally { clearTimeout(timer); stop.abort(); }
    throw new Error(`stream ended before ${what}`);
  }
  until(st, seconds = 10) { return this.watch((e, d) => e === "frame" && d.game?.st === st && d, seconds, st); }
  stop() { this.child.kill("SIGTERM"); return this.exited; }
}

// Plays like a person: reels while the fish rests, gives line while it runs.
async function fight(a) {
  let reeling = false, sawRun = false, sawRest = false, last = 0;
  const end = await a.watch(async (e, d) => {
    const g = e === "frame" && d.game;
    if (!g) return;
    if (g.st !== "FIGHTING") return g.st === "BITE" ? null : d;
    assert.ok(g.tension >= 0 && g.tension <= 1 && g.progress >= 0.05 && g.progress <= 1);
    assert.equal(d.rig.st, "FIGHTING");
    if (g.running) sawRun = true; else sawRest = true;
    last = g.progress;
    const want = g.running ? g.tension < 0.5 : g.tension < 0.88;
    if (want !== reeling) { reeling = want; await a.act({ action: "game_reel", reeling }); }
  }, 50, "the end of the fight");
  return { end, sawRun, sawRest, last };
}
async function hook(a, nx = 0.45, ny = 0.45) {
  const t0 = Date.now();
  const cast = await a.ok({ action: "game_cast", nx, ny });
  assert.equal(cast.game.st, "CASTING");
  const bite = await a.until("BITE", 13);
  return { bite, seconds: (Date.now() - t0) / 1000 };
}

const scenarios = {
  async "catch, trophy, persistence"(state) {
    // A state file of version 2.0.0, without fishing records.
    const first = await Aquarium.start(state, 5);
    await first.stop();
    assert.ok(!("fishing_records" in JSON.parse(readFileSync(state))), "an untouched tank is saved as before");
    let a = await Aquarium.start(state, 6);
    await a.ok({ action: "habitat", habitat: "iso" });
    const mode = await a.ok({ action: "game_mode", enabled: true, screen: "picard" });
    assert.deepEqual([mode.game.on, mode.game.st, mode.total_catches], [1, "IDLE", 0]);
    let caught = null, tries = 0;
    while (!caught && tries++ < 4) {
      const { bite, seconds } = await hook(a);
      assert.ok(seconds > 2 && seconds < 7, `bite after ${seconds.toFixed(1)} s`);
      assert.equal(bite.rig.st, "STRIKE");
      assert.ok(bite.game.bite > 1.2 && bite.game.bite <= 1.5);
      const s = await a.ok({ action: "game_hookset" });
      assert.deepEqual([s.game.st, s.game.progress, s.game.tension, s.game.stamina], ["FIGHTING", 0.22, 0.35, 1]);
      assert.equal((await a.ok({ action: "game_drag", drag: 0.7 })).game.drag, 0.7);
      const f = await fight(a);
      if (f.end.game.st === "LANDED") caught = f;
    }
    assert.ok(caught, "a careful player lands a fish");
    const g = caught.end.game;
    assert.ok(caught.sawRest && g.cm > 5 && g.kg > 0 && ["C", "B", "A", "S", "SSS"].includes(g.rank) && g.record === 1 && g.catches === 1);
    const saved = JSON.parse(readFileSync(state));
    assert.equal(saved.fishing_records.total_catches, 1, "saved at once");
    assert.ok(saved.tank && saved.fish.length === 10);
    const back = await a.ok({ action: "game_cancel" });
    assert.equal(back.game.st, "IDLE");
    assert.equal(back.records[g.sp].count, 1);
    await a.stop();
    a = await Aquarium.start(state, 7);
    const meta = await a.meta();
    assert.equal(meta.total_catches, 1);
    assert.deepEqual([meta.records[g.sp].best_cm, meta.records[g.sp].best_kg, meta.records[g.sp].best_rank], [g.cm, g.kg, g.rank]);
    assert.deepEqual([meta.recent_catches[0].species, meta.recent_catches[0].is_record], [g.sp, true]);
    assert.ok(!("game" in meta), "game mode does not survive a restart");
    await a.stop();
    return `${g.name} ${g.cm} cm ${g.kg} kg rank ${g.rank}`;
  },

  async "line breaks when always reeling"(state) {
    const a = await Aquarium.start(state, 21);
    await a.ok({ action: "habitat", habitat: "iso" });
    await a.ok({ action: "game_mode", enabled: true, screen: "scotty" });
    for (let i = 0; i < 6; i++) {
      await hook(a, 0.5, 0.5);
      await a.ok({ action: "game_hookset" });
      await a.ok({ action: "game_drag", drag: 0.95 });
      await a.ok({ action: "game_reel", reeling: true });
      const end = await a.watch((e, d) => e === "frame" && !["FIGHTING", "BITE"].includes(d.game?.st) && d.game, 40, "a result");
      if (end.st !== "BROKE_OFF") { await a.ok({ action: "game_cancel" }); continue; }
      const again = await a.act({ action: "game_cast" });       // straight into the next cast
      assert.equal(again.status, 200);
      await a.stop();
      return `${end.name} on try ${i + 1}`;
    }
    throw new Error("the line never broke");
  },

  async "miss, escape and invalid requests"(state) {
    const a = await Aquarium.start(state, 31);
    const refuse = async (body, status) => { const r = await a.act(body); assert.equal(r.status, status, `${JSON.stringify(body)} -> ${JSON.stringify(r)}`); assert.equal(r.ok, false); };
    for (const act of ["game_cast", "game_hookset", "game_cancel"]) await refuse({ action: act }, 409);
    await refuse({ action: "game_mode" }, 400);
    await refuse({ action: "game_mode", enabled: "yes" }, 400);
    await refuse({ action: "game_mode", enabled: true, screen: "enterprise" }, 400);
    await refuse({ action: "game_dance" }, 400);
    await a.ok({ action: "game_mode", enabled: true });
    await refuse({ action: "game_cast", nx: "left" }, 400);
    await refuse({ action: "game_reel" }, 400);
    await refuse({ action: "game_reel", reeling: true }, 409);
    await a.ok({ action: "game_reel", reeling: false });
    await refuse({ action: "game_drag" }, 400);
    assert.equal((await a.ok({ action: "game_drag", drag: 7 })).game.drag, 0.95);
    assert.equal((await a.ok({ action: "game_drag", drag: 0 })).game.drag, 0.25);
    await refuse({ action: "cast_fly" }, 409);
    for (const habitat of ["amazon", "ocean"]) { await a.ok({ action: "habitat", habitat }); await refuse({ action: "game_cast" }, 409); }
    await a.ok({ action: "habitat", habitat: "genryu" });
    await a.ok({ action: "game_cast", nx: -3, ny: 9 });           // clamped, not refused
    await refuse({ action: "game_cast" }, 409);
    await refuse({ action: "game_hookset" }, 409);
    await a.ok({ action: "game_cancel" });
    await hook(a);
    const t0 = Date.now();
    await a.until("MISS", 3);
    assert.ok(Date.now() - t0 > 1000 && Date.now() - t0 < 2000, "the window closes after 1.5 s");
    await a.until("IDLE", 4);
    await hook(a);
    await a.ok({ action: "game_hookset" });
    await a.watch((e, d) => e === "frame" && ["ESCAPED", "HOOK_OUT"].includes(d.game?.st) && d, 20, "ESCAPED or HOOK_OUT"); // nobody reels: the hook falls out
    await a.stop();
  },

  async "a bite in every habitat"() {
    const seen = await Promise.all(["genryu", "kushiro", "reef", "cretaceous", "iso"].map(async (habitat, i) => {
      const a = await Aquarium.start(join(dir, `habitat-${habitat}.json`), 41 + i);
      const screen = i % 2 ? "scotty" : "picard";
      await a.ok({ action: "game_mode", enabled: true, screen });
      await a.ok({ action: "habitat", habitat });
      const cast = { nx: 0.3 + 0.1 * i, ny: 0.55 };
      await a.ok({ action: "game_cast", ...cast });
      const d = await a.until("WAITING", 3), s = (await a.meta()).screens[screen];
      assert.ok(Math.abs(d.rig.x - s.x - cast.nx * s.w) < 25 && Math.abs(d.rig.y - s.y - cast.ny * s.h) < 25, `${habitat}: the lure is where it was sent`);
      await a.until("BITE", 13);
      const { game } = await a.ok({ action: "game_hookset" });
      assert.ok(!["sea_turtle", "manta", "mosasaurus"].includes(game.sp));
      await a.ok({ action: "game_mode", enabled: false });
      await a.stop();
      return game.name;
    }));
    return seen.join(", ");
  },

  async "passive mode is untouched"(state) {
    const a = await Aquarium.start(state, 51);
    let frames = 0, cast = false;
    await a.watch((e, d) => {
      if (e === "meta") assert.ok(!("game" in d));
      if (e !== "frame") return;
      assert.ok(!("game" in d));
      frames++;
      if (d.rig) { cast = true; assert.equal(d.rig.lure, "dry_fly"); }
      return cast && frames > 330;
    }, 20, "the unseen angler's own cast");
    await a.ok({ action: "habitat", habitat: "iso" });
    const r = await a.ok({ action: "drop_squid" });
    assert.equal(r.rig, "DROPPING");
    assert.ok(!("game" in r) && !("records" in r));
    // A player comes and goes: the angler takes the rod back.
    await a.ok({ action: "game_mode", enabled: true });
    assert.equal((await a.act({ action: "drop_squid" })).status, 409);
    await a.ok({ action: "game_mode", enabled: false });
    await a.ok({ action: "drop_squid" });
    await a.stop();
    assert.ok(!("fishing_records" in JSON.parse(readFileSync(state))));
    return `${frames} frames`;
  },

  async "damaged records do no harm"(state) {
    writeFileSync(state, JSON.stringify({ version: 1, tank: { temp_c: 27 }, fish: [], fishing_records: {
      records: { kue: { count: 2, best_cm: 101.5, best_kg: 18, best_rank: "S" }, unicorn: { count: 1 }, gure: 5, itou: { count: -4 } },
      total_catches: "many", recent_catches: [{ species: "kue", cm: 101.5, kg: 18, rank: "S", is_record: true, at: 1.8e9 }, 7, { species: "unicorn" }] } }));
    const a = await Aquarium.start(state, 61), m = await a.meta();
    await a.stop();
    assert.deepEqual(Object.keys(m.records), ["kue"]);
    assert.deepEqual([m.total_catches, m.recent_catches.length, m.recent_catches[0].name], [2, 1, "クエ"]);
    assert.ok(!existsSync(`${state}.corrupt`));
  },
};

let failed = 0;
try {
  await Promise.all(Object.entries(scenarios).map(async ([name, run], i) => {
    const t0 = Date.now();
    try {
      const note = await run(join(dir, `state-${i}.json`));
      console.log(`PASS  ${name}${note ? `: ${note}` : ""} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    } catch (err) {
      failed++;
      console.log(`FAIL  ${name}: ${err.message}`);
    }
  }));
} finally {
  for (const child of live) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
