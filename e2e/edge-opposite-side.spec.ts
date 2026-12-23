// 枠の中で文字を避ける線は、枠へ並んで入ってくる線の反対側を通す (縦積みと枠ごとの向きの計画、2026-12-23 の承認の関門 3/15 の b。
// ユーザーの言葉「枠の中では、入ってくる線の反対側を通す」。案の絵は records/picked-entry-shapes/approve-examples-answer/for-mini-1223/lr-frame-left-right.png)。
// 案の絵 (枠が右にある lr-frame-left): 画面設計 → 集約点 は 画面設計 の下線から出て、画面遷移 の文字の右 (画面チームの枠の右の辺の内側) を下り、
// 枠の下の辺から集約点へ向かう。設計 から並んで入ってくる 2 本 (枠の左の辺の内側を下りる) とは交わらない。
// 描いた SVG の path で見ること (通る側、つなぐ所、交わる回数。座標と間隔の px は断定しない):
//   (f1) 並んで入ってくる線と交わらず、重ならない
//   (f2) 回る相手 (画面遷移) の横の部分が、入ってくる線の反対側の文字の辺と枠の辺の間にある
//   (f3) 枠の中の部分が、入ってくる線の側 (回る相手の文字の左の辺より左) へ行かない
//   (f4) 画面設計 の下線から出て、集約点 (ほかの集約に入る線の終点) で終わる
//   (f5) 枠の左右の辺に重ならず、枠の下の辺から出る (枠の中の部分はひと続き)
//   (f6) どのノードの文字の矩形にも入らない
//   (f7) 出る所のほかで、どのノードの下線にも重ならない
//   (f8) 集約点のそばのほかでは、どの線とも交わらない
// 枠が左にある q/u7-nested-frame (入ってくる線は左、文字を避ける線は右を通る。前から反対側) も同じ項目で見る。
// 入ってくる線は左から右の枠ではどちらの見本でも枠の左の辺の内側を通り、右から入る形は今の記法では作れないので、
// 通る側は「入ってくる線の縦の部分のある側の反対」として求め、その前提 (入ってくる線が左) も確かめる。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る (e2e/edge-frame-side.spec.ts と同じ開き方と測り方)。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1800, height: 1400 };
// 数値の許容 (図の座標)。辺に触れるだけ、計算の誤差は重なりとみない
const TOL = 0.5;
// path を点に分ける間隔 (path の長さの単位)
const STEP = 0.5;
// 出る所 (下線の上の始点) から、下線との重なりを見ない path の長さ
const START_SKIP = 2;
// 集約点に寄る線どうしは接して終わるので、集約点からこの距離の中は交わりを数えない
const END_NEAR = 8;

