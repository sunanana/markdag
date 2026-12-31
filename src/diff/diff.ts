// 2 つの markdag ドキュメントの差分の包みと、その型。比べる計算 (diffDocuments) と、今の開閉で図に見えている分を数える計算 (visibleDiff) は
// どちらも Rust (wasm) が行う。ここは入力を境界の形にそろえるだけで、描くことと、前のドキュメントを覚えておくことは受け持たない。
// base が前、next が後のドキュメント。ノードの番号は id が後、baseId が前。
// 比べることは失敗しない (frontmatter を読めないドキュメントは、読めなかった結果と診断を比べる)。入力の形が違うときは MarkdagError、
// wasm を init する前に呼ぶと WasmNotReadyError を投げる。
import type { RelationKind } from '../layout/input-types';
import type { Diagnostic } from '../model/model';
import type { TaskState } from '../parse/document';
import { callJson, markUndefined } from '../wasm/boundary';

// 比べるドキュメント 1 つ分。外のファイルの中身は、原文に書いたとおりの文字をキーにして渡す (markdag はファイルを読まない)
export interface DiffInput {
    source: string;
    // markdag.types.$ref の中身 (RenderOptions の types と同じ形)
    types?: Record<string, unknown>;
    // markdag.icons.$ref の中身
    icons?: Record<string, unknown>;
    // 相対パスで書いたロゴの SVG の文字。絵の違いは、前と後の両方に渡したロゴだけ比べる
    logos?: Record<string, string>;
}

export interface DocumentDiff {
    // 足した・変わった・動いたノード (後の番号の順)。変わっていないノードは入らない
    nodes: NodeDiff[];
    // 消えたノード (前の番号の順)。枝ごと消えたら、配下も 1 つずつ入る
    removed: RemovedNode[];
    relations: { added: RelationRef[]; removed: RelationRef[]; changed: RelationChange[]; unchanged: number };
    frontmatter: ValueChange[];
    // $ref のファイルを重ねたあとの定義。groupOrder は、両方にあるグループの定義の順が違うときだけ (枠の内と外が替わる)
    definitions: { groups: KeyedChanges; tagKeys: KeyedChanges; iconAliases: KeyedChanges; groupOrder: { from: string[]; to: string[] } | null };
    external: Array<{ kind: 'types' | 'icons' | 'logo'; ref: string; status: 'added' | 'removed' | 'changed' }>;
    diagnostics: { added: Diagnostic[]; resolved: Diagnostic[] };
    // 組になったノード全部。[前の番号, 後の番号] (後の番号の順)
    matches: Array<[number, number]>;
    // 件数。ノードは counted が true のものだけを数える
    summary: { added: number; removed: number; changed: number; moved: number; relationsAdded: number; relationsRemoved: number; relationsChanged: number; frontmatter: number };
    // 原文の文字が違うか (改行の種類だけの違いも true)
    sourceChanged: boolean;
    // 大きすぎて、どこかの比較を粗くしたか
    limited: boolean;
}

export type NodeKind = 'heading' | 'item' | 'root' | 'block';

// どちらのドキュメントのノードか
export interface NodeSide {
    side: 'base' | 'next';
    id: number;
}

export interface NodeRef extends NodeSide {
    // 1 行目の文字
    label: string;
}

// 後の図の中の場所。parent は親で、null なら図の一番上。after は同じ並びの直前の兄弟で、null ならその並びの先頭。
// 親か直前の兄弟が消えたノードなら side が 'base'
export interface Place {
    parent: NodeRef | null;
    after: NodeRef | null;
}

