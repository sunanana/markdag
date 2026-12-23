// GUI で向きを変える操作 (setGroupDirection と setDirection) の frontmatter の書き換えのテスト。段 8 の確かめること (design.md 15.8)。
// setGroupDirection は markdag.groups.<名前>.direction を、setDirection は markdag.direction を、足す・置き換える・消す (null)。
// 同じ値なら原文を変えず unchanged。unchanged かどうかは model の値でなく原文の行で決める (書き間違えた行は null で消え、LR / TB で置き換わる)。
// 字下げ、コメント、ほかのキーの並びは壊さない。frontmatter や markdag のキーがなければ作る (今のグループの操作と同じ)。
// 公開の markdag_core::edit::edit_source と、解析とモデルの公開の関数だけを使う。入力の操作は境界と同じ JSON を serde で読んで作る。
// 期待の文書は、比べる前にモデルを作り直して「向きがそのとおりに読まれ、壊れた診断がない」ことを確かめる
// (期待の書き誤りを、実装の前の赤の確認で見分けるため)。関数名は `cargo test -p markdag-core edit_direction_` で選ばれるよう edit_direction_ で始める。
use markdag_core::edit::edit_source;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{Diagnostic, EditOp, GraphModel};
use serde_json::{Value, json};

// ---- 入出力の補助 ----

fn op(value: Value) -> EditOp {
    serde_json::from_value(value.clone())
        .unwrap_or_else(|error| panic!("EditOp の JSON: {value}: {error}"))
}

// 数を f64 にそろえる (整数で書くか浮動小数で書くかを契約に含めない)
fn normalized(value: Value) -> Value {
    match value {
        Value::Number(number) => json!(number.as_f64().expect("有限の数")),
        Value::Array(items) => Value::Array(items.into_iter().map(normalized).collect()),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(key, value)| (key, normalized(value)))
                .collect(),
        ),
        other => other,
    }
}

fn edited_by(source: &str, value: Value) -> Value {
    normalized(
        serde_json::to_value(edit_source(source, &op(value)))
            .expect("EditSourceResult は JSON にできる"),
    )
}

fn set_group_direction(source: &str, group: &str, direction: Option<&str>) -> Value {
    edited_by(
        source,
        json!({ "kind": "setGroupDirection", "group": group, "direction": direction }),
    )
}

fn set_direction(source: &str, direction: Option<&str>) -> Value {
    edited_by(
        source,
        json!({ "kind": "setDirection", "direction": direction }),
    )
}

// TS の包み (editSource) の写し: splices を後ろから原文の行 (split('\n')) に当てて join('\n') する
fn applied(source: &str, result: &Value) -> String {
    assert_eq!(
        result["status"], "edited",
        "書き換えるはず: {source:?}: {result}"
    );
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    let splices = result["splices"].as_array().expect("splices は配列");
    for splice in splices.iter().rev() {
        let start = splice["start"].as_f64().expect("start は数") as usize;
        let delete_count = splice["deleteCount"].as_f64().expect("deleteCount は数") as usize;
        let inserted: Vec<String> = splice["lines"]
            .as_array()
            .expect("lines は配列")
            .iter()
            .map(|line| line.as_str().expect("行は文字列").to_string())
            .collect();
        lines.splice(start..start + delete_count, inserted);
    }
    lines.join("\n")
}

fn note_codes(result: &Value) -> Vec<String> {
    let notes = result["notes"].as_array().expect("notes は配列");
    for note in notes {
        assert!(
            note["message"]
                .as_str()
                .is_some_and(|message| !message.trim().is_empty()),
            "note の message は空でない文: {result}"
        );
    }
    let mut codes: Vec<String> = notes
        .iter()
        .map(|note| note["code"].as_str().expect("code は文字列").to_string())
        .collect();
    codes.sort();
    codes
}

// notes の code がちょうどこれだけ (並びは問わない)
fn assert_notes(result: &Value, expected: &[&str]) {
    let mut expected: Vec<String> = expected.iter().map(|code| code.to_string()).collect();
    expected.sort();
    assert_eq!(note_codes(result), expected, "{result}");
}

fn assert_notes_include(result: &Value, expected: &[&str]) {
    let codes = note_codes(result);
    for code in expected {
        assert!(
            codes.iter().any(|item| item == code),
            "{code} がある: {result}"
        );
    }
}

fn assert_reason(result: &Value, status: &str, code: &str) {
    assert_eq!(result["status"], status, "{result}");
    assert_eq!(result["reason"]["code"], code, "{result}");
    assert!(
        result["reason"]["message"]
            .as_str()
            .is_some_and(|message| !message.trim().is_empty()),
        "message は空でない文: {result}"
    );
}

