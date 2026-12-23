// 向き (direction) と join の集約点のレビューで見つかった誤り (2026-12-23) の、描いた図と GUI 編集の側の確かめ。
// 決まり (指摘の番号ごと):
//   RB-01 同じメンバーの枠のないグループ 2 つに違う向きを書いた文書も描ける
//   RA-01 行き先が前の枠の中にある join は集約せず、上や後ろへ戻る線の端 (design.md 7.1) につなぐ。矢じりは行き先の下線の外から入る
//   RB-02 1 つの枠から出る 2 つの集約は、点も「点から行き先への 1 本」も重ならない (1 本どうしが交わるのはよい)。動きの途中も同じ式で点を置く
//   RB-03 親を含まない枠の中の、向きが外と同じに戻る枠へ入る線も、ほかの入口の線と同じ形。矢印キーは隣の兄弟へ移る
//   RA-02、RB-04 上から下の図で兄弟が多くても、描く時間は向きのない図と同じ桁。線の形は変わらない
//   RA-03 親を含まない枠に兄弟が多くても、メモリが線の本数の 2 乗で増えない
//   RA-04 集約の 1 本も、行き先の兄弟の文字を通らず、列の右の外 (全体 TB・枠 LR) か兄弟の下 (全体 LR・枠 TB) を回る
//   RA-05 上から下に chain でつないだ見出しで、矢印キーが画面の上からの順に移る
//   RB-07 集約の 1 本の説明 (title) は、枝を開け閉めしたあとも、初めからその形で描いた図と同じ
//   RB-08 どのノードにも付いていないグループの direction は図を変えない
// 「守り」と書いたテストは、直す前から通る形 (直したあとも変わらない形) を押さえる。
// 配置と診断の側は crates/markdag-core/tests/review_fixes_direction.rs、矢印キーの部品は test/direction-review-fixes.test.ts。
// @frames は公開の入口 (dist/markdag.iife.js) を setContent のページで開き、@editor は e2e/editor-harness.html で配布物の markdag/editor を使う。
// 先に npm run build。入力の Markdown はレビューの再現の文書の写し
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1800, height: 1400 };
// 数値の許容 (図の座標)
const TOL = 0.5;
// 端の点が下線の高さや辺の中央とみる許容 (下線の太さの半分を含む)
const END_TOL = 2;
// path を点に分ける間隔 (path の長さの単位)
const STEP = 0.5;
// 矢じりを付ける線の先と行き先の端の間 (design.md 7.2 の ARROW_GAP 4) に余裕を足したもの
const ARROW_GAP_MAX = 8;
// 集約点の丸の半径
const POINT_RADIUS = 3;
// 2 つの集約点が離れているとみる最小の間。枠のない集約点を並べる今の間隔 (5。design.md 8.2) より少し小さい値。枠の中でどれだけ空けるかは決まっていない
const POINT_GAP_MIN = 4.5;
// 2 本の線が重なって走るとみる長さ。間が 1 以内の点が続く長さで、斜めに交わるだけなら 12 度より急な角度でこれより短い
const TOGETHER_MAX = 10;
// 間の兄弟の下線に重なって走るとみる縦の差 (e2e/cross-sibling-under.spec.ts の ALONG_TOL と同じ)
const ALONG_TOL = 2;

type Point = [number, number];

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// ---- 図を描いて測る (サーバーを使わない) ----

interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
interface Line {
    key: string;
    kind: string;
    // 「元 → 行き先」。集約の 1 本は「集約 → 行き先」
    name: string;
    marker: boolean;
    d: string;
    points: Point[];
}
interface Placed {
    name: string;
    kind: string;
    // 集約に入る線の、集約のキー
    aggregate: string | null;
    target: Point;
    points: Point[] | null;
}
interface Drawn {
    lines: Line[];
    circles: Array<{ key: string; at: Point }>;
    nodes: Array<Box & { label: string }>;
    frames: Array<Box & { group: string }>;
    // onLayout に渡った線
    placed: Placed[];
    // 集約の 1 本の説明
    titles: string[];
}

async function openBlank(page: Page, style = ''): Promise<string[]> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize(VIEWPORT);
    await page.setContent(
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>.mdag-legend{display:none!important}${style}</style></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`,
    );
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(() => (window as any).markdag.init());
    return errors;
}

// 描く。animate なら開閉の動きを付ける
async function render(page: Page, source: string, animate = false): Promise<void> {
    await page.evaluate(
        async ({ source, animate }) => {
            const w = window as any;
            w.__d?.destroy();
            w.__d = null;
            w.__d = w.markdag.render(document.getElementById('a'), source, { animate, theme: 'dark', onLayout: (snapshot: unknown) => (w.__snapshot = snapshot) });
            w.__idOf = (label: string): number => {
                const found = w.__d.view.nodes.filter((node: any) => node.refText === label);
                if (found.length !== 1) throw new Error(`ノード「${label}」がちょうど 1 つでない`);
                return found[0].id;
            };
            await document.fonts.ready;
            await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        },
        { source, animate },
    );
}

async function measure(page: Page): Promise<Drawn> {
    return page.evaluate((step) => {
        const w = window as any;
        const root = document.getElementById('a')!;
        const view = w.__d.view;
        const labelOf = (id: number): string => view.nodes.find((node: any) => node.id === id)?.refText ?? `#${id}`;
        const keys: string[] = view.aggregateKeys();
        const number = (item: Element, name: string): number => Number(item.getAttribute(name));
        const nameOf = (key: string): string => {
            const aggregate = /^aggregate:.*>([0-9]+)$/.exec(key);
            if (aggregate) return `集約 → ${labelOf(Number(aggregate[1]))}`;
            const ends = /([0-9]+)>([0-9]+)$/.exec(key);
            return ends ? `${labelOf(Number(ends[1]))} → ${labelOf(Number(ends[2]))}` : key;
        };
        const lines = [...root.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')]
            .filter((path) => path.getAttribute('d'))
            .map((path) => {
                const key = path.dataset.key!;
                const length = path.getTotalLength();
                const points: Array<[number, number]> = [];
                for (let at = 0; at <= length; at += step) {
                    const p = path.getPointAtLength(at);
                    points.push([p.x, p.y]);
                }
                const last = path.getPointAtLength(length);
                points.push([last.x, last.y]);
                return { key, kind: key.split(':')[0]!, name: nameOf(key), marker: path.hasAttribute('marker-end'), d: path.getAttribute('d')!, points };
            });
        const rects = w.__snapshot.rects as Map<number, { x: number; y: number; width: number; height: number }>;
        return {
            lines,
            circles: [...root.querySelectorAll<SVGCircleElement>('circle.mdag-aggregate-point')].map((circle) => ({ key: circle.dataset.key!, at: [number(circle, 'cx'), number(circle, 'cy')] as [number, number] })),
            nodes: [...rects]
                .filter(([, rect]) => rect.width > 0 && rect.height > 0)
                .map(([id, rect]) => ({ label: labelOf(id), left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height })),
            frames: [...root.querySelectorAll<SVGRectElement>('rect.mdag-frame')].map((rect) => {
                const [x, y] = [number(rect, 'x'), number(rect, 'y')];
                return { group: rect.dataset.group ?? '', left: x, right: x + number(rect, 'width'), top: y, bottom: y + number(rect, 'height') };
            }),
            placed: (w.__snapshot.edges as any[]).map((placed) => ({
                name: `${labelOf(placed.edge.source)} → ${labelOf(placed.edge.target)}`,
                kind: placed.edge.kind as string,
                aggregate: placed.aggregate === undefined ? null : keys[placed.aggregate]!,
                target: placed.target as [number, number],
                points: (placed.points ?? null) as Array<[number, number]> | null,
            })),
            titles: [...root.querySelectorAll<SVGPathElement>('path.mdag-edge-hit[data-key^="aggregate:"] title')].map((title) => title.textContent ?? ''),
        };
    }, STEP);
}

async function draw(page: Page, source: string): Promise<Drawn> {
    await render(page, source);
    return measure(page);
}

function lineOf(drawn: Drawn, name: string, kind?: string): Line {
    const found = drawn.lines.filter((line) => line.name === name && (kind === undefined || line.kind === kind));
    if (found.length !== 1) throw new Error(`線「${name}」がちょうど 1 本でない (${drawn.lines.map((line) => line.name).join('、')})`);
    return found[0]!;
}

function nodeOf(drawn: Drawn, label: string): Box {
    const found = drawn.nodes.filter((node) => node.label === label);
    if (found.length !== 1) throw new Error(`ノード「${label}」がちょうど 1 つでない`);
    return found[0]!;
}

function frameOf(drawn: Drawn, group: string): Box {
    const found = drawn.frames.filter((frame) => frame.group === group);
    if (found.length !== 1) throw new Error(`枠「${group}」がちょうど 1 つでない`);
    return found[0]!;
}

