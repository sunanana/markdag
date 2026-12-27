// 差分の、人と AI が読む文字の出力。件数、ノード、閉じた枝の中、線、frontmatter、外のファイル、診断の順に、1 つの違いを 1 行から書く。
// 差分のデータと、比べたときに読んだノードの名前だけから作り、原文は読み直さない。
use std::collections::{HashMap, HashSet};
use std::ops::Range;

use indexmap::IndexMap;

use super::content::{Content, NameStep, content_diff, name_end};
use super::sequence::{Interner, Work, degree};
use super::shape::ListPlace;
use super::types::{
    ChangeStatus, CodeLine, CodeOp, ContentPart, CountedDiff, DetailsDiff, DiffInput, DiffSummary,
    Enclosure, ExternalKind, FromTo, IconChange, MoveKind, NodeDiff, NodeMove, NodeRef, NodeSide,
    NodeStatus, Op, Side, Surface, TagChange, ValueStep, VisibleDiff,
};
use super::visible::{initial_visibility, visible_diff};
use super::{CONTENT_WORK, ComparedDocument, Comparison, compare};
use crate::model::tags::format_tag;
use crate::model::util::{JsValue, js_json_stringify, to_u32};
use crate::native::to_js_value;
use crate::types::{Diagnostic, NodeKind, NodeTag, SourcePosition};

const NOTHING: &str = "差分はありません";
const ONLY_SOURCE: &str = "差分はありません (原文の文字は違いますが、図と設定に関わる所は同じです)";
const ONLY_LISTS: &str = "差分はありません (リストの分け方だけが違います)";
const LIMITED: &str = "大きいので、一部を粗く比べました (動いた・変わったが、削除と追加になっていることなどがあります)";
const ONLY_BREAKS: &str = "改行や段落の切れ目だけが違う";
const ONLY_EMPTY_CELLS: &str = "空のセルだけが違う";
// 表の行の、セルの間
const BETWEEN_CELLS: &str = " | ";
// 変わった行と次の変わった行の間に、変わっていない行があるときに入れる行
const SKIPPED: &str = "…";
// 文字のない表の行
const EMPTY_ROW: &str = "空の行";
const EMPTY_CODE: &str = "空のコードブロック";
const NONE: &str = "なし";
const UNNAMED: &str = "(名前なし)";
// 名前のないノードを呼ぶときの、中身の文字数の上限
const NAME_LENGTH: usize = 24;

/// 2 つのドキュメントを比べて文字にする。コマンドと MCP サーバーが返すもので、見えているかは図を最初に描いた状態で数える。
/// json なら `{ "diff": ..., "visible": ... }` の 1 行。数と欄は JSON.stringify と同じ規則で書く (有限でない数は null)
pub fn report(base: &DiffInput, next: &DiffInput, json: bool) -> String {
    let comparison = compare(base, next);
    let visible = visible_diff(
        &CountedDiff::from(&comparison.diff),
        &initial_visibility(&comparison.next),
    );
    if !json {
        return format_diff(&comparison, &visible);
    }
    let whole = JsValue::Object(IndexMap::from([
        ("diff".to_string(), to_js_value(&comparison.diff)),
        ("visible".to_string(), to_js_value(&visible)),
    ]));
    js_json_stringify(&whole)
}

/// 差分を文字にする。終わりに改行は付けない
pub fn format_diff(comparison: &Comparison, visible: &VisibleDiff) -> String {
    let mut writer = Writer {
        comparison,
        visible,
        work: Work::new(CONTENT_WORK),
    };
    let mut lines = writer.changes();
    if !lines.is_empty() {
        let mut counts = writer.counts();
        counts.append(&mut lines);
        lines = counts;
    } else if only_lists_differ(comparison) {
        lines.push(ONLY_LISTS.to_string());
    } else if comparison.diff.source_changed {
        lines.push(ONLY_SOURCE.to_string());
    } else {
        lines.push(NOTHING.to_string());
    }
    if comparison.diff.limited || writer.work.limited {
        lines.push(LIMITED.to_string());
    }
    lines.join("\n")
}

// 書く違いがないときに、リストの分け方が違うか。件数に入れない名前のない入れ物が増えたか減ったか、組になったノードの、
// 図の木での親 (項目が 1 つのリストには入れ物がないので、つなぐと変わる) が組になっていない
fn only_lists_differ(comparison: &Comparison) -> bool {
    let Comparison { diff, base, next } = comparison;
    let next_of: HashMap<u32, u32> = diff.matches.iter().copied().collect();
    let kept = |&(before, after): &(u32, u32)| match (base.parent_of(before), next.parent_of(after))
    {
        (Some(before), Some(after)) => next_of.get(&before) == Some(&after),
        (before, after) => before == after,
    };
    !(diff.nodes.is_empty() && diff.removed.is_empty() && diff.matches.iter().all(kept))
}

// ノードの場所。親 (None なら一番上) と、同じ親の 1 つ前の兄弟
#[derive(Clone, Copy)]
struct Spot {
    parent: Option<NodeSide>,
    after: Option<NodeSide>,
}

struct Writer<'c> {
    comparison: &'c Comparison,
    visible: &'c VisibleDiff,
    // 名前と残りを分けて比べ直すときの、計算の量
    work: Work,
}

