# Local Waters v3.0 — みんなで地元の水中世界を作ろう（実寸スケール × 真の3D遠近法 × AI地形遮蔽）

**あなたの Mac（1台〜3台連結）や iPhone を、全36種フル360° 3Dモデルが実寸スケールと本物の遠近感で岩・珊瑚アーチ・洞窟の奥まで泳ぎ抜ける水中リアルワールドに変えるオープンソース・プロジェクト。**

![iPhone 3D Fishing Game — Cast, Bite, Tension Fight, Trophy Catch & Catch Encyclopedia](docs/images/v21_iphone_fishing.jpg)

依存ライブラリ一切なしの **C++20 サーバー（60Hz 物理・群泳・水質・釣り）** と **ネイティブ WebGL2 3D GLB レンダラー（GPU 脊椎・翼・4ヒレ変形＋水中光学＋透過ヒレシェーダー）**、さらに **3台物理サラウンド音響** と **上部 macOS Liquid Glass コントローラー** を搭載。

> **Open-source community project (MIT):** Build and share full-3D underwater worlds from your own local rivers, rocky shores, coral reefs, tropical biotopes, and prehistoric seas — running on a single Mac or synchronized seamlessly across multiple Macs over LAN at up to 120fps.

![All-3D Hero Front Turns — Kue, Manta, Squid, Sea Turtle, Itou, Ammonite, Moorish Idol, Clownfish](docs/images/v2_turntable_heroes.jpg)
![3D Giants — Orca, Mosasaurus, Archelon Front Turns](docs/images/v2_turntable_giants.jpg)

---

## v3.0.0 の大進化 — 真の水中リアルワールド（Scale × Perspective × Terrain Occlusion）

- **全21背景の AI 3D 地形深度マップ遮蔽（`web/assets/depth/`）**: `Depth-Anything-V2-Large` で全7水辺×3画面の岩・珊瑚アーチ・倒木・洞窟壁・水草の深度マップを生成し、WebGL2 フラグメントシェーダーでピクセル単位の前後判定＋ソフトエッジ遮蔽を実装。魚・ウミガメ・人魚姫・クエが **珊瑚アーチの穴をくぐり抜け、苔岩や洞窟壁の裏側へ回り込んで現れる** 本物の立体空間を実現しました。
  ![3D Mermaid swimming through the coral arch with real terrain occlusion](docs/images/v30_reef_occlusion.jpg)
- **実寸スケールの物理統一**: 水辺ごとの現実画角（白亜紀 22m / 大洋 26m / 珊瑚礁 7.5m / 荒磯 6.5m / 渓流 5m）に合わせて体長を再設計。**モササウルス 16m vs 人魚姫 2.2m（約5.8倍）**、**シロナガスクジラ 27m vs 人魚姫 2.2m（約8.5倍）** の圧巻の映画スケール比を再現。
  ![Real-world scale — 16m Mosasaurus towering over 2.2m Mermaid](docs/images/v30_cretaceous_scale.jpg)
  ![Real-world scale — 27m Blue Whale, 8m Orca and 2.2m Mermaid](docs/images/v30_ocean_scale.jpg)
- **約3.8倍の真の3D遠近法＆視差速度＆深海青霧**: 奥行き `z` に応じて `0.34×〜1.28×` の透視縮小・距離連動の Beer-Lambert 水中色吸収・遠景の水平線収束・遠景ほどゆっくり泳ぐ視差速度を統合（Retina DPR 2 で GPU 中央値 **1.3〜1.7ms**、`gl.getError() === 0`）。
  ![Depth perspective from z=0.28 far misty to z=0.96 near lens](docs/images/v30_depth_perspective.jpg)

## v2.2.0 / v2.0.0 の主な進化

- **映画バイオメカニクス準拠・最高精度 3D 人魚姫（`mermaid.glb`・34,966ポリゴン・2K PBR）**: 『アバター：ウェイ・オブ・ウォーター』＆実写版『リトル・マーメイド』のフリーダイバー・モノフィン波動を再現したドルフィンキック進行波、水平クジラ型尾びれのハイドロフォイルしなり、両腕の無重力バレエ、浮遊ヘア波動、皮膚サブサーフェス散乱×真珠虹色ウロコ2層シェーダー。上部 Liquid Glass バーの **`人魚` ボタン / `N` キー** で全7水辺どこでも出し入れ可能（約1.3秒フェード、`ocean` / `reef` は初期 ON）。
  ![3D Mermaid swimming with Blue Whale and Dolphins](docs/images/v22_mermaid_ocean.jpg)
  ![3D Mermaid 5-angle Front Turn Turntable](docs/images/v22_mermaid_turntable.jpg)
