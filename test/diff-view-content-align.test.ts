// 描いた中身の列と、差分の計算が返す並びの突き合わせ (DOM を使わない部分)。
// 列の区切り方と空白を乱数で変えても、足した範囲と消えた中身が正しい場所に付くことと、合わない列では付けないことを見る
import { describe, expect, it } from 'vitest';
import { alignContent, type Atom } from '../src/view/diff/content-align';
import { diffDocuments, type ContentDiff, type ContentPart } from '../src/diff/diff';

const HEAD = '---\nmarkdag: { icons: { gh: "set:gh", aws: "set:aws" } }\n---\n';
const contentOf = (before: string, after: string): ContentDiff => {
    const diff = diffDocuments(`${HEAD}# 計画\n\n${before}`, `${HEAD}# 計画\n\n${after}`);
    const content = diff.nodes[0]?.content;
    if (!content) throw new Error(`中身の差分がない: ${before} / ${after}`);
    return content;
};
const text = (value: string): Atom => ({ kind: 'text', text: value });
const open = (of: 'block' | 'item' | 'row' | 'cell'): Atom => ({ kind: 'open', of });
const close = (of: 'block' | 'item' | 'row' | 'cell'): Atom => ({ kind: 'close', of });

// 足した範囲の文字と、消えた中身を、置く場所の前後の文字と一緒に書き出す
function marksOf(atoms: Atom[], diff: ContentDiff): string[] | null {
    const found = alignContent(atoms, diff);
    if (found === null) return null;
    const textOf = (at: number): string => {
        const atom = atoms[at];
        return atom?.kind === 'text' ? atom.text : `<${atom?.kind}>`;
    };
    return found.marks.map((mark) => {
        if (mark.kind === 'insert') return `+${mark.to === 0 ? textOf(mark.atom) : textOf(mark.atom).slice(mark.from, mark.to)}`;
        if (mark.kind === 'code') return `code ${mark.part.op}`;
        const side = (spot: { atom: number; at: number } | null, isBefore: boolean): string => {
            if (spot === null) return '|';
            const atom = atoms[spot.atom];
            if (atom?.kind !== 'text') return `<${atom?.kind}>`;
            return isBefore ? atom.text.slice(0, spot.at) : atom.text.slice(spot.at);
        };
        return `-${mark.parts.map((part) => ('text' in part ? part.text : `<${part.kind}>`)).join('')} [${side(mark.previous, true)}][${side(mark.next, false)}]${mark.joinsNext ? ' 差し替え' : ''}`;
    });
}

