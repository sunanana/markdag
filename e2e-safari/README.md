# Safari の受け入れ (速さの例と見た目の例)

計画「大きな文書のパンを Safari で速くする」で承認した受け入れの例のうち、速さの例 14 個と見た目の例 25 個 (`testdata/acceptance/pan-zoom-perf/speed/` と `visual/` の `expect.yaml`) を、Safari (と確認用の WKWebView のアプリ、Chrome、Firefox) で回して判定する道具。挙動の例 27 個は `e2e/acceptance-pan-zoom-perf.spec.ts` (playwright のランナー) が回す。

見た目の例 25 個は、0.13.0 で描いた絵と画素で比べる。線を直角の折れ線に変えて、親と子の間隔も変えたので、いまのビルドの絵とは合わない (基準の絵を作り直すまで、失敗か判断待ちになる)。速さの例 14 個は、そのまま使える。

## コマンド

リポジトリの root で回す。

```sh
# 全部 (数時間かかる)
npm run test:safari -- --out docs/ignore/feature/pan-zoom-perf/records/runs/safari-acceptance-1
# 例を絞る (名前は <speed|visual>/<名前>。カンマで区切る)
npm run test:safari -- --out <置き場> --only speed/pan-fit,visual/static-fit-light
# ビルドを飛ばす (直前に同じ作業ツリーでビルドしたときだけ)
npm run test:safari -- --out <置き場> --no-build
```

- `--out` を省くと `docs/ignore/feature/pan-zoom-perf/records/runs/safari-acceptance-<時刻>/` に出す (Git で追跡しない所)。
- 同じ `--out` に分けて回すと、例ごとの結果 (`examples/<例>/result.json`) がたまり、結果の表 (`summary.json`、`summary.md`) は毎回その置き場の全部の例で書き直す。
- 毎回、最初にビルド (`npm run build` のあと `cargo build -p markdag-cli --release`) を順に回し、`target/release/markdag html` で入力の文書を単体の HTML に書き出して測る頁を作り、道具の自己確認 (計画の G1) を回す。G1 が通らなければ、回すはずだった例を全部失敗にする。

## 必要な権限と環境

- Safari のデベロッパの設定の「リモートオートメーションを許可」と「Apple Events からの JavaScript を許可」(ユーザーが有効にしてある。道具は設定を変えない)。
- `/opt/homebrew/bin/cliclick` と、ターミナルのアクセシビリティの許可 (本物のマウスの入力を送る)。
- ターミナルの画面の収録の許可 (`screencapture -l` で OS のウィンドウの画像を撮る。Chrome と Firefox のウィンドウを題で探す)。
- `swiftc` (`os-wheel.swift` と `wkwebview-app/` をビルドして出力の置き場の `bin/` に置く。追跡しない)。
- playwright の chromium と firefox (`npx playwright install` で入れたもの。ライブラリで headed に開く。テストの runner とポート 5199 は使わない)。
- 画面の並び: 外部の画面が CG の座標 x 1512〜4520、y 0〜1692 (倍率 2) にあること。計測用のウィンドウはその (1600, 80) に、ページの領域 1600x896 で開く。長い操作の列の 3 本は内蔵の画面 (XDR) の (40, 34) に開く (ページの領域 1600x858、本物の入力はページの x 1472 より左だけ)。外部の画面がなければ、回すはずだった例を環境待ちにして止まる。
- 受け入れの入力のうち、計画の記録 (`docs/ignore/feature/pan-zoom-perf/records/`) にあるもの: 0.13.0 の基準 (`baseline/` の単体の HTML、入力の文書、条件、`hashes.txt`)、許した差 (`accepted-diffs.md` と置き場の画像)、既知の壊れ (`known-bad/`)、場面の条件 (`visual-2/`、`visual-2-apps/`、`lod-g2/rerun/`、`lod-fix/edit-check/` の `conditions*.json`)、承認した LoD の絵、直す前の改善の絵。別の計画書の中身を Git に入れないため、追跡するパスへは写さずにそこから読む。無いものがあれば、何が無いかを書いて失敗にする。`records/` の `pages/*.html` (書き起こしたときの写し) は使わない。
- 測っている間は計測用のウィンドウが前面になる。人がキーやマウスを触った回は無効にして 1 度だけやり直し、2 回とも乱れたら「環境待ち」で止まる。別のセッションの playwright (`pgrep -fl "bin/playwright test"`) が動いていれば、終わるまで待ってから始める (dist を作り直すため)。
- ユーザーの Safari のウィンドウとタブは閉じない、動かさない。開いた計測用のウィンドウ、確認用の WKWebView のアプリ、Chrome と Firefox は、終わったら (止まったときも) 閉じ、前面のアプリとマウスの位置を戻す。

## 判定