// 同じ値: 原文を変えない (splices を返さない)
fn assert_unchanged(result: &Value) {
    assert_reason(result, "unchanged", "nothing-to-change");
    assert_eq!(result.get("splices"), None, "{result}");
}

fn assert_refused(result: &Value, code: &str) {
    assert_reason(result, "refused", code);
}

fn model_of(source: &str) -> GraphModel {
    let parsed = parse_document(source);
    build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    )
}

fn direction_text(direction: Option<markdag_core::types::Direction>) -> Option<String> {
    direction.map(|value| {
        serde_json::to_value(value)
            .expect("Direction は JSON にできる")
            .as_str()
            .expect("Direction は文字列")
            .to_string()
    })
}

fn group_direction_of(model: &GraphModel, group: &str) -> Option<String> {
    let found = model
        .groups
        .iter()
        .find(|item| item.id == group)
        .unwrap_or_else(|| panic!("グループ {group} がある: {:?}", model.groups));
    direction_text(found.direction)
}

fn group_boundary_of(model: &GraphModel, group: &str) -> bool {
    model
        .groups
        .iter()
        .find(|item| item.id == group)
        .unwrap_or_else(|| panic!("グループ {group} がある: {:?}", model.groups))
        .boundary
}

// YAML とスキーマの誤り、グループの誤り、使われない向き、線と参照の誤り
fn is_broken_diagnostic(code: &str) -> bool {
    code.starts_with("yaml-")
        || code.starts_with("option-")
        || code.starts_with("ref-")
        || code.starts_with("relation-")
        || matches!(code, "group-invalid" | "direction-unused" | "cycle")
}

fn broken_codes(model: &GraphModel) -> Vec<String> {
    model
        .diagnostics
        .iter()
        .filter(|diagnostic| is_broken_diagnostic(&diagnostic.code))
        .map(|diagnostic| format!("{}: {}", diagnostic.code, diagnostic.message))
        .collect()
}

// direction の値の誤りの診断 (図全体は option-invalid、グループは group-invalid。手がかりが向きの書き方)
fn is_direction_value_diagnostic(diagnostic: &Diagnostic) -> bool {
    matches!(diagnostic.code.as_str(), "option-invalid" | "group-invalid")
        && (diagnostic.message.contains("direction")
            || diagnostic
                .hint
                .as_deref()
                .is_some_and(|hint| hint.contains("TB (上から下)")))
}

fn direction_value_diagnostics(source: &str) -> Vec<String> {
    model_of(source)
        .diagnostics
        .iter()
        .filter(|diagnostic| is_direction_value_diagnostic(diagnostic))
        .map(|diagnostic| format!("{}: {}", diagnostic.code, diagnostic.message))
        .collect()
}

// 原文を解析し直したモデルで、図全体の向きがこのとおりで、壊れた診断がない
fn assert_direction(source: &str, expected: Option<&str>) {
    let model = model_of(source);
    assert_eq!(
        direction_text(model.direction),
        expected.map(str::to_string),
        "{source:?}"
    );
    let broken = broken_codes(&model);
    assert!(broken.is_empty(), "{source:?}: {broken:?}");
}

// 原文を解析し直したモデルで、グループの向きと枠の有無がこのとおりで、壊れた診断がない
fn assert_group_direction(source: &str, group: &str, expected: Option<&str>, boundary: bool) {
    let model = model_of(source);
    assert_eq!(
        group_direction_of(&model, group),
        expected.map(str::to_string),
        "{source:?}"
    );
    assert_eq!(group_boundary_of(&model, group), boundary, "{source:?}");
    let broken = broken_codes(&model);
    assert!(broken.is_empty(), "{source:?}: {broken:?}");
}

fn group_selected(id: &str) -> Value {
    json!({ "kind": "group", "id": id })
}

// グループの向きを書き換えた結果: 原文の全体、select がそのグループ、rename が null (setGroupBoundary と同じ)
fn assert_group_edited(source: &str, result: &Value, expected: &str, group: &str) {
    assert_eq!(applied(source, result), expected, "{source:?}: {result}");
    assert_eq!(result["select"], group_selected(group), "{result}");
    assert_eq!(result["rename"], Value::Null, "{result}");
}

// 図全体の向きを書き換えた結果: 原文の全体と rename が null (select は実装役が決める。テスト役の既定では見ない)
fn assert_diagram_edited(source: &str, result: &Value, expected: &str) {
    assert_eq!(applied(source, result), expected, "{source:?}: {result}");
    assert_eq!(result["rename"], Value::Null, "{result}");
}

// ---- 文書 ----

