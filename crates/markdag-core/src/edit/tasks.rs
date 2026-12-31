// 原文なし。
// タスクの記号の付け外し (toggleTaskMark)。指したノードのうち、記号を書けるもの (原文に自分の行を持つ見出しと、中身が段落から始まる項目。
// 下線の見出しとルートの見出しも) と、記号を外せるタスクだけを見て、1 つでもタスクでないものがあれば、タスクでないものの 1 行目の行頭の印
// (字下げ、リストの印か番号、見出しの #) のあとに未着手の記号 `[ ] ` を書き (タスクのものは状態のまま)、全部タスクなら、外せるものの記号を
// 状態によらず (`[ ]`、`[/]`、`[x]`、`[X]`、`[-]`) あとの空白ごと外す。書けないノードは知らせずに飛ばし、1 つも書けなければ断る。
// 書けないノードは、行を持たないルート、表とコードと画像、名前が空の項目 (記号を書くと解析が記号を名前 `[ ]` に読む)、
// 中身が段落から始まらない項目 (HTML、見出し、引用、コード、表。markdag キーの有無によらない。記号を書くと Markdown の表示で記号が
// コードの字になったりブロックの前に出たりする)、記号を外すと中身の読み方が変わるタスク。
// 名前が印の次の行から始まる項目は、2 行をつないだ 1 行にして記号を書く (間に参照の定義があれば、定義を段落の下へ移す)。
// 記号を外すと本文が HTML のブロックになるタスク (`- [ ] <div>a</div>`) は、すぐ下の行を HTML のブロックが飲み込むなら、間に空行を 1 つはさむ。
// 書けるか (canToggleTask) と、付けるか外すかと、書き換えは、どれも同じ書き方の候補と同じ確かめで決める。確かめは、書いてみて、図の形、名前、
// マイルストーン、中身が、記号の絵のほか変わらないこと。ふつうの字から始まる 1 行の名前は、書いてみなくても通る。
// 断る理由は、書けないノードが全部同じ理由ならその理由 (名前を付けるよう求める文など)、そうでなければタスクにできないことだけを言う。
// 行頭の印、本文、本文のあとの印 (%、#、$) は変えない。記号を外したあとの本文の書き始めがブロックかタスクの記号か区切り線か参照の定義に
// 読まれるなら、名前の変更と同じく `\` で逃がす (HTML のブロックの書き始めは逃がさない)。名前が空のタスク (`- [ ] ` だけの行。解析は記号そのものを
// 名前 `[ ]` に読む) は、記号を消さずに `\` で逃がし (`- \[ ]`)、同じ名前のタスクでない項目として残す (消すと名前が空の項目になり、
// 図からノードが消えるため)。
// 行末の \r と最後の改行の有無はそのまま残る。
// 書いたあとの原文を解析し直し、本文の形 (名前を含む) と全部のノードの末尾の印が変わらず、書いたノードだけがねらいのタスクの状態
// (未着手か、タスクでない) に読まれ、書いていないノードのタスクの状態が変わらず、書いたノードの内容が記号の絵のほか変わらないことを確かめる。
// 選ぶのは指したノードの全部 (飛ばしたものも)
use std::borrow::Cow;
use std::collections::{HashSet, VecDeque};
use std::sync::LazyLock;

use regex::{Captures, Regex};

use super::blocks::{FirstLine, ParsedSource, display_name};
use super::first_line::{Rewrite, definition_as_text, marked};
use super::lines::{LinePlan, is_blank, split_carriage};
use super::names::unmarked_body;
use super::raised_html::with_same_decorations;
use super::refs::{Follow, Guard, rewrite_references};
use super::tags::selected;
use super::verify::{
    Correspondence, Expectation, LineMap, comparable_name, keeps_structure, same_name,
    same_trailing_marks, target_of, words,
};
use super::{STRUCTURE_CHANGED, edit_source, refused};
use crate::parse::task::task_mark_of;
use crate::parse::{LineBlock, definition_lines, is_only_comments, line_block, raw_html_in};
use crate::types::{
    EditOp, EditReasonCode, EditSelection, EditSourceResult, NodeKind, NodeTarget, OutlineNode,
    TaskState,
};

