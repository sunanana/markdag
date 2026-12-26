// 説明書の確かめ (npm run eval) の、表に並べた名前と公開の型の突き合わせ。見本の表を、その場で作る小さな markdag パッケージの型と比べる。
// 本物の説明書とビルド済みの配布物は読まない
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readHeadings, readTables } from '../scripts/eval/markdown';
import { checkTables, type SkippedTable, type TableSpec } from '../scripts/eval/tables';
import { createSandbox } from '../scripts/eval/types';

// tsc を別のプロセスで起動するので、混んでいる Mac では既定の 5 秒では足りない
vi.setConfig({ testTimeout: 30_000 });

const DOC = 'docs/sample.md';

const TYPES = `
export type Code = 'not-found' | 'same-name' | 'empty';
export type AnyText = string;
export type Op =
    | { kind: 'add'; parent: number; label: string }
    | { kind: 'remove'; node: number }
    | { kind: 'reset' };
export declare class View {
    private hidden;
    readonly state: string;
    open(id: number): void;
    close(): void;
}
interface Base { event: string; reject(message: string): void }
export interface Contexts {
    onEdge: Base & { edge: number };
    onGroup: Base & { group: string };
    onShow: Base & { node: number; pinned: boolean };
    onHide: Base & { node: number; pinned: boolean };
    onEnd: Base;
}
export type Context<E extends keyof Contexts = keyof Contexts> = Contexts[E];
`;

const roots: string[] = [];
function packageOf(types: string): string {
    const root = mkdtempSync(join(tmpdir(), 'markdag-eval-package-'));
    roots.push(root);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'markdag', type: 'module', exports: { '.': { types: './types/index.d.ts', import: './index.js' } } }));
    mkdirSync(join(root, 'types'));
    writeFileSync(join(root, 'types/index.d.ts'), types);
    return root;
}

let packageRoot = '';
beforeAll(() => {
    packageRoot = packageOf(TYPES);
});
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const CODE: TableSpec = { heading: 'Codes', header: ['`code`', 'Meaning'], label: 'Code', names: "import('markdag').Code" };
const VIEW: TableSpec = { heading: 'View', header: ['Method', 'Meaning'], label: 'View', names: "keyof import('markdag').View" };
const OP: TableSpec = {
    heading: 'Ops',
    header: ['`kind`', 'Fields', 'Meaning'],
    label: 'Op の kind',
    names: "import('markdag').Op['kind']",
    fields: { column: 'Fields', of: (name) => `Exclude<keyof Extract<import('markdag').Op, { kind: '${name}' }>, 'kind'>` },
};
const HOOK: TableSpec = {
    heading: 'Hooks',
    header: ['Hook', 'Extra'],
    label: 'フックの名前',
    names: "keyof import('markdag').Contexts",
    fields: { column: 'Extra', of: (name) => `Exclude<keyof import('markdag').Contexts['${name}'], keyof import('markdag').Context>` },
};

// 見出しは 1 行目、表の見出しの行は 3 行目、初めの行は 5 行目
const table = (spec: { heading: string; header: string[] }, ...rows: string[]): string[] => [`## ${spec.heading}`, '', `| ${spec.header.join(' | ')} |`, `|${' --- |'.repeat(spec.header.length)}`, ...rows, ''];

async function check(lines: string[], specs: TableSpec[], { skipped = [], root = packageRoot }: { skipped?: SkippedTable[]; root?: string } = {}): Promise<string[]> {
    const text = lines.join('\n');
    const sandbox = createSandbox(root);
    try {
        const { problems } = await checkTables(sandbox, { doc: DOC, headings: readHeadings(DOC, text), tables: readTables(DOC, text) }, { tables: specs, skipped });
        return problems.map(({ at, message }) => `${at.replace(`${DOC}:`, '')}: ${message}`);
    } finally {
        sandbox.remove();
    }
}

const CODE_ROWS = ['| `not-found` | a |', '| `same-name`, `empty` | b |'];
const OP_ROWS = ['| `add` | `parent`, `label` (`null` when empty) | a |', '| `remove` | `node` | b |', '| `reset` | none | c |'];
const HOOK_ROWS = ['| `onEdge` / `onGroup` | `edge` / `group` |', '| `onShow` / `onHide` | `node`, `pinned` |', '| `onEnd` | |'];

