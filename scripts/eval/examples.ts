// 説明書のコード例を、公開の型で検査し、DOM の要らないものは実際に動かす。
// 検査では、コード例 1 つを検査用のファイル 1 つにし、文書と同じ行に置くので、tsc の行番号が文書の行番号になる。
// 1 行目には、コード例が「アプリが用意するもの」として使う名前の宣言 (前提) を置く。前提は対応表から受け取る
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { transformWithOxc } from 'vite';
import { SPEC_FILE, type Checked, type CodeBlock, type Heading, type Problem } from './markdown';
import { assignedNames, classicScriptError, usesType } from './syntax';
import { checkFiles, isUnused, leftNames, NONE_HELPER, type CheckFile, type Sandbox, type TscMessage } from './types';

// value は型の式、import は宣言の文そのもの。mutable は、コード例が代入し直すもの
export type Given = { value: string; mutable?: true } | { import: string };

// 実際に動かすコード例に要るもの
export interface ExampleRun {
    // 前提の値を作る JavaScript。型だけの前提は、動かすときには無い
    values?: string;
    // 作業フォルダに置くファイル → 写す元 (リポジトリのルートからの相対)
    files?: Record<string, string>;
    // コード例にあるはずの、期待値の注釈の数。注釈が消えたり読めない形になったりしたことに気づくため
    notes: number;
}

// ブラウザの頁で描いて確かめるコード例に要るもの。頁には、図を置く空の要素 #container がある
export interface ExampleDrawing {
    // 例の前に置く JavaScript。前提の値を作る
    before: string;
    // 例のあとに、同じ頁で順に行うこと
    steps: ExampleStep[];
}

export interface ExampleStep {
    // 例の関数を呼んで描く JavaScript
    run: string;
    // そのときの図の CSS セレクタ → 当てはまる要素の数
    shows: Record<string, number>;
}

export interface ExampleSpec<Name extends string = string> {
    doc: string;
    heading: string;
    // 同じ見出しの下のコード例の中での番号 (1 始まり)。省くと 1
    index?: number;
    given: Name[];
    // コード例の中で宣言し直している公開の型。名前 → 同じはずの型の式
    sameAs?: Record<string, string>;
    // フックのモジュールの例が export するはずのフックの名前
    hooks?: string[];
    run?: ExampleRun;
    draw?: ExampleDrawing;
}

export interface ExampleTable {
    givens: Record<string, Given>;
    examples: ExampleSpec[];
}

export interface DocExamples {
    doc: string;
    headings: Heading[];
    blocks: CodeBlock[];
}

const nameOf = (target: { doc: string; heading: string; index?: number }): string => `${target.doc} の「${target.heading}」の ${target.index ?? 1} 番目`;

// 対応表の項目をコード例に結び付ける。結び付かない項目は、対応表が古くなったということなのでずれにする
export function matchSpecs(docs: DocExamples[], specs: ExampleSpec[]): { matched: Map<CodeBlock, ExampleSpec>; problems: Problem[] } {
    const matched = new Map<CodeBlock, ExampleSpec>();
    const problems: Problem[] = [];
    const repeated = new Set<string>();
    for (const spec of specs) {
        const doc = docs.find((item) => item.doc === spec.doc);
        const second = doc?.headings.filter((heading) => heading.text === spec.heading)[1];
        const block = doc?.blocks.find((item) => item.heading === spec.heading && item.index === (spec.index ?? 1));
        if (second) {
            const at = `${spec.doc}:${second.line}`;
            if (!repeated.has(at)) problems.push({ at, message: `同じ見出しが 2 つあり、対応表の指すコード例が決まらない: ${spec.heading}` });
            repeated.add(at);
        } else if (!block) problems.push({ at: SPEC_FILE, message: `対応表のコード例が説明書に無い: ${nameOf(spec)}` });
        else if (matched.has(block)) problems.push({ at: SPEC_FILE, message: `対応表の 2 つの項目が同じコード例を指している: ${nameOf(spec)}` });
        else matched.set(block, spec);
    }
    return { matched, problems };
}

