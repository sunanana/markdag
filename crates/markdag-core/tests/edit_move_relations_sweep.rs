// 種を固定した乱数で、relations (chain、join、fork、depends、範囲の記号、& の混ざった段、配下から出る線、同じ線の重ね書き) のある文書を作り、
// 全部のノードの組で付け替え (moveNode) を当てて、公開の関数だけで次を確かめる。
// - 描かれなくなった線は、消した線の知らせか、図に出ない線の知らせに入る (範囲の項の中身が替わって減った線は別)
// - 1 か所に書いてあった線が、式を分けたために 2 か所に書かれることはない (範囲の項に新しく入ったノードの線と、始点の段と終点の段の
//   どちらにも同じノードを含む項が並ぶ式の線は別)
// - 増えた線は、知らせに入る。つないだ線は、いつも描かれる。知らせの数は、図の変わり方と合う
// - 範囲の項も読めない式も隠れた線もない文書では、輪も重なりも残らず、消す線とつなぐ線が、決まりを素直に計算したものと同じ
// - 同じ原文からはいつも同じ結果になり、差し替えを逆に当てるともとの原文に戻る
// 線は名前の組で比べる (名前は 1 つずつ違う)。同じ名前のノードがある文書では、線の組を見分けられないので、線の本数と形だけを見る。
use std::collections::{BTreeMap, BTreeSet};

use markdag_core::edit::edit_source;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{EditOp, OutlineNode};
use serde_json::{Value, json};

struct Random(u64);

impl Random {
    fn below(&mut self, count: usize) -> usize {
        // 線形合同法 (定数は Knuth の MMIX)
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        usize::try_from(self.0 >> 33).unwrap_or(0) % count
    }

    fn one_in(&mut self, count: usize) -> bool {
        self.below(count) == 0
    }

    fn pick<T: Copy>(&mut self, items: &[T]) -> T {
        items[self.below(items.len())]
    }
}

// ---- 文書 ----

// 文書に入れる、込み入った形
#[derive(Clone, Copy, PartialEq)]
enum Style {
    // 名前だけの項
    Names,
    // 範囲の記号、道すじ、$id、何も指さない項、名前のないノード
    Ranges,
    // 同じ名前のノード
    SameNames,
}

struct Written {
    name: String,
    // 行末の $id
    mark: Option<String>,
    parent: Option<usize>,
}

