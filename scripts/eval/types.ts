// 検査用のファイルを一時フォルダに置いて tsc で検査し、出力を読む。何を検査するかは知らない。
// TypeScript には安定した API が無いので、別のプロセスで起動して文字の出力を読む。読めない出力は、誤りが無いことと取り違えないよう例外にする
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Git の管理外で、上の階層の node_modules から依存とその型がそのまま引ける場所
const CACHE_DIR = fileURLToPath(new URL('../../node_modules/.cache/', import.meta.url));
const TSC = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url));
const PROJECT = 'tsconfig.json';
const ASSETS = 'assets.d.ts';
const MAX_OUTPUT = 64 * 1024 * 1024;

export interface TscMessage {
    file: string;
    line: number;
    column: number;
    code: number;
    text: string;
}

// unit は 1 つの単位 (コード例 1 つ、表 1 つ) の印。単位の中のファイルは互いに読み込んでよい
export interface CheckFile {
    unit: string;
    name: string;
    text: string;
}

export interface Sandbox {
    dir: string;
    remove(): void;
}

// 行き先のファイル全部 (条件ごとに分かれていれば、その全部)
const targetsOf = (entry: unknown): string[] => (typeof entry === 'string' ? [entry] : typeof entry === 'object' && entry !== null ? Object.values(entry).flatMap(targetsOf) : []);
// tsc が自分で読むもの: 型の宣言、JavaScript (宣言が無ければ誤りになるべきもの)、JSON (中身から型が付く)
const READ_BY_TSC = /\.(?:[cm]?[jt]s|json)$/;

// 公開しているファイルのうち、tsc が読まないもの (スタイルシートなど) の宣言。公開した名前だけを挙げ、書き違いは今までどおり落とす。
// 行き先のファイルが 1 つでも欠けていれば、読めない条件があるので宣言しない。
// 中身は空にする (読み込むだけの import のためのもの。中から何を取り出せるかは、束ねる道具ごとに違う)
function assetDeclarations(packageRoot: string): string {
    const { name, exports = {} } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { name: string; exports?: Record<string, unknown> };
    const assets = Object.entries(exports).filter(([, entry]) => {
        const targets = targetsOf(entry);
        return targets.length > 0 && targets.every((target) => !READ_BY_TSC.test(target) && existsSync(join(packageRoot, target)));
    });
    return assets.map(([path]) => `declare module '${name}${path.slice(1)}' {}\n`).join('');
}

// packageRoot のパッケージが `markdag` という名前で import できるフォルダを作る。
// package.json を置くのは、上の階層のパッケージの自己参照が `markdag` を先に引き受けないようにするため
export function createSandbox(packageRoot: string): Sandbox {
    const assets = assetDeclarations(packageRoot);
    mkdirSync(CACHE_DIR, { recursive: true });
    const dir = mkdtempSync(join(CACHE_DIR, 'markdag-eval-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    writeFileSync(join(dir, ASSETS), assets);
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(packageRoot, join(dir, 'node_modules/markdag'), 'dir');
    return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

const MESSAGE = /^(.+?)\((\d+),(\d+)\): error TS(\d+): (.*)$/;

export function readMessages(output: string, status: number | string): TscMessage[] {
    const messages: TscMessage[] = [];
    for (const line of output.split(/\r?\n/)) {
        // 字下げした行は、前の行の説明の続き
        if (line.trim() === '' || /^\s/.test(line)) continue;
        const [, file = '', row, column, code, text = ''] = MESSAGE.exec(line) ?? [];
        if (row === undefined || basename(file) === PROJECT) throw new Error(`tsc の出力を読めない (終了コード ${status}):\n${output.trimEnd()}`);
        messages.push({ file, line: Number(row), column: Number(column), code: Number(code), text });
    }
    if (status !== 0 && messages.length === 0) throw new Error(`tsc が誤りを出さずに失敗した (終了コード ${status})`);
    return messages;
}

// file は、設定ファイルのあるフォルダからの相対。
// 検査するのは小さなファイルで、スレッドを分けても速くならない。いくつも並べて起動するので、1 つにしてほかの処理の邪魔を減らす
export function runTsc(project: string): Promise<TscMessage[]> {
    return new Promise((resolve, reject) => {
        execFile(process.execPath, [TSC, '-p', project, '--pretty', 'false', '--singleThreaded'], { cwd: dirname(project), maxBuffer: MAX_OUTPUT }, (error, stdout, stderr) => {
            try {
                resolve(readMessages(stdout + stderr, error ? (error.code ?? error.signal ?? error.message) : 0));
            } catch (unreadable) {
                reject(unreadable);
            }
        });
    });
}

const COMPILER_OPTIONS = {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'bundler',
    // 確かめるパッケージは symlink で置いてある。たどった先のパスで見ると、node_modules の中のパッケージとして扱われず、
    // package.json の type: module が読まれないので、配布物に無い default の import が通ってしまう
    preserveSymlinks: true,
    lib: ['ES2022', 'DOM', 'DOM.Iterable'],
    types: ['node'],
    strict: true,
    noUnusedLocals: true,
    noErrorTruncation: true,
    skipLibCheck: true,
    noEmit: true,
};

const isSyntaxError = (message: TscMessage): boolean => message.code >= 1000 && message.code < 2000;

export async function checkFiles(sandbox: Sandbox, folder: string, files: CheckFile[], options: Record<string, unknown> = {}): Promise<TscMessage[]> {
    const dir = join(sandbox.dir, folder);
    mkdirSync(dir);
    for (const file of files) writeFileSync(join(dir, file.name), file.text);
    const messages: TscMessage[] = [];
    let rest = files;
    while (rest.length > 0) {
        writeFileSync(join(dir, PROJECT), JSON.stringify({ compilerOptions: { ...COMPILER_OPTIONS, ...options }, files: [join(sandbox.dir, ASSETS), ...rest.map((file) => file.name)] }));
        const found = await runTsc(join(dir, PROJECT));
        messages.push(...found);
        // 構文の誤りが 1 つでもあると、tsc はほかのファイルの型の誤りを出さない。その単位だけを外して、残りを検査し直す
        if (!found.every(isSyntaxError)) break;
        const broken = new Set(files.filter((file) => found.some((message) => message.file === file.name)).map((file) => file.unit));
        if (broken.size === 0) break;
        rest = rest.filter((file) => !broken.has(file.unit));
    }
    return messages;
}

// 使っていない宣言についての誤り (変数、import の全部、型、分割代入の全部、並べた宣言の全部)
const UNUSED = new Set([6133, 6192, 6196, 6198, 6199]);
export const isUnused = (message: TscMessage): boolean => UNUSED.has(message.code);

// 名前の集まりを比べるための宣言。検査用の ts のファイルの初めに置く。
// `none<`+${残った名前}`>()` は、残りがあると誤りになる。+ を付けて新しい文字の型にすると、別名ではなく名前が全部並んで出る
export const NONE_HELPER = 'declare function none<Left extends never>(): Left;';
// 並びは名前の順にそろえる (tsc の並べ方に頼らない)
export const leftNames = (text: string): string[] => [...text.matchAll(/"\+([^"]*)"/g)].map(([, name = '']) => name).sort();
