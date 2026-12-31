// 向き (direction) と join の集約点のレビューで見つかった誤り (2026-12-23) の、描いた図と GUI 編集の側の確かめ。
// 決まり (指摘の番号ごと):
//   RB-01 同じメンバーの枠のないグループ 2 つに違う向きを書いた文書も描ける
//   RA-01 行き先が前の枠の中にある join は集約せず、上や後ろへ戻る線の端につなぐ
//   RB-02 1 つの枠から出る 2 つの集約は、点も線も重ならない (交わるのはよい)。動きの途中も、点は自分の組の線の上にある
//   RB-03 親を含まない枠の中の、向きが外と同じに戻る枠へ入る線も、ほかの入口の線と同じ所で枠に入り、同じ分かれ目の線から分かれる。矢印キーは、押した向きで見た目にいちばん近いノードへ動く
//   RA-02、RB-04 上から下の図で兄弟が多くても、描く時間は向きのない図と同じ桁。線の形は変わらない
//   RA-03 親を含まない枠に兄弟が多くても、メモリが線の本数の 2 乗で増えない
//   RA-04 集約の 1 本も、行き先の兄弟の文字を通らず、列の右の外 (全体 TB・枠 LR) を下りるか、兄弟の題の上 (全体 LR・枠 TB) を渡る
//   RA-05 上から下に chain でつないだ見出しで、↓ と ↑ が画面に並んだ順に移り、左右にノードのない ← → では動かない
//   RB-07 集約の 1 本の説明 (title) は、枝を開け閉めしたあとも、初めからその形で描いた図と同じ
//   RB-08 どのノードにも付いていないグループの direction は図を変えない
// 「守り」と書いたテストは、直す前から通る形 (直したあとも変わらない形) を押さえる。
// 配置と診断の側は crates/markdag-core/tests/review_fixes_direction.rs、矢印キーの部品は test/direction-review-fixes.test.ts。
// @frames は公開の入口 (dist/markdag.iife.js) を setContent のページで開き、@editor は e2e/editor-harness.html で配布物の markdag/editor を使う。
// 線の形と通り道は、折れ線を読む部品 (ortho) で見る。
// 先に npm run build。入力の Markdown はレビューの再現の文書の写し
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import * as ortho from './ortho-lines';
import type { MarkdagEditor } from '../src/editor';

// 数値の許容 (図の座標)
const TOL = 0.5;
// 下線の太さの半分を含む許容
const END_TOL = 2;
// path を点に分ける間隔 (path の長さの単位)
const STEP = 0.5;
// 矢じりを付ける線の先と行き先の端の間に余裕を足したもの
const ARROW_GAP_MAX = 8;
// 集約点の丸の半径
const POINT_RADIUS = 3;
// 並んで走る別のまとまりの線どうしの間 (丸めの分だけ小さい)
const LINE_GAP_MIN = 9.5;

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
    nodes: Array<Box & { label: string }>;
    frames: Array<Box & { group: string }>;
    // onLayout に渡った線
    placed: Placed[];
    // 集約の 1 本の説明
    titles: string[];
}

