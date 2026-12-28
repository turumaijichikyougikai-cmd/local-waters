# みんなで地元の水中世界を作ろう — コントリビュートガイド / Contributing Guide

Local Waters は、**あなたのお気に入りの地元の海・川・渓流・湿原・漁港の水中世界**を、誰でも追加して共有できるオープンソースプロジェクトです。

琵琶湖のビワマス、四万十川のアカメ、吉野川のアユとアマゴ、東京湾のシーバス、瀬戸内海のメバル、北陸のホタルイカ……ぜひ地元のフィールドを Pull Request で追加してください！

## 新しい地元フィールドを追加する手順

### 1. 水中背景画像を用意する（魚が写っていない空の水中）
3画面（左・中央・右縦長）または1画面の水中背景画像を用意します。

```bash
python3 tools/prepare_backdrops.py \
  --id myriver \
  --left path/to/left.jpg \
  --center path/to/center.jpg \
  --right path/to/vertical_right.jpg \
  --out web/assets
```

`prepare_backdrops.py` は3枚の水の色温度（LAB 色空間）を自動で揃えて `web/assets/<id>_{spock,scotty,picard}.webp` を生成します。

### 2. 地元の魚・水生生物の透過スプライトを作る
真横（**右向き**）で、無影の白背景（`#FFFFFF`）の写真やスタジオ画像を用意し、付属の OpenCV デフリンジ抽出スクリプトに通します（白縁ゼロで半透明のヒレまで綺麗に抜けます）：

```bash
python3 tools/extract_fish_sprites.py \
  '{"ayu": {"src": "raw/ayu_right.jpg"}, "amago": {"src": "raw/amago_right.jpg"}}' \
  web/assets/fish \
  preview_sheet.jpg
```

- すべて **右向き（口が右、尾が左）** に統一してください（左向き画像は `"flip": true` を指定すれば自動反転します）。
- 出力された `preview_sheet.jpg` を開き、濃い青背景の上で白い縁取りやヒレの欠けがないか確認してください。

### 3. `src/aquarium_server.cpp` と `web/renderer.js` に登録する
- `src/aquarium_server.cpp`: 新しい `habitat` ID、種別カタログ（サイズ・水深帯・遊泳速度・群泳設定）、お好みの釣り/生態イベントを登録。
- `web/renderer.js`: 背景アセットと水中色散乱（Beer-Lambert 吸収色・流れ方向・コースティクス強さ）を登録。
- `web/index.html` / `web/app.js`: 操作バーのフィールド切替ボタンを追加。

### 4. ビルド＆確認して PR を出す
```bash
make server
node --check web/audio.js web/renderer.js web/app.js
./start.sh --browser
```

- ご自身で撮影・生成・権利処理済みの素材のみコミットしてください。
- PR にはぜひ動作スクリーンショットを 1〜2 枚貼ってください！
