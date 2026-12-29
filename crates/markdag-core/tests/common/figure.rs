// Markdown から並べて線を引いた図 1 枚。ノードは、書いた文字で指す。
// ラベルの幅は 1 字 8 とみなす
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document_with_routing};
use markdag_core::types::Rect;

use super::routing::{Drawing, DrawnLine, Plan};

pub struct Figure {
    pub plan: Plan,
    pub laid: LayoutDocumentResult,
    pub drawing: Drawing,
}

impl Figure {
    pub fn new(settings: &str, body: &str) -> Self {
        Figure::with_closed(settings, body, &[])
    }

    // closed に名前を書いたノードの枝を閉じておく
    pub fn with_closed(settings: &str, body: &str, closed: &[&str]) -> Self {
        let source = format!("---\nmarkdag:\n{settings}---\n\n# 図\n\n{body}");
        let (mut plan, _) = Plan::from_folded(&source, closed).expect("並べられる図");
        for (index, group) in plan.groups.iter().enumerate() {
            let width = group.label.chars().count() as f64 * 8.0;
            plan.routing.measured.labels.insert(index, width);
        }
        let laid = layout_document_with_routing(
            &plan.input,
            &plan.groups,
            &plan.groups_of,
            Some(plan.options()),
            None,
            &plan.routing,
        )
        .expect("並べられる図");
        plan.rects = laid.rects.clone();
        plan.outlines = laid.frames.iter().map(|frame| frame.outline).collect();
        let drawing = Drawing::of(&plan, laid.routing.clone());
        Figure {
            plan,
            laid,
            drawing,
        }
    }

    pub fn id(&self, label: &str) -> u32 {
        let mut nodes = self.plan.input.nodes.iter();
        let node = nodes.find(|node| node.label == label);
        node.expect("図にあるノード").id
    }

    pub fn rect(&self, label: &str) -> Rect {
        self.plan.rects[&self.id(label)]
    }

    pub fn line(&self, source: &str, target: &str) -> &DrawnLine {
        self.drawing.line(self.id(source), self.id(target))
    }

    pub fn tree_line(&self, source: &str, target: &str) -> &DrawnLine {
        let [source, target] = [source, target].map(|label| self.id(label));
        let mut lines = self.drawing.lines.iter();
        lines
            .find(|line| line.is_tree() && (line.source, line.target) == (source, target))
            .expect("図にあるツリーの線")
    }

    // ツリーの線ではない線
    pub fn arrow(&self, source: &str, target: &str) -> &DrawnLine {
        let [source, target] = [source, target].map(|label| self.id(label));
        let mut lines = self.drawing.lines.iter();
        lines
            .find(|line| !line.is_tree() && (line.source, line.target) == (source, target))
            .expect("図にある矢印")
    }

    // 描く枠の矩形。外側から内側、書いた順
    pub fn frames(&self) -> Vec<Rect> {
        let frames = self.laid.frames.iter();
        frames.filter_map(|frame| frame.outline).collect()
    }

    pub fn frame(&self) -> Rect {
        *self.frames().first().expect("描く枠")
    }

    // 送った回数、広げた回数、上限に当たったか
    pub fn rounds(&self) -> (usize, usize, bool) {
        let stats = &self.laid.routing.stats;
        (stats.pushed, stats.widened, stats.hit_limit)
    }

    // よけるのをあきらめた線がない
    #[track_caller]
    pub fn assert_dodges_everything(&self) {
        let mut forced = self.drawing.lines.iter().filter(|line| line.forced);
        let forced = forced.next().map(|line| &line.points);
        assert_eq!(forced, None, "ノードの上を通る線");
    }
}

pub fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

pub fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}
