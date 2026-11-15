// 2 枚の画像を画素で比べる部品。差の数値を出し、差の場所を赤く出した画像と、差の場所の切り抜き (2 枚と差) を書く。
// 画素の差は RGBA の各成分の差の絶対値のうち最大のもの (0〜255)。
// 見た目の合格の線 (U4): 32/255 を超える差の画素が 0、かつ差のある画素が比べる範囲 (ページの全体) の 0.2% 以下。
// この線は計画で承認したもので、道具の側で緩める設定は持たない。
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createImage, cropImage, readPng, writePng, type Image } from './png';

export const U4 = { strong: 32, maxStrongPixels: 0, maxDiffRatio: 0.002 } as const;

export interface Box {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface Comparison {
    width: number;
    height: number;
    pixels: number;
    diffPixels: number;
    // 32 を超える差の画素
    strongPixels: number;
    maxDiff: number;
    diffRatio: number;
    // 差のある画素を囲む矩形 (差がなければ null)
    diffBounds: Box | null;
    // 32 を超える差の画素がいちばん多い 128 画素四方の升 (差の場所の切り抜きの中心に使う)
    hotCell: Box | null;
    // U4 の線で合格か
    u4: boolean;
}

const CELL = 128;

export function compareImages(a: Image, b: Image): { result: Comparison; diff: Image } {
    if (a.width !== b.width || a.height !== b.height) throw new Error(`画像の寸法が違います (${a.width}x${a.height} と ${b.width}x${b.height})`);
    const diff = createImage(a.width, a.height);
    const cellsX = Math.ceil(a.width / CELL);
    const strongCells = new Array<number>(cellsX * Math.ceil(a.height / CELL)).fill(0);
    const anyCells = new Array<number>(strongCells.length).fill(0);
    let diffPixels = 0;
    let strongPixels = 0;
    let maxDiff = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -1;
    let maxY = -1;
    const pa = a.data;
    const pb = b.data;
    const out = diff.data;
    for (let i = 0, p = 0; i < pa.length; i += 4, p += 1) {
        let d = 0;
        for (let c = 0; c < 4; c += 1) d = Math.max(d, Math.abs((pa[i + c] ?? 0) - (pb[i + c] ?? 0)));
        if (d === 0) {
            // 差のない所は a を薄い灰色にして下地にする
            const gray = 255 - Math.round((255 - ((pa[i] ?? 0) * 0.3 + (pa[i + 1] ?? 0) * 0.59 + (pa[i + 2] ?? 0) * 0.11)) * 0.25);
            out[i] = gray;
            out[i + 1] = gray;
            out[i + 2] = gray;
            out[i + 3] = 255;
            continue;
        }
        diffPixels += 1;
        const x = p % a.width;
        const y = (p - x) / a.width;
        const cell = Math.floor(y / CELL) * cellsX + Math.floor(x / CELL);
        anyCells[cell] = (anyCells[cell] ?? 0) + 1;
        if (d > U4.strong) {
            strongPixels += 1;
            strongCells[cell] = (strongCells[cell] ?? 0) + 1;
        }
        maxDiff = Math.max(maxDiff, d);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        // 差のある所は赤。32 以下の差は薄い赤
        out[i] = 255;
        out[i + 1] = d > U4.strong ? 0 : 90;
        out[i + 2] = d > U4.strong ? 0 : 90;
        out[i + 3] = 255;
    }
    const pixels = a.width * a.height;
    const diffRatio = pixels === 0 ? 0 : diffPixels / pixels;
    const cells = strongPixels > 0 ? strongCells : anyCells;
    let hot = -1;
    for (let i = 0; i < cells.length; i += 1) if ((cells[i] ?? 0) > 0 && (hot < 0 || (cells[i] ?? 0) > (cells[hot] ?? 0))) hot = i;
    return {
        result: {
            width: a.width,
            height: a.height,
            pixels,
            diffPixels,
            strongPixels,
            maxDiff,
            diffRatio,
            diffBounds: diffPixels === 0 ? null : { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
            hotCell: hot < 0 ? null : { left: (hot % cellsX) * CELL, top: Math.floor(hot / cellsX) * CELL, width: CELL, height: CELL },
            u4: strongPixels <= U4.maxStrongPixels && diffRatio <= U4.maxDiffRatio,
        },
        diff,
    };
}

export function formatComparison(c: Comparison): string {
    return `差のある画素 ${c.diffPixels} (${(c.diffRatio * 100).toFixed(3)}%)、32 を超える差 ${c.strongPixels}、最大の差 ${c.maxDiff}`;
}

// 画素の並び (RGBA) の sha256。2 枚の画素が全部同じ (差 0 画素) ことを、画像のファイルの書き方によらずに見るため
export function pixelHash(image: Image): string {
    return createHash('sha256').update(`${image.width}x${image.height}:`).update(image.data).digest('hex');
}

export const fileSha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

export function cropScaled(image: Image, box: Box, scale: number): Image {
    const cut = cropImage(image, box.left, box.top, box.width, box.height);
    if (scale === 1) return cut;
    const out = createImage(cut.width * scale, cut.height * scale);
    for (let y = 0; y < out.height; y += 1) {
        for (let x = 0; x < out.width; x += 1) {
            const from = (Math.floor(y / scale) * cut.width + Math.floor(x / scale)) * 4;
            out.data.set(cut.data.subarray(from, from + 4), (y * out.width + x) * 4);
        }
    }
    return out;
}

// 差の場所 (32 を超える差のいちばん多い升、なければ差のいちばん多い升) を中心に、size 画素四方を切り抜いて 2 倍にした a、b、差の画像を書く
export function writeDiffCrops(a: Image, b: Image, diff: Image, comparison: Comparison, prefix: string, labels: [string, string], size = 320): string[] {
    const cell = comparison.hotCell;
    if (!cell) return [];
    const box: Box = {
        left: Math.max(0, Math.min(a.width - size, cell.left + cell.width / 2 - size / 2)),
        top: Math.max(0, Math.min(a.height - size, cell.top + cell.height / 2 - size / 2)),
        width: Math.min(size, a.width),
        height: Math.min(size, a.height),
    };
    const files = [`${prefix}-${labels[0]}.png`, `${prefix}-${labels[1]}.png`, `${prefix}-diff.png`];
    mkdirSync(dirname(prefix), { recursive: true });
    writePng(files[0]!, cropScaled(a, box, 2));
    writePng(files[1]!, cropScaled(b, box, 2));
    writePng(files[2]!, cropScaled(diff, box, 2));
    return files;
}

export interface FileComparison extends Comparison {
    a: string;
    b: string;
    diffImage: string | null;
    crops: string[];
}

// ファイルの 2 枚を比べる。差があれば差の場所の画像 (diffImage) と切り抜き (crops に labels の名前で) を書く
export function compareFiles(fileA: string, fileB: string, options: { diffImage?: string; cropPrefix?: string; labels?: [string, string] } = {}): FileComparison {
    const a = readPng(fileA);
    const b = readPng(fileB);
    const { result, diff } = compareImages(a, b);
    let diffImage: string | null = null;
    let crops: string[] = [];
    if (result.diffPixels > 0 && options.diffImage) {
        mkdirSync(dirname(options.diffImage), { recursive: true });
        writePng(options.diffImage, diff);
        diffImage = options.diffImage;
    }
    if (result.diffPixels > 0 && options.cropPrefix) crops = writeDiffCrops(a, b, diff, result, options.cropPrefix, options.labels ?? ['a', 'b']);
    return { a: fileA, b: fileB, ...result, diffImage, crops };
}

// Safari のツールバーの影が落ちるページの上の端の帯 (画像の画素の行。26 CSS px ほど x devicePixelRatio 2 に余裕を足した。records/wkwebview.md)
export const TOOLBAR_SHADOW_ROWS = 60;

export interface WindowExcludedDiff {
    // 窓の部分を除いた範囲の差
    rest: { diffPixels: number; strongPixels: number; maxDiff: number; bounds: Box | null };
    // 除いた範囲の差: 上の端の帯 (y 0〜59) と、どちらかが透明の画素 (ウィンドウの角の丸みの外)
    shadowBand: { diffPixels: number; maxDiff: number };
    transparent: number;
}

// 確認用の WKWebView のアプリと Safari の画像を、窓の部分 (Safari にしかないツールバーの影、角の丸みの透明) を除いて比べる。合否には使わない参考の数値
export function windowExcludedDiff(a: Image, b: Image): WindowExcludedDiff {
    if (a.width !== b.width || a.height !== b.height) throw new Error(`画像の寸法が違います (${a.width}x${a.height} と ${b.width}x${b.height})`);
    const out: WindowExcludedDiff = { rest: { diffPixels: 0, strongPixels: 0, maxDiff: 0, bounds: null }, shadowBand: { diffPixels: 0, maxDiff: 0 }, transparent: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -1;
    let maxY = -1;
    for (let p = 0; p < a.width * a.height; p += 1) {
        const i = p * 4;
        let d = 0;
        for (let c = 0; c < 4; c += 1) d = Math.max(d, Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)));
        if (d === 0) continue;
        const x = p % a.width;
        const y = (p - x) / a.width;
        if (a.data[i + 3] !== 255 || b.data[i + 3] !== 255) out.transparent += 1;
        else if (y < TOOLBAR_SHADOW_ROWS) {
            out.shadowBand.diffPixels += 1;
            out.shadowBand.maxDiff = Math.max(out.shadowBand.maxDiff, d);
        } else {
            out.rest.diffPixels += 1;
            out.rest.maxDiff = Math.max(out.rest.maxDiff, d);
            if (d > U4.strong) out.rest.strongPixels += 1;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
        }
    }
    out.rest.bounds = maxX < 0 ? null : { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
    return out;
}
