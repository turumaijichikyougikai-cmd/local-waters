# Local Waters — みんなで地元の水中世界を作ろう

**あなたの Mac（1台でも、複数台の横長・縦長モニター連結でも）を、地元の川・海・渓流・湿原のリアルタイム水中世界に変えるオープンソース・プロジェクト。**

C++20 の 60Hz 3D 流体・群泳シミュレーションと、WebGL2 の 3D メッシュスキニング・水流シェーダー・水中光学（Beer-Lambert 吸収・水面コースティクス・滝の白泡・水草の揺れ）を組み合わせ、外部ライブラリ一切なしで動作します。

> **Open-source community project:** Build and share underwater worlds from your own local rivers, reefs, rocky shores, and lakes — running on a single Mac or synchronized seamlessly across multiple Macs over LAN.

---

## 収録フィールド（Built-in Habitats）

### 1. 月山・新潟源流 — ブナ原生林の雪代渓流 & ドライフライ (`genryu`)
![Gassan-Niigata Headwater Stream 3-Mac Panorama](docs/images/genryu_panorama.jpg)
- 大イワナ（滝壺の尺イワナ含む）・ヤマメ・ニジマス・川底のカジカ
- 流れ落ちる滝の白泡・波打つ水面・流れる川底コースティクス・上流定位の物理挙動
- 水面にドライフライ（エルクヘアカディス）が着水・ドリフトし、イワナやヤマメが浮上ライズするフライフィッシング演出

### 2. 北海道・釧路湿原 — 倒木とバイカモの清流 & 幻のイトウ (`kushiro`)
![Hokkaido Kushiro Marshland 3-Mac Panorama](docs/images/kushiro_panorama.jpg)
- 幻の巨大イトウ・アメマス・ワイルドニジマス・ヤマメ・カジカ
- 水流にたなびくバイカモ（梅花藻）と倒木深淵
- ストリーマー毛鉤のリトリーブに倒木陰からイトウが追尾・バイトする豪快ファイト演出

### 3. 日本の荒磯・石垣場 — 黒潮の磯 & クエ×生きイカ泳がせ釣り (`iso`)
![Japanese Rocky Reef & Kue Fishing 3-Mac Panorama](docs/images/iso_panorama.jpg)
- 巨大クエ・イシダイ・イシガキダイ・グレ群・ヒラマサ回遊群・カサゴ・アオリイカ
- 上から生きアオリイカの仕掛けが投入され、岩穴から巨大クエが迫り食いつく激闘演出

### 4. 南国サンゴ礁 — マンタ・アオウミガメ・熱帯魚 (`reef`)
![Tropical Coral Reef 3-Mac Panorama](docs/images/reef_panorama.jpg)
- マンタ・アオウミガメ・ナンヨウハギ・カクレクマノミ・ツノダシ・タテジマキンチャクダイ・ギンガメアジ群

---

## クイックスタート（Quick Start）

必要なものは **macOS の標準 `clang++`（Xcode Command Line Tools）と `swiftc` だけ**。外部ライブラリ・npm・Docker 一切不要です。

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

### 複数台の Mac を LAN で繋げて1つの巨大水槽にする（Multi-Mac Sync）
同じ Wi-Fi / LAN 上の Mac 同士を 30Hz SSE でリアルタイム同期します。魚も水流も餌の波紋もモニターの境目をそのまま横断します。

1. **親機（例：右側の縦長モニター）**で起動：
   ```bash
   ./start.sh --screen vertical --audio
   ```
2. **子機（中央・左側の Mac）**で親機の LAN IP を指定して起動：
   ```bash
   ./start.sh --master 192.168.x.x --screen center --mute
   ./start.sh --master 192.168.x.x --screen left --mute
   ```
画面下部の操作バーにある **`並順`** ボタンから、机上のモニター配置（6通り）を全機一斉に切り替えられます。

---

## 操作方法（Controls）

普段は UI 完全非表示。マウスを動かすと下端に操作バーが現れます。

| 操作 / キー | 機能 |
| --- | --- |
| **画面クリック / `F`** | 撒き餌（源流・釧路では虫流し／磯ではオキアミ／珊瑚では餌やり）— 隣の Mac の魚まで集まります |
| **`I` キー / フライ投入・イカ投入** | ドライフライ・ストリーマー・生きイカ仕掛けを即座に投入（自動でも定期的に発生） |
| **フィールド切替** | `月山源流` / `釧路湿原` / `日本の磯` / `南国珊瑚` を全機一斉切替 |
| **照明切替** | `陽光` / `夕凪` / `深海` / `発光` |
| **6種の立体空間サウンド** | `渓流`（せせらぎ＋カジカガエル）/ `珊瑚波` / `美ら海` / `深海鯨` / `水琴窟` / `癒音`（Web Audio API 100% 合成） |
| **`M`** | 音の入 / 切 |
| **`固定`** | 最前面ピン留めトグル（macOS ネイティブアプリ） |
| **`Esc` / `⌘Q`** | 終了 |

---

## 技術アーキテクチャ（Architecture）

- **`src/aquarium_server.cpp`** — 依存ゼロの C++20 サーバー（60Hz 3D Boids・水流定位・釣り物理ステートマシン・30Hz SSE マルチ画面同期、CPU 約 0.5% / RAM 約 15MB）
- **`web/renderer.js`** — WebGL2 3D 脊椎スキニング（実写魚テクスチャを奥行き方向に立体屈曲・3D Uターン）、水面波打ち・滝の白泡・バイカモ揺れ・Beer-Lambert 水中色吸収・コースティクス投影
- **`web/audio.js`** — 3.4秒ステレオコンボリューション残響付き 6モード環境音＋着水・ライズ・ドラグ音プロシージャル合成
- **`macos/AquariumApp.swift`** — ボーダーレス全画面 `WKWebView` ビューア
- **`tools/`** — 地元の魚スプライト自動デフリンジ透過抽出（`extract_fish_sprites.py`）＆3画面水中背景の色合わせツール（`prepare_backdrops.py`）

---

## みんなで地元の水中世界を作ろう！（Contribute Your Local Waters）

琵琶湖、四万十川、吉野川、東京湾、瀬戸内海、地元の漁港や裏山の沢……あなたの地元の水中世界を Pull Request で追加しませんか？

詳しい作り方（魚の透過切り抜き・背景色合わせ・PR 手順）は **[CONTRIBUTING.md](CONTRIBUTING.md)** をご覧ください。

## License

[MIT License](LICENSE)