describe.concurrent('正しい表', () => {
    it('名前・行ごとの欄・組になった名前・private を除いたクラスの名前で 0 件', async () => {
        const lines = [...table(CODE, ...CODE_ROWS), ...table(VIEW, '| `open(id)` / `close()` | a |', '| `state` | b |'), ...table(OP, ...OP_ROWS), ...table(HOOK, ...HOOK_ROWS)];
        expect(await check(lines, [CODE, VIEW, OP, HOOK])).toEqual([]);
    });
});

describe.concurrent('名前', () => {
    it('抜けは、型の別名ではなく名前を全部並べて、表の見出しの行で出す', async () => {
        expect(await check(table(CODE, '| `empty` | a |'), [CODE])).toEqual(['3: 表に無い名前: Code: `not-found`、`same-name`']);
        expect(await check(table(VIEW, '| `state` | a |'), [VIEW])).toEqual(['3: 表に無い名前: View: `close`、`open`']);
    });

    it('余りは、その行で出す', async () => {
        expect(await check(table(CODE, ...CODE_ROWS, '| `emptyy` | c |'), [CODE])).toEqual(['7: 型に無い名前: Code: `emptyy`']);
        expect(await check(table(VIEW, '| `open()` / `close()` | a |', '| `state`, `hidden` | b |'), [VIEW])).toEqual(['6: 型に無い名前: View: `hidden`']);
    });

    it('書き違いは、余りと抜けの両方で出る', async () => {
        expect(await check(table(CODE, '| `not-fond` | a |', '| `same-name`, `empty` | b |'), [CODE])).toEqual(['3: 表に無い名前: Code: `not-found`', '5: 型に無い名前: Code: `not-fond`']);
    });

    it('同じ名前が 2 回、名前として読めない文字、名前の無い行', async () => {
        expect(await check(table(CODE, ...CODE_ROWS, '| `empty` | c |', '| `a b` | d |', '| text | e |', '| `1st` | f |'), [CODE])).toEqual([
            '7: 同じ名前が 2 回並んでいる: Code: `empty`',
            '8: 名前は 1 つずつ ` で囲む: Code: `a b`',
            '8: 型に無い名前: Code: `a`',
            '9: 名前の無い行: Code: text',
            '10: 名前として読めない: Code: `1st`',
        ]);
    });

    it('1 組の ` に名前を 2 つ書いた行を出す (2 つ目を見逃さない)', async () => {
        expect(await check(table(VIEW, '| `open(id) / openAll()` / `close()` | a |', '| `state` | b |'), [VIEW])).toEqual(['5: 名前は 1 つずつ ` で囲む: View: `open(id) / openAll()`']);
        // 型にある名前を詰め込んだときも、書き方のずれと抜けの両方で分かる
        expect(await check(table(CODE, '| `not-found` | a |', '| `same-name, empty` | b |'), [CODE])).toEqual(['3: 表に無い名前: Code: `empty`', '6: 名前は 1 つずつ ` で囲む: Code: `same-name, empty`']);
    });

    it('` の無い名前が混ざったセルを、その行で出す', async () => {
        expect(await check(table(VIEW, '| `open(id)` / `close()` / bogus() | a |', '| `state` (`null` when closed) | b |'), [VIEW])).toEqual(['5: ` で囲んでいない文字がある: View: bogus']);
        expect(await check(table(CODE, '| `not-found` (note | a |', '| `same-name`, `empty` | b |'), [CODE])).toEqual(['5: ` で囲んでいない文字がある: Code: (']);
    });

    it('行を全部消した表', async () => {
        expect(await check(table(CODE), [CODE])).toEqual(['3: 表に行が無い: Code', '3: 表に無い名前: Code: `empty`、`not-found`、`same-name`']);
    });

    it('公開の型に名前が 1 つ増えると、抜けになる', async () => {
        const root = packageOf(TYPES.replace("| 'empty'", "| 'empty' | 'added'"));
        expect(await check(table(CODE, ...CODE_ROWS), [CODE], { root })).toEqual(['3: 表に無い名前: Code: `added`']);
    });

    it('名前を並べられない型 (ただの string) は、tsc の文を付けて抜けを知らせる', async () => {
        const spec = { ...CODE, names: "import('markdag').AnyText" };
        expect(await check(table(CODE, ...CODE_ROWS), [spec])).toEqual([expect.stringMatching(/^3: 表に無い名前がある: Code: .*string/)]);
    });
});