impl Writer<'_> {
    fn counts(&self) -> Vec<String> {
        let DiffSummary {
            added,
            removed,
            changed,
            moved,
            relations_added,
            relations_removed,
            frontmatter,
            ..
        } = self.comparison.diff.summary;
        let VisibleDiff {
            visible, hidden, ..
        } = self.visible;
        vec![
            format!(
                "追加 {added} / 削除 {removed} / 変更 {changed} / 移動 {moved} / 線 +{relations_added} -{relations_removed} / frontmatter {frontmatter}"
            ),
            format!("表示中の差分 {visible} 件 / 隠れている差分 {hidden} 件"),
        ]
    }

    fn changes(&mut self) -> Vec<String> {
        let mut lines = Vec::new();
        self.nodes(&mut lines);
        self.closed_branches(&mut lines);
        self.relations(&mut lines);
        self.settings(&mut lines);
        lines
    }

    // ---- ノード ----

    fn nodes(&mut self, lines: &mut Vec<String>) {
        let diff = &self.comparison.diff;
        for node in diff.nodes.iter().filter(|node| node.counted) {
            let status = match node.status {
                NodeStatus::Added => "追加",
                NodeStatus::Moved => "移動",
                NodeStatus::Changed => "変更",
            };
            let before = match node.base_id {
                Some(id) if id != node.id => format!(" (旧 #{id})"),
                _ => String::new(),
            };
            let name = self.comparison.next.title(node.id);
            let line = (node.line).map_or(String::new(), |line| format!(" ({line} 行目)"));
            lines.push(format!("{status} #{}{before} {name}{line}", node.id));
            self.changes_of(node, lines);
        }
        for node in diff.removed.iter().filter(|node| node.counted) {
            let name = self.comparison.base.title(node.base_id);
            let line = (node.line).map_or(String::new(), |line| format!(" (前の {line} 行目)"));
            lines.push(format!("削除 (旧 #{}) {name}{line}", node.base_id));
        }
    }

    fn changes_of(&mut self, node: &NodeDiff, lines: &mut Vec<String>) {
        let mut write = |title: &str, text: String| {
            // 下に何行か並ぶものは、改行から始まる
            let gap = if text.starts_with('\n') { "" } else { " " };
            lines.push(format!("    {title}:{gap}{text}"));
        };
        if let (Some(moved), Some(base_id)) = (&node.moved, node.base_id) {
            write("場所", self.places(node.id, base_id, moved));
        }
        if let Some(content) = &node.content {
            let (name, rest) = self.name_and_rest(node, &content.parts);
            let name = name.filter(|line| line.marked);
            if rest.is_marked() {
                name.into_iter().for_each(|line| write("名前", line.text));
                write("中身", under(rest.lines.iter()));
            } else {
                match name {
                    Some(line) => write("名前", line.text),
                    None => write("中身", rest.unmarked().to_string()),
                }
            }
        }
        if let Some(task) = &node.task {
            let state =
                |state: Option<crate::types::TaskState>| state.map_or(NONE, |it| it.as_str());
            write("タスク", arrow(state(task.from), state(task.to)));
        }
        if let Some(text) = node.details.as_ref().and_then(details_text) {
            write("詳細", text);
        }
        if let Some(tags) = &node.tags {
            // 足した、消した、値が変わったの順
            let mut tags: Vec<&TagChange> = tags.iter().collect();
            tags.sort_by_key(|tag| match tag.status {
                ChangeStatus::Added => 0,
                ChangeStatus::Removed => 1,
                ChangeStatus::Changed => 2,
            });
            write("タグ", listed(tags.into_iter().map(tag_text)));
        }
        // 受け継いだ分だけの増減は、受け継ぐ元のノードの行で分かる
        if let Some(groups) = node.groups.as_ref().filter(|groups| !groups.own.is_empty()) {
            let added = groups.own.added.iter().map(|group| format!("+{group}"));
            let removed = groups.own.removed.iter().map(|group| format!("-{group}"));
            write("グループ", listed(added.chain(removed)));
        }
        if let Some(milestone) = &node.milestone {
            let has = |milestone: bool| if milestone { "あり" } else { NONE };
            write(
                "マイルストーン",
                arrow(has(milestone.from), has(milestone.to)),
            );
        }
        if let Some(id) = &node.ref_id {
            let text = |id: &Option<String>| id.clone().unwrap_or_else(|| NONE.to_string());
            write("$id", arrow(&text(&id.from), &text(&id.to)));
        }
        if let Some(kind) = &node.node_kind {
            write("種類", arrow(kind_text(kind.from), kind_text(kind.to)));
        }
        if let Some(fold) = &node.fold {
            write(
                "折りたたみ",
                arrow(fold_text(fold.from), fold_text(fold.to)),
            );
        }
        for icons in node.icons.iter().flatten() {
            let title = match icons.surface {
                Surface::Node | Surface::None => "ロゴ",
                Surface::Details => "詳細のロゴ",
                Surface::Tags => "タグのロゴ",
            };
            write(title, icons_text(icons));
        }
        if let Some(text) = node.format.as_ref().map(format_text) {
            write("飾り", text);
        }
        let details = node.details.as_ref();
        if let Some(text) = details
            .and_then(|details| details.format.as_ref())
            .map(format_text)
        {
            write("詳細の飾り", text);
        }
    }

    // 中身の差分の、名前の行と、残りの中身。前と後の名前の終わりがそろっていれば、1 つの列のまま読む。
    // そろっていないか、片方にしか名前がなければ、比べた本体を名前と残りに分け、名前どうしと残りどうしを別々に比べ直す
    fn name_and_rest(
        &mut self,
        node: &NodeDiff,
        parts: &[ContentPart],
    ) -> (Option<ContentLine>, ContentLines) {
        let Comparison { base, next, .. } = self.comparison;
        let named = [
            node.base_id.is_some_and(|id| base.is_named(id)),
            next.is_named(node.id),
        ];
        if named == [false, false] {
            return (None, ContentLines::of(parts));
        }
        if named == [true, true] && names_end_together(parts) {
            return first_line_and_rest(parts);
        }
        let bodies = [
            node.base_id.map_or("", |id| base.body(id)),
            next.body(node.id),
        ];
        let halves = [0, 1].map(|at| {
            let whole = Content::of(bodies[at]);
            if named[at] {
                whole.split_name()
            } else {
                (Content::default(), whole)
            }
        });
        let [base, next] = &halves;
        let name = content_diff(&base.0, &next.0, &mut self.work);
        let rest = content_diff(&base.1, &next.1, &mut self.work);
        let name = ContentLines::of(&name.parts).lines.into_iter().next();
        (name, ContentLines::of(&rest.parts))
    }

    // 動く前と後の場所。前は前のドキュメントの、後は後のドキュメントのノードで書く (moved.from は、後の図に残像を置く場所で、
    // 後で足したノードを指すことがあるので使わない)。親の名前で見分けられなければ、直前の兄弟か、いちばん上にあることで書く。
    // それも同じ文字になるなら、見分けられるまで上の名前を足す。一番上まで足しても同じなら、同じ親の下では何番目のリストかを、
    // それも同じなら、すぐ前のリストの最後の項目を添える。どれも同じなら番号を添える
    fn places(&self, node: u32, base_id: u32, moved: &NodeMove) -> String {
        let base = self.place_before(base_id);
        let next = Spot {
            parent: moved.to.parent.as_ref().map(NodeRef::node),
            after: moved.to.after.as_ref().map(NodeRef::node),
        };
        let mut lists = (None, None);
        match moved.kind {
            MoveKind::Reparent => {
                let (from, to) = (self.under(base), self.under(next));
                if from != to {
                    return arrow(&from, &to);
                }
            }
            MoveKind::Reorder => {
                lists = (
                    self.comparison.base.list_place(base_id),
                    self.comparison.next.list_place(node),
                );
            }
        }
        let is_head = base.after.is_none() && next.after.is_none();
        let other_list = matches!(lists, (Some(from), Some(to)) if from.order != to.order);
        // 先頭には、ほかにもリストがあれば、いつも何番目のリストかを添える
        let place = |spot: Spot, list: Option<ListPlace>, levels: usize| {
            let place = self.landmark(spot, levels);
            match list.filter(|list| spot.after.is_none() && !list.only) {
                Some(list) => format!("{place} ({} 番目のリスト)", list.order),
                None => place,
            }
        };
        let (from, to) = (self.landmark(base, 0), self.landmark(next, 0));
        if from != to || (is_head && other_list) {
            return arrow(&place(base, lists.0, 0), &place(next, lists.1, 0));
        }
        // 上の名前が先に尽きた側は None
        let above = |spot: Spot| {
            let names = (self.landmark_of(spot).0.into_iter()).flat_map(|at| {
                let document = self.document(at.side);
                (document.named_above(at.id)).map(|id| document.title(id))
            });
            names.map(Some).chain(std::iter::repeat(None))
        };
        let mut names =
            (above(base).zip(above(next))).take_while(|(from, to)| from.is_some() || to.is_some());
        if let Some(level) = names.position(|(from, to)| from != to) {
            let level = level + 1;
            return arrow(&place(base, lists.0, level), &place(next, lists.1, level));
        }
        if let (Some(before), Some(after)) = lists {
            if other_list {
                let of_list =
                    |place: &str, list: ListPlace| format!("{place} ({} 番目のリスト)", list.order);
                return arrow(&of_list(&from, before), &of_list(&to, after));
            }
            let last = |document: &ComparedDocument, list: ListPlace| {
                let item = list.before.filter(|_| is_head)?;
                Some(document.quoted(to_u32(item) + 1, ""))
            };
            let items = (
                last(&self.comparison.base, before),
                last(&self.comparison.next, after),
            );
            if let (Some(before_item), Some(after_item)) = items
                && before_item != after_item
            {
                let of_list = |place: &str, list: ListPlace, item: &str| {
                    format!("{place} ({} 番目のリスト、{item}の次)", list.order)
                };
                return arrow(
                    &of_list(&from, before, &before_item),
                    &of_list(&to, after, &after_item),
                );
            }
        }
        arrow(
            &self.numbered_landmark(base, self.comparison.base.list_place(base_id)),
            &self.numbered_landmark(next, self.comparison.next.list_place(node)),
        )
    }

    // 前のドキュメントの中の場所。親と、同じ親の 1 つ前の兄弟
    fn place_before(&self, base_id: u32) -> Spot {
        let parent_of = |id: u32| self.comparison.base.parent_of(id);
        let parent = parent_of(base_id);
        // 番号は上から順に付いているので、1 つ前の番号は、親か、すぐ前の兄弟か、その配下
        let before = base_id
            .checked_sub(1)
            .filter(|&id| id > 0 && Some(id) != parent);
        let sibling = before.and_then(|before| {
            std::iter::successors(Some(before), |&id| parent_of(id))
                .find(|&id| parent_of(id) == parent)
        });
        let of_base = |id: u32| NodeSide {
            side: Side::Base,
            id,
        };
        Spot {
            parent: parent.map(of_base),
            after: sibling.map(of_base),
        }
    }

    fn under(&self, place: Spot) -> String {
        match self.named_parent(place) {
            Some(parent) => format!("{}の下", self.quoted(parent)),
            None => "一番上".to_string(),
        }
    }

    // 場所を書く目印のノードと、そのどこか
    fn landmark_of(&self, place: Spot) -> (Option<NodeSide>, &'static str) {
        match place.after {
            Some(sibling) => (Some(sibling), "後ろ"),
            None => (self.named_parent(place), "先頭"),
        }
    }

    // 目印で書いた場所。目印の名前には、上の名前を levels 個足す
    fn landmark(&self, place: Spot, levels: usize) -> String {
        match self.landmark_of(place) {
            (Some(node), at) => format!("{}の{at}", self.quoted_with(node, levels)),
            (None, at) => at.to_string(),
        }
    }

    // 番号を添えて書いた場所。ふつうは目印の番号。名前のないリストの先頭なら、そのリストの番号を、ほかにもリストがあれば
    // 何番目かと一緒に書く
    fn numbered_landmark(&self, place: Spot, order: Option<ListPlace>) -> String {
        let (landmark, at) = self.landmark_of(place);
        let list = place.parent.filter(|parent| {
            place.after.is_none() && self.document(parent.side).is_unnamed_list(parent.id)
        });
        let Some(node) = list.or(landmark).or(place.parent) else {
            return at.to_string();
        };
        let number = numbered(node.side, node.id);
        match (landmark, list) {
            (Some(named), Some(_)) => {
                let order = order.filter(|order| !order.only);
                let order = order.map(|order| format!("{} 番目のリスト、", order.order));
                let order = order.unwrap_or_default();
                format!("{}の{at} ({order}{number})", self.quoted(named))
            }
            (Some(named), None) => format!("{}({number}) の{at}", self.quoted(named)),
            (None, _) if self.document(node.side).parent_of(node.id).is_some() => {
                format!("リスト ({number}) の{at}")
            }
            (None, _) => format!("一番上 ({number}) の{at}"),
        }
    }

    // 場所の親。名前のないリストの入れ物なら、それを持つノード
    fn named_parent(&self, place: Spot) -> Option<NodeSide> {
        let mut parent = place.parent?;
        let document = self.document(parent.side);
        while document.is_unnamed_list(parent.id) {
            parent.id = document.parent_of(parent.id)?;
        }
        Some(parent)
    }

    fn document(&self, side: Side) -> &ComparedDocument {
        match side {
            Side::Base => &self.comparison.base,
            Side::Next => &self.comparison.next,
        }
    }

    fn quoted(&self, node: NodeSide) -> String {
        self.quoted_with(node, 0)
    }

    // 上の名前を levels 個足した、ノードの名前
    fn quoted_with(&self, node: NodeSide, levels: usize) -> String {
        self.document(node.side).quoted_with(node.id, levels)
    }

    fn closed_branches(&self, lines: &mut Vec<String>) {
        for branch in &self.visible.closed {
            let counts = [
                ("変更", branch.changed),
                ("追加", branch.added),
                ("移動", branch.moved),
                ("削除", branch.removed),
            ];
            let counts: Vec<String> = (counts.iter())
                .filter(|(_, count)| *count > 0)
                .map(|(title, count)| format!("{title} {count}"))
                .collect();
            let name = self.comparison.next.title(branch.id);
            let counts = counts.join(" / ");
            lines.push(format!("閉じた枝の中: #{} {name} に {counts}", branch.id));
        }
    }

    // ---- ドキュメントの単位の違い ----

    // 足した線と種類の変わった線は後のドキュメントの、消した線は前のドキュメントの、端点の名前で書く
    fn relations(&self, lines: &mut Vec<String>) {
        let Comparison { diff, base, next } = self.comparison;
        let changes = &diff.relations;
        let added = changes.added.iter().map(|line| line.index);
        let changed = changes.changed.iter().map(|line| line.index);
        let after = LineEnds::of(next, Side::Next, added.chain(changed).collect());
        let removed = changes.removed.iter().map(|line| line.index);
        let before = LineEnds::of(base, Side::Base, removed.collect());
        for (mark, ends, changed) in [
            ("+", &after, &changes.added),
            ("-", &before, &changes.removed),
        ] {
            lines.extend(changed.iter().map(|line| {
                let (ends, kind) = (ends.write(line.index), line.kind.as_str());
                format!("線 {mark} {ends} ({kind})")
            }));
        }
        lines.extend(changes.changed.iter().map(|line| {
            let kinds = arrow(line.from.as_str(), line.to.as_str());
            format!("線の種類 {}: {kinds}", after.write(line.index))
        }));
    }

    fn settings(&self, lines: &mut Vec<String>) {
        let diff = &self.comparison.diff;
        for change in &diff.frontmatter {
            let value = |value: &Option<_>| value.as_ref().map_or(NONE.to_string(), value_text);
            let values = arrow(&value(&change.from), &value(&change.to));
            lines.push(format!("frontmatter {}: {values}", path_text(&change.path)));
        }
        if let Some(order) = &diff.definitions.group_order {
            let order = arrow(&order.from.join("、"), &order.to.join("、"));
            lines.push(format!("グループの定義の順: {order}"));
        }
        for file in &diff.external {
            let kind = match file.kind {
                ExternalKind::Types => "types",
                ExternalKind::Icons => "icons",
                ExternalKind::Logo => "logo",
            };
            // 指す先が増えた・減ったことは、frontmatter かノードの行で分かる
            if file.status == ChangeStatus::Changed {
                let name = &file.reference;
                lines.push(format!("外のファイル {kind} {name} の中身が変わった"));
            }
        }
        let diagnostics = &diff.diagnostics;
        for (mark, issues) in [("+", &diagnostics.added), ("-", &diagnostics.resolved)] {
            lines.extend(issues.iter().map(|issue| diagnostic_text(mark, issue)));
        }
    }
}

