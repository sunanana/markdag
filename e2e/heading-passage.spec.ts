// 線が、間の見出しと内側の枠を通り過ぎる形 (2026-12-24、最後の関門のあとの直しのレビューで見つかった形)。決まり:
//   枠の外の通り道を通る集約の 1 本は、通り道を出てから後ろへ戻らない (前は、枠の中の見出しの左まで戻ってから行き先へ向かった)
//   行き先の真上に行き先の見出しがいる上から下の 1 本は、見出しの横を回る。見出しへ入る線の矢じりにも重ならない
//   別の枠の見出しの下を回ったあとの 1 本も、行き先の上の見出しの文字と下線を通らない
//   枠のない集約の、元の項目から集約点への線は、行き先の上の見出しを通らない
//   下を通る列に内側の枠の見出しがいるとき、線は列のどの下線にも、内側の枠の見出しの文字にもかからない
// 期待は関係で書き、座標は断定しない。何を選ぶかは crates/markdag-core/tests の aggregate_nested_target.rs と other_frame_heading.rs。先に npm run build
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const STEP = 0.5;
const INSET = 1;
// 下線にかかるとみる、文字の下の辺からの深さと、開閉の丸の内側とみる半径
const UNDERLINE_DEPTH = 3;
const FOLD_INSIDE = 5;

type Point = [number, number];
interface Node {
    left: number;
    right: number;
    top: number;
    bottom: number;
    fold: Point | null;
}
interface Line {
    // join は集約点まで、trunk は集約点から
    kind: string;
    source: string;
    target: string;
    points: Point[];
}
interface Drawn {
    nodes: Record<string, Node>;
    lines: Line[];
}

interface Shape {
    direction: 'LR' | 'TB';
    relations: Record<string, string[]>;
    // 枠と、中の向き
    groups?: Record<string, 'LR' | 'TB' | null>;
    body: string[];
}

const source = ({ direction, relations, groups = {}, body }: Shape): string =>
    `${[
        '---',
        'markdag:',
        `    direction: ${direction}`,
        '    relations:',
        ...Object.entries(relations).flatMap(([kind, lines]) => [`        ${kind}:`, ...lines.map((line) => `            - ${line}`)]),
        ...(Object.keys(groups).length > 0 ? ['    groups:'] : []),
        ...Object.entries(groups).map(([name, inner]) => `        ${name}: { label: ${name}, boundary: true${inner ? `, direction: ${inner}` : ''} }`),
        '---',
        '# 新機能',
        ...body,
    ].join('\n')}\n`;

const DESIGN = ['## 設計 %design', '### 画面設計', '### API設計'];
const BOTH = ['設計/* --> 実装', '設計/* --> 実装/統合'];

async function open(page: Page): Promise<void> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない。先に npm run build を実行する');
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.setContent('<!doctype html><meta charset="utf-8"><style>body{margin:0}#host{width:1400px;height:1000px}</style><div id="host"></div>');
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(() => (globalThis as any).markdag.init());
}

async function draw(page: Page, text: string): Promise<Drawn> {
    return page.evaluate(
        async ({ text, step }) => {
            const host = document.querySelector('#host') as HTMLElement & { drawn?: { destroy: () => void } };
            host.drawn?.destroy();
            const drawn = (globalThis as any).markdag.render(host, text, { animate: false });
            host.drawn = drawn;
            await document.fonts.ready;
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            const { view } = drawn;
            const labelOf = (id: string): string => view.nodes.find((node: { id: number }) => node.id === Number(id)).refText;
            const { k } = view.getTransform();
            const out: Drawn = { nodes: {}, lines: [] };
            for (const [id, rect] of view.targets as Map<number, { x: number; y: number; width: number; height: number }>) {
                const fold = view.foldOffset(id);
                out.nodes[labelOf(String(id))] = {
                    left: rect.x,
                    right: rect.x + rect.width,
                    top: rect.y,
                    bottom: rect.y + rect.height,
                    fold: fold ? [rect.x + fold.x / k, rect.y + fold.y / k] : null,
                };
            }
            for (const path of host.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')) {
                const key = /^([a-z]+):(\d+)>(\d+)$/.exec(path.dataset.key!);
                if (!key || !path.getAttribute('d')) continue;
                const length = path.getTotalLength();
                const points = Array.from({ length: Math.ceil(length / step) + 1 }, (_, index): [number, number] => {
                    const { x, y } = path.getPointAtLength(Math.min(length, index * step));
                    return [x, y];
                });
                const trunk = key[1] === 'aggregate';
                out.lines.push({ kind: trunk ? 'trunk' : key[1]!, source: trunk ? '集約点' : labelOf(key[2]!), target: labelOf(key[3]!), points });
            }
            return out;
        },
        { text, step: STEP },
    );
}