describe('列の突き合わせ', () => {
    it('増えた文字は範囲、消えた文字は前後の場所になる。リンクや太字の境目では、範囲が分かれる', () => {
        const diff = contentOf('- 設計 する\n', '- 設計を **します** [先](x)\n');
        expect(marksOf([text('設計を '), text('します'), text(' '), text('先')], diff)).toEqual(['+を', '+しま', '-る [します][ ]', '+ ', '+先']);
    });

    it('差し替えた文字は、消えたほうを、増えたほうのすぐ前に置く', () => {
        expect(marksOf([text('版 '), text('2')], contentOf('- 版 1\n', '- 版 2\n'))).toEqual(['-1 [版 ][2] 差し替え', '+2']);
    });

    it('空白の数の違いと、列にだけある改行は無視する', () => {
        const diff = contentOf('- a b\n', '- a b c d\n');
        expect(marksOf([text('\n a '), text('  '), text('\n b   c\n d ')], diff)).toEqual(['+   c\n d']);
    });

    it('番号付きの項目の番号と、文字のままのタスクの記号は、読み飛ばす', () => {
        const diff = contentOf('1. a 1\n', '1. a 2\n');
        expect(marksOf([text('1. a 2')], diff)).toEqual(['-1 [1. a ][2] 差し替え', '+2']);
        expect(marksOf([text('1. \n'), text('a 2')], diff)).toEqual(['-1 [a ][2] 差し替え', '+2']);
        expect(marksOf([text('[/] a 2')], diff)).toEqual(['-1 [[/] a ][2] 差し替え', '+2']);
        expect(marksOf([text('1. [/] a 2')], diff)).toEqual(['-1 [1. [/] a ][2] 差し替え', '+2']);
        // 見出しの「1. 」は文字の一部
        expect(marksOf([text('1. a 2')], contentOf('## 1. a 1\n', '## 1. a 2\n'))).toEqual(['-1 [1. a ][2] 差し替え', '+2']);
    });

    it('表の行と項目は、囲みごと消えた中身になる', () => {
        const table = (rows: string[]): string => `- 表\n    | 名 |\n    |--|\n${rows.map((row) => `    | ${row} |\n`).join('')}`;
        const cell = (value: string): Atom[] => [open('row'), open('cell'), text(value), close('cell'), close('row')];
        const diff = contentOf(table(['aa', 'bb', 'cc']), table(['aa', 'cc']));
        expect(marksOf([text('表\n'), ...cell('名'), text('\n'), ...cell('aa'), ...cell('cc')], diff)).toEqual(['-<open><open>bb<close><close> [<close>][<open>]']);
    });

    it('数式、画像、ロゴ、コードは、種類と並びで合わせる', () => {
        const diff = contentOf('- a $x$ ![p](a.png) :gh:\n', '- a $y$ ![p](b.png) :aws:\n');
        const atoms: Atom[] = [text('a '), { kind: 'math', block: false }, text(' '), { kind: 'image' }, text(' '), { kind: 'icon', alias: 'aws' }];
        expect(marksOf(atoms, diff)).toEqual(['-<math> [a ][<math>] 差し替え', '+<math>', '-<image> [ ][<image>] 差し替え', '+<image>', '-<icon> [ ][<icon>] 差し替え', '+<icon>']);
        const code = contentOf('- a\n    ```js\n    x\n    y\n    ```\n', '- a\n    ```js\n    x\n    z\n    ```\n');
        expect(marksOf([text('a'), { kind: 'code', lines: ['x', 'z'] }, text('\n')], code)).toEqual(['code change']);
    });

    it('合わない列では、1 つも付けない', () => {
        const diff = contentOf('- 設計 a\n', '- 設計 b\n');
        for (const atoms of [
            [text('設計 c')],
            [text('設計')],
            [text('設計 b x')],
            [],
            [text('設計 '), { kind: 'image' } as const, text('b')],
            [open('block'), text('設計 b'), close('block')],
        ]) {
            expect(marksOf(atoms, diff)).toBeNull();
        }
        const code = contentOf('- a\n    ```js\n    x\n    ```\n', '- a\n    ```js\n    z\n    ```\n');
        expect(marksOf([text('a'), { kind: 'code', lines: ['x'] }], code)).toBeNull();
        const math = contentOf('- a $x$\n', '- a $y$\n');
        expect(marksOf([text('a '), { kind: 'math', block: true }], math)).toBeNull();
        const icon = contentOf('- a :gh: b\n', '- a :gh: c\n');
        expect(marksOf([text('a '), { kind: 'icon', alias: 'aws' }, text(' c')], icon)).toBeNull();
    });
});

