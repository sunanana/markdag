// 上から下の図で、左から右の枠の下の兄弟へ外から入る矢印が、行き先の右の端へ左向きに入る。
// ユーザーが選んだ形 (2026-12-23) の辺のまま、直角の線で描く。兄弟の右の外を下りて、題の 1 行目の真ん中の高さで右から入る。
// 見ること:
//   始点の下から出て (集約の 1 本は集約点から)、右の端へ題の高さで入る。三角の先とノードの間は 4px
//   行き先を含む図のどの線も、線の決まりを破らない (三角の手前がまっすぐ 13px 以上ある、文字の上を通らない、など)
// 通り道の座標は断定しない。先に npm run build
import { expect, test } from '@playwright/test';
import { brokenRules, crossedSides, draw, entryOf, exitOf, frameOf, lineOf, nodeOf, openDiagram } from './ortho-lines';

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

interface Shape {
    front?: string;
    back?: string;
    children?: string[];
    boundary?: boolean;
    relations?: string[];
}

// 計画の見本 t3-cross-b と同じ形。要件 → 行き先 (開発チームの 2 番目) が、1 番目の右の外を下りる
const crossing = ({ front = 'フロント', back = 'バック', children = [], boundary = true, relations }: Shape = {}): string =>
    md([
        '---',
        'markdag:',
        '    direction: TB',
        '    relations:',
        '        chain:',
        '            - 要件 --> 設計 --> 実装 --> 公開',
        ...(relations ?? ['        depends:', `            - 要件 --> 実装/${back}`]),
        '    groups:',
        `        design: { label: 設計チーム, boundary: ${boundary}, direction: LR }`,
        `        build: { label: 開発チーム, boundary: ${boundary}, direction: LR }`,
        '---',
        '# 新機能',
        '## 要件',
        '## 設計 %design',
        '### 画面',
        '### API',
        '## 実装 %build',
        `### ${front}`,
        ...children.map((label) => `#### ${label}`),
        `### ${back}`,
        '## 公開',
    ]);

// 枠の中の 2 つから、上に長い兄弟がいる見出しへの集約
const joined = (framed: boolean): string =>
    md([
        '---',
        'markdag:',
        '    direction: TB',
        '    groups:',
        ...(framed ? ['        design: { label: 設計チーム, boundary: true, direction: TB }'] : []),
        '        build: { label: 開発チーム, boundary: true, direction: LR }',
        '    relations:',
        '        join:',
        '            - 設計/* --> 実装/統合',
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

const CASES: Array<{ name: string; source: string; line: string }> = [
    { name: '枠の中の、短い見出し バック への線', source: crossing(), line: '要件 → バック' },
    { name: '上の見出しがもっと長い図の線', source: crossing({ front: 'フロントの画面' }), line: '要件 → バック' },
    { name: '上の見出しに子がいる図の線', source: crossing({ children: ['一覧', '詳細'] }), line: '要件 → バック' },
    { name: '枠を描かない図の線', source: crossing({ boundary: false }), line: '要件 → バック' },
    { name: '枠の外の通り道を渡ってくる集約の 1 本', source: joined(true), line: '集約点 → 統合' },
    { name: '枠のない集約の 1 本', source: joined(false), line: '集約点 → 統合' },
];

test.describe('横から入る矢印が、行き先の右の端へ題の高さで入る @frames @layout-direction', () => {
    test.beforeEach(async ({ page }) => openDiagram(page));

    for (const { name, source, line: lineName } of CASES) {
        test(`${name}は、兄弟の右の外を通り、右の端へ左向きに入る`, async ({ page }) => {
            const drawing = await draw(page, source);
            const line = lineOf(drawing, lineName);
            const target = nodeOf(drawing, line.target);
            if (line.source !== '集約点') expect(exitOf(drawing, line)).toBe('下 中央');
            expect(entryOf(drawing, line)).toBe('右 題');
            expect(line.hasArrow, '矢じりがある').toBe(true);
            expect(Math.max(...line.points.map(([x]) => x)), '行き先の右の外を通る').toBeGreaterThan(target.right);
        });

        test(`${name}がある図で、線の決まりを破る所がない`, async ({ page }) => {
            expect(brokenRules(await draw(page, source))).toEqual([]);
        });
    }

    test('枠の中の行き先へは、枠の右の辺を 1 回だけ横切って入る', async ({ page }) => {
        for (const [source, lineName] of [
            [crossing(), '要件 → バック'],
            [joined(true), '集約点 → 統合'],
        ] as const) {
            const drawing = await draw(page, source);
            expect(crossedSides(lineOf(drawing, lineName), frameOf(drawing, '開発チーム')).map(({ side }) => side), lineName).toEqual(['右']);
        }
    });
});
