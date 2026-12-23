// 文字を避ける線が枠の辺に重ならない (縦積みと枠ごとの向きの計画、2026-12-22 にユーザーが絵を見て選んだ形。
// records/picked-entry-shapes/gui-recheck-answer/ の u7-nested-frame と u7-join)。
// 上から下の線がノードの文字を回る縦の部分 (design.md 7.6 の 2) は、ノードの辺から AVOID_MARGIN の所を通るので、
// 回る相手が枠の端のメンバーだと枠の余白と同じ所 (枠の辺の上) を通る。選んだ形は、文字と枠の辺の間を下りる。
// 描いた SVG の path で、回る相手の文字の縦の範囲を通る部分 (縦の部分) について見ること:
//   (a) 枠の縦の辺 (左右の辺) のどれとも重ならない (少しでも離れている)
//   (b) 回る相手の文字の矩形 (配置の矩形。描く側が避ける矩形と同じ) と重ならない
//   (c) 回る相手の文字の辺と、その側の枠の辺の間にある
//   (d) 枠の中のほかの線 (親を含まない枠へ入る並んだ線など) と重ならず、交わらない
// 間隔の px は断定しない (絵は文字と枠の辺の間の x 7 だが、テストにしない)。距離は図の座標 (path の d と同じ座標) で測る。
// 守り (e): 枠の辺に重ならない文字よけの線は前の形のまま。どの線が文字を回り、縦の部分の左右にどのノードがあるかと、
// 縦の部分の x が 7.6 の決まり (隣のノードとの中点か、ノードの辺から AVOID_MARGIN) であることを見る。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る (e2e/edge-text-avoid.spec.ts と同じ開き方)。
// 入力の Markdown は計画の確認用の見本 (tools/samples/edge-frame-side/ と records/picked-entry-shapes/) と、e2e/edge-text-avoid.spec.ts の見本の写し
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1800, height: 1400 };
// 数値の許容 (図の座標)。辺に触れるだけ、計算の誤差は重なりとみない
const TOL = 0.5;
// path を点に分ける間隔 (path の長さの単位)
const STEP = 0.5;
// 隣のノードがないときの、回る相手の辺から通り道までの距離 (design.md 7.6 の 4。守りの (e) だけで使う)
const AVOID_MARGIN = 8;

type Point = [number, number];

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// records/picked-entry-shapes/gui-recheck-answer/u7-nested-frame.md の写し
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

// u7 の左右を入れ替えた形 (tools/samples/edge-frame-side/lr-frame-left.md)。画面チームの枠が右にあり、
// 画面設計 → 集約点 は 画面遷移 の左を回るので、縦の部分が枠の左の辺に重なる。枠の左の余白には並んだ線 (設計 → 画面設計、設計 → 画面遷移) がある
const LR_FRAME_LEFT = U7_NESTED_FRAME.replace('title: 入れ子の枠の中から集約する', 'title: 入れ子の枠の中から集約する (枠が右)').replace(
    '### 画面設計\n### 画面遷移\n### API設計\n',
    '### API設計\n### 画面設計\n### 画面遷移\n',
);

