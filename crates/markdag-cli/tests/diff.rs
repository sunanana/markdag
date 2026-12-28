// markdag diff <BASE> <NEXT> [--json] の結合試験。外のファイル ($ref の YAML とロゴの SVG) をどこから読むか、標準入力、
// 終了コードを確かめる。差分の中身と文字の形は markdag-core の試験が見る。
mod common;

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use assert_cmd::assert::Assert;
use common::{markdag, write};
use predicates::prelude::*;
use predicates::str::contains;
use serde_json::{Value, json};

const BASE: &str = "crates/markdag-core/tests/fixtures/diff/before.md";
const NEXT: &str = "crates/markdag-core/tests/fixtures/diff/after.md";
const WRITTEN: &str = "\
追加 1 / 削除 1 / 変更 3 / 移動 0 / 線 +0 -0 / frontmatter 0
表示中の差分 5 件 / 隠れている差分 0 件
変更 #4 ボタンを作る (6 行目)
    タスク: doing → done
変更 #6 (旧 #7) 確認の処理を作る (10 行目)
    タスク: todo → doing
追加 #7 失敗を記録する (11 行目)
変更 #9 スマホでテストする (15 行目)
    名前: {+スマホで+}テストする
削除 (旧 #5) 色を決める (前の 7 行目)
";

fn in_dir(dir: &Path, args: &[&str]) -> Assert {
    markdag().current_dir(dir).arg("diff").args(args).assert()
}

fn stdout_of(assert: Assert) -> String {
    String::from_utf8(assert.get_output().stdout.clone()).expect("UTF-8 で出る")
}

fn json_of(assert: Assert) -> Value {
    let text = stdout_of(assert);
    assert!(
        text.ends_with('\n') && !text.trim_end().contains('\n'),
        "1 行で出る"
    );
    serde_json::from_str(&text).expect("JSON として読める")
}

#[test]
fn differences_are_written_as_text_and_exit_0() {
    markdag()
        .args(["diff", BASE, NEXT])
        .assert()
        .code(0)
        .stdout(WRITTEN)
        .stderr("");
}

#[test]
fn json_has_the_diff_and_what_is_visible() {
    let json = json_of(
        markdag()
            .args(["diff", BASE, NEXT, "--json"])
            .assert()
            .code(0),
    );
    let keys: Vec<&String> = json.as_object().expect("オブジェクト").keys().collect();
    assert_eq!(keys, ["diff", "visible"]);
    assert_eq!(json["diff"]["summary"]["changed"], json!(3));
    assert_eq!(
        json["diff"]["nodes"][0]["task"],
        json!({ "from": "doing", "to": "done" })
    );
    assert_eq!(json["visible"]["visible"], json!(5));
    assert_eq!(json["visible"]["removed"], json!([5]));
}

// 有限でない数は、解析の結果の JSON と同じく null になる。境界の印は出さない
#[test]
fn json_numbers_follow_the_parse_command() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    write(dir.path(), "a.md", "---\nx: 1\n---\n# R\n");
    write(dir.path(), "b.md", "---\nx: .nan\n---\n# R\n");
    let text = stdout_of(in_dir(dir.path(), &["a.md", "b.md", "--json"]).code(0));
    assert!(
        text.contains(r#""frontmatter":[{"path":["x"],"from":1,"to":null}]"#),
        "{text}"
    );
    assert!(!text.contains("$number"), "{text}");
}

// 並んだリストのノードはなく、先頭の BOM は文書の中身ではないので、書き換えた項目だけが差分になる
#[test]
fn lists_side_by_side_and_a_bom_add_no_difference_of_their_own() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    write(dir.path(), "a.md", "- a\n\n1. b\n2. c\n");
    write(dir.path(), "b.md", "\u{feff}- a\n\n1. b x\n2. c\n3. d\n");
    let data = json_of(in_dir(dir.path(), &["a.md", "b.md", "--json"]));
    let nodes = data["diff"]["nodes"].as_array().expect("ノードの差分");
    let found: Vec<_> = nodes
        .iter()
        .map(|node| json!([node["id"], node["label"], node["status"]]))
        .collect();
    assert_eq!(
        found,
        [json!([3, "b x", "changed"]), json!([5, "d", "added"])]
    );
    write(dir.path(), "c.md", "\u{feff}- a\n\n1. b\n2. c\n");
    let data = json_of(in_dir(dir.path(), &["a.md", "c.md", "--json"]));
    assert_eq!(data["diff"]["nodes"], json!([]));
}

#[test]
fn no_difference_is_told_and_exits_0() {
    markdag()
        .args(["diff", BASE, BASE])
        .assert()
        .code(0)
        .stdout("差分はありません\n");
}

#[test]
fn a_dash_reads_either_document_from_the_standard_input() {
    let text =
        |path: &str| std::fs::read_to_string(common::repo_root().join(path)).expect("読める");
    markdag()
        .args(["diff", "-", NEXT])
        .write_stdin(text(BASE))
        .assert()
        .code(0)
        .stdout(WRITTEN);
    markdag()
        .args(["diff", BASE, "-"])
        .write_stdin(text(NEXT))
        .assert()
        .code(0)
        .stdout(WRITTEN);
    markdag()
        .args(["diff", "-", "-"])
        .write_stdin("# R\n")
        .assert()
        .code(2)
        .stdout("")
        .stderr(contains("-"));
}