// 値の前提は、初めの値の側に型を付ける。変数の側に付けると、js では 2 つ目からの JSDoc が効かず any になり、ts では union の型が never に絞り込まれて、誤りが通る
function declarationOf(name: string, given: Given, lang: CodeBlock['lang']): string {
    if ('import' in given) return given.import;
    const value = lang === 'ts' ? `null as unknown as ${given.value}` : `/** @type {${given.value}} */ (/** @type {any} */ (null))`;
    return `${given.mutable ? 'let' : 'const'} ${name} = ${value};`;
}

interface Prepared {
    block: CodeBlock;
    files: CheckFile[];
    // 1 行目の、前提ごとの列の終わり。assigned は、コード例が代入し直すと決まっていて、実際に代入しているもの
    givens: Array<{ name: string; end: number; assigned: boolean }>;
    // 宣言し直した型を比べる、コード例の後ろに足した行。at は説明書の宣言の行
    sameAs: Array<{ line: number; at: string; name: string }>;
    // フックの確かめのファイルの行。message は tsc の文から、ずれの文を作る
    hooks: Array<{ line: number; message: (text: string) => string }>;
    // 型を見る前に分かったずれ
    problems: Problem[];
}

const DECLARED_TYPE = /^(?:export\s+)?(?:declare\s+)?(?:type\s+([\w$]+)\s*(?:[=<]|$)|interface\s+([\w$]+))/;

// コード例の一番外側で宣言した型
function declaredTypes(block: CodeBlock): Array<{ name: string; line: number }> {
    const lines = block.code.split('\n');
    const indent = Math.min(...lines.filter((line) => line.trim() !== '').map((line) => line.length - line.trimStart().length));
    return lines.flatMap((line, offset) => {
        const match = DECLARED_TYPE.exec(line.slice(indent));
        const name = match?.[1] ?? match?.[2];
        return name === undefined ? [] : [{ name, line: block.line + offset }];
    });
}

// 相互の代入ではなく型の同一で比べる (相互の代入では、省ける欄の抜けが見えない)
const SAME_HELPER = 'type MarkdagEvalSame<L, R> = (<T>() => T extends L ? 1 : 2) extends (<T>() => T extends R ? 1 : 2) ? true : false;';
const HOOK_TYPES = new Set(['HookModule', 'HookContext']);

function prepare(block: CodeBlock, unit: string, spec: ExampleSpec | undefined, givens: Record<string, Given>): Prepared {
    const at = `${block.doc}:${block.line}`;
    const problems: Problem[] = [];
    const prepared: Prepared = { block, files: [], givens: [], sameAs: [], hooks: [], problems };

    const unreadable = block.script === 'classic' ? classicScriptError(block.code) : null;
    if (unreadable) {
        // 構文の誤りは型の検査でも出るので、そちらには回さない
        problems.push({ at: `${block.doc}:${block.line + unreadable.line - 1}`, message: `普通の script として読めない (type="module" ではない): ${unreadable.message}` });
        return prepared;
    }

    const assigned = assignedNames(block.code, block.lang);
    let first = '';
    for (const name of spec?.given ?? []) {
        const given = givens[name];
        if (!given) throw new Error(`対応表に前提の宣言が無い: ${name}`);
        first += `${declarationOf(name, given, block.lang)} `;
        prepared.givens.push({ name, end: first.length, assigned: 'mutable' in given && assigned.has(name) });
    }
    const lines = [first, ...Array.from({ length: block.line - 2 }, () => ''), ...block.code.split('\n'), 'export {};'];

    const sameAs = new Map(Object.entries(spec?.sameAs ?? {}));
    if (sameAs.size > 0) lines.push(SAME_HELPER);
    const declared = block.lang === 'ts' ? declaredTypes(block) : [];
    for (const { name, line } of declared) {
        const type = sameAs.get(name);
        if (type === undefined) {
            problems.push({ at: `${block.doc}:${line}`, message: `コード例で宣言した型が対応表に無い: ${name}` });
            continue;
        }
        lines.push(`const markdagEvalSame${lines.length}: MarkdagEvalSame<${name}, ${type}> = true;`);
        prepared.sameAs.push({ line: lines.length, at: `${block.doc}:${line}`, name });
    }
    for (const name of sameAs.keys()) {
        if (!declared.some((item) => item.name === name)) problems.push({ at, message: `対応表の宣言し直した型がコード例に無い: ${name}` });
    }
    prepared.files.push({ unit, name: `${unit}.${block.lang}`, text: lines.join('\n') });

    if (spec?.hooks) {
        // フックの型は全部の項目が省けるので、export の名前の書き違いや消し忘れは、代入だけでは見つからない
        const listed = spec.hooks.map((name) => JSON.stringify(name)).join(' | ');
        const names = (what: string) => (text: string): string => `${what}: ${leftNames(text).join('、') || text}`;
        const hookLines = [NONE_HELPER, "import type { HookModule } from 'markdag';", `import * as example from './${unit}.js';`];
        const add = (code: string, message: (text: string) => string): void => {
            hookLines.push(code);
            prepared.hooks.push({ line: hookLines.length, message });
        };
        add(`none<\`+\${Exclude<${listed}, keyof typeof example>}\`>();`, names('フックの例が export していない'));
        add(`none<\`+\${Exclude<keyof typeof example, ${listed}>}\`>();`, names('フックの例の export が対応表に無い'));
        add(`none<\`+\${Exclude<${listed}, keyof HookModule>}\`>();`, names('対応表のフックの名前が HookModule に無い'));
        // 名前が合わないときは代入もできない。explain が名前の誤りだけを出せるよう、最後に置く
        add('export const hooks: HookModule = example;', (text) => `フックの例が HookModule に代入できない: ${text}`);
        prepared.files.push({ unit, name: hookFile(unit), text: hookLines.join('\n') });
    } else if (usesType(block.code, block.lang, HOOK_TYPES)) problems.push({ at, message: 'フックの型を使っているコード例に、対応表の hooks が無い' });
    return prepared;
}