// 上から下の枠の右の辺 (tools/samples/edge-frame-side/tb-frame-right.md)。設計 → 集約点 が子の 画面設計とAPI設計 の右を回る
const TB_FRAME_RIGHT = md([
    '---',
    'title: 子が 1 つの枠',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/** --> 実装',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面設計とAPI設計',
    '',
    '## 実装',
]);

// 左から右の図の中の上から下の枠の右の辺 (tools/samples/edge-frame-side/tb-frame-right-in-lr.md)
const TB_FRAME_RIGHT_IN_LR = md([
    '---',
    'title: 子が 1 つの上から下の枠',
    'markdag:',
    '    direction: LR',
    '    relations:',
    '        join:',
    '            - 設計/** --> 実装',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            direction: TB',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面設計とAPI設計',
    '',
    '## 実装',
]);

// 上から下の枠の左の辺 (tools/samples/edge-frame-side/tb-frame-left.md)。親を含まない枠が右の子だけを囲み、
// 設計 → 集約点 と 確認 → 集約点 の 2 本が 画面設計とAPI設計とDB設計 の左を回る
const TB_FRAME_LEFT = md([
    '---',
    'title: 右の子だけを囲む枠',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/** --> 実装',
    '    groups:',
    '        team:',
    '            label: 画面チーム',
    '            color: "#E0A100"',
    '            boundary: true',
    '            members:',
    '                - 設計/画面設計とAPI設計とDB設計',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計',
    '### 確認',
    '### 画面設計とAPI設計とDB設計',
    '',
    '## 実装',
]);

// ---- 守り (e) の見本 ----

// e2e/edge-text-avoid.spec.ts の q/d002-double-star
const D002_DOUBLE_STAR = md([
    '---',
    'title: 元の項目に共通の親そのものが入る',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/** --> 実装',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面設計',
    '### API設計',
    '### DB設計',
    '',
    '## 実装',
]);

// e2e/edge-text-avoid.spec.ts の q/d001-nested-target
const D001_NESTED_TARGET = md([
    '---',
    'title: 行き先がトップレベルでない集約',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/* --> 公開/告知',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面設計',
    '### API設計',
    '',
    '## 実装',
    '### 一覧画面',
    '',
    '## 公開',
    '### 告知',
    '### 本番反映',
]);

// e2e/edge-text-avoid.spec.ts の q/u6-mutual
const U6_MUTUAL = md([
    '---',
    'title: 枠どうしで互いに依存する',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        depends:',
    '            - 前工程/a1 --> 後工程/b1',
    '            - 後工程/b2 --> 前工程/a2',
    '    groups:',
    '        front:',
    '            label: 前工程',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '        back:',
    '            label: 後工程',
    '            color: "#8A5FC2"',
    '            boundary: true',
    '---',
    '',
    '# 枠どうしで互いに依存する',
    '',
    '## 前工程 %front',
    '### a1',
    '### a2',
    '',
    '## 後工程 %back',
    '### b1',
    '### b2',
]);

// e2e/edge-text-avoid.spec.ts の C-6 (design/samples/release-tb-c.md)
const C6 = md([
    '---',
    'title: 新機能リリースの流れ',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    '            - 要件定義 --> 設計',
    '        join:',
    '            - 設計/* --> 実装',
    '            - 実装/* --> 検証',
    '            - 検証/* --> 公開',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '        build:',
    '            label: 開発チーム',
    '            color: "#8A5FC2"',
    '            boundary: true',
    '        qa:',
    '            label: 品質保証',
    '            color: "#E0A100"',
    '            boundary: true',
    '---',
    '',
    '# 新機能リリースの流れ',
    '',
    '## 要件定義',
    '',
    '## 設計 %design',
    '### 画面設計',
    '### API設計',
    '',
    '## 実装 %build',
    '### フロントエンド',
    '- [x] 一覧画面',
    '- [ ] 登録フォーム',
    '- [ ] テスト',
    '### バックエンド',
    '- [x] 検索API',
    '- [ ] 登録API',
    '- [ ] テスト',
    '',
    '## 検証 %qa',
    '- [ ] 結合テスト',
    '- [ ] 受入テスト',
    '',
    '## **公開**',
]);

// 左から右の図の上から下の枠の中で、2 つの子の間を下りる線 (tools/samples/edge-frame-side/keep-between-nodes.md)
const KEEP_BETWEEN_NODES = md([
    '---',
    'title: 左から右の図の中の上から下の枠',
    'markdag:',
    '    direction: LR',
    '    relations:',
    '        join:',
    '            - 設計/** --> 実装',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            direction: TB',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面設計',
    '### API設計',
    '### DB設計',
    '',
    '## 実装',
]);

// 親を含まない枠の 2 つのメンバーの間を下りる線 (tools/samples/edge-frame-side/keep-parentless-frame.md)
const KEEP_PARENTLESS_FRAME = md([
    '---',
    'title: 3 つのうち 2 つを囲む枠',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/** --> 実装',
    '    groups:',
    '        team:',
    '            label: 画面チーム',
    '            color: "#E0A100"',
    '            boundary: true',
    '            members:',
    '                - 設計/画面設計',
    '                - 設計/API設計',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計',
    '### 画面設計',
    '### API設計',
    '### DB設計',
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
    // 「元 → 行き先」(ノードの 1 行目の文字)。集約の 1 本は「集約 → 行き先」
    name: string;
    d: string;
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

// 描いて、閉じる枝 (1 行目の文字) を閉じ、線 (点の列と d)、枠の矩形 (ラベルの文字で呼ぶ)、ノードの配置の矩形を図の座標で返す
async function draw(page: Page, source: string, fold: string[] = []): Promise<Drawn> {
    return page.evaluate(
        async ({ source, fold, step }) => {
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
            if (fold.length > 0) {
                const ids = fold.map((label: string) => view.nodes.find((node: any) => node.refText === label).id);
                view.setFolded([...view.getFolded(), ...ids]);
                await settle();
            }
            const labelOf = (id: number): string => view.nodes.find((node: any) => node.id === id)?.refText ?? '集約';
            // 線と枠が同じ座標系で描かれていること (図の座標をそのまま比べるため)
            const sameCtm = (a: DOMMatrix, b: DOMMatrix) => ['a', 'b', 'c', 'd', 'e', 'f'].every((name) => Math.abs((a as any)[name] - (b as any)[name]) < 1e-6);
            const paths = [...element.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')].filter((path) => path.getAttribute('d'));
            const frameRects = [...element.querySelectorAll<SVGRectElement>('rect.mdag-frame')];
            const reference = paths[0]?.getScreenCTM();
            if (!reference) throw new Error('線がない');
            for (const item of [...paths, ...frameRects]) if (!sameCtm(item.getScreenCTM()!, reference)) throw new Error('線と枠の座標系が違う');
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
                return { key, name, d: path.getAttribute('d')!, points };
            });
            const frames = frameRects.map((rect) => {
                let next = rect.nextElementSibling;
                while (next && !next.classList.contains('mdag-frame-label')) next = next.nextElementSibling;
                const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) => Number(rect.getAttribute(name)));
                return { label: next?.textContent ?? '', left: x!, right: x! + width!, top: y!, bottom: y! + height! };
            });
            const nodes = [...(w.__snapshot.rects as Map<number, { x: number; y: number; width: number; height: number }>)]
                .filter(([, rect]) => rect.width > 0 && rect.height > 0)
                .map(([id, rect]) => ({ label: labelOf(id), left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height }));
            return { lines, frames, nodes };
        },
        { source, fold, step: STEP },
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

// 線のうち、回る相手の文字の縦の範囲 (上下の辺から TOL より内) を通る部分 (縦の部分)
function besidePart(line: Line, around: Box): Point[] {
    return line.points.filter(([, y]) => y > around.top + TOL && y < around.bottom - TOL);
}

function minDistance(a: Point[], b: Point[]): number {
    let best = Infinity;
    for (const [ax, ay] of a) for (const [bx, by] of b) best = Math.min(best, Math.hypot(ax - bx, ay - by));
    return best;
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

function crossingsInside(box: Box, a: Point[], b: Point[]): number {
    let count = 0;
    for (const runA of insideRuns(box, a))
        for (const runB of insideRuns(box, b))
            for (let i = 1; i < runA.length; i += 1) for (let j = 1; j < runB.length; j += 1) if (segmentsMeet(runA[i - 1]!, runA[i]!, runB[j - 1]!, runB[j]!)) count += 1;
    return count;
}

// d の直線 (L) のうち縦のもの。文字よけの縦の部分と、親を含まない枠へ入る線の縦の区間がここに入る
function verticalSegments(d: string): Array<{ x: number; from: number; to: number }> {
    const segments: Array<{ x: number; from: number; to: number }> = [];
    let at: Point = [0, 0];
    for (const command of d.match(/[MLCQ][^MLCQ]*/g) ?? []) {
        const numbers = command
            .slice(1)
            .trim()
            .split(/[ ,]+/)
            .filter((text) => text !== '')
            .map(Number);
        const to: Point = [numbers[numbers.length - 2]!, numbers[numbers.length - 1]!];
        if (command[0] === 'L' && Math.abs(to[0] - at[0]) < 1e-6) segments.push({ x: to[0], from: Math.min(at[1], to[1]), to: Math.max(at[1], to[1]) });
        at = to;
    }
    return segments;
}