async function openBlank(page: Page, style = ''): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await ortho.openDiagram(page, { style });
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
                return { key, kind: key.split(':')[0]!, name: nameOf(key), d: path.getAttribute('d')!, points };
            });
        const rects = w.__snapshot.rects as Map<number, { x: number; y: number; width: number; height: number }>;
        return {
            lines,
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

const fmt = ([x, y]: Point): string => `(${x.toFixed(2)}, ${y.toFixed(2)})`;
const last = (line: Line): Point => line.points[line.points.length - 1]!;
// 終わりから長さ at だけ戻った点
const fromEnd = (line: Line, at: number): Point => line.points[Math.max(0, line.points.length - 1 - Math.round(at / STEP))]!;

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

// 折れ線の部品で描き、一緒に onLayout に渡った線も読む
async function drawPlaced(page: Page, source: string): Promise<{ drawing: ortho.Drawing; placed: Placed[] }> {
    const drawing = await ortho.draw(page, source);
    return { drawing, placed: (await measure(page)).placed };
}

const endsOf = (drawing: ortho.Drawing, line: ortho.Line): [string, string] => [ortho.exitOf(drawing, line), ortho.entryOf(drawing, line)];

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
    for (const { name, whole, frame, ahead, ends } of [
        { name: '向きを書かない図', whole: null, frame: null, ahead: true, ends: ['右 下線', '左 題'] },
        // 上へ戻る線は、行き先の下から入る
        { name: '全体 TB・枠 LR', whole: 'TB', frame: 'LR', ahead: false, ends: ['右 下線', '下 中央+12'] },
        { name: '全体 TB・枠 TB', whole: 'TB', frame: 'TB', ahead: false, ends: ['下 中央', '下 中央+12'] },
        { name: '全体 LR・枠 TB', whole: 'LR', frame: 'TB', ahead: false, ends: ['左 下線', '右 題'] },
    ] as const) {
        test(`@frames ${name}: 集約点がなく、確認 は元の項目より${ahead ? '先に置かれ' : '手前にあり'}、線は ${ends[0]} から出て ${ends[1]} に入る`, async ({ page }) => {
            const errors = await openBlank(page);
            const drawing = await ortho.draw(page, backAggregate(whole, frame));
            expect(drawing.joints, '集約点').toEqual([]);
            const target = ortho.nodeOf(drawing, '確認');
            for (const source of ['表', '裏']) {
                const own = ortho.nodeOf(drawing, source);
                const [near, far] = ahead ? [own, target] : [target, own];
                expect(whole === 'TB' ? near.bottom : near.right, `前提: 確認 は ${source} より${ahead ? '先' : '手前'}`).toBeLessThan(whole === 'TB' ? far.top : far.left);
                const line = ortho.lineOf(drawing, `${source} → 確認`);
                expect(line.hasArrow, `${line.name} に矢じりが付く`).toBe(true);
                expect(endsOf(drawing, line), line.name).toEqual(ends);
            }
            expect(ortho.brokenRules(drawing)).toEqual([]);
            expect(errors).toEqual([]);
        });
    }
});

// ---- RB-02 ----

const FIRST = ['一覧画面', '登録画面'];
const SECOND = ['検索API', '登録API'];
const PAIRED: [string[], string[]] = [FIRST, SECOND];
// 1 つ目と 4 つ目、2 つ目と 3 つ目。元の項目の中点が 2 つの組で同じになる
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

const TARGETS = ['画面テスト', 'APIテスト'];

// 2 本の線が、同じ所を通る長さ
const togetherLength = (a: ortho.Line, b: ortho.Line): number =>
    Math.max(
        0,
        ...ortho.segmentsOf(a.points).flatMap((one) => ortho.segmentsOf(b.points).flatMap((two) => (one.axis === two.axis && Math.abs(one.at - two.at) <= 1 ? [Math.min(one.high, two.high) - Math.max(one.low, two.low)] : []))),
    );

const distanceTo = (line: ortho.Line, [x, y]: Point): number =>
    Math.min(...ortho.segmentsOf(line.points).map(({ axis, at, low, high }) => (axis === '横' ? Math.hypot(y - at, Math.max(low - x, 0, x - high)) : Math.hypot(x - at, Math.max(low - y, 0, y - high)))));

// まっすぐ続く所の途中の点を除く
const cornersOf = (points: Point[]): Point[] =>
    points.filter(([x, y], index) => {
        const [before, after] = [points[index - 1], points[index + 1]];
        return !before || !after || !((Math.abs(before[0] - x) <= TOL && Math.abs(after[0] - x) <= TOL) || (Math.abs(before[1] - y) <= TOL && Math.abs(after[1] - y) <= TOL));
    });