// 片方のドキュメントの線の、端点の書き方。同じ名前のノードがそのドキュメントにほかにもあれば、見分けられるまで上の名前を足し、
// 番号を添える
struct LineEnds<'c> {
    document: &'c ComparedDocument,
    side: Side,
    // 同じ名前のノードがほかにもある端点の、足す上の名前の数
    levels: HashMap<u32, usize>,
}

impl<'c> LineEnds<'c> {
    // lines は、書く線の、モデルの relations の添字
    fn of(document: &'c ComparedDocument, side: Side, lines: Vec<u32>) -> Self {
        let mut ends: HashSet<u32> = HashSet::new();
        for line in lines {
            let line = document.model.relations.get(line as usize);
            ends.extend(line.into_iter().flat_map(|line| [line.source, line.target]));
        }
        let levels = document.levels_to_tell_apart(&ends);
        LineEnds {
            document,
            side,
            levels,
        }
    }

    fn write(&self, line: u32) -> String {
        let line = &self.document.model.relations[line as usize];
        arrow(&self.end(line.source), &self.end(line.target))
    }

    fn end(&self, id: u32) -> String {
        match self.levels.get(&id) {
            Some(&levels) => {
                let name = self.document.quoted_with(id, levels);
                format!("{name}({})", numbered(self.side, id))
            }
            None => self.document.quoted(id, ""),
        }
    }
}

