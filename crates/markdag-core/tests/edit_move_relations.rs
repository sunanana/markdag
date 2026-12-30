// 付け替え (moveNode) で、親子の線とぶつかる relations の線を消し、chain の前後をつなぐことのテスト。
// 1 つの例から 2 本のテストを作る。edit_move_writes は、付け替えたあとの原文の relations と、解析し直した図の線と診断を見る。
// edit_move_tells は、結果に添える知らせ (種類、数、文、消した線とつないだ線) を見る。
// 公開の markdag_core::edit::edit_source と、解析とモデルの公開の関数だけを使う。知らせは JSON にして比べる。
// 線は「始点 --> 終点」と書く。名前のないノードは #番号 (知らせでは移す前の番号、移したあとにだけいるノードはあとの番号)。
use std::collections::BTreeMap;

use markdag_core::edit::edit_source;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{EditOp, GraphModel, OutlineNode};
use serde_json::{Value, json};

// ---- 入出力の補助 ----

// 名前 (文書で 1 つだけのもの) か #番号 で指すノード
fn node_at(source: &str, name: &str) -> OutlineNode {
    let nodes = parse_document(source).nodes;
    let id: Option<u32> = name.strip_prefix('#').and_then(|id| id.parse().ok());
    let mut found = nodes.into_iter().filter(|node| match id {
        Some(id) => node.id == id,
        None => node.ref_text == name,
    });
    let node = found.next();
    let node = node.unwrap_or_else(|| panic!("{name} のノードがある: {source:?}"));
    assert!(found.next().is_none(), "{name} は 1 つ: {source:?}");
    node
}

fn target_of(source: &str, name: &str) -> Value {
    let node = node_at(source, name);
    json!({ "id": node.id, "refText": node.ref_text })
}

fn edit(source: &str, op: Value) -> Value {
    let op: EditOp = serde_json::from_value(op).expect("EditOp の JSON");
    serde_json::to_value(edit_source(source, &op)).expect("EditSourceResult は JSON にできる")
}

fn move_node(source: &str, node: &str, parent: &str) -> Value {
    let (node, parent) = (target_of(source, node), target_of(source, parent));
    edit(
        source,
        json!({ "kind": "moveNode", "node": node, "parent": parent }),
    )
}

// TS の包み (editSource) の写し: splices を後ろから原文の行 (split('\n')) に当てて join('\n') する
fn applied(source: &str, result: &Value) -> String {
    assert_eq!(result["status"], "edited", "{source:?}: {result}");
    let mut lines: Vec<&str> = source.split('\n').collect();
    let splices = result["splices"].as_array().expect("splices は配列");
    for splice in splices.iter().rev() {
        let number = |key: &str| splice[key].as_u64().expect("行の番号と数") as usize;
        let start = number("start");
        let inserted = splice["lines"].as_array().expect("lines は配列");
        let inserted = inserted
            .iter()
            .map(|line| line.as_str().expect("行は文字列"));
        lines.splice(start..start + number("deleteCount"), inserted);
    }
    lines.join("\n")
}

fn moved(source: &str, node: &str, parent: &str) -> String {
    applied(source, &move_node(source, node, parent))
}

fn model_of(source: &str) -> (Vec<OutlineNode>, GraphModel) {
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    (parsed.nodes, model)
}

fn shown_name(id: u64, ref_text: &str) -> String {
    if ref_text.is_empty() {
        format!("#{id}")
    } else {
        ref_text.to_string()
    }
}

// 図に描かれる relations の線 (書いた順)
fn drawn_lines(source: &str) -> Vec<String> {
    let (nodes, model) = model_of(source);
    let name = |id: u32| {
        let node = nodes.iter().find(|node| node.id == id);
        shown_name(id.into(), &node.expect("線の端のノード").ref_text)
    };
    let relations = model.relations.iter();
    relations
        .map(|line| format!("{} --> {}", name(line.source), name(line.target)))
        .collect()
}

// 書いてあるのに図に描かれない線の診断 (「種類: 始点 --> 終点」)
fn hidden_lines(source: &str) -> Vec<String> {
    let (_, model) = model_of(source);
    let hidden = model.diagnostics.iter().filter(|diagnostic| {
        matches!(
            diagnostic.code.as_str(),
            "cycle" | "duplicate-edge" | "self-loop"
        )
    });
    hidden
        .map(|diagnostic| {
            let line = diagnostic
                .message
                .split_once(": ")
                .expect("線の書いてある文");
            format!("{}: {}", diagnostic.code, line.1)
        })
        .collect()
}

type Relations<'a> = &'a [(&'a str, &'a [&'a str])];

// markdag.relations の種類ごとの式。式 1 つのスカラは、1 項目の一覧と同じに見る
fn written_relations(source: &str) -> BTreeMap<String, Vec<String>> {
    let frontmatter = serde_json::to_value(parse_document(source).frontmatter)
        .expect("frontmatter は JSON にできる");
    let relations = &frontmatter["markdag"]["relations"];
    let text = |value: &Value| value.as_str().expect("式は文字列").to_string();
    let kinds = relations.as_object().into_iter().flatten();
    kinds
        .map(|(kind, value)| match value {
            Value::Array(items) => (kind.clone(), items.iter().map(text).collect()),
            one => (kind.clone(), vec![text(one)]),
        })
        .collect()
}

fn frontmatter_of(source: &str) -> &str {
    let (_, rest) = source.split_once("---\n").expect("frontmatter の始まり");
    rest.split_once("\n---\n").expect("frontmatter の終わり").0
}

fn document(relations: Relations, body: &str) -> String {
    let kinds = relations.iter().map(|(kind, items)| {
        let items = items.iter().map(|item| format!("            - {item}\n"));
        format!("        {kind}:\n{}", items.collect::<String>())
    });
    let kinds: String = kinds.collect();
    format!("---\nmarkdag:\n    relations:\n{kinds}---\n\n# 計画\n\n{body}")
}

fn depends(items: &[&str], body: &str) -> String {
    document(&[("depends", items)], body)
}

fn chain(items: &[&str], body: &str) -> String {
    document(&[("chain", items)], body)
}

// depends を > の値で書き、ほかの種類を続けた文書 (X、Y、P、Z)
fn folded(lines: &[&str], rest: &str) -> String {
    let lines = lines.iter().map(|line| match *line {
        "" => "\n".to_string(),
        line => format!("            {line}\n"),
    });
    let lines: String = lines.collect();
    format!(
        "---\nmarkdag:\n    relations:\n        depends: >\n{lines}{rest}---\n\n# 計画\n\n- X\n- Y\n- P\n- Z\n"
    )
}

// ---- 付け替え 1 回の例 ----

struct Case {
    source: String,
    node: &'static str,
    parent: &'static str,
    // 付け替えたあとの relations。None なら frontmatter は 1 文字も変わらない
    relations: Option<Relations<'static>>,
    drawn: &'static [&'static str],
    hidden: &'static [&'static str],
    // 知らせ (種類、数、文) と、relations-removed に入る消した線とつないだ線
    notes: Vec<(&'static str, u32, &'static str)>,
    removed: &'static [&'static str],
    joined: &'static [&'static str],
}

fn case(source: impl Into<String>, node: &'static str, parent: &'static str) -> Case {
    Case {
        source: source.into(),
        node,
        parent,
        relations: None,
        drawn: &[],
        hidden: &[],
        notes: Vec::new(),
        removed: &[],
        joined: &[],
    }
}

impl Case {
    fn writes(self, relations: Relations<'static>) -> Self {
        let relations = Some(relations);
        Case { relations, ..self }
    }