- **全36遊泳種をフル360° PBR 3Dモデル（`.glb`）化**: 正面ターン（`yaw ≈ ±90°`）でも紙のように潰れず、奥行きバッファによる自然な立体前後関係・透過ヒレ光沢・コースティクス投影を ~2.5ms/frame で描画。
- **系統別の GPU 骨格変形シェーダー**: 硬骨魚（脊椎波動）／マンタ（翼波動）／ウミガメ＆アーケロン（表面距離ヒレ分離＋水中飛行）／首長竜（4ヒレ飛行＋長頸うねり）／クジラ＆シャチ（上下尾びれ波動）／アオリイカ＆アンモナイト（外套膜ジェット＋3D触手）／フグ（クリックで3D球体膨張）。
- **7つの水辺フィールド**（熱帯魚水質育成・大洋巨鯨・白亜紀の海を追加）。
- **3台物理空間サラウンド音響**: 左・中央・右縦モニターそれぞれが役割別音響＋世界X座標距離減衰で鳴動。
- **上部 macOS Liquid Glass コントローラー**: 画面上端配置で macOS Dock と完全非干渉。

---

## 収録フィールド（7 Built-in 3D Habitats）

### 1. 月山・新潟源流 — ブナ原生林の雪代渓流 & ドライフライ (`genryu`)
![Gassan-Niigata Headwater Stream](docs/images/genryu_panorama.jpg)
- 3D イワナ・ヤマメ・ニジマス・カジカ（上流定位・流れる水面と滝の白泡・ドライフライのライズ演出）

### 2. 北海道・釧路湿原 — 倒木とバイカモの清流 & 幻のイトウ (`kushiro`)
![Hokkaido Kushiro Marshland](docs/images/kushiro_panorama.jpg)
- 3D 巨大イトウ・アメマス・ニジマス・ヤマメ・カジカ（バイカモの揺れ・ストリーマー追尾ファイト）

### 3. 日本の荒磯・石垣場 — 黒潮の磯 & クエ×生きイカ泳がせ釣り (`iso`)
![Japanese Rocky Shore & 3D Kue](docs/images/v2_iso_picard.jpg)
- 3D 巨大クエ・イシダイ・イシガキダイ・グレ群・ヒラマサ・カサゴ・アオリイカ（生きアオリイカ投入→岩穴からクエ急襲）

### 4. 南国サンゴ礁 — 3Dマンタ・アオウミガメ・熱帯魚 (`reef`)
![3D Coral Reef with Mantas and Sea Turtle](docs/images/v2_reef_3d.jpg)
- 3D マンタ・アオウミガメ・ナンヨウハギ・カクレクマノミ・ツノダシ・タテジマキンチャクダイ・ギンガメアジ群

### 5. アマゾン水草・熱帯魚育成水槽 (`amazon`)
![3D Tropical Fish Raising Tank](docs/images/v2_amazon_3d.jpg)
- 3D アジアアロワナ・ピラルクー・ピラニア群・バラマンディ・フグ
- 永続化される水質シミュレーション（水温 / pH / 亜硝酸 NO₂ / 溶存酸素 O₂ / 透明度 / 濾過状態）、4種の餌やり、水換えバブルサージ、ピラニア捕食狂乱、フグのクリック膨張、育成カルテ（`K` キー）

### 6. 大洋巨鯨 — 3Dシロナガスクジラ・オルカ・バンドウイルカ (`ocean`)
![3D Pelagic Ocean Blue Whale](docs/images/v2_ocean_3d.jpg)
- 3D シロナガスクジラ・シャチ（オルカ）・バンドウイルカが陽光カーテンの中を上下尾びれ波動で回遊

