// 配布する CSS を作る。元のスタイルシートから、規則の間と宣言の間のコメントと空白だけを削る。
// vite の圧縮は使わない。空白のほかに、規則をまとめ、古いブラウザ向けの代替指定を消し、CSS 変数の値を書き換えるため。
// ここでは規則・宣言・値・順を元のまま残し、どの配布物でも同じ CSS になるようにする
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const STYLE_SOURCE = fileURLToPath(new URL('../src/style.css', import.meta.url));

const isSpace = (char: string | undefined): boolean => char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
const CLOSING: Record<string, string> = { '(': ')', '[': ']' };
// 逆斜線は、改行ではない次の 1 文字を逃がす。16 進の 1〜6 桁で逃がしたときは、すぐ後ろの空白 1 つも名前の一部 (区切り)
const PROPERTY_NAME = /^(?:[-\w\u0080-\uffff]|\\[\da-f]{1,6}(?:\r\n|[ \t\n\r\f])|\\[^\n\r\f])+$/i;
const LINE_BREAK = /\r\n|[\n\r\f]/;
// 名前が url の関数の、開き括弧まで。url で終わる別の名前は含めない
const URL_OPENING = /(?<![-\w\\\u0080-\uffff])url\($/i;

// 次の「;」「{」「}」の手前までの文字。セレクタ、@ の条件、宣言のどれか
interface Segment {
    start: number;
    // 後ろの空白を除いた終わり
    end: number;
    // 括弧と文字列の外にある、最初のコロン。なければ -1
    colon: number;
    // そのコロンの前の、空白を除いた終わり (プロパティ名の終わり)。逃がした空白は名前の一部なので、コロンから後ろ向きには探せない
    nameEnd: number;
}

// セレクタ・条件・値の中は 1 文字も変えない。末尾に改行を付けない。
// 途中にコメントがあると、削ったときに前後の語をつなぐか離すかで意味が変わるので、削らずに例外を投げる。
// 読めない書き方と扱わない書き方 (波括弧のない @ の規則、入れ子の規則) も、黙って通さずに例外を投げる
export function compactCss(css: string): string {
    let position = 0;

    function fail(at: number, reason: string): never {
        throw new Error(`CSS の ${css.slice(0, at).split(LINE_BREAK).length} 行目: ${reason}`);
    }

    function skipSpacesAndComments(): void {
        for (;;) {
            if (isSpace(css[position])) position += 1;
            else if (css.startsWith('/*', position)) {
                const close = css.indexOf('*/', position + 2);
                if (close < 0) fail(position, 'コメントが閉じていない');
                position = close + 2;
            } else return;
        }
    }

    function skipEscape(): void {
        position += css.startsWith('\r\n', position + 1) ? 3 : 2;
    }

    function skipString(): void {
        const start = position;
        const quote = css[start];
        position += 1;
        while (css[position] !== quote) {
            const char = css[position];
            if (char === undefined || char === '\n' || char === '\r' || char === '\f') fail(start, '文字列が閉じていない');
            if (char === '\\') skipEscape();
            else position += 1;
        }
        position += 1;
    }

    // 引用符のない url() の中では、「/*」はコメントではなく URL の文字になる
    function failAtComment(open: number | undefined): never {
        const isBareUrl = open !== undefined && URL_OPENING.test(css.slice(0, open + 1)) && !/^["']/.test(css.slice(open + 1, position).trimStart());
        if (isBareUrl) fail(position, '引用符のない url() の中に「/*」がある (コメントではなく値の一部かもしれない。url("…") のように引用符で囲めば通る)');
        fail(position, 'セレクタ・条件・宣言の途中にコメントがある (規則の間か、宣言の間に置く)');
    }

    function readSegment(): Segment {
        const segment: Segment = { start: position, end: position, colon: -1, nameEnd: -1 };
        const open: number[] = [];
        for (;;) {
            const char = css[position];
            const innermost = open.at(-1);
            if (char === undefined || char === '{' || char === '}' || (char === ';' && innermost === undefined)) {
                if (innermost !== undefined) fail(innermost, '括弧が閉じていない');
                return segment;
            }
            if (isSpace(char)) {
                position += 1;
                continue;
            }
            if (css.startsWith('/*', position)) failAtComment(innermost);
            if (char === '"' || char === "'") skipString();
            else if (char === '\\') skipEscape();
            else {
                if (char in CLOSING) open.push(position);
                else if (char === ')' || char === ']') {
                    if (innermost === undefined || CLOSING[css[innermost] ?? ''] !== char) fail(position, `「${char}」に対応する括弧がない`);
                    open.pop();
                } else if (char === ':' && innermost === undefined && segment.colon < 0) {
                    segment.colon = position;
                    segment.nameEnd = segment.end;
                }
                position += 1;
            }
            segment.end = position;
        }
    }

    function compactDeclaration({ start, end, colon, nameEnd }: Segment): string {
        if (colon < 0) fail(start, '宣言にコロンがない');
        const name = css.slice(start, nameEnd);
        if (!PROPERTY_NAME.test(name)) fail(start, `プロパティ名「${name}」を読めない`);
        let valueStart = colon + 1;
        while (valueStart < end && isSpace(css[valueStart])) valueStart += 1;
        if (valueStart >= end) {
            if (!name.startsWith('--')) fail(start, `「${name}」に値がない`);
            // 空の CSS 変数は有効な宣言。コロンの直後で終わる形を無効とする古い仕様のブラウザがあるので、空白があれば 1 つ残す
            return isSpace(css[colon + 1]) ? `${name}: ` : `${name}:`;
        }
        return `${name}:${css.slice(valueStart, end)}`;
    }

    // 波括弧の中。規則の中には宣言だけを、@ の規則の中には規則か宣言のどちらか一方だけを認める
    function compactBlock(owner: 'rule' | 'at'): string {
        const openedAt = position;
        position += 1;
        const rules: string[] = [];
        const declarations: string[] = [];
        let hasDeclarationPart = false;
        for (;;) {
            skipSpacesAndComments();
            const start = position;
            const char = css[start];
            if (char === undefined) fail(openedAt, '波括弧が閉じていない');
            if (char === '}') {
                position += 1;
                return rules.join('') + declarations.join(';');
            }
            const segment = readSegment();
            if (css[position] === '{') {
                if (owner === 'rule' || hasDeclarationPart) fail(start, '宣言と同じ波括弧の中の、入れ子の規則は扱わない');
                rules.push(compactRule(segment));
                continue;
            }
            if (rules.length > 0) fail(start, '規則と同じ波括弧の中の宣言は扱わない');
            hasDeclarationPart = true;
            if (segment.end > segment.start) declarations.push(compactDeclaration(segment));
            if (css[position] === ';') position += 1;
        }
    }

    function compactRule({ start, end }: Segment): string {
        const prelude = css.slice(start, end);
        if (prelude === '') fail(start, 'セレクタがない');
        return `${prelude}{${compactBlock(prelude.startsWith('@') ? 'at' : 'rule')}}`;
    }

    let compacted = '';
    for (;;) {
        skipSpacesAndComments();
        if (position >= css.length) return compacted;
        const segment = readSegment();
        if (css[position] === '}') fail(position, '閉じ波括弧が余っている');
        if (css[position] !== '{') fail(segment.start, '波括弧のない @ の規則と、波括弧の続かないセレクタは扱わない');
        compacted += compactRule(segment);
    }
}

export function compactStyle(): string {
    return compactCss(readFileSync(STYLE_SOURCE, 'utf8'));
}

// ビルドの中でスタイルシートを読む所に、削った CSS を渡す。このあとに vite の圧縮が掛かると書き換わるので、使うビルドは cssMinify を false にする
export const compactStylePlugin: Plugin = {
    name: 'markdag-compact-style',
    enforce: 'pre',
    load(id) {
        return id.split('?')[0] === STYLE_SOURCE ? compactStyle() : null;
    },
};
