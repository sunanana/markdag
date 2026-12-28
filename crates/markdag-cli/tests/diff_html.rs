// markdag diff <BASE> <NEXT> --html <出力> の結合試験。書いたページに埋めた素材、書く先と標準入力、断る組と終了コードを確かめる。
// 差分の素材は、JS の書き出し (buildStandaloneHtml の diffFrom) と同じ期待値 (testdata/diff-page/data.json) と比べる。
// 開いたページの見え方は、ブラウザを使う試験が見る。
mod common;

use std::fs;
use std::path::Path;

use common::{markdag, repo_root, write};
use predicates::prelude::*;
use predicates::str::contains;
use serde_json::{Value, json};

const BEFORE: &str = "testdata/diff-page/before/plan.md";
const AFTER: &str = "testdata/diff-page/after/plan.md";
const DATA_OPEN: &str = "<script id=\"markdag-data\" type=\"application/json\">";

fn embedded_data(html: &str) -> Value {
    let start = html.find(DATA_OPEN).expect("素材の script がある") + DATA_OPEN.len();
    let end = start + html[start..].find("</script>").expect("script が閉じる");
    serde_json::from_str(&html[start..end]).expect("素材は JSON")
}

fn keys(value: &Value) -> Vec<&str> {
    let entries = value.as_object().expect("オブジェクト");
    entries.keys().map(String::as_str).collect()
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).expect("書き出したファイルがある")
}

// 一時ディレクトリの中で 2 つの文書を比べ、書いたページを返す
fn page_of(dir: &Path, base: &str, next: &str) -> String {
    markdag()
        .current_dir(dir)
        .args(["diff", base, next, "--html", "out.html"])
        .assert()
        .code(0)
        .stdout("")
        .stderr("");
    read(&dir.join("out.html"))
}

#[test]
fn the_page_carries_the_same_material_as_the_javascript_export() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let out = dir.path().join("diff.html");
    markdag()
        .args(["diff", BEFORE, AFTER, "--html"])
        .arg(&out)
        .assert()
        .code(0)
        .stdout("")
        .stderr("");
    let html = read(&out);
    assert!(html.starts_with("<!doctype html>\n"));
    let data = embedded_data(&html);
    let expected = read(&repo_root().join("testdata/diff-page/data.json"));
    let expected: Value = serde_json::from_str(&expected).expect("期待値は JSON");
    assert_eq!(data, expected);
    // 欄の順も JS の書き出しと同じ
    assert_eq!(
        keys(&data),
        [
            "parsed",
            "source",
            "types",
            "hookScripts",
            "iconAliases",
            "icons",
            "diff"
        ]
    );
    assert_eq!(keys(&data["diff"]), ["result", "base"]);
    assert_eq!(
        keys(&data["diff"]["base"]),
        ["parsed", "types", "iconAliases", "icons"]
    );
}

// 差分の素材を除けば、後の文書を html で書いたページと 1 文字も違わない (フックの扱い、診断の知らせも同じ)
#[test]
fn without_the_diff_the_page_is_the_one_html_writes() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let hooks = "---\nmarkdag:\n    hooks:\n        $ref: [./guard.ts, ./ok.js, ./none.js]\n    icons:\n        x: ./none.svg\n---\n# a\n## :x: b\n";
    write(dir.path(), "next/ok.js", "export const x = 1;\n");
    write(dir.path(), "next/doc.md", hooks);
    write(dir.path(), "base.md", "# a\n");
    let diff = markdag()
        .current_dir(dir.path())
        .args(["diff", "base.md", "next/doc.md", "--html", "diff.html"])
        .assert()
        .code(0)
        .stdout("");
    let html = markdag()
        .current_dir(dir.path())
        .args(["html", "next/doc.md", "-o", "html.html"])
        .assert()
        .code(0);
    assert_eq!(diff.get_output().stderr, html.get_output().stderr);
    let notes = String::from_utf8_lossy(&html.get_output().stderr).into_owned();
    assert_eq!(notes.lines().count(), 3, "{notes}");

    let (diff, html) = (
        read(&dir.path().join("diff.html")),
        read(&dir.path().join("html.html")),
    );
    let start = diff.find(",\"diff\":{").expect("差分の素材がある");
    let end = start + diff[start..].find("}</script>").expect("素材が閉じる");
    assert_eq!(format!("{}{}", &diff[..start], &diff[end..]), html);
}

