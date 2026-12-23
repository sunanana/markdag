// crate が include_str! で同梱する frontmatter.schema.json の写しが、原本 (src/model/) とバイト単位で同じことを守る。
// 写しは手で置く (RULEBOOK 1 章の panic の行、A-087 の (b))。原本は crate の外にあるので、読むテストは tests/ に置く (4 章)。
#[test]
fn schema_copy_matches_original() {
    let copy = include_str!("../src/model/frontmatter.schema.json");
    let original = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../src/model/frontmatter.schema.json"
    ))
    .expect("src/model/frontmatter.schema.json を読む");
    assert_eq!(
        copy, original,
        "crates/markdag-core/src/model/frontmatter.schema.json を src/model/ から写し直す"
    );
}

// 段 1 の確かめること (design.md 15.1): 向きのキーは原本に足す (写しだけに足すと上のテストで分かるが、原本の形もここで見る)。
// direction は markdag と $defs の group の properties の末尾に置き (「ほか」で切る前の一覧を変えないため)、値は LR と TB。
// x-hint は大文字で書くことを示す (closest が近い値を出せない tb、lr、BT、RL の手がかりになる)
#[test]
fn schema_copy_15_1_original_has_direction_at_the_end_of_markdag_and_group() {
    let original = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../src/model/frontmatter.schema.json"
    ))
    .expect("src/model/frontmatter.schema.json を読む");
    let schema: serde_json::Value = serde_json::from_str(&original).expect("スキーマの JSON");
    for (label, properties) in [
        ("markdag", &schema["properties"]["markdag"]["properties"]),
        ("$defs.group", &schema["$defs"]["group"]["properties"]),
    ] {
        let properties = properties
            .as_object()
            .unwrap_or_else(|| panic!("{label} の properties がない"));
        let (last, direction) = properties
            .iter()
            .next_back()
            .unwrap_or_else(|| panic!("{label} の properties が空"));
        assert_eq!(last, "direction", "{label} の properties の末尾");
        assert_eq!(
            direction["enum"],
            serde_json::json!(["LR", "TB"]),
            "{label}.direction"
        );
        assert!(
            direction["x-hint"]
                .as_str()
                .is_some_and(|hint| hint.contains("大文字")),
            "{label}.direction の x-hint: {}",
            direction["x-hint"]
        );
        assert_eq!(
            direction.get("x-unlisted"),
            None,
            "{label}.direction は一覧に出す"
        );
    }
}
