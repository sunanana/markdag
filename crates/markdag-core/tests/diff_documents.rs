// 2 つのドキュメントの差分のうち、ドキュメントの単位で比べるもの (線、frontmatter、定義、外のファイル、診断) と、入口の約束。
use std::collections::{HashMap, HashSet};
use std::path::Path;

use indexmap::IndexMap;
use markdag_core::diff::types::{
    ChangeKind, CountedDiff, DiffInput, DiffVisibility, DocumentDiff, NodeParent, NodeRef,
    NodeStatus, Side,
};
use markdag_core::diff::visible::visible_diff;
use markdag_core::diff::{Comparison, compare, diff_documents};
use markdag_core::model::util::JsValue;
use markdag_core::types::NodeKind;
use serde_json::{Value, json};

fn input(source: &str) -> DiffInput {
    DiffInput {
        source: source.to_string(),
        ..DiffInput::default()
    }
}

fn js(value: Value) -> JsValue {
    serde_json::from_value(value).expect("JsValue に読める")
}

fn files(entries: &[(&str, Value)]) -> Option<IndexMap<String, JsValue>> {
    let entries = entries
        .iter()
        .map(|(name, value)| ((*name).to_string(), js(value.clone())));
    Some(entries.collect())
}

fn diff(base: &str, next: &str) -> DocumentDiff {
    diff_documents(&input(base), &input(next))
}

fn json_of<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("JSON にできる")
}

// frontmatter の markdag の下に settings を書いたドキュメント
fn document(settings: &str, body: &str) -> String {
    let settings: String = settings
        .lines()
        .map(|line| format!("    {line}\n"))
        .collect();
    format!("---\nmarkdag:\n{settings}---\n{body}")
}

fn frontmatter_changes(base: &str, next: &str) -> Value {
    json_of(&diff(base, next).frontmatter)
}

// 差分に何も入っていないこと (sourceChanged と matches と変わらない線の数のほか)
fn assert_nothing_changed(diff: &DocumentDiff) {
    let rest = DocumentDiff {
        matches: diff.matches.clone(),
        source_changed: diff.source_changed,
        relations: markdag_core::diff::types::RelationDiffs {
            unchanged: diff.relations.unchanged,
            ..Default::default()
        },
        ..DocumentDiff::default()
    };
    assert_eq!(*diff, rest);
}

// ---- 線 ----

const BODY: &str = "# R\n\n- a $a\n- b $b\n- c $c\n";

fn lines(relations: &str, body: &str) -> String {
    document(&format!("relations:\n{relations}"), body)
}

// 線を「記号 出発 → 行き先 (種類)」にしたもの。消えた端点には (前) を付ける
fn relation_changes(base: &str, next: &str) -> Vec<String> {
    let relations = diff(base, next).relations;
    let name = |node: &NodeRef| match node.side {
        Side::Base => format!("{}(前)", node.label),
        Side::Next => node.label.clone(),
    };
    let line = |mark: &str, relation: &markdag_core::diff::types::RelationRef| {
        let (source, target) = (name(&relation.source), name(&relation.target));
        format!("{mark} {source} → {target} ({})", relation.kind.as_str())
    };
    let mut found: Vec<String> = Vec::new();
    found.extend(relations.added.iter().map(|relation| line("+", relation)));
    found.extend(relations.removed.iter().map(|relation| line("-", relation)));
    found.extend(relations.changed.iter().map(|relation| {
        let (source, target) = (name(&relation.source), name(&relation.target));
        let (from, to) = (relation.from.as_str(), relation.to.as_str());
        format!("~ {source} → {target} ({from} → {to})")
    }));
    found
}

#[test]
fn relations_follow_the_paired_nodes() {
    let base = lines("  depends:\n    - $a --> $b", BODY);
    let added = lines("  depends:\n    - $a --> $b\n    - $b --> $c", BODY);
    assert_eq!(relation_changes(&base, &added), ["+ b → c (depends)"]);
    assert_eq!(relation_changes(&added, &base), ["- b → c (depends)"]);
    let chained = lines("  chain:\n    - $a --> $b", BODY);
    assert_eq!(
        relation_changes(&base, &chained),
        ["~ a → b (depends → chain)"]
    );
    // 端のノードを改名しても、$id を書き換えても、線は変わらない
    let renamed = lines(
        "  depends:\n    - $a --> $b",
        "# R\n\n- a の新しい名前 $a\n- b $b\n- c $c\n",
    );
    assert_eq!(relation_changes(&base, &renamed), Vec::<String>::new());
    let other_id = lines(
        "  depends:\n    - $z --> $b",
        "# R\n\n- a $z\n- b $b\n- c $c\n",
    );
    assert_eq!(relation_changes(&base, &other_id), Vec::<String>::new());
    assert_eq!(diff(&base, &other_id).relations.unchanged, 1);
    // 番号がずれても変わらない
    let shifted = lines(
        "  depends:\n    - $a --> $b",
        "# R\n\n- n\n- a $a\n- b $b\n- c $c\n",
    );
    assert_eq!(relation_changes(&base, &shifted), Vec::<String>::new());
    // 向きを逆にした
    let reversed = lines("  depends:\n    - $b --> $a", BODY);
    assert_eq!(
        relation_changes(&base, &reversed),
        ["+ b → a (depends)", "- a → b (depends)"]
    );
    // 端のノードが消えた
    let gone = document("relations:", "# R\n\n- b $b\n- c $c\n");
    assert_eq!(relation_changes(&base, &gone), ["- a(前) → b (depends)"]);
    let summary = diff(&base, &gone).summary;
    assert_eq!(
        (
            summary.relations_added,
            summary.relations_removed,
            summary.relations_changed
        ),
        (0, 1, 0)
    );
}

#[test]
fn relation_indexes_point_into_the_models() {
    let base = input(&lines("  depends:\n    - $a --> $b\n    - $a --> $c", BODY));
    let next = input(&lines(
        "  depends:\n    - $a --> $c\n  chain:\n    - $b --> $c",
        BODY,
    ));
    let compared = compare(&base, &next);
    let relations = &compared.diff.relations;
    assert_eq!((relations.added.len(), relations.removed.len()), (1, 1));
    let added = &compared.next.model.relations[relations.added[0].index as usize];
    assert_eq!((added.source, added.target), (3, 4));
    let removed = &compared.base.model.relations[relations.removed[0].index as usize];
    assert_eq!((removed.source, removed.target), (2, 3));
}

#[test]
fn lines_of_a_removed_list_container_find_their_end() {
    let relations = "  depends:\n    - A/** --> $z";
    let base = lines(
        relations,
        "# R\n\n## A\n\n- a\n- b\n\n1. x\n2. y\n\n## Z $z\n",
    );
    let next = lines(relations, "# R\n\n## A\n\n- a\n- b\n\n## Z $z\n");
    let diff = diff(&base, &next);
    let removed: HashSet<u32> = diff.removed.iter().map(|node| node.base_id).collect();
    let ends: Vec<_> = diff
        .relations
        .removed
        .iter()
        .map(|line| &line.source)
        .collect();
    assert_eq!(ends.len(), 4);
    for end in ends {
        assert_eq!(end.side, Side::Base);
        assert!(removed.contains(&end.id), "{end:?}");
    }
    assert!(diff.removed.iter().any(|node| !node.counted));
}

// ---- frontmatter ----

#[test]
fn frontmatter_reports_only_the_paths_that_differ() {
    let base = document("direction: LR\ndetails:\n  display: always", BODY);
    assert_eq!(
        frontmatter_changes(
            &base,
            &document("direction: TB\ndetails:\n  display: always", BODY)
        ),
        json!([{ "path": ["markdag", "direction"], "from": "LR", "to": "TB" }])
    );
    assert_eq!(
        frontmatter_changes(
            &base,
            &document(
                "direction: LR\ndetails:\n  display: hover\neditor:\n  mode: edit",
                BODY
            )
        ),
        json!([
            { "path": ["markdag", "details", "display"], "from": "always", "to": "hover" },
            { "path": ["markdag", "editor"], "to": { "mode": "edit" } },
        ])
    );
    assert_eq!(
        frontmatter_changes(&base, &document("details:\n  display: always", BODY)),
        json!([{ "path": ["markdag", "direction"], "from": "LR" }])
    );
    // キーの順だけの違い
    assert_eq!(
        frontmatter_changes(
            &base,
            &document("details:\n  display: always\ndirection: LR", BODY)
        ),
        json!([])
    );
    // null と、欄がないこと
    assert_eq!(
        frontmatter_changes("---\na:\n---\n# R\n", "---\nb:\n---\n# R\n"),
        json!([{ "path": ["b"], "to": null }, { "path": ["a"], "from": null }])
    );
    assert_eq!(diff(&base, &document("", BODY)).summary.frontmatter, 1);
}

#[test]
fn frontmatter_lists_report_each_element() {
    let list = |items: &[&str]| {
        let items: String = items.iter().map(|item| format!("  - {item}\n")).collect();
        format!("---\nlist:\n{items}---\n# R\n")
    };
    assert_eq!(
        frontmatter_changes(&list(&["a", "b", "c"]), &list(&["a", "n", "b", "c"])),
        json!([{ "path": ["list", 1], "to": "n" }])
    );
    assert_eq!(
        frontmatter_changes(&list(&["a", "b", "c", "d"]), &list(&["b", "x", "d"])),
        json!([
            { "path": ["list", 0], "from": "a" },
            { "path": ["list", 2], "from": "c" },
            { "path": ["list", 1], "to": "x" },
        ])
    );
    // 中の写像は、キーの順が違っても同じ
    assert_eq!(
        frontmatter_changes(&list(&["{ a: 1, b: 2 }"]), &list(&["{ b: 2, a: 1 }"])),
        json!([])
    );
    // 1 と "1"、true と "true" は違う
    assert_eq!(
        frontmatter_changes(&list(&["1"]), &list(&["'1'"])),
        json!([{ "path": ["list", 0], "from": 1 }, { "path": ["list", 0], "to": "1" }])
    );
}

#[test]
fn values_that_are_not_numbers_are_equal_to_each_other() {
    let nan = |other: &str| format!("---\nx: .nan\nlist: [.nan, .inf]\nother: {other}\n---\n# R\n");
    assert_eq!(
        frontmatter_changes(&nan("a"), &nan("b")),
        json!([{ "path": ["other"], "from": "a", "to": "b" }])
    );
    let written = frontmatter_changes("---\nx: 1\n---\n# R\n", "---\nx: .nan\n---\n# R\n");
    assert_eq!(
        written,
        json!([{ "path": ["x"], "from": 1, "to": { "$number": "NaN" } }])
    );
}

#[test]
fn unreadable_frontmatter_is_compared_as_it_is_read() {
    let base = document("direction: TB", BODY);
    let broken = format!("---\nmarkdag: [\n---\n{BODY}");
    let diff = diff(&base, &broken);
    assert_eq!(
        json_of(&diff.frontmatter),
        json!([{ "path": ["markdag"], "from": { "direction": "TB" } }])
    );
    let codes: Vec<&str> = diff
        .diagnostics
        .added
        .iter()
        .map(|issue| issue.code.as_str())
        .collect();
    assert!(codes.contains(&"yaml-syntax"), "{codes:?}");
}

