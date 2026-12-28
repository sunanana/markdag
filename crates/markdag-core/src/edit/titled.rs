// 原文なし。
// 題 (frontmatter の title) だけの文書のルートに足すときの直し。ルートは本文に行を持たないので、題と同じ名前の見出しを書いてから、
// その下に足す。印だけの項目か見出しがルートなら、その行に、参照の定義だけの項目がルートなら、定義の下に題を書く。
use super::blocks::{ParsedSource, title_label};
use super::body::with_name;
use super::first_line::{Rewrite, definitions_end};
use super::lines::{LinePlan, carriage_of, composed, is_blank, split_carriage};
use super::names::{added_line, normalize_label};
use super::refs::{Follow, Guard, rewrite_references};
use super::restyle::restyled;
use super::title_html::{Remains, TitleLook, in_markdown, with_all_escaped, with_text_escaped};
use super::verify::{Correspondence, EMPTY_COMMENT, same_marks, target_of};
use crate::model::util::to_u32;
use crate::parse::is_only_comments;
use crate::types::{EditNote, EditOp, LineSplice, NodeKind, NodeTarget, OutlineNode};

/// 題をルートの名前に書いた原文と、書いたルートに足す操作
pub(super) struct Titled {
    pub(super) splices: Vec<LineSplice>,
    pub(super) text: String,
    pub(super) op: EditOp,
    /// 書いた名前を指すよう書き直した参照の知らせ
    pub(super) notes: Vec<EditNote>,
}

/// 題が名前のルートに足すとき、題と同じ見た目の名前を書いたもの。行を持たないルートなら、本文の終わりに見出しを書く
pub(super) fn titled(source: &str, read: &ParsedSource<'_>, op: &EditOp) -> Option<Titled> {
    let [root] = read.parsed.nodes.as_slice() else {
        return None;
    };
    adding_to(op, target_of(root))?;
    let label = title_label(read, root);
    // 1 行目に何も書いていない項目と見出しも、題が名前になる
    let number = read.list_number(root).map(|number| format!("{number}."));
    let is_only_number = number.as_deref() == Some(root.html.trim());
    let shows_title = || {
        normalize_label(&root.html).starts_with(&label)
            || is_only_comments(&root.html)
            || is_only_number
    };
    let is_named_by_title = root.lines.is_none()
        || read.written_name(root).is_none_or(|name| {
            let has_no_text =
                is_only_comments(name.body) || definitions_end(read, root, &name).is_some();
            has_no_text && shows_title()
        });
    if root.ref_text.is_empty() || !is_named_by_title {
        return None;
    }
    // 題は HTML のまま図に出るが、見出しは強調やコードも読む。題を書いて同じ見た目にならなければ、題の HTML を Markdown に直して書き、
    // 直せなければ、図に出ている名前を書く
    let label = normalize_label(&label);
    let groups = std::iter::once(vec![label.clone()])
        .chain(in_markdown(&label))
        .chain([vec![root.ref_text.clone()]]);
    let look = match number.filter(|_| is_only_number) {
        Some(number) => TitleLook::new(&format!("{number} {label}")),
        None => TitleLook::new(&root.html),
    };
    let rated = |plan: &LinePlan<'_>| {
        let text = plan.text();
        let after = ParsedSource::read(&text);
        let [heading] = after.parsed.nodes.as_slice() else {
            return None;
        };
        // コメントだけの見出しは、子ができると図に出なくなる
        let is_kept = heading.lines.is_some()
            && !is_only_comments(&heading.html)
            && same_marks(heading, root)
            && heading.fold_hint == root.fold_hint;
        let remains = look.remains_in(&TitleLook::new(&heading.html));
        let is_same_name = heading.ref_text == root.ref_text;
        // 字か改行が消える書き方は選ばない。字の見比べられない HTML は、名前が同じなら書く
        let is_only_name = is_same_name && (look.has_no_text() || !look.has_break());
        let is_other_mark = heading.milestone != root.milestone;
        let order = (remains.is_none(), is_other_mark, remains, !is_same_name);
        (is_kept && (remains.is_some() || is_only_name)).then(|| (order, target_of(heading)))
    };
    let written = |plan: &LinePlan<'_>, target: &NodeTarget| {
        let (splices, text, notes) = with_references(source, read, root, plan)?;
        let op = adding_to(op, target.clone())?;
        Some(Titled {
            splices,
            text,
            op,
            notes,
        })
    };
    // マイルストーンかどうか、残るもの、名前の順に、変わらないものから選ぶ。あとの組ほど飾りが減るので、飾りのほかが変わらなければ決める
    let enough = (false, false, Some(Remains::LinksAndImages), false);
    let mut others = Vec::new();
    for names in groups {
        let plans = (names.iter()).flat_map(|name| with_title_name(source, read, root, name));
        let mut ways: Vec<_> = plans
            .filter_map(|plan| Some((rated(&plan)?, plan)))
            .collect();
        ways.sort_by_key(|((order, _), _)| *order);
        for ((order, target), plan) in ways {
            if order > enough {
                others.push((order, plan, target));
            } else if let Some(titled) = written(&plan, &target) {
                return Some(titled);
            }
        }
    }
    others.sort_by_key(|(order, ..)| *order);
    let mut others = others.iter();
    others.find_map(|(_, plan, target)| written(plan, target))
}

