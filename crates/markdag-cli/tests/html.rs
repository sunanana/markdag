// markdag html <file> [-o out.html] の結合試験。ページを開くブラウザは使わず、焼き込んだランタイムと
// 埋めた素材 (<script id="markdag-data"> の JSON) を文字列として確かめる。
// 前提: バイナリは dist/markdag.core.iife.js と dist/style.css を include_str! で焼き込む。build.rs はこれらがないと
// 「先に npm run build (まとめて npm run build:cli)」の文面でビルドを止めるので、この試験の前に dist を作っておく。
mod common;

use std::fs;

use common::{markdag, repo_root, write};
use predicates::prelude::*;
use predicates::str::contains;
use serde_json::{Value, json};

const DATA_OPEN: &str = "<script id=\"markdag-data\" type=\"application/json\">";

// 焼き込んだ core の IIFE の先頭 (ビルドのたびに中身は変わるので、今の dist の先頭を読んで比べる)
fn runtime_head() -> String {
    let runtime = fs::read_to_string(repo_root().join("dist/markdag.core.iife.js"))
        .expect("dist/markdag.core.iife.js がある (npm run build のあと)");
    runtime.chars().take(200).collect()
}

fn embedded_data(html: &str) -> Value {
    let start = html.find(DATA_OPEN).expect("素材の script がある") + DATA_OPEN.len();
    let end = start + html[start..].find("</script>").expect("script が閉じる");
    serde_json::from_str(&html[start..end]).expect("素材は JSON")
}

fn keys(value: &Value) -> Vec<&str> {
    value
        .as_object()
        .expect("オブジェクト")
        .keys()
        .map(String::as_str)
        .collect()
}

fn html_to_stdout(path: &str) -> String {
    let output = markdag()
        .args(["html", path])
        .assert()
        .code(0)
        .get_output()
        .stdout
        .clone();
    String::from_utf8(output).expect("UTF-8")
}

#[test]
fn output_file_has_the_baked_runtime_style_and_embedded_data() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let out = dir.path().join("notation.html");
    markdag()
        .args(["html", "docs/examples/notation.md", "-o"])
        .arg(&out)
        .assert()
        .code(0)
        .stdout("")
        .stderr("");
    let html = fs::read_to_string(&out).expect("書き出したファイルがある");
    assert!(html.starts_with("<!doctype html>\n"));
    assert!(html.contains(&runtime_head()), "core の IIFE を焼き込む");
    let style =
        fs::read_to_string(repo_root().join("dist/style.css")).expect("dist/style.css がある");
    assert!(style.contains(".mdag-viewport"), "図の規則がある");
    assert!(
        html.contains(&format!("<style>\n{style}")),
        "style.css を焼き込む"
    );
    assert!(!html.contains("<script src="), "外のスクリプトを読まない");

    let data = embedded_data(&html);
    assert_eq!(keys(&data), ["parsed", "source"]);
    let source = fs::read_to_string(repo_root().join("docs/examples/notation.md")).expect("読める");
    assert_eq!(data["source"], json!(source));
    assert_eq!(data["parsed"]["nodes"].as_array().map(Vec::len), Some(19));
}

#[test]
fn without_output_the_page_goes_to_stdout_unchanged() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let out = dir.path().join("x.html");
    markdag()
        .args(["html", "docs/examples/notation.md", "--output"])
        .arg(&out)
        .assert()
        .code(0);
    let written = fs::read_to_string(&out).expect("読める");
    assert_eq!(html_to_stdout("docs/examples/notation.md"), written);
}

#[test]
fn javascript_hooks_are_embedded_as_source() {
    let html = html_to_stdout("docs/examples/hooks.md");
    let data = embedded_data(&html);
    assert_eq!(keys(&data), ["parsed", "source", "hookScripts"]);
    let source =
        fs::read_to_string(repo_root().join("docs/examples/task-guard.hooks.js")).expect("読める");
    assert_eq!(
        data["hookScripts"],
        json!({ "./task-guard.hooks.js": source })
    );
}

#[test]
fn types_are_embedded_when_the_document_refers_to_them() {
    let data = embedded_data(&html_to_stdout("testdata/judge/corpus/fx-typed.md"));
    assert_eq!(keys(&data), ["parsed", "source", "types"]);
    assert_eq!(keys(&data["types"]), ["./types.yaml"]);
    assert!(data["types"]["./types.yaml"].is_object());
}

#[test]
fn typescript_and_unreadable_hooks_are_skipped_with_a_note_on_stderr() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    write(
        dir.path(),
        "hooks/ok.js",
        "export function decorateNode() {}\n",
    );
    let doc = write(
        dir.path(),
        "doc.md",
        "---\nmarkdag:\n    hooks:\n        $ref: [./hooks/guard.ts, ./hooks/ok.js, ./hooks/none.js]\n---\n# a\n",
    );
    let output = markdag()
        .arg("html")
        .arg(&doc)
        .assert()
        .code(0)
        .stderr(
            contains("./hooks/guard.ts")
                .and(contains("./hooks/none.js"))
                .and(contains("./hooks/ok.js").not()),
        )
        .get_output()
        .stdout
        .clone();
    let data = embedded_data(&String::from_utf8(output).expect("UTF-8"));
    assert_eq!(
        data["hookScripts"],
        json!({ "./hooks/ok.js": "export function decorateNode() {}\n" })
    );
}