// ---- 定義と外のファイル ----

#[test]
fn definitions_come_from_the_referenced_files_too() {
    let source = document(
        "types:\n  $ref: ./types.yaml\nicons:\n  $ref: ./icons.yaml\ntags:\n  keys:\n    level: { type: level }",
        BODY,
    );
    let with = |max: u32, logo: &str| DiffInput {
        types: files(&[(
            "./types.yaml",
            json!({ "level": { "type": "integer", "max": max } }),
        )]),
        icons: files(&[("./icons.yaml", json!({ "gh": logo }))]),
        ..input(&source)
    };
    let diff = diff_documents(&with(3, "logos:github"), &with(5, "logos:git"));
    assert!(diff.frontmatter.is_empty());
    let definitions = json_of(&diff.definitions);
    let level = &definitions["tagKeys"]["changed"][0];
    assert_eq!(level["key"], json!("level"));
    assert_eq!(level["from"]["alternatives"][0]["max"], json!(3));
    assert_eq!(level["to"]["alternatives"][0]["max"], json!(5));
    assert_eq!(
        definitions["iconAliases"]["changed"],
        json!([{
            "key": "gh",
            "from": { "kind": "set", "ref": "logos:github" },
            "to": { "kind": "set", "ref": "logos:git" },
        }])
    );
    assert_eq!(
        json_of(&diff.external),
        json!([
            { "kind": "types", "ref": "./types.yaml", "status": "changed" },
            { "kind": "icons", "ref": "./icons.yaml", "status": "changed" },
        ])
    );
    assert!(!diff.source_changed);

    // 片方しか渡していない、読めなかった
    let one_side = diff_documents(&input(&source), &with(5, "logos:git"));
    assert!(one_side.external.is_empty(), "{:?}", one_side.external);
    let unread = DiffInput {
        types: files(&[("./types.yaml", Value::Null)]),
        icons: files(&[("./icons.yaml", Value::Null)]),
        ..input(&source)
    };
    assert!(
        diff_documents(&unread, &with(5, "logos:git"))
            .external
            .is_empty()
    );
}

#[test]
fn references_are_added_and_removed() {
    let one = document("types:\n  $ref: ./a.yaml", BODY);
    let two = document("types:\n  $ref: [./b.yaml, ./a.yaml]", BODY);
    assert_eq!(
        json_of(&diff(&one, &two).external),
        json!([{ "kind": "types", "ref": "./b.yaml", "status": "added" }])
    );
    assert_eq!(
        json_of(&diff(&two, &one).external),
        json!([{ "kind": "types", "ref": "./b.yaml", "status": "removed" }])
    );
}

#[test]
fn logo_files_count_when_the_document_uses_them() {
    let source = |body: &str| {
        document(
            "icons:\n  own: ./own.svg\n  spare: ./spare.svg",
            &format!("# R\n\n{body}\n"),
        )
    };
    let with = |body: &str, own: &str, spare: &str| DiffInput {
        logos: Some(
            [("./own.svg", own), ("./spare.svg", spare)]
                .map(|(path, svg)| (path.to_string(), svg.to_string()))
                .into_iter()
                .collect(),
        ),
        ..input(&source(body))
    };
    let base = with("- a :own:", "<svg/>", "<svg/>");
    let external = |next: &DiffInput| json_of(&diff_documents(&base, next).external);
    assert_eq!(
        external(&with("- a :own:", "<svg id='x'/>", "<svg id='x'/>")),
        json!([{ "kind": "logo", "ref": "./own.svg", "status": "changed" }])
    );
    assert_eq!(
        external(&with("- a :own: :spare:", "<svg/>", "<svg/>")),
        json!([{ "kind": "logo", "ref": "./spare.svg", "status": "added" }])
    );
    assert_eq!(
        external(&with("- a", "<svg/>", "<svg/>")),
        json!([{ "kind": "logo", "ref": "./own.svg", "status": "removed" }])
    );
    // 早く返す道は、SVG だけの違いを見落とさない
    let redrawn = diff_documents(&base, &with("- a :own:", "<svg id='x'/>", "<svg/>"));
    assert_eq!(redrawn.summary.changed, 1);
    assert!(!redrawn.source_changed);
}

#[test]
fn only_logos_written_as_relative_paths_are_compared() {
    let source = |logo: &str| {
        document(
            &format!(
                "icons: {{ foo: '{logo}' }}\ntags:\n  keys: {{ s: {{ type: string, icons: {{ ok: foo }} }} }}"
            ),
            "# R\n\n- a :foo:\n- b #s:ok\n",
        )
    };
    let with = |logo: &str, svg: &str| DiffInput {
        logos: Some([(logo.to_string(), svg.to_string())].into_iter().collect()),
        ..input(&source(logo))
    };
    let redrawn = |logo: &str| diff_documents(&with(logo, "<svg/>"), &with(logo, "<svg id='x'/>"));
    for logo in ["simple-icons:github", "🚀"] {
        let diff = redrawn(logo);
        assert_nothing_changed(&diff);
    }
    let path = redrawn("./own.svg");
    assert_eq!(counts(&path), [0, 0, 2, 0]);
    assert_eq!(path.external.len(), 1);
}

#[test]
fn groups_are_compared_by_name_and_by_order() {
    let groups = |entries: &str| {
        document(
            &format!("groups:\n{entries}"),
            "# R\n\n- a %ui %api\n- b %loose\n",
        )
    };
    let base = groups("  ui: { label: UI, boundary: true }\n  api: { label: API, boundary: true }");
    let swapped =
        groups("  api: { label: API, boundary: true }\n  ui: { label: UI, boundary: true }");
    let diff_of = |next: &str| diff(&base, next);
    let order = diff_of(&swapped);
    assert_eq!(
        json_of(&order.definitions.group_order),
        json!({ "from": ["ui", "api"], "to": ["api", "ui"] })
    );
    assert!(order.definitions.groups.changed.is_empty());
    assert!(order.nodes.is_empty() && order.frontmatter.is_empty());

    let turned = diff_of(&groups(
        "  ui: { label: UI, boundary: true, direction: TB }\n  new: {}\n  api: { label: API, boundary: true }",
    ));
    assert_eq!(turned.definitions.group_order, None);
    let changed = json_of(&turned.definitions.groups);
    assert_eq!(changed["added"], json!(["new"]));
    assert_eq!(changed["changed"][0]["key"], json!("ui"));
    assert_eq!(changed["changed"][0]["to"]["direction"], json!("TB"));
    assert_eq!(turned.summary.frontmatter, 2);

    let less = diff_of(&groups("  ui: { label: UI, boundary: true }"));
    // 定義は消えたが、本文に %api が残っているので、定義のないグループになる
    assert_eq!(
        json_of(&less.definitions.groups)["changed"][0]["to"]["defined"],
        json!(false)
    );
}

// ---- 診断 ----

#[test]
fn diagnostics_are_matched_without_their_position() {
    let base = document("relations:\n  depends:\n    - a --> 無い", BODY);
    let shifted = document(
        "\n\nrelations:\n  depends:\n    - a --> 無い",
        &format!("\n\n{BODY}"),
    );
    let same = diff(&base, &shifted);
    assert!(same.source_changed);
    assert_nothing_changed(&same);

    let twice = document(
        "relations:\n  depends:\n    - a --> 無い\n    - b --> 無い",
        BODY,
    );
    let more = diff(&base, &twice).diagnostics;
    assert_eq!((more.added.len(), more.resolved.len()), (1, 0));
    let less = diff(&twice, &base).diagnostics;
    assert_eq!((less.added.len(), less.resolved.len()), (0, 1));
    let fixed = diff(
        &base,
        &document("relations:\n  depends:\n    - a --> b", BODY),
    )
    .diagnostics;
    assert_eq!((fixed.added.len(), fixed.resolved.len()), (0, 1));
}

// ---- 組にする相手 ----

const M: &str = "---\nmarkdag: {}\n---\n";

// 件数を [足した, 消えた, 変わった, 動いた] にしたもの
fn counts(diff: &DocumentDiff) -> [u32; 4] {
    let summary = &diff.summary;
    [
        summary.added,
        summary.removed,
        summary.changed,
        summary.moved,
    ]
}

#[test]
fn the_same_named_sibling_left_unchanged_is_the_one_that_stays() {
    for (base, next) in [
        // タグの順と、重なったタグ
        ("- A #z\n- A #x #y\n", "- A #y #x\n"),
        ("- A #k:3\n- A #k:1 #k:2\n", "- A #k:2 #k:1 #k:2\n"),
        // 所属の順
        ("- A %c\n- A %a %b\n", "- A %b %a\n"),
        // 配下のノードのタグの順
        (
            "- A\n    - B #z\n- A\n    - B #x #y\n",
            "- A\n    - B #y #x\n",
        ),
    ] {
        let diff = diff(&format!("{M}# R\n{base}"), &format!("{M}# R\n{next}"));
        let removed: Vec<u32> = diff.removed.iter().map(|node| node.base_id).collect();
        assert_eq!(removed[0], 2, "{base:?}");
        assert_eq!(counts(&diff), [0, removed.len() as u32, 0, 0], "{base:?}");
    }
    // 項目に書いた所属と、グループの定義の members で決まる所属は、同じに扱う
    let with_members = diff(
        &document(
            "groups:\n  a:\n    members: [y]",
            "# R\n- A\n- A\n    - y\n",
        ),
        &document("groups:\n  a: {}", "# R\n- A\n    - y %a\n"),
    );
    assert_eq!(with_members.removed[0].base_id, 2);
    assert_eq!(counts(&with_members), [0, 1, 0, 0]);
}

// 動いた枝は、配下を先に比べる。中の書き換えたノードが、別の場所にある同じ名前のコピーと組にならないこと
#[test]
fn a_moved_branch_keeps_its_own_children() {
    let left = "# R\n\n## Left\n\n- P\n    - [ ] Run\n\n## Right\n\n- Existing\n    - Other\n";
    let right = |items: &str| format!("# R\n\n## Left\n\n## Right\n\n{items}");
    let existing = "- Existing\n    - Other\n";
    let copy = "- Appendix\n    - [ ] Run\n";
    let moved = "- P\n    - [x] Run\n";
    // コピーが動いた枝の前にあっても後にあっても同じ。前と後を入れ替えると、足したものが消えたものになる
    for items in [
        format!("{existing}{moved}{copy}"),
        format!("{copy}{existing}{moved}"),
    ] {
        assert_eq!(counts(&diff(left, &right(&items))), [2, 0, 1, 1], "{items}");
        assert_eq!(counts(&diff(&right(&items), left)), [0, 2, 1, 1], "{items}");
    }
    // 枝の頭も少し書き換えて動かしたとき
    let renamed = |name: &str, state: &str| {
        format!("- 入力の確認の画面{name}\n    - [{state}] Run\n    - a\n    - b\n")
    };
    let before = format!(
        "# R\n\n## Left\n\n{}\n## Right\n\n{existing}",
        renamed("", " ")
    );
    let after = right(&format!("{copy}{existing}{}", renamed("を", "x")));
    let renamed = diff(&before, &after);
    assert_eq!(counts(&renamed), [2, 0, 1, 1], "{:?}", renamed.nodes);
    // 前と後で上下が逆になった 2 つ
    let turned = diff(
        "# R\n\n## Left\n\n- A\n    - B\n\n## Right\n",
        "# R\n\n## Left\n\n## Right\n\n- B\n    - A\n",
    );
    assert_eq!(counts(&turned), [0, 0, 0, 2]);
}