// 1 R / 2 設計 (%design) / 3 画面 / 4 API / 5 実装 / 6 フロント。design は親 (設計) を含むので向きが使われる
const BODY: &str = "# R\n## 設計 %design\n- 画面\n- API\n## 実装\n- フロント\n";
const MD: &str = "---\nmarkdag:\n---\n";

fn design_def(lines: &[&str]) -> String {
    let mut text = String::from("---\nmarkdag:\n    groups:\n        design:\n");
    for line in lines {
        text.push_str("            ");
        text.push_str(line);
        text.push('\n');
    }
    text.push_str("---\n");
    text.push_str(BODY);
    text
}

// ---- setGroupDirection: 足す、置き換える、同じ値 ----

#[test]
fn edit_direction_set_group_direction_adds_a_line_at_the_end_of_the_definition() {
    // direction のないグループに、定義の末尾 (boundary のあと) に direction の行を足す。select はグループ、rename は null、notes は空
    let source = design_def(&["label: 設計", "boundary: true"]);
    assert_group_direction(&source, "design", None, true);
    for value in ["TB", "LR"] {
        let expected = design_def(&[
            "label: 設計",
            "boundary: true",
            &format!("direction: {value}"),
        ]);
        assert_group_direction(&expected, "design", Some(value), true);
        let result = set_group_direction(&source, "design", Some(value));
        assert_group_edited(&source, &result, &expected, "design");
        assert_notes(&result, &[]);
    }
}

#[test]
fn edit_direction_set_group_direction_replaces_the_value_in_place() {
    // direction の行があれば値の範囲だけを置き換える。行の場所 (label と boundary の間) と行末のコメントは残る
    let source = design_def(&["label: 設計", "direction: LR # 横", "boundary: true"]);
    let expected = design_def(&["label: 設計", "direction: TB # 横", "boundary: true"]);
    assert_group_direction(&source, "design", Some("LR"), true);
    assert_group_direction(&expected, "design", Some("TB"), true);
    let result = set_group_direction(&source, "design", Some("TB"));
    assert_group_edited(&source, &result, &expected, "design");
    assert_notes(&result, &[]);
    assert_group_edited(
        &expected,
        &set_group_direction(&expected, "design", Some("LR")),
        &source,
        "design",
    );
}

#[test]
fn edit_direction_set_group_direction_same_value_is_unchanged() {
    // 原文の direction の行の値が字のとおり同じなら unchanged (nothing-to-change)
    for value in ["TB", "LR"] {
        let source = design_def(&[
            "label: 設計",
            "boundary: true",
            &format!("direction: {value}"),
        ]);
        assert_unchanged(&set_group_direction(&source, "design", Some(value)));
    }
    // 行末のコメントがあっても値が同じなら unchanged
    let source = design_def(&["label: 設計", "direction: TB # 縦", "boundary: true"]);
    assert_unchanged(&set_group_direction(&source, "design", Some("TB")));
}

// ---- setGroupDirection: 外す (null) ----

#[test]
fn edit_direction_set_group_direction_null_removes_the_line_and_keeps_boundary() {
    // null は direction の行を消す。boundary と label の行は残る
    let source = design_def(&["label: 設計", "boundary: true", "direction: TB"]);
    let expected = design_def(&["label: 設計", "boundary: true"]);
    assert_group_direction(&expected, "design", None, true);
    let result = set_group_direction(&source, "design", None);
    assert_group_edited(&source, &result, &expected, "design");
    assert_notes(&result, &[]);

    // 定義の途中の行でも、その行 (行末のコメントを含む) だけを消す
    let source = design_def(&["label: 設計", "direction: LR # 横", "boundary: true"]);
    assert_group_edited(
        &source,
        &set_group_direction(&source, "design", None),
        &expected,
        "design",
    );
}

#[test]
fn edit_direction_set_group_direction_null_without_a_line_is_unchanged() {
    // 原文に direction の行がなければ null は unchanged
    let source = design_def(&["label: 設計", "boundary: true"]);
    assert_unchanged(&set_group_direction(&source, "design", None));
    // 定義のないグループ (本文の %印だけ) も、書く行がないので unchanged
    let source = format!("{MD}{BODY}");
    assert_unchanged(&set_group_direction(&source, "design", None));
    let source = BODY.to_string();
    assert_unchanged(&set_group_direction(&source, "design", None));
}

#[test]
fn edit_direction_set_group_direction_null_on_a_direction_only_definition() {
    // direction だけの定義から外す: 空の定義を消すか残すかは実装役が決める (design.md 10.2)。
    // どちらでも書き換えたあとのモデルで design は残り (本文の印)、向きはなく、壊れた診断がない
    let source = design_def(&["direction: TB"]);
    assert_group_direction(&source, "design", Some("TB"), false);
    let result = set_group_direction(&source, "design", None);
    let after = applied(&source, &result);
    assert_group_direction(&after, "design", None, false);
    assert!(after.ends_with(BODY), "本文は変えない: {after:?}");
    assert_eq!(result["select"], group_selected("design"), "{result}");
}

