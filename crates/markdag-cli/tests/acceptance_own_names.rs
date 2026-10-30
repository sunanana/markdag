// 受け入れの例 own-names の cli の面。置き場の cli/<名前>/ の例を、markdag のバイナリで 1 件ずつ回す。
// 例の command (`markdag check input.md`) を例のディレクトリで打ち、終了コードと標準出力の全体を expect.yaml の期待と照合する。
// 期待はここに写さない。例を足したら下の examples! に名前を足す (足し忘れと、expect.yaml の欠けた例は every_example_is_listed が落とす)
mod common;

use std::fs;
use std::path::{Path, PathBuf};

use common::repo_root;
use saphyr::{LoadableYamlNode, Scalar, Yaml};
use serde_json::{Map, Value};

// 承認した例の数。例のディレクトリを消して緑になるのを防ぐ
const APPROVED_COUNT: usize = 5;

// MARKDAG_OWN_NAMES_ACCEPTANCE で別の置き場 (例を写して期待を変えた一時の置き場など) を指せる。期待を変えた例で試験が落ちることを確かめるため
fn cli_root() -> PathBuf {
    match std::env::var_os("MARKDAG_OWN_NAMES_ACCEPTANCE") {
        Some(root) => PathBuf::from(root).join("cli"),
        None => repo_root().join("testdata/acceptance/own-names/cli"),
    }
}

fn yaml_to_json(yaml: &Yaml) -> Value {
    match yaml {
        Yaml::Value(Scalar::Null) => Value::Null,
        Yaml::Value(Scalar::Boolean(value)) => Value::Bool(*value),
        Yaml::Value(Scalar::Integer(value)) => Value::from(*value),
        Yaml::Value(Scalar::FloatingPoint(value)) => Value::from(value.into_inner()),
        Yaml::Value(Scalar::String(text)) => Value::String(text.to_string()),
        Yaml::Representation(text, _, _) => Value::String(text.to_string()),
        Yaml::Sequence(items) => Value::Array(items.iter().map(yaml_to_json).collect()),
        Yaml::Mapping(map) => Value::Object(
            map.iter()
                .map(|(key, value)| {
                    let key = match yaml_to_json(key) {
                        Value::String(text) => text,
                        other => other.to_string(),
                    };
                    (key, yaml_to_json(value))
                })
                .collect::<Map<String, Value>>(),
        ),
        Yaml::Tagged(_, inner) => yaml_to_json(inner),
        Yaml::Alias(_) | Yaml::BadValue => Value::Null,
    }
}

fn load_expect(dir: &Path) -> Value {
    let text = fs::read_to_string(dir.join("expect.yaml")).expect("expect.yaml を読める");
    let docs = Yaml::load_from_str(&text).expect("expect.yaml は YAML");
    yaml_to_json(docs.first().expect("expect.yaml に文書がある"))
}

fn unknown_keys(value: &Value, known: &[&str], label: &str, problems: &mut Vec<String>) {
    let Some(map) = value.as_object() else {
        problems.push(format!("{label}: 写像でない: {value}"));
        return;
    };
    let extra: Vec<&str> = map
        .keys()
        .map(String::as_str)
        .filter(|key| !known.contains(key))
        .collect();
    if !extra.is_empty() {
        problems.push(format!(
            "{label}: テストが読まない欄がある: {}",
            extra.join(", ")
        ));
    }
}

fn run_example(name: &str) {
    let dir = cli_root().join(name);
    assert!(
        dir.join("input.md").is_file(),
        "cli/{name}: input.md がない"
    );
    let spec = load_expect(&dir);
    let mut problems = Vec::new();
    unknown_keys(
        &spec,
        &["kind", "checks", "command", "how", "expect"],
        name,
        &mut problems,
    );
    let command = spec
        .get("command")
        .and_then(Value::as_str)
        .expect("command は文字")
        .trim()
        .to_string();
    let mut words = command.split_whitespace();
    assert_eq!(
        words.next(),
        Some("markdag"),
        "command は markdag で始まる: {command}"
    );
    let args: Vec<&str> = words.collect();
    let want = spec.get("expect").cloned().expect("expect がある");
    unknown_keys(&want, &["exit", "stdout"], "expect", &mut problems);
    let exit = want
        .get("exit")
        .and_then(Value::as_i64)
        .expect("expect.exit は数");
    let stdout = want
        .get("stdout")
        .and_then(Value::as_str)
        .expect("expect.stdout は文字");

    let output = assert_cmd::cargo::cargo_bin_cmd!("markdag")
        .current_dir(&dir)
        .args(&args)
        .output()
        .expect("markdag を起動できる");
    let actual_exit = output.status.code().unwrap_or(-1);
    let actual_stdout = String::from_utf8(output.stdout).expect("stdout は UTF-8");
    let actual_stderr = String::from_utf8(output.stderr).expect("stderr は UTF-8");
    if i64::from(actual_exit) != exit {
        problems.push(format!(
            "「{command}」exit: 期待 {exit}、実際 {actual_exit} (stderr: {actual_stderr})"
        ));
    }
    if actual_stdout != stdout {
        problems.push(format!(
            "「{command}」stdout: 期待 {stdout:?}、実際 {actual_stdout:?}"
        ));
    }
    assert!(
        problems.is_empty(),
        "受け入れの例 cli/{name} が期待と合わない:\n{}",
        problems.join("\n")
    );
}

macro_rules! examples {
    ($($test:ident => $name:literal),* $(,)?) => {
        const LISTED: &[&str] = &[$($name),*];
        $(
            #[test]
            fn $test() {
                run_example($name);
            }
        )*
    };
}

examples! {
    not_extracted_markdag_key_without_value => "not-extracted-markdag-key-without-value",
    not_extracted_misspelled_key => "not-extracted-misspelled-key",
    not_extracted_no_frontmatter => "not-extracted-no-frontmatter",
    not_extracted_no_markdag_key => "not-extracted-no-markdag-key",
    not_extracted_title_only => "not-extracted-title-only",
}

// cli/ の下のディレクトリは全部を例として数える (expect.yaml が欠けたディレクトリも数に入れ、回す側で落とす)
#[test]
fn every_example_is_listed() {
    let mut found: Vec<String> = fs::read_dir(cli_root())
        .expect("cli の例のディレクトリがある")
        .map(|entry| entry.expect("ディレクトリの項目").path())
        .filter(|path| path.is_dir())
        .map(|path| {
            path.file_name()
                .expect("名前")
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    found.sort();
    let mut listed: Vec<String> = LISTED.iter().map(|name| name.to_string()).collect();
    listed.sort();
    assert_eq!(found, listed, "examples! の一覧と cli/ の例がずれている");
    assert_eq!(
        found.len(),
        APPROVED_COUNT,
        "cli/ の例の数が承認した数と違う"
    );
    for name in &found {
        assert!(
            cli_root().join(name).join("expect.yaml").is_file(),
            "cli/{name}: expect.yaml がない"
        );
    }
}
