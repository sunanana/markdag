// 線の層の要素 (線、縁取り、押す帯、束ねた数の ×N) のそろい方。
// 前の半分は、描き直し・ホバー・選択・開閉のどれでも、線の数だけ線の層を探し直さないこと (線が多い図で遅くなるため)。
// 後ろの半分は、配置の結果の線と層の要素がいつも 1 対 1 でそろうこと。要素の足し忘れ、外し忘れ、作り直しすぎを見る。
// ビルドした配布物で確かめる (先に npm run build)
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { EditorHarness } from './editor-harness';

interface EdgeWindow extends Window {
    editorHarness: EditorHarness;
    diagram: MarkdagDiagram;
    // 最後の配置の、集約の 1 本を除く線のキー
    placed: string[];
    // 線のキーを指定して要素を探した回数。countKeyLookups が置く
    keyLookups: number;
    kept: Element | null;
}

// 1 本の線の、層にある要素
interface EdgeParts {
    lines: number;
    casings: number;
    hits: number;
    badges: number;
    // 縁取り → 線 → 押す帯の順に隣り合い、同じ形をしているか
    aligned: boolean;
    arrow: boolean;
    count: string | null;
}

const HOST = '#a';
const DIRECTIONS = ['LR', 'TB'] as const;

const md = (relations: string[], body: string[], extra: string[] = []): string =>
    ['---', 'markdag:', ...extra.map((line) => `    ${line}`), '    relations:', ...relations.map((line) => `        ${line}`), '---', '', '# 計画', '', ...body, ''].join('\n');

const BODY = ['## 調べる', '- 聞き取り', '    - 質問', '    - 記録', '- 比較', '', '## 作る', '- 画面', '- 保存', '', '## 出す', '- 告知'];
const RELATIONS = [
    'depends:',
    '    - 調べる/聞き取り/質問 --> 作る/画面',
    '    - 調べる/聞き取り/記録 --> 作る/画面',
    '    - 調べる/比較 --> 作る/保存',
    'join:',
    '    - 作る/画面 & 作る/保存 --> 出す/告知',
];
const PLAN = md(RELATIONS, BODY);
const directed = (direction: 'LR' | 'TB'): string => md(RELATIONS, BODY, [`direction: ${direction}`]);

test.beforeAll(() => {
    for (const file of ['core.js', 'editor.js', 'markdag.wasm']) {
        if (!existsSync(join(resolve('dist'), file))) throw new Error(`dist/${file} がない (npm run build を先に実行する)`);
    }
});

// 線の層から、線のキーの値まで指定して探した呼び出しだけを数える。下線などをまとめて取る呼び出しは描画のコマの数で変わるので数えない
function countKeyLookups(): void {
    const target = window as unknown as EdgeWindow;
    target.keyLookups = 0;
    const { querySelector, querySelectorAll } = Element.prototype;
    const note = (from: Element, selector: string): void => {
        if (from.classList.contains('mdag-edges') && /\[\s*data-key\s*=/.test(selector)) target.keyLookups++;
    };
    Element.prototype.querySelector = function (this: Element, selector: string) {
        note(this, selector);
        return querySelector.call(this, selector);
    } as typeof querySelector;
    Element.prototype.querySelectorAll = function (this: Element, selector: string) {
        note(this, selector);
        return querySelectorAll.call(this, selector);
    } as typeof querySelectorAll;
}

async function open(page: Page, source: string, options: Pick<RenderOptions, 'animate' | 'interaction'> = {}): Promise<void> {
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ host, source, options }) => {
            const target = window as unknown as EdgeWindow;
            target.diagram = target.editorHarness.core.render(document.querySelector<HTMLElement>(host)!, source, {
                animate: false,
                ...options,
                onLayout: ({ edges }) => (target.placed = edges.map(({ edge }) => `${edge.kind}:${edge.source}>${edge.target}`)),
            });
        },
        { host: HOST, source, options },
    );
    await still(page);
}

// 線の形が 3 コマ続けて同じになるまで待つ (開閉の動きが終わるまで)
const still = (page: Page): Promise<void> =>
    page.evaluate(async (host) => {
        const shape = (): string => [...document.querySelectorAll(`${host} .mdag-edges path`)].map((path) => path.getAttribute('d')).join();
        for (let last = shape(), same = 0; same < 3; ) {
            await new Promise((done) => requestAnimationFrame(done));
            const now = shape();
            same = now === last ? same + 1 : 0;
            last = now;
        }
    }, HOST);

