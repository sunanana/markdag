// 全体 LR・枠 TB で、枠をまたぐ線と後ろへ戻る線を兄弟の下へ回す (縦積みと枠ごとの向きの計画、2026-12-23 の承認の関門 5/15 と 7/15 の b)。
// 上から下の枠の中では兄弟が横に並ぶので、間に兄弟がいる左から右の線が、兄弟の下線に重なって走るか、兄弟の文字を通っていた
// (組み合わせの表の 3-19 と 3-23)。ユーザーが選んだ形:
//   5/15 (案の絵 records/picked-entry-shapes/approve-examples-answer/for-mini-1223/t3-cross-c-under.png):
//     画面 → フロント は 画面 の下線の右の端から出て、API の下線の下 (設計チームの枠の下の辺の内側) を渡り、フロント の下線の左の端に右向きの矢じりで入る。
//     要件 → バック は 要件 の下線の右の端から出て、設計 と 画面・API の間を斜めに下り、枠と枠の間を通り、
//     フロント の下線の下 (開発チームの枠の下の辺の内側) を渡って、バック の下線の左の端に右向きの矢じりで入る。
//     2 本は枠と枠の間で 1 回交わる。
//   7/15 (案の絵 t3-cycle-c-under.png):
//     後ろへ戻る線 バック → API は、バック の下線の左の端から出て、フロント の下線の下を左へ渡り、枠と枠の間を上り、
//     API の下線の右の端に左向きの矢じりで入る。ほかの線と交わらない。
//     答えは後ろへ戻る線の全体の端を決めているので、間に兄弟がいない後ろへ戻る線 (フロント → API) も、出る側か入る側のどちらかが
//     上から下の範囲にいれば同じ端にする (2026-12-23 に決めた)。下を回る必要はなく、曲線 1 本でよい。
// 描いた SVG の path で見ること (通る側、つなぐ所、交わる回数。座標と間隔の px は断定しない):
//   (x1)(y1) 前提: 間の兄弟は線の両端のノードと横に並ぶ (上から下の枠の中の兄弟)
//   (x2)(y2) 間の兄弟の文字の矩形に入らず、下線に重なって走らない (縦の差 ALONG_TOL 以内)
//   (x3)(y3) 間の兄弟の横の範囲の全部で、下線より下、枠の下の辺より上を通る
//   (x4)(y4) 出る所 (下線の端) と向き
//   (x5)(y5) 入る所 (下線の端) と矢じりの向き
//   (x6) 要件 → バック は 設計 と 画面・API の間を下りる
//   (y6) バック → API は枠と枠の間を上る
//   (x7) 2 本どうしの交わりは枠と枠の間で 1 回まで
//   (x8)(y7) ほかの線との交わり (出る所のそばは数えない)
//   (c1) どの枠の辺にも沿わない (横切るのはよい)
//   (c2) どのノードの文字の矩形にも入らない
//   (c3) 両端と間の兄弟のほかのノードの下線に沿わない (間に兄弟がいない後ろへ戻る線では、両端の下線にも沿わない)
//   (z1) 前提: 後ろへ戻る線で、間に兄弟がいない
//   (z2)(z3) 出る所と入る所 ((y4)(y5) と同じ)
//   (z4) ほかの線との交わり
// 守り: 間に兄弟がいない前へ進む線 (枠をまたぐ線、chain の線)、左から右の範囲の中で兄弟を飛ばす線、
// 両端がどちらも左から右の範囲にいる後ろへ戻る線、上から下の範囲がない図の後ろへ戻る線は、design.md 7.1 の曲線 1 本のまま。
// 縦横どちらも上から下の図と、全体 TB・枠 LR の図は e2e/cross-sibling-outside.spec.ts が見ている。
// direction を書かない図は「現状の確認」のコピーとの比べで見るので、ここでは足さない。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る (e2e/cross-sibling-outside.spec.ts と同じ開き方と測り方)。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1800, height: 1400 };
// 数値の許容 (図の座標)。辺に触れるだけ、計算の誤差は重なりとみない
const TOL = 0.5;
// path を点に分ける間隔 (path の長さの単位)
const STEP = 0.5;
// 間の兄弟の下線に重なって走るとみる縦の差。前の 3-19 は差 0〜2 で 48 以上を走る。
// 案の絵は下線と枠の下の辺 (差 8) の真ん中の差 4 を平行に渡るので、その間の 2 で見る
const ALONG_TOL = 2;
// 下線に沿うとみる長さ (組み合わせの表の測り方 combos-along と同じ 5px)。
// 案の絵でも、線の端が隣の兄弟の下線へ寄る所で 差 2 以内を 3 ほど走る
const UNDERLINE_ALONG_MIN = 5;
// 両端でも間の兄弟でもないノードの下線に沿うとみる縦の差 (combos-along と同じ)
const UNDERLINE_TOL = 3;
// 枠の辺に沿うとみる長さ。横切るときに辺の TOL 以内に入る点の長さ (斜めに横切っても 2 ほど) より長いもの
const FRAME_ALONG_MIN = 3;
// 端の点が下線の高さとみる許容 (下線の太さの半分を含む)
const UNDERLINE_Y_TOL = 2;
// 矢じりを付ける線の先と、行き先の端の間 (design.md 7.2 の ARROW_GAP 4) に余裕を足した、終点が端から離れてよい距離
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