const centerX = (box: Box): number => (box.left + box.right) / 2;
const fmt = ([x, y]: Point): string => `(${x.toFixed(2)}, ${y.toFixed(2)})`;
const first = (line: Line): Point => line.points[0]!;
const last = (line: Line): Point => line.points[line.points.length - 1]!;
// 終わりから長さ at だけ戻った点
const fromEnd = (line: Line, at: number): Point => line.points[Math.max(0, line.points.length - 1 - Math.round(at / STEP))]!;

function expectNear(actual: Point, expected: Point, tolerance: number, what: string): void {
    const ok = Math.abs(actual[0] - expected[0]) <= tolerance && Math.abs(actual[1] - expected[1]) <= tolerance;
    expect(ok, `${what}: ${fmt(actual)} が ${fmt(expected)} の所`).toBe(true);
}

// 線の向き (from から to への単位ベクトル) が、上下左右の 1 つに寄っているか
function expectHeading(from: Point, to: Point, heading: '右' | '左' | '上' | '下', what: string): void {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const [dx, dy] = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
    const along = { 右: dx, 左: -dx, 上: -dy, 下: dy }[heading];
    expect(along, `${what}: ${heading}向き (実際の向き (${dx.toFixed(2)}, ${dy.toFixed(2)}))`).toBeGreaterThan(0.9);
}

// 文字の矩形の内側を通る点の数を長さにしたもの
function lengthInText(line: Line, box: Box): number {
    return line.points.filter(([x, y]) => x > box.left + TOL && x < box.right - TOL && y > box.top + TOL && y < box.bottom - TOL).length * STEP;
}

function expectClearOfTexts(drawn: Drawn, line: Line, labels: string[]): void {
    for (const label of labels) expect(lengthInText(line, nodeOf(drawn, label)), `${line.name} の線が「${label}」の文字を通る長さ`).toBe(0);
}

// a の点のうち b から 1 以内のものが続くいちばん長い区間の長さ
function longestTogether(a: Line, b: Line): number {
    let best = 0;
    let run = 0;
    for (const [x, y] of a.points) {
        const near = b.points.some(([bx, by]) => Math.abs(bx - x) <= 1 && Math.abs(by - y) <= 1 && Math.hypot(bx - x, by - y) <= 1);
        run = near ? run + STEP : 0;
        best = Math.max(best, run);
    }
    return best;
}

const distanceTo = (line: Line, [x, y]: Point): number => Math.min(...line.points.map(([px, py]) => Math.hypot(px - x, py - y)));

// 線と枠と下線の形が 300ms 変わらなくなるまで待つ (開閉の動きが終わる)
async function still(page: Page): Promise<void> {
    await page.evaluate(async () => {
        const shape = (): string => [...document.querySelectorAll('#a path.mdag-edge, #a line.mdag-underline, #a rect.mdag-frame')].map((item) => ['d', 'x1', 'x2', 'y1', 'x', 'y', 'width', 'height'].map((name) => item.getAttribute(name)).join()).join('|');
        let previous = shape();
        let since = performance.now();
        while (performance.now() - since < 300) {
            await new Promise((done) => requestAnimationFrame(done));
            const now = shape();
            if (now !== previous) {
                previous = now;
                since = performance.now();
            }
        }
    });
}

async function pressFold(page: Page, label: string): Promise<void> {
    await page.evaluate((label) => {
        const circle = document.querySelector(`#a circle.mdag-fold[data-id="${(window as any).__idOf(label)}"]`);
        if (!circle) throw new Error(`「${label}」の開閉の丸がない`);
        circle.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }, label);
}

// ---- RB-01 ----

test('@frames RB-01 同じメンバーの枠のないグループ 2 つに TB、LR の順で向きを書いた文書: 誤りにならず 8 ノードを描く', async ({ page }) => {
    const errors = await openBlank(page);
    const drawn = await draw(
        page,
        md([
            '---',
            'markdag:',
            '    groups:',
            '        team: { label: 開発チーム, direction: TB }',
            '        phase: { label: フェーズ1, direction: LR }',
            '---',
            '# 新機能',
            '## 設計',
            '- 画面設計',
            '- API設計',
            '## 実装 %team %phase',
            '- 一覧',
            '- 登録',
            '## 公開',
        ]),
    );
    expect(drawn.nodes.length).toBe(8);
    // 後に書いた フェーズ1 (左から右) の向き
    for (const child of ['一覧', '登録']) expect(nodeOf(drawn, child).left, `${child} は 実装 の右`).toBeGreaterThan(nodeOf(drawn, '実装').right);
    expect(errors).toEqual([]);
});

// ---- RA-01 ----

const backAggregate = (whole: 'LR' | 'TB' | null, frame: 'LR' | 'TB' | null): string =>
    md([
        '---',
        'markdag:',
        ...(whole ? [`    direction: ${whole}`] : []),
        '    groups:',
        `        a: { label: 設計チーム, boundary: true${frame ? `, direction: ${frame}` : ''} }`,
        `        b: { label: 開発チーム, boundary: true${frame ? `, direction: ${frame}` : ''} }`,
        '    relations:',
        '        chain:',
        '            - 設計 --> 実装',
        '        join:',
        '            - 実装/* --> 確認',
        '---',
        '# 計画',
        '## 設計 %a',
        '### 画面',
        '### 確認',
        '## 実装 %b',
        '### 表',
        '### 裏',
    ]);

test.describe('RA-01 集約の行き先が前の枠の中にある join @frames', () => {
    test('@frames 向きを書かない図: 集約点がなく、確認 は元の項目より右に置かれ、線は左から入る', async ({ page }) => {
        const errors = await openBlank(page);
        const drawn = await draw(page, backAggregate(null, null));
        expect(drawn.circles, '集約点').toEqual([]);
        const target = nodeOf(drawn, '確認');
        for (const source of ['表', '裏']) {
            expect(target.left, `確認 は ${source} より右`).toBeGreaterThan(nodeOf(drawn, source).right);
            const line = lineOf(drawn, `${source} → 確認`);
            expect(line.marker, `${line.name} に矢じりが付く`).toBe(true);
            expectNear(last(line), [target.left, target.bottom], END_TOL, `${line.name} の終点は 確認 の下線の左の端`);
            expectHeading(fromEnd(line, 2), last(line), '右', `${line.name} の矢じり`);
        }
        expect(errors).toEqual([]);
    });

    // 上へ戻る線: 行き先の下線の中央へ、下線の下から上向きに入る
    for (const [name, frame] of [
        ['全体 TB・枠 LR', 'LR'],
        ['全体 TB・枠 TB', 'TB'],
    ] as const) {
        test(`@frames ${name}: 集約点がなく、線は 確認 の下線の中央へ下から上向きの矢じりで入る`, async ({ page }) => {
            const errors = await openBlank(page);
            const drawn = await draw(page, backAggregate('TB', frame));
            expect(drawn.circles, '集約点').toEqual([]);
            const target = nodeOf(drawn, '確認');
            for (const source of ['表', '裏']) {
                expect(target.bottom, `前提: 確認 は ${source} より上`).toBeLessThan(nodeOf(drawn, source).top);
                const line = lineOf(drawn, `${source} → 確認`);
                const end = last(line);
                expect(line.marker, `${line.name} に矢じりが付く`).toBe(true);
                expect(Math.abs(end[0] - centerX(target)), `${line.name} の終点は 確認 の中央の x`).toBeLessThanOrEqual(END_TOL);
                expect(end[1], `${line.name} の終点は 確認 の下線の下`).toBeGreaterThanOrEqual(target.bottom);
                expect(end[1], `${line.name} の終点は 確認 の下線のすぐ下`).toBeLessThanOrEqual(target.bottom + ARROW_GAP_MAX);
                expectHeading(fromEnd(line, 2), end, '上', `${line.name} の矢じり`);
                expectClearOfTexts(drawn, line, ['計画', '設計', '画面', '確認', '実装', '表', '裏']);
            }
            expect(errors).toEqual([]);
        });
    }

    test('@frames 全体 LR・枠 TB: 集約点がなく、線は 確認 の下線の右の端へ右から左向きの矢じりで入る', async ({ page }) => {
        const errors = await openBlank(page);
        const drawn = await draw(page, backAggregate('LR', 'TB'));
        expect(drawn.circles, '集約点').toEqual([]);
        const target = nodeOf(drawn, '確認');
        for (const source of ['表', '裏']) {
            expect(target.right, `前提: 確認 は ${source} より左`).toBeLessThan(nodeOf(drawn, source).left);
            const line = lineOf(drawn, `${source} → 確認`);
            expect(line.marker, `${line.name} に矢じりが付く`).toBe(true);
            expectNear(first(line), [nodeOf(drawn, source).left, nodeOf(drawn, source).bottom], END_TOL, `${line.name} は ${source} の下線の左の端から出る`);
            expectNear(last(line), [target.right, target.bottom], END_TOL, `${line.name} の終点は 確認 の下線の右の端`);
            expectHeading(fromEnd(line, 2), last(line), '左', `${line.name} の矢じり`);
            expect(Math.min(...line.points.map(([x]) => x)), `${line.name} は 確認 の下線の上を渡らない`).toBeGreaterThanOrEqual(target.right - END_TOL);
        }
        expect(errors).toEqual([]);
    });
});