// 前のドキュメントの番号には、旧を付ける
fn numbered(side: Side, id: u32) -> String {
    match side {
        Side::Base => format!("旧 #{id}"),
        Side::Next => format!("#{id}"),
    }
}

impl ComparedDocument {
    // ids のうち、同じ名前のノードがほかにもあるものの、見分けるのに足す上の名前の数。一番上まで足しても見分けられなければ、
    // 同じに見えるノードがそれより減らなくなるまでの数
    fn levels_to_tell_apart(&self, ids: &HashSet<u32>) -> HashMap<u32, usize> {
        let mut named: IndexMap<String, Vec<u32>> = IndexMap::new();
        if !ids.is_empty() {
            for id in 1..=to_u32(self.parsed.nodes.len()) {
                named.entry(self.quoted(id, "")).or_default().push(id);
            }
        }
        let mut levels = HashMap::new();
        for same in named.into_values() {
            if same.len() == 1 || !same.iter().any(|id| ids.contains(id)) {
                continue;
            }
            let mut above: Vec<_> = same.iter().map(|&id| self.named_above(id)).collect();
            // ここまでに足した名前が同じものに、同じ番号を付けたもの
            let mut looks = vec![0; same.len()];
            // 同じに見えるノードの数がいちばん少ないときの、その数と、足した名前の数
            let mut fewest = vec![(same.len(), 0); same.len()];
            for level in 1.. {
                let mut paths: Interner<(u32, Option<String>)> = Interner::new();
                let mut reaches_top = true;
                for (look, above) in looks.iter_mut().zip(&mut above) {
                    let name = above.next().map(|id| self.title(id));
                    reaches_top &= name.is_none();
                    *look = paths.id((*look, name));
                }
                let mut counts: HashMap<u32, usize> = HashMap::new();
                for look in &looks {
                    *counts.entry(*look).or_default() += 1;
                }
                for (look, fewest) in looks.iter().zip(&mut fewest) {
                    if counts[look] < fewest.0 {
                        *fewest = (counts[look], level);
                    }
                }
                if reaches_top || fewest.iter().all(|fewest| fewest.0 == 1) {
                    break;
                }
            }
            let each = same.into_iter().zip(fewest);
            levels.extend(each.map(|(id, (_, level))| (id, level)));
        }
        levels
    }

    // ノードの上の、名前のないリストの入れ物を除いたノード。近いものから順
    fn named_above(&self, id: u32) -> impl Iterator<Item = u32> + use<'_> {
        std::iter::successors(self.parent_of(id), |&id| self.parent_of(id))
            .filter(|&id| !self.is_unnamed_list(id))
    }

    // 上の名前を levels 個足した、ノードの名前
    fn quoted_with(&self, id: u32, levels: usize) -> String {
        let mut names: Vec<String> = (self.named_above(id).take(levels))
            .map(|id| self.title(id))
            .collect();
        names.reverse();
        let above: String = names.iter().map(|name| format!("{name} / ")).collect();
        self.quoted(id, &above)
    }

    fn parent_of(&self, id: u32) -> Option<u32> {
        let nodes = &self.parsed.nodes;
        nodes.get((id as usize).wrapping_sub(1))?.parent
    }

    // 項目の入っているリストの場所
    fn list_place(&self, id: u32) -> Option<ListPlace> {
        let places = &self.list_places;
        places.get((id as usize).wrapping_sub(1)).copied().flatten()
    }

    // ノードを呼ぶ名前。名前のないリストの入れ物は最初の項目で、ほかの名前のないノードは中身の最初の文字で呼ぶ
    fn title(&self, id: u32) -> String {
        if self.is_unnamed_list(id) {
            return self.quoted(id, "");
        }
        let Some(name) = self.names.get((id as usize).wrapping_sub(1)) else {
            return UNNAMED.to_string();
        };
        if name.text.is_empty() {
            return UNNAMED.to_string();
        }
        if name.is_name || name.text.chars().count() <= NAME_LENGTH {
            return name.text.clone();
        }
        let start: String = name.text.chars().take(NAME_LENGTH).collect();
        format!("{start}…")
    }

    // 名前をかぎ括弧で囲んだもの。above は、名前の前に足す文字。リストの入れ物は、最初の項目の名前だけを囲む
    fn quoted(&self, id: u32, above: &str) -> String {
        if self.is_unnamed_list(id) {
            return format!("「{above}{}」のリスト", self.title(id + 1));
        }
        format!("「{above}{}」", self.title(id))
    }

    // 比べた本体の HTML
    fn body(&self, id: u32) -> &str {
        let body = self.bodies.get((id as usize).wrapping_sub(1));
        body.map_or("", String::as_str)
    }

    // 1 行目の文字が名前になっているか
    fn is_named(&self, id: u32) -> bool {
        let name = self.names.get((id as usize).wrapping_sub(1));
        name.is_some_and(|name| name.is_name)
    }

    // 名前のないリストの入れ物か。いつも中に項目があり、最初の項目は次の番号
    fn is_unnamed_list(&self, id: u32) -> bool {
        let name = self.names.get((id as usize).wrapping_sub(1));
        name.is_some_and(|name| name.container && !name.is_name)
            && (self.parsed.nodes.get(id as usize)).is_some_and(|child| child.parent == Some(id))
    }
}

