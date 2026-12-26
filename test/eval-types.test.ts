// 説明書の確かめ (npm run eval) の、コード例の型の検査。見本の文書を、その場で作る小さな markdag パッケージの型で検査し、
// 誤りが文書の正しい行番号で出ることを見る。本物の説明書とビルド済みの配布物は読まない
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkExamples, type ExampleSpec, type Given } from '../scripts/eval/examples';
import { readBlocks, readHeadings } from '../scripts/eval/markdown';
import { createSandbox, readMessages, runTsc } from '../scripts/eval/types';

// tsc を別のプロセスで起動するので、混んでいる Mac では既定の 5 秒では足りない
vi.setConfig({ testTimeout: 30_000 });

const DOC = 'docs/sample.md';

const MAIN_TYPES = `
export interface Diagram { source: string; open(): void }
export type Selection = { kind: 'none' } | { kind: 'node'; id: number; key?: string };
export type HookEvent = 'beforeToggle' | 'onDone';
export interface HookContext<E extends HookEvent> { event: E; next: string | null; reject(message: string): void }
export type HookModule = { [E in HookEvent]?: (ctx: HookContext<E>) => boolean | void };
export declare function init(): Promise<void>;
export declare function render(container: HTMLElement, markdown: string): Diagram;
export declare function select(id: number): void;
`;

const GIVENS: Record<string, Given> = {
    container: { value: 'HTMLElement' },
    text: { value: 'string' },
    source: { value: 'string', mutable: true },
    maybe: { value: 'string | null' },
    diagram: { value: "import('markdag').Diagram" },
    markdag: { value: "typeof import('markdag')" },
    render: { import: "import { render } from 'markdag';" },
    mount: { import: "import { mount } from 'markdag/editor';" },
    gone: { value: "import('markdag').Gone" },
    broken: { value: 'Array<' },
};

let packageRoot = '';
beforeAll(() => {
    packageRoot = mkdtempSync(join(tmpdir(), 'markdag-eval-package-'));
    writeFileSync(
        join(packageRoot, 'package.json'),
        JSON.stringify({ name: 'markdag', type: 'module', exports: { '.': { types: './types/index.d.ts', import: './index.js' }, './editor': { types: './types/editor.d.ts', import: './editor.js' }, './style.css': './style.css', './plain': './plain.js', './data.json': './data.json' } }),
    );
    mkdirSync(join(packageRoot, 'types'));
    writeFileSync(join(packageRoot, 'types/index.d.ts'), MAIN_TYPES);
    writeFileSync(join(packageRoot, 'types/editor.d.ts'), 'export declare function mount(container: HTMLElement): void;\n');
    writeFileSync(join(packageRoot, 'style.css'), '.a {}\n');
    writeFileSync(join(packageRoot, 'plain.js'), 'export const plain = 1;\n');
    writeFileSync(join(packageRoot, 'data.json'), '{ "size": 1 }\n');
});
afterAll(() => rmSync(packageRoot, { recursive: true, force: true }));

// root は、見本とは別のパッケージで検査するときの場所
type Spec = Omit<ExampleSpec, 'doc' | 'heading' | 'given'> & { heading?: string; given?: string[]; root?: string };

// 見本の文書を検査して、ずれを「行: 文」で並べる
async function check(lines: string[], ...specs: Spec[]): Promise<string[]> {
    const text = lines.join('\n');
    const sandbox = createSandbox(specs[0]?.root ?? packageRoot);
    try {
        const examples = specs.map(({ root: _, ...spec }) => ({ doc: DOC, heading: 'Top', given: [], ...spec }));
        const { problems } = await checkExamples(sandbox, [{ doc: DOC, headings: readHeadings(DOC, text), blocks: readBlocks(DOC, text) }], { givens: GIVENS, examples });
        return problems.map(({ at, message }) => `${at.replace(`${DOC}:`, '')}: ${message}`);
    } finally {
        sandbox.remove();
    }
}

const ts = (...code: string[]): string[] => ['# Top', '', '```ts', ...code, '```'];
const js = (...code: string[]): string[] => ['# Top', '', '```js', ...code, '```'];
const html = (tag: string, ...code: string[]): string[] => ['# Top', '```html', tag, ...code, '</script>', '```'];

