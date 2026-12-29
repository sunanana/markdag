// 集約の元の項目から集約点への線、集約点の丸、行き先への 1 本、閉じた元の項目の ×N。
// 図全体の向きと枠の向きの組み合わせ 4 つを、元の項目 (フロント と バック) を開いた状態と閉じた状態で描いて見る。決まり:
//   元の項目の線は、左から右の範囲では下線の右の端から、上から下の範囲では下の中央 (開閉の丸の下) から出る
//   集約点の丸は、全部の線が集まって 1 本になる所にある。集約点までの線に矢じりは付かない
//   合流は枠の中で 1 本に集め、枠の中で行き先に入る高さ (上から下の図では行き先の真上) まで寄せて、枠の辺を 1 回だけ横切ってまっすぐ入る
//   ×N が付くのは、線がまとまった閉じた元の項目だけ。元の項目のすぐ横にあり、線、文字、開閉の丸、枠のラベルと辺に重ならない
// 0.16.0 でユーザーが絵で選んだ側 (2026-12-23) も、直角の線と矛盾しないので残す:
//   t4-source-b の開いた直後 (4-3): フロント の線は 検索API の文字の上を越える。×2 は丸の右、線の上側
//   枠が上から下の図で 2 つとも閉じた状態: フロント の ×2 は丸の左、バック の ×2 は丸の右
// 枠が左から右の図で 2 つとも閉じた状態は、下の項目の ×N も線の上側に置く (曲線のときは下側)。
// 開閉の動きの途中の重なりは見ない。通り道の座標は断定しない。先に npm run build
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
    brokenRules,
    crossedSides,
    draw,
    drawDiagram,
    entryOf,
    exitOf,
    foldOf,
    frameOf,
    gatheredLines,
    gatheringFaults,
    lineOf,
    nodeOf,
    openDiagram,
    readDrawing,
    segmentsOf,
    type Badge,
    type Direction,
    type Drawing,
    type Labeled,
    type Point,
} from './ortho-lines';

const LARGE_PROJECT = readFileSync(resolve('docs/examples/large-project.md'), 'utf8');
// ×N と、丸の縁の間
const BADGE_NEAR_MAX = 6;
// 線がこの時間 (ms) 変わらなければ、動き終えたとみる
const STILL_MS = 500;

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

const FRONT = 'フロント';
const BACK = 'バック';

const group = (id: string, label: string, color: string, direction: Direction): string[] => [
    `        ${id}:`,
    `            label: ${label}`,
    `            color: "${color}"`,
    '            boundary: true',
    `            direction: ${direction}`,
];

const buildBody = (folded: string[]): string[] => [
    '## 実装 %build',
    `### ${FRONT}${folded.includes(FRONT) ? ' <!-- markdag: fold -->' : ''}`,
    '- 一覧画面',
    '- 登録画面',
    `### ${BACK}`,
    '- 検索API',
    '- 登録API',
];

// docs/ignore/feature/layout-direction/tools/samples/combos/ の t4-source-b.md、t4-source-c.md、t4-member-b.md の写し
const t4 = (title: string, whole: Direction, frame: Direction, folded: string): string =>
    md([
        '---',
        `title: ${title}`,
        'markdag:',
        `    direction: ${whole}`,
        '    relations:',
        '        chain:',
        '            - 要件 --> 設計 --> 実装',
        '        join:',
        '            - 実装/* --> 検証',
        '    groups:',
        ...group('design', '設計チーム', '#3B7DD8', frame),
        ...group('build', '開発チーム', '#8A5FC2', frame),
        '---',
        '',
        '# 新機能',
        '',
        '## 要件',
        '',
        '## 設計 %design',
        `### 画面${folded === '画面' ? ' <!-- markdag: fold -->' : ''}`,
        '- 一覧',
        '- 登録',
        '### API',
        '',
        ...buildBody([folded]),
        '',
        '## 検証',
    ]);

// 同じ場所の probe/agg-fold-b.md と probe/agg-fold-c.md の写し (集約の元が、子を持つ見出し)
const aggFold = (title: string, whole: Direction, frame: Direction): string =>
    md([
        '---',
        `title: ${title}`,
        'markdag:',
        `    direction: ${whole}`,
        '    relations:',
        '        chain:',
        '            - 要件 --> 実装',
        '        join:',
        '            - 実装/フロント & 実装/バック --> 検証',
        '    groups:',
        ...group('build', '開発チーム', '#8A5FC2', frame),
        '---',
        '',
        '# 新機能',
        '',
        '## 要件',
        '',
        ...buildBody([]),
        '',
        '## 検証',
    ]);