    fn draws(self, drawn: &'static [&'static str]) -> Self {
        Case { drawn, ..self }
    }

    fn hides(self, hidden: &'static [&'static str]) -> Self {
        Case { hidden, ..self }
    }

    fn tells(mut self, code: &'static str, count: u32, message: &'static str) -> Self {
        self.notes.push((code, count, message));
        self
    }

    // relations-removed の知らせ。count は消した線の数
    fn removes(self, removed: &'static [&'static str], message: &'static str) -> Self {
        self.rejoins(removed, &[], message)
    }

    fn rejoins(
        self,
        removed: &'static [&'static str],
        joined: &'static [&'static str],
        message: &'static str,
    ) -> Self {
        let count = u32::try_from(removed.len()).expect("線の数");
        Case {
            removed,
            joined,
            ..self.tells("relations-removed", count, message)
        }
    }

    #[track_caller]
    fn assert_written(&self) {
        let after = moved(&self.source, self.node, self.parent);
        match self.relations {
            Some(relations) => {
                let expected: BTreeMap<String, Vec<String>> = relations
                    .iter()
                    .map(|(kind, items)| {
                        let items = items.iter().map(ToString::to_string).collect();
                        ((*kind).to_string(), items)
                    })
                    .collect();
                assert_eq!(written_relations(&after), expected, "{after}");
            }
            None => assert_eq!(frontmatter_of(&after), frontmatter_of(&self.source)),
        }
        assert_eq!(drawn_lines(&after), self.drawn, "図の線: {after}");
        assert_eq!(hidden_lines(&after), self.hidden, "診断: {after}");
    }

    #[track_caller]
    fn assert_told(&self) {
        let result = move_node(&self.source, self.node, self.parent);
        assert_eq!(result["status"], "edited", "{result}");
        let notes = result["notes"].as_array().expect("notes は配列");
        let told: Vec<(&str, u64, &str)> = notes
            .iter()
            .map(|note| {
                let text = |key: &str| note[key].as_str().expect("文字列の欄");
                let count = note["count"].as_u64().expect("count は数");
                (text("code"), count, text("message"))
            })
            .collect();
        let expected: Vec<(&str, u64, &str)> = self
            .notes
            .iter()
            .map(|(code, count, message)| (*code, u64::from(*count), *message))
            .collect();
        assert_eq!(told, expected);
        for note in notes {
            if note["code"] != "relations-removed" {
                assert_eq!(note.get("lines"), None, "{note}");
                continue;
            }
            assert_eq!(line_names(&note["lines"]["removed"]), self.removed);
            assert_eq!(line_names(&note["lines"]["joined"]), self.joined);
        }
    }
}

// 知らせに入っている線
fn line_names(lines: &Value) -> Vec<String> {
    let name = |end: &Value| {
        let id = end["id"].as_u64().expect("id は数");
        shown_name(id, end["refText"].as_str().expect("refText は文字列"))
    };
    let lines = lines.as_array().expect("線の一覧");
    lines
        .iter()
        .map(|line| format!("{} --> {}", name(&line["source"]), name(&line["target"])))
        .collect()
}

