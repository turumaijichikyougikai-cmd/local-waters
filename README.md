# Local Waters v5.0 — 釣り人の目が見た水辺と世界の名門水族館（20世界 × 10完全3Dワールド × 78種フル3D）

**あなたの Mac（1台〜3台連結）や iPhone・iPad を、世界の名門水族館6館・極地氷海・黒潮沖磯を含む全20の水中世界と78種フル360° PBR 3Dモデル、7つの日本本格釣法＆7部位ハリ掛かり物理、老成変化、14モード生シーン連動サラウンド音響が織りなす「現実と瓜二つのインタラクティブな水中世界再現ツール」に変えるオープンソース・プロジェクト。**

- 公式サイト・紹介ページ: **[https://womnara.com/local-waters/](https://womnara.com/local-waters/)**
- v5.0 公開告知記事: **[https://womnara.com/blog/2026-12-local-waters-v5/](https://womnara.com/blog/2026-12-local-waters-v5/)**

![Local Waters v5.0 — Churaumi Kuroshio Tank (3D Whale Shark, Mermaid, Bluefin Tuna, Sea Turtles & Eagle Rays)](docs/images/v50_churaumi.jpg)

依存ライブラリ一切なしの **C++20 サーバー（60Hz 物理・潮汐/サラシ・7部位ハリ掛かり物理・給餌ショー・育成永続化）** と **ネイティブ WebGL2 統一3D視錐台＆GLB レンダラー（10完全3Dワールド＋2048²実影マップ＋顎開き捕食・老成シェーダー・5層底生接地）**、さらに **14モード生シーン連動ハイドロフォン音響** と **1行 macOS Liquid Glass コマンドバー＆生きもの図鑑・ライブ接写カメラ** を搭載。

> **Open-source community project (MIT):** Build and share full-3D underwater worlds from your own local rivers, mangrove estuaries, rocky shores, kelp forests, world-class aquariums, polar ice seas, hydrothermal vents, and prehistoric oceans — running on a single Mac or synchronized seamlessly across multiple Macs over LAN at up to 120fps.

## v5.0.0 の大進化 — 20世界（10完全3D）× 78種 × 7釣法 × 7部位ハリ掛かり × 図鑑＆接写カメラ

![Sunken Atlantis 3D Temple with Fluted Columns, Mermaid & Mantas](docs/images/v50_atlantis.jpg)
![Hakkeijima 3D Aqua Tube Escalator, Belugas, Sardine Illusion & Emperor Penguin](docs/images/v50_hakkeijima.jpg)
![Antarctic Tabular Iceberg Arch, Orcas & Underwater-Flying Emperor Penguins](docs/images/v50_antarctic.jpg)
![Kaiyukan 9m Central Pinnacle with 3D Mola Sunfish & Whale Shark](docs/images/v50_kaiyukan.jpg)
![Single-Line Liquid Glass Dock, Aquarium Popover & Live Species Encyclopedia](docs/images/v50_guide_ui.jpg)

- **10の純粋フル3Dポリゴン空間（`world3d: true`、2D背景写真ゼロ）**:
  - **日本の名門水族館4館**: `churaumi`（美ら海「黒潮の海」）、`hakkeijima`（八景島アクアチューブ＋96匹イワシ群）、`kasai`（葛西 2,200t ドーナツ回遊水槽＋クロマグロ38匹）、`kaiyukan`（海遊館 9m中央岩塔＋マンボウ）。
  - **世界の圧倒的アクアリウム2館**: `georgia`（ジョージア Ocean Voyager S字水中トンネル）、`atlantis`（ドバイ 沈没神殿フルーティング列柱＆2048²実影）。
  - **極地氷海・黒潮沖磯・海中林4海域**: `antarctic`（南氷洋 卓状氷山＆青氷アーチ大聖堂）、`arctic`（北極海 海氷リード＆流氷キール）、`okiai`（黒潮沖磯 柱状節理ドロップオフ＆サラシ）、`kelp`（昆布森）。
- **新規9種を加えた全78種フル360° PBR 3Dモデル**: クロマグロ (`bluefin_tuna`)、ブリ (`buri`)、カンパチ (`kanpachi`)、マアジ (`aji`)、コウテイペンギン (`emperor_penguin` 水中飛翔＋羽毛気泡)、シロイルカ (`beluga`)、マンボウ (`mola`)、マダラトビエイ (`eagle_ray`)、ダテハゼ (`haze`)。
- **7つの本格日本釣法＆7部位ハリ掛かり物理**:
  - 釣法：`活きアジ泳がせ`（青物接近で前アタリ逃走→ドラグ激走）、`磯フカセ円錐ウキ`（ウキ消し込み）、`ショアジギング`（フォールバイト）、`活きイカ泳がせ`、`石鯛ウニ底物`（コツコツ前アタリ→舞い込み）、`ドライフライ`、`ストリーマー`。
  - 掛かり位置：`カンヌキ` / `上顎` / `丸呑み`（歯切れ注意）/ `口先皮一枚` / `下顎薄皮` / `背スレ` / `尾スレ`（`HOOK_OUT` バラシ物理）。
  - 捕食開口シェーダー (`uJaw`) ＋ ライブ `3.2×` 接写カメラ（`#macro-cam`）で捕食・掛かり位置・ホールド耐久をリアルタイム追跡。
- **老成・出世魚の個体変化（`uAge` / `uMorphKind`）**: `サンバソウ → イシダイ → 銀ワサ（クチグロ）`、`イシガキダイ → クチジロ`、`コアラ → クエ → 大クエ`、`イナダ → ワラサ → 大ブリ`、`シオ → カンパチ → 大カンパチ`、`セイゴ → フッコ → ランカー`、`カイズ → チヌ → 年無し`、`メジ → クロマグロ → 大間級ホンマグロ`、サケ属 `銀毛 → 婚姻色・鼻曲がり`。
- **潮汐・サラシ・自然捕食＆5層底生接地＆フグ驚き限定**: 潮汐4フェーズと `サラシ` が魚群活性を連動制御。底生魚は静止＆ホップAIと 3D 地形法線スナップ＋腹AOで浮きゼロ。フグ・ハリセンボンは通常遊泳時は細身のまま、タップや至近の突進時のみ膨張（25秒クールダウン）。
- **14モード音響＆1行 Liquid Glass UI・生きもの図鑑**: `aquarium` と `antarctic`（ウェッデルアザラシ FM 鳴き声＆氷山うなり）を追加し、`arctic` にシロイルカのさえずりを追加。`1080–2056px` と `390px` で横溢れ `0px` の1行コマンドバー、`給餌ショー`、生きもの図鑑（`G` キー）を実装。

## v4.1.0 の突破 — 100% フル3Dポリゴン世界パイロット（`kelp` / 昆布森）

「2D背景写真の上を3Dの魚が走る（絵の中にポリゴン）」違和感を根絶するため、フラグシップの **`昆布森 (kelp)`** で 2D 背景写真・2D 深度マスクを完全廃止し、**100% フル3Dポリゴン空間（ポリゴンの中にポリゴン）** を新規実装しました（`web/world3d.js`）。他11水辺はそのまま残っており、上部バー1クリックで即座に比較できます。

- **統一3D視錐台・共有ハードウェア Z バッファ（3台オフアクシス同期）**: 3D海底・岩・アーチ・巨大昆布・水面・全3D生物を単一の 3D 空間と `gl.DEPTH_TEST` に統合。共有クロックによる緩やかな潜水視差＋マウス/ジャイロ視差で、手前の岩と奥の海食塔が本物の 3D 視差でズレます。
- **TRELLIS 2 フル360° PBR 3D 環境プロップ（`web/assets/env/*.glb`）**: 天然石アーチ（`kelp_arch.glb`・9,497 tris）、玄武岩ボルダー（`kelp_boulder_a.glb`・7,500 tris）、柱状海食塔（`kelp_spire.glb`・7,496 tris）を配置。魚や人魚姫が本物の 3D 岩アーチの後ろ・下をくぐり、イセエビやヒトデが岩棚の上に接地します。
- **シームレス トライプラナー PBR 海底＆動的キャニオン**: 2オクターブのトライプラナー岩・波紋砂テクスチャ＋法線・粗さマップ。`picard` 縦画面の位置に動的に追従する海底キャニオンドロップ（`並順` 切替対応）。
- **泳ぎに反応して物理的にかき分けられる 3D ジャイアントケルプ森**: 84本の柔軟な 3D 茎＋1,967枚の波打つ `Macrocystis` 立体葉（気胞付き・黄金アンバーの透過逆光シェーディング）。うねりで揺れるだけでなく、人魚姫・アザラシ・サケ・イワシ玉が通過するとリアルタイムで 3D に分かれます。
- **2048×2048 実 3D シャドウマップ＆スネルの窓 3D 水面＋体積ゴッドレイ**: 岩・昆布・魚すべてが 3D 影を落とし、波紋砂と岩肌に柔らかい PCF 影とコースティクスを投影。頭上には 3D ゲルストナー波面（スネルの窓）と 3D 太陽光シャフトが揺れます。
- **検証結果**: 全3画面×4照明＋回帰3水辺（`reef`/`arctic`/`trench`）で WebGL2 `gl.getError() === 0`、Retina DPR 2（`2400×1552`）中央値 `0.3ms`、`cv-review` 白飛び `0.0%`・黒潰れ `0.0%`・格子ノイズ `5.69`（2D背景 `20.00` から大幅低減）・視差比較 `68.03%` 変化。

![Kelp 3D Arch, Shadows & Mermaid](docs/images/v41_kelp3d_scotty.jpg)
![Kelp 3D Sunset Volumetric Rays](docs/images/v41_kelp3d_sunset.jpg)
![Kelp 3D Vertical Portrait Cathedral & Snell's Window](docs/images/v41_kelp3d_picard.jpg)

---

![Local Waters v4.0 — Giant Kelp Forest with 3D Mermaid, Salmon & 12-World Liquid Glass Controller](docs/images/v40_dock_12.jpg)

![Iriomote Mangrove Estuary — 3D Barramundi, Chinu, Bora, Puffer & Mangrove Crabs](docs/images/v40_mangrove_roots.jpg)
![Giant Kelp Forest Cathedral — 3D Mermaid Princess, Salmon, Seals & Sardines](docs/images/v40_kelp_forest.jpg)

---

## v4.0.0 の大進化 — 12の3D水中世界 × 全69種 × 12モード生シーン連動ハイドロフォン音響

- **全12フィールド＆36背景 AI 3D 地形深度マップ（`web/assets/depth/`）**: 既存9水辺に加え、新たに **西表島・紅樹林マングローブ汽水域（`mangrove`）**、**巨大ケルプ海中林（`kelp`）**、**深海1,500m 熱水噴出孔（`trench`）** を追加。`Depth-Anything-V2-Large` で全36枚の深度マップを校正し、気根・巨木ケルプ・珊瑚アーチ・黒煙突の裏側まで3D生物が回り込む本物の空間遮蔽を実現。
  ![Arctic Sea Ice — 3D Polar Bear, Narwhals, Spotted Seals & Sardines](docs/images/v40_arctic_ice.jpg)
  ![1500m Deep Hydrothermal Vent Trench — Comb Jellies, Crystal Jellies, Anglerfish & Sawsharks](docs/images/v40_trench_vents.jpg)
- **全69種フル360° PBR 3Dモデル（`web/assets/models/*.glb`）**:
  - **北極・巨鯨・サメ類**: ホッキョクグマ（犬かき四足波動）、イッカク、ゴマフアザラシ、ジンベエザメ、アカシュモクザメ、ネコザメ、ノコギリザメ。
  - **サケ・マス完全揃い踏み**: ベニザケ、シロザケ、サクラマス、カワマス、ブラウントラウト（既存のイワナ・ヤマメ・ニジマス・アメマス・イトウに合流）。
  - **発光生物＆イワシ玉（3Dトロイダル渦）**: オワンクラゲ、カブトクラゲ（櫛板回折レインボー）、ホタルイカ、チョウチンアンコウ、捕食者突入で空洞割れ＆銀鱗フラッシュする68匹イワシ玉。
  - **日本の沿岸・底生＆キャラ強種**: スズキ、チヌ、ボラ、ベラ、シロギス、ヒラメ、マコガレイ、イセエビ、アカシマシラヒゲエビ、イワガニ/ノコギリガザミ、ヒトデ、ウツボ、マアナゴ、ニホンウナギ、ハナミノカサゴ、ハリセンボン（クリック＆接近で3D棘膨張）。
  ![Bioluminescent Night Sea — Comb Jellies, Crystal Jellies, Anglerfish, Mermaid & Sawshark](docs/images/v40_night_baitball.jpg)
  ![Pelagic Ocean — 27m Blue Whale, Orcas, Hammerheads & 2.2m Mermaid](docs/images/v40_ocean_whaleshark.jpg)
  ![Coral Reef — 3D Mermaid, Manta, Sea Turtles, Lionfish & Inflated Harisenbon](docs/images/v40_reef_harisenbon.jpg)
- **12モード生シーン連動ハイドロフォン音響（`web/audio.js`）**:
  - **12の生息地別・物理合成サウンド**: `渓流` / `湿原` / `紅樹` / `荒磯` / `昆布` / `珊瑚` / `巨鯨` / `太古` / `夜海` / `熱水` / `流氷` / `水琴`。
  - **物理音響モデリング**: マルチタップ初期反射付き水中コンボルバー、非対称砕波＋岩窟ブローホール低鳴＋小石引き波、石窟/気根のゴボゴボ共鳴、分散型流氷うなり（`420Hz → 48Hz`）、ブラックスモーカー熱水噴流＆地殻低鳴、シロナガス超低周波パルス（`18–54Hz`）、タンチョウ/カワセミ/アカショウビン遠鳴き。
  - **16Hz 生シーン連動テレメトリ**: 巨体の通過ウェイブ（画面近接・尾ビレ周期・パン連動）、イワシ玉の銀鱗フラッター＆捕食突入ショックウェーブ（`bait_raid`）、ホッキョクグマ掻水シンクロ、実座標のクジラ/シャチ/イルカ/イッカク/アザラシ定位、照明（昼/夕凪/深海/発光）ごとの音響フィルタ＆発光結晶ピン、熱帯水槽のエアON/OFF・ピラニア狂乱連動、釣りファイト中の糸鳴り共振。
- **上部 macOS Liquid Glass コントローラー（12水辺＋12音響）**: `1080px–2056px` の全幅で2段・はみ出し `0px` を実測検証済み（48通り WebGL2 `gl.getError() === 0`、12音モード `OfflineAudioContext` RMS・NaN 0）。

## v3.0.0 〜 v2.0.0 の主な基盤

- **実寸スケールの物理統一**: モササウルス16m vs 人魚姫2.2m（約5.8倍）、シロナガスクジラ27m vs 人魚姫2.2m（約8.5倍）。
- **約3.8倍の真の3D遠近法＆視差速度＆深海青霧**: `z ∈ [0.22, 1.02]` の透視縮小・距離連動 Beer-Lambert 色吸収。
- **映画バイオメカニクス準拠・最高精度 3D 人魚姫（`mermaid.glb`・34,966ポリゴン）**: 上部バーの **`人魚` / `N` キー** で全12水辺に出し入れ可能。
- **iPhone ネイティブ3D釣りゲーム（`ios/LocalWaters/`）**: `AQUARIUM_EMBEDDED` C++20 エンジン内蔵＋Codex Cloud Live Preview（12水辺型定義対応）。

---

## 収録フィールド（12 Built-in 3D Habitats）

| キー | 名称 | 主な3D生物・特徴 | 既定サウンド |
| --- | --- | --- | --- |
| `genryu` | 源流 | イワナ・ヤマメ・ニジマス・カワマス・サクラマス・ブラウントラウト・ウナギ・カジカ／ドライフライ | `keiryu`（渓流） |
| `kushiro` | 釧路 | 巨大イトウ・ベニザケ・シロザケ・アメマス・サクラマス・ブラウントラウト・ウナギ／ストリーマー | `shitsugen`（湿原） |
| `mangrove` | 紅樹林 | アカメ（バラマンディ）・ヒラスズキ・チヌ・ボラ・オオウナギ・汽水イワシ群・オキナワフグ・ノコギリガザミ・テナガエビ | `mangrove`（紅樹） |
| `iso` | 荒磯 | クエ×生きイカ泳がせ釣り・スズキ・チヌ・ボラ・ヒラメ・マコガレイ・ベラ・シロギス・イセエビ・イワガニ・ヒトデ・ウツボ・アナゴ・ネコザメ・ノコギリザメ・ハリセンボン・ミノカサゴ（全24種） | `coral`（荒磯） |
| `kelp` | 昆布森 | ゴマフアザラシ・人魚姫・マイワシ玉・スズキ・ベニザケ・シロザケ・サクラマス・ネコザメ・カサゴ・マコガレイ・ハリセンボン・イセエビ・カニ・ヒトデ | `kelp`（昆布） |
| `reef` | 珊瑚 | マンタ・アオウミガメ・人魚姫・ジンベエザメ・アカシュモクザメ・ハリセンボン・ハナミノカサゴ・ウツボ・アカシマシラヒゲエビ・ヒトデ・熱帯魚群 | `churaumi`（珊瑚） |
| `amazon` | 熱帯 | 水質育成シム（アロワナ・ピラルク・ピラニア群・バラマンディ・ミドリフグ・育成カルテ `K` キー） | `churaumi`（珊瑚） |
| `ocean` | 巨鯨 | シロナガスクジラ・ジンベエザメ・シャチ・アカシュモクザメ・バンドウイルカ・人魚姫・ギンガメアジ | `whale`（巨鯨） |
| `cretaceous` | 白亜紀 | モササウルス急襲（`I` キー）・エラスモサウルス・クロノサウルス・アルケロン・イクチオサウルス・アンモナイト・シファクティヌス | `primeval`（太古） |
| `night` | 夜の海 | 68匹マイワシ玉・ホタルイカ・オワンクラゲ・カブトクラゲ・チョウチンアンコウ・スズキ・ヒラメ・イセエビ・ノコギリザメ・マアナゴ・ミノカサゴ・人魚姫 | `ambient`（夜海） |
| `trench` | 熱水 | 深海1500mブラックスモーカー・チョウチンアンコウ・深海発光イカ・クシクラゲ・オワンクラゲ・ノコギリザメ・シンカイアナゴ・熱水蟹・噴出孔エビ・深海ヒトデ | `trench`（熱水） |
| `arctic` | 北極 | ホッキョクグマ・イッカク・ゴマフアザラシ・北極イワシ群（海氷下シーリング光） | `arctic`（流氷） |

---

## クイックスタート（Quick Start）

必要なものは **macOS 標準の `clang++`（Xcode Command Line Tools）と `swiftc` のみ**。外部ライブラリ・npm・Docker 一切不要です。

### Mac 1台ですぐ試す（Single Mac）
```bash
git clone https://github.com/turumaijichikyougikai-cmd/local-waters.git
cd local-waters
./start.sh
```
ブラウザで開く場合（Linux / Windows WSL 含む）：
```bash
./start.sh --browser
```

### 複数台の Mac を LAN 連結＋3ch サラウンドにする（Multi-Mac Sync）
同じ Wi-Fi / LAN 上の Mac 同士を 30Hz SSE でリアルタイム同期します。3D の魚・水流・餌・波紋がモニターの境目をそのまま横断し、全機から空間サラウンド音響が鳴ります。

1. **親機（例：右側の縦長モニター）**:
   ```bash
   ./start.sh --screen vertical
   ```
2. **子機（中央・左側の Mac）**:
   ```bash
   ./start.sh --master 192.168.x.x --screen center
   ./start.sh --master 192.168.x.x --screen left
   ```
画面上部の Liquid Glass バー **`並順`** ボタンから、机上のモニター配置（6通り）を全機一斉に切り替えられます。

### iPhone / iPad ネイティブアプリ「地元水槽」v5.0.0（Build 5・全20世界・7釣法対応）
C++20 エンジン＋全78種 3D モデルを iPhone / iPad アプリに内蔵し、圏外でも 60fps で全20世界（10完全3Dポリゴン空間）と7つの本格釣法・7部位ハリ掛かり物理・`ホールド`耐久ゲージ・`給餌ショー`・`潮汐`切替・`人魚`トグル・モササウルス急襲・フグ/ハリセンボン驚き膨張を遊べます（iOS 15.0+ 安全 SF Symbols 対応）。自宅や Tailscale 経由で Mac 3台ともリアルタイム同期可能。

```bash
cd ios/LocalWaters
xcodegen generate
open LocalWaters.xcodeproj
```
- **Xcode 不要で iPhone から UI を微調整（Codex Cloud 対応）**: `ios/CodexPreview/LocalWatersPreviewApp.swift` に C++ 依存なしの Pure SwiftUI 釣り HUD プレビューを同梱。ChatGPT iOS アプリ（Codex → Cloud）からライブプレビューを触りながらボタン配置やゲージデザインを直接改良できます。

---

## 操作方法（Controls）

普段は UI 完全非表示。マウスを動かすと上部に 1行 macOS Liquid Glass コマンドバーが現れます（Dock と被りません）。

| 操作 / キー | 機能 |
| --- | --- |
| **画面クリック / `F`** | 撒き餌（`puffer` / `harisenbon` はクリック・至近突進でのみ3D膨張、25秒クールダウン）— 隣の Mac の魚まで集まります |
| **`I` キー** | 仕掛け投入（`活きアジ泳がせ` / `磯フカセ` / `ショアジギング` / `活きイカ` / `石鯛ウニ` / `ドライフライ` / `ストリーマー`）／モササウルス急襲（白亜紀） |
| **`G` キー** | 生きもの図鑑＆ライブ接写カメラ（`#macro-cam` 3.2×） |
| **`K` キー** | 育成カルテ開閉（熱帯魚育成モードの水質・水温ヒーター・水換え・成長記録） |
| **`N` キー** | 人魚姫の表示 / 非表示（全20世界） |
| **4つのポップオーバー** | `水辺・海`（14自然海域）・`水族館`（6大水族館）・`釣法・潮`（7釣法・潮汐4フェーズ・給餌ショー）・`光・音響`（4照明・14サウンド） |
| **`M`** | この Mac の音を入 / 切 |
| **`固定` / `Esc`** | 最前面ピン留めトグル / 終了 |

---

## 技術アーキテクチャ（Architecture）

- **`src/aquarium_server.cpp`** — 依存ゼロの C++20 サーバー（20世界・78種・7釣法・7部位ハリ掛かり物理＆`HOOK_OUT`・老成変化・潮汐/`サラシ`・給餌ショー・育成永続化・30Hz SSE 同期）
- **`web/world3d.js`** — 10の純粋フル3Dポリゴン空間（6大水族館＋南氷洋・北極海・沖磯・昆布森）＋2048²実影マップ＋トライプラナー PBR 地形
- **`web/renderer.js`** — 依存ゼロ WebGL2 バイナリ glTF 2.0 (`.glb`) パーサー＋全78種 GPU 骨格変形・開口捕食 (`uJaw`)・老成シェーダー (`uAge`/`uMorphKind`)・5層底生接地・ライブ `3.2×` 接写カメラ
- **`web/audio.js`** — Web Audio API 100% プロシージャル合成による **14モード・ハイドロフォン級音響エンジン**＋16Hz 生シーン連動テレメトリ
- **`ios/LocalWaters/`** — iPhone / iPad ネイティブアプリ「地元水槽」v5.0.0（Build 5・`AQUARIUM_EMBEDDED` C++20 内蔵・iOS 15.0+）
- **`web/assets/models/*.glb`** — 全78種フル360° PBR 3D モデル（正規化済み glTF 2.0）
- **`web/assets/env/`** — 3D 岩・アーチ・氷山・神殿プロップ＆シームレス PBR マップ（12ファイル）
- **`web/assets/depth/*.png`** — 2D背景水域用 AI 地形深度マップ（`Depth-Anything-V2-Large`）
- **`macos/AquariumApp.swift`** — ボーダーレス全画面 `WKWebView` ビューア
- **`tools/`** — 透過魚抽出＆3画面水中背景 LAB 色合わせツール

---

## みんなで地元の水中世界を作ろう！（Contribute Your Local Waters）

琵琶湖、四万十川、吉野川、東京湾、瀬戸内海、地元の漁港や裏山の沢……あなたの地元の水中世界を Pull Request で追加しませんか？

詳しい作り方（地域ビオトープ設計・3D `.glb` 座標規約・背景色合わせ・PR 手順）は **[CONTRIBUTING.md](CONTRIBUTING.md)** をご覧ください。変更履歴は **[CHANGELOG.md](CHANGELOG.md)** にまとめています。

## License

[MIT License](LICENSE)
