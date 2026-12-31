// タグの並ぶ向き (frontmatter の markdag.tags.direction)。モデルに入る値と、書いていない文書の JSON に欄を足さないこと。
mod common;

use common::{build, leaf, outline};
use markdag_core::types::{Direction, GraphModel};
use serde_json::{Value, json};

fn model(tags: Value) -> GraphModel {
    let nodes = outline(vec![leaf("root", None)]);
    build(&nodes, json!({ "markdag": { "tags": tags } }))
}

#[test]
fn the_direction_of_tags_is_kept_as_written() {
    for (written, direction) in [("TB", Direction::Tb), ("LR", Direction::Lr)] {
        let model = model(json!({ "direction": written }));
        assert_eq!(model.tag_direction, Some(direction));
        assert_eq!(model.direction, None);
        assert_eq!(model.diagnostics, []);
        let written_model = serde_json::to_value(&model).expect("JSON にできる");
        assert_eq!(written_model["tagDirection"], written);
    }
}

#[test]
fn an_absent_or_wrong_direction_is_left_out() {
    for (tags, issues) in [
        (json!({}), 0),
        (json!({ "display": "hover" }), 0),
        (json!({ "direction": "RL" }), 1),
        (json!({ "direction": "tb" }), 1),
        (json!({ "direction": null }), 1),
        (json!({ "direction": 1 }), 1),
        (json!(["TB"]), 1),
    ] {
        let model = model(tags.clone());
        assert_eq!(model.tag_direction, None, "{tags}");
        assert_eq!(model.diagnostics.len(), issues, "{tags}");
        let written_model = serde_json::to_value(&model).expect("JSON にできる");
        assert_eq!(written_model.get("tagDirection"), None, "{tags}");
    }
}
