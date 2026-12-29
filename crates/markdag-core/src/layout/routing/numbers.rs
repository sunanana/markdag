// 道筋の計算で使う、決まった px。
// 決まりがぶつかったときに守る順 (先のものほど強い):
//   1. ノード、枠のラベル、開閉の丸の上を通らない
//   2. 斜めにしない
//   3. 進む向きと逆へ戻らない
//   4. 枠の辺から 14
//   5. 三角の手前のまっすぐ 13
//   6. 線どうし 10 (行の間は 3 まで)
//   7. 枠の辺から 20、三角の手前 24、出口から 12
//   8. 分かれ目の線の、子の手前 12 と、すき間の真ん中
//   9. 短さ

/// ノードのまわりに空ける幅。左右、上、下
pub(super) const NODE_SIDE: f64 = 5.0;
pub(super) const NODE_ABOVE: f64 = 1.0;
pub(super) const NODE_BELOW: f64 = 6.0;

/// 開閉の丸の中心から、線が入れない所の端まで (丸の半径と、丸の線の太さの半分)
pub(super) const FOLD_REACH: f64 = 6.4;

/// 測っていないノードの、箱の上の辺から題の 1 行目の真ん中まで
pub(super) const TITLE_MIDDLE: f64 = 10.0;
/// 題の高さを収める所の、箱の上の辺からの差
pub(super) const TITLE_TOP: f64 = 1.0;
/// 詳細を開いたノードにツリーの線と矢印の両方が入るときの、題の高さからの差。ツリーは下、矢印は上
pub(super) const OPEN_TREE_DROP: f64 = 6.0;
pub(super) const OPEN_ARROW_LIFT: f64 = 4.0;
/// 上から下の線の、三角の付く端とノードの上の辺の間
pub(super) const ARROW_ABOVE: f64 = 4.0;

/// 出口から、曲がるまでのまっすぐ
pub(super) const EXIT_RUN: f64 = 12.0;
/// 三角の手前のまっすぐ。足りなければ、後ろの値まで縮める
pub(super) const ARROW_RUNS: [f64; 2] = [24.0, 13.0];
/// ツリーの線の分かれ目から子の手前の端まで
pub(super) const CHILD_RUN: f64 = 12.0;
/// 三角のない線の、行き先の手前のまっすぐの下限
pub(super) const PLAIN_RUN: f64 = 8.0;
/// 分かれ目の線を立てる幅がないときの、出口から分かれ目まで
pub(super) const NARROW_EXIT_RUN: f64 = 4.0;

// 道の値。どれも、同じだけの長さに読み替えた px
/// 同じまとまりの線の上を通る区間の、長さの重み
pub(super) const SHARED_WEIGHT: f64 = 0.5;
/// 曲がり 1 つ
pub(super) const BEND: f64 = 80.0;
/// 逆へ戻る線の、残りの見積もりに掛ける倍率。大きいほど早く決まるが、いちばん良い道を見落としやすい
pub(super) const BACK_HASTE: f64 = 1.1;
/// ほかのまとまりの線との交差 1 つ
pub(super) const CROSSING: f64 = 40.0;
/// 関係のない枠の中を通る区間の、長さの重み
pub(super) const STRANGE_FRAME: f64 = 1.8;
/// 枠の辺のすぐ近くを、辺と並んで通る区間の、長さの重み
pub(super) const ALONG_FRAME: f64 = 5.0;
/// 枠の辺とほとんど重なる所 (辺からの幅と、長さに掛ける重み)。枠の点線と見分けられないので、遠回りでも避ける
pub(super) const ON_FRAME: [f64; 2] = [4.0, 20.0];
/// 枠のラベルの上を通る区間の、長さの重み。ほかに道がないときだけ通れる
pub(super) const OVER_LABEL: f64 = 9.0;
/// 線を横へずらせない狭いすき間で、ほかの線のすぐ横に並ぶ区間の、長さの重み
pub(super) const ABREAST: f64 = 20.0;
/// 前に引いたときに、関係のない線と重なった区間の、長さの重み
pub(super) const SHUNNED: f64 = 20.0;
/// 重なった区間の両端から、避ける所を広げる長さ
pub(super) const SHUNNED_MARGIN: f64 = 20.0;
/// 行の間に入る本数を超えた線 1 本
pub(super) const CROWDED: f64 = 80.0;
/// 三角の手前のまっすぐか、枝分かれから行き先までを、取りたい長さより縮めること
pub(super) const SHORT_ENTRY: f64 = 80.0;
/// 縮めてよい長さよりも行き先の近くで、同じまとまりの線と分かれること。ほかに道があれば選ばない大きさ
pub(super) const SPLIT_AT_END: f64 = 2000.0;

/// 行の間で詰めてよい、線どうしの間
pub(super) const ROW_GAP: f64 = 3.0;

// 探す量の上限。1 つの状態は、曲がる点か、そこから進む途中の 1 か所
/// 線 1 本で調べる状態の数
pub(super) const LINE_STATES: usize = 10_000;
/// 図の全体で調べる状態の数
pub(super) const TOTAL_STATES: usize = 2_000_000;
/// 索引で見た線分を、状態 1 つと数える数
pub(super) const LOOKS_PER_STATE: usize = 64;

/// 関係のない線どうしが重なった図を、引き直す回数の上限と、引き直す線の数の合計の上限、引き直してなくせるとみる重なりの数の上限、
/// もう 1 度引き直してよい、それまでに調べた状態の数の上限
pub(super) const RETRIES: usize = 8;
pub(super) const RETRY_LINES: usize = 1_000;
pub(super) const RETRY_OVERLAPS: usize = 100;
pub(super) const RETRY_STATES: usize = 200_000;

