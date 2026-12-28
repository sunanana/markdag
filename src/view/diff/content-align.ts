// 描いた中身の列と、差分の計算が返す並び (ContentDiff) を突き合わせて、印を付ける場所を決める。DOM に触らない。
// 並びのうち後のドキュメントにあるものを、列と前から順に合わせる。空白の数の違いは無視する。1 つでも合わなければ null
// (途中まで付けた印を残さないため。呼んだ側は、その部品を丸ごと枠で囲む)
import type { ContentDiff, ContentPart } from '../../diff/diff';

type Enclosure = Extract<ContentPart, { kind: 'open' | 'close' }>['of'];
export type CodePart = Extract<ContentPart, { kind: 'code' }>;

// 列の 1 つ。文字は、続いた文字をどこで分けてもよい (要素の境目で分かれる)
export type Atom =
    | { kind: 'text'; text: string }
    | { kind: 'break' }
    | { kind: 'open' | 'close'; of: Enclosure }
    | { kind: 'math'; block: boolean }
    // 描く URL はアプリが書き換えることがあるので、画像は並びだけで合わせる
    | { kind: 'image' }
    | { kind: 'icon'; alias: string }
    | { kind: 'code'; lines: string[] };

// 列の中の場所。at は文字の中の位置 (文字でなければ 0)
export interface Spot {
    atom: number;
    at: number;
}

export type ContentMark =
    // 足した範囲。文字でないものは from も to も 0
    | { kind: 'insert'; atom: number; from: number; to: number }
    // 続けて消えた中身と、そのすぐ前とすぐ後ろ (列の端なら null)。joinsNext は、すぐ後ろに足したものへの差し替え
    | { kind: 'delete'; parts: ContentPart[]; previous: Spot | null; next: Spot | null; joinsNext: boolean }
    // 行を描き直すコード
    | { kind: 'code'; atom: number; part: CodePart };

export interface Alignment {
    // 列の順
    marks: ContentMark[];
}

const BLANK = /[ \t\n\r\f]/;
const isBlank = (char: string | undefined): boolean => char !== undefined && BLANK.test(char);

export function alignContent(atoms: readonly Atom[], { parts }: ContentDiff): Alignment | null {
    for (const start of startsOf(atoms)) {
        const marks = new Aligner(atoms, start).run(parts);
        if (marks !== null) return { marks };
    }
    return null;
}

// 解析は、番号付きの項目の番号と、絵にならなかったタスクの記号を、文字として中身の頭に書く。差分の並びにはどちらもないので、
// そのまま読んで合わなければ、読み飛ばした所から合わせる
function startsOf(atoms: readonly Atom[]): Spot[] {
    const first: Spot = { atom: 0, at: 0 };
    const number = after(atoms, first, /^[ \t\n\r\f]*\d+\./);
    const spots = [first, number, ...[first, number].map((spot) => spot && after(atoms, spot, /^[ \t\n\r\f]*\[.\]/))];
    return spots.filter((spot) => spot !== null);
}

// spot からの文字が pattern で始まるなら、そのすぐ後ろ
function after(atoms: readonly Atom[], spot: Spot, pattern: RegExp): Spot | null {
    for (let { atom, at } = spot; ; atom += 1, at = 0) {
        const own = atoms[atom];
        if (own?.kind !== 'text') return null;
        const text = own.text.slice(at);
        const found = pattern.exec(text);
        if (found) return { atom, at: at + found[0].length };
        if (text.trim() !== '') return null;
    }
}

class Aligner {
    private readonly marks: ContentMark[] = [];
    // 次に読む所
    private atom: number;
    private at: number;
    // 最後に合わせたもののすぐ後ろ
    private previous: Spot | null;
    // まだ後ろの決まっていない、消えた中身
    private gone: Extract<ContentMark, { kind: 'delete' }> | null = null;

    constructor(
        private readonly atoms: readonly Atom[],
        start: Spot,
    ) {
        ({ atom: this.atom, at: this.at } = start);
        this.previous = start.at === 0 ? null : start;
    }

    run(parts: readonly ContentPart[]): ContentMark[] | null {
        for (const part of parts) {
            if (part.op === 'delete') this.lose(part);
            else if (!(part.kind === 'text' ? this.text(part.text, part.op === 'insert') : this.thing(part))) return null;
        }
        this.skipBlanks();
        return this.atom === this.atoms.length ? this.marks : null;
    }