const TYPE = 'コード例の型が合わない';

describe.concurrent('正しい文書', () => {
    it('ts・js・html の script・フック・宣言し直した型を合わせて 0 件', async () => {
        const lines = [
            ...ts("import { init, render } from 'markdag';", '', 'await init();', 'const unused = render(container, text);', "source = 'next';"),
            ...['## Html', '```html', '<div id="a"></div>', '<script>', '    markdag.init().then(() => markdag.render(container, text).open());', '</script>', '```'],
            ...['## Type', '```ts', 'type Selection =', "    | { kind: 'none' }", "    | { kind: 'node'; key?: string; id: number }; // note", '```'],
            ...['## Hook', '```js', "/** @type {import('markdag').HookModule['beforeToggle']} */", 'export function beforeToggle(ctx) {', "    if (ctx.next) ctx.reject('no');", '}', '```'],
            ...['```ts', "import type { HookContext } from 'markdag';", "export function onDone(ctx: HookContext<'onDone'>): void {", '    console.log(ctx.event);', '}', '```'],
            ...['## Alone', '```ts', "import { mount } from 'markdag/editor';", "import { readFile } from 'node:fs/promises';", "import { parse } from 'yaml';", "parse(await readFile('a', 'utf8'));", 'mount(document.body);', '```'],
        ];
        expect(
            await check(
                lines,
                { given: ['container', 'text', 'source'] },
                { heading: 'Html', given: ['markdag', 'container', 'text'] },
                { heading: 'Type', sameAs: { Selection: "import('markdag').Selection" } },
                { heading: 'Hook', hooks: ['beforeToggle'] },
                { heading: 'Hook', index: 2, hooks: ['onDone'] },
            ),
        ).toEqual([]);
    });
});

