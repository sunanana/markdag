// 文書の文字を畳んで覚え (corpus)、打った文字に一致するノードとグループを文書の順に並べる (DOM を使わない)。
// 重い処理 (HTML を読んで畳む) は文書 1 つにつき 1 回で、打つたびに行うのは覚えた文字の中を探すことだけにする。
// 詳細とタグを探すかどうかは見せ方の切り替えで変わるので、覚えずに探すたびに聞く。
// 畳まれているか、移る先のノード、閉じた枝の中の件数も、木の形と一致だけから決める。
import { groupTextOf, type GraphModel } from '../model/model';
import { tagLabel } from '../model/tags';
import type { ParsedDocument } from '../parse/document';
import type { ShownPlaces } from '../view/search-port';
import { runsOf, type RunNode } from './runs';
import { findRanges, foldText, labelText, type FoldedText, type TextRange } from './text';

export type { ShownPlaces } from '../view/search-port';

export interface FoldedRun extends FoldedText {
    text: string;
}

export interface CorpusNode {
    id: number;
    parent: number | null;
    refText: string;
    // 一覧に出す名前。文字がなければ「$id」か「名前のないノード」
    title: string;
    name: FoldedRun[];
    details: FoldedRun[];
    // 画面に出る形のタグの文字を、空白 1 つでつないだもの
    tags: FoldedRun | null;
    // ノードの右に文字で出ているグループの名前
    groups: FoldedRun | null;
}

export interface CorpusGroup {
    id: string;
    // text は SVG の文字と同じ形に詰めた枠の名前。範囲もその文字の位置
    label: FoldedRun;
    // 文書の順
    members: number[];
}

// 文書 1 つぶんの、畳んだ文字。nodes は id の順 (nodes[id - 1])
export interface Corpus {
    nodes: CorpusNode[];
    groups: CorpusGroup[];
}

export type ReadHtml = (html: string) => RunNode;

const foldedRun = (text: string, pre = false): FoldedRun => ({ text, ...foldText(text, pre) });

export function corpusOf(parsed: ParsedDocument, model: GraphModel, read: ReadHtml): Corpus {
    const members = new Map<string, number[]>();
    const nodes = parsed.nodes.map((node): CorpusNode => {
        for (const group of model.groupsOf.get(node.id) ?? []) {
            const list = members.get(group);
            if (list === undefined) members.set(group, [node.id]);
            else list.push(node.id);
        }
        const name = runsOf(read(node.html), 'name');
        const tags = model.tagsOf.get(node.id) ?? [];
        const groupText = groupTextOf(model, node.id);
        return {
            id: node.id,
            parent: node.parent,
            refText: node.refText,
            title: labelText(name.map((run) => run.text).join(' ')) || (node.refId === null ? '名前のないノード' : `$${node.refId}`),
            name: name.map((run) => foldedRun(run.text, run.pre)),
            details: node.details === null ? [] : runsOf(read(node.details), 'all').map((run) => foldedRun(run.text, run.pre)),
            tags: tags.length === 0 ? null : foldedRun(tags.map((tag) => tagLabel(tag).text).join(' ')),
            groups: groupText === '' ? null : foldedRun(groupText),
        };
    });
    // 枠の出ないグループは、枠の一致にしない
    const groups = model.groups.flatMap(({ id, label, boundary }): CorpusGroup[] => {
        const list = members.get(id);
        return boundary && list !== undefined ? [{ id, label: foldedRun(labelText(label)), members: list }] : [];
    });
    return { nodes, groups };
}

// ノードは 'n:12'、グループは 'g:build'
export type HitKey = string;

export interface RunHit {
    // name か details の何番目のまとまりか
    run: number;
    ranges: TextRange[];
}

export interface NodeHit {
    kind: 'node';
    key: HitKey;
    id: number;
    name: RunHit[];
    details: RunHit[];
    tags: TextRange[];
    groups: TextRange[];
}

export interface GroupHit {
    kind: 'group';
    key: HitKey;
    group: string;
    members: number[];
    ranges: TextRange[];
}

export type Hit = NodeHit | GroupHit;

const hitsInRuns = (runs: readonly FoldedRun[], query: string): RunHit[] =>
    runs.flatMap((target, run) => {
        const ranges = findRanges(target, query);
        return ranges.length === 0 ? [] : [{ run, ranges }];
    });

