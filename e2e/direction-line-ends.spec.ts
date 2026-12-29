// 向きつきの図で、線の端と曲線の向き、矢じりの手前の空き、開閉の丸、枠のラベルのずらしを見る (縦積みと枠ごとの向きの計画)。
// 受け入れの例は「どの辺の中央か」を 8px の幅で見るので、ここでは決まりの数のとおりかを見る。
//   線 (design.md 7.1、7.2): 上から下の線は、始点の出る点から真下へ出て、終点の上の辺の中央へ真上から入る。矢じりの付く線は上の辺の ARROW_GAP 上で止まり、
//     木の線 (矢じりなし) は上の辺まで引く。左から右の線は下線の右の端から左の端へ、両端とも真横で、空きを足さない。
//     木の線は下線の高さに、矢じりの付く線は題の高さに入る
//   開閉の丸 (design.md 7.3 と「作った図を見る」のあとの直す 1): 上から下の範囲は下線の中央の、丸の半径の 0.7 倍だけ下。線は丸の下の端から出る
//     (丸のない親は下線の中央から)。閉じた枝も同じ。左から右の範囲は下線の右の端
//   枠のラベル (design.md 7.5、7.6 の 1): 上から入る線が当たるラベルは、ラベルの行の中のその線のいちばん右から LABEL_LINE_MARGIN 右に始まる。
//     当たらないラベルは枠の左上のまま。
//     ずらしたラベルの右の端まで図の範囲 (contentBounds) に入る
// 線が文字を避けて曲がる形は e2e/edge-text-avoid.spec.ts、集約の線は e2e/aggregate-source-avoid.spec.ts が見る。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { installInkBounds, type InkWindow } from './ink-bounds';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1800, height: 1100 };
const TOL = 0.5;
const ARROW_GAP = 4;
// 左から右へ入る矢印の、終点の上の辺からの高さ (題の 1 行目の真ん中)
const TITLE_MIDDLE = 10;
const FOLD_RADIUS = 6;
// 上から下の範囲で開閉の丸の中心を下線から下げる量
const FOLD_HANG = FOLD_RADIUS * 0.7;
// 枠のラベルの、枠の左の辺からの距離と、線からの距離
const LABEL_INSET = 6;
const LABEL_LINE_MARGIN = 5;
// 端の接線の、向きに直角なずれの上限
const TANGENT_OFF = 1e-6;
// ラベルの行の中の線の x を調べる、線に沿った間隔
const STEP = 0.25;

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 上から下の図の中に左から右の枠 (開発チーム)。要件 と 公開 は子がなく、設計 は子がある
const MIXED = md([
    '---',
    'title: 線の端',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        depends:',
    '            - 要件 --> 設計',
    '            - 設計 --> 実装',
    '        chain:',
    '            - フロント --> バック',
    '    groups:',
    '        build:',
    '            label: 開発チーム',
    '            boundary: true',
    '            direction: LR',
    '---',
    '',
    '# 新機能',
    '',
    '## 要件',
    '',
    '## 設計',
    '### 画面',
    '### API',
    '',
    '## 実装 %build',
    '### フロント',
    '### バック',
    '### 通知',
]);

const LONG_LABEL = '実装とテストと公開までを続けて受け持つチーム';

// 枠のラベルが、上から入る線に当たる枠 (開発チーム。ラベルは枠より長い) が図の右の端にある
const LABEL_HIT = md(['---', 'title: 長いラベル', 'markdag:', '    direction: TB', '    groups:', '        build:', `            label: ${LONG_LABEL}`, '            boundary: true', '---', '', '# 新機能', '', '## 設計', '## 実装 %build']);

// 左から右の図の中の上から下の枠。線は枠の左から入り、ラベルの行を通らない
const LABEL_CLEAR = md([
    '---',
    'title: ラベルに当たらない枠',
    'markdag:',
    '    direction: LR',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            boundary: true',
    '            direction: TB',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面',
    '### API',
    '',
    '## 実装',
]);