describe.concurrent('コード例の誤り', () => {
    it('関数名の書き違いと、引数の型の誤り', async () => {
        expect(await check(ts("import { render } from 'markdag';", '', 'render(container, 1);', "render(container, '').opn();"), { given: ['container'] })).toEqual([
            `6: ${TYPE}: Argument of type 'number' is not assignable to parameter of type 'string'. (TS2345)`,
            `7: ${TYPE}: Property 'opn' does not exist on type 'Diagram'. Did you mean 'open'? (TS2551)`,
        ]);
    });

    it('import の書き忘れと、無い名前・無い入口の import', async () => {
        expect(await check(ts("render(document.body, '');"))).toEqual([`4: ${TYPE}: Cannot find name 'render'. (TS2304)`]);
        const [name, entry, ...rest] = await check(ts("import { rendr } from 'markdag';", "import { mount } from 'markdag/edit';", 'rendr(mount);'));
        expect([name, entry, rest]).toEqual([expect.stringMatching(/^4: .*'rendr'/), expect.stringMatching(/^5: .*'markdag\/edit'/), []]);
    });

    it('配布物に無い default の import は落ち、import * as と名前つきの import は通る', async () => {
        for (const block of [ts, js]) {
            expect(await check(block("import markdag from 'markdag';", 'markdag.init();'))).toEqual([expect.stringMatching(/^4: .*no default export.*\(TS1192\)$/)]);
            expect(await check(block("import { default as markdag } from 'markdag';", 'markdag.init();'))).toEqual([expect.stringMatching(/^4: .*'default'.*\(TS2305\)$/)]);
            expect(await check(block("import * as markdag from 'markdag';", "import { init } from 'markdag';", 'markdag.init();', 'init();'))).toEqual([]);
        }
    });

    it('html の script は、Node の型の無いブラウザのものとして見る。js の囲みは今までどおり', async () => {
        const code = ['console.log(process.cwd());', "document.getElementById('a').focus();"];
        for (const tag of ['<script>', '<script type="module">']) expect(await check(html(tag, ...code))).toEqual([expect.stringMatching(/^4: .*'process'/)]);
        expect(await check(js(...code))).toEqual([]);
        // 組が分かれていても、それぞれの誤りがそれぞれの行で出る
        expect(await check([...html('<script>', 'nope();'), ...js('nope();'), ...ts('nope();')])).toEqual([4, 10, 15].map((line) => expect.stringMatching(new RegExp(`^${line}: .*'nope'`))));
    });

    it('JavaScript でも JSON でもない公開のファイル (CSS) は import でき、名前の書き違いは落ちる', async () => {
        expect(await check([...ts("import 'markdag/style.css';"), ...js("import 'markdag/style.css';")])).toEqual([]);
        for (const block of [ts, js]) expect(await check(block("import 'markdag/styl.css';"))).toEqual([expect.stringMatching(/^4: .*'markdag\/styl\.css'.*\(TS2882\)$/)]);
    });

    it.each([
        ['行き先のファイルが無い', './dist/gone.css'],
        ['行き先が null', null],
        ['条件のどれかのファイルが無い', { development: './style.css', default: './dist/gone.css' }],
        ['どの条件も null', { default: null }],
    ])('公開先のファイルがそろっていない CSS の import は落ちる: %s', async (_, entry) => {
        const root = mkdtempSync(join(tmpdir(), 'markdag-eval-package-'));
        try {
            writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'markdag', type: 'module', exports: { './style.css': entry, './theme.css': { default: './style.css' } } }));
            writeFileSync(join(root, 'style.css'), '.a {}\n');
            expect(await check(ts("import 'markdag/style.css';", "import 'markdag/theme.css';"), { root })).toEqual([expect.stringMatching(/^4: .*'markdag\/style\.css'.*\(TS2882\)$/)]);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('型の宣言が無い JavaScript と、中身から型の分かる JSON は、宣言で隠さない', async () => {
        expect(await check(ts("import { plain } from 'markdag/plain';", 'console.log(plain);'))).toEqual([expect.stringMatching(/^4: .*'markdag\/plain'.*\(TS7016\)$/)]);
        expect(await check(ts("import data from 'markdag/data.json';", 'console.log(data.size, data.sise);'))).toEqual([expect.stringMatching(/^5: .*'sise'.*\(TS2339\)$/)]);
    });

    it('strict で見る ts は null を通さず、js は通す。どちらも暗黙の any は通さない', async () => {
        const code = ["import { render } from 'markdag';", "render(document.getElementById('a'), '');", 'export function f(x) { return x; }'];
        expect(await check(ts(...code))).toEqual([expect.stringMatching(/^5: .*\(TS2345\)$/), expect.stringMatching(/^6: .*\(TS7006\)$/)]);
        expect(await check(js(...code))).toEqual([expect.stringMatching(/^6: .*\(TS7006\)$/)]);
    });

    it('html の script の中の書き違い', async () => {
        const lines = ['# Top', '```html', '<script src="a.js"></script>', '<script>', '    markdag.init().then(() => {', '        markdag.rendr();', '    });', '</script>', '```'];
        expect(await check(lines, { given: ['markdag'] })).toEqual([expect.stringMatching(/^6: .*'rendr'/)]);
    });

    it('html の普通の script は、モジュールでしか書けない文を通さない。type="module" なら通す', async () => {
        const code = ['    const { source } = markdag.render(document.body, "");', '    await markdag.init();', '    console.log(source);'];
        expect(await check(html('<script>', ...code), { given: ['markdag'] })).toEqual([expect.stringMatching(/^5: 普通の script として読めない .*await/)]);
        expect(await check(html('<script type="module">', ...code), { given: ['markdag'] })).toEqual([]);
        expect(await check(html('<script>', "import { init } from 'markdag';", 'init();'))).toEqual([expect.stringMatching(/^4: 普通の script として読めない .*import/)]);
        // 構文だけを見て、動かさない
        expect(await check(html('<script>', "throw new Error('動いた');"))).toEqual([]);
        // 構文の誤りは 1 件だけ出し、ほかのコード例の検査は続ける
        expect(await check([...html('<script>', 'void 0;', 'const a = ;'), ...ts('nope();')])).toEqual([expect.stringMatching(/^5: 普通の script として読めない /), expect.stringMatching(/^11: .*'nope'/)]);
    });

    it('構文の誤りがあっても、ほかのコード例の誤りを出す。閉じ忘れはコード例の最後の行で出す', async () => {
        const lines = [...ts('if (true) {', '    void 0;'), ...js('const a = ;'), ...ts("render(document.body, '');")];
        expect(await check(lines)).toEqual([`5: ${TYPE}: '}' expected. (TS1005)`, `10: ${TYPE}: Expression expected. (TS1109)`, `15: ${TYPE}: Cannot find name 'render'. (TS2304)`]);
    });
});