#[test]
fn only_what_each_document_refers_to_is_embedded() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    write(dir.path(), "a.md", "# R\n- a\n");
    write(dir.path(), "b.md", "# R\n- b\n");
    let data = embedded_data(&page_of(dir.path(), "a.md", "b.md"));
    assert_eq!(keys(&data), ["parsed", "source", "diff"]);
    assert_eq!(keys(&data["diff"]["base"]), ["parsed"]);
    // 同じ文書どうしでも書ける。差分は空
    let data = embedded_data(&page_of(dir.path(), "a.md", "a.md"));
    assert_eq!(data["diff"]["result"]["nodes"], json!([]));
    assert_eq!(data["diff"]["result"]["sourceChanged"], json!(false));
}

// 並んだリストのノードも、先頭の BOM も、ページの差分には出ない
#[test]
fn lists_side_by_side_and_a_bom_add_no_marks_of_their_own() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    write(dir.path(), "a.md", "\u{feff}- a\n\n1. b\n2. c\n");
    write(dir.path(), "b.md", "- a\n\n1. b x\n2. c\n");
    let data = embedded_data(&page_of(dir.path(), "a.md", "b.md"));
    let nodes = data["diff"]["result"]["nodes"].as_array();
    let labels: Vec<_> = (nodes.expect("ノードの差分").iter())
        .map(|node| node["label"].clone())
        .collect();
    assert_eq!(labels, [json!("b x")]);
    assert_eq!(data["diff"]["result"]["removed"], json!([]));
}

// 標準入力の文書は、外のファイルもフックも、もう片方の文書の場所から読む
#[test]
fn a_dash_reads_either_document_from_the_standard_input() {
    let from_stdin = |base: &str, next: &str, input: &str| -> Value {
        let dir = tempfile::tempdir().expect("一時ディレクトリ");
        let out = dir.path().join("diff.html");
        markdag()
            .args(["diff", base, next, "--html"])
            .arg(&out)
            .write_stdin(read(&repo_root().join(input)))
            .assert()
            .code(0)
            .stdout("");
        embedded_data(&read(&out))
    };
    let next = from_stdin(AFTER, "-", AFTER);
    assert_eq!(
        next["icons"]["./logos/new.svg"],
        json!(read(
            &repo_root().join("testdata/diff-page/after/logos/new.svg")
        ))
    );
    assert_eq!(keys(&next["hookScripts"]), ["./badge.js"]);
    let base = from_stdin("-", BEFORE, BEFORE);
    assert_eq!(
        keys(&base["diff"]["base"]["icons"]),
        ["./logos/gh.svg", "./logos/old.svg", "./logos/person.svg"]
    );
    markdag()
        .args(["diff", "-", "-", "--html", "out.html"])
        .assert()
        .code(2)
        .stdout("");
}

#[test]
fn json_and_html_cannot_be_used_together() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let out = dir.path().join("diff.html");
    for order in [["--json", "--html"], ["--html", "--json"]] {
        let mut command = markdag();
        command.args(["diff", BEFORE, AFTER]);
        for flag in order {
            command.arg(flag);
            if flag == "--html" {
                command.arg(&out);
            }
        }
        command
            .assert()
            .code(2)
            .stdout("")
            .stderr(contains("--json").and(contains("--html")));
    }
    assert!(!out.exists(), "断ったときは書かない");
    // 書く先は省けない
    markdag()
        .args(["diff", BEFORE, AFTER, "--html"])
        .assert()
        .code(2)
        .stdout("");
}

#[test]
fn a_missing_input_or_an_unwritable_output_exits_2() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    let out = dir.path().join("diff.html");
    markdag()
        .args(["diff", BEFORE, "no-such-document.md", "--html"])
        .arg(&out)
        .assert()
        .code(2)
        .stdout("")
        .stderr(contains("no-such-document.md"));
    assert!(!out.exists(), "読めなければ書かない");
    markdag()
        .args(["diff", BEFORE, AFTER, "--html"])
        .arg(dir.path().join("no-such-dir/out.html"))
        .assert()
        .code(2)
        .stdout("")
        .stderr(contains("no-such-dir"));
}
