// 全体が上から下、枠が左から右の図で、枠をまたぐ線と上へ戻る線が、兄弟の右の外を通る。
// 左から右の枠の中では兄弟が縦に並ぶので、下の兄弟へは上から入れない。0.16.0 でユーザーが絵で選んだ辺 (2026-12-23) のまま、直角の線で描く:
//   枠をまたぐ線 要件 → バック は、上の兄弟 フロント の右の外を下りて、バック の右の端へ、題の高さで左向きに入る
//   上へ戻る線 バック → API は、バック の下線の右の端から出て、フロント の右の外を上り、API の下の辺へ下から入る
//   (下の辺の中央から右へ 12px。中央からは API 自身の線が出るため)
// 枠の辺の内側と外側のどちらを通るかは決めない (0.16.0 の曲線は内側、直角の線は枠の余白が足りないので外側)。
// 守り: 枠も上から下の図 (兄弟が横に並ぶ) は、ふつうの端のまま。
// direction を書かない図は、ほかの例が見る。先に npm run build
import { expect, test } from '@playwright/test';
import { brokenRules, draw, entryOf, exitOf, extraCrossings, lineOf, nodeOf, openDiagram, segmentsOf, type Drawing, type Line } from './ortho-lines';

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

const CASES: Array<{ name: string; source: string }> = [
    { name: 't3-cross-a (3-17)', source: T3_CROSS_A },
    { name: 't3-cross-b (3-18)', source: T3_CROSS_B },
    { name: 't3-cycle-a (3-21)', source: T3_CYCLE_A },
    { name: 't3-cycle-b (3-22)', source: T3_CYCLE_B },
];

// フロント の横を通る所が、どれも フロント の右の外にある
function expectRightOfFront(drawing: Drawing, line: Line): void {
    const [front, back] = [nodeOf(drawing, 'フロント'), nodeOf(drawing, 'バック')];
    expect(front.bottom, '前提: フロント は バック の真上にいる').toBeLessThan(back.top);
    expect(front.left, '前提: フロント は バック の真上にいる').toBeLessThan(back.right);
    const beside = segmentsOf(line.points).filter(({ axis, low, high }) => axis === '縦' && low < front.bottom && high > front.top);
    expect(beside.length, `${line.name} が フロント の横を通る`).toBeGreaterThan(0);
    for (const { at } of beside) expect(at, `${line.name} は フロント の右の外を通る`).toBeGreaterThan(front.right);
}

test.describe('全体 TB・枠 LR で、枠をまたぐ線と上へ戻る線が兄弟の右の外を通る @frames', () => {
    test.beforeEach(async ({ page }) => openDiagram(page));

    for (const { name, source } of CASES) {
        test(`@frames ${name}: 線の決まりを破る所がない`, async ({ page }) => {
            expect(brokenRules(await draw(page, source))).toEqual([]);
        });
    }

    test('@frames t3-cross-b (3-18): 要件 → バック は フロント の右の外を下りて、バック の右の端へ題の高さで入る', async ({ page }) => {
        const drawing = await draw(page, T3_CROSS_B);
        const line = lineOf(drawing, '要件 → バック');
        expectRightOfFront(drawing, line);
        expect(exitOf(drawing, line)).toBe('下 中央');
        expect(entryOf(drawing, line)).toBe('右 題');
        expect(line.hasArrow, '矢じりがある').toBe(true);
    });

    test('@frames t3-cross-b (3-18): 要件 → バック が交わるのは 画面 → フロント と、設計チームの枠の中のツリーの線だけ (1 回ずつまで)', async ({ page }) => {
        const drawing = await draw(page, T3_CROSS_B);
        const allowed = { 'depends 画面 → フロント': 1, 'tree 設計 → 画面': 1, 'tree 設計 → API': 1 };
        expect(extraCrossings(drawing, lineOf(drawing, '要件 → バック'), allowed)).toEqual([]);
    });

    test('@frames t3-cycle-b (3-22): バック → API は バック の下線の右の端から出て、フロント の右の外を上り、API の下から入る', async ({ page }) => {
        const drawing = await draw(page, T3_CYCLE_B);
        const line = lineOf(drawing, 'バック → API');
        expectRightOfFront(drawing, line);
        expect(exitOf(drawing, line)).toBe('右 下線');
        expect(entryOf(drawing, line)).toBe('下 中央+12');
        expect(line.hasArrow, '矢じりがある').toBe(true);
    });

    test('@frames t3-cycle-b (3-22): バック → API はどの線とも交わらない', async ({ page }) => {
        const drawing = await draw(page, T3_CYCLE_B);
        expect(extraCrossings(drawing, lineOf(drawing, 'バック → API'))).toEqual([]);
    });

    test('@frames 守り t3-cross-a (3-17): 兄弟が横に並ぶ 要件 → バック は、下から出て バック の上の辺の中央へ入る', async ({ page }) => {
        const drawing = await draw(page, T3_CROSS_A);
        const line = lineOf(drawing, '要件 → バック');
        expect([exitOf(drawing, line), entryOf(drawing, line)]).toEqual(['下 中央', '上 中央']);
    });

    test('@frames 守り t3-cycle-a (3-21): 兄弟が横に並ぶ バック → API は、下から出て API の下の辺へ入る', async ({ page }) => {
        const drawing = await draw(page, T3_CYCLE_A);
        const line = lineOf(drawing, 'バック → API');
        expect([exitOf(drawing, line), entryOf(drawing, line)]).toEqual(['下 中央', '下 中央+12']);
    });
});