describe.concurrent('前提', () => {
    it('余った前提を ts でも js でも出す (値も import も)', async () => {
        const unused = (name: string): string => `4: 対応表が与えた前提を使っていない: ${name}`;
        expect(await check(ts('container.focus();'), { given: ['text', 'container', 'render', 'source'] })).toEqual([unused('text'), unused('render'), unused('source')]);
        expect(await check(js('container.focus();'), { given: ['text', 'container', 'render', 'source'] })).toEqual([unused('text'), unused('render'), unused('source')]);
    });

    it('代入し直す前提は、代入だけでも使ったことにする', async () => {
        expect(await check(ts("source = 'next';"), { given: ['source'] })).toEqual([]);
        expect(await check(js("source = 'next';"), { given: ['source'] })).toEqual([]);
        expect(await check(ts('source = 1;'), { given: ['source'] })).toEqual([expect.stringMatching(/^4: .*'number' is not assignable to type 'string'/)]);
    });

    it('代入は構文で見分ける。コメントや文字列に名前があるだけなら、使っていない前提として出す', async () => {
        const unused = ['4: 対応表が与えた前提を使っていない: source'];
        for (const block of [ts, js]) {
            for (const line of ["// source = 'next';", "/* source */ void 0;", "console.log('source = 1');", "console.log({ source: 1 }.source);"]) expect(await check(block(line), { given: ['source'] })).toEqual(unused);
            for (const line of ["source += 'a';", "({ a: source } = { a: 'x' });", "[source = ''] = ['x'];", "for (source of ['a']) void 0;", "if (Math.random()) source = 'a';"]) expect(await check(block(line), { given: ['source'] })).toEqual([]);
        }
    });

    it('js で前提を 2 つ並べても、どちらの書き違いも出る', async () => {
        expect(await check(js('container.focu();', 'diagram.opn();'), { given: ['container', 'diagram'] })).toEqual([expect.stringMatching(/^4: .*'focu'/), expect.stringMatching(/^5: .*'opn'/)]);
    });

    it('null を含む型の前提は、null を含むまま渡る', async () => {
        const code = ["import { select } from 'markdag';", 'select(maybe);'];
        expect(await check(ts(...code), { given: ['maybe'] })).toEqual([expect.stringMatching(/^5: .*'string \| null' is not assignable to parameter of type 'number'/)]);
        expect(await check(js(...code), { given: ['maybe'] })).toEqual([expect.stringMatching(/^5: .*'string' is not assignable to parameter of type 'number'/)]);
    });

    it('解けない型の式は、対応表の誤りとして出す (any になって誤りが消えない)', async () => {
        for (const block of [ts('gone.foo();'), js('gone.foo();')]) {
            expect(await check(block, { given: ['gone'] })).toEqual([expect.stringMatching(/^4: 対応表の前提の型の式が解けない: gone: .*'Gone'/)]);
        }
        expect(await check([...ts('console.log(broken);'), '## Next', '```ts', 'nope();', '```'], { given: ['broken'] })).toEqual([
            expect.stringMatching(/^4: 対応表の前提の型の式が解けない: broken: /),
            expect.stringMatching(/^8: .*'nope'/),
        ]);
    });

    it('対応表に無い名前の前提は例外にする', async () => {
        await expect(check(ts('a();'), { given: ['unknown'] })).rejects.toThrow('unknown');
    });
});

