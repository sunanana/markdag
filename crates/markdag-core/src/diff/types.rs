// 差分のデータの形。JSON の欄の名前は JavaScript の公開の型と同じ (camelCase)。base が前のドキュメント、next が後のドキュメントで、
// ノードの番号は id が後、baseId が前。無い値は、必ずある欄では null、変化があるときだけの欄では欄ごと省く。
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};

use crate::model::util::{JsValue, marked_map};
use crate::types::{Diagnostic, NodeKind, RelationKind, TagLink, TaskState};

/// 比べるドキュメント 1 つ分の入力。原文と、原文が指す外のファイルの中身 (キーは原文に書いたとおりの文字。
/// 利用者が決めるキーなので、読むときに境界の印の包みを外す)
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffInput {
    pub source: String,
    /// markdag.types.$ref の中身
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "marked_map::deserialize"
    )]
    pub types: Option<IndexMap<String, JsValue>>,
    /// markdag.icons.$ref の中身
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "marked_map::deserialize"
    )]
    pub icons: Option<IndexMap<String, JsValue>>,
    /// 相対パスで書いたロゴの SVG の文字
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "marked_map::deserialize"
    )]
    pub logos: Option<IndexMap<String, String>>,
}

/// 2 つのドキュメントの差分
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentDiff {
    /// 足した・変わった・動いたノード (後の番号の順)
    pub nodes: Vec<NodeDiff>,
    /// 消えたノード (前の番号の順)。枝ごと消えたら配下も 1 つずつ入る
    pub removed: Vec<RemovedNode>,
    pub relations: RelationDiffs,
    pub frontmatter: Vec<ValueChange>,
    /// $ref のファイルを重ねたあとの定義
    pub definitions: DefinitionDiffs,
    pub external: Vec<ExternalChange>,
    pub diagnostics: DiagnosticDiffs,
    /// 組になったノード全部 ([前の番号, 後の番号]。後の番号の順)
    pub matches: Vec<(u32, u32)>,
    pub summary: DiffSummary,
    /// 原文の文字が違うか
    pub source_changed: bool,
    /// 大きすぎて、どこかの比較を粗くしたか
    pub limited: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationDiffs {
    pub added: Vec<RelationRef>,
    pub removed: Vec<RelationRef>,
    pub changed: Vec<RelationChange>,
    pub unchanged: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefinitionDiffs {
    pub groups: KeyedChanges,
    pub tag_keys: KeyedChanges,
    pub icon_aliases: KeyedChanges,
    /// 両方にあるグループの定義の順が違うときだけ (枠の内と外が替わる)
    pub group_order: Option<OrderChange>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderChange {
    pub from: Vec<String>,
    pub to: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticDiffs {
    pub added: Vec<Diagnostic>,
    pub resolved: Vec<Diagnostic>,
}

/// 件数。ノードは counted が真のものだけを数える
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSummary {
    pub added: u32,
    pub removed: u32,
    pub changed: u32,
    pub moved: u32,
    pub relations_added: u32,
    pub relations_removed: u32,
    pub relations_changed: u32,
    pub frontmatter: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Base,
    Next,
}

/// どちらのドキュメントのノードか
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeSide {
    pub side: Side,
    pub id: u32,
}

/// NodeSide に 1 行目の文字を付けたもの
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeRef {
    pub side: Side,
    pub id: u32,
    pub label: String,
}

impl NodeRef {
    pub fn node(&self) -> NodeSide {
        NodeSide {
            side: self.side,
            id: self.id,
        }
    }
}

/// 後の図の中の場所。parent が None なら図の一番上、after は同じ親の直前の兄弟 (先頭なら None)
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub parent: Option<NodeRef>,
    pub after: Option<NodeRef>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NodeStatus {
    Added,
    Moved,
    Changed,
}

/// 前と後のノードを組にした理由
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MatchReason {
    Id,
    Exact,
    Similar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChangeKind {
    NodeKind,
    Content,
    Format,
    Details,
    Tag,
    /// 値の増減はなく、値のリンクだけが違う
    TagLink,
    Task,
    Milestone,
    Group,
    RefId,
    Icon,
    Fold,
}

/// 変化が画面のどこに出るか。None は画面に出ない
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Surface {
    Node,
    Details,
    Tags,
    None,
}

/// 何が変わったかと、それが画面のどこに出るか
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRef {
    pub kind: ChangeKind,
    pub surface: Surface,
}

/// 値の変化。from が前、to が後
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FromTo<T> {
    pub from: T,
    pub to: T,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetChange {
    pub added: Vec<String>,
    pub removed: Vec<String>,
}

impl SetChange {
    pub fn is_empty(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeDiff {
    pub id: u32,
    pub base_id: Option<u32>,
    /// 後の原文の行 (1 始まり)
    pub line: Option<u32>,
    /// 後の 1 行目の文字。名前のないノードは空
    pub label: String,
    pub kind: NodeKind,
    /// 件数に入れるか。足した・消えたのうち、名前のないルートだけ偽
    pub counted: bool,
    /// 動いて中身も変わったら Moved
    pub status: NodeStatus,
    /// 組にした理由 (足したノードは None)
    #[serde(rename = "match")]
    pub matched: Option<MatchReason>,
    pub changes: Vec<ChangeRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_kind: Option<FromTo<NodeKind>>,
    /// 名前と、続きの行・表・コード (詳細とタスクの記号を除く)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<ContentDiff>,
    /// 文字は同じで飾りだけ違うときの、飾りを当てる前の HTML
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<FromTo<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<DetailsDiff>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<TagChange>>,
    /// None の側はタスクではない
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<FromTo<Option<TaskState>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub milestone: Option<FromTo<bool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub groups: Option<GroupsChange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<FromTo<Option<String>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icons: Option<Vec<IconChange>>,
    /// 0 = なし、1 = そのノード、2 = 配下もすべて
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fold: Option<FromTo<u8>>,
    #[serde(rename = "move", skip_serializing_if = "Option::is_none")]
    pub moved: Option<NodeMove>,
}

/// 詳細の変化。lines は原文の行、content は描いた文字。format は、描いた文字が同じで、飾りやリンク先だけが違うときの HTML
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailsDiff {
    pub lines: Vec<LineDiff>,
    pub content: ContentDiff,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<FromTo<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChangeStatus {
    Added,
    Removed,
    Changed,
}

/// タグのキー 1 つの変化。added と removed は増えた値と消えた値 (表示の文字)
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagChange {
    pub key: String,
    pub status: ChangeStatus,
    pub added: Vec<String>,
    pub removed: Vec<String>,
    /// 前と後の両方にある値のうち、リンクの違うもの。1 つもなければ JSON から省く
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<TagLinkChange>,
}

impl TagChange {
    /// キーか値の増減があるか。偽なら、リンクだけが違う
    pub fn changes_values(&self) -> bool {
        self.status != ChangeStatus::Changed || !self.added.is_empty() || !self.removed.is_empty()
    }
}

/// 値 1 つのリンクの変化。value は表示の文字で、None の側ではリンクが付いていない
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagLinkChange {
    pub value: String,
    pub from: Option<LinkTarget>,
    pub to: Option<LinkTarget>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    pub href: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

impl From<&TagLink> for LinkTarget {
    fn from(link: &TagLink) -> Self {
        LinkTarget {
            href: link.href.clone(),
            title: link.title.clone(),
        }
    }
}

/// 所属の変化。own はそのノードに直接決まる所属、effective は親から受け継いだ分も入れた所属
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupsChange {
    pub own: SetChange,
    pub effective: SetChange,
}

/// 表示先 1 つでのロゴの変化 (alias の名前)。redefined は alias の定義か絵が変わったもの
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IconChange {
    pub surface: Surface,
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub redefined: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MoveKind {
    /// 別の親へ
    Reparent,
    /// 同じ親の中の並べ替え
    Reorder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeMove {
    pub kind: MoveKind,
    pub from: Place,
    pub to: Place,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedNode {
    pub base_id: u32,
    /// 前の原文の行 (1 始まり)
    pub line: Option<u32>,
    pub label: String,
    pub kind: NodeKind,
    pub counted: bool,
    /// 残像の場所
    pub at: Place,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Op {
    Equal,
    Insert,
    Delete,
}

/// コードのブロックとその行の op。Change は前と後の行を組にして、中の違いを持つもの
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CodeOp {
    Equal,
    Insert,
    Delete,
    Change,
}

impl From<Op> for CodeOp {
    fn from(op: Op) -> Self {
        match op {
            Op::Equal => CodeOp::Equal,
            Op::Insert => CodeOp::Insert,
            Op::Delete => CodeOp::Delete,
        }
    }
}

/// 前と後を 1 本に並べたもの。Equal と Insert をつなぐと後の中身、Equal と Delete をつなぐと前の中身になる
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentDiff {
    pub parts: Vec<ContentPart>,
}

/// 中身の中のまとまり。Block は段落など、Item はリストの項目、Row と Cell は表の行とセル
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Enclosure {
    Block,
    Item,
    Row,
    Cell,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ContentPart {
    /// 続いた同じ op の文字は 1 つ
    Text {
        op: Op,
        text: String,
    },
    /// 行の中の改行
    Break {
        op: Op,
    },
    Open {
        op: Op,
        of: Enclosure,
    },
    Close {
        op: Op,
        of: Enclosure,
    },
    Math {
        op: Op,
        tex: String,
        block: bool,
    },
    Image {
        op: Op,
        src: String,
        alt: String,
    },
    Icon {
        op: Op,
        alias: String,
    },
    Code {
        op: CodeOp,
        base_language: Option<String>,
        language: Option<String>,
        lines: Vec<CodeLine>,
    },
}

/// コードの 1 行。text は行がそのまま残った・足した・消えたとき、parts は行の中が変わったとき
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeLine {
    pub op: CodeOp,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parts: Option<Vec<LineDiff>>,
}

/// 行 (詳細の原文の行) か、行の中の文字の続き
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineDiff {
    pub op: Op,
    pub text: String,
}

/// 線 1 本。index は、足した線は後の、消した線は前のモデルの relations の添字
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationRef {
    pub index: u32,
    pub kind: RelationKind,
    pub source: NodeRef,
    pub target: NodeRef,
}

/// 種類だけが変わった線。index は後のモデルの relations の添字
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationChange {
    pub index: u32,
    pub source: NodeRef,
    pub target: NodeRef,
    pub from: RelationKind,
    pub to: RelationKind,
}

/// frontmatter の中の場所の 1 段 (キーか、並びの添字)
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(untagged)]
pub enum ValueStep {
    Index(u32),
    Key(String),
}

/// 値の変化。from がなければ足した、to がなければ消した。並びの添字は、消したものは前の、足したものは後のもの
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueChange {
    pub path: Vec<ValueStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<JsValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<JsValue>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyedChanges {
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub changed: Vec<KeyedChange>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyedChange {
    pub key: String,
    pub from: JsValue,
    pub to: JsValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ExternalKind {
    Types,
    Icons,
    Logo,
}

/// 外のファイルの変化。reference は原文に書いた文字
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalChange {
    pub kind: ExternalKind,
    #[serde(rename = "ref")]
    pub reference: String,
    pub status: ChangeStatus,
}

/// 差分のうち、見えている分と隠れている分を数えるのに使う欄だけのもの。JavaScript が DocumentDiff を渡すときは、この欄だけを読む。
/// 欄の名前は DocumentDiff と同じ
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountedDiff {
    pub nodes: Vec<CountedNode>,
    pub removed: Vec<CountedRemoval>,
    pub relations: CountedRelations,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountedNode {
    pub id: u32,
    #[serde(deserialize_with = "required")]
    pub base_id: Option<u32>,
    pub counted: bool,
    pub status: NodeStatus,
    pub changes: Vec<ChangeRef>,
    /// 動いたノードだけが持つ
    #[serde(rename = "move", default)]
    pub moved: Option<CountedMove>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountedMove {
    pub from: ParentPlace,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountedRemoval {
    pub base_id: u32,
    pub counted: bool,
    pub at: ParentPlace,
}

/// 後の図の中の場所の、親だけ。None なら図の一番上
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParentPlace {
    #[serde(deserialize_with = "required")]
    pub parent: Option<NodeSide>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountedRelations {
    pub added: Vec<LineEnds>,
    pub removed: Vec<LineEnds>,
    pub changed: Vec<LineEnds>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineEnds {
    pub source: NodeSide,
    pub target: NodeSide,
}

// null はよいが、欄がないのは誤りにする (Option の既定の読み方では、欄がなくても None になる)
fn required<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    Option::deserialize(deserializer)
}

impl From<&DocumentDiff> for CountedDiff {
    fn from(diff: &DocumentDiff) -> Self {
        let nodes = diff.nodes.iter().map(|node| CountedNode {
            id: node.id,
            base_id: node.base_id,
            counted: node.counted,
            status: node.status,
            changes: node.changes.clone(),
            moved: node.moved.as_ref().map(|moved| CountedMove {
                from: ParentPlace::from(&moved.from),
            }),
        });
        let removed = diff.removed.iter().map(|node| CountedRemoval {
            base_id: node.base_id,
            counted: node.counted,
            at: ParentPlace::from(&node.at),
        });
        let ends = |source: &NodeRef, target: &NodeRef| LineEnds {
            source: source.node(),
            target: target.node(),
        };
        let all = |lines: &[RelationRef]| -> Vec<LineEnds> {
            (lines.iter())
                .map(|line| ends(&line.source, &line.target))
                .collect()
        };
        CountedDiff {
            nodes: nodes.collect(),
            removed: removed.collect(),
            relations: CountedRelations {
                added: all(&diff.relations.added),
                removed: all(&diff.relations.removed),
                changed: (diff.relations.changed.iter())
                    .map(|line| ends(&line.source, &line.target))
                    .collect(),
            },
        }
    }
}

impl From<&Place> for ParentPlace {
    fn from(place: &Place) -> Self {
        ParentPlace {
            parent: place.parent.as_ref().map(NodeRef::node),
        }
    }
}

/// 後の図の、今の開閉と見せ方
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffVisibility {
    /// 後のドキュメントのノード
    pub nodes: Vec<NodeParent>,
    /// 閉じているノード
    pub folded: Vec<u32>,
    /// 詳細が見えていないノード
    pub details_hidden: Vec<u32>,
    /// タグが見えていないノード
    pub tags_hidden: Vec<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeParent {
    pub id: u32,
    pub parent: Option<u32>,
}

/// 図に見えている差分
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisibleDiff {
    /// 図に出ているノードのうち、差分のあるもの
    pub nodes: Vec<VisibleNode>,
    /// 残像の場所が図に出ている、消えたノード (前の番号)
    pub removed: Vec<u32>,
    /// 移動元の残像の場所が図に出ている、動いたノード (前の番号)
    pub moved_from: Vec<u32>,
    /// 閉じた枝ごとの、中に隠れた件数
    pub closed: Vec<ClosedBranch>,
    pub visible: u32,
    pub hidden: u32,
    pub relations: Vec<VisibleRelation>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisibleNode {
    pub id: u32,
    pub shown: Vec<ChangeRef>,
    pub hidden: Vec<ChangeRef>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedBranch {
    pub id: u32,
    pub added: u32,
    pub changed: u32,
    pub moved: u32,
    pub removed: u32,
}

/// 図に出ている線の差分。index は差分のデータの、status の並びの添字
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisibleRelation {
    pub status: ChangeStatus,
    pub index: u32,
    pub source: NodeSide,
    pub target: NodeSide,
}