### 7. 白亜紀の海 — 3Dモササウルス・アーケロン・首長竜 (`cretaceous`)
![3D Cretaceous Prehistoric Sea](docs/images/v2_cretaceous_3d.jpg)
- 3D モササウルス・アーケロン・エラスモサウルス・クロノサウルス・イクチオサウルス・アンモナイト・シファクティヌス（`I` キーでモササウルス水面急襲）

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

### iPhone ネイティブアプリ（スタンドアロン 3D 釣りゲーム & Mac 同期）
C++20 エンジン＋全35種 3D モデルを iPhone アプリに内蔵し、圏外でも 60fps で全5水辺の本格釣りゲーム（水面タップキャスト → アワセ → ドラグ＆長押しリールファイト → 釣果図鑑）を遊べます。自宅ではワンタップで Mac 3台と LAN 同期可能。

```bash
cd ios/LocalWaters
xcodegen generate
open LocalWaters.xcodeproj
```
- **Xcode 不要で iPhone から UI を微調整（Codex Cloud 対応）**: `ios/CodexPreview/LocalWatersPreviewApp.swift` に C++ 依存なしの Pure SwiftUI 釣り HUD プレビューを同梱。ChatGPT iOS アプリ（Codex → Cloud）からライブプレビューを触りながらボタン配置やゲージデザインを直接改良できます。

---

## 操作方法（Controls）

普段は UI 完全非表示。マウスを動かすと上部に macOS Liquid Glass コントローラーが現れます（Dock と被りません）。

| 操作 / キー | 機能 |
| --- | --- |
| **画面クリック / `F`** | 撒き餌（熱帯育成ではフグをクリックで3D膨張）— 隣の Mac の魚まで集まります |
| **`I` キー** | フライ投入（源流・釧路）／生きイカ投入（荒磯）／モササウルス急襲（白亜紀） |
| **`K` キー** | 育成カルテ開閉（熱帯魚育成モードの水質・水温ヒーター・水換え・成長記録） |
| **水辺切替** | `源流` / `釧路` / `荒磯` / `珊瑚` / `熱帯育成` / `大洋巨鯨` / `白亜紀` を全機一斉切替 |
| **照明切替** | `陽光` / `夕凪` / `深海` / `発光` |
| **6種の空間サウンド** | `渓流` / `珊瑚波` / `美ら海` / `深海鯨` / `水琴窟` / `癒音`（3ch 物理サラウンド合成） |
| **`M`** | この Mac の音を入 / 切 |
| **`固定` / `Esc`** | 最前面ピン留めトグル / 終了 |

---

## 技術アーキテクチャ（Architecture）

- **`src/aquarium_server.cpp`** — 依存ゼロの C++20 サーバー（60Hz 3D Boids・水流定位・釣り＆水質育成ステートマシン・30Hz SSE 同期・`model/gltf-binary` 配信、CPU 約 0.5% / RAM 約 15MB）
- **`web/renderer.js`** — 依存ゼロ WebGL2 バイナリ glTF 2.0 (`.glb`) パーサー＋全35種 3D GPU 骨格変形・表面距離ヒレ分離・頂点厚み透過光・水中コースティクス＆水流シェーダー・同種バッチ描画（~2ms/frame）
- **`web/audio.js`** — Web Audio API 100% プロシージャル合成による 6 モード環境音＋3台役割別サラウンド＆世界座標距離減衰
- **`web/assets/models/*.glb`** — 全35種フル360° PBR 3D モデル（正規化済み非圧縮 glTF 2.0）
- **`macos/AquariumApp.swift`** — ボーダーレス全画面 `WKWebView` ビューア
- **`tools/`** — 透過魚抽出＆3画面水中背景 LAB 色合わせツール

---

## みんなで地元の水中世界を作ろう！（Contribute Your Local Waters）

琵琶湖、四万十川、吉野川、東京湾、瀬戸内海、地元の漁港や裏山の沢……あなたの地元の水中世界を Pull Request で追加しませんか？

詳しい作り方（地域ビオトープ設計・3D `.glb` 座標規約・背景色合わせ・PR 手順）は **[CONTRIBUTING.md](CONTRIBUTING.md)** をご覧ください。変更履歴は **[CHANGELOG.md](CHANGELOG.md)** にまとめています。

## License

[MIT License](LICENSE)
