// 上から下に chain でつないだ見出しの矢印キー (縦積みと枠ごとの向きの計画、2026-12-23 のレビューの指摘 RA-05)。
// 上から下の範囲の兄弟は、chain でつなぐと縦に 1 列に並ぶ。列の中では中央の x がそろい、左の辺は文字の幅で決まるので、
// 左の辺の順に並べると幅の広い順に移ってしまう。決まり: 兄弟と子を中央の x の順に並べ、同じ列 (中央の x が同じ) なら y の順にする
// (関門の答え 2/13 = b「見えるとおりに従う」、design.md 9 章の「← → 兄弟 (画面の x の順)」)。
// 「守り」と書いたテストは、直す前から通る形 (左右に並ぶ兄弟、左から右の範囲) を押さえる。
// 矩形は作りもので、上から下の範囲の置き方 (列の中央をそろえる) に合わせて中央の x と幅から作る。
// 実際に描いた図での確かめは e2e/direction-review-fixes.spec.ts
import { describe, expect, it } from 'vitest';
import type { Direction, Rect } from '../src/core';
import { arrowTargetAcross, arrowTargetIn, type ArrowKey, type NavigationNode } from '../src/editor/navigation';

interface Row {
    name: string;
    parent: string | null;
    rect: Rect;
}

// 中央の x、上の辺、幅から矩形を作る
const centered = (cx: number, y: number, width: number): Rect => Object.freeze({ x: cx - width / 2, y, width, height: 20 });

class Sample {
    readonly nodes: readonly NavigationNode[];
    readonly rects: ReadonlyMap<number, Rect>;
    private readonly names: string[];

    constructor(rows: readonly Row[]) {
        this.names = rows.map((row) => row.name);
        this.nodes = Object.freeze(rows.map((row) => Object.freeze({ id: this.id(row.name), parent: row.parent === null ? null : this.id(row.parent) })));
        this.rects = new Map(rows.map((row) => [this.id(row.name), row.rect]));
    }

    id(name: string): number {
        const index = this.names.indexOf(name);
        if (index < 0) throw new Error(`「${name}」がない`);
        return index + 1;
    }

    private name(id: number | null): string | null {
        return id === null ? null : (this.names[id - 1] ?? `?${id}`);
    }

    press(direction: Direction, from: string, key: ArrowKey): string | null {
        return this.name(arrowTargetIn(direction, key, this.id(from), this.nodes, this.rects));
    }

    pressAcross(outer: Direction, inner: Direction, from: string, key: ArrowKey): string | null {
        return this.name(arrowTargetAcross({ outer, inner }, key, this.id(from), this.nodes, this.rects));
    }

    // from から key を times 回押したときに順に選ぶ名前
    walk(direction: Direction, from: string, key: ArrowKey, times: number): Array<string | null> {
        const visited: Array<string | null> = [];
        let at: string | null = from;
        for (let i = 0; i < times && at !== null; i += 1) {
            at = this.press(direction, at, key);
            visited.push(at);
        }
        return visited;
    }
}

// レビュー A の再現 (新機能 の子 4 つを chain でつないだ上から下の図) の置き方。文書の順は画面の順と変えてある
const COLUMN = new Sample([
    { name: '新機能', parent: null, rect: centered(0, 0, 64) },
    { name: '公開とお知らせの準備', parent: '新機能', rect: centered(0, 240, 176) },
    { name: '設計の詳しい検討と合意', parent: '新機能', rect: centered(0, 120, 192) },
    { name: '実装', parent: '新機能', rect: centered(0, 180, 48) },
    { name: '要件', parent: '新機能', rect: centered(0, 60, 48) },
]);
const DOWNWARD = ['要件', '設計の詳しい検討と合意', '実装', '公開とお知らせの準備'];