// タスクにできるノードを 1 つも指していないときの断る文 (GUI の通知にそのまま出るので、Markdown の用語を並べない)
const NOT_TASKABLE: &str = "このノードはタスクにできません";

// 指したノードが全部、名前が空の項目のときの断る文
const UNNAMED: &str = "名前が空の項目はタスクにできません。先に名前を付けてください";

// 指したノードが全部、中身が段落から始まらない項目のときの断る文
const NOT_TEXT: &str = "1 行目が文章でない項目はタスクにできません";

// タスク解除で、指したタスクが全部、記号を外すと本文が HTML のブロックとして読まれて中身が変わるもののときの断る文
const HTML_AFTER_UNMARK: &str =
    "タスクの記号を外すと HTML として読まれるため、タスク解除できません";

// 付ける記号。足すノードの行頭と同じく、いつも未着手
const TODO_MARK: &str = "[ ]";

// 内容の頭にありうる、最初の段落の開きのタグ
static OPEN_PARAGRAPH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\n?<p data-lines=[^>]*>").expect("固定の正規表現"));
// タスクの状態の印の絵とあとの空白 (いくつあっても、記号と一緒に外す)
static TASK_ICON: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^<svg(?s:.)*?</svg> *").expect("固定の正規表現"));
// 番号のあとにもありうる、最初の状態の印の絵
static TASK_ICON_ANYWHERE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<svg(?s:.)*?</svg>").expect("固定の正規表現"));
// 要素の、原文の行の範囲
static DATA_LINES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#" data-lines="([0-9]+),([0-9]+)""#).expect("固定の正規表現"));

// 記号の付け外しでノードを書けない理由
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unwritable {
    // 見出しと項目でないか、自分の行を持たない (行を持たないルート、表とコードと画像)
    NoLine,
    Unnamed,
    NotText,
    HtmlAfterUnmark,
}

// 1 つのノードの、記号の書き換えの候補 (試す順)
struct Ways {
    ways: Vec<Rewrite>,
    // 書いてみるまでもなく通るか
    is_sure: bool,
    // どれも通らないときの、書けない理由
    unwritable: Unwritable,
}