#[test]
fn edit_direction_set_group_direction_null_keeps_an_unmarked_group_as_an_empty_definition() {
    // 本文に %qa の印がない qa から外す: 定義ごと消すとグループがなくなるので `qa: {}` を残し、qa を選んだまま
    // (design.md 10.2。空の定義の扱いは records/stage8.md の決め 4)
    let source = "---\ntitle: 本文に印がないグループの向きを消す\nmarkdag:\n    groups:\n        design:\n            label: 設計チーム\n            boundary: true\n        qa:\n            direction: TB\n---\n\n# 新機能\n\n## 設計 %design\n### 画面\n\n## 公開\n";
    let expected = source.replace(
        "        qa:\n            direction: TB\n",
        "        qa: {}\n",
    );
    assert_group_direction(source, "qa", Some("TB"), false);
    assert_group_direction(&expected, "qa", None, false);
    let result = set_group_direction(source, "qa", None);
    assert_group_edited(source, &result, &expected, "qa");
    assert_notes(&result, &[]);
    // 残った `{}` にもう 1 度向きを書ける
    let again = set_group_direction(&expected, "qa", Some("LR"));
    assert_group_direction(&applied(&expected, &again), "qa", Some("LR"), false);
}

// ---- setGroupDirection: 枠のないグループ、定義のないグループ、ないグループ ----

#[test]
fn edit_direction_set_group_direction_writes_groups_without_boundary() {
    // 枠のないグループ (boundary を書いていない、false) にも書ける (U3 の決定 b、design.md 10.4 の書き直し)
    let source = design_def(&["label: 設計"]);
    let expected = design_def(&["label: 設計", "direction: TB"]);
    assert_group_direction(&expected, "design", Some("TB"), false);
    assert_group_edited(
        &source,
        &set_group_direction(&source, "design", Some("TB")),
        &expected,
        "design",
    );
    let source = design_def(&["label: 設計", "boundary: false"]);
    let expected = design_def(&["label: 設計", "boundary: false", "direction: LR"]);
    assert_group_direction(&expected, "design", Some("LR"), false);
    assert_group_edited(
        &source,
        &set_group_direction(&source, "design", Some("LR")),
        &expected,
        "design",
    );
}

#[test]
fn edit_direction_set_group_direction_creates_a_definition_for_an_undefined_group() {
    // 定義のないグループ (%design だけ) には direction だけの定義を作る (label と boundary は書かない。design.md 10.4)
    let source = format!("{MD}{BODY}");
    let expected = design_def(&["direction: TB"]);
    assert_group_direction(&expected, "design", Some("TB"), false);
    let result = set_group_direction(&source, "design", Some("TB"));
    assert_group_edited(&source, &result, &expected, "design");
    assert_notes(&result, &[]);

    // frontmatter のない文書: frontmatter と markdag と groups を作る。もとの 1 行目が空でなければ閉じの --- のあとに空行を 1 つ
    let source = BODY.to_string();
    let expected = format!(
        "---\nmarkdag:\n    groups:\n        design:\n            direction: TB\n---\n\n{BODY}"
    );
    assert_group_direction(&expected, "design", Some("TB"), false);
    let result = set_group_direction(&source, "design", Some("TB"));
    assert_group_edited(&source, &result, &expected, "design");
    assert_notes_include(&result, &["frontmatter-added"]);

    // ほかのグループの定義があれば、その後ろに足す
    let source = "---\nmarkdag:\n    groups:\n        impl:\n            label: 実装\n---\n# R\n## 設計 %design\n- 画面\n## 実装 %impl\n- フロント\n".to_string();
    let expected = "---\nmarkdag:\n    groups:\n        impl:\n            label: 実装\n        design:\n            direction: LR\n---\n# R\n## 設計 %design\n- 画面\n## 実装 %impl\n- フロント\n";
    assert_group_direction(expected, "design", Some("LR"), false);
    assert_group_edited(
        &source,
        &set_group_direction(&source, "design", Some("LR")),
        expected,
        "design",
    );
}

#[test]
fn edit_direction_set_group_direction_refuses_unknown_groups() {
    // 定義にも本文の印にもないグループ名は group-unknown (setGroupBoundary と同じ)。null も同じ
    for source in [
        design_def(&["label: 設計", "boundary: true"]),
        format!("{MD}{BODY}"),
        BODY.to_string(),
    ] {
        assert_refused(
            &set_group_direction(&source, "nothing", Some("TB")),
            "group-unknown",
        );
        assert_refused(
            &set_group_direction(&source, "nothing", None),
            "group-unknown",
        );
    }
}

