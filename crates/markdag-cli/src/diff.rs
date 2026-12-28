// diff のサブコマンド。前と後の文書を比べ、図と設定の違いを文字か JSON で stdout に出す (組み立ては MCP と共有の markdag-core)。
// types と icons の $ref と、相対パスのロゴの SVG は、それぞれの文書の場所から読む。標準入力の文書は場所を持たないので、もう片方の
// 文書の場所から読む。外のファイルが読めなくても比べるのは続ける (YAML は診断に、SVG は stderr に出る)。
// 検査ではないので、違いがあっても診断に error があっても終了コードは 0 にする。
// 書き出す先を渡されたら、文字の代わりに、差分を描いた単体の HTML を書く。ページは html のサブコマンドと同じ組み立てで、
// 後の文書の素材に、比べた結果と前の文書を足す (JS の buildStandaloneHtml に diffFrom を渡したときと同じ素材)。

use std::io::{self, Read};
use std::path::Path;
use std::process::ExitCode;

use indexmap::IndexMap;
use markdag_core::diff::compare;
use markdag_core::diff::format::report;
use markdag_core::diff::types::DiffInput;
use markdag_core::model::util::JsValue;
use markdag_core::native::{public_parsed, to_js_value};
use markdag_core::parse::parse_document;
use markdag_core::types::ParsedDocument;

use crate::document::{read_document, with_external_files};
use crate::html;

pub fn run(base: &Path, next: &Path, json: bool, page: Option<&Path>) -> ExitCode {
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
    let before_parsed = parse_document(&base_source);
    let before = with_external_files(base_place, base_source, &before_parsed);
    let after_parsed = parse_document(&next_source);
    let Some(page) = page else {
        let after = with_external_files(next_place, next_source, &after_parsed);
        println!("{}", report(&before, &after, json));
        return ExitCode::SUCCESS;
    };
    let hook_scripts = html::load_hook_scripts(next_place, &next_source);
    let after = with_external_files(next_place, next_source, &after_parsed);
    let mut data = html::material(&after_parsed, &after, hook_scripts);
    let diff = compared_material(&before_parsed, &before, &after);
    data.insert("diff".to_string(), diff);
    html::write_page(&JsValue::Object(data), Some(page))
}

// 開いたページが差分を描くための素材。比べた結果と、残像を描くための前の文書
fn compared_material(parsed: &ParsedDocument, before: &DiffInput, after: &DiffInput) -> JsValue {
    let result = to_js_value(&compare(before, after).diff);
    let mut base = IndexMap::from([("parsed".to_string(), public_parsed(parsed))]);
    base.extend(html::references(before));
    JsValue::Object(IndexMap::from([
        ("result".to_string(), result),
        ("base".to_string(), JsValue::Object(base)),
    ]))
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
