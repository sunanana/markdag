// ウィンドウの画像を撮り、ページの四隅の目印でページの領域を切り抜く部品。
// 撮り方は OS のウィンドウの画像 (screencapture -x -o -l <ウィンドウの id>)。上に重なったウィンドウを写さず、WebKit の合成の結果を写す。
// 切り抜きは次の 3 つを確かめ、どれかが合わなければ誤りで止める:
//   目印が 4 つとも決まった大きさの四角で見つかる / 切り抜いた寸法が innerWidth、innerHeight、devicePixelRatio から出る値と一致する / ページが空白でない (ほぼ 1 色でない)
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { MARK_INSET, MARK_SIZE, MARKS, type Mark } from './marks';
import { cropImage, readPng, writePng, type Image } from './png';
import { pageSize, type PageSize } from './safari';

export interface Rect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export class CropError extends Error {
    override name = 'CropError';
}

// 目印の色の幅 (各成分)。撮った画像は表示の色空間に変わり、数ほどずれる
const COLOR_TOLERANCE = 56;
// 目印を探す帯の幅 (画像の画素)。目印はページの端に接して置くので、ウィンドウの縁から近い所だけを探す
const SEARCH_BAND = 64;
// 空白の頁の判定: いちばん多い色との差 (各成分の差の最大) が CONTENT_DIFF を超える画素が、目印を除いた画素の BLANK_CONTENT_SHARE 未満なら空白とみなす。
// いちばん多い色の割合だけでは決めない。Safari 26 のツールバーのボタンは、ページの上の端 (26 CSS px ほど) に薄い影 (白からの差 8 以下) を落とすことがあり、
// 頁を開いた直後の時機によって出たり出なかったりする (2026-11-04 に確かめた。白い頁で影のある画素が 1.7%)
const CONTENT_DIFF = 16;
export const BLANK_CONTENT_SHARE = 0.0005;

export function captureWindow(windowId: number, file: string): Image {
    mkdirSync(dirname(file), { recursive: true });
    rmSync(file, { force: true });
    execFileSync('screencapture', ['-x', '-o', '-l', String(windowId), file]);
    return readPng(file);
}

const near = (image: Image, offset: number, rgb: [number, number, number]): boolean =>
    Math.abs((image.data[offset] ?? 0) - rgb[0]) <= COLOR_TOLERANCE &&
    Math.abs((image.data[offset + 1] ?? 0) - rgb[1]) <= COLOR_TOLERANCE &&
    Math.abs((image.data[offset + 2] ?? 0) - rgb[2]) <= COLOR_TOLERANCE &&
    (image.data[offset + 3] ?? 0) === 255;

// 目印を探す範囲。上の 2 つは左右の縁の帯の上半分、下の 2 つは下の縁の帯の左右の半分
function searchArea(image: Image, mark: Mark): Rect {
    const halfW = Math.floor(image.width / 2);
    const halfH = Math.floor(image.height / 2);
    const band = Math.min(SEARCH_BAND, image.width, image.height);
    switch (mark.name) {
        case 'top-left':
            return { left: 0, top: 0, width: band, height: halfH };
        case 'top-right':
            return { left: image.width - band, top: 0, width: band, height: halfH };
        case 'bottom-left':
            return { left: 0, top: image.height - band, width: halfW, height: band };
        case 'bottom-right':
            return { left: halfW, top: image.height - band, width: image.width - halfW, height: band };
    }
}

interface Blob extends Rect {
    count: number;
}

