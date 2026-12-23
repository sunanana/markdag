// 親を含まない枠 (兄弟だけを囲み、外と違う向き) のメンバーへ外の親から入る線を、入口の手前からずらして並べる
// (2026-12-22、ユーザーが絵を見て選んだ形。records/picked-entry-shapes/gui-recheck-answer/ の u4-side と u7-side)。
// 描いた SVG の path で見ること (枠の矩形の中の部分。親の近くで重なるのはよい):
//   (a) 同じ枠のメンバーへ入る線どうしが重ならない (いちばん近い点どうしの間隔が 0 より大きい)
//   (b) 線どうしが交わらない
//   (c) 入口に近いメンバーへの線が内側 (メンバーに近い側): TB の枠は横の部分の y がメンバーの上の辺に近く、LR の枠は縦の部分の x がメンバーの左の辺に近い
// 間隔の px は断定しない (見本は 2 本で 2.4。3 本以上は決まっていない)。距離は図の座標で測る (画面の倍率で割る)。
// メンバーが 1 つの枠の線は前の形のまま (守り)。配置の側の確かめは crates/markdag-core/tests/parentless_entry_fan.rs。
// 配布物の markdag/core と markdag/editor を e2e/editor-harness.html で使う (e2e/parentless-direction.spec.ts と同じ開き方)。先に npm run build
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type ProbeWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
};

type Point = [number, number];

const VIEWPORT = { width: 1400, height: 1000 };
// 数値の許容 (図の座標)。線の間隔の下限ではない
const TOL = 0.5;
// path を点に分ける間隔 (path の長さの単位)
const STEP = 0.5;

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// records/picked-entry-shapes/gui-recheck-answer/u4-siblings-frame.md の写し
const U4 = md([
    '---',
    'title: 親を含まない枠 (同じ親の下の兄弟だけ)',
    'markdag:',
    '    direction: LR',
    '    groups:',
    '        app:',
    '            label: アプリ担当',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            direction: TB',
    '---',
    '',
    '# 新機能',
    '',
    '## 実装',
    '### 一覧画面 %app',
    '### 登録画面 %app',
    '### 検索API',
    '### 登録API',
]);

// records/picked-entry-shapes/gui-recheck-answer/u7-nested-frame.md の写し
const U7_NESTED = md([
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

const MEMBERS = ['一覧画面', '登録画面', '編集画面', '詳細画面', '設定画面'];

// u4 の変形: 実装 の子のうち先頭の count 個を枠 app で囲む (crates/markdag-core/tests/parentless_entry_fan.rs の siblings と同じ)
const siblings = (whole: 'LR' | 'TB', app: 'LR' | 'TB', count: number): string =>
    md([
        '---',
        `title: 親を含まない枠のメンバー ${count}`,
        'markdag:',
        `    direction: ${whole}`,
        '    groups:',
        '        app:',
        '            label: アプリ担当',
        '            color: "#3B7DD8"',
        '            boundary: true',
        `            direction: ${app}`,
        '---',
        '',
        '# 新機能',
        '',
        '## 実装',
        ...MEMBERS.slice(0, count).map((name) => `### ${name} %app`),
        '### 検索API',
        '### 登録API',
    ]);

interface FanCase {
    name: string;
    source: string;
    parent: string;
    group: string;
    // 枠の中の向き
    inner: 'TB' | 'LR';
    // 入口に近い順
    members: string[];
}

const CASES: FanCase[] = [
    { name: 'q/u4-siblings-frame', source: U4, parent: '実装', group: 'app', inner: 'TB', members: ['一覧画面', '登録画面'] },
    { name: 'q/u7-nested-frame', source: U7_NESTED, parent: '設計', group: 'team', inner: 'LR', members: ['画面設計', '画面遷移'] },
    { name: 'LR の図の TB の枠 (メンバー 3)', source: siblings('LR', 'TB', 3), parent: '実装', group: 'app', inner: 'TB', members: MEMBERS.slice(0, 3) },
    { name: 'LR の図の TB の枠 (メンバー 5)', source: siblings('LR', 'TB', 5), parent: '実装', group: 'app', inner: 'TB', members: MEMBERS.slice(0, 5) },
    { name: 'TB の図の LR の枠 (メンバー 3)', source: siblings('TB', 'LR', 3), parent: '実装', group: 'app', inner: 'LR', members: MEMBERS.slice(0, 3) },
    { name: 'TB の図の LR の枠 (メンバー 5)', source: siblings('TB', 'LR', 5), parent: '実装', group: 'app', inner: 'LR', members: MEMBERS.slice(0, 5) },
];

async function settle(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 200)))));
}