    private lose(part: ContentPart): void {
        if (this.gone === null) {
            this.gone = { kind: 'delete', parts: [], previous: this.previous, next: null, joinsNext: false };
            this.marks.push(this.gone);
        }
        this.gone.parts.push(part);
    }

    private text(text: string, isInserted: boolean): boolean {
        let range: Extract<ContentMark, { kind: 'insert' }> | null = null;
        const take = (from: number, to: number): void => {
            this.follow({ atom: this.atom, at: from }, isInserted && !isBlank(text[0]));
            this.at = to;
            this.previous = { atom: this.atom, at: to };
            if (!isInserted) return;
            if (range?.atom === this.atom) range.to = to;
            else this.marks.push((range = { kind: 'insert', atom: this.atom, from, to }));
        };
        for (let index = 0; index < text.length; index += 1) {
            if (isBlank(text[index])) {
                const from = this.enterText();
                const to = this.endOfBlanks();
                if (from !== null && to > from) take(from, to);
                continue;
            }
            this.skipBlanks();
            const own = this.atoms[this.atom];
            if (own?.kind !== 'text' || own.text[this.at] !== text[index]) return false;
            take(this.at, this.at + 1);
        }
        return true;
    }

    // 文字のほかのもの
    private thing(part: Exclude<ContentPart, { kind: 'text' }>): boolean {
        this.skipBlanks();
        const own = this.atoms[this.atom];
        if (!own || !isSame(own, part)) return false;
        const isInserted = part.op === 'insert';
        this.follow({ atom: this.atom, at: 0 }, isInserted);
        if (part.kind === 'code') {
            if (part.op !== 'equal') this.marks.push({ kind: 'code', atom: this.atom, part });
        } else if (isInserted) this.marks.push({ kind: 'insert', atom: this.atom, from: 0, to: 0 });
        this.previous = { atom: this.atom, at: 0 };
        this.atom += 1;
        this.at = 0;
        return true;
    }

    private follow(next: Spot, isInserted: boolean): void {
        if (this.gone === null) return;
        this.gone.next = next;
        this.gone.joinsNext = isInserted;
        this.gone = null;
    }

    // 読み終えた文字を越えて、続きの文字に入る。文字が続いていなければ null
    private enterText(): number | null {
        const own = this.atoms[this.atom];
        if (own?.kind !== 'text') return null;
        if (this.at < own.text.length) return this.at;
        if (this.atoms[this.atom + 1]?.kind !== 'text') return null;
        this.atom += 1;
        this.at = 0;
        return this.enterText();
    }

    private endOfBlanks(): number {
        const own = this.atoms[this.atom];
        let to = this.at;
        while (own?.kind === 'text' && isBlank(own.text[to])) to += 1;
        return to;
    }

    private skipBlanks(): void {
        for (let own = this.atoms[this.atom]; own?.kind === 'text'; own = this.atoms[this.atom]) {
            this.at = this.endOfBlanks();
            if (this.at < own.text.length) return;
            this.atom += 1;
            this.at = 0;
        }
    }
}

function isSame(atom: Atom, part: Exclude<ContentPart, { kind: 'text' }>): boolean {
    if (atom.kind === 'open' || atom.kind === 'close') return part.kind === atom.kind && part.of === atom.of;
    if (atom.kind === 'math') return part.kind === 'math' && part.block === atom.block;
    if (atom.kind === 'icon') return part.kind === 'icon' && part.alias === atom.alias;
    if (atom.kind === 'code') return part.kind === 'code' && isSameLines(atom.lines, nextLines(part));
    return atom.kind === part.kind;
}

const isSameLines = (lines: readonly string[], others: readonly string[]): boolean => lines.length === others.length && lines.every((line, index) => line === others[index]);

// 後のコードの行
export const nextLines = (part: CodePart): string[] => sideLines(part, 'delete');

// 前のコードの行
export const baseLines = (part: CodePart): string[] => sideLines(part, 'insert');

function sideLines({ lines }: CodePart, skipped: 'insert' | 'delete'): string[] {
    return lines.flatMap((line) => {
        if (line.op !== 'change') return line.op === skipped ? [] : [line.text];
        return [line.parts.map(({ op, text }) => (op === skipped ? '' : text)).join('')];
    });
}