// 探す範囲の中で目印の色に近い画素を、上下左右でつながる塊に分ける。
// 図の線 (枝の色) が帯に入ると目印の色に近い画素が混じるので、塊ごとに形を見る (2026-11-05 の visual-2 で、右下の帯に赤い枝の線が入った)
function blobsOf(image: Image, area: Rect, rgb: Mark['rgb']): Blob[] {
    const inArea = new Uint8Array(area.width * area.height);
    for (let y = 0; y < area.height; y += 1) {
        for (let x = 0; x < area.width; x += 1) {
            if (near(image, ((area.top + y) * image.width + area.left + x) * 4, rgb)) inArea[y * area.width + x] = 1;
        }
    }
    const blobs: Blob[] = [];
    for (let start = 0; start < inArea.length; start += 1) {
        if (inArea[start] !== 1) continue;
        inArea[start] = 2;
        const stack = [start];
        let count = 0;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        while (stack.length > 0) {
            const at = stack.pop()!;
            const x = at % area.width;
            const y = (at - x) / area.width;
            count += 1;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
            const next = [x > 0 ? at - 1 : -1, x < area.width - 1 ? at + 1 : -1, y > 0 ? at - area.width : -1, y < area.height - 1 ? at + area.width : -1];
            for (const n of next) {
                if (n < 0 || inArea[n] !== 1) continue;
                inArea[n] = 2;
                stack.push(n);
            }
        }
        blobs.push({ left: area.left + minX, top: area.top + minY, width: maxX - minX + 1, height: maxY - minY + 1, count });
    }
    return blobs;
}

// 目印は、塊のうち side x side の隙間のない四角がちょうど 1 つ見つかったときだけ決める。0 個や 2 個以上は誤り
function findMark(image: Image, mark: Mark, side: number): Rect {
    const area = searchArea(image, mark);
    const inSrgb = blobsOf(image, area, mark.rgb);
    const blobs = inSrgb.length > 0 ? inSrgb : blobsOf(image, area, mark.rgbDisplayP3);
    if (blobs.length === 0) throw new CropError(`目印 ${mark.name} が見つかりません`);
    const squares = blobs.filter((b) => b.width === side && b.height === side && b.count === side * side);
    if (squares.length !== 1) {
        const shapes = blobs
            .slice(0, 5)
            .map((b) => `${b.width}x${b.height}、${b.count} 画素`)
            .join(' / ');
        throw new CropError(`目印 ${mark.name} の形が違います (四角 ${squares.length} 個、塊 ${blobs.length} 個: ${shapes}。期待は ${side}x${side} の四角 1 つ)`);
    }
    const { left, top, width, height } = squares[0]!;
    return { left, top, width, height };
}

export interface Located {
    // 画像の中のページの領域
    page: Rect;
    marks: Record<Mark['name'], Rect>;
}

// 目印からページの領域を出し、寸法を innerWidth、innerHeight、devicePixelRatio と突き合わせる
export function locatePage(image: Image, size: PageSize): Located {
    const dpr = size.devicePixelRatio;
    const side = Math.round(MARK_SIZE * dpr);
    const found = Object.fromEntries(MARKS.map((mark) => [mark.name, findMark(image, mark, side)])) as Record<Mark['name'], Rect>;
    const tl = found['top-left'];
    const tr = found['top-right'];
    const bl = found['bottom-left'];
    const br = found['bottom-right'];
    const page = { left: tl.left, top: tl.top, width: tr.left + side - tl.left, height: bl.top + side - tl.top };
    const expected = { width: Math.round(size.innerWidth * dpr), height: Math.round(size.innerHeight * dpr) };
    const problems: string[] = [];
    if (page.width !== expected.width || page.height !== expected.height) {
        problems.push(`切り抜きの寸法 ${page.width}x${page.height} が、ページの領域 ${size.innerWidth}x${size.innerHeight} x ${dpr} = ${expected.width}x${expected.height} と合いません`);
    }
    if (tr.top !== tl.top || br.top !== bl.top) problems.push(`上の目印どうしか下の目印どうしの高さがそろっていません (${tl.top}/${tr.top}、${bl.top}/${br.top})`);
    const inset = Math.round(MARK_INSET * dpr);
    if (bl.left - tl.left !== inset || tr.left - br.left !== inset) problems.push(`下の目印の横の位置が上の目印と合いません (左 ${bl.left - tl.left}、右 ${tr.left - br.left}。期待は ${inset})`);
    if (problems.length > 0) throw new CropError(problems.join(' / '));
    return { page, marks: found };
}