const hookFile = (unit: string): string => `${unit}.hooks.ts`;

// 型の式を比べた結果の誤り。ほかの誤りなら、比べる前に式が解けていない
const NOT_ASSIGNABLE = 2322;

// tsc の出力を、説明書の言葉のずれに直す
function explain(prepared: Prepared, messages: TscMessage[]): Problem[] {
    const { block } = prepared;
    const at = (line: number): string => `${block.doc}:${line}`;
    const lastLine = block.line + block.code.split('\n').length - 1;
    const own = messages.filter((message) => message.file !== hookFile(prepared.files[0]?.unit ?? ''));
    const problems: Problem[] = [];

    for (const [index, given] of prepared.givens.entries()) {
        const start = prepared.givens[index - 1]?.end ?? 0;
        const found = own.filter((message) => message.line === 1 && message.column > start && message.column <= given.end);
        const wrong = found.find((message) => !isUnused(message));
        // 型の式が解けないと any になり、使う所の誤りが消える。使っていないこととは分けて出す
        if (wrong) problems.push({ at: at(block.line), message: `対応表の前提の型の式が解けない: ${given.name}: ${wrong.text}` });
        // 代入するだけで読まない変数も、tsc は使っていないと言う
        else if (found.length > 0 && !given.assigned) problems.push({ at: at(block.line), message: `対応表が与えた前提を使っていない: ${given.name}` });
    }

    const checkLines = new Set(prepared.sameAs.map((check) => check.line));
    for (const message of own) {
        // 説明の例は、結果を使わない変数を置いてよい
        if (message.line === 1 || checkLines.has(message.line) || isUnused(message)) continue;
        // 閉じ忘れは、後ろに足した行で見つかる
        problems.push({ at: at(Math.min(message.line, lastLine)), message: `コード例の型が合わない: ${message.text} (TS${message.code})` });
    }

    for (const check of prepared.sameAs) {
        const found = own.filter((message) => message.line === check.line && !isUnused(message));
        const unresolved = found.find((message) => message.code !== NOT_ASSIGNABLE);
        if (unresolved) problems.push({ at: check.at, message: `対応表の型の式が解けない: ${check.name}: ${unresolved.text}` });
        else if (found.length > 0) problems.push({ at: check.at, message: `コード例で宣言した型が公開の型と同じではない: ${check.name}` });
    }

    const hookProblems = prepared.hooks.flatMap((check, index) => {
        const found = messages.find((message) => !own.includes(message) && message.line === check.line);
        return found ? [{ last: index === prepared.hooks.length - 1, at: at(block.line), message: check.message(found.text) }] : [];
    });
    for (const { last, ...problem } of hookProblems) if (!last || hookProblems.length === 1) problems.push(problem);
    return problems;
}

