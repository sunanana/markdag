// 説明書に書いた大きさの数字を、ビルドした配布物の大きさと比べる。どの文の数字がどのファイルのものかは、対応表から受け取る。
// 1 KB は 1,000 バイト。丸めた数字と、中身が少し変わったときの差は許す
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type * as Main from '../../src/index';
import type * as Standalone from '../../src/standalone';
import { readText, SPEC_FILE, type Checked, type Problem } from './markdown';

export interface Measure {
    // 配布物のフォルダからの相対。`export:文書のパス` は、その文書を書き出した単体の HTML
    file: string;
    as: 'raw' | 'gzip' | 'brotli';
}

export interface SizeClaim {
    doc: string;
    // 説明書の文。{} が数字と単位で、左から順に of と対応する
    text: string;
    of: Measure[];
}

export interface SizeSource {
    dist: string;
    brotliCache: string;
    exportPage: (path: string) => Promise<Buffer>;
}

const UNITS = { bytes: 1, KB: 1e3, MB: 1e6, GB: 1e9 };
type Unit = keyof typeof UNITS;

const SIZE = '(?<![\\w.,])(\\d[\\d,]*(?:\\.\\d+)?) ?(bytes|KB|MB|GB)\\b';
// 書いた数字に対する差の上限の逆数 (20 分の 1 = 5%)。有効数字が 2 桁あれば、四捨五入の差は必ずこの中に入る
const TOLERANCE_DIVISOR = 20;

const bytesOf = (number: string, unit: string): number => Math.round(Number(number.replaceAll(',', '')) * UNITS[unit as Unit]);
const fits = (stated: number, measured: number): boolean => Math.abs(measured - stated) * TOLERANCE_DIVISOR <= stated;

function readable(bytes: number): string {
    const [unit, scale] = Object.entries(UNITS).reverse().find(([, size]) => bytes >= size) ?? ['bytes', 1];
    return `${Number((bytes / scale).toPrecision(3))} ${unit}`;
}

const EXPORT = 'export:';
const contentName = (file: string): string => (file.startsWith(EXPORT) ? `${file.slice(EXPORT.length)} を書き出した HTML` : `dist/${file}`);
const measureName = ({ file, as }: Measure): string => `${contentName(file)}${as === 'raw' ? '' : ` の ${as}`}`;

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';

function readCache(path: string): Record<string, unknown> {
    try {
        return { ...(JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null) };
    } catch {
        return {};
    }
}

// ファイルの大きさを測る。同じファイルは 1 度だけ読む。brotli は数秒かかるので、中身の sha256 ごとに控えを残し、次の回に使う
function createScale({ dist, brotliCache, exportPage }: SizeSource): (measure: Measure) => Promise<number> {
    const once = <T>(make: (key: string) => Promise<T>): ((key: string) => Promise<T>) => {
        const made = new Map<string, Promise<T>>();
        return (key) => made.get(key) ?? made.set(key, make(key)).get(key)!;
    };
    const content = once((file) => (file.startsWith(EXPORT) ? exportPage(file.slice(EXPORT.length)) : readFile(join(dist, file))));
    const gzipped = once(async (file) => (await promisify(gzip)(await content(file))).length);
    const current: Record<string, number> = {};
    const brotlied = once(async (file) => {
        const bytes = await content(file);
        const digest = createHash('sha256').update(bytes).digest('hex');
        const saved = readCache(brotliCache)[digest];
        const known = Number.isSafeInteger(saved) && (saved as number) > 0;
        const size = known ? (saved as number) : (await promisify(brotliCompress)(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY } })).length;
        current[digest] = size;
        if (!known) {
            mkdirSync(dirname(brotliCache), { recursive: true });
            writeFileSync(brotliCache, JSON.stringify(current));
        }
        return size;
    });
    return async ({ file, as }) => (as === 'gzip' ? gzipped(file) : as === 'brotli' ? brotlied(file) : (await content(file)).length);
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Stated {
    line: number;
    number: string;
    unit: string;
    measure: Measure;
}

export async function checkSizes(docs: Array<{ doc: string; text: string }>, claims: SizeClaim[], source: SizeSource): Promise<Checked> {
    const problems: Problem[] = [];
    let checked = 0;
    const measureOf = createScale(source);
    const compare = async (doc: string, { line, number, unit, measure }: Stated): Promise<void> => {
        const at = `${doc}:${line}`;
        try {
            const measured = await measureOf(measure);
            if (!fits(bytesOf(number, unit), measured)) problems.push({ at, message: `大きさが合わない: ${number} ${unit} と書いてあるが、${measureName(measure)} は ${readable(measured)}` });
        } catch (error) {
            const message = isMissing(error) ? `ファイルが無い: ${contentName(measure.file)}` : `大きさを測れない: ${contentName(measure.file)}: ${error instanceof Error ? error.message : String(error)}`;
            // 同じファイルの元の大きさと圧縮した大きさが並ぶ文でも、知らせは 1 度にする
            if (!problems.some((problem) => problem.at === at && problem.message === message)) problems.push({ at, message });
        }
    };

    const missing = (claim: SizeClaim): void => void problems.push({ at: SPEC_FILE, message: `対応表の大きさの文が説明書に無い: ${claim.doc} の「${claim.text}」` });
    claims.filter((claim) => !docs.some((item) => item.doc === claim.doc)).forEach(missing);
    for (const { doc, text } of docs) {
        const lines = readText(doc, text);
        const claimed = new Set<string>();
        const stated: Stated[] = [];
        for (const claim of claims.filter((item) => item.doc === doc)) {
            const parts = claim.text.split('{}');
            if (parts.length !== claim.of.length + 1) {
                problems.push({ at: SPEC_FILE, message: `対応表の文の {} と、比べる相手の数が違う: ${claim.text}` });
                continue;
            }
            const sentence = new RegExp(parts.map(escaped).join(SIZE), 'dg');
            let found = false;
            for (const { line, text: content } of lines) {
                for (const match of content.matchAll(sentence)) {
                    found = true;
                    claim.of.forEach((measure, index) => {
                        const group = index * 2 + 1;
                        claimed.add(`${line}:${match.indices?.[group]?.[0]}`);
                        stated.push({ line, number: match[group] ?? '', unit: match[group + 1] ?? '', measure });
                    });
                }
            }
            if (!found) missing(claim);
        }
        // 順に比べる (並べて比べると、ずれの並びが測り終わった順になる)
        for (const item of stated) await compare(doc, item);
        checked += stated.length;
        for (const { line, text: content } of lines) {
            for (const match of content.matchAll(new RegExp(SIZE, 'g'))) {
                if (!claimed.has(`${line}:${match.index}`)) problems.push({ at: `${doc}:${line}`, message: `対応表に無い大きさの数字: ${match[0]}` });
            }
        }
    }
    return { problems, checked };
}

// 文書を単体の HTML に書き出す。ビルドした配布物をそのまま Node の import で読み、説明書のとおりに解析の結果を渡す
export async function exportPage(root: string, path: string): Promise<Buffer> {
    const load = (file: string): Promise<unknown> => import(/* @vite-ignore */ pathToFileURL(join(root, 'dist', file)).href);
    const main = (await load('markdag.js')) as typeof Main;
    const standalone = (await load('standalone.js')) as typeof Standalone;
    await Promise.all([main.init(), standalone.init()]);
    return Buffer.from(standalone.buildStandaloneHtml({ parsed: main.parseDocument(await readFile(join(root, path), 'utf8')) }), 'utf8');
}