/// 指したノードのタスクの記号の付け外し: 書けるノードのうち 1 つでもタスクでないものがあればそれに付け、なければ外せるタスクの記号を外す。
/// 選ぶのは指したノードの全部
pub(super) fn toggle_task_mark(source: &str, targets: &[NodeTarget]) -> EditSourceResult {
    let (before, nodes) = match selected(source, targets) {
        Ok(selected) => selected,
        Err(result) => return result,
    };
    let asked = if nodes.len() == 1 {
        Asked::Alone
    } else {
        Asked::Together
    };
    let mut blocked: Vec<Unwritable> = Vec::new();
    let (mut open, mut tasks) = (VecDeque::new(), VecDeque::new());
    for node in &nodes {
        match ways_of(&before, node) {
            Ok(ways) if node.task.is_none() => open.push_back((node, ways)),
            Ok(ways) => tasks.push_back((node, ways)),
            Err(reason) => blocked.push(reason),
        }
    }
    // 付けるか外すかは、記号を付けられるものが 1 つでもあるかで決まる。残りは、まとめて書いてみてから確かめる
    if !open.iter().any(|(_, ways)| ways.is_sure) {
        while let Some((node, ways)) = open.pop_front() {
            match settled(&before, node, ways, asked) {
                Ok(ways) => {
                    open.push_front((node, ways));
                    break;
                }
                Err(reason) => blocked.push(reason),
            }
        }
    }
    let adding = !open.is_empty();
    let mut targets = if adding { open } else { tasks };
    let mut settle = |targets: VecDeque<(_, Ways)>, needs: fn(&Ways) -> bool| {
        let mut kept = VecDeque::with_capacity(targets.len());
        for (node, ways) in targets {
            if !needs(&ways) {
                kept.push_back((node, ways));
                continue;
            }
            match settled(&before, node, ways, asked) {
                Ok(ways) => kept.push_back((node, ways)),
                Err(reason) => blocked.push(reason),
            }
        }
        kept
    };
    targets = settle(targets, |ways| ways.ways.len() > 1);
    let aim = adding.then_some(TaskState::Todo);
    let (written, plan, text, correspondence) = loop {
        let mut writing: Vec<(&OutlineNode, &Rewrite)> = targets
            .iter()
            .filter_map(|(node, ways)| Some((*node, ways.ways.first()?)))
            .collect();
        if writing.is_empty() {
            return nothing_written(&before, &nodes, &blocked);
        }
        let written: Vec<u32> = writing.iter().map(|(node, _)| node.id).collect();
        // 行の数が変わる書き換えがあるので、後ろの行から当てる
        writing.sort_by_key(|(_, rewrite)| std::cmp::Reverse(rewrite.start));
        let mut plan = LinePlan::new(&before.lines);
        for (_, rewrite) in writing {
            rewrite.apply(&mut plan);
        }
        let text = plan.text();
        let refusal = match verified(&before, &ParsedSource::read(&text), &plan, &written, aim) {
            Ok(correspondence) => break (written, plan, text, correspondence),
            Err(refusal) => refusal,
        };
        // 1 つずつでも通らないものを除いて、もう 1 度だけ書いてみる
        let count = targets.len();
        targets = settle(targets, |ways| !ways.is_sure);
        if targets.len() == count {
            return refusal;
        }
    };
    let after = ParsedSource::read(&text);
    let edited = |splices, selected: Option<Vec<NodeTarget>>, notes| match selected {
        Some(nodes) => EditSourceResult::Edited {
            splices,
            select: EditSelection::Nodes { nodes },
            rename: None,
            notes,
            tag: None,
        },
        None => refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED),
    };
    let targets_in = |read: &ParsedSource<'_>, id_of: &dyn Fn(u32) -> Option<u32>| {
        let targets = nodes.iter().map(|node| {
            let id = id_of(correspondence.new_id(node.id)?)?;
            read.node(id).map(target_of)
        });
        targets.collect::<Option<Vec<NodeTarget>>>()
    };
    // HTML の手前で行を分けた名前は短くなるので、それを指していた参照を書き直す
    let has_new_name = written.iter().any(|id| {
        let new = correspondence.new_id(*id).and_then(|id| after.node(id));
        before.node(*id).map(|old| &old.ref_text) != new.map(|new| &new.ref_text)
    });
    if has_new_name {
        let guard = Guard {
            before: &before,
            correspondence: &correspondence,
            follow: &Follow::default(),
        };
        match rewrite_references(&after, Some(guard), None) {
            Err(reason) => return EditSourceResult::Refused { reason },
            Ok(Some(rewritten)) => {
                let last = ParsedSource::read(&rewritten.text);
                let selected = targets_in(&last, &|id| rewritten.correspondence.new_id(id));
                let splices = plan.then(&rewritten.plan).splices();
                return edited(splices, selected, rewritten.notes);
            }
            Ok(None) => {}
        }
    }
    edited(plan.splices(), targets_in(&after, &Some), Vec::new())
}

/// 記号の付け外しがノードを書けるか: タスクでないノードは記号を付けられるか、タスクは記号を外せるか (原文の事実の canToggleTask)
pub(super) fn can_toggle(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    ways_of(read, node).is_ok_and(|ways| settled(read, node, ways, Asked::Whether).is_ok())
}