// 名前の大部分が同じ項目を、少しずつ書き換える。1,000 ノードと、別の親へ動かした 501 個までは、最後まで探す
#[test]
fn names_that_share_most_of_their_text_stay_below_the_limit() {
    // 頭と終わりの字だけを変えるもの
    assert_renamed_items_stay_below_the_limit(|kind| kind == 1);
}

// 名前の変え方の全部。時間がかかるので、最適化したビルドで、名前を指定して実行する
#[test]
#[ignore = "1,000 ノードの比較を 20 回するので時間がかかる"]
fn names_of_every_kind_stay_below_the_limit() {
    assert_renamed_items_stay_below_the_limit(|_| true);
}

// 40 語までの名前を、決まった手順でいろいろに直したもの。1,000 個をどう直して動かしても、最後まで探す
#[test]
#[ignore = "1,000 ノードの比較を 12 回するので時間がかかる"]
fn names_edited_in_any_way_stay_below_the_limit() {
    for seed in 1..=6 {
        let mut random = numbers(seed);
        let names: Vec<[String; 2]> = (0..1_000).map(|at| edited_name(at, &mut random)).collect();
        let items = |side: usize| -> String {
            let items = names.iter().map(|name| format!("- {}\n", name[side]));
            items.collect()
        };
        let (before, after) = (items(0), items(1));
        let renamed = diff(&format!("# R\n\n{before}"), &format!("# R\n\n{after}"));
        let moved = diff(
            &format!("# R\n\n## A\n\n{before}\n## B\n"),
            &format!("# R\n\n## A\n\n## B\n\n{after}"),
        );
        println!("{seed}: {:?} {:?}", renamed.summary, moved.summary);
        assert_eq!((renamed.limited, moved.limited), (false, false), "{seed}");
        // 直したものは、ほとんどが元の名前と組になる
        assert!(renamed.summary.changed > 950, "{seed}: {renamed:?}");
        assert!(moved.summary.moved > 850, "{seed}: {moved:?}");
    }
}

// 0 から limit - 1 までの数を、決まった手順で作るもの
fn numbers(seed: u64) -> impl FnMut(usize) -> usize {
    let mut state = seed;
    move |limit| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) as usize % limit
    }
}

// 40 語までの名前と、それに 1 つから 3 つの直しを混ぜたもの
fn edited_name(at: usize, random: &mut impl FnMut(usize) -> usize) -> [String; 2] {
    const WORDS: [&str; 20] = [
        "本番",
        "検証",
        "画面",
        "入力",
        "記録",
        "転送先",
        "の",
        "を",
        "に",
        "から",
        "確認する",
        "反映する",
        "tasksVal",
        "API",
        "report",
        "エラー",
        "公開",
        "設計",
        "順に",
        "次の",
    ];
    // 語の数。英数字の続きは 1 語、ほかは 1 文字ずつ
    let size_of = |words: &[String]| -> usize {
        let (mut size, mut in_word) = (0, false);
        for letter in words.concat().chars() {
            size += usize::from(!(in_word && letter.is_ascii_alphanumeric()));
            in_word = letter.is_ascii_alphanumeric();
        }
        size
    };
    let mut words = vec![format!("{at:03}")];
    loop {
        let word = WORDS[random(WORDS.len())].to_string();
        if size_of(&[words.as_slice(), std::slice::from_ref(&word)].concat()) > 38 {
            break;
        }
        words.insert(random(words.len() + 1), word);
    }
    let mut next = words.clone();
    for _ in 0..random(3) + 1 {
        match random(5) {
            0 => {
                let (left, right) = (random(next.len()), random(next.len()));
                next.swap(left, right);
            }
            1 => next[0] = "開発".to_string(),
            2 => {
                let to = random(next.len());
                next[to] = "更新".to_string();
            }
            3 => *next.last_mut().expect("語がある") = "終える".to_string(),
            // 英字を含む語の途中に、字を 1 つ足す
            _ => {
                let has_letters =
                    |word: &&mut String| word.contains(|c: char| c.is_ascii_alphabetic());
                if let Some(word) = next.iter_mut().find(has_letters) {
                    let first = word.chars().next().map_or(0, char::len_utf8);
                    word.insert(first, 'x');
                }
            }
        }
    }
    [words.concat(), next.concat()]
}

// 組にならない名前が元の親に残っていても、別の親へ動いた項目を最後まで探す
#[test]
#[ignore = "似ていない長い名前 981 個を総当たりで比べるので時間がかかる"]
fn moved_items_are_found_beside_names_without_a_partner() {
    const KINDS: [&str; 20] = [
        "api", "web", "gui", "sql", "css", "jsx", "vue", "aws", "npm", "git", "ssh", "ssl", "dns",
        "tcp", "udp", "png", "svg", "pdf", "csv", "xml",
    ];
    let names = |turned: bool| -> String {
        let name = |at: usize| {
            let kind = |order: usize| {
                KINDS[(if turned { 19 - order } else { order }) ^ ((at >> (order >> 1)) & 1)]
            };
            format!("- {}.\n", (0..20).map(kind).collect::<Vec<_>>().join(" "))
        };
        (0..981).map(name).collect()
    };
    let checks = |end: &str| -> String {
        let check = |at: usize| format!("- 最新版{at:03}の手順を確認{end}\n");
        (0..16).map(check).collect()
    };
    let found = diff(
        &format!(
            "# List0\n\n## TeamA0\n\n{}\n## TeamB0\n\n{}",
            names(false),
            checks("する")
        ),
        &format!(
            "# List1\n\n## TeamA1\n\n{}{}\n## TeamB1\n",
            names(true),
            checks("した")
        ),
    );
    assert_eq!(counts(&found), [981, 981, 3, 16]);
    assert!(!found.limited);
}

// 同じ名前の兄弟の、組の候補の数が 32 ビットに収まらなくなる境目。数をまちがえずに、粗くする
#[test]
#[ignore = "7 万個までの兄弟を何度も比べるので時間がかかる"]
fn same_named_siblings_beyond_the_limit_are_compared_roughly() {
    for count in [65_535, 65_536, 70_000] {
        let item = "- a\n";
        let compared = diff(
            &format!("# R\n\n{}", item.repeat(count)),
            &format!("# R\n\n- **a**\n{}- **a**\n", item.repeat(count - 2)),
        );
        assert_eq!(counts(&compared), [0, 0, 2, 0], "{count}");
        assert!(compared.limited, "{count}");
    }
}

// chosen は、確かめる名前の変え方 (並びの添字)
fn assert_renamed_items_stay_below_the_limit(chosen: impl Fn(usize) -> bool) {
    let screen = |at: usize, mark: &str| {
        format!("{mark}画面 {at} の入力エラーが正しく表示されることを確認する{mark}")
    };
    let step = |at: usize, mark: &str| format!("{mark}画面 {at} の入力を確認する（{mark}）");
    let english = |at: usize, mark: &str| {
        format!("{mark} the error message of screen {at} for customers who are {mark}")
    };
    // 語を入れ替えたもの、頭・真ん中・終わりの語を変えたもの、英語と、日本語と英語の混ざったもの
    let turned = |at: usize, mark: &str| {
        let other = if mark == "本番" { "検証" } else { "本番" };
        format!("{mark}から画面 ID{at:03} の入力エラーの記録を転送する先は{other}")
    };
    let head = |at: usize, mark: &str| {
        format!("{mark}の画面 {at:03} に出す入力エラーの文を直してから公開する")
    };
    let middle = |at: usize, mark: &str| {
        format!("画面 {at:03} に出す入力エラーの文を{mark}してから順に公開する")
    };
    let tail =
        |at: usize, mark: &str| format!("画面 {at:03} に出す入力エラーの文を直してから順に{mark}");
    let sentence = |at: usize, mark: &str| {
        let other = if mark == "before" { "after" } else { "before" };
        format!("Send report {at:03} {mark} lunch and check it {other} the review")
    };
    let mixed = |at: usize, mark: &str| {
        format!("API /v1/users/{at:03} の {mark} を Staging 環境で確認する")
    };
    // 頭と真ん中と終わりを一度に変え、英数字の語の途中も変えたもの
    let everywhere = |at: usize, mark: &str| {
        let (other, value) = if mark == "本番" {
            ("検証", "AVal1")
        } else {
            ("本番", "BVal2")
        };
        format!("{mark}{at:03}でtasks{value}の入力内容を確認してから{other}側に反映する")
    };
    type Name<'n> = &'n (dyn Fn(usize, &str) -> String + Sync);
    let names: [(Name<'_>, [&str; 2]); 10] = [
        (&screen, ["旧", "新"]),
        (&step, ["旧", "新"]),
        (&english, ["old", "new"]),
        (&turned, ["本番", "検証"]),
        (&head, ["開発用", "本番用"]),
        (&middle, ["修正", "確認"]),
        (&tail, ["公開する", "確かめる"]),
        (&sentence, ["before", "after"]),
        (&mixed, ["response", "timeout"]),
        (&everywhere, ["本番", "検証"]),
    ];
    let check = |name: Name<'_>, marks: [&str; 2]| {
        let items = |count: usize, mark: &str| -> String {
            (0..count)
                .map(|at| format!("- {}\n", name(at, mark)))
                .collect()
        };
        let both = marks.map(|mark| items(999, mark));
        let before: HashSet<&str> = both[0].lines().collect();
        assert!(both[1].lines().all(|line| !before.contains(line)));

        let renamed = diff(
            &format!("# {}\n\n{}", marks[0], both[0]),
            &format!("# {}\n\n{}", marks[1], both[1]),
        );
        assert_eq!(counts(&renamed), [0, 0, 1_000, 0], "{}", name(0, marks[0]));
        assert!(!renamed.limited);
        assert!(renamed.matches.iter().all(|(base, next)| base == next));

        let moved = diff(
            &format!("# R\n\n## A\n\n{}\n## B\n", items(501, marks[0])),
            &format!("# R\n\n## A\n\n## B\n\n{}", items(501, marks[1])),
        );
        assert_eq!(counts(&moved), [0, 0, 0, 501], "{}", name(0, marks[0]));
        assert!(!moved.limited);
        // 前は R、A、項目…、B、後は R、A、B、項目…
        assert!((moved.matches.iter()).all(|&(base, next)| match base {
            1 | 2 => next == base,
            504 => next == 3,
            _ => next == base + 1,
        }));
    };
    for (_, (name, marks)) in (names.into_iter().enumerate()).filter(|(kind, _)| chosen(*kind)) {
        check(name, marks);
    }
}