// ---- RB-02 ----

const FIRST = ['一覧画面', '登録画面'];
const SECOND = ['検索API', '登録API'];
const PAIRED: [string[], string[]] = [FIRST, SECOND];
// 1 つ目と 4 つ目、2 つ目と 3 つ目。入る点の中点が 2 つの組で同じになる
const INTERLEAVED: [string[], string[]] = [
    ['一覧画面', '登録API'],
    ['登録画面', '検索API'],
];

// branch なら 一覧画面 と 登録画面 に子を付ける (片方の開閉で兄弟の間隔を変えるため)
const twoAggregates = (whole: 'LR' | 'TB' | null, frame: 'LR' | 'TB' | null, [a, b]: [string[], string[]], branch = false): string =>
    md([
        '---',
        'markdag:',
        ...(whole ? [`    direction: ${whole}`] : []),
        '    relations:',
        '        join:',
        `            - ${a.join(' & ')} --> 画面テスト`,
        `            - ${b.join(' & ')} --> APIテスト`,
        '    groups:',
        `        build: { label: 開発チーム, boundary: true${frame ? `, direction: ${frame}` : ''} }`,
        '---',
        '# 新機能',
        '## 実装 %build',
        '- 一覧画面',
        ...(branch ? ['    - 絞り込みの条件を選ぶ', '    - 並べ替えの条件を選ぶ', '    - 表示する件数を選ぶ'] : []),
        '- 登録画面',
        ...(branch ? ['    - 必須の項目を確かめる', '    - 文字の数を確かめる', '    - 登録した結果を出す'] : []),
        '- 検索API',
        '- 登録API',
        '## 画面テスト',
        '## APIテスト',
    ]);

const SHAPES = [
    { name: '向きなし', whole: null, frame: null, inner: 'LR' },
    { name: '全体 TB', whole: 'TB', frame: null, inner: 'TB' },
    { name: '全体 TB・枠 LR', whole: 'TB', frame: 'LR', inner: 'LR' },
    { name: '全体 LR・枠 TB', whole: 'LR', frame: 'TB', inner: 'TB' },
] as const;

function expectSeparate(drawn: Drawn, groups: [string[], string[]], interleaved: boolean): void {
    expect(drawn.circles.length, '集約点は 2 つ').toBe(2);
    const targets = ['画面テスト', 'APIテスト'];
    const circles = targets.map((target, index) => {
        const placed = drawn.placed.filter((item) => item.name.endsWith(` → ${target}`) && item.kind === 'join');
        expect(placed.map((item) => item.name).sort(), `${target} の組の元の項目`).toEqual(groups[index]!.map((source) => `${source} → ${target}`).sort());
        const key = placed[0]!.aggregate;
        const circle = drawn.circles.find((item) => item.key === key);
        if (!circle) throw new Error(`${target} の集約点がない`);
        // 配置の点 (onLayout の points の 2 つ目) と描いた丸が同じ
        for (const item of placed) expectNear(circle.at, item.points![1]!, TOL, `${target} の集約点の丸は配置の点と同じ`);
        return circle.at;
    });
    const [a, b] = circles as [Point, Point];
    expect(Math.hypot(a[0] - b[0], a[1] - b[1]), `2 つの集約点 ${fmt(a)} と ${fmt(b)} の間`).toBeGreaterThanOrEqual(POINT_GAP_MIN);
    const trunks = targets.map((target) => lineOf(drawn, `集約 → ${target}`)) as [Line, Line];
    for (const [index, target] of targets.entries()) {
        const [own, other] = [circles[index]!, circles[1 - index]!];
        for (const source of groups[index]!) {
            const line = lineOf(drawn, `${source} → ${target}`, 'join');
            expectNear(last(line), own, 1, `${line.name} の線は自分の組の点につながる`);
            // 互い違いの形では、向かいの組の点の近くを横切ることがあるので見ない
            if (!interleaved) expect(distanceTo(line, other), `${line.name} の線がもう 1 つの組の点を通らない`).toBeGreaterThan(POINT_RADIUS);
        }
        const trunk = trunks[index]!;
        expectNear(first(trunk), own, 1, `${trunk.name} の 1 本は自分の組の点から出る`);
        expect(distanceTo(trunk, other), `${trunk.name} の 1 本がもう 1 つの組の点を通らない`).toBeGreaterThan(POINT_RADIUS);
        // 配置の経路 (points の 2 つ目から先) と描いた 1 本が同じ所を通る。角は半径 8 で丸めるので 4 までずれる
        for (const point of drawn.placed.find((item) => item.name === `${groups[index]![0]} → ${target}`)!.points!.slice(1)) {
            expect(distanceTo(trunk, point), `${trunk.name} の 1 本が配置の経路の点 ${fmt(point)} を通る`).toBeLessThanOrEqual(4.5);
        }
    }
    expect(longestTogether(trunks[0], trunks[1]), '点から行き先への 1 本どうしが重なって走る長さ').toBeLessThanOrEqual(TOGETHER_MAX);
}