// 2 つの組が、それぞれ自分の集約点に集まって行き先へ行き、線も点も重ならない
function expectSeparate({ drawing, placed }: { drawing: ortho.Drawing; placed: Placed[] }, groups: [string[], string[]], { whole, inner }: (typeof SHAPES)[number]): void {
    expect(drawing.joints.length, '集約点は 2 つ').toBe(2);
    const outer = whole ?? 'LR';
    const pairs = TARGETS.map((target, index) => {
        const trunk = ortho.lineOf(drawing, `集約点 → ${target}`);
        const joint = trunk.points[0]!;
        const gathered = ortho.gatheredLines(drawing).filter(({ points }) => distanceTo(trunk, points.at(-1)!) <= TOL);
        expect(gathered.map(({ source }) => source).sort(), `${target} の集約点に集まる元の項目`).toEqual([...groups[index]!].sort());
        for (const line of gathered) {
            expect(ortho.exitOf(drawing, line), line.name).toBe(inner === 'LR' ? '右 下線' : '下 中央');
            // onLayout に渡る点は、描いた折れ線の、始点から行き先まで
            const own = placed.find(({ name, kind }) => name === `${line.source} → ${target}` && kind === 'join')!;
            const [given, drawn] = [cornersOf(own.points!), cornersOf([...line.points, ...trunk.points.slice(1)])];
            expect(given.length, `${own.name} の onLayout の点の数`).toBe(drawn.length);
            for (const [at, point] of given.entries()) expect(Math.hypot(point[0] - drawn[at]![0], point[1] - drawn[at]![1]), `${own.name} の onLayout の点 ${fmt(point)} と描いた点 ${fmt(drawn[at]!)} の間`).toBeLessThanOrEqual(TOL);
        }
        expect(ortho.entryOf(drawing, trunk), trunk.name).toBe(outer === 'LR' ? '左 題' : '上 中央');
        const crossed = ortho.crossedSides(trunk, ortho.frameOf(drawing, '開発チーム'));
        expect(crossed.map(({ side }) => side), `${trunk.name} が枠の辺を横切る所`).toEqual([outer === 'LR' ? '右' : '下']);
        return { trunk, joint, gathered };
    });
    const [a, b] = pairs as [(typeof pairs)[number], (typeof pairs)[number]];
    expect(Math.hypot(a.joint[0] - b.joint[0], a.joint[1] - b.joint[1]), `2 つの集約点 ${fmt(a.joint)} と ${fmt(b.joint)} の間`).toBeGreaterThanOrEqual(LINE_GAP_MIN);
    for (const one of [a.trunk, ...a.gathered]) for (const two of [b.trunk, ...b.gathered]) expect(togetherLength(one, two), `${TARGETS[0]} の組の ${one.name} と ${TARGETS[1]} の組の ${two.name} が重なって走る長さ`).toBeLessThanOrEqual(TOL);
    for (const [own, other] of [[a, b], [b, a]] as const) {
        // 互い違いの形では、集まる線が向かいの組の点の近くを横切ることがあるので、1 本だけを見る
        for (const line of groups === INTERLEAVED ? [own.trunk] : [own.trunk, ...own.gathered]) expect(distanceTo(line, other.joint), `${line.name} が、もう 1 つの組の点を通らない`).toBeGreaterThan(POINT_RADIUS);
    }
    expect(ortho.gatheringFaults(drawing), '集約点の丸と線のつながり').toEqual([]);
    expect(ortho.brokenRules(drawing)).toEqual([]);
}