// ---- setGroupDirection: フロー形式、コメント、字下げ、ほかのキーの並び ----

#[test]
fn edit_direction_set_group_direction_rewrites_flow_style_definitions() {
    // 定義がフロー形式なら字下げの形に書き直してから足す (D-050。setGroupBoundary と同じ)
    let source =
        format!("---\nmarkdag:\n    groups:\n        design: {{ boundary: true }}\n---\n{BODY}");
    let expected = design_def(&["boundary: true", "direction: TB"]);
    assert_group_direction(&expected, "design", Some("TB"), true);
    assert_group_edited(
        &source,
        &set_group_direction(&source, "design", Some("TB")),
        &expected,
        "design",
    );
    // groups ごとフロー形式でも、書き換えたあとのモデルの向きが期待どおり
    let source =
        format!("---\nmarkdag:\n    groups: {{ design: {{ boundary: true }} }}\n---\n{BODY}");
    let after = applied(&source, &set_group_direction(&source, "design", Some("TB")));
    assert_group_direction(&after, "design", Some("TB"), true);

    // フロー形式の direction の置き換えと外し: 書き換えたあとのモデルで確かめる (字の形は実装役に任せる)
    let source = format!(
        "---\nmarkdag:\n    groups:\n        design: {{ boundary: true, direction: LR }}\n---\n{BODY}"
    );
    assert_group_direction(&source, "design", Some("LR"), true);
    let after = applied(&source, &set_group_direction(&source, "design", Some("TB")));
    assert_group_direction(&after, "design", Some("TB"), true);
    let after = applied(&source, &set_group_direction(&source, "design", None));
    assert_group_direction(&after, "design", None, true);
    assert_unchanged(&set_group_direction(&source, "design", Some("LR")));
}

#[test]
fn edit_direction_set_group_direction_keeps_comments_indent_and_other_keys() {
    // 字下げ 2 の frontmatter。コメントの行、ほかのグループ、markdag のほかのキーの並びは変えない
    let head = "---\n# 先頭のコメント\ntitle: T\nmarkdag:\n  edgeHighlight: true\n  groups:\n    # design の前のコメント\n    design:\n      label: 設計 # 名前\n      boundary: true\n";
    let tail = "    # impl の前のコメント\n    impl:\n      label: 実装\n  groupHighlight: true\n---\n# R\n## 設計 %design\n- 画面\n## 実装 %impl\n- フロント\n";
    let source = format!("{head}{tail}");
    let expected = format!("{head}      direction: TB\n{tail}");
    assert_group_direction(&expected, "design", Some("TB"), true);
    let result = set_group_direction(&source, "design", Some("TB"));
    assert_group_edited(&source, &result, &expected, "design");
    assert_notes(&result, &[]);
    // 外すと元の原文に戻る
    assert_group_edited(
        &expected,
        &set_group_direction(&expected, "design", None),
        &source,
        "design",
    );

    // 定義の最後の値のあとのコメントの行は、足した行のあとに残る
    let source = "---\nmarkdag:\n    groups:\n        design:\n            boundary: true\n            # 定義の終わりのコメント\n---\n# R\n## 設計 %design\n- 画面\n";
    let expected = "---\nmarkdag:\n    groups:\n        design:\n            boundary: true\n            direction: TB\n            # 定義の終わりのコメント\n---\n# R\n## 設計 %design\n- 画面\n";
    assert_group_direction(expected, "design", Some("TB"), true);
    assert_group_edited(
        source,
        &set_group_direction(source, "design", Some("TB")),
        expected,
        "design",
    );
}

#[test]
fn edit_direction_set_group_direction_keeps_crlf() {
    // CRLF の文書では足す行に \r を付ける
    let source = "---\r\nmarkdag:\r\n    groups:\r\n        design:\r\n            boundary: true\r\n---\r\n# R\r\n## 設計 %design\r\n- 画面\r\n";
    let expected = "---\r\nmarkdag:\r\n    groups:\r\n        design:\r\n            boundary: true\r\n            direction: TB\r\n---\r\n# R\r\n## 設計 %design\r\n- 画面\r\n";
    assert_group_direction(expected, "design", Some("TB"), true);
    assert_group_edited(
        source,
        &set_group_direction(source, "design", Some("TB")),
        expected,
        "design",
    );
    assert_group_edited(
        expected,
        &set_group_direction(expected, "design", None),
        source,
        "design",
    );
}

