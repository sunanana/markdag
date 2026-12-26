// 配布する wasm に、ビルドした Mac のホームのパス (ユーザー名を含む) が入らないことの試験。
// panic の場所の文字列に、依存の crate と標準ライブラリのソースの絶対パスが入るのを、ビルドのときに書き換えている。
// 実物の検査は試験の準備で作った wasm を読む。配布物に写す経路は、cargo と書き込みを差し替えて別に確かめる。
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWasm, compileWasm, DIST_WASM, localPathRemaps, wasmRustflags } from '../scripts/wasm';

const replaced = vi.hoisted(() => ({ spawnSync: vi.fn(), copyFileSync: vi.fn(), mkdirSync: vi.fn(), statSync: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:child_process')>()), spawnSync: replaced.spawnSync }));
vi.mock('node:fs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('node:fs')>()),
    copyFileSync: replaced.copyFileSync,
    mkdirSync: replaced.mkdirSync,
    statSync: replaced.statSync,
}));

// 差し替えていない mkdirSync。試験の置き場を作るのに使う
const { mkdirSync } = await vi.importActual<typeof import('node:fs')>('node:fs');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RELEASE_WASM = join(ROOT, 'target/wasm32-unknown-unknown/release/markdag_wasm.wasm');
const HOME = '/Users/someone';

// 落ちたときにどのソースのパスかが分かるよう、見つけた所から先の文字も返す
function occurrences(bytes: Buffer, needle: string): string[] {
    const found: string[] = [];
    for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at + 1)) found.push(bytes.toString('latin1', at, at + 100));
    return found;
}

describe('ビルドした wasm', () => {
    const wasm = readFileSync(RELEASE_WASM);

    it.each([...new Set(['/Users/', `${homedir()}/`, `${realpathSync.native(homedir())}/`])])('ホームのパスが入っていない (%s)', (place) => {
        const found = occurrences(wasm, place);
        expect(found.slice(0, 3), `${found.length} か所に入っている`).toEqual([]);
    });

    it('依存の crate のパスの文字列は残っている (上の検査が空回りしていない)', () => {
        expect(occurrences(wasm, '/registry/src/').length).toBeGreaterThan(0);
    });
});