test.describe('RB-02 1 つの枠から別々の行き先へ出る 2 つの集約 @frames', () => {
    for (const shape of SHAPES) {
        for (const [order, groups] of [
            ['', PAIRED],
            ['、元の項目が互い違い (1 と 4、2 と 3)', INTERLEAVED],
        ] as const) {
            test(`@frames ${shape.name}${order}: 2 つの組が自分の集約点に集まり、点も線も重ならない`, async ({ page }) => {
                const errors = await openBlank(page);
                expectSeparate(await drawPlaced(page, twoAggregates(shape.whole, shape.frame, groups)), groups, shape);
                expect(errors).toEqual([]);
            });
        }
    }

    // 動きの各こまで、丸と、集まる線の終わりと、行き先への 1 本の始まりの離れを測る。線の始まりは、動いている元の項目の下線に付いている
    for (const shape of [SHAPES[0], SHAPES[1]]) {
        test(`@frames ${shape.name}: 一覧画面 の枝を閉じて開く間、どのこまでも集約点が自分の組の線の上にある`, async ({ page }) => {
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
                        const endsOf = (key: RegExp): [[number, number], [number, number]] => {
                            const path = [...document.querySelectorAll<SVGPathElement>('#a path.mdag-edge[data-key]')].find((item) => key.test(item.dataset.key!))!;
                            const numbers = path.getAttribute('d')!.match(/-?[0-9.]+(?:e-?[0-9]+)?/g)!.map(Number);
                            return [numbers.slice(0, 2) as [number, number], numbers.slice(-2) as [number, number]];
                        };
                        const read = () =>
                            targets.map((target, index) => {
                                const to = w.__idOf(target);
                                const circle = document.querySelector(`#a circle.mdag-aggregate-point[data-key$=">${to}"]`)!;
                                const [x, y] = [number(circle, 'cx'), number(circle, 'cy')];
                                const lines = groups[index]!.map((source) => ({ at: along(source), ends: endsOf(new RegExp(`^join:(.*[^0-9])?${w.__idOf(source)}>${to}$`)) }));
                                const [start] = endsOf(new RegExp(`^aggregate:.*>${to}$`));
                                return {
                                    joint: Math.max(...[start, ...lines.map(({ ends }) => ends[1])].map((end) => Math.hypot(end[0] - x, end[1] - y))),
                                    source: Math.max(...lines.map(({ at, ends }) => Math.abs(ends[0][inner === 'TB' ? 0 : 1] - at))),
                                    middle: (Math.min(...lines.map(({ at }) => at)) + Math.max(...lines.map(({ at }) => at))) / 2,
                                };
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
                    { groups: PAIRED, targets: TARGETS, inner: shape.inner },
                );
                await still(page);
                expect(frames.length, `${what}: 途中のこまを測った`).toBeGreaterThan(5);
                // 1 つ目の組は 2 つの項目が同じだけ近づくので中点が動かない。押し出される 2 つ目の組の中点が動く
                const travelled = Math.abs(frames[0]![1]!.middle - frames.at(-1)![1]!.middle);
                expect(travelled, `前提: ${what}間に 2 つ目の組の元の項目の中点が動く`).toBeGreaterThan(5);
                for (const index of [0, 1]) {
                    expect(Math.max(...frames.map((frame) => frame[index]!.joint)), `${what}: 組 ${index + 1} の集約点と、線の端の離れの最大`).toBeLessThanOrEqual(TOL);
                    expect(Math.max(...frames.map((frame) => frame[index]!.source)), `${what}: 組 ${index + 1} の線の始まりと、元の項目の離れの最大`).toBeLessThanOrEqual(END_TOL);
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

test.describe('RB-03 親を含まない枠の中の、向きが外と同じに戻る枠へ入る線 @frames', () => {
    for (const whole of ['LR', 'TB'] as const) {
        for (const boundary of [true, false]) {
            const what = `全体 ${whole}、内側は${boundary ? '枠' : '枠のないグループ'}`;
            test(`@frames ${what}: 運用 → 検索API の線が、ほかのメンバーへの線と同じ 1 か所で枠に入り、同じ分かれ目の線から分かれる`, async ({ page }) => {
                const errors = await openBlank(page);
                const drawing = await ortho.draw(page, entryNested(whole, boundary));
                const frame = ortho.frameOf(drawing, 'アプリ');
                const lines = ['検索API', '一覧画面', '登録画面'].map((label) => ortho.lineOf(drawing, `運用 → ${label}`));
                const [axis, near] = whole === 'LR' ? (['横', frame.top] as const) : (['縦', frame.left] as const);
                const entries = lines.map((line) => {
                    expect(endsOf(drawing, line), line.name).toEqual(whole === 'LR' ? ['右 下線', '上 中央'] : ['下 中央', '左 下線']);
                    // 行き先へ入る線分の手前が、分かれ目の線
                    const split = ortho.segmentsOf(line.points).at(-2)!;
                    expect(split.axis, `${line.name} の分かれ目の線`).toBe(axis);
                    expect(split.at - near, `枠の辺から、${line.name} の分かれ目の線まで`).toBeCloseTo(ortho.LINE_RULES.split.frameEdge, 1);
                    return ortho.crossedSides(line, frame);
                });
                expect(entries[0]!.map(({ side }) => side), '枠の辺を横切る所').toEqual([whole === 'LR' ? '左' : '上']);
                for (const entry of entries) expect(entry).toEqual(entries[0]);
                for (const line of lines.slice(1)) expect(ortho.crossingsOf(lines[0]!, line), `${lines[0]!.name} と ${line.name} の交わり`).toEqual([]);
                expect(ortho.brokenRules(drawing)).toEqual([]);
                expect(errors).toEqual([]);
            });
        }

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

// 守り: 文字を避ける線の通り道。ノードの中身を 100 x 20 に固定し、ノードの横に出るグループの名前を消して描く。
// 文字の幅で決まる図とは、ノードと枠のすき間が違う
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

const FIXED_SHAPES: Array<{ name: string; source: string; ends: Record<string, [string, string]>; beside?: { line: string; node: string } }> = [
    {
        name: '上へ戻る線',
        source: UP_LINE,
        ends: { 'b2 → a2': ['下 中央', '下 中央+12'], 'a1 → b1': ['下 中央', '上 中央'], '後工程 → b1': ['下 中央', '上 中央-12'] },
    },
    {
        name: '枠をまたぐ線',
        source: ACROSS_FRAMES,
        ends: { '要件 → バック': ['下 中央', '右 題'], '画面 → フロント': ['右 下線', '上 中央'] },
        beside: { line: '要件 → バック', node: 'フロント' },
    },
    {
        name: '入ってくる線の反対側',
        source: BESIDE_ENTRIES,
        ends: { '画面設計 → 実装': ['右 下線', '上 中央'], '設計 → 画面遷移': ['下 中央', '左 下線'] },
        beside: { line: '画面設計 → 実装', node: '画面遷移' },
    },
];

// 線が、ノードの縦の範囲で、その右の外だけを通る
function expectRightOf(drawing: ortho.Drawing, line: ortho.Line, label: string): void {
    const box = ortho.nodeOf(drawing, label);
    const beside = ortho.segmentsOf(line.points).filter(({ axis, at, low, high }) => (axis === '縦' ? low < box.bottom && high > box.top : at > box.top && at < box.bottom));
    expect(beside.length, `${line.name} は ${label} の横を通る`).toBeGreaterThan(0);
    expect(Math.min(...beside.map(({ from, to }) => Math.min(from[0], to[0]))), `${line.name} は ${label} の右の外を通る`).toBeGreaterThan(box.right);
}

test.describe('守り: 文字を避ける線の形 @frames', () => {
    for (const { name, source, ends, beside } of FIXED_SHAPES) {
        test(`@frames ${name}: 決まった所から出入りし、${beside ? `${beside.node} の右の外を通って、` : ''}文字にも枠の辺にもかからない`, async ({ page }) => {
            const errors = await openBlank(page, FIXED_NODES);
            const drawing = await ortho.draw(page, source);
            expect(Object.fromEntries(Object.keys(ends).map((line) => [line, endsOf(drawing, ortho.lineOf(drawing, line))]))).toEqual(ends);
            if (beside) expectRightOf(drawing, ortho.lineOf(drawing, beside.line), beside.node);
            expect(ortho.brokenRules(drawing)).toEqual([]);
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

// 1 本は、上の兄弟の右の外を下りて、行き先の右の端へ題の高さで入る (枠が左から右の図)
function expectDownRightSide(drawing: ortho.Drawing, line: ortho.Line): void {
    const target = ortho.nodeOf(drawing, '統合');
    for (const label of UPPERS) {
        expect(ortho.nodeOf(drawing, label).bottom, `前提: ${label} は 統合 の上の兄弟`).toBeLessThanOrEqual(target.top + TOL);
        expectRightOf(drawing, line, label);
    }
    expect(ortho.entryOf(drawing, line), line.name).toBe('右 題');
    expect(ortho.crossedSides(line, ortho.frameOf(drawing, '開発チーム')).map(({ side }) => side), `${line.name} が 開発チーム の枠の辺を横切る所`).toEqual(['右']);
}

// 1 本は、間の兄弟の題の上を渡り、行き先との間へ下りて、左の端へ題の高さで入る (枠が上から下の図)
function expectOverSiblings(drawing: ortho.Drawing, line: ortho.Line): void {
    const target = ortho.nodeOf(drawing, '統合');
    for (const label of UPPERS) {
        const box = ortho.nodeOf(drawing, label);
        expect(box.right, `前提: ${label} は 統合 の左の兄弟`).toBeLessThanOrEqual(target.left + TOL);
        const over = ortho.segmentsOf(line.points).filter(({ axis, at, low, high }) => (axis === '横' ? low < box.right && high > box.left : at > box.left && at < box.right));
        expect(over.length, `${line.name} は ${label} の横の範囲を渡る`).toBeGreaterThan(0);
        expect(Math.max(...over.map(({ from, to }) => Math.max(from[1], to[1]))), `${line.name} は ${label} の題の上を渡る`).toBeLessThan(box.top);
    }
    const down = ortho.segmentsOf(line.points).filter(({ axis }) => axis === '縦').at(-1)!;
    expect(down.at, `${line.name} は ${UPPERS[1]} と 統合 の間へ下りる`).toBeGreaterThan(ortho.nodeOf(drawing, UPPERS[1]!).right);
    expect(down.at, `${line.name} は ${UPPERS[1]} と 統合 の間へ下りる`).toBeLessThan(target.left);
    expect(ortho.entryOf(drawing, line), line.name).toBe('左 題');
    expect(ortho.crossedSides(line, ortho.frameOf(drawing, '開発チーム')).length, `${line.name} が 開発チーム の枠の辺を横切る回数`).toBe(1);
}

test.describe('RA-04 行き先が枠の中の下の方の子にある集約の 1 本 @frames', () => {
    for (const { whole, name, expectWay } of [
        { whole: 'TB', name: '全体 TB・枠 LR: 1 本は列の右の外を下りて 統合 の右の端へ題の高さで入り', expectWay: expectDownRightSide },
        { whole: 'LR', name: '全体 LR・枠 TB: 1 本は間の兄弟の題の上を渡り、すき間へ下りて 統合 の左の端へ題の高さで入り', expectWay: expectOverSiblings },
    ] as const) {
        test(`@frames ${name}、文字にも枠の辺にもかからない`, async ({ page }) => {
            const errors = await openBlank(page);
            const drawing = await ortho.draw(page, targetInside(whole));
            expectWay(drawing, ortho.lineOf(drawing, '集約点 → 統合'));
            expect(ortho.gatheringFaults(drawing), '集約点の丸と線のつながり').toEqual([]);
            expect(ortho.brokenRules(drawing)).toEqual([]);
            expect(errors).toEqual([]);
        });
    }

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

    test('@frames 守り: 上に兄弟がいない行き先 (報告) への 1 本は、枠の中で真上まで寄せ、枠の下の辺を 1 回横切ってまっすぐ入る', async ({ page }) => {
        const errors = await openBlank(page);
        const drawing = await ortho.draw(page, TARGET_ABOVE);
        const trunk = ortho.lineOf(drawing, '集約点 → 報告');
        const crossed = ortho.crossedSides(trunk, ortho.frameOf(drawing, '設計チーム'));
        expect(crossed.map(({ side }) => side), '枠の辺を横切る所').toEqual(['下']);
        expect(crossed[0]!.at[0], '横切る所は、行き先へ入る所の真上').toBeCloseTo(trunk.points.at(-1)![0], 1);
        expect(ortho.entryOf(drawing, trunk)).toBe('上 中央');
        expect(ortho.gatheringFaults(drawing), '集約点の丸と線のつながり').toEqual([]);
        expect(ortho.brokenRules(drawing)).toEqual([]);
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

        for (const { whole, name, expectWay } of [
            { whole: 'TB', name: `全体 TB・行き先の枠 LR、${from}: 1 本は列の右の外を下りて 統合 の右の端へ題の高さで入る`, expectWay: expectDownRightSide },
            { whole: 'LR', name: `全体 LR・行き先の枠 TB、${from}: 1 本は間の兄弟の題の上を渡り、すき間へ下りて 統合 の左の端へ題の高さで入る`, expectWay: expectOverSiblings },
        ] as const) {
            test(`@frames ${name}。集約しない線も同じ`, async ({ page }) => {
                const errors = await openBlank(page);
                for (const [sources, line] of [
                    ['設計/*', '集約点 → 統合'],
                    ['設計/帳票', '帳票 → 統合'],
                ] as const) {
                    const drawing = await ortho.draw(page, straightInside(whole, framed, sources, '統合'));
                    expectWay(drawing, ortho.lineOf(drawing, line));
                    expect(ortho.brokenRules(drawing), sources).toEqual([]);
                }
                expect(errors).toEqual([]);
            });

            const gathersAtMeeting = `@frames 全体 ${whole}・行き先の枠 ${whole === 'TB' ? 'LR' : 'TB'}、${from}: 集約点の丸は、全部の線が集まって初めて 1 本になる所にある`;
            const expectGathered = async ({ page }: { page: Page }): Promise<void> => {
                await openBlank(page);
                expect(ortho.gatheringFaults(await ortho.draw(page, straightInside(whole, framed, '設計/*', '統合')))).toEqual([]);
            };
            test(gathersAtMeeting, expectGathered);
        }
    }

    test('@frames 守り: 兄弟が間にいない行き先 (表の処理をつくる) への 1 本は、ふつうの端に入る', async ({ page }) => {
        const errors = await openBlank(page);
        for (const whole of ['TB', 'LR'] as const) {
            for (const framed of [true, false]) {
                const drawing = await ortho.draw(page, straightInside(whole, framed, '設計/*', UPPERS[0]!));
                const what = `全体 ${whole}、元の枠${framed ? 'あり' : 'なし'}`;
                expect(ortho.entryOf(drawing, ortho.lineOf(drawing, `集約点 → ${UPPERS[0]}`)), what).toBe(whole === 'TB' ? '上 中央' : '左 題');
                expect(ortho.brokenRules(drawing), what).toEqual([]);
            }
        }
        expect(errors).toEqual([]);
    });

    test('@frames 全体 TB・行き先の枠 LR: 画面 の枝を閉じたあとも開いたあとも、1 本は行き先の兄弟の文字を通らず、右から題の高さに入る', async ({ page }) => {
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

// 期待は要件の式から手で計算した。コメントの (すき間, 横のずれ) は、図の座標 (倍率 1 のときの px) で測った値。横のずれは上と左が負で、0 なら正面
// ほぼ真横は、横のずれがすき間の 2 倍を超えるもの。← → で 50、↑ ↓ で 80 を超えると行き先にならない (線の先は除く)
test.describe('RB-03 親を含まない枠の中の、向きが外と同じに戻る枠の根の矢印キー', () => {
    test('@editor 全体 LR・枠 TB: 登録画面 の → は 検索API、検索API の ← と ↑ はどちらも左上の 登録画面。一覧画面 の ← は枠の外の親 運用', async ({ page }) => {
        const errors = await mount(page, entryNested('LR', true));
        // 登録画面 →: 検索API (29, 15)
        // 検索API ←: 登録画面 (29, -15)。親の 運用 は正面だが、すき間 370
        // 検索API ↑: 登録画面 (15, -29)。一覧画面 (15, -161) はほぼ真横で外れる。運用 は上にない
        // 一覧画面 ←: 運用 (98, 4) は線の先。監視 (-2, 91) はほぼ真横で外れる
        const moves = {
            '登録画面 →': await step(page, '登録画面', 'ArrowRight'),
            '検索API ←': await step(page, '検索API', 'ArrowLeft'),
            '検索API ↑': await step(page, '検索API', 'ArrowUp'),
            '一覧画面 ←': await step(page, '一覧画面', 'ArrowLeft'),
        };
        expect(moves).toEqual({ '登録画面 →': '検索API', '検索API ←': '登録画面', '検索API ↑': '登録画面', '一覧画面 ←': '運用' });
        expect(errors).toEqual([]);
    });

    test('@editor 全体 TB・枠 LR: 登録画面 の ↓ は 検索API、検索API の ↑ は 登録画面、← は動かない。一覧画面 の ↑ は枠の外の親 運用', async ({ page }) => {
        const errors = await mount(page, entryNested('TB', true));
        // 登録画面 ↓ と 検索API ↑: 互いに正面ですき間 28
        // 検索API ←: 左の辺より先に離れたノードがない (左へはみ出す 一覧画面、登録画面、条件 は、横の範囲が重なっている)
        // 一覧画面 ↑: 運用 (84, 38) は線の先。監視 (24, 227) はほぼ真横で外れる
        const moves = {
            '登録画面 ↓': await step(page, '登録画面', 'ArrowDown'),
            '検索API ↑': await step(page, '検索API', 'ArrowUp'),
            '検索API ←': await step(page, '検索API', 'ArrowLeft'),
            '一覧画面 ↑': await step(page, '一覧画面', 'ArrowUp'),
        };
        expect(moves).toEqual({ '登録画面 ↓': '検索API', '検索API ↑': '登録画面', '検索API ←': '検索API', '一覧画面 ↑': '運用' });
        expect(errors).toEqual([]);
    });

    // 閉じた枝は、子の並ぶ向き (内側の API班 の向き) のキーでも、枠 (アプリ) の向きのキーでも開かない。行き先は見えているノードの中から選ぶ
    for (const [whole, what, moves] of [
        // 検索API がいちばん右のノード。下にあるのは 監視 (42, -270) だけで、ほぼ真横なので外れる
        ['LR', '→ でも ↓ でも動かず', { ArrowRight: '検索API', ArrowDown: '検索API' }],
        // 検索API がいちばん下のノード。右にあるのは 監視 (51, -99) だけで、横のずれはすき間の 2 倍を超えないので残る
        ['TB', '↓ では動かず、→ では 監視 へ移り', { ArrowDown: '検索API', ArrowRight: '監視' }],
    ] as const) {
        test(`@editor 全体 ${whole}: 検索API の枝を閉じると、${what}、枝は閉じたまま`, async ({ page }) => {
            const errors = await mount(page, entryNested(whole, true));
            await page.evaluate(() => {
                const { view } = (window as unknown as EditorWindow).editor!;
                view.setFolded(view.getDocument()!.parsed.nodes.filter((node) => node.refText === '検索API').map((node) => node.id));
            });
            await settle(page);
            const folded = () => page.evaluate(() => (window as unknown as EditorWindow).editor!.view.getFolded().length);
            expect(await folded(), '前提: 枝が閉じている').toBe(1);
            for (const key of ['ArrowRight', 'ArrowDown'] as const) {
                expect(await step(page, '検索API', key), key).toBe(moves[key]);
                expect(await folded(), `${key} では開かない`).toBe(1);
            }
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
    // どちらの図も縦 1 列で、↓ と ↑ の行き先は正面のすぐ隣 (矢印でつながる相手)。その先のノードの手前には、隣のノードがある
    test('@editor 新機能 から ↓ で画面の上からの順に最後まで下り、↑ で同じ順を上る。端では回らず、← → では動かない', async ({ page }) => {
        const errors = await mount(page, CHAINED);
        expect(await step(page, '新機能', 'ArrowDown'), '新機能 の ↓').toBe('要件');
        expect(await walk(page, '要件', 'ArrowRight', 4), '要件 から → を 4 回').toEqual(['要件', '要件', '要件', '要件']);
        expect(await walk(page, '要件', 'ArrowLeft', 2), '要件 から ← を 2 回').toEqual(['要件', '要件']);
        expect(await walk(page, '要件', 'ArrowDown', 4), '要件 から ↓ を 4 回').toEqual(['設計の詳しい検討と合意', '実装', '公開とお知らせの準備', '公開とお知らせの準備']);
        expect(await walk(page, '公開とお知らせの準備', 'ArrowUp', 5), '公開とお知らせの準備 から ↑ を 5 回').toEqual(['実装', '設計の詳しい検討と合意', '要件', '新機能', '新機能']);
        expect(errors).toEqual([]);
    });

    test('@editor steps-tb: ルートから ↓ で書いた順 (画面の上からの順) に 3 つの枠を続けて最後まで下り、↑ でルートまで上る。→ では動かない', async ({ page }) => {
        const errors = await mount(page, STEPS_TB);
        expect(await step(page, 'リリース作業の手順', 'ArrowDown'), 'ルートの ↓').toBe('ブランチを切る');
        expect(await walk(page, 'ブランチを切る', 'ArrowRight', STEPS.length), 'ブランチを切る から →').toEqual(STEPS.map(() => 'ブランチを切る'));
        expect(await walk(page, 'ブランチを切る', 'ArrowDown', STEPS.length), 'ブランチを切る から ↓').toEqual([...STEPS.slice(1), '本番に出す']);
        expect(await walk(page, '本番に出す', 'ArrowUp', STEPS.length), '本番に出す から ↑').toEqual([...[...STEPS].reverse().slice(1), 'リリース作業の手順']);
        expect(errors).toEqual([]);
    });
});