describe.concurrent('対応表と説明書の食い違い', () => {
    const SPEC = 'scripts/eval/spec.ts';

    it('指すコード例が説明書に無い、2 つの項目が同じコード例を指す', async () => {
        expect(await check(ts('void 0;'), { index: 2 }, { heading: 'Gone' }, {}, { index: 1 })).toEqual([
            `${SPEC}: 対応表のコード例が説明書に無い: ${DOC} の「Top」の 2 番目`,
            `${SPEC}: 対応表のコード例が説明書に無い: ${DOC} の「Gone」の 1 番目`,
            `${SPEC}: 対応表の 2 つの項目が同じコード例を指している: ${DOC} の「Top」の 1 番目`,
        ]);
    });

    it('同じ見出しが 2 つあるときは、対応表が使っている見出しだけを出す', async () => {
        const lines = [...ts('void 0;'), '## Twice', '## Twice', ...ts('void 0;')];
        expect(await check(lines)).toEqual([]);
        expect(await check(lines, {})).toEqual(['8: 同じ見出しが 2 つあり、対応表の指すコード例が決まらない: Top']);
    });
});

describe.concurrent('宣言し直した型 (sameAs)', () => {
    const Selection = "import('markdag').Selection";

    it('省ける欄の抜け、欄の型の違いを、宣言の行で出す', async () => {
        const differs = '5: コード例で宣言した型が公開の型と同じではない: Selection';
        expect(await check(ts('', "type Selection = { kind: 'none' } | { kind: 'node'; id: number };"), { sameAs: { Selection } })).toEqual([differs]);
        expect(await check(ts('', "type Selection = { kind: 'none' } | { kind: 'node'; id: string; key?: string };"), { sameAs: { Selection } })).toEqual([differs]);
    });

    it('対応表に書いていない宣言と、コード例に無い宣言を出す', async () => {
        expect(await check(ts('type A = 1;', 'interface B { a: 1 }', 'if (true) {', '    type Inner = 1;', '}', 'export type C<T> = T;'))).toEqual([
            '4: コード例で宣言した型が対応表に無い: A',
            '5: コード例で宣言した型が対応表に無い: B',
            '9: コード例で宣言した型が対応表に無い: C',
        ]);
        expect(await check(ts('void 0;'), { sameAs: { Selection } })).toEqual(['4: 対応表の宣言し直した型がコード例に無い: Selection']);
    });

    it('字下げした囲みの中の宣言も見る', async () => {
        expect(await check(['# Top', '- item', '', '    ```ts', '    type A = 1;', '    ```'])).toEqual(['5: コード例で宣言した型が対応表に無い: A']);
    });

    it('比べる相手の型の式が解けない', async () => {
        expect(await check(ts('type A = 1;'), { sameAs: { A: "import('markdag').Gone" } })).toEqual([expect.stringMatching(/^4: 対応表の型の式が解けない: A: .*'Gone'/)]);
    });
});

