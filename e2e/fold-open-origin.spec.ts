// 開閉の動きの最初と途中のこまを見る (縦積みと枠ごとの向きの計画)。動きの途中にだけ見えるものなので、描いて止まった形を見るほかの spec と受け入れの例では見ていない。
//   新しく出るノードの出どころ (design.md 7.4、scope.md の U9 と「作った図を見る 15/18」): 親のいる範囲が上から下なら開閉の丸の下の端
//     (ノードの矩形の中心がそこに来る)、左から右なら今のまま親の右下 (ノードの下線の左の端がそこに来る)。親の範囲の向きで決め、図全体の向きでは決めない
//   集約 (design.md 8.3、15.6): 動きの途中も集約点が線から離れず、元の項目を囲む枠の中にある。集約ができる・消えるときは、動きの始めに丸と集約点から行き先への 1 本を足す・外し、
//     元の項目からの線の要素は作り直さない
// 位置は図の座標 (下線、開閉の丸、線、枠の属性) で比べる。ノードの高さは onLayout の配置から読む (動きの間は変わらない)。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る (e2e/aggregate-source-avoid.spec.ts と同じ開き方)。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1800, height: 1100 };
// 動きの最初のこまの位置と、線の端と集約点の許容 (図の座標)
const TOL = 1;

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 実装 だけを閉じて開き始める。whole は図全体の向き、frame は 実装 を囲む枠の向き (null なら枠なし)
const origin = (whole: 'TB' | 'LR', frame: 'TB' | 'LR' | null): string =>
    md([
        '---',
        'title: 枝を開く',
        'markdag:',
        `    direction: ${whole}`,
        ...(frame === null ? [] : ['    groups:', '        build:', '            label: 開発チーム', '            boundary: true', `            direction: ${frame}`]),
        '---',
        '',
        '# 新機能',
        '',
        '## 要件',
        '',
        `## 実装 <!-- markdag: fold -->${frame === null ? '' : ' %build'}`,
        '### フロント',
        '### バック',
        '',
        '## 公開',
    ]);

