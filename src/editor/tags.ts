// タグのパネルに出す中身の組み立て (DOM を使わない)。登録されているタグ (文書で使われているタグと markdag.tags.keys のキー)、
// 選んだノードに付いているタグ、選んだノードのうちそのタグを持つ数の状態、最近使ったタグの並び、絞り込み、行の文字と値の欄に出す字を受け持つ。
// タグの 1 行はキーと値の組 (値のないタグとキーの定義の行は value が null) で、複数の値のタグは値ごとに 1 行にする。
// 付いているタグの行は、`[表示](URL)` と書いた字も組に入れる (同じ表示でリンク先の違うタグを、別のタグとして直して外すため)。
// ほかの一覧は、キーと値だけで 1 行にする。並べ方は文字の符号の順 (地域の並べ方によらない)。
// 欄に入れた字がリンクかは読まない (書き換えの側が読む)。最近使ったタグを覚えておく期間 (mount の間) と、行の見せ方は呼ぶ側が受け持つ
import { formatTag, tagValueText, type GraphModel, type NodeTag } from '../core';

// タグの 1 行。値のないタグ (#キー) と markdag.tags.keys のキーは value が null
export interface TagChoice {
    key: string;
    // 値の表示の文字
    value: string | null;
    // `[表示](URL)` と書いた値の、書いたとおりの字。ほかの値には欄がない
    written?: string;
}

export type TagState = 'all' | 'some' | 'none';

// 最近使ったタグを覚える数 (タグ選択の上に出す数と同じ)
const RECENT_LIMIT = 3;