describe('localPathRemaps', () => {
    it.each([{}, { CARGO_HOME: '', RUSTUP_HOME: '' }])('場所の指定がなければ、ホームのあとに既定の .cargo と .rustup が並ぶ (%o)', (env) => {
        expect(localPathRemaps(env, HOME)).toEqual([
            { from: HOME, to: '/home' },
            { from: `${HOME}/.cargo`, to: '/cargo' },
            { from: `${HOME}/.rustup`, to: '/rustup' },
        ]);
    });

    it('CARGO_HOME と RUSTUP_HOME の場所を元にする。相対パスはリポジトリの根からの絶対パスにする', () => {
        const remaps = localPathRemaps({ CARGO_HOME: '/opt/elsewhere/cargo', RUSTUP_HOME: 'no-such-dir/rustup' }, HOME);
        expect(remaps).toHaveLength(3);
        expect(remaps).toContainEqual({ from: '/opt/elsewhere/cargo', to: '/cargo' });
        expect(remaps).toContainEqual({ from: join(ROOT, 'no-such-dir/rustup'), to: '/rustup' });
    });

    it('片方がもう片方の中にあれば、中にあるほうを後ろに置く', () => {
        expect(localPathRemaps({ CARGO_HOME: '/opt/no-such-rust/cargo', RUSTUP_HOME: '/opt/no-such-rust' }, HOME)).toEqual([
            { from: HOME, to: '/home' },
            { from: '/opt/no-such-rust', to: '/rustup' },
            { from: '/opt/no-such-rust/cargo', to: '/cargo' },
        ]);
        expect(localPathRemaps({ CARGO_HOME: '/opt/no-such-rust', RUSTUP_HOME: '/opt/no-such-rust/rustup' }, HOME)).toEqual([
            { from: HOME, to: '/home' },
            { from: '/opt/no-such-rust', to: '/cargo' },
            { from: '/opt/no-such-rust/rustup', to: '/rustup' },
        ]);
    });

    it('同じ場所は 1 つにまとめる', () => {
        expect(localPathRemaps({ CARGO_HOME: '/opt/no-such-rust', RUSTUP_HOME: '/opt/no-such-rust' }, HOME)).toEqual([
            { from: HOME, to: '/home' },
            { from: '/opt/no-such-rust', to: '/rustup' },
        ]);
        expect(localPathRemaps({ CARGO_HOME: HOME }, HOME)).toEqual([
            { from: HOME, to: '/cargo' },
            { from: `${HOME}/.rustup`, to: '/rustup' },
        ]);
    });

    it('末尾の / や途中の . で書き方が違うだけの場所は、同じ場所として扱う', () => {
        expect(localPathRemaps({ CARGO_HOME: `${HOME}/./.cargo/`, RUSTUP_HOME: `${HOME}//.rustup` }, `${HOME}/`)).toEqual(localPathRemaps({}, HOME));
    });

    describe('リンクを通る場所', () => {
        let dir: string;
        beforeEach(() => {
            dir = mkdtempSync(join(tmpdir(), 'markdag-remap-'));
        });
        afterEach(() => {
            rmSync(dir, { recursive: true });
        });

        it('リンクのままのパスと、解決したパスの両方を同じ名前に書き換える', () => {
            const real = join(dir, 'real');
            const link = join(dir, 'link');
            mkdirSync(real);
            symlinkSync(real, link);
            const remaps = localPathRemaps({ RUSTUP_HOME: link }, HOME);
            expect(remaps).toContainEqual({ from: link, to: '/rustup' });
            expect(remaps).toContainEqual({ from: realpathSync.native(real), to: '/rustup' });
        });

        // リンクのあとの .. は、文字の上ではリンクを置いた場所に、実際にはリンク先の親に戻る
        describe('リンクのあとに .. で親へ戻る', () => {
            let spelled: string;
            let actual: string;
            beforeEach(() => {
                mkdirSync(join(dir, 'spelled'));
                mkdirSync(join(dir, 'actual/home/.rustup'), { recursive: true });
                mkdirSync(join(dir, 'actual/home/.cargo'));
                symlinkSync(join(dir, 'actual/home/.rustup'), join(dir, 'spelled/link'));
                spelled = `${dir}/spelled/link/..`;
                actual = realpathSync.native(join(dir, 'actual/home'));
            });

            it('ホームなら、実際のホームと、その中の既定の .cargo と .rustup も元にする', () => {
                const remaps = localPathRemaps({}, spelled);
                for (const home of [actual, spelled, join(dir, 'spelled')]) {
                    expect(remaps).toContainEqual({ from: home, to: '/home' });
                    expect(remaps).toContainEqual({ from: `${home}/.cargo`, to: '/cargo' });
                    expect(remaps).toContainEqual({ from: `${home}/.rustup`, to: '/rustup' });
                }
            });

            it('CARGO_HOME と RUSTUP_HOME でも、実際の場所を元にする', () => {
                const remaps = localPathRemaps({ CARGO_HOME: `${spelled}/.cargo`, RUSTUP_HOME: `${spelled}/.rustup` }, HOME);
                expect(remaps).toContainEqual({ from: `${actual}/.cargo`, to: '/cargo' });
                expect(remaps).toContainEqual({ from: `${actual}/.rustup`, to: '/rustup' });
            });

            it('場所がなければ、書かれたままのパスと .. を畳んだパスだけを元にする', () => {
                const remaps = localPathRemaps({ CARGO_HOME: `${dir}/missing/../cargo` }, HOME);
                expect(remaps.filter(({ to }) => to === '/cargo')).toEqual([
                    { from: join(dir, 'cargo'), to: '/cargo' },
                    { from: `${dir}/missing/../cargo`, to: '/cargo' },
                ]);
            });
        });
    });
});

describe('wasmRustflags', () => {
    const ALL = {
        CARGO_ENCODED_RUSTFLAGS: '--cfg\x1fencoded',
        RUSTFLAGS: '--cfg plain',
        CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: '--cfg target',
        CARGO_BUILD_RUSTFLAGS: '--cfg build',
    };

    it.each([
        ['CARGO_ENCODED_RUSTFLAGS', ALL, ['--cfg', 'encoded']],
        ['空文字の CARGO_ENCODED_RUSTFLAGS', { ...ALL, CARGO_ENCODED_RUSTFLAGS: '' }, []],
        ['RUSTFLAGS', { ...ALL, CARGO_ENCODED_RUSTFLAGS: undefined }, ['--cfg', 'plain']],
        ['空文字の RUSTFLAGS', { ...ALL, CARGO_ENCODED_RUSTFLAGS: undefined, RUSTFLAGS: '' }, []],
        ['CARGO_TARGET_…', { ...ALL, CARGO_ENCODED_RUSTFLAGS: undefined, RUSTFLAGS: undefined }, ['--cfg', 'target']],
        ['CARGO_BUILD_… (CARGO_TARGET_… が空)', { CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: ' ', CARGO_BUILD_RUSTFLAGS: '--cfg build' }, ['--cfg', 'build']],
        ['どれもない', {}, []],
    ])('cargo と同じ順で 1 か所だけを使う: %s', (_label, env, expected) => {
        expect(wasmRustflags(env, [])).toEqual(expected);
    });

    it.each([
        ['CARGO_ENCODED_RUSTFLAGS は空の引数と空白の入った引数を残す', { CARGO_ENCODED_RUSTFLAGS: '--cfg\x1f\x1fa b' }, ['--cfg', '', 'a b']],
        ['RUSTFLAGS は半角スペースだけで分け、引数の途中のタブを残す', { RUSTFLAGS: ' --cfg  a\tb \t-g\n' }, ['--cfg', 'a\tb', '-g']],
        ['CARGO_TARGET_… はタブでも分ける', { CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: ' --cfg\ta\n' }, ['--cfg', 'a']],
        ['CARGO_BUILD_… はタブでも分ける', { CARGO_BUILD_RUSTFLAGS: '\t--cfg\ta ' }, ['--cfg', 'a']],
    ])('cargo と同じ分け方をする: %s', (_label, env, expected) => {
        expect(wasmRustflags(env, [])).toEqual(expected);
    });

    it('書き換えの指定は、元のフラグの後ろに渡した順で続く。空白の入ったパスも 1 語のまま', () => {
        const remaps = [
            { from: '/Users/some one', to: '/home' },
            { from: '/Users/some one/.cargo', to: '/cargo' },
        ];
        expect(wasmRustflags({ RUSTFLAGS: '-C debuginfo=0' }, remaps)).toEqual([
            '-C',
            'debuginfo=0',
            '--remap-path-prefix',
            '/Users/some one=/home',
            '--remap-path-prefix',
            '/Users/some one/.cargo=/cargo',
        ]);
    });
});

