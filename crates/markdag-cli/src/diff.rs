// diff のサブコマンド。前と後の文書を比べ、図と設定の違いを文字か JSON で stdout に出す (組み立ては MCP と共有の markdag-core)。
// types と icons の $ref と、相対パスのロゴの SVG は、それぞれの文書の場所から読む。標準入力の文書は場所を持たないので、もう片方の
// 文書の場所から読む。外のファイルが読めなくても比べるのは続ける (YAML は診断に、SVG は stderr に出る)。
// 検査ではないので、違いがあっても診断に error があっても終了コードは 0 にする。

use std::io::{self, Read};
use std::path::Path;
use std::process::ExitCode;

use markdag_core::diff::format::report;
use markdag_core::diff::types::DiffInput;
use markdag_core::parse::parse_document;

use crate::document::{load_icon_refs, load_icon_svgs, load_type_refs, read_document};

pub fn run(base: &Path, next: &Path, json: bool) -> ExitCode {
    if is_stdin(base) && is_stdin(next) {
        eprintln!("標準入力 (-) は、前と後の文書のどちらか片方にだけ使えます");
        return ExitCode::from(2);
    }
    let Some((base_source, next_source)) = read_both(base, next) else {
        return ExitCode::from(2);
    };
    // 標準入力の文書は場所を持たないので、もう片方の文書の場所を使う
    let base_place = if is_stdin(base) { next } else { base };
    let next_place = if is_stdin(next) { base } else { next };
    let before = with_external_files(base_place, base_source);
    let after = with_external_files(next_place, next_source);
    println!("{}", report(&before, &after, json));
    ExitCode::SUCCESS
}

fn is_stdin(file: &Path) -> bool {
    file.as_os_str() == "-"
}

// 前と後の文書の文字。標準入力は最後に読む (先に読むと、ファイルが読めないと分かるまで入力の終わりを待ってしまう)
fn read_both(base: &Path, next: &Path) -> Option<(String, String)> {
    if is_stdin(base) {
        let next = read_document(next)?;
        return Some((read_stdin()?, next));
    }
    let base = read_document(base)?;
    let next = if is_stdin(next) {
        read_stdin()?
    } else {
        read_document(next)?
    };
    Some((base, next))
}

// 文書と、それが指す外のファイル。place は外のファイルの相対パスの起点になる文書
fn with_external_files(place: &Path, source: String) -> DiffInput {
    let types = load_type_refs(place, &source);
    let icons = load_icon_refs(place, &source);
    let parsed = parse_document(&source);
    let logos = load_icon_svgs(place, &parsed, types.clone(), icons.clone());
    DiffInput {
        source,
        types: Some(types),
        icons: Some(icons),
        logos: Some(logos),
    }
}

// 文書のファイルと同じく、UTF-8 として読めないバイトは U+FFFD にする
fn read_stdin() -> Option<String> {
    let mut bytes = Vec::new();
    match io::stdin().read_to_end(&mut bytes) {
        Ok(_) => Some(String::from_utf8_lossy(&bytes).into_owned()),
        Err(error) => {
            eprintln!("標準入力を読めませんでした: {error}");
            None
        }
    }
}
