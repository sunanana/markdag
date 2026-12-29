// 枠の中で文字を避ける線は、枠へ並んで入ってくる線の反対側を通る (2026-12-23 にユーザーが決めた
// 「枠の中では、入ってくる線の反対側を通す」)。左から右の枠へは左の端から線が入ってくるので、上の項目から出る線は、下の項目の右を下りる。
// 見ること:
//   文字、下線、枠のラベル、開閉の丸の上を通らない
//   下線の右の端から出て、下の項目の右を下り、入ってくる線と交わらない
//   集約点の丸は、元の項目の線が全部集まって 1 本になる所にある
// 直角の線では、線は枠の右の辺を横切って外を下りる。枠の辺との間は e2e/edge-frame-side.spec.ts が見る。先に npm run build
import { expect, test } from '@playwright/test';
import { coveredPlaces, crossingsOf, draw, exitOf, frameOf, gatheringFaults, lineOf, nodeOf, openDiagram, segmentsOf, type Labeled, type Line } from './ortho-lines';

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 上から下の枠の中に、左から右の枠を入れた図 (画面チームの枠が左)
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

const CASES: Array<{ name: string; source: string }> = [
    { name: 'lr-frame-left (画面チームの枠が右)', source: LR_FRAME_LEFT },
    { name: 'q/u7-nested-frame (画面チームの枠が左)', source: U7_NESTED_FRAME },
];

// ノードの横を縦に通る所の x
const beside = (line: Line, { top, bottom }: Labeled): number[] =>
    segmentsOf(line.points)
        .filter(({ axis, low, high }) => axis === '縦' && low < bottom && high > top)
        .map(({ at }) => at);

test.describe('枠の中で、入ってくる線の反対側を通す @frames', () => {
    test.beforeEach(async ({ page }) => openDiagram(page));

    for (const { name, source } of CASES) {
        test(`@frames ${name}: 線が文字、下線、枠のラベル、開閉の丸にかからない`, async ({ page }) => {
            expect(coveredPlaces(await draw(page, source))).toEqual([]);
        });

        test(`@frames ${name}: 画面設計 → 集約点 は下線の右の端から出て、画面遷移 の右 (入ってくる線の反対側) を下り、入ってくる線と交わらない`, async ({ page }) => {
            const drawing = await draw(page, source);
            const line = lineOf(drawing, '画面設計 → 集約点');
            const around = nodeOf(drawing, '画面遷移');
            const frame = frameOf(drawing, '画面チーム');
            expect(exitOf(drawing, line)).toBe('右 下線');
            expect(beside(line, around).length, '画面遷移 の横を通る').toBeGreaterThan(0);
            for (const x of beside(line, around)) expect(x, '画面遷移 の右').toBeGreaterThan(around.right);
            for (const entry of ['設計 → 画面設計', '設計 → 画面遷移'].map((label) => lineOf(drawing, label))) {
                const inside = beside(entry, frame).filter((x) => x > frame.left);
                expect(inside.length, `前提: ${entry.name} は枠の中を下りる`).toBeGreaterThan(0);
                for (const x of inside) expect(x, `前提: ${entry.name} は 画面遷移 の左を下りる`).toBeLessThan(around.left);
                expect(crossingsOf(line, entry), `${entry.name} との交わり`).toEqual([]);
            }
        });

        test(`@frames ${name}: 元の項目の線は、集約点で初めて 1 本になる`, async ({ page }) => {
            const drawing = await draw(page, source);
            expect(drawing.joints).toHaveLength(1);
            expect(gatheringFaults(drawing)).toEqual([]);
        });
    }
});