type FrameDirection = 'TB' | null;

// null の枠は direction を書かない (図全体の向きを継ぐ)
const groups = (design: FrameDirection, build: FrameDirection): string[] => [
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            color: "#3B7DD8"',
    '            boundary: true',
    ...(design ? [`            direction: ${design}`] : []),
    '        build:',
    '            label: 開発チーム',
    '            color: "#8A5FC2"',
    '            boundary: true',
    ...(build ? [`            direction: ${build}`] : []),
];

interface SourceOptions {
    design?: FrameDirection;
    build?: FrameDirection;
    body?: string[];
}

const lrSource = (title: string, relations: string[], { design = 'TB', build = 'TB', body = BODY }: SourceOptions = {}): string =>
    md(['---', `title: ${title}`, 'markdag:', '    direction: LR', '    relations:', ...relations, ...groups(design, build), '---', '', ...body]);

const CHAIN = ['        chain:', '            - 要件 --> 設計 --> 実装 --> 公開'];

const NEAR_CYCLE = [...CHAIN, '        depends:', '            - 実装/フロント --> 設計/API'];

// docs/ignore/feature/layout-direction/tools/samples/combos/ の同じ名前の見本 (t3-cross-c.md など) の写し
const T3_CROSS_C = lrSource('表3 枠をまたぐ線 c', [...CHAIN, '        depends:', '            - 設計/画面 --> 実装/フロント', '            - 要件 --> 実装/バック']);
const T3_CYCLE_C = lrSource('表3 閉路 (流れに逆らう線) c', [...CHAIN, '        depends:', '            - 実装/バック --> 設計/API']);
const T3_JOIN_SINGLE_C = lrSource('表3 集約しない join (始点 1 つ) c', ['        chain:', '            - 要件 --> 設計', '            - 実装 --> 公開', '        join:', '            - 設計/API --> 実装']);
// 左から右の範囲 (図全体) の中で横に並んだ兄弟 (設計、実装) が間にいる線。兄弟としては当てないが、
// 設計 と 実装 が上から下の枠の見出しなら、別の枠の見出しとして下を回る (2026-12-24 に決めた)。枠も左から右なら曲線 1 本のまま
const LR_RANGE_SKIP = lrSource('左から右の範囲の中で兄弟を飛ばす線', [...CHAIN, '        depends:', '            - 要件 --> 公開']);
const LR_FRAMES_SKIP = lrSource('左から右の枠を飛ばす線', [...CHAIN, '        depends:', '            - 要件 --> 公開'], { design: null, build: null });
// 後ろへ戻る線の間に兄弟がいない形 (フロント は開発チームのいちばん左、API は設計チームのいちばん右か、縦に並ぶ)
const T3_CYCLE_NEAR_C = lrSource('表3 閉路 (間に兄弟がいない) c', NEAR_CYCLE);
const T3_CYCLE_NEAR_EXIT_C = lrSource('表3 閉路 (間に兄弟がいない、出る側の枠だけ TB) c', NEAR_CYCLE, { design: null });
const T3_CYCLE_NEAR_ENTER_C = lrSource('表3 閉路 (間に兄弟がいない、入る側の枠だけ TB) c', NEAR_CYCLE, { build: null });
// 閉じた見出しへ戻る線。前への依存は閉路の error になるので、閉じた見出しの中のノードへの線が代わりに見出しへ引かれる形で作る
const LR_RANGE_BACK = lrSource('左から右の範囲の中の後ろへ戻る線', [...CHAIN, '        depends:', '            - 公開 --> 要件/聞き取り'], {
    body: BODY.flatMap((line) => (line === '## 要件' ? ['## 要件 <!-- markdag: fold -->', '### 聞き取り'] : [line])),
});
const NO_TB_BACK = lrSource('上から下の範囲がない図の後ろへ戻る線', [...CHAIN, '        depends:', '            - 実装/バック --> 設計/API'], {
    design: null,
    build: null,
    body: BODY.map((line) => (line === '## 設計 %design' ? '## 設計 <!-- markdag: fold --> %design' : line)),
});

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

