// タグの行に、キーと値の単位で印を付ける。行は「(ロゴ) #キー:値,値」を空白 1 つで並べた形で、
// タグごとの要素に分けた行 (GUI 編集) でも、文字の並びは同じ
import type { NodeDiff } from '../../diff/diff';
import { formatTag, type TagKeyDef } from '../../model/tags';
import type { NodeTag } from '../../parse/document';
import { runAll } from '../../run-all';
import { canDrawLogo, isSameLogo, tagAliases, tagLogos, type IconRenderContext } from '../icons';
import { addClass, deletedSpan, goneSpace, insertBefore, NEW_LOGO, type Undo, wrapText } from './dom-marks';

type Tag = Pick<NodeTag, 'key' | 'values'>;
type TagChange = NonNullable<NodeDiff['tags']>[number];

// タグの片側 (前か後) を描くのに要るもの
export interface TagSide {
    tags: readonly Tag[];
    tagKeys: TagKeyDef[];
    context: IconRenderContext | null;
}

// タグの文字の中の印。at は、タグの文字の頭からの場所
type TagMark = { kind: 'insert'; from: number; to: number } | { kind: 'delete'; at: number; text: string };

// 値の変わったタグの印。増えた値は囲み、消えた値は元の並びの場所に置く。差し替えなら増えた値のすぐ前に値だけを、ほかは区切りごと置く
function markValues(base: Tag, next: Tag, change: Pick<TagChange, 'added' | 'removed'>): TagMark[] {
    const head = formatTag({ key: next.key, values: [] }).length;
    const written = (value: string): string => formatTag({ key: next.key, values: [value] }).slice(head + 1);
    // 消えた値を、後の並びの何番目の前に置くか
    const gone = new Map<number, string[]>();
    let slot = 0;
    for (const value of new Set(base.values)) {
        if (change.removed.includes(value)) gone.set(slot, [...(gone.get(slot) ?? []), written(value)]);
        else if (next.values.includes(value)) slot = next.values.lastIndexOf(value) + 1;
    }
    const marks: TagMark[] = [];
    const putGone = (index: number, at: number, before: string, after: string): void => {
        const values = gone.get(index);
        if (values) marks.push({ kind: 'delete', at, text: `${before}${values.join(',')}${after}` });
    };
    if (next.values.length === 0) putGone(0, head, ':', '');
    let from = head + 1;
    for (const [index, value] of next.values.entries()) {
        const to = from + written(value).length;
        const isAdded = change.added.includes(value);
        if (isAdded) putGone(index, from, '', '');
        else if (index === 0) putGone(0, from, '', ',');
        if (isAdded) marks.push({ kind: 'insert', from, to });
        const nextValue = next.values[index + 1];
        if (nextValue === undefined || !change.added.includes(nextValue)) putGone(index + 1, to, ',', '');
        from = to + 1;
    }
    return marks;
}

// 同じタグの前と後で、ロゴの替わった所 (キーは null、値はその値)。added は後の新しいロゴ、gone は前のロゴを消えたものとして出す所。
// キーと値ごとに、付くロゴの名前と定義 (redefined) で比べる。絵があるかは、描けるかどうかにしか使わない
function changedLogos(before: Tag, after: Tag, base: TagSide, next: TagSide, redefined: readonly string[]): { added: Set<string | null>; gone: Set<string | null> } {
    const aliasesOf = (tag: Tag, { tagKeys }: TagSide): Map<string | null, string> => new Map(tagAliases(tag, tagKeys).map(({ value, alias }) => [value, alias]));
    const [was, now] = [aliasesOf(before, base), aliasesOf(after, next)];
    const added = new Set([...now].filter(([value, alias]) => was.get(value) !== alias || redefined.includes(alias)).map(([value]) => value));
    // 絵だけが替わったロゴは、後の絵を引けるなら、その 1 つで見せる
    const gone = new Set([...was].filter(([value, alias]) => now.get(value) !== alias || (redefined.includes(alias) && !canDrawLogo(alias, next.context))).map(([value]) => value));
    // 値が差し替わっても、同じロゴの値どうしなら、ロゴは替わっていない
    for (const value of added) {
        if (value === null || before.values.includes(value)) continue;
        const alias = now.get(value) as string;
        const same = [...gone].find((old) => old !== null && !after.values.includes(old) && was.get(old) === alias);
        if (same === undefined || !isSameLogo(alias, base.context, next.context)) continue;
        added.delete(value);
        gone.delete(same);
    }
    return { added, gone };
}

