// 数式とコードの飾りの控えと、文書ごとの飾りの付け方の記録。飾りのライブラリは呼ぶのが重いので、描き直しでは、前の描画で作った文字を使い回す。
// 使い回すのは、markdag が自分で読み込んだ実体で作ったものだけ。ページが用意したライブラリは、設定や言語の定義をページがいつ変えるか
// 分からないので毎回呼ぶ。どちらの入口から描いたかは見ない。
// この部品は外部と通信しない入口の成果物にも入るので、外部のファイルを読む部品を import しない。

export type DecorationKind = 'math' | 'code';

// 作った飾り 1 つと、作るときに使った実体 (ライブラリの関数と、コードなら言語の定義)
interface Decoration {
    text: string;
    render: unknown;
    language: unknown;
}

// 飾りを作るライブラリの関数の名前
const RENDER_NAMES: Readonly<Record<DecorationKind, string>> = { math: 'renderToString', code: 'highlight' };

// 1 種類の飾りの控え。今の描画で使ったものと、1 つ前の描画で使ったものだけを持つので、大きさは直前の 2 つの文書の分で止まる
interface Shelf {
    own: object | null;
    current: Map<string, Decoration>;
    previous: Map<string, Decoration>;
}

const emptyShelf = (own: object | null): Shelf => ({ own, current: new Map(), previous: new Map() });
const shelves: Record<DecorationKind, Shelf> = { math: emptyShelf(null), code: emptyShelf(null) };

// markdag が読み込んだ実体を覚える。呼んでよいのは、自分の script が置いた実体だと確かめた読み込みの側だけ
export function rememberOwnLibrary(kind: DecorationKind, library: object): void {
    if (shelves[kind].own !== library) shelves[kind] = emptyShelf(library);
}

// 試験用: 覚えた実体と控えを消す
export function forgetOwnLibraries(): void {
    shelves.math = emptyShelf(null);
    shelves.code = emptyShelf(null);
}

// 文書 1 つの飾りを始める。1 つ前の描画でも使わなかったものは、ここで捨てる
export function startDecorating(): void {
    for (const shelf of Object.values(shelves)) {
        shelf.previous = shelf.current;
        shelf.current = new Map();
    }
}

// variant (行中か別行か、言語の名前) と text の飾りの文字。library がいま使う実体で、markdag が読み込んだものでなければ控えを読まず、書かない。
// language はいまの言語の定義 (数式は null)。ライブラリの関数か言語の定義の実体が控えたときと違えば、控えを使わずに作り直す。
// make が投げたときは何も残さない
export function decorationOf(kind: DecorationKind, library: object, language: unknown, variant: string, text: string, make: () => string): string {
    const shelf = shelves[kind];
    if (shelf.own !== library) return make();
    // 長さを前に置き、variant と text の切れ目が違う組を同じキーにしない
    const key = `${variant.length}:${variant}${text}`;
    const render = (library as Record<string, unknown>)[RENDER_NAMES[kind]];
    const usable = (kept?: Decoration): Decoration | undefined => (kept !== undefined && kept.render === render && kept.language === language ? kept : undefined);
    const decoration = usable(shelf.current.get(key)) ?? usable(shelf.previous.get(key)) ?? { text: make(), render, language };
    shelf.current.set(key, decoration);
    return decoration.text;
}

// 終わった読み込みの数。成功も失敗も数える
let finishedLoads = 0;

// 読み込みが 1 つ終わった。その読み込みを待つ側が動き出す前に呼ぶ
export function countFinishedLoad(): void {
    finishedLoads += 1;
}

export const finishedLoadCount = (): number => finishedLoads;

// ライブラリが置かれるグローバルの名前
const LIBRARY_NAMES: Readonly<Record<DecorationKind, string>> = { math: 'katex', code: 'hljs' };

// 文書 1 つを描いたときの、使っている飾り 1 種類の付け方。own は markdag が読み込んだ実体で付けた。absent はライブラリがなく、印のまま描いた。
// unsure は、ページが用意した実体で付けたなど、もう一度描いても同じ飾りになると言えない
export type DecorationUse = { by: 'own'; library: object } | { by: 'absent' | 'unsure' };

// 解析の結果ごとの飾りの付け方 (使っていない飾りは入れない)。公開の形に出さないよう、解析の結果の外に持つ
const decorationUses = new WeakMap<object, Array<[DecorationKind, DecorationUse]>>();

const useOf = (kind: DecorationKind, library: object | null): DecorationUse => {
    if (library === null) return { by: LIBRARY_NAMES[kind] in globalThis ? 'unsure' : 'absent' };
    return library === shelves[kind].own ? { by: 'own', library } : { by: 'unsure' };
};

// parsed を、libraries (文書が使う飾りの種類と、付けるのに使った実体。なければ null) で描いたことを覚える
export function rememberDecorations(parsed: object, libraries: ReadonlyArray<[DecorationKind, object | null]>): void {
    decorationUses.set(parsed, libraries.map(([kind, library]) => [kind, useOf(kind, library)]));
}

export const decorationsOf = (parsed: object): Array<[DecorationKind, DecorationUse]> | null => decorationUses.get(parsed) ?? null;

// いま描いても、use と同じ飾りになると言えるか。グローバルの欄が受け口 (getter) なら、動かさずに「言えない」とする
export function sameDecoration(kind: DecorationKind, use: DecorationUse): boolean {
    const name = LIBRARY_NAMES[kind];
    if (use.by === 'own') return Object.getOwnPropertyDescriptor(globalThis, name)?.value === use.library;
    return use.by === 'absent' && !(name in globalThis);
}