struct Document {
    source: String,
    // 書いてある順の式 (種類と、段ごとの項)
    items: Vec<(&'static str, Vec<Vec<String>>)>,
}

fn tree(random: &mut Random, style: Style) -> (Vec<Written>, String) {
    let is_titled = !random.one_in(4);
    let has_sections = is_titled && random.one_in(3);
    let mut nodes: Vec<Written> = Vec::new();
    let mut body = String::new();
    if is_titled {
        body.push_str("# r\n\n");
        nodes.push(Written {
            name: "r".to_string(),
            mark: None,
            parent: None,
        });
    }
    let top = is_titled.then_some(0);
    let mut section = top;
    // 開いている項目 (字下げの浅い順)
    let mut open: Vec<usize> = Vec::new();
    let mut has_nameless = false;
    for at in 0..3 + random.below(5) {
        let is_section = has_sections && random.one_in(3);
        let depth = if is_section {
            0
        } else {
            random.below(open.len() + 1).min(3)
        };
        open.truncate(depth);
        let parent = if is_section {
            top
        } else {
            open.last().copied().or(section)
        };
        let is_nameless = style == Style::Ranges && !has_nameless && random.one_in(14);
        has_nameless |= is_nameless;
        let mark =
            (is_nameless || (style != Style::Names && random.one_in(5))).then(|| format!("$m{at}"));
        let name = if is_nameless {
            String::new()
        } else if style == Style::SameNames && random.one_in(3) {
            "same".to_string()
        } else {
            char::from(b'a' + u8::try_from(at).expect("名前の番号")).to_string()
        };
        let text = [name.as_str(), mark.as_deref().unwrap_or("")].join(" ");
        let text = text.trim();
        if is_section {
            body.push_str(&format!("\n## {text}\n\n"));
            section = Some(nodes.len());
        } else {
            body.push_str(&format!("{}- {text}\n", "    ".repeat(depth)));
            open.push(nodes.len());
        }
        nodes.push(Written { name, mark, parent });
    }
    (nodes, body)
}

fn term(random: &mut Random, style: Style, nodes: &[Written]) -> String {
    let node = &nodes[random.below(nodes.len())];
    if style == Style::Names {
        return node.name.clone();
    }
    if random.one_in(40) {
        return random.pick(&["missing", "$n1", "$n2"]).to_string();
    }
    let parent = node.parent.map(|parent| nodes[parent].name.as_str());
    let name = match (&node.mark, parent) {
        (Some(mark), _) if node.name.is_empty() || random.one_in(2) => mark.clone(),
        (_, Some(parent)) if !parent.is_empty() && random.one_in(4) => {
            format!("{parent}/{}", node.name)
        }
        _ => node.name.clone(),
    };
    let range = match random.below(6) {
        0 => "/*",
        1 => "/**",
        _ => "",
    };
    format!("{name}{range}")
}

// 名前の項のノードを含む範囲 (自分から下の全部か、親の配下の末端)。名前で書いた項でなければ None
fn range_around(random: &mut Random, nodes: &[Written], term: &str) -> Option<String> {
    let name = term.rsplit('/').next()?;
    let node = nodes
        .iter()
        .find(|node| !name.is_empty() && node.name == name)?;
    let parent = node.parent.map(|parent| nodes[parent].name.as_str());
    match parent {
        Some(parent) if !parent.is_empty() && random.one_in(2) => Some(format!("{parent}/*")),
        _ => Some(format!("{name}/**")),
    }
}

fn document(random: &mut Random, style: Style) -> Document {
    let (nodes, mut body) = tree(random, style);
    let mut kinds = ["chain", "depends", "join", "fork"];
    for at in (1..kinds.len()).rev() {
        kinds.swap(at, random.below(at + 1));
    }
    let mut items: Vec<(&'static str, Vec<Vec<String>>)> = Vec::new();
    let count = 1 + random.below(4);
    for kind in kinds {
        for _ in 0..count {
            if !random.one_in(if kind == "chain" { 2 } else { 4 }) {
                continue;
            }
            let stages = if kind == "chain" {
                2 + random.below(3)
            } else {
                2
            };
            let sizes = (0..stages).map(|at| match (kind, at) {
                ("join", 0) | ("fork", 1) => 2 + random.below(2),
                ("chain", _) if random.one_in(4) => 2,
                ("depends", _) if random.one_in(3) => 2,
                _ => 1,
            });
            let sizes: Vec<usize> = sizes.collect();
            let mut stages: Vec<Vec<String>> = Vec::new();
            for size in sizes {
                let terms = (0..size).map(|_| term(random, style, &nodes));
                let mut terms: Vec<String> = terms.collect();
                // 同じ段に、名前と、そのノードを含む範囲を並べる
                if style == Style::Ranges && size == 2 && random.one_in(2) {
                    let around = range_around(random, &nodes, &terms[0]);
                    terms.extend(around);
                    terms.swap_remove(1);
                }
                stages.push(terms);
            }
            items.push((kind, stages));
        }
    }
    // 親の違う同じ名前のノード 2 つから、同じノードへの線を、1 本ずつ別の式に書く。範囲の項や、1 つに決まらない項が文書にあると
    // 線の本数を比べないので、ほかの式は、どちらもないものだけを残す
    let named: Vec<&str> = nodes.iter().map(|node| node.name.as_str()).collect();
    let named: Vec<&str> = named.into_iter().filter(|name| name.len() == 1).collect();
    if style == Style::SameNames && random.one_in(4) && !named.is_empty() {
        body.push_str("- s\n    - same\n- t\n    - same\n");
        items.retain(|(_, stages)| {
            let mut terms = stages.iter().flatten();
            terms.all(|term| !term.contains("/*") && !term.contains("same"))
        });
        let target = random.pick(&named).to_string();
        for from in ["s/same", "t/same"] {
            let stages = vec![vec![from.to_string()], vec![target.clone()]];
            items.push(("depends", stages));
        }
    }
    let form = random.below(8);
    let mut relations = String::new();
    for kind in kinds {
        let written: Vec<String> = items
            .iter()
            .filter(|item| item.0 == kind)
            .map(|(_, stages)| {
                let stages = stages.iter().map(|terms| terms.join(" & "));
                stages.collect::<Vec<_>>().join(" --> ")
            })
            .collect();
        if written.is_empty() {
            continue;
        }
        relations.push_str(&match (form, written.as_slice()) {
            (0, [one]) => format!("        {kind}: {one}\n"),
            (1, _) => format!("        {kind}: [{}]\n", written.join(", ")),
            _ => {
                let items = written.iter().map(|item| format!("            - {item}\n"));
                format!("        {kind}:\n{}", items.collect::<String>())
            }
        });
    }
    let mut source = format!("---\nmarkdag:\n    relations:\n{relations}---\n\n{body}");
    if random.one_in(10) {
        source = source.replace('\n', "\r\n");
    }
    Document { source, items }
}

// ---- 図 ----

type Line = (String, String);

#[derive(Debug)]
struct Drawing {
    nodes: Vec<OutlineNode>,
    // 描かれる線と、もとの式
    drawn: BTreeMap<Line, String>,
    // 描かれる線の本数。同じ名前のノードの線は drawn では 1 つになるので、分けて数える
    count: usize,
    // 全部が読める式に書いてあって、描かれない線
    hidden: BTreeSet<Line>,
    // hidden のうち、ほかの線と重なるもの
    doubled: BTreeSet<Line>,
    // 読めない式があるか
    is_unreadable: bool,
}

// 名前のないノードは、ルートのほかには文書に 1 つしか書かないので、番号によらず同じ名前にする
fn known_name(name: &str) -> String {
    let is_nameless = name.starts_with('#') && name != "#1";
    if is_nameless { "#" } else { name }.to_string()
}

fn shown_name(node: &OutlineNode) -> String {
    if node.ref_text.is_empty() {
        known_name(&format!("#{}", node.id))
    } else {
        node.ref_text.clone()
    }
}

fn line_of(text: &str) -> Line {
    let (from, to) = text.split_once(" --> ").expect("線の書いてある文");
    (known_name(from), known_name(to))
}

fn drawing(source: &str) -> Drawing {
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    let name = |id: u32| {
        let node = parsed.nodes.iter().find(|node| node.id == id);
        shown_name(node.expect("線の端のノード"))
    };
    let relations = model.relations.iter();
    let drawn = relations.map(|line| {
        let ends = (name(line.source), name(line.target));
        (ends, line.origin.clone())
    });
    let drawn = drawn.collect();
    let (mut hidden, mut doubled) = (BTreeSet::new(), BTreeSet::new());
    let mut is_unreadable = false;
    for diagnostic in &model.diagnostics {
        match diagnostic.code.as_str() {
            "cycle" | "duplicate-edge" | "self-loop" => {
                let (_, line) = diagnostic.message.split_once(": ").expect("線の診断の文");
                if diagnostic.code == "duplicate-edge" {
                    doubled.insert(line_of(line));
                }
                hidden.insert(line_of(line));
            }
            "ref-not-found" | "ref-ambiguous" | "ref-prefix" | "selector-empty" => {
                is_unreadable = true;
            }
            _ => {}
        }
    }
    Drawing {
        nodes: parsed.nodes,
        drawn,
        count: model.relations.len(),
        hidden,
        doubled,
        is_unreadable,
    }
}

// 式の中の、範囲の記号の付いた項
fn ranges(expression: &str) -> impl Iterator<Item = &str> {
    let terms = expression
        .split(" --> ")
        .flat_map(|stage| stage.split(" & "));
    terms.filter(|term| term.contains("/*"))
}

impl Drawing {
    fn is_written(&self, line: &Line) -> bool {
        self.drawn.contains_key(line) || self.hidden.contains(line)
    }

    fn node(&self, id: u32) -> &OutlineNode {
        let mut nodes = self.nodes.iter();
        nodes.find(|node| node.id == id).expect("id のノード")
    }

    // 親の名前と自分の名前
    fn tree_lines(&self) -> BTreeSet<Line> {
        let nodes = self.nodes.iter();
        nodes
            .filter_map(|node| Some((shown_name(self.node(node.parent?)), shown_name(node))))
            .collect()
    }

    fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.nodes.iter().map(shown_name).collect();
        names.sort();
        names
    }

    // node とその配下の名前
    fn branch(&self, node: &OutlineNode) -> BTreeSet<String> {
        let is_within = |other: &&OutlineNode| {
            let mut at = Some(other.id);
            while let Some(id) = at {
                if id == node.id {
                    return true;
                }
                at = self.node(id).parent;
            }
            false
        };
        let nodes = self.nodes.iter();
        nodes.filter(is_within).map(shown_name).collect()
    }

    // 項の中身の名前。指すノードがなければ空
    fn contents(&self, term: &str) -> BTreeSet<String> {
        let (path, is_range) = match term.split_once("/*") {
            Some((path, _)) => (path, true),
            None => (term, false),
        };
        let name = path.rsplit('/').next().expect("道すじの終わり");
        let is_named = |node: &&OutlineNode| match name.strip_prefix('$') {
            Some(mark) => node.ref_id.as_deref() == Some(mark),
            None => node.ref_text == name,
        };
        let Some(node) = self.nodes.iter().find(is_named) else {
            return BTreeSet::new();
        };
        if !is_range {
            return BTreeSet::from([shown_name(node)]);
        }
        let mut contents = self.branch(node);
        if !term.ends_with("/**") {
            let parents: BTreeSet<String> =
                self.tree_lines().into_iter().map(|line| line.0).collect();
            contents.retain(|name| *name != shown_name(node) && !parents.contains(name));
        }
        contents
    }

    // 段の 2 つ以上の項に入っているノードの名前
    fn shared(&self, stage: &[String]) -> BTreeSet<String> {
        let (mut seen, mut shared) = (BTreeSet::new(), BTreeSet::new());
        for name in stage.iter().flat_map(|term| self.contents(term)) {
            if !seen.insert(name.clone()) {
                shared.insert(name);
            }
        }
        shared
    }

    // 始点の段の項どうしも、終点の段の項どうしも重なる式の、重なる終点への線か。残る組を始点と終点のどちらでまとめても、
    // 同じ線が 2 つの式に入ることがある。図の線は正しく、重なりの警告が出るだけなので、そのままにすると決めてある
    fn is_shared_on_both_sides(&self, document: &Document, line: &Line) -> bool {
        let mut stages = document
            .items
            .iter()
            .flat_map(|(_, stages)| stages.windows(2));
        stages.any(|ends| {
            let is_from = ends[0]
                .iter()
                .any(|term| self.contents(term).contains(&line.0));
            is_from && !self.shared(&ends[0]).is_empty() && self.shared(&ends[1]).contains(&line.1)
        })
    }
}

fn reaches(lines: &BTreeSet<Line>, from: &str, to: &str) -> bool {
    let mut seen = BTreeSet::from([from]);
    let mut stack = vec![from];
    while let Some(at) = stack.pop() {
        if at == to {
            return true;
        }
        for (_, next) in lines.iter().filter(|line| line.0 == at) {
            if seen.insert(next) {
                stack.push(next);
            }
        }
    }
    false
}

// ---- 知らせ ----

#[derive(Default)]
struct Told {
    removed: BTreeSet<Line>,
    joined: BTreeSet<Line>,
    // 数と、文に並ぶ線 (3 本以上なら数だけ)
    undrawn: (usize, Option<BTreeSet<Line>>),
    added: (usize, Option<BTreeSet<Line>>),
}

fn told_by(result: &Value) -> Told {
    let mut told = Told::default();
    for note in result["notes"].as_array().expect("notes は配列") {
        let message = note["message"].as_str().expect("message は文字列");
        let count = usize::try_from(note["count"].as_u64().expect("count は数")).expect("数");
        let in_message = || {
            let listed: Vec<Line> = message
                .split('「')
                .skip(1)
                .map(|rest| line_of(rest.split_once('」').expect("線のかっこ").0))
                .collect();
            assert!(count > 0, "{result}");
            let is_listed = count <= 2;
            assert_eq!(listed.len(), if is_listed { count } else { 0 }, "{result}");
            (count, is_listed.then(|| listed.iter().cloned().collect()))
        };
        match note["code"].as_str().expect("code は文字列") {
            "relations-removed" => {
                let lines = |key: &str| -> BTreeSet<Line> {
                    let lines = note["lines"][key].as_array().expect("lines の線の並び");
                    let name = |end: &Value| match end["refText"].as_str().expect("refText") {
                        "" => known_name(&format!("#{}", end["id"].as_f64().expect("id は数"))),
                        name => name.to_string(),
                    };
                    let names = lines
                        .iter()
                        .map(|line| (name(&line["source"]), name(&line["target"])));
                    names.collect()
                };
                told.removed = lines("removed");
                told.joined = lines("joined");
                assert!(
                    !told.removed.is_empty() || !told.joined.is_empty(),
                    "{result}"
                );
            }
            "relations-undrawn" => told.undrawn = in_message(),
            "relations-added" => told.added = in_message(),
            _ => {}
        }
    }
    told
}

// ---- 付け替え ----

fn applied(source: &str, splices: &Value) -> String {
    let mut lines: Vec<&str> = source.split('\n').collect();
    for splice in splices.as_array().expect("splices は配列").iter().rev() {
        let number = |key: &str| splice[key].as_u64().expect("行の番号と数") as usize;
        let inserted = splice["lines"].as_array().expect("lines は配列").iter();
        let inserted = inserted.map(|line| line.as_str().expect("行は文字列"));
        let start = number("start");
        lines.splice(start..start + number("deleteCount"), inserted);
    }
    lines.join("\n")
}

// 差し替えを逆にしたもの (書き換えたあとの原文に当てると、もとの原文に戻る)
fn inverse(source: &str, splices: &Value) -> Value {
    let lines: Vec<&str> = source.split('\n').collect();
    let mut shift = 0i64;
    let splices = splices.as_array().expect("splices は配列").iter();
    let inverted = splices.map(|splice| {
        let start = splice["start"].as_i64().expect("行の番号");
        let removed = splice["deleteCount"].as_i64().expect("行の数");
        let added =
            i64::try_from(splice["lines"].as_array().expect("lines は配列").len()).expect("行の数");
        let range =
            usize::try_from(start).expect("行")..usize::try_from(start + removed).expect("行");
        let inverted =
            json!({ "start": start + shift, "deleteCount": added, "lines": lines[range] });
        shift += added - removed;
        inverted
    });
    Value::Array(inverted.collect())
}

// 消す線があるのに名前だけの式しかない文書で、決まりを素直に計算した、消す線とつなぐ線と、移したあとに描かれる線
struct Expected {
    removed: BTreeSet<Line>,
    joined: BTreeSet<Line>,
    drawn: BTreeSet<Line>,
}

fn expected(
    items: &[(&'static str, Vec<Vec<String>>)],
    colliding: &BTreeSet<Line>,
    branch: &BTreeSet<String>,
    tree_after: &BTreeSet<Line>,
) -> Expected {
    let between = |from: &[String], to: &[String]| -> Vec<Line> {
        let sources = from.iter();
        sources
            .flat_map(|from| to.iter().map(|to| (from.clone(), to.clone())))
            .collect()
    };
    let mut removed = colliding.clone();
    let mut candidates: Vec<Vec<Line>> = Vec::new();
    let mut written: BTreeSet<Line> = BTreeSet::new();
    for (kind, stages) in items {
        for ends in stages.windows(2) {
            written.extend(between(&ends[0], &ends[1]));
        }
        let is_inside = |at: usize| stages[at].iter().all(|name| branch.contains(name));
        let is_outside = |at: usize| !stages[at].iter().any(|name| branch.contains(name));
        let mut first = 1;
        while *kind == "chain" && first + 1 < stages.len() {
            let mut last = first;
            while last < stages.len() && is_inside(last) {
                last += 1;
            }
            // 抜く段は first から last の 1 つ前まで
            if last == first {
                first += 1;
                continue;
            }
            if last < stages.len() && is_outside(first - 1) && is_outside(last) {
                let front = between(&stages[first - 1], &stages[first]);
                let back = between(&stages[last - 1], &stages[last]);
                let is_removed = |lines: &[Line]| lines.iter().all(|line| colliding.contains(line));
                if is_removed(&front) || is_removed(&back) {
                    removed.extend(front.into_iter().chain(back));
                    candidates.push(between(&stages[first - 1], &stages[last]));
                }
            }
            first = last + 1;
        }
    }
    let mut drawn: BTreeSet<Line> = written.difference(&removed).cloned().collect();
    let mut joined = BTreeSet::new();
    for lines in candidates {
        let mut graph: BTreeSet<Line> = tree_after.union(&drawn).cloned().collect();
        // 同じ項を重ねて書いた段の線は、1 本と数える
        let lines: BTreeSet<Line> = lines.into_iter().collect();
        let can_add = lines.iter().all(|line| {
            let can_add = !graph.contains(line) && !reaches(&graph, &line.1, &line.0);
            graph.insert(line.clone());
            can_add
        });
        if can_add {
            joined.extend(lines.iter().cloned());
            drawn.extend(lines);
        }
    }
    Expected {
        removed,
        joined,
        drawn,
    }
}

#[derive(Default, Debug)]
struct Seen {
    edited: usize,
    colliding: usize,
    joined: usize,
    split_apart: usize,
    undrawn: usize,
    added: usize,
    exact: usize,
    exact_colliding: usize,
    // 同じ名前の組の線が 2 本以上ある文書で、線の本数を比べた回数
    same_lines: usize,
    refused: BTreeMap<String, usize>,
}

fn check_move(
    document: &Document,
    style: Style,
    before: &Drawing,
    (node, parent): (&OutlineNode, &OutlineNode),
    seen: &mut Seen,
) {
    let source = &document.source;
    let target = |node: &OutlineNode| json!({ "id": node.id, "refText": node.ref_text });
    let op = json!({ "kind": "moveNode", "node": target(node), "parent": target(parent) });
    let context = format!("{source}\n{op}");
    let op: EditOp = serde_json::from_value(op).expect("EditOp の JSON");
    let run = || serde_json::to_value(edit_source(source, &op)).expect("結果は JSON にできる");
    let result = run();
    if result["status"] != "edited" {
        let code = result["reason"]["code"].as_str().unwrap_or("").to_string();
        *seen.refused.entry(code).or_default() += 1;
        return;
    }
    seen.edited += 1;
    let after_source = applied(source, &result["splices"]);
    let back = inverse(source, &result["splices"]);
    assert_eq!(
        &applied(&after_source, &back),
        source,
        "逆に当てる: {context}"
    );
    if seen.edited.is_multiple_of(10) {
        assert_eq!(run(), result, "同じ結果: {context}");
    }
    let after = drawing(&after_source);
    let context = format!("{context}\n{after_source}\n{}", result["notes"]);
    let told = told_by(&result);

    let branch = before.branch(node);
    let (moved, new_parent) = (shown_name(node), shown_name(parent));
    let new_line = (new_parent.clone(), moved.clone());
    let mut graph = before.tree_lines();
    graph.extend(before.drawn.keys().cloned());
    let colliding: BTreeSet<Line> = before
        .drawn
        .keys()
        .filter(|line| {
            let leaves = branch.contains(&line.0) && !branch.contains(&line.1);
            (leaves && reaches(&graph, &line.1, &new_parent)) || **line == new_line
        })
        .cloned()
        .collect();
    let has_range = |text: &str| text.contains("/*");
    let is_same_nodes = before.names() == after.names();
    let mut tree_after = before.tree_lines();
    tree_after.retain(|line| line.1 != moved);
    tree_after.insert(new_line);
    let is_plain =
        !has_range(source) && !before.is_unreadable && before.hidden.is_empty() && is_same_nodes;
    if style == Style::SameNames {
        if is_plain && colliding.is_empty() && told.removed.is_empty() {
            seen.same_lines += usize::from(before.count > before.drawn.len());
            assert_eq!(before.count, after.count, "線の数: {context}");
        }
        return;
    }

    seen.colliding += usize::from(!colliding.is_empty());
    seen.joined += usize::from(!told.joined.is_empty());
    seen.split_apart += usize::from(!told.removed.is_empty() && told.joined.is_empty());
    seen.undrawn += usize::from(told.undrawn.0 > 0);
    seen.added += usize::from(told.added.0 > 0);

    for line in &told.removed {
        assert!(
            before.drawn.contains_key(line),
            "消した線は前に描かれていた: {line:?} {context}"
        );
        assert!(
            !after.drawn.contains_key(line),
            "消した線は描かれない: {line:?} {context}"
        );
        let is_beside_branch = branch.contains(&line.0) != branch.contains(&line.1);
        assert!(
            colliding.contains(line) || is_beside_branch,
            "消してよい線: {line:?} {context}"
        );
    }
    for line in &told.joined {
        assert!(
            after.drawn.contains_key(line),
            "つないだ線は描かれる: {line:?} {context}"
        );
    }
    // 範囲の項は切らないので、同じ線が残って描かれることがある
    if !has_range(source) && is_same_nodes {
        for line in &colliding {
            assert!(
                told.removed.contains(line) && !after.is_written(line),
                "ぶつかる線は、書いてある所の全部から消す: {line:?} {context}"
            );
        }
    }

    // 前から描かれていない線は、書いてあるまま残る。親子の線と重なるだけの線は、抜いた段と一緒に消えてよい
    if !has_range(source) && !before.is_unreadable && is_same_nodes {
        let tree_before = before.tree_lines();
        for line in before
            .hidden
            .iter()
            .filter(|line| !before.drawn.contains_key(*line))
        {
            assert!(
                tree_before.contains(line) || after.is_written(line),
                "描かれていない線は残す: {line:?} {context}"
            );
        }
    }

    // 図に出なくなった線
    let mut missing: BTreeSet<Line> = after
        .hidden
        .iter()
        .filter(|line| !after.drawn.contains_key(*line))
        .filter(|line| before.drawn.contains_key(*line) || !before.is_written(line))
        .cloned()
        .collect();
    let hidden_count = missing.len();
    let lost = before.drawn.iter().filter(|(line, origin)| {
        let is_left = !after.drawn.contains_key(*line) && !told.removed.contains(*line);
        is_left && ranges(origin).all(|range| before.contents(range) == after.contents(range))
    });
    missing.extend(lost.map(|(line, _)| line.clone()));
    let (count, listed) = &told.undrawn;
    assert!(
        *count >= missing.len(),
        "図に出ない線の数 {missing:?}: {context}"
    );
    if let Some(listed) = listed {
        assert!(
            listed.is_superset(&missing),
            "図に出ない線 {missing:?}: {context}"
        );
    }
    if !after.is_unreadable {
        assert_eq!(
            *count, hidden_count,
            "図に出ない線の数 {missing:?}: {context}"
        );
    }

    // 前は 1 か所に書いてあって描かれていた線。範囲の項の中身が増えたときと、始点と終点の両方が重なる式のほかは、2 か所に書かれない
    if !before.is_unreadable {
        let stages = document.items.iter().flat_map(|(_, stages)| stages);
        let entered: BTreeSet<String> = stages
            .flatten()
            .filter(|term| has_range(term))
            .flat_map(|range| &after.contents(range) - &before.contents(range))
            .collect();
        let once = after.doubled.difference(&before.doubled);
        for line in
            once.filter(|line| before.drawn.contains_key(*line) && after.drawn.contains_key(*line))
        {
            assert!(
                entered.contains(&line.0)
                    || entered.contains(&line.1)
                    || after.is_shared_on_both_sides(document, line),
                "同じ線を 2 つの式に書かない: {line:?} {context}"
            );
        }
    }

    let grown: BTreeSet<Line> = after
        .drawn
        .keys()
        .filter(|line| !before.is_written(line) && !told.joined.contains(*line))
        .cloned()
        .collect();
    assert_eq!(
        told.added.0,
        grown.len(),
        "増えた線の数 {grown:?}: {context}"
    );
    if let Some(listed) = &told.added.1 {
        assert_eq!(listed, &grown, "増えた線: {context}");
    }

    if is_plain && after.tree_lines() == tree_after {
        seen.exact += 1;
        seen.exact_colliding += usize::from(!colliding.is_empty());
        assert!(
            after.hidden.is_empty() && !after.is_unreadable,
            "輪も重なりも残らない: {context}"
        );
        assert_eq!((told.undrawn.0, told.added.0), (0, 0), "{context}");
        if style == Style::Names {
            let expected = expected(&document.items, &colliding, &branch, &tree_after);
            assert_eq!(told.removed, expected.removed, "消した線: {context}");
            assert_eq!(told.joined, expected.joined, "つないだ線: {context}");
            let drawn: BTreeSet<Line> = after.drawn.keys().cloned().collect();
            assert_eq!(drawn, expected.drawn, "描かれる線: {context}");
        }
    }
}

fn sweep(style: Style, seed: u64, documents: usize) -> Seen {
    let mut random = Random(seed);
    let mut seen = Seen::default();
    for at in 0..documents {
        let mut document = document(&mut random, style);
        let mut before = drawing(&document.source);
        // 乱数の式は輪と重なりを作りやすい。答え合わせのできる、隠れた線のない文書を多くする
        let mut tries = 0;
        while at % 3 != 0 && !before.hidden.is_empty() && tries < 50 {
            document = self::document(&mut random, style);
            before = drawing(&document.source);
            tries += 1;
        }
        for node in before.nodes.iter().filter(|node| node.parent.is_some()) {
            for parent in before.nodes.iter().filter(|parent| parent.id != node.id) {
                check_move(&document, style, &before, (node, parent), &mut seen);
            }
        }
    }
    // どの文書も frontmatter を書き直せる形なので、線が理由で断ることはない
    let mut refused = seen.refused.keys();
    assert!(
        refused.all(|code| code == "already-child" || code == "move-into-self"),
        "{seen:?}"
    );
    println!("{seen:?}");
    seen
}

#[test]
fn sweep_names_only_1() {
    let seen = sweep(Style::Names, 1, 400);
    assert!(seen.exact_colliding > 400 && seen.joined > 40, "{seen:?}");
}

#[test]
fn sweep_names_only_2() {
    let seen = sweep(Style::Names, 2, 400);
    assert!(seen.exact_colliding > 400 && seen.joined > 40, "{seen:?}");
}

#[test]
fn sweep_ranges_1() {
    let seen = sweep(Style::Ranges, 3, 400);
    assert!(
        seen.colliding > 100 && seen.undrawn > 10 && seen.added > 10,
        "{seen:?}"
    );
}

#[test]
fn sweep_ranges_2() {
    let seen = sweep(Style::Ranges, 4, 400);
    assert!(
        seen.colliding > 100 && seen.undrawn > 10 && seen.added > 10,
        "{seen:?}"
    );
}

#[test]
fn sweep_nodes_with_the_same_name() {
    let seen = sweep(Style::SameNames, 5, 400);
    assert!(seen.edited > 1000 && seen.same_lines > 100, "{seen:?}");
}

// 始点の段の項どうしも、終点の段の項どうしも重なる式。乱数ではめったに作られないので、見逃してよい条件をここで通す
#[test]
fn an_expression_shared_on_both_sides() {
    let term = |term: &str| term.to_string();
    let document = Document {
        source: "---\nmarkdag:\n    relations:\n        depends:\n            - Z --> P\n            - A & Q/* --> Z & Z/**\n---\n\n# r\n\n- Q\n    - A\n    - P\n    - D\n- Z\n    - z1\n".to_string(),
        items: vec![
            ("depends", vec![vec![term("Z")], vec![term("P")]]),
            ("depends", vec![vec![term("A"), term("Q/*")], vec![term("Z"), term("Z/**")]]),
        ],
    };
    let before = drawing(&document.source);
    let node = |name: &str| {
        let mut nodes = before.nodes.iter();
        nodes
            .find(|node| node.ref_text == name)
            .expect("例のノード")
    };
    let mut seen = Seen::default();
    let ends = (node("A"), node("P"));
    check_move(&document, Style::Ranges, &before, ends, &mut seen);
    assert_eq!((seen.edited, seen.colliding), (1, 1), "{seen:?}");
}