// 文字よけの縦の部分: 縦の直線で、上下の端がどれかのノードの配置の矩形の上の辺と下の辺に一致し、そのノードの横にあるもの。
// 回る相手は、2 つのノードの間を下りるときにどちらとも決められないので、縦の部分の左右でいちばん近いノード (縦の範囲が重なるもの) で呼ぶ
interface Detour {
    line: string;
    // 縦の部分のすぐ左とすぐ右のノード (なければ null)
    left: string | null;
    right: string | null;
    x: number;
    // 7.6 の決まりで求めた x (左右の両方にノードがあれば中点、片方だけならその辺から AVOID_MARGIN)
    ruleX: number;
    // 縦の部分が重なる枠の縦の辺 (枠のラベル)
    onFrameEdge: string[];
}

function detours(drawn: Drawn): Detour[] {
    const found: Detour[] = [];
    for (const line of drawn.lines) {
        for (const segment of verticalSegments(line.d)) {
            const exact = drawn.nodes.some(
                (node) => Math.abs(node.top - segment.from) < 1e-6 && Math.abs(node.bottom - segment.to) < 1e-6 && (segment.x >= node.right || segment.x <= node.left),
            );
            if (!exact) continue;
            const band = drawn.nodes.filter((node) => node.top < segment.to && node.bottom > segment.from);
            const lefts = band.filter((node) => node.right <= segment.x).sort((a, b) => b.right - a.right);
            const rights = band.filter((node) => node.left >= segment.x).sort((a, b) => a.left - b.left);
            const [left, right] = [lefts[0], rights[0]];
            const ruleX = left && right ? (left.right + right.left) / 2 : left ? left.right + AVOID_MARGIN : right!.left - AVOID_MARGIN;
            const onFrameEdge = drawn.frames
                .filter((frame) => segment.from < frame.bottom && segment.to > frame.top && (Math.abs(segment.x - frame.left) <= TOL || Math.abs(segment.x - frame.right) <= TOL))
                .map((frame) => frame.label);
            found.push({ line: line.name, left: left?.label ?? null, right: right?.label ?? null, x: segment.x, ruleX, onFrameEdge });
        }
    }
    return found;
}

