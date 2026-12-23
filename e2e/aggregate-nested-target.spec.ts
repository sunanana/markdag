// join の行き先の上の見出しも join の行き先のとき (2026-12-24、design.md 8.6 の 7)、描いた線の形の確かめ。
// 決まり:
//   行き先は上の見出しの下に残り、親子の線は後ろへ戻らない
//   集約点から行き先への 1 本は、間にある見出しの文字、下線、開閉の丸、見出しへ入る矢じりのどれにもかからない
//   左から右は、見出しの手前で行き先の下線の高さへ移ってまっすぐ入る。その高さに見出しがいるときは見出しのすぐ下を通る
//   枝を開け閉めして動き終えた形は、初めからその形で描いた図と同じ
// 配置の側は crates/markdag-core/tests/aggregate_nested_target.rs。先に npm run build
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1400, height: 1000 };
const STEP = 0.5;
const TOL = 0.5;
// 開閉の丸の半径と、線がその中を通るとみる余裕
const FOLD_RADIUS = 6;
// 矢じりの長さと、矢じりのある線の先が行き先の手前で止まる幅
const ARROW_REACH = 15;

type Point = [number, number];
interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
interface Drawn {
    nodes: Record<string, Box>;
    folds: Record<string, Point>;
    trees: Record<string, Point[]>;
    trunks: Record<string, Point[]>;
}

interface Shape {
    direction?: 'LR' | 'TB';
    frame?: 'LR' | 'TB' | 'same' | 'none';
    joins: string[];
    children: string[];
}

function source({ direction, frame = 'same', joins, children }: Shape): string {
    return [
        '---',
        'markdag:',
        ...(direction ? [`    direction: ${direction}`] : []),
        '    relations:',
        '        join:',
        ...joins.map((join) => `            - ${join}`),
        ...(frame === 'none' ? [] : ['    groups:', '        design:', '            label: 設計チーム', '            color: "#3B7DD8"', '            boundary: true', ...(frame === 'same' ? [] : [`            direction: ${frame}`])]),
        '---',
        '',
        '# 新機能',
        '',
        `## 設計${frame === 'none' ? '' : ' %design'}`,
        '- 画面設計',
        '- API設計',
        '',
        '## 実装',
        ...children,
        '',
    ].join('\n');
}

const BOTH = ['設計/* --> 実装', '設計/* --> 実装/統合'];
const LAST = ['- 一覧', '- 統合', '    - 確認'];
const MIDDLE = [...LAST, '- 登録'];
const FIRST = ['- 統合', '    - 確認', '- 一覧', '- 登録'];

async function open(page: Page): Promise<string[]> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize(VIEWPORT);
    await page.setContent(`<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`);
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(() => (window as any).markdag.init());
    return errors;
}

async function render(page: Page, text: string, animate = false): Promise<void> {
    await page.evaluate(
        async ({ text, animate }) => {
            const w = window as any;
            w.__d?.destroy();
            w.__d = w.markdag.render(document.getElementById('a'), text, { animate, theme: 'dark', onLayout: (snapshot: unknown) => (w.__snapshot = snapshot) });
            await document.fonts.ready;
            await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        },
        { text, animate },
    );
}

async function measure(page: Page): Promise<Drawn> {
    return page.evaluate((step) => {
        const w = window as any;
        const root = document.getElementById('a')!;
        const labelOf = (id: number): string => w.__d.view.nodes.find((node: any) => node.id === id).refText;
        const out: Drawn = { nodes: {}, folds: {}, trees: {}, trunks: {} };
        // foldOffset は画面の長さなので、図の座標に戻す
        const { k } = w.__d.view.getTransform();
        for (const [id, rect] of w.__snapshot.rects as Map<number, { x: number; y: number; width: number; height: number }>) {
            if (rect.width > 0) out.nodes[labelOf(id)] = { left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height };
            const fold = w.__d.view.foldOffset(id);
            if (fold && rect.width > 0) out.folds[labelOf(id)] = [rect.x + fold.x / k, rect.y + fold.y / k];
        }
        for (const path of root.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')) {
            if (!path.getAttribute('d')) continue;
            const length = path.getTotalLength();
            const points = Array.from({ length: Math.ceil(length / step) + 1 }, (_, index): [number, number] => {
                const point = path.getPointAtLength(Math.min(length, index * step));
                return [point.x, point.y];
            });
            const tree = /^tree:([0-9]+)>([0-9]+)$/.exec(path.dataset.key!);
            const trunk = /^aggregate:.*>([0-9]+)$/.exec(path.dataset.key!);
            if (tree) out.trees[`${labelOf(Number(tree[1]))} → ${labelOf(Number(tree[2]))}`] = points;
            if (trunk) out.trunks[labelOf(Number(trunk[1]))] = points;
        }
        return out;
    }, STEP);
}

const inside = ([x, y]: Point, box: Box): boolean => x > box.left + TOL && x < box.right - TOL && y > box.top + TOL && y < box.bottom - TOL;

