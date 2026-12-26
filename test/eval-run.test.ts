// 説明書の確かめ (npm run eval) の、コード例の実行と、全部の確かめを束ねる所。見本の文書と、その場で作る小さな markdag パッケージで確かめる。
// 本物の説明書とビルド済みの配布物は読まない
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluate, summaryOf, type EvalOptions, type EvalSpec } from '../scripts/eval/evaluate';
import { canBlockNetwork, runExamples, type ExampleRun } from '../scripts/eval/examples';
import { readBlocks, readHeadings } from '../scripts/eval/markdown';
import { createSandbox } from '../scripts/eval/types';

// tsc と Node を別のプロセスで起動するので、混んでいる Mac では既定の 5 秒では足りない
vi.setConfig({ testTimeout: 30_000 });

const DOC = 'docs/usage.md';
const CACHE_DIR = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));

const roots: string[] = [];
function rootOf(files: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), 'markdag-eval-root-'));
    roots.push(root);
    const all: Record<string, string> = {
        'package.json': JSON.stringify({ name: 'markdag', type: 'module', exports: { '.': { types: './dist/index.d.ts', development: './dist/dev.js', import: './dist/index.js' } } }),
        'dist/index.js': "export const greet = (name) => 'hello ' + name;\n",
        'dist/index.d.ts': 'export declare const greet: (name: string) => string;\nexport interface Options { size: number }\n',
        'dist/dev.js': "throw new Error('development の入口が読まれた');\n",
        ...files,
    };
    for (const [path, text] of Object.entries(all)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
    return root;
}
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

let shared = '';
beforeAll(() => {
    shared = rootOf({ 'docs/plan.md': '# Plan\n' });
});

const fence = (...code: string[]): string[] => ['# Top', '', '```ts', ...code, '```'];
const jsFence = (...code: string[]): string[] => ['# Top', '', '```js', ...code, '```'];

async function run(lines: string[], spec: ExampleRun, options: { blocksNetwork?: boolean; timeout?: number } = {}): Promise<{ problems: string[]; checked: number }> {
    const text = lines.join('\n');
    const sandbox = createSandbox(shared);
    try {
        const docs = [{ doc: DOC, headings: readHeadings(DOC, text), blocks: readBlocks(DOC, text) }];
        const { problems, checked } = await runExamples(sandbox, shared, docs, [{ doc: DOC, heading: 'Top', given: [], run: spec }], options);
        return { problems: problems.map(({ at, message }) => `${at.replace(`${DOC}:`, '')}: ${message}`), checked };
    } finally {
        sandbox.remove();
    }
}