// 書き換えを求める所
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Asked {
    // 1 つのノードの付け外し。通らない書き方も返す (まわりの書き方を直してからやり直せる)
    Alone,
    // いくつかのノードの付け外し。書けないものは飛ばす
    Together,
    // 書けるかどうかだけ
    Whether,
}

// このノードだけの付け外しが、まわりの書き方を直してでも通るか
fn toggles_alone(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    let nodes = vec![target_of(node)];
    let op = EditOp::ToggleTaskMark { nodes };
    matches!(
        edit_source(&read.lines.join("\n"), &op),
        EditSourceResult::Edited { .. }
    )
}

// 書けるノードがないときの断り。記号を外せないタスクを指していれば、しようとしたのはタスク解除なのでその理由。
// そうでなければ、書けない理由が全部同じならその理由、違えば種類で決めた理由で、タスクにできないことだけを言う
fn nothing_written(
    read: &ParsedSource<'_>,
    nodes: &[OutlineNode],
    blocked: &[Unwritable],
) -> EditSourceResult {
    if blocked.contains(&Unwritable::HtmlAfterUnmark) {
        return refused(EditReasonCode::MarkerLine, HTML_AFTER_UNMARK);
    }
    let all = |reason: Unwritable| blocked.iter().all(|block| *block == reason);
    if all(Unwritable::Unnamed) {
        return refused(EditReasonCode::EmptyName, UNNAMED);
    }
    if all(Unwritable::NotText) {
        return refused(EditReasonCode::MarkerLine, NOT_TEXT);
    }
    let code = if nodes
        .iter()
        .any(|node| read.kind_of(node) == NodeKind::Block)
    {
        EditReasonCode::BlockNode
    } else if blocked.contains(&Unwritable::NoLine) {
        EditReasonCode::NoSourceLine
    } else {
        EditReasonCode::MarkerLine
    };
    refused(code, NOT_TASKABLE)
}

// 記号の付け外しの書き換えの候補。書けなければその理由
fn ways_of(read: &ParsedSource<'_>, node: &OutlineNode) -> Result<Ways, Unwritable> {
    let kind = read.kind_of(node);
    let first = match kind {
        NodeKind::Heading | NodeKind::Item => read.first_line(node),
        _ => None,
    };
    let first = first.ok_or(Unwritable::NoLine)?;
    if let Some(task) = &node.task {
        return ways_to_unmark(read, node, &first, kind == NodeKind::Heading, task.state);
    }
    let head = read.head_of(node);
    if !head.takes_mark {
        return Err(if first.body.is_empty() && !has_name(read, node) {
            Unwritable::Unnamed
        } else {
            Unwritable::NotText
        });
    }
    let (ways, is_sure) = if kind == NodeKind::Item && head.name_line != Some(first.index) {
        if is_only_comments(read.html_without_details(node)) {
            return Err(Unwritable::Unnamed);
        }
        (marked(read, node, &first, &format!("{TODO_MARK} ")), false)
    } else if first.body.is_empty() {
        return Err(Unwritable::Unnamed);
    } else {
        let line = Rewrite::line(&first, marked_line(&first));
        (vec![line], is_plain(first.body))
    };
    if ways.is_empty() {
        return Err(Unwritable::NotText);
    }
    Ok(Ways {
        ways,
        is_sure,
        unwritable: Unwritable::NotText,
    })
}

// 記号のあるなしで読み方の変わらない字から始まる 1 行か。HTML、リンク、表、コード、数式、画像、文字参照は、書いてみて確かめる
fn is_plain(body: &str) -> bool {
    !body.is_empty()
        && !body.contains('<')
        && !body.starts_with(['[', '|', '`', '$', '!', '&', '\\'])
}

