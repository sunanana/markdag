// サブコマンドが共有する文書の読み込み。文書のファイルと、frontmatter の markdag.<key>.$ref が指すファイルを
// 文書のあるディレクトリからの相対で読む (ライブラリはファイルを読まないので、呼び出し側のこの crate が読む)。
// 文書が使うロゴの SVG も、同じ場所から読む。読んだものは、比べる計算の入力 (DiffInput) と同じ形にまとめる。
// $ref の取り出し方は Node の check (scripts/check.ts の refsOf) と同じ規則にする。

use std::fs;
use std::path::Path;
use std::sync::LazyLock;

use indexmap::IndexMap;
use markdag_core::diff::types::DiffInput;
use markdag_core::model::icon_uses::document_icon_defs;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::model::util::JsValue;
use markdag_core::parse::{parse_yaml, split_bom};
use markdag_core::types::{IconKind, ParsedDocument};
use regex::Regex;

// Node の check が frontmatter を切り出す形 (文書の解析が frontmatter を切り出す規則とは別。閉じの行のあとに改行が要る)
static FRONTMATTER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^---\r?\n([\s\S]*?)\n---\r?\n").expect("固定の正規表現"));

/// 文書を UTF-8 として読む。Node の readFileSync(..., 'utf8') と同じく、読めないバイトは U+FFFD にする。
/// 読めなければ stderr に知らせて None (呼び出し側は終了コード 2 にする)
pub fn read_document(file: &Path) -> Option<String> {
    match fs::read(file) {
        Ok(bytes) => Some(String::from_utf8_lossy(&bytes).into_owned()),
        Err(error) => {
            eprintln!("ファイルを読めませんでした: {}: {error}", file.display());
            None
        }
    }
}

