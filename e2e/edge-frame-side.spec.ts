// 文字を避けて下りる線が、枠の辺に重ならない。
// 集約点への線は、枠の端にいる項目の横を下りる。前は、枠の余白と同じ所を通って枠の辺に重なった。決まり:
//   枠の辺と並んで走る所は、辺から 14px 以上離れる (12px より長く並ぶ所が、13.5px より近くない)。場所がなければ、間の真ん中を通る
//   直角に横切るのはよい
// 枠の辺の内側と外側のどちらを通るか、項目のどちら側を通るかは決めない。
// 入れ子の枠の図の、通る側は e2e/edge-opposite-side.spec.ts、
// 矢印が 2 つの枠の間や項目の間を通る図は e2e/edge-text-avoid.spec.ts が、同じ決まりで見る。先に npm run build
import { expect, test } from '@playwright/test';
import { brokenRules, crossedSides, draw, entryOf, exitOf, frameOf, gatheredLines, gatheringFaults, lineOf, openDiagram } from './ortho-lines';

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 上から下の枠の中に、左から右の枠を入れた図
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

// 元の項目の線が出る所は、どの図も下の中央 (上から下の範囲)。集約の 1 本の入る所は、図全体の向きで決まる
const CASES: Array<{ name: string; source: string; entry: string }> = [
    { name: 'TB の図の子が 1 つの枠', source: TB_FRAME_RIGHT, entry: '上 中央' },
    { name: 'LR の図の子が 1 つの TB の枠', source: TB_FRAME_RIGHT_IN_LR, entry: '左 題' },
    { name: '右の子だけを囲む枠の左を下りる線', source: TB_FRAME_LEFT, entry: '上 中央' },
    { name: 'LR の図の TB の枠で、子の横を下りる線', source: KEEP_BETWEEN_NODES, entry: '左 題' },
    { name: '親を含まない枠の横を下りる線', source: KEEP_PARENTLESS_FRAME, entry: '上 中央' },
];

test.describe('文字を避ける線が枠の辺に重ならない @frames', () => {
    test.beforeEach(async ({ page }) => openDiagram(page));

    for (const { name, source, entry } of CASES) {
        test(`@frames ${name}: 線の決まりを破る所がない`, async ({ page }) => {
            expect(brokenRules(await draw(page, source))).toEqual([]);
        });

        test(`@frames ${name}: 元の項目の線は下から出て集約点で初めて 1 本になり、集約の 1 本が 実装 へ入る`, async ({ page }) => {
            const drawing = await draw(page, source);
            for (const line of gatheredLines(drawing)) expect(exitOf(drawing, line), line.name).toBe('下 中央');
            expect(gatheringFaults(drawing)).toEqual([]);
            expect(entryOf(drawing, lineOf(drawing, '集約点 → 実装'))).toBe(entry);
        });
    }

    for (const [name, source] of [
        ['TB の図の子が 1 つの枠', TB_FRAME_RIGHT],
        ['LR の図の子が 1 つの TB の枠', TB_FRAME_RIGHT_IN_LR],
        ['LR の図の TB の枠で、子の横を下りる線', KEEP_BETWEEN_NODES],
    ] as const) {
        test(`@frames ${name}: 集約の 1 本は、枠の辺を 1 回だけ横切る`, async ({ page }) => {
            const drawing = await draw(page, source);
            expect(crossedSides(lineOf(drawing, '集約点 → 実装'), frameOf(drawing, '設計チーム'))).toHaveLength(1);
        });
    }

    // 画面設計 → 集約点 は、画面チームの枠の右の辺から離れて下りる。隣の枠との間が狭ければ、2 つの枠の真ん中を下りる
    for (const [name, source] of [
        ['q/u7-nested-frame (画面チームの枠が左)', U7_NESTED_FRAME],
        ['u7 の左右を入れ替えた図 (画面チームの枠が右)', LR_FRAME_LEFT],
    ] as const) {
        test(`@frames ${name}: 線の決まりを破る所がない`, async ({ page }) => {
            expect(brokenRules(await draw(page, source))).toEqual([]);
        });
    }
});