// 候補を、書いてみて通るもの 1 つにしたもの。どれも通らなければ、まわりを書き直せば通りうるので、中身をいちばん変えない終わりのもの。
// マイルストーンになるだけのときと、HTML に読まれるときは、まわりを書き直しても変わらない
fn settled(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    mut found: Ways,
    asked: Asked,
) -> Result<Ways, Unwritable> {
    if found.is_sure {
        return Ok(found);
    }
    let aim = node.task.is_none().then_some(TaskState::Todo);
    let mut gains_milestone = false;
    let kept = found.ways.iter().position(|way| {
        let mut plan = LinePlan::new(&read.lines);
        way.apply(&mut plan);
        let text = plan.text();
        let after = ParsedSource::read(&text);
        match compared(read, &after, &plan, &[node.id], aim) {
            Ok((_, changed)) => {
                gains_milestone |= !changed.is_empty();
                changed.is_empty()
            }
            Err(_) => false,
        }
    });
    let is_fixed = gains_milestone || found.unwritable == Unwritable::HtmlAfterUnmark;
    let is_writable = || !is_fixed && (asked == Asked::Alone || toggles_alone(read, node));
    let last = found.ways.len().checked_sub(1);
    let at = kept.or_else(|| last.filter(|_| is_writable()));
    let way = at.ok_or(found.unwritable)?;
    found.ways = vec![found.ways.swap_remove(way)];
    found.is_sure = true;
    Ok(found)
}

// 図の名前があるか。番号付きの項目の名前の頭の番号 (`1.`) は数えない
fn has_name(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    match read.list_number(node) {
        Some(number) => node.ref_text != format!("{number}."),
        None => !node.ref_text.is_empty(),
    }
}

// タスクの記号を外す書き換えの候補。HTML のブロックが下の行を飲み込むなら空行をはさみ、外すと名前がなくなって図に出なくなるなら、
// 記号を字で残す (下線の見出しでは、HTML のブロックが下線の行を飲み込むので、いつも外せない)
fn ways_to_unmark(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    heading: bool,
    state: TaskState,
) -> Result<Ways, Unwritable> {
    let html = first.task && line_block(first.body) == LineBlock::Html;
    let atx = first
        .marker
        .trim_start_matches([' ', '\t'])
        .starts_with('#');
    if heading && html && !atx {
        return Err(Unwritable::HtmlAfterUnmark);
    }
    let lines = unmarked_lines(read, node, first, heading, state);
    let mut ways: Vec<Rewrite> = lines
        .into_iter()
        .map(|line| Rewrite::line(first, line))
        .collect();
    if !heading && (html || first.body.starts_with('|')) {
        ways.extend(ways.first().cloned().map(|mut spaced| {
            spaced.lines.push(first.carriage.to_string());
            spaced
        }));
    }
    if first.task && !first.body.is_empty() && !has_name(read, node) {
        let line = line_with_kept_mark(first, state, first.body);
        ways.push(Rewrite::line(first, line));
    }
    if ways.is_empty() {
        return Err(Unwritable::NotText);
    }
    Ok(Ways {
        ways,
        is_sure: is_plain(first.body),
        unwritable: if html {
            Unwritable::HtmlAfterUnmark
        } else {
            Unwritable::NotText
        },
    })
}

// 1 行目の行頭の印 (字下げ、リストの印か番号、見出しの #、続く空白。下線の見出しは字下げだけ) のあとに未着手の記号と空白 1 つを書いた行
fn marked_line(first: &FirstLine<'_>) -> String {
    format!(
        "{}{}{TODO_MARK} {}{}{}",
        first.outer, first.marker, first.body, first.rest, first.carriage
    )
}