// ---- setGroupDirection: 書き間違えた行 (B-13) ----

#[test]
fn edit_direction_set_group_direction_rewrites_misspelled_values() {
    // model では向きのない書き間違い (lr、BT) も、原文の行で判定するので unchanged にならない。
    // null で行が消え、LR / TB で置き換わる。どちらも書き換えたあとに direction の値の誤りの診断がない
    for wrong in ["lr", "BT", "tb"] {
        let source = design_def(&[
            "label: 設計",
            "boundary: true",
            &format!("direction: {wrong}"),
        ]);
        assert!(
            !direction_value_diagnostics(&source).is_empty(),
            "入力の {wrong} は値の誤りの診断が出る: {source:?}"
        );
        assert_eq!(group_direction_of(&model_of(&source), "design"), None);

        let expected = design_def(&["label: 設計", "boundary: true"]);
        let result = set_group_direction(&source, "design", None);
        assert_group_edited(&source, &result, &expected, "design");
        assert!(direction_value_diagnostics(&expected).is_empty());

        for value in ["TB", "LR"] {
            let expected = design_def(&[
                "label: 設計",
                "boundary: true",
                &format!("direction: {value}"),
            ]);
            assert_group_direction(&expected, "design", Some(value), true);
            assert_group_edited(
                &source,
                &set_group_direction(&source, "design", Some(value)),
                &expected,
                "design",
            );
            assert!(direction_value_diagnostics(&expected).is_empty());
        }
    }
}

// ---- setDirection: 作る、足す、置き換える ----

#[test]
fn edit_direction_set_direction_creates_frontmatter_when_there_is_none() {
    // frontmatter のない文書: frontmatter と markdag と direction を文書の先頭に作り、閉じの --- のあとに空行を 1 つ (addRelation と同じ)
    let source = BODY.to_string();
    let expected = format!("---\nmarkdag:\n    direction: TB\n---\n\n{BODY}");
    assert_direction(&expected, Some("TB"));
    let result = set_direction(&source, Some("TB"));
    assert_diagram_edited(&source, &result, &expected);
    assert_notes_include(&result, &["frontmatter-added"]);

    // もとの 1 行目が空なら空行を足さない
    let source = format!("\n{BODY}");
    assert_diagram_edited(&source, &set_direction(&source, Some("TB")), &expected);

    // CRLF の文書では足す行に \r を付ける
    let source = "# R\r\n- a\r\n";
    let expected = "---\r\nmarkdag:\r\n    direction: LR\r\n---\r\n\r\n# R\r\n- a\r\n";
    assert_direction(expected, Some("LR"));
    assert_diagram_edited(source, &set_direction(source, Some("LR")), expected);
}

#[test]
fn edit_direction_set_direction_adds_markdag_to_a_frontmatter_without_it() {
    // markdag のキーのない frontmatter: 最上位の写像の末尾に markdag: と direction を足す (note markdag-added)。title は残る
    let source = format!("---\ntitle: T\n---\n{BODY}");
    let expected = format!("---\ntitle: T\nmarkdag:\n    direction: TB\n---\n{BODY}");
    assert_direction(&expected, Some("TB"));
    let result = set_direction(&source, Some("TB"));
    assert_diagram_edited(&source, &result, &expected);
    assert_notes(&result, &["markdag-added"]);

    // `markdag:` だけなら、キーの行のあとに入れる (notes は空)
    let source = format!("{MD}{BODY}");
    let expected = format!("---\nmarkdag:\n    direction: TB\n---\n{BODY}");
    let result = set_direction(&source, Some("TB"));
    assert_diagram_edited(&source, &result, &expected);
    assert_notes(&result, &[]);
}

#[test]
fn edit_direction_set_direction_appends_to_the_end_of_markdag() {
    // markdag にほかのキーがあれば、markdag のキーの並びの末尾 (最後の値の行のすぐあと) に足す。
    // groups の中の定義や、markdag の外のキー (title) の並びは変えない
    let head = "---\ntitle: T\nmarkdag:\n    edgeHighlight: true\n    groups:\n        design:\n            label: 設計\n            boundary: true\n";
    let tail = "foot: 1\n---\n";
    let source = format!("{head}{tail}{BODY}");
    let expected = format!("{head}    direction: TB\n{tail}{BODY}");
    assert_direction(&expected, Some("TB"));
    let result = set_direction(&source, Some("TB"));
    assert_diagram_edited(&source, &result, &expected);
    assert_notes(&result, &[]);
    // グループの向きは書かない
    assert_eq!(group_direction_of(&model_of(&expected), "design"), None);

    // 字下げ 2 の frontmatter。markdag の終わりのコメントの行は、足した行のあとに残る
    let source = format!(
        "---\nmarkdag:\n  edgeHighlight: true # 強調\n  # markdag の終わりのコメント\n---\n{BODY}"
    );
    let expected = format!(
        "---\nmarkdag:\n  edgeHighlight: true # 強調\n  direction: LR\n  # markdag の終わりのコメント\n---\n{BODY}"
    );
    assert_direction(&expected, Some("LR"));
    assert_diagram_edited(&source, &set_direction(&source, Some("LR")), &expected);
}