// 描いたばかりの行に印を付ける (絵文字を包む前)。redefined は、名前は同じで絵か定義の変わったロゴ。返す関数は、付ける前の行に戻す
export function markTags(line: HTMLElement, base: TagSide, next: TagSide, changes: readonly TagChange[], redefined: readonly string[]): Undo {
    const undos: Undo[] = [];
    const texts = new LineTexts(line);
    const elements = [...line.querySelectorAll<HTMLElement>('.mdag-icon')].values();
    const drawn = next.tags.map((tag) => ({
        tag,
        text: formatTag(tag),
        logos: tagLogos(tag, next.tagKeys, next.context).flatMap(({ value }) => {
            const { value: logo } = elements.next();
            return logo === undefined ? [] : [{ value, logo }];
        }),
    }));
    // 文字の位置がずれないよう、後ろのタグから付ける
    let start = drawn.reduce((length, { text }) => length + text.length + 1, 0);
    for (const { tag, text, logos } of drawn.reverse()) {
        start -= text.length + 1;
        const change = changes.find(({ key }) => key === tag.key);
        const before = base.tags.find(({ key }) => key === tag.key);
        let marks: TagMark[] = [];
        if (change) marks = before ? markValues(before, tag, change) : [{ kind: 'insert', from: 0, to: text.length }];
        for (const mark of marks.reverse()) {
            if (mark.kind === 'insert') undos.push(texts.wrap(start + mark.from, start + mark.to));
            else undos.push(texts.insertAfter(start + mark.at, deletedSpan(mark.text)));
        }
        // 値が同じタグでも、キーと値のロゴの対応が替わると、付くロゴが替わる
        const changed = before && changedLogos(before, tag, base, next, redefined);
        for (const { value, logo } of logos) if (!changed || changed.added.has(value)) undos.push(addClass(logo, NEW_LOGO));
        // 同じ値を 2 つ書いたタグでも、消えたロゴは 1 つにする
        const lost = before && changed ? tagLogos(before, base.tagKeys, base.context).filter(({ value }) => changed.gone.delete(value)) : [];
        if (lost.length === 0) continue;
        const gone = deletedSpan(...lost.map(({ html }) => fragmentOf(html)));
        const [first] = logos;
        undos.push(first ? insertBefore(first.logo.parentNode as Node, gone, first.logo) : texts.insertBefore(start, gone));
    }
    for (const tag of base.tags) {
        if (!changes.some(({ key, status }) => key === tag.key && status === 'removed')) continue;
        const gone = deletedSpan(...tagLogos(tag, base.tagKeys, base.context).map(({ html }) => fragmentOf(html)), formatTag(tag));
        if (line.hasChildNodes()) undos.push(insertBefore(line, goneSpace(), null));
        undos.push(insertBefore(line, gone, null));
    }
    return () => runAll([...undos].reverse());
}

const fragmentOf = (html: string): DocumentFragment => document.createRange().createContextualFragment(html);

// 行の文字 (ロゴの中を除く) を、行の頭からの場所で引く。後ろから順に印を付けている間は、前の場所がずれない
class LineTexts {
    private readonly texts: Array<{ node: Text; start: number }> = [];

    constructor(line: HTMLElement) {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let start = 0;
        for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
            if (node.parentElement?.closest('.mdag-icon')) continue;
            this.texts.push({ node, start });
            start += node.length;
        }
    }

    wrap(from: number, to: number): Undo {
        const { node, start } = this.textFrom(from);
        return wrapText(node, from - start, to - start);
    }

    // at から始まる文字のすぐ前
    insertBefore(at: number, added: Node): Undo {
        return this.insert(this.textFrom(at), at, added);
    }

    // at で終わる文字のすぐ後ろ。タグごとの要素に分けた行では、前のタグの要素の中になる
    insertAfter(at: number, added: Node): Undo {
        return this.insert(this.textFrom(at - 1), at, added);
    }

    private insert({ node, start }: { node: Text; start: number }, at: number, added: Node): Undo {
        const offset = at - start;
        const next = offset === 0 ? node : offset < node.length ? node.splitText(offset) : node.nextSibling;
        return insertBefore(node.parentNode as Node, added, next);
    }

    private textFrom(at: number): { node: Text; start: number } {
        return this.texts.filter(({ start }) => start <= at).at(-1) as { node: Text; start: number };
    }
}