export interface NodeDiff {
    id: number;
    // 足したノードは null
    baseId: number | null;
    // 後の原文の行 (1 始まり)
    line: number | null;
    // 後の 1 行目の文字。名前のないノードは ''
    label: string;
    kind: NodeKind;
    // 件数に入れるか。足した・消えたのうち、名前のないルートだけ false
    counted: boolean;
    // 動いて中身も変わったら 'moved'
    status: 'added' | 'moved' | 'changed';
    // 前のノードと組にした理由。足したノードは null
    match: 'id' | 'exact' | 'similar' | null;
    // 足したノードは空
    changes: ChangeRef[];
    // ここから下は、その種類の変化があるときだけ入る
    nodeKind?: { from: NodeKind; to: NodeKind };
    // 名前と、続きの行・表・コード (詳細とタスクの記号を除く)
    content?: ContentDiff;
    // 文字は同じで飾りだけ違うときの、数式とコードの飾りを付ける前の HTML
    format?: { from: string; to: string };
    // lines は原文の行、content は描いた文字。format は、描いた文字が同じで飾りやリンク先だけが違うときの、前後の詳細の HTML
    details?: { lines: LineDiff[]; content: ContentDiff; format?: { from: string; to: string } };
    // added と removed は増えた値と消えた値 (表示の文字)。links は、前と後の両方にある値のうちリンクの違うもので、あるときだけ入る
    tags?: Array<{ key: string; status: 'added' | 'removed' | 'changed'; added: string[]; removed: string[]; links?: TagLinkChange[] }>;
    // null の側はタスクではない
    task?: { from: TaskState | null; to: TaskState | null };
    milestone?: { from: boolean; to: boolean };
    // own はそのノードに直接決まる所属、effective は親から受け継いだ分も入れた所属
    groups?: { own: SetChange; effective: SetChange };
    refId?: { from: string | null; to: string | null };
    // alias の名前。表示先ごとに 1 つ。redefined は alias の定義か絵が変わったもの
    icons?: Array<{ surface: 'node' | 'details' | 'tags'; added: string[]; removed: string[]; redefined: string[] }>;
    // 初めの開閉の印。0 はなし、1 はそのノード、2 は配下もすべて
    fold?: { from: 0 | 1 | 2; to: 0 | 1 | 2 };
    // reparent は別の親へ、reorder は同じ親の中の並べ替え
    move?: { kind: 'reparent' | 'reorder'; from: Place; to: Place };
}

export interface SetChange {
    added: string[];
    removed: string[];
}

// リンクの移る先。title は、`[表示](URL "題")` の題
export interface LinkTarget {
    href: string;
    title?: string;
}

// タグの値 1 つのリンクの変化。value は表示の文字。null の側ではリンクが付いていない
export interface TagLinkChange {
    value: string;
    from: LinkTarget | null;
    to: LinkTarget | null;
}

// 'tag-link' は、値の増減がなく、値のリンクだけが違う
export type ChangeKind = 'node-kind' | 'content' | 'format' | 'details' | 'tag' | 'tag-link' | 'task' | 'milestone' | 'group' | 'ref-id' | 'icon' | 'fold';

// 何が変わったかと、それが画面のどこに出るか ('none' は画面に出ない)
export interface ChangeRef {
    kind: ChangeKind;
    surface: 'node' | 'details' | 'tags' | 'none';
}

export interface RemovedNode {
    baseId: number;
    // 前の原文の行 (1 始まり)
    line: number | null;
    label: string;
    kind: NodeKind;
    counted: boolean;
    // 消えたノードを描くときの、後の図の中の場所
    at: Place;
}

export type Op = 'equal' | 'insert' | 'delete';

// 前と後を 1 本に並べたもの。equal と insert をつなぐと後の中身、equal と delete をつなぐと前の中身になる
export interface ContentDiff {
    parts: ContentPart[];
}

// break は行の中の改行。open と close は、段落・リストの項目・表の行・セルの始まりと終わり
export type ContentPart =
    | { kind: 'text'; op: Op; text: string }
    | { kind: 'break'; op: Op }
    | { kind: 'open' | 'close'; op: Op; of: 'block' | 'item' | 'row' | 'cell' }
    | { kind: 'math'; op: Op; tex: string; block: boolean }
    | { kind: 'image'; op: Op; src: string; alt: string }
    | { kind: 'icon'; op: Op; alias: string }
    | { kind: 'code'; op: Op | 'change'; baseLanguage: string | null; language: string | null; lines: CodeLine[] };

// コードの 1 行。change は前と後の行を組にしたもので、行の中の違いを持つ
export type CodeLine = LineDiff | { op: 'change'; parts: LineDiff[] };

export interface LineDiff {
    op: Op;
    text: string;
}

// index は GraphModel の relations の添字。足した線は後の、消した線は前のモデルのもの
export interface RelationRef {
    index: number;
    kind: RelationKind;
    source: NodeRef;
    target: NodeRef;
}

// 種類だけが変わった線。index は後のモデルの relations の添字
export interface RelationChange {
    index: number;
    source: NodeRef;
    target: NodeRef;
    from: RelationKind;
    to: RelationKind;
}

// from の欄がなければ足した、to の欄がなければ消した (値のない YAML の値は null)。並びの添字は、消したものは前の、足したものは後のもの
export interface ValueChange {
    path: Array<string | number>;
    from?: unknown;
    to?: unknown;
}

