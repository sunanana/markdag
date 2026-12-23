// 全体 TB・枠 LR で、枠をまたぐ線と上へ戻る線を兄弟の右の外へ回す (縦積みと枠ごとの向きの計画、2026-12-23 の承認の関門 4/15 と 6/15 の b)。
// 左から右の枠の中では兄弟が縦に並ぶので、下の兄弟へ上から入る線 (枠をまたぐ depends) と、下の兄弟から上へ戻る線が、
// 上の兄弟の下線のすぐそばを横に走っていた (組み合わせの表の 3-18 と 3-22)。ユーザーが選んだ形:
//   4/15 (案の絵 records/picked-entry-shapes/approve-examples-answer/for-mini-1223/t3-cross-b-right.png):
//     枠をまたぐ線 要件 → バック は、上の兄弟 フロント の文字の右 (開発チームの枠の右の辺の内側) を下りて、
//     バック の下線の右の端に左向きの矢じりで入る。赤い線 画面 → フロント と 1 回交わるのはユーザーに伝えてある。
//   6/15 (案の絵 t3-cycle-b-right.png):
//     上へ戻る線 バック → API は、バック の下線の右の端から出て、フロント の右 (開発チームの枠の右の辺の内側) を上り、
//     枠の上を渡って API の下線へ下から入る。ほかの線と交わらない。
// 描いた SVG の path で見ること (通る側、つなぐ所、交わる回数。座標と間隔の px は断定しない):
//   (x1)(y1) 前提: フロント は バック の真上にいる (左から右の枠の中で縦に並ぶ兄弟)
//   (x2)(y3) フロント の文字の矩形に入らず、下線のそば (縦の差 ALONG_TOL 以内) を走らない
//   (x3) バック の下線の右の端で終わり、終わりの向きが左 (矢じりが左を向く)
//   (y2) バック の下線の右の端から出て、右へ向かう
//   (x4)(y4) フロント の縦の範囲を通る部分が、フロント の文字の右の辺と開発チームの枠の右の辺の間にある
//   (y5) API の下線の下で終わり、下から上へ入る (矢じりが上を向く)
//   (x5)(y6) 交わる線と回数 (出る所のそばは数えない)
//   (c1) どの枠の辺にも沿わない (横切るのはよい)
//   (c2) どのノードの文字の矩形にも入らない
//   (c3) 両端のノードのほかの下線に沿わない
// 守り: 枠も上から下の a (t3-cross-a、t3-cycle-a) は 7.1 の端のまま (兄弟が横に並ぶので当たらない)。
// direction を書かない d は「現状の確認」のコピーとの比べで見るので、ここでは足さない。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る (e2e/edge-opposite-side.spec.ts と同じ開き方と測り方)。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1800, height: 1400 };
// 数値の許容 (図の座標)。辺に触れるだけ、計算の誤差は重なりとみない
const TOL = 0.5;
// path を点に分ける間隔 (path の長さの単位)
const STEP = 0.5;
// 兄弟の下線のそばとみる縦の差。前の 3-22 は フロント の下線から 9 以内を 37px 走っていた (3 以内では 0) ので 9 で見る
const ALONG_TOL = 9;
// 両端でないノードの下線に沿うとみる長さ (組み合わせの表の測り方 combos-along と同じ 5px、縦の差 3 以内)
const UNDERLINE_ALONG_MIN = 5;
const UNDERLINE_TOL = 3;
// 枠の辺に沿うとみる長さ。横切るときに辺の TOL 以内に入る点の長さ (斜めに横切っても 2 ほど) より長いもの
const FRAME_ALONG_MIN = 3;
// 端の点が下線の高さとみる許容 (下線の太さの半分を含む)
const UNDERLINE_Y_TOL = 2;
// 矢じりを付ける線の先と、行き先の辺の間 (design.md 7.2 の ARROW_GAP 4) に余裕を足した、終点が端から離れてよい距離
const ARROW_GAP_MAX = 8;
// 端の向きを測る、端からの path の長さ
const END_PROBE = 2;
// 出る所 (始点) のそばは、同じ所から出るほかの線と接するので交わりを数えない
const START_NEAR = 8;
// 交わりの点をまとめる距離 (点に分けた区間の境で同じ交わりを 2 回数えないため)
const HIT_MERGE = 3;