// 間の兄弟 between が、その線の端の兄弟 end と横に並び (縦の範囲が重なる)、end の side の側にいる
function expectBeside(drawn: Drawn, between: string, end: string, side: '左' | '右'): void {
    const sibling = nodeOf(drawn, between);
    const node = nodeOf(drawn, end);
    expect(Math.min(sibling.bottom, node.bottom) - Math.max(sibling.top, node.top), `${between} と ${end} の縦の範囲が重なる (横に並ぶ)`).toBeGreaterThan(0);
    if (side === '左') expect(sibling.right, `${between} は ${end} の左`).toBeLessThanOrEqual(node.left + TOL);
    else expect(sibling.left, `${between} は ${end} の右`).toBeGreaterThanOrEqual(node.right - TOL);
}

function expectClearOfSibling(line: Line, drawn: Drawn, between: string): void {
    const sibling = nodeOf(drawn, between);
    const inside = line.points.filter((point) => insideBox(sibling, point));
    expect(inside.length, `${between} の文字の矩形に入る点 (${inside.slice(0, 3).map(fmt).join('、')})`).toBe(0);
    const along = alongUnderline(line, sibling, ALONG_TOL);
    expect(along, `${between} の下線 (y ${sibling.bottom}、x ${sibling.left}〜${sibling.right}) から縦に ${ALONG_TOL} 以内を走る長さ`).toBeLessThan(UNDERLINE_ALONG_MIN);
}

// 間の兄弟の横の範囲の全部で、兄弟の下線より下、枠の下の辺より上を通る
function expectUnderSibling(line: Line, drawn: Drawn, between: string, frameLabel: string): void {
    const sibling = nodeOf(drawn, between);
    const frame = frameOf(drawn, frameLabel);
    const part = line.points.filter(([x]) => x > sibling.left && x < sibling.right);
    const xs = part.map(([x]) => x);
    expect(part.length, `${line.name} が ${between} の横の範囲を通る`).toBeGreaterThan(0);
    expect(Math.min(...xs), `${between} の左の端 (${sibling.left}) まで渡る`).toBeLessThanOrEqual(sibling.left + 2 * STEP);
    expect(Math.max(...xs), `${between} の右の端 (${sibling.right}) まで渡る`).toBeGreaterThanOrEqual(sibling.right - 2 * STEP);
    const outside = part.filter(([, y]) => !(y > sibling.bottom && y < frame.bottom - TOL));
    expect(outside.length, `${between} の下線 (${sibling.bottom}) と${frameLabel}の枠の下の辺 (${frame.bottom}) の間の外の点 (${outside.slice(0, 3).map(fmt).join('、')})`).toBe(0);
}