// フロントエンド を閉じると元の項目が 1 つにまとまって集約が消える (計画の確認用の見本 u9-fold-aggregate の写し)
const FOLD_AGGREGATE = md([
    '---',
    'title: 折りたたみで集約が消える',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 実装/* --> 検証',
    '    groups:',
    '        build:',
    '            label: 開発チーム',
    '            color: "#8A5FC2"',
    '            boundary: true',
    '---',
    '',
    '# 新機能',
    '',
    '## 実装 %build',
    '### フロントエンド',
    '- 一覧画面',
    '- 登録画面',
    '',
    '## 検証',
]);

// 集約の元の項目の 1 つ (画面設計) に子があり、閉じても集約は残る。枠の中は左から右、外は上から下
const KEPT_AGGREGATE = md([
    '---',
    'title: 閉じても集約が残る',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/画面設計 & 設計/API設計 --> 実装',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            boundary: true',
    '            direction: LR',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面設計',
    '- 一覧画面',
    '- 登録画面',
    '### API設計',
    '',
    '## 実装',
]);

interface Origin {
    // 親の下線の左右の端と高さ、開閉の丸
    parent: { left: number; right: number; y: number; circle: { x: number; bottom: number } };
    // 動きの最初のこまの、新しく出たノードの下線の左右の端と高さ、矩形の中央の y
    children: Array<{ label: string; left: number; right: number; y: number; middle: number }>;
}

interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

interface Frame {
    // 集約点の丸の中心と、集約点から行き先への 1 本の始点 (集約のキーごと)
    points: Array<[number, number]>;
    trunks: Array<[number, number]>;
    // 元の項目から集約点への線の終点
    ends: Array<[number, number]>;
    // 始める前と同じ要素のままの、元の項目からの線の数
    kept: number;
    // 枠の矩形 (グループの id ごと)
    boxes: Record<string, Box>;
}

async function render(page: Page, source: string): Promise<void> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    await page.setViewportSize(VIEWPORT);
    await page.setContent(
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`,
    );
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(async (source) => {
        const w = window as any;
        await w.markdag.init();
        w.__d = w.markdag.render(document.getElementById('a'), source, { animate: true, theme: 'dark', onLayout: (snapshot: unknown) => (w.__snapshot = snapshot) });
        await document.fonts.ready;
        w.__idOf = (label: string): number => w.__d.view.nodes.find((node: any) => node.refText === label).id;
        w.__press = (label: string): void => {
            document.querySelector(`#a circle.mdag-fold[data-id="${w.__idOf(label)}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        };
    }, source);
    await still(page);
}

// 線と丸の形が 300ms 変わらなくなるまで待つ (開閉の動きが終わる)
async function still(page: Page): Promise<void> {
    await page.evaluate(async () => {
        const shape = (): string => [...document.querySelectorAll('#a path.mdag-edge, #a line.mdag-underline, #a rect.mdag-frame')].map((item) => ['d', 'x1', 'x2', 'y1', 'x', 'y', 'width', 'height'].map((name) => item.getAttribute(name)).join()).join('|');
        let last = shape();
        let since = performance.now();
        while (performance.now() - since < 300) {
            await new Promise((done) => requestAnimationFrame(done));
            const now = shape();
            if (now !== last) {
                last = now;
                since = performance.now();
            }
        }
    });
}

// parent の開閉の丸を押し、children が現れた最初のこまを測る
async function openAndMeasure(page: Page, parent: string, children: string[]): Promise<Origin> {
    return page.evaluate(
        async ({ parent, children }) => {
            const w = window as any;
            const lineOf = (label: string): SVGLineElement | null => document.querySelector(`#a line.mdag-underline[data-id="${w.__idOf(label)}"]`);
            if (children.some((label) => lineOf(label))) throw new Error('子が初めから見えている');
            w.__press(parent);
            for (let tries = 0; tries < 20 && !lineOf(children[0]!); tries += 1) await new Promise((done) => requestAnimationFrame(done));
            const number = (item: Element, name: string): number => Number(item.getAttribute(name));
            const ends = (label: string) => {
                const line = lineOf(label);
                if (!line) throw new Error(`${label} の下線がない`);
                return { left: number(line, 'x1'), right: number(line, 'x2'), y: number(line, 'y1') };
            };
            const circle = document.querySelector(`#a circle.mdag-fold[data-id="${w.__idOf(parent)}"]`)!;
            return {
                parent: { ...ends(parent), circle: { x: number(circle, 'cx'), bottom: number(circle, 'cy') + number(circle, 'r') } },
                children: children.map((label) => {
                    const line = ends(label);
                    return { label, ...line, middle: line.y - w.__snapshot.rects.get(w.__idOf(label)).height / 2 };
                }),
            };
        },
        { parent, children },
    );
}

// label の開閉の丸を押し、動き終わるまでの各こまを測る。先頭は押した直後のこま
async function pressAndFollow(page: Page, label: string): Promise<Frame[]> {
    return page.evaluate(async (label) => {
        const w = window as any;
        const root = document.getElementById('a')!;
        const joins = (): SVGPathElement[] => [...root.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key^="join:"]')].filter((path) => path.getAttribute('d'));
        const before = new Set(joins());
        const pair = (point: DOMPoint): [number, number] => [point.x, point.y];
        const read = () => ({
            points: [...root.querySelectorAll('circle.mdag-aggregate-point')].map((circle): [number, number] => [Number(circle.getAttribute('cx')), Number(circle.getAttribute('cy'))]),
            trunks: [...root.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key^="aggregate:"]')].map((path) => pair(path.getPointAtLength(0))),
            ends: joins().map((path) => pair(path.getPointAtLength(path.getTotalLength()))),
            kept: joins().filter((path) => before.has(path)).length,
            boxes: Object.fromEntries(
                [...root.querySelectorAll<SVGRectElement>('rect.mdag-frame')].map((rect) => {
                    const [left, top, width, height] = ['x', 'y', 'width', 'height'].map((name) => Number(rect.getAttribute(name))) as [number, number, number, number];
                    return [rect.dataset.group ?? '', { left, top, right: left + width, bottom: top + height }];
                }),
            ),
        });
        w.__press(label);
        const frames = [read()];
        const started = performance.now();
        // 動きは 350ms。終わったあとのこまも少し入れる
        while (performance.now() - started < 600) {
            await new Promise((done) => requestAnimationFrame(done));
            frames.push(read());
        }
        return frames;
    }, label);
}

const near = (a: [number, number], b: [number, number]): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOL;

// 上から下の親: どの子の矩形の中心も、親の開閉の丸の下の端にある
function expectFromFoldBottom({ parent, children }: Origin): void {
    expect(Math.abs(parent.circle.x - (parent.left + parent.right) / 2), '前提: 親の開閉の丸は下線の中央').toBeLessThanOrEqual(TOL);
    for (const child of children) {
        expect(Math.abs((child.left + child.right) / 2 - parent.circle.x), `${child.label} の中央の x = 丸の中央`).toBeLessThanOrEqual(TOL);
        expect(Math.abs(child.middle - parent.circle.bottom), `${child.label} の中央の y = 丸の下の端`).toBeLessThanOrEqual(TOL);
    }
}

// 左から右の親: どの子の下線の左の端も、親の下線の右の端にある
function expectFromUnderlineRight({ parent, children }: Origin): void {
    for (const child of children) {
        expect(Math.abs(child.left - parent.right), `${child.label} の下線の左の端の x = 親の下線の右の端`).toBeLessThanOrEqual(TOL);
        expect(Math.abs(child.y - parent.y), `${child.label} の下線の高さ = 親の下線の高さ`).toBeLessThanOrEqual(TOL);
    }
}

test.describe('新しく出るノードの出どころ @frames', () => {
    const cases = [
        { name: '全体が上から下の図', source: origin('TB', null), check: expectFromFoldBottom, from: '親の開閉の丸の下の端' },
        { name: '左から右の図の中の、上から下の枠', source: origin('LR', 'TB'), check: expectFromFoldBottom, from: '親の開閉の丸の下の端' },
        { name: '全体が左から右の図', source: origin('LR', null), check: expectFromUnderlineRight, from: '親の下線の右の端' },
        { name: '上から下の図の中の、左から右の枠', source: origin('TB', 'LR'), check: expectFromUnderlineRight, from: '親の下線の右の端' },
    ];
    for (const item of cases) {
        test(`@frames ${item.name}: 枝を開いた最初のこまで、子が${item.from}から出る`, async ({ page }) => {
            await render(page, item.source);
            item.check(await openAndMeasure(page, '実装', ['フロント', 'バック']));
        });
    }
});

test.describe('開閉の動きの途中の集約 @frames', () => {
    // 各こまで、集約点の丸の中心と、集約点から行き先への 1 本の始点と、元の項目からの線の終点が同じ点にある
    const expectJoined = (frames: Frame[]): void => {
        for (const [index, frame] of frames.entries()) {
            if (frame.points.length === 0) continue;
            const point = frame.points[0]!;
            expect(frame.trunks.every((start) => near(start, point)), `${index} こまめ: 1 本の始点 ${JSON.stringify(frame.trunks)} が集約点 ${JSON.stringify(point)}`).toBe(true);
            expect(frame.ends.length, `${index} こまめ: 元の項目からの線がある`).toBeGreaterThan(0);
            expect(frame.ends.every((end) => near(end, point)), `${index} こまめ: 線の終点 ${JSON.stringify(frame.ends)} が集約点 ${JSON.stringify(point)}`).toBe(true);
        }
    };
    // 動いていたことの前提: 最初のこまと最後のこまで集約点が動いた
    const travelled = (frames: Frame[]): number => Math.hypot(frames[0]!.points[0]![0] - frames.at(-1)!.points[0]![0], frames[0]!.points[0]![1] - frames.at(-1)!.points[0]![1]);

    test('@frames 閉じても集約が残る枝を閉じて開く間、どのこまでも線の端が集約点から離れず、集約点が枠の中にある', async ({ page }) => {
        await render(page, KEPT_AGGREGATE);
        for (const what of ['閉じる', '開く']) {
            const frames = await pressAndFollow(page, '画面設計');
            expect(frames.length, `${what}: 途中のこまを測った`).toBeGreaterThan(5);
            expect(frames.every((frame) => frame.points.length === 1 && frame.trunks.length === 1), `${what}: 集約はずっと 1 つ`).toBe(true);
            expect(travelled(frames), `${what}: 集約点が動いた`).toBeGreaterThan(5);
            expectJoined(frames);
            for (const [index, { points, boxes }] of frames.entries()) {
                const [[x, y], box] = [points[0]!, boxes.design!];
                expect(x > box.left && x < box.right && y > box.top && y < box.bottom, `${what} ${index} こまめ: 集約点 (${x}, ${y}) が設計チームの枠 ${JSON.stringify(box)} の中`).toBe(true);
            }
            await still(page);
        }
    });

    test('@frames 集約の元の項目の親を閉じると、動きの始めに集約点と 1 本が消え、開くと動きの始めに現れて線の端に付く', async ({ page }) => {
        await render(page, FOLD_AGGREGATE);
        const closing = await pressAndFollow(page, 'フロントエンド');
        expect(closing.map((frame) => [frame.points.length, frame.trunks.length]), '閉じる: 最初のこまから集約がない').toEqual(closing.map(() => [0, 0]));
        await still(page);
        const opening = await pressAndFollow(page, 'フロントエンド');
        expect(opening.map((frame) => [frame.points.length, frame.trunks.length]), '開く: 最初のこまから集約が 1 つ').toEqual(opening.map(() => [1, 1]));
        expectJoined(opening);
    });

    test('@frames 閉じても集約が残る枝では、動きの間に元の項目からの線の要素を作り直さない', async ({ page }) => {
        await render(page, KEPT_AGGREGATE);
        const frames = await pressAndFollow(page, '画面設計');
        expect(frames.map((frame) => frame.kept)).toEqual(frames.map(() => 2));
    });
});
