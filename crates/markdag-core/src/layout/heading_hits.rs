// 枠のない集約点を、上の見出しの手前まで寄せるかどうかの調べ。
// 元の項目から行き先のすぐ手前へ、まっすぐ伸びずに弧で入る線を考え、その線が見出しの字や開閉の丸に乗るなら寄せる。
// 描く線は直角に曲がるので、この弧は描かない。集約点の場所は行き先の位置にも効くので、調べには弧を使い続ける。
use crate::layout::ranges::{FOLD_RADIUS, bottom, right};
use crate::types::Rect;

// 下線の下の、線が触れたとみなす幅
const UNDERLINE_REACH: f64 = 4.0;
// 矩形の辺をかすめるだけの線を数えないための幅
const INSET: f64 = 0.5;

/// 左から右の弧 1 本が、左から右の見出しの文字、下線、右の端の開閉の丸のどれかにかかるか
pub(super) fn curve_hits_heading(curve: [[f64; 2]; 2], rect: &Rect, has_fold: bool) -> bool {
    let below = bottom(rect);
    let end = right(rect);
    let text = heights_over(curve, [rect.x + INSET, end - INSET]);
    let is_on = |heights: Option<[f64; 2]>, top: f64, base: f64| {
        heights.is_some_and(|[high, low]| !(low <= top || high >= base))
    };
    is_on(text, rect.y + INSET, below - INSET)
        || is_on(text, below - INSET, below + UNDERLINE_REACH)
        || (has_fold && {
            let fold = heights_over(curve, [end, end + FOLD_RADIUS * 2.0]);
            is_on(fold, below - FOLD_RADIUS, below + FOLD_RADIUS)
        })
}

// 弧の、横の範囲 across にある部分の高さの範囲。弧は縦にも横にも単調なので、両端の高さの間になる
fn heights_over(curve: [[f64; 2]; 2], across: [f64; 2]) -> Option<[f64; 2]> {
    let [left, end] = ordered(curve[0][0], curve[1][0]);
    let (left, end) = (left.max(across[0]), end.min(across[1]));
    if left >= end {
        return None;
    }
    Some(ordered(height_at(curve, left), height_at(curve, end)))
}

fn ordered(a: f64, b: f64) -> [f64; 2] {
    if a <= b { [a, b] } else { [b, a] }
}

// 弧 (制御点の x は両端の真ん中) の、x での高さ
fn height_at([from, to]: [[f64; 2]; 2], x: f64) -> f64 {
    if from[1] == to[1] || from[0] == to[0] {
        return to[1];
    }
    let (low, high) = place_near((x - from[0]) / (to[0] - from[0]));
    let t = (low + high) / 2.0;
    from[1] + (to[1] - from[1]) * t * t * (3.0 - 2.0 * t)
}

// 弧の、媒介変数 t での横の位置 (始点が 0、終点が 1)
fn ratio_at(t: f64) -> f64 {
    1.5 * t * (1.0 - t) + t * t * t
}

// 媒介変数を半分に狭める回数と、狭めきった幅の逆数
const HALVINGS: usize = 40;
const PLACES: f64 = (1_u64 << HALVINGS) as f64;

// halved_place と同じ幅を、接線で近づけて先に当てる。横の位置は媒介変数の狭義の増加関数で、幅 1 つぶんの増え方が
// 計算の丸めよりずっと大きいので、両端で ratio を挟む幅は 1 つしかない
fn place_near(ratio: f64) -> (f64, f64) {
    if ratio > 0.0 && ratio < 1.0 {
        let mut t = ratio;
        for _ in 0..4 {
            t -= (ratio_at(t) - ratio) / (1.5 - 3.0 * t * (1.0 - t));
        }
        let guess = (t * PLACES).floor();
        for place in [guess, guess - 1.0, guess + 1.0] {
            let (low, high) = (place / PLACES, (place + 1.0) / PLACES);
            let holds_low = low == 0.0 || (low > 0.0 && ratio_at(low) < ratio);
            let holds_high = high == 1.0 || (high < 1.0 && ratio_at(high) >= ratio);
            if holds_low && holds_high {
                return (low, high);
            }
        }
    }
    halved_place(ratio)
}

// 横の位置が ratio になる所の媒介変数を挟む幅
fn halved_place(ratio: f64) -> (f64, f64) {
    let (mut low, mut high) = (0.0_f64, 1.0_f64);
    for _ in 0..HALVINGS {
        let t = (low + high) / 2.0;
        if ratio_at(t) < ratio {
            low = t;
        } else {
            high = t;
        }
    }
    (low, high)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heading() -> Rect {
        Rect {
            x: 100.0,
            y: 40.0,
            width: 60.0,
            height: 20.0,
        }
    }

    #[test]
    fn heading_hits_place_near_is_the_same_as_halving() {
        for step in 0..=200_000_u32 {
            let ratio = f64::from(step) / 200_000.0;
            for ratio in [ratio, ratio * 1e-9, 1.0 - ratio * 1e-9, ratio * 3.0 - 1.0] {
                assert_eq!(place_near(ratio), halved_place(ratio), "{ratio}");
            }
        }
        for ratio in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(place_near(ratio), halved_place(ratio), "{ratio}");
        }
    }

    // 平らな線 (高さが変わらない弧) を上から下へずらして、かかる範囲の境目を見る
    #[test]
    fn heading_hits_the_text_and_the_underline() {
        let level = |y: f64| [[0.0, y], [300.0, y]];
        for (y, hits) in [
            (40.0, false),
            (41.0, true),
            (59.5, false),
            (60.0, true),
            (63.5, true),
            (64.0, false),
        ] {
            assert_eq!(curve_hits_heading(level(y), &heading(), false), hits, "{y}");
        }
    }

    #[test]
    fn heading_hits_the_fold_only_when_it_is_there() {
        // 右の端より先から始まる線は、字には届かず丸 (x 160〜172、y 54〜66) にだけ届く
        let after = [[165.0, 65.0], [300.0, 65.0]];
        assert!(curve_hits_heading(after, &heading(), true));
        assert!(!curve_hits_heading(after, &heading(), false));
        let past = [[172.0, 65.0], [300.0, 65.0]];
        assert!(!curve_hits_heading(past, &heading(), true));
    }

    #[test]
    fn heading_hits_only_where_the_curve_passes() {
        // 見出しの上から下へ抜ける弧と、見出しに着く前に終わる弧
        assert!(curve_hits_heading(
            [[0.0, 0.0], [260.0, 100.0]],
            &heading(),
            false
        ));
        assert!(!curve_hits_heading(
            [[0.0, 50.0], [100.0, 50.0]],
            &heading(),
            false
        ));
        assert!(!curve_hits_heading(
            [[0.0, 0.0], [260.0, 30.0]],
            &heading(),
            false
        ));
    }
}