// 詳細の行は、原文の引用の行だけから出す。属性の値や、書き手が書いた HTML の中の、引用に見える文字は読まない
#[test]
fn detail_lines_come_from_the_quotes_in_the_source() {
    let quoted = |old: &str, new: &str| -> Vec<(String, String)> {
        let quote =
            |text: &str| -> String { text.lines().map(|line| format!("> {line}\n")).collect() };
        let mut found = Vec::new();
        for place in ["# R\n{}", "# R\n\n- a\n{}- b\n", "- a\n{}- b\n"] {
            let indent = if place.contains("- a") { "  " } else { "" };
            let document = |text: &str| {
                let quote: String = (quote(text).lines())
                    .map(|line| format!("{indent}{line}\n"))
                    .collect();
                format!("{M}{}", place.replace("{}", &quote))
            };
            let diff = diff(&document(old), &document(new));
            let details = diff.nodes[0].details.as_ref().expect("詳細が変わった");
            let lines =
                (details.lines.iter()).map(|line| (format!("{:?}", line.op), line.text.clone()));
            found.push(lines.collect::<Vec<_>>());
        }
        assert!(found.iter().all(|lines| *lines == found[0]), "{found:?}");
        found.swap_remove(0)
    };
    for text in [
        "<img src=\"{}\" alt='<blockquote data-lines=\"0,2\"'>",
        "<blockquote data-lines=\"0,20000\">{}</blockquote>",
        "<blockquote data-lines=\"0,4294967295\">{}</blockquote>",
        "<blockquote data-lines=\"1,2\" class=\"mdag-details\">\n<p>{}</p>\n</blockquote>",
        "<!-- <blockquote data-lines=\"0,3\"> --> {}",
        "`<blockquote data-lines=\"0,3\">` {}",
    ] {
        let [old, new] = ["a", "b"].map(|value| text.replace("{}", value));
        let mut expected = Vec::new();
        for (old, new) in old.lines().zip(new.lines()) {
            if old == new {
                expected.push(("Equal".to_string(), old.to_string()));
            } else {
                expected.push(("Delete".to_string(), old.to_string()));
                expected.push(("Insert".to_string(), new.to_string()));
            }
        }
        assert_eq!(quoted(&old, &new), expected, "{text}");
    }
    // 詳細の外にある、詳細のふりをした HTML や、引用の中の閉じていない HTML のあとは、ノードの内容として比べる
    for content in [
        "<blockquote data-lines=\"1,2\" class=\"mdag-details\">{}</blockquote>",
        "> <blockquote>\n\n  {}",
        "> q\n\n  {}\n\n  > </blockquote>",
    ] {
        let [old, new] = ["a", "b"]
            .map(|value| format!("{M}# R\n\n- x\n\n  {}\n- y\n", content.replace("{}", value)));
        let changed = diff(&old, &new);
        let node = changed
            .nodes
            .first()
            .unwrap_or_else(|| panic!("違いが出ない: {content}"));
        assert!(node.content.is_some() && node.details.is_none(), "{node:?}");
    }
    let [old, new] = ["red", "blue"].map(|color| {
        format!("{M}# R\n\n- <p data-lines=\"1,2\" style=\"color:{color}\">a</p>\n- b\n")
    });
    assert_eq!(diff(&old, &new).nodes.len(), 1);
    // 項目の中の HTML の、> で始まる行も引用ではない
    let item =
        |quote: &str| format!("{M}# R\n\n- a\n\n  <div\n  >x</div>\n\n  > {quote}\n  続き\n- b\n");
    let changed = diff(&item("q1"), &item("q2"));
    let details = changed.nodes[0].details.as_ref().expect("詳細が変わった");
    let lines: Vec<&str> = details
        .lines
        .iter()
        .map(|line| line.text.as_str())
        .collect();
    assert_eq!(lines, ["q1", "q2", "続き"]);
}

// 詳細の中身の、描いた文字の違い。違いがなければ空
fn details_content(old: &str, new: &str) -> Vec<Value> {
    let quoted =
        |text: &str| -> String { text.lines().map(|line| format!("> {line}\n")).collect() };
    let [old, new] = [old, new].map(|text| format!("{M}# R\n{}", quoted(text)));
    let diff = diff(&old, &new);
    assert!(diff.source_changed);
    let Some(node) = diff.nodes.first() else {
        return Vec::new();
    };
    let content = json_of(&node.details.as_ref().expect("詳細が変わった").content);
    let parts = content["parts"].as_array().expect("並び").iter();
    parts
        .filter(|part| part["op"] != json!("equal"))
        .cloned()
        .collect()
}

// 見た目だけが違う、同じ文字のものの片方を消したとき、行で消えたものと、描いた文字で消えたものが合う
#[test]
fn lines_and_drawn_text_agree_on_what_was_removed() {
    let table = |rule: &str| format!("| 確認 | 状態 |\n| {rule} | :--- |\n| 本番 | OK |\n\n");
    let cases = [
        (table(":---"), table("---:"), 4),
        ("### 確認\n\n".to_string(), "#### 確認\n\n".to_string(), 1),
        ("- [ ] 確認\n".to_string(), "- [x] 確認\n".to_string(), 1),
        (
            "- [ ] 確認\n\n".to_string(),
            "- [x] 確認\n\n".to_string(),
            1,
        ),
    ];
    let of = |text: &str| {
        let quoted = format!("{text}\n完了\n");
        let quoted = quoted.lines().map(|line| format!("  > {line}\n"));
        format!("{M}# R\n\n- 仕様\n{}", quoted.collect::<String>())
    };
    for (first, second, words) in cases {
        let both = format!("{first}{second}");
        for (one, kept_first) in [(&first, true), (&second, false)] {
            for (base, next, op) in [(&both, one, "delete"), (one, &both, "insert")] {
                let diff = diff(&of(base), &of(next));
                assert!(!diff.limited);
                let details = json_of(diff.nodes[0].details.as_ref().expect("詳細が変わった"));
                let drawn: Vec<&str> = (details["content"]["parts"].as_array().expect("並び"))
                    .iter()
                    .filter(|part| part["kind"] == json!("text") && part["text"] != json!(" "))
                    .map(|part| part["op"].as_str().expect("種類"))
                    .collect();
                let mut expected = [vec![op; words], vec!["equal"; words + 1]].concat();
                if kept_first {
                    expected[..words * 2].reverse();
                }
                assert_eq!(drawn, expected, "{base}\n{next}");
                let lines = details["lines"].as_array().expect("並び");
                let marked = (lines.iter())
                    .filter(|line| line["op"] != json!("equal"))
                    .filter_map(|line| line["text"].as_str())
                    .filter(|text| !text.is_empty());
                let removed = if kept_first { &second } else { &first };
                assert_eq!(
                    marked.count(),
                    removed.trim_end().lines().count(),
                    "{base}\n{next}"
                );
            }
        }
    }
}

// 中身を書いたとおりに描く要素は、開始タグのすぐ後ろの改行だけが描かれない
#[test]
fn only_one_line_break_after_the_start_tag_is_not_drawn() {
    let line_break = [json!({"kind": "break", "op": "delete"})];
    for tag in ["textarea", "pre"] {
        let of = |inside: &str| format!("<{tag}>{inside}</{tag}>");
        let named = |inside: &str| format!("<{tag} title=\"x\">{inside}</{tag}>");
        assert_eq!(
            details_content(&of("\na"), &of("a")),
            [] as [Value; 0],
            "{tag}"
        );
        assert_eq!(
            details_content(&named("\na"), &named("a")),
            [] as [Value; 0],
            "{tag}"
        );
        for (old, new) in [
            ("\n\na", "\na"),
            ("\n\na", "a"),
            ("\n\n\na", "\n\na"),
            ("\na\n\nb", "a\nb"),
        ] {
            assert_eq!(
                details_content(&of(old), &of(new)).len(),
                1,
                "{tag} {old:?} {new:?}"
            );
        }
    }
    assert_eq!(
        details_content("<textarea>\n\na</textarea>", "<textarea>\na</textarea>"),
        line_break
    );
    let listing = |inside: &str| format!("<div><listing>{inside}</listing></div>");
    assert_eq!(
        details_content(&listing("\na"), &listing("a")),
        [] as [Value; 0]
    );
    // コメントや、別の要素の開始タグの後ろの改行は描かれる
    for before in [
        "<pre><!-- x -->",
        "<pre>\n<!-- x -->",
        "<pre><code>",
        "<pre><b></b>",
    ] {
        let after = if before.contains("<code>") {
            "</code>"
        } else {
            ""
        };
        let of = |inside: &str| format!("{before}{inside}{after}</pre>");
        assert_eq!(details_content(&of("\na"), &of("a")).len(), 1, "{before}");
    }
}

// 開始タグのすぐ後ろの改行は、文字参照で書いても 1 つだけ描かれない。原文の行の違いは出す
#[test]
fn a_first_line_break_written_as_a_reference_is_not_drawn() {
    let elements = [
        ("<textarea>", "</textarea>"),
        ("<pre>", "</pre>"),
        ("<div><listing>", "</listing></div>"),
    ];
    for (open, close) in elements {
        let of = |inside: &str| format!("{open}{inside}a{close}");
        for line_break in ["&#10;", "&#xA;", "&#x00a;", "&#10"] {
            let same = [
                (line_break.to_string(), String::new()),
                (line_break.to_string(), "\n".to_string()),
                (line_break.repeat(2), format!("\n{line_break}")),
            ];
            for (old, new) in same {
                for (old, new) in [(&old, &new), (&new, &old)] {
                    let parts = details_content(&of(old), &of(new));
                    assert_eq!(parts, [] as [Value; 0], "{open} {old:?} {new:?}");
                }
            }
            for (old, new) in [(2, 0), (2, 1), (3, 2)] {
                let parts =
                    details_content(&of(&line_break.repeat(old)), &of(&line_break.repeat(new)));
                assert_eq!(parts.len(), 1, "{open} {line_break} {old} {new}");
            }
            let quoted = |inside: &str| format!("{M}# R\n> {}\n", of(inside));
            let changed = diff(&quoted(line_break), &quoted(""));
            let details = changed.nodes[0].details.as_ref().expect("原文が変わった");
            assert_eq!(details.lines.len(), 2, "{open} {line_break}");
        }
        // 改行でない文字参照と、続きが別の要素の中にあるもの
        for before in ["&#13;", "&#100;", "&#9;x", "<!-- x -->&#10;"] {
            let parts = details_content(&of(before), &of(""));
            assert!(!parts.is_empty(), "{open} {before}");
        }
    }
}

// 変化の種類の全部。型の読み取りが知っている名前から作るので、種類を足すと増える
fn every_change_kind() -> Vec<ChangeKind> {
    let unknown = serde_json::from_value::<ChangeKind>(json!("?")).expect_err("ない名前");
    let message = unknown.to_string();
    let (_, names) = message.split_once("expected one of ").expect("名前の一覧");
    let names = names.split('`').skip(1).step_by(2);
    names
        .map(|name| serde_json::from_value(json!(name)).expect("種類の名前"))
        .collect()
}