// 1 本が、行き先のほかのノードの文字を通らず、間の見出しの下線に沿わず、開閉の丸と、見出しへ入る矢じりにもかからない
function expectClear(drawn: Drawn, target: string, headings: string[], axis: 0 | 1): void {
    const points = drawn.trunks[target]!;
    expect(points, `集約点 → ${target} の 1 本`).toBeDefined();
    for (const [label, box] of Object.entries(drawn.nodes)) {
        expect(points.filter((point) => inside(point, box)).length * STEP, `集約点 → ${target} の 1 本が「${label}」の文字を通る長さ`).toBe(0);
    }
    for (const heading of headings) {
        const box = drawn.nodes[heading]!;
        const along = points.filter(([x, y]) => x > box.left && x < box.right && Math.abs(y - box.bottom) < 2);
        expect(along.length * STEP, `「${heading}」の下線に重なる長さ`).toBe(0);
        const fold = drawn.folds[heading]!;
        expect(fold, `「${heading}」の開閉の丸`).toBeDefined();
        const near = Math.min(...points.map(([x, y]) => Math.hypot(x - fold[0], y - fold[1])));
        expect(near, `「${heading}」の開閉の丸の中心からの距離`).toBeGreaterThan(FOLD_RADIUS - TOL);
        // 矢じりは見出しへ入る線の先の、長さ 11、幅 11 ほどの三角
        const tip = drawn.trunks[heading]?.at(-1);
        if (!tip) continue;
        const across = points.filter((point) => point[axis] > tip[axis] - ARROW_REACH + 4 && point[axis] < tip[axis] && Math.abs(point[1 - axis]! - tip[1 - axis]!) < 5.5);
        expect(across.length * STEP, `「${heading}」へ入る矢じりにかかる長さ`).toBe(0);
    }
}

// 子が親の先にいて、親子の線が後ろへ戻らない (axis は進む向き。0 は左から右、1 は上から下)
function expectForward(drawn: Drawn, parent: string, child: string, axis: 0 | 1): void {
    const [from, to] = [drawn.nodes[parent]!, drawn.nodes[child]!];
    if (axis === 0) expect(to.left, `「${child}」は「${parent}」の右`).toBeGreaterThan(from.right);
    else expect(to.top, `「${child}」は「${parent}」の下`).toBeGreaterThan(from.bottom);
    const line = drawn.trees[`${parent} → ${child}`]!;
    const back = line.slice(1).filter((point, index) => point[axis] < line[index]![axis] - 0.01);
    expect(back.length, `${parent} → ${child} の線が後ろへ戻る点`).toBe(0);
}

const CASES: Array<{ name: string; shape: Shape; axis: 0 | 1 }> = [
    { name: '左から右', shape: { direction: 'LR', joins: BOTH, children: LAST }, axis: 0 },
    { name: '上から下', shape: { direction: 'TB', joins: BOTH, children: LAST }, axis: 1 },
    { name: 'direction なし', shape: { joins: BOTH, children: LAST }, axis: 0 },
    { name: '左から右、枠の中は上から下', shape: { direction: 'LR', frame: 'TB', joins: BOTH, children: LAST }, axis: 0 },
    { name: '上から下、枠の中は左から右', shape: { direction: 'TB', frame: 'LR', joins: BOTH, children: LAST }, axis: 1 },
    { name: '左から右、枠なし', shape: { direction: 'LR', frame: 'none', joins: BOTH, children: LAST }, axis: 0 },
    { name: '左から右、行き先が見出しと同じ高さ', shape: { direction: 'LR', joins: BOTH, children: MIDDLE }, axis: 0 },
    { name: '左から右、枠の中は上から下、行き先が見出しと同じ高さ', shape: { direction: 'LR', frame: 'TB', joins: BOTH, children: MIDDLE }, axis: 0 },
    { name: '左から右、行き先が見出しより上', shape: { direction: 'LR', joins: BOTH, children: FIRST }, axis: 0 },
    { name: '上から下、行き先が左の端', shape: { direction: 'TB', joins: BOTH, children: FIRST }, axis: 1 },
];

test.describe('@frames @layout-direction 上の見出しも join の行き先のとき', () => {
    for (const { name, shape, axis } of CASES) {
        test(`${name}: 行き先は見出しの先に残り、線は見出しにかからない`, async ({ page }) => {
            const errors = await open(page);
            await render(page, source(shape));
            const drawn = await measure(page);
            expectForward(drawn, '実装', '統合', axis);
            expectClear(drawn, '統合', ['実装'], axis);
            expect(errors).toEqual([]);
        });
    }

    for (const [direction, axis] of [
        ['LR', 0],
        ['TB', 1],
    ] as const) {
        test(`${direction}: 2 段上の見出しが行き先でも、間の見出しのどれにもかからない`, async ({ page }) => {
            const errors = await open(page);
            await render(page, source({ direction, joins: [BOTH[0]!, '設計/* --> 実装/統合/確認'], children: LAST }));
            const drawn = await measure(page);
            expectForward(drawn, '実装', '統合', axis);
            expectForward(drawn, '統合', '確認', axis);
            expectClear(drawn, '確認', ['実装', '統合'], axis);
            expect(errors).toEqual([]);
        });

        test(`${direction}: 枝を閉じて開いたあとも、初めから描いた形と同じ`, async ({ page }) => {
            const errors = await open(page);
            const text = source({ direction, joins: BOTH, children: MIDDLE });
            await render(page, text);
            const before = await measure(page);
            await render(page, text, true);
            for (const folded of [true, false]) {
                await page.evaluate((folded) => {
                    const { view } = (window as any).__d;
                    const id = view.nodes.find((node: any) => node.refText === '統合').id;
                    view.setFolded(folded ? [id] : []);
                }, folded);
                await page.waitForTimeout(600);
            }
            const after = await measure(page);
            for (const key of Object.keys(before.trunks)) {
                const [a, b] = [before.trunks[key]!, after.trunks[key]!];
                expect(b.length, `集約点 → ${key} の 1 本の長さ`).toBe(a.length);
                expect(Math.max(...a.map(([x, y], index) => Math.hypot(x - b[index]![0], y - b[index]![1]))), `集約点 → ${key} の 1 本のずれ`).toBeLessThan(0.1);
            }
            expect(errors).toEqual([]);
        });
    }
});