describe.concurrent('フックのモジュール (hooks)', () => {
    const TS_HOOK = ["import type { HookContext } from 'markdag';", "export function beforeToggle(ctx: HookContext<'beforeToggle'>): boolean {", '    return ctx.next === null;', '}'];
    const JS_HOOK = ["/** @type {import('markdag').HookModule['beforeToggle']} */", 'export function beforeToggle(ctx) {', '    return ctx.next === null;', '}'];
    const hooks = ['beforeToggle'];

    it.each([
        ['ts', ts, TS_HOOK],
        ['js', js, JS_HOOK],
    ])('%s: export の名前だけの書き違いと、export の削除', async (_, block, code) => {
        expect(await check(block(...code), { hooks })).toEqual([]);
        const misspelled = code.map((line) => line.replace('function beforeToggle', 'function beforeTogle'));
        expect(await check(block(...misspelled), { hooks })).toEqual(['4: フックの例が export していない: beforeToggle', '4: フックの例の export が対応表に無い: beforeTogle']);
        const removed = code.map((line) => line.replace('export function', 'function'));
        expect(await check(block(...removed), { hooks })).toEqual(['4: フックの例が export していない: beforeToggle']);
    });

    it('JSDoc を消した js は、引数が any になるので落とす', async () => {
        expect(await check(js(...JS_HOOK.slice(1)), { hooks })).toEqual([expect.stringMatching(/^4: .*'ctx' implicitly has an 'any' type/)]);
    });

    it('対応表の名前が HookModule に無い、モジュールが HookModule に代入できない', async () => {
        expect(await check(ts('export function onDne(): void {}'), { hooks: ['onDne'] })).toEqual(['4: 対応表のフックの名前が HookModule に無い: onDne']);
        expect(await check(ts('export function onDone(ctx: { nope: 1 }): void { console.log(ctx); }'), { hooks: ['onDone'] })).toEqual([expect.stringMatching(/^4: フックの例が HookModule に代入できない: /)]);
    });

    it('フックの型を使っているのに hooks が無い', async () => {
        const missing = '4: フックの型を使っているコード例に、対応表の hooks が無い';
        expect(await check(ts(...TS_HOOK))).toEqual([missing]);
        expect(await check(js(...JS_HOOK))).toEqual([missing]);
        // 使い方が違っても、型として使っていれば出す
        const context = "import('markdag').HookContext<'onDone'>";
        expect(await check(ts(`export function onDone(ctx: ${context}): void { console.log(ctx.event); }`))).toEqual([missing]);
        expect(await check(ts("import type * as m from 'markdag';", 'export const hooks: m.HookModule = {};'))).toEqual([missing]);
        expect(await check(js(`/** @param {${context}} ctx */`, 'export function onDone(ctx) { console.log(ctx.event); }'))).toEqual([missing]);
        expect(await check(js("/** @import { HookModule } from 'markdag' */", '/** @type {HookModule} */', 'export const hooks = {};'))).toEqual([missing]);
    });

    it('コメントや文字列に型の名前があるだけなら、hooks を求めない', async () => {
        const comments = ['// See HookModule for hooks.', '/* HookContext */', '/** See HookModule and {@link HookContext}. */', "console.log('HookModule');"];
        expect(await check(ts(...comments))).toEqual([]);
        expect(await check(js(...comments))).toEqual([]);
        // ts の中の JSDoc の型は、型として働かない
        expect(await check(ts("/** @type {import('markdag').HookModule} */", 'export const hooks = {};'))).toEqual([]);
    });
});

describe.concurrent('tsc の出力の読み取り', () => {
    it('1 件 1 行を読み、続きの行 (字下げ) は捨てる', () => {
        expect(readMessages("ts/1.ts(12,3): error TS2322: Type 'a' is not assignable.\n  Type 'b' is.\n\nts/2.ts(1,1): error TS1005: ';' expected.\n", 1)).toEqual([
            { file: 'ts/1.ts', line: 12, column: 3, code: 2322, text: "Type 'a' is not assignable." },
            { file: 'ts/2.ts', line: 1, column: 1, code: 1005, text: "';' expected." },
        ]);
        expect(readMessages('', 0)).toEqual([]);
    });

    it('読めない行、設定の誤り、何も出さない失敗は、出力を付けた例外にする', () => {
        expect(() => readMessages('error TS5058: The specified path does not exist.\n', 1)).toThrow('TS5058');
        expect(() => readMessages("tsconfig.json(1,2): error TS5023: Unknown compiler option 'nope'.\n", 2)).toThrow('TS5023');
        expect(() => readMessages('panic: something\n', 0)).toThrow('panic: something');
        expect(() => readMessages('', 134)).toThrow('134');
    });

    it('起動した tsc の失敗も例外になる', async () => {
        await expect(runTsc(join(packageRoot, 'missing.json'))).rejects.toThrow('TS5058');
    });
});

describe.concurrent('検査用のフォルダ', () => {
    it('消しても、markdag として置いた場所の中身は残る', () => {
        const sandbox = createSandbox(packageRoot);
        expect(readFileSync(join(sandbox.dir, 'node_modules/markdag/types/index.d.ts'), 'utf8')).toBe(MAIN_TYPES);
        sandbox.remove();
        expect(existsSync(sandbox.dir)).toBe(false);
        expect(readFileSync(join(packageRoot, 'types/index.d.ts'), 'utf8')).toBe(MAIN_TYPES);
    });
});