// frontmatter の値を JSON で書いたもの。JSON では書けない数 (有限でない数) だけ、YAML の書き方にする
fn value_text(value: &JsValue) -> String {
    if !has_non_finite(value) {
        return js_json_stringify(value);
    }
    match value {
        JsValue::Number(number) if number.is_nan() => ".nan".to_string(),
        JsValue::Number(number) if *number > 0.0 => ".inf".to_string(),
        JsValue::Number(_) => "-.inf".to_string(),
        JsValue::Array(items) => {
            let items: Vec<String> = items.iter().map(value_text).collect();
            format!("[{}]", items.join(","))
        }
        JsValue::Object(entries) => {
            let entries: Vec<String> = (entries.iter())
                .map(|(key, item)| {
                    let key = js_json_stringify(&JsValue::String(key.clone()));
                    format!("{key}:{}", value_text(item))
                })
                .collect();
            format!("{{{}}}", entries.join(","))
        }
        _ => js_json_stringify(value),
    }
}

fn has_non_finite(value: &JsValue) -> bool {
    match value {
        JsValue::Number(number) => !number.is_finite(),
        JsValue::Array(items) => items.iter().any(has_non_finite),
        JsValue::Object(entries) => entries.values().any(has_non_finite),
        _ => false,
    }
}

fn arrow(from: &str, to: &str) -> String {
    format!("{from} → {to}")
}

fn listed(items: impl Iterator<Item = String>) -> String {
    items.collect::<Vec<_>>().join("、")
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn kind_text(kind: NodeKind) -> &'static str {
    match kind {
        NodeKind::Heading => "見出し",
        NodeKind::Item => "項目",
        NodeKind::Root => "ルート",
        NodeKind::List => "リスト",
        NodeKind::Block => "表・コード・画像",
    }
}

fn fold_text(fold: u8) -> &'static str {
    match fold {
        0 => NONE,
        1 => "このノード",
        _ => "配下もすべて",
    }
}

fn icons_text(icons: &IconChange) -> String {
    let added = icons.added.iter().map(|alias| format!("+{alias}"));
    let removed = icons.removed.iter().map(|alias| format!("-{alias}"));
    let redrawn = (icons.redefined.iter()).map(|alias| format!("{alias} の絵が変わった"));
    listed(added.chain(removed).chain(redrawn))
}

fn tag_text(tag: &TagChange) -> String {
    let written = |values: &[String]| {
        format_tag(&NodeTag {
            key: tag.key.clone(),
            values: values.to_vec(),
            // 位置は文字に出ない
            at: SourcePosition {
                line: 1,
                column: 1,
                length: 0,
            },
        })
    };
    // 値だけの書き方は、キーだけの書き方との差 (キーと値の間の記号も除く)
    let key = written(&[]);
    let values = |values: &[String]| written(values)[key.len() + 1..].to_string();
    match tag.status {
        ChangeStatus::Added => format!("+{}", written(&tag.added)),
        ChangeStatus::Removed => format!("-{}", written(&tag.removed)),
        ChangeStatus::Changed => {
            let mut text = format!("{key}:");
            for (op, changed) in [(Op::Insert, &tag.added), (Op::Delete, &tag.removed)] {
                if !changed.is_empty() {
                    text.push_str(&marked(op, &values(changed)));
                }
            }
            text
        }
    }
}

fn path_text(path: &[ValueStep]) -> String {
    let mut text = String::new();
    for step in path {
        match step {
            ValueStep::Index(at) => text.push_str(&format!("[{at}]")),
            ValueStep::Key(key) if is_plain_key(key) => {
                if !text.is_empty() {
                    text.push('.');
                }
                text.push_str(key);
            }
            ValueStep::Key(key) => text.push_str(&format!("[{key:?}]")),
        }
    }
    text
}

// 区切りの点と紛れずに書けるキーか
fn is_plain_key(key: &str) -> bool {
    let confusing =
        |c: char| c.is_whitespace() || c.is_control() || matches!(c, '.' | '[' | ']' | '"' | ':');
    !key.is_empty() && !key.contains(confusing)
}

fn diagnostic_text(mark: &str, issue: &Diagnostic) -> String {
    let (severity, message) = (issue.severity.as_str(), one_line(&issue.message));
    format!("診断 {mark} {severity} [{}] {message}", issue.code)
}

// ---- 中身 ----

fn marked(op: Op, text: &str) -> String {
    match op {
        Op::Equal => text.to_string(),
        Op::Insert => format!("{{+{text}+}}"),
        Op::Delete => format!("[-{text}-]"),
    }
}

// 詳細は原文の行で書く。原文の行が同じなら (参照の先だけが変わったときなど)、描いた文字で書く
// 両方がただ 1 つの段落なら、段落のタグは書かない
fn format_text(format: &FromTo<String>) -> String {
    let (from, to) = (one_line(&format.from), one_line(&format.to));
    match (only_paragraph(&from), only_paragraph(&to)) {
        (Some(from), Some(to)) => arrow(from, to),
        _ => arrow(&from, &to),
    }
}

fn only_paragraph(html: &str) -> Option<&str> {
    let inside = html.strip_prefix("<p>")?.strip_suffix("</p>")?;
    (!inside.contains("<p>")).then_some(inside)
}

// 詳細の、原文の行か描いた文字の違い。飾りやリンク先だけの違いなら None
fn details_text(details: &DetailsDiff) -> Option<String> {
    let lines = below(details.lines.iter().map(|line| {
        let mark = match line.op {
            Op::Equal => return None,
            Op::Insert => "+",
            Op::Delete => "-",
        };
        let gap = if line.text.is_empty() { "" } else { " " };
        Some(format!("{mark}{gap}{}", line.text))
    }));
    if !lines.is_empty() {
        return Some(lines);
    }
    let read = ContentLines::of(&details.content.parts);
    if read.is_marked() {
        return Some(under(read.lines.iter()));
    }
    (details.format.is_none()).then(|| read.unmarked().to_string())
}