// 文字を回って枠の辺に重なっていた線 (実装前の dist で、縦の部分が枠の辺の上にある線)
interface SideCase {
    name: string;
    source: string;
    line: string;
    // 回る相手のノード (1 行目の文字)
    around: string;
    // 回る側の枠
    frame: string;
    side: 'left' | 'right';
}

const SIDE_CASES: SideCase[] = [
    { name: 'q/u7-nested-frame (LR の枠の右の辺)', source: U7_NESTED_FRAME, line: '画面設計 → 実装', around: '画面遷移', frame: '画面チーム', side: 'right' },
    { name: 'u7 の左右を入れ替えた図 (LR の枠の右の辺)', source: LR_FRAME_LEFT, line: '画面設計 → 実装', around: '画面遷移', frame: '画面チーム', side: 'right' },
    { name: 'TB の図の子が 1 つの枠 (TB の枠の右の辺)', source: TB_FRAME_RIGHT, line: '設計 → 実装', around: '画面設計とAPI設計', frame: '設計チーム', side: 'right' },
    { name: 'LR の図の子が 1 つの TB の枠 (TB の枠の右の辺)', source: TB_FRAME_RIGHT_IN_LR, line: '設計 → 実装', around: '画面設計とAPI設計', frame: '設計チーム', side: 'right' },
    { name: '右の子だけを囲む枠 (TB の枠の左の辺、設計 → 集約点)', source: TB_FRAME_LEFT, line: '設計 → 実装', around: '画面設計とAPI設計とDB設計', frame: '画面チーム', side: 'left' },
    { name: '右の子だけを囲む枠 (TB の枠の左の辺、確認 → 集約点)', source: TB_FRAME_LEFT, line: '確認 → 実装', around: '画面設計とAPI設計とDB設計', frame: '画面チーム', side: 'left' },
];