// 同じ名前の兄弟のうち 1 つ目だけが、名前のほかの何か 1 つで違うとき、1 つ目を消したことも足したことも、そのとおりに出る
#[test]
fn a_same_named_sibling_is_told_apart_by_every_kind_of_change() {
    let kinds = every_change_kind();
    assert!(kinds.len() >= 11, "{kinds:?}");
    let mut seen = 0;
    for kind in kinds {
        // 1 つ目と 2 つ目
        let siblings = match kind {
            // 見出しと項目は、同じ親の下に並ばない。表とコードと画像は名前の文字を持たないので、同じ名前にならない
            ChangeKind::NodeKind => None,
            ChangeKind::Content => Some(("- 完了\n\n  続き", "- 完了")),
            ChangeKind::Format => Some(("- *完了*", "- 完了")),
            ChangeKind::Details => Some(("- 完了\n  > 詳細", "- 完了")),
            ChangeKind::Tag => Some(("- 完了 #urgent", "- 完了")),
            ChangeKind::Task => Some(("- [x] 完了", "- [ ] 完了")),
            ChangeKind::Milestone => Some(("- **完了**", "1. **完了**")),
            ChangeKind::Group => Some(("- 完了 %ui", "- 完了")),
            ChangeKind::RefId => Some(("- 完了 $done", "- 完了")),
            ChangeKind::Icon => Some(("- 完了 :ok:", "- 完了")),
            ChangeKind::Fold => Some((
                "- 完了 <!-- markdag: fold -->\n  - 確認",
                "- 完了\n  - 確認",
            )),
        };
        let Some((first, second)) = siblings else {
            continue;
        };
        seen += 1;
        let of = |items: &str| document("icons:\n  ok: ✅", &format!("# R\n\n{items}\n"));
        let changed = diff(&of(first), &of(second));
        let changes = changed.nodes.iter().flat_map(|node| &node.changes);
        assert!(
            changes.into_iter().any(|change| change.kind == kind),
            "{kind:?}: {changed:?}"
        );
        let (both, one) = (of(&format!("{first}\n{second}")), of(second));
        let below = first.matches("\n  - ").count();
        let removed = diff(&both, &one);
        let gone: Vec<u32> = removed.removed.iter().map(|node| node.base_id).collect();
        let expected: Vec<u32> = (2..=2 + below as u32).collect();
        assert_eq!(
            (gone, removed.nodes.len()),
            (expected.clone(), 0),
            "{kind:?}"
        );
        let added = diff(&one, &both);
        let new: Vec<(u32, NodeStatus)> = (added.nodes.iter())
            .map(|node| (node.id, node.status))
            .collect();
        let expected: Vec<(u32, NodeStatus)> = (expected.into_iter())
            .map(|id| (id, NodeStatus::Added))
            .collect();
        assert_eq!((new, added.removed.len()), (expected, 0), "{kind:?}");
    }
    assert_eq!(seen, every_change_kind().len() - 1);
}

// 文字の短い行・項目・段落で 1 つだけを動かすと、それだけが足した分と消えた分になり、ほかは変わらない
#[test]
fn moving_one_short_row_item_or_paragraph_leaves_the_others_alone() {
    // op ごとの文字。かたまりは | で区切る
    let texts = |parts: &Value, op: &str| -> String {
        let parts = parts.as_array().expect("並び").iter();
        let own = parts.filter(|part| part["op"] == op).map(|part| {
            let text = part["text"].as_str().unwrap_or_default().to_string();
            let ends = part["kind"] == "close" && part["of"] != "cell";
            if ends { "|".to_string() } else { text }
        });
        own.collect()
    };
    let table = |head: &str, rows: &[&str]| {
        let columns = head.matches('|').count();
        let rows: String = rows.iter().map(|row| format!("| {row} |\n")).collect();
        let rule = vec!["---"; columns + 1].join(" | ");
        format!("| {head} |\n| {rule} |\n{rows}")
    };
    let head = "項目 | 担当 | 期限";
    let [design, build, test, plan] = [
        "Design | Ann | Mon",
        "Build | Bob | Tue",
        "Test | Cat | Wed",
        "Plan | Zed | Sun",
    ];
    let two = ["設計する | 田中", "実装する | 佐藤", "確認する | 鈴木"];
    let quoted = |lines: &[&str]| -> String {
        let lines = lines.iter().map(|line| format!("  > {line}\n"));
        format!("- 仕様\n{}", lines.collect::<String>())
    };
    // (前, 後, 足した文字, 消えた文字, 変わらない文字)
    let cases = [
        (
            table(head, &[design, build, test]),
            table(head, &[test, design, build]),
            [
                "TestCatWed|",
                "TestCatWed|",
                "項目担当期限|DesignAnnMon|BuildBobTue|",
            ],
        ),
        (
            table(head, &[design, build, test]),
            table(head, &[plan, design, build]),
            [
                "PlanZedSun|",
                "TestCatWed|",
                "項目担当期限|DesignAnnMon|BuildBobTue|",
            ],
        ),
        (
            table("名前 | 担当", &two),
            table("名前 | 担当", &[two[2], two[0], two[1]]),
            [
                "確認する鈴木|",
                "確認する鈴木|",
                "名前担当|設計する田中|実装する佐藤|",
            ],
        ),
        (
            quoted(&["- Design", "- Build", "- Test"]),
            quoted(&["- Test", "- Design", "- Build"]),
            ["Test|", "Test|", "Design|Build|"],
        ),
        (
            quoted(&["Design", "", "Build", "", "Test"]),
            quoted(&["Test", "", "Design", "", "Build"]),
            ["Test|", "Test|", "Design|Build|"],
        ),
    ];
    for (base, next, [inserted, deleted, equal]) in cases {
        let of = |body: &str| format!("{M}# R\n\n{body}");
        for (base, next, inserted, deleted) in [
            (&base, &next, inserted, deleted),
            (&next, &base, deleted, inserted),
        ] {
            let changed = diff(&of(base), &of(next));
            assert_eq!(changed.nodes.len(), 1, "{next}");
            let node = json_of(&changed.nodes[0]);
            let content = match &node["details"] {
                Value::Null => &node["content"],
                details => &details["content"],
            };
            let parts = &content["parts"];
            let read = ["insert", "delete", "equal"].map(|op| texts(parts, op));
            assert_eq!(read, [inserted, deleted, equal], "{next}");
        }
    }
}

// <pre> の中の <br> とかたまりの要素は、コードの行を分ける。本物の改行に置き換えても、描いた行は同じ
#[test]
fn line_breaks_drawn_in_preformatted_text_split_its_lines() {
    let side = |parts: &[Value], skipped: &str| -> Vec<String> {
        let lines = parts.iter().flat_map(|part| part["lines"].as_array());
        (lines.flatten())
            .filter(|line| line["op"] != skipped)
            .map(|line| match line["parts"].as_array() {
                None => line["text"].as_str().expect("文字").to_string(),
                Some(parts) => (parts.iter())
                    .filter(|part| part["op"] != skipped)
                    .map(|part| part["text"].as_str().expect("文字"))
                    .collect(),
            })
            .collect()
    };
    for (written, drawn) in [
        ("開始<br>終了", vec!["開始", "終了"]),
        ("開始<BR/>終了<br>", vec!["開始", "終了"]),
        ("<br>開始<br><br>終了", vec!["", "開始", "", "終了"]),
        ("<code>開始<br>終</code>了", vec!["開始", "終了"]),
        ("<div>開始</div><div>終了</div>", vec!["開始", "終了"]),
        ("開始<p>終了</p>", vec!["開始", "終了"]),
        ("開始<b>終了</b>", vec!["開始終了"]),
        ("開始&lt;br&gt;終了", vec!["開始<br>終了"]),
    ] {
        let of = |inside: &str| format!("<pre>{inside}</pre>");
        // 先頭の改行は描かれないので、もう 1 つ足しておく
        let real = of(&format!("\n{}", drawn.join("\n").replace('<', "&lt;")));
        let parts = details_content(&of(written), &real);
        assert_eq!(parts, [] as [Value; 0], "{written}");
        let parts = details_content(&of(written), &of("別のもの"));
        assert_eq!(side(&parts, "insert"), drawn, "{written}");
        assert_eq!(side(&parts, "delete"), ["別のもの"], "{written}");
    }
    let listing = |inside: &str| format!("<div><listing>{inside}</listing></div>");
    let parts = details_content(&listing("開始<br>終了"), &listing("開始\n終了"));
    assert_eq!(parts, [] as [Value; 0]);
    let quoted = |inside: &str| format!("{M}# R\n\n> <pre>{inside}</pre>\n");
    let changed = diff(&quoted("開始<br>終了"), &quoted("開始終了"));
    let details = json_of(changed.nodes[0].details.as_ref().expect("詳細が変わった"));
    let parts = details["content"]["parts"].as_array().expect("中身");
    assert_eq!(side(parts, "insert"), ["開始", "終了"]);
    assert_eq!(side(parts, "delete"), ["開始終了"]);
    // フェンスのコードに文字として書いた <br> は、文字のまま
    let fence = |inside: &str| format!("{M}# R\n\n```\n{inside}\n```\n");
    let changed = diff(&fence("開始<br>終了"), &fence("開始<br>終了です"));
    let content = json_of(changed.nodes[0].content.as_ref().expect("中身が変わった"));
    let parts = content["parts"].as_array().expect("中身");
    assert_eq!(side(parts, "insert"), ["開始<br>終了"]);
}

// 詳細がないことと、中身が空の詳細は違う
#[test]
fn empty_details_come_and_go_as_an_empty_line() {
    let changed_lines = |base: &str, next: &str| -> Value {
        let changed = diff(base, next);
        let details = changed.nodes.iter().find_map(|node| node.details.as_ref());
        json_of(&details.expect("詳細が変わった").lines)
    };
    let line = |op: &str, text: &str| json!({ "op": op, "text": text });
    for (none, empty, filled) in [
        ("- 仕様\n", "- 仕様\n  >\n", "- 仕様\n  > a\n"),
        (
            "- 仕様\n- x\n",
            "- 仕様\n    > \n- x\n",
            "- 仕様\n    > a\n- x\n",
        ),
        ("## 仕様\n", "## 仕様\n>\n", "## 仕様\n> a\n"),
    ] {
        let changed = |base: &str, next: &str| {
            changed_lines(&format!("{M}# R\n\n{base}"), &format!("{M}# R\n\n{next}"))
        };
        let (added, removed) = (line("insert", ""), line("delete", ""));
        assert_eq!(changed(none, empty), json!([added]), "{none}");
        assert_eq!(changed(empty, none), json!([removed]), "{none}");
        assert_eq!(
            changed(empty, filled),
            json!([removed, line("insert", "a")]),
            "{none}"
        );
        assert_eq!(
            changed(none, filled),
            json!([line("insert", "a")]),
            "{none}"
        );
    }
}

