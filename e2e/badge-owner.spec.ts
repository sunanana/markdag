// 線をまとめた数 (×N) が、どの線の数か分かる: 文字の真ん中にいちばん近い線が、自分の線である (2026-12-24、最後の関門 5/9 の答え b)。
// 前は、左から右の図で並んだ見出しを 2 つとも閉じると、×2 が両方とも下の線のそばに来て、どちらの数か分からなかった
// (文字の幅の違いで、ブラウザごとに読み方も変わった)。3 ブラウザで見る。
// 期待は関係で書き、座標は断定しない。重ならないこと (線、文字、丸) は badge-avoid と aggregate-source-avoid が見る。先に npm run build
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { installInkBounds, type InkWindow } from './ink-bounds';

const IIFE = resolve('dist/markdag.iife.js');
// 近さの差の誤差
const TOL = 0.5;

interface Badge {
    source: string;
    text: string;
    // 自分の線までと、ほかの線のうちいちばん近いものまでの距離
    own: number;
    other: number;
    nearest: string;
}

// 並んだ見出しの枝が、枠の中から 1 つの行き先へ集まる図。branches の見出しはどれも子を 2 つ持つ
const gathered = (branches: string[], { boundary = true }: { boundary?: boolean } = {}): string =>
    `${[
        '---',
        'markdag:',
        '    direction: LR',
        '    relations:',
        '        chain:',
        '            - 要件 --> 設計 --> 実装',
        '        join:',
        '            - 実装/* --> 検証',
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
        ...branches.flatMap((label) => [`### ${label} <!-- markdag: fold -->`, `- ${label}の1`, `- ${label}の2`]),
        '## 検証',
    ].join('\n')}\n`;

async function open(page: Page): Promise<void> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない。先に npm run build を実行する');
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.setContent('<!doctype html><meta charset="utf-8"><style>body{margin:0}#host{width:1400px;height:900px}</style><div id="host"></div>');
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(() => (globalThis as any).markdag.init());
    await page.evaluate(installInkBounds);
}

async function badgesOf(page: Page, source: string, font: string | null): Promise<Badge[]> {
    await page.evaluate(
        async ({ source, font }) => {
            document.body.style.fontFamily = font ?? '';
            const host = document.querySelector('#host') as HTMLElement & { drawn?: { destroy: () => void } };
            host.style.fontFamily = font ?? '';
            host.drawn?.destroy();
            host.drawn = (globalThis as any).markdag.render(host, source, { animate: false });
            await document.fonts.ready;
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        },
        { source, font },
    );
    return page.evaluate(() => {
        const { inkBounds } = window as unknown as InkWindow;
        const host = document.querySelector('#host') as HTMLElement & { drawn?: { view: any } };
        const { view } = host.drawn!;
        const lines = [...host.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')].map((path) => {
            const total = path.getTotalLength();
            const points: Array<[number, number]> = [];
            for (let at = 0; at <= total; at += 0.5) {
                const { x, y } = path.getPointAtLength(at);
                points.push([x, y]);
            }
            return { key: path.dataset.key!, points };
        });
        return [...host.querySelectorAll<SVGTextElement>('text.mdag-edge-badge')]
            .filter((text) => text.textContent)
            .map((text) => {
                const { left, right, top, bottom } = inkBounds.textInDiagram(text);
                const [x, y] = [(left + right) / 2, (top + bottom) / 2];
                const near = lines.map(({ key, points }) => ({ key, distance: Math.min(...points.map(([px, py]) => Math.hypot(px - x, py - y))) })).sort((a, b) => a.distance - b.distance);
                const id = Number(/:(\d+)>/.exec(text.dataset.key!)![1]);
                return {
                    source: view.nodes.find((node: { id: number }) => node.id === id).refText as string,
                    text: text.textContent!,
                    own: near.find(({ key }) => key === text.dataset.key)!.distance,
                    other: near.find(({ key }) => key !== text.dataset.key)!.distance,
                    nearest: near[0]!.key,
                };
            });
    });
}

const CASES: Array<{ name: string; branches: string[]; boundary?: boolean; font?: string }> = [
    { name: 'フロント と バック を閉じた図', branches: ['フロント', 'バック'] },
    { name: '上の見出しの方が短い図', branches: ['バック', 'フロント'] },
    { name: '同じ長さの見出しの図', branches: ['画面側', '裏側だ'] },
    { name: '3 つを閉じた図', branches: ['フロント', 'バック', '基盤'] },
    { name: '枠を描かない図', branches: ['フロント', 'バック'], boundary: false },
    { name: 'フォントが serif の図', branches: ['フロント', 'バック'], font: 'serif' },
    { name: 'フォントが monospace の図', branches: ['フロント', 'バック'], font: 'monospace' },
];

test.describe('×N にいちばん近い線は、自分の線 @frames @layout-direction', () => {
    test.beforeEach(async ({ page }) => open(page));

    for (const { name, branches, boundary, font } of CASES) {
        test(`${name}で、どの ×2 も自分の見出しから出る線にいちばん近い`, async ({ page }) => {
            const badges = await badgesOf(page, gathered(branches, { boundary }), font ?? null);
            expect(badges.map(({ source }) => source).sort(), '×2 の出る見出し').toEqual([...branches].sort());
            for (const { source, text, own, other, nearest } of badges) {
                expect(text).toBe('×2');
                expect(own, `${source} の ×2 から、自分の線まで (いちばん近い線は ${nearest})`).toBeLessThanOrEqual(other + TOL);
            }
        });
    }
});
