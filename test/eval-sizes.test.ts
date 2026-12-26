// 説明書の確かめ (npm run eval) の、大きさの数字とファイルの突き合わせ。見本の文と、その場で作るファイルで確かめる。
// 本物の説明書とビルド済みの配布物は読まない
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkSizes, type SizeClaim } from '../scripts/eval/sizes';

const DOC = 'docs/sample.md';

let root = '';
let cache = '';
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'markdag-eval-sizes-'));
    cache = join(root, 'cache/brotli.json');
    mkdirSync(join(root, 'dist/chunks'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (file: string, content: number | Buffer): void => writeFileSync(join(root, 'dist', file), typeof content === 'number' ? Buffer.alloc(content) : content);

async function check(lines: string[], claims: Array<Omit<SizeClaim, 'doc'>>, exportPage: (path: string) => Promise<Buffer> = () => Promise.reject(new Error('呼ばれないはず'))): Promise<string[]> {
    const { problems } = await checkSizes([{ doc: DOC, text: lines.join('\n') }], claims.map((claim) => ({ doc: DOC, ...claim })), { dist: join(root, 'dist'), brotliCache: cache, exportPage });
    return problems.map(({ at, message }) => `${at.replace(`${DOC}:`, '')}: ${message}`);
}

const RAW: Omit<SizeClaim, 'doc'> = { text: 'it is {} long', of: [{ file: 'a.js', as: 'raw' }] };
// 縮みにくく、縮め方で大きさの変わる中身
const NOISE = Buffer.concat(Array.from({ length: 400 }, (_, index) => createHash('sha256').update(String(index)).digest())).toString('hex');

describe('数字とファイルの大きさ', () => {
    it.each([
        [95_000, true],
        [105_000, true],
        [94_999, false],
        [105_001, false],
    ])('書いた数字の 5%% まで合っているとみなす (100 KB と %d バイト)', async (size, fits) => {
        put('a.js', size);
        const found = await check(['# Top', '', 'It is here: it is 100 KB long.'], [RAW]);
        expect(found).toEqual(fits ? [] : [expect.stringMatching(/^3: 大きさが合わない: 100 KB と書いてあるが、dist\/a\.js は /)]);
    });

    it('2 桁に丸めた数字は、いつも通る', async () => {
        for (const size of [1_049_999, 1_050_001, 3_568_454, 4_758_311, 9_949_999]) {
            put('a.js', size);
            expect(await check([`it is ${(size / 1e6).toPrecision(2)} MB long`], [RAW])).toEqual([]);
        }
    });

    it('合わないときは、測った値を読みやすい単位で出す', async () => {
        put('a.js', 5_085_127);
        expect(await check(['it is 3.8 MB long'], [RAW])).toEqual(['1: 大きさが合わない: 3.8 MB と書いてあるが、dist/a.js は 5.09 MB']);
        put('a.js', 42_714);
        expect(await check(['it is 50 KB long'], [RAW])).toEqual(['1: 大きさが合わない: 50 KB と書いてあるが、dist/a.js は 42.7 KB']);
        put('a.js', 999_900);
        expect(await check(['it is 2 bytes long'], [RAW])).toEqual(['1: 大きさが合わない: 2 bytes と書いてあるが、dist/a.js は 1000 KB']);
    });

    it('単位の書き違いと 0 GB は落ちる。空白なし・桁区切り・bytes は読む', async () => {
        put('a.js', 3_700_000);
        expect(await check(['it is 3.7 GB long'], [RAW])).toHaveLength(1);
        expect(await check(['it is 3.7 KB long'], [RAW])).toHaveLength(1);
        expect(await check(['it is 0 GB long'], [RAW])).toHaveLength(1);
        expect(await check(['it is 3.7MB long'], [RAW])).toEqual([]);
        expect(await check(['it is 3,700,000 bytes long'], [RAW])).toEqual([]);
    });

    it('gzip と brotli と元の大きさを、文の数字の順に比べる', async () => {
        put('chunks/b.wasm', Buffer.from(NOISE));
        const sizes = [NOISE.length, gzipSync(NOISE).length, brotliCompressSync(NOISE, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length];
        expect(new Set(sizes).size).toBe(3);
        const claim: Omit<SizeClaim, 'doc'> = { text: '{}, {} with gzip and {} with brotli', of: (['raw', 'gzip', 'brotli'] as const).map((as) => ({ file: 'chunks/b.wasm', as })) };
        const line = (values: Array<number | undefined>): string => `${values[0]} bytes, ${values[1]} bytes with gzip and ${values[2]} bytes with brotli`;
        expect(await check([line(sizes)], [claim])).toEqual([]);
        expect(await check([line([sizes[0], 1, 1])], [claim])).toEqual([expect.stringMatching(/dist\/chunks\/b\.wasm の gzip は .* KB$/), expect.stringMatching(/dist\/chunks\/b\.wasm の brotli は .* KB$/)]);
    });

    it('書き出した HTML は、渡した関数で作ったものを測る (同じ文書は 1 度だけ書き出す)', async () => {
        const asked: string[] = [];
        const page = (path: string): Promise<Buffer> => {
            asked.push(path);
            return Promise.resolve(Buffer.alloc(5_000));
        };
        const claim: Omit<SizeClaim, 'doc'> = { text: 'exports to {} ({} gzipped)', of: [{ file: 'export:docs/a.md', as: 'raw' }, { file: 'export:docs/a.md', as: 'gzip' }] };
        expect(await check([`exports to 5.0 KB (${gzipSync(Buffer.alloc(5_000)).length} bytes gzipped)`], [claim], page)).toEqual([]);
        expect(asked).toEqual(['docs/a.md']);
        expect(await check(['exports to 9.0 KB (9.0 KB gzipped)'], [claim], page)).toEqual([
            '1: 大きさが合わない: 9.0 KB と書いてあるが、docs/a.md を書き出した HTML は 5 KB',
            expect.stringMatching(/^1: .*docs\/a\.md を書き出した HTML の gzip は \d+ bytes$/),
        ]);
    });
});

describe('対応表と説明書の食い違い', () => {
    it('対応の無い数字を、その行で出す。囲みの中の数字は見ない', async () => {
        put('a.js', 100_000);
        expect(await check(['it is 100 KB long, or 97.7 KB zipped', '', '```sh', '# 5 MB', '```', '| a | 2 MB |', '## Size 1 GB'], [RAW])).toEqual([
            '1: 対応表に無い大きさの数字: 97.7 KB',
            '6: 対応表に無い大きさの数字: 2 MB',
            '7: 対応表に無い大きさの数字: 1 GB',
        ]);
    });

    it('大きさではない数字は拾わない', async () => {
        expect(await check(['Vite 8.3, 5 MBps, 4 pixels, v1.5, 10 bytesize'], [])).toEqual([]);
    });

    it('説明書に無い文、同じ文が 2 回', async () => {
        put('a.js', 100_000);
        expect(await check(['nothing'], [RAW])).toEqual([`scripts/eval/spec.ts: 対応表の大きさの文が説明書に無い: ${DOC} の「it is {} long」`]);
        const elsewhere = await checkSizes([{ doc: DOC, text: '' }], [{ doc: 'docs/other.md', ...RAW }], { dist: join(root, 'dist'), brotliCache: cache, exportPage: () => Promise.reject(new Error()) });
        expect(elsewhere.problems).toEqual([{ at: 'scripts/eval/spec.ts', message: '対応表の大きさの文が説明書に無い: docs/other.md の「it is {} long」' }]);
        expect(await check(['it is 100 KB long', 'it is 200 KB long'], [RAW])).toEqual(['2: 大きさが合わない: 200 KB と書いてあるが、dist/a.js は 100 KB']);
    });

    it('ファイルが無い、書き出せない。ほかの文は比べる', async () => {
        put('b.js', 1);
        const claims: Array<Omit<SizeClaim, 'doc'>> = [
            { text: 'a: {}, {}', of: [{ file: 'a.js', as: 'raw' }, { file: 'a.js', as: 'gzip' }] },
            { text: 'b: {}', of: [{ file: 'b.js', as: 'raw' }] },
            { text: 'c: {}', of: [{ file: 'export:c.md', as: 'raw' }] },
        ];
        expect(await check(['a: 1 KB, 1 KB', 'b: 1 KB', 'c: 1 KB'], claims, () => Promise.reject(new Error('壊れた入口')))).toEqual([
            '1: ファイルが無い: dist/a.js',
            '2: 大きさが合わない: 1 KB と書いてあるが、dist/b.js は 1 bytes',
            '3: 大きさを測れない: c.md を書き出した HTML: 壊れた入口',
        ]);
    });

    it('文の {} と比べる相手の数が違う項目は、対応表の誤りとして出し、ほかの文は比べる', async () => {
        put('a.js', 1);
        expect(await check(['it is 1 KB long'], [{ text: '{} and {}', of: [{ file: 'a.js', as: 'raw' }] }, RAW])).toEqual([
            'scripts/eval/spec.ts: 対応表の文の {} と、比べる相手の数が違う: {} and {}',
            expect.stringMatching(/^1: 大きさが合わない: /),
        ]);
    });
});

describe('brotli の控え', () => {
    const claim: Omit<SizeClaim, 'doc'> = { text: 'it is {}', of: [{ file: 'a.wasm', as: 'brotli' }] };
    const digest = (content: string): string => createHash('sha256').update(content).digest('hex');
    const real = brotliCompressSync('first', { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
    const saved = (): unknown => JSON.parse(readFileSync(cache, 'utf8'));
    const save = (text: string): void => {
        mkdirSync(dirname(cache), { recursive: true });
        writeFileSync(cache, text);
    };

    it('測った値を、中身の sha256 ごとに覚える', async () => {
        put('a.wasm', Buffer.from('first'));
        expect(await check([`it is ${real} bytes`], [claim])).toEqual([]);
        expect(saved()).toEqual({ [digest('first')]: real });
    });

    it('中身が同じなら控えを使い、変わったら測り直す', async () => {
        put('a.wasm', Buffer.from('first'));
        save(JSON.stringify({ [digest('first')]: 7_000 }));
        expect(await check(['it is 7.0 KB'], [claim])).toEqual([]);
        put('a.wasm', Buffer.from('second'));
        expect(await check(['it is 7.0 KB'], [claim])).toHaveLength(1);
        // 古い中身の控えは残さない
        expect(Object.keys(saved() as object)).toEqual([digest('second')]);
    });

    it.each(['', '{', 'null', '[]', '"text"', JSON.stringify({ [digest('first')]: 'big' }), JSON.stringify({ [digest('first')]: -1 })])('壊れた控え %j は使わずに測り直す', async (text) => {
        put('a.wasm', Buffer.from('first'));
        save(text);
        expect(await check([`it is ${real} bytes`], [claim])).toEqual([]);
        expect(saved()).toEqual({ [digest('first')]: real });
    });
});
