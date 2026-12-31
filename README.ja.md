<h1 align="center">
  <a href="https://traxis.zeadix.com/ja/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="apps/web/src/brand/traxis-dark.svg">
      <img src="apps/web/src/brand/traxis-light.svg" width="244" alt="traxis">
    </picture>
  </a>
</h1>

[English](README.md)　·　[简体中文](README.zh-CN.md)　·　[Deutsch](README.de.md)　·　**日本語**

**すべてのセンサーを一つのタイムラインで。** traxis は車両、ロボット、航空機、船舶のためのオープンソースのデータ可視化ツールです。カメラ映像、3D 点群、制御信号を同期再生し、異常が起きた瞬間をコマ単位で調べられます。

[MIT ライセンス、商用利用も無料](LICENSE)　·　Windows / Linux / macOS (Intel x64)

## [デスクトップ版をダウンロード](https://traxis.zeadix.com/ja/download/)

**インストーラーとポータブル版**

| Windows x64 / ARM64 | macOS Intel x64 | Linux x64 / ARM64 |
| --- | --- | --- |
| EXE · MSI (x64) · ZIP | DMG · ZIP | DEB · RPM · AppImage |

0.3.4 以降、macOS 版の配布と更新は Intel Mac のみが対象です。Apple シリコン向けネイティブ版と Universal 版の配布は終了しました。Apple シリコン搭載の Mac では[ブラウザ版](https://traxis.zeadix.com/app/?lang=ja)をご利用ください。

デスクトップアプリで複数カメラの走行サンプルを開き、14 秒の前方映像で歩行者を選ぶと点群でも同じ対象を確認できます。

[公式サイト](https://traxis.zeadix.com/ja/)　·　[ブラウザで試す](https://traxis.zeadix.com/app/?lang=ja&sample=fusion)　·　[全サンプル](https://traxis.zeadix.com/ja/examples/)　·　[ダウンロード](https://traxis.zeadix.com/ja/download/)　·　[チュートリアル](https://traxis.zeadix.com/docs/ja/guide/learn.html)

[![マルチカメラ走行の 14 秒地点。機能パネルの一覧、街路の 3D 点群、カメラ 4 台の映像、ステアリング、車速グラフ](docs/images/projects/fusion.webp)](https://traxis.zeadix.com/app/?sample=fusion&t=14&lang=ja&skin=cloud&theme=light)

[運転支援と駐車](#運転支援と駐車) · [ライトテーマ](#ライトテーマ) · [主な機能](#主な機能) · [プロジェクト集](#プロジェクト集) · [ローカル開発](#ローカル開発) · [ビルドとパッケージ作成](#ビルドとパッケージ作成) · [テスト](#テスト) · [基本操作](#基本操作) · [拡張機能](#拡張機能)

## 0.3.4 · 運転支援と駐車の記録を検証する

[手動介入の 16 秒地点](https://traxis.zeadix.com/app/?sample=takeover&t=16&lang=ja)を開きます。13 秒でシステムが運転の引き継ぎを要求し、16 秒で運転者がハンドルを切り、19 秒でブレーキを踏みます。操舵介入の横にある再生ボタンで前後 5 秒ずつを確認し、イベントを種類で絞り込んで JSON に書き出せます。

- **5 つの 3D サンプル**　APA 自動駐車、HAVP メモリー駐車、高速道路 NOA、市街地 NOA、手動介入に、それぞれ 2 種類のレイアウトと 3 つの注目時点があります。どちらのレイアウトでも、3D シーンと運転モード、操舵角を見比べられます。
- **信号の割り当てを再利用**　メッセージ型で Autoware、Apollo、独自の信号を区別します。フィールドのパスと列挙値の対応をレイアウトに保存し、ほかの運転支援パネルに適用したり、JSON で共有したりできます。
- **機器別の計器表示**　車両の進路と操舵角、ロボットの関節角と足先の接地、航空機の操縦入力と姿勢、船舶の舵角と左右の推進器の回転数を見比べられます。
- **左側からパネルを追加**　サンプルを開くと、左側の「機能パネル」「トピック」「レイアウト」のうち、先頭の「機能パネル」が選択されます。空のワークスペースではパネル一覧とレイアウト一覧が同時に開きます。

[収録から検証レポートまで ↗](https://traxis.zeadix.com/docs/ja/guide/toolchain.html) · [CLI](docs-site/reference/cli/index.md) · [Python SDK](crates/xvdata-py/README.md)

## ライトテーマ

画像をクリックすると、同じサンプル、レイアウト、テーマを日本語で開きます。スクリーンショットは英語表示で統一しています。

| 操舵と車線変更 | 四足ロボットによる点検 |
| --- | --- |
| [![操舵と車線変更 — Cockpit · ハンドル操作と前輪の舵角を比較。](docs/images/projects/steering-light.webp)](https://traxis.zeadix.com/app/?sample=steering&t=11.95&lang=ja&skin=cockpit&theme=light) | [![四足ロボットによる点検 — Paper · 足先の位置と支持多角形を確認。](docs/images/projects/quadruped-light.webp)](https://traxis.zeadix.com/app/?sample=quadruped&t=12.08&lang=ja&skin=paper&theme=light&layout=demo:quadruped:1) |
| Cockpit · ハンドル操作と前輪の舵角を比較。 [原寸](docs/images/projects/steering-light.webp) | Paper · 足先の位置と支持多角形を確認。 [原寸](docs/images/projects/quadruped-light.webp) |

| クアッドコプター測量 | ロボットアームの力制御 |
| --- | --- |
| [![クアッドコプター測量 — Cloud · 帰還時の視野と高度の変化を追跡。](docs/images/projects/quad-flight-light.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&t=24&lang=ja&skin=cloud&theme=light) | [![ロボットアームの力制御 — Studio · 関節の動きと手先にかかる力を確認。](docs/images/projects/force-light.webp)](https://traxis.zeadix.com/app/?sample=force&t=12.48&lang=ja&skin=studio&theme=light&layout=demo:force:1) |
| Cloud · 帰還時の視野と高度の変化を追跡。 [原寸](docs/images/projects/quad-flight-light.webp) | Studio · 関節の動きと手先にかかる力を確認。 [原寸](docs/images/projects/force-light.webp) |

## 主な機能

- **大容量データのオンライン再生。** シーク先に必要な XVP のブロックと映像を HTTP Range で優先取得し、次の区間を先読みします。 [再生性能](https://traxis.zeadix.com/ja/performance/)
- **イベントの追跡。** MCAP をドロップし、カメラへの投影、3D 物体、生メッセージを照合。グラフ上で区間を選び、繰り返し再生できます。 [信号解析](https://traxis.zeadix.com/docs/ja/guide/panels/signals.html)
- **ワークスペースのカスタマイズ。** 分割やタブ化、トピックからの自動配置、JSON 共有に対応。4 種のスキンに明暗モードがあり、表示言語は 5 種類です。 [71 種のレイアウト](https://traxis.zeadix.com/ja/templates/)
- **リモート収録。** ビューアーから Linux 端末の収録、分割、ダウンロードを操作。MCAP の一括変換にも対応します。 [ツール](https://traxis.zeadix.com/docs/ja/guide/toolchain.html)
- **ツール連携。** API v3 でパネル、ウィンドウ、メニューを追加できます。自分のサイトにビューアーを埋め込むこともできます。 [拡張ガイド](https://traxis.zeadix.com/docs/ja/guide/extend.html)

### 3D モデルの切り替え

3D パネルの立方体アイコンから、記録内のモデル、15 種類の内蔵モデル、インストール済みのパック、ローカル GLB を選択できます。プレビューをドラッグして向きを確認してから適用します。元の記録は変更されません。

追加の機器は TF フレームまたは姿勢トピックに関連付けます。特定のモデルだけを差し替える場合は、トピック、エンティティ ID、0 から始まるインデックスを指定します。11 個の追加パックには 12 種類のモデルがあり、インストール後はオフラインで使えます。パックのバージョンはレイアウトに保存されます。ローカル GLB は通常、現在のセッションでのみ使用されます。必要に応じてこの端末にコピーを保存し、後から削除できます。再度開くときにハッシュを検証します。関節を動かすには URDF と関節データを使います。

### 街路の LiDAR 点群を拡大

[![市街地のLiDAR点群 — 反射強度で色分けした街路の点群](docs/images/projects/lidar.webp)](https://traxis.zeadix.com/app/?sample=lidar&t=3&lang=ja&skin=cockpit&theme=dark)

## プロジェクト集

リンク付きの画像 42 枚で、合成データを使った 34 件のプロジェクトを 7 グループに分けて紹介します。画像を選ぶとサンプルが、パネル名を選ぶと操作ガイドが開きます。

[センサーと ROS](#センサーと-ros) · [車両とエネルギー](#車両とエネルギー) · [ロボットアームと触覚](#ロボットアームと触覚) · [脚式ロボットとヒューマノイド](#脚式ロボットとヒューマノイド) · [移動台車と荷重](#移動台車と荷重) · [航空機と飛行制御](#航空機と飛行制御) · [船舶とソナー](#船舶とソナー)

### センサーと ROS

| マルチカメラ走行 | 市街地のLiDAR点群 |
| --- | --- |
| [![マルチカメラ走行 — 対向バスを画像と点群の両方で特定。](docs/images/projects/fusion-alt.webp)](https://traxis.zeadix.com/app/?sample=fusion&lang=ja&skin=studio&theme=light&t=24&layout=demo:fusion:1) | [![市街地のLiDAR点群 — 高さで色分けし、停車した時点に移動。](docs/images/projects/lidar-alt.webp)](https://traxis.zeadix.com/app/?sample=lidar&lang=ja&skin=cloud&theme=light&t=14&layout=demo:lidar:1) |
| 対向バスを画像と点群の両方で特定。 [画像](https://traxis.zeadix.com/docs/ja/guide/panels/image.html) · [原寸](docs/images/projects/fusion-alt.webp) | 高さで色分けし、停車した時点に移動。 [3D シーン](https://traxis.zeadix.com/docs/ja/guide/panels/scene3d.html) · [原寸](docs/images/projects/lidar-alt.webp) |

| ROS 2 混在データ | モバイルナビゲーション |
| --- | --- |
| [![ROS 2 混在データ — レーザースキャンの元のメッセージを確認。](docs/images/projects/misc-ros2.webp)](https://traxis.zeadix.com/app/?sample=misc-ros2&lang=ja&skin=studio&theme=light&panel=topicGraph) | [![モバイルナビゲーション — 計画経路とオドメトリを比較。](docs/images/projects/amr.webp)](https://traxis.zeadix.com/app/?sample=amr&lang=ja&skin=studio&theme=light&t=8) |
| レーザースキャンの元のメッセージを確認。 [トピックグラフ](https://traxis.zeadix.com/docs/ja/guide/panels/topicGraph.html) · [生データ](https://traxis.zeadix.com/docs/ja/guide/panels/raw.html) · [原寸](docs/images/projects/misc-ros2.webp) | 計画経路とオドメトリを比較。 [ロボットナビゲーション](https://traxis.zeadix.com/docs/ja/guide/panels/navigation.html) · [原寸](docs/images/projects/amr.webp) |

### 車両とエネルギー

| APA 自動駐車 | HAVP メモリー駐車 |
| --- | --- |
| [![APA 自動駐車 · 17.5 s](docs/images/projects/apa.webp)](https://traxis.zeadix.com/app/?sample=apa&lang=ja&skin=studio&theme=light&t=17.5) | [![HAVP メモリー駐車 · 22 s](docs/images/projects/havp.webp)](https://traxis.zeadix.com/app/?sample=havp&lang=ja&skin=cloud&theme=dark&t=22) |
| 17.5 秒 · 駐車を進捗 42% で中断させた障害物を探します。 [駐車支援](https://traxis.zeadix.com/docs/ja/guide/panels/driveParking.html) · [原寸](docs/images/projects/apa.webp) | 22 秒 · 後退時に誰が操舵と速度を制御しているか確認します。 [運転モード](https://traxis.zeadix.com/docs/ja/guide/panels/driveMode.html) · [原寸](docs/images/projects/havp.webp) |

| 高速道路 NOA | 市街地 NOA |
| --- | --- |
| [![高速道路 NOA · 10.5 s](docs/images/projects/highway-noa.webp)](https://traxis.zeadix.com/app/?sample=highway-noa&lang=ja&skin=cockpit&theme=dark&t=10.5) | [![市街地 NOA · 13 s](docs/images/projects/urban-noa.webp)](https://traxis.zeadix.com/app/?sample=urban-noa&lang=ja&skin=paper&theme=light&t=13) |
| 10.5 秒 · 自動車線変更（ALC）の状態を 3D 表示と照合します。 [運転支援機能](https://traxis.zeadix.com/docs/ja/guide/panels/driveFunctions.html) · [原寸](docs/images/projects/highway-noa.webp) | 13 秒 · 11 秒の警報と 12 秒の制動を確認します。 [運転タイムライン](https://traxis.zeadix.com/docs/ja/guide/panels/driveTimeline.html) · [原寸](docs/images/projects/urban-noa.webp) |

| 手動介入 | 車両の GPS 復旧 |
| --- | --- |
| [![手動介入 · 16 s](docs/images/projects/takeover.webp)](https://traxis.zeadix.com/app/?sample=takeover&lang=ja&skin=studio&theme=light&t=16) | [![車両の GPS 復旧 · 23 s](docs/images/projects/gps-recovery.webp)](https://traxis.zeadix.com/app/?sample=gps-recovery&lang=ja&skin=cloud&theme=dark&t=23) |
| 16 秒 · 引き継ぎ要求から操舵介入までの時間を測ります。 [運転交代と異常](https://traxis.zeadix.com/docs/ja/guide/panels/driveEvents.html) · [原寸](docs/images/projects/takeover.webp) | 23 秒 · GPS 復旧後の軌跡と操舵を照合します。 [地図](https://traxis.zeadix.com/docs/ja/guide/panels/map.html) · [原寸](docs/images/projects/gps-recovery.webp) |

| 市街地での緊急ブレーキ | オートバイの旋回 |
| --- | --- |
| [![市街地での緊急ブレーキ — 車間距離が縮まると、いつ制動が始まるか。](docs/images/projects/aeb.webp)](https://traxis.zeadix.com/app/?sample=aeb&t=19.6&lang=ja&skin=cockpit&theme=dark) | [![オートバイの旋回 — バンク角と前後輪の回転数を比較。](docs/images/projects/motorcycle.webp)](https://traxis.zeadix.com/app/?sample=motorcycle&t=11.95&lang=ja&skin=cloud&theme=light) |
| 車間距離が縮まると、いつ制動が始まるか。 [運転支援](https://traxis.zeadix.com/docs/ja/guide/panels/demoAssist.html) · [原寸](docs/images/projects/aeb.webp) | バンク角と前後輪の回転数を比較。 [コックピット](https://traxis.zeadix.com/docs/ja/guide/panels/demoCockpit.html) · [車両状態](https://traxis.zeadix.com/docs/ja/guide/panels/demoWheels.html) · [原寸](docs/images/projects/motorcycle.webp) |

| 回生ブレーキ | CAN バスのデコード |
| --- | --- |
| [![回生ブレーキ — 電力の流れと全 96 セルの状態を確認。](docs/images/projects/regen.webp)](https://traxis.zeadix.com/app/?sample=regen&t=19.8&lang=ja&skin=paper&theme=light) | [![CAN バスのデコード — 生のバイト列とデコードした信号を照合。](docs/images/projects/can.webp)](https://traxis.zeadix.com/app/?sample=can&t=19.6&lang=ja&skin=studio&theme=dark) |
| 電力の流れと全 96 セルの状態を確認。 [バッテリー電力](https://traxis.zeadix.com/docs/ja/guide/panels/demoPower.html) · [セル](https://traxis.zeadix.com/docs/ja/guide/panels/demoCells.html) · [原寸](docs/images/projects/regen.webp) | 生のバイト列とデコードした信号を照合。 [CAN フレーム](https://traxis.zeadix.com/docs/ja/guide/panels/demoBus.html) · [DBC デコーダー](https://traxis.zeadix.com/docs/ja/guide/panels/demoDbc.html) · [原寸](docs/images/projects/can.webp) |

### ロボットアームと触覚

| ビジョンガイド型把持 | 6軸ロボットアーム |
| --- | --- |
| [![ビジョンガイド型把持 — グリッパーが閉じる瞬間を手首カメラで確認。](docs/images/projects/grasp.webp)](https://traxis.zeadix.com/app/?sample=grasp&lang=ja&skin=cloud&theme=light&t=6) | [![6軸ロボットアーム — 関節の可動限界と手先姿勢を確認。](docs/images/projects/arm.webp)](https://traxis.zeadix.com/app/?sample=arm&lang=ja&skin=cockpit&theme=light&t=7) |
| グリッパーが閉じる瞬間を手首カメラで確認。 [カメラ一覧](https://traxis.zeadix.com/docs/ja/guide/panels/wall.html) · [グリッパー](https://traxis.zeadix.com/docs/ja/guide/panels/gripper.html) · [エピソード](https://traxis.zeadix.com/docs/ja/guide/panels/episode.html) · [原寸](docs/images/projects/grasp.webp) | 関節の可動限界と手先姿勢を確認。 [関節追従](https://traxis.zeadix.com/docs/ja/guide/panels/jointplot.html) · [ツール姿勢](https://traxis.zeadix.com/docs/ja/guide/panels/endpose.html) · [原寸](docs/images/projects/arm.webp) |

| ロボットアームの力制御 | 移動マニピュレーション |
| --- | --- |
| [![ロボットアームの力制御 — 接触時の 6 軸の力とモーメントを追跡。](docs/images/projects/force.webp)](https://traxis.zeadix.com/app/?sample=force&t=18.32&lang=ja&skin=paper&theme=light) | [![移動マニピュレーション — 台車が動く間の手先軌跡を追跡。](docs/images/projects/mobile-pick.webp)](https://traxis.zeadix.com/app/?sample=mobile-pick&t=12&lang=ja&skin=cloud&theme=light) |
| 接触時の 6 軸の力とモーメントを追跡。 [関節運動](https://traxis.zeadix.com/docs/ja/guide/panels/demoJointCurve.html) · [原寸](docs/images/projects/force.webp) | 台車が動く間の手先軌跡を追跡。 [移動マニピュレーション](https://traxis.zeadix.com/docs/ja/guide/panels/proR8.html) · [原寸](docs/images/projects/mobile-pick.webp) |

| 双腕ロボットの受け渡し | 双腕ロボットの受け渡し |
| --- | --- |
| [![双腕ロボットの受け渡し — 各指先の圧力をヒートマップで確認。](docs/images/projects/bimanual-alt.webp)](https://traxis.zeadix.com/app/?sample=bimanual&lang=ja&skin=cloud&theme=light&t=4&layout=demo:bimanual:1) | [![双腕ロボットの受け渡し — 受け渡し時の両手の位置を比較。](docs/images/projects/bimanual.webp)](https://traxis.zeadix.com/app/?sample=bimanual&t=12&lang=ja&skin=cockpit&theme=dark) |
| 各指先の圧力をヒートマップで確認。 [ハンドと触覚](https://traxis.zeadix.com/docs/ja/guide/panels/proR7.html) · [原寸](docs/images/projects/bimanual-alt.webp) | 受け渡し時の両手の位置を比較。 [双腕協調](https://traxis.zeadix.com/docs/ja/guide/panels/proR6.html) · [原寸](docs/images/projects/bimanual.webp) |

### 脚式ロボットとヒューマノイド

| 四足ロボットによる点検 | 二足ロボットの重心移動 |
| --- | --- |
| [![四足ロボットによる点検 — どの足が荷重を支えているか。](docs/images/projects/quadruped.webp)](https://traxis.zeadix.com/app/?sample=quadruped&t=12.08&lang=ja&skin=cloud&theme=dark) | [![二足ロボットの重心移動 — 片足支持期の左右の床反力を比較。](docs/images/projects/biped.webp)](https://traxis.zeadix.com/app/?sample=biped&t=12.5&lang=ja&skin=studio&theme=light) |
| どの足が荷重を支えているか。 [足先の接地](https://traxis.zeadix.com/docs/ja/guide/panels/proR1.html) · [原寸](docs/images/projects/quadruped.webp) | 片足支持期の左右の床反力を比較。 [支持とバランス](https://traxis.zeadix.com/docs/ja/guide/panels/proR4.html) · [原寸](docs/images/projects/biped.webp) |

| 六脚歩行 | ヒューマノイドとデュアルアーム |
| --- | --- |
| [![六脚歩行 — 中央の脚の計測が再開する瞬間を確認。](docs/images/projects/hexapod.webp)](https://traxis.zeadix.com/app/?sample=hexapod&lang=ja&skin=paper&theme=light&t=14) | [![ヒューマノイドとデュアルアーム — 両手の軌跡と全身の関節状態を比較。](docs/images/projects/humanoid.webp)](https://traxis.zeadix.com/app/?sample=humanoid&lang=ja&skin=paper&theme=light&t=7) |
| 中央の脚の計測が再開する瞬間を確認。 [アクチュエーター](https://traxis.zeadix.com/docs/ja/guide/panels/proC2.html) · [原寸](docs/images/projects/hexapod.webp) | 両手の軌跡と全身の関節状態を比較。 [ツール軌跡](https://traxis.zeadix.com/docs/ja/guide/panels/toolpath.html) · [姿勢とバランス](https://traxis.zeadix.com/docs/ja/guide/panels/robotstate.html) · [原寸](docs/images/projects/humanoid.webp) |

### 移動台車と荷重

| 車輪脚ロボットの障害物走破 | クローラーの登坂 |
| --- | --- |
| [![車輪脚ロボットの障害物走破 — 障害物を越える各車輪の動きを確認。](docs/images/projects/wheel-leg.webp)](https://traxis.zeadix.com/app/?sample=wheel-leg&lang=ja&skin=studio&theme=light&t=12.08) | [![クローラーの登坂 — 登坂時の左右の駆動負荷を比較。](docs/images/projects/tracked.webp)](https://traxis.zeadix.com/app/?sample=tracked&lang=ja&skin=cockpit&theme=light&t=12.08) |
| 障害物を越える各車輪の動きを確認。 [車輪と脚の動き](https://traxis.zeadix.com/docs/ja/guide/panels/proR5.html) · [原寸](docs/images/projects/wheel-leg.webp) | 登坂時の左右の駆動負荷を比較。 [アクチュエーター](https://traxis.zeadix.com/docs/ja/guide/panels/proC2.html) · [原寸](docs/images/projects/tracked.webp) |

| 全方向移動台車 | 四足ロボットの荷重移動 |
| --- | --- |
| [![全方向移動台車 — 横移動中の姿勢と速度を確認。](docs/images/projects/omni.webp)](https://traxis.zeadix.com/app/?sample=omni&t=11&lang=ja&skin=paper&theme=dark) | [![四足ロボットの荷重移動 — 左前足への荷重の偏りを確認。](docs/images/projects/quad-load.webp)](https://traxis.zeadix.com/app/?sample=quad-load&lang=ja&skin=cloud&theme=light&t=13) |
| 横移動中の姿勢と速度を確認。 [ベースパス](https://traxis.zeadix.com/docs/ja/guide/panels/demoPath.html) · [姿勢](https://traxis.zeadix.com/docs/ja/guide/panels/demoImu.html) · [原寸](docs/images/projects/omni.webp) | 左前足への荷重の偏りを確認。 [足先の接地](https://traxis.zeadix.com/docs/ja/guide/panels/proR1.html) · [グラフ](https://traxis.zeadix.com/docs/ja/guide/panels/plot.html) · [原寸](docs/images/projects/quad-load.webp) |

### 航空機と飛行制御

| クアッドコプター測量 | クアッドコプター測量 |
| --- | --- |
| [![クアッドコプター測量 — ウェイポイントで旋回中のジンバル角を確認。](docs/images/projects/quad-flight.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&t=14&lang=ja&skin=studio&theme=dark) | [![クアッドコプター測量 — スティック入力と各モーターの回転数を比較。](docs/images/projects/quad-flight-alt.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&lang=ja&skin=cockpit&theme=light&t=14&layout=demo:quad-flight:1) |
| ウェイポイントで旋回中のジンバル角を確認。 [飛行計器](https://traxis.zeadix.com/docs/ja/guide/panels/proA1.html) · [ジンバルと視野角](https://traxis.zeadix.com/docs/ja/guide/panels/proA4.html) · [原寸](docs/images/projects/quad-flight.webp) | スティック入力と各モーターの回転数を比較。 [RC 入力](https://traxis.zeadix.com/docs/ja/guide/panels/proC3.html) · [飛行イベント](https://traxis.zeadix.com/docs/ja/guide/panels/proA3.html) · [原寸](docs/images/projects/quad-flight-alt.webp) |

| ドローンの横風補正 | 固定翼機の飛行 |
| --- | --- |
| [![ドローンの横風補正 — 横風による航路のずれとロール角を確認。](docs/images/projects/gust-flight.webp)](https://traxis.zeadix.com/app/?sample=gust-flight&t=15&lang=ja&skin=cockpit&theme=light) | [![固定翼機の飛行 — 旋回中の高度と飛行軌跡を比較。](docs/images/projects/fixed-wing.webp)](https://traxis.zeadix.com/app/?sample=fixed-wing&t=14&lang=ja&skin=cloud&theme=light) |
| 横風による航路のずれとロール角を確認。 [風](https://traxis.zeadix.com/docs/ja/guide/panels/proC4.html) · [地図](https://traxis.zeadix.com/docs/ja/guide/panels/map.html) · [原寸](docs/images/projects/gust-flight.webp) | 旋回中の高度と飛行軌跡を比較。 [経路と高度](https://traxis.zeadix.com/docs/ja/guide/panels/proA2.html) · [原寸](docs/images/projects/fixed-wing.webp) |

### 船舶とソナー

| 双胴船による測量 | 双胴船による測量 |
| --- | --- |
| [![双胴船による測量 — 転舵中の船首方位と水深を追跡。](docs/images/projects/usv.webp)](https://traxis.zeadix.com/app/?sample=usv&t=13&lang=ja&skin=studio&theme=dark) | [![双胴船による測量 — 左舷と右舷の推力指令を比較。](docs/images/projects/usv-alt.webp)](https://traxis.zeadix.com/app/?sample=usv&lang=ja&skin=cloud&theme=light&t=13&layout=demo:usv:1) |
| 転舵中の船首方位と水深を追跡。 [船橋](https://traxis.zeadix.com/docs/ja/guide/panels/proM1.html) · [原寸](docs/images/projects/usv.webp) | 左舷と右舷の推力指令を比較。 [操舵と推進](https://traxis.zeadix.com/docs/ja/guide/panels/proM2.html) · [RC 入力](https://traxis.zeadix.com/docs/ja/guide/panels/proC3.html) · [原寸](docs/images/projects/usv-alt.webp) |

| 港内での行き会い | 測量船の浅瀬通過 |
| --- | --- |
| [![港内での行き会い — 周辺の船舶との距離を確認。](docs/images/projects/harbor-ais.webp)](https://traxis.zeadix.com/app/?sample=harbor-ais&t=15&lang=ja&skin=cloud&theme=light) | [![測量船の浅瀬通過 — ソナーの反射と水深プロファイルを照合。](docs/images/projects/shoal.webp)](https://traxis.zeadix.com/app/?sample=shoal&t=15&lang=ja&skin=cloud&theme=dark) |
| 周辺の船舶との距離を確認。 [AIS 船舶接近](https://traxis.zeadix.com/docs/ja/guide/panels/proM3.html) · [原寸](docs/images/projects/harbor-ais.webp) | ソナーの反射と水深プロファイルを照合。 [ソナー](https://traxis.zeadix.com/docs/ja/guide/panels/proM5.html) · [水深プロファイル](https://traxis.zeadix.com/docs/ja/guide/panels/proM4.html) · [原寸](docs/images/projects/shoal.webp) |

## ローカル開発

> **[最新版のデスクトップアプリをダウンロード](https://traxis.zeadix.com/ja/download/)** ソースから実行、パッケージ作成ができます。ローカルビルドでは既定でオンライン更新が無効です。高密度点群と原解像度の映像 9 系統を同時再生すると、負荷によっては目標更新頻度を下回ります。[測定条件](docs/dev-plan.md)

### Web ビューアー

Node.js 22.18 以上と pnpm 10 を使います。ビルド済みの WASM を同梱しているので Rust やバックエンドは不要です。リポジトリのルートから Bash で実行します。開発サーバーは別のターミナルで起動し、`Ctrl+C` で停止します。

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
python3 scripts/restore-fixtures.py
pnpm --dir apps/web dev --port 5183 --strictPort
```

[ビューアー](http://localhost:5183/?lang=ja) · [手動介入](http://localhost:5183/?sample=takeover&t=16&lang=ja) · [マルチカメラ走行](http://localhost:5183/?lang=ja&sample=fusion) · [市街地のLiDAR点群](http://localhost:5183/?lang=ja&sample=lidar) · [映像デコード](http://localhost:5183/?lang=ja&pkg=/samples/drive)

デスクトップ版とブラウザーテストはポート 5183 を使います。非公開の XVP は `apps/web/.dev-samples/my-drive/` に置き、`?pkg=/my-drive` で開きます。開発・プレビューサーバーから読み取れるため、外部公開は避け、`public/` には置かないでください。

### 公式サイトと Cloudflare Pages

[公式サイト単体](http://127.0.0.1:5192/)は `pnpm --dir website dev` で起動します。ビューアー、サンプル、チュートリアルを含むプレビューには次のビルドが必要です。

```sh
test -d website || git clone https://github.com/zeadix/traxis-website.git website
pnpm install --frozen-lockfile
pnpm --dir website build
pnpm --dir website preview
```

[ローカルプレビュー](http://127.0.0.1:5194/ja/) · [Pages 設定](https://github.com/zeadix/traxis-website)

言語メニューで手動切り替えと自動選択ができます。言語プレフィックスがない URL では、言語パラメーター、保存した選択、IP アドレスの地域、ブラウザーの優先言語の順で判定し、該当しなければ英語で表示します。

### Rust CLI とライブ中継

安定版 Rust をインストールします。CLI の名前は従来の `xvdata` です。パッケージを確認し、WebSocket ソースに中継エージェントを接続します。

```sh
cargo run --locked -p xv-cli -- --help
cargo run --locked -p xv-cli -- inspect apps/web/public/samples/drive
```

```sh
cargo run --release --locked -p xvp-agent -- --connect ws://127.0.0.1:9097 --serve 127.0.0.1:9120
```

### デスクトップ開発

Debian または Ubuntu では先に次の依存パッケージを導入します。他の環境では[デスクトップ版チェックリスト](docs/desktop-release-checklist.md)を参照してください。

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf rpm file jq xvfb
```

```sh
pnpm install --frozen-lockfile
(cd apps/desktop && pnpm exec tauri dev)
```

### Rust 変更後の WASM 再ビルド

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --locked

pnpm --dir apps/web build:wasm
pnpm --dir apps/web check:wasm
```

## ビルドとパッケージ作成

`pnpm package` でデスクトップアプリをビルドします。[リリースワークフロー](.github/workflows/release.yml) は Windows、Intel Mac、Linux 向けインストーラー、ポータブル版、署名付き更新を公開します。追加ツールはソースから個別にビルドできます。

```sh
pnpm package:desktop
pnpm package:desktop --bundles deb
pnpm package:cli
pnpm package:agent
pnpm package:sdk
pnpm package:verify
pnpm package
```

デスクトップインストーラーは `target/release/bundle/`、その他のパッケージは `target/packages/` に出力します。`CARGO_TARGET_DIR` で出力先のルートを変更できます。公式サイトは `pnpm --dir website build` で個別に作成します。

### Web 版のビルドとプレビュー

```sh
pnpm --dir apps/web check:wasm
pnpm --dir apps/web build
mkdir -p target/packages
pnpm --dir apps/web preview --host 127.0.0.1 --port 5297 --strictPort
```

[プレビュー](http://127.0.0.1:5297/?pkg=/samples/drive&lang=ja) · [静的配信と HTTP Range](deploy/README.md)


### CLI アーカイブと動作確認

```sh
cargo build --release --locked -p xv-cli
target/release/xvdata --version
```

```sh
host=$(rustc -vV | awk '/^host:/ {print $2}')
version=$(target/release/xvdata --version | awk '{print $2}')
archive=$(bash packaging/make-cli-archive.sh "$host" target/release/xvdata "$version" "$PWD/target/packages")
echo "$archive"

smoke=$(mktemp -d)
tar -xf "$archive" -C "$smoke"
bash packaging/smoke-cli.sh "$smoke/xvdata-$version-$host/xvdata" "$version"
```

### デスクトップ版のインストーラーと更新

```sh
pnpm package:desktop
```

スタート画面右下の「traxis について」またはワークスペース右上のバージョン番号をクリックします。作者 [Kunpeng Wang](mailto:msr.rsm@qq.com) への連絡、メールアドレスのコピー、公式サイトや[ソースコード](https://github.com/zeadix/traxis)の閲覧、[問題の報告](https://github.com/zeadix/traxis/issues)ができます。[MIT ライセンス](LICENSE)の全文はオフラインでも確認できます。設定は右上の歯車から開きます。

Web 版は `version.json` を確認し、承認後に再読み込みします。デスクトップ版は更新元と公開鍵を設定すると毎日確認し、安定版とベータ版を選択できます。インストール前に署名を検証します。[パッケージ設定](packaging/README.md)

### Linux 端末での収録

解凍した `traxis-agent` ディレクトリで合成データによる動作確認を行い、対象の ROS 環境を読み込みます。2 番目の収録は 10 分または 4 GB ごとに分割します。

```sh
./traxis-agent record --source synthetic --seconds 5 -o ./sample
source /opt/ros/humble/setup.bash
./traxis-agent record --source ros2 --topics /tf,/tf_static,/odom --split-duration 10m --split-size 4GB -o ./captures
```

`record` または `manage` に `--compression zstd` を追加すると、記録するメッセージのブロックを可逆圧縮できます。既定値は `none` です。有効にする前に端末の CPU の余力とキューの長さを確認してください。映像のエンコード設定は変わりません。

カメラは既定で元のメッセージを保存します。デバイス録画でカメラごとに JPEG、H.264、HEVC を選び、解像度とフレームレートの上限を設定できます。元のメッセージも同時に保存できます。変換には端末側の FFmpeg が必要です。イベントは元の形式で記録され、事前記録の長さはメモリ容量に依存します。

HTTP 再生でキーフレームに一時停止すると、そのフレームに必要なページだけを取得します。ネイティブ変換で新しく作成した XVP では、同じ映像を中継する複数のトピックで検証済みの重複ページを共有できます。削減量は重複の割合に依存し、ビットレートと各トラックの独立性は維持されます。

可逆圧縮は `--compression fast`、`balanced`（既定）、`compact` から選べます。`--format bundle` を指定すると HTTP の範囲リクエストに対応した単一ファイルを出力します。

ビューアーから操作するには[エージェントガイド](crates/xvp-agent/README.md)に従ってトークン、Origin、ポートを設定し、`manage` を起動してデバイス収録を開きます。ROS 1、ROS 2、Foxglove WebSocket、rosbridge に対応。中断時は `./traxis-agent recover damaged -o recovered.xvp` で書き込み済みの完全なブロックを新規パッケージに復元します。

### 変換、検証、ダウンロード

プロセスが利用できる論理 CPU が 1 個または 2 個の場合、どちらのスクリプトも変換と検証の優先度を自動的に下げ、既定で 1 ファイルずつ処理します。再生により多くの CPU 時間を割り当てられますが、変換に時間がかかる場合があります。システムが優先度の自動変更を拒否した場合は警告を表示し、引き続き 1 ファイルずつ処理します。利用できる論理 CPU が 3 個以上の場合や個数が不明な場合は、現在の優先度を維持し、既定で最大 2 ファイルを並列処理します。

優先度を下げるには `--background`、現在の優先度を維持するには `--foreground` を指定します。両方を同時に指定することはできません。どちらの場合も `--jobs` で並列処理するファイル数を変更できます。出力品質と検証内容は変わりません。

```sh
./scripts/mcap-to-xvp.sh drive.mcap output.xvp
./scripts/batch-convert.sh ./recordings ./converted --jobs 2 --resume --report report.csv
./scripts/validate.sh output.xvp
python3 scripts/pull.py http://127.0.0.1:9121 RECORDING_ID downloaded.xvp
```

### ドキュメントと SDK

```sh
export XV_CLI="$PWD/target/release/xvdata"
pnpm --filter @xvdata/docs-site check
pnpm --filter @xvdata/docs-site build
pnpm --filter @xvdata/docs-site preview
```

wheel の作成前に Python 仮想環境を有効にします。最後のコマンドでビューアーと拡張ひな形をローカルにパッケージ化します。

```sh
python -m pip install 'maturin>=1.5,<2'
maturin develop --release -m crates/xvdata-py/Cargo.toml
maturin build --release -m crates/xvdata-py/Cargo.toml -o target/wheels
```

```sh
mkdir -p target/packages
pnpm --dir packages/viewer pack --pack-destination "$PWD/target/packages"
pnpm --dir packages/create-xvdata-extension pack --pack-destination "$PWD/target/packages"
```

## テスト

```sh
pnpm --dir apps/web test:unit
pnpm --dir apps/web check:i18n
pnpm --dir apps/web check:tokens
pnpm --dir apps/web check:contrast
pnpm --dir apps/web check:inline

cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --exclude xv-desktop
cargo test -p xv-desktop
```

ブラウザーテストの前にポート 5183 で開発サーバーを起動します。CSP の検証前に Web 版をビルドしてください。

```sh
pnpm --dir apps/web exec playwright install chromium
pnpm --dir apps/web check:devserver
pnpm --dir apps/web e2e
pnpm --dir apps/web e2e:list
pnpm --dir apps/web exec node e2e/launch.mjs
pnpm --dir apps/web exec node e2e/telemetry.mjs
pnpm --dir apps/web exec node e2e/workspace-shell.mjs
pnpm --dir apps/web exec node e2e/sidebar-docks.mjs
pnpm --dir apps/web exec node e2e/timeline-transport.mjs
pnpm --dir apps/web exec node e2e/project-layout.mjs
pnpm --dir apps/web exec node e2e/launch-directory.mjs
pnpm --dir apps/web exec node e2e/workbench-modes.mjs
pnpm --dir apps/web exec node e2e/panel-catalog.mjs
pnpm --dir apps/web exec node e2e/map.mjs
pnpm --dir apps/web e2e:all

pnpm --dir apps/web check:csp

XV_CSP_PORT=5289 pnpm --dir apps/web check:csp dist telemetry.mjs
```

保存済みの 9 系統再生ベンチマークをオフラインで再検証します。既知の未達項目があるため終了コードは 1 です。`failed` 列を確認してください。

```sh
node apps/web/scripts/check-nine.mjs --check docs/perf/2026-12-18/nine-retest
```

```sh
pnpm --dir website build
pnpm --dir website test
node apps/web/scripts/capture-portal.mjs --readme --check
```

## 基本操作

### スタート画面とレイアウト

スタート画面には合成データのプロジェクトが 47 件あります。35 件は必要に応じてブラウザーで生成し、11 件は既存のパッケージから読み込みます。カメラ再生では公開済みの単一 XVP ファイル 3 種に加え、ローカルで 9 × 1080p30 を選べます。カードから推奨レイアウトを、履歴から前回の下書きを開けます。`Esc` で作業画面に進み、ロゴで戻ります。表示言語は、ライトモードとダークモードを切り替えるボタンの右にある地球アイコンから選べます。

47 件のうち 41 件には機器や信号に応じた計器があり、残りの 6 件は ROS のメッセージや画像、空間データを確認するサンプルです。左側の「機能パネル」で表示を追加し、「トピック」で信号の出所を確認し、「レイアウト」で配置を切り替えます。画面のサイズを変えても、移動したウィンドウの位置や閉じた状態は維持されます。

「おすすめ」から追跡、A/B 比較、カメラ再生、異常診断を試せます。「機能別」で絞り込み、各カードの「演習ガイド」で注目シーンに移動して結果を確認できます。ガイドはタイムラインからも開けます。「操作演習」には収録、変換、マスキング、プライベートライブラリ検索など 8 項目があり、進捗は端末に保存されます。

ローカルでカメラを再生するには、リポジトリのルートで `cargo build --release -p xv-cli`、`python3 -B tests/synth/gen_stream.py --missing` の順に実行します。FFmpeg と Python の要件、AMR とロボットアームの新しい収録の生成手順は[合成データの説明](tests/synth/README.md)を参照してください。変換演習には Python の `mcap` をインストールし、`cargo build -p xv-cli`、`python3 scripts/practice.py convert` の順に実行します。

ウィンドウをドラッグして分割やタブ化ができます。ワークスペースをタブにまとめられるのは他のワークスペースとだけです。追加と複製はタブ横のボタンから操作します。テンプレートを編集すると個人用のコピーが作られます。レイアウト一覧で JSON を入出力し、`Ctrl+Z` で変更を取り消せます。

`Ctrl+K` でパネル、トピック、フィールドを検索できます。大文字小文字と前後の空白を無視するので、`VhStAtE` で `/vehicle/state` が見つかります。Enter で確定します。独自デバイスはパネル設定でフィールドを割り当て、単位を確認してください。倍率 `3.6` で m/s から km/h に換算できます。座標系名だけでは座標は変換されません。

[基本操作](https://traxis.zeadix.com/docs/ja/guide/basics.html) · [プロジェクト](https://traxis.zeadix.com/docs/ja/guide/projects.html) · [81 種類のパネルとツール](https://traxis.zeadix.com/ja/panels/)

<details>
<summary>全 47 プロジェクトのローカルリンク</summary>

| プロジェクト | 確認できる内容 |
| --- | --- |
| [横断歩道の追跡](http://localhost:5183/?sample=tracking&lang=ja) | 見失いと再捕捉・パネル連動 |
| [物体検出 A/B 比較](http://localhost:5183/?sample=regression&lang=ja) | 時刻合わせ・見逃しと誤検出 |
| [9 台のカメラ再生](http://localhost:5183/?sample=streaming&lang=ja) | H.264・点群ストリーム |
| [センサー異常の調査](http://localhost:5183/?sample=faults&lang=ja) | 時刻ずれ・欠損・測位不能 |
| [複数ファイルの連続再生](http://localhost:5183/?sample=sequence&lang=ja) | MCAP 3 区間・制動と欠損 |
| [車両の GPS 復旧](http://localhost:5183/?sample=gps-recovery&lang=ja) | 2 台の走行軌跡・経路偏差 |
| [プロトコルの生ログ](http://localhost:5183/?sample=protocols&lang=ja) | CAN + DBC · MAVLink · ULog · AIS |
| [モーターの映像と音](http://localhost:5183/?sample=acoustics&lang=ja) | 軸受の異音と振動 |
| [APA 自動駐車](http://localhost:5183/?sample=apa&lang=ja) | 駐車枠の選択 · 一時停止 · 再計画 |
| [HAVP メモリー駐車](http://localhost:5183/?sample=havp&lang=ja) | 位置推定 · 記憶経路 · 入庫 |
| [高速道路 NOA](http://localhost:5183/?sample=highway-noa&lang=ja) | 運転支援 · 車線変更 · 中央維持 |
| [市街地 NOA](http://localhost:5183/?sample=urban-noa&lang=ja) | 歩行者横断 · 制動 · 再発進 |
| [手動介入](http://localhost:5183/?sample=takeover&lang=ja) | 引継ぎ要求 · 操舵介入 · 制動 |
| [市街地での緊急ブレーキ](http://localhost:5183/?sample=aeb&lang=ja) | コックピット · ブレーキ応答 · AEB |
| [回生ブレーキ](http://localhost:5183/?sample=regen&lang=ja) | 96 セル · 電流 · モーター |
| [ロボットアームの力制御](http://localhost:5183/?sample=force&lang=ja) | 関節角度 · 手首の力とトルク |
| [CAN バスのデコード](http://localhost:5183/?sample=can&lang=ja) | 生フレーム · DBC · デコード済み信号 |
| [全方向移動台車](http://localhost:5183/?sample=omni&lang=ja) | 車輪速度 · 経路 · 姿勢 |
| [操舵と車線変更](http://localhost:5183/?sample=steering&lang=ja) | 操舵 · 目標値と実測値 · 車輪 |
| [オートバイの旋回](http://localhost:5183/?sample=motorcycle&lang=ja) | ハンドル · 傾斜角 · 前後輪 |
| [市街地のLiDAR点群](http://localhost:5183/?sample=lidar&lang=ja) | 10 Hz の模擬走行 · 反射強度と高さで色分け |
| [マルチカメラ走行](http://localhost:5183/?sample=fusion&lang=ja) | 4方向の同期映像 · 3D点群 · 物体の投影 |
| [複数映像のデコード](http://localhost:5183/?sample=drive&lang=ja) | 4系統のカラーバー · PointCloud2 · XVP |
| [6軸ロボットアーム](http://localhost:5183/?sample=arm&lang=ja) | ジョイント · トラッキングエラー · ツールポーズ |
| [モバイルナビゲーション](http://localhost:5183/?sample=amr&lang=ja) | グリッドマップ · プラン · オドメトリー |
| [ビジョンガイド型把持](http://localhost:5183/?sample=grasp&lang=ja) | カメラ · グリップパー · エピソード |
| [ヒューマノイドとデュアルアーム](http://localhost:5183/?sample=humanoid&lang=ja) | ツールパス · ジョイント · バランス |
| [ROS 2 混在データ](http://localhost:5183/?sample=misc-ros2&lang=ja) | レーザースキャン/パス/占領グリッド/ TF: 参照 2D 軌跡と 3D シーンパネル |
| [ROS2 単一ファイル束](http://localhost:5183/?sample=misc-ros2-bundle&lang=ja) | 同じ混合される ROS 1つのファイルとして2つのサンプル:単一の .xvp file はパッケージ全体です |
| [ROS マーカー](http://localhost:5183/?sample=markers-ros2&lang=ja) | MarkerArray すべての種類 + 車モデル |
| [ROS 2 イメージ](http://localhost:5183/?sample=images-ros2&lang=ja) | カラー画像と深度画像のスナップショット |
| [ROS 1 ポーズとメッセージ](http://localhost:5183/?sample=simple-ros1&lang=ja) | 3D 位置および見出し · ポーズスタンプ · 数字とテキスト |
| [ROS 2 メッセージ](http://localhost:5183/?sample=simple-ros2&lang=ja) | メッセージ構成 · 生データ |
| [四足ロボットによる点検](http://localhost:5183/?sample=quadruped&lang=ja) | 接地力 · 歩行タイミング |
| [車輪脚ロボットの障害物走破](http://localhost:5183/?sample=wheel-leg&lang=ja) | 走行 · 踏み出し · 着地 |
| [クローラーの登坂](http://localhost:5183/?sample=tracked&lang=ja) | 左右の駆動 · 姿勢 |
| [六脚歩行](http://localhost:5183/?sample=hexapod&lang=ja) | 支持パターン · 信号欠落 |
| [双腕ロボットの受け渡し](http://localhost:5183/?sample=bimanual&lang=ja) | ツール姿勢 · 触覚 |
| [移動マニピュレーション](http://localhost:5183/?sample=mobile-pick&lang=ja) | 台車の動き · ツール誤差 |
| [四足ロボットの荷重移動](http://localhost:5183/?sample=quad-load&lang=ja) | 左前脚の荷重 · バランス回復 |
| [二足ロボットの重心移動](http://localhost:5183/?sample=biped&lang=ja) | 支持脚の切り替え · 足裏荷重 |
| [クアッドコプター測量](http://localhost:5183/?sample=quad-flight&lang=ja) | 飛行計器 · ジンバル |
| [固定翼機の飛行](http://localhost:5183/?sample=fixed-wing&lang=ja) | 姿勢 · 対気速度 · 高度 |
| [双胴船による測量](http://localhost:5183/?sample=usv&lang=ja) | 操舵 · 双発推進 |
| [港内での行き会い](http://localhost:5183/?sample=harbor-ais&lang=ja) | AIS ターゲット · 履歴 |
| [ドローンの横風補正](http://localhost:5183/?sample=gust-flight&lang=ja) | 突風 · 横方向の偏差 |
| [測量船の浅瀬通過](http://localhost:5183/?sample=shoal&lang=ja) | マルチビームソナー · 減速 |

</details>

[中国語版の詳細な操作ガイド](README.zh-CN.md#启动页与项目布局)

### 運転支援と駐車

ローカルで [APA 自動駐車の 17.5 秒地点](http://localhost:5183/?sample=apa&lang=ja&t=17.5)を開き、俯瞰図と 3D で障害物の位置を見比べます。車両は B23 に後退で入る途中、進捗 42% で一時停止します。27 秒まで再生すると、経路の再計画を経て入庫が完了し、残りの距離が 0 m になります。ステアリングの設定で「コックピット」に切り替えると、速度計とペダルも確認できます。

「機能パネル → 自動車産業」から「運転モード」「運転支援機能」「駐車支援」「運転タイムライン」「運転交代と異常」を追加できます。操舵と速度をそれぞれ誰が制御しているか、作動中の機能、動作段階、理由を個別に確認します。

- 「パネル設定 → 信号マッピング」でトピックを選び、ドット区切りのフィールドパスと、`1=SEARCHING` のような値の対応を 1 行ずつ入力します。先にメッセージ型を確認してください。値 `4` は Autoware の `ControlModeReport.mode` では手動運転、`OperationModeState.mode` では遠隔操作、Apollo の `Chassis.driving_mode` では緊急モードを表します。プロファイルは端末に保存でき、拡張機能からは `contributes.drivingProfiles` でプリセットを提供できます。
- 「読み込み範囲を走査」の対象は、分割して読み込む記録では現在の区間に限られます。状態の有効期限が切れるとタイムラインに空白が残ります。1 回の上限はメッセージ 25 万件、データ本体 128 MiB、状態区間 24,000 件です。書き出す前に部分結果の表示がないか確認してください。
- イベントの JSON には、元の記録時刻を `log_time_ns`、比較用のオフセットを反映した時刻を `workspace_time_ns` として保存します。どちらもナノ秒単位の文字列です。

### カメラと LiDAR

30 秒間の街路シーンは 800 × 450 のカメラ 4 台を 10 Hz で再生します。14 秒地点で歩行者の横断、24 秒地点で対向車を確認できます。カメラウォールの 3D ボタンで投影を切り替えます。幾何学的な投影には遮蔽物の裏側の物体も表示される場合があります。LiDAR サンプルでは `/lidar/points` を高さと反射強度で色分けできます。どちらのレイアウトにもステアリングと車速グラフが表示されます。

レンダリングモニターで実際の更新頻度とフォールバックの理由を確認できます。3D の自動モードは WebGPU、WebGL2、Canvas 2D の順に試します。WebCodecs の表示だけではハードウェアデコードの使用は判断できません。3D パネルごとにテーマ連動または独自配色を選べます。

### ロボットの再生

[モバイルナビゲーション](http://localhost:5183/?lang=ja&sample=amr) · [6軸ロボットアーム](http://localhost:5183/?lang=ja&sample=arm) · [ビジョンガイド型把持](http://localhost:5183/?lang=ja&sample=grasp) · [ヒューマノイドとデュアルアーム](http://localhost:5183/?lang=ja&sample=humanoid)

メッシュ付きのローカル URDF、同梱の `robot.urdf`、モデル記述トピックを読み込めます。TF、順運動学、TF 優先で関節情報を補完する方式から選べます。`/joint_states` だけの場合も対応モデルが必要です。`node tests/synth/check-robots.mjs` で 4 件の合成記録を検証し、開発サーバー起動中に次のテストを実行できます。

```sh
(cd apps/web
node e2e/project-layout.mjs
node e2e/robot-model.mjs
node e2e/robot-indexed.mjs
node e2e/robot-preferences.mjs
node e2e/robot-workspaces.mjs
)
```

### 走行データの解析

[解析ワークスペース](http://localhost:5183/?lang=ja&pkg=/samples/drive&desk=engineering&t=15&skin=studio&theme=light) · [集中表示](http://localhost:5183/?lang=ja&pkg=/samples/drive&desk=focus&t=15)

![15 秒時点の点群、カメラのテスト画像、グラフ](docs/images/workbench.png)

テストパターンで映像の同期を確認します。ダブルクリックで拡大し、タイトルをドラッグして入れ替えます。

「レイアウト → 自動 → 信号から」を開き、「信号解析」で `/vehicle/state` の `speed_kph` を選びます。`above 30 for 2 s` と入力し、車速が 30 km/h を 2 秒以上超えた区間を検索します。5 件のうち 3 番目を選び、「イベントトラック → ループ間隔」で 12.4～17.6 秒を繰り返し再生します。

![3 番目の速度イベントとループ範囲](docs/images/review-event.png)

### 手元の記録を開く

MCAP または ROS 1 bag をドロップするか `Ctrl+O`（macOS は `⌘O`）で開きます。処理は端末内で行い、インデックス付き MCAP は分割して読み込みます。インデックスなしで 64 MiB を超えるファイル、または圧縮時か展開後に 64 MiB を超えるブロックを含むファイルは、CLI で新規の出力先に変換してください。

```sh
cargo build --release -p xv-cli
target/release/xvdata convert recording.mcap -o out --video --codec avc
target/release/xvdata convert recording.mcap -o original.xvp --format bundle --compression balanced
target/release/xvdata verify original.xvp --source recording.mcap
target/release/xvdata benchmark original.xvp
target/release/xvdata validate out
target/release/xvdata serve out --port 8080
```

[変換した記録を開く](http://localhost:5183/?lang=ja&pkg=http://127.0.0.1:8080)

データソースのトラック分析では、インデックスからメッセージ数、平均周波数、ブロックのサイズと圧縮率を確認できます。分割変換した MCAP の集計対象は現在の区間です。ツールの描画モニターから、トピック名や接続先を含まない直近 60 回分の計測値を JSON で出力できます。

ローカル読み取りの計測には OS のキャッシュを使用します。単一ファイル末尾の中央ディレクトリが切れている場合は、新しいファイルに復元できます。全エントリとデータが正常で、複数世代のディレクトリが追記されていないファイルに限ります。

```sh
target/release/xvdata repair truncated.xvp -o recovered.xvp
target/release/xvdata verify recovered.xvp
```

単一ファイルには `-o recording.xvp --format bundle` を指定します。ROS 2 DB3 は CLI またはデスクトップ版で変換します。CSV、Parquet、Arrow、BLF、ASC、MF4 は `python3 tools/xvimport.py --help` を参照してください。ライブ接続には rosbridge、Foxglove Bridge、XVP ストリームを使用できます。

MAVLink、PX4 ULog、NMEA 0183/2000、AIS、candump のローカル読み込みは最大 25 万メッセージで、入力とデコード後のデータはそれぞれ 64 MiB までです。併用する DBC ファイルは 2 MiB までです。

### 地図と GPS

地図は `NavSatFix`、`LocationFix`、緯度・経度の組を検出します。手動でフィールドを指定して最大 8 経路を重ねられます。軌跡をクリックするとその時刻に移動します。既定はオフラインのグリッドです。オンライン地図を有効にすると、閲覧範囲がタイル提供元に伝わります。

フッターには重複タイムスタンプの数と読込範囲の走行距離が表示されます。「途切れた後の次の測位」で欠測後の最初の有効な位置に移動できます。欠測区間と無効な区間の距離は加算されません。

### 複数カメラのストリーミング

新しいディレクトリにプレビュー用の縮小映像を作成します。変換ツールは記録を 2 回読み込みます。

```sh
python3 scripts/camera-preview.py recording.mcap drive-web --cli target/release/xvdata --width 640
target/release/xvdata serve drive-web --port 8081
```

ビューアーで `http://127.0.0.1:8081` を開きます。配信時には本体と `preview/` を一緒に配置します。映像をダブルクリックして原画を確認できます。ピクセル値とスクリーンショットには表示中の解像度を使います。

### 比較と共有

2 件の記録は開始点、ピーク、手動オフセットで同期できます。2 件目は `B = A − offset` で参照します。共有前に URL、レイアウトの文言、信号フィールドを確認してください。リンクにはメディアと注釈は含まれず、受信者にもデータへのアクセス権が必要です。保存に失敗した注釈は JSON に書き出してください。

イベントセンターでは最大 8 条件を複数行にわたってグループ化できます。`(A OR B) AND C` の場合は 1 行目の先頭に `(`、2 行目の末尾に `)` を入力し、2 行目と 3 行目の演算子を選びます。括弧がない場合は AND が優先されます。

### [プラグインストア](https://traxis.zeadix.com/ja/plugins/)

ツール → 拡張機能で API 3 パッケージを導入・更新できます。導入済みの場合は起動時に公式カタログを確認し、オフライン時は同梱版を表示します。クリックすると SHA-256 を照合して更新します。

地図レイヤーで天地图を選び、ブラウザー用の一時キーを入力すると WMTS を利用できます。Google マップ、高徳地図、百度地図は**現在の GPS 位置の静止画を手動で取得**できます。Node.js 22.18 以上でローカルサービスを起動し、対応キーを設定してください。取得時に位置が送信され、課金される場合があります。OSM と NASA はキー不要です。

```sh
node website/public/map-bridge.mjs
```

## 拡張機能

ワークスペースが読み込むのは `"engines": ">=3.0.0"` などで API 3 を宣言した `.xvext` パッケージです。ツール → 拡張機能で Signal Lab をインストールし、`lab:wave` で合成メッセージ 301 件を確認できます。`Ctrl+K` で Signal Monitor を検索します。メニューやツールバーボタン、ショートカットには明示的な許可が必要です。

```sh
node packages/create-xvdata-extension/index.mjs my-lab --template workbench
node my-lab/pack.mjs
```

拡張機能の管理画面から `my-lab/dist/` のパッケージをインストールします。埋め込みビューアーの通信には独立した `xvdata.v2` プロトコルを使います。

## ソースコードと貢献

[Rust クレート](crates/)が記録を取り込み、時刻、チャンネル、バイト範囲で XVP を索引化します。[ビューアー](apps/web/)が WASM 経由でデータを読み込み、再生とパネルの同期を制御します。

[CLI](crates/xv-cli/) · [Desktop](apps/desktop/) · [Python](crates/xvdata-py/) · [MCP](crates/xv-mcp/) · [Viewer SDK](packages/viewer/) · [XVP](docs/format-spec.md) · [API](docs-site/reference/extensions.md)

[貢献方法](CONTRIBUTING.md) · [開発計画](docs/dev-plan.md) · [変更履歴](CHANGELOG.md) · [セキュリティ](SECURITY.md)

## ライセンス

[MIT ライセンス](LICENSE)により商用利用、改変、再配布が可能です。ソフトウェアの複製または重要な部分には著作権表示とライセンス本文を残してください。サードパーティー製コンポーネントにはそれぞれのライセンスが適用されます。

[NOTICE](NOTICE) · [Rust](licenses/rust.md) · [Web](licenses/web.md)

[English](README.md)　·　[简体中文](README.zh-CN.md)　·　[Deutsch](README.de.md)　·　**日本語**
