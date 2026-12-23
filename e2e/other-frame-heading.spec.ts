// 左から右の図で、枠をまたぐ線が、間にある別の枠 (上から下の範囲) の見出しの下を回る (2026-12-24、design.md 7.1 の「別の枠の見出しの下を回る線」)。
// 前は API → 公開 が、間の 検証 の下線と開閉の丸に重なって走っていた。決まり:
//   見出しの文字、下線 (下の辺から 4 まで)、開閉の丸のどれかにかかる線は、かかった見出しの列の下を横にまっすぐ渡る
//   始点がかかった見出しの中央より上で、同じ枠に上の列があれば、上の列の下を渡る
//   線の端は変えない。後ろへ戻る線と、集約点から出る 1 本も同じ
//   かからない線、左から右の範囲の見出し、direction を書かない図は、曲線 1 本のまま
// 期待は関係 (どの見出しの下で、何の上か) で書き、座標は断定しない。
// どの見出しを選ぶかは crates/markdag-core/tests/other_frame_heading.rs。先に npm run build
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1400, height: 1000 };
const STEP = 0.5;
const TOL = 0.5;
const FOLD_RADIUS = 6;
// 下線にかかるとみる、文字の下の辺からの深さ
const UNDERLINE_DEPTH = 4;
// 2 本が重なって見える間隔 (線の太さ 1.5 に余裕を足したもの)
const OVERLAP = 2;
// 同じ端へ横向きに入る 2 本が、矢じりの手前で寄っていく長さ
const NEAR_END = 30;
// 下線の太さの半分までは、線の端が下線の高さにあるとみる
const END_TOL = 2;
// 枝の開け閉めの動きが終わるまで
const SETTLE_MS = 600;

type Point = [number, number];
interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
interface Heading extends Box {
    fold: Point | null;
}
interface Line {
    d: string;
    points: Point[];
}
interface Drawn {
    nodes: Record<string, Heading>;
    frames: Record<string, Box>;
    // 「元 → 行き先」。集約点から出る 1 本は「集約点 → 行き先」
    lines: Record<string, Line>;
}

type FrameDirection = 'LR' | 'TB' | null;
type Team = 'design' | 'build' | 'qa';
type Teams = Partial<Record<Team, FrameDirection>>;

const TEAMS: Record<Team, { label: string; color: string; lines: string[] }> = {
    design: { label: '設計チーム', color: '#3B7DD8', lines: ['## 設計 %design', '### 画面', '### API', ''] },
    build: { label: '開発チーム', color: '#8A5FC2', lines: ['## 実装 %build', '### フロント', ''] },
    qa: { label: '品質保証', color: '#E0A100', lines: ['## 検証 %qa', '### 結合テスト', ''] },
};

interface Shape {
    // null は図全体の direction を書かない
    direction?: 'LR' | null;
    chain?: string[];
    depends?: string;
    join?: string;
    // 枠ごとの向き。書かない枠は、見出しごと図に入れない
    teams?: Teams;
    // 枠のない見出し
    before?: string[];
    after?: string[];
}

const BRANCHED = ['設計 --> 実装', '設計 --> 検証 --> 公開'];
const STRAIGHT = ['設計 --> 検証 --> 公開'];
const ALL_TB: Teams = { design: 'TB', build: 'TB', qa: 'TB' };
const TWO_TB: Teams = { design: 'TB', qa: 'TB' };

function source({ direction = 'LR', chain = BRANCHED, depends, join, teams = ALL_TB, before = [], after = ['公開'] }: Shape): string {
    const used = (Object.keys(TEAMS) as Team[]).filter((team) => teams[team] !== undefined);
    return [
        '---',
        'markdag:',
        ...(direction ? [`    direction: ${direction}`] : []),
        '    relations:',
        '        chain:',
        ...chain.map((line) => `            - ${line}`),
        ...(depends ? ['        depends:', `            - ${depends}`] : []),
        ...(join ? ['        join:', `            - ${join}`] : []),
        '    groups:',
        ...used.flatMap((team) => [
            `        ${team}:`,
            `            label: ${TEAMS[team].label}`,
            `            color: "${TEAMS[team].color}"`,
            '            boundary: true',
            ...(teams[team] ? [`            direction: ${teams[team]}`] : []),
        ]),
        '---',
        '',
        '# 新機能',
        '',
        ...before.flatMap((label) => [`## ${label}`, '']),
        ...used.flatMap((team) => TEAMS[team].lines),
        ...after.flatMap((label) => [`## ${label}`, '']),
    ].join('\n');
}