// 開閉を見ずに、文書の順で全部の一致を返す。グループは最初のメンバーのノードの前に入る。
// details は詳細も探すか (タグとグループの名前はこれに関わらず探す)。query は foldQuery を通したもの。'' なら空
export function findHits(corpus: Corpus, query: string, details: boolean, shown: (id: number) => ShownPlaces): Hit[] {
    if (query === '') return [];
    const groupsAt = new Map<number | undefined, GroupHit[]>();
    for (const { id, label, members } of corpus.groups) {
        const ranges = findRanges(label, query);
        if (ranges.length === 0) continue;
        const hit: GroupHit = { kind: 'group', key: `g:${id}`, group: id, members, ranges };
        groupsAt.set(members[0], [...(groupsAt.get(members[0]) ?? []), hit]);
    }
    return corpus.nodes.flatMap((node): Hit[] => {
        const places = shown(node.id);
        const hit: NodeHit = {
            kind: 'node',
            key: `n:${node.id}`,
            id: node.id,
            name: hitsInRuns(node.name, query),
            details: details && places.details !== 'none' ? hitsInRuns(node.details, query) : [],
            tags: node.tags !== null && places.tags !== 'none' ? findRanges(node.tags, query) : [],
            groups: node.groups === null ? [] : findRanges(node.groups, query),
        };
        const matched = hit.name.length > 0 || hit.details.length > 0 || hit.tags.length > 0 || hit.groups.length > 0;
        return [...(groupsAt.get(node.id) ?? []), ...(matched ? [hit] : [])];
    });
}

// 近い順。自分は入れない
export function ancestorsOf(corpus: Corpus, id: number): number[] {
    const ancestors: number[] = [];
    for (let parent = parentOf(corpus, id); parent !== null; parent = parentOf(corpus, parent)) ancestors.push(parent);
    return ancestors;
}

const parentOf = (corpus: Corpus, id: number): number | null => corpus.nodes[id - 1]?.parent ?? null;

// closed の枝のどれかの中にいるか。自分が閉じた枝の頭なら、自分は見えている
const isInside = (corpus: Corpus, id: number, closed: ReadonlySet<number>): boolean => closed.size > 0 && ancestorsOf(corpus, id).some((ancestor) => closed.has(ancestor));

// closed (使う人の開閉) で畳まれているか。ノードは祖先のどれかが closed に入るとき、グループは全部のメンバーが畳まれているとき
export function isFolded(corpus: Corpus, hit: Hit, closed: ReadonlySet<number>): boolean {
    return hit.kind === 'node' ? isInside(corpus, hit.id, closed) : hit.members.every((id) => isInside(corpus, id, closed));
}

// 移る先のノード。ノードの一致はそのノード、グループの一致は closed で見えている最初のメンバー、なければ最初のメンバー
export function memberOf(corpus: Corpus, hit: Hit, closed: ReadonlySet<number>): number {
    if (hit.kind === 'node') return hit.id;
    // メンバーのいないグループは覚えていないので、最初のメンバーは必ずいる
    return hit.members.find((id) => !isInside(corpus, id, closed)) ?? (hit.members[0] as number);
}

export interface InsideCount {
    // 見えている閉じた枝
    branch: number;
    count: number;
    // その中の最初の一致
    first: HitKey;
}

// 見える開閉で隠れている一致を、見えている閉じた枝ごとに数える。閉じた枝の中の閉じた枝は、見えている外側の枝にまとめる。
// グループは、全部のメンバーが隠れているときだけ、移る先 (最初のメンバー) のいる枝に 1 件とする (足して件数を超えないように)
export function insideCounts(corpus: Corpus, hits: readonly Hit[], shownFolds: ReadonlySet<number>): InsideCount[] {
    const counts = new Map<number, InsideCount>();
    for (const hit of hits) {
        if (!isFolded(corpus, hit, shownFolds)) continue;
        const branch = ancestorsOf(corpus, memberOf(corpus, hit, shownFolds)).filter((id) => shownFolds.has(id)).at(-1);
        if (branch === undefined) continue;
        const inside = counts.get(branch);
        if (inside === undefined) counts.set(branch, { branch, count: 1, first: hit.key });
        else inside.count++;
    }
    return [...counts.values()];
}