// 素の JavaScript に null の検査は求めない。暗黙の any は、JSDoc が消えて中の書き違いが見えなくなった例を落とすために通さない
const JS_OPTIONS = { allowJs: true, checkJs: true, strict: false, noImplicitAny: true };
// 同じ指定で検査するコード例の組。html の script はブラウザで動くので、Node の型を見せない
const GROUPS: Array<{ folder: string; has: (block: CodeBlock) => boolean; options: Record<string, unknown> }> = [
    { folder: 'ts', has: ({ lang }) => lang === 'ts', options: {} },
    { folder: 'js', has: ({ lang, script }) => lang === 'js' && script === null, options: JS_OPTIONS },
    { folder: 'html', has: ({ script }) => script !== null, options: { ...JS_OPTIONS, types: [] } },
];

export async function checkExamples(sandbox: Sandbox, docs: DocExamples[], table: ExampleTable): Promise<Checked> {
    const { matched, problems } = matchSpecs(docs, table.examples);
    const prepared = docs.flatMap((doc) => doc.blocks).map((block, index) => prepare(block, `example-${index + 1}`, matched.get(block), table.givens));
    const results = await Promise.all(
        GROUPS.map(({ folder, has, options }) => {
            const files = prepared.filter((item) => has(item.block)).flatMap((item) => item.files);
            return checkFiles(sandbox, folder, files, options);
        }),
    );
    const messages = results.flat();
    for (const item of prepared) {
        const names = new Set(item.files.map((file) => file.name));
        problems.push(...item.problems, ...explain(item, messages.filter((message) => names.has(message.file))));
    }
    const known = new Set(prepared.flatMap((item) => item.files).map((file) => file.name));
    const stray = messages.find((message) => !known.has(message.file));
    if (stray) throw new Error(`検査用ではないファイルの誤り: ${stray.file}:${stray.line}: ${stray.text}`);
    return { problems, checked: prepared.length };
}

const RUN_TIMEOUT = 10_000;
// 通信も止められる Node だけが知っている指定
const NETWORK_FLAG = '--allow-net';
export const canBlockNetwork = process.allowedNodeEnvironmentFlags.has(NETWORK_FLAG);

// `名前 = 式; // '期待する値'` の行。if の本体の 1 文にも書けるよう、文を足さずに式を包む
const NOTE = /^(.*?[\w$\])] = )(.+);(\s*\/\/\s*)('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*$/;
const NOTE_FUNCTION = 'markdagEvalNote';
// 結果を書くファイル記述子。コード例は標準出力と標準エラーに何を書いてもよいので、結果は別の口で受け取る。
// 開いて渡したものなので、書き込みを断る指定のままで書ける
const REPORT_FD = 3;

interface RunReport {
    failure: string | null;
    notes: Array<{ line: number; same: boolean; expected: string; actual: string }>;
}

// コード例を読み込んで動かし、注釈の結果と例外を終わるときに返す入口。読み込みの失敗 (無い名前の import) も同じ形で返せる
const RUNNER = `
import { writeSync } from 'node:fs';
const show = (value) => (typeof value === 'string' ? JSON.stringify(value) : String(value));
const explain = (error) => (error instanceof Error ? error.name + ': ' + error.message + (error.cause ? ' (' + explain(error.cause) + ')' : '') : String(error));
const report = { failure: '最後まで進まずに終わった', notes: [] };
globalThis.${NOTE_FUNCTION} = (line, value, expected) => {
    report.notes.push({ line, same: value === expected, expected: show(expected), actual: show(value) });
    return value;
};
process.on('exit', () => writeSync(${REPORT_FD}, JSON.stringify(report)));
process.on('uncaughtException', (error) => {
    report.failure = explain(error);
    process.exit(1);
});
try {
    await import('./example.mjs');
    report.failure = null;
} catch (error) {
    report.failure = explain(error);
}
`;

const MAX_STDERR = 64 * 1024;

// 通信、書き込み、別のプロセスの起動を断る Node で動かす。結果を受け取れても、終了コードが 0 でなければ失敗にする
function runNode(dir: string, timeout: number): Promise<RunReport> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--permission', '--allow-fs-read=*', 'runner.mjs'], {
            cwd: dir,
            env: { ...process.env, NODE_OPTIONS: '' },
            timeout,
            killSignal: 'SIGKILL',
            stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
        });
        const written: Buffer[] = [];
        let stderr = '';
        child.stdio[REPORT_FD]?.on('data', (chunk: Buffer) => written.push(chunk));
        child.stderr?.on('data', (chunk: Buffer) => {
            if (stderr.length < MAX_STDERR) stderr += chunk.toString();
        });
        child.on('error', reject);
        child.on('close', (code, signal) => {
            const ended = signal ? `${signal} で終わった` : code !== 0 ? `終了コード ${code} で終わった` : null;
            const text = Buffer.concat(written).toString();
            if (child.killed) reject(new Error(`${timeout / 1000} 秒で終わらなかった`));
            else if (text === '') reject(new Error(stderr.trim() || (ended ?? '結果を返さずに終わった')));
            else {
                try {
                    const report = JSON.parse(text) as RunReport;
                    resolve({ ...report, failure: report.failure ?? ended });
                } catch {
                    reject(new Error(`結果を読めない: ${text.slice(0, 200)}`));
                }
            }
        });
    });
}

