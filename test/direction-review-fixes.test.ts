// 上から下に chain でつないで縦に 1 列に並んだ見出しと、幅や高さの違う兄弟の矢印キー。
// 列の中では中央の x がそろい、左の辺は文字の幅で決まる。幅の広いノードに引かれず、見えるとおりに上下左右へ動くことを確かめる。
// 矩形は作りもので、上から下の範囲の置き方 (列の中央をそろえる) に合わせて中央の x と幅から作る。
// 実際に描いた図での確かめは e2e/direction-review-fixes.spec.ts
// コメントの数の読み方: 「すき間 40、横のずれ 30、近さ (40 + 60) × 1.5 = 150」。すき間は進む向き、横のずれは直角の向きの、箱と箱のあいだ
import { describe, expect, it } from 'vitest';
import type { Direction, Rect } from '../src/core';
import { nearestTarget, type ArrowKey } from '../src/editor/navigation';

interface Row {
    name: string;
    parent: string | null;
    rect: Rect;
}

// 中央の x、上の辺、幅から矩形を作る
const centered = (cx: number, y: number, width: number): Rect => Object.freeze({ x: cx - width / 2, y, width, height: 20 });

class Sample {
    private readonly names: string[];
    private readonly boxes: ReadonlyMap<number, Rect>;
    private readonly lines: ReadonlyArray<{ source: number; target: number }>;

    // 線は、親から子への線と、chain の線 (前のノードから次のノードへ)
    constructor(rows: readonly Row[], chain: readonly string[] = []) {
        this.names = rows.map((row) => row.name);
        this.boxes = new Map(rows.map((row) => [this.id(row.name), row.rect]));
        this.lines = [
            ...rows.flatMap((row) => (row.parent === null ? [] : [{ source: this.id(row.parent), target: this.id(row.name) }])),
            ...chain.slice(1).map((name, index) => ({ source: this.id(chain[index] ?? ''), target: this.id(name) })),
        ];
    }

    private id(name: string): number {
        const index = this.names.indexOf(name);
        if (index < 0) throw new Error(`「${name}」がない`);
        return index + 1;
    }

    // 矢印キーで来た道のない所から 1 回押したときに選ぶ名前
    press(directions: Direction | { outer: Direction; inner: Direction }, from: string, key: ArrowKey): string | null {
        const { to } = nearestTarget(
            key,
            this.id(from),
            { boxes: this.boxes, lines: this.lines, directions: typeof directions === 'string' ? { outer: directions, inner: directions } : directions, frames: [] },
            [],
        );
        return to === null ? null : (this.names[to - 1] ?? `?${to}`);
    }

    // from から key を、行き先がなくなるまで押したときに順に選ぶ名前
    walk(direction: Direction, from: string, key: ArrowKey): string[] {
        const visited: string[] = [];
        for (let at = this.press(direction, from, key); at !== null && visited.length < this.names.length; at = this.press(direction, at, key)) visited.push(at);
        return visited;
    }
}

const DOWNWARD = ['要件', '設計の詳しい検討と合意', '実装', '公開とお知らせの準備'];

// 新機能 の子 4 つを chain でつないだ上から下の図の置き方。文書の順は画面の順と変えてある
const COLUMN: readonly Row[] = [
    { name: '新機能', parent: null, rect: centered(0, 0, 64) },
    { name: '公開とお知らせの準備', parent: '新機能', rect: centered(0, 240, 176) },
    { name: '設計の詳しい検討と合意', parent: '新機能', rect: centered(0, 120, 192) },
    { name: '実装', parent: '新機能', rect: centered(0, 180, 48) },
    { name: '要件', parent: '新機能', rect: centered(0, 60, 48) },
];