// 下線の右の端から右へ出る、または左の端から左へ出る
function expectLeaves(line: Line, node: Box, label: string, side: '左' | '右'): void {
    const start = line.points[0]!;
    const after = pointAt(line, END_PROBE);
    const x = side === '右' ? node.right : node.left;
    expect(Math.abs(start[1] - node.bottom), `始点 ${fmt(start)} は ${label} の下線の高さ (${node.bottom})`).toBeLessThanOrEqual(UNDERLINE_Y_TOL);
    expect(Math.abs(start[0] - x), `始点 ${fmt(start)} は ${label} の下線の${side}の端 (${x})`).toBeLessThanOrEqual(TOL);
    if (side === '右') expect(after[0], `始点の先 ${fmt(after)} は始点より右`).toBeGreaterThan(start[0]);
    else expect(after[0], `始点の先 ${fmt(after)} は始点より左`).toBeLessThan(start[0]);
}

// 下線の左の端に右向きの矢じりで入る、または右の端に左向きの矢じりで入る。端と線の先の間の空きは ARROW_GAP_MAX まで
function expectEnters(line: Line, node: Box, label: string, side: '左' | '右'): void {
    const end = line.points[line.points.length - 1]!;
    const before = pointFromEnd(line, END_PROBE);
    // 端から外へ離れた距離 (負なら下線の中に入っている)
    const gap = side === '左' ? node.left - end[0] : end[0] - node.right;
    expect(Math.abs(end[1] - node.bottom), `終点 ${fmt(end)} は ${label} の下線の高さ (${node.bottom})`).toBeLessThanOrEqual(UNDERLINE_Y_TOL);
    expect(gap, `終点 ${fmt(end)} は ${label} の下線の${side}の端の外`).toBeGreaterThanOrEqual(-TOL);
    expect(gap, `終点 ${fmt(end)} は ${label} の下線の${side}の端から ${ARROW_GAP_MAX} の中`).toBeLessThanOrEqual(ARROW_GAP_MAX);
    if (side === '左') expect(before[0], `終点の手前 ${fmt(before)} は終点より左 (左から右へ入る)`).toBeLessThan(end[0]);
    else expect(before[0], `終点の手前 ${fmt(before)} は終点より右 (右から左へ入る)`).toBeGreaterThan(end[0]);
    expect(Math.abs(before[0] - end[0]), `終点の手前 ${fmt(before)} から終点 ${fmt(end)} は横向き`).toBeGreaterThan(Math.abs(before[1] - end[1]));
    expect(line.marker, '矢じりがある').toBeTruthy();
}

// design.md 7.1 の左から右の線の形 (始点の下線の右の端と終点の下線の左の端を結ぶ、両端で横向きの曲線 1 本) からのいちばん大きいずれ
function farthestFromPlainCurve(line: Line, source: Box, target: Box): number {
    const [sx, sy, tx, ty] = [source.right, source.bottom, target.left, target.bottom];
    const mx = (sx + tx) / 2;
    const plain: Point[] = [];
    for (let i = 0; i <= 2000; i += 1) {
        const t = i / 2000;
        const [a, b, c, d] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3];
        plain.push([a * sx + b * mx + c * mx + d * tx, a * sy + b * sy + c * ty + d * ty]);
    }
    const far = (from: Point[], to: Point[]) => Math.max(...from.map(([x, y]) => Math.min(...to.map(([u, v]) => Math.hypot(u - x, v - y)))));
    return Math.max(far(line.points, plain), far([plain[0]!, plain[1000]!, plain[2000]!], line.points));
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