// 変わった所のある行だけを、題の下に並べる
fn under<'l>(lines: impl Iterator<Item = &'l ContentLine>) -> String {
    below(lines.map(|line| line.marked.then(|| line.text.clone())))
}

// 変わった行を、題の下に並べる。変わっていない行 (None) は書かずに、変わった行の間にあれば、間があることだけを書く
fn below(lines: impl Iterator<Item = Option<String>>) -> String {
    let mut out = String::new();
    let mut skipped = false;
    for line in lines {
        let Some(line) = line else {
            skipped = true;
            continue;
        };
        if std::mem::take(&mut skipped) && !out.is_empty() {
            out.push_str(&format!("\n        {SKIPPED}"));
        }
        out.push_str(&format!("\n        {line}"));
    }
    out
}

struct ContentLine {
    text: String,
    marked: bool,
}

// 中身の差分を行に分けたもの。段落・項目・表の行と、行の中の改行で分け、消えた文字と足した文字に印を付ける。
// 表の行は、セルの中に改行があっても 1 行にする
#[derive(Default)]
struct ContentLines {
    // 文字のない行は、前から変わっていないものだけを持つ
    lines: Vec<ContentLine>,
    // セルが増えたか減ったか
    cells_changed: bool,
    text: String,
    marked: bool,
    // 今の表の行
    row: RowRead,
    // 外側の表の行 (表の中の表のとき)。空なら、表の行の外にいる
    rows: Vec<RowRead>,
    // 今のセルに文字があるか
    filled: bool,
    // 今のセルの、前の文字との間に切れ目があったか
    apart: bool,
    // 変わっていない切れ目のあとに、まだ文字がないか
    after_kept_gap: bool,
}

// 読んでいる途中の表の行
#[derive(Default)]
struct RowRead {
    // 始まったセルの数
    cells: usize,
    // どれかのセルに文字があるか
    filled: bool,
}

impl ContentLines {
    fn of(parts: &[ContentPart]) -> ContentLines {
        let mut read = ContentLines::default();
        let mut from = 0;
        for range in rows_apart(parts) {
            read.parts(&parts[from..range.start]);
            read.end();
            // 前の行と、後の行。中のセルは印を付けずに、そのまま書く
            for (mark, side) in [("-", Side::Base), ("+", Side::Next)] {
                for row in side_lines(&parts[range.clone()], side) {
                    read.lines.push(ContentLine {
                        text: format!("{mark} {row}"),
                        marked: true,
                    });
                }
            }
            from = range.end;
        }
        read.parts(&parts[from..]);
        read.end();
        read
    }

    fn is_marked(&self) -> bool {
        self.lines.iter().any(|line| line.marked)
    }

    // 印の付いた行がないときの、違いの書き方
    fn unmarked(&self) -> &'static str {
        if self.cells_changed {
            ONLY_EMPTY_CELLS
        } else {
            ONLY_BREAKS
        }
    }

    fn parts(&mut self, parts: &[ContentPart]) {
        for part in parts {
            self.part(part);
        }
    }

    fn end(&mut self) {
        self.end_line(false);
    }

    // 今の行を終える。unchanged は、文字がなくても 1 行と数える、変わっていない行か (コードの行、表の行、改行が続く所)
    fn end_line(&mut self, unchanged: bool) {
        let text = std::mem::take(&mut self.text);
        let marked = std::mem::take(&mut self.marked);
        (self.filled, self.apart) = (false, false);
        if self.rows.is_empty() {
            self.row = RowRead::default();
        }
        if unchanged || !text.trim().is_empty() {
            self.lines.push(ContentLine { text, marked });
        }
    }

    // 段落や項目や改行の切れ目。表の行の中では、行を分けずに空白を空ける
    fn gap(&mut self) {
        if self.rows.is_empty() {
            self.end();
        } else {
            self.apart = true;
        }
    }

    fn push(&mut self, op: Op, text: &str) {
        if std::mem::take(&mut self.apart) && self.filled {
            self.text.push(' ');
        }
        self.after_kept_gap = false;
        self.filled |= !text.is_empty();
        self.row.filled |= !text.trim().is_empty();
        if self.rows.is_empty() {
            self.text.push_str(&marked(op, text));
        } else {
            // セルの中の縦棒を、列の区切りと見分けられるようにする
            self.text.push_str(&marked(op, &text.replace('|', "\\|")));
        }
        self.marked |= op != Op::Equal;
    }

    fn part(&mut self, part: &ContentPart) {
        let in_line = is_in_line(part);
        self.part_text(part);
        self.after_kept_gap |= !in_line && op_of(part) == Op::Equal;
    }

    fn part_text(&mut self, part: &ContentPart) {
        match part {
            ContentPart::Text { op, text } => self.push(*op, text),
            ContentPart::Open { op, of } => match of {
                Enclosure::Row => {
                    self.end();
                    self.rows.push(std::mem::take(&mut self.row));
                }
                Enclosure::Cell => {
                    if self.row.cells > 0 {
                        self.text.push_str(BETWEEN_CELLS);
                    }
                    self.row.cells += 1;
                    self.cells_changed |= *op != Op::Equal;
                    (self.filled, self.apart) = (false, false);
                }
                Enclosure::Block | Enclosure::Item => self.gap(),
            },
            ContentPart::Close { op, of } => match of {
                Enclosure::Row => {
                    if !self.row.filled {
                        self.empty_line(*op, EMPTY_ROW);
                    }
                    self.end_line(*op == Op::Equal);
                    let inside = std::mem::take(&mut self.row);
                    self.row = self.rows.pop().unwrap_or_default();
                    self.row.filled |= inside.filled;
                }
                Enclosure::Cell => {}
                Enclosure::Block | Enclosure::Item => self.gap(),
            },
            // 変わっていない切れ目に改行が続けば、間に文字のない行がある
            ContentPart::Break { op: Op::Equal } if self.after_kept_gap && self.rows.is_empty() => {
                self.end_line(true);
            }
            ContentPart::Break { .. } => self.gap(),
            ContentPart::Math { op, tex, block } => {
                let fence = if *block { "$$" } else { "$" };
                self.push(*op, &format!("{fence}{}{fence}", one_line(tex)));
            }
            ContentPart::Image { op, src, alt } => self.push(*op, &format!("![{alt}]({src})")),
            ContentPart::Icon { op, alias } => self.push(*op, &format!(":{alias}:")),
            ContentPart::Code {
                op,
                base_language,
                language,
                lines,
            } => {
                self.gap();
                if *op == CodeOp::Change && base_language != language {
                    let text =
                        |language: &Option<String>| language.clone().unwrap_or(NONE.to_string());
                    let languages = arrow(&text(base_language), &text(language));
                    self.push(Op::Equal, &format!("コードの言語: {languages}"));
                    self.marked = true;
                    self.gap();
                } else if lines.is_empty() {
                    self.empty_code(op_of(part), &empty_code_name(base_language, language));
                }
                for line in lines {
                    self.code_line(line);
                    if self.rows.is_empty() {
                        self.end_line(line.op == CodeOp::Equal);
                    } else {
                        self.gap();
                    }
                }
            }
        }
    }

    // 行のないコードブロック。表の行の外では、足したか消えたかを行の頭に書く
    fn empty_code(&mut self, op: Op, name: &str) {
        if self.rows.is_empty() {
            self.empty_line(op, name);
        } else {
            self.push(op, name);
        }
        self.gap();
    }

    // 文字のないものだけの行。何かを名前で書き、足したか消えたかを頭に書く
    fn empty_line(&mut self, op: Op, name: &str) {
        self.text = match op {
            Op::Equal => name.to_string(),
            Op::Insert => format!("+ {name}"),
            Op::Delete => format!("- {name}"),
        };
        self.marked |= op != Op::Equal;
    }

    fn code_line(&mut self, line: &CodeLine) {
        let text = line.text.as_deref().unwrap_or_default();
        match line.op {
            CodeOp::Equal => self.push(Op::Equal, text),
            CodeOp::Insert => self.push(Op::Insert, text),
            CodeOp::Delete => self.push(Op::Delete, text),
            CodeOp::Change => {
                for part in line.parts.iter().flatten() {
                    self.push(part.op, &part.text);
                }
            }
        }
    }
}