describe('上から下の範囲で縦に 1 列に並ぶ兄弟', () => {
    it('↓ は列のいちばん上の子へ移る (幅のいちばん広い子ではない)', () => {
        expect(COLUMN.press('TB', '新機能', 'ArrowDown')).toBe('要件');
    });

    it('→ は上から下の順に移り、下の端で上へ回る', () => {
        expect(COLUMN.walk('TB', '要件', 'ArrowRight', 4)).toEqual([...DOWNWARD.slice(1), '要件']);
    });

    it('← は下から上の順に移り、上の端で下へ回る', () => {
        expect(COLUMN.walk('TB', '公開とお知らせの準備', 'ArrowLeft', 4)).toEqual([...DOWNWARD.slice(0, 3).reverse(), '公開とお知らせの準備']);
    });

    it('倍率を掛けた座標の計算の誤差で中央の x がわずかにずれても、同じ列として上から下の順に移る', () => {
        const scale = 0.7342;
        const noisy = new Sample(
            DOWNWARD.map((name, index): Row => {
                const rect = COLUMN.rects.get(COLUMN.id(name))!;
                // 下のものほど中央が 1e-9 だけ左
                return { name, parent: '新機能', rect: { x: rect.x * scale + 313.7 - index * 1e-9, y: rect.y * scale + 41.3, width: rect.width * scale, height: rect.height * scale } };
            }).concat({ name: '新機能', parent: null, rect: centered(313.7, 41.3, 47) }),
        );
        expect(noisy.press('TB', '新機能', 'ArrowDown')).toBe('要件');
        expect(noisy.walk('TB', '要件', 'ArrowRight', 4)).toEqual([...DOWNWARD.slice(1), '要件']);
    });

    it('列が 2 つあれば、左の列を上から下へ移ってから右の列へ移る', () => {
        const columns = new Sample([
            { name: '計画', parent: null, rect: centered(150, 0, 48) },
            { name: '運用', parent: '計画', rect: centered(150, 60, 48) },
            { name: '設計', parent: '計画', rect: centered(0, 60, 48) },
            { name: '実装の長い名前の見出し', parent: '計画', rect: centered(0, 120, 192) },
        ]);
        expect(columns.press('TB', '計画', 'ArrowDown')).toBe('設計');
        expect(columns.walk('TB', '設計', 'ArrowRight', 3)).toEqual(['実装の長い名前の見出し', '運用', '設計']);
    });

    it('縦に並ぶ左から右の枠の根では、押し出された後の兄弟のキー ↓ が真下の兄弟へ、← が真上の兄弟へ移る', () => {
        // 全体が上から下で、設計 と 実装 を左から右の枠で囲み、4 つの見出しを chain でつないだ図の置き方 (枠の根は 要件 と 公開 より幅が広い)
        const framed = new Sample([
            { name: '新機能', parent: null, rect: centered(0, 0, 64) },
            { name: '要件', parent: '新機能', rect: centered(0, 60, 48) },
            { name: '設計', parent: '新機能', rect: centered(0, 155, 116) },
            { name: '画面', parent: '設計', rect: { x: 138, y: 155, width: 116, height: 20 } },
            { name: '実装', parent: '新機能', rect: centered(0, 272, 116) },
            { name: '一覧', parent: '実装', rect: { x: 138, y: 272, width: 116, height: 20 } },
            { name: '公開', parent: '新機能', rect: centered(0, 353, 48) },
        ]);
        expect(framed.pressAcross('TB', 'LR', '実装', 'ArrowDown')).toBe('公開');
        expect(framed.pressAcross('TB', 'LR', '実装', 'ArrowLeft')).toBe('設計');
        expect(framed.pressAcross('TB', 'LR', '設計', 'ArrowDown')).toBe('実装');
        expect(framed.pressAcross('TB', 'LR', '設計', 'ArrowLeft')).toBe('要件');
    });
});

describe('守り: 直す前から通る並び', () => {
    it('上から下の範囲で左右に並ぶ兄弟は、幅や高さが違っても左から右の順に移る', () => {
        const row = new Sample([
            { name: '設計', parent: null, rect: centered(200, 0, 48) },
            { name: 'データベースの移行', parent: '設計', rect: { x: 200, y: 56, width: 160, height: 48 } },
            { name: '画面', parent: '設計', rect: { x: 0, y: 60, width: 48, height: 20 } },
            { name: 'API の設計', parent: '設計', rect: { x: 53, y: 64, width: 142, height: 20 } },
        ]);
        expect(row.press('TB', '設計', 'ArrowDown')).toBe('画面');
        expect(row.walk('TB', '画面', 'ArrowRight', 3)).toEqual(['API の設計', 'データベースの移行', '画面']);
        expect(row.walk('TB', '画面', 'ArrowLeft', 3)).toEqual(['データベースの移行', 'API の設計', '画面']);
    });

    it('左から右の範囲の兄弟は、左の辺や中央の x が違っても上から下の順に移る', () => {
        const stacked = new Sample([
            { name: '設計', parent: null, rect: { x: 0, y: 30, width: 48, height: 20 } },
            { name: 'データベースの移行', parent: '設計', rect: { x: 120, y: 60, width: 160, height: 20 } },
            { name: '画面', parent: '設計', rect: { x: 128, y: 0, width: 48, height: 20 } },
            { name: 'API の設計', parent: '設計', rect: { x: 124, y: 30, width: 142, height: 20 } },
        ]);
        expect(stacked.press('LR', '設計', 'ArrowRight')).toBe('画面');
        expect(stacked.walk('LR', '画面', 'ArrowDown', 3)).toEqual(['API の設計', 'データベースの移行', '画面']);
    });
});
