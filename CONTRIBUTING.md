# みんなで地元の水中世界を作ろう — コントリビュートガイド / Contributing Guide

Local Waters は、**あなたのお気に入りの地元の海・川・渓流・湿原・漁港の水中世界**を、誰でも 3D で追加して共有できるオープンソースプロジェクトです。

琵琶湖のビワマス、四万十川のアカメ、吉野川のアユとアマゴ、東京湾のシーバス、瀬戸内海のメバル、アマゾンや東南アジアの現地ビオトープ……ぜひ地元のフィールドを Pull Request で追加してください！

---

## 新しい地元フィールドを追加する手順

### 1. 地域ビオトープの生態メモを決める（Biotope Spec）
実在の水辺らしさを出すため、まず次の 4 点を決めます：
- **場所・水系**: 例）奈良・吉野川上流／高知・四万十川汽水域
- **水質・光学**: 水温（°C）・透明度（雪代エメラルド／黒潮ディープブルー／湿原アンバー）・流速方向
- **遊泳層（表層・中層・底層）**: どの魚がどの深さ・岩陰・流木帯にいるか
- **固有イベント（任意）**: フライ釣り／泳がせ釣り／捕食急襲／水質育成

### 2. 水中背景画像を用意する（魚が写っていない空の水中）
3画面（左・中央・右縦長）または1画面の水中背景画像を用意します。

```bash
python3 tools/prepare_backdrops.py \
  --id myriver \
  --left path/to/left.jpg \
  --center path/to/center.jpg \
  --right path/to/vertical_right.jpg \
  --out web/assets
```

`prepare_backdrops.py` は 3 枚の水の色温度（LAB 色空間）を自動で揃えて `web/assets/<id>_{spock,scotty,picard}.webp` を生成します。

### 3. 3D モデル（`.glb`）または 2.5D 透過スプライトを用意する

#### A. フル 360° 3D モデル（`.glb`・推奨）
`web/assets/models/<species>.glb` を置き、`web/renderer.js` の `MODELS_3D` に 1 行追加するだけで WebGL2 のフル 3D 描画＋GPU 脊椎・ヒレ変形が自動的に有効になります（`.glb` が未配置の種は自動で 2.5D 写真メッシュにフォールバックします）。

**`.glb` の標準座標規約（glTF 2.0・非圧縮・単一メッシュ推奨）**:
- **向き**: 頭／口先が `+X (+0.5)`、尾びれが `-X (-0.5)`、全長 `1.0` 単位に正規化
- **上下・左右**: 背側が `+Y`、腹側が `-Y`、右側面が `+Z`
- **ポリゴン数目安**: 主役・大型種 `12,000〜20,000 tris`（テクスチャ `1024px` JPEG）、小型群泳種 `6,000〜8,000 tris`（`512px` JPEG）
- **PBR テクスチャ**: `baseColorTexture`、`normalTexture`、`metallicRoughnessTexture / occlusionTexture`（すべて GLB 内に埋め込み）

#### B. 2.5D 透過スプライト（`.png`・軽量フォールバック／毛鉤など）
真横（**右向き**）・白背景（`#FFFFFF`）の写真から、付属の OpenCV デフリンジ抽出スクリプトで白縁ゼロの透過 PNG を作成できます：

```bash
python3 tools/extract_fish_sprites.py \
  '{"ayu": {"src": "raw/ayu_right.jpg"}, "amago": {"src": "raw/amago_right.jpg"}}' \
  web/assets/fish \
  preview_sheet.jpg
```

### 4. `src/aquarium_server.cpp` と `web/renderer.js` に登録する
- **`src/aquarium_server.cpp`**: 新しい `habitat` ID、種別カタログ（サイズ・水深帯・遊泳速度・群泳設定）、釣り／生態イベントを登録。
- **`web/renderer.js`**:
  - `HABITATS` / `WATER` / `SCENERY`: 背景アセット・Beer-Lambert 吸収色・流れ方向・水面／水草／岩マスクを登録。
  - `SPECIES` / `MODELS_3D`: 泳法モード（`CARANGIFORM` 硬骨魚 / `RAJIFORM` エイ・マンタ / `CHELONIAN` ウミガメ / `CEPHALOPOD` イカ・アンモナイト / `CETACEAN` クジラ・イルカ / `PLESIOSAUR` 4ヒレ首長竜）とヒレ根元・光沢・凹凸強度を 1 行登録。
- **`web/index.html` / `web/app.js`**: 上部 Liquid Glass バーのフィールド切替ボタンを追加。

### 5. ビルド＆確認して PR を出す
```bash
make server
node --check web/audio.js web/renderer.js web/app.js
./start.sh --browser
```

- ご自身で撮影・生成・権利処理済みの素材のみコミットしてください。
- PR にはぜひ動作スクリーンショット（または正面ターン確認画像）を 1〜2 枚貼ってください！