const REFERRING: &str = "---\nmarkdag:\n  types:\n    $ref: ./types.yaml\n  icons:\n    $ref: ./icons.yaml\n  tags:\n    keys:\n      level: { type: level }\n---\n# R\n\n- a :own: #level:1\n";

fn write_document(dir: &Path, name: &str, max: u32, svg: &str) {
    write(dir, &format!("{name}/doc.md"), REFERRING);
    write(
        dir,
        &format!("{name}/types.yaml"),
        &format!("level: {{ type: integer, max: {max} }}\n"),
    );
    write(dir, &format!("{name}/icons.yaml"), "own: ./own.svg\n");
    write(dir, &format!("{name}/own.svg"), svg);
}

#[test]
fn external_files_are_read_beside_each_document() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    write_document(dir.path(), "old", 3, "<svg/>");
    write_document(dir.path(), "new", 5, "<svg id='x'/>");
    let expected = "\
追加 0 / 削除 0 / 変更 1 / 移動 0 / 線 +0 -0 / frontmatter 0
表示中の差分 1 件 / 隠れている差分 0 件
変更 #2 a (13 行目)
    ロゴ: own の絵が変わった
外のファイル types ./types.yaml の中身が変わった
外のファイル logo ./own.svg の中身が変わった
";
    in_dir(dir.path(), &["old/doc.md", "new/doc.md"])
        .code(0)
        .stdout(expected)
        .stderr("");
    in_dir(dir.path(), &["old/doc.md", "old/doc.md"])
        .code(0)
        .stdout("差分はありません\n");
    // 文書のあるディレクトリで、名前だけを渡したとき
    in_dir(&dir.path().join("new"), &["../old/doc.md", "doc.md"])
        .code(0)
        .stdout(expected);
    // 標準入力の文書の外のファイルは、もう片方のファイルの場所から読むので、同じ中身になる
    for args in [["-", "new/doc.md"], ["old/doc.md", "-"]] {
        markdag()
            .current_dir(dir.path())
            .arg("diff")
            .args(args)
            .write_stdin(REFERRING)
            .assert()
            .code(0)
            .stdout("差分はありません\n")
            .stderr("");
    }
}

#[test]
fn unreadable_external_files_do_not_stop_the_comparison() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    write_document(dir.path(), "old", 3, "<svg/>");
    write(
        dir.path(),
        "new/doc.md",
        &REFERRING.replace("- a ", "- a2 "),
    );
    write(dir.path(), "new/icons.yaml", "own: ./own.svg\n");
    write(dir.path(), "new/types.yaml", "level: [\n");
    // SVG が読めないことは標準エラー出力に、YAML が読めないことは診断に出る。中身が変わったことにはしない
    let assert = in_dir(dir.path(), &["old/doc.md", "new/doc.md"])
        .code(0)
        .stderr(contains("./own.svg").and(contains("types.yaml").not()));
    let text = stdout_of(assert);
    assert!(
        text.contains("\n診断 + warning [types-unresolved] "),
        "{text}"
    );
    assert!(!text.contains("外のファイル"), "{text}");
    assert!(!text.contains("絵が変わった"), "{text}");
    assert!(text.contains("\n    名前: "), "{text}");
}

#[test]
fn diagnostics_with_errors_still_exit_0() {
    let dir = tempfile::tempdir().expect("一時ディレクトリ");
    write(dir.path(), "a.md", "# R\n");
    write(dir.path(), "b.md", "---\nmarkdag: [\n---\n# R\n");
    in_dir(dir.path(), &["a.md", "b.md"])
        .code(0)
        .stdout(contains("\n診断 + error [yaml-syntax] "));
}

#[test]
fn an_unreadable_document_or_a_wrong_argument_exits_2() {
    for args in [
        ["no-such.md", NEXT],
        [BASE, "no-such.md"],
        ["no-such.md", "-"],
    ] {
        markdag()
            .arg("diff")
            .args(args)
            .write_stdin("# R\n")
            .assert()
            .code(2)
            .stdout("")
            .stderr(contains("no-such.md"));
    }
    markdag().args(["diff", BASE]).assert().code(2);
    markdag().args(["diff", BASE, NEXT, NEXT]).assert().code(2);
}

// 標準入力を閉じずに起動しても、ファイルが読めなければすぐに終わる
#[test]
fn an_unreadable_file_ends_without_waiting_for_stdin() {
    let dir = tempfile::tempdir().expect("一時ディレクトリを作れる");
    for args in [["no-such.md", "-"], ["-", "no-such.md"]] {
        let mut child = Command::new(assert_cmd::cargo::cargo_bin!("markdag"))
            .current_dir(dir.path())
            .arg("diff")
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("起動できる");
        let stdin = child.stdin.take();
        let limit = Instant::now() + Duration::from_secs(30);
        let status = loop {
            if let Some(status) = child.try_wait().expect("状態を読める") {
                break Some(status);
            }
            if Instant::now() > limit {
                child.kill().expect("止められる");
                break None;
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        drop(stdin);
        let output = child.wait_with_output().expect("出力を読める");
        assert_eq!(status.and_then(|status| status.code()), Some(2), "{args:?}");
        assert!(output.stdout.is_empty(), "{args:?}");
        let message = String::from_utf8_lossy(&output.stderr);
        assert!(message.contains("no-such.md"), "{args:?}: {message}");
    }
}