test.describe('文字を避ける線が枠の辺に重ならない @frames', () => {
    test.beforeEach(async ({ page }) => openBlank(page));

    for (const item of SIDE_CASES) {
        test(`@frames ${item.name}: (a) ${item.line} の縦の部分が枠の縦の辺に重ならない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const part = besidePart(lineOf(drawn, item.line), nodeOf(drawn, item.around));
            expect(part.length, `${item.line} が ${item.around} の横を通る`).toBeGreaterThan(0);
            const touching: string[] = [];
            for (const frame of drawn.frames) {
                const near = part.filter(([x, y]) => y >= frame.top && y <= frame.bottom && (Math.abs(x - frame.left) <= TOL || Math.abs(x - frame.right) <= TOL));
                if (near.length > 0) touching.push(`${frame.label} の辺 (x ${frame.left} / ${frame.right}) に ${near.length} 点 (x ${near[0]![0].toFixed(2)})`);
            }
            expect(touching, '縦の部分が重なる枠の辺').toEqual([]);
        });

        test(`@frames ${item.name}: (b) ${item.line} の縦の部分が ${item.around} の文字の矩形に重ならない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const around = nodeOf(drawn, item.around);
            const part = besidePart(lineOf(drawn, item.line), around);
            expect(part.length, `${item.line} が ${item.around} の横を通る`).toBeGreaterThan(0);
            const inside = part.filter(([x]) => x > around.left - TOL && x < around.right + TOL);
            expect(inside.length, `${item.around} の矩形 (x ${around.left}〜${around.right}) に入る点`).toBe(0);
        });

        test(`@frames ${item.name}: (c) ${item.line} の縦の部分が ${item.around} の文字と ${item.frame} の枠の${item.side === 'right' ? '右' : '左'}の辺の間にある`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const around = nodeOf(drawn, item.around);
            const frame = frameOf(drawn, item.frame);
            const part = besidePart(lineOf(drawn, item.line), around);
            expect(part.length, `${item.line} が ${item.around} の横を通る`).toBeGreaterThan(0);
            const [low, high] = item.side === 'right' ? [around.right, frame.right] : [frame.left, around.left];
            const outside = part.filter(([x]) => !(x > low + TOL && x < high - TOL));
            expect(outside.map(([x, y]) => `(${x.toFixed(2)}, ${y.toFixed(2)})`), `${low}〜${high} の外の点`).toEqual([]);
        });
    }

    test('@frames q/u7-nested-frame: (d) 画面設計 → 集約点 は画面チームの枠の中でほかの線 (並んで入る線を含む) と重ならず、交わらない', async ({ page }) => {
        const drawn = await draw(page, U7_NESTED_FRAME);
        const frame = frameOf(drawn, '画面チーム');
        const self = lineOf(drawn, '画面設計 → 実装');
        const mine = insideRuns(frame, self.points).flat();
        expect(mine.length, '画面設計 → 集約点 は枠の中を通る').toBeGreaterThan(0);
        // 親を含まない枠へ入る並んだ線が枠の中にある (この見本の前提)
        for (const name of ['設計 → 画面設計', '設計 → 画面遷移']) expect(insideRuns(frame, lineOf(drawn, name).points).flat().length, `${name} は枠の中を通る`).toBeGreaterThan(0);
        const found: string[] = [];
        for (const other of drawn.lines) {
            if (other === self) continue;
            const theirs = insideRuns(frame, other.points).flat();
            if (theirs.length === 0) continue;
            const gap = minDistance(mine, theirs);
            if (!(gap > TOL)) found.push(`${other.name} との間隔 ${gap.toFixed(2)}`);
            const count = crossingsInside(frame, self.points, other.points);
            if (count > 0) found.push(`${other.name} と ${count} か所で交わるか触れる`);
        }
        expect(found, '枠の中で重なるか交わる線').toEqual([]);
    });

    test('@frames q/u7-nested-frame: 文字を回る線は 画面設計 → 集約点 の 1 本で、画面遷移 の右を回る', async ({ page }) => {
        const drawn = await draw(page, U7_NESTED_FRAME);
        expect(detours(drawn).map(({ line, left, right }) => ({ line, left, right }))).toEqual([{ line: '画面設計 → 実装', left: '画面遷移', right: null }]);
    });
});