describe('乱数で作った中身', () => {
    // 乱数の種を決めて、毎回同じ組を作る
    const randomOf = (seed: number) => {
        let state = seed * 2654435761 + 1;
        return (limit: number): number => {
            state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
            return Math.floor((((state ^ (state >>> 13)) >>> 0) / 2 ** 32) * limit);
        };
    };
    const WORDS = ['設計', '画面', 'api', 'v2', '一覧', '👨‍👩‍👧', '🇯🇵', 'の', 'を', 'a-b', '$x^2$', '$y$', '![p](a.png)', ':gh:', ':aws:', '`code`', '**太**', '[先](x)'];
    const bodyOf = (random: (limit: number) => number): string => {
        const words = (): string => Array.from({ length: 1 + random(6) }, () => WORDS[random(WORDS.length)]).join(random(3) === 0 ? '' : ' ');
        const blocks = Array.from({ length: random(4) }, () => {
            const kind = random(4);
            if (kind === 0) return `    | ${words()} | b |\n    |--|--|\n${Array.from({ length: 1 + random(3) }, () => `    | ${words()} | ${words()} |\n`).join('')}`;
            if (kind === 1) return `    \`\`\`js\n${Array.from({ length: random(4) }, () => `    ${words()}\n`).join('')}    \`\`\`\n`;
            return `\n    ${words()}  \n    ${words()}\n\n`;
        });
        // 中身が大きく違っても組になるように、番号を付ける
        return `- 頭 ${words()} $node\n${blocks.join('')}`;
    };
    const inlineText = (part: ContentPart): string => ('text' in part ? part.text : '');
    const squeezed = (value: string): string => value.replace(/[ \t\n\r\f]+/g, '');

    // 後の側の列を、文字の切り方と空白を変えて作る
    const drawn = (diff: ContentDiff, random: (limit: number) => number): Atom[] =>
        diff.parts.flatMap((part): Atom[] => {
            if (part.kind === 'code') {
                if (part.op === 'delete') return [];
                return [{ kind: 'code', lines: part.lines.flatMap((line) => (line.op === 'delete' ? [] : [line.op === 'change' ? line.parts.filter(({ op }) => op !== 'delete').map((item) => item.text).join('') : line.text])) }];
            }
            if (part.op === 'delete') return [];
            if (part.kind === 'text') {
                const chars = [...part.text.replace(/ /g, () => ['  ', '\n', ' '][random(3)] as string)];
                const atoms: Atom[] = [];
                while (chars.length > 0) atoms.push(text(chars.splice(0, 1 + random(4)).join('')));
                return atoms;
            }
            const spaced = random(2) === 0 && part.kind !== 'math' && part.kind !== 'image' && part.kind !== 'icon' ? [text('\n')] : [];
            const { op, ...rest } = part;
            return [...spaced, { ...rest } as Atom, ...spaced];
        });

    it('300 組で、足した範囲の文字と消えた文字が、差分の並びと一致する。列を 1 つ壊すと、1 つも付けない', () => {
        const tally = { pairs: 0, inserted: 0, deleted: 0, broken: 0 };
        for (let seed = 1; seed <= 300; seed += 1) {
            const random = randomOf(seed);
            const [before, after] = [bodyOf(random), bodyOf(random)];
            const node = diffDocuments(`${HEAD}# 計画\n\n${before}`, `${HEAD}# 計画\n\n${after}`).nodes[0];
            if (!node?.content) continue;
            const { parts } = node.content;
            const atoms = drawn(node.content, random);
            const found = alignContent(atoms, node.content);
            if (found === null) throw new Error(`合わない (${seed}): ${before} / ${after}`);
            tally.pairs += 1;
            const inserted = found.marks.flatMap((mark) => {
                const atom = mark.kind === 'insert' ? atoms[mark.atom] : undefined;
                return mark.kind === 'insert' && atom?.kind === 'text' ? [atom.text.slice(mark.from, mark.to)] : [];
            });
            const wanted = (op: string): string => squeezed(parts.filter((part) => part.op === op).map(inlineText).join(''));
            expect(squeezed(inserted.join('')), `足した文字 ${seed}`).toBe(wanted('insert'));
            const deleted = found.marks.flatMap((mark) => (mark.kind === 'delete' ? mark.parts : []));
            expect(deleted, `消えた中身 ${seed}`).toEqual(parts.filter((part) => part.op === 'delete'));
            tally.inserted += inserted.length;
            tally.deleted += deleted.length;

            const at = atoms.findIndex((atom) => atom.kind === 'text' && atom.text.trim() !== '');
            const broken = atoms.map((atom, index) => (index === at ? text('☓') : atom));
            expect(alignContent(broken, node.content), `壊した列 ${seed}`).toBeNull();
            tally.broken += 1;
        }
        expect(tally.pairs).toBeGreaterThan(280);
        expect(tally.broken).toBe(tally.pairs);
        expect(Math.min(tally.inserted, tally.deleted)).toBeGreaterThan(500);
    });
});