// 想定デザインの見本 C-7 (docs/ignore/feature/layout-direction/design/samples/release-tb-lr-c.md) の写し。集約が 3 つあり、
// 元の項目の幅がそろわないので、短い 一覧画面 からの線が下の 登録フォーム の文字の右の端を通っていた
const C7 = md([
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
    ...group('design', '設計チーム', '#3B7DD8', 'LR'),
    ...group('build', '開発チーム', '#8A5FC2', 'LR'),
    ...group('qa', '品質保証', '#E0A100', 'LR'),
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

const T4_SOURCE_B = t4('表4 集約の元の項目を閉じる b', 'TB', 'LR', FRONT);
const T4_SOURCE_C = t4('表4 集約の元の項目を閉じる c', 'LR', 'TB', FRONT);
const T4_MEMBER_B = t4('表4 枠のメンバーを閉じる b', 'TB', 'LR', '画面');
const AGG_FOLD_B = aggFold('集約点と開閉の丸 b', 'TB', 'LR');
const AGG_FOLD_C = aggFold('集約点と開閉の丸 c', 'LR', 'TB');
// 全体と枠の向きが同じ図 (見本にはない。t4-source の向きだけを替えたもの)
const T4_SOURCE_TB = t4('集約の元の項目を閉じる (全体も枠も TB)', 'TB', 'TB', FRONT);
const T4_SOURCE_LR = t4('集約の元の項目を閉じる (全体も枠も LR)', 'LR', 'LR', FRONT);

interface State {
    name: string;
    source: string;
    // 図全体の向きと、枠の中の向き
    whole: Direction;
    inner: Direction;
    // 閉じておく元の項目 (candidates のうち。ほかの見出しの開閉は原文のまま)
    fold: string[];
    candidates: string[];
    // 閉じた元の項目の ×N の文字。元の項目が見出しそのものの図では、閉じても線がまとまらず、出ない
    badge: string | null;
}

const foldName = (fold: string[]): string => (fold.length === 0 ? 'どちらも開いた状態' : fold.length === 2 ? '2 つとも閉じた状態' : `${fold[0]} だけ閉じた状態`);
const ALL_FOLDS = [[FRONT], [], [BACK], [FRONT, BACK]];
type Shape = Pick<State, 'name' | 'source' | 'whole' | 'inner'> & Partial<Pick<State, 'candidates' | 'badge'>>;
const statesOf = ({ name, candidates = [FRONT, BACK], badge = '×2', ...shape }: Shape, folds = ALL_FOLDS): State[] => folds.map((fold) => ({ ...shape, name: `${name} の${foldName(fold)}`, fold, candidates, badge }));

// t4-source-b の フロント だけ閉じた状態が、開いた直後 (組み合わせの表の 4-3)。t4-member-b は表の 4-1、t4-source-c の 2 つとも閉じた状態は N3
const FOLD_C_STATES = statesOf({ name: 'agg-fold-c', source: AGG_FOLD_C, whole: 'LR', inner: 'TB', badge: null });
const STATES: State[] = [
    ...statesOf({ name: 't4-source-b', source: T4_SOURCE_B, whole: 'TB', inner: 'LR' }),
    ...statesOf({ name: 't4-member-b (4-1)', source: T4_MEMBER_B, whole: 'TB', inner: 'LR' }, [[FRONT], [BACK]]),
    ...statesOf({ name: 'agg-fold-b', source: AGG_FOLD_B, whole: 'TB', inner: 'LR', badge: null }),
    ...statesOf({ name: 'C-7', source: C7, whole: 'TB', inner: 'LR', candidates: ['フロントエンド', 'バックエンド'], badge: '×3' }, [[], ['フロントエンド'], ['バックエンド']]),
    ...statesOf({ name: 't4-source-c', source: T4_SOURCE_C, whole: 'LR', inner: 'TB' }),
    ...FOLD_C_STATES,
    ...statesOf({ name: '全体も枠も TB の t4-source', source: T4_SOURCE_TB, whole: 'TB', inner: 'TB' }),
    ...statesOf({ name: '全体も枠も LR の図', source: T4_SOURCE_LR, whole: 'LR', inner: 'LR' }),
];

// 集約点を中に持つ枠
const frameAround = (drawing: Drawing, [x, y]: Point): Labeled => {
    const found = drawing.frames.filter(({ left, right, top, bottom }) => x > left && x < right && y > top && y < bottom);
    expect(found, `集約点 (${x}, ${y}) を囲む枠`).toHaveLength(1);
    return found[0]!;
};

const badgeOf = (drawing: Drawing, label: string): Badge => {
    const { id } = nodeOf(drawing, label);
    const found = drawing.badges.filter(({ key }) => drawing.lines.find((line) => line.key === key)?.sourceId === id);
    expect(found, `${label} の線の ×N`).toHaveLength(1);
    return found[0]!;
};

test.beforeEach(async ({ page }) => openDiagram(page));

test.describe('集約へ寄る線が、文字と枠の辺を避け、枠の中で 1 本に集まる @frames', () => {
    for (const state of STATES) {
        test(`@frames ${state.name}: 線の決まりを破る所がない`, async ({ page }) => {
            expect(brokenRules(await draw(page, state.source, state))).toEqual([]);
        });

        test(`@frames ${state.name}: 元の項目の線は決まった所から出て、集約の 1 本は枠の辺を 1 回だけ横切って行き先へまっすぐ入る`, async ({ page }) => {
            const drawing = await draw(page, state.source, state);
            const gathered = gatheredLines(drawing);
            expect(gathered.length).toBeGreaterThanOrEqual(2);
            for (const line of gathered) expect(exitOf(drawing, line), line.name).toBe(state.inner === 'LR' ? '右 下線' : '下 中央');
            const merged = drawing.lines.filter(({ kind }) => kind === 'aggregate');
            expect(merged.length).toBeGreaterThan(0);
            for (const line of merged) {
                const crossed = crossedSides(line, frameAround(drawing, line.points[0]!));
                expect(crossed.map(({ side }) => side), `${line.name} が元の枠の辺を横切る所`).toEqual([state.whole === 'LR' ? '右' : '下']);
                // 元の項目と行き先の中央の差が 6px 未満なら、段を作らず、元の項目の中央に合わせてまっすぐ入る
                expect(entryOf(drawing, line), line.name).toMatch(state.whole === 'LR' ? /^左 題$/ : /^上 中央([+-][1-5](\.\d+)?)?$/);
                const across = state.whole === 'LR' ? 1 : 0;
                expect(crossed[0]!.at[across], `${line.name} が枠の辺を横切る所と、行き先へ入る所`).toBeCloseTo(line.points.at(-1)![across], 1);
            }
        });
    }

    const titleOf = (state: State): string => `@frames ${state.name}: 集約点の丸は、全部の線が集まって初めて 1 本になる所にある`;
    const expectGathered = async (page: Page, state: State): Promise<void> => {
        const drawing = await draw(page, state.source, state);
        expect(drawing.joints.length).toBeGreaterThan(0);
        expect(gatheringFaults(drawing)).toEqual([]);
    };
    for (const state of STATES) test(titleOf(state), async ({ page }) => expectGathered(page, state));

    test('@frames t4-source-b の開いた直後 (4-3): フロント → 集約点 は、検索API の横の範囲の全部で、その文字より上、枠の上の辺より下を通る', async ({ page }) => {
        const drawing = await draw(page, T4_SOURCE_B);
        const [over, frame] = [nodeOf(drawing, '検索API'), frameOf(drawing, '開発チーム')];
        expect(over.left, '前提: 検索API は フロント より右にいる').toBeGreaterThan(nodeOf(drawing, FRONT).right);
        const passing = segmentsOf(lineOf(drawing, `${FRONT} → 集約点`).points).filter(({ axis, low, high }) => axis === '横' && low < over.right && high > over.left);
        expect(Math.min(...passing.map(({ low }) => low)), '検索API の左の端まで渡る').toBeLessThanOrEqual(over.left);
        expect(Math.max(...passing.map(({ high }) => high)), '検索API の右の端まで渡る').toBeGreaterThanOrEqual(over.right);
        for (const { at } of passing) {
            expect(at, '検索API の文字より上').toBeLessThan(over.top);
            expect(at, '枠の上の辺より下').toBeGreaterThan(frame.top);
        }
    });

    test('@frames direction を書かない large-project.md: 線の決まりを破る所がなく、集約に入る線に ×N が出る', async ({ page }) => {
        const drawing = await draw(page, LARGE_PROJECT);
        expect(brokenRules(drawing)).toEqual([]);
        const gathered = new Set(gatheredLines(drawing).map(({ key }) => key));
        expect(drawing.badges.filter(({ key }) => gathered.has(key)).length).toBeGreaterThan(0);
        for (const line of gatheredLines(drawing)) expect(exitOf(drawing, line), line.name).toBe('右 下線');
    });
});

test.describe('閉じた元の項目の ×N が、丸のすぐ横にある @frames', () => {
    for (const state of STATES) {
        const labels = state.badge === null ? [] : state.fold;
        test(`@frames ${state.name}: ×N が付くのは ${labels.join(' と ') || 'なし'}${labels.length > 0 ? `で、丸の縁から ${BADGE_NEAR_MAX}px までにある` : ''}`, async ({ page }) => {
            const drawing = await draw(page, state.source, state);
            const sourceOf = (key: string): string | undefined => drawing.lines.find((line) => line.key === key)?.source;
            expect(drawing.badges.map(({ key, text }) => `${sourceOf(key)} ${text}`).sort()).toEqual(labels.map((label) => `${label} ${state.badge}`).sort());
            for (const label of labels) {
                const { box } = badgeOf(drawing, label);
                const { x, y, reach } = foldOf(drawing, label);
                const gap = Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom)) - reach;
                expect(gap, `${label} の丸の縁から ×N まで`).toBeLessThanOrEqual(BADGE_NEAR_MAX);
            }
        });
    }

    for (const { name, fold } of [
        { name: 't4-source-b の開いた直後 (4-3)', fold: [FRONT] },
        { name: 't4-source-b の 2 つとも閉じた状態', fold: [FRONT, BACK] },
    ]) {
        test(`@frames ${name}: ${fold.join(' と ')} の ×2 は丸の右で、自分の線の上側にある`, async ({ page }) => {
            const drawing = await draw(page, T4_SOURCE_B, { fold, candidates: [FRONT, BACK] });
            for (const label of fold) {
                const [{ box }, { x }] = [badgeOf(drawing, label), foldOf(drawing, label)];
                const own = segmentsOf(lineOf(drawing, `${label} → 集約点`).points)[0]!;
                expect(box.left, `${label} の ×2 は丸の中心より右`).toBeGreaterThan(x);
                expect(own.low < box.right && own.high > box.left, `${label} の ×2 の横の範囲に、出てすぐの自分の線がある`).toBe(true);
                expect(box.bottom, `${label} の ×2 は自分の線より上`).toBeLessThan(own.at);
            }
        });
    }

    for (const [name, source] of [
        ['t4-source-c', T4_SOURCE_C],
        ['全体も枠も TB の t4-source', T4_SOURCE_TB],
    ] as const) {
        test(`@frames ${name} の 2 つとも閉じた状態: フロント の ×2 は丸の左、バック の ×2 は丸の右にある`, async ({ page }) => {
            const drawing = await draw(page, source, { fold: [FRONT, BACK], candidates: [FRONT, BACK] });
            const [front, back] = [foldOf(drawing, FRONT), foldOf(drawing, BACK)];
            expect(front.x, '前提: フロント は バック の左に並ぶ').toBeLessThan(back.x);
            expect(badgeOf(drawing, FRONT).box.right, 'フロント の ×2 の右の端').toBeLessThanOrEqual(front.x);
            expect(badgeOf(drawing, BACK).box.left, 'バック の ×2 の左の端').toBeGreaterThanOrEqual(back.x);
        });
    }
});