// 1 行目からタスクの記号とあとの空白を外した行 (試す順)。外したあとの本文の書き始めは逃がす。名前が空のタスクは、記号を名前として残す。
// 行頭の分け方が記号を読まない行 (解析とずれる行) は空
fn unmarked_lines(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    heading: bool,
    state: TaskState,
) -> Vec<String> {
    if !first.task {
        return Vec::new();
    }
    if first.body.is_empty() {
        return vec![line_with_kept_mark(first, state, "")];
    }
    let marker = first.marker;
    let bodies = if first.body.starts_with('[') && starts_definition(read, node, first) {
        // 頭の `[` を逃がすと、同じ名前のリンクも字になる
        let kept = definition_as_text(first.body);
        let escaped = format!("\\{}", first.body);
        std::iter::once(escaped).chain(kept).collect()
    } else {
        vec![unmarked_body(marker, first.body, first.rest, heading)]
    };
    let line = |body: String| {
        let (outer, rest, carriage) = (first.outer, first.rest, first.carriage);
        format!("{outer}{marker}{body}{rest}{carriage}")
    };
    bodies.into_iter().map(line).collect()
}

// 記号を `\` で逃がして、名前の字として残した行。書く字は解析が読む名前の字 (状態 state の記号。大文字の X は名前では x) で、
// 後ろに何もなければ行末の空白を残さない
fn line_with_kept_mark(first: &FirstLine<'_>, state: TaskState, body: &str) -> String {
    let gap = if body.is_empty() && first.rest.is_empty() {
        ""
    } else {
        &first.lead[first.marker.len() + TODO_MARK.len()..]
    };
    let (outer, marker) = (first.outer, first.marker);
    let mark = task_mark_of(state).as_str();
    let (rest, carriage) = (first.rest, first.carriage);
    format!("{outer}{marker}\\[{mark}]{gap}{body}{rest}{carriage}")
}

// 記号を外した本文と続きの行が、参照の定義に読まれるか (`- [ ] [a]:` と次の行の `/url`)
fn starts_definition(read: &ParsedSource<'_>, node: &OutlineNode, first: &FirstLine<'_>) -> bool {
    let end = node.lines.as_ref().map_or(0, |lines| lines.end as usize);
    let below = read
        .lines
        .get(first.index as usize + 1..end)
        .unwrap_or_default();
    let written: Vec<&str> = std::iter::once(first.body)
        .chain(below.iter().map(|line| split_carriage(line).0))
        .take_while(|line| !is_blank(line))
        .collect();
    definition_lines(&written) > 0
}

// 書いたあとの原文の確かめ。通れば、書き換える前と後のノードの対応
fn verified(
    before: &ParsedSource<'_>,
    after: &ParsedSource<'_>,
    plan: &LinePlan<'_>,
    written: &[u32],
    aim: Option<TaskState>,
) -> Result<Correspondence, EditSourceResult> {
    let (correspondence, changed) = compared(before, after, plan, written, aim)?;
    if changed.is_empty() {
        Ok(correspondence)
    } else {
        Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED))
    }
}

