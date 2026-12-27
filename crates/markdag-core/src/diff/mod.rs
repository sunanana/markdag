// 2 つのドキュメントの差分。前と後の原文と、原文が指す外のファイルの中身を受けて、差分のデータを返す。状態は持たない。
// ノードごとに、図の飾りと記号を外した「比べるための形」を作り、前と後のノードを組にして、組ごとの変化と、動いたか、
// 消えたノードの場所を調べる。線、frontmatter、定義、外のファイル、診断はドキュメントの単位で比べる。
// 大きなドキュメントでは計算の量に上限を置き、超えたら比べ方を粗くして、そのことを差分のデータの limited で知らせる。
mod content;
pub mod format;
mod nodes;
mod pairing;
mod sequence;
mod settings;
mod shape;
pub mod types;
pub mod visible;

use std::sync::Arc;

use indexmap::{IndexMap, IndexSet};

use self::nodes::compare_nodes;
use self::pairing::pair_nodes;
use self::sequence::Work;
use self::settings::{
    compare_definitions, compare_diagnostics, compare_external, compare_relations, compare_values,
};
use self::shape::{CompareTree, ListPlace};
use self::types::{DiffInput, DiffSummary, DocumentDiff, RelationDiffs};
use crate::edit::blocks::ParsedSource;
use crate::model::model::{ModelOptions, build_model_with_own_groups};
use crate::model::util::to_u32;
use crate::parse::counted_lines;
use crate::types::{GraphModel, ParsedDocument};

// ノードを組にする計算の量の上限。候補を絞る工夫が効かずに、40 語までの名前 1,000 個どうしの全部の組の点数を求めても届かない大きさ
// (1 組は、語を見る分の 80 ほどと、40 × 40 欄の表の 200 と、入れ替わった語を比べる分など。見積もりの 100 を足しても 400 ほどで、
// 100 万組で 4 億ほど)
const PAIRING_WORK: u64 = 600_000_000;
// 語と行を比べる計算の量の上限 (ドキュメント全体)
const CONTENT_WORK: u64 = 100_000_000;

/// 比べたドキュメント 1 つ分の、解析の結果とモデル
#[derive(Debug, Clone, PartialEq)]
pub struct ComparedDocument {
    pub parsed: ParsedDocument,
    pub model: GraphModel,
    // ノードごと (番号 - 1 が添字) の、文字の出力で呼ぶ名前
    names: Vec<NodeName>,
    // ノードごとの、比べた本体の HTML (番号・タスクの記号・詳細を外したもの)。名前と残りを分けて比べ直すときに読む
    bodies: Vec<String>,
    // ノードごとの、入っているリストの場所 (リストの項目でなければ None)
    list_places: Vec<Option<ListPlace>>,
}

#[derive(Debug, Clone, PartialEq)]
struct NodeName {
    text: String,
    /// 1 行目の文字か。偽なら、text は名前のないノードの中身の文字
    is_name: bool,
    container: bool,
}

/// 差分と、比べるときに解析した前後のドキュメント
#[derive(Debug, Clone, PartialEq)]
pub struct Comparison {
    pub diff: DocumentDiff,
    pub base: ComparedDocument,
    pub next: ComparedDocument,
}

/// 2 つのドキュメントを比べる。失敗しない (読めない frontmatter などは、解析が読めた分と診断を比べる)
pub fn compare(base: &DiffInput, next: &DiffInput) -> Comparison {
    // 同じ中身で保存し直されただけなら、1 回だけ読む
    if base == next {
        let document = Reading::of(next).into_document();
        return Comparison {
            diff: nothing_changed(&document),
            base: document.clone(),
            next: document,
        };
    }
    let (base, next) = (Reading::of(base), Reading::of(next));
    Comparison {
        diff: compare_readings(&base, &next),
        base: base.into_document(),
        next: next.into_document(),
    }
}

// 自分自身と比べたときの差分
fn nothing_changed(document: &ComparedDocument) -> DocumentDiff {
    let nodes = document.parsed.nodes.iter();
    DocumentDiff {
        matches: nodes.map(|node| (node.id, node.id)).collect(),
        relations: RelationDiffs {
            unchanged: to_u32(document.model.relations.len()),
            ..RelationDiffs::default()
        },
        ..DocumentDiff::default()
    }
}

fn compare_readings(base: &Reading<'_>, next: &Reading<'_>) -> DocumentDiff {
    let mut pairing_work = Work::new(PAIRING_WORK);
    let pairing = pair_nodes(&base.tree, &next.tree, &mut pairing_work);
    let mut content_work = Work::new(CONTENT_WORK);
    let nodes = compare_nodes(base, next, &pairing, &mut content_work);
    let relations = compare_relations(base, next, &pairing);
    let frontmatter = compare_values(
        &base.read.parsed.frontmatter,
        &next.read.parsed.frontmatter,
        &mut content_work,
    );
    let summary = DiffSummary {
        relations_added: to_u32(relations.added.len()),
        relations_removed: to_u32(relations.removed.len()),
        relations_changed: to_u32(relations.changed.len()),
        frontmatter: to_u32(frontmatter.len()),
        ..nodes.summary
    };
    DocumentDiff {
        nodes: nodes.nodes,
        removed: nodes.removed,
        relations,
        frontmatter,
        definitions: compare_definitions(base, next),
        external: compare_external(base, next),
        diagnostics: compare_diagnostics(&base.model.diagnostics, &next.model.diagnostics),
        matches: nodes.matches,
        summary,
        source_changed: base.input.source != next.input.source,
        limited: pairing_work.limited || content_work.limited,
    }
}