// リンクに見えて、値の欄には " で囲んで出す字か。先頭の "、\、空白を除くと [ で始まり、]( を含む (書き換えの側が欄の字を読むときと同じ目安)
const LOOKS_LIKE_LINK = /^[\s"\\]*\[.*\]\(/s;

// キーと表示の文字が同じか (付け外しの一覧と最近使ったタグの行の見分け方)
export function sameTag(a: TagChoice, b: TagChoice): boolean {
    return a.key === b.key && a.value === b.value;
}

// 書いた字まで同じか (付いているタグの行の見分け方)
export function sameTagValue(a: TagChoice, b: TagChoice): boolean {
    return sameTag(a, b) && a.written === b.written;
}

// 行を見分ける字。前は sameTag、後ろは sameTagValue と同じ見分け方で、行の多い一覧で 1 つずつ比べずに引くために使う
const tagId = ({ key, value }: TagChoice): string => JSON.stringify([key, value]);
const tagValueId = ({ key, value, written }: TagChoice): string => JSON.stringify([key, value, written]);

// タグを値ごとの行にする (値の順)
export function choicesOf({ key, values, links = [] }: NodeTag): TagChoice[] {
    if (values.length === 0) return [{ key, value: null }];
    const writtenAt = new Map(links.map((link) => [link.index, link.written]));
    return values.map((value, index) => {
        const written = writtenAt.get(index);
        return written === undefined ? { key, value } : { key, value, written };
    });
}

function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

// キー、値の順。同じキーではキーだけの行 (value null) を値の行の前に置く
function compareTags(a: TagChoice, b: TagChoice): number {
    const byKey = compareText(a.key, b.key);
    if (byKey !== 0) return byKey;
    if (a.value === null || b.value === null) return a.value === b.value ? 0 : a.value === null ? -1 : 1;
    return compareText(a.value, b.value);
}

// 重なり (書いた字は見ない) を除いて、キー、値の順に並べた新しい並び。重なったものは、前にあるものを残す
export function mergeTags(...lists: ReadonlyArray<readonly TagChoice[]>): TagChoice[] {
    const rows = new Map<string, TagChoice>();
    for (const tag of lists.flat()) if (!rows.has(tagId(tag))) rows.set(tagId(tag), { ...tag });
    return [...rows.values()].sort(compareTags);
}

// 文書で使われているタグ (値ごとに 1 行。値のないタグは value null) と、markdag.tags.keys のキー (value null)。
// 同じキーと値は 1 行で、書いた字は文書で最初のもの
export function registeredTags(model: Pick<GraphModel, 'tagsOf' | 'tagKeys'>): TagChoice[] {
    return mergeTags(
        [...model.tagsOf.values()].flat().flatMap(choicesOf),
        model.tagKeys.map((def) => ({ key: def.key, value: null })),
    );
}

// ノードがそのタグを持つか。value のある行はそのキーにその値があること、value null の行はそのキーのタグがあること (値は問わない)
export function hasTag(model: Pick<GraphModel, 'tagsOf'>, id: number, tag: TagChoice): boolean {
    return (model.tagsOf.get(id) ?? []).some((item) => item.key === tag.key && (tag.value === null || item.values.includes(tag.value)));
}

// ノードが、その値を書いた字まで同じ形で持つか。value null の行は、値のないタグだけを指す
export function hasTagValue(model: Pick<GraphModel, 'tagsOf'>, id: number, tag: TagChoice): boolean {
    return (model.tagsOf.get(id) ?? []).flatMap(choicesOf).some((item) => sameTagValue(item, tag));
}

const stateOf = (count: number, total: number): TagState => (count === 0 ? 'none' : count === total ? 'all' : 'some');

// 選んだノードのうちそのタグを持つ数の状態。全部なら all、一部なら some、どれも持たない (選んでいない) なら none
export function tagState(model: Pick<GraphModel, 'tagsOf'>, nodes: readonly number[], tag: TagChoice): TagState {
    return stateOf(nodes.filter((id) => hasTag(model, id, tag)).length, nodes.length);
}

// 選んだノードのうち、その値を書いた字まで同じ形で持つ数の状態を引く関数。
// ノードのタグは、ここで 1 度だけ値ごとに分けて数える (引くたびに分けると、値の多い図で重い)
export function tagValueStates(model: Pick<GraphModel, 'tagsOf'>, nodes: readonly number[]): (tag: TagChoice) => TagState {
    const counts = new Map<string, number>();
    for (const id of nodes) {
        const held = new Set((model.tagsOf.get(id) ?? []).flatMap(choicesOf).map(tagValueId));
        for (const value of held) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return (tag) => stateOf(counts.get(tagValueId(tag)) ?? 0, nodes.length);
}

// 選んだノードに付いているタグ (キー、値、書いた字の組ごとに 1 行)。ノードは文書の順、タグは書いた順、値は値の順に並べ、同じ組は最初のものだけを残す
export function attachedTags(model: Pick<GraphModel, 'tagsOf'>, nodes: readonly number[]): TagChoice[] {
    const rows = new Map<string, TagChoice>();
    for (const id of [...nodes].sort((a, b) => a - b)) {
        for (const tag of (model.tagsOf.get(id) ?? []).flatMap(choicesOf)) if (!rows.has(tagValueId(tag))) rows.set(tagValueId(tag), tag);
    }
    return [...rows.values()];
}

// 付けたタグを先頭に置いた新しい並び。同じキーと値は前のものを外し、3 つまで覚える (古いものから落とす)
export function rememberTag(recent: readonly TagChoice[], tag: TagChoice): TagChoice[] {
    return [{ ...tag }, ...recent.filter((item) => !sameTag(item, tag))].slice(0, RECENT_LIMIT);
}

// 本文に書く形の文字 (#キー か #キー:値)
export function tagSource({ key, value, written }: TagChoice): string {
    if (written !== undefined) return `${formatTag({ key, values: [] })}:${written}`;
    return formatTag({ key, values: value === null ? [] : [value] });
}

// 図に描く形の文字。行の文字と通知の文に使う。本文に書く形と違うのは、`[表示](URL)` と書いた値を表示の文字だけにすることと、
// リンクに見える文字の値を、ほかに囲む字がなければ囲まないこと
export function tagText(tag: TagChoice): string {
    const { key, value, written } = tag;
    return value === null ? tagSource(tag) : `${formatTag({ key, values: [] })}:${tagValueText(value, written)}`;
}

// 値の欄に出す字。書いた字があればそれ、リンクに見える文字の値は " で囲んだ字、ほかは囲まない値。
// 書き換えの側が欄の字として読むと、同じ値に戻る
export function tagFieldText({ value, written }: TagChoice): string {
    if (value === null) return '';
    return written ?? (LOOKS_LIKE_LINK.test(value) ? formatTag({ key: 'k', values: [value] }).slice('#k:'.length) : value);
}

// 絞り込み: 行の文字か、書いた字のある行では本文に書く形に、入れた文字 (前後の空白を除く) を大文字と小文字によらず含む行だけ。空なら全部
export function filterTags<T extends TagChoice>(rows: readonly T[], text: string): T[] {
    const needle = text.trim().toLowerCase();
    if (needle === '') return [...rows];
    return rows.filter((row) => [tagText(row), ...(row.written === undefined ? [] : [tagSource(row)])].some((shown) => shown.toLowerCase().includes(needle)));
}
