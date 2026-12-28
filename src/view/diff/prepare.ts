// 前と後のドキュメントから、差分を描くために図へ渡す値を作る。DOM に触らない。
// 消えたノードの中身は差分のデータに入らないので、前のドキュメントを解析してモデルにしたものを一緒に持つ。
// 入力の形は、図や原文を変える前に確かめられるよう、比べる計算に渡す前にここで見る
import { diffDocuments, type DiffInput, type DocumentDiff, type NodeDiff } from '../../diff/diff';
import { renderDocument, type GraphModel } from '../../model/model';
import { isRecord } from '../../model/util';
import type { ParsedDocument } from '../../parse/document';
import { MarkdagError } from '../../wasm/boundary';
import { nodeIconRefs } from '../icons';

// 比べた結果と、残像を描くための前のドキュメント。prepareViewDiff で作る。
// 描くための値で、比べ直すための入力 (前の原文) は持たない
export interface ViewDiff {
    diff: DocumentDiff;
    base: {
        parsed: ParsedDocument;
        model: GraphModel;
        // 相対パスのロゴの SVG の文字
        logos: Record<string, string>;
    };
}

// 前 (base) と後 (next) を比べ、図の setDocument に渡す値を作る。原文は、どちらもフックで変換したあとの (描く) もの
export function prepareViewDiff(base: string | DiffInput, next: string | DiffInput): ViewDiff {
    const before = readDiffInput('prepareViewDiff', 'base', base);
    const after = readDiffInput('prepareViewDiff', 'next', next);
    const document = renderDocument(before.source, { types: before.types, icons: before.icons });
    return viewDiffOf(diffDocuments(before, after), document, before.logos);
}

export function viewDiffOf(diff: DocumentDiff, { parsed, model }: { parsed: ParsedDocument; model: GraphModel }, logos: Record<string, string> = {}): ViewDiff {
    return { diff, base: { parsed, model, logos } };
}

// 消えたロゴを描くために、図の置き場に要る ref (set:name)。相対パスの絵は、前のドキュメントと一緒に渡されたものだけを使う。
// 消えたタグと値に付いていたロゴは、ロゴの変化 (icons) には入らないので、タグの変化も見る
export function goneIconRefs({ diff, base }: ViewDiff): string[] {
    const ids = [...diff.removed.map(({ baseId }) => baseId), ...diff.nodes.flatMap(({ baseId, icons, tags }) => (baseId !== null && (icons || tags) ? [baseId] : []))];
    const refs = ids.flatMap((id) => {
        const node = base.parsed.nodes[id - 1];
        return node ? [...nodeIconRefs(node, base.model.tagsOf.get(id) ?? [], base.model)] : [];
    });
    return [...new Set(refs)].filter((ref) => ref.includes(':'));
}

// 絵か対応の変わったロゴ。名前、詳細、タグのそれぞれに 1 つ
type IconChange = NonNullable<NodeDiff['icons']>[number];

// その名前のロゴを、前か後のドキュメントの絵で描けるか
export type CanDrawIcon = (name: string, side: 'base' | 'next') => boolean;

// 図に絵で出るロゴだけにした変化。前にだけあるロゴは前の絵、後にだけあるロゴは後の絵、定義の変わったロゴはどちらかの絵で見る。
// 同じ場所のほかのロゴが描けても、描けないロゴは文字のままなので、名前ごとに見る
function drawnIconsOf({ surface, added, removed, redefined }: IconChange, canDraw: CanDrawIcon): IconChange[] {
    const drawn = {
        surface,
        added: added.filter((name) => canDraw(name, 'next')),
        removed: removed.filter((name) => canDraw(name, 'base')),
        redefined: redefined.filter((name) => canDraw(name, 'base') || canDraw(name, 'next')),
    };
    return drawn.added.length + drawn.removed.length + drawn.redefined.length > 0 ? [drawn] : [];
}

// 図に出る変化だけにした差分。印も短い文字も付けようのない変化を、変わっていないものとして描くため。
// 出ないのは、親から受け継いでいるグループの書き足し (色帯も枠も同じ) と、前の絵も後の絵もなくて文字のままのロゴ (canDraw が false)。
// 図に出る変化が 1 つもないノードは入れない
export function drawnPartOf(diff: DocumentDiff, canDraw: CanDrawIcon): DocumentDiff {
    const nodes = diff.nodes.flatMap((node) => {
        const icons = node.icons?.flatMap((change) => drawnIconsOf(change, canDraw));
        const changes = node.changes.filter(({ kind, surface }) => (kind === 'group' ? surface !== 'none' : kind !== 'icon' || icons?.some((change) => change.surface === surface)));
        if (icons === undefined && changes.length === node.changes.length) return [node];
        return node.status === 'changed' && changes.length === 0 ? [] : [{ ...node, changes, icons }];
    });
    return { ...diff, nodes };
}