interface Line {
    // 両端と、端の接線の先の点 (path の最初と最後の区間の制御点。直線なら向こうの端)
    start: [number, number];
    afterStart: [number, number];
    beforeEnd: [number, number];
    end: [number, number];
    arrow: boolean;
    // 線に沿った点
    track: Array<[number, number]>;
}

interface Drawn {
    lines: Record<string, Line>;
    nodes: Record<string, { left: number; right: number; center: number; top: number; bottom: number; direction: string }>;
    folds: Record<string, { x: number; y: number; r: number }>;
    frames: Record<string, { left: number; right: number; label: { left: number; right: number; top: number; bottom: number } }>;
    boundsRight: number;
}

async function draw(page: Page, source: string, fold: string[] = []): Promise<Drawn> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    await page.setViewportSize(VIEWPORT);
    await page.setContent(
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`,
    );
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(installInkBounds);
    return page.evaluate(
        async ({ source, fold, step }) => {
            const w = window as any;
            const settle = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
            await w.markdag.init();
            const root = document.getElementById('a')!;
            let snapshot: any = null;
            const { view } = w.markdag.render(root, source, { animate: false, theme: 'dark', onLayout: (value: unknown) => (snapshot = value) });
            await document.fonts.ready;
            const nameOf = (id: number | string): string => view.nodes.find((node: any) => node.id === Number(id)).refText;
            if (fold.length > 0) view.setFolded(fold.map((label) => view.nodes.find((node: any) => node.refText === label).id));
            await settle();
            const number = (item: Element, name: string): number => Number(item.getAttribute(name));
            const lines: Record<string, any> = {};
            for (const path of root.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')) {
                const [, kind, source, target] = /^([a-z]+):([0-9]+)>([0-9]+)$/.exec(path.dataset.key!)!;
                const numbers = path.getAttribute('d')!.match(/-?[0-9.]+(?:e-?[0-9]+)?/g)!.map(Number);
                const pair = (at: number): [number, number] => [numbers.at(at)!, numbers.at(at + 1)!];
                const length = path.getTotalLength();
                const track = Array.from({ length: Math.ceil(length / step) + 1 }, (_, index): [number, number] => {
                    const point = path.getPointAtLength(Math.min(length, index * step));
                    return [point.x, point.y];
                });
                lines[`${kind}: ${nameOf(source!)} → ${nameOf(target!)}`] = { start: pair(0), afterStart: pair(2), beforeEnd: pair(-4), end: [numbers.at(-2)!, numbers.at(-1)!], arrow: path.hasAttribute('marker-end'), track };
            }
            const rects = [...snapshot.rects].filter(([, rect]: any) => rect.width > 0 && rect.height > 0);
            const nodes = Object.fromEntries(
                rects.map(([id, rect]: any) => [nameOf(id), { left: rect.x, right: rect.x + rect.width, center: rect.x + rect.width / 2, top: rect.y, bottom: rect.y + rect.height, direction: view.nodeDirection(id) }]),
            );
            const folds = Object.fromEntries([...root.querySelectorAll<SVGElement>('circle.mdag-fold')].map((circle) => [nameOf(circle.dataset.id!), { x: number(circle, 'cx'), y: number(circle, 'cy'), r: number(circle, 'r') }]));
            const frames = Object.fromEntries(
                [...root.querySelectorAll<SVGRectElement>('rect.mdag-frame')].map((rect) => {
                    const label = root.querySelector<SVGTextElement>(`text.mdag-frame-label[data-group="${rect.dataset.group}"]`)!;
                    const left = number(rect, 'x');
                    return [label.textContent!, { left, right: left + number(rect, 'width'), label: (window as unknown as InkWindow).inkBounds.textInDiagram(label) }];
                }),
            );
            const bounds = view.contentBounds();
            return { lines, nodes, folds, frames, boundsRight: bounds.x + bounds.width };
        },
        { source, fold, step: STEP },
    );
}

const lineOf = (drawn: Drawn, name: string): Line => {
    const line = drawn.lines[name];
    if (!line) throw new Error(`「${name}」の線がない: ${Object.keys(drawn.lines).join('、')}`);
    return line;
};

function expectPoint(actual: [number, number], [x, y]: [number, number], what: string): void {
    expect(Math.abs(actual[0] - x), `${what} の x: ${actual[0]} と ${x}`).toBeLessThanOrEqual(TOL);
    expect(Math.abs(actual[1] - y), `${what} の y: ${actual[1]} と ${y}`).toBeLessThanOrEqual(TOL);
}

// 上から下の線: 出る点 (丸のあるノードは丸の下の端、ないノードは下線の中央) から真下へ出て、上の辺の中央へ真上から入る
function expectTopDown(drawn: Drawn, name: string, gap: number): void {
    const line = lineOf(drawn, name);
    const [from, to] = name.replace(/^[a-z]+: /, '').split(' → ') as [string, string];
    const [source, target] = [drawn.nodes[from]!, drawn.nodes[to]!];
    const fold = drawn.folds[from];
    expectPoint(line.start, [source.center, source.bottom + (fold ? FOLD_HANG + FOLD_RADIUS : 0)], `${name} の始点`);
    expectPoint(line.end, [target.center, target.top - gap], `${name} の終点`);
    expect(Math.abs(line.afterStart[0] - line.start[0]), `${name} は縦に出る`).toBeLessThanOrEqual(TANGENT_OFF);
    expect(line.afterStart[1], `${name} は下へ出る`).toBeGreaterThan(line.start[1]);
    expect(Math.abs(line.beforeEnd[0] - line.end[0]), `${name} は縦に入る`).toBeLessThanOrEqual(TANGENT_OFF);
    expect(line.beforeEnd[1], `${name} は上から入る`).toBeLessThan(line.end[1]);
}

// 左から右の線: 下線の右の端から真右へ出て、下線の左の端へ真左から入る。空きは足さない
function expectLeftRight(drawn: Drawn, name: string): void {
    const line = lineOf(drawn, name);
    const [from, to] = name.replace(/^[a-z]+: /, '').split(' → ') as [string, string];
    const [source, target] = [drawn.nodes[from]!, drawn.nodes[to]!];
    expectPoint(line.start, [source.right, source.bottom], `${name} の始点`);
    expectPoint(line.end, [target.left, line.arrow ? target.top + TITLE_MIDDLE : target.bottom], `${name} の終点`);
    expect(Math.abs(line.afterStart[1] - line.start[1]), `${name} は横に出る`).toBeLessThanOrEqual(TANGENT_OFF);
    expect(line.afterStart[0], `${name} は右へ出る`).toBeGreaterThan(line.start[0]);
    expect(Math.abs(line.beforeEnd[1] - line.end[1]), `${name} は横に入る`).toBeLessThanOrEqual(TANGENT_OFF);
    expect(line.beforeEnd[0], `${name} は左から入る`).toBeLessThan(line.end[0]);
}

test.describe('線の端と曲線の向き @frames', () => {
    test('@frames 上から下の範囲の関係の線は、始点から真下へ出て、終点の上の辺の中央の 4 上で止まる (矢じりの空き)', async ({ page }) => {
        const drawn = await draw(page, MIXED);
        // 要件 は子がないので下線の中央から、設計 は開閉の丸の下の端から出る。設計 → 実装 は左から右の枠へ、外の向きのまま上から入る
        for (const name of ['depends: 要件 → 設計', 'depends: 設計 → 実装']) {
            expect(lineOf(drawn, name).arrow, `${name} に矢じりがある`).toBe(true);
            expectTopDown(drawn, name, ARROW_GAP);
        }
        expect(Object.keys(drawn.folds)).not.toContain('要件');
    });

    test('@frames 上から下の範囲の木の線は、始点から真下へ出て、空きなしで終点の上の辺まで届く (矢じりなし)', async ({ page }) => {
        const drawn = await draw(page, MIXED);
        for (const name of ['tree: 新機能 → 要件', 'tree: 設計 → 画面', 'tree: 設計 → API']) {
            expect(lineOf(drawn, name).arrow, `${name} に矢じりがない`).toBe(false);
            expectTopDown(drawn, name, 0);
        }
    });

    test('@frames 上から下の図の中の左から右の枠の線 (木と関係) は、下線の右の端から左の端へ横に引き、空きを足さない。矢じりの付く線は題の高さに入る', async ({ page }) => {
        const drawn = await draw(page, MIXED);
        expect(lineOf(drawn, 'tree: 実装 → フロント').arrow).toBe(false);
        expectLeftRight(drawn, 'tree: 実装 → フロント');
        expect(lineOf(drawn, 'chain: フロント → バック').arrow).toBe(true);
        expectLeftRight(drawn, 'chain: フロント → バック');
    });
});

test.describe('開閉の丸の位置 @frames', () => {
    test('@frames 上から下の範囲は下線の中央の少し下 (半径の 0.7 倍)、左から右の枠の中は下線の右の端', async ({ page }) => {
        const { folds, nodes } = await draw(page, MIXED);
        expect(Object.keys(folds).sort()).toEqual(['実装', '新機能', '設計'].sort());
        for (const [label, fold] of Object.entries(folds)) {
            const node = nodes[label]!;
            expect(fold.r, label).toBe(FOLD_RADIUS);
            expect(node.direction, `前提: ${label} のいる範囲`).toBe(label === '実装' ? 'LR' : 'TB');
            const center: [number, number] = label === '実装' ? [node.right, node.bottom] : [node.center, node.bottom + FOLD_HANG];
            expectPoint([fold.x, fold.y], center, `${label} の丸の中心`);
        }
    });

    test('@frames 上から下の範囲の閉じた枝も、丸は下線の中央の少し下にあり、そこから出る線は丸の下の端から出る', async ({ page }) => {
        const drawn = await draw(page, MIXED, ['設計']);
        expect(Object.keys(drawn.nodes), '前提: 設計 を閉じた').not.toContain('画面');
        const node = drawn.nodes['設計']!;
        expectPoint([drawn.folds['設計']!.x, drawn.folds['設計']!.y], [node.center, node.bottom + FOLD_HANG], '設計 の丸の中心');
        expectTopDown(drawn, 'depends: 設計 → 実装', ARROW_GAP);
    });
});

test.describe('枠のラベルのずらし @frames', () => {
    test('@frames 上から入る線が当たる枠のラベルは、線の 5 右から始まり、枠の右の端を越えてもずらす', async ({ page }) => {
        const drawn = await draw(page, LABEL_HIT);
        const { left, right, label } = drawn.frames[LONG_LABEL]!;
        const inRow = lineOf(drawn, 'tree: 新機能 → 実装').track.filter(([, y]) => y >= label.top && y <= label.bottom).map(([x]) => x);
        expect(Math.max(...inRow), '前提: 線はずらす前のラベルの横の範囲に入る').toBeGreaterThan(left + LABEL_INSET);
        const expected = Math.max(...inRow) + LABEL_LINE_MARGIN;
        expect(Math.abs(label.left - expected), `ラベルの左 ${label.left} と、ラベルの行の中の線の右 5 の ${expected}`).toBeLessThanOrEqual(TOL);
        expect(label.right, '前提: ずらしたラベルは枠の右へはみ出す').toBeGreaterThan(right);
    });

    test('@frames ずらしてはみ出した枠のラベルの右の端まで、図の範囲 (contentBounds) に入る', async ({ page }) => {
        const drawn = await draw(page, LABEL_HIT);
        const { right, label } = drawn.frames[LONG_LABEL]!;
        const nodesRight = Math.max(right, ...Object.values(drawn.nodes).map((node) => node.right));
        expect(label.right, '前提: ラベルが、どのノードと枠よりも右へ出る').toBeGreaterThan(nodesRight + 5);
        expect(drawn.boundsRight).toBeGreaterThanOrEqual(label.right - TOL);
    });

    test('@frames 線が当たらない枠のラベルは、向きつきの図でも枠の左上のまま', async ({ page }) => {
        const drawn = await draw(page, LABEL_CLEAR);
        expect(drawn.nodes['画面']!.direction, '前提: 枠の中は上から下').toBe('TB');
        const { left, label } = drawn.frames['設計チーム']!;
        expect(Math.abs(label.left - (left + LABEL_INSET)), `ラベルの左 ${label.left} と 枠の左 ${left} + 6`).toBeLessThanOrEqual(TOL);
    });
});