test.describe('RB-02 1 つの枠から別々の行き先へ出る 2 つの集約 @frames', () => {
    for (const shape of SHAPES) {
        test(`@frames ${shape.name}: 集約点も、点から行き先への 1 本も、2 つの組で重ならない`, async ({ page }) => {
            const errors = await openBlank(page);
            expectSeparate(await draw(page, twoAggregates(shape.whole, shape.frame, PAIRED)), PAIRED, false);
            expect(errors).toEqual([]);
        });

        test(`@frames ${shape.name}、元の項目が互い違い (1 と 4、2 と 3): 集約点も 1 本も重ならない`, async ({ page }) => {
            const errors = await openBlank(page);
            expectSeparate(await draw(page, twoAggregates(shape.whole, shape.frame, INTERLEAVED)), INTERLEAVED, true);
            expect(errors).toEqual([]);
        });
    }

    // 元の項目の入る点の中点から集約点までの、兄弟の方向のずれを、動きの各こまで測る。止まったときと同じずれのままなら、描く側も配置と同じ式で点を置いている
    for (const shape of [SHAPES[0], SHAPES[1]]) {
        test(`@frames ${shape.name}: 一覧画面 の枝を閉じて開く間、どのこまでも集約点が自分の組の元の項目の中点にある`, async ({ page }) => {
            const errors = await openBlank(page);
            await render(page, twoAggregates(shape.whole, shape.frame, PAIRED, true), true);
            await still(page);
            for (const what of ['閉じる', '開く']) {
                const frames = await page.evaluate(
                    async ({ groups, targets, inner }) => {
                        const w = window as any;
                        const number = (item: Element, name: string): number => Number(item.getAttribute(name));
                        const along = (label: string): number => {
                            const line = document.querySelector(`#a line.mdag-underline[data-id="${w.__idOf(label)}"]`)!;
                            return inner === 'TB' ? (number(line, 'x1') + number(line, 'x2')) / 2 : number(line, 'y1');
                        };
                        const read = () =>
                            targets.map((target, index) => {
                                const circle = document.querySelector(`#a circle.mdag-aggregate-point[data-key$=">${w.__idOf(target)}"]`)!;
                                const sources = groups[index]!.map(along);
                                return { offset: number(circle, inner === 'TB' ? 'cx' : 'cy') - (Math.min(...sources) + Math.max(...sources)) / 2, middle: (Math.min(...sources) + Math.max(...sources)) / 2 };
                            });
                        document.querySelector(`#a circle.mdag-fold[data-id="${w.__idOf('一覧画面')}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                        const frames = [read()];
                        const started = performance.now();
                        while (performance.now() - started < 600) {
                            await new Promise((done) => requestAnimationFrame(done));
                            frames.push(read());
                        }
                        return frames;
                    },
                    { groups: PAIRED, targets: ['画面テスト', 'APIテスト'], inner: shape.inner },
                );
                await still(page);
                expect(frames.length, `${what}: 途中のこまを測った`).toBeGreaterThan(5);
                // 1 つ目の組は 2 つの項目が同じだけ近づくので中点が動かない。押し出される 2 つ目の組の中点が動く
                const travelled = Math.abs(frames[0]![1]!.middle - frames.at(-1)![1]!.middle);
                expect(travelled, `前提: ${what}間に 2 つ目の組の元の項目の中点が動く`).toBeGreaterThan(5);
                for (const index of [0, 1]) {
                    const worst = Math.max(...frames.map((frame) => Math.abs(frame[index]!.offset)));
                    // 下線の太さの半分までは中点とみる
                    expect(worst, `${what}: 組 ${index + 1} の集約点と元の項目の中点の、兄弟の方向のずれの最大`).toBeLessThanOrEqual(END_TOL);
                }
            }
            expect(errors).toEqual([]);
        });
    }
});

// ---- RB-03 ----

// レビュー B の再現。親を含まない枠 (アプリ) の中に、向きが外と同じに戻る枠 (API班) がある。boundary が偽なら内側は枠のないグループ
const entryNested = (whole: 'LR' | 'TB', boundary: boolean): string =>
    md([
        '---',
        'markdag:',
        `    direction: ${whole}`,
        '    groups:',
        `        app: { label: アプリ, boundary: true, direction: ${whole === 'LR' ? 'TB' : 'LR'} }`,
        `        api: { label: API班, boundary: ${boundary}, direction: ${whole} }`,
        '---',
        '# 新機能',
        '## 運用',
        '### 一覧画面 %app',
        '### 登録画面 %app',
        '### 検索API %app %api',
        '- 条件',
        '- 並び順',
        '### 監視',
    ]);

// d の命令の並び (直線だけなら MLLL)
const commandsOf = (line: Line): string => line.d.replace(/[^A-Za-z]/g, '');

test.describe('RB-03 親を含まない枠の中の、向きが外と同じに戻る枠へ入る線 @frames', () => {
    for (const whole of ['LR', 'TB'] as const) {
        for (const boundary of [true, false]) {
            const what = `全体 ${whole}、内側は${boundary ? '枠' : '枠のないグループ'}`;
            test(`@frames ${what}: 運用 → 検索API の線が、同じ枠へ入るほかの線と同じ形`, async ({ page }) => {
                const errors = await openBlank(page);
                const drawn = await draw(page, entryNested(whole, boundary));
                const line = lineOf(drawn, '運用 → 検索API');
                const others = ['一覧画面', '登録画面'].map((label) => lineOf(drawn, `運用 → ${label}`));
                for (const other of others) expect(commandsOf(other), `前提: ${other.name} は曲線と直線と丸い角`).toMatch(/^MC(L?C)+$/);
                expect(others.map(commandsOf), `${line.name} の d の命令の並びがほかの入口の線と同じ`).toContain(commandsOf(line));
                // 出る向きは外の向き、入る向きは枠 (アプリ) の向き
                expectHeading(first(line), line.points[Math.round(2 / STEP)]!, whole === 'LR' ? '右' : '下', `${line.name} の出る向き`);
                expectHeading(fromEnd(line, 0.5), last(line), whole === 'LR' ? '下' : '右', `${line.name} の入る向き`);
                const box = nodeOf(drawn, '検索API');
                expectNear(last(line), whole === 'LR' ? [centerX(box), box.top] : [box.left, box.bottom], END_TOL, `${line.name} の入る点`);
                expect(errors).toEqual([]);
            });
        }

        // 検索API は内側の枠の中央にいて、入る点が入口の縦 (横) の線から遠い。その距離の丸い角にすると、手前の 登録画面 へ入る線と交わる
        test(`@frames 全体 ${whole}: 運用 → 検索API の線が、登録画面 の下線を過ぎるまで 運用 → 登録画面 の線の外側を通る`, async ({ page }) => {
            const errors = await openBlank(page);
            const drawn = await draw(page, entryNested(whole, true));
            const [near, box] = [nodeOf(drawn, '一覧画面'), nodeOf(drawn, '登録画面')];
            // [進む方向の位置, 外側ほど小さい位置]
            const at = ([x, y]: Point): Point => (whole === 'TB' ? [y, x] : [x, y]);
            const span: Point = whole === 'TB' ? [near.top, box.bottom] : [near.left, box.right];
            const inside = (name: string): number[] => lineOf(drawn, name).points.map(at).flatMap(([along, across]) => (along >= span[0] && along <= span[1] ? [across] : []));
            const [outer, inner] = [inside('運用 → 検索API'), inside('運用 → 登録画面')];
            expect(outer.length).toBeGreaterThan(0);
            expect(Math.max(...outer), '検索API への線が 登録画面 への線より外側').toBeLessThan(Math.min(...inner));
            expect(errors).toEqual([]);
        });

        // 1 こまごとの線の動きは、そのこまのノードの動きと同じくらい。止まった瞬間に形が替わると線だけが大きく動く
        test(`@frames 全体 ${whole}: 検索API の枝を閉じて開く間、止まる瞬間も 運用 → 検索API の線が跳ばない`, async ({ page }) => {
            const errors = await openBlank(page);
            await render(page, entryNested(whole, true), true);
            await still(page);
            for (const what of ['閉じる', '開く']) {
                const jumps = await page.evaluate(async () => {
                    const w = window as any;
                    const [source, target] = [w.__idOf('運用'), w.__idOf('検索API')];
                    const path = document.querySelector<SVGPathElement>(`#a path.mdag-edge[data-key="tree:${source}>${target}"]`)!;
                    const read = () => {
                        const length = path.getTotalLength();
                        const line = Array.from({ length: 41 }, (_, index) => path.getPointAtLength((length * index) / 40)).map((p) => [p.x, p.y] as const);
                        const nodes = new Map([...document.querySelectorAll('#a line.mdag-underline')].map((item) => [(item as SVGElement).dataset.id!, [Number(item.getAttribute('x1')), Number(item.getAttribute('y1'))] as const]));
                        return { line, nodes };
                    };
                    document.querySelector(`#a circle.mdag-fold[data-id="${target}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                    const frames = [read()];
                    const started = performance.now();
                    while (performance.now() - started < 600) {
                        await new Promise((done) => requestAnimationFrame(done));
                        frames.push(read());
                    }
                    const moved = (a: readonly [number, number], b: readonly [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
                    return frames.slice(1).map((frame, index) => {
                        const before = frames[index]!;
                        return {
                            line: Math.max(...frame.line.map((point, at) => moved(point, before.line[at]!))),
                            nodes: Math.max(0, ...[...frame.nodes].flatMap(([id, at]) => (before.nodes.has(id) ? [moved(at, before.nodes.get(id)!)] : []))),
                        };
                    });
                });
                await still(page);
                expect(jumps.length, `${what}: 途中のこまを測った`).toBeGreaterThan(5);
                const worst = Math.max(...jumps.map((jump) => jump.line - jump.nodes));
                expect(worst, `${what}: 1 こまの線の動きが、ノードの動きより大きい量の最大`).toBeLessThanOrEqual(10);
            }
            expect(errors).toEqual([]);
        });
    }
});

// ---- RA-02、RB-04 ----

// 1 つの親の下に count 個の子。whole が null なら向きを書かない
const manyChildren = (count: number, whole: 'TB' | null): string => md(['---', 'markdag:', ...(whole ? [`    direction: ${whole}`] : ['    edgeHighlight: true']), '---', '# 根', '## 親', ...Array.from({ length: count }, (_, index) => `- 作業${index}`)]);

// render が返るまでの時間 (ms)。runs 回のうちいちばん短いもの。ほかのプロセスに割り込まれた回を外すため、短い方を取る
async function renderTime(page: Page, sources: string[], runs: number): Promise<number[]> {
    return page.evaluate(
        ({ sources, runs }) => {
            const w = window as any;
            const best = sources.map(() => Infinity);
            const element = document.getElementById('a')!;
            // 最初の 1 回は計らない (コードの準備が入る)。文書は交互に描き、マシンの重さの変わり目が片方だけに掛からないようにする
            for (let run = -1; run < runs; run += 1) {
                for (const [index, source] of sources.entries()) {
                    w.__d?.destroy();
                    const started = performance.now();
                    w.__d = w.markdag.render(element, source, { animate: false, theme: 'dark' });
                    if (run >= 0) best[index] = Math.min(best[index]!, performance.now() - started);
                }
            }
            return best;
        },
        { sources, runs },
    );
}

test.describe('RA-02・RB-04 上から下の図で同じ親の子が多い @frames', () => {
    // しきい値の根拠 (2026-12-23、Mac mini、dist の iife を Chromium で 3 回ずつ): 直す前は子 300 で向きなし 14 ms に対して TB 1,997 ms (143 倍)。
    // 同じ段の兄弟を候補から外した試しの dist では 18 ms (1.3 倍)。その間の 10 倍で見る (マシンが重くても、同じページで交互に測る比は大きく変わらない)
    test('@frames 子 300: direction: TB の描画は、同じ文書の向きなしの 10 倍以内', async ({ page }) => {
        await openBlank(page);
        const [plain, tb] = (await renderTime(page, [manyChildren(300, null), manyChildren(300, 'TB')], 3)) as [number, number];
        expect(tb / plain, `TB ${tb.toFixed(1)} ms / 向きなし ${plain.toFixed(1)} ms`).toBeLessThanOrEqual(10);
    });

    // 子の数を 4 倍にしたときの時間の伸び。1 乗なら 4 倍、2 乗なら 16 倍、3 乗なら 64 倍。直す前は 100 → 400 で 76 → 4,700 ms (62 倍)、
    // 試しの dist は 5.4 → 27 ms (5 倍)。2 乗の伸びと 3 乗の伸びの間の 24 倍で見る
    test('@frames 子 100 → 400: 描画の時間の伸びが 24 倍以内 (子の数の 3 乗で伸びない)', async ({ page }) => {
        await openBlank(page);
        const [small, large] = (await renderTime(page, [manyChildren(100, 'TB'), manyChildren(400, 'TB')], 2)) as [number, number];
        expect(large / small, `子 400 が ${large.toFixed(1)} ms / 子 100 が ${small.toFixed(1)} ms`).toBeLessThanOrEqual(24);
    });
});

// 守り: 文字を避ける線の形は変わらない。期待の d は、直す前の dist (324d492 に未コミットの差分を足した作業ツリーのビルド、2026-12-23) で
// このテストの描き方のまま測った path の d (小数第 2 位まで)。文字の幅がマシンのフォントで変わらないよう、ノードの中身を 100 x 20 に固定し、
// ノードの横に出るグループの名前を消して描く
const FIXED_NODES = '.mdag-labels{display:none!important}.mdag-content{display:block!important;box-sizing:border-box!important;width:100px!important;height:20px!important;overflow:hidden!important;white-space:nowrap!important;font-size:12px!important;line-height:20px!important}';

// 上へ戻る線が 後工程 を回る (e2e/edge-text-avoid.spec.ts の u6-mutual)
const UP_LINE = md([
    '---',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        depends:',
    '            - 前工程/a1 --> 後工程/b1',
    '            - 後工程/b2 --> 前工程/a2',
    '    groups:',
    '        front: { label: 前工程, boundary: true }',
    '        back: { label: 後工程, boundary: true }',
    '---',
    '# 計画',
    '## 前工程 %front',
    '### a1',
    '### a2',
    '## 後工程 %back',
    '### b1',
    '### b2',
]);
// 1 本の線が上の段の文字を回り、もう 1 本が左から右の枠の中の兄弟の右の外を回る (e2e/cross-sibling-outside.spec.ts の t3-cross-b)
const ACROSS_FRAMES = md([
    '---',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    '            - 要件 --> 設計 --> 実装 --> 公開',
    '        depends:',
    '            - 設計/画面 --> 実装/フロント',
    '            - 要件 --> 実装/バック',
    '    groups:',
    '        design: { label: 設計チーム, boundary: true, direction: LR }',
    '        build: { label: 開発チーム, boundary: true, direction: LR }',
    '---',
    '# 新機能',
    '## 要件',
    '## 設計 %design',
    '### 画面',
    '### API',
    '## 実装 %build',
    '### フロント',
    '### バック',
    '## 公開',
]);
// 親を含まない左から右の枠の中を、入ってくる線の反対側で回る
const BESIDE_ENTRIES = md([
    '---',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    '            - 設計 --> 実装',
    '        depends:',
    '            - 画面設計 --> 実装',
    '    groups:',
    '        team: { label: 画面チーム, boundary: true, direction: LR }',
    '---',
    '# 新機能',
    '## 設計',
    '### API設計',
    '### 画面設計 %team',
    '### 画面遷移 %team',
    '## 実装',
]);

const FIXED_SHAPES: Array<{ name: string; source: string; lines: Record<string, string> }> = [
    {
        name: '上へ戻る線',
        source: UP_LINE,
        lines: {
            '前工程 → a2': 'M-129,112.2C-129,127.1 -68.5,127.1 -68.5,142',
            'b2 → a2': 'M189.5,292C189.5,272 63,272 63,252L63,232C63,199 -68.5,199 -68.5,166',
            'a1 → b1': 'M-189.5,162C-189.5,225 68.5,225 68.5,288',
        },
    },
    {
        name: '枠をまたぐ線',
        source: ACROSS_FRAMES,
        lines: {
            '要件 → バック': 'M0,80C0,124.19 98,124.19 98,168.38L98,188.38C98,223.38 257,223.38 257,258.38L257,278.38C257,292.94 256.33,304.75 255.5,304.75',
            '画面 → フロント': 'M196,162C196,165.19 257,165.19 257,168.38L257,188.38C257,221.38 196,221.38 196,254.38',
        },
    },
    {
        name: '入ってくる線の反対側',
        source: BESIDE_ENTRIES,
        lines: {
            '画面設計 → 実装': 'M0,162C0,165.19 61,165.19 61,168.38L61,188.38C61,210.38 129,210.38 129,232.38',
            '設計 → 画面遷移': 'M0,90.2C0,114.1 -63.2,114.1 -63.2,138L-63.2,183.18C-63.2,186.05 -60.87,188.38 -58,188.38',
        },
    },
];

const roundedD = (d: string): string => d.replace(/-?[0-9]+\.[0-9]+(e-?[0-9]+)?/g, (value) => String(Number(Number(value).toFixed(2)) + 0));

test.describe('守り: 文字を避ける線の形 @frames', () => {
    for (const item of FIXED_SHAPES) {
        test(`@frames ${item.name}: path の d が直す前と同じ`, async ({ page }) => {
            const errors = await openBlank(page, FIXED_NODES);
            const drawn = await draw(page, item.source);
            expect(Object.fromEntries(Object.keys(item.lines).map((name) => [name, roundedD(lineOf(drawn, name).d)]))).toEqual(item.lines);
            expect(errors).toEqual([]);
        });
    }
});

// ---- RA-03 ----

// 親を含まない左から右の枠に count 個の兄弟。directed が偽なら向きを書かない
const manySiblings = (count: number, directed: boolean): string =>
    md([
        '---',
        'markdag:',
        ...(directed ? ['    direction: TB'] : []),
        '    groups:',
        `        g: { label: 兄弟, boundary: true${directed ? ', direction: LR' : ''} }`,
        '---',
        '# 根',
        '## 親',
        ...Array.from({ length: count }, (_, index) => `- 作業${index} %g`),
    ]);

// 新しいページで描いた直後の JS のヒープ (MB)。used は描いた直後のまま、kept は使われていない分を片付けたあと
async function heapAfterRender(page: Page, source: string): Promise<{ used: number; kept: number; lines: number }> {
    await openBlank(page);
    const session = await page.context().newCDPSession(page);
    await session.send('HeapProfiler.collectGarbage');
    const lines = await page.evaluate((source) => {
        const w = window as any;
        w.__d = w.markdag.render(document.getElementById('a'), source, { animate: false, theme: 'dark' });
        return [...document.querySelectorAll('#a path.mdag-edge[data-key^="tree:"]')].filter((path) => path.getAttribute('d')).length;
    }, source);
    const heap = async (): Promise<number> => ((await session.send('Runtime.getHeapUsage')) as { usedSize: number }).usedSize / 1e6;
    const used = await heap();
    await session.send('HeapProfiler.collectGarbage');
    const kept = await heap();
    await session.detach();
    return { used, kept, lines };
}

// しきい値の根拠 (2026-12-23、Mac mini、dist の iife を Chromium で): 直す前は兄弟 600 で、描いた直後が向きなし 5.9 MB に対して向きあり 1,070 MB (182 倍)、
// 片付けたあとが 3.1 MB に対して 506 MB (163 倍)。線ごとにほかの線すべての点の列を作るので兄弟の数の 2 乗で増え、レビューの測定では 1,500 でページが落ちる。
// 直した形では点の列は線の本数だけになり、数 MB で済む見込み。描いた直後は片付け待ちの分で揺れるので 30 倍、片付けたあとは 10 倍で見る
test('@frames RA-03 親を含まない左から右の枠に兄弟 600: 描けて、JS のヒープが向きなしの 30 倍以内 (片付けたあとは 10 倍以内)', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'ヒープの大きさは Chromium の CDP で測る');
    const plain = await heapAfterRender(page, manySiblings(600, false));
    const directed = await heapAfterRender(page, manySiblings(600, true));
    expect([plain.lines, directed.lines], '木の線を全部描く').toEqual([601, 601]);
    expect(directed.used / plain.used, `描いた直後: 向きあり ${directed.used.toFixed(0)} MB / 向きなし ${plain.used.toFixed(0)} MB`).toBeLessThanOrEqual(30);
    expect(directed.kept / plain.kept, `片付けたあと: 向きあり ${directed.kept.toFixed(0)} MB / 向きなし ${plain.kept.toFixed(0)} MB`).toBeLessThanOrEqual(10);
});

// ---- RA-04 ----

const targetInside = (whole: 'LR' | 'TB'): string => {
    const frame = whole === 'TB' ? 'LR' : 'TB';
    return md([
        '---',
        'markdag:',
        `    direction: ${whole}`,
        '    groups:',
        `        design: { label: 設計チーム, boundary: true, direction: ${frame} }`,
        `        build: { label: 開発チーム, boundary: true, direction: ${frame} }`,
        '    relations:',
        '        join:',
        '            - 設計/* --> 実装/統合',
        '---',
        '# 計画',
        '## 設計 %design',
        '### 画面',
        '### 帳票',
        '## 実装 %build',
        '### 表の処理をつくる',
        '### 裏の処理をつくる',
        '### 統合',
    ]);
};
const UPPERS = ['表の処理をつくる', '裏の処理をつくる'];

// 行き先が枠の外で、上に兄弟がいない形 (レビュー A の 22-target-above)
const TARGET_ABOVE = md([
    '---',
    'markdag:',
    '    direction: TB',
    '    groups:',
    '        design: { label: 設計チーム, boundary: true, direction: LR }',
    '    relations:',
    '        chain:',
    '            - 計画A --> 設計',
    '        join:',
    '            - 設計/画面/* --> 報告',
    '            - 設計/* --> 報告',
    '---',
    '# 計画',
    '## 計画A',
    '### 報告',
    '### 相談',
    '## 設計 %design',
    '### 画面',
    '#### 一覧',
    '#### 登録',
    '### 帳票',
]);

test.describe('RA-04 行き先が枠の中の下の方の子にある集約の 1 本 @frames', () => {
    test('@frames 全体 TB・枠 LR: 1 本は上の兄弟の文字を通らず、列の右の外を下りて 統合 の下線の右の端に左向きの矢じりで入る', async ({ page }) => {
        const errors = await openBlank(page);
        const drawn = await draw(page, targetInside('TB'));
        const trunk = lineOf(drawn, '集約 → 統合');
        const target = nodeOf(drawn, '統合');
        const uppers = UPPERS.map((label) => nodeOf(drawn, label));
        for (const [index, upper] of uppers.entries()) expect(upper.bottom, `前提: ${UPPERS[index]} は 統合 の上の兄弟`).toBeLessThanOrEqual(target.top + TOL);
        expectClearOfTexts(drawn, trunk, [...UPPERS, '統合', '実装']);
        const [top, bottom] = [Math.min(...uppers.map((box) => box.top)), Math.max(...uppers.map((box) => box.bottom))];
        const right = Math.max(...uppers.map((box) => box.right), target.right);
        const beside = trunk.points.filter(([, y]) => y > top + TOL && y < bottom - TOL);
        expect(beside.length, '1 本は上の兄弟の横を下りる').toBeGreaterThan(0);
        expect(Math.min(...beside.map(([x]) => x)), '上の兄弟の縦の範囲では、列の右の外を通る').toBeGreaterThan(right);
        const end = last(trunk);
        expect(trunk.marker, '1 本に矢じりが付く').toBe(true);
        expect(Math.abs(end[1] - target.bottom), '終点は 統合 の下線の高さ').toBeLessThanOrEqual(END_TOL);
        expect(end[0], '終点は 統合 の下線の右の端の外').toBeGreaterThanOrEqual(target.right - TOL);
        expect(end[0], '終点は 統合 の下線の右の端のすぐ右').toBeLessThanOrEqual(target.right + ARROW_GAP_MAX);
        expectHeading(fromEnd(trunk, 2), end, '左', '1 本の矢じり');
        expect(errors).toEqual([]);
    });

    test('@frames 全体 LR・枠 TB: 1 本は間の兄弟の下線の下を渡り、統合 の下線の左の端に右向きの矢じりで入る', async ({ page }) => {
        const errors = await openBlank(page);
        const drawn = await draw(page, targetInside('LR'));
        const trunk = lineOf(drawn, '集約 → 統合');
        const target = nodeOf(drawn, '統合');
        const frame = frameOf(drawn, 'build');
        expectClearOfTexts(drawn, trunk, [...UPPERS, '統合', '実装']);
        for (const label of UPPERS) {
            const box = nodeOf(drawn, label);
            expect(box.right, `前提: ${label} は 統合 の左の兄弟`).toBeLessThanOrEqual(target.left + TOL);
            const under = trunk.points.filter(([x]) => x > box.left && x < box.right);
            expect(under.length, `1 本は ${label} の横の範囲を渡る`).toBeGreaterThan(0);
            expect(Math.min(...under.map(([, y]) => y)), `1 本は ${label} の下線の下を渡る`).toBeGreaterThan(box.bottom + ALONG_TOL);
            expect(Math.max(...under.map(([, y]) => y)), `1 本は ${label} の下で開発チームの枠の下の辺より上を渡る`).toBeLessThan(frame.bottom);
        }
        expectNear(last(trunk), [target.left, target.bottom], END_TOL, '終点は 統合 の下線の左の端');
        expectHeading(fromEnd(trunk, 2), last(trunk), '右', '1 本の矢じり');
        expect(errors).toEqual([]);
    });

    // onLayout の PlacedEdge.target は描いた線の端 (矢じりの手前の空きは含めない。design.md 7.1)
    test('@frames 守り: 全体 TB・枠 LR と 全体 LR・枠 TB の onLayout の線の端 (target) が、描いた 1 本の端と同じ', async ({ page }) => {
        const errors = await openBlank(page);
        for (const whole of ['TB', 'LR'] as const) {
            const drawn = await draw(page, targetInside(whole));
            const end = last(lineOf(drawn, '集約 → 統合'));
            for (const placed of drawn.placed.filter((item) => item.aggregate !== null)) {
                expect(Math.hypot(placed.target[0] - end[0], placed.target[1] - end[1]), `全体 ${whole}: ${placed.name} の target ${fmt(placed.target)} と描いた端 ${fmt(end)} の間`).toBeLessThanOrEqual(ARROW_GAP_MAX);
            }
        }
        expect(errors).toEqual([]);
    });

    test('@frames 守り: 上に兄弟がいない行き先 (報告) への 1 本は、枠の下を回って上の辺の中央に入る今の経路のまま', async ({ page }) => {
        const errors = await openBlank(page);
        const drawn = await draw(page, TARGET_ABOVE);
        const trunk = lineOf(drawn, '集約 → 報告');
        const target = nodeOf(drawn, '報告');
        const frame = frameOf(drawn, 'design');
        const [start, end] = [first(trunk), last(trunk)];
        expect(commandsOf(trunk), '角を 2 つ丸めた折れ線').toBe('MLQLQL');
        // 集約点から枠の下まで縦に下り、枠の下の辺の 20 下を 報告 の中央まで横に渡って、上から入る
        const lowest = trunk.points.filter(([x]) => x < start[0] - 8.5 && x > end[0] + 8.5).map(([, y]) => y);
        expect(Math.min(...lowest), '横に渡る高さは一定').toBeCloseTo(Math.max(...lowest), 1);
        expect(lowest[0]! - frame.bottom, '横に渡る高さは枠の下の辺の 20 下').toBeCloseTo(20, 1);
        expect(Math.abs(end[0] - centerX(target)), '終点は 報告 の中央の x').toBeLessThanOrEqual(TOL);
        expect(target.top - end[1], '終点は 報告 の上の辺から矢じりの空きだけ上').toBeCloseTo(4, 1);
        expectHeading(fromEnd(trunk, 2), end, '下', '1 本の矢じり');
        expect(errors).toEqual([]);
    });
});

// 集約点から行き先まで向きが変わらない形 (枠の外の通り道を通らない)。元の枠があってもなくても、
// 1 本は行き先の兄弟を、同じ端へ入る集約しない線と同じ通り道で回る
const straightInside = (whole: 'LR' | 'TB', framed: boolean, sources: string, target: string): string =>
    md([
        '---',
        'markdag:',
        `    direction: ${whole}`,
        '    groups:',
        ...(framed ? [`        design: { label: 設計チーム, boundary: true, direction: ${whole} }`] : []),
        `        build: { label: 開発チーム, boundary: true, direction: ${whole === 'TB' ? 'LR' : 'TB'} }`,
        '    relations:',
        '        join:',
        `            - ${sources} --> 実装/${target}`,
        '---',
        '# 計画',
        `## 設計${framed ? ' %design' : ''}`,
        '### 画面',
        '### 帳票',
        '## 実装 %build',
        '### 表の処理をつくる',
        '### 裏の処理をつくる',
        '### 統合',
    ]);

test.describe('RA-04 向きが変わらない集約の 1 本も行き先の兄弟を回る @frames', () => {
    for (const framed of [true, false]) {
        const from = framed ? '元の項目に枠がある' : '元の項目に枠がない';

        test(`@frames 全体 TB・行き先の枠 LR、${from}: 1 本は列の右の外を下りて 統合 の下線の右の端に左向きの矢じりで入る`, async ({ page }) => {
            const errors = await openBlank(page);
            const drawn = await draw(page, straightInside('TB', framed, '設計/*', '統合'));
            const trunk = lineOf(drawn, '集約 → 統合');
            const target = nodeOf(drawn, '統合');
            const uppers = UPPERS.map((label) => nodeOf(drawn, label));
            expectClearOfTexts(drawn, trunk, [...UPPERS, '統合', '実装']);
            const right = Math.max(...uppers.map((box) => box.right), target.right);
            const [top, bottom] = [Math.min(...uppers.map((box) => box.top)), Math.max(...uppers.map((box) => box.bottom))];
            const beside = trunk.points.filter(([, y]) => y > top + TOL && y < bottom - TOL);
            expect(beside.length, '1 本は上の兄弟の横を下りる').toBeGreaterThan(0);
            expect(Math.min(...beside.map(([x]) => x)), '上の兄弟の縦の範囲では、列の右の外を通る').toBeGreaterThan(right);
            const end = last(trunk);
            expect(trunk.marker, '1 本に矢じりが付く').toBe(true);
            expect(Math.abs(end[1] - target.bottom), '終点は 統合 の下線の高さ').toBeLessThanOrEqual(END_TOL);
            expect(end[0], '終点は 統合 の下線の右の端の外').toBeGreaterThanOrEqual(target.right - TOL);
            expect(end[0], '終点は 統合 の下線の右の端のすぐ右').toBeLessThanOrEqual(target.right + ARROW_GAP_MAX);
            expectHeading(fromEnd(trunk, 2), end, '左', '1 本の矢じり');
            for (const placed of drawn.placed.filter((item) => item.aggregate !== null)) {
                expect(Math.hypot(placed.target[0] - end[0], placed.target[1] - end[1]), `${placed.name} の target と描いた端の間`).toBeLessThanOrEqual(ARROW_GAP_MAX);
            }

            // 集約しない線 (元の項目が 1 つ) と、列の横の通り道も端も同じ
            const single = await draw(page, straightInside('TB', framed, '設計/帳票', '統合'));
            const line = lineOf(single, '帳票 → 統合', 'join');
            const node = nodeOf(single, '統合');
            const passage = line.points.filter(([, y]) => y > nodeOf(single, UPPERS[0]!).top + TOL && y < nodeOf(single, UPPERS[1]!).bottom - TOL);
            expect(beside[0]![0] - target.right, '通り道の x (行き先の右の辺から)').toBeCloseTo(passage[0]![0] - node.right, 1);
            expectNear([end[0] - target.right, end[1] - target.bottom], [last(line)[0] - node.right, last(line)[1] - node.bottom], TOL, '端 (行き先の右下の角から)');
            expect(errors).toEqual([]);
        });

        test(`@frames 全体 LR・行き先の枠 TB、${from}: 1 本は間の兄弟の下線の下を渡り、統合 の下線の左の端に右向きの矢じりで入る`, async ({ page }) => {
            const errors = await openBlank(page);
            const drawn = await draw(page, straightInside('LR', framed, '設計/*', '統合'));
            const trunk = lineOf(drawn, '集約 → 統合');
            const target = nodeOf(drawn, '統合');
            const frame = frameOf(drawn, 'build');
            expectClearOfTexts(drawn, trunk, [...UPPERS, '統合', '実装']);
            for (const label of UPPERS) {
                const box = nodeOf(drawn, label);
                const under = trunk.points.filter(([x]) => x > box.left && x < box.right);
                expect(under.length, `1 本は ${label} の横の範囲を渡る`).toBeGreaterThan(0);
                expect(Math.min(...under.map(([, y]) => y)), `1 本は ${label} の下線の下を渡る`).toBeGreaterThan(box.bottom + ALONG_TOL);
                expect(Math.max(...under.map(([, y]) => y)), `1 本は ${label} の下で開発チームの枠の下の辺より上を渡る`).toBeLessThan(frame.bottom);
            }
            expectNear(last(trunk), [target.left, target.bottom], END_TOL, '終点は 統合 の下線の左の端');
            expectHeading(fromEnd(trunk, 2), last(trunk), '右', '1 本の矢じり');
            expect(errors).toEqual([]);
        });
    }

    test('@frames 守り: 兄弟が間にいない行き先 (表の処理をつくる) への 1 本は、曲線 1 本のまま', async ({ page }) => {
        const errors = await openBlank(page);
        for (const whole of ['TB', 'LR'] as const) {
            for (const framed of [true, false]) {
                const drawn = await draw(page, straightInside(whole, framed, '設計/*', UPPERS[0]!));
                expect(commandsOf(lineOf(drawn, `集約 → ${UPPERS[0]}`)), `全体 ${whole}、元の枠${framed ? 'あり' : 'なし'}`).toBe('MC');
            }
        }
        expect(errors).toEqual([]);
    });

    test('@frames 全体 TB・行き先の枠 LR: 画面 の枝を閉じたあとも開いたあとも、1 本は行き先の兄弟の文字を通らず、下線の右の端に入る', async ({ page }) => {
        const errors = await openBlank(page);
        await draw(page, straightInside('TB', true, '設計/*', '統合').replace('### 帳票', '- 一覧\n### 帳票'));
        for (const _ of ['閉じる', '開く']) {
            await pressFold(page, '画面');
            await still(page);
            const drawn = await measure(page);
            const trunk = lineOf(drawn, '集約 → 統合');
            expectClearOfTexts(drawn, trunk, [...UPPERS, '統合', '実装']);
            expectHeading(fromEnd(trunk, 2), last(trunk), '左', '1 本の矢じり');
        }
        expect(errors).toEqual([]);
    });
});

// ---- RB-07 ----

const TITLED = (folded: string[]): string =>
    md([
        '---',
        'markdag:',
        '    relations:',
        '        join:',
        '            - 実装/* --> 公開',
        '---',
        '# 新機能',
        '## 実装',
        `### 画面${folded.includes('画面') ? ' <!-- markdag: fold -->' : ''}`,
        '- 一覧画面',
        '- 登録画面',
        '### API',
        '- 検索API',
        '- 登録API',
        '## 公開',
    ]);
const OPENED_TITLE = '一覧画面, 登録画面, 検索API, 登録API → 公開 (join)';
const FOLDED_TITLE = '画面, 検索API, 登録API → 公開 (join)';

test.describe('RB-07 集約の 1 本の説明 (title) @frames', () => {
    test('@frames 守り: 初めから開いて描いた図と、初めから 画面 を閉じて描いた図の説明', async ({ page }) => {
        await openBlank(page);
        expect((await draw(page, TITLED([]))).titles).toEqual([OPENED_TITLE]);
        expect((await draw(page, TITLED(['画面']))).titles).toEqual([FOLDED_TITLE]);
    });

    test('@frames 開いた図で 画面 を閉じると、説明が初めから閉じて描いた図と同じになり、開くと元に戻る', async ({ page }) => {
        const errors = await openBlank(page);
        await render(page, TITLED([]));
        await pressFold(page, '画面');
        await still(page);
        expect((await measure(page)).titles, '閉じたあと').toEqual([FOLDED_TITLE]);
        await pressFold(page, '画面');
        await still(page);
        expect((await measure(page)).titles, '開いたあと').toEqual([OPENED_TITLE]);
        expect(errors).toEqual([]);
    });

    test('@frames 閉じて描いた図で 画面 を開くと、説明が初めから開いて描いた図と同じになる', async ({ page }) => {
        const errors = await openBlank(page);
        await render(page, TITLED(['画面']));
        await pressFold(page, '画面');
        await still(page);
        expect((await measure(page)).titles).toEqual([OPENED_TITLE]);
        expect(errors).toEqual([]);
    });
});

// ---- RB-08 ----

// レビュー B の再現 (emptytb-20)。qa はどのノードにも付いていない
const EMPTY_GROUP = (qa: string): string =>
    md([
        '---',
        'markdag:',
        '    relations:',
        '        depends:',
        '            - N8の長い名前の項目です --> N3',
        '    groups:',
        `        qa: { label: 品質保証${qa} }`,
        '        g0: { label: G0, boundary: true }',
        '---',
        '# R',
        '## N1',
        '- N2',
        '    - N3 %g0',
        '    - N12 %g0',
        '        - N13',
        '        - N14',
        '        - N15',
        '- N4',
        '    - N5',
        '        - N6',
        '        - N7',
        '- N8の長い名前の項目です %g0',
        '    - N9の長い名前の項目です',
        '        - N10',
        '        - N11',
    ]);

test('@frames RB-08 どのノードにも付いていないグループに direction: TB を書いても、描いた図 (ノード、線、枠) が変わらない', async ({ page }) => {
    const errors = await openBlank(page);
    const without = await draw(page, EMPTY_GROUP(''));
    const withDirection = await draw(page, EMPTY_GROUP(', direction: TB'));
    expect(withDirection.nodes, 'ノードの矩形').toEqual(without.nodes);
    expect(withDirection.frames, '枠').toEqual(without.frames);
    expect(withDirection.lines.map(({ name, d }) => ({ name, d })), '線').toEqual(without.lines.map(({ name, d }) => ({ name, d })));
    expect(errors).toEqual([]);
});

// ---- GUI 編集 ----

type EditorWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
};
type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

const EDITOR_VIEWPORT = { width: 1400, height: 1000 };

async function settle(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 200)))));
}

async function mount(page: Page, source: string): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize(EDITOR_VIEWPORT);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, viewport }) => {
            const target = window as unknown as EditorWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            container.style.width = `${viewport.width}px`;
            container.style.height = `${viewport.height}px`;
            target.editor = target.editorHarness.editor.mountEditor(container, source, { mode: 'edit', animate: false });
        },
        { source, viewport: EDITOR_VIEWPORT },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await settle(page);
    return errors;
}