describe.concurrent('行ごとの欄', () => {
    it('欄の抜けと余りを、その行で出す', async () => {
        const rows = ['| `add` | `parent` | a |', '| `remove` | `node`, `force` | b |', '| `reset` | `node` | c |'];
        expect(await check(table(OP, ...rows), [OP])).toEqual([
            '5: 表に無い欄: Op の kind の `add`: `label`',
            '6: 型に無い欄: Op の kind の `remove`: `force`',
            '7: 型に無い欄: Op の kind の `reset`: `node`',
        ]);
    });

    it('空のセルは欄が無いこと。同じ欄が 2 回と、読めない欄も出す', async () => {
        const rows = ['| `add` | | a |', '| `remove` | `node`, `node`, `a b` | b |', '| `reset` | | c |'];
        expect(await check(table(OP, ...rows), [OP])).toEqual([
            '5: 表に無い欄: Op の kind の `add`: `label`、`parent`',
            '6: 名前は 1 つずつ ` で囲む: Op の kind の `remove`: `a b`',
            '6: 同じ欄が 2 回並んでいる: Op の kind の `remove`: `node`',
            '6: 型に無い欄: Op の kind の `remove`: `a`',
        ]);
    });

    it('` の無い欄だけのセルと、混ざったセルを、その行で出す', async () => {
        const rows = ['| `add` | `parent`, `label`, extra | a |', '| `remove` | none, `node` | b |', '| `reset` | parent | c |'];
        expect(await check(table(OP, ...rows), [OP])).toEqual([
            '5: ` で囲んでいない文字がある: Op の kind の `add`: extra',
            '6: ` で囲んでいない文字がある: Op の kind の `remove`: none',
            '7: ` で囲んでいない文字がある: Op の kind の `reset`: parent',
        ]);
    });

    it('欄が無いことを表せるのは、空のセルと none だけ (補足は付けてよい)', async () => {
        const reset = (cell: string): Promise<string[]> => check(table(OP, ...OP_ROWS.slice(0, 2), `| \`reset\` | ${cell} | c |`), [OP]);
        for (const cell of ['', 'none', 'none (nothing to give)']) expect(await reset(cell)).toEqual([]);
        for (const cell of ['(nothing)', ',', 'None', '-']) {
            const [first, ...rest] = await reset(cell);
            expect([first, rest]).toEqual([expect.stringMatching(/^7: .*の `reset`: /), []]);
        }
    });

    it('補足の丸括弧の中の / では、組に分けない', async () => {
        const rows = (cell: string): string[] => [`| \`onEdge\` / \`onGroup\` | ${cell} |`, ...HOOK_ROWS.slice(1)];
        for (const cell of ['`edge` (set / cleared) / `group`', '`edge` / `group` (`a` / `b`)', '`edge`/`group`']) expect(await check(table(HOOK, ...rows(cell)), [HOOK])).toEqual([]);
        expect(await check(table(HOOK, ...HOOK_ROWS.slice(0, 1), '| `onShow` / `onHide` | `node`, `pinned` (kept / not) |', '| `onEnd` | |'), [HOOK])).toEqual([]);
        // 分かれていても、組の取り違えは出る
        expect(await check(table(HOOK, ...rows('`group` (set / cleared) / `edge`')), [HOOK])).toHaveLength(4);
    });

    it('組になった欄も、片方ずつ見る', async () => {
        const rows = (cell: string): string[] => [`| \`onEdge\` / \`onGroup\` | ${cell} |`, ...HOOK_ROWS.slice(1)];
        expect(await check(table(HOOK, ...rows('`edge` / `group`, more')), [HOOK])).toEqual(['5: ` で囲んでいない文字がある: フックの名前 の `onGroup`: more']);
        expect(await check(table(HOOK, ...HOOK_ROWS.slice(0, 1), '| `onShow` / `onHide` | `node`, `pinned`, more |', '| `onEnd` | |'), [HOOK])).toEqual(['6: ` で囲んでいない文字がある: フックの名前 の `onShow`、`onHide`: more']);
    });

    it('型に無い名前の行は、名前だけを出して欄は比べない', async () => {
        expect(await check(table(OP, ...OP_ROWS, '| `move` | `node` | d |'), [OP])).toEqual(['8: 型に無い名前: Op の kind: `move`']);
        expect(await check(table(HOOK, ...HOOK_ROWS, '| `onMove` | `node` |'), [HOOK])).toEqual(['8: 型に無い名前: フックの名前: `onMove`']);
        expect(await check(table(OP, ...OP_ROWS, '| move | node | d |'), [OP])).toEqual(['8: 名前の無い行: Op の kind: move']);
    });

    it('組になった 2 つの名前の、欄の取り違え', async () => {
        const rows = ['| `onEdge` / `onGroup` | `group` / `edge` |', ...HOOK_ROWS.slice(1)];
        expect(await check(table(HOOK, ...rows), [HOOK])).toEqual([
            '5: 表に無い欄: フックの名前 の `onEdge`: `edge`',
            '5: 型に無い欄: フックの名前 の `onEdge`: `group`',
            '5: 表に無い欄: フックの名前 の `onGroup`: `group`',
            '5: 型に無い欄: フックの名前 の `onGroup`: `edge`',
        ]);
    });

    it('分かれていない欄は、どの名前も全部を持つものとして比べる', async () => {
        const rows = [HOOK_ROWS[0] ?? '', '| `onShow` / `onHide` | `node` |', '| `onEnd` | |'];
        expect(await check(table(HOOK, ...rows), [HOOK])).toEqual(['6: 表に無い欄: フックの名前 の `onShow`: `pinned`', '6: 表に無い欄: フックの名前 の `onHide`: `pinned`']);
    });
});