// 書き換えたあとの原文を解析し直し、本文の形 (ノードの数、親子、名前、種類、1 行目の行) と全部のノードの末尾の印が変わらず、
// 書いたノード (written) のタスクの状態が aim (未着手か、タスクでない) に、ほかのノードのタスクの状態が書き換える前のままに読まれるか。
// 書いたノードの名前と、内容が状態の印の絵のほか変わらないか (付けた記号がタスクの印として読まれたか、外しても中身の読み方が同じか) も見る。
// 通れば、書き換える前と後のノードの対応と、書いたノードのうち、マイルストーンかどうかが変わったもの
fn compared(
    before: &ParsedSource<'_>,
    after: &ParsedSource<'_>,
    plan: &LinePlan<'_>,
    written: &[u32],
    aim: Option<TaskState>,
) -> Result<(Correspondence, Vec<u32>), EditSourceResult> {
    let splices = plan.splices();
    let line_map = LineMap::new(&splices);
    // 前の行につないだ行は、つないだ先の行
    let moved = |line: u32| {
        line_map
            .get(line)
            .or_else(|| line_map.get(line.checked_sub(1)?))
            .unwrap_or(line)
    };
    let expectation = Expectation {
        toggled: written.to_vec(),
        ..Expectation::default()
    };
    let Some(correspondence) = keeps_structure(before, after, &splices, &expectation) else {
        return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
    };
    let mut changed = Vec::new();
    let written_ids: HashSet<u32> = written.iter().copied().collect();
    for old in &before.parsed.nodes {
        let Some(new) = correspondence
            .new_id(old.id)
            .and_then(|new_id| after.node(new_id))
        else {
            return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
        };
        let state = new.task.as_ref().map(|task| task.state);
        if written_ids.contains(&old.id) {
            if old.milestone != new.milestone {
                changed.push(old.id);
            }
            if state != aim
                || !same_trailing_marks(old, new)
                || !keeps_name(before, old, after, new)
                || !(same_content_but_icon(
                    // 字下げなしで続けた名前の行は、頭の空白ごと読まれている
                    &moved_lines(old.html.trim_start_matches([' ', '\t']), moved),
                    &without_kept_mark(before, old, after, new),
                    after.list_number(new),
                ) || same_content_but_markup(before, old, new))
            {
                return Err(refused(
                    EditReasonCode::StructureChanged,
                    &format!(
                        "「{}」のタスクの記号を書き換えると、書いたとおりに読まれないので、書き換えません",
                        display_name(old)
                    ),
                ));
            }
        } else if state != old.task.as_ref().map(|task| task.state)
            || !same_trailing_marks(old, new)
        {
            return Err(refused(
                EditReasonCode::StructureChanged,
                "タスクの記号を書き換えると、ほかのノードの印まで変わって読まれるので、書き換えません",
            ));
        }
    }
    Ok((correspondence, changed))
}

// 書いたノードの名前が変わらないか。名前のないタスクの、字で残した記号は名前になり、HTML の手前で行を分けた名前は短くなる
fn keeps_name(
    before: &ParsedSource<'_>,
    old: &OutlineNode,
    after: &ParsedSource<'_>,
    new: &OutlineNode,
) -> bool {
    let is_cut = || {
        let (old, new) = (&old.ref_text, &new.ref_text);
        !new.is_empty() && old.starts_with(new.as_str())
    };
    same_name(before, old, after, new)
        || kept_mark(before, old, after, new).is_some()
        || (is_cut() && has_html_below_marker(before, old))
}

// 名前のないタスク old の記号を、字で残したので名前になったなら、その字
fn kept_mark(
    before: &ParsedSource<'_>,
    old: &OutlineNode,
    after: &ParsedSource<'_>,
    new: &OutlineNode,
) -> Option<String> {
    let mark = format!("[{}]", task_mark_of(old.task.as_ref()?.state).as_str());
    (comparable_name(before, old).is_empty() && comparable_name(after, new) == mark).then_some(mark)
}

// 内容の要素の行の範囲 (終わりは含まない) を moved で写したもの
fn moved_lines(html: &str, moved: impl Fn(u32) -> u32) -> String {
    DATA_LINES
        .replace_all(html, |found: &Captures<'_>| {
            let line = |index: usize| found[index].parse::<u32>().unwrap_or_default();
            let (start, end) = (moved(line(1)), moved(line(2).saturating_sub(1)) + 1);
            format!(" data-lines=\"{start},{end}\"")
        })
        .into_owned()
}

// 番号 number の項目 (番号がなければ None) の 2 つの内容が、状態の印の絵のほか同じか。HTML のブロックは、記号があると段落の中に入り、
// ないとそのまま置かれるので、最初の段落を包む要素と、そのまわりの区切りの改行の違いは見ない。最初の段落の行の範囲も、
// 記号を書くために段落を印の行へ上げると変わるので見ない
fn same_content_but_icon(one: &str, other: &str, number: Option<u64>) -> bool {
    let ((one_wrapped, one), (other_wrapped, other)) =
        (content_of(one, number), content_of(other, number));
    match (one_wrapped, other_wrapped) {
        (true, false) => unwraps_to(one, other),
        (false, true) => unwraps_to(other, one),
        _ => one == other,
    }
}