// 題を書いた原文 plan の、題を指していた参照を、書いた名前に書き直したもの (差し替えの列、原文、知らせ)。参照の書き方のために書けなければ、
// 書き方を直してから書く
fn with_references(
    source: &str,
    read: &ParsedSource<'_>,
    root: &OutlineNode,
    plan: &LinePlan<'_>,
) -> Option<(Vec<LineSplice>, String, Vec<EditNote>)> {
    let correspondence = Correspondence::of_only_node();
    let follow = Follow {
        renamed: Some(root.id),
        ..Follow::default()
    };
    let (mut splices, mut text) = (plan.splices(), plan.text());
    loop {
        let after = ParsedSource::read(&text);
        let guard = Guard {
            before: read,
            correspondence: &correspondence,
            follow: &follow,
        };
        let (next, written, notes) = match rewrite_references(&after, Some(guard), None) {
            Ok(None) => return Some((splices, text, Vec::new())),
            Ok(Some(rewritten)) => (rewritten.plan.splices(), rewritten.text, rewritten.notes),
            Err(reason) => {
                // 直すたびに、直した所の書き方が変わるので、同じ所を 2 度は直さない
                let (next, restyled) = restyled(&text, &reason)?;
                splices = composed(source, &splices, &next);
                text = restyled;
                continue;
            }
        };
        return Some((composed(source, &splices, &next), written, notes));
    }
}

// 足す操作 op の相手を target に替えたもの。ほかの操作なら None
fn adding_to(op: &EditOp, target: NodeTarget) -> Option<EditOp> {
    match op {
        EditOp::AddChild { label, .. } => Some(EditOp::AddChild {
            parent: target,
            label: label.clone(),
        }),
        EditOp::AddSibling { label, .. } => Some(EditOp::AddSibling {
            node: target,
            label: label.clone(),
        }),
        EditOp::AddSiblingBefore { label, .. } => Some(EditOp::AddSiblingBefore {
            node: target,
            label: label.clone(),
        }),
        _ => None,
    }
}