describe.concurrent('対応表と説明書の食い違い', () => {
    const SPEC = 'scripts/eval/spec.ts';
    const skip: SkippedTable = { heading: 'Keys', header: ['Key', 'Meaning'], why: '公開の型ではない' };

    it('対応の無い表と、照合しないと決めた表', async () => {
        const lines = table(skip, '| Esc | a |');
        expect(await check(lines, [])).toEqual(['3: 照合するかが対応表に無い表: 「Keys」の | Key | Meaning |']);
        expect(await check(lines, [], { skipped: [skip] })).toEqual([]);
    });

    it('説明書に無い表を指す項目 (見出しは同じで列が違うものも)', async () => {
        expect(await check(table({ ...CODE, header: ['`code`', 'What'] }, ...CODE_ROWS), [CODE], { skipped: [skip] })).toEqual([
            `${SPEC}: 対応表の表が説明書に無い: 「Codes」の | \`code\` | Meaning |`,
            `${SPEC}: 対応表の表が説明書に無い: 「Keys」の | Key | Meaning |`,
            '3: 照合するかが対応表に無い表: 「Codes」の | `code` | What |',
        ]);
    });

    it('2 つの項目が同じ表を指す、同じ見出しの下に同じ列の表が 2 つある、同じ見出しが 2 つある', async () => {
        const lines = table(CODE, ...CODE_ROWS);
        expect(await check(lines, [CODE], { skipped: [{ ...CODE, why: '' }] })).toEqual([`${SPEC}: 対応表の 2 つの項目が同じ表を指している: 「Codes」の | \`code\` | Meaning |`]);
        expect(await check([...lines, ...lines.slice(2)], [CODE])).toEqual(['8: 同じ見出しの下に同じ列の表が 2 つあり、対応表の指す表が決まらない: 「Codes」の | `code` | Meaning |']);
        expect(await check([...lines, '## Codes'], [CODE])).toEqual(['8: 同じ見出しが 2 つあり、対応表の指す表が決まらない: Codes']);
    });

    it('解けない型の式は、その表の 1 件だけを出し、ほかの表は比べる', async () => {
        const lines = [...table(CODE, ...CODE_ROWS, '| `x` | c |'), ...table(OP, ...OP_ROWS.slice(1))];
        const missing = '11: 表に無い名前: Op の kind: `add`';
        expect(await check(lines, [{ ...CODE, names: "import('markdag').Gone" }, OP])).toEqual([expect.stringMatching(/^3: 対応表の型の式が解けない: Code: .*'Gone'/), missing]);
        expect(await check(lines, [{ ...CODE, names: 'Array<' }, OP])).toEqual([expect.stringMatching(/^3: 対応表の型の式が解けない: Code: /), missing]);
    });

    it('欄の型の式が解けない', async () => {
        const spec: TableSpec = { ...OP, fields: { column: 'Fields', of: () => "keyof import('markdag').Gone" } };
        expect(await check(table(OP, ...OP_ROWS), [spec])).toEqual([5, 6, 7].map((line) => expect.stringMatching(new RegExp(`^${line}: 対応表の型の式が解けない: Op の kind の .*'Gone'`))));
    });

    it('欄の列の名前が表に無ければ例外にする', async () => {
        await expect(check(table(OP, ...OP_ROWS), [{ ...OP, fields: { column: 'Field', of: () => 'never' } }])).rejects.toThrow('Field');
    });
});