interface SiblingCase {
    line: string;
    // 線が下を渡る、間の兄弟とその枠
    between: string;
    frame: string;
}

const CROSS_LINES: SiblingCase[] = [
    { line: '画面 → フロント', between: 'API', frame: '設計チーム' },
    { line: '要件 → バック', between: 'フロント', frame: '開発チーム' },
];

interface CommonCase {
    name: string;
    source: string;
    line: string;
    // 下線に沿うかを (c3) で見ないノード (線の両端と、(x2)(y2) で見る間の兄弟)。空なら両端の下線も見る
    skip: string[];
}

const COMMON_CASES: CommonCase[] = [
    { name: 't3-cross-c (3-19)', source: T3_CROSS_C, line: '画面 → フロント', skip: ['画面', 'フロント', 'API'] },
    { name: 't3-cross-c (3-19)', source: T3_CROSS_C, line: '要件 → バック', skip: ['要件', 'バック', 'フロント'] },
    { name: 't3-cycle-c (3-23)', source: T3_CYCLE_C, line: 'バック → API', skip: ['バック', 'API', 'フロント'] },
];

interface NearCase {
    name: string;
    source: string;
    // 交わってよい線と回数
    allowed: Array<[string, number]>;
}

// 設計チームか開発チームが左から右だと、API は 設計 の右、フロント は 実装 の右に並ぶ。chain の 設計 → 実装 が 2 つの間を横切るので、
// API と フロント を結ぶ線はどう引いても 1 回は交わる
const NEAR_CASES: NearCase[] = [
    { name: 't3-cycle-near-c', source: T3_CYCLE_NEAR_C, allowed: [] },
    { name: 't3-cycle-near-exit-c (出る側だけ上から下)', source: T3_CYCLE_NEAR_EXIT_C, allowed: [['chain:設計 → 実装', 1]] },
    { name: 't3-cycle-near-enter-c (入る側だけ上から下)', source: T3_CYCLE_NEAR_ENTER_C, allowed: [['chain:設計 → 実装', 1]] },
];
COMMON_CASES.push(...NEAR_CASES.map(({ name, source }) => ({ name, source, line: 'フロント → API', skip: [] })));

COMMON_CASES.push({ name: '上から下の枠を飛ばす線', source: LR_RANGE_SKIP, line: '要件 → 公開', skip: [] });

const CHAIN_LINES = ['要件 → 設計', '設計 → 実装', '実装 → 公開'];

const KEEP_CASES: Array<{ name: string; source: string; lines: string[] }> = [
    { name: 't3-join-single-c の、設計チームのいちばん右の兄弟 API から 実装 への線', source: T3_JOIN_SINGLE_C, lines: ['API → 実装'] },
    { name: 't3-cross-c の chain の線', source: T3_CROSS_C, lines: CHAIN_LINES },
    { name: 't3-cycle-c の chain の線', source: T3_CYCLE_C, lines: CHAIN_LINES },
    { name: '左から右の範囲の中で、左から右の枠の兄弟を飛ばす 要件 → 公開 の線', source: LR_FRAMES_SKIP, lines: ['要件 → 公開'] },
    { name: '要件 → 公開 が飛ばす上から下の枠の、chain の線', source: LR_RANGE_SKIP, lines: CHAIN_LINES },
    { name: '上から下の枠がある図の、両端がどちらも左から右の範囲にいる後ろへ戻る線 公開 → 要件', source: LR_RANGE_BACK, lines: ['公開 → 要件'] },
    { name: '上から下の範囲がない図の、後ろへ戻る線 バック → 設計', source: NO_TB_BACK, lines: ['バック → 設計'] },
];

const listCrossings = (found: Map<string, number>): string => [...found].map(([name, count]) => `${name} ${count}`).join('、') || 'なし';