// ルートの名前を name にした行の列: 行を持つルートはその行に (2 行目からは、項目の次の行に)、ほかは見出しの行を足して書く。名前の変更の逃がし方のもの、タグと文字参照のほかの
// 記号を逃がしたもの、記号を全部逃がしたもの
fn with_title_name<'a>(
    source: &str,
    read: &'a ParsedSource<'a>,
    root: &OutlineNode,
    name: &str,
) -> Vec<LinePlan<'a>> {
    if let Some(first) = read.first_line(root) {
        let (name, below) = name.split_once("\\\n").unwrap_or((name, ""));
        if !below.is_empty() && read.kind_of(root) != NodeKind::Item {
            return Vec::new();
        }
        // 名前の所に書いてあるコメントは、題のあとに残す
        let comment = read
            .written_name(root)
            .map_or("", |written| written.body)
            .trim_end();
        let has_comment = !comment.is_empty() && is_only_comments(comment);
        let names = [
            name.to_string(),
            with_text_escaped(name),
            with_all_escaped(name),
        ];
        let rewrites: Vec<Rewrite> = names
            .into_iter()
            .map(|name| {
                if has_comment {
                    format!("{name} {comment}")
                } else {
                    name
                }
            })
            .filter_map(|name| {
                let rewrite = with_name(read, root, &first, &name)?;
                Some(with_rows_below(rewrite, &name, below, first.carriage))
            })
            .collect();
        // 空の項目のすぐ下に離れて続くブロックは、題を書くと項目の中身に読まれるので、空行かコメントで分ける
        let next = definitions_end(read, root, &first).unwrap_or(first.index + 1) as usize;
        let is_apart = root
            .lines
            .as_ref()
            .is_some_and(|lines| lines.end as usize == next);
        let is_followed = read.lines.get(next).is_some_and(|line| !is_blank(line));
        let joins = is_apart && is_followed && read.kind_of(root) == NodeKind::Item;
        let closest: &[&str] = if joins { &[""] } else { &[] };
        let apart: [&[&str]; 2] = [closest, &["", EMPTY_COMMENT]];
        let ways = (apart.into_iter()).flat_map(|rows| rewrites.iter().map(move |way| (way, rows)));
        let ways = ways.map(|(rewrite, rows)| {
            let mut plan = LinePlan::new(&read.lines);
            rewrite.apply(&mut plan);
            let rows = rows.iter().map(|row| format!("{row}{}", first.carriage));
            // 定義の下に題を書いた行の分だけ、下がっている
            plan.insert(
                plan.position_of(to_u32(next)).unwrap_or(usize::MAX),
                rows.collect(),
            );
            plan
        });
        return ways.collect();
    }
    if name.contains('\n') {
        let heading = format!("{name}\n===");
        return with_heading(source, read, &heading).into_iter().collect();
    }
    let headings = [
        added_line("# ", name, true),
        format!("# {}", with_text_escaped(name)),
        format!("# {}", with_all_escaped(name)),
    ];
    let plans = headings.iter();
    plans
        .filter_map(|heading| with_heading(source, read, heading))
        .collect()
}

// 名前の 1 行目 name を書いた項目の書き直しに、2 行目から (行の終わりの `\` と改行で区切る) を足したもの
fn with_rows_below(mut rewrite: Rewrite, name: &str, rows: &str, carriage: &str) -> Rewrite {
    if rows.is_empty() {
        return rewrite;
    }
    // 名前の行は、最後に書いてある (参照の定義があれば、その下)
    let line = rewrite.lines.last().map_or("", String::as_str);
    let before = line.find(name).map_or("", |at| &line[..at]);
    let indent: String = (before.chars())
        .map(|c| if c == '\t' { '\t' } else { ' ' })
        .collect();
    let rows = rows.split("\\\n");
    let rows = rows.map(|row| format!("{indent}{row}{carriage}"));
    rewrite.lines.extend(rows);
    rewrite
}

// 見出し (下線の見出しは、下線まで) を、空行をはさんで本文の終わりに書いた行の列
fn with_heading<'a>(
    source: &str,
    read: &'a ParsedSource<'a>,
    heading: &str,
) -> Option<LinePlan<'a>> {
    let carriage = carriage_of(source);
    let mut plan = LinePlan::new(&read.lines);
    let end = read.lines.iter().rposition(|line| !is_blank(line))? + 1;
    let rows = heading.split('\n').map(|row| format!("{row}{carriage}"));
    let mut rows: Vec<String> = rows.collect();
    if end > front_end(read) {
        rows.insert(0, carriage.to_string());
    }
    if end == read.lines.len() {
        // 改行で終わらない文書
        let last = plan.line(end - 1)?.to_string();
        plan.rewrite(end - 1, format!("{last}{carriage}"));
        if let Some(last) = rows.last_mut() {
            last.truncate(last.len() - carriage.len());
        }
    }
    plan.insert(end, rows);
    Some(plan)
}

/// frontmatter の次の行。frontmatter がなければ 0
pub(super) fn front_end(read: &ParsedSource<'_>) -> usize {
    let is_fence = |line: &str| split_carriage(line).0 == "---";
    if !read.lines.first().copied().is_some_and(is_fence) {
        return 0;
    }
    let close = read.lines.iter().copied().skip(1).position(is_fence);
    close.map_or(0, |close| close + 2)
}
