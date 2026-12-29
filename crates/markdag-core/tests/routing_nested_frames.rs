// 枠の中の枠、描かないグループ、親を含まない枠、枠の中の項目への合流がある図で、どの線も描けること。
// 決まり: 線はほかのノードの上を通らず、斜めにならず、よけるのをあきらめない。
// 同じ深さの枠だけがある図は、向きと線を乱数で変えて routing_mixed_sides が見る
mod common;

use common::routing::Plan;

#[track_caller]
fn assert_every_line_is_clear(source: &str) {
    let (plan, _) = Plan::from_markdown(source).expect("並べられる図");
    let drawing = plan.route();
    assert_eq!(drawing.missing(), Vec::<String>::new(), "{source}");
    let given_up: Vec<_> = drawing.lines.iter().filter(|line| line.forced).collect();
    assert!(given_up.is_empty(), "あきらめた線 {given_up:?}\n{source}");
    let broken = [drawing.on_others(), drawing.slanted(), drawing.repeated()].concat();
    assert!(broken.is_empty(), "{broken:?}\n{source}");
}

// 上から下の枠の中の兄弟のうち 1 つが、内側の枠にいて、余白とラベルのぶん下がる
fn inner_frame(items: &str, line: &str) -> String {
    format!(
        "---
markdag:
    direction: LR
    relations:
        chain:
            - 要件 --> 調査 --> 設計 --> 公開
        depends:
            - {line}
    groups:
        design: {{ label: 設計チーム, boundary: true, direction: TB }}
        inner: {{ label: 内側, boundary: true, direction: TB }}
---
# 新機能
## 要件
## 調査
## 設計 %design
{items}### API %inner
## 公開
## 運用
### 手順1
"
    )
}

#[test]
fn lines_pass_siblings_in_an_inner_frame() {
    // 同じ枠の兄弟の先へ出る線と、枠の外から枠の先へ渡る線
    assert_every_line_is_clear(&inner_frame("### 画面\n### 帳票\n", "設計/画面 --> 公開"));
    assert_every_line_is_clear(&inner_frame(
        "### 画面と帳票の設計書\n",
        "運用/手順1 --> 公開",
    ));
}

#[test]
fn line_enters_the_last_item_beside_an_inner_frame_with_children() {
    assert_every_line_is_clear(
        "---
markdag:
    direction: LR
    relations:
        depends:
            - 要件 --> 設計/末尾
    groups:
        design: { label: 設計チーム, boundary: true, direction: TB }
        inner: { label: 内側, boundary: true, direction: LR }
---
# 新機能
## 要件
## 調査
### 面談
### 計測
### 集計
## 設計 %design
### 画面 %inner
#### 一覧
#### 登録
#### 詳細
### 末尾
",
    );
}

#[test]
fn line_passes_a_sibling_in_a_group_without_a_frame() {
    // 間の兄弟 バック は、枠を描かないグループの向き (左から右) で子を並べる
    assert_every_line_is_clear(
        "---
markdag:
    direction: LR
    relations:
        chain:
            - 実装 --> 公開
        depends:
            - フロント --> 公開
    groups:
        build: { label: 開発チーム, boundary: true, direction: TB }
        api: { label: API 班, direction: LR }
---
# 新機能
## 実装 %build
### フロント
### バック %api
#### 検索
### インフラ
## 公開
",
    );
}

#[test]
fn joined_line_reaches_a_target_past_two_frames_around_siblings() {
    // 設計チームの枠は、設計 と 調整 だけを囲む (親を含まない)。調整 へも別の線が入る
    assert_every_line_is_clear(
        "---
markdag:
    direction: TB
    relations:
        chain:
            - 告知 --> 調整/日程
        join:
            - 設計/* --> 告知
    groups:
        design: { label: 設計チーム, boundary: true, direction: LR }
---
# 新機能
## 設計 %design
### 画面設計
### API設計
## 調整 %design
### 日程
## 告知
",
    );
}

#[test]
fn joined_line_starts_from_a_parent_and_its_children() {
    // 元の項目に、共通の親そのものも入る
    assert_every_line_is_clear(
        "---
markdag:
    direction: TB
    relations:
        join:
            - 設計/** --> 実装
    groups:
        design: { label: 設計チーム, boundary: true }
---
# 新機能
## 設計 %design
### 画面設計
### API設計
### DB設計
## 実装
",
    );
}

// 行き先が、枠の中の兄弟の最後にいる合流。元の項目の側の枠は、書かないか、向きを書く
#[test]
fn joined_line_goes_around_the_siblings_before_its_target() {
    for (whole, inside) in [("TB", "LR"), ("LR", "TB")] {
        for source_frame in [None, Some(whole), Some(inside)] {
            for target in ["表の処理をつくる", "統合"] {
                let (group, tag) = match source_frame {
                    Some(turn) => (
                        format!(
                            "        design: {{ label: 設計チーム, boundary: true, direction: {turn} }}\n"
                        ),
                        " %design",
                    ),
                    None => (String::new(), ""),
                };
                assert_every_line_is_clear(&format!(
                    "---
markdag:
    direction: {whole}
    groups:
{group}        build: {{ label: 開発チーム, boundary: true, direction: {inside} }}
    relations:
        join:
            - 設計/* --> 実装/{target}
---
# 計画
## 設計{tag}
### 画面
### 帳票
## 実装 %build
### 表の処理をつくる
### 裏の処理をつくる
### 統合
"
                ));
            }
        }
    }
}