type Point = [number, number];

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

const BODY = ['# 新機能', '', '## 要件', '', '## 設計 %design', '### 画面', '### API', '', '## 実装 %build', '### フロント', '### バック', '', '## 公開'];

const groups = (direction: string | null): string[] => [
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            color: "#3B7DD8"',
    '            boundary: true',
    ...(direction ? [`            direction: ${direction}`] : []),
    '        build:',
    '            label: 開発チーム',
    '            color: "#8A5FC2"',
    '            boundary: true',
    ...(direction ? [`            direction: ${direction}`] : []),
];

// docs/ignore/feature/layout-direction/tools/samples/combos/t3-cross-{a,b}.md の写し
const crossSource = (title: string, frameDirection: string | null): string =>
    md([
        '---',
        `title: ${title}`,
        'markdag:',
        '    direction: TB',
        '    relations:',
        '        chain:',
        '            - 要件 --> 設計 --> 実装 --> 公開',
        '        depends:',
        '            - 設計/画面 --> 実装/フロント',
        '            - 要件 --> 実装/バック',
        ...groups(frameDirection),
        '---',
        '',
        ...BODY,
    ]);

// docs/ignore/feature/layout-direction/tools/samples/combos/t3-cycle-{a,b}.md の写し
const cycleSource = (title: string, frameDirection: string | null): string =>
    md([
        '---',
        `title: ${title}`,
        'markdag:',
        '    direction: TB',
        '    relations:',
        '        chain:',
        '            - 要件 --> 設計 --> 実装 --> 公開',
        '        depends:',
        '            - 実装/バック --> 設計/API',
        ...groups(frameDirection),
        '---',
        '',
        ...BODY,
    ]);

const T3_CROSS_A = crossSource('表3 枠をまたぐ線 a', null);
const T3_CROSS_B = crossSource('表3 枠をまたぐ線 b', 'LR');
const T3_CYCLE_A = cycleSource('表3 閉路 (流れに逆らう線) a', null);
const T3_CYCLE_B = cycleSource('表3 閉路 (流れに逆らう線) b', 'LR');

interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
interface Line {
    key: string;
    // 線の種類 (data-key の : の前。tree、chain、depends など)
    kind: string;
    // 「元 → 行き先」(ノードの 1 行目の文字)
    name: string;
    marker: string | null;
    points: Point[];
}
interface Drawn {
    lines: Line[];
    frames: Array<Box & { label: string }>;
    nodes: Array<Box & { label: string }>;
}

function iife(): string {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    return readFileSync(IIFE, 'utf8');
}