describe.skipIf(!canBlockNetwork)('コード例の実行', () => {
    describe.concurrent('正しい例', () => {
        it('型を外して動かし、置いたファイルと前提の値を使い、注釈と同じ値になる', async () => {
            const lines = fence(
                "import { readFile } from 'node:fs/promises';",
                "import { greet } from 'markdag';",
                'let text: string = given;',
                "if (text === 'x') text = greet(text) + '\\n'; // 'hello x\\n'",
                "else text = '';",
                "const plan = await readFile('plan.md', 'utf8'); // '# Plan\\n'",
                "console.log(plan); // 'この注釈は代入ではないので数えない'",
            );
            expect(await run(lines, { values: "const given = 'x';", files: { 'plan.md': 'docs/plan.md' }, notes: 2 })).toEqual({ problems: [], checked: 1 });
        });

        it('js の例も動かせる (型の宣言を足さない)', async () => {
            expect(await run(jsFence("import { greet } from 'markdag';", "const text = greet(given); // 'hello x'"), { values: "const given = 'x';", notes: 1 })).toEqual({ problems: [], checked: 1 });
        });

        it('例の出す文字は、動いている間でも終わるときでも、結果の読み取りに混ざらない', async () => {
            const lines = fence("console.log('{');", "process.on('exit', () => console.log('done'));", "process.on('exit', () => console.error('done'));", "const text = 'a'; // 'a'");
            expect(await run(lines, { notes: 1 })).toEqual({ problems: [], checked: 1 });
        });
    });

    describe.concurrent('ずれ', () => {
        const problemsOf = async (...given: Parameters<typeof run>): Promise<string[]> => (await run(...given)).problems;

        it('注釈と値が違う。注釈の行で出す', async () => {
            expect(await problemsOf(fence("import { greet } from 'markdag';", "const text = greet('a'); // 'hello b'", "const same = greet('a'); // \"hello a\""), { notes: 2 })).toEqual([
                '5: 注釈と実際の値が違う: 注釈は "hello b"、実際は "hello a"',
            ]);
            expect(await problemsOf(fence("const count: unknown = 1; // '1'"), { notes: 1 })).toEqual(['4: 注釈と実際の値が違う: 注釈は "1"、実際は 1']);
        });

        it('注釈の行を通らない', async () => {
            expect(await problemsOf(fence("let text = 'a';", 'if (text.length > 1) {', "    text = 'b'; // 'b'", '}'), { notes: 1 })).toEqual(['6: 注釈の行を通らなかった']);
        });

        it('注釈の数が対応表と違う (消した、足した)', async () => {
            expect(await problemsOf(fence("const text = 'a';", 'void text;'), { notes: 1 })).toEqual(['4: 期待値の注釈の数が違う: 対応表は 1、コード例は 0']);
            expect(await problemsOf(fence("const text = 'a'; // 'a'"), { notes: 0 })).toEqual(['4: 期待値の注釈の数が違う: 対応表は 0、コード例は 1']);
        });

        it('例外、待たなかった Promise の例外、無い名前の import、構文の誤り。コード例の 1 行目で出す', async () => {
            const failed = '4: コード例を動かすと失敗した: ';
            expect(await problemsOf(fence('void 0;', "throw new TypeError('だめ');"), { notes: 0 })).toEqual([`${failed}TypeError: だめ`]);
            expect(await problemsOf(fence("void Promise.reject(new Error('あとで'));"), { notes: 0 })).toEqual([`${failed}Error: あとで`]);
            expect(await problemsOf(fence("import { gret } from 'markdag';", 'gret();'), { notes: 0 })).toEqual([expect.stringMatching(/^4: コード例を動かすと失敗した: SyntaxError: .*gret/)]);
            expect(await problemsOf(fence('const = 1;'), { notes: 0 })).toEqual([expect.stringMatching(/^4: コード例を動かすと失敗した: /)]);
        });

        it('最後まで進んでも、終了コードが 0 でない。注釈のずれも一緒に出す', async () => {
            expect(await problemsOf(fence('void 0;', 'process.exitCode = 1;'), { notes: 0 })).toEqual(['4: コード例を動かすと失敗した: 終了コード 1 で終わった']);
            expect(await problemsOf(jsFence("process.on('exit', () => { process.exitCode = 3; });"), { notes: 0 })).toEqual(['4: コード例を動かすと失敗した: 終了コード 3 で終わった']);
            expect(await problemsOf(fence("const text = 'a'; // 'b'", 'process.exitCode = 1;'), { notes: 1 })).toEqual([
                '4: 注釈と実際の値が違う: 注釈は "b"、実際は "a"',
                '4: コード例を動かすと失敗した: 終了コード 1 で終わった',
            ]);
        });

        it('結果を返さずに終わる、結果を読めない', async () => {
            expect(await problemsOf(fence("process.kill(process.pid, 'SIGKILL');", 'await new Promise(() => setTimeout(() => {}, 5_000));'), { notes: 0 })).toEqual(['4: コード例を動かすと失敗した: SIGKILL で終わった']);
            expect(await problemsOf(fence("process.removeAllListeners('exit');"), { notes: 0 })).toEqual(['4: コード例を動かすと失敗した: 結果を返さずに終わった']);
            expect(await problemsOf(fence("import { writeSync } from 'node:fs';", "writeSync(3, 'x');"), { notes: 0 })).toEqual([expect.stringMatching(/^4: コード例を動かすと失敗した: 結果を読めない: x/)]);
        });

        it('終わらない', async () => {
            expect(await problemsOf(fence('while (true) {}'), { notes: 0 }, { timeout: 700 })).toEqual(['4: コード例を動かすと失敗した: 0.7 秒で終わらなかった']);
            expect(await problemsOf(fence('await new Promise(() => {});'), { notes: 0 })).toEqual(['4: コード例を動かすと失敗した: 最後まで進まずに終わった']);
        });

        it('置くファイルの元が無い', async () => {
            expect(await problemsOf(fence('void 0;'), { files: { 'plan.md': 'docs/gone.md' }, notes: 0 })).toEqual([expect.stringMatching(/^4: コード例を動かすと失敗した: .*docs\/gone\.md/)]);
        });

        it('ファイルの書き込みと、別のプロセスの起動は断られる', async () => {
            expect(await problemsOf(fence("import { writeFileSync } from 'node:fs';", "writeFileSync('a.txt', 'a');"), { notes: 0 })).toEqual([expect.stringMatching(/restricted.*allow-fs-write/)]);
            expect(await problemsOf(fence("import { spawnSync } from 'node:child_process';", "spawnSync('ls');"), { notes: 0 })).toEqual([expect.stringMatching(/restricted.*allow-child-process/)]);
        });
    });

    it('通信は 1 度も外へ出ず、例外で終わればずれになる', async () => {
        let connections = 0;
        const server = createServer((socket) => {
            connections += 1;
            socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        try {
            const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
            const samples = [
                [`await fetch('http://${host}/');`],
                ['await new Promise<void>((resolve, reject) => {', `    const socket = new WebSocket('ws://${host}/');`, '    socket.onopen = () => resolve();', "    socket.onerror = () => reject(new Error('つながらない'));", '});'],
                ["import { connect } from 'node:net';", `await new Promise((resolve, reject) => connect(${host.split(':')[1]}, '127.0.0.1').on('connect', resolve).on('error', reject));`],
            ];
            const results = await Promise.all(samples.map((code) => run(fence(...code), { notes: 0 })));
            for (const { problems } of results) expect(problems).toEqual([expect.stringMatching(/^4: コード例を動かすと失敗した: /)]);
            expect(connections).toBe(0);
            // 届けば数えられるサーバーであることの確かめ
            await fetch(`http://${host}/`);
            expect(connections).toBe(1);
        } finally {
            server.close();
        }
    });
});

it('通信を止められない Node では、動かさずに 0 件として返す', async () => {
    expect(await run(fence("throw new Error('動いた');"), { notes: 3 }, { blocksNetwork: false })).toEqual({ problems: [], checked: 0 });
});

const USAGE_LINES = [
    '# Use',
    '',
    '```ts',
    "import { greet } from 'markdag';",
    "const text = greet('a'); // 'hello a'",
    '```',
    '',
    '| Option | Meaning |',
    '| --- | --- |',
    '| `size` | a |',
    '',
    'It is about 1.0 KB.',
    'It exports to 2.0 KB.',
];
const SPEC: EvalSpec = {
    docs: [DOC, 'README.md'],
    tablesIn: DOC,
    givens: {},
    examples: [{ doc: DOC, heading: 'Use', given: [], run: { notes: 1 } }],
    tables: [{ heading: 'Use', header: ['Option', 'Meaning'], label: 'Options', names: "keyof import('markdag').Options" }],
    skippedTables: [],
    sizes: [
        { doc: DOC, text: 'It is about {}', of: [{ file: 'a.bin', as: 'raw' }] },
        { doc: DOC, text: 'It exports to {}', of: [{ file: 'export:docs/usage.md', as: 'raw' }] },
    ],
};

const lines = ({ problems }: { problems: Array<{ at: string; message: string }> }): string[] => problems.map(({ at, message }) => `${at}: ${message}`);

describe('全部の確かめ', () => {
    const project = (usage: string[] = USAGE_LINES, readme = '# Read\n\n```js\nconsole.log(1);\n```\n'): { root: string; options: EvalOptions } => {
        const root = rootOf({ [DOC]: usage.join('\n'), 'README.md': readme, 'dist/a.bin': 'a'.repeat(1_000), 'dist/markdag.wasm': 'wasm' });
        return { root, options: { brotliCache: join(root, 'cache.json'), exportPage: () => Promise.resolve(Buffer.alloc(2_000)) } };
    };
    // この root のために作られた一時フォルダ
    const sandboxesOf = (root: string): string[] =>
        readdirSync(CACHE_DIR).filter((name) => {
            try {
                return readlinkSync(join(CACHE_DIR, name, 'node_modules/markdag')) === root;
            } catch {
                return false;
            }
        });

    it('合っていれば 0 件。確かめた数を返し、一時フォルダを残さず、パッケージの中身を消さない', async () => {
        const { root, options } = project();
        let during: string[] = [];
        const result = await evaluate(root, SPEC, {
            ...options,
            exportPage: () => {
                during = sandboxesOf(root);
                return Promise.resolve(Buffer.alloc(2_000));
            },
        });
        const notices = canBlockNetwork ? [] : ['この Node では通信を止められないので、コード例の実行を飛ばした'];
        expect(result).toEqual({ problems: [], notices, checked: { examples: 2, runs: canBlockNetwork ? 1 : 0, tables: 1, sizes: 2 } });
        expect(during).toHaveLength(1);
        expect(sandboxesOf(root)).toEqual([]);
        expect(readFileSync(join(root, 'dist/markdag.wasm'), 'utf8')).toBe('wasm');
    });

    it('ずれを全部、文書と行の順に出す', async () => {
        const usage = USAGE_LINES.map((line) => line.replace("greet('a'); //", "greet('b', 1); //").replace('`size`', '`sise`').replace('1.0 KB', '9.0 KB'));
        const { root, options } = project(usage, '# Read\n\n```ts\nnope();\n```\n');
        expect(lines(await evaluate(root, SPEC, options))).toEqual([
            expect.stringMatching(/^docs\/usage\.md:5: コード例の型が合わない: /),
            ...(canBlockNetwork ? ['docs/usage.md:5: 注釈と実際の値が違う: 注釈は "hello a"、実際は "hello b"'] : []),
            'docs/usage.md:8: 表に無い名前: Options: `size`',
            'docs/usage.md:10: 型に無い名前: Options: `sise`',
            'docs/usage.md:12: 大きさが合わない: 9.0 KB と書いてあるが、dist/a.bin は 1 KB',
            expect.stringMatching(/^README\.md:4: コード例の型が合わない: .*'nope'/),
        ]);
    });

    it('1 つの単位が例外になっても、ほかの単位のずれを出し、一時フォルダを残さない', async () => {
        const broken: EvalSpec = { ...SPEC, tables: SPEC.tables.map((table) => ({ ...table, fields: { column: 'Gone', of: () => 'never' } })) };
        const usage = USAGE_LINES.map((line) => line.replace('1.0 KB', '9.0 KB'));
        const { root, options } = project(usage, '# Read\n\n```ts\nvoid 0;\n');
        const found = lines(await evaluate(root, broken, { ...options, exportPage: () => Promise.reject(new Error('書き出せない')) }));
        expect(found).toEqual([
            'docs/usage.md:12: 大きさが合わない: 9.0 KB と書いてあるが、dist/a.bin は 1 KB',
            'docs/usage.md:13: 大きさを測れない: docs/usage.md を書き出した HTML: 書き出せない',
            'README.md:3: コードの囲みが閉じていない',
            expect.stringMatching(/^表の名前: .*Gone/),
        ]);
        expect(sandboxesOf(root)).toEqual([]);
    });

    it.skipIf(!canBlockNetwork).each([
        ['終わるときに文字を出し、終了コードが 1', ["process.on('exit', () => console.log('done'));", 'process.exitCode = 1;'], '終了コード 1 で終わった'],
        ['結果を読めない', ["process.getBuiltinModule('node:fs').writeSync(3, 'x');"], '結果を読めない: x'],
    ])('動かした例が失敗しても、その例のずれだけを出し、一時フォルダを残さない: %s', async (_, code, message) => {
        const { root, options } = project(USAGE_LINES.flatMap((line) => (line.startsWith('const text') ? [line, ...code] : [line])));
        expect(lines(await evaluate(root, SPEC, options))).toEqual([expect.stringContaining(`docs/usage.md:4: コード例を動かすと失敗した: ${message}`)]);
        expect(sandboxesOf(root)).toEqual([]);
    });

    it('文書が無いときは、その文書のずれ 1 件だけを出し、文書を指す対応表の項目では数を増やさない', async () => {
        const { root, options } = project();
        rmSync(join(root, DOC));
        expect(lines(await evaluate(root, SPEC, options))).toEqual([expect.stringMatching(/^docs\/usage\.md: .*ENOENT/)]);
    });

    it('通信を止められない Node では、実行を飛ばしたことを知らせる。ずれにはしない', async () => {
        const { root, options } = project();
        const { problems, notices, checked } = await evaluate(root, SPEC, { ...options, blocksNetwork: false });
        expect(problems).toEqual([]);
        expect(notices).toEqual(['この Node では通信を止められないので、コード例の実行を飛ばした']);
        expect(checked.runs).toBe(0);
    });

    it.each([
        ['JavaScript だけが書き直された (中身と大きさは同じ)', (root: string) => writeFileSync(join(root, 'dist/index.js'), readFileSync(join(root, 'dist/index.js')))],
        ['ファイルが増えた', (root: string) => writeFileSync(join(root, 'dist/new.js'), '')],
        ['ファイルが消えた', (root: string) => rmSync(join(root, 'dist/dev.js'))],
        ['dist ごと消えた', (root: string) => rmSync(join(root, 'dist'), { recursive: true })],
    ])('途中で dist が変わったら、その 1 件だけを出す: %s', async (_, change) => {
        const usage = USAGE_LINES.map((line) => line.replace('1.0 KB', '9.0 KB'));
        const { root, options } = project(usage);
        const page = async (): Promise<Buffer> => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            change(root);
            return Buffer.alloc(2_000);
        };
        expect(lines(await evaluate(root, SPEC, { ...options, exportPage: page }))).toEqual(['dist: 確かめている間に dist が作り直された。もう一度実行する']);
        expect(existsSync(join(root, DOC))).toBe(true);
    });
});

describe('まとめの 1 行', () => {
    it('ずれの数、確かめた数、時間を並べる', () => {
        expect(summaryOf(4, { examples: 26, runs: 3, tables: 18, sizes: 10 }, { total: 1_849, build: 912 })).toBe('eval: ずれ 4 件 (コード例 26、うち実行 3、表 18、大きさ 10 を確かめた。1.8 秒、うちビルド 0.9 秒)');
    });
});