// 関門で見せた文書 (records/picked-final-gate/pictures/q2.md) と同じ形
const GATE = source({ depends: 'API --> 公開' });
const FROM_SCREEN = source({ depends: '画面 --> 公開' });
const ONE_COLUMN = source({ chain: STRAIGHT, depends: 'API --> 公開', teams: TWO_TB });
const TWO_FRAMES = source({ chain: ['要件 --> 設計 --> 実装', '設計 --> 検証 --> 公開'], depends: '要件 --> 公開', before: ['要件'] });
const BACK = source({ depends: '公開 --> API' });
// 枠の外の通り道を通る集約 (枠の中だけ上から下) と、集約点からまっすぐ行き先へ向かう集約 (枠の中も左から右)
const JOIN_OUTSIDE = source({ join: '設計/* --> 公開' });
const JOIN_STRAIGHT = source({ chain: STRAIGHT, join: '設計/* --> 公開', teams: { design: null, qa: 'TB' } });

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
    const problems = await page.evaluate(
        async ({ text, animate }) => {
            const w = window as any;
            w.__d?.destroy();
            w.__d = w.markdag.render(document.getElementById('a'), text, { animate, theme: 'dark', onLayout: (snapshot: unknown) => (w.__snapshot = snapshot) });
            await document.fonts.ready;
            await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
            return w.__d.diagnostics.map((item: any) => `${item.severity} ${item.code}`);
        },
        { text, animate },
    );
    expect(problems, '文書の診断').toEqual([]);
}

async function setClosed(page: Page, labels: string[]): Promise<void> {
    await page.evaluate((labels) => {
        const { view } = (window as any).__d;
        view.setFolded(view.nodes.filter((node: any) => labels.includes(node.refText)).map((node: any) => node.id));
    }, labels);
    await page.waitForTimeout(SETTLE_MS);
}

async function measure(page: Page): Promise<Drawn> {
    return page.evaluate((step) => {
        const w = window as any;
        const root = document.getElementById('a')!;
        const labelOf = (id: string): string => w.__d.view.nodes.find((node: any) => node.id === Number(id)).refText;
        const out: Drawn = { nodes: {}, frames: {}, lines: {} };
        // foldOffset は画面の長さなので、図の座標に戻す
        const { k } = w.__d.view.getTransform();
        for (const [id, rect] of w.__snapshot.rects as Map<number, { x: number; y: number; width: number; height: number }>) {
            if (rect.width <= 0) continue;
            const fold = w.__d.view.foldOffset(id);
            out.nodes[labelOf(String(id))] = { left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height, fold: fold ? [rect.x + fold.x / k, rect.y + fold.y / k] : null };
        }
        for (const rect of root.querySelectorAll<SVGRectElement>('rect.mdag-frame')) {
            let next = rect.nextElementSibling;
            while (next && !next.classList.contains('mdag-frame-label')) next = next.nextElementSibling;
            const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) => Number(rect.getAttribute(name)));
            out.frames[next?.textContent ?? ''] = { left: x!, right: x! + width!, top: y!, bottom: y! + height! };
        }
        for (const path of root.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')) {
            const d = path.getAttribute('d');
            const key = /^([a-z]+):(?:.*[^0-9])?([0-9]+)>([0-9]+)$/.exec(path.dataset.key!);
            if (!d || !key) continue;
            const length = path.getTotalLength();
            const points = Array.from({ length: Math.ceil(length / step) + 1 }, (_, index): [number, number] => {
                const point = path.getPointAtLength(Math.min(length, index * step));
                return [point.x, point.y];
            });
            out.lines[`${key[1] === 'aggregate' ? '集約点' : labelOf(key[2]!)} → ${labelOf(key[3]!)}`] = { d, points };
        }
        return out;
    }, STEP);
}

function lineOf(drawn: Drawn, name: string): Line {
    const line = drawn.lines[name];
    if (!line) throw new Error(`線「${name}」がない (${Object.keys(drawn.lines).join('、')})`);
    return line;
}