describe('上から下の範囲で縦に 1 列に並ぶ兄弟', () => {
    const column = new Sample(COLUMN, DOWNWARD);

    it('↓ は、線でつながる子が下にいくつあっても、すぐ下の子から 1 つずつ下り、下の端で止まる', () => {
        // どの子も正面。奥の子は、手前の子があるので外れる
        expect(column.walk('TB', '新機能', 'ArrowDown')).toEqual(DOWNWARD);
        expect(column.press('TB', '公開とお知らせの準備', 'ArrowDown')).toBeNull();
    });

    it('↑ は 1 つずつ上って親に着き、上の端で止まる', () => {
        expect(column.walk('TB', '公開とお知らせの準備', 'ArrowUp')).toEqual([...DOWNWARD.slice(0, 3).reverse(), '新機能']);
        expect(column.press('TB', '新機能', 'ArrowUp')).toBeNull();
    });

    it('← と → では、幅の広い兄弟が左右にはみ出していても動かない', () => {
        // 中心がどれも同じ x なので、左右には候補がない
        for (const name of ['新機能', ...DOWNWARD]) {
            expect(column.press('TB', name, 'ArrowLeft'), `${name} ←`).toBeNull();
            expect(column.press('TB', name, 'ArrowRight'), `${name} →`).toBeNull();
        }
    });

    it('座標の計算の誤差で中央の x がわずかにずれても、同じ順に移る', () => {
        const scale = 0.7342;
        const noisy = new Sample(
            COLUMN.map(({ name, parent, rect }) => ({
                name,
                parent,
                // 下のものほど中央が 1e-9 だけ左
                rect: { x: rect.x * scale + 313.7 - (DOWNWARD.indexOf(name) + 1) * 1e-9, y: rect.y * scale + 41.3, width: rect.width * scale, height: rect.height * scale },
            })),
            DOWNWARD,
        );
        expect(noisy.walk('TB', '新機能', 'ArrowDown')).toEqual(DOWNWARD);
        expect(noisy.press('TB', '実装', 'ArrowLeft')).toBeNull();
        expect(noisy.press('TB', '実装', 'ArrowRight')).toBeNull();
    });

    it('列が 2 つあれば、↓ ↑ は同じ列の中を動き、← → で隣の列へ移る', () => {
        const columns = new Sample(
            [
                { name: '計画', parent: null, rect: centered(150, 0, 48) },
                { name: '運用', parent: '計画', rect: centered(150, 60, 48) },
                { name: '設計', parent: '計画', rect: centered(0, 60, 48) },
                { name: '実装の長い名前の見出し', parent: '計画', rect: centered(0, 120, 192) },
            ],
            ['設計', '実装の長い名前の見出し'],
        );
        // 運用 は正面で 40。設計 は線の先でも、すき間 40、横のずれ 102 で 244
        expect(columns.press('TB', '計画', 'ArrowDown')).toBe('運用');
        expect(columns.walk('TB', '設計', 'ArrowDown')).toEqual(['実装の長い名前の見出し']);
        // 設計 は正面で 40。運用 は横のずれ 30 で (40 + 60) × 1.5 = 150。計画 は 運用 が手前にある
        expect(columns.press('TB', '実装の長い名前の見出し', 'ArrowUp')).toBe('設計');
        // 運用 は正面で 102。計画 は横のずれ 40 で (102 + 80) × 1.5 = 273
        expect(columns.press('TB', '設計', 'ArrowRight')).toBe('運用');
        // 設計 は正面で 102。実装の長い名前の見出し はすき間 30、横のずれ 40 で (30 + 80) × 1.5 = 165
        expect(columns.press('TB', '運用', 'ArrowLeft')).toBe('設計');
    });

    it('縦に並ぶ左から右の枠の根は、↓ ↑ で真下と真上の兄弟へ、→ で枠の中の子へ移る。左には行き先がない', () => {
        // 全体が上から下で、設計 と 実装 を左から右の枠で囲み、4 つの見出しを chain でつないだ図の置き方 (枠の根は 要件 と 公開 より幅が広い)
        const framed = new Sample(
            [
                { name: '新機能', parent: null, rect: centered(0, 0, 64) },
                { name: '要件', parent: '新機能', rect: centered(0, 60, 48) },
                { name: '設計', parent: '新機能', rect: centered(0, 155, 116) },
                { name: '画面', parent: '設計', rect: { x: 138, y: 155, width: 116, height: 20 } },
                { name: '実装', parent: '新機能', rect: centered(0, 272, 116) },
                { name: '一覧', parent: '実装', rect: { x: 138, y: 272, width: 116, height: 20 } },
                { name: '公開', parent: '新機能', rect: centered(0, 353, 48) },
            ],
            ['要件', '設計', '実装', '公開'],
        );
        const inFrame = { outer: 'TB', inner: 'LR' } as const;
        expect(framed.press(inFrame, '設計', 'ArrowDown')).toBe('実装');
        expect(framed.press(inFrame, '実装', 'ArrowDown')).toBe('公開');
        expect(framed.press(inFrame, '実装', 'ArrowUp')).toBe('設計');
        expect(framed.press(inFrame, '設計', 'ArrowUp')).toBe('要件');
        expect(framed.press(inFrame, '設計', 'ArrowRight')).toBe('画面');
        expect(framed.press(inFrame, '実装', 'ArrowRight')).toBe('一覧');
        expect(framed.press(inFrame, '設計', 'ArrowLeft')).toBeNull();
        expect(framed.press(inFrame, '実装', 'ArrowLeft')).toBeNull();
    });
});

describe('幅や高さの違う兄弟', () => {
    it('上から下の範囲で左右に並ぶ兄弟は、← → で隣へ 1 つずつ移り、端で止まる。親からの ↓ は正面でいちばん近い子へ移る', () => {
        const row = new Sample([
            { name: '設計', parent: null, rect: centered(200, 0, 48) },
            { name: 'データベースの移行', parent: '設計', rect: { x: 200, y: 56, width: 160, height: 48 } },
            { name: '画面', parent: '設計', rect: { x: 0, y: 60, width: 48, height: 20 } },
            { name: 'API の設計', parent: '設計', rect: { x: 53, y: 64, width: 142, height: 20 } },
        ]);
        // データベースの移行 はすき間 36。API の設計 はすき間 44、画面 はすき間 40 で、どちらも手前に データベースの移行 がある
        expect(row.press('TB', '設計', 'ArrowDown')).toBe('データベースの移行');
        expect(row.walk('TB', '画面', 'ArrowRight')).toEqual(['API の設計', 'データベースの移行']);
        expect(row.walk('TB', 'データベースの移行', 'ArrowLeft')).toEqual(['API の設計', '画面']);
    });

    it('左から右の範囲の兄弟は、左の辺や中央の x が違っても ↓ で上から下の順に移る。親からの → は正面の子へ移る', () => {
        const stacked = new Sample([
            { name: '設計', parent: null, rect: { x: 0, y: 30, width: 48, height: 20 } },
            { name: 'データベースの移行', parent: '設計', rect: { x: 120, y: 60, width: 160, height: 20 } },
            { name: '画面', parent: '設計', rect: { x: 128, y: 0, width: 48, height: 20 } },
            { name: 'API の設計', parent: '設計', rect: { x: 124, y: 30, width: 142, height: 20 } },
        ]);
        // API の設計 は正面で 76。データベースの移行 はすき間 72、横のずれ 10 で 92 (同じ近さとみなすのは 85.6 まで)
        expect(stacked.press('LR', '設計', 'ArrowRight')).toBe('API の設計');
        expect(stacked.walk('LR', '画面', 'ArrowDown')).toEqual(['API の設計', 'データベースの移行']);
    });
});
