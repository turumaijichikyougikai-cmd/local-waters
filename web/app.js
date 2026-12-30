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
  const btnShow = $("btn-show"), btnGuide = $("btn-guide"), tidePill = $("tide-pill");
  const volume = $("volume"), caption = $("caption");

  const HOME = "genryu";
  const showStill = habitat => {
    const is3d = !!window.ReefRenderer.isWorld3D?.(habitat);
    document.body.classList.toggle("world-3d", is3d);
    if (is3d) return;
    const url = window.ReefRenderer.still(habitat, SCREEN);
    if (url && $("tank-bg").getAttribute("src") !== url) $("tank-bg").src = url;
  };
  showStill(HOME);
  $("screen-badge").title = `この画面: ${SCREEN}`;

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

  // ------------------------------------------------------------------ what the guide tells
  // Every world: name, what makes the place what it is, whether tides run there (sea) and whether people built it (tank).
  const WORLDS = {
    genryu: { title: "源流", note: "ブナの森が雨をため、夏でも15°C前後の水を渓に落とします。白泡の下や大岩の陰が、流れてくる虫を待つイワナとヤマメの定位置です。" },
    kushiro: { title: "釧路", note: "日本最大の湿原をゆっくり蛇行する川です。泥炭の色を帯びた湧水にバイカモが揺れ、国内最大の淡水魚イトウが小魚を追います。" },
    mangrove: { title: "紅樹林", sea: true, note: "西表島の河口です。潮が満ちるとマングローブの支柱根が水に沈み、稚魚のゆりかごと、それを狙う大型魚の狩り場を兼ねます。" },
    amazon: { title: "熱帯", note: "水温、pH、濾過を世話しながら育てる水草水槽です。餌と水質しだいで、アロワナもピラルクも一匹ずつ大きくなります。" },
    iso: { title: "荒磯", sea: true, note: "黒潮に洗われる岩礁です。波が砕ける浅場にはメジナやイシダイ、オーバーハングの奥には大きなクエが潜みます。" },
    okiai: { title: "沖磯", sea: true, note: "外洋に突き出た離れ岩です。切り立つ岩に潮が当たると白いサラシが広がり、その下へブリやカンパチが回遊してきます。" },
    kelp: { title: "昆布森", sea: true, note: "一日に30cm以上伸びるジャイアントケルプの林です。ガス袋で葉を水面へ持ち上げ、根元から樹冠までを生きものが使い分けます。" },
    reef: { title: "珊瑚", sea: true, note: "造礁サンゴが積み上げた浅い海です。サンゴは体内の藻類の光合成に頼るため、澄んで明るい水でだけ育ちます。" },
    ocean: { title: "巨鯨", sea: true, note: "陸から遠い外洋の表層です。地球最大の動物シロナガスクジラが、小さなオキアミを一口で数トンの海水ごと飲み込みます。" },
    night: { title: "夜の海", sea: true, note: "日が沈むと、深みの生きものが餌を求めて浮いてきます。ホタルイカとクラゲの青い光は、敵の目をくらます合図にもなります。" },
    arctic: { title: "北極海", sea: true, note: "流氷の裏に藻が育ち、それを食べる小さな甲殻類、魚、クジラへ命がつながります。白いベルーガは氷の割れ目を音で探します。" },
    antarctic: { title: "南氷洋", sea: true, note: "水温は氷点下1.8°Cにもなります。皇帝ペンギンは羽毛にためた細かな泡を放ち、体を包む水の抵抗を減らして一気に浮上します。" },
    trench: { title: "熱水", note: "深海1500mの海底から300°Cを超える熱水が噴き出します。光は届かず、硫化水素を使う細菌が食物連鎖の土台です。" },
    cretaceous: { title: "白亜紀", sea: true, note: "約7000万年前の暖かな海です。モササウルスとクビナガリュウが泳ぎ、アンモナイトが殻の浮力を調節して漂っていました。" },
    churaumi: { title: "美ら海", tank: true, note: "沖縄美ら海水族館の大水槽「黒潮の海」です。水量7500㎥を、高さ8.2m、幅22.5m、厚さ60cmのアクリルパネル越しに望みます。" },
    hakkeijima: { title: "八景島", tank: true, note: "横浜・八景島シーパラダイスの大水槽です。数万尾のイワシが一つの体のように向きを変え、近づくエイやサメをかわします。" },
    kasai: { title: "葛西", tank: true, note: "谷口吉生が設計した葛西臨海水族園です。ガラスドームの下、2200トンのドーナツ形水槽をクロマグロが止まらずに泳ぎ続けます。" },
    kaiyukan: { title: "海遊館", tank: true, note: "大阪港の海遊館は、深さ9m、水量5400トンの太平洋水槽を建物の中心に置きます。来館者は最上階から、らせん状に海を潜ります。" },
    georgia: { title: "ジョージア", tank: true, note: "アトランタのジョージア水族館です。約2万4000トンの外洋水槽にジンベエザメとマンタが泳ぎ、水中トンネルと大窓から見上げます。" },
    atlantis: { title: "アトランティス", tank: true, note: "ドバイのホテル、アトランティス・ザ・パームの巨大ラグーンです。約1万1000トンの水の中に、海へ沈んだ都の遺跡が再現されています。" },
  };

  // Every animal: full length in cm of a young one and of a big one, and a word from the angler or the keeper.
  const BOOK = {
    manta: [150, 450, "体の横幅の値です。掃除魚の待つ岩に決まって立ち寄ります。"],
    sea_turtle: [35, 110, "甲羅の長さです。眠る時は岩の下に体を差し込みます。"],
    blue_tang: [5, 30, "驚くとサンゴの枝の間で横になって隠れます。"],
    clownfish: [3, 11, "群れで一番大きい個体が雌です。"],
    moorish_idol: [8, 23, "細い口で岩の隙間のカイメンをつまみます。"],
    emperor_angel: [6, 40, "幼魚は渦巻き模様で、成長すると横縞に変わります。"],
    silver_jack: [15, 85, "日中は渦を巻く群れ、日暮れから狩りに出ます。"],
    kue: [25, 130, "掛かったら最初の10秒で岩穴から引き離します。"],
    ishidai: [8, 80, "硬い歯でウニも貝も砕きます。餌をのみ込むまで待って合わせます。"],
    ishigakidai: [8, 85, "若いうちは石垣模様、老成した雄は口のまわりが白くなります。"],
    gure: [10, 60, "コマセと付け餌の流れをそろえると食います。"],
    hiramasa: [40, 180, "青物で最も強く走ります。根に向かう前に止めます。"],
    kasago: [8, 32, "岩の隙間へ真下に落とすのが近道です。"],
    aoriika: [10, 50, "胴の長さです。沈む餌を抱くので、糸のふけを見ます。"],
    iwana: [10, 60, "人影に敏感です。下流から低い姿勢で近づきます。"],
    yamame: [8, 35, "餌を見切るのが早い魚です。流れに自然に乗せます。"],
    rainbow_trout: [15, 80, "掛かると跳びます。竿を寝かせてこらえます。"],
    amemasu: [15, 80, "海へ下るイワナです。流れの緩い深みに群れます。"],
    itou: [30, 150, "国内最大の淡水魚です。釣ったら水中で針を外して放します。"],
    kajika: [4, 17, "雄が石の裏の卵を守ります。水のきれいさの目安です。"],
    arowana: [15, 90, "水面から跳ぶので、水槽には重いふたが要ります。"],
    pirarucu: [30, 300, "空気を吸いに10分から20分おきに浮いてきます。"],
    piranha: [6, 33, "臆病な魚です。空腹と狭さが群れを荒くします。"],
    barramundi: [20, 150, "暗い所で目が赤く光ります。支柱根の際に付きます。"],
    puffer: [4, 17, "歯が伸び続けるので、殻つきの貝を与えます。"],
    blue_whale: [700, 3000, "地球の歴史で最も大きい動物です。"],
    orca: [240, 900, "家族ごとに鳴き声の方言があります。"],
    dolphin: [110, 380, "脳を半分ずつ休ませながら泳ぎます。"],
    mosasaurus: [300, 1300, "水面の獲物を真下から襲います。"],
    elasmosaurus: [300, 1200, "首の骨は70個を超えます。"],
    archelon: [100, 450, "史上最大のウミガメです。"],
    kronosaurus: [300, 1050, "頭だけで2mを超えます。"],
    ichthyosaurus: [80, 330, "卵ではなく子を産みました。"],
    ammonite: [5, 200, "殻の直径です。部屋の液体を抜いて浮きます。"],
    xiphactinus: [100, 600, "2mの魚を丸のみにした化石が見つかっています。"],
    mermaid: [160, 220, "静かに待つと、向こうから近づいてきます。"],
    sardine: [5, 25, "群れの動きで、近づく大型魚に先に気づけます。"],
    hotaruika: [3, 7, "胴の長さです。春の富山湾では岸まで寄せてきます。"],
    crystal_jelly: [3, 20, "かさの直径です。緑色蛍光タンパク質が見つかったクラゲです。"],
    comb_jelly: [2, 15, "虹色は発光ではなく、並んだ毛が光を分ける色です。"],
    anglerfish: [4, 60, "光る竿を持つのは雌だけです。"],
    suzuki: [15, 100, "成長で名前が変わる出世魚です。濁りと流れの境目を狙います。"],
    chinu: [10, 60, "若いうちは雄、大きくなると多くが雌に変わります。"],
    bora: [10, 80, "水面を跳ねる群れの下に、大物がいることがあります。"],
    bera: [6, 25, "夜は砂に潜って眠ります。"],
    kisu: [8, 30, "砂底をゆっくり引いて誘います。"],
    hirame: [15, 100, "アジをくわえてものみ込むまで長くかかります。40数えて合わせます。"],
    karei: [10, 50, "砂に潜って目だけを出します。"],
    iseebi: [8, 35, "昼は岩の奥、夜に歩き出します。"],
    cleaner_shrimp: [3, 6, "魚の口の中まで入って掃除します。"],
    crab: [4, 20, "甲羅の横幅です。潮が引くと穴から出て餌を探します。"],
    starfish: [5, 20, "腕を失ってもまた生えてきます。"],
    whale_shark: [400, 1200, "体の模様は指紋のように一匹ずつ違います。"],
    narwhal: [150, 480, "長い牙は左の前歯です。牙の長さは含みません。"],
    polar_bear: [80, 250, "アザラシの息継ぎ穴の前で何時間も待ちます。"],
    seal: [80, 180, "ひげで、泳ぎ去った魚の跡をたどります。"],
    hammerhead: [50, 400, "広い頭で、砂に隠れた魚の電気を感じ取ります。"],
    nekozame: [20, 120, "奥歯でサザエの殻を割ります。"],
    sawshark: [35, 150, "のこぎりで砂を払い、ひげで獲物を探します。"],
    harisenbon: [8, 40, "とげは実際には350本ほどです。"],
    utsubo: [25, 90, "のどの奥にも、もう一組のあごがあります。"],
    anago: [20, 100, "雨の後の夜、河口の砂底でよく動きます。"],
    unagi: [20, 110, "海で生まれ、川で育ち、海へ帰って産卵します。"],
    minokasago: [8, 30, "背びれのとげに強い毒があります。"],
    benizake: [30, 75, "産卵期に体が真っ赤に、頭が緑色に変わります。"],
    sakuramasu: [25, 70, "海で育ったヤマメです。桜の咲く頃に川を上ります。"],
    sake: [30, 95, "生まれた川のにおいを覚えて帰ります。"],
    brown_trout: [15, 90, "倒木の陰から離れません。日暮れが好機です。"],
    kawamasu: [10, 50, "背の虫食い模様と、白く縁取られたひれが目印です。"],
    bluefin_tuna: [40, 290, "泳ぎを止めると息ができず、眠る間も泳ぎます。"],
    buri: [20, 110, "ワカシ、イナダ、ワラサ、ブリと名が変わります。底から速くしゃくります。"],
    kanpachi: [20, 170, "目を通る帯が漢字の八に見えます。根に入る前に浮かせます。"],
    aji: [8, 40, "口が薄く切れやすい魚です。抜き上げずにすくいます。"],
    emperor_penguin: [80, 125, "身長です。500mより深く潜り、20分以上息を止めます。"],
    beluga: [150, 480, "生まれた時は灰色で、7年ほどかけて白くなります。"],
    mola: [40, 300, "水面で横になって体を温め、また冷たい深みへ潜ります。"],
    eagle_ray: [40, 230, "体の横幅です。砂を掘って貝を探します。"],
    haze: [3, 10, "テッポウエビの巣穴に同居し、敵が来ると尾で知らせます。"],
    humpback: [400, 1500, "胸びれは体の3分の1の長さです。泡の輪で獲物を囲みます。"],
    napoleon: [20, 200, "成長した雄の額は大きく張り出します。"],
  };
  // The same body under another name in another water.
  const LOCAL = {
    "オオウナギ": [30, 180, "皮膚にまだら模様があります。川の深い淵にすみます。"],
    "汽水イワシ稚魚群": [2, 8, "根の間に群れて身を守ります。"],
    "オキナワフグ": [5, 15, "汽水域に入り、泥底のカニや貝を食べます。"],
    "ノコギリガザミ（マングローブ蟹）": [8, 24, "甲羅の横幅です。はさみは貝殻を割るほど強力です。"],
    "ユノハナガニ（熱水蟹）": [2, 6, "甲羅の横幅です。目は退化し、熱水のまわりだけにすみます。"],
    "テナガエビ": [4, 10, "雄のはさみは体より長くなります。"],
    "熱水噴出孔エビ": [2, 6, "細菌を体で育て、それを食べます。"],
    "ゴライアスグルーパー（クエ類）": [60, 250, "体重300kgを超えることもある、世界最大級のハタです。"],
    "深海ヒトデ": [4, 20, "沈んでくる有機物や貝を食べます。"],
    "シンカイアナゴ": [20, 60, "においを頼りに、落ちてきた死骸へ集まります。"],
    "深海オウムガイ類": [5, 25, "殻の直径です。殻の中の部屋で浮き沈みを調節します。"],
    "深海発光イカ": [4, 30, "胴の長さです。光る器官で仲間と合図を交わします。"],
    "シンカイクシクラゲ": [3, 20, "赤い体は、青い光しか届かない深海では黒く見えます。"],
    "ウェッデルアザラシ": [120, 330, "前歯で氷を削り、息継ぎの穴を開けたままにします。"],
    "南極の小魚群": [3, 20, "血液の中の不凍たんぱく質で凍らずに過ごします。"],
    "北極イワシ群": [4, 25, "氷の縁に集まり、アザラシやクジラを支えます。"],
  };

  // How each hold of the hook reads. tone: how much it can be trusted.
  const HOOKS = {
    kannuki: { label: "カンヌキ貫通", tone: "var(--good)" },
    upper_jaw: { label: "上顎ガッチリ", tone: "var(--aqua)" },
    swallow: { label: "丸呑み・歯切れ注意", tone: "var(--warn)" },
    lip_tip: { label: "口先皮一枚", tone: "var(--bad)" },
    lower_jaw: { label: "下顎薄皮", tone: "var(--warn)" },
    foul_dorsal: { label: "背スレ掛かり", tone: "var(--warn)" },
    foul_tail: { label: "尾スレ掛かり", tone: "var(--bad)" },
  };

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

  // What the close-up camera looks at: watch = species picked in the guide, id = the one it follows, until = when it closes by itself.
  const closeUp = { watch: null, id: null, lost: 0, until: 0, st: "", hook: "", fish: 0, shot: null, x: null, y: null, on: null };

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
      closeUp.watch = null;
      closeUp.until = 0;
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
      lure: meta.lure || "",
      lures: meta.lures || [],
      mermaid: !!meta.mermaid,
      tide: meta.tide?.label || "",
      tideState: meta.tide?.st || "",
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
      el.setAttribute("aria-pressed", String(on));
    });
    mark("light", meta.lighting);
    mark("habitat", meta.habitat);
    mark("sound", meta.sound);
    mark("lure", meta.lure || "");
    // Only what this server and this water know can be chosen.
    const lures = Array.isArray(meta.lures) ? meta.lures.map(l => typeof l === "string" ? l : l.key) : null;
    document.querySelectorAll("[data-lure]").forEach(el => { el.disabled = !lures?.includes(el.dataset.lure); });
    const world = WORLDS[meta.habitat] || {};
    put($("world-title"), world.title || "");
    showTide(meta.tide);

    // One thing to do stands out in every world.
    const doing = world.tank ? btnShow : meta.habitat === "cretaceous" ? btnHunt : meta.habitat !== "amazon" && meta.lure ? btnCast : btnFeed;
    for (const b of [btnShow, btnHunt, btnCast, btnFeed]) b.hidden = b !== doing;
    btnCast.textContent = CAST_LABELS[meta.lure] || "仕掛け投入";
    btnCast.title = CAST_TITLES[meta.lure] || "この海では釣りをしません";
    showCast();
    btnMermaid.setAttribute("aria-pressed", String(!!meta.mermaid));
    btnMermaid.hidden = meta.mermaid === undefined;      // a server that does not know her yet
    btnOrder.title = `3台の左右の並び順を切り替えます（いま: ${meta.order.join(" → ")}）`;
    document.querySelector("[data-show]").disabled = !world.tank;
    put($("show-note"), world.tank ? "魚たちが一斉に水面へ集まります。" : "水族館を選ぶと始められます。");
    showGuide();
  }

  const CAST_LABELS = { live_aji: "活きアジ投入", fukase: "ウキ投入", metal_jig: "ジグ投入" };
  const CAST_TITLES = {
    dry_fly: "ドライフライを流してライズを誘う (I)",
    streamer_fly: "ストリーマーを引いてイトウを誘う (I)",
    aoriika: "生きたイカを沈めてクエを誘う (I)",
    live_aji: "鼻掛けの活きアジを泳がせる (I)",
    fukase: "円錐ウキでオキアミを流す (I)",
    metal_jig: "メタルジグを沈めてしゃくる (I)",
    ishidai_rig: "ガンガゼを底に置いてイシダイを待つ (I)",
  };
  // The angler has one rod: the button rests while a line is in the water and on the coral reef.
  function showCast() {
    const now = snapshots[snapshots.length - 1];
    const off = !meta?.lure || !!now?.rig;
    if (btnCast.disabled !== off) btnCast.disabled = off;
    const busy = !!now?.hunt;
    if (btnHunt.disabled !== busy) btnHunt.disabled = busy;
  }

  // The tide: how high the water stands and which way it runs. Rivers and tanks have none.
  let tideKey = null;
  function showTide(tide) {
    const on = !!tide && !!WORLDS[meta.habitat]?.sea, lv = on ? Number(tide.lv) || 0 : 0;
    const level = Math.min(1, Math.max(0, lv < 0 ? (lv + 1) / 2 : lv));
    const key = on ? `${tide.st}|${tide.label}|${level.toFixed(2)}` : "off";
    if (key === tideKey) return;
    tideKey = key;
    tidePill.hidden = !on;
    document.querySelectorAll("[data-tide]").forEach(b => {
      b.disabled = !on;
      b.setAttribute("aria-pressed", String(on && b.dataset.tide === tide.st));
    });
    if (!on) return;
    put(tidePill.querySelector("span"), tide.label || TIDES[tide.st] || "");
    tidePill.style.setProperty("--lv", level.toFixed(2));
    const act = Number(tide.act);
    tidePill.title = `潮位 ${Math.round(level * 100)}%${Number.isFinite(act) ? `、魚の活性は${act >= 1.15 ? "高め" : act >= 0.8 ? "普通" : "低め"}` : ""}。押すと潮を選べます`;
  }
  const TIDES = { rising_fast: "上げ潮", high_slack: "満潮", falling_fast: "下げ潮", low_slack: "干潮" };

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
      tide: frame.tide || null,
    });
    if (snapshots.length > 45) snapshots.shift();
    if (frame.raising) showCare(frame.raising);
    if (frame.tide && meta) showTide(frame.tide);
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
    else if (ev.kind === "bait_panic") audio.triggerBaitPanic(wx);
    else if (ev.kind === "predation") audio.triggerSuctionStrike(!!ev.big, wx);
    else if (ev.kind === "drag_run") audio.triggerDragScream(wx);
    else if (ev.kind === "hook_out") audio.triggerHookSlip(wx);
    else if (ev.kind === "feeding_show") audio.triggerFeedingShow(wx);
    if (ev.kind === "strike" || ev.kind === "fly_take") audio.triggerSuctionStrike(!!ev.big || ev.kind === "strike", wx);      // the mouth behind the bite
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
      else if (e.kind === "bait_panic") announce("前アタリ！", e.wx);
      else if (e.kind === "drag_run") announce("ドラグ激走！", e.wx);
      else if (e.kind === "hook_out") announce("口切れ・ハリ外れ", e.wx);
      else if (e.kind === "feeding_show") announce("給餌ショー開始", null);
      if (IOS && inView(e.wx)) tell({ type: "fishing", kind: e.kind, big: !!e.big });
      due.push({ kind: e.kind, big: !!e.big, x: e.wx, y: e.wy, t: e.t });
    }
    return due;
  }

  const RAGE = { SURGE: 0.8, STRIKE: 1, RETREAT: 0.25 };      // the mosasaur's ambush
  const FRENZY = { STRIKE: 0.8, FIGHTING: 1, LANDED: 0.75, BROKE_OFF: 0.35, HOOK_OUT: 0.5 };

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
      const lifted = rig.st === "LANDED" || rig.st === "BROKE_OFF" || rig.st === "HOOK_OUT";
      return {
        size: 48, phase: 0, effort: 0, frenzy: 0, bend: 0,
        yaw: (rig.tx < rig.x ? Math.PI : 0) + 0.22 * Math.sin(t * 0.7),
        pitch: lifted ? 0.9 : 0.05 + 0.10 * Math.sin(t * 2.9 + 0.8) + 0.05 * Math.sin(t * 5.3),
      };
    },
    streamer_fly(rig, t, phase) {     // darts nose-up on the pull, then stalls and lets its feathers breathe
      const pull = Math.min(1, Math.max(0, (rig.ten - 0.22) / 0.34));
      const lifted = rig.st === "LANDED" || rig.st === "BROKE_OFF" || rig.st === "HOOK_OUT";
      return {
        size: 82, phase, effort: 1, frenzy: 0.12 + 0.30 * (1 - pull), bend: 0.12 * Math.sin(t * 1.9),
        yaw: (rig.tx < rig.x ? Math.PI : 0) + 0.16 * Math.sin(t * 1.1),
        pitch: lifted ? 1.0 : -0.20 + 0.42 * pull + 0.05 * Math.sin(t * 2.3),
      };
    },
    // Hooked through the nose, it swims against the line; when a hunter comes it bolts, and its tail blurs.
    live_aji(rig, t, phase) {
      const fear = rig.panic || 0, lifted = rig.st === "LANDED" || rig.st === "BROKE_OFF" || rig.st === "HOOK_OUT", left = rig.x < rig.tx;
      const dart = Math.sin(t * 17) + 0.6 * Math.sin(t * 29 + 1.3);
      return {
        sp: "aji", size: 96, phase: phase + fear * t * 34, effort: 1.1 + 0.9 * fear, frenzy: 0.12 + 0.88 * fear, mat: 0.35,
        bend: 0.16 * Math.sin(t * 1.3) + 0.30 * fear * dart,
        yaw: (left ? Math.PI : 0) + 0.42 * Math.sin(t * 0.8) + 0.38 * fear * dart,
        pitch: lifted ? 1.15 : 0.12 * Math.sin(t * 1.1) + (rig.st === "DROPPING" ? 0.7 : 0.10) + 0.34 * fear * Math.sin(t * 13),
      };
    },
  };
  const NOSE = { live_aji: [0.475, 0.012] };      // where the hook goes through the bait, if not at the mouth
  // Baits that need a body of their own; jig, urchin and krill are drawn with the tackle.
  const LURE_BODY = { aoriika: "aoriika", dry_fly: "dry_fly", streamer_fly: "streamer_fly", live_aji: "aji" };

  // Height of the film the float rides on: where it lay when it came down, before anything pulled at it.
  const floatFilm = { y: null, cast: Infinity };
  function filmAt(a) {
    if (floatFilm.y === null || (a.st === "DROPPING" && a.age < floatFilm.cast - 0.5)) floatFilm.y = a.fy;
    floatFilm.cast = a.age;
    return floatFilm.y = Math.min(floatFilm.y, a.fy + 3);
  }

  // Adds the bait to the fish and ties the line to whatever is on the hook.
  function rigAt(scene, A, B, k, t) {
    const a = A.rig;
    if (!a) { floatFilm.y = null; floatFilm.cast = Infinity; return null; }
    const b = B.rig && B.rig.kid === a.kid ? B.rig : a;
    const rig = {
      st: a.st, lure: a.lure, age: a.age + Math.max(0, t - A.t), bait: !!a.bait, ten: mix(a.ten, b.ten, k),
      tx: mix(a.tx, b.tx, k), ty: a.ty, x: mix(a.x, b.x, k), y: mix(a.y, b.y, k), z: a.z, body: null,
      played: !!A.game,       // a player may send the fly anywhere in the water, not only onto the film
      hook: a.hook || "", hside: a.hside || 0, hold: mix(a.hold ?? 1, b.hold ?? a.hold ?? 1, k),
      panic: mix(a.panic || 0, b.panic || 0, k), jaw: mix(a.jaw || 0, b.jaw || 0, k), fy: a.fy > 0 && b.fy > 0 ? mix(a.fy, b.fy, k) : a.fy || a.ty, film: a.fy > 0 ? filmAt(a) : a.ty, kid: a.kid,
    };
    const taker = scene.fish.find(f => f.id === a.kid);
    if (taker && rig.jaw > (taker.jaw || 0)) taker.jaw = rig.jaw;
    if (rig.bait) {
      if (LURES[rig.lure]) {
        const lure = { id: -1, sp: rig.lure, x: rig.x, y: rig.y, z: rig.z, ...LURES[rig.lure](rig, t, angle(a.sp, b.sp, k)[0]) };
        const at = NOSE[rig.lure], [mx, my] = at ? window.ReefRenderer.bodyPoint(lure, ...at) : window.ReefRenderer.mouth(lure);
        lure.x += rig.x - mx;
        lure.y += rig.y - my;
        scene.fish.push(lure);
      }
    } else if (taker && a.on) {
      taker.held = true;
      [rig.x, rig.y] = rig.hook ? window.ReefRenderer.hookPoint(taker, rig.hook, rig.hside) : window.ReefRenderer.mouth(taker);
      rig.z = taker.z;
      if (rig.hook === "swallow") rig.exit = window.ReefRenderer.hookPoint(taker, "lip_tip");
      const side = window.ReefRenderer.hookSide(taker, rig.hside);
      rig.away = rig.hook === "kannuki" && side * Math.cos(taker.yaw) < -0.15;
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
      TAKEN: r => struck(r, "ヒット！ 巨大クエ掛かる"),
      BROKE_OFF: () => "根ズレ・ラインブレイク",
      LANDED: () => "釣り上げ！",
    },
    dry_fly: {
      DROPPING: () => "ドライフライ着水…",
      DANGLING: r => (r.age > 1.7 && r.near < 300 ? `${r.taker}浮上` : r.age > 0.4 ? "ライズ接近…" : null),
      TAKEN: r => struck(r, "ライズ！"),
      BROKE_OFF: () => "フックアウト",
      LANDED: () => "キャッチ＆リリース",
    },
    streamer_fly: {
      DROPPING: () => "ストリーマー投入…",
      DANGLING: r => (r.near < 620 || r.age > 1.6 ? `${r.taker}追尾…` : null),
      TAKEN: r => struck(r, `ヒット！ ${r.taker === "イトウ" ? "幻のイトウ" : r.taker}`),
      BROKE_OFF: () => "フックアウト",
      LANDED: () => "ランディング・リリース",
    },
    live_aji: {
      DROPPING: () => "活きアジ投入…",
      DANGLING: r => (r.near < 520 ? `${r.taker || "大物"}接近` : null),
      TAKEN: r => struck(r, `ヒット！ ${r.taker}`),
      BROKE_OFF: () => "根ズレ・ラインブレイク",
      LANDED: r => `${r.taker} 取り込み成功`,
    },
    fukase: {
      DROPPING: () => "ウキ投入…",
      DANGLING: r => (r.fy - r.film > 12 ? "ウキが入った！" : r.panic > 0.02 ? null : r.near < 360 ? `${r.taker || "魚"}が寄ってきた` : null),
      TAKEN: r => struck(r, `ヒット！ ${r.taker}`),
      BROKE_OFF: () => "ハリス切れ",
      LANDED: r => `${r.taker} 取り込み成功`,
    },
    metal_jig: {
      DROPPING: () => "ジグ投入… フォール中",
      DANGLING: r => (r.near < 520 ? `${r.taker || "青物"}追尾…` : r.age > 0.8 ? "しゃくり上げ" : null),
      TAKEN: r => struck(r, `ヒット！ ${r.taker}`),
      BROKE_OFF: () => "ラインブレイク",
      LANDED: r => `${r.taker} 取り込み成功`,
    },
    ishidai_rig: {
      DROPPING: () => "ガンガゼ投入… 着底待ち",
      DANGLING: r => (r.near < 420 ? `${r.taker || "イシダイ"}が餌を砕く…` : null),
      TAKEN: r => struck(r, `ヒット！ ${r.taker}`),
      BROKE_OFF: () => "根ズレ・ラインブレイク",
      LANDED: r => `${r.taker} 取り込み成功`,
    },
  };
  // From the moment the hook has gone home, the hold is the news.
  function struck(r, first) { return HOOKS[r.hook] ? `${HOOKS[r.hook].label}！ ${r.taker}` : first; }
  // The same rod in the hands of a player.
  const PLAYED = {
    CASTING: () => "キャスト！",
    BITE: () => "アタリ！",
    FIGHTING: g => HOOKS[g.hook] ? `${HOOKS[g.hook].label}！ ${g.name}` : `ヒット！ ${g.name}`,
    LANDED: g => `${g.name} ${g.cm.toFixed(1)}cm${g.record ? " 新記録！" : ""}`,
    BROKE_OFF: g => g.why === "teeth_cut" ? "歯で糸を切られた" : "ラインブレイク",
    HOOK_OUT: () => "口切れ・ハリ外れ",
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
      const stage = (rig.st === "STRIKE" || rig.st === "FIGHTING") && !rig.bait ? "TAKEN" : rig.st;
      key = rig.st === "HOOK_OUT" ? "口切れ・ハリ外れ" : STORY[rig.lure]?.[stage]?.(rig) ?? captionFor;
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
  // Only the monitor where it happens tells the story; the neighbours stay calm. null: it happens everywhere.
  function announce(text, wx) {
    if (IOS || (wx !== null && !inView(wx))) return;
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

  const CRAWLERS = new Set(["starfish", "crab", "iseebi", "cleaner_shrimp", "haze"]);
  const LEVEL_SPECIES = new Set(["ammonite", "crystal_jelly", "comb_jelly", ...CRAWLERS]);
  const FLAT_SPECIES = new Set(["hirame", "karei"]);
  const EEL_SPECIES = new Set(["utsubo", "anago", "unagi"]);

  function sceneAt(t, dt) {
    const scene = { time: t, dt, fish: [], foods: [], ripples: [], bursts: [], rig: null, tank: null, game: null, tide: null };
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
        // Legs are different: they step only as fast as the animal gets on, and stand still when it does.
        const want = CRAWLERS.has(c.sp) ? Math.min(1.6, Math.max(0, Math.hypot(vx, vy) / Math.max(12, c.sz * 0.55) - 0.06))
          : Math.min(1.8, hz / (renderer?.beatHz(c.sp) || 1));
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
          : c.sp === "mola" ? 0.30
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
        puff, clear: m.clear, mat: c.mat ?? 0.5, jaw: mix(a[10] || 0, b[10] || 0, k), name: c.name,
      });
    }
    for (const [id, p] of A.f) {
      const q = B.f.get(id) || p;
      scene.foods.push([id, mix(p[0], q[0], k), mix(p[1], q[1], k), p[2], p[3]]);
    }
    scene.tank = tankAt(A, B, k, t);
    scene.rig = rigAt(scene, A, B, k, t);
    scene.game = A.game;
    scene.tide = A.tide || meta.tide || null;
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
    if (mean > 1 / 42 && renderer.quality > 0.55) renderer.quality = Math.max(0.55, renderer.quality * 0.85);
  }

  let lastTs = performance.now();
  function render(now) {
    const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
    adaptQuality((now - lastTs) / 1000);
    lastTs = now;
    for (const key in meta?.species_names) renderer.ensureSprite(key);
    for (const lure of [meta?.lure, snapshots[snapshots.length - 1]?.rig?.lure]) if (LURE_BODY[lure]) renderer.ensureSprite(LURE_BODY[lure]);
    if (snapshots[snapshots.length - 1]?.game) for (const key of ["aoriika", "streamer_fly"]) renderer.ensureSprite(key);   // the player's tackle where nobody else fishes
    renderer.resize(innerWidth, innerHeight, Math.min(devicePixelRatio || 1, 2));
    const scene = sceneAt(clock.time(dt), dt);
    if (meta) audio.updateScene(scene, meta);
    if (IOS && meta) aimCamera(scene, dt);
    scene.bursts = dueMoments(scene.time);
    renderer.draw(scene);
    if (meta) narrate(scene.rig, scene.game);
    if (meta && !IOS) film(scene, dt, now);
    if (meta && renderer.tankTexture) {
      if (IOS && !document.body.classList.contains("ready")) tell({ type: "ready" });
      document.body.classList.add("ready");
    }
  }

  // ------------------------------------------------------------------ the close-up camera
  // A lens over the finished picture: it enlarges what #reef has just drawn, so it costs no second renderer. It opens by
  // itself for the bite and the fight, and stays on any animal picked in the guide.
  const macro = $("macro-cam"), macroView = $("macro-view"), macroPen = macroView.getContext("2d");
  macroPen.imageSmoothingQuality = "high";
  function film(scene, dt, now) {
    const shot = fightShot(scene, now) || watchShot(scene, now);
    const open = !!shot;
    if (macro.classList.contains("open") !== open) {
      macro.classList.toggle("open", open);
      macro.inert = !open;
      closeUp.x = null;
    }
    if (!shot) return;
    const at = shot.wx === undefined ? null : renderer.projectWorld(shot.wx, shot.wy, shot.z);
    if (at) {
      const k = closeUp.x === null || closeUp.on !== shot.on ? 1 : 1 - Math.exp(-dt / shot.lag);
      closeUp.x = k === 1 ? at.cx : mix(closeUp.x, at.cx, k);
      closeUp.y = k === 1 ? at.cy : mix(closeUp.y, at.cy, k);
      closeUp.on = shot.on;
      const ratio = canvas.width / innerWidth, w = 288 * ratio / shot.zoom, h = 208 * ratio / shot.zoom;
      const x = Math.min(canvas.width - w, Math.max(0, closeUp.x - w / 2)), y = Math.min(canvas.height - h, Math.max(0, closeUp.y - h / 2));
      macroPen.drawImage(canvas, x, y, w, h, 0, 0, macroView.width, macroView.height);
    }
    put($("macro-label"), shot.label);
    macro.style.setProperty("--tone", shot.tone || "var(--text)");
    const bar = $("macro-hold"), held = shot.hold !== undefined;
    bar.hidden = !held;
    if (held) {
      const pct = Math.round(Math.min(1, Math.max(0, shot.hold)) * 100);
      macro.style.setProperty("--hold", (pct / 100).toFixed(2));
      put(bar.querySelector("output"), `${pct}%`);
      bar.setAttribute("aria-valuenow", String(pct));
    }
  }
  const onCanvas = (wx, wy, z) => { const p = renderer.projectWorld(wx, wy, z); return p.cx > 0 && p.cx < canvas.width && p.cy > 0 && p.cy < canvas.height; };

  const ENDED = { HOOK_OUT: "口切れ・ハリ外れ", LANDED: "取り込み成功", BROKE_OFF: "ラインブレイク" };
  const LINGER = 2400;      // ms the camera stays on after the fight is decided
  function fightShot(scene, now) {
    const r = scene.rig;
    if (r) {
      const ended = !!ENDED[r.st];
      if (r.st !== closeUp.st) {
        if (ended) closeUp.until = now + LINGER;
        closeUp.st = r.st;
      }
      const hooked = !r.bait && (r.st === "STRIKE" || r.st === "FIGHTING"), live = r.st === "STRIKE" || hooked || (r.bait && !ended && (r.panic || 0) > 0.35);
      if (r.kid) closeUp.fish = r.kid;
      if (live) closeUp.until = now + LINGER;
      if (HOOKS[r.hook] && !r.bait) readHook(r.hook, r.hold);
      const fish = scene.fish.find(f => f.id === (r.kid || closeUp.fish));
      let at = r.exit ? [...r.exit, r.z] : [r.x, r.y, r.z];
      if (ended && fish && !fish.held) at = [...window.ReefRenderer.hookPoint(fish, r.hook || closeUp.hook), fish.z];      // stays with the mouth it slipped from
      const hook = HOOKS[r.hook || (ended ? closeUp.hook : "")];
      if (r.hook) closeUp.hook = r.hook;
      closeUp.shot = {
        on: "rig", wx: at[0], wy: at[1], z: at[2], lag: 0.05, zoom: 3.2,
        label: ended ? ENDED[r.st] : hook && !r.bait ? hook.label : r.bait && r.st !== "STRIKE" ? "前アタリ" : "ヒット",
        tone: ended && r.st !== "LANDED" ? "var(--bad)" : hook?.tone, hold: hook && !r.bait && r.st !== "BROKE_OFF" ? (r.st === "HOOK_OUT" ? 0 : r.hold) : undefined,
      };
    } else {
      closeUp.st = "";
      closeUp.hook = "";
      const s = closeUp.shot, fish = s && scene.fish.find(f => f.id === closeUp.fish);
      if (fish) { [s.wx, s.wy] = window.ReefRenderer.mouth(fish); s.z = fish.z; }
    }
    const s = closeUp.shot;
    if (!s || now > closeUp.until || !onCanvas(s.wx, s.wy, s.z)) return null;
    return s;
  }
  let hookText = "";
  function readHook(hook, hold) {
    const text = `直近の掛かり: ${HOOKS[hook].label}（耐久 ${Math.round(Math.min(1, Math.max(0, hold)) * 100)}%）`;
    if (text !== hookText) put($("hook-readout"), hookText = text);
  }

  // Stays with one animal while it can be seen, then looks for the next one of its kind.
  function watchShot(scene, now) {
    if (!closeUp.watch) return null;
    const alike = scene.fish.filter(f => f.sp === closeUp.watch && f.id >= 0), head = f => window.ReefRenderer.bodyPoint(f, Math.min(0.30, 30 / Math.max(60, window.ReefRenderer.drawnLength(f)) + 0.12), 0.01);
    const seen = f => { const [x, y] = head(f); return onCanvas(x, y, f.z); };
    let f = alike.find(q => q.id === closeUp.id);
    if (f && seen(f)) closeUp.lost = now;
    else if (!f || now - closeUp.lost > 900) {
      const best = alike.filter(seen).sort((a, b) => b.z * Math.sqrt(b.size) - a.z * Math.sqrt(a.size))[0];
      f = best;
      closeUp.id = best?.id ?? null;
      closeUp.lost = now;
    }
    const name = meta.species_names?.[closeUp.watch] || alike[0]?.name || "";
    if (!f) return { on: "none", zoom: 3.4, lag: 0.1, label: `${name}は隣の画面を泳いでいます` };
    const [wx, wy] = head(f), long = window.ReefRenderer.drawnLength(f);
    return { on: f.id, wx, wy, z: f.z, lag: 0.10, zoom: long > 260 ? 3.0 : 3.4, label: f.name && f.name !== name ? `${name.replace(/（.+）$/, "")}（${stageOf(f.name, name)}）` : name };
  }
  $("macro-close").addEventListener("click", () => {
    closeUp.watch = null;
    closeUp.until = 0;
    markWatched();
  });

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
    if (open) openGuide(false);
    drawer.classList.toggle("open", open);
    drawer.inert = !open;
    document.body.classList.toggle("drawer-open", open);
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
  function put(el, text) { if (el.textContent !== text) el.textContent = text; }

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
      b.setAttribute("aria-pressed", String(b.dataset.food === tank.feed_mode));
    });
    put($("btn-air"), tank.aeration ? "エア ON" : "エア OFF");
    $("btn-air").setAttribute("aria-pressed", String(tank.aeration));
    if (cards.length !== fish.length) buildCards(fish);
    fish.forEach((f, i) => {
      const c = cards[i];
      put(c.stage, f.stage);
      put(c.cm, f.length_cm.toFixed(1));
      put(c.max, `cm / ${f.max_cm}`);
      c.grow.style.transform = `scaleX(${Math.min(1, f.length_cm / f.max_cm)})`;
      [f.hunger, f.health, f.bond].forEach((v, n) => {
        c.bars[n].style.transform = `scaleX(${Math.min(1, v / 100)})`;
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

  // ------------------------------------------------------------------ the guide: this water and who lives in it
  const guide = $("guide"), guideList = $("guide-list");
  let shelf = "";
  function openGuide(on) {
    if (on) openDrawer(false);
    guide.classList.toggle("open", on);
    guide.inert = !on;
    document.body.classList.toggle("guide-open", on);
    btnGuide.setAttribute("aria-expanded", String(on));
    if (on) showGuide();
    else closeUp.watch = null;
  }
  // 銀ワサ（老成イシダイ） reads 銀ワサ; サケ（銀毛） of the species サケ reads 銀毛.
  const stageOf = (name, species) => {
    const [, head, note] = /^(.+?)（(.+)）$/.exec(name) || [null, name, ""];
    return name === species ? name : note && head === species.replace(/（.+）$/, "") ? note : head;
  };
  const lengthText = cm => cm >= 300 ? `${(cm / 100).toFixed(cm % 100 ? 1 : 0)}m` : `${cm}cm`;
  function showGuide() {
    if (!meta) return;
    const world = WORLDS[meta.habitat] || { title: meta.habitat, note: "" };
    put($("guide-title"), world.title);
    put($("guide-note"), world.note);
    const kinds = new Map();
    for (const c of info.values()) {
      if (!kinds.has(c.sp)) kinds.set(c.sp, { sp: c.sp, name: meta.species_names?.[c.sp] || c.name, n: 0, size: 0, stages: new Map() });
      const k = kinds.get(c.sp);
      k.n++;
      k.size = Math.max(k.size, c.sz || 0);
      const s = k.stages.get(c.name) || { sum: 0, n: 0 };
      s.sum += c.mat ?? 0.5;
      s.n++;
      k.stages.set(c.name, s);
    }
    const rows = [...kinds.values()].sort((a, b) => b.size - a.size).map(k => {
      const names = [...k.stages].sort((a, b) => a[1].sum / a[1].n - b[1].sum / b[1].n).map(([name]) => stageOf(name, k.name));
      return { ...k, ages: names.length > 1 || names[0] !== k.name ? [...new Set(names)].join(" / ") : "" };
    });
    const key = JSON.stringify(rows.map(r => [r.sp, r.n, r.ages]));
    if (key !== shelf) {
      shelf = key;
      guideList.replaceChildren(...rows.map(r => {
        const [young, big, tip] = LOCAL[r.name] || BOOK[r.sp] || [], li = document.createElement("li"), b = document.createElement("button");
        b.type = "button";
        b.className = "specimen";
        b.dataset.species = r.sp;
        b.title = `${r.name}を接写カメラで見る`;
        const add = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; el.textContent = text; b.append(el); };
        add("b", "", r.name);
        add("span", "count", `${r.n}匹`);
        if (r.ages) add("span", "wide", r.ages);
        if (big) add("span", "wide", `大きさ ${lengthText(young)}〜${lengthText(big)}`);
        if (tip) add("span", "wide tip", tip);
        li.append(b);
        return li;
      }));
    }
    markWatched();
  }
  function markWatched() {
    guideList.querySelectorAll(".specimen").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.species === closeUp.watch)));
  }
  btnGuide.addEventListener("click", () => openGuide(!guide.classList.contains("open")));
  $("guide-close").addEventListener("click", () => openGuide(false));
  guideList.addEventListener("click", e => {
    const b = e.target.closest(".specimen");
    if (!b) return;
    closeUp.watch = closeUp.watch === b.dataset.species ? null : b.dataset.species;
    closeUp.id = null;
    markWatched();
  });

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
  let hideTimer = 0, openPop = null, opener = null;
  // One popover at a time, above the button that opened it and never beyond the edge of the screen.
  function showPop(id, from) {
    const next = id ? $(id) : null;
    if (openPop && openPop !== next) {
      openPop.classList.remove("open");
      openPop.inert = true;
    }
    openPop = next;
    opener = next ? from : null;
    document.querySelectorAll("[data-pop]").forEach(b => b.setAttribute("aria-expanded", String(!!next && b.dataset.pop === id)));
    if (!next) return reveal();
    next.inert = false;
    next.classList.add("open");
    placePop();
    reveal();
  }
  function placePop() {
    if (!openPop || !opener) return;
    const b = opener.getBoundingClientRect(), w = openPop.offsetWidth;
    openPop.style.left = `${Math.round(Math.min(innerWidth - w - 12, Math.max(12, b.left + b.width / 2 - w / 2)))}px`;
  }
  document.querySelectorAll("[data-pop]").forEach(b => b.addEventListener("click", () => showPop(openPop?.id === b.dataset.pop ? null : b.dataset.pop, b)));
  addEventListener("resize", placePop);
  // A press outside closes the popover and does nothing else: no fish is fed by accident.
  document.addEventListener("pointerdown", e => {
    if (!openPop || openPop.contains(e.target) || e.target.closest?.("[data-pop]")) return;
    showPop(null);
    if ($("stage").contains(e.target)) e.stopPropagation();
  }, true);

  function reveal() {
    dock.classList.remove("hidden");
    document.body.classList.remove("idle");
    clearTimeout(hideTimer);
    if (HOLD_DOCK) return;
    hideTimer = setTimeout(() => {
      if (openPop || [dock, drawer, guide].some(el => el.matches(":hover")) || dock.contains(document.activeElement) && document.activeElement.matches(":focus-visible")) return;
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
  guide.addEventListener("mouseleave", reveal);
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
    btn.addEventListener("click", () => { send({ action: "habitat", habitat: btn.dataset.habitat }); if (openPop) showPop(null); });
  });
  document.querySelectorAll("[data-sound]").forEach(btn => {
    btn.addEventListener("click", () => send({ action: "sound", sound: btn.dataset.sound }));
  });
  document.querySelectorAll("[data-lure]").forEach(btn => {
    btn.addEventListener("click", () => send({ type: "set_lure", lure: btn.dataset.lure }));
  });
  document.querySelectorAll("[data-tide]").forEach(btn => {
    btn.addEventListener("click", () => send({ type: "set_tide", tide: btn.dataset.tide }));
  });
  btnCast.addEventListener("click", () => send(Array.isArray(meta?.lures) ? { type: "cast_lure" } : { action: "cast_fly" }));
  const startShow = () => { send({ type: "feeding_show" }); if (openPop) showPop(null); };
  btnShow.addEventListener("click", startShow);
  document.querySelector("[data-show]").addEventListener("click", startShow);
  document.querySelector("[data-scatter]").addEventListener("click", () => btnFeed.click());
  btnHunt.addEventListener("click", () => send({ type: "mosasaurus_hunt" }));
  btnMermaid.addEventListener("click", () => send({ action: "mermaid" }));
  btnOrder.addEventListener("click", () => send({ action: "cycle_order" }));
  btnFeed.addEventListener("click", () => feed(innerWidth * (0.3 + 0.4 * Math.random()), innerHeight * 0.16));

  function showAudio() {
    btnAudio.setAttribute("aria-pressed", String(audio.enabled));
    put(btnAudio, audio.enabled ? "音" : "消音中");
    btnAudio.title = audio.enabled ? "このMacの音を切る (M)" : "このMacの音を入れる (M)";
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
    else if (e.key === "i" || e.key === "I") ([btnHunt, btnShow].find(b => !b.hidden) || btnCast).click();
    else if (e.key === "g" || e.key === "G") btnGuide.click();
    else if ((e.key === "k" || e.key === "K") && !btnCare.hidden) btnCare.click();
    else if (e.key === "Escape") {
      if (openPop) { const back = opener; showPop(null); back?.focus({ preventScroll: true }); }
      else if (guide.classList.contains("open")) openGuide(false);
      else if (closeUp.watch) $("macro-close").click();
      else if (drawer.classList.contains("open")) openDrawer(false);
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