const lengthOf = (points: Point[]): number => points.length * STEP;

// 線が、両端のほかのノードの文字を通らず、headings の下線と開閉の丸にもかからない
function expectClear(drawn: Drawn, name: string, headings: string[]): void {
    const { points } = lineOf(drawn, name);
    const ends = name.split(' → ');
    for (const [label, box] of Object.entries(drawn.nodes)) {
        if (ends.includes(label)) continue;
        const text = points.filter(([x, y]) => x > box.left + TOL && x < box.right - TOL && y > box.top + TOL && y < box.bottom - TOL);
        expect.soft(lengthOf(text), `${name} が「${label}」の文字を通る長さ`).toBe(0);
    }
    for (const label of headings) {
        const box = drawn.nodes[label]!;
        const under = points.filter(([x, y]) => x > box.left && x < box.right && y > box.bottom - TOL && y < box.bottom + UNDERLINE_DEPTH - TOL);
        expect.soft(lengthOf(under), `${name} が「${label}」の下線に重なる長さ`).toBe(0);
        if (!box.fold) continue;
        const near = Math.min(...points.map(([x, y]) => Math.hypot(x - box.fold![0], y - box.fold![1])));
        expect.soft(near, `${name} から「${label}」の開閉の丸の中心までの距離`).toBeGreaterThan(FOLD_RADIUS);
    }
}

interface Passage {
    // この見出しの下
    under: string;
    // このノードの文字の上、または、この枠の下の辺の上
    above: { node: string } | { frame: string };
    // 横に渡る範囲の左の端と右の端のノード
    across: [string, string];
}

// 横に渡る範囲の全部で、高さを変えずに、見出しの下線より下、次のものより上を通る
function expectPassage(drawn: Drawn, name: string, { under, above, across }: Passage): void {
    const left = drawn.nodes[across[0]]!.left;
    const right = drawn.nodes[across[1]]!.right;
    const part = lineOf(drawn, name).points.filter(([x]) => x >= left && x <= right);
    const [xs, ys] = [part.map(([x]) => x), part.map(([, y]) => y)];
    const what = `${name} が「${across[0]}」の左の端から「${across[1]}」の右の端まで`;
    expect(part.length, `${what}を通る`).toBeGreaterThan(0);
    expect(Math.max(...xs) - Math.min(...xs), `${what}を渡りきる`).toBeGreaterThan(right - left - 2 * STEP);
    expect(Math.min(...ys), `${what}、「${under}」の下線より下を通る`).toBeGreaterThan(drawn.nodes[under]!.bottom + UNDERLINE_DEPTH - TOL);
    if ('node' in above) expect(Math.max(...ys), `${what}、「${above.node}」の文字より上を通る`).toBeLessThan(drawn.nodes[above.node]!.top);
    else expect(Math.max(...ys), `${what}、${above.frame}の枠の下の辺より上を通る`).toBeLessThan(drawn.frames[above.frame]!.bottom);
    expect(Math.max(...ys) - Math.min(...ys), `${what}の高さの変わり`).toBeLessThan(1);
}

// 下線の from の側の端から出て、下線の to の側の端へ横向きに入る
function expectEnds(drawn: Drawn, name: string, from: 'left' | 'right', to: 'left' | 'right'): void {
    const { points } = lineOf(drawn, name);
    const [source, target] = name.split(' → ').map((label) => drawn.nodes[label]!) as [Heading, Heading];
    const [start, end] = [points[0]!, points.at(-1)!];
    expect(Math.abs(start[0] - source[from]), `${name} の始点の、下線の端からのずれ`).toBeLessThan(TOL);
    expect(Math.abs(start[1] - source.bottom), `${name} の始点の、下線の高さからのずれ`).toBeLessThan(END_TOL);
    expect(Math.abs(end[0] - target[to]), `${name} の終点の、下線の端からのずれ`).toBeLessThan(TOL);
    expect(Math.abs(end[1] - target.bottom), `${name} の終点の、下線の高さからのずれ`).toBeLessThan(END_TOL);
    const before = points.at(-1 - 2 / STEP)!;
    expect(Math.abs(before[0] - end[0]), `${name} は横向きに入る`).toBeGreaterThan(Math.abs(before[1] - end[1]));
}