/// frontmatter の markdag.<key> の下の $ref を、書かれた順に取り出す。文字列 1 つか文字列の配列 (文字列でない項目は飛ばす)
pub fn refs_of(markdown: &str, key: &str) -> Vec<String> {
    let Some(body) = FRONTMATTER
        .captures(split_bom(markdown).1)
        .and_then(|found| found.get(1))
    else {
        return Vec::new();
    };
    let Some(JsValue::Object(frontmatter)) = parse_yaml(body.as_str()) else {
        return Vec::new();
    };
    let Some(JsValue::Object(markdag)) = frontmatter.get("markdag") else {
        return Vec::new();
    };
    let Some(JsValue::Object(section)) = markdag.get(key) else {
        return Vec::new();
    };
    match section.get("$ref") {
        Some(JsValue::String(single)) => vec![single.clone()],
        Some(JsValue::Array(items)) => items
            .iter()
            .filter_map(|item| match item {
                JsValue::String(text) => Some(text.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// markdag.types.$ref が指すファイルを読む。読めないものと YAML として読めないものは null (ライブラリが types-unresolved にする)
pub fn load_type_refs(file: &Path, markdown: &str) -> IndexMap<String, JsValue> {
    load_yaml_refs(file, markdown, "types")
}

/// markdag.icons.$ref が指す alias の表のファイルを、types と同じ規則で読む (読めなければ null で、ライブラリが icons-unresolved にする)
pub fn load_icon_refs(file: &Path, markdown: &str) -> IndexMap<String, JsValue> {
    load_yaml_refs(file, markdown, "icons")
}

/// $ref のパスを読む基準 (文書のあるディレクトリ)。ファイル名だけで渡した文書は作業ディレクトリ
pub fn base_dir(file: &Path) -> &Path {
    file.parent().unwrap_or_else(|| Path::new(""))
}

// 文書のあるディレクトリからの相対で読む。`..` で上に出るパスも絶対パスもそのまま読む (制限しない)
fn load_yaml_refs(file: &Path, markdown: &str, key: &str) -> IndexMap<String, JsValue> {
    let base = base_dir(file);
    let mut loaded = IndexMap::new();
    for reference in refs_of(markdown, key) {
        let value = fs::read(base.join(&reference))
            .ok()
            .and_then(|bytes| parse_yaml(&String::from_utf8_lossy(&bytes)))
            .unwrap_or(JsValue::Null);
        loaded.insert(reference, value);
    }
    loaded
}

/// 文書と、それが指す外のファイルの中身。parsed は source を解析した結果で、place は外のファイルの相対パスの起点になる文書
/// (標準入力の文書は場所を持たないので、source のファイルとは限らない)
pub fn with_external_files(place: &Path, source: String, parsed: &ParsedDocument) -> DiffInput {
    let types = load_type_refs(place, &source);
    let icons = load_icon_refs(place, &source);
    let logos = load_icon_svgs(place, parsed, types.clone(), icons.clone());
    DiffInput {
        source,
        types: Some(types),
        icons: Some(icons),
        logos: Some(logos),
    }
}

/// 文書が使うロゴのうち相対パスの SVG を、書かれたパスをキーにして集める。どの alias を使うかはモデルを組み立てて決める
/// (開いたページが組み立てるモデルと同じ types と icons.$ref を渡す)。
/// パスは文書のあるディレクトリからの相対で、types.$ref と同じく `..` で上に出るものも読む
/// (絶対パスと URL は alias の表の段で誤りになり、ここまで来ない)。
/// icons.$ref のファイルに書いた相対パスも、そのファイルの場所ではなく文書の場所から読む
pub fn load_icon_svgs(
    file: &Path,
    parsed: &ParsedDocument,
    types: IndexMap<String, JsValue>,
    icon_aliases: IndexMap<String, JsValue>,
) -> IndexMap<String, String> {
    let options = ModelOptions {
        types: Some(types),
        hook_refs: None,
        icons: Some(icon_aliases),
    };
    // 使うのはモデルの表と対応だけで診断は捨てるので、原文を渡さない (渡すと本文の診断と印のために解析し直す)
    let model = build_model(&parsed.nodes, &parsed.frontmatter, None, &options);
    let base = base_dir(file);
    let mut svgs = IndexMap::new();
    for def in document_icon_defs(&parsed.nodes, &model) {
        if def.kind != IconKind::Path || !is_svg_path(&def.ref_text) {
            continue;
        }
        match fs::read(base.join(&def.ref_text)) {
            Ok(bytes) => {
                let svg = String::from_utf8_lossy(&bytes).into_owned();
                svgs.insert(def.ref_text, svg);
            }
            Err(error) => {
                eprintln!(
                    "ロゴのファイルを読めませんでした: {}: {error}",
                    def.ref_text
                )
            }
        }
    }
    svgs
}

// 拡張子が .svg (大文字と小文字を同一視) のパスか。alias の表は SVG 以外のパスを誤りにしているが、読む前にもう一度確かめる
fn is_svg_path(reference: &str) -> bool {
    Path::new(reference)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("svg"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_pattern_compiles() {
        assert!(FRONTMATTER.is_match("---\na: 1\n---\n"));
    }

    #[test]
    fn refs_follow_the_node_check() {
        assert_eq!(
            refs_of(
                "---\nmarkdag:\n  types:\n    $ref: t.yaml\n---\n# a\n",
                "types"
            ),
            vec!["t.yaml"]
        );
        assert_eq!(
            refs_of(
                "---\nmarkdag:\n  types:\n    $ref: [a.yaml, 1, b.yaml]\n---\n# a\n",
                "types"
            ),
            vec!["a.yaml", "b.yaml"]
        );
        assert_eq!(
            refs_of(
                "---\nmarkdag:\n  hooks:\n    $ref: ./h.js\n---\n# a\n",
                "hooks"
            ),
            vec!["./h.js"]
        );
        // 文書の先頭の BOM は読み飛ばす
        assert_eq!(
            refs_of(
                "\u{feff}\u{feff}---\nmarkdag:\n  types:\n    $ref: t.yaml\n---\n# a\n",
                "types"
            ),
            vec!["t.yaml"]
        );
        // 閉じの行のあとに改行がない frontmatter は、Node の check も読まない
        assert!(refs_of("---\nmarkdag:\n  types:\n    $ref: t.yaml\n---", "types").is_empty());
        assert!(refs_of("---\nmarkdag: [\n---\n", "types").is_empty());
    }

    #[test]
    fn only_svg_extensions_are_read() {
        for name in ["./a.svg", "../x/a.SVG", "a/b.Svg"] {
            assert!(is_svg_path(name), "{name}");
        }
        for name in ["./a.png", "./a.svg.png", "./svg", "./a.svgz"] {
            assert!(!is_svg_path(name), "{name}");
        }
    }
}