// 描いた線、枠、×N、集約点の座標 (比べるため)
async function shapeOf(page: Page): Promise<Record<string, number[]>> {
    const drawing = await readDrawing(page);
    return Object.fromEntries(
        [
            ...drawing.lines.map((line): [string, number[]] => [`線 ${line.kind} ${line.name}`, line.points.flat()]),
            ...drawing.frames.map((frame): [string, number[]] => [`枠 ${frame.label}`, [frame.left, frame.top, frame.right, frame.bottom]]),
            ...drawing.badges.map((badge): [string, number[]] => [`×N ${badge.key}`, badge.at]),
            ...drawing.joints.map((joint): [string, number[]] => ['集約点', joint]),
        ].map(([name, numbers]) => [name, numbers.map((value) => Math.round(value * 10) / 10)]),
    );
}

// 開閉の丸を押し、線と ×N の形が STILL_MS の間変わらなくなるまで待つ
async function pressFold(page: Page, label: string): Promise<void> {
    const center = await page.evaluate((label) => {
        const view = (window as any).__d.view;
        const { id } = view.nodes.find((node: any) => node.refText === label);
        const rect = document.querySelector(`#a circle.mdag-fold[data-id="${id}"]`)!.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }, label);
    const signature = () =>
        page.evaluate(() => [...document.querySelectorAll('#a path.mdag-edge, #a text.mdag-edge-badge')].map((item) => `${item.getAttribute('d')} ${item.getAttribute('x')} ${item.getAttribute('y')} ${item.textContent}`).join('\n'));
    const before = await signature();
    await page.mouse.click(center.x, center.y);
    await expect.poll(signature, { message: `${label} の丸を押すと図が変わる` }).not.toBe(before);
    await page.evaluate(
        (still) =>
            new Promise<void>((done) => {
                const now = () => [...document.querySelectorAll('#a path.mdag-edge, #a text.mdag-edge-badge')].map((item) => `${item.getAttribute('d')} ${item.getAttribute('x')} ${item.getAttribute('y')}`).join('\n');
                let last = now();
                let since = performance.now();
                const step = (time: number): void => {
                    const next = now();
                    if (next !== last) [last, since] = [next, time];
                    if (time - since >= still) done();
                    else requestAnimationFrame(step);
                };
                requestAnimationFrame(step);
            }),
        STILL_MS,
    );
}