// 両端で横向きの曲線 1 本 (間で曲がらない、左から右の線のふだんの形)
function expectPlainCurve(drawn: Drawn, name: string): void {
    const { d } = lineOf(drawn, name);
    expect(d, `${name} は曲線 1 本`).toMatch(/^M[-0-9.,e ]+C[-0-9.,e ]+$/);
    const [sx, sy, ax, ay, bx, by, tx, ty] = d.match(/-?[0-9.]+(?:e-?[0-9]+)?/g)!.map(Number) as [number, number, number, number, number, number, number, number];
    const middle = (sx + tx) / 2;
    for (const [value, plain] of [[ax, middle], [ay, sy], [bx, middle], [by, ty]] as Point[]) expect(Math.abs(value - plain), `${name} の曲がり方 (${d})`).toBeLessThan(0.01);
}

const side = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

// 2 本が交わる回数。excluded の中の区間は数えない
function crossings(a: Point[], b: Point[], excluded: (point: Point) => boolean): number {
    let count = 0;
    for (let i = 1; i < a.length; i += 1) {
        const [p, q] = [a[i - 1]!, a[i]!];
        if (excluded(p) || excluded(q)) continue;
        for (let j = 1; j < b.length; j += 1) {
            const [r, s] = [b[j - 1]!, b[j]!];
            // 片方の端だけを含めて、区間の境で同じ交わりを 2 回数えない
            if (side(r, s, p) >= 0 !== side(r, s, q) >= 0 && side(p, q, r) >= 0 !== side(p, q, s) >= 0) count += 1;
        }
    }
    return count;
}

const UNDER_VERIFY: Passage = { under: '検証', above: { node: '結合テスト' }, across: ['結合テスト', '結合テスト'] };
const UNDER_INTEGRATION: Passage = { under: '結合テスト', above: { frame: '品質保証' }, across: ['結合テスト', '結合テスト'] };
const UNDER_DESIGN: Passage = { under: '設計', above: { node: '画面' }, across: ['画面', 'API'] };

