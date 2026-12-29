// 配置の結果の edges に入る線の端と点が、決まった道筋 (routing) と同じこと。
// edges だけを読む使い方でも、描く線と同じ場所が分かる
mod common;

use common::routing::Plan;
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document_with_routing};
use markdag_core::layout::project::VisibleEdgeKind;
use markdag_core::layout::routing::RoutingInput;

const FRAMED: &str = "---
markdag:
    relations:
        depends:
            - 実装/画面 --> 調査
            - 調査/計測 --> 実装/保存
    groups:
        team: { label: チーム, boundary: true }
---
# 計画
## 調査
### 計測
## 実装 %team
### 画面
### 保存
";

// 枠の中と外で向きが違い、合流、戻る線、親を含まない枠がある
const DIRECTED: &str = "---
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
        depends:
            - 実装/保存 --> 設計/画面
    groups:
        design: { label: 設計チーム, boundary: true, direction: LR }
        items: { label: 項目, boundary: true, direction: LR }
---
# 計画
## 設計 %design
### 画面
### 帳票
## 実装
### 表示 %items
### 保存 %items
### 検査
";

fn laid_out(source: &str, routing: &RoutingInput) -> LayoutDocumentResult {
    let (plan, _) = Plan::from_markdown(source).expect("並べられる図");
    let options = Some(plan.options());
    layout_document_with_routing(
        &plan.input,
        &plan.groups,
        &plan.groups_of,
        options,
        None,
        routing,
    )
    .expect("並べられる図")
}

#[test]
fn ends_and_points_are_those_of_the_drawn_line() {
    for source in [FRAMED, DIRECTED] {
        let result = laid_out(source, &RoutingInput::default());
        assert_eq!(result.edges.len(), result.graph.edges.len());
        assert_eq!(result.routing.lines.len(), result.edges.len());
        for line in &result.routing.lines {
            let placed = &result.edges[line.edge.expect("edges の番号")];
            assert_eq!(placed.points.as_ref(), Some(&line.points));
            assert_eq!(Some(&placed.source), line.points.first());
            assert_eq!(Some(&placed.target), line.points.last());
        }
        for (placed, edge) in result.edges.iter().zip(&result.graph.edges) {
            assert_eq!(placed.edge, *edge, "graph の edges と同じ並び");
            let parent = result.graph.layout_parent.get(&edge.target);
            assert_eq!(placed.is_layout_link, parent == Some(&edge.source));
        }
    }
}

#[test]
fn line_that_is_not_drawn_has_no_points_and_ends_at_the_corners() {
    let root = 1;
    let routing = RoutingInput {
        hidden_root: Some(root),
        ..RoutingInput::default()
    };
    let result = laid_out(FRAMED, &routing);
    let (hidden, drawn): (Vec<_>, Vec<_>) = result
        .edges
        .iter()
        .partition(|placed| placed.edge.source == root);
    assert!(!hidden.is_empty() && !drawn.is_empty());
    assert!(drawn.iter().all(|placed| placed.points.is_some()));
    for placed in hidden {
        assert_eq!(placed.edge.kind, VisibleEdgeKind::Tree);
        assert_eq!(placed.points, None);
        let (from, to) = (result.rects[&root], result.rects[&placed.edge.target]);
        assert_eq!(placed.source, [from.x + from.width, from.y + from.height]);
        assert_eq!(placed.target, [to.x, to.y + to.height]);
    }
}