| 判定 | 意味 |
| --- | --- |
| 通過 | expect.yaml の線を全部満たした |
| 失敗 | 線を満たさない (製品の不合格)、道具か例の食い違い (手順のあとの状態が描き方の間で違う、期待の文を読めない)、前提が整わない (入力がない、ビルドが通らない、Safari を動かせない、G1 が通らない) |
| 判断待ち | 見た目の改善と 0.13.0 が U4 の線 (32/255 を超える差 0 画素、差のある画素 0.2% 以下) を超え、許した改善後の画像 (`records/accepted-diffs.md`) とも画素で同じでない。差の場所の切り抜き (0.13.0 / 改善後 / 差) を出す |
| 環境待ち | 人の入力、前面の変化、60fps にならないなどで 2 回とも無効 (製品の不合格と分ける)。そこで止まり、残りは未実行 |
| 測れない | このマシンで測れない (visual/dpr-1。画面が全部倍率 2)。数えない |

- 終了コード: 回した例が全部通過 (visual/dpr-1 の測れないを除く) のときだけ 0。動かせないときは通過 0 件の成功ではなく失敗 (1) で終わる。
- 見た目の比べは 3 つの描き方 (改善した描き方、合成の層を切った描き方 = 頁に `no-composite.css` を足したもの、0.13.0 の基準 = `records/baseline/measure.html`)。改善と 0.13.0 は U4 の線か許した画像、切った描き方と 0.13.0 は差 0 画素 (G2)。0.13.0 そのものが同じ場面で回ごとに違う絵になるブラウザ (WKWebView の zoom-pan-1-light) は、`records/g2-baseline-variants.md` に記録した 0.13.0 の絵を使い、切った描き方とその回の 0.13.0 の絵が両方とも記録のどれかと画素で同じなら G2 を通す (記録にない絵が出たら失敗)。LoD のズームの間の絵 (visual/lod-zoom) は承認した絵と U4 の線で比べる。
- 速さの線は expect.yaml の文から読む (例: パン 57fps 以上で 2 回とも、p95 20ms 以下)。線を緩める設定はない。
- visual/other-browsers の Chrome と Firefox では、far-pan-fit-light を押す点だけを変えた補いの場面 far-pan-fit-light-alt (`records/visual-other/conditions-far-pan-alt.json`) に置き換えて撮る。元の押す点がこの 2 つのブラウザではノードの詳細の文字に当たり、図が動かないため (`records/visual-other.md`)。手順のあとの表示位置の期待は元の場面と同じ。

## 結果の形

- `summary.md` と `summary.json`: 例ごとの判定、数値 (fps、p95、最長フレーム、差のある画素、32 を超える差、最大の差、G2 の差)、通過しなかった理由、切り抜きのパス、回した時刻。最後に件数 (通過 / 失敗 / 判断待ち / 環境待ち / 測れない / 未実行) の 1 行。
- `examples/<例>/result.json`: 例ごとの全部の数値と画像のパス、計測の前とあとの環境の記録 (前面のアプリ、ウィンドウの id と寸法、タブの数、devicePixelRatio、何もしていないときの rAF の間隔、uptime、HIDIdleTime、GPU の使用率)。無効にした回は同じ場所の `*.invalid.json`。
- `self-check/<時刻>/`: G1 の画像と結果。`shots/`: 撮った画像と差の画像。`pages/`: 今のビルドで作った測る頁とハッシュ。`logs/`: ビルドの出力、uptime、画面の並び、0.13.0 の基準のハッシュ。`runs/<時刻>.json`: 回ごとの記録 (git の状態、ビルド、G1、止まった理由)。

## ファイル

| ファイル | 役目 |
| --- | --- |
| run.ts | 入口 |
| handlers.ts | 例ごとの回し方と判定 |
| examples.ts | expect.yaml を読み、期待の文から線を読む |
| inputs.ts | 計画の記録にある入力の置き場、ハッシュの確かめ、許した画像 |
| self-check.ts | 道具の自己確認 (G1) |
| scenes.ts | 見た目の場面を手順どおりに描いて撮る |
| judge.ts | 見た目の判定 (U4 の線、許した画像、G2) |
| speed.ts | パンと本物のドラッグの速さ |
| lod.ts | LoD のズームの速さと絵 |
| long-ops.ts | 長い操作の列と太いタイルの判定 |
| other-browsers.ts | Chrome と Firefox |
| wkwebview.ts、wkwebview-app/ | 確認用の WKWebView のアプリと、それを動かす部品 |
| safari.ts、env.ts、capture.ts、marks.ts、compare.ts、drag.ts、png.ts、page.ts、probe.ts | Safari の操作、環境の記録、撮って目印で切り抜く、画素の比べ、cliclick のドラッグ、PNG、測る頁、頁の中の計測の関数 |
| report.ts | 結果の表 |
| no-composite.css、app-css/、os-wheel.swift | 合成の層を切る指定、使う側のアプリの CSS と印の写し、本物の OS のスクロールを送るツール |

ファイルの名前は `.spec.ts` と `.test.ts` で終わらせない (playwright と vitest に拾わせない)。この下に `e2e` と `test` という名前のフォルダを作らない。