#[test]
fn edit_direction_set_direction_replaces_the_value_in_place() {
    // direction の行があれば値の範囲だけを置き換える。行の場所と行末のコメント、グループの direction は変えない
    let source = format!(
        "---\nmarkdag:\n    direction: LR # 全体\n    groups:\n        design:\n            boundary: true\n            direction: LR\n---\n{BODY}"
    );
    let expected = format!(
        "---\nmarkdag:\n    direction: TB # 全体\n    groups:\n        design:\n            boundary: true\n            direction: LR\n---\n{BODY}"
    );
    assert_direction(&expected, Some("TB"));
    assert_eq!(
        group_direction_of(&model_of(&expected), "design").as_deref(),
        Some("LR")
    );
    let result = set_direction(&source, Some("TB"));
    assert_diagram_edited(&source, &result, &expected);
    assert_notes(&result, &[]);
    assert_diagram_edited(&expected, &set_direction(&expected, Some("LR")), &source);
}

#[test]
fn edit_direction_set_direction_same_value_is_unchanged() {
    // 原文の markdag.direction の行の値が字のとおり同じなら unchanged
    for value in ["TB", "LR"] {
        let source = format!("---\nmarkdag:\n    direction: {value}\n---\n{BODY}");
        assert_unchanged(&set_direction(&source, Some(value)));
    }
    // 原文に direction の行がなければ null は unchanged (frontmatter も markdag も作らない)
    for source in [
        BODY.to_string(),
        format!("---\ntitle: T\n---\n{BODY}"),
        format!("{MD}{BODY}"),
        design_def(&["boundary: true", "direction: TB"]),
    ] {
        assert_unchanged(&set_direction(&source, None));
    }
}

// ---- setDirection: 外す (null) ----

#[test]
fn edit_direction_set_direction_null_removes_the_line() {
    // null は markdag.direction の行を消す。markdag のほかのキーは残る
    let source = format!(
        "---\nmarkdag:\n    edgeHighlight: true\n    direction: TB # 全体\n    groupHighlight: true\n---\n{BODY}"
    );
    let expected =
        format!("---\nmarkdag:\n    edgeHighlight: true\n    groupHighlight: true\n---\n{BODY}");
    assert_direction(&expected, None);
    let result = set_direction(&source, None);
    assert_diagram_edited(&source, &result, &expected);
    assert_notes(&result, &[]);
}

#[test]
fn edit_direction_set_direction_null_removes_a_markdag_that_becomes_empty() {
    // direction だけの markdag から外すと markdag のキーも消す。frontmatter そのものと title は残る
    let source = format!("---\ntitle: T\nmarkdag:\n    direction: TB\n---\n{BODY}");
    let expected = format!("---\ntitle: T\n---\n{BODY}");
    assert_direction(&expected, None);
    assert_diagram_edited(&source, &set_direction(&source, None), &expected);

    // markdag のあとにキーが続いても、それは残る
    let source = format!("---\nmarkdag:\n    direction: LR\ntitle: T\n---\n{BODY}");
    let expected = format!("---\ntitle: T\n---\n{BODY}");
    assert_diagram_edited(&source, &set_direction(&source, None), &expected);

    // frontmatter が markdag だけでも frontmatter は消さない
    let source = format!("---\nmarkdag:\n    direction: TB\n---\n{BODY}");
    let expected = format!("---\n---\n{BODY}");
    assert_direction(&expected, None);
    assert_diagram_edited(&source, &set_direction(&source, None), &expected);
}

// ---- setDirection: フロー形式、書き間違えた行 (B-13) ----

#[test]
fn edit_direction_set_direction_rewrites_flow_style_markdag() {
    // markdag の値がフロー形式なら字下げの形に書き直してから足す (D-050。addRelation と同じ)
    let source = format!("---\nmarkdag: {{}}\n---\n{BODY}");
    let expected = format!("---\nmarkdag:\n    direction: TB\n---\n{BODY}");
    assert_diagram_edited(&source, &set_direction(&source, Some("TB")), &expected);
    // フロー形式の direction の置き換えと外し: 書き換えたあとのモデルで確かめる (字の形は実装役に任せる)
    let source = format!("---\nmarkdag: {{ direction: LR, edgeHighlight: true }}\n---\n{BODY}");
    assert_direction(&source, Some("LR"));
    let after = applied(&source, &set_direction(&source, Some("TB")));
    assert_direction(&after, Some("TB"));
    let after = applied(&source, &set_direction(&source, None));
    assert_direction(&after, None);
    assert_unchanged(&set_direction(&source, Some("LR")));
}