type Point = [number, number];

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// records/picked-entry-shapes/gui-recheck-answer/u7-nested-frame.md の写し (画面チームの枠が左)
const U7_NESTED_FRAME = md([
    '---',
    'title: 入れ子の枠の中から集約する',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/* --> 実装',
    '    groups:',
    '        dept:',
    '            label: 設計部',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '        team:',
    '            label: 画面チーム',
    '            color: "#E0A100"',
    '            boundary: true',
    '            direction: LR',
    '            members:',
    '                - 設計/画面設計',
    '                - 設計/画面遷移',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %dept',
    '### 画面設計',
    '### 画面遷移',
    '### API設計',
    '',
    '## 実装',
]);

// tools/samples/edge-frame-side/lr-frame-left.md の写し (u7 の左右を入れ替えた形。画面チームの枠が右)
const LR_FRAME_LEFT = md([
    '---',
    'title: 入れ子の枠の中から集約する (枠が右)',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/* --> 実装',
    '    groups:',
    '        dept:',
    '            label: 設計部',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '        team:',
    '            label: 画面チーム',
    '            color: "#E0A100"',
    '            boundary: true',
    '            direction: LR',
    '            members:',
    '                - 設計/画面設計',
    '                - 設計/画面遷移',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %dept',
    '### API設計',
    '### 画面設計',
    '### 画面遷移',
    '',
    '## 実装',
]);

interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
interface Line {
    key: string;
    // 「元 → 行き先」(ノードの 1 行目の文字)。集約に入る線の行き先は集約の行き先 (実装)
    name: string;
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
                return { key, name, points };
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

// 枠の中 (辺から TOL より内) で、点の並びをつながった区間に分ける
function insideRuns(box: Box, points: Point[]): Point[][] {
    const runs: Point[][] = [];
    let current: Point[] = [];
    for (const point of points) {
        if (insideBox(box, point)) current.push(point);
        else if (current.length > 0) {
            runs.push(current);
            current = [];
        }
    }
    if (current.length > 0) runs.push(current);
    return runs;
}

// 線のうち、回る相手の文字の縦の範囲 (上下の辺から TOL より内) を通る部分
function besidePart(line: Line, around: Box): Point[] {
    return line.points.filter(([, y]) => y > around.top + TOL && y < around.bottom - TOL);
}

function minDistance(a: Point[], b: Point[]): number {
    let best = Infinity;
    for (const [ax, ay] of a) for (const [bx, by] of b) best = Math.min(best, Math.hypot(ax - bx, ay - by));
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

// 点の並び (ひと続きの折れ線) どうしが交わるか触れる回数
function crossings(a: Point[], b: Point[]): number {
    let count = 0;
    for (let i = 1; i < a.length; i += 1) for (let j = 1; j < b.length; j += 1) if (segmentsMeet(a[i - 1]!, a[i]!, b[j - 1]!, b[j]!)) count += 1;
    return count;
}

// 点の並びから、ある点の近く (距離 radius 以内) を除いた、ひと続きの区間
function runsAwayFrom(points: Point[], center: Point, radius: number): Point[][] {
    const runs: Point[][] = [];
    let current: Point[] = [];
    for (const point of points) {
        if (Math.hypot(point[0] - center[0], point[1] - center[1]) > radius) current.push(point);
        else if (current.length > 0) {
            runs.push(current);
            current = [];
        }
    }
    if (current.length > 0) runs.push(current);
    return runs;
}

interface OppositeCase {
    name: string;
    source: string;
    // 文字を避ける線
    line: string;
    // 線が出るノード
    from: string;
    // 横を回る相手のノード
    around: string;
    // 線が通る枠
    frame: string;
    // 枠へ並んで入ってくる線
    entries: string[];
}

const CASES: OppositeCase[] = [
    {
        name: 'lr-frame-left (画面チームの枠が右)',
        source: LR_FRAME_LEFT,
        line: '画面設計 → 実装',
        from: '画面設計',
        around: '画面遷移',
        frame: '画面チーム',
        entries: ['設計 → 画面設計', '設計 → 画面遷移'],
    },
    {
        name: 'q/u7-nested-frame (画面チームの枠が左)',
        source: U7_NESTED_FRAME,
        line: '画面設計 → 実装',
        from: '画面設計',
        around: '画面遷移',
        frame: '画面チーム',
        entries: ['設計 → 画面設計', '設計 → 画面遷移'],
    },
];

// 入ってくる線が枠の中で通る側 (枠の中の点の x の平均が、回る相手の中央より左か右か)
function entrySide(drawn: Drawn, item: OppositeCase): 'left' | 'right' {
    const frame = frameOf(drawn, item.frame);
    const around = nodeOf(drawn, item.around);
    const xs = item.entries.flatMap((name) => insideRuns(frame, lineOf(drawn, name).points).flat()).map(([x]) => x);
    if (xs.length === 0) throw new Error('入ってくる線が枠の中を通らない');
    const mean = xs.reduce((sum, x) => sum + x, 0) / xs.length;
    return mean < (around.left + around.right) / 2 ? 'left' : 'right';
}

test.describe('枠の中で、入ってくる線の反対側を通す @frames', () => {
    test.beforeEach(async ({ page }) => openBlank(page));

    for (const item of CASES) {
        test(`@frames ${item.name}: 前提 ${item.entries.join(' と ')} は枠の左の辺の内側を通って入る`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            expect(entrySide(drawn, item)).toBe('left');
        });

        test(`@frames ${item.name}: (f1) ${item.line} は ${item.entries.join(' と ')} と交わらず、重ならない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const self = lineOf(drawn, item.line);
            const found: string[] = [];
            for (const name of item.entries) {
                const other = lineOf(drawn, name);
                const count = crossings(self.points, other.points);
                if (count > 0) found.push(`${name} と ${count} か所で交わるか触れる`);
                const gap = minDistance(self.points, other.points);
                if (!(gap > TOL)) found.push(`${name} との間隔 ${gap.toFixed(2)}`);
            }
            expect(found, '入ってくる線と交わるか重なる').toEqual([]);
        });

        test(`@frames ${item.name}: (f2) ${item.line} の ${item.around} の横の部分は、入ってくる線の反対側 (${item.around} の文字と ${item.frame} の枠の辺の間) にある`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const around = nodeOf(drawn, item.around);
            const frame = frameOf(drawn, item.frame);
            const part = besidePart(lineOf(drawn, item.line), around);
            expect(part.length, `${item.line} が ${item.around} の横を通る`).toBeGreaterThan(0);
            const [low, high] = entrySide(drawn, item) === 'left' ? [around.right, frame.right] : [frame.left, around.left];
            const outside = part.filter(([x]) => !(x > low + TOL && x < high - TOL));
            expect(outside.map(([x, y]) => `(${x.toFixed(2)}, ${y.toFixed(2)})`), `${low}〜${high} の外の点`).toEqual([]);
        });

        test(`@frames ${item.name}: (f3) ${item.line} の ${item.frame} の枠の中の部分は、入ってくる線の側へ行かない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const around = nodeOf(drawn, item.around);
            const frame = frameOf(drawn, item.frame);
            const mine = insideRuns(frame, lineOf(drawn, item.line).points).flat();
            expect(mine.length, `${item.line} は枠の中を通る`).toBeGreaterThan(0);
            const wrong = entrySide(drawn, item) === 'left' ? mine.filter(([x]) => x < around.left - TOL) : mine.filter(([x]) => x > around.right + TOL);
            expect(wrong.map(([x, y]) => `(${x.toFixed(2)}, ${y.toFixed(2)})`), `${item.around} の文字より入ってくる線の側にある点`).toEqual([]);
        });

        test(`@frames ${item.name}: (f4) ${item.line} は ${item.from} の下線から出て、集約点で終わる`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const from = nodeOf(drawn, item.from);
            const self = lineOf(drawn, item.line);
            const [sx, sy] = self.points[0]!;
            expect(Math.abs(sy - from.bottom), `始点 (${sx}, ${sy}) は ${item.from} の下線の高さ`).toBeLessThanOrEqual(TOL);
            expect(sx > from.left - TOL && sx < from.right + TOL, `始点の x (${sx}) は ${item.from} の下線の範囲 (${from.left}〜${from.right})`).toBe(true);
            // 集約点: 同じ集約に入るほかの線 (行き先が同じ線) の終点
            const end = self.points[self.points.length - 1]!;
            const siblings = drawn.lines.filter((line) => line !== self && line.name.endsWith(' → 実装') && !line.name.startsWith('集約'));
            expect(siblings.length, '同じ集約に入るほかの線').toBeGreaterThan(0);
            for (const other of siblings) {
                const theirs = other.points[other.points.length - 1]!;
                expect(Math.hypot(end[0] - theirs[0], end[1] - theirs[1]), `${item.line} の終点 (${end}) と ${other.name} の終点 (${theirs}) が同じ集約点`).toBeLessThanOrEqual(TOL);
            }
        });

        test(`@frames ${item.name}: (f5) ${item.line} は枠の左右の辺に重ならず、${item.frame} の枠の下の辺から出る`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const self = lineOf(drawn, item.line);
            const touching: string[] = [];
            for (const frame of drawn.frames) {
                const near = self.points.filter(([x, y]) => y >= frame.top - TOL && y <= frame.bottom + TOL && (Math.abs(x - frame.left) <= TOL || Math.abs(x - frame.right) <= TOL));
                if (near.length > 0) touching.push(`${frame.label} の辺 (x ${frame.left} / ${frame.right}) に ${near.length} 点 (${near[0]![0].toFixed(2)}, ${near[0]![1].toFixed(2)})`);
            }
            expect(touching, '線が重なるか横切る枠の左右の辺').toEqual([]);
            const frame = frameOf(drawn, item.frame);
            expect(insideRuns(frame, self.points).length, `${item.frame} の枠の中の部分はひと続き`).toBe(1);
            let lastInside = -1;
            self.points.forEach((point, index) => {
                if (insideBox(frame, point)) lastInside = index;
            });
            const after = self.points[lastInside + 1];
            expect(after, '枠の中で終わらない').toBeDefined();
            expect(after![1], `枠を出た所 (${after![0].toFixed(2)}, ${after![1].toFixed(2)}) は ${item.frame} の下の辺 (y ${frame.bottom})`).toBeGreaterThanOrEqual(frame.bottom - TOL);
        });

        test(`@frames ${item.name}: (f6) ${item.line} はどのノードの文字の矩形にも入らない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const self = lineOf(drawn, item.line);
            const found: string[] = [];
            for (const node of drawn.nodes) {
                const inside = self.points.filter((point) => insideBox(node, point));
                if (inside.length > 0) found.push(`${node.label} に ${inside.length} 点 (${inside[0]![0].toFixed(2)}, ${inside[0]![1].toFixed(2)})`);
            }
            expect(found, '線が入る文字の矩形').toEqual([]);
        });

        test(`@frames ${item.name}: (f7) ${item.line} は出る所のほかで下線に重ならない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const self = lineOf(drawn, item.line);
            const rest = self.points.slice(Math.ceil(START_SKIP / STEP) + 1);
            const found: string[] = [];
            for (const node of drawn.nodes) {
                const on = rest.filter(([x, y]) => Math.abs(y - node.bottom) <= TOL && x >= node.left - TOL && x <= node.right + TOL);
                if (on.length > 0) found.push(`${node.label} の下線 (y ${node.bottom}) に ${on.length} 点 (x ${on[0]![0].toFixed(2)})`);
            }
            expect(found, '線が重なる下線').toEqual([]);
        });

        test(`@frames ${item.name}: (f8) ${item.line} は集約点のそばのほかで、どの線とも交わらない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const self = lineOf(drawn, item.line);
            const end = self.points[self.points.length - 1]!;
            const mine = runsAwayFrom(self.points, end, END_NEAR);
            const found: string[] = [];
            for (const other of drawn.lines) {
                if (other === self) continue;
                let count = 0;
                for (const a of mine) for (const b of runsAwayFrom(other.points, end, END_NEAR)) count += crossings(a, b);
                if (count > 0) found.push(`${other.name} と ${count} か所`);
            }
            expect(found, '交わるか触れる線').toEqual([]);
        });
    }
});