test.describe('開いて閉じて戻したら元と同じ形になる @frames', () => {
    for (const [title, source] of [
        ['t4-source-b', T4_SOURCE_B],
        ['t4-source-c', T4_SOURCE_C],
        ['全体も枠も TB の t4-source', T4_SOURCE_TB],
    ] as const) {
        test(`@frames ${title}: 開閉の丸を押して動き終えた形は動きなしで描いた形と同じで、戻すと元と同じ形になる`, async ({ page }) => {
            const still = new Map<string, Record<string, number[]>>();
            for (const fold of ALL_FOLDS) {
                await drawDiagram(page, source, { fold, candidates: [FRONT, BACK] });
                still.set(fold.join(), await shapeOf(page));
            }
            expect(still.get(''), '前提: 開閉で形が変わる').not.toEqual(still.get(FRONT));
            await drawDiagram(page, source, { animate: true });
            expect(await shapeOf(page), '開いた直後 (フロント だけ閉じた状態)').toEqual(still.get(FRONT));
            await pressFold(page, FRONT);
            expect(await shapeOf(page), 'フロント を開いたあと').toEqual(still.get(''));
            await pressFold(page, FRONT);
            expect(await shapeOf(page), 'フロント を閉じて戻したあと').toEqual(still.get(FRONT));
            await pressFold(page, BACK);
            expect(await shapeOf(page), 'バック も閉じたあと').toEqual(still.get(`${FRONT},${BACK}`));
            await pressFold(page, BACK);
            expect(await shapeOf(page), 'バック を開いて戻したあと').toEqual(still.get(FRONT));
        });
    }
});

