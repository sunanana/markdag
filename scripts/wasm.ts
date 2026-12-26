// release の wasm を cargo で作り、配布物 (dist/) に写す。ビルドの script と、wasm だけを作り直す入口と、試験の準備から呼ぶ。
// cargo への渡し方と出力の場所、dist での名前はここだけが知る。試験が配布物と同じ作り方の wasm を読むよう、cargo を呼ぶ所を分けない。
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

const ROOT = here('..');
const TARGET_DIR = here('../target');
const CARGO_OUTPUT = join(TARGET_DIR, 'wasm32-unknown-unknown/release/markdag_wasm.wasm');
export const DIST_WASM = here('../dist/markdag.wasm');

// CARGO_ENCODED_RUSTFLAGS の引数の区切り
const FLAG_SEPARATOR = '\x1f';

// ビルドした Mac に固有の場所と、書き換えたあとの名前
export interface PathRemap {
    from: string;
    to: string;
}

// 絶対パスにする。リンクのあとの .. はリンク先の親を指すので、文字の上で消さずに残す。
// 重なった / と途中の . は、rustc がパスを比べるときと同じように無視する (同じ場所の書き方をそろえ、長さで並べられるようにする)
function absoluteKeepingParents(path: string): string {
    const parts = (isAbsolute(path) ? path : `${ROOT}/${path}`).split('/');
    return `/${parts.filter((part) => part !== '' && part !== '.').join('/')}`;
}

// 1 つの場所の書き方。cargo は書かれたままのパスを、rustc はリンクを解決したパスを埋め込むことがあるので、どれも元にする
function spellings(path: string): string[] {
    const written = absoluteKeepingParents(path);
    const collapsed = resolve(written);
    try {
        // native でないほうは、リンクを解決する前に .. を文字の上で消す
        return [written, collapsed, realpathSync.native(written)];
    } catch {
        return [written, collapsed];
    }
}

// 依存の crate と標準ライブラリのソースが置かれる場所の書き換え。ホームの外に置いた CARGO_HOME と RUSTUP_HOME にも効かせる。
// rustc は後ろの指定を優先するので、中にある場所 (パスが必ず長い) が外の場所より後ろに来るよう、短い順に並べる。
export function localPathRemaps(env: NodeJS.ProcessEnv, home: string): PathRemap[] {
    const places: Array<[string, string]> = [
        [home, '/home'],
        [env.CARGO_HOME || `${home}/.cargo`, '/cargo'],
        [env.RUSTUP_HOME || `${home}/.rustup`, '/rustup'],
    ];
    const names = new Map<string, string>();
    for (const [place, to] of places) {
        for (const from of spellings(place)) names.set(from, to);
    }
    return [...names].map(([from, to]) => ({ from, to })).sort((a, b) => a.from.length - b.from.length);
}

const words = (text: string | undefined): string[] => (text ?? '').split(/\s+/).filter((word) => word !== '');

// cargo が環境変数から選ぶはずだったフラグ。cargo は 1 か所だけを使い、分け方は変数ごとに違う
function inheritedRustflags(env: NodeJS.ProcessEnv): string[] {
    const encoded = env.CARGO_ENCODED_RUSTFLAGS;
    if (encoded !== undefined) return encoded === '' ? [] : encoded.split(FLAG_SEPARATOR);
    if (env.RUSTFLAGS !== undefined) {
        return env.RUSTFLAGS.split(' ')
            .map((flag) => flag.trim())
            .filter((flag) => flag !== '');
    }
    const forTarget = words(env.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS);
    return forTarget.length > 0 ? forTarget : words(env.CARGO_BUILD_RUSTFLAGS);
}

// 呼び出した環境のフラグに、書き換えの指定を足したもの。cargo の設定ファイルに書いた rustflags は引き継がない (安定版の cargo に聞く手段がない)
export function wasmRustflags(env: NodeJS.ProcessEnv, remaps: PathRemap[]): string[] {
    return [...inheritedRustflags(env), ...remaps.flatMap(({ from, to }) => ['--remap-path-prefix', `${from}=${to}`])];
}

// quiet は cargo の出力を見せず、失敗したときの例外の文に入れる
export function compileWasm({ quiet = false }: { quiet?: boolean } = {}): void {
    // 出力先を明示する。環境や設定で別の場所に作られると、前に作った古い wasm を配布物に写してしまう
    const args = ['build', '-p', 'markdag-wasm', '--target', 'wasm32-unknown-unknown', '--release', '--target-dir', TARGET_DIR];
    if (quiet) args.push('-q');
    const flags = wasmRustflags(process.env, localPathRemaps(process.env, homedir()));
    const result = spawnSync('cargo', args, {
        cwd: ROOT,
        env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join(FLAG_SEPARATOR) },
        stdio: quiet ? 'pipe' : 'inherit',
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) throw new Error(`cargo を起動できない: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`cargo build が ${result.status} で終わった${quiet ? `:\n${result.stderr}` : ''}`);
}

export function buildWasm(): { path: string; bytes: number } {
    compileWasm();
    mkdirSync(here('../dist/'), { recursive: true });
    copyFileSync(CARGO_OUTPUT, DIST_WASM);
    return { path: DIST_WASM, bytes: statSync(DIST_WASM).size };
}