// 詳細の原文の行は、比べるときの解析が詳細に読んだ引用だけから出す。改行の書き方をそろえて読み直した結果は使わない
#[test]
fn quotes_that_were_not_read_as_details_have_no_lines() {
    let lines = |base: &str, next: &str| -> Vec<String> {
        let changed = diff(base, next);
        let details = changed.nodes.iter().find_map(|node| node.details.as_ref());
        (details.iter().flat_map(|details| &details.lines))
            .map(|line| format!("{:?} {}", line.op, line.text))
            .collect()
    };
    let new = format!("{M}# R\n\n> new\n");
    // 改行が \r だけだと、frontmatter を読まないので、詳細もない
    let returns = "---\rmarkdag: {}\r---\r# R\r\r> old\r";
    assert_eq!(lines(returns, &new), ["Insert new"]);
    assert_eq!(lines(&new, returns), ["Delete new"]);
    // 本文だけが \r のものは詳細を読む。行は \r でも分かれるので、詳細のところだけを出す
    for base in [
        format!("{M}# R\r\r> old\r"),
        format!("{M}# R\r> old"),
        format!("{M}# R\n\r> old\n\r## A\r\r> other\n"),
        "---\r\nmarkdag: {}\r\n---\r\n# R\r\r> old\r\n".to_string(),
        format!("{M}- z\r- R\r    > old\r- y\r"),
        // frontmatter の値の中にも \r があるもの
        "---\na: 'x\r  y'\nmarkdag: {}\n---\n# R\r\r> old\r".to_string(),
    ] {
        let next = base.replace("> old", "> new");
        assert_eq!(
            lines(&base, &next),
            ["Delete old", "Insert new"],
            "{base:?}"
        );
    }
    // \r のドキュメントの、詳細でない引用
    let plain = format!("{M}# R\r\r段落\r\r> old\r");
    let next = plain.replace("> old", "> new");
    assert_eq!(lines(&plain, &next), [] as [&str; 0]);
}

// 属性の値では、セミコロンのない文字参照のあとに = か英数字が続けば、そのままの文字
#[test]
fn image_addresses_read_references_as_attributes() {
    let sources = |url: &str| -> Vec<Value> {
        let image = |value: &str| {
            format!(
                "<img src=\"{}\" alt=\"{}\">",
                url.replace('@', value),
                url.replace('@', value)
            )
        };
        let parts = details_content(&image("5"), &image("6"));
        for part in &parts {
            assert_eq!(part["src"], part["alt"]);
        }
        parts.iter().map(|part| part["src"].clone()).collect()
    };
    for (url, read) in [
        ("/c?x=1&lt=@", "/c?x=1&lt=@"),
        ("/c?x=1&amp=@", "/c?x=1&amp=@"),
        ("/c?x=1&lt@", "/c?x=1&lt@"),
        ("/c?x=1&ltd=@", "/c?x=1&ltd=@"),
        ("/c?x=1&notit;=@", "/c?x=1&notit;=@"),
        ("/c?x=1&lt;=@", "/c?x=1<=@"),
        ("/c?x=1&lt-@", "/c?x=1<-@"),
        ("/c?x=@&lt", "/c?x=@<"),
        ("/c?x=1&#38y=@", "/c?x=1&y=@"),
    ] {
        let expected = ["5", "6"].map(|value| json!(read.replace('@', value)));
        assert_eq!(sources(url), expected, "{url}");
    }
    // 本文では、続く文字によらず読む
    let text = details_content("1&lt=5", "1&lt=6");
    assert!(
        text.iter()
            .all(|part| !part["text"].as_str().unwrap_or_default().contains("&lt"))
    );
}

// 語の長さで見分け方を変えない。どの長さの語でも、一番近いもののうち一番上のものと組になる
#[test]
fn a_long_word_pairs_with_the_nearest_whatever_its_length() {
    for length in [1, 31, 63, 64, 65, 127, 128, 200] {
        let word = "q".repeat(length);
        let item = |end: &str| format!("- {word}{end} 画面の入力エラーを検証する手順\n");
        let base = format!("{M}# R\n\n{}", item(""));
        for ends in [&["a", "b", "c", "d"][..], &["a", "b", "c", "d", "e"]] {
            let items: String = ends.iter().map(|end| item(end)).collect();
            let diff = diff(&base, &format!("{M}# R\n\n{items}"));
            assert_eq!(diff.matches[1], (2, 2), "{length} {}", ends.len());
        }
    }
}

// 同じ点数の相手がいくつもあれば、途中の相手を先に取られていても、一番上のものが組になる
#[test]
fn the_topmost_of_equally_similar_nodes_is_chosen() {
    let base = "# R\n\n## A\n\n- 設計\n- 設計前に\n\n## B\n";
    for others in 1..8 {
        let others = "- 設計後\n".repeat(others);
        let next = format!("# R\n\n## A\n\n## B\n\n- 設計後\n- 設計前\n{others}");
        let diff = diff(base, &next);
        assert!(diff.matches.contains(&(3, 4)), "{:?}", diff.matches);
        assert!(diff.matches.contains(&(4, 5)), "{:?}", diff.matches);
    }
}

// どの組も同じ点数になる、同じ名前の項目が 1,000 個動いても、上から順に全部が組になる
#[test]
fn many_items_with_the_same_name_move_together() {
    let turned = [["検証", "本番"], ["本番", "検証"]]
        .map(|[from, to]| format!("{from}の環境で入力エラー時の記録の転送先を{to}に変更する"));
    for (base, next) in [
        ("確認", "確認"),
        ("設計", "設計後"),
        ("", ""),
        (&turned[0], &turned[1]),
    ] {
        let items = |name: &str| format!("- {name} #todo\n").repeat(1_000);
        let before = format!("{M}# R\n\n## A\n\n{}\n## B\n", items(base));
        let after = format!("{M}# R\n\n## A\n\n## B\n\n{}", items(next));
        let diff = diff(&before, &after);
        assert_eq!(counts(&diff), [0, 0, 0, 1_000], "{base}");
        assert!(!diff.limited, "{base}");
        // 後の見出し 3 つに続く項目は、前の順のまま組になる
        assert!(diff.matches[3..].is_sorted_by(|a, b| a.0 < b.0), "{base}");
    }
}

// 名前も本体もない項目が動いたことは、まわりの項目の数で見落とさない
#[test]
fn nameless_items_move_whatever_the_number_of_items_around_them() {
    let base = format!("{M}# R\n## A\n- #todo\n- #todo\n## B\n");
    for others in ["", "- x\n", "- x\n- y\n", "- x\n- y\n- z\n"] {
        let next = format!("{M}# R\n## A\n## B\n- #todo\n- #todo\n{others}");
        let added = others.lines().count() as u32;
        assert_eq!(counts(&diff(&base, &next)), [added, 0, 0, 2], "{others:?}");
    }
}

// 枝ごと改名して動かしたとき、中のノードが枝の頭の相手を取らない
#[test]
fn the_head_of_a_moved_branch_finds_its_partner_first() {
    let base = format!(
        "{M}# R\n\n## Left\n\n### Publish reportX\n\n#### Publish reporte\n\n- Shared\n\n\
         #### Shared\n\n## Right\n"
    );
    let next = format!(
        "{M}# R\n\n## Left\n\n## Right\n\n### Publish reportes\n\n#### Unrelated\n\n- Shared\n\n\
         #### Shared\n"
    );
    assert_eq!(counts(&diff(&base, &next)), [0, 0, 1, 1]);
}

// とても長い語の並びは、見た文字の量で打ち切る
#[test]
fn long_words_count_by_the_characters_read() {
    let compared = |letters: usize, count: usize| {
        let items = |mark: char| -> String {
            (0..count)
                .map(|at| format!("- {}{mark}{at:03}\n", "q".repeat(letters)))
                .collect()
        };
        diff(
            &format!("# R\n\n## A\n\n{}\n## B\n", items('X')),
            &format!("# R\n\n## A\n\n## B\n\n{}", items('Y')),
        )
    };
    let within = compared(4_000, 100);
    assert_eq!(counts(&within), [0, 0, 0, 100]);
    assert!(!within.limited);
    // 上限まで計算するので、最適化しないビルドでは時間がかかる
    if !cfg!(debug_assertions) {
        assert!(compared(12_000, 700).limited);
    }
}

// 似ている度合いは、名前の長さで数え方を変えない (語の数がいちばん多い並びをとる)
#[test]
fn similarity_does_not_change_with_the_length_of_the_name() {
    let word = "a".repeat(300);
    for (count, expected) in [
        (255, [1, 1, 0, 0]),
        (256, [1, 1, 0, 0]),
        (299, [1, 1, 0, 0]),
        (300, [0, 0, 1, 0]),
        (1_500, [0, 0, 1, 0]),
    ] {
        let rest = "あ".repeat(count);
        let turned = diff(
            &format!("# R\n\n- {word}{rest}\n"),
            &format!("# R\n\n- {rest}{word}\n"),
        );
        assert_eq!(counts(&turned), expected, "{count}");
        assert!(!turned.limited, "{count}");
    }
}

// ---- 中身 ----

#[test]
fn marks_inside_a_word_are_only_a_change_of_format() {
    let changed = diff(&format!("{M}# hello"), &format!("{M}# he**ll**o"));
    assert_eq!(counts(&changed), [0, 0, 1, 0]);
    let node = json_of(&changed.nodes[0]);
    assert_eq!(node["content"], Value::Null);
    assert_eq!(
        node["format"],
        json!({ "from": "hello", "to": "he<strong>ll</strong>o" })
    );
}

#[test]
fn details_that_read_the_same_carry_their_html() {
    let of = |target: &str| format!("{M}# R\n> [abc][go]\n\n[go]: {target}\n");
    let details = |base: &str, next: &str| {
        let changed = diff(base, next);
        assert_eq!(counts(&changed), [0, 0, 1, 0]);
        let node = json_of(&changed.nodes[0]);
        assert_eq!(
            node["changes"],
            json!([{ "kind": "details", "surface": "details" }])
        );
        node["details"].clone()
    };
    let linked = details(&of("/old"), &of("/new"));
    let format = &linked["format"];
    let html = |target: &str| format!("<a href=\"{target}\">abc</a>");
    assert!(format["from"].as_str().expect("前").contains(&html("/old")));
    assert!(format["to"].as_str().expect("後").contains(&html("/new")));
    // 描いた文字も違えば、入れない
    let text = details(&format!("{M}# R\n> a\n"), &format!("{M}# R\n> **b**\n"));
    assert_eq!(text.get("format"), None);
}