// 1 つの列のままの、名前の行と、残りの中身
fn first_line_and_rest(parts: &[ContentPart]) -> (Option<ContentLine>, ContentLines) {
    let mut read = ContentLines::of(parts);
    let first = (read.lines.iter()).position(|line| !line.text.trim().is_empty());
    let name = first.and_then(|first| read.lines.drain(..=first).next_back());
    (name, read)
}

// 名前の終わりが、前と後でそろっているか (2 つの終わりの間に、名前の長い側の文字がないこと)
fn names_end_together(parts: &[ContentPart]) -> bool {
    let [base, next] = SIDES.map(|side| end_of_name(parts, side));
    let longer = if base > next { Side::Base } else { Side::Next };
    let mut between = parts[base.min(next)..base.max(next)].iter();
    !between.any(|part| is_in_line(part) && is_on(op_of(part), longer))
}

// 片方だけを読んだときの、名前の終わり
fn end_of_name(parts: &[ContentPart], side: Side) -> usize {
    let own: Vec<usize> = (0..parts.len())
        .filter(|&at| is_on(op_of(&parts[at]), side))
        .collect();
    let steps = own.iter().map(|&at| match &parts[at] {
        ContentPart::Code { .. }
        | ContentPart::Open {
            of: Enclosure::Row, ..
        } => NameStep::Block,
        part if is_in_line(part) => NameStep::Word {
            filled: !text_of_side(part, side).trim().is_empty(),
        },
        _ => NameStep::Gap,
    });
    name_end(steps).map_or(parts.len(), |end| own[end])
}

// 行の中に書くものか (文字、数式、画像、ロゴ)
fn is_in_line(part: &ContentPart) -> bool {
    match part {
        ContentPart::Text { .. }
        | ContentPart::Math { .. }
        | ContentPart::Image { .. }
        | ContentPart::Icon { .. } => true,
        ContentPart::Break { .. }
        | ContentPart::Open { .. }
        | ContentPart::Close { .. }
        | ContentPart::Code { .. } => false,
    }
}

fn empty_code_name(base_language: &Option<String>, language: &Option<String>) -> String {
    match language.as_ref().or(base_language.as_ref()) {
        Some(language) => format!("{EMPTY_CODE} ({language})"),
        None => EMPTY_CODE.to_string(),
    }
}

// 差分のうち、前だけか後だけの中身の行
fn side_lines(parts: &[ContentPart], side: Side) -> Vec<String> {
    let mut read = ContentLines::default();
    for part in parts {
        if let Some(part) = part_of_side(part, side) {
            read.part(&part);
        }
    }
    read.end();
    let lines = read.lines.into_iter().map(|line| line.text);
    lines.filter(|line| !line.trim().is_empty()).collect()
}

fn is_on(op: Op, side: Side) -> bool {
    match op {
        Op::Equal => true,
        Op::Delete => side == Side::Base,
        Op::Insert => side == Side::Next,
    }
}

fn op_of(part: &ContentPart) -> Op {
    match part {
        ContentPart::Text { op, .. }
        | ContentPart::Break { op }
        | ContentPart::Open { op, .. }
        | ContentPart::Close { op, .. }
        | ContentPart::Math { op, .. }
        | ContentPart::Image { op, .. }
        | ContentPart::Icon { op, .. } => *op,
        ContentPart::Code { op, .. } => match op {
            CodeOp::Equal | CodeOp::Change => Op::Equal,
            CodeOp::Insert => Op::Insert,
            CodeOp::Delete => Op::Delete,
        },
    }
}

fn set_op(part: &mut ContentPart, to: Op) {
    match part {
        ContentPart::Text { op, .. }
        | ContentPart::Break { op }
        | ContentPart::Open { op, .. }
        | ContentPart::Close { op, .. }
        | ContentPart::Math { op, .. }
        | ContentPart::Image { op, .. }
        | ContentPart::Icon { op, .. } => *op = to,
        ContentPart::Code { op, .. } => *op = to.into(),
    }
}

// 前だけか後だけを読んだときの、差分の 1 つ。変わっていないものにする。その側になければ None
fn part_of_side(part: &ContentPart, side: Side) -> Option<ContentPart> {
    if !is_on(op_of(part), side) {
        return None;
    }
    let mut own = part.clone();
    set_op(&mut own, Op::Equal);
    if let ContentPart::Code {
        base_language,
        language,
        lines,
        ..
    } = &mut own
    {
        match side {
            Side::Base => language.clone_from(base_language),
            Side::Next => base_language.clone_from(language),
        }
        *lines = (lines.iter())
            .filter_map(|line| code_line_of_side(line, side))
            .collect();
    }
    Some(own)
}

fn code_line_of_side(line: &CodeLine, side: Side) -> Option<CodeLine> {
    let here = match line.op {
        CodeOp::Equal | CodeOp::Change => true,
        CodeOp::Insert => side == Side::Next,
        CodeOp::Delete => side == Side::Base,
    };
    let text = line.text.clone().unwrap_or_else(|| {
        (line.parts.iter().flatten())
            .filter(|part| is_on(part.op, side))
            .map(|part| part.text.as_str())
            .collect()
    });
    here.then_some(CodeLine {
        op: CodeOp::Equal,
        text: Some(text),
        parts: None,
    })
}

// ---- 表の行 ----