describe('cargo を呼ぶ所と配布物に写す所', () => {
    interface CargoCall {
        command: string;
        args: string[];
        options: { env: NodeJS.ProcessEnv; stdio: string };
    }

    function cargoCall(): CargoCall {
        expect(replaced.spawnSync).toHaveBeenCalledTimes(1);
        const [command, args, options] = replaced.spawnSync.mock.calls[0] as [string, string[], CargoCall['options']];
        return { command, args, options };
    }

    beforeEach(() => {
        for (const fake of Object.values(replaced)) fake.mockReset();
        replaced.spawnSync.mockReturnValue({ status: 0, stderr: '' });
        replaced.statSync.mockReturnValue({ size: 123 });
        vi.stubEnv('CARGO_ENCODED_RUSTFLAGS', undefined);
        vi.stubEnv('RUSTFLAGS', '--cfg probe');
        // 期待を呼び出した環境の置き場所に左右させない
        vi.stubEnv('HOME', HOME);
        vi.stubEnv('CARGO_HOME', '/opt/no-such-cargo');
        vi.stubEnv('RUSTUP_HOME', '/opt/no-such-rustup');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('buildWasm は書き換えの指定を付けて作り、明示した出力先の wasm を dist/ に写す', () => {
        expect(buildWasm()).toEqual({ path: DIST_WASM, bytes: 123 });
        const { command, args, options } = cargoCall();
        expect(command).toBe('cargo');
        const flags = options.env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f');
        expect(flags).toEqual([
            '--cfg',
            'probe',
            '--remap-path-prefix',
            `${HOME}=/home`,
            '--remap-path-prefix',
            '/opt/no-such-cargo=/cargo',
            '--remap-path-prefix',
            '/opt/no-such-rustup=/rustup',
        ]);
        const targetDir = args[args.indexOf('--target-dir') + 1] as string;
        expect(replaced.copyFileSync.mock.calls).toEqual([[join(targetDir, 'wasm32-unknown-unknown/release/markdag_wasm.wasm'), DIST_WASM]]);
        expect(join(targetDir, 'wasm32-unknown-unknown/release/markdag_wasm.wasm')).toBe(RELEASE_WASM);
        expect(process.env.CARGO_ENCODED_RUSTFLAGS).toBeUndefined();
    });

    it.each([
        ['0 以外で終わった', { status: 101 }, 'cargo build が 101 で終わった'],
        ['起動できない', { status: null, error: new Error('spawnSync cargo ENOENT') }, 'cargo を起動できない: spawnSync cargo ENOENT'],
    ])('cargo が失敗したら例外にして、dist/ に写さない: %s', (_label, result, message) => {
        replaced.spawnSync.mockReturnValue(result);
        expect(() => buildWasm()).toThrow(new Error(message));
        expect(replaced.copyFileSync).not.toHaveBeenCalled();
    });

    it('配布物のビルドは cargo の出力をそのまま見せ、quiet は失敗したときだけ例外の文に入れる', () => {
        compileWasm();
        expect(cargoCall().options.stdio).toBe('inherit');
        expect(cargoCall().args).not.toContain('-q');

        replaced.spawnSync.mockReset().mockReturnValue({ status: 101, stderr: 'error: 直す所の説明' });
        expect(() => compileWasm({ quiet: true })).toThrow(new Error('cargo build が 101 で終わった:\nerror: 直す所の説明'));
        expect(cargoCall().args).toContain('-q');
    });
});