async function openBlank(page: Page): Promise<void> {
    await page.setViewportSize(VIEWPORT);
    await page.setContent(
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>.mdag-legend{display:none!important}</style></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`,
    );
    await page.addScriptTag({ content: iife() });
    await page.evaluate(() => (window as any).markdag.init());
}

// 描いて、線 (点の列)、枠の矩形 (ラベルの文字で呼ぶ)、ノードの配置の矩形 (下の辺が下線) を図の座標で返す
async function draw(page: Page, source: string): Promise<Drawn> {
    return page.evaluate(
        async ({ source, step }) => {
            const w = window as any;
            const settle = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
            w.__d?.destroy();
            w.__snapshot = null;
            const element = document.getElementById('a')!;
            w.__d = w.markdag.render(element, source, {
                animate: false,
                theme: 'dark',
                onLayout: (snapshot: unknown) => (w.__snapshot = snapshot),
            });
            await document.fonts.ready;
            await settle();
            const view = w.__d.view;
            const labelOf = (id: number): string => view.nodes.find((node: any) => node.id === id)?.refText ?? '集約';
            // 線と枠と下線が同じ座標系で描かれていること (図の座標をそのまま比べるため)
            const sameCtm = (a: DOMMatrix, b: DOMMatrix) => ['a', 'b', 'c', 'd', 'e', 'f'].every((name) => Math.abs((a as any)[name] - (b as any)[name]) < 1e-6);
            const paths = [...element.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')].filter((path) => path.getAttribute('d'));
            const frameRects = [...element.querySelectorAll<SVGRectElement>('rect.mdag-frame')];
            const underlines = [...element.querySelectorAll<SVGLineElement>('line.mdag-underline')];
            const reference = paths[0]?.getScreenCTM();
            if (!reference) throw new Error('線がない');
            for (const item of [...paths, ...frameRects, ...underlines]) if (!sameCtm(item.getScreenCTM()!, reference)) throw new Error('線と枠と下線の座標系が違う');
            // 下線はノードの配置の矩形の下の辺 (測る前提)
            const rects = w.__snapshot.rects as Map<number, { x: number; y: number; width: number; height: number }>;
            for (const underline of underlines) {
                const rect = rects.get(Number(underline.dataset.id));
                if (!rect) continue;
                const [x1, x2, y1] = ['x1', 'x2', 'y1'].map((name) => Number(underline.getAttribute(name)));
                if (Math.abs(x1! - rect.x) > 1e-6 || Math.abs(x2! - (rect.x + rect.width)) > 1e-6 || Math.abs(y1! - (rect.y + rect.height)) > 1e-6) throw new Error('下線が配置の矩形の下の辺でない');
            }
            const lines = paths.map((path) => {
                const key = path.dataset.key!;
                const ends = /([0-9]+)>([0-9]+)$/.exec(key);
                const name = ends ? `${labelOf(Number(ends[1]))} → ${labelOf(Number(ends[2]))}` : key;
                const length = path.getTotalLength();
                const points: Array<[number, number]> = [];
                for (let at = 0; at <= length; at += step) {
                    const p = path.getPointAtLength(at);
                    points.push([p.x, p.y]);
                }
                const last = path.getPointAtLength(length);
                points.push([last.x, last.y]);
                return { key, kind: key.split(':')[0]!, name, marker: path.getAttribute('marker-end'), points };
            });
            const frames = frameRects.map((rect) => {
                let next = rect.nextElementSibling;
                while (next && !next.classList.contains('mdag-frame-label')) next = next.nextElementSibling;
                const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) => Number(rect.getAttribute(name)));
                return { label: next?.textContent ?? '', left: x!, right: x! + width!, top: y!, bottom: y! + height! };
            });
            const nodes = [...rects]
                .filter(([, rect]) => rect.width > 0 && rect.height > 0)
                .map(([id, rect]) => ({ label: labelOf(id), left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height }));
            return { lines, frames, nodes };
        },
        { source, step: STEP },
    );
}

function lineOf(drawn: Drawn, name: string): Line {
    const found = drawn.lines.filter((line) => line.name === name);
    if (found.length !== 1) throw new Error(`線「${name}」がちょうど 1 本でない (${drawn.lines.map((line) => line.name).join('、')})`);
    return found[0]!;
}

function nodeOf(drawn: Drawn, label: string): Box {
    const found = drawn.nodes.filter((node) => node.label === label);
    if (found.length !== 1) throw new Error(`ノード「${label}」がちょうど 1 つでない`);
    return found[0]!;
}

function frameOf(drawn: Drawn, label: string): Box {
    const found = drawn.frames.filter((frame) => frame.label === label);
    if (found.length !== 1) throw new Error(`枠「${label}」がちょうど 1 つでない`);
    return found[0]!;
}

const insideBox = (box: Box, [x, y]: Point): boolean => x > box.left + TOL && x < box.right - TOL && y > box.top + TOL && y < box.bottom - TOL;

const fmt = ([x, y]: Point): string => `(${x.toFixed(2)}, ${y.toFixed(2)})`;

// path の長さ at の所の点 (点に分けた列から)
const pointAt = (line: Line, at: number): Point => line.points[Math.min(line.points.length - 1, Math.round(at / STEP))]!;
const pointFromEnd = (line: Line, at: number): Point => line.points[Math.max(0, line.points.length - 1 - Math.round(at / STEP))]!;

// 線のうち、ノードの文字の縦の範囲 (上下の辺から TOL より内) を通る部分
function besidePart(line: Line, around: Box): Point[] {
    return line.points.filter(([, y]) => y > around.top + TOL && y < around.bottom - TOL);
}

// 下線 (ノードの矩形の下の辺) の x の範囲の中で、下線との縦の差が tol 以内の点の数を長さにしたもの
function alongUnderline(line: Line, node: Box, tol: number): number {
    return line.points.filter(([x, y]) => x > node.left && x < node.right && Math.abs(y - node.bottom) <= tol).length * STEP;
}

// 枠の 4 つの辺のそれぞれで、辺から TOL 以内に続けて入る点の並びのいちばん長いもの (長さ)
function longestAlongFrameSide(line: Line, frame: Box): { side: string; length: number; at: Point | null } {
    const sides: Array<[string, (p: Point) => boolean]> = [
        ['左の辺', ([x, y]) => Math.abs(x - frame.left) <= TOL && y >= frame.top - TOL && y <= frame.bottom + TOL],
        ['右の辺', ([x, y]) => Math.abs(x - frame.right) <= TOL && y >= frame.top - TOL && y <= frame.bottom + TOL],
        ['上の辺', ([x, y]) => Math.abs(y - frame.top) <= TOL && x >= frame.left - TOL && x <= frame.right + TOL],
        ['下の辺', ([x, y]) => Math.abs(y - frame.bottom) <= TOL && x >= frame.left - TOL && x <= frame.right + TOL],
    ];
    let best: { side: string; length: number; at: Point | null } = { side: '', length: 0, at: null };
    for (const [side, near] of sides) {
        let run = 0;
        let start: Point | null = null;
        for (const point of line.points) {
            if (near(point)) {
                if (run === 0) start = point;
                run += 1;
                const length = (run - 1) * STEP;
                if (length > best.length) best = { side, length, at: start };
            } else run = 0;
        }
    }
    return best;
}

const cross = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function onSegment(p: Point, a: Point, b: Point): boolean {
    return Math.abs(cross(a, b, p)) <= 1e-6 && p[0] >= Math.min(a[0], b[0]) - 1e-6 && p[0] <= Math.max(a[0], b[0]) + 1e-6 && p[1] >= Math.min(a[1], b[1]) - 1e-6 && p[1] <= Math.max(a[1], b[1]) + 1e-6;
}

// 2 つの区間が共通の点を持つか (端で触れる、重なるも含む)
function segmentsMeet(a: Point, b: Point, c: Point, d: Point): boolean {
    const d1 = cross(c, d, a);
    const d2 = cross(c, d, b);
    const d3 = cross(a, b, c);
    const d4 = cross(a, b, d);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    return onSegment(a, c, d) || onSegment(b, c, d) || onSegment(c, a, b) || onSegment(d, a, b);
}

// 2 本の線が交わるか触れる所 (近い所は 1 つにまとめる)。center から radius の中の区間は数えない
function crossingPoints(a: Point[], b: Point[], center: Point, radius: number): Point[] {
    const far = (p: Point) => Math.hypot(p[0] - center[0], p[1] - center[1]) > radius;
    const hits: Point[] = [];
    for (let i = 1; i < a.length; i += 1) {
        if (!far(a[i - 1]!) || !far(a[i]!)) continue;
        for (let j = 1; j < b.length; j += 1) {
            if (!far(b[j - 1]!) || !far(b[j]!)) continue;
            if (!segmentsMeet(a[i - 1]!, a[i]!, b[j - 1]!, b[j]!)) continue;
            const hit: Point = [(a[i - 1]![0] + a[i]![0]) / 2, (a[i - 1]![1] + a[i]![1]) / 2];
            if (hits.every((other) => Math.hypot(other[0] - hit[0], other[1] - hit[1]) > HIT_MERGE)) hits.push(hit);
        }
    }
    return hits;
}

// フロント が バック の真上にいる (縦に並んだ兄弟。フロント の下の辺が バック の上の辺より上で、横の範囲が重なる)
function expectStacked(drawn: Drawn): void {
    const upper = nodeOf(drawn, 'フロント');
    const lower = nodeOf(drawn, 'バック');
    expect(upper.bottom, `フロント の下の辺 (${upper.bottom}) は バック の上の辺 (${lower.top}) より上`).toBeLessThanOrEqual(lower.top + TOL);
    expect(Math.min(upper.right, lower.right) - Math.max(upper.left, lower.left), 'フロント と バック の横の範囲が重なる').toBeGreaterThan(0);
}

function expectClearOfSibling(line: Line, drawn: Drawn): void {
    const sibling = nodeOf(drawn, 'フロント');
    const inside = line.points.filter((point) => insideBox(sibling, point));
    expect(inside.map(fmt), 'フロント の文字の矩形に入る点').toEqual([]);
    const along = alongUnderline(line, sibling, ALONG_TOL);
    expect(along, `フロント の下線 (y ${sibling.bottom}、x ${sibling.left}〜${sibling.right}) から縦に ${ALONG_TOL} 以内を走る長さ`).toBe(0);
}

// フロント の縦の範囲を通る部分が、フロント の文字の右の辺と開発チームの枠の右の辺の間にある
function expectRightOfSibling(line: Line, drawn: Drawn): void {
    const sibling = nodeOf(drawn, 'フロント');
    const frame = frameOf(drawn, '開発チーム');
    const part = besidePart(line, sibling);
    expect(part.length, `${line.name} が フロント の横を通る`).toBeGreaterThan(0);
    const outside = part.filter(([x]) => !(x > sibling.right + TOL && x < frame.right - TOL));
    expect(outside.map(fmt), `フロント の右の辺 (${sibling.right}) と開発チームの枠の右の辺 (${frame.right}) の間の外の点`).toEqual([]);
}

// 線と、ほかの線の交わり (出る所のそばは数えない)。線の名前 → 交わる所の数
function crossingsWithOthers(line: Line, drawn: Drawn): Map<string, number> {
    const start = line.points[0]!;
    const found = new Map<string, number>();
    for (const other of drawn.lines) {
        if (other === line) continue;
        const count = crossingPoints(line.points, other.points, start, START_NEAR).length;
        if (count > 0) found.set(`${other.kind}:${other.name}`, count);
    }
    return found;
}

interface CommonCase {
    name: string;
    source: string;
    line: string;
    // 線の両端のノード (下線に沿うかを見ない)
    ends: string[];
}

const COMMON_CASES: CommonCase[] = [
    { name: 't3-cross-b (3-18)', source: T3_CROSS_B, line: '要件 → バック', ends: ['要件', 'バック'] },
    { name: 't3-cycle-b (3-22)', source: T3_CYCLE_B, line: 'バック → API', ends: ['バック', 'API'] },
];

test.describe('全体 TB・枠 LR で、枠をまたぐ線と上へ戻る線を兄弟の右の外へ回す @frames', () => {
    test.beforeEach(async ({ page }) => openBlank(page));

    // ---- 3-18: 枠をまたぐ線 要件 → バック (4/15) ----

    test('@frames t3-cross-b (3-18): (x1) 前提 フロント は バック の真上にいる', async ({ page }) => {
        expectStacked(await draw(page, T3_CROSS_B));
    });

    test('@frames t3-cross-b (3-18): (x2) 要件 → バック は フロント の文字と下線に沿わず、通らない', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_B);
        expectClearOfSibling(lineOf(drawn, '要件 → バック'), drawn);
    });

    test('@frames t3-cross-b (3-18): (x3) 要件 → バック は バック の下線の右の端に、左向きの矢じりで入る', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_B);
        const target = nodeOf(drawn, 'バック');
        const line = lineOf(drawn, '要件 → バック');
        const end = line.points[line.points.length - 1]!;
        const before = pointFromEnd(line, END_PROBE);
        expect(Math.abs(end[1] - target.bottom), `終点 ${fmt(end)} は バック の下線の高さ (${target.bottom})`).toBeLessThanOrEqual(UNDERLINE_Y_TOL);
        expect(end[0], `終点 ${fmt(end)} は バック の下線の右の端 (${target.right}) から右`).toBeGreaterThanOrEqual(target.right - TOL);
        expect(end[0], `終点 ${fmt(end)} は バック の下線の右の端 (${target.right}) から ${ARROW_GAP_MAX} の中`).toBeLessThanOrEqual(target.right + ARROW_GAP_MAX);
        expect(before[0], `終点の手前 ${fmt(before)} は終点より右 (右から左へ入る)`).toBeGreaterThan(end[0]);
        expect(Math.abs(before[0] - end[0]), `終点の手前 ${fmt(before)} から終点 ${fmt(end)} は横向き (矢じりが左を向く)`).toBeGreaterThan(Math.abs(before[1] - end[1]));
        expect(line.marker, '矢じりがある').toBeTruthy();
    });

    test('@frames t3-cross-b (3-18): (x4) 要件 → バック は フロント の右の外 (開発チームの枠の右の辺の内側) を下りる', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_B);
        expectRightOfSibling(lineOf(drawn, '要件 → バック'), drawn);
    });

    test('@frames t3-cross-b (3-18): (x5) 要件 → バック が交わるのは 画面 → フロント (1 回まで) と、設計チームの枠の中の木の線 (1 回ずつまで) だけ', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_B);
        const found = crossingsWithOthers(lineOf(drawn, '要件 → バック'), drawn);
        // 案の絵の交わり: 画面 → フロント と 1 回 (ユーザーに伝えてある)、設計チームの枠を斜めに通るときの 設計 → 画面 と 設計 → API の木の線と 1 回ずつ
        const allowed = new Map<string, number>([
            ['depends:画面 → フロント', 1],
            ['tree:設計 → 画面', 1],
            ['tree:設計 → API', 1],
        ]);
        const extra = [...found].filter(([name, count]) => count > (allowed.get(name) ?? 0)).map(([name, count]) => `${name} と ${count} 回`);
        expect(extra, `交わる線 (全部: ${[...found].map(([name, count]) => `${name} ${count}`).join('、') || 'なし'})`).toEqual([]);
    });

    // ---- 3-22: 上へ戻る線 バック → API (6/15) ----

    test('@frames t3-cycle-b (3-22): (y1) 前提 フロント は バック の真上にいる', async ({ page }) => {
        expectStacked(await draw(page, T3_CYCLE_B));
    });

    test('@frames t3-cycle-b (3-22): (y2) バック → API は バック の下線の右の端から右へ出る', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_B);
        const source = nodeOf(drawn, 'バック');
        const line = lineOf(drawn, 'バック → API');
        const start = line.points[0]!;
        const after = pointAt(line, END_PROBE);
        expect(Math.abs(start[1] - source.bottom), `始点 ${fmt(start)} は バック の下線の高さ (${source.bottom})`).toBeLessThanOrEqual(UNDERLINE_Y_TOL);
        expect(Math.abs(start[0] - source.right), `始点 ${fmt(start)} は バック の下線の右の端 (${source.right})`).toBeLessThanOrEqual(TOL);
        expect(after[0], `始点の先 ${fmt(after)} は始点より右`).toBeGreaterThan(start[0]);
    });

    test('@frames t3-cycle-b (3-22): (y3) バック → API は フロント の文字と下線に沿わず、通らない', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_B);
        expectClearOfSibling(lineOf(drawn, 'バック → API'), drawn);
    });

    test('@frames t3-cycle-b (3-22): (y4) バック → API は フロント の右の外 (開発チームの枠の右の辺の内側) を上る', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_B);
        expectRightOfSibling(lineOf(drawn, 'バック → API'), drawn);
    });

    test('@frames t3-cycle-b (3-22): (y5) バック → API は API の下線の下で終わり、下から上へ入る', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_B);
        const target = nodeOf(drawn, 'API');
        const line = lineOf(drawn, 'バック → API');
        const end = line.points[line.points.length - 1]!;
        const before = pointFromEnd(line, END_PROBE);
        expect(end[0] > target.left && end[0] < target.right, `終点 ${fmt(end)} の x は API の下線の範囲 (${target.left}〜${target.right})`).toBe(true);
        expect(end[1], `終点 ${fmt(end)} は API の下線 (${target.bottom}) の下`).toBeGreaterThanOrEqual(target.bottom - TOL);
        expect(end[1], `終点 ${fmt(end)} は API の下線 (${target.bottom}) から ${ARROW_GAP_MAX} の中`).toBeLessThanOrEqual(target.bottom + ARROW_GAP_MAX);
        expect(before[1], `終点の手前 ${fmt(before)} は終点より下 (下から上へ入る)`).toBeGreaterThan(end[1]);
        expect(Math.abs(before[1] - end[1]), `終点の手前 ${fmt(before)} から終点 ${fmt(end)} は縦向き (矢じりが上を向く)`).toBeGreaterThan(Math.abs(before[0] - end[0]));
        expect(line.marker, '矢じりがある').toBeTruthy();
    });

    test('@frames t3-cycle-b (3-22): (y6) バック → API はどの線とも交わらない', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_B);
        const found = crossingsWithOthers(lineOf(drawn, 'バック → API'), drawn);
        expect([...found].map(([name, count]) => `${name} と ${count} 回`), '交わる線').toEqual([]);
    });

    // ---- 両方 ----

    for (const item of COMMON_CASES) {
        test(`@frames ${item.name}: (c1) ${item.line} はどの枠の辺にも沿わない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const line = lineOf(drawn, item.line);
            const found: string[] = [];
            for (const frame of drawn.frames) {
                const along = longestAlongFrameSide(line, frame);
                if (along.length >= FRAME_ALONG_MIN) found.push(`${frame.label} の${along.side}に ${along.length} (${fmt(along.at!)} から)`);
            }
            expect(found, '線が沿う枠の辺').toEqual([]);
        });

        test(`@frames ${item.name}: (c2) ${item.line} はどのノードの文字の矩形にも入らない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const line = lineOf(drawn, item.line);
            const found: string[] = [];
            for (const node of drawn.nodes) {
                const inside = line.points.filter((point) => insideBox(node, point));
                if (inside.length > 0) found.push(`${node.label} に ${inside.length} 点 ${fmt(inside[0]!)}`);
            }
            expect(found, '線が入る文字の矩形').toEqual([]);
        });

        test(`@frames ${item.name}: (c3) ${item.line} は両端のほかのノードの下線に沿わない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const line = lineOf(drawn, item.line);
            const found: string[] = [];
            for (const node of drawn.nodes) {
                if (item.ends.includes(node.label)) continue;
                const along = alongUnderline(line, node, UNDERLINE_TOL);
                if (along >= UNDERLINE_ALONG_MIN) found.push(`${node.label} の下線に ${along}`);
            }
            expect(found, '線が沿う下線').toEqual([]);
        });
    }

    // ---- 守り: 枠も上から下の a は 7.1 の端のまま ----

    test('@frames 守り t3-cross-a (3-17): 要件 → バック は バック の上の辺の中央へ上から入る', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_A);
        const target = nodeOf(drawn, 'バック');
        const line = lineOf(drawn, '要件 → バック');
        const end = line.points[line.points.length - 1]!;
        const before = pointFromEnd(line, END_PROBE);
        expect(Math.abs(end[0] - (target.left + target.right) / 2), `終点 ${fmt(end)} の x は バック の中央`).toBeLessThanOrEqual(TOL);
        expect(end[1], `終点 ${fmt(end)} は バック の上の辺 (${target.top}) の上`).toBeLessThanOrEqual(target.top + TOL);
        expect(end[1], `終点 ${fmt(end)} は バック の上の辺 (${target.top}) から ${ARROW_GAP_MAX} の中`).toBeGreaterThanOrEqual(target.top - ARROW_GAP_MAX);
        expect(before[1], '上から入る').toBeLessThan(end[1]);
    });

    test('@frames 守り t3-cycle-a (3-21): バック → API は バック の上の辺の中央から上へ出る', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_A);
        const source = nodeOf(drawn, 'バック');
        const line = lineOf(drawn, 'バック → API');
        const start = line.points[0]!;
        const after = pointAt(line, END_PROBE);
        expect(Math.abs(start[0] - (source.left + source.right) / 2), `始点 ${fmt(start)} の x は バック の中央`).toBeLessThanOrEqual(TOL);
        expect(Math.abs(start[1] - source.top), `始点 ${fmt(start)} は バック の上の辺 (${source.top})`).toBeLessThanOrEqual(TOL);
        expect(after[1], '上へ出る').toBeLessThan(start[1]);
    });
});