#[test]
fn edit_direction_set_direction_rewrites_misspelled_values() {
    // `direction: tb` などの書き間違い (model では向きがない): null で行が消え (unchanged でない)、LR / TB で置き換わる。
    // 書き換えたあとに direction の値の誤りの診断 (option-invalid) がない
    for wrong in ["tb", "BT", "lr"] {
        let source =
            format!("---\nmarkdag:\n    direction: {wrong}\n    edgeHighlight: true\n---\n{BODY}");
        assert!(
            !direction_value_diagnostics(&source).is_empty(),
            "入力の {wrong} は値の誤りの診断が出る: {source:?}"
        );
        assert_eq!(model_of(&source).direction, None);

        let expected = format!("---\nmarkdag:\n    edgeHighlight: true\n---\n{BODY}");
        assert_diagram_edited(&source, &set_direction(&source, None), &expected);
        assert!(direction_value_diagnostics(&expected).is_empty());

        for value in ["TB", "LR"] {
            let expected = format!(
                "---\nmarkdag:\n    direction: {value}\n    edgeHighlight: true\n---\n{BODY}"
            );
            assert_direction(&expected, Some(value));
            assert_diagram_edited(&source, &set_direction(&source, Some(value)), &expected);
            assert!(direction_value_diagnostics(&expected).is_empty());
        }
    }
}

#[test]
fn edit_direction_misspelled_values_in_both_places_are_cleared_one_by_one() {
    // 図全体 (tb) とグループ (lr) の両方が書き間違い: setDirection('TB') は全体の行だけ、setGroupDirection(null) はグループの行だけを直す
    let source = format!(
        "---\nmarkdag:\n    direction: tb\n    groups:\n        design:\n            boundary: true\n            direction: lr\n---\n{BODY}"
    );
    assert_eq!(direction_value_diagnostics(&source).len(), 2, "{source:?}");
    let whole = format!(
        "---\nmarkdag:\n    direction: TB\n    groups:\n        design:\n            boundary: true\n            direction: lr\n---\n{BODY}"
    );
    assert_diagram_edited(&source, &set_direction(&source, Some("TB")), &whole);
    assert_eq!(direction_value_diagnostics(&whole).len(), 1, "{whole:?}");
    let both = format!(
        "---\nmarkdag:\n    direction: TB\n    groups:\n        design:\n            boundary: true\n---\n{BODY}"
    );
    assert_group_edited(
        &whole,
        &set_group_direction(&whole, "design", None),
        &both,
        "design",
    );
    assert!(direction_value_diagnostics(&both).is_empty());
    assert_direction(&both, Some("TB"));
}

// ---- 操作の JSON の形 ----

#[test]
fn edit_direction_op_json_shape() {
    // direction は "LR"、"TB"、null。ほかの値 (小文字、BT、空、数) は serde が受け付けない (封筒の error の invalid-input になる)
    for ok in [
        json!({ "kind": "setGroupDirection", "group": "g", "direction": "TB" }),
        json!({ "kind": "setGroupDirection", "group": "g", "direction": "LR" }),
        json!({ "kind": "setGroupDirection", "group": "g", "direction": null }),
        json!({ "kind": "setDirection", "direction": "TB" }),
        json!({ "kind": "setDirection", "direction": "LR" }),
        json!({ "kind": "setDirection", "direction": null }),
    ] {
        assert!(serde_json::from_value::<EditOp>(ok.clone()).is_ok(), "{ok}");
    }
    for bad in [
        json!({ "kind": "setGroupDirection", "group": "g", "direction": "tb" }),
        json!({ "kind": "setGroupDirection", "group": "g", "direction": "BT" }),
        json!({ "kind": "setGroupDirection", "group": "g", "direction": "" }),
        json!({ "kind": "setGroupDirection", "group": 1, "direction": "TB" }),
        json!({ "kind": "setGroupDirection", "direction": "TB" }),
        json!({ "kind": "setDirection", "direction": "lr" }),
        json!({ "kind": "setDirection", "direction": "RL" }),
        json!({ "kind": "setDirection", "direction": 3 }),
    ] {
        assert!(
            serde_json::from_value::<EditOp>(bad.clone()).is_err(),
            "{bad}"
        );
    }
}
