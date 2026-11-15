// PNG の読み書き (node:zlib だけで書く。npm の依存を足さないため)。
// 読むのは 8 bit と 16 bit のグレー、グレー + α、RGB、RGBA と 8 bit 以下のパレット (インターレースなし)。どれも RGBA の 8 bit にそろえる。
// screencapture の PNG は iCCP や iDOT のチャンクを持つが、画素の値はそのまま読む (色の変換はしない。比べる 2 枚は同じ撮り方で撮る前提)。
import { readFileSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export interface Image {
    width: number;
    height: number;
    // RGBA の 8 bit を行の順に並べたもの (長さ width * height * 4)
    data: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function createImage(width: number, height: number): Image {
    return { width, height, data: new Uint8Array(width * height * 4) };
}

export function decodePng(buffer: Uint8Array): Image {
    const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    if (bytes.length < 8 || !bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error('PNG の署名がありません');
    let width = 0;
    let height = 0;
    let depth = 0;
    let colorType = -1;
    let palette: Buffer | null = null;
    let transparency: Buffer | null = null;
    const idat: Buffer[] = [];
    let offset = 8;
    while (offset + 8 <= bytes.length) {
        const length = bytes.readUInt32BE(offset);
        const type = bytes.toString('ascii', offset + 4, offset + 8);
        const body = bytes.subarray(offset + 8, offset + 8 + length);
        if (type === 'IHDR') {
            width = body.readUInt32BE(0);
            height = body.readUInt32BE(4);
            depth = body[8] ?? 0;
            colorType = body[9] ?? -1;
            if ((body[12] ?? 0) !== 0) throw new Error('インターレースの PNG は読めません');
        } else if (type === 'PLTE') {
            palette = body;
        } else if (type === 'tRNS') {
            transparency = body;
        } else if (type === 'IDAT') {
            idat.push(body);
        } else if (type === 'IEND') {
            break;
        }
        offset += 12 + length;
    }
    const channels = CHANNELS[colorType];
    if (channels === undefined || width === 0 || height === 0) throw new Error(`読めない PNG です (color type ${colorType}、${width}x${height})`);
    if (colorType === 3 ? depth > 8 : depth !== 8 && depth !== 16) throw new Error(`読めない bit 深度です (${depth})`);
    const raw = inflateSync(Buffer.concat(idat));
    const bitsPerPixel = channels * depth;
    const stride = Math.ceil((width * bitsPerPixel) / 8);
    const bpp = Math.max(1, bitsPerPixel >> 3);
    if (raw.length < height * (stride + 1)) throw new Error('PNG の画素のデータが足りません');
    const rows = unfilter(raw, height, stride, bpp);
    const image = createImage(width, height);
    const out = image.data;
    if (colorType === 6 && depth === 8) {
        out.set(rows);
        return image;
    }
    const wide = depth === 16 ? 2 : 1;
    for (let y = 0; y < height; y += 1) {
        const row = rows.subarray(y * stride, (y + 1) * stride);
        const sample = (index: number): number => row[index * wide] ?? 0;
        for (let x = 0; x < width; x += 1) {
            const o = (y * width + x) * 4;
            if (colorType === 3) {
                const bitOffset = x * depth;
                const byte = row[bitOffset >> 3] ?? 0;
                const index = (byte >> (8 - depth - (bitOffset & 7))) & ((1 << depth) - 1);
                out[o] = palette?.[index * 3] ?? 0;
                out[o + 1] = palette?.[index * 3 + 1] ?? 0;
                out[o + 2] = palette?.[index * 3 + 2] ?? 0;
                out[o + 3] = transparency?.[index] ?? 255;
                continue;
            }
            const base = x * channels;
            if (channels <= 2) {
                const gray = sample(base);
                out[o] = gray;
                out[o + 1] = gray;
                out[o + 2] = gray;
                out[o + 3] = channels === 2 ? sample(base + 1) : 255;
            } else {
                out[o] = sample(base);
                out[o + 1] = sample(base + 1);
                out[o + 2] = sample(base + 2);
                out[o + 3] = channels === 4 ? sample(base + 3) : 255;
            }
        }
    }
    return image;
}

// 行ごとのフィルタ (None、Sub、Up、Average、Paeth) を外す
function unfilter(raw: Buffer, height: number, stride: number, bpp: number): Uint8Array {
    const out = new Uint8Array(height * stride);
    for (let y = 0; y < height; y += 1) {
        const filter = raw[y * (stride + 1)] ?? 0;
        const source = y * (stride + 1) + 1;
        const target = y * stride;
        const previous = target - stride;
        for (let i = 0; i < stride; i += 1) {
            const value = raw[source + i] ?? 0;
            const left = i >= bpp ? (out[target + i - bpp] ?? 0) : 0;
            const up = y > 0 ? (out[previous + i] ?? 0) : 0;
            const upLeft = y > 0 && i >= bpp ? (out[previous + i - bpp] ?? 0) : 0;
            let predicted = 0;
            if (filter === 1) predicted = left;
            else if (filter === 2) predicted = up;
            else if (filter === 3) predicted = (left + up) >> 1;
            else if (filter === 4) predicted = paeth(left, up, upLeft);
            else if (filter !== 0) throw new Error(`知らない PNG のフィルタです (${filter})`);
            out[target + i] = (value + predicted) & 0xff;
        }
    }
    return out;
}

function paeth(a: number, b: number, c: number): number {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    return pb <= pc ? b : c;
}

function chunk(type: string, body: Buffer): Buffer {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
    return Buffer.concat([head, body, crc]);
}

// RGBA の 8 bit で書く。行のフィルタは Sub (左との差) にそろえる
export function encodePng(image: Image): Buffer {
    const { width, height, data } = image;
    const stride = width * 4;
    const raw = Buffer.alloc(height * (stride + 1));
    for (let y = 0; y < height; y += 1) {
        const target = y * (stride + 1);
        raw[target] = 1;
        for (let i = 0; i < stride; i += 1) {
            const value = data[y * stride + i] ?? 0;
            const left = i >= 4 ? (data[y * stride + i - 4] ?? 0) : 0;
            raw[target + 1 + i] = (value - left) & 0xff;
        }
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 6;
    return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

export function readPng(path: string): Image {
    return decodePng(readFileSync(path));
}

export function writePng(path: string, image: Image): void {
    writeFileSync(path, encodePng(image));
}

export function cropImage(image: Image, left: number, top: number, width: number, height: number): Image {
    if (left < 0 || top < 0 || left + width > image.width || top + height > image.height) {
        throw new Error(`切り抜きが画像の外に出ます (${left},${top} ${width}x${height}、画像 ${image.width}x${image.height})`);
    }
    const out = createImage(width, height);
    for (let y = 0; y < height; y += 1) {
        const from = ((top + y) * image.width + left) * 4;
        out.data.set(image.data.subarray(from, from + width * 4), y * width * 4);
    }
    return out;
}
