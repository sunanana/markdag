// release の wasm を cargo で作り、配布物 (dist/) に写す。ビルドの script と、wasm だけを作り直す入口と、試験の準備から呼ぶ。
// cargo への渡し方と出力の場所、dist での名前はここだけが知る。試験が配布物と同じ作り方の wasm を読むよう、cargo を呼ぶ所を分けない。
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

const ROOT = here('..');
const TARGET_DIR = here('../target');
const CARGO_OUTPUT = join(TARGET_DIR, 'wasm32-unknown-unknown/release/markdag_wasm.wasm');
export const DIST_WASM = here('../dist/markdag.wasm');

// CARGO_ENCODED_RUSTFLAGS の引数の区切り
const FLAG_SEPARATOR = '\x1f';

// 書き換えたあとの名前
const HOME_NAME = '/home';
const CARGO_NAME = '/cargo';
const RUSTUP_NAME = '/rustup';

// ビルドした Mac に固有の場所と、書き換えたあとの名前
export interface PathRemap {
    from: string;
    to: string;
}

// ビルドする人のホーム。環境の HOME を別の場所にしていても、ツールチェーンは本当のホームのものを使うことがあるので、OS のユーザー情報のホームも見る。
// どちらも、取れない環境 (ユーザー情報のないコンテナなど) では入れない
export function localHomes(): string[] {
    const homes = new Set<string>();
    for (const read of [homedir, () => userInfo().homedir]) {
        try {
            homes.add(read());
        } catch {
            continue;
        }
    }
    homes.delete('');
    return [...homes];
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
export function localPathRemaps(env: NodeJS.ProcessEnv, ...homes: string[]): PathRemap[] {
    const cargo = env.CARGO_HOME ? [env.CARGO_HOME] : homes.map((home) => `${home}/.cargo`);
    const rustup = env.RUSTUP_HOME ? [env.RUSTUP_HOME] : homes.map((home) => `${home}/.rustup`);
    const names = new Map<string, string>();
    // ホームが / なら書き換えない。どの絶対パスも、ホームの中のものとして書き換わってしまう
    for (const from of homes.flatMap(spellings)) if (from !== '/') names.set(from, HOME_NAME);
    for (const from of cargo.flatMap(spellings)) names.set(from, CARGO_NAME);
    for (const from of rustup.flatMap(spellings)) names.set(from, RUSTUP_NAME);
    return [...names].map(([from, to]) => ({ from, to })).sort((a, b) => a.from.length - b.from.length);
}

// 配布する wasm に残っていてはいけない場所。残ると、パスの中のユーザーの名前が漏れる。
// ホームがどこにあっても、macOS のホームの置き場はいつも入れる。
// / と、書き換えたあとの名前と同じホームは入れない。ユーザーの名前がなく、入れると、正しく書き換えたパスを残ったパスと見なしてしまう
export function localPlaces(...homes: string[]): string[] {
    const nameless = ['/', HOME_NAME, CARGO_NAME, RUSTUP_NAME];
    const places = new Set(['/Users', ...homes.flatMap(spellings).filter((place) => !nameless.includes(place))]);
    return [...places].map((place) => `${place}/`);
}

// wasm に残っている場所。どのソースのパスかが分かるよう、見つけた所から先の文字も返す
export function localPathsIn(wasm: Buffer, places: string[]): string[] {
    const found = new Map<number, string>();
    for (const place of places) {
        for (let at = wasm.indexOf(place); at !== -1; at = wasm.indexOf(place, at + 1)) found.set(at, wasm.toString('utf8', at, at + 100));
    }
    return [...found.values()];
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
    const flags = wasmRustflags(process.env, localPathRemaps(process.env, ...localHomes()));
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
    const left = localPathsIn(readFileSync(CARGO_OUTPUT), localPlaces(...localHomes()));
    if (left.length > 0) {
        const shown = left.slice(0, 3).map((text) => `    ${JSON.stringify(text)}`);
        throw new Error(
            `作った wasm に、この環境のパスが ${left.length} か所残っているので、dist/ に置かない。crate とツールチェーンの置き場所を CARGO_HOME と RUSTUP_HOME で渡すと、書き換えの対象になる:\n${shown.join('\n')}`,
        );
    }
    mkdirSync(here('../dist/'), { recursive: true });
    copyFileSync(CARGO_OUTPUT, DIST_WASM);
    return { path: DIST_WASM, bytes: statSync(DIST_WASM).size };
}