// 文字の大きさを、描いたときの図の倍率に合わせて丸めて答えるブラウザ (webkit) がある。×N の置き場は図の座標で決まり、倍率では変わらない
test.describe('×N の置き場は、描いたときの倍率で変わらない @frames', () => {
    for (const [title, source] of [
        ['t4-source-b', T4_SOURCE_B],
        ['t4-source-c', T4_SOURCE_C],
        ['全体も枠も TB の t4-source', T4_SOURCE_TB],
        ['全体も枠も LR の図', T4_SOURCE_LR],
    ] as const) {
        test(`@frames ${title}: 倍率を変えて描き直しても、元の項目を 2 つとも閉じた ×N の位置が同じ`, async ({ page }) => {
            await drawDiagram(page, source, { fold: [], candidates: [FRONT, BACK] });
            const shapes: Array<[number, Record<string, number[]>]> = [];
            for (const k of [1, 0.31, 0.47, 0.77, 1.23, 1.9]) {
                await page.evaluate(
                    async ({ k, labels }) => {
                        const settle = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
                        const { view } = (window as any).__d;
                        const ids = labels.map((label) => view.nodes.find((node: any) => node.refText === label).id);
                        view.setFolded([]);
                        view.setTransform({ x: 40, y: 40, k });
                        await settle();
                        view.setFolded(ids);
                        await settle();
                    },
                    { k, labels: [FRONT, BACK] },
                );
                shapes.push([k, await shapeOf(page)]);
            }
            const [[, first]] = shapes as [[number, Record<string, number[]>]];
            expect(Object.keys(first).filter((name) => name.startsWith('×N')), '×N が 2 つ出ている').toHaveLength(2);
            for (const [k, shape] of shapes) expect(shape, `倍率 ${k}`).toEqual(first);
        });
    }
});