async function selectedLabel(page: Page): Promise<string> {
    return page.evaluate(() => {
        const editor = (window as unknown as EditorWindow).editor!;
        const selection = editor.getSelection();
        const nodes = editor.view.getDocument()?.parsed.nodes ?? [];
        return selection.kind === 'nodes' ? selection.nodes.map((node) => nodes.find((item) => item.id === node.id)?.refText ?? `?${node.id}`).join() : selection.kind;
    });
}

// ノードの箱の真ん中を押して選ぶ。選択があれば先に Esc で外す (コンテキストメニューが押したいノードに重なることがあるため)
async function selectNode(page: Page, label: string): Promise<void> {
    if ((await selectedLabel(page)) === label) return;
    await page.keyboard.press('Escape');
    await settle(page);
    const at = await page.evaluate((label) => {
        const { view } = (window as unknown as EditorWindow).editor!;
        const id = view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id;
        const rect = id === undefined ? undefined : view.nodeRects([id]).get(id);
        const origin = document.querySelector('#a .mdag-editor')?.getBoundingClientRect();
        return rect && origin ? { x: origin.x + rect.x + rect.width / 2, y: origin.y + rect.y + rect.height / 2 } : null;
    }, label);
    if (!at) throw new Error(`「${label}」の箱がない`);
    await page.mouse.click(at.x, at.y);
    await settle(page);
    expect(await selectedLabel(page), `「${label}」を選んでいる`).toBe(label);
}

