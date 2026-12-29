// markdag キーのない文書の、見出しのすぐ下の引用を、公開の入口 (markdag/core) の inspectNode と editSource で、その見出しの詳細として編集する。
// 詳細の原文と、setDetails が置き換える行は、同じ本文に markdag キーのある文書と同じになる。
// 引用の形の全部での突き合わせは Rust の側のテストが受け持ち、ここでは境界を通した結果だけを見る
import { describe, expect, it } from 'vitest';
import * as core from '../src/core';

const HEADING: core.NodeTarget = { id: 2, refText: '計画' };
const BOM = '\uFEFF';

const documentOf = (below: string): string => `# R\n\n## 計画\n\n${below}- a\n`;
const keyed = (source: string): string => `---\nmarkdag:\n---\n\n${source}`;
const crlf = (source: string): string => source.replaceAll('\n', '\r\n');

const detailsOf = (source: string): string | null | undefined => core.inspectNode(source, HEADING)?.details;
const setDetails = (source: string, text: string): core.EditOutcome => core.editSource(source, { kind: 'setDetails', node: HEADING, text });

// 書き換えた原文と、足したものの知らせ
function editedBy(source: string, text: string): { source: string; notes: string[] } {
    const outcome = setDetails(source, text);
    if (outcome.status !== 'edited') throw new Error(`書き換わらない: ${JSON.stringify({ source, outcome })}`);
    expect(outcome.select).toEqual({ kind: 'nodes', nodes: [HEADING] });
    return { source: outcome.source, notes: outcome.notes.map((note) => note.code) };
}

// (引用, 詳細の原文)
const QUOTES: Array<[string, string]> = [
    ['> 概要の引用\n\n', '概要の引用'],
    ['> 一\n>\n> **二**\n\n', '一\n\n**二**'],
    ['> 一\n続き\n\n', '一\n続き'],
    ['> 一\n\n> 二\n\n', '一\n二'],
];

describe.each(QUOTES)('markdag キーのない文書の、見出しのすぐ下の引用 %j', (quote, details) => {
    const source = documentOf(quote);

    it('inspectNode の details は、markdag キーのある文書と同じ。図には出ない', () => {
        expect(detailsOf(source)).toBe(details);
        expect(detailsOf(keyed(source))).toBe(details);
        expect(core.parseDocument(source).nodes.map((node) => node.details)).toEqual([null, null, null]);
    });

    it('details のまま書くと、原文は変わらない', () => {
        for (const text of [source, crlf(source), `${BOM}${source}`]) {
            expect(setDetails(text, details)).toMatchObject({ status: 'unchanged', reason: { code: 'nothing-to-change' } });
        }
    });

    it('書き換えると、markdag: を足して引用を置き換える。markdag キーのある文書の書き換えと同じ本文になる', () => {
        const replaced = documentOf('> 新\n\n');
        expect(editedBy(source, '新')).toEqual({ source: keyed(replaced), notes: ['frontmatter-added', 'markdag-added'] });
        expect(editedBy(keyed(source), '新')).toEqual({ source: keyed(replaced), notes: [] });
        expect(editedBy(`${BOM}${crlf(source)}`, '新').source).toBe(`${BOM}${crlf(keyed(replaced))}`);
        const drawn = core.parseDocument(keyed(replaced)).nodes.find((node) => node.id === HEADING.id)?.details ?? '';
        expect(drawn.replace(/<[^>]*>/g, '').trim()).toBe('新');
    });

    it('空にすると引用を外し、markdag: は足さない', () => {
        expect(editedBy(source, '')).toEqual({ source: documentOf(''), notes: [] });
        expect(editedBy(keyed(source), '')).toEqual({ source: keyed(documentOf('')), notes: [] });
        expect(editedBy(`${BOM}${crlf(source)}`, '').source).toBe(`${BOM}${crlf(documentOf(''))}`);
    });
});