test.describe('@frames @layout-direction 別の枠の見出しの下を回る線', () => {
    let errors: string[];
    test.beforeEach(async ({ page }) => {
        errors = await open(page);
    });
    test.afterEach(() => {
        expect(errors).toEqual([]);
    });

    // ---- 関門で見せた形 (API → 公開 が 検証 に重なっていた) ----

    test('API → 公開 は 検証 の文字、下線、開閉の丸にかからない', async ({ page }) => {
        await render(page, GATE);
        expectClear(await measure(page), 'API → 公開', ['実装', 'フロント', '検証', '結合テスト']);
    });

    test('API → 公開 は 検証 の下で 結合テスト の上を横に渡る', async ({ page }) => {
        await render(page, GATE);
        expectPassage(await measure(page), 'API → 公開', UNDER_VERIFY);
    });

    test('API → 公開 は 検証 → 公開 と、公開 の手前を除いて重ならない', async ({ page }) => {
        await render(page, GATE);
        const drawn = await measure(page);
        const other = lineOf(drawn, '検証 → 公開').points;
        const end = drawn.nodes['公開']!.left - NEAR_END;
        const together = lineOf(drawn, 'API → 公開').points.filter(([x, y]) => x < end && other.some(([u, v]) => Math.hypot(u - x, v - y) < OVERLAP));
        expect(lengthOf(together), '2 本が重なる長さ').toBe(0);
    });

    test('API → 公開 は 検証 → 結合テスト と 1 回だけ交わり、ほかの線とは交わらない', async ({ page }) => {
        await render(page, GATE);
        const drawn = await measure(page);
        const end = drawn.nodes['公開']!.left - NEAR_END;
        const found = Object.keys(drawn.lines)
            .filter((name) => name !== 'API → 公開')
            .map((name): [string, number] => [name, crossings(lineOf(drawn, 'API → 公開').points, lineOf(drawn, name).points, ([x]) => x > end)])
            .filter(([, count]) => count > 0);
        expect(Object.fromEntries(found), '交わる線と回数').toEqual({ '検証 → 結合テスト': 1 });
    });

    test('守り: API → 公開 の端は、API の下線の右の端と 公開 の下線の左の端', async ({ page }) => {
        await render(page, GATE);
        expectEnds(await measure(page), 'API → 公開', 'right', 'left');
    });

    // ---- ほかの形 ----

    test('同じ枠の兄弟 API の下を回った 画面 → 公開 も、検証 の下を渡る', async ({ page }) => {
        await render(page, FROM_SCREEN);
        const drawn = await measure(page);
        expectClear(drawn, '画面 → 公開', ['実装', 'フロント', '検証', '結合テスト']);
        expectPassage(drawn, '画面 → 公開', UNDER_VERIFY);
    });

    test('守り: 画面 → 公開 は、同じ枠の兄弟 API の下を今までどおり回る', async ({ page }) => {
        await render(page, FROM_SCREEN);
        const drawn = await measure(page);
        const api = drawn.nodes['API']!;
        const part = lineOf(drawn, '画面 → 公開').points.filter(([x]) => x > api.left && x < api.right);
        expect(Math.min(...part.map(([, y]) => y)), 'API の下線より下').toBeGreaterThan(api.bottom);
        expect(Math.max(...part.map(([, y]) => y)), '設計チームの枠の下の辺より上').toBeLessThan(drawn.frames['設計チーム']!.bottom);
        expectEnds(drawn, '画面 → 公開', 'right', 'left');
    });

    test('1 列に並ぶ図の API → 公開 は、結合テスト の下で枠の下の辺より上を渡る', async ({ page }) => {
        await render(page, ONE_COLUMN);
        const drawn = await measure(page);
        const [api, integration] = [drawn.nodes['API']!, drawn.nodes['結合テスト']!];
        expect(api.bottom, '前提: 始点は 結合テスト の中央より下').toBeGreaterThan((integration.top + integration.bottom) / 2);
        expectClear(drawn, 'API → 公開', ['検証', '結合テスト']);
        expectPassage(drawn, 'API → 公開', UNDER_INTEGRATION);
        expectEnds(drawn, 'API → 公開', 'right', 'left');
    });

    test('間の枠が 2 つある 要件 → 公開 は、設計 と 検証 のどちらの下も渡る', async ({ page }) => {
        await render(page, TWO_FRAMES);
        const drawn = await measure(page);
        expectClear(drawn, '要件 → 公開', ['設計', '画面', 'API', '実装', 'フロント', '検証', '結合テスト']);
        expectPassage(drawn, '要件 → 公開', UNDER_DESIGN);
        expectPassage(drawn, '要件 → 公開', UNDER_VERIFY);
        expectEnds(drawn, '要件 → 公開', 'right', 'left');
    });

    test('後ろへ戻る 公開 → API も、検証 の下を渡る', async ({ page }) => {
        await render(page, BACK);
        const drawn = await measure(page);
        expect(drawn.nodes['API']!.right, '前提: API は 公開 より左').toBeLessThan(drawn.nodes['公開']!.left);
        expectClear(drawn, '公開 → API', ['実装', 'フロント', '検証', '結合テスト']);
        expectPassage(drawn, '公開 → API', UNDER_VERIFY);
        expectEnds(drawn, '公開 → API', 'left', 'right');
    });

    for (const [name, text, headings] of [
        ['枠の外の通り道を通る 1 本', JOIN_OUTSIDE, ['実装', 'フロント', '検証', '結合テスト']],
        ['集約点からまっすぐ向かう 1 本', JOIN_STRAIGHT, ['検証', '結合テスト']],
    ] as Array<[string, string, string[]]>) {
        test(`集約点から 公開 への ${name}も、間の別の枠の見出しにかからない`, async ({ page }) => {
            await render(page, text);
            expectClear(await measure(page), '集約点 → 公開', headings);
        });
    }

    // ---- 枝を閉じたときと開き直したとき ----

    test('検証 の枝を閉じると、残った開閉の丸にも API → 公開 はかからない', async ({ page }) => {
        await render(page, GATE, true);
        await setClosed(page, ['検証']);
        const drawn = await measure(page);
        expect(Object.keys(drawn.nodes), '前提: 結合テスト は消えている').not.toContain('結合テスト');
        expect(drawn.nodes['検証']!.fold, '前提: 検証 の丸は残っている').not.toBeNull();
        expectClear(drawn, 'API → 公開', ['実装', 'フロント', '検証']);
    });

    test('検証 の枝を閉じて開き直すと、初めから描いた形に戻り、検証 にかからない', async ({ page }) => {
        await render(page, GATE);
        const first = await measure(page);
        await render(page, GATE, true);
        await setClosed(page, ['検証']);
        await setClosed(page, []);
        const drawn = await measure(page);
        expectClear(drawn, 'API → 公開', ['実装', 'フロント', '検証', '結合テスト']);
        const [a, b] = [lineOf(first, 'API → 公開').points, lineOf(drawn, 'API → 公開').points];
        expect(b.length, '線の長さ').toBe(a.length);
        expect(Math.max(...a.map(([x, y], index) => Math.hypot(x - b[index]![0], y - b[index]![1]))), '初めから描いた線とのずれ').toBeLessThan(0.1);
    });

    // ---- 守り: かからない線と、相手にしない見出し ----

    test('守り: 1 列に並ぶ図で 検証 の枝を閉じると、かからなくなった API → 公開 は曲線 1 本', async ({ page }) => {
        await render(page, ONE_COLUMN, true);
        await setClosed(page, ['検証']);
        const drawn = await measure(page);
        expectClear(drawn, 'API → 公開', ['検証']);
        expectPlainCurve(drawn, 'API → 公開');
    });

    // 調査 は左から右の範囲 (図全体) にいるので、公開 と API を結ぶ線がその文字を通っても相手にしない
    const survey = (depends: string) => source({ chain: ['設計 --> 検証', '設計 --> 調査 --> 公開'], depends, teams: TWO_TB, after: ['調査', '公開'] });
    const KEEP: Array<{ name: string; text: string; lines: string[] }> = [
        { name: '見出しにかからない chain の線', text: GATE, lines: ['設計 → 実装', '設計 → 検証', '検証 → 公開'] },
        { name: '間の枠の下を離れて通る線', text: survey('API --> 公開'), lines: ['API → 公開'] },
        { name: '間の枠の下を離れて後ろへ戻る線', text: survey('公開 --> API'), lines: ['公開 → API'] },
        { name: '見出しにかからない集約の 1 本', text: source({ join: '設計/* --> 公開', teams: { design: null, build: 'TB', qa: 'TB' } }), lines: ['集約点 → 公開'] },
        { name: '間の枠だけが左から右の図の線', text: source({ depends: 'API --> 公開', teams: { design: 'TB', build: 'TB', qa: 'LR' } }), lines: ['API → 公開'] },
        { name: '枠がどれも左から右の図の線', text: source({ depends: 'API --> 公開', teams: { design: 'LR', build: 'LR', qa: 'LR' } }), lines: ['API → 公開'] },
        { name: '枠に direction を書かない図の線', text: source({ depends: 'API --> 公開', teams: { design: null, build: null, qa: null } }), lines: ['API → 公開'] },
        { name: 'direction をどこにも書かない図の線', text: source({ direction: null, depends: 'API --> 公開', teams: { design: null, build: null, qa: null } }), lines: ['API → 公開'] },
    ];
    for (const { name, text, lines } of KEEP) {
        test(`守り: ${name}は曲線 1 本のまま`, async ({ page }) => {
            await render(page, text);
            const drawn = await measure(page);
            for (const line of lines) expectPlainCurve(drawn, line);
        });
    }

    test('守り: 枠の外の通り道を通る集約の 1 本は、見出しにかからなければ 公開 までまっすぐ', async ({ page }) => {
        await render(page, source({ chain: STRAIGHT, join: '設計/* --> 公開', teams: TWO_TB }));
        const drawn = await measure(page);
        expectClear(drawn, '集約点 → 公開', ['検証', '結合テスト']);
        const { left } = drawn.frames['品質保証']!;
        const heights = lineOf(drawn, '集約点 → 公開').points.filter(([x]) => x > left).map(([, y]) => y);
        expect(Math.max(...heights.map((y) => Math.abs(y - drawn.nodes['公開']!.bottom))), '公開 の下線の高さからのずれ').toBeLessThan(END_TOL);
    });
});