/// 通れるか、幅があるかを比べるときの許容。空ける幅とすき間がちょうど同じ所を、丸めの差で通れなくしないため
pub(super) const TOLERANCE: f64 = 0.01;
/// 高さがこれより近い 2 つの端は、同じ高さとしてまっすぐつなぐ
pub(super) const SAME_HEIGHT: f64 = 0.005;

/// 並んで走る、別のまとまりの線どうしの間隔
pub(super) const LINE_GAP: f64 = 10.0;
/// 同じ場所で線の向きに並ぶ、別のまとまりの線分の端どうしが、これより近ければ、隣を走る線とみて離す。
/// 題の高さで終わる矢印と、下線の高さで始まる分かれ目の線 (差は 10) が、1 本に続いて見えないようにする
pub(super) const END_GAP: f64 = 12.0;
/// 入らないときに詰めてよい、線どうしの間隔の下限
pub(super) const LEAST_LINE_GAP: f64 = 3.0;
/// 横の線どうしの高さの差がこれより小さければ、線の太さに隠れて、重なった 1 本に見える
pub(super) const SAME_LEVEL: f64 = 1.0;
/// 同じ高さの 2 本の横の線が、角どうしで向かい合うときの間隔。近いと、つながった 1 本に見える
pub(super) const FACING_GAP: f64 = 20.0;
/// 線をすき間の真ん中へ寄せる、すき間の幅の上限
pub(super) const CENTERED_WIDTH: f64 = 150.0;
/// 線どうしが入らないときに縮めた、出口から曲がるまでのまっすぐ。そこで枝分かれしない線だけ
pub(super) const LONE_EXIT_RUN: f64 = 10.0;
/// 1 つながりの所を並んで走る線の組が、これより多ければ、組ごとの交差を数えない (200 本が全部並ぶときの数)
pub(super) const MANY_PAIRS: usize = 20_000;
/// 覚えておく組の、図の全体での上限
pub(super) const PAIRS_KEPT: usize = 1_000_000;
/// 入り切らない所の順を替えて並べ直す回数の上限
pub(super) const ORDER_TRIES: usize = 4;
/// 上から下の図で、ツリーの線と矢印の両方が入るときに横へずらす幅と、ノードの端から残す幅
pub(super) const PORT_SHIFT: f64 = 12.0;
pub(super) const PORT_EDGE: f64 = 2.0;
/// 線の曲がれない狭さで横に並ぶ兄弟の間を通るときの、兄弟の下の端から横へ曲がる所までと、三角の先をノードの中へ入れる長さ。
/// ノードの字は箱の端から 8 中にある
pub(super) const GAP_DROP: f64 = 8.0;
pub(super) const INTO_NODE: f64 = 4.0;
/// 分かれ目の線と、その先にある枠の辺の間。取りたい幅と、縮めてよい幅
pub(super) const FRAME_GAP: f64 = 20.0;
pub(super) const LEAST_FRAME_GAP: f64 = 14.0;
/// 線が枠の辺と並んでよい長さ
pub(super) const BESIDE_FRAME: f64 = 12.0;
/// 分かれ目の線を、枠の辺から離すためにずらす回数の上限
pub(super) const FORK_MOVES: usize = 4;
/// 向きを書いた枠の辺から、枠の中の分かれ目の線まで
pub(super) const INNER_FORK: f64 = 20.0;
/// 出口の高さに合わせてまっすぐにしてよい、矢印の入る高さとの差。ツリーの線が入らない行き先、入る行き先
pub(super) const STEP_ALONE: f64 = 12.0;
pub(super) const STEP_WITH_TREE: f64 = 7.0;
/// 合流の集める線の途中と、並べ終えた矢印の終わりに残る段のうち、これより短いものは、矢印の入る高さを合わせて消す
pub(super) const STEP_LEFT: f64 = 6.0;
/// 親の出口を子の高さに合わせてよい差。ずれは、開閉の丸の下に隠れる
pub(super) const EXIT_STEP: f64 = 1.0;
/// 上から入る三角を横へずらすときに、ノードの端から残す幅
pub(super) const STEP_EDGE: f64 = 12.0;
/// 枠のラベルの、枠の左の辺からの場所と、横切る線から空ける幅
pub(super) const LABEL_INSET: f64 = 6.0;
pub(super) const LABEL_GAP: f64 = 5.0;

/// 枠のない合流の集める線を立てる所の、行き先の手前の端からの差。左から右、上から下
pub(super) const GATHER_BEFORE: f64 = 40.0;
pub(super) const GATHER_BEFORE_DOWN: f64 = 20.0;
/// 上から下で、集める線を行き先へ寄せてよい限り (三角の手前のまっすぐと、三角の付く端までの間)
pub(super) const GATHER_BEFORE_DOWN_LEAST: f64 = ARROW_RUNS[1] + ARROW_ABOVE;
/// 枠の中に 1 本だけ立てる集める線の、中身の端からの差。2 本以上なら、中身の側から線どうしの間隔で並べる
pub(super) const LONE_GATHER: f64 = 20.0;
/// 合流の線を、枠の辺に沿わせるときに空ける幅。望む幅と、縮めてよい幅
pub(super) const FRAME_GAPS: [f64; 2] = [FRAME_GAP, LEAST_FRAME_GAP];