// from を選んで key を times 回押し、順に選んだノード
async function walk(page: Page, from: string, key: ArrowKey, times: number): Promise<string[]> {
    await selectNode(page, from);
    const visited: string[] = [];
    for (let i = 0; i < times; i += 1) {
        await page.keyboard.press(key);
        await settle(page);
        visited.push(await selectedLabel(page));
    }
    return visited;
}

async function step(page: Page, from: string, key: ArrowKey): Promise<string> {
    return (await walk(page, from, key, 1))[0]!;
}

test.describe('RB-03 親を含まない枠の中の、向きが外と同じに戻る枠の根の矢印キー', () => {
    test('@editor 全体 LR・枠 TB: 登録画面 の → は 検索API、検索API の ← は 登録画面、↑ は親の 運用。一覧画面 の ← は回って 検索API', async ({ page }) => {
        const errors = await mount(page, entryNested('LR', true));
        const moves = {
            '登録画面 →': await step(page, '登録画面', 'ArrowRight'),
            '検索API ←': await step(page, '検索API', 'ArrowLeft'),
            '検索API ↑': await step(page, '検索API', 'ArrowUp'),
            '一覧画面 ←': await step(page, '一覧画面', 'ArrowLeft'),
        };
        expect(moves).toEqual({ '登録画面 →': '検索API', '検索API ←': '登録画面', '検索API ↑': '運用', '一覧画面 ←': '検索API' });
        expect(errors).toEqual([]);
    });

    test('@editor 全体 TB・枠 LR: 登録画面 の ↓ は 検索API、検索API の ↑ は 登録画面、← は親の 運用。一覧画面 の ↑ は回って 検索API', async ({ page }) => {
        const errors = await mount(page, entryNested('TB', true));
        const moves = {
            '登録画面 ↓': await step(page, '登録画面', 'ArrowDown'),
            '検索API ↑': await step(page, '検索API', 'ArrowUp'),
            '検索API ←': await step(page, '検索API', 'ArrowLeft'),
            '一覧画面 ↑': await step(page, '一覧画面', 'ArrowUp'),
        };
        expect(moves).toEqual({ '登録画面 ↓': '検索API', '検索API ↑': '登録画面', '検索API ←': '運用', '一覧画面 ↑': '検索API' });
        expect(errors).toEqual([]);
    });

    // 子へ進むキーは枠 (アプリ) の向きのもの。閉じた枝もそのキーで開く (内側の API班 の向きのキーは隣の兄弟へ移り、枝は開かない)
    for (const [whole, childKey, siblingKey] of [
        ['LR', 'ArrowDown', 'ArrowRight'],
        ['TB', 'ArrowRight', 'ArrowDown'],
    ] as const) {
        test(`@editor 全体 ${whole}: 検索API の枝を閉じて ${childKey} を押すと、枝が開いて 条件 へ移る`, async ({ page }) => {
            const errors = await mount(page, entryNested(whole, true));
            await page.evaluate(() => {
                const { view } = (window as unknown as EditorWindow).editor!;
                view.setFolded(view.getDocument()!.parsed.nodes.filter((node) => node.refText === '検索API').map((node) => node.id));
            });
            await settle(page);
            const folded = () => page.evaluate(() => (window as unknown as EditorWindow).editor!.view.getFolded().length);
            expect(await folded(), '前提: 枝が閉じている').toBe(1);
            expect(await step(page, '検索API', siblingKey), `${siblingKey} は隣の兄弟へ`).toBe('一覧画面');
            expect(await folded()).toBe(1);
            expect(await step(page, '検索API', childKey)).toBe('条件');
            expect(await folded()).toBe(0);
            expect(errors).toEqual([]);
        });
    }
});

