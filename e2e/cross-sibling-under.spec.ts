// 全体が左から右、枠が上から下の図で、枠をまたぐ線と後ろへ戻る線が、間の兄弟を越える。
// 上から下の枠の中では兄弟が横に並ぶので、奥の兄弟へは、手前の兄弟を越えないと横から入れない。決まり:
//   外から入る線 (要件 → バック) は、間の兄弟 フロント の題の上、分かれ目の横の線の下を渡り、フロント と バック の間へ下りて、
//   バック の左から題の高さで入る。下りるすき間だけを 19px に広げる (2026-12-29 にユーザーが絵で決定)
//   兄弟のすき間から外へ出る線 (画面 → フロント、バック → API) は、下線の高さで出て、5px のすき間の真ん中を下り、隣の兄弟の下を通る
//   後ろへ戻る線 (バック → API、フロント → API) は、0.16.0 でユーザーが選んだ辺のまま、始点の下線の左の端から出て、行き先の右の端へ入る。
//   どちらかの端が上から下の枠にいれば同じ。両端とも左から右の範囲なら、右から出て枠の外を回り、左から入る
// 間に兄弟がいない線は、ふつうの端 (下線の右の端から出て、題の高さで左から入る)。
// 兄弟の下を渡って入る形 (0.16.0) は、上の決定で、上を渡る形に変わった。通り道の座標は断定しない。先に npm run build
import { expect, test } from '@playwright/test';
import { brokenRules, crossingsOf, draw, entryOf, exitOf, extraCrossings, frameOf, LINE_RULES, lineOf, nodeOf, openDiagram, segmentsOf, type Drawing, type Line, type Segment } from './ortho-lines';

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

const CASES: Array<{ name: string; source: string }> = [
    { name: 't3-cross-c (3-19)', source: T3_CROSS_C },
    { name: 't3-cycle-c (3-23)', source: T3_CYCLE_C },
    { name: 't3-cycle-near-c', source: T3_CYCLE_NEAR_C },
    { name: 't3-cycle-near-exit-c (出る側だけ上から下)', source: T3_CYCLE_NEAR_EXIT_C },
    { name: 't3-cycle-near-enter-c (入る側だけ上から下)', source: T3_CYCLE_NEAR_ENTER_C },
    { name: 't3-join-single-c', source: T3_JOIN_SINGLE_C },
    { name: '上から下の枠を飛ばす線', source: LR_RANGE_SKIP },
    { name: '左から右の枠を飛ばす線', source: LR_FRAMES_SKIP },
    { name: '左から右の範囲の中の後ろへ戻る線', source: LR_RANGE_BACK },
    { name: '上から下の範囲がない図の後ろへ戻る線', source: NO_TB_BACK },
];

const CHAIN_LINES = ['要件 → 設計', '設計 → 実装', '実装 → 公開'];

// 間に兄弟がいない線。戻る線も、両端が左から右の範囲にいれば同じ端
const PLAIN_CASES: Array<{ name: string; source: string; lines: string[] }> = [
    { name: 't3-join-single-c の、いちばん右の兄弟 API から 実装 への線', source: T3_JOIN_SINGLE_C, lines: ['API → 実装'] },
    { name: 't3-cross-c の chain の線', source: T3_CROSS_C, lines: CHAIN_LINES },
    { name: 't3-cycle-c の chain の線', source: T3_CYCLE_C, lines: CHAIN_LINES },
    { name: '左から右の枠を飛ばす 要件 → 公開 の線', source: LR_FRAMES_SKIP, lines: ['要件 → 公開'] },
    { name: '上から下の枠を飛ばす 要件 → 公開 と chain の線', source: LR_RANGE_SKIP, lines: ['要件 → 公開', ...CHAIN_LINES] },
    { name: '閉じた枝へ戻る 公開 → 要件 の線', source: LR_RANGE_BACK, lines: ['公開 → 要件'] },
    { name: '上から下の範囲がない図の、後ろへ戻る バック → 設計 の線', source: NO_TB_BACK, lines: ['バック → 設計'] },
];

// 後ろへ戻る線で、間に兄弟がいない図と、交わってよい線。片方の枠が左から右だと、chain の 設計 → 実装 が API と フロント の間を横切るので、
// 2 つを結ぶ線はどう引いても 1 回は交わる
const NEAR_CASES: Array<{ name: string; source: string; crossed: Record<string, number> }> = [
    { name: 't3-cycle-near-c', source: T3_CYCLE_NEAR_C, crossed: {} },
    { name: 't3-cycle-near-exit-c (出る側だけ上から下)', source: T3_CYCLE_NEAR_EXIT_C, crossed: { 'chain 設計 → 実装': 1 } },
    { name: 't3-cycle-near-enter-c (入る側だけ上から下)', source: T3_CYCLE_NEAR_ENTER_C, crossed: { 'chain 設計 → 実装': 1 } },
];