#[test]
fn a_missing_input_or_an_unwritable_output_exits_2() {
    markdag()
        .args(["html", "no-such-document.md"])
        .assert()
        .code(2)
        .stdout("");
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    markdag()
        .args(["html", "docs/examples/notation.md", "-o"])
        .arg(dir.path().join("no-such-dir/out.html"))
        .assert()
        .code(2)
        .stderr(contains("no-such-dir"));
}

#[test]
fn relative_svg_logos_the_document_uses_are_embedded_and_nothing_else_is_read() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path d=\"M0 0h24v24H0z\"/></svg>\n";
    write(dir.path(), "doc/logos/gh.svg", svg);
    write(dir.path(), "doc/logos/ops.svg", svg);
    write(dir.path(), "shared/up.svg", svg);
    write(dir.path(), "doc/logos/unused.svg", svg);
    write(dir.path(), "doc/logos/x.png", "not a png");
    write(dir.path(), "doc/team.yaml", "team: ./logos/gh.svg\n");
    let doc = write(
        dir.path(),
        "doc/doc.md",
        concat!(
            "---\n",
            "markdag:\n",
            "  icons:\n",
            "    $ref: ./team.yaml\n",
            "    gh: ./logos/gh.svg\n",
            "    up: ../shared/up.svg\n",
            "    png: ./logos/x.png\n",
            "    k8s: simple-icons:kubernetes\n",
            "    none: ./logos/none.svg\n",
            "    unused: ./logos/unused.svg\n",
            "    ops: ./logos/ops.svg\n",
            "  groups:\n",
            "    run:\n",
            "      icon: ops\n",
            "---\n",
            "# R\n",
            "## :gh: :team: :up: :png: :k8s: :none: Push %run\n",
        ),
    );
    let output = markdag()
        .arg("html")
        .arg(&doc)
        .assert()
        .code(0)
        .stderr(contains("./logos/none.svg").and(contains("x.png").not()))
        .get_output()
        .stdout
        .clone();
    let data = embedded_data(&String::from_utf8(output).expect("UTF-8"));
    assert_eq!(keys(&data), ["parsed", "source", "iconAliases", "icons"]);
    assert_eq!(
        data["iconAliases"],
        json!({ "./team.yaml": { "team": "./logos/gh.svg" } })
    );
    // 使う順 (本文、グループ)。同じパスは 1 つ。set:name、SVG 以外、読めないもの、使わない alias は入らない
    assert_eq!(
        data["icons"],
        json!({ "./logos/gh.svg": svg, "../shared/up.svg": svg, "./logos/ops.svg": svg })
    );
}

#[test]
fn set_names_alone_add_no_icons_field() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let doc = write(
        dir.path(),
        "doc.md",
        "---\nmarkdag:\n  icons:\n    k8s: simple-icons:kubernetes\n---\n# R\n## :k8s: Deploy\n",
    );
    let output = markdag()
        .arg("html")
        .arg(&doc)
        .assert()
        .code(0)
        .stderr("")
        .get_output()
        .stdout
        .clone();
    let data = embedded_data(&String::from_utf8(output).expect("UTF-8"));
    assert_eq!(keys(&data), ["parsed", "source"]);
}

// 素材の欄の順は core の DATA_KEYS と同じ (TS と core の単体テストが読む testdata/unit/icons/data-keys.json)。
// 文書の名前だけを渡したとき (親のディレクトリが空) も、types、hooks、icons の $ref と SVG を作業ディレクトリから読む
#[test]
fn every_ref_kind_is_embedded_in_the_shared_field_order_even_for_a_bare_file_name() {
    let order: Vec<String> = serde_json::from_str(
        &fs::read_to_string(repo_root().join("testdata/unit/icons/data-keys.json"))
            .expect("data-keys.json を読む"),
    )
    .expect("欄の名前の配列");
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let svg = "<svg viewBox=\"0 0 1 1\"><path d=\"M0 0\"/></svg>";
    write(dir.path(), "logo.svg", svg);
    write(
        dir.path(),
        "types.yaml",
        "status:\n  type: enum\n  values: [a]\n",
    );
    write(dir.path(), "guard.hooks.js", "export default {};\n");
    write(dir.path(), "team.yaml", "team: ./logo.svg\n");
    write(
        dir.path(),
        "doc.md",
        concat!(
            "---\n",
            "markdag:\n",
            "  types:\n",
            "    $ref: ./types.yaml\n",
            "  hooks:\n",
            "    $ref: ./guard.hooks.js\n",
            "  icons:\n",
            "    $ref: ./team.yaml\n",
            "---\n",
            "# R\n",
            "## :team: A\n",
        ),
    );
    let output = markdag()
        .current_dir(dir.path())
        .args(["html", "doc.md"])
        .assert()
        .code(0)
        .get_output()
        .stdout
        .clone();
    let data = embedded_data(&String::from_utf8(output).expect("UTF-8"));
    let written = keys(&data);
    let expected: Vec<&str> = order
        .iter()
        .map(String::as_str)
        .filter(|key| written.contains(key))
        .collect();
    assert_eq!(written, expected);
    assert_eq!(
        written,
        [
            "parsed",
            "source",
            "types",
            "hookScripts",
            "iconAliases",
            "icons"
        ]
    );
    assert_eq!(
        data["types"],
        json!({ "./types.yaml": { "status": { "type": "enum", "values": ["a"] } } })
    );
    assert_eq!(
        data["hookScripts"],
        json!({ "./guard.hooks.js": "export default {};\n" })
    );
    assert_eq!(
        data["iconAliases"],
        json!({ "./team.yaml": { "team": "./logo.svg" } })
    );
    assert_eq!(data["icons"], json!({ "./logo.svg": svg }));
}
