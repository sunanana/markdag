// タグの型と検査 (linter) の包み。markdag.types と markdag.tags.keys の解決と本文のタグの検査は Rust (build_model の中) が行う。
// ここには公開の型と、編集側に候補を出す関数 (Rust を呼ぶ) と、タグを文字にする関数を置く。文字にする関数は 2 つで、
// formatTag が本文に書く形、tagLabel が図に描く形 (違うのは `[表示](URL)` と書いた値と、リンクに読まれうる値の囲み)。
// どちらも view がノードごと・タグごとに呼ぶか init の前に呼ばれるので、wasm を呼ばない (設計文書 (b) の N+1 を避ける行)
import type { NodeTag, SourcePosition, TagLink } from '../parse/document';
import { callJson } from '../wasm/boundary';

export const PRIMITIVES = ['string', 'number', 'integer', 'boolean', 'enum', 'date', 'datetime', 'time', 'duration', 'nodeId'] as const;
export type Primitive = (typeof PRIMITIVES)[number];

// 1 つの値の形。基底の型と、その型に効く制約を重ねたもの
export interface TagValueType {
    primitive: Primitive;
    values?: string[];
    patterns?: string[];
    minLength?: number;
    maxLength?: number;
    min?: number | string;
    max?: number | string;
}

// キー 1 つの、解決済みの定義。値はどれかの形に合えば通る
export interface TagKeyDef {
    key: string;
    alternatives: TagValueType[];
    multiple: boolean;
    unique: boolean;
    description: string | null;
    // タグの値ごとのロゴ (markdag.tags.keys.<key>.icons)。値 (書いたとおりの文字) → markdag.icons の alias。
    // 複数の値のタグは値ごとに引いて値の順に並べる。対応表にない値は文字のまま。書いていなければ欄がない
    icons?: Record<string, string>;
    // キーそのものに添えるロゴ (markdag.tags.keys.<key>.icon)。値のない #sentry のようなキー向けの alias。書いていなければ欄がない
    icon?: string;
}

// frontmatter の中での場所を指す道すじ。文字はマップのキー、数はならびの添字
export type SourcePath = Array<string | number>;

// 型の定義の出どころ 1 つ。文書の frontmatter なら path があり、$ref で読んだファイルなら path は null で label がファイル名
export interface TypeSource {
    label: string;
    defs: Record<string, unknown>;
    path: SourcePath | null;
}

export interface TagIssue {
    severity: 'warning' | 'error' | 'info';
    code: string;
    message: string;
    hint: string | null;
    // frontmatter の中の場所 (呼び出し側が位置に直す)
    path: SourcePath | null;
    // 本文のタグの位置
    at: SourcePosition | null;
}

export interface TagLintOptions {
    severity: 'warning' | 'error';
    unknownKey: 'allow' | 'deny';
}

// 囲まずに書けるキーの字 (解析が囲まないキーに読む字)。ASCII の数字だけのキーは解析が印に読まないので囲む
const PLAIN_KEY = /^[\p{L}\p{N}_-]+$/u;
const DIGITS_ONLY = /^[0-9]+$/;
const VALUE_NEEDS_QUOTE = /[\s,"\\]/;

// " で囲み、中の \ と " を逃がす
const quoted = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&')}"`;

// キーは、文字、数字、_、- の外の字を含むか数字だけなら " で囲む
const keyText = (key: string): string => `#${PLAIN_KEY.test(key) && !DIGITS_ONLY.test(key) ? key : quoted(key)}`;
const needsQuote = (value: string): boolean => value === '' || VALUE_NEEDS_QUOTE.test(value);

// タグを本文に書いた形に戻す。キーは文字、数字、_、- の外の字を含むか数字だけなら " で囲み、
// 値は空白、`,`、`"`、`\` のどれかを含むか空なら " で囲む (空の値は `""`)。囲みの中の " は \"、\ は \\ と書く (解析が同じキーと値に読み戻す形)。
// links に書いた字のある値は、その字のまま書く。文字の値のうち、[ で始まり、その後ろに ]( があるものは、リンクに読まれないように囲む。
// リンクに読まれるかは確かめないので、Rust の format_tag が囲まない値を囲むことがある (読み戻す値は同じ)
export function formatTag({ key, values, links = [] }: Pick<NodeTag, 'key' | 'values' | 'links'>): string {
    if (values.length === 0) return keyText(key);
    const written = new Map(links.map((link) => [link.index, link.written]));
    const texts: string[] = [];
    let isLinkAfter = false;
    // 後ろの値の ]( とつながることがあるので、後ろから決める
    for (const [index, value] of [...values.entries()].reverse()) {
        const own = written.get(index);
        isLinkAfter ||= (own ?? value).includes('](');
        const isPlain = !needsQuote(value) && !(value.startsWith('[') && isLinkAfter);
        texts.push(own ?? (isPlain ? value : quoted(value)));
    }
    return `${keyText(key)}:${texts.reverse().join(',')}`;
}

// タグを図に描く形にしたもの
export interface TagLabel {
    text: string;
    // 値の順
    values: TagLabelValue[];
}

// text の中の、値 1 つの字の範囲
export interface TagLabelValue {
    // 囲みの " を含む
    from: number;
    to: number;
    // リンクの付いた値だけにある。範囲は、囲みの " を除いた字
    link?: { target: TagLink; from: number; to: number };
}

// 図に描く、値 1 つの字。`[表示](URL)` と書いた値 (written がある) は表示の文字を囲まずに、ほかの値は要るときだけ " で囲む。
// 表示の文字の改行と行の区切り (U+2028、U+2029) は 1 字ずつ空白にする (そのまま描くと、1 つのタグが 2 行になる図とブラウザがある。
// 数は変えないので、差分の印の位置はずれない)
/** @internal */
export const tagValueText = (value: string, written?: string): string => {
    if (written !== undefined) return value.replace(/[\r\n\u2028\u2029]/g, ' ');
    return needsQuote(value) ? quoted(value) : value;
};

// タグを図に描く形にする (Rust の tag_label と同じ字)
export function tagLabel({ key, values, links = [] }: Pick<NodeTag, 'key' | 'values' | 'links'>): TagLabel {
    const linkAt = new Map(links.map((link) => [link.index, link]));
    let text = keyText(key);
    const ranges = values.map((value, index): TagLabelValue => {
        text += index === 0 ? ':' : ',';
        const from = text.length;
        const target = linkAt.get(index);
        const shown = tagValueText(value, target?.written);
        text += shown;
        const to = text.length;
        const inset = shown.length === value.length ? 0 : 1;
        return target === undefined ? { from, to } : { from, to, link: { target, from: from + inset, to: to - inset } };
    });
    return { text, values: ranges };
}

// 編集側の候補: キーの名前 (入力途中の文字で絞る)
export function suggestTagKeys(keys: TagKeyDef[], prefix = ''): Array<{ key: string; description: string | null }> {
    return callJson<Array<{ key: string; description: string | null }>>('suggest_tag_keys', { tagKeys: keys, prefix });
}

// 編集側の候補: そのキーの値。enum の values と boolean の true / false だけが候補になる
export function suggestTagValues(keys: TagKeyDef[], key: string, prefix = ''): string[] {
    return callJson<string[]>('suggest_tag_values', { tagKeys: keys, key, prefix });
}