const update = async (page: Page, source: string): Promise<void> => {
    await page.evaluate((source) => void (window as unknown as EdgeWindow).diagram.update(source), source);
    await still(page);
};

const setInteraction = async (page: Page, interaction: 'view' | 'edit'): Promise<void> => {
    await page.evaluate((interaction) => (window as unknown as EdgeWindow).diagram.view.setOptions({ interaction }), interaction);
    await still(page);
};

const visibleNodes = (page: Page): Promise<number> => page.locator(`${HOST} .mdag-node`).filter({ visible: true }).count();

// 名前のノードの丸を押して、枝を閉じるか開く
async function toggle(page: Page, name: string): Promise<void> {
    const before = await visibleNodes(page);
    await page.evaluate(
        ({ host, name }) => {
            const node = [...document.querySelectorAll<HTMLElement>(`${host} .mdag-node`)].find((element) => element.querySelector('.mdag-content')?.textContent?.trim() === name);
            document.querySelector(`${host} .mdag-fold[data-id="${node?.dataset.id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        },
        { host: HOST, name },
    );
    await still(page);
    expect(await visibleNodes(page), `${name} の開閉`).not.toBe(before);
}

// 線の層にある要素を、集約の 1 本を除く線のキーごとに読む
const readEdges = (page: Page): Promise<{ placed: string[]; edges: Record<string, EdgeParts> }> =>
    page.evaluate((host) => {
        const groups = new Map<string, Element[]>();
        for (const element of document.querySelectorAll<SVGElement>(`${host} .mdag-edges [data-key]`)) {
            const key = element.dataset.key ?? '';
            if (!key.startsWith('aggregate:')) groups.set(key, [...(groups.get(key) ?? []), element]);
        }
        const edges: Record<string, EdgeParts> = {};
        for (const [key, elements] of groups) {
            const of = (selector: string): Element[] => elements.filter((element) => element.matches(selector));
            const [lines, casings, hits, badges] = [of('path.mdag-edge'), of('path.mdag-edge-casing'), of('path.mdag-edge-hit'), of('text.mdag-edge-badge')];
            const row = [...casings, ...lines, ...hits];
            const shape = lines[0]?.getAttribute('d');
            edges[key] = {
                lines: lines.length,
                casings: casings.length,
                hits: hits.length,
                badges: badges.length,
                aligned: Boolean(shape) && row.every((element, index) => element.getAttribute('d') === shape && (index === 0 || row[index - 1]!.nextElementSibling === element)),
                arrow: lines[0]?.hasAttribute('marker-end') ?? false,
                count: badges[0]?.textContent ?? null,
            };
        }
        return { placed: [...new Set((window as unknown as EdgeWindow).placed)].sort(), edges };
    }, HOST);

// 配置の結果の線と、層の要素が 1 対 1 でそろっていること
async function expectPaired(page: Page, label: string, pressable = true): Promise<Record<string, EdgeParts>> {
    const { placed, edges } = await readEdges(page);
    expect(placed.length, label).toBeGreaterThan(0);
    expect(Object.keys(edges).sort(), label).toEqual(placed);
    for (const [key, { lines, casings, hits, badges, aligned }] of Object.entries(edges)) {
        expect({ lines, casings, hits, aligned }, `${label}: ${key}`).toEqual({ lines: 1, casings: key.startsWith('tree:') ? 0 : 1, hits: pressable ? 1 : 0, aligned: true });
        expect(badges, `${label}: ${key} の ×N`).toBeLessThanOrEqual(1);
    }
    return edges;
}

// キーの付いた、線の層の要素の数 (集約の 1 本と丸も数える)
const countKeyed = (page: Page, key: string): Promise<number> =>
    page.evaluate(({ host, key }) => [...document.querySelectorAll<SVGElement>(`${host} .mdag-edges [data-key]`)].filter((element) => element.dataset.key === key).length, { host: HOST, key });

// kind の線がちょうど 1 本の図から、その 1 本を取る
const only = (edges: Record<string, EdgeParts>, kind: string): [string, EdgeParts] => {
    const found = Object.entries(edges).filter(([key]) => key.startsWith(`${kind}:`));
    expect(found.length, `${kind} の線`).toBe(1);
    return found[0]!;
};

test.describe('線の数だけ線の層を探し直さない', () => {
    for (const direction of DIRECTIONS) {
        test(`${direction} の図の描き直し、線のホバー、線の選択、開閉で、線のキーを指定して要素を探さない`, async ({ page }) => {
            await page.addInitScript(countKeyLookups);
            const lookups = (): Promise<number> =>
                page.evaluate(() => {
                    const target = window as unknown as EdgeWindow;
                    const { keyLookups } = target;
                    target.keyLookups = 0;
                    return keyLookups;
                });
            const found: Record<string, number> = {};
            await open(page, directed(direction), { animate: true });
            found['最初の描画'] = await lookups();

            await update(page, directed(direction).replace('- 告知', '- 告知文'));
            found['描き直し'] = await lookups();

            const hovered = await page.evaluate((host) => {
                const hit = document.querySelector<SVGPathElement>(`${host} .mdag-edge-casing + .mdag-edge + .mdag-edge-hit`)!;
                const line = hit.previousElementSibling as SVGPathElement;
                const before = line.style.strokeWidth;
                hit.dispatchEvent(new PointerEvent('pointerenter'));
                const during = line.style.strokeWidth;
                hit.dispatchEvent(new PointerEvent('pointerleave'));
                return { before, during };
            }, HOST);
            expect(hovered.during).not.toBe(hovered.before);
            found['線のホバー'] = await lookups();

            await page.evaluate((host) => document.querySelector(`${host} .mdag-edge-hit`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })), HOST);
            await expect(page.locator(HOST)).toHaveAttribute('data-edge-selected');
            found['線の選択'] = await lookups();

            await toggle(page, '聞き取り');
            await expect(page.locator(`${HOST} .mdag-edge-badge`).filter({ hasText: '×2' })).toHaveCount(1);
            found['閉じる'] = await lookups();
            await toggle(page, '聞き取り');
            found['開く'] = await lookups();

            expect(found).toEqual({ 最初の描画: 0, 描き直し: 0, 線のホバー: 0, 線の選択: 0, 閉じる: 0, 開く: 0 });

            // 数え方が働いていることの確かめ。探し方は、線の層で数えるもの、線の層で数えないもの、線の層の外の 3 つに分ける
            const counted = await page.evaluate((host) => {
                const target = window as unknown as EdgeWindow;
                const root = document.querySelector(host)!;
                const layer = root.querySelector('.mdag-edges')!;
                const countOf = (search: () => unknown): number => {
                    target.keyLookups = 0;
                    search();
                    return target.keyLookups;
                };
                const both = (from: Element, selector: string): number[] => [countOf(() => from.querySelector(selector)), countOf(() => from.querySelectorAll(selector))];
                return {
                    空白なし: both(layer, 'path[data-key="なし"]'),
                    空白あり: both(layer, 'path[data-key = "なし"]'),
                    値の指定なし: both(layer, '[data-key]'),
                    図を置いた要素から: both(root, '.mdag-edges path[data-key="なし"]'),
                    ノードの層から: both(root.querySelector('.mdag-nodes')!, '[data-key="なし"]'),
                };
            }, HOST);
            expect(counted).toEqual({ 空白なし: [1, 1], 空白あり: [1, 1], 値の指定なし: [0, 0], 図を置いた要素から: [0, 0], ノードの層から: [0, 0] });
        });
    }
});

test.describe('配置の結果の線と、線の層の要素がそろう', () => {
    for (const direction of DIRECTIONS) {
        test(`${direction} の図の開閉、線の増減、文書の差し替えのあと`, async ({ page }) => {
            await open(page, directed(direction));
            const first = await expectPaired(page, '最初');

            await toggle(page, '聞き取り');
            const folded = await expectPaired(page, '枝を閉じた');
            expect(Object.keys(folded).length).toBeLessThan(Object.keys(first).length);
            await toggle(page, '聞き取り');
            expect(await expectPaired(page, '枝を開いた')).toEqual(first);

            const fewer = directed(direction).replace('            - 調べる/比較 --> 作る/保存\n', '');
            await update(page, fewer);
            expect(Object.keys(await expectPaired(page, '線を減らした')).length).toBe(Object.keys(first).length - 1);
            await update(page, directed(direction));
            expect(await expectPaired(page, '線を戻した')).toEqual(first);
            await update(page, directed(direction).replace('- 告知', '- 告知\n- 配布'));
            expect(Object.keys(await expectPaired(page, 'ノードを足した')).length).toBe(Object.keys(first).length + 1);

            await update(page, md(['depends:', '    - 朝 --> 夜'], ['## 朝', '## 昼', '## 夜'], [`direction: ${direction}`]));
            // 関係の線が入る 夜 には、親からの線を描かない
            expect(Object.keys(await expectPaired(page, '別の文書に差し替えた')).sort()).toEqual(['depends:2>4', 'tree:1>2', 'tree:1>3']);
        });
    }

    test('押す帯は、edgeHighlight: false の文書を編集にしている間だけ付く', async ({ page }) => {
        await open(page, md(RELATIONS, BODY, ['edgeHighlight: false']));
        const before = await expectPaired(page, '閲覧', false);
        await setInteraction(page, 'edit');
        expect(Object.keys(await expectPaired(page, '編集', true))).toEqual(Object.keys(before));
        await setInteraction(page, 'view');
        expect(await expectPaired(page, '閲覧に戻した', false)).toEqual(before);
        await setInteraction(page, 'edit');
        await expectPaired(page, 'もう一度編集', true);
    });

    test('edgeHighlight の指定のない文書では、閲覧でも編集でも押す帯が付く', async ({ page }) => {
        await open(page, PLAN);
        const before = await expectPaired(page, '閲覧');
        await setInteraction(page, 'edit');
        expect(await expectPaired(page, '編集')).toEqual(before);
        await setInteraction(page, 'view');
        expect(await expectPaired(page, '閲覧に戻した')).toEqual(before);
    });

    test('同じ線の束ねた数が開閉で変わると、×N の同じ要素が、表示 → 空の文字 → 再表示になる', async ({ page }) => {
        await open(page, md(['depends:', '    - 調べる --> 作る', '    - 調べる/比較 --> 作る'], ['## 調べる <!-- markdag: fold -->', '- 比較', '', '## 作る']));
        const [key, folded] = only(await expectPaired(page, '閉じている'), 'depends');
        expect(folded).toMatchObject({ badges: 1, count: '×2' });
        await page.evaluate((host) => ((window as unknown as EdgeWindow).kept = document.querySelector(`${host} .mdag-edge-badge`)), HOST);

        await toggle(page, '調べる');
        expect((await expectPaired(page, '開いた'))[key]).toMatchObject({ badges: 1, count: '' });

        await toggle(page, '調べる');
        expect((await expectPaired(page, 'また閉じた'))[key]).toMatchObject({ badges: 1, count: '×2' });
        expect(await page.evaluate((host) => (window as unknown as EdgeWindow).kept === document.querySelector(`${host} .mdag-edge-badge`), HOST)).toBe(true);
    });

    test('同じ線が開閉で集約に入ると矢じりが外れ、出ると付く。消えた集約の要素は残らない', async ({ page }) => {
        await open(page, md(['join:', '    - 調べる & 調べる/比較 --> 作る'], ['## 調べる <!-- markdag: fold -->', '- 比較', '', '## 作る']));
        const aggregates = page.locator(`${HOST} .mdag-aggregate-point`);
        const [key, alone] = only(await expectPaired(page, '閉じている'), 'join');
        expect(alone.arrow).toBe(true);
        await expect(aggregates).toHaveCount(0);

        await toggle(page, '調べる');
        const opened = await expectPaired(page, '開いた');
        await expect(aggregates).toHaveCount(1);
        expect(opened[key]?.arrow).toBe(false);
        const aggregate = (await aggregates.getAttribute('data-key')) ?? '';
        expect(await countKeyed(page, aggregate), '集約の縁取り、線、押す帯、丸').toBe(4);

        await toggle(page, '調べる');
        expect((await expectPaired(page, 'また閉じた'))[key]?.arrow).toBe(true);
        expect(await countKeyed(page, aggregate), '消えた集約の要素').toBe(0);
    });
});