// 画面に出る違いは、属性の値や、タグとして読まない文字の中にあっても、差分に出る
#[test]
fn changes_inside_values_and_raw_text_are_found() {
    let details = |html: &str| format!("{M}# R\n> {html}\n");
    let changed = |base: &str, next: &str| {
        let diff = diff(&details(base), &details(next));
        assert_eq!(diff.summary.changed, 1, "{base}");
        json_of(&diff.nodes[0].details)
    };
    let image = |color: &str| format!("<img src=\"/a.png\" alt='tag data-lines=\"{color}\"'>");
    changed(&image("red"), &image("blue"));
    let field = |text: &str| format!("<textarea>{text}</textarea>");
    let blanks = changed(&field("a  b"), &field("a b"));
    let parts = blanks["content"]["parts"].as_array().expect("中身の差分");
    let blank = |op: &str, text: &str| json!({ "kind": "text", "op": op, "text": text });
    assert!(parts.contains(&blank("delete", "  ")), "{parts:?}");
    assert!(parts.contains(&blank("insert", " ")), "{parts:?}");
    changed(&field("<b>Old</b>"), &field("<b>New</b>"));
    changed(
        "<style>p{color:red}</style>",
        "<style>p{color:blue}</style>",
    );
}

#[test]
fn an_omitted_end_tag_inside_a_closed_element_is_only_format() {
    let details = |html: &str| format!("{M}# R\n> {html}\n");
    let omitted = details("<dialog open><p>one</dialog>two");
    let written = details("<dialog open><p>one</p></dialog>two");
    let changes = json_of(&diff(&omitted, &written).nodes);
    let changes = changes[0]["details"].clone();
    let parts = changes["content"]["parts"]
        .as_array()
        .expect("並び")
        .clone();
    assert!(
        parts.iter().all(|part| part["op"] == json!("equal")),
        "{parts:?}"
    );
    assert!(changes["format"].is_object(), "{changes}");
}

#[test]
fn list_items_without_end_tags_stay_siblings() {
    let details = |item: &str| format!("{M}# R\n> <ul><li>First<li>{item}</ul>\n");
    let written = |item: &str| format!("{M}# R\n> <ul><li>First</li><li>{item}</li></ul>\n");
    let content = |base: &str, next: &str| {
        let node = json_of(&diff(base, next).nodes[0]);
        node["details"]["content"].clone()
    };
    let parts = content(&details("Old"), &details("New"));
    assert_eq!(parts, content(&written("Old"), &written("New")));
    let kinds: Vec<&str> = (parts["parts"].as_array().expect("並び").iter())
        .map(|part| part["kind"].as_str().expect("種類"))
        .collect();
    assert_eq!(
        kinds,
        ["open", "text", "close", "open", "text", "text", "close"]
    );
}

// ---- 入口 ----

fn samples() -> Vec<String> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut pending = vec![root.join("docs/examples"), root.join("testdata")];
    let mut found = Vec::new();
    while let Some(directory) = pending.pop() {
        for entry in std::fs::read_dir(directory).expect("ディレクトリを読める") {
            let path = entry.expect("項目を読める").path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|extension| extension == "md") {
                found.push(path);
            }
        }
    }
    found.sort();
    found
        .iter()
        .map(|path| std::fs::read_to_string(path).expect("読める"))
        .collect()
}

#[test]
fn the_same_document_has_no_difference() {
    for source in samples() {
        let document = input(&source);
        let compared = compare(&document, &document);
        let diff = &compared.diff;
        assert!(!diff.source_changed);
        assert_nothing_changed(diff);
        let nodes = compared.next.parsed.nodes.len();
        assert_eq!(diff.matches.len(), nodes);
        assert!(diff.matches.iter().all(|(base, next)| base == next));
        assert_eq!(
            diff.relations.unchanged as usize,
            compared.next.model.relations.len()
        );
        assert_eq!(compared.base, compared.next);
    }
}

#[test]
fn differences_outside_the_diagram_only_mark_the_source() {
    for (base, next) in [
        ("# R\n\n- a\n", "# R\n\n- a  \n"),
        ("# R\n\n段落\n\n- a\n", "# R\n\n別の段落\n\n- a\n"),
        ("# R\n\n- a\n", "# R\r\n\r\n- a\r\n"),
        ("# R\n\n- a\n", "# R\n\n* a\n"),
    ] {
        let diff = diff(base, next);
        assert!(diff.source_changed, "{next:?}");
        assert_nothing_changed(&diff);
    }
}

// 名前のない項目、リストだけの項目、項目が空のリストと、その入れ子。リストの入れ物が、入れ物の中に続く
const ODD_LISTS: &[&str] = &[
    "",
    "# R\n",
    "# R\n\n- - a\n  - b\n- - c\n  - d\n\n1. e\n2. f\n",
    "# R\n\n-\n  - a\n  - b\n-\n  - c\n  - d\n\n1. e\n2. f\n",
    "# R\n\n-\n- a\n-\n\n1.\n2. b\n",
    "# R\n\n- - - a\n    - b\n  - c\n- d\n\n1. - e\n   - f\n2. g\n",
    "# R\n\n- -\n  -\n- - -\n    -\n  -\n\n1. -\n   -\n2. x\n",
    "# R\n\n- -\n\n1. -\n",
    "- - a\n  - b\n- - c\n  - d\n",
    "- -\n  -\n- -\n  -\n",
    "-\n",
    "- - ```\n    x\n    ```\n  - ![i](i.png)\n-\n  1. a\n  2. b\n\n  - c\n",
    "## A\n\n- - a\n  - b\n-\n\n## B\n\n1. 1. a\n   2. b\n2.\n",
    "## B\n\n- - b\n  - a\n- a\n\n1. 1. c\n   2. d\n2. - a\n   - b\n",
    "# R\n\n- a\n- b\n\n1. gone\n\n- c\n- d\n\n1. e\n2. f\n",
    "# R\n\n-\n  - a\n\n  1. b\n  2. c\n- d\n\n1. -\n   - e\n   - f\n\n   1. g\n   2. h\n2. x\n",
    "3. x\n  - \n    -  #owner:alice\n  - [ ] y\n",
    "3. x\n  - [x] \n  - [ ] y\n",
    // 1 つのリストと、それを 2 つに分けたもの、項目を名前のない項目で包んだもの
    "# R\n\n- a\n- b\n- c\n- d\n- e\n\n1. f\n2. g\n",
    "# R\n\n- a\n- b\n\n* c\n* d\n* e\n\n1. f\n2. g\n",
    "# R\n\n- a\n-\n  - b\n- c\n- - d\n  - x\n- e\n\n1. f\n2. g\n",
    "# R\n\n- - a\n  - x\n- - e\n  - y\n\n1. f\n2. g\n",
    "# R\n\n- a\n- x\n\n1. f\n2. g\n",
    "# R\n\n- e\n- x\n\n1. f\n2. g\n",
];

fn odd_lists() -> Vec<String> {
    (ODD_LISTS.iter())
        .flat_map(|body| {
            [
                (*body).to_string(),
                format!("---\nmarkdag: {{}}\n---\n{body}"),
            ]
        })
        .collect()
}

// どのノードも、組になる・消えた・足したのどれか 1 つに入り、残像の場所が後の図か、ほかの残像を指すこと
fn assert_every_node_has_its_place(compared: &Comparison) {
    let diff = &compared.diff;
    let added = (diff.nodes.iter()).filter(|node| node.status == NodeStatus::Added);
    let (base, next) = (&compared.base.parsed.nodes, &compared.next.parsed.nodes);
    assert_eq!(diff.matches.len() + diff.removed.len(), base.len());
    assert_eq!(diff.matches.len() + added.count(), next.len());

    let moved = (diff.nodes.iter())
        .filter_map(|node| Some((node.base_id?, &node.moved.as_ref()?.from, true)));
    let ghosts: Vec<_> = (diff.removed.iter())
        .map(|node| (node.base_id, &node.at, node.counted))
        .chain(moved)
        .collect();
    let mut spots = HashSet::new();
    for (id, place, counted) in &ghosts {
        let end =
            |node: &Option<NodeRef>| node.as_ref().map(|node| (node.side == Side::Base, node.id));
        for (is_base, id) in [&place.parent, &place.after].into_iter().filter_map(end) {
            if is_base {
                assert!(ghosts.iter().any(|ghost| ghost.0 == id), "{id}");
            } else {
                assert!((1..=next.len()).contains(&(id as usize)), "{id}");
            }
        }
        if let Some((is_base, after)) = end(&place.after) {
            let parent = if is_base {
                let ghost = ghosts.iter().find(|ghost| ghost.0 == after);
                ghost.and_then(|ghost| end(&ghost.1.parent))
            } else {
                next[after as usize - 1]
                    .parent
                    .map(|parent| (false, parent))
            };
            assert_eq!(parent, end(&place.parent), "{id}");
        }
        let spot = (end(&place.parent), end(&place.after));
        assert!(!counted || spots.insert(spot), "{id}: {spot:?}");
    }
}

// 図を先頭から読んだ順。残像を after の後ろに差し込む (名前のない入れ物の残像は並びに入れない)
fn reading_order(compared: &Comparison) -> HashMap<(Side, u32), usize> {
    type End = (Side, u32);
    let end = |node: &Option<NodeRef>| node.as_ref().map(|node| (node.side, node.id));
    let diff = &compared.diff;
    let moved = (diff.nodes.iter()).filter_map(|node| Some((node.base_id?, node.moved.as_ref()?)));
    let ghosts = (diff.removed.iter())
        .filter(|node| node.counted)
        .map(|node| (node.base_id, &node.at))
        .chain(moved.map(|(id, moved)| (id, &moved.from)));
    let ghost_after: HashMap<(Option<End>, Option<End>), u32> = ghosts
        .map(|(id, place)| ((end(&place.parent), end(&place.after)), id))
        .collect();
    let mut children: HashMap<Option<End>, Vec<End>> = HashMap::new();
    for node in &compared.next.parsed.nodes {
        let parent = node.parent.map(|parent| (Side::Next, parent));
        let siblings = children.entry(parent).or_default();
        siblings.push((Side::Next, node.id));
    }
    let mut order = HashMap::new();
    let mut open: Vec<Option<End>> = vec![None];
    while let Some(parent) = open.pop() {
        if let Some(own) = parent {
            order.insert(own, order.len());
        }
        let drawn = children.remove(&parent).unwrap_or_default();
        let mut siblings = Vec::new();
        for start in std::iter::once(None).chain(drawn.into_iter().map(Some)) {
            siblings.extend(start);
            let mut last = start;
            while let Some(&ghost) = ghost_after.get(&(parent, last)) {
                last = Some((Side::Base, ghost));
                siblings.extend(last);
            }
        }
        open.extend(siblings.into_iter().rev().map(Some));
    }
    order
}