// 線分のうち、ノードの横の範囲を横に渡るもの
const passing = (line: Line, { left, right }: { left: number; right: number }): Segment[] => segmentsOf(line.points).filter(({ axis, low, high }) => axis === '横' && low < right && high > left);

const uprights = (line: Line): Segment[] => segmentsOf(line.points).filter(({ axis }) => axis === '縦');

// 兄弟のすき間から外へ出る線が、すき間の真ん中を下りて、隣の兄弟の下を通る
function expectOutThroughGap(drawing: Drawing, line: Line, next: string): void {
    const [own, beside] = [nodeOf(drawing, line.source), nodeOf(drawing, next)];
    const [low, high] = own.left < beside.left ? [own.right, beside.left] : [beside.right, own.left];
    const first = uprights(line)[0]!;
    expect(Math.abs(first.at - (low + high) / 2), `${line.source} と ${next} のすき間 (${low}〜${high}) の真ん中を下りる (${first.at})`).toBeLessThanOrEqual(1);
    const under = passing(line, beside);
    expect(under.length, `${next} の下を通る`).toBeGreaterThan(0);
    for (const { at } of under) expect(at, `${next} の下線より下`).toBeGreaterThan(beside.bottom);
}

test.describe('全体 LR・枠 TB で、枠をまたぐ線と後ろへ戻る線が兄弟を越える @frames', () => {
    test.beforeEach(async ({ page }) => openDiagram(page));

    for (const { name, source } of CASES) {
        test(`@frames ${name}: 線の決まりを破る所がない`, async ({ page }) => {
            expect(brokenRules(await draw(page, source))).toEqual([]);
        });
    }

    // ---- 3-19: 枠をまたぐ線 ----

    test('@frames t3-cross-c (3-19): 要件 → バック は フロント の題の上、分かれ目の線の下を渡り、広げたすき間へ下りて バック の左から入る', async ({ page }) => {
        const drawing = await draw(page, T3_CROSS_C);
        const line = lineOf(drawing, '要件 → バック');
        const [front, back] = [nodeOf(drawing, 'フロント'), nodeOf(drawing, 'バック')];
        expect(front.right, '前提: フロント は バック の左に並ぶ').toBeLessThan(back.left);
        expect([exitOf(drawing, line), entryOf(drawing, line)]).toEqual(['右 下線', '左 題']);
        const over = passing(line, front);
        const split = segmentsOf(lineOf(drawing, '実装 → フロント').points).find(({ axis }) => axis === '横')!;
        expect(over.length, 'フロント の横の範囲を渡る').toBeGreaterThan(0);
        for (const { at } of over) {
            expect(at, 'フロント の題の上').toBeLessThan(front.top);
            expect(at, '分かれ目の横の線の下').toBeGreaterThan(split.at);
        }
        const down = uprights(line).at(-1)!;
        expect(down.at, 'フロント と バック の間へ下りる').toBeGreaterThan(front.right);
        expect(down.at, 'フロント と バック の間へ下りる').toBeLessThan(back.left);
        const { nodeRoom, arrowRun } = LINE_RULES;
        expect(back.left - front.right, '三角の手前と、兄弟からの空きが入る').toBeGreaterThanOrEqual(arrowRun + nodeRoom.side);
    });

    test('@frames t3-cross-c (3-19): 広げるのは、線が下りるすき間だけ', async ({ page }) => {
        const gapOf = (drawing: Drawing, left: string, right: string): number => nodeOf(drawing, right).left - nodeOf(drawing, left).right;
        const plain = await draw(page, LR_RANGE_SKIP);
        const crossed = await draw(page, T3_CROSS_C);
        expect(gapOf(crossed, '画面', 'API'), '出る線しか通らない 画面 と API の間').toBeCloseTo(gapOf(plain, '画面', 'API'), 1);
        expect(gapOf(crossed, 'フロント', 'バック'), '線が下りる フロント と バック の間').toBeGreaterThan(gapOf(plain, 'フロント', 'バック') + 1);
    });

    test('@frames t3-cross-c (3-19): 画面 → フロント は API とのすき間の真ん中を下り、API の下を通って フロント の左から入る', async ({ page }) => {
        const drawing = await draw(page, T3_CROSS_C);
        const line = lineOf(drawing, '画面 → フロント');
        expect(nodeOf(drawing, '画面').right, '前提: API は 画面 の右に並ぶ').toBeLessThan(nodeOf(drawing, 'API').left);
        expect([exitOf(drawing, line), entryOf(drawing, line)]).toEqual(['右 下線', '左 題']);
        expectOutThroughGap(drawing, line, 'API');
    });

    test('@frames t3-cross-c (3-19): 2 本の交わりは、枠と枠の間で 1 回まで。ほかに交わるのは、越える枠の中のツリーの線だけ (1 回ずつまで)', async ({ page }) => {
        const drawing = await draw(page, T3_CROSS_C);
        const [long, short] = [lineOf(drawing, '要件 → バック'), lineOf(drawing, '画面 → フロント')];
        const hits = crossingsOf(long, short);
        expect(hits.length, '2 本の交わり').toBeLessThanOrEqual(1);
        for (const [x] of hits) {
            expect(x, '枠と枠の間').toBeGreaterThan(frameOf(drawing, '設計チーム').right);
            expect(x, '枠と枠の間').toBeLessThan(frameOf(drawing, '開発チーム').left);
        }
        const crossed = { 'depends 画面 → フロント': 1, 'tree 設計 → 画面': 1, 'tree 設計 → API': 1, 'tree 実装 → フロント': 1 };
        expect(extraCrossings(drawing, long, crossed), '要件 → バック').toEqual([]);
        expect(extraCrossings(drawing, short, { 'depends 要件 → バック': 1 }), '画面 → フロント').toEqual([]);
    });

    // ---- 3-23: 後ろへ戻る線 ----

    test('@frames t3-cycle-c (3-23): バック → API は フロント とのすき間の真ん中を下り、フロント の下を通り、枠と枠の間を上って API の右から入る', async ({ page }) => {
        const drawing = await draw(page, T3_CYCLE_C);
        const line = lineOf(drawing, 'バック → API');
        expect(nodeOf(drawing, 'API').right, '前提: API は フロント より左').toBeLessThan(nodeOf(drawing, 'フロント').left);
        expect([exitOf(drawing, line), entryOf(drawing, line)]).toEqual(['左 下線', '右 題']);
        expectOutThroughGap(drawing, line, 'フロント');
        const up = uprights(line).at(-1)!;
        expect(up.at, '枠と枠の間を上る').toBeGreaterThan(frameOf(drawing, '設計チーム').right);
        expect(up.at, '枠と枠の間を上る').toBeLessThan(frameOf(drawing, '開発チーム').left);
    });

    test('@frames t3-cycle-c (3-23): バック → API はどの線とも交わらない', async ({ page }) => {
        const drawing = await draw(page, T3_CYCLE_C);
        expect(extraCrossings(drawing, lineOf(drawing, 'バック → API'))).toEqual([]);
    });

    // ---- 後ろへ戻る線で、間に兄弟がいない ----

    for (const { name, source, crossed } of NEAR_CASES) {
        test(`@frames ${name}: フロント → API は API の右の端へ題の高さで入り、${Object.keys(crossed).map((other) => `交わるのは ${other} と 1 回まで`)[0] ?? 'どの線とも交わらない'}`, async ({ page }) => {
            const drawing = await draw(page, source);
            const line = lineOf(drawing, 'フロント → API');
            expect(nodeOf(drawing, 'API').right, '前提: API は フロント より左').toBeLessThan(nodeOf(drawing, 'フロント').left);
            expect(entryOf(drawing, line)).toBe('右 題');
            expect(line.hasArrow, '矢じりがある').toBe(true);
            expect(extraCrossings(drawing, line, crossed)).toEqual([]);
        });
    }

    for (const { name, source } of NEAR_CASES.filter((item) => item.source !== T3_CYCLE_NEAR_ENTER_C)) {
        test(`@frames ${name}: フロント → API は フロント の下線の左の端から左へ出る`, async ({ page }) => {
            const drawing = await draw(page, source);
            expect(exitOf(drawing, lineOf(drawing, 'フロント → API'))).toBe('左 下線');
        });
    }

    // 左から右の範囲にいるノードには、下線の左の端へツリーの線が入るので、そこからは出ない
    test('@frames t3-cycle-near-enter-c (入る側だけ上から下): フロント → API は フロント の下線の右の端から出る', async ({ page }) => {
        const drawing = await draw(page, T3_CYCLE_NEAR_ENTER_C);
        expect(entryOf(drawing, lineOf(drawing, '実装 → フロント')), '前提: ツリーの線の入る所').toBe('左 下線');
        expect(exitOf(drawing, lineOf(drawing, 'フロント → API'))).toBe('右 下線');
    });

    // ---- 守り: ふつうの端の線 ----

    for (const { name, source, lines } of PLAIN_CASES) {
        test(`@frames 守り ${name} は、下線の右の端から出て、左の端へ題の高さで入る`, async ({ page }) => {
            const drawing = await draw(page, source);
            for (const line of lines.map((label) => lineOf(drawing, label))) expect([exitOf(drawing, line), entryOf(drawing, line)], line.name).toEqual(['右 下線', '左 題']);
        });
    }
});