async function mount(page: Page, source: string): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize(VIEWPORT);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, viewport }) => {
            const target = window as unknown as ProbeWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            container.style.width = `${viewport.width}px`;
            container.style.height = `${viewport.height}px`;
            target.editor = target.editorHarness.editor.mountEditor(container, source, { mode: 'edit', animate: false });
        },
        { source, viewport: VIEWPORT },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await settle(page);
    return errors;
}

// 描いた線 (図の座標)。frame は枠の矩形、members はメンバーの左の端 (下線の左端) と上の辺の最小
interface Fan {
    frame: { left: number; top: number; right: number; bottom: number };
    members: { left: number; top: number };
    lines: Record<string, Point[]>;
    // 終点と、終点のノードの箱 (左右は下線の端、上はノードの箱、下は下線)
    ends: Record<string, { x: number; y: number; left: number; right: number; top: number; bottom: number }>;
}

async function measureFan(page: Page, parent: string, members: string[], group: string): Promise<Fan> {
    return page.evaluate(
        ({ parent, members, group, step }) => {
            const root = document.getElementById('a')!;
            const nodes = (window as unknown as ProbeWindow).editor!.view.getDocument()?.parsed.nodes ?? [];
            const idOf = (label: string): number => {
                const found = nodes.filter((node) => node.refText === label);
                if (found.length !== 1) throw new Error(`「${label}」のノードがちょうど 1 つでない`);
                return found[0]!.id;
            };
            const frame = root.querySelector<SVGRectElement>(`.mdag-frame[data-group="${group}"]`);
            if (!frame) throw new Error(`枠 ${group} がない`);
            const frameCtm = frame.getScreenCTM()!;
            const scale = frameCtm.a;
            // 画面の座標を図の座標へ (枠の座標系を基準にする)
            const toDiagram = (x: number, y: number): [number, number] => [(x - frameCtm.e) / scale, (y - frameCtm.f) / frameCtm.d];
            const box = frame.getBoundingClientRect();
            const [fl, ft] = toDiagram(box.left, box.top);
            const [fr, fb] = toDiagram(box.right, box.bottom);
            const result: Fan = { frame: { left: fl, top: ft, right: fr, bottom: fb }, members: { left: Infinity, top: Infinity }, lines: {}, ends: {} };
            const source = idOf(parent);
            for (const member of members) {
                const id = idOf(member);
                const element = root.querySelector<HTMLElement>(`.mdag-node[data-id="${id}"]`);
                if (!element) throw new Error(`${member} の箱がない`);
                // 左右は下線の端 (ノードの箱は左にグループの色の印を含むため)、上はノードの箱の上の辺
                const underline = root.querySelector<SVGLineElement>(`.mdag-underline[data-id="${id}"]`);
                if (!underline) throw new Error(`${member} の下線がない`);
                const lineCtm = underline.getScreenCTM()!;
                const [x1, underlineY] = toDiagram(lineCtm.a * underline.x1.baseVal.value + lineCtm.e, lineCtm.d * underline.y1.baseVal.value + lineCtm.f);
                const [x2] = toDiagram(lineCtm.a * underline.x2.baseVal.value + lineCtm.e, 0);
                const [left, right] = [Math.min(x1, x2), Math.max(x1, x2)];
                const [, top] = toDiagram(0, element.getBoundingClientRect().top);
                result.members.left = Math.min(result.members.left, left);
                result.members.top = Math.min(result.members.top, top);
                const path = root.querySelector<SVGPathElement>(`path.mdag-edge[data-key="tree:${source}>${id}"]`);
                if (!path || !path.getAttribute('d')) throw new Error(`${parent} → ${member} の線がない`);
                const ctm = path.getScreenCTM()!;
                const length = path.getTotalLength();
                const points: Array<[number, number]> = [];
                for (let at = 0; at <= length; at += step) {
                    const p = path.getPointAtLength(at);
                    points.push(toDiagram(ctm.a * p.x + ctm.e, ctm.d * p.y + ctm.f));
                }
                const last = path.getPointAtLength(length);
                const end = toDiagram(ctm.a * last.x + ctm.e, ctm.d * last.y + ctm.f);
                points.push(end);
                result.lines[member] = points;
                result.ends[member] = { x: end[0], y: end[1], left, right, top, bottom: underlineY };
            }
            return result;
        },
        { parent, members, group, step: STEP },
    );
}