async function runExample(dir: string, root: string, block: CodeBlock, run: ExampleRun, timeout: number): Promise<Problem[]> {
    const at = (line: number): string => `${block.doc}:${line}`;
    const problems: Problem[] = [];
    const noted: number[] = [];
    const code = block.code.split('\n').map((text, offset) => {
        const [, before, value, comment, expected] = NOTE.exec(text) ?? [];
        if (before === undefined) return text;
        noted.push(block.line + offset);
        return `${before}${NOTE_FUNCTION}(${block.line + offset}, ${value}, ${expected});${comment}${expected}`;
    });
    if (noted.length !== run.notes) problems.push({ at: at(block.line), message: `期待値の注釈の数が違う: 対応表は ${run.notes}、コード例は ${noted.length}` });
    try {
        mkdirSync(dir, { recursive: true });
        for (const [file, from] of Object.entries(run.files ?? {})) copyFileSync(join(root, from), join(dir, file));
        const { code: script } = await transformWithOxc([run.values ?? '', ...code].join('\n'), `example.${block.lang}`);
        writeFileSync(join(dir, 'example.mjs'), script);
        writeFileSync(join(dir, 'runner.mjs'), RUNNER);
        const report = await runNode(dir, timeout);
        for (const { line, same, expected, actual } of report.notes) if (!same) problems.push({ at: at(line), message: `注釈と実際の値が違う: 注釈は ${expected}、実際は ${actual}` });
        if (report.failure !== null) throw new Error(report.failure);
        for (const line of noted) if (!report.notes.some((note) => note.line === line)) problems.push({ at: at(line), message: '注釈の行を通らなかった' });
    } catch (error) {
        problems.push({ at: at(block.line), message: `コード例を動かすと失敗した: ${error instanceof Error ? error.message : String(error)}` });
    }
    return problems;
}

// 対応表で動かすと決めたコード例を動かす。通信を止められない Node では、外へ出るおそれがあるので 1 つも動かさない。
// 項目とコード例の食い違いは型の検査が知らせるので、ここでは出さない
export async function runExamples(
    sandbox: Sandbox,
    root: string,
    docs: DocExamples[],
    examples: ExampleSpec[],
    { blocksNetwork = canBlockNetwork, timeout = RUN_TIMEOUT }: { blocksNetwork?: boolean; timeout?: number } = {},
): Promise<Checked> {
    const runs = blocksNetwork ? [...matchSpecs(docs, examples).matched].flatMap(([block, { run }]) => (run ? [{ block, run }] : [])) : [];
    const found = await Promise.all(runs.map(({ block, run }, index) => runExample(join(sandbox.dir, `run-${index + 1}`), root, block, run, timeout)));
    return { problems: found.flat(), checked: runs.length };
}
