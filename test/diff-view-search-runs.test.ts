// 差分を出している図の文字のまとまりと、色を付ける範囲の分け方を、DOM のない所で確かめる。差分の文字をまたがない一致では、
// 差分のない図と同じ手間で済むことも見る
import { describe, expect, it } from 'vitest';
import { runsOf, spanOf, spansOf, type RunNode, type TextRun } from '../src/search/runs';

const text = (value: string): RunNode => ({ nodeType: 3, nodeName: '#text', nodeValue: value, childNodes: [] });
const element = (name: string, children: RunNode[], isDiffOnly = false): RunNode => ({
    nodeType: 1,
    nodeName: name,
    nodeValue: null,
    childNodes: children,
    hasAttribute: (attribute) => isDiffOnly && attribute === 'data-diff-only',
});
const gone = (value: string): RunNode => element('SPAN', [text(value)], true);
const only = (runs: TextRun[]): TextRun => {
    if (runs.length !== 1 || !runs[0]) throw new Error(`まとまりが 1 つではない: ${runs.length}`);
    return runs[0];
};
const written = (run: TextRun, start: number, end: number): string[] =>
    spansOf(run, { start, end }).map(({ from, fromAt, to, toAt }) => `${from.nodeValue}@${fromAt}-${to.nodeValue}@${toAt}`);

// 文字の並びを読んだ回数を数える
function counted(run: TextRun): { run: TextRun; reads: () => number } {
    let reads = 0;
    const pieces = new Proxy(run.pieces, {
        get(target, key, receiver) {
            if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
            return Reflect.get(target, key, receiver) as unknown;
        },
    });
    return { run: { ...run, pieces }, reads: () => reads };
}

describe('差分の文字をまたぐ所の分け方', () => {
    const root = element('DIV', [text('ab'), gone('消えた'), text('cd'), element('B', [text('ef')]), gone('1'), gone('2'), text('gh')]);

    it('読まなかった差分の文字の前後で分け、ほかの要素の境目では分けない', () => {
        const run = only(runsOf(root, 'all', true));
        expect(run.text).toBe('abcdefgh');
        expect(written(run, 0, 8)).toEqual(['ab@0-ab@2', 'cd@0-ef@2', 'gh@0-gh@2']);
        expect(written(run, 1, 3)).toEqual(['ab@1-ab@2', 'cd@0-cd@1']);
        expect(written(run, 2, 6)).toEqual(['cd@0-ef@2']);
        expect(written(run, 0, 2)).toEqual(['ab@0-ab@2']);
        expect(written(run, 6, 8)).toEqual(['gh@0-gh@2']);
    });

    it('差分を出していない図では、同じ目印の付いた要素も読む', () => {
        expect(only(runsOf(root, 'all')).text).toBe('ab消えたcdef12gh');
    });

    it('行の頭の差分の文字と、段落をまたいだ差分の文字では分けない', () => {
        const [first, second] = runsOf(element('DIV', [gone('x'), text('ab'), element('P', [gone('y'), text('cd'), text('ef')])]), 'all', true);
        expect(written(first as TextRun, 0, 2)).toEqual(['ab@0-ab@2']);
        expect(written(second as TextRun, 0, 4)).toEqual(['cd@0-ef@2']);
    });
});

describe('色を付ける範囲を求める手間', () => {
    const parts = (count: number): RunNode[] => Array.from({ length: count }, () => [element('B', [text('aa')]), element('I', [text('bb')])]).flat();

    it('差分の文字をまたがない一致では、文字の並びを 1 度だけ読む (差分のない図と同じ)', () => {
        for (const [name, children, hasDiff] of [
            ['差分のない図', parts(50), false],
            ['差分を出している図の、差分の文字のないノード', parts(50), true],
            ['差分の文字が、一致のほかの所にあるノード', [...parts(50), gone('x'), text('cc')], true],
        ] as Array<[string, RunNode[], boolean]>) {
            const run = only(runsOf(element('DIV', children), 'all', hasDiff));
            const [plain, split] = [counted(run), counted(run)];
            const range = { start: 40, end: 44 };
            const want = spanOf(plain.run, range);
            expect(spansOf(split.run, range), name).toEqual([want]);
            expect(split.reads(), name).toBe(plain.reads());
        }
    });
});