// 枠の矩形の中 (辺から TOL より内) の点
function insideFrame(fan: Fan, points: Point[]): Point[] {
    const { left, top, right, bottom } = fan.frame;
    return points.filter(([x, y]) => x > left + TOL && x < right - TOL && y > top + TOL && y < bottom - TOL);
}

// 枠の中で、点の並びをつながった区間に分ける (枠の外へ出た所で切る)
function insideRuns(fan: Fan, points: Point[]): Point[][] {
    const { left, top, right, bottom } = fan.frame;
    const runs: Point[][] = [];
    let current: Point[] = [];
    for (const point of points) {
        const [x, y] = point;
        if (x > left + TOL && x < right - TOL && y > top + TOL && y < bottom - TOL) current.push(point);
        else if (current.length > 0) {
            runs.push(current);
            current = [];
        }
    }
    if (current.length > 0) runs.push(current);
    return runs;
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

function crossings(fan: Fan, a: string, b: string): number {
    let count = 0;
    for (const runA of insideRuns(fan, fan.lines[a]!)) {
        for (const runB of insideRuns(fan, fan.lines[b]!)) {
            for (let i = 1; i < runA.length; i += 1) {
                for (let j = 1; j < runB.length; j += 1) {
                    if (segmentsMeet(runA[i - 1]!, runA[i]!, runB[j - 1]!, runB[j]!)) count += 1;
                }
            }
        }
    }
    return count;
}

function median(values: number[]): number {
    const sorted = [...values].sort((p, q) => p - q);
    return sorted[Math.floor(sorted.length / 2)]!;
}

// メンバーから線の内側の部分までの距離。TB の枠は、メンバーの上の辺より上の枠の中の点の y (横の部分) の中央値と上の辺の差。
// LR の枠は、メンバーの左の辺より左の枠の中の点の x (縦の部分) の中央値と左の辺の差
function offsetFromMembers(fan: Fan, inner: 'TB' | 'LR', member: string): number {
    const points = insideFrame(fan, fan.lines[member]!);
    if (inner === 'TB') {
        const above = points.filter(([, y]) => y < fan.members.top - TOL).map(([, y]) => y);
        expect(above.length, `${member} への線は枠の中でメンバーの上を通る`).toBeGreaterThan(0);
        return fan.members.top - median(above);
    }
    const left = points.filter(([x]) => x < fan.members.left - TOL).map(([x]) => x);
    expect(left.length, `${member} への線は枠の中でメンバーの左を通る`).toBeGreaterThan(0);
    return fan.members.left - median(left);
}

test.describe('親を含まない枠のメンバーへ入る線を並べる @frames', () => {
    for (const fanCase of CASES) {
        test(`@frames ${fanCase.name}: (a) 同じ枠のメンバーへ入る線は枠の中で重ならない`, async ({ page }) => {
            const errors = await mount(page, fanCase.source);
            const fan = await measureFan(page, fanCase.parent, fanCase.members, fanCase.group);
            const gaps: string[] = [];
            for (let i = 0; i < fanCase.members.length; i += 1) {
                for (let j = i + 1; j < fanCase.members.length; j += 1) {
                    const [a, b] = [fanCase.members[i]!, fanCase.members[j]!];
                    const ia = insideFrame(fan, fan.lines[a]!);
                    const ib = insideFrame(fan, fan.lines[b]!);
                    expect(ia.length, `${a} への線は枠の中を通る`).toBeGreaterThan(0);
                    expect(ib.length, `${b} への線は枠の中を通る`).toBeGreaterThan(0);
                    const gap = minDistance(ia, ib);
                    if (!(gap > TOL)) gaps.push(`${fanCase.parent} → ${a} と ${fanCase.parent} → ${b} の枠の中の間隔 ${gap.toFixed(2)}`);
                }
            }
            expect(gaps, '枠の中で重なる線の組').toEqual([]);
            expect(errors).toEqual([]);
        });

        test(`@frames ${fanCase.name}: (b) 同じ枠のメンバーへ入る線は枠の中で交わらない`, async ({ page }) => {
            const errors = await mount(page, fanCase.source);
            const fan = await measureFan(page, fanCase.parent, fanCase.members, fanCase.group);
            const found: string[] = [];
            for (let i = 0; i < fanCase.members.length; i += 1) {
                for (let j = i + 1; j < fanCase.members.length; j += 1) {
                    const [a, b] = [fanCase.members[i]!, fanCase.members[j]!];
                    const count = crossings(fan, a, b);
                    if (count > 0) found.push(`${fanCase.parent} → ${a} と ${fanCase.parent} → ${b} が ${count} か所で交わるか触れる`);
                }
            }
            expect(found, '枠の中で交わる線の組').toEqual([]);
            expect(errors).toEqual([]);
        });

        test(`@frames ${fanCase.name}: (c) 入口に近いメンバーへの線が内側`, async ({ page }) => {
            const errors = await mount(page, fanCase.source);
            const fan = await measureFan(page, fanCase.parent, fanCase.members, fanCase.group);
            const offsets = fanCase.members.map((member) => ({ member, offset: offsetFromMembers(fan, fanCase.inner, member) }));
            for (let i = 1; i < offsets.length; i += 1) {
                const [nearer, farther] = [offsets[i - 1]!, offsets[i]!];
                expect(
                    nearer.offset + TOL,
                    `${fanCase.name}: 近い ${nearer.member} への線 (メンバーから ${nearer.offset.toFixed(2)}) が遠い ${farther.member} への線 (メンバーから ${farther.offset.toFixed(2)}) より内側`,
                ).toBeLessThan(farther.offset);
            }
            expect(errors).toEqual([]);
        });
    }

    // 守り: メンバーが 1 つの枠は根が 1 つで、親を含まない枠の線にならない。前の形 (外の向きの線) のまま
    test('@frames メンバーが 1 つの TB の枠 (LR の図): 実装 → 一覧画面 は前の形 (下線の左端へ入る LR の線)', async ({ page }) => {
        const errors = await mount(page, siblings('LR', 'TB', 1));
        const fan = await measureFan(page, '実装', ['一覧画面'], 'app');
        const end = fan.ends['一覧画面']!;
        expect(Math.abs(end.x - end.left), '終点は 一覧画面 の左の辺').toBeLessThanOrEqual(2);
        expect(Math.abs(end.y - end.bottom), '終点は 一覧画面 の下線').toBeLessThanOrEqual(2);
        expect(errors).toEqual([]);
    });

    test('@frames メンバーが 1 つの LR の枠 (TB の図): 実装 → 一覧画面 は前の形 (上の辺の中央へ入る TB の線)', async ({ page }) => {
        const errors = await mount(page, siblings('TB', 'LR', 1));
        const fan = await measureFan(page, '実装', ['一覧画面'], 'app');
        const end = fan.ends['一覧画面']!;
        expect(Math.abs(end.x - (end.left + end.right) / 2), '終点は 一覧画面 の上の辺の中央').toBeLessThanOrEqual(2);
        // TB の線は矢じりを付けないので上の辺まで引く (design.md 7.2)
        expect(Math.abs(end.y - end.top), '終点は 一覧画面 の上の辺').toBeLessThanOrEqual(2);
        expect(errors).toEqual([]);
    });
});

// ---- 見えない枠 (boundary を書かず direction だけ書いたグループ) も描く枠と同じ間隔で並べる ----
// 2026-12-23、承認の関門 2/15 の b-2 (「枠なしの場合も、枠ありと同じ間隔を空けてください」)。決まりは design.md 4.7 の 3「並べ方」:
// 帯 B = max(描く枠の level 0 の余白 8, 本数 x 2.4)、間隔 2.4、k 番目 (0 が入口に近い根) の線のメンバーからの距離は
// B / 2 − ((n − 1) / 2 − k) x 2.4 (2 本で 2.8 と 5.2、5 本で 1.2〜10.8)。見えない箱は入口の側に B の場所を取る。
// 見えない枠は .mdag-frame を描かないので、線の path の座標系を図の座標として測る。メンバーのまわりの「箱の帯」(TB の箱はメンバーの上、
// LR の箱はメンバーの左で、メンバーの外接の幅 / 高さの中) にある点だけを見る (親の近くの曲線は入らない)。
// 見本の Markdown は docs/ignore/feature/layout-direction/tools/samples/entry-fan/ の hidden-*.md と同じ文。

const DRAWN_PADDING = 8;
const FAN_GAP = 2.4;

const fanBand = (count: number): number => Math.max(DRAWN_PADDING, count * FAN_GAP);
const expectedOffsets = (count: number): number[] =>
    Array.from({ length: count }, (_, k) => fanBand(count) / 2 - ((count - 1) / 2 - k) * FAN_GAP);

// siblings の boundary を書かない形。lead なら箱の外の兄弟 検索API を箱の前 (入口の側) に置く
const hiddenSiblings = (whole: 'LR' | 'TB', app: 'LR' | 'TB', count: number, lead: boolean): string =>
    md([
        '---',
        `title: 枠を描かない親を含まないまとまりのメンバー ${count}`,
        'markdag:',
        `    direction: ${whole}`,
        '    groups:',
        '        app:',
        '            label: アプリ担当',
        '            color: "#3B7DD8"',
        `            direction: ${app}`,
        '---',
        '',
        '# 新機能',
        '',
        '## 実装',
        ...(lead ? ['### 検索API'] : []),
        ...MEMBERS.slice(0, count).map((name) => `### ${name} %app`),
        ...(lead ? ['### 登録API'] : ['### 検索API', '### 登録API']),
    ]);

interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

// 描いた線 (図の座標) と、ノードの文字と下線の矩形 (左右は下線の端、上はノードの箱、下は下線)
interface Drawn {
    lines: Record<string, Point[]>;
    boxes: Record<string, Box>;
}

async function measureDrawn(page: Page, parent: string, members: string[]): Promise<Drawn> {
    return page.evaluate(
        ({ parent, members, step }) => {
            const root = document.getElementById('a')!;
            const nodes = (window as unknown as ProbeWindow).editor!.view.getDocument()?.parsed.nodes ?? [];
            const idOf = (label: string): number => {
                const found = nodes.filter((node) => node.refText === label);
                if (found.length !== 1) throw new Error(`「${label}」のノードがちょうど 1 つでない`);
                return found[0]!.id;
            };
            const source = idOf(parent);
            const paths = members.map((member) => {
                const path = root.querySelector<SVGPathElement>(`path.mdag-edge[data-key="tree:${source}>${idOf(member)}"]`);
                if (!path || !path.getAttribute('d')) throw new Error(`${parent} → ${member} の線がない`);
                return path;
            });
            const baseCtm = paths[0]!.getScreenCTM()!;
            const toDiagram = (x: number, y: number): [number, number] => [(x - baseCtm.e) / baseCtm.a, (y - baseCtm.f) / baseCtm.d];
            const result: Drawn = { lines: {}, boxes: {} };
            members.forEach((member, index) => {
                const path = paths[index]!;
                const ctm = path.getScreenCTM()!;
                const length = path.getTotalLength();
                const points: Array<[number, number]> = [];
                for (let at = 0; at <= length; at += step) {
                    const p = path.getPointAtLength(at);
                    points.push(toDiagram(ctm.a * p.x + ctm.e, ctm.d * p.y + ctm.f));
                }
                const last = path.getPointAtLength(length);
                points.push(toDiagram(ctm.a * last.x + ctm.e, ctm.d * last.y + ctm.f));
                result.lines[member] = points;
            });
            for (const node of nodes) {
                const element = root.querySelector<HTMLElement>(`.mdag-node[data-id="${node.id}"]`);
                if (!element) continue;
                const rect = element.getBoundingClientRect();
                const [boxLeft, top] = toDiagram(rect.left, rect.top);
                const [boxRight, boxBottom] = toDiagram(rect.right, rect.bottom);
                const underline = root.querySelector<SVGLineElement>(`.mdag-underline[data-id="${node.id}"]`);
                if (!underline) {
                    result.boxes[node.refText] = { left: boxLeft, top, right: boxRight, bottom: boxBottom };
                    continue;
                }
                const lineCtm = underline.getScreenCTM()!;
                const [x1, y] = toDiagram(lineCtm.a * underline.x1.baseVal.value + lineCtm.e, lineCtm.d * underline.y1.baseVal.value + lineCtm.f);
                const [x2] = toDiagram(lineCtm.a * underline.x2.baseVal.value + lineCtm.e, 0);
                result.boxes[node.refText] = { left: Math.min(x1, x2), top, right: Math.max(x1, x2), bottom: y };
            }
            return result;
        },
        { parent, members, step: STEP },
    );
}

interface HiddenCase {
    name: string;
    source: string;
    // 箱の中の向き
    inner: 'TB' | 'LR';
    // 入口に近い順
    members: string[];
    // 描く枠か (守りの比べ)
    drawn: boolean;
}

const hiddenCase = (inner: 'TB' | 'LR', count: number, lead: boolean): HiddenCase => {
    const [whole, app]: ['LR' | 'TB', 'LR' | 'TB'] = inner === 'TB' ? ['LR', 'TB'] : ['TB', 'LR'];
    const sample = `hidden-${inner.toLowerCase()}-${count}`;
    const name = lead ? `見えない枠 (${whole} の図の ${app} の箱、${count} 本、入口の側に 検索API)` : `見えない枠 ${sample} (${whole} の図の ${app} の箱、${count} 本)`;
    return { name, source: hiddenSiblings(whole, app, count, lead), inner, members: MEMBERS.slice(0, count), drawn: false };
};

const HIDDEN_CASES: HiddenCase[] = [hiddenCase('TB', 2, false), hiddenCase('TB', 5, false), hiddenCase('LR', 2, false), hiddenCase('LR', 5, false)];
const HIDDEN_LEAD_CASES: HiddenCase[] = [hiddenCase('TB', 2, true), hiddenCase('TB', 5, true), hiddenCase('LR', 2, true), hiddenCase('LR', 5, true)];
const DRAWN_GUARD_CASES: HiddenCase[] = [
    { name: '描く枠 q/u4-siblings-frame (2 本)', source: U4, inner: 'TB', members: ['一覧画面', '登録画面'], drawn: true },
    { name: '描く枠 q/u7-nested-frame (2 本)', source: U7_NESTED, inner: 'LR', members: ['画面設計', '画面遷移'], drawn: true },
    { name: '描く枠 LR の図の TB の枠 (5 本)', source: siblings('LR', 'TB', 5), inner: 'TB', members: MEMBERS.slice(0, 5), drawn: true },
    { name: '描く枠 TB の図の LR の枠 (5 本)', source: siblings('TB', 'LR', 5), inner: 'LR', members: MEMBERS.slice(0, 5), drawn: true },
];

const parentOf = (fanCase: HiddenCase): string => (fanCase.members[0] === '画面設計' ? '設計' : '実装');

// メンバーの外接 (文字と下線)
function membersBox(drawn: Drawn, members: string[]): Box {
    const boxes = members.map((member) => drawn.boxes[member]!);
    return {
        left: Math.min(...boxes.map((box) => box.left)),
        top: Math.min(...boxes.map((box) => box.top)),
        right: Math.max(...boxes.map((box) => box.right)),
        bottom: Math.max(...boxes.map((box) => box.bottom)),
    };
}

// 箱の帯にある点: TB の箱はメンバーの上 (上の辺から帯の幅 + 2 まで) でメンバーの左右の間、LR の箱はメンバーの左でメンバーの上下の間
function bandPoints(fanCase: HiddenCase, drawn: Drawn, member: string): Point[] {
    const box = membersBox(drawn, fanCase.members);
    const reach = fanBand(fanCase.members.length) + 2;
    return drawn.lines[member]!.filter(([x, y]) =>
        fanCase.inner === 'TB'
            ? x > box.left + TOL && x < box.right - TOL && y < box.top - TOL && y > box.top - reach
            : y > box.top + TOL && y < box.bottom - TOL && x < box.left - TOL && x > box.left - reach,
    );
}

// 角へ入る部分 (TB の箱は横、LR の箱は縦) のメンバーからの距離 (帯の点の y / x の中央値)
function bandOffset(fanCase: HiddenCase, drawn: Drawn, member: string): number {
    const points = bandPoints(fanCase, drawn, member);
    expect(points.length, `${fanCase.name}: ${member} への線は箱の帯を通る`).toBeGreaterThan(0);
    const box = membersBox(drawn, fanCase.members);
    return fanCase.inner === 'TB' ? box.top - median(points.map(([, y]) => y)) : box.left - median(points.map(([x]) => x));
}

function checkOffsets(fanCase: HiddenCase, drawn: Drawn): void {
    const offsets = fanCase.members.map((member) => bandOffset(fanCase, drawn, member));
    const expected = expectedOffsets(fanCase.members.length);
    const text = `${fanCase.name}: メンバーからの距離 ${offsets.map((v) => v.toFixed(2)).join(', ')} (期待 ${expected.map((v) => v.toFixed(2)).join(', ')})`;
    offsets.forEach((offset, k) => expect(Math.abs(offset - expected[k]!), `${text} の ${k} 番目 (${fanCase.members[k]})`).toBeLessThanOrEqual(TOL));
    for (let k = 1; k < offsets.length; k += 1) {
        expect(Math.abs(offsets[k]! - offsets[k - 1]! - FAN_GAP), `${text} の隣り合う線の間隔`).toBeLessThanOrEqual(TOL);
    }
}

// 線の点が、兄弟の親を除くノードの文字と下線の矩形の内側 (辺から TOL より内) に入る所
function intrusions(drawn: Drawn, parent: string, members: string[]): string[] {
    const found: string[] = [];
    for (const member of members) {
        for (const [label, box] of Object.entries(drawn.boxes)) {
            if (label === parent) continue;
            const inside = drawn.lines[member]!.filter(
                ([x, y]) => x > box.left + TOL && x < box.right - TOL && y > box.top + TOL && y < box.bottom - TOL,
            );
            if (inside.length > 0) found.push(`${parent} → ${member} が ${label} の文字か下線に ${inside.length} 点入る (${inside[0]!.map((v) => v.toFixed(1)).join(', ')})`);
        }
    }
    return found;
}

test.describe('見えない枠のメンバーへ入る線も描く枠と同じ間隔で並べる @frames', () => {
    for (const fanCase of HIDDEN_CASES) {
        test(`@frames ${fanCase.name}: 間隔 2.4 で、線のメンバーからの距離が描く枠と同じ`, async ({ page }) => {
            const errors = await mount(page, fanCase.source);
            await expect(page.locator('#a .mdag-frame[data-group="app"]'), '枠は描かない').toHaveCount(0);
            const drawn = await measureDrawn(page, parentOf(fanCase), fanCase.members);
            checkOffsets(fanCase, drawn);
            expect(errors).toEqual([]);
        });

        test(`@frames ${fanCase.name}: 線は交わらず、近い根が内側で、ほかのノードの文字と下線に入らない`, async ({ page }) => {
            const errors = await mount(page, fanCase.source);
            const parent = parentOf(fanCase);
            const drawn = await measureDrawn(page, parent, fanCase.members);
            const found: string[] = [];
            for (let i = 0; i < fanCase.members.length; i += 1) {
                for (let j = i + 1; j < fanCase.members.length; j += 1) {
                    const [a, b] = [bandPoints(fanCase, drawn, fanCase.members[i]!), bandPoints(fanCase, drawn, fanCase.members[j]!)];
                    let count = 0;
                    for (let p = 1; p < a.length; p += 1) for (let q = 1; q < b.length; q += 1) if (segmentsMeet(a[p - 1]!, a[p]!, b[q - 1]!, b[q]!)) count += 1;
                    if (count > 0) found.push(`${fanCase.members[i]} と ${fanCase.members[j]} への線が箱の帯で ${count} か所交わるか触れる`);
                }
            }
            expect(found, '箱の帯で交わる線の組').toEqual([]);
            const offsets = fanCase.members.map((member) => bandOffset(fanCase, drawn, member));
            for (let k = 1; k < offsets.length; k += 1) {
                expect(offsets[k - 1]! + TOL, `${fanCase.name}: 近い ${fanCase.members[k - 1]} への線が ${fanCase.members[k]} への線より内側 (${offsets.map((v) => v.toFixed(2)).join(', ')})`).toBeLessThan(offsets[k]!);
            }
            expect(intrusions(drawn, parent, fanCase.members), 'ノードの文字と下線に入る線').toEqual([]);
            expect(errors).toEqual([]);
        });
    }

    for (const fanCase of HIDDEN_LEAD_CASES) {
        test(`@frames ${fanCase.name}: 見えない箱が入口の側に帯の幅の場所を取り、線は 検索API に入らない`, async ({ page }) => {
            const errors = await mount(page, fanCase.source);
            const parent = parentOf(fanCase);
            const drawn = await measureDrawn(page, parent, fanCase.members);
            const box = membersBox(drawn, fanCase.members);
            const outside = drawn.boxes['検索API']!;
            const band = fanBand(fanCase.members.length);
            // LR の図では 検索API は箱の上、TB の図では箱の左
            const room = fanCase.inner === 'TB' ? box.top - outside.bottom : box.left - outside.right;
            expect(room, `${fanCase.name}: メンバーと入口の側の 検索API の間 ${room.toFixed(2)} が帯の幅 ${band} 以上`).toBeGreaterThanOrEqual(band - TOL);
            expect(intrusions(drawn, parent, fanCase.members), 'ノードの文字と下線に入る線').toEqual([]);
            checkOffsets(fanCase, drawn);
            expect(errors).toEqual([]);
        });
    }

    // 守り: 描く枠の値は変えない (同じ測り方で、2 本は 2.8 と 5.2、5 本は 1.2〜10.8)
    for (const fanCase of DRAWN_GUARD_CASES) {
        test(`@frames ${fanCase.name}: 線のメンバーからの距離と間隔は前のまま`, async ({ page }) => {
            const errors = await mount(page, fanCase.source);
            const drawn = await measureDrawn(page, parentOf(fanCase), fanCase.members);
            checkOffsets(fanCase, drawn);
            expect(errors).toEqual([]);
        });
    }
});