// レビュー A の再現
const CHAINED = md([
    '---',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    '            - 要件 --> 設計の詳しい検討と合意 --> 実装 --> 公開とお知らせの準備',
    '---',
    '# 新機能',
    '## 要件',
    '## 設計の詳しい検討と合意',
    '## 実装',
    '## 公開とお知らせの準備',
]);

const STEPS = ['ブランチを切る', '変更を入れる', 'レビューを受ける', 'ビルドする', '単体テスト', '結合テスト', 'ステージングに出す', '動作確認', '本番に出す'];

// design/samples/steps-tb.md の写し (3 つずつ同じ枠のグループに入る 9 つの見出しを 1 本の chain でつなぐ)
const STEPS_TB = md([
    '---',
    'title: リリース作業の手順',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    `            - ${STEPS.join(' --> ')}`,
    '    groups:',
    ...[
        ['dev', '開発', '#3B7DD8'],
        ['ci', 'CI', '#8A5FC2'],
        ['release', 'リリース', '#E0A100'],
    ].flatMap(([id, label, color]) => [`        ${id}:`, `            label: ${label}`, `            color: "${color}"`, '            boundary: true']),
    '---',
    '',
    '# リリース作業の手順',
    '',
    ...STEPS.map((step, index) => `## ${step} %${['dev', 'ci', 'release'][Math.floor(index / 3)]}`),
]);

