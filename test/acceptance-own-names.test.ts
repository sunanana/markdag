// 受け入れの例 own-names の library の面。置き場の library/ の例を 1 件ずつ回す (DOM なし)。
// 公開の入口 parseDocument の結果 (ノードの名前、親、深さ、行の範囲、タスク、checkbox の絵、foldHint、html と extracted) を、
// 例の call.fields の欄だけ全部のノードについて文書順に並べ、expect.yaml の期待と照合する。期待はここに写さない。
// 欄の読み方は例を書き起こしたときの体験の頁の測り方と同じ定義にする。
import { describe, expect, it } from 'vitest';
import { parseDocument, type OutlineNode, type TaskIcons } from '../src/index';
import { APPROVED_COUNTS, compareRows, compareValue, contentsOf, exampleNames, listExamples, sameValue, unknownKeys, type OwnNamesExample } from './acceptance/own-names-examples';

const EXAMPLES = listExamples('library');
const FIELDS = ['name', 'parent', 'depth', 'lines', 'task', 'foldHint', 'html', 'checkbox の絵'];

// 名前が空のノードは「#id」で指す
function nameOf(nodes: OutlineNode[], id: number | null): string | null {
    if (id === null) return null;
    const node = nodes.find((item) => item.id === id);
    return node && node.refText !== '' ? node.refText : `#${id}`;
}

// ノードの html の頭 (ゆるいリストは段落の頭) が taskIcons の done か todo と 1 文字も違えずに同じか
function checkboxOf(html: string, icons: TaskIcons | null): string {
    const body = html.replace(/^\n<p data-lines="\d+,\d+">/, '');
    if (icons && body.startsWith(icons.done)) return '完了';
    if (icons && body.startsWith(icons.todo)) return '未完了';
    return 'なし';
}

function fieldOf(field: string, node: OutlineNode, nodes: OutlineNode[], icons: TaskIcons | null): unknown {
    switch (field) {
        case 'name':
            return node.refText;
        case 'parent':
            return nameOf(nodes, node.parent);
        case 'depth':
            return node.depth;
        case 'lines':
            return node.lines ? `${node.lines.start},${node.lines.end}` : null;
        case 'task':
            return node.task ? node.task.state : null;
        case 'foldHint':
            return node.foldHint;
        case 'html':
            return node.html;
        case 'checkbox の絵':
            return checkboxOf(node.html, icons);
        default:
            throw new Error(`知らない欄: ${field}`);
    }
}

function runLibrary(example: OwnNamesExample): string[] {
    const { input, spec } = contentsOf(example);
    const problems = unknownKeys(spec, ['kind', 'checks', 'review', 'call', 'expect'], example.id);
    problems.push(...unknownKeys(spec.call, ['api', 'fields'], 'call'));
    const fields = spec.call?.fields as unknown;
    if (!Array.isArray(fields) || fields.length === 0) return [...problems, `call.fields: 欄の並びがない: ${JSON.stringify(fields)}`];
    const unknownFields = fields.filter((field) => !FIELDS.includes(String(field)));
    if (unknownFields.length > 0) return [...problems, `call.fields: テストが読まない欄がある: ${unknownFields.join(', ')}`];
    const want = spec.expect as Record<string, unknown>;
    problems.push(...unknownKeys(want, ['extracted', 'nodes'], 'expect'));
    if (!('nodes' in want)) problems.push('expect.nodes: ノードの並びの期待がない');

    const parsed = parseDocument(input);
    if ('extracted' in want) problems.push(...compareValue('extracted', want.extracted, parsed.extracted));
    const rows = parsed.nodes.map((node) => Object.fromEntries(fields.map((field) => [String(field), fieldOf(String(field), node, parsed.nodes, parsed.taskIcons)])));
    problems.push(...compareRows('nodes', want.nodes, rows));
    return problems;
}

describe('受け入れの例 own-names: library', () => {
    const ran: string[] = [];

    it('例の数: 承認した数と、ディレクトリにある例の数が同じ', () => {
        expect(exampleNames('library').length).toBe(APPROVED_COUNTS.library);
        expect(EXAMPLES.map((example) => example.name)).toEqual(exampleNames('library'));
    });

    for (const example of EXAMPLES) {
        it(`${example.id} (${example.spec?.kind ?? '?'})`, () => {
            ran.push(example.id);
            expect(runLibrary(example)).toEqual([]);
        });
    }

    // 上の例の試験のあとに回る (同じ describe の中は書いた順に 1 つずつ回る)
    it('回した例の数: ディレクトリにある例の数と同じ', () => {
        expect(ran).toEqual(exampleNames('library').map((name) => `library/${name}`));
    });
});

// 例を読む道具の照合そのもの。px の数は差 0.01px 未満を同じとみなし、ほかは厳密に比べる (DV-02 の答え)
describe('受け入れの例 own-names: 照合の px の幅', () => {
    it('どちらも px の数なら、差が 0.01px 未満は同じ', () => {
        expect(sameValue('21.44px', '21.4375px')).toBe(true);
        expect(sameValue('21.4375px', '21.44px')).toBe(true);
        expect(sameValue('0px', '0px')).toBe(true);
    });

    it('差が 0.01px 以上なら違う', () => {
        expect(sameValue('21.44px', '21.43px')).toBe(false);
        expect(sameValue('21.43px', '21.44px')).toBe(false);
        expect(sameValue('2.03px', '2.02px')).toBe(false);
        expect(sameValue('21.44px', '22px')).toBe(false);
    });

    it('px でない値は厳密に比べる', () => {
        expect(sameValue('21.44', '21.4375')).toBe(false);
        expect(sameValue(21.44, 21.4375)).toBe(false);
        expect(sameValue('21.44px', '21.44')).toBe(false);
        expect(sameValue('21.44em', '21.4375em')).toBe(false);
        expect(sameValue('1px solid rgb(51, 51, 51)', '1.004px solid rgb(51, 51, 51)')).toBe(false);
    });

    it('写像と並びの中の px の数も同じ幅で比べ、照合の食い違いの一覧に出さない', () => {
        expect(compareValue('h1', { 'font-size': '32px', 'margin-top': '21.44px' }, { 'margin-top': '21.4375px', 'font-size': '32px' })).toEqual([]);
        expect(compareValue('h1', { 'margin-top': '21.44px' }, { 'margin-top': '21.43px' })).toEqual(['h1: 期待 {"margin-top":"21.44px"}、実際 {"margin-top":"21.43px"}']);
        expect(compareValue('h1', { 'margin-top': '21.44px' }, { 'margin-top': '21.4375px', extra: '0px' })).toHaveLength(1);
        expect(compareRows('rows', [{ top: '1.5px' }, { top: '2px' }], [{ top: '1.504px' }, { top: '2.01px' }])).toEqual(['rows[1]: 期待 {"top":"2px"}、実際 {"top":"2.01px"}']);
    });
});