// 残像を差し込んで先頭から読むと、前に同じ親の下にあったノードが、前の順のまま並ぶこと (動いたノードは元の場所の残像で見る)。
// containers は前のドキュメントの入れ物の番号
fn assert_ghosts_keep_the_order(compared: &Comparison, containers: &HashSet<u32>, context: &str) {
    let diff = &compared.diff;
    let moved: HashSet<u32> = (diff.nodes.iter())
        .filter(|node| node.moved.is_some())
        .filter_map(|node| node.base_id)
        .collect();
    let kept: HashMap<u32, u32> = (diff.matches.iter().copied())
        .filter(|(id, _)| !moved.contains(id))
        .collect();
    let order = reading_order(compared);
    let nodes = &compared.base.parsed.nodes;
    let mut last: HashMap<Option<u32>, usize> = HashMap::new();
    for node in nodes.iter().filter(|node| !containers.contains(&node.id)) {
        let mut parent = node.parent;
        while let Some(list) = parent.filter(|parent| containers.contains(parent)) {
            parent = nodes[list as usize - 1].parent;
        }
        let shown = match kept.get(&node.id) {
            Some(&id) => (Side::Next, id),
            None => (Side::Base, node.id),
        };
        let place = *(order.get(&shown)).unwrap_or_else(|| panic!("{shown:?} がない {context}"));
        if let Some(before) = last.insert(parent, place) {
            assert!(before < place, "前の {} 番の順が違う {context}", node.id);
        }
    }
}

// 入れ物 (リストの入れ物と、行を持たないルート) の番号
fn containers_of(source: &str) -> HashSet<u32> {
    // 入れ物のないドキュメントと比べれば、前の入れ物は全部消えたものになる
    let removed = diff(source, "# R\n").removed;
    let containers = (removed.iter())
        .filter(|node| matches!(node.kind, NodeKind::List | NodeKind::Root))
        .map(|node| node.base_id);
    containers.collect()
}

// 入れ物の中に入れ物があると、残像は、手前とあとの残ったノードが両方入っている一番内側の入れ物に置く
#[test]
fn ghosts_between_nested_lists_stay_inside_them() {
    let base = format!(
        "{M}# R

- a
- b

1. gone

- c
- d

1. e
2. f
"
    );
    let next = format!(
        "{M}# R

-
  - a
  - b
-
  - c
  - d

1. e
2. f
"
    );
    let compared = compare(&input(&base), &input(&next));
    let gone = json_of(&compared.diff.removed);
    let gone = (gone.as_array().expect("並び").iter())
        .find(|node| node["label"] == json!("gone"))
        .expect("消えた");
    let ids = |end: &str| {
        (
            gone["at"][end]["side"].clone(),
            gone["at"][end]["id"].clone(),
        )
    };
    assert_eq!(ids("parent"), (json!("next"), json!(2)));
    assert_eq!(ids("after"), (json!("next"), json!(3)));
    let nodes = (compared.next.parsed.nodes.iter())
        .map(|node| NodeParent {
            id: node.id,
            parent: node.parent,
        })
        .collect();
    let closed = visible_diff(
        &CountedDiff::from(&compared.diff),
        &DiffVisibility {
            nodes,
            folded: vec![2],
            ..DiffVisibility::default()
        },
    );
    assert_eq!((closed.closed[0].id, closed.closed[0].removed), (2, 1));
}

#[test]
fn lists_directly_inside_list_items_are_compared() {
    for source in odd_lists() {
        for next in [format!("{source}\n"), format!("{source}\n\n")] {
            let compared = compare(&input(&source), &input(&next));
            assert_nothing_changed(&compared.diff);
            let same = (1..=compared.base.parsed.nodes.len() as u32).map(|id| (id, id));
            assert_eq!(
                compared.diff.matches,
                same.collect::<Vec<_>>(),
                "{source:?}"
            );
        }
    }
    // 入れ物の中の入れ物ごと消えても、線の端点になる場所を持つ
    let gone = diff(ODD_LISTS[3], "# R\n");
    let places = json_of(&gone.removed);
    assert_eq!(gone.summary.removed, 6);
    assert_eq!(gone.removed.len(), 10);
    for node in places.as_array().expect("並び") {
        assert_eq!(node["at"]["parent"]["label"], json!("R"), "{node}");
    }
}

#[test]
fn any_pair_of_documents_can_be_compared() {
    let samples = samples();
    let samples = samples.iter().map(String::as_str);
    let neighbors = samples.clone().zip(samples.skip(1));
    let odd = ODD_LISTS.iter().copied();
    let odd_pairs = odd
        .clone()
        .flat_map(|base| odd.clone().map(move |next| (base, next)));
    let mut containers: HashMap<&str, HashSet<u32>> = HashMap::new();
    for (base, next) in neighbors.chain(odd_pairs) {
        let context = format!("{base:?} → {next:?}");
        let lists = (containers.entry(base)).or_insert_with(|| containers_of(base));
        let (base, next) = (input(base), input(next));
        let compared = compare(&base, &next);
        let diff = &compared.diff;
        assert_every_node_has_its_place(&compared);
        assert_ghosts_keep_the_order(&compared, lists, &context);
        // 線の数は、残った・足した・種類の変わった・消したの合計と合う
        let relations = &diff.relations;
        let kept = relations.unchanged as usize + relations.changed.len();
        assert_eq!(
            compared.next.model.relations.len(),
            kept + relations.added.len()
        );
        assert_eq!(
            compared.base.model.relations.len(),
            kept + relations.removed.len()
        );
        // 出した JSON から、見えている分を数えるのに使う欄を読んでも、同じになる
        let text = serde_json::to_string(diff).expect("JSON にできる");
        let read: CountedDiff = serde_json::from_str(&text).expect("読める");
        assert_eq!(read, CountedDiff::from(diff));
    }
}

#[test]
fn deep_nesting_and_strange_sources_do_not_panic() {
    // debug のビルドは 1 段あたりのスタックが大きいので、大きなスタックのスレッドで回す
    let run = std::thread::Builder::new()
        .stack_size(256 << 20)
        .spawn(compare_deep_and_strange);
    run.expect("スレッドを作れる").join().expect("panic しない");
}

fn compare_deep_and_strange() {
    let deep: String = (0..700)
        .map(|depth| format!("{}- a{depth}\n", "  ".repeat(depth)))
        .collect();
    let quoted = format!("- a\n{}x\n", "> ".repeat(800));
    for source in [
        &deep,
        &quoted,
        "\u{feff}---\ntitle: x\n---\n# R\n",
        "---\n",
        "\0",
        "\r\r- a\r",
    ] {
        let _ = diff(source, "# R\n\n- a0\n");
        let _ = diff("# R\n\n- a0\n", source);
    }
    // 入れ物の中に入れ物が 200 段続くもの
    let indent = |depth: usize| "  ".repeat(depth);
    let starts: String = (0..200).map(|at| format!("{}-\n", indent(at))).collect();
    let ends: String = (0..200)
        .rev()
        .map(|at| format!("{}- b{at}\n", indent(at)))
        .collect();
    let nested = format!("{starts}{}- a\n{}- c\n{ends}", indent(200), indent(200));
    let compared = compare(&input(&nested), &input(&format!("{nested}\n")));
    assert_nothing_changed(&compared.diff);
    let nodes = compared.base.parsed.nodes.len();
    assert_eq!((nodes, compared.diff.matches.len()), (403, 403));
}

// JavaScript の境界は、欄が 1 つで印に似たキーの写像を `$object` に包んで送る。利用者のキーのまま比べられるように、読むときに外れること
#[test]
fn keys_that_look_like_marks_are_read_as_written() {
    let input: DiffInput = serde_json::from_str(
        r#"{"source":"","types":{"$object":[["$number",1]]},"icons":{"$object":[["$object",{}]]},"logos":{"$object":[["$undefined","<svg/>"]]}}"#,
    )
    .expect("読める");
    let keys = |found: Vec<&String>| found.into_iter().cloned().collect::<Vec<_>>();
    assert_eq!(
        keys(input.types.iter().flatten().map(|(key, _)| key).collect()),
        ["$number"]
    );
    assert_eq!(
        keys(input.icons.iter().flatten().map(|(key, _)| key).collect()),
        ["$object"]
    );
    assert_eq!(
        keys(input.logos.iter().flatten().map(|(key, _)| key).collect()),
        ["$undefined"]
    );
    let empty: DiffInput = serde_json::from_str(r#"{"source":"","types":null}"#).expect("読める");
    assert_eq!(empty, DiffInput::default());
}

// 兄弟が count 個並ぶドキュメント
fn siblings(count: usize, item: impl Fn(usize) -> String) -> DiffInput {
    let items: String = (0..count).map(|at| format!("- {}\n", item(at))).collect();
    input(&format!("# R\n\n{items}"))
}

// 大きな並びでも、計算の量の上限の中で終わる。上限を超えたら limited で知らせ、差分は食い違わない
#[test]
fn thousands_of_siblings_are_compared_within_the_limits() {
    let count = 5_000;
    let work = |at: usize| format!("画面 {at} を作る");
    let reworked = |at: usize| format!("画面 {} を作り直す", at + count);
    let base = siblings(count, work);
    // (後のドキュメント、上限を超えるか、[足した, 消えた, 動いた])
    let cases = [
        (
            siblings(count, |at| format!("harbor {at}")),
            false,
            [5_000, 5_000, 0],
        ),
        (
            siblings(count, |at| work(count - 1 - at)),
            false,
            [0, 0, 4_999],
        ),
        (
            siblings(count, |at| {
                if at % (count - 1) == 0 {
                    format!("harbor {at}")
                } else {
                    work(at)
                }
            }),
            false,
            [2, 2, 0],
        ),
    ];
    for (next, limited, counts) in &cases {
        let diff = diff_documents(&base, next);
        let summary = diff.summary;
        assert_eq!(diff.limited, *limited);
        assert_eq!([summary.added, summary.removed, summary.moved], *counts);
    }

    let same = |extra: &str| input(&format!("# R\n\n{extra}{}", "- 確認\n".repeat(count)));
    let diff = diff_documents(&same(""), &same("- 頭\n"));
    assert!(!diff.limited);
    assert_eq!((diff.summary.added, diff.summary.removed), (1, 0));

    // 似たものが多すぎるときだけ、途中で探すのをやめて知らせる。1,000 個なら最後まで探す。
    // 上限まで計算するので、最適化しないビルドでは時間がかかる
    if cfg!(debug_assertions) {
        return;
    }
    assert!(!diff_documents(&siblings(1_000, work), &siblings(1_000, reworked)).limited);
    let coarse = diff_documents(&base, &siblings(count, reworked));
    assert!(coarse.limited);
    assert_eq!(coarse.matches.len() + coarse.removed.len(), count + 1);
    assert_eq!(
        coarse.matches.len() + coarse.summary.added as usize,
        count + 1
    );
}

#[test]
fn a_long_frontmatter_list_is_compared_within_the_limits() {
    let list = |value: &dyn Fn(usize) -> String| {
        let items: String = (0..5_000)
            .map(|at| format!("    - {}\n", value(at)))
            .collect();
        input(&format!("---\nitems:\n{items}---\n# R\n"))
    };
    let base = list(&|at| format!("a{at}"));
    let changes = |next: &DiffInput| {
        let diff = diff_documents(&base, next);
        assert!(!diff.limited);
        diff.frontmatter.len()
    };
    assert_eq!(changes(&list(&|at| format!("b{at}"))), 10_000);
    assert_eq!(changes(&list(&|at| format!("a{}", 4_999 - at))), 9_998);
    assert_eq!(
        changes(&list(&|at| if at % 4_999 == 0 {
            format!("b{at}")
        } else {
            format!("a{at}")
        })),
        4
    );
}