test.describe('RA-05 上から下に chain でつないだ見出しの矢印キー', () => {
    test('@editor 新機能 の ↓ はいちばん上の 要件、要件 から → を押すと画面の上からの順に移って回る', async ({ page }) => {
        const errors = await mount(page, CHAINED);
        expect(await step(page, '新機能', 'ArrowDown'), '新機能 の ↓').toBe('要件');
        expect(await walk(page, '要件', 'ArrowRight', 4), '要件 から → を 4 回').toEqual(['設計の詳しい検討と合意', '実装', '公開とお知らせの準備', '要件']);
        expect(await walk(page, '要件', 'ArrowLeft', 2), '要件 から ← を 2 回').toEqual(['公開とお知らせの準備', '実装']);
        expect(errors).toEqual([]);
    });

    test('@editor steps-tb: ルートの ↓ は ブランチを切る、→ は書いた順 (画面の上からの順) に最後まで移る', async ({ page }) => {
        const errors = await mount(page, STEPS_TB);
        expect(await step(page, 'リリース作業の手順', 'ArrowDown'), 'ルートの ↓').toBe('ブランチを切る');
        expect(await walk(page, 'ブランチを切る', 'ArrowRight', STEPS.length)).toEqual([...STEPS.slice(1), 'ブランチを切る']);
        expect(errors).toEqual([]);
    });
});