const SIDES: [Side; 2] = [Side::Base, Side::Next];
// 表の中の表の代わりに、外側のセルの文字にするもの
const INNER_TABLE: &str = "…";

// 差分の中の表の行。前と後の両方にある行は 1 つで表す
struct Row {
    // 差分の中の範囲 (前と後で終わりが違えば、広いほう)
    parts: Range<usize>,
    closed: bool,
    // 1 本の行にしたときの、始まったセルの数
    written: usize,
    // 前と後の、セルごとの文字
    cells: [Vec<String>; 2],
    apart: bool,
}

impl Row {
    fn at(start: usize) -> Self {
        Row {
            parts: start..start + 1,
            closed: false,
            written: 0,
            cells: [Vec::new(), Vec::new()],
            apart: false,
        }
    }

    // 今のセルに文字を足す。1 本の行に書くと、その側での本当の列と違う列に見えるなら、行を分ける
    fn fill(&mut self, side: usize, text: &str) {
        self.apart |= self.cells[side].len() != self.written;
        if let Some(cell) = self.cells[side].last_mut() {
            cell.push_str(text);
        }
    }

    fn close(&mut self, end: usize) {
        self.apart |= self.closed && self.parts.end != end;
        self.parts.end = self.parts.end.max(end);
        self.closed = true;
    }

    // 文字のなくなった列のどれかと、文字の入った列のどれかが、似た文字か。文字を変えながら別の列へ動いたもの
    fn moved_while_changing(&self) -> bool {
        let [base, next] = &self.cells;
        // 文字があって、もう片方の同じ列に文字がないセル
        let only_in = |cells: &[String], others: &[String]| -> Vec<Letters> {
            let empty = |at: usize| others.get(at).is_none_or(String::is_empty);
            let own =
                (cells.iter().enumerate()).filter(|(at, cell)| !cell.is_empty() && empty(*at));
            own.map(|(_, cell)| Letters::of(cell)).collect()
        };
        let (emptied, filled) = (only_in(base, next), only_in(next, base));
        (emptied.iter()).any(|from| filled.iter().any(|to| from.is_alike(to)))
    }
}

// セルの中の文字ごとの数。列の組ごとに数え直さないように、セルごとに 1 回だけ数える
struct Letters {
    // 文字の順
    counts: Vec<(char, usize)>,
    total: usize,
}

impl Letters {
    fn of(text: &str) -> Self {
        let mut letters: Vec<char> = text.chars().collect();
        letters.sort_unstable();
        let runs = letters.chunk_by(|a, b| a == b);
        Letters {
            counts: runs.map(|run| (run[0], run.len())).collect(),
            total: letters.len(),
        }
    }

    // 半分以上の文字が同じか (順は見ない)
    fn is_alike(&self, other: &Letters) -> bool {
        let enough = |same: usize| degree(same, self.total + other.total) >= 0.5;
        // 長さが違いすぎれば、数えなくても分かる
        if !enough(self.total.min(other.total)) {
            return false;
        }
        let mut others = other.counts.iter().peekable();
        let same = self.counts.iter().map(|&(letter, count)| {
            while others.next_if(|(other, _)| *other < letter).is_some() {}
            let found = others.next_if(|(other, _)| *other == letter);
            found.map_or(0, |(_, other)| count.min(*other))
        });
        enough(same.sum())
    }
}

// 前か後の、差分の 1 つの文字。文字のないもの (切れ目など) なら空
fn text_of_side(part: &ContentPart, side: Side) -> String {
    match part {
        ContentPart::Text { text, .. } => text.clone(),
        ContentPart::Math { tex, .. } => tex.clone(),
        ContentPart::Image { src, alt, .. } => format!("{alt} {src}"),
        ContentPart::Icon { alias, .. } => alias.clone(),
        ContentPart::Code {
            base_language,
            language,
            lines,
            ..
        } if lines.is_empty() => empty_code_name(base_language, language),
        ContentPart::Code { lines, .. } => (lines.iter())
            .filter_map(|line| code_line_of_side(line, side)?.text)
            .collect(),
        ContentPart::Break { .. } | ContentPart::Open { .. } | ContentPart::Close { .. } => {
            String::new()
        }
    }
}

// 前と後を 1 本に並べると、文字のあるセルの列や行が分からなくなる所。前の行と後の行を別々に書く。
// 順に並び、重ならない
fn rows_apart(parts: &[ContentPart]) -> Vec<Range<usize>> {
    let mut rows: Vec<Row> = Vec::new();
    // 前と後の、開いている行 (rows の添字)
    let mut open: [Vec<usize>; 2] = [Vec::new(), Vec::new()];
    for (at, part) in parts.iter().enumerate() {
        let op = op_of(part);
        let sides: Vec<usize> = (0..2).filter(|&side| is_on(op, SIDES[side])).collect();
        // 前と後の、一番内側の行
        let inside = [open[0].last().copied(), open[1].last().copied()];
        // 前と後で違う行に入っている、同じもの
        let crossed = op == Op::Equal && inside[0] != inside[1];
        match part {
            ContentPart::Open {
                of: Enclosure::Row, ..
            } => {
                for side in sides {
                    open[side].push(rows.len());
                }
                rows.push(Row::at(at));
            }
            ContentPart::Close {
                of: Enclosure::Row, ..
            } => {
                for side in sides {
                    let Some(row) = open[side].pop() else {
                        continue;
                    };
                    rows[row].close(at + 1);
                    rows[row].apart |= crossed;
                    let filled = rows[row].cells[side].iter().any(|cell| !cell.is_empty());
                    if let Some(&outer) = open[side].last().filter(|_| filled) {
                        rows[outer].fill(side, INNER_TABLE);
                    }
                }
            }
            ContentPart::Open {
                of: Enclosure::Cell,
                ..
            } => {
                for &row in sides.iter().filter_map(|&side| inside[side].as_ref()) {
                    rows[row].written += 1;
                }
                for side in sides {
                    if let Some(row) = inside[side] {
                        rows[row].cells[side].push(String::new());
                    }
                }
                // 前と後の両方にある行では、1 つのセルを 2 回数えた
                if let (Op::Equal, false, Some(row)) = (op, crossed, inside[0]) {
                    rows[row].written -= 1;
                }
            }
            _ => {
                for side in sides {
                    let text = text_of_side(part, SIDES[side]);
                    if let Some(row) = inside[side].filter(|_| !text.trim().is_empty()) {
                        rows[row].apart |= crossed;
                        rows[row].fill(side, &text);
                    }
                }
            }
        }
    }
    let mut ranges: Vec<Range<usize>> = Vec::new();
    // 行は始まりの順に並んでいる
    for row in rows {
        if !row.apart && !row.moved_while_changing() {
            continue;
        }
        match ranges.last_mut() {
            Some(last) if row.parts.start < last.end => last.end = last.end.max(row.parts.end),
            _ => ranges.push(row.parts),
        }
    }
    ranges
}