macro_rules! cases {
    ($($name:ident: $case:expr;)*) => {
        mod edit_move_writes {
            use super::*;
            $(#[test] fn $name() { $case.assert_written(); })*
        }
        mod edit_move_tells {
            use super::*;
            $(#[test] fn $name() { $case.assert_told(); })*
        }
    };
}

// ---- 要件の見本 ----

const SIMPLE: &str = "---
markdag:
    relations:
        depends:
            - 設計 --> 実装
---

# 計画

- 設計
    - 画面の設計
- 実装
- 公開
";

const NESTED: &str = "---
markdag:
    relations:
        depends:
            - 設計 --> 実装
---

# 計画

- 準備
    - 調査
- 開発
    - 設計
        - 画面の設計
    - 実装
        - 画面の実装
    - テスト
";

const FLOW: &str = "---
markdag:
    relations:
        chain:
            - 企画 --> 設計 --> 実装 --> 公開
        join:
            - 画面 & サーバー --> 結合テスト
---

# アプリの開発

- 企画
- 設計
- 実装
    - 画面
    - サーバー
    - 結合テスト
- 公開
";

const INSIDE: &str = "---
markdag:
    relations:
        depends:
            - 画面の設計 --> 実装
            - 設計/* & 調査 --> テスト
            - 設計 --> レビュー
            - レビュー --> 実装
        fork:
            - 設計 --> 実装 & 記録
---

# 計画

- 調査
- 設計
    - 画面の設計
- レビュー
- 実装
- テスト
- 記録
";

const LOOP: &str = "輪になるので、線「設計 --> 実装」を消しました";
const OVERLAP: &str = "親子の線と重なるので、線「設計 --> 実装」を消しました";
const LOOP_X_P: &str = "輪になるので、線「X --> P」を消しました";
const REWRITTEN: &str =
    "書き換えで指せなくなる frontmatter の参照を 1 個、同じノードを指す書き方に書き直しました";

const FLOW_JOIN: (&str, &[&str]) = ("join", &["画面 & サーバー --> 結合テスト"]);
const FLOW_CHAIN: (&str, &[&str]) = ("chain", &["企画 --> 設計 --> 実装 --> 公開"]);

const FLAT: &str = "- 企画\n- 設計\n- 実装\n- 公開\n";
// 設計の子が 2 つ
const SCREENS: &str = "- 企画\n- 設計\n    - 画面\n    - 確認\n- 実装\n- 公開\n- 記録\n";
const FIVE: &str = "- 甲\n- 乙\n- 丙\n- 丁\n- 戊\n";

cases! {
    // ---- 受け入れの例 ----
    simple_design_into_build: case(SIMPLE, "設計", "実装")
        .writes(&[])
        .removes(&["設計 --> 実装"], LOOP);
    simple_build_into_design: case(SIMPLE, "実装", "設計")
        .writes(&[])
        .removes(&["設計 --> 実装"], OVERLAP);

    nested_design_into_build: case(NESTED, "設計", "実装")
        .writes(&[])
        .removes(&["設計 --> 実装"], LOOP);
    nested_build_into_design: case(NESTED, "実装", "設計")
        .writes(&[])
        .removes(&["設計 --> 実装"], OVERLAP);
    nested_design_into_child_of_build: case(NESTED, "設計", "画面の実装")
        .writes(&[])
        .removes(&["設計 --> 実装"], LOOP);
    nested_design_into_unrelated: case(NESTED, "設計", "テスト")
        .draws(&["設計 --> 実装"]);

    flow_design_into_release: case(FLOW, "設計", "公開")
        .writes(&[("chain", &["企画 --> 実装 --> 公開"]), FLOW_JOIN])
        .draws(&["企画 --> 実装", "実装 --> 公開", "画面 --> 結合テスト", "サーバー --> 結合テスト"])
        .rejoins(
            &["企画 --> 設計", "設計 --> 実装"],
            &["企画 --> 実装"],
            "輪になるので、線「企画 --> 設計」「設計 --> 実装」を消し、「企画 --> 実装」をつなぎました",
        );
    flow_design_into_build: case(FLOW, "設計", "実装")
        .writes(&[("chain", &["企画 --> 実装 --> 公開"]), FLOW_JOIN])
        .draws(&["企画 --> 実装", "実装 --> 公開", "画面 --> 結合テスト", "サーバー --> 結合テスト"])
        .rejoins(
            &["企画 --> 設計", "設計 --> 実装"],
            &["企画 --> 実装"],
            "輪になるので、線「企画 --> 設計」「設計 --> 実装」を消し、「企画 --> 実装」をつなぎました",
        );
    flow_build_into_design: case(FLOW, "実装", "設計")
        .writes(&[("chain", &["企画 --> 設計 --> 公開"]), FLOW_JOIN])
        .draws(&["企画 --> 設計", "設計 --> 公開", "画面 --> 結合テスト", "サーバー --> 結合テスト"])
        .rejoins(
            &["設計 --> 実装", "実装 --> 公開"],
            &["設計 --> 公開"],
            "親子の線と重なるので、線「設計 --> 実装」「実装 --> 公開」を消し、「設計 --> 公開」をつなぎました",
        );
    flow_release_into_build: case(FLOW, "公開", "実装")
        .writes(&[("chain", &["企画 --> 設計 --> 実装"]), FLOW_JOIN])
        .draws(&["企画 --> 設計", "設計 --> 実装", "画面 --> 結合テスト", "サーバー --> 結合テスト"])
        .removes(&["実装 --> 公開"], "親子の線と重なるので、線「実装 --> 公開」を消しました");
    flow_plan_into_build: case(FLOW, "企画", "実装")
        .writes(&[("chain", &["設計 --> 実装 --> 公開"]), FLOW_JOIN])
        .draws(&["設計 --> 実装", "実装 --> 公開", "画面 --> 結合テスト", "サーバー --> 結合テスト"])
        .removes(&["企画 --> 設計"], "輪になるので、線「企画 --> 設計」を消しました");
    flow_joint_test_into_screen: case(FLOW, "結合テスト", "画面")
        .writes(&[FLOW_CHAIN, ("depends", &["サーバー --> 結合テスト"])])
        .draws(&["企画 --> 設計", "設計 --> 実装", "実装 --> 公開", "サーバー --> 結合テスト"])
        .removes(&["画面 --> 結合テスト"], "親子の線と重なるので、線「画面 --> 結合テスト」を消しました");
    flow_screen_into_joint_test: case(FLOW, "画面", "結合テスト")
        .writes(&[FLOW_CHAIN, ("depends", &["サーバー --> 結合テスト"])])
        .draws(&["企画 --> 設計", "設計 --> 実装", "実装 --> 公開", "サーバー --> 結合テスト"])
        .removes(&["画面 --> 結合テスト"], "輪になるので、線「画面 --> 結合テスト」を消しました");
    flow_screen_into_plan: case(FLOW, "画面", "企画")
        .draws(&[
            "企画 --> 設計", "設計 --> 実装", "実装 --> 公開", "画面 --> 結合テスト", "サーバー --> 結合テスト",
        ]);

    inside_design_into_build: case(INSIDE, "設計", "実装")
        .writes(&[("depends", &["設計/* & 調査 --> テスト", "レビュー --> 実装", "設計 --> 記録"])])
        .draws(&["画面の設計 --> テスト", "調査 --> テスト", "レビュー --> 実装", "設計 --> 記録"])
        .removes(
            &["画面の設計 --> 実装", "設計 --> レビュー", "設計 --> 実装"],
            "輪になるので、線 3 本を消しました",
        );
    inside_design_into_test: case(INSIDE, "設計", "テスト")
        .writes(&[
            ("depends", &["画面の設計 --> 実装", "調査 --> テスト", "設計 --> レビュー", "レビュー --> 実装"]),
            ("fork", &["設計 --> 実装 & 記録"]),
        ])
        .draws(&[
            "画面の設計 --> 実装", "調査 --> テスト", "設計 --> レビュー", "レビュー --> 実装", "設計 --> 実装",
            "設計 --> 記録",
        ])
        .removes(&["画面の設計 --> テスト"], "輪になるので、線「画面の設計 --> テスト」を消しました");

    // ---- 消す線の選び方 ----
    // 両端が移すノードの中にある線は、一緒に動くので残る
    line_inside_the_moved_branch_stays: case(
        document(&[("chain", &["画面 --> 確認 --> 実装"]), ("depends", &["設計 --> 実装"])], SCREENS),
        "設計", "実装",
    )
        .writes(&[("chain", &["画面 --> 確認"])])
        .draws(&["画面 --> 確認"])
        .removes(&["確認 --> 実装", "設計 --> 実装"], "輪になるので、線「確認 --> 実装」「設計 --> 実装」を消しました");
    // 輪を閉じる「レビュー --> 実装」ではなく、移すノードから出る線を消す
    loop_through_another_node: case(
        depends(&["設計 --> レビュー", "レビュー --> 実装"], "- 設計\n- レビュー\n- 実装\n"), "設計", "実装",
    )
        .writes(&[("depends", &["レビュー --> 実装"])])
        .draws(&["レビュー --> 実装"])
        .removes(&["設計 --> レビュー"], "輪になるので、線「設計 --> レビュー」を消しました");
    // 前から輪で隠れていた線のある段は、抜かずに書いてあるまま残す
    stage_beside_a_hidden_line_is_not_taken_out: case(
        document(
            &[
                ("depends", &["設計 --> 企画"]),
                ("chain", &["企画 --> 設計 --> 実装"]),
            ],
            FLAT,
        ),
        "設計",
        "実装",
    )
        .writes(&[
            ("depends", &["設計 --> 企画"]),
            ("chain", &["企画 --> 設計"]),
        ])
        .draws(&["設計 --> 企画"])
        .hides(&["cycle: 企画 --> 設計"])
        .removes(&["設計 --> 実装"], "輪になるので、線「設計 --> 実装」を消しました");
    loop_through_a_tree_line: case(
        depends(&["設計 --> 開発", "確認 --> 実装"], "- 設計\n- 開発\n    - 確認\n- 実装\n"), "設計", "実装",
    )
        .writes(&[("depends", &["確認 --> 実装"])])
        .draws(&["確認 --> 実装"])
        .removes(&["設計 --> 開発"], "輪になるので、線「設計 --> 開発」を消しました");
    // 移す前から輪で描かれていなかった「設計 --> 実装」は、書いてあるまま残し、知らせない
    line_hidden_before_stays: case(depends(&["実装 --> 設計", "設計 --> 実装"], FLAT), "設計", "実装")
        .writes(&[("depends", &["設計 --> 実装"])])
        .hides(&["cycle: 設計 --> 実装"])
        .removes(&["実装 --> 設計"], "親子の線と重なるので、線「実装 --> 設計」を消しました");
    // 移すノードから出る線が輪で隠れていても、同じ項目のほかの線は消す
    hidden_line_beside_a_removed_one: case(
        depends(&["C --> X", "X --> P & C"], "- X\n- P\n- C\n"), "X", "P",
    )
        .writes(&[("depends", &["C --> X", "X --> C"])])
        .draws(&["C --> X"])
        .hides(&["cycle: X --> C"])
        .removes(&["X --> P"], LOOP_X_P);
    line_written_twice: case(depends(&["設計 --> 実装", "設計 --> 実装 & 記録"], SCREENS), "設計", "実装")
        .writes(&[("depends", &["設計 --> 記録"])])
        .draws(&["設計 --> 記録"])
        .removes(&["設計 --> 実装"], LOOP);
    // 名前のない見出しは、項目に書き直すと図から消え、子が 1 つ上に繰り上がる
    nameless_heading_raises_its_child: case(
        depends(&["P --> C"], "- P\n- B\n\n## %ui\n\n- C\n"), "#4", "P",
    )
        .hides(&["duplicate-edge: P --> C"])
        .tells("relations-undrawn", 1, "Markdown に残る線「P --> C」は図に出ません");
    nameless_heading_below_raises_its_child: case(
        depends(&["X --> C"], "- P\n\n## X\n\n### %ui\n\n- C\n"), "X", "P",
    )
        .hides(&["duplicate-edge: X --> C"])
        .tells("relations-undrawn", 1, "Markdown に残る線「X --> C」は図に出ません");

    // ---- 式の書き換え ----
    // 範囲の項の一部だけが輪になるときは、項を残す
    range_with_one_looping_line: case(
        depends(&["実装 --> 公開", "設計 --> 開発/*"], "- 設計\n- 開発\n    - 実装\n    - 確認\n- 公開\n"),
        "設計", "公開",
    )
        .draws(&["実装 --> 公開", "設計 --> 確認"])
        .hides(&["cycle: 設計 --> 実装"])
        .tells("relations-undrawn", 1, "Markdown に残る線「設計 --> 実装」は図に出ません");
    // 範囲の項に、移したノードが入る
    range_gains_the_moved_node: case(
        depends(&["実装/* --> 公開"], "- 設計\n- 実装\n    - 画面\n- 公開\n"), "設計", "実装",
    )
        .draws(&["画面 --> 公開", "設計 --> 公開"])
        .tells("relations-added", 1, "線「設計 --> 公開」が増えました");
    // 同じ段に、名前と、その名前のノードを含む範囲がある。残る組は、同じ線を 2 つの式に書かないように分ける
    name_beside_a_range_that_holds_it: case(
        depends(&["P & P/** --> X & T"], "- P\n- X\n- T\n"), "X", "P",
    )
        .writes(&[("depends", &["P/** --> X", "P & P/** --> T"])])
        .draws(&["P --> T", "X --> T"])
        .hides(&["duplicate-edge: P --> X", "self-loop: X --> X"])
        .removes(&["P --> X"], "親子の線と重なるので、線「P --> X」を消しました")
        .tells("relations-undrawn", 2, "Markdown に残る線「P --> X」「X --> X」は図に出ません")
        .tells("relations-added", 1, "線「X --> T」が増えました");
    name_that_moves_inside_the_range_beside_it: case(
        depends(&["Z --> P", "A & Q/* --> Z & T"], "- Q\n    - A\n    - P\n        - D\n- Z\n- T\n"), "A", "P",
    )
        .writes(&[("depends", &["Z --> P", "Q/* --> Z", "A & Q/* --> T"])])
        .draws(&["Z --> P", "A --> T", "D --> T"])
        .hides(&["cycle: D --> Z", "cycle: A --> Z"])
        .removes(&["A --> Z"], "輪になるので、線「A --> Z」を消しました")
        .tells("relations-undrawn", 1, "Markdown に残る線「A --> Z」は図に出ません");
    // 重なる始点の項どうしに残す終点が同じなら、始点ごとにまとめたまま。空になる範囲の項を、ほかの項の式に巻き込まない
    ranges_that_overlap_keep_the_same_targets: case(
        depends(&["Q/* & A/* & B/** --> P & T"], "- Q\n    - X\n- A\n    - B\n        - D\n    - C\n- P\n- T\n"), "X", "P",
    )
        .writes(&[("depends", &["Q/* --> T", "A/* & B/** --> P & T"])])
        .draws(&["D --> P", "D --> T", "C --> P", "C --> T", "B --> P", "B --> T"])
        .removes(&["X --> P"], LOOP_X_P)
        .tells("relations-undrawn", 1, "Markdown に残る線「X --> T」は図に出ません");
    name_and_range_that_overlap_keep_the_same_targets: case(
        depends(&["X & B & Q/* --> P & Z/**"], "- X\n- Q\n    - B\n    - C\n- Z\n    - P\n    - T\n"), "X", "P",
    )
        .writes(&[("depends", &["X --> Z/**", "B & Q/* --> P & Z/**"])])
        .draws(&[
            "X --> T", "B --> P", "B --> Z", "B --> X", "B --> T", "C --> P", "C --> Z", "C --> X", "C --> T",
        ])
        .hides(&["cycle: X --> Z", "cycle: X --> P", "self-loop: X --> X"])
        .removes(&["X --> P"], LOOP_X_P)
        .tells("relations-undrawn", 3, "Markdown に残る線 3 本は図に出ません")
        .tells("relations-added", 2, "線「B --> X」「C --> X」が増えました");
    // > で折り返した 1 つの式は、書き直しても 1 つの式
    folded_expression: case(folded(&["X & Y", "--> P"], ""), "X", "P")
        .writes(&[("depends", &["Y --> P"])])
        .draws(&["Y --> P"])
        .removes(&["X --> P"], LOOP_X_P);
    folded_expression_of_another_kind: case(
        folded(&["Z -->", "Y"], "        join: X & Z --> P\n"), "X", "P",
    )
        .writes(&[("depends", &["Z --> Y", "Z --> P"])])
        .draws(&["Z --> Y", "Z --> P"])
        .removes(&["X --> P"], LOOP_X_P);
    // 続きの行を 1 段深く字下げすると、値に改行が残るが、線は描かれる。| でも同じ
    indented_folded_expression: case(folded(&["X & Y", "  --> P"], ""), "X", "P")
        .writes(&[("depends", &["Y --> P"])])
        .draws(&["Y --> P"])
        .removes(&["X --> P"], LOOP_X_P);
    indented_literal_expression: case(
        folded(&["X & Y", "  --> P"], "").replace("depends: >", "depends: |"), "X", "P",
    )
        .writes(&[("depends", &["Y --> P"])])
        .draws(&["Y --> P"])
        .removes(&["X --> P"], LOOP_X_P);
    // 名前の途中で折り返すと、どの行もそれだけで式の形になるが、図に描かれているのは、つないだ 1 つの式の線
    expression_folded_inside_a_name: case(folded_inside_a_name(), "X", "P")
        .writes(&[("depends", &["A B --> P"])])
        .draws(&["A B --> P"])
        .removes(&["X --> A B"], "輪になるので、線「X --> A B」を消しました");
    // 中身の替わらない範囲の項は、隣の項だけが消える式に残る
    range_beside_the_moved_node_stays: case(
        depends(&["X & Q/* --> P"], "- X\n- Q\n    - B\n- P\n"), "X", "P",
    )
        .writes(&[("depends", &["Q/* --> P"])])
        .draws(&["B --> P"])
        .removes(&["X --> P"], LOOP_X_P);
    range_gains_its_own_source: case(
        depends(&["設計 --> 実装/*"], "- 設計\n- 実装\n    - 画面\n"), "設計", "実装",
    )
        .draws(&["設計 --> 画面"])
        .hides(&["self-loop: 設計 --> 設計"])
        .tells("relations-undrawn", 1, "Markdown に残る線「設計 --> 設計」は図に出ません");
    one_of_four_lines_loops: case(depends(&["甲 & 乙 --> 丙 & 丁", "丁 --> 戊"], FIVE), "甲", "丙")
        .writes(&[("depends", &["甲 --> 丁", "乙 --> 丙 & 丁", "丁 --> 戊"])])
        .draws(&["甲 --> 丁", "乙 --> 丙", "乙 --> 丁", "丁 --> 戊"])
        .removes(&["甲 --> 丙"], "輪になるので、線「甲 --> 丙」を消しました");
    // depends でない項目が 2 つ以上の式に分かれたら、depends の末尾へ書く
    fork_splits_into_depends: case(
        document(&[("fork", &["甲 & 乙 --> 丙 & 丁"]), ("depends", &["丁 --> 戊"])], FIVE), "甲", "丙",
    )
        .writes(&[("depends", &["丁 --> 戊", "甲 --> 丁", "乙 --> 丙 & 丁"])])
        .draws(&["丁 --> 戊", "甲 --> 丁", "乙 --> 丙", "乙 --> 丁"])
        .removes(&["甲 --> 丙"], "輪になるので、線「甲 --> 丙」を消しました");
    join_of_three_keeps_two: case(document(&[("join", &["甲 & 乙 & 丙 --> 丁"])], FIVE), "甲", "丁")
        .writes(&[("join", &["乙 & 丙 --> 丁"])])
        .draws(&["乙 --> 丁", "丙 --> 丁"])
        .removes(&["甲 --> 丁"], "輪になるので、線「甲 --> 丁」を消しました");
    // つなぐ線がもう書いてあるか、親子の線と同じなら、つながずに前後へ分ける
    joined_line_is_written_already: case(
        document(&[("chain", &["企画 --> 設計 --> 実装 --> 公開"]), ("depends", &["企画 --> 実装"])], FLAT),
        "設計", "実装",
    )
        .writes(&[("chain", &["実装 --> 公開"]), ("depends", &["企画 --> 実装"])])
        .draws(&["実装 --> 公開", "企画 --> 実装"])
        .removes(&["企画 --> 設計", "設計 --> 実装"], "輪になるので、線「企画 --> 設計」「設計 --> 実装」を消しました");
    joined_line_is_a_tree_line: case(
        chain(&["企画 --> 設計 --> 実装 --> 公開"], "- 企画\n    - 実装\n- 設計\n- 公開\n"), "設計", "実装",
    )
        .writes(&[("chain", &["実装 --> 公開"])])
        .draws(&["実装 --> 公開"])
        .removes(&["企画 --> 設計", "設計 --> 実装"], "輪になるので、線「企画 --> 設計」「設計 --> 実装」を消しました");
    // 移すノードのほかの項もある段は抜かず、残る組を depends へ書く
    mixed_stage_is_not_taken_out: case(
        chain(&["企画 --> 設計 & 調査 --> 実装 --> 公開"], "- 企画\n- 設計\n- 調査\n- 実装\n- 公開\n"), "設計", "実装",
    )
        .writes(&[("chain", &["企画 --> 設計 & 調査", "実装 --> 公開"]), ("depends", &["調査 --> 実装"])])
        .draws(&["企画 --> 設計", "企画 --> 調査", "実装 --> 公開", "調査 --> 実装"])
        .removes(&["設計 --> 実装"], LOOP);
    // 続けて抜いた段の間の線は、独立した chain として残る
    two_stages_are_taken_out: case(chain(&["企画 --> 画面 --> 確認 --> 実装 --> 公開"], SCREENS), "設計", "実装")
        .writes(&[("chain", &["企画 --> 実装 --> 公開", "画面 --> 確認"])])
        .draws(&["企画 --> 実装", "実装 --> 公開", "画面 --> 確認"])
        .rejoins(
            &["企画 --> 画面", "確認 --> 実装"],
            &["企画 --> 実装"],
            "輪になるので、線「企画 --> 画面」「確認 --> 実装」を消し、「企画 --> 実装」をつなぎました",
        );
    // 2 つ目の chain では、1 つ目でつないだ線がもうあるので分ける
    same_join_in_two_chains: case(
        chain(&["企画 --> 画面 --> 実装 --> 公開", "企画 --> 確認 --> 実装 --> 記録"], SCREENS), "設計", "実装",
    )
        .writes(&[("chain", &["企画 --> 実装 --> 公開", "実装 --> 記録"])])
        .draws(&["企画 --> 実装", "実装 --> 公開", "実装 --> 記録"])
        .rejoins(
            &["企画 --> 画面", "画面 --> 実装", "企画 --> 確認", "確認 --> 実装"],
            &["企画 --> 実装"],
            "輪になるので、線 4 本を消し、「企画 --> 実装」をつなぎました",
        );
    chain_beside_an_unrelated_move_stays: case(chain(&["企画 --> 設計 --> 実装"], FLAT), "設計", "公開")
        .draws(&["企画 --> 設計", "設計 --> 実装"]);
    scalar_expression: case(
        format!("---\nmarkdag:\n    relations:\n        chain: 企画 --> 設計 --> 実装 --> 公開\n---\n\n# 計画\n\n{FLAT}"),
        "設計", "実装",
    )
        .writes(&[("chain", &["企画 --> 実装 --> 公開"])])
        .draws(&["企画 --> 実装", "実装 --> 公開"])
        .rejoins(
            &["企画 --> 設計", "設計 --> 実装"],
            &["企画 --> 実装"],
            "輪になるので、線「企画 --> 設計」「設計 --> 実装」を消し、「企画 --> 実装」をつなぎました",
        );
    flow_style_list: case(
        format!("---\nmarkdag:\n    relations:\n        chain: [企画 --> 設計 --> 実装, 実装 --> 公開]\n---\n\n# 計画\n\n{FLAT}"),
        "設計", "実装",
    )
        .writes(&[("chain", &["企画 --> 実装", "実装 --> 公開"])])
        .draws(&["企画 --> 実装", "実装 --> 公開"])
        .rejoins(
            &["企画 --> 設計", "設計 --> 実装"],
            &["企画 --> 実装"],
            "輪になるので、線「企画 --> 設計」「設計 --> 実装」を消し、「企画 --> 実装」をつなぎました",
        );

    // ---- 参照の書き方 ----
    reference_by_id: case(depends(&["$design --> 実装"], "- 設計 $design\n- 実装\n"), "設計", "実装")
        .writes(&[])
        .removes(&["設計 --> 実装"], LOOP);
    // 残る線の参照は、移した先で指せる書き方に直す
    reference_by_path: case(
        depends(&["開発/設計 --> 実装 & 記録"], "- 開発\n    - 設計\n- 実装\n- 記録\n"), "設計", "実装",
    )
        .writes(&[("depends", &["設計 --> 記録"])])
        .draws(&["設計 --> 記録"])
        .removes(&["設計 --> 実装"], LOOP)
        .tells("refs-rewritten", 1, REWRITTEN);
    range_inside_the_moved_branch: case(
        chain(&["企画 --> 設計/** --> 実装"], "- 企画\n- 設計\n    - 画面\n- 実装\n"), "設計", "実装",
    )
        .writes(&[("chain", &["企画 --> 実装"])])
        .draws(&["企画 --> 実装"])
        .rejoins(
            &["企画 --> 設計", "企画 --> 画面", "設計 --> 実装", "画面 --> 実装"],
            &["企画 --> 実装"],
            "輪になるので、線 4 本を消し、「企画 --> 実装」をつなぎました",
        );
    branch_reference: case(
        document(&[("join", &["(設計) & 企画 --> 実装"])], FLAT), "設計", "実装",
    )
        .writes(&[("depends", &["企画 --> 実装"])])
        .draws(&["企画 --> 実装"])
        .removes(&["設計 --> 実装"], LOOP);

    // ---- 移す前と後で、範囲の中身か、読める参照が替わる ----
    // Q/* は、X が抜けると A になる
    range_falls_back_to_the_old_parent: case(
        depends(&["Q/* --> P"], "- Q\n    - A\n        - X\n- P\n"), "X", "P",
    )
        .draws(&["A --> P"])
        .removes(&["X --> P"], LOOP_X_P)
        .tells("relations-added", 1, "線「A --> P」が増えました");
    // 1 つ目の式から消した線を、2 つ目の範囲の項が含むようになる
    removed_line_comes_back_in_a_range: case(
        depends(&["P --> X", "P --> P/*"], "- P\n    - A\n        - C\n- X\n"), "X", "P",
    )
        .writes(&[("depends", &["P --> P/*"])])
        .draws(&["P --> C"])
        .hides(&["duplicate-edge: P --> X"])
        .removes(&["P --> X"], "親子の線と重なるので、線「P --> X」を消しました")
        .tells("relations-undrawn", 1, "Markdown に残る線「P --> X」は図に出ません");
    // つなぐ「A --> P」は、範囲の項 O/* から描かれるようになる
    joined_line_appears_from_a_range: case(
        document(
            &[("chain", &["A --> D --> P"]), ("depends", &["O/* --> P"])],
            "- O\n    - A\n        - X\n            - D\n                - E\n    - W\n- P\n",
        ),
        "X", "P",
    )
        .writes(&[("depends", &["O/* --> P"])])
        .draws(&["A --> P", "W --> P"])
        .removes(&["A --> D", "D --> P", "E --> P"], "輪になるので、線 3 本を消しました")
        .tells("relations-added", 1, "線「A --> P」が増えました");
    // P/* は、移す前は配下がなくて読めない
    range_becomes_readable: case(depends(&["X & P/* --> P"], "- X\n- P\n"), "X", "P")
        .hides(&["cycle: X --> P"])
        .tells("relations-undrawn", 1, "Markdown に残る線「X --> P」は図に出ません");
    // 前の線が親子の線と重なって描かれていなくても、前後をつなぐ
    chain_from_the_old_parent: case(chain(&["A --> X --> P"], "- A\n    - X\n- P\n"), "X", "P")
        .writes(&[("chain", &["A --> P"])])
        .draws(&["A --> P"])
        .rejoins(&["X --> P"], &["A --> P"], "輪になるので、線「X --> P」を消し、「A --> P」をつなぎました");
    // 隠れていた「B --> X」が図に戻り、代わりに「X --> B」が輪になる
    hidden_line_comes_back: case(
        depends(&["X --> P", "B --> X", "X --> B"], "- P\n    - B\n- X\n"), "X", "P",
    )
        .writes(&[("depends", &["B --> X", "X --> B"])])
        .draws(&["B --> X"])
        .hides(&["cycle: X --> B"])
        .removes(&["X --> P"], LOOP_X_P)
        .tells("relations-undrawn", 1, "Markdown に残る線「X --> B」は図に出ません");
    // 前も後も読めない式には触らず、参照の守りだけが働く
    unreadable_expressions_keep_their_lines: case(
        depends(&["Empty/* & P/X --> T", "O/X & 未定義 --> T"], "- Empty\n- O\n    - X\n- P\n- T\n"), "X", "P",
    )
        .writes(&[("depends", &["Empty/* & P/X --> T", "X & 未定義 --> T"])])
        .tells("refs-rewritten", 1, REWRITTEN);
    // 移すと「P --> A」が図に戻るので、「A --> P」をつなぐと輪になる
    joined_line_would_loop: case(
        document(&[("depends", &["X --> P", "P --> A"]), ("chain", &["A --> X --> P"])], "- A\n    - X\n- P\n"),
        "X", "P",
    )
        .writes(&[("depends", &["P --> A"])])
        .draws(&["P --> A"])
        .removes(&["X --> P"], LOOP_X_P);
    // Q/A は、移す前は 2 つに当たって読めない
    joined_line_appears_from_a_reference: case(
        document(
            &[("chain", &["$a --> X --> P"]), ("depends", &["Q/A --> P"])],
            "- Q\n    - A $a\n    - X\n        - A\n- P\n",
        ),
        "X", "P",
    )
        .writes(&[("depends", &["Q/A --> P"])])
        .draws(&["A --> P"])
        .removes(&["A --> X", "X --> P"], "輪になるので、線「A --> X」「X --> P」を消しました")
        .tells("relations-added", 1, "線「A --> P」が増えました");
    // 読めない式は線を持たないので、同じ線をつなぐ妨げにならない
    unreadable_expression_does_not_block_the_join: case(
        document(&[("depends", &["A & E/* --> P"]), ("chain", &["A --> X --> P"])], "- A\n- X\n- P\n- E\n"),
        "X", "P",
    )
        .writes(&[("depends", &["A & E/* --> P"]), ("chain", &["A --> P"])])
        .draws(&["A --> P"])
        .rejoins(
            &["A --> X", "X --> P"],
            &["A --> P"],
            "輪になるので、線「A --> X」「X --> P」を消し、「A --> P」をつなぎました",
        );
    reference_becomes_readable: case(depends(&["X --> P", "P/X --> T"], "- X\n- P\n- T\n"), "X", "P")
        .writes(&[("depends", &["P/X --> T"])])
        .draws(&["X --> T"])
        .removes(&["X --> P"], LOOP_X_P)
        .tells("relations-added", 1, "線「X --> T」が増えました");
    // Q が葉になり、式の全体が読めなくなる。消したのではなく、書いてあるのに図に出ない
    range_becomes_unreadable: case(
        depends(&["Q/* & X --> P/**"], "- Q\n    - X\n        - Y\n- P\n    - D\n"), "X", "P",
    )
        .tells("relations-undrawn", 4, "Markdown に残る線 4 本は図に出ません");
    // 消す「X --> B」は P/* から、「A --> X」は Q/* から描かれるので、図から消える線はない
    joined_without_removing: case(
        document(
            &[("chain", &["A --> X --> B"]), ("depends", &["A --> Q/*", "P/* --> B", "B --> Q/*"])],
            "- Q\n    - P\n- A\n- X\n- B\n",
        ),
        "X", "P",
    )
        .writes(&[("chain", &["A --> B"]), ("depends", &["A --> Q/*", "P/* --> B", "B --> Q/*"])])
        .draws(&["A --> B", "A --> X", "X --> B"])
        .hides(&["cycle: B --> X"])
        .rejoins(&[], &["A --> B"], "線「A --> B」をつなぎました")
        .tells("relations-undrawn", 1, "Markdown に残る線「B --> X」は図に出ません");
    // 足す印が、まだ何も指していない $n1 に当たると「P --> A」が図に出て、つないだ線とぶつかる
    new_marker_skips_a_written_number: case(
        document(
            &[("depends", &["P --> $n1"]), ("chain", &["Q/A --> X --> P"])],
            "- Q\n    - A\n    - P\n- X\n    - A\n",
        ),
        "X", "P",
    )
        .writes(&[("depends", &["P --> $n1"]), ("chain", &["$n2 --> P"])])
        .draws(&["A --> P"])
        .rejoins(
            &["A --> X", "X --> P"],
            &["A --> P"],
            "輪になるので、線「A --> X」「X --> P」を消し、「A --> P」をつなぎました",
        )
        .tells("refs-rewritten", 1, REWRITTEN)
        .tells(
            "id-added", 1,
            "名前で 1 つに決まらないノードを指すため、1 行目の末尾に印を足しました (「A」に $n2)",
        );

    // ---- 図のノードの顔ぶれが替わる ----
    // X が隣から抜けると、空の見出しが図に出てくる
    empty_heading_appears: case(depends(&["P/** --> T"], "## P\n\n###\n\n## X\n\n## T\n"), "X", "P")
        .draws(&["P --> T", "#3 --> T", "X --> T"])
        .tells("relations-added", 2, "線「#3 --> T」「X --> T」が増えました");
    nameless_heading_disappears: case(
        depends(&["$x --> B"], "- P\n- B\n\n## $x\n\n- C\n"), "#4", "P",
    )
        .tells("relations-undrawn", 1, "Markdown に残る線「#4 --> B」は図に出ません");
    // 名前のない項目 P は、子が付くと図から消え、X は H の子になる
    nameless_destination_disappears: case(
        depends(&["$p --> T", "H --> X"], "- H\n    - a\n    - $p\n- X\n- T\n"), "X", "#4",
    )
        .hides(&["duplicate-edge: H --> X"])
        .tells("relations-undrawn", 2, "Markdown に残る線「#4 --> T」「H --> X」は図に出ません");

    // ---- 抜く段とつなぐ線の、まれな組み合わせ ----
    // 1 本目だけ足せてやめた組は、あとの chain のつなぎを妨げない
    join_that_fails_halfway_leaves_nothing: case(
        document(&[("chain", &["A & B --> X --> P", "A --> X --> P"]), ("depends", &["B --> P"])], "- A\n- B\n- X\n- P\n"),
        "X", "P",
    )
        .writes(&[("chain", &["A --> P"]), ("depends", &["B --> P"])])
        .draws(&["A --> P", "B --> P"])
        .rejoins(&["A --> X", "B --> X", "X --> P"], &["A --> P"], "輪になるので、線 3 本を消し、「A --> P」をつなぎました");
    // 後ろの続きに、移すと空になる範囲の項がある式はつながない
    join_before_a_range_that_becomes_empty: case(
        chain(&["A --> X --> P --> Q/*", "A --> X --> P"], "- Q\n    - X\n- A\n- P\n"), "X", "P",
    )
        .writes(&[("chain", &["P --> Q/*", "A --> P"])])
        .draws(&["A --> P"])
        .rejoins(&["A --> X", "X --> P"], &["A --> P"], "輪になるので、線「A --> X」「X --> P」を消し、「A --> P」をつなぎました");
    // 前の続きに、移すと空になる範囲の項がある式はつながない
    join_after_a_range_that_becomes_empty: case(
        document(&[("depends", &["A --> X"]), ("chain", &["Q/* --> A --> X --> P", "A --> X --> P"])], "- Q\n    - X\n- A\n- P\n"),
        "X", "P",
    )
        .writes(&[("depends", &["A --> X"]), ("chain", &["Q/* --> A", "A --> P"])])
        .draws(&["A --> X", "A --> P"])
        .rejoins(&["X --> P"], &["A --> P"], "輪になるので、線「X --> P」を消し、「A --> P」をつなぎました");
    // 抜く段の後ろの線が、前から輪で図に出ていないときは、その段を抜かない
    stage_whose_back_line_is_hidden_is_not_taken_out: case(
        document(&[("depends", &["T --> X"]), ("chain", &["A --> X --> T"])], "- A\n- X\n- T\n"), "X", "A",
    )
        .writes(&[("depends", &["T --> X"]), ("chain", &["X --> T"])])
        .draws(&["T --> X"])
        .hides(&["cycle: X --> T"])
        .removes(&["A --> X"], "親子の線と重なるので、線「A --> X」を消しました");
    // 抜く段の後ろの段に、移すノードの配下が混ざるときは抜かない
    stage_before_a_mixed_stage_is_not_taken_out: case(
        chain(&["P --> X --> T & d"], "- P\n- X\n    - c\n        - d\n- T\n"), "X", "P",
    )
        .writes(&[("chain", &["X --> T & d"])])
        .draws(&["X --> T", "X --> d"])
        .removes(&["P --> X"], "親子の線と重なるので、線「P --> X」を消しました");
    // 移すと中身がほかのノードに替わる範囲の段は、抜く段に数えない
    range_that_changes_after_the_move_is_not_taken_out: case(
        chain(&["P --> X --> O/* --> T"], "- P\n- O\n    - Q\n        - X\n- T\n"), "X", "P",
    )
        .writes(&[("chain", &["X --> O/* --> T"])])
        .draws(&["X --> Q", "Q --> T"])
        .removes(&["P --> X"], "親子の線と重なるので、線「P --> X」を消しました")
        .tells("relations-added", 2, "線「X --> Q」「Q --> T」が増えました");
    // 3 段以上の depends は、もとの段の順に分けて書く
    depends_of_three_stages_keeps_the_order: case(
        depends(&["A --> X & B --> P --> T"], "- A\n- B\n- X\n- P\n- T\n"), "X", "P",
    )
        .writes(&[("depends", &["A --> X & B", "B --> P", "P --> T"])])
        .draws(&["A --> X", "A --> B", "B --> P", "P --> T"])
        .removes(&["X --> P"], LOOP_X_P);
    // つないだ線が輪になって描かれないときは、つないだ線として知らせない
    joined_line_that_is_not_drawn_is_told_as_undrawn: case(
        document(
            &[
                ("depends", &["m2 --> u", "v --> m1", "v --> B", "C --> u", "C --> P", "D --> P"]),
                ("chain", &["A --> m1 --> m2 --> D --> u --> v", "B --> y --> C"]),
            ],
            "- A\n- B\n- C\n- D\n- u\n- v\n- P\n- X\n    - m1\n    - m2\n    - y\n",
        ),
        "X", "P",
    )
        .writes(&[
            ("depends", &["m2 --> u", "v --> m1", "v --> B", "C --> u", "C --> P", "D --> P"]),
            ("chain", &["A --> D --> u --> v", "m1 --> m2", "B --> C"]),
        ])
        .draws(&["m2 --> u", "v --> m1", "v --> B", "C --> u", "C --> P", "D --> P", "A --> D", "D --> u", "u --> v"])
        .hides(&["cycle: m1 --> m2", "cycle: B --> C"])
        .rejoins(&["A --> m1", "m2 --> D", "B --> y", "y --> C"], &["A --> D"], "輪になるので、線 4 本を消し、「A --> D」をつなぎました")
        .tells("relations-undrawn", 2, "Markdown に残る線「m1 --> m2」「B --> C」は図に出ません");
}

// ---- 原文の書き方 ----

const FLOW_DESIGN_INTO_RELEASE: &str = "---
markdag:
    relations:
        chain:
            - 企画 --> 実装 --> 公開
        join:
            - 画面 & サーバー --> 結合テスト
---

# アプリの開発

- 企画
- 実装
    - 画面
    - サーバー
    - 結合テスト
- 公開
    - 設計
";

#[test]
fn edit_move_rewrites_only_the_moved_lines_and_the_expression() {
    assert_eq!(moved(FLOW, "設計", "公開"), FLOW_DESIGN_INTO_RELEASE);
}

#[test]
fn edit_move_keeps_crlf_line_endings() {
    let after = moved(&FLOW.replace('\n', "\r\n"), "設計", "公開");
    assert_eq!(after, FLOW_DESIGN_INTO_RELEASE.replace('\n', "\r\n"));
}

#[test]
fn edit_move_keeps_the_byte_order_mark() {
    let after = moved(&format!("\u{feff}{FLOW}"), "設計", "公開");
    assert_eq!(after, format!("\u{feff}{FLOW_DESIGN_INTO_RELEASE}"));
}

#[test]
fn edit_move_keeps_the_comment_after_a_rejoined_chain() {
    let source = chain(&["企画 --> 設計 --> 実装 --> 公開 # 本線"], FLAT);
    let after = moved(&source, "設計", "実装");
    assert_eq!(
        frontmatter_of(&after),
        "markdag:\n    relations:\n        chain:\n            - 企画 --> 実装 --> 公開 # 本線"
    );
}

// ---- 知らせの線 ----

// 始点と終点は、移す前の id と refText。つないだ線の種類は、つないだ chain のもの
#[test]
fn edit_move_note_lines_carry_the_ids_before_the_move() {
    let result = move_node(FLOW, "設計", "公開");
    let line = |source: (u32, &str), target: (u32, &str)| {
        let end = |(id, name): (u32, &str)| json!({ "id": id, "refText": name });
        json!({ "kind": "chain", "source": end(source), "target": end(target) })
    };
    let (plan, design, build) = ((2, "企画"), (3, "設計"), (4, "実装"));
    assert_eq!(
        result["notes"][0]["lines"],
        json!({ "removed": [line(plan, design), line(design, build)], "joined": [line(plan, build)] }),
        "{result}"
    );
}

// ---- 変わらないこと ----

// フロー形式の中のコメントは、今の仕組みでは書き直せない
const UNWRITABLE: &str = "---
markdag:
    relations:
        depends: [
            開発/設計 --> 実装, # 理由
        ]
---

# 計画

- 開発
    - 設計
- 実装
- 公開
";

#[test]
fn edit_move_leaves_unwritable_relations_when_no_line_collides() {
    let result = move_node(UNWRITABLE, "公開", "実装");
    let after = applied(UNWRITABLE, &result);
    assert_eq!(frontmatter_of(&after), frontmatter_of(UNWRITABLE));
    assert_eq!(drawn_lines(&after), ["設計 --> 実装"]);
    assert_eq!(result["notes"], json!([]));
}

// 消す線があって書けなければ、移さずに断る。理由は、同じ文書でノードを消すときに返るものと同じ
#[test]
fn edit_move_refuses_when_a_colliding_line_cannot_be_rewritten() {
    let body = "# 計画\n\n- 企画\n- 設計\n- 実装\n- 公開\n";
    for (relations, path) in [
        (
            "    relations: {\n        depends: [\n            設計 --> 実装, # 理由\n        ]\n    }\n",
            "markdag.relations",
        ),
        (
            "    relations:\n        chain: [\n            企画 --> 設計 --> 実装, # 本線\n        ]\n",
            "markdag.relations.chain",
        ),
        (
            "    relations:\n        depends: [&main 設計 --> 実装, 企画 --> 設計]\n",
            "markdag.relations.depends",
        ),
    ] {
        let source = format!("---\nmarkdag:\n{relations}---\n\n{body}");
        let result = move_node(&source, "設計", "実装");
        let target = target_of(&source, "設計");
        let deleted = edit(&source, json!({ "kind": "deleteNodes", "nodes": [target] }));
        assert_eq!(result["status"], "refused", "{source}\n{result}");
        assert_eq!(result["reason"], deleted["reason"], "{source}");
        assert_eq!(result["reason"]["code"], "flow-style", "{result}");
        assert_eq!(result["reason"]["path"], path, "{result}");

        let kept = move_node(&source, "公開", "企画");
        let after = applied(&source, &kept);
        assert_eq!(frontmatter_of(&after), frontmatter_of(&source));
        assert_eq!(kept["notes"], json!([]), "{source}");
    }
}

// 消す線がなくても、移した先で指せなくなる参照を書き直せなければ断る
#[test]
fn edit_move_still_refuses_when_a_reference_cannot_be_rewritten() {
    let result = move_node(UNWRITABLE, "設計", "公開");
    assert_eq!(result["status"], "refused", "{result}");
    assert_eq!(result["reason"]["code"], "flow-style", "{result}");
}

// リストが 2 つ並ぶ所の最後の項目をルートへ移しても、もう子なので、書き換えたことにしない
#[test]
fn edit_move_into_the_current_root_changes_nothing() {
    for source in [
        "1. a\n2. b\n- c\n- d\n- e\n",
        "1. a\n2. b\n\n- c\n- d\n- e\n",
        "# R\n\n1. a\n2. b\n\n- c\n- d\n- e\n",
    ] {
        let result = move_node(source, "e", "#1");
        assert_eq!(result["status"], "unchanged", "{source:?}: {result}");
        assert_eq!(result["reason"]["code"], "already-child", "{result}");
    }
}

fn folded_inside_a_name() -> String {
    folded(&["X --> A", "B --> P"], "") + "- A B\n"
}

// 折り返した式の書き直しは付け替えだけのものではないので、同じ文書の削除、線の追加、名前の変更でも、残るはずの線が残る
#[test]
fn edit_folded_expression_keeps_its_lines_in_every_operation() {
    let source = folded(&["X & Y", "--> P"], "");
    let deeper = folded(&["X & Y", "  --> P"], "");
    let literal = deeper.replace("depends: >", "depends: |");
    let commented = source.replace("depends: >", "depends: >- # メモ");
    let crlf = source.replace('\n', "\r\n");
    let literal_crlf = literal.replace('\n', "\r\n");
    let inside_a_name = folded_inside_a_name();
    let node = |name: &str| target_of(&source, name);
    let delete = json!({ "kind": "deleteNodes", "nodes": [node("X")] });
    let add = json!({ "kind": "addRelation", "from": node("P"), "to": node("Z") });
    let rename = json!({ "kind": "renameNode", "node": node("X"), "label": "XX" });
    let cases: [(&str, &Value, &[&str]); 14] = [
        (&source, &delete, &["Y --> P"]),
        (&source, &add, &["X & Y --> P", "P --> Z"]),
        (&source, &rename, &["XX & Y --> P"]),
        (&deeper, &delete, &["Y --> P"]),
        (&deeper, &add, &["X & Y --> P", "P --> Z"]),
        (&deeper, &rename, &["XX & Y --> P"]),
        (&literal, &delete, &["Y --> P"]),
        (&literal, &add, &["X & Y --> P", "P --> Z"]),
        (&literal, &rename, &["XX & Y --> P"]),
        (&commented, &add, &["X & Y --> P", "P --> Z"]),
        (&inside_a_name, &add, &["X --> A B --> P", "P --> Z"]),
        (&inside_a_name, &rename, &["XX --> A B --> P"]),
        (&crlf, &rename, &["XX & Y --> P"]),
        (&literal_crlf, &delete, &["Y --> P"]),
    ];
    for (source, op, items) in cases {
        let after = applied(source, &edit(source, op.clone()));
        let written = written_relations(&after);
        assert_eq!(written["depends"], items, "{op} {after}");
        let (_, model) = model_of(&after);
        assert_eq!(
            model.diagnostics.len(),
            0,
            "{op} {after}: {:?}",
            model.diagnostics
        );
        assert_eq!(
            after.contains("depends: # メモ"),
            source.contains("# メモ"),
            "{after}"
        );
    }
}

// 改行を空白に替えてつなぐと別の式に読まれる値は、書き直さずに断る。1 つ目は、行の頭の引用符が名前の一部でなくなり、名前の似た別の
// ノードを指す。2 つ目は、行の終わりの、名前の --> が矢印に読まれる
#[test]
fn edit_move_refuses_an_expression_that_reads_differently_when_joined() {
    let quoted = "---\nmarkdag:\n    relations:\n        depends: |\n            X & Q/\n            \"Y\" --> P\n---\n\n- X\n- Q\n    - \"Y\"\n    - Y\n- P\n";
    let arrow = "---\nmarkdag:\n    relations:\n        depends: |\n            Q/\n              -->\n              --> P\n        join: X & Z --> P\n---\n\n- X\n- Z\n- Q\n    - -->\n- P\n";
    let cases: [(&str, &[&str]); 2] = [
        (quoted, &["X --> P", "\"Y\" --> P"]),
        (arrow, &["--> --> P", "X --> P", "Z --> P"]),
    ];
    for (source, drawn) in cases {
        for source in [source.to_string(), source.replace('\n', "\r\n")] {
            assert_eq!(drawn_lines(&source), drawn, "{source}");
            let result = move_node(&source, "X", "P");
            assert_eq!(result["status"], "refused", "{source}: {result}");
            assert_eq!(result["reason"]["code"], "block-scalar", "{result}");
        }
    }
}

// 同じ名前のノードから出る線は、名前では見分けられないので、本数で見る
#[test]
fn edit_move_keeps_every_line_of_nodes_with_the_same_name() {
    let source = depends(
        &["Q/same --> T", "Z/same --> T"],
        "- Q\n    - same\n- Z\n    - same\n- P\n- T\n",
    );
    let after = moved(&source, "#3", "P");
    assert_eq!(
        written_relations(&after)["depends"],
        ["P/same --> T", "Z/same --> T"]
    );
    assert_eq!(drawn_lines(&after), ["same --> T", "same --> T"], "{after}");
}

// | の値の書き直しで、ほかのキーの式が読めていても、その値の行を 1 つの式につながない
#[test]
fn edit_value_of_one_kind_is_not_joined_because_another_kind_is_readable() {
    let document = |depends: &str| {
        format!(
            "---\nmarkdag:\n    relations:\n        depends:{depends}\n        chain:\n            - a --> c\n---\n\n# R\n- a\n- b\n- c\n- d\n"
        )
    };
    let source = document(" |\n            a --> b\n            b --> c");
    let ends = (target_of(&source, "c"), target_of(&source, "d"));
    let result = edit(
        &source,
        json!({ "kind": "addRelation", "from": ends.0, "to": ends.1 }),
    );
    let expected =
        document("\n            - a --> b\n            - b --> c\n            - c --> d");
    assert_eq!(applied(&source, &result), expected);
}