export interface KeyedChanges {
    added: string[];
    removed: string[];
    changed: Array<{ key: string; from: unknown; to: unknown }>;
}

// 後の図の、今の開閉と見せ方。ドキュメントにない番号は無視する
export interface DiffVisibility {
    // 後のドキュメントのノード (parseDocument の nodes をそのまま渡せる)
    nodes: ReadonlyArray<{ id: number; parent: number | null }>;
    // 閉じているノード
    folded: readonly number[];
    // 詳細が見えていないノード
    detailsHidden: readonly number[];
    // タグが見えていないノード
    tagsHidden: readonly number[];
}

export interface VisibleDiff {
    // 図に出ているノードのうち、差分のあるもの
    nodes: Array<{ id: number; shown: ChangeRef[]; hidden: ChangeRef[] }>;
    // 残像の場所が図に出ている、消えたノード (前の番号。件数に入れない、名前のないルートも入る)
    removed: number[];
    // 移動元の残像の場所が図に出ている、動いたノード (前の番号)
    movedFrom: number[];
    // 閉じた枝ごとの、中に隠れた件数
    closed: Array<{ id: number; added: number; changed: number; moved: number; removed: number }>;
    // 見えている差分と隠れている差分の件数 (ノード単位)。合わせると summary の added・removed・changed・moved の合計
    visible: number;
    hidden: number;
    // 図に出ている線の差分。index は DocumentDiff の relations の、status の並びの添字。端が閉じた枝の中なら、
    // 図に出ている一番近い祖先に読み替える。読み替えて両端が同じになった線は入らない
    relations: Array<{ status: 'added' | 'removed' | 'changed'; index: number; source: NodeSide; target: NodeSide }>;
}

// 2 つのドキュメントを比べる。文字を渡すと、外のファイルの中身なしの原文として読む
export function diffDocuments(base: string | DiffInput, next: string | DiffInput): DocumentDiff {
    return callJson<DocumentDiff>('diff_documents', { base: inputOf(base), next: inputOf(next) });
}

// 今の開閉と見せ方で、差分を、図に見えているものと、見えていないもの (閉じた枝の中、出していない詳細やタグ、図に描かないもの) に分ける。
// 開閉のたびに呼ぶので、数えるのに使う欄だけを境界に送る。使わない欄 (変わった文字、ノードの HTML、設定の値など) の形は見ない
export function visibleDiff(diff: DocumentDiff, visibility: DiffVisibility): VisibleDiff {
    return callJson<VisibleDiff>('visible_diff', { diff: countedDiff(diff), visibility: shownState(visibility) });
}

type Picker = (value: unknown) => unknown;

// 値から、名前を挙げた欄だけを取り出すもの。形の違う値は、そのまま送って境界の誤りにする (欄がなければ、ないまま送る)
const fields =
    (picks: Record<string, Picker>): Picker =>
    (value) => {
        if (typeof value !== 'object' || value === null) return value;
        const given = value as Record<string, unknown>;
        return Object.fromEntries(Object.entries(picks).map(([name, pick]) => [name, pick(given[name])]));
    };
const each =
    (pick: Picker): Picker =>
    (value) =>
        Array.isArray(value) ? value.map(pick) : value;
const asIs: Picker = (value) => value;

// 境界で読む欄。Rust の側の型 (CountedDiff と DiffVisibility) と同じ
const nodeSide = fields({ side: asIs, id: asIs });
const parentPlace = fields({ parent: nodeSide });
const lineEnds = each(fields({ source: nodeSide, target: nodeSide }));
const countedDiff = fields({
    nodes: each(fields({ id: asIs, baseId: asIs, counted: asIs, status: asIs, changes: asIs, move: fields({ from: parentPlace }) })),
    removed: each(fields({ baseId: asIs, counted: asIs, at: parentPlace })),
    relations: fields({ added: lineEnds, removed: lineEnds, changed: lineEnds }),
});
const shownState = fields({ nodes: each(fields({ id: asIs, parent: asIs })), folded: asIs, detailsHidden: asIs, tagsHidden: asIs });

// 外のファイルの値は、描くときと同じく undefined を印にして送る。形の違う入力は、そのまま送って境界の誤りにする
function inputOf(input: string | DiffInput): unknown {
    if (typeof input === 'string') return { source: input };
    return { ...input, types: markUndefined(input?.types), icons: markUndefined(input?.icons) };
}