export interface ColorStats {
    pixels: number;
    distinctColors: number;
    // いちばん多い色 (RGBA) とその割合
    dominant: [number, number, number, number];
    dominantShare: number;
    // いちばん多い色との差が CONTENT_DIFF を超える画素の割合 (図の文字や線が描かれている量の目安)
    contentShare: number;
}

// 目印の画素と透明な画素 (ウィンドウの下の角の丸みの外) を除いた色の数、いちばん多い色の割合、それと違う色の画素の割合。ほぼ 1 色なら空白として誤りにする
export function colorStats(image: Image, exclude: Rect[] = []): ColorStats {
    const counts = new Map<number, number>();
    const skip = (x: number, y: number): boolean => exclude.some((r) => x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height);
    let pixels = 0;
    const view = new DataView(image.data.buffer, image.data.byteOffset, image.data.byteLength);
    for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
            if ((image.data[(y * image.width + x) * 4 + 3] ?? 0) !== 255 || skip(x, y)) continue;
            const color = view.getUint32((y * image.width + x) * 4);
            counts.set(color, (counts.get(color) ?? 0) + 1);
            pixels += 1;
        }
    }
    let dominantColor = 0;
    let dominantCount = 0;
    for (const [color, count] of counts) {
        if (count > dominantCount) [dominantColor, dominantCount] = [color, count];
    }
    const dominant: ColorStats['dominant'] = [dominantColor >>> 24, (dominantColor >>> 16) & 0xff, (dominantColor >>> 8) & 0xff, dominantColor & 0xff];
    let content = 0;
    for (const [color, count] of counts) {
        const channels = [color >>> 24, (color >>> 16) & 0xff, (color >>> 8) & 0xff, color & 0xff];
        if (Math.max(...channels.map((value, i) => Math.abs(value - (dominant[i] ?? 0)))) > CONTENT_DIFF) content += count;
    }
    return {
        pixels,
        distinctColors: counts.size,
        dominant,
        dominantShare: pixels === 0 ? 1 : dominantCount / pixels,
        contentShare: pixels === 0 ? 0 : content / pixels,
    };
}

export interface PageCapture {
    image: Image;
    window: { width: number; height: number };
    page: Rect;
    size: PageSize;
    colors: ColorStats;
    // 画面の座標 (ポイント) でのページの左上からのずれ。ウィンドウの左上 + これ = ページの (0, 0)
    pageOffsetPt: { x: number; y: number };
}

// ウィンドウを撮って目印で切り抜く。rawFile にウィンドウの画像、file に切り抜いた画像を書く
export function capturePage(windowId: number, options: { file: string; rawFile?: string; blankContentShare?: number }): PageCapture {
    const size = pageSize(windowId);
    const rawFile = options.rawFile ?? options.file.replace(/\.png$/, '.window.png');
    const raw = captureWindow(windowId, rawFile);
    const located = locatePage(raw, size);
    const image = cropImage(raw, located.page.left, located.page.top, located.page.width, located.page.height);
    const shifted = Object.values(located.marks).map((r) => ({ ...r, left: r.left - located.page.left, top: r.top - located.page.top }));
    const colors = colorStats(image, shifted);
    const limit = options.blankContentShare ?? BLANK_CONTENT_SHARE;
    if (colors.contentShare < limit) {
        throw new CropError(
            `ページが空白です (いちばん多い色 rgba(${colors.dominant.join(',')}) と ${CONTENT_DIFF} を超えて違う画素が ${(colors.contentShare * 100).toFixed(3)}%、線は ${(limit * 100).toFixed(2)}%。いちばん多い色の割合 ${(colors.dominantShare * 100).toFixed(3)}%、色の数 ${colors.distinctColors})`,
        );
    }
    mkdirSync(dirname(options.file), { recursive: true });
    writePng(options.file, image);
    return {
        image,
        window: { width: raw.width, height: raw.height },
        page: located.page,
        size,
        colors,
        pageOffsetPt: { x: located.page.left / size.devicePixelRatio, y: located.page.top / size.devicePixelRatio },
    };
}