test.describe('全体 LR・枠 TB で、枠をまたぐ線と後ろへ戻る線を兄弟の下へ回す @frames', () => {
    test.beforeEach(async ({ page }) => openBlank(page));

    // ---- 3-19: 枠をまたぐ線 画面 → フロント と 要件 → バック (5/15) ----

    test('@frames t3-cross-c (3-19): (x1) 前提 API は 画面 の右、フロント は バック の左に並ぶ', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_C);
        expectBeside(drawn, 'API', '画面', '右');
        expectBeside(drawn, 'フロント', 'バック', '左');
    });

    for (const item of CROSS_LINES) {
        test(`@frames t3-cross-c (3-19): (x2) ${item.line} は ${item.between} の文字を通らず、下線に沿わない`, async ({ page }) => {
            const drawn = await draw(page, T3_CROSS_C);
            expectClearOfSibling(lineOf(drawn, item.line), drawn, item.between);
        });

        test(`@frames t3-cross-c (3-19): (x3) ${item.line} は ${item.between} の下線の下 (${item.frame}の枠の下の辺の内側) を渡る`, async ({ page }) => {
            const drawn = await draw(page, T3_CROSS_C);
            expectUnderSibling(lineOf(drawn, item.line), drawn, item.between, item.frame);
        });

        test(`@frames t3-cross-c (3-19): (x4)(x5) ${item.line} は下線の右の端から出て、下線の左の端に右向きの矢じりで入る`, async ({ page }) => {
            const drawn = await draw(page, T3_CROSS_C);
            const line = lineOf(drawn, item.line);
            const [source, target] = item.line.split(' → ') as [string, string];
            expectLeaves(line, nodeOf(drawn, source), source, '右');
            expectEnters(line, nodeOf(drawn, target), target, '左');
        });
    }

    test('@frames t3-cross-c (3-19): (x6) 要件 → バック は 設計 と 画面・API の間を下りる', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_C);
        const line = lineOf(drawn, '要件 → バック');
        const design = nodeOf(drawn, '設計');
        for (const label of ['画面', 'API']) {
            const child = nodeOf(drawn, label);
            const part = line.points.filter(([x]) => x > child.left && x < child.right);
            expect(part.length, `${label} の横の範囲を通る`).toBeGreaterThan(0);
            const outside = part.filter(([, y]) => !(y > design.bottom && y < child.top));
            expect(outside.length, `設計 の下線 (${design.bottom}) と ${label} の上の辺 (${child.top}) の間の外の点 (${outside.slice(0, 3).map(fmt).join('、')})`).toBe(0);
        }
    });

    test('@frames t3-cross-c (3-19): (x7) 2 本どうしの交わりは、枠と枠の間で 1 回まで', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_C);
        const long = lineOf(drawn, '要件 → バック');
        const hits = crossingPoints(long.points, lineOf(drawn, '画面 → フロント').points, long.points[0]!, START_NEAR);
        expect(hits.length, `交わる所 (${hits.map(fmt).join('、')})`).toBeLessThanOrEqual(1);
        const [left, right] = [frameOf(drawn, '設計チーム').right, frameOf(drawn, '開発チーム').left];
        for (const hit of hits) expect(hit[0] > left && hit[0] < right, `交わる所 ${fmt(hit)} は枠と枠の間 (${left}〜${right})`).toBe(true);
    });

    test('@frames t3-cross-c (3-19): (x8) 要件 → バック がほかに交わるのは、設計チームの枠の中の木の線 (1 回ずつまで) だけ', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_C);
        const found = crossingsWithOthers(lineOf(drawn, '要件 → バック'), drawn);
        // 案の絵の交わり: 画面 → フロント と 1 回 ((x7) で見る)、設計 の丸のすぐ下を通るときの 設計 → 画面 と 設計 → API の木の線と 1 回ずつ
        const allowed = new Map<string, number>([
            ['depends:画面 → フロント', 1],
            ['tree:設計 → 画面', 1],
            ['tree:設計 → API', 1],
        ]);
        const extra = [...found].filter(([name, count]) => count > (allowed.get(name) ?? 0)).map(([name, count]) => `${name} と ${count} 回`);
        expect(extra, `交わる線 (全部: ${listCrossings(found)})`).toEqual([]);
    });

    test('@frames t3-cross-c (3-19): (x8) 画面 → フロント がほかに交わる線はない', async ({ page }) => {
        const drawn = await draw(page, T3_CROSS_C);
        const found = crossingsWithOthers(lineOf(drawn, '画面 → フロント'), drawn);
        const extra = [...found].filter(([name, count]) => count > (name === 'depends:要件 → バック' ? 1 : 0)).map(([name, count]) => `${name} と ${count} 回`);
        expect(extra, `交わる線 (全部: ${listCrossings(found)})`).toEqual([]);
    });

    // ---- 3-23: 後ろへ戻る線 バック → API (7/15) ----

    test('@frames t3-cycle-c (3-23): (y1) 前提 フロント は バック の左に並び、API は フロント より左にいる', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_C);
        expectBeside(drawn, 'フロント', 'バック', '左');
        expect(nodeOf(drawn, 'API').right, 'API は フロント より左 (後ろへ戻る線)').toBeLessThan(nodeOf(drawn, 'フロント').left);
    });

    test('@frames t3-cycle-c (3-23): (y2) バック → API は フロント の文字を通らず、下線に沿わない', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_C);
        expectClearOfSibling(lineOf(drawn, 'バック → API'), drawn, 'フロント');
    });

    test('@frames t3-cycle-c (3-23): (y3) バック → API は フロント の下線の下 (開発チームの枠の下の辺の内側) を渡る', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_C);
        expectUnderSibling(lineOf(drawn, 'バック → API'), drawn, 'フロント', '開発チーム');
    });

    test('@frames t3-cycle-c (3-23): (y4) バック → API は バック の下線の左の端から左へ出る', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_C);
        expectLeaves(lineOf(drawn, 'バック → API'), nodeOf(drawn, 'バック'), 'バック', '左');
    });

    test('@frames t3-cycle-c (3-23): (y5) バック → API は API の下線の右の端に、左向きの矢じりで入る', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_C);
        expectEnters(lineOf(drawn, 'バック → API'), nodeOf(drawn, 'API'), 'API', '右');
    });

    test('@frames t3-cycle-c (3-23): (y6) バック → API は枠と枠の間を上る', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_C);
        const [design, build] = [frameOf(drawn, '設計チーム'), frameOf(drawn, '開発チーム')];
        const front = nodeOf(drawn, 'フロント');
        // 設計チームの枠の下の辺から フロント の上の辺までの高さの部分
        const part = lineOf(drawn, 'バック → API').points.filter(([, y]) => y > design.bottom && y < front.top);
        expect(part.length, `高さ ${design.bottom}〜${front.top} を通る`).toBeGreaterThan(0);
        const outside = part.filter(([x]) => !(x > design.right && x < build.left));
        expect(outside.length, `設計チームの枠の右の辺 (${design.right}) と開発チームの枠の左の辺 (${build.left}) の間の外の点 (${outside.slice(0, 3).map(fmt).join('、')})`).toBe(0);
    });

    test('@frames t3-cycle-c (3-23): (y7) バック → API はどの線とも交わらない', async ({ page }) => {
        const drawn = await draw(page, T3_CYCLE_C);
        const found = crossingsWithOthers(lineOf(drawn, 'バック → API'), drawn);
        expect([...found].map(([name, count]) => `${name} と ${count} 回`), '交わる線').toEqual([]);
    });

    // ---- 間に兄弟がいない後ろへ戻る線 フロント → API ----

    for (const item of NEAR_CASES) {
        test(`@frames ${item.name}: (z1) 前提 API は フロント より左で、間に兄弟がいない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const [api, front] = [nodeOf(drawn, 'API'), nodeOf(drawn, 'フロント')];
            expect(api.right, 'API は フロント より左 (後ろへ戻る線)').toBeLessThan(front.left);
            for (const [label, node] of [['画面', api], ['バック', front]] as Array<[string, Box]>) {
                const sibling = nodeOf(drawn, label);
                const between = sibling.left >= api.right - TOL && sibling.right <= front.left + TOL && Math.min(sibling.bottom, node.bottom) > Math.max(sibling.top, node.top);
                expect(between, `${label} (${sibling.left}〜${sibling.right}) が API の右の端 (${api.right}) と フロント の左の端 (${front.left}) の間に並ぶ`).toBe(false);
            }
        });

        test(`@frames ${item.name}: (z2) フロント → API は フロント の下線の左の端から左へ出る`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            expectLeaves(lineOf(drawn, 'フロント → API'), nodeOf(drawn, 'フロント'), 'フロント', '左');
        });

        test(`@frames ${item.name}: (z3) フロント → API は API の下線の右の端に、左向きの矢じりで入る`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            expectEnters(lineOf(drawn, 'フロント → API'), nodeOf(drawn, 'API'), 'API', '右');
        });

        test(`@frames ${item.name}: (z4) フロント → API が交わる線は ${item.allowed.map(([name, count]) => `${name} と ${count} 回まで`).join('、') || 'ない'}`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const found = crossingsWithOthers(lineOf(drawn, 'フロント → API'), drawn);
            const allowed = new Map(item.allowed);
            const extra = [...found].filter(([name, count]) => count > (allowed.get(name) ?? 0)).map(([name, count]) => `${name} と ${count} 回`);
            expect(extra, `交わる線 (全部: ${listCrossings(found)})`).toEqual([]);
        });
    }

    test('@frames 上から下の枠を飛ばす 要件 → 公開 は、設計 と 実装 の下で、その子の上を渡る', async ({ page }) => {
        const drawn = await draw(page, LR_RANGE_SKIP);
        const line = lineOf(drawn, '要件 → 公開');
        for (const [heading, children] of [
            ['設計', ['画面', 'API']],
            ['実装', ['フロント', 'バック']],
        ] as const) {
            const box = nodeOf(drawn, heading);
            const under = line.points.filter(([x]) => x > box.left && x < box.right).map(([, y]) => y);
            expect(Math.min(...under), `${heading} の下線より下`).toBeGreaterThan(box.bottom + UNDERLINE_TOL);
            expect(Math.max(...under), `${heading} の子の文字より上`).toBeLessThan(Math.min(...children.map((label) => nodeOf(drawn, label).top)));
        }
    });

    // ---- どの線も ----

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

        test(`@frames ${item.name}: (c3) ${item.line} は${item.skip.length > 0 ? '両端と間の兄弟のほかの' : '、両端を含むどの'}ノードの下線に${item.skip.length > 0 ? '' : 'も'}沿わない`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            const line = lineOf(drawn, item.line);
            const found: string[] = [];
            for (const node of drawn.nodes) {
                if (item.skip.includes(node.label)) continue;
                const along = alongUnderline(line, node, UNDERLINE_TOL);
                if (along >= UNDERLINE_ALONG_MIN) found.push(`${node.label} の下線に ${along}`);
            }
            expect(found, '線が沿う下線').toEqual([]);
        });
    }

    // ---- 守り: 間に兄弟がいない線と、左から右の範囲の中の線は 7.1 の曲線 1 本のまま ----

    for (const item of KEEP_CASES) {
        test(`@frames 守り ${item.name} は、下線の右の端から左の端への曲線 1 本のまま`, async ({ page }) => {
            const drawn = await draw(page, item.source);
            for (const name of item.lines) {
                const [source, target] = name.split(' → ') as [string, string];
                const far = farthestFromPlainCurve(lineOf(drawn, name), nodeOf(drawn, source), nodeOf(drawn, target));
                expect(far, `${name} の、曲線 1 本からのずれ`).toBeLessThanOrEqual(TOL);
            }
        });
    }
});