/// 2 つのドキュメントの差分だけを返す
pub fn diff_documents(base: &DiffInput, next: &DiffInput) -> DocumentDiff {
    compare(base, next).diff
}

/// 読み終えた前と後のドキュメント。比べる計算だけの時間を測るために、読むことと比べることを分けて呼べるようにしたもの
#[doc(hidden)]
pub struct Prepared<'i> {
    base: Reading<'i>,
    next: Reading<'i>,
}

impl<'i> Prepared<'i> {
    pub fn of(base: &'i DiffInput, next: &'i DiffInput) -> Self {
        Prepared {
            base: Reading::of(base),
            next: Reading::of(next),
        }
    }

    pub fn compare(&self) -> DocumentDiff {
        compare_readings(&self.base, &self.next)
    }
}

/// 名前どうしの点数を覚えておくもの。覚える所の大きさを、ほかの計算と分けて測るためのもの
#[doc(hidden)]
pub struct Remembered {
    work: Work,
}

impl Remembered {
    /// 前の名前 base 個と後の名前 next 個の、全部の組の点数を順に覚える。持てる大きさを超える分は覚えない
    pub fn of(base: u32, next: u32) -> Self {
        let mut work = Work::new(0);
        for from in 0..base {
            for to in 0..next {
                work.remember(from, to, &(0..next), 0);
            }
        }
        Remembered { work }
    }

    /// 覚えるために持っていると数えた大きさ (バイト)
    pub fn counted(&self) -> u64 {
        self.work.known_bytes()
    }

    /// 覚えた組の数
    pub fn len(&self) -> usize {
        self.work.known_pairs()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

// 前か後の片方のドキュメントを読んだもの
struct Reading<'i> {
    input: &'i DiffInput,
    read: ParsedSource<'i>,
    model: GraphModel,
    // ノードごとの、直接決まる所属 (祖先から受け継いだ分は入らない)
    own_groups: IndexMap<u32, IndexSet<String>>,
    tree: CompareTree,
    // 原文の行 (ノードの行の範囲と同じ数え方)
    lines: Vec<&'i str>,
}

impl<'i> Reading<'i> {
    fn of(input: &'i DiffInput) -> Self {
        let read = ParsedSource::read(&input.source);
        let options = ModelOptions {
            types: input.types.clone(),
            hook_refs: None,
            icons: input.icons.clone(),
        };
        let (model, own_groups) = build_model_with_own_groups(
            &read.parsed.nodes,
            &read.parsed.frontmatter,
            Some(&input.source),
            &options,
        );
        let tree = CompareTree::of(&read, &own_groups);
        Reading {
            input,
            read,
            model,
            own_groups,
            tree,
            lines: counted_lines(&input.source),
        }
    }

    fn into_document(self) -> ComparedDocument {
        let list_places = self.tree.list_places();
        let entries = self.tree.entries.into_iter().map(|entry| {
            let name = NodeName {
                is_name: entry.shape.name.nameless.is_none(),
                text: entry.shape.name.text,
                container: entry.container,
            };
            (name, entry.shape.body)
        });
        let (names, bodies) = entries.unzip();
        ComparedDocument {
            parsed: Arc::unwrap_or_clone(self.read.parsed),
            model: self.model,
            names,
            bodies,
            list_places,
        }
    }

    // ノードの詳細の原文 (引用の印を外したもの)。詳細がなければ None で、中身のない詳細は空の文字
    fn details_of(&self, at: usize) -> Option<String> {
        (self.read).quoted_text(&self.read.parsed.nodes[at], &self.lines)
    }
}

#[cfg(test)]
mod samples {
    use std::fs;
    use std::path::Path;

    // リポジトリにあるドキュメント (docs/examples と testdata の .md)。順はいつも同じ
    pub(super) fn documents() -> Vec<String> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut pending = vec![root.join("docs/examples"), root.join("testdata")];
        let mut paths = Vec::new();
        while let Some(directory) = pending.pop() {
            for entry in fs::read_dir(&directory).expect("ディレクトリを読める") {
                let path = entry.expect("項目を読める").path();
                if path.is_dir() {
                    pending.push(path);
                } else if path.extension().is_some_and(|extension| extension == "md") {
                    paths.push(path);
                }
            }
        }
        paths.sort();
        let documents: Vec<String> = paths
            .iter()
            .map(|path| fs::read_to_string(path).expect("UTF-8 で読める"))
            .collect();
        assert!(documents.len() > 500, "{}", documents.len());
        documents
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_short_way_gives_the_same_result_as_comparing() {
        for source in samples::documents() {
            let input = DiffInput {
                source,
                ..DiffInput::default()
            };
            let (base, next) = (Reading::of(&input), Reading::of(&input));
            assert_eq!(
                compare_readings(&base, &next),
                nothing_changed(&next.into_document()),
                "{}",
                input.source
            );
        }
    }
}