// 守り (e): 枠の辺に重ならない文字よけの線は前の形のまま
interface KeepCase {
    name: string;
    source: string;
    fold?: string[];
    // 実装前の dist で、文字を回る線と、その縦の部分のすぐ左とすぐ右のノード
    detours: Array<{ line: string; left: string | null; right: string | null }>;
}

const KEEP_CASES: KeepCase[] = [
    { name: 'q/d002-double-star', source: D002_DOUBLE_STAR, detours: [{ line: '設計 → 実装', left: '画面設計', right: 'API設計' }] },
    { name: 'q/d001-nested-target', source: D001_NESTED_TARGET, detours: [{ line: '公開 → 告知', left: '一覧画面', right: '本番反映' }] },
    { name: 'q/u6-mutual', source: U6_MUTUAL, detours: [{ line: 'b2 → a2', left: null, right: '後工程' }] },
    { name: 'C-6 のフロントエンドを閉じた状態', source: C6, fold: ['フロントエンド'], detours: [{ line: 'フロントエンド → 検証', left: '検索API', right: '登録API' }] },
    { name: 'LR の図の TB の枠で 2 つの子の間を下りる線', source: KEEP_BETWEEN_NODES, detours: [{ line: '設計 → 実装', left: '画面設計', right: 'API設計' }] },
    { name: '親を含まない枠の 2 つのメンバーの間を下りる線', source: KEEP_PARENTLESS_FRAME, detours: [{ line: '設計 → 実装', left: '画面設計', right: 'API設計' }] },
];

test.describe('枠の辺に重ならない文字よけの線は前の形のまま @frames', () => {
    test.beforeEach(async ({ page }) => openBlank(page));

    for (const item of KEEP_CASES) {
        test(`@frames ${item.name}: (e) 文字を回る線と縦の部分の左右のノードが前と同じで、縦の部分は 7.6 の決まりの x (枠の辺に重ならない)`, async ({ page }) => {
            const drawn = await draw(page, item.source, item.fold);
            const found = detours(drawn);
            expect(
                found.map(({ line, left, right }) => ({ line, left, right })),
                '文字を回る線',
            ).toEqual(item.detours);
            for (const detour of found) {
                expect(detour.onFrameEdge, `${detour.line} の縦の部分は枠の辺に重ならない (この見本の前提)`).toEqual([]);
                expect(Math.abs(detour.x - detour.ruleX), `${detour.line} の縦の部分の x (${detour.x}) は 7.6 の決まりの x (${detour.ruleX})`).toBeLessThanOrEqual(1e-6);
            }
        });
    }
});
