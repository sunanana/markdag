// 向きのキー (markdag.direction と markdag.groups.<名前>.direction) を buildModel が読むこと。段 1 の確かめること (design.md 15.1)。
// 値は LR と TB の 2 つ。使えない値はスキーマが知らせ、モデルには入れない (None)。書いていなければ JSON から欄を省く。
// boundary: true でないグループに書いた direction も見えない範囲になるので、診断は出さない (作った図を見る 5/18。design.md 4.6)。
// 関数名は `cargo test -p markdag-core model` で選ばれるよう model_ で始める。
mod common;

use common::{build, codes, epic, epic_frontmatter, leaf, outline, row};
use markdag_core::types::{Diagnostic, Direction, GraphModel};
use serde_json::{Value, json};

fn direction(text: &str) -> Direction {
    serde_json::from_value(json!(text)).expect("Direction の値")
}

fn grouped_nodes() -> Vec<markdag_core::types::OutlineNode> {
    outline(vec![
        leaf("root", None),
        row("A", Some(0), &["a"], None, Vec::new()),
        row("B", Some(0), &["b"], None, Vec::new()),
    ])
}

fn group_direction(model: &GraphModel, id: &str) -> Option<Direction> {
    model
        .groups
        .iter()
        .find(|group| group.id == id)
        .unwrap_or_else(|| panic!("グループ {id} がない"))
        .direction
}

fn diagnose(markdown: &str) -> Vec<Diagnostic> {
    markdag_core::native::diagnose(markdown, Default::default())
}

#[test]
fn model_direction_15_1_tb_and_group_lr_are_read() {
    let model = build(
        &grouped_nodes(),
        json!({
            "markdag": {
                "direction": "TB",
                "groups": {
                    "a": { "label": "A", "boundary": true, "direction": "LR" },
                    "b": { "label": "B", "boundary": true },
                },
            },
        }),
    );
    assert!(model.diagnostics.is_empty(), "{:?}", model.diagnostics);
    assert_eq!(model.direction, Some(direction("TB")));
    assert_eq!(group_direction(&model, "a"), Some(direction("LR")));
    assert_eq!(group_direction(&model, "b"), None);
    let lr = build(
        &grouped_nodes(),
        json!({ "markdag": { "direction": "LR" } }),
    );
    assert_eq!(lr.direction, Some(direction("LR")));
}

#[test]
fn model_direction_15_1_json_has_direction_only_where_written() {
    let model = build(
        &grouped_nodes(),
        json!({
            "markdag": {
                "direction": "TB",
                "groups": {
                    "a": { "label": "A", "boundary": true, "direction": "LR" },
                    "b": { "label": "B", "boundary": true },
                },
            },
        }),
    );
    let json = serde_json::to_value(&model).expect("モデルの JSON");
    assert_eq!(json.get("direction"), Some(&json!("TB")));
    let groups = json["groups"].as_array().expect("groups の配列");
    assert_eq!(groups[0].get("direction"), Some(&json!("LR")));
    assert_eq!(groups[1].get("direction"), None, "{}", groups[1]);
}

#[test]
fn model_direction_15_1_absent_has_no_field_in_json() {
    let model = build(&epic(), epic_frontmatter());
    assert_eq!(model.direction, None);
    let json = serde_json::to_value(&model).expect("モデルの JSON");
    assert_eq!(json.get("direction"), None);
    let groups = json["groups"].as_array().expect("groups の配列");
    assert!(!groups.is_empty());
    for group in groups {
        assert_eq!(group.get("direction"), None, "{group}");
    }
}

#[test]
fn model_direction_15_1_invalid_values_are_not_read() {
    let wrong: [Value; 8] = [
        json!("tb"),
        json!("lr"),
        json!("BT"),
        json!("RL"),
        json!("Tb"),
        json!(3),
        json!(["TB"]),
        json!(null),
    ];
    for value in wrong {
        let model = build(
            &grouped_nodes(),
            json!({
                "markdag": {
                    "direction": value,
                    "groups": { "a": { "label": "A", "boundary": true, "direction": value } },
                },
            }),
        );
        assert_eq!(model.direction, None, "{value}");
        assert_eq!(group_direction(&model, "a"), None, "{value}");
        let json = serde_json::to_value(&model).expect("モデルの JSON");
        assert_eq!(json.get("direction"), None, "{value}");
        assert_eq!(json["groups"][0].get("direction"), None, "{value}");
    }
    let model = build(
        &grouped_nodes(),
        json!({ "markdag": { "direction": "tb" } }),
    );
    assert_eq!(codes(&model), ["option-invalid"]);
}

// boundary を書かないグループと boundary: false のグループの direction も見えない範囲になるので診断なし
// (2026-12-21 作った図を見る 5/18 で U3 の warning を外した。deviations.md の FX3-01)。boundary: true も診断なし
#[test]
fn model_direction_15_1_group_without_boundary_says_nothing() {
    let markdown = [
        "---",
        "markdag:",
        "    groups:",
        "        a:",
        "            direction: LR",
        "        b:",
        "            boundary: false",
        "            direction: TB",
        "        c:",
        "            boundary: true",
        "            direction: LR",
        "---",
        "",
        "# root",
        "",
        "## A %a",
        "",
        "## B %b",
        "",
        "## C %c",
    ]
    .join("\n");
    assert_eq!(diagnose(&markdown), Vec::<Diagnostic>::new());
}

#[test]
fn model_direction_15_1_group_with_boundary_true_says_nothing() {
    let markdown = [
        "---",
        "markdag:",
        "    direction: TB",
        "    groups:",
        "        c:",
        "            boundary: true",
        "            direction: LR",
        "---",
        "",
        "# root",
        "",
        "## C %c",
    ]
    .join("\n");
    assert_eq!(diagnose(&markdown), []);
}