// 図に出る変化が、2 つの間で違うノードの番号。同じ場所で、絵で出るロゴの名前だけが違うときも含める
export function differingNodes(before: DocumentDiff, after: DocumentDiff): Set<number> {
    const drawnIn = ({ nodes }: DocumentDiff): Map<number, string> => new Map(nodes.map(({ id, changes, icons }) => [id, JSON.stringify([changes.map(({ kind, surface }) => [kind, surface]), icons])]));
    const [was, now] = [drawnIn(before), drawnIn(after)];
    return new Set([...was.keys(), ...now.keys()].filter((id) => was.get(id) !== now.get(id)));
}

// 図に描く変化があるか。frontmatter の題のように図に出ないものと、名前のない入れ物の出入りだけなら false
export function hasDrawnChange({ nodes, removed, relations }: DocumentDiff): boolean {
    return [...nodes, ...removed].some(({ counted }) => counted) || relations.added.length + relations.removed.length + relations.changed.length > 0;
}

// 参照先のファイルの中身
export type References = Pick<DiffInput, 'types' | 'icons' | 'logos'>;

const invalid = (caller: string, message: string): MarkdagError => new MarkdagError(caller, 'invalid-input', `${caller}: ${message}`);

export function readSource(caller: string, name: string, value: unknown): string {
    if (typeof value !== 'string') throw invalid(caller, `${name} は原文の文字列で渡します`);
    return value;
}

// 参照先の値を、入れ子の中身まで写す。素のオブジェクトと配列のほかは、比べる計算に渡すときと同じく JSON にした形にする
function copied(value: unknown, copies = new Map<object, unknown>()): unknown {
    if (typeof value !== 'object' || value === null) return value;
    const known = copies.get(value);
    if (known !== undefined) return known;
    if (Array.isArray(value)) {
        const list: unknown[] = [];
        copies.set(value, list);
        for (const item of value) list.push(copied(item, copies));
        return list;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if ((prototype !== Object.prototype && prototype !== null) || typeof (value as { toJSON?: unknown }).toJSON === 'function') return JSON.parse(JSON.stringify(value) ?? 'null');
    const copy = {};
    copies.set(value, copy);
    for (const [key, item] of Object.entries(value)) Object.defineProperty(copy, key, { value: copied(item, copies), configurable: true, enumerable: true, writable: true });
    return copy;
}

// 参照先を、今の中身で止めたもの (ロゴは文字だけなので、受け取ったときの写しのままでよい)
export function frozenReferences({ types, icons, logos }: References): References {
    return { types: copied(types) as References['types'], icons: copied(icons) as References['icons'], logos };
}

// 渡された参照先だけを確かめて写す。渡したあとで呼び出し側が中身を書き換えても、比べた値と描いた値がずれないようにする
export function readReferences(caller: string, prefix: string, value: References): References {
    const read: References = {};
    for (const key of ['types', 'icons', 'logos'] as const) {
        const given: unknown = value[key];
        if (given === undefined) continue;
        if (!isRecord(given)) throw invalid(caller, `${prefix}${key} は、原文に書いたパスをキーにしたオブジェクトで渡します`);
        if (key !== 'logos') {
            read[key] = copied(given) as Record<string, unknown>;
            continue;
        }
        const logos = { ...given };
        const wrong = Object.keys(logos).find((path) => typeof logos[path] !== 'string');
        if (wrong !== undefined) throw invalid(caller, `${prefix}logos の「${wrong}」は SVG の文字列で渡します`);
        read.logos = logos as Record<string, string>;
    }
    return read;
}

export function readDiffInput(caller: string, name: string, value: string | DiffInput): DiffInput {
    if (typeof value === 'string') return { source: value };
    if (!isRecord(value)) throw invalid(caller, `${name} は原文の文字列か { source, types, icons, logos } で渡します`);
    return { source: readSource(caller, `${name}.source`, value.source), ...readReferences(caller, `${name}.`, value) };
}