// タスク old の記号を外したあとの内容から、字で残した記号を除いたもの
fn without_kept_mark<'n>(
    before: &ParsedSource<'_>,
    old: &OutlineNode,
    after: &ParsedSource<'_>,
    new: &'n OutlineNode,
) -> Cow<'n, str> {
    match kept_mark(before, old, after, new) {
        Some(mark) => Cow::Owned(new.html.replacen(&mark, "", 1)),
        None => Cow::Borrowed(&new.html),
    }
}

// 名前が印の次の行から始まり、その行に、キーのある文書でも HTML に読まれる HTML があるか
fn has_html_below_marker(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    let Some((first, written)) = read.first_line(node).zip(read.written_name(node)) else {
        return false;
    };
    let is_below = read.parsed.extracted && written.index > first.index;
    is_below && !raw_html_in(written.body).is_empty()
}

// 名前の行の生の HTML を直して印の行へ上げた項目の内容が、状態の印の絵と、飾りの書き方と、行の分け方のほか同じか
fn same_content_but_markup(
    before: &ParsedSource<'_>,
    old: &OutlineNode,
    new: &OutlineNode,
) -> bool {
    let plain = |html: &str| -> Vec<String> {
        let html = TASK_ICON_ANYWHERE.replace(html, "");
        let html = with_same_decorations(&html);
        let words = words(&html).into_iter().filter(|word| word != "<br>");
        words.collect()
    };
    has_html_below_marker(before, old) && plain(&old.html) == plain(&new.html)
}

// 内容が段落の開きのタグから始まるかと、そのタグ、番号、絵、区切りの改行のあと
fn content_of(html: &str, number: Option<u64>) -> (bool, &str) {
    let tag = OPEN_PARAGRAPH.captures(html);
    let mut rest = tag.as_ref().map_or(html, |found| &html[found[0].len()..]);
    if let Some(number) = number {
        let written = format!("{number}.");
        rest = rest
            .strip_prefix(written.as_str())
            .map_or(rest, |after| after.strip_prefix(' ').unwrap_or(after));
    }
    if let Some(icon) = TASK_ICON.find(rest) {
        rest = &rest[icon.end()..];
    }
    (tag.is_some(), rest.trim_start_matches([' ', '\t', '\n']))
}

// wrapped (最初の段落の開きのタグを除いた内容) から閉じのタグを外すと plain になるか。段落の中に書かれた同じタグがありうるので、どの位置も試す。
// 段落の終わりの空白 (折りたたみのコメントの前に書いたもの) は、包みのあるときだけ残る
fn unwraps_to(wrapped: &str, plain: &str) -> bool {
    wrapped.match_indices("</p>").any(|(at, tag)| {
        let (inside, after) = (&wrapped[..at], &wrapped[at + tag.len()..]);
        plain
            .strip_prefix(inside.trim_end_matches([' ', '\n']))
            .is_some_and(|rest| {
                rest.trim_start_matches([' ', '\n']) == after.trim_start_matches([' ', '\n'])
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_tasks_verification_refuses_a_mark_written_into_code() {
        // タスクにできるかの判定を通らずに来ても、書いた記号がタスクの印として読まれない書き換え (番号付きの項目の字下げのコードの中に書く) は確かめで断る
        let source = "# R\n\n1.     a\n2. b\n";
        let before = ParsedSource::read(source);
        let node = before.node(2).expect("番号付きの項目").clone();
        let first = before.first_line(&node).expect("1 行目");
        let mut plan = LinePlan::new(&before.lines);
        plan.rewrite(first.index as usize, marked_line(&first));
        assert_eq!(plan.text(), "# R\n\n1.     [ ] a\n2. b\n");
        let text = plan.text();
        let after = ParsedSource::read(&text);
        let aim = Some(TaskState::Todo);
        let result = verified(&before, &after, &plan, &[node.id], aim);
        assert!(result.is_err(), "コードの中の記号は確かめで断る");
    }
}