// 線が見出しの文字、下線、開閉の丸に入る長さ
function touches({ points }: Line, { left, right, top, bottom, fold }: Node): number {
    const hit = ([x, y]: Point): boolean => (x > left + INSET && x < right - INSET && y > top + INSET && y < bottom + UNDERLINE_DEPTH) || (fold !== null && Math.hypot(x - fold[0], y - fold[1]) < FOLD_INSIDE);
    return points.filter(hit).length * STEP;
}

const linesOf = (drawn: Drawn, kind: string, target: string): Line[] => {
    const found = drawn.lines.filter((line) => line.kind === kind && line.target === target);
    expect(found.length, `${target} へ入る ${kind} の線`).toBeGreaterThan(0);
    return found;
};

function expectMissed(drawn: Drawn, lines: Line[], headings: string[]): void {
    const touched = lines.flatMap((line) => headings.map((heading) => [`${line.source} → ${line.target} が ${heading} に`, touches(line, drawn.nodes[heading]!)] as const)).filter(([, length]) => length > 0);
    expect(touched, '見出しの文字、下線、開閉の丸にかかる線').toEqual([]);
}

test.describe('線が、間の見出しと内側の枠を通り過ぎる形 @frames @layout-direction', () => {
    test.beforeEach(async ({ page }) => open(page));

    const BACKWARD: Array<[string, string[], string[]]> = [
        ['子の一部だけの join', ['設計/画面 & 設計/API --> 実装'], ['### 画面', '### API', '### データベース', '### 運用']],
        ['子の文字の幅が不ぞろいの join', ['設計/* --> 実装'], ['### 画面', '### API', '### データベースの設計書']],
    ];
    for (const [name, join, children] of BACKWARD) {
        test(`左から右の図の、上から下の枠から外への 1 本 (${name}) は、後ろへ戻らない`, async ({ page }) => {
            const drawn = await draw(page, source({ direction: 'LR', relations: { join }, groups: { design: 'TB' }, body: ['## 設計 %design', ...children, '## 実装'] }));
            const [trunk] = linesOf(drawn, 'trunk', '実装');
            const back = trunk!.points.slice(1).reduce((sum, [x], index) => sum + Math.max(0, trunk!.points[index]![0] - x), 0);
            expect(back, '左へ戻る長さ').toBeLessThan(STEP);
        });
    }

    for (const [name, joins, passed] of [
        ['子', BOTH, { 統合: ['実装'] }],
        ['孫まで', [...BOTH, '設計/* --> 実装/統合/確認'], { 統合: ['実装'], 確認: ['実装', '統合'] }],
    ] as Array<[string, string[], Record<string, string[]>]>) {
        test(`上から下の図で、行き先が見出しの真下の${name}のとき、1 本は見出しの横を回り、見出しへの矢じりにも重ならない`, async ({ page }) => {
            const drawn = await draw(page, source({ direction: 'TB', relations: { join: joins }, groups: { design: 'LR' }, body: [...DESIGN, '## 実装', '### 統合', '#### 確認'] }));
            for (const [target, headings] of Object.entries(passed)) {
                const [trunk] = linesOf(drawn, 'trunk', target);
                expectMissed(drawn, [trunk!], headings);
                const [x, y] = linesOf(drawn, 'trunk', '実装')[0]!.points.at(-1)!;
                const near = trunk!.points.filter((point) => Math.abs(point[0] - x) < 5 && point[1] > y - 9 && point[1] < drawn.nodes['実装']!.top);
                expect(near.length * STEP, `${target} への 1 本が、実装 へ入る矢じりにかかる長さ`).toBe(0);
                expect(trunk!.points.at(-1)![1], `${target} の上の辺から入る`).toBeLessThan(drawn.nodes[target]!.top);
            }
        });
    }

    for (const siblings of [2, 3]) {
        test(`別の枠の見出しの下を回ったあとの 1 本は、行き先の上の見出しを通らない (子が ${siblings + 1} つ)`, async ({ page }) => {
            const drawn = await draw(
                page,
                source({
                    direction: 'LR',
                    relations: { chain: ['準備 --> 設計 --> 実装'], join: ['準備/* --> 実装', '準備/* --> 実装/統合'] },
                    groups: { prep: null, design: 'TB' },
                    body: ['## 準備 %prep', '### 調査', '### 予算', '## 設計 %design', '### 画面', '### API', '## 実装', '### 統合', ...Array.from({ length: siblings }, (_, index) => `### 下${index}`)],
                }),
            );
            expectMissed(drawn, linesOf(drawn, 'trunk', '統合'), ['実装', '設計', '画面', 'API']);
        });
    }

    for (const [name, children] of [
        ['1 つ', ['### 統合']],
        ['3 つで先頭が行き先', ['### 統合', '### 一覧', '### 登録']],
        ['3 つで最後が行き先', ['### 一覧', '### 登録', '### 統合']],
    ] as Array<[string, string[]]>) {
        test(`枠のない join の線は、集約点の前も後ろも、行き先の上の見出しを通らない (子が${name})`, async ({ page }) => {
            const drawn = await draw(page, source({ direction: 'LR', relations: { join: BOTH }, body: ['## 設計', '### 画面設計', '### API設計', '## 実装', ...children] }));
            expectMissed(drawn, [...linesOf(drawn, 'join', '統合'), ...linesOf(drawn, 'trunk', '統合')], ['実装']);
        });
    }

    const INNER: Array<{ name: string; from: string; depends: string; body: string[]; row: string[]; inner: 'LR' | 'TB' }> = [
        { name: '別の枠の下を回る線', from: '手順1', depends: '運用/手順1 --> 公開', body: ['### 画面と帳票の設計書', '### API %inner'], row: ['画面と帳票の設計書', 'API'], inner: 'TB' },
        { name: '同じ枠の兄弟の下を回る線 (内側の枠が間)', from: '画面', depends: '設計/画面 --> 公開', body: ['### 画面', '### 一覧', '### 帳票 %inner', '#### 月次', '### API'], row: ['一覧', '帳票', '月次', 'API'], inner: 'TB' },
        { name: '同じ枠の兄弟の下を回る線 (内側の枠が端)', from: '画面', depends: '設計/画面 --> 公開', body: ['### 画面', '### 一覧', '### 帳票 %inner', '#### 月次'], row: ['一覧', '帳票', '月次'], inner: 'TB' },
        { name: '内側の枠の中が左から右', from: '画面', depends: '設計/画面 --> 公開', body: ['### 画面', '### 帳票 %inner', '#### 月次', '### API'], row: ['月次', 'API'], inner: 'LR' },
    ];
    for (const { name, from, depends, body, row, inner } of INNER) {
        test(`${name}は、列のどの下線にも、内側の枠の文字にもかからない`, async ({ page }) => {
            const drawn = await draw(
                page,
                source({
                    direction: 'LR',
                    relations: { chain: ['要件 --> 調査 --> 設計 --> 公開'], depends: [depends] },
                    groups: { design: 'TB', inner },
                    body: ['## 要件', '## 調査', '## 設計 %design', ...body, '## 公開', '## 運用', '### 手順1'],
                }),
            );
            const line = linesOf(drawn, 'depends', '公開').filter((item) => item.source === from);
            expect(line).toHaveLength(1);
            expectMissed(drawn, line, row);
        });
    }
});
