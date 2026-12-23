// 集約の線の色と、押したとき・乗せたときの強調 (縦積みと枠ごとの向きの計画)。
//   色 (design.md 8.5、spec.md 集約 5): 元の項目から集約点への線、集約点の丸、集約点から行き先への 1 本は、どれも共通の親の枝の色
//   押す・乗せる (design.md 8.5、scope.md の U10 と「作った図を見る 16/18」の a): 集約の 1 本 (か丸) を押すと、まとめた線の全部と 1 本を選ぶ。
//     元の項目からの線を押すとその線を選ぶ。元の項目からの線に乗せると、その線と 1 本を強調する
//   受け口 (design.md 8.5、15.6 の B-11): 1 本を押すと onSelectEdge にまとめた線の最初の線が届き、押した相手 (onCanvasPointerDown) に集約のキーが付く。
//     元の項目からの線では付かない
//   GUI 編集の選択 (design.md 8.5、15.7 の B-11): 同じ 1 本をもう 1 度押すと解け、1 本を選んだあとに元の項目からの線を押すとその線だけに替わる
// 強調は、線の太さと濃さで見る: 残した線は太く、濃さ 1。残さない線は薄い。選んだ線の前後の線 (前の枝、次の線) も同じ見た目で残るので、
// 残らない線の代表には、選んだ線とつながらない線 (ルート → 要件) を使う。
// 閲覧は公開の入口 (dist/markdag.iife.js) を setContent で、GUI 編集は e2e/editor-harness.html で開く。先に npm run build
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

const IIFE = resolve('dist/markdag.iife.js');
const VIEWPORT = { width: 1400, height: 1000 };
// 承認した例の入力。要件 → 設計 (画面、API) → 集約点 → 実装 (フロント、バック) → 公開。図全体が上から下で、設計チームと開発チームの枠がある
const SOURCE = readFileSync(resolve('testdata/acceptance/layout-direction/library/aggregate-tb/input.md'), 'utf8');

// 線の名前。集約の 1 本と丸は「集約点 → 行き先」と「集約点」
const FIRST = 'join: 画面 → 実装';
const SECOND = 'join: API → 実装';
const TRUNK = '集約点 → 実装';
const POINT = '集約点';
const UNRELATED = 'tree: 新機能 → 要件';

interface Look {
    width: number;
    opacity: number;
}

type Pressed = { hook: 'select'; edge: string | null; byUser: boolean } | { hook: 'down'; edge: string | null; aggregate: string | null };

type DiagramWindow = Window & { __view: { nodes: Array<{ id: number; refText: string }> }; __pressed: Pressed[] };
type EditorWindow = Window & { editorHarness: EditorHarness; editor?: MarkdagEditor; __view: unknown };

const settle = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function openDiagram(page: Page): Promise<void> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    await page.setViewportSize(VIEWPORT);
    await page.setContent(
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`,
    );
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(async (source) => {
        const w = window as any;
        await w.markdag.init();
        const { view } = w.markdag.render(document.getElementById('a'), source, { animate: false, theme: 'dark' });
        w.__view = view;
        w.__pressed = [];
        const name = (id: number): string => view.nodes.find((node: any) => node.id === id).refText;
        const edgeName = (placed: any): string | null => (placed ? `${placed.edge.kind}: ${name(placed.edge.source)} → ${name(placed.edge.target)}` : null);
        view.addHooks({
            onSelectEdge: (edge: any, byUser: boolean) => w.__pressed.push({ hook: 'select', edge: edgeName(edge), byUser }),
            onCanvasPointerDown: (_event: PointerEvent, target: any) => w.__pressed.push({ hook: 'down', edge: edgeName(target.edge), aggregate: target.aggregate ?? null }),
        });
        await document.fonts.ready;
    }, SOURCE);
    await settle(page);
}

async function openEditor(page: Page): Promise<void> {
    await page.setViewportSize(VIEWPORT);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, viewport }) => {
            const w = window as unknown as EditorWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            container.style.width = `${viewport.width}px`;
            container.style.height = `${viewport.height}px`;
            w.editor = w.editorHarness.editor.mountEditor(container, source, { mode: 'edit', animate: false });
            w.__view = w.editor.view;
        },
        { source: SOURCE, viewport: VIEWPORT },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await settle(page);
}

// 描いた線と丸の、名前ごとの見た目 (太さは図の px。丸は半径)
async function looks(page: Page): Promise<Record<string, Look & { color: string }>> {
    return page.evaluate(() => {
        const { nodes } = (window as unknown as DiagramWindow).__view;
        const name = (id: string): string => nodes.find((node) => node.id === Number(id))?.refText ?? '?';
        const found: Record<string, Look & { color: string }> = {};
        for (const path of document.querySelectorAll<SVGPathElement>('#a path.mdag-edge[data-key]')) {
            const [, kind, source, target] = /^([a-z]+):([0-9]+)>([0-9]+)$/.exec(path.dataset.key ?? '') ?? [];
            const style = getComputedStyle(path);
            const key = kind === 'aggregate' ? `集約点 → ${name(target!)}` : `${kind}: ${name(source!)} → ${name(target!)}`;
            found[key] = { width: Number.parseFloat(style.strokeWidth), opacity: Number(style.opacity), color: style.stroke };
        }
        for (const circle of document.querySelectorAll<SVGCircleElement>('#a circle.mdag-aggregate-point')) {
            const style = getComputedStyle(circle);
            found['集約点'] = { width: Number(circle.getAttribute('r')), opacity: Number(style.opacity), color: style.fill };
        }
        return found;
    });
}

// 名前の線 (か集約点の丸) の、押せる所の画面の座標。線は帯がいちばん上に出ている点のうち、線の中ほどに近いもの
async function spotOf(page: Page, name: string): Promise<{ x: number; y: number }> {
    const spot = await page.evaluate((name) => {
        const { nodes } = (window as unknown as DiagramWindow).__view;
        const idOf = (text: string): number => nodes.find((node) => node.refText === text)!.id;
        if (name === '集約点') {
            const rect = document.querySelector('#a circle.mdag-aggregate-point')!.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
        const [, kind, source, target] = /^(?:([a-z]+): )?(.+) → (.+)$/.exec(name)!;
        const hits = [...document.querySelectorAll<SVGPathElement>('#a path.mdag-edge-hit')];
        const hit = hits.find(({ dataset: { key = '' } }) => (kind ? key === `${kind}:${idOf(source!)}>${idOf(target!)}` : key.startsWith('aggregate:') && key.endsWith(`>${idOf(target!)}`)));
        if (!hit) return null;
        const matrix = hit.getScreenCTM()!;
        const spots = Array.from({ length: 49 }, (_, index) => {
            const at = hit.getPointAtLength((hit.getTotalLength() * (index + 1)) / 50);
            const { x, y } = new DOMPoint(at.x, at.y).matrixTransform(matrix);
            return { x, y, off: Math.abs(index - 24) };
        }).filter(({ x, y }) => document.elementFromPoint(x, y) === hit);
        return spots.sort((a, b) => a.off - b.off)[0] ?? null;
    }, name);
    if (!spot) throw new Error(`「${name}」に押せる所がない`);
    return { x: spot.x, y: spot.y };
}

async function press(page: Page, name: string): Promise<void> {
    const { x, y } = await spotOf(page, name);
    await page.mouse.click(x, y);
    // 乗せたままの強調を混ぜないよう、線のない左上の隅へ離れる
    await page.mouse.move(2, 2);
    await settle(page);
}

const pressed = (page: Page): Promise<Pressed[]> => page.evaluate(() => (window as unknown as DiagramWindow).__pressed.splice(0));

const selection = (page: Page) => page.evaluate(() => (window as unknown as EditorWindow).editor!.getSelection());

// strong の線は太く濃さ 1、faded の線は太らず薄い。集約点の丸は 1 本と同じ
async function expectSelected(page: Page, plain: Record<string, Look>, strong: string[], faded: string[]): Promise<void> {
    const now = await looks(page);
    for (const name of strong) {
        expect(now[name]!.opacity, `${name} の濃さ`).toBe(1);
        expect(now[name]!.width, `${name} は太い`).toBeGreaterThan(plain[name]!.width);
    }
    for (const name of faded) {
        expect(now[name]!.opacity, `${name} は薄い`).toBeLessThan(0.5);
        expect(now[name]!.width, `${name} の太さは変わらない`).toBeCloseTo(plain[name]!.width, 5);
    }
}

async function expectPlain(page: Page, plain: Record<string, Look>): Promise<void> {
    expect(await looks(page), '選ぶ前の見た目').toEqual(plain);
}

test.describe('集約の線の色 @frames', () => {
    test('@frames library/aggregate-tb: 元の項目からの線、集約点の丸、集約点から行き先への 1 本が、共通の親「設計」の枝の色', async ({ page }) => {
        await openDiagram(page);
        // ノードの下線の色 (= 枝の色) を持つノードの名前。どのノードも色が違うわけではないので、設計 の色を持つのが 設計 の枝だけであることも見る
        const owners = await page.evaluate(() => {
            const { nodes } = (window as unknown as DiagramWindow).__view;
            const found: Record<string, string[]> = {};
            for (const line of document.querySelectorAll<SVGLineElement>('#a line.mdag-underline')) (found[getComputedStyle(line).stroke] ??= []).push(nodes.find((node) => node.id === Number(line.dataset.id))!.refText);
            return found;
        });
        const drawn = await looks(page);
        const ownersOf = (name: string): string[] => owners[drawn[name]!.color] ?? [];
        for (const name of [FIRST, SECOND, POINT, TRUNK]) {
            expect(ownersOf(name), `${name} の色は 設計 の枝の色`).toContain('設計');
            expect(ownersOf(name), `${name} の色は 実装 の枝の色でない`).not.toContain('実装');
        }
        // 集約しない線は、出発側の枝の色のまま
        expect(ownersOf('chain: 要件 → 設計')).toContain('要件');
        expect(ownersOf('chain: 実装 → 公開')).toContain('実装');
    });
});

test.describe('閲覧の図で集約の線を押す、乗せる @frames', () => {
    for (const target of [TRUNK, POINT]) {
        test(`@frames ${target === TRUNK ? '集約点から行き先への 1 本' : '集約点の丸'}を押すと、まとめた線の全部と 1 本が残り、もう 1 度押すと元に戻る`, async ({ page }) => {
            await openDiagram(page);
            const plain = await looks(page);
            await press(page, target);
            await expectSelected(page, plain, [FIRST, SECOND, TRUNK, POINT], [UNRELATED]);
            const key = await page.evaluate(() => document.querySelector<SVGPathElement>('#a path.mdag-edge[data-key^="aggregate:"]')!.dataset.key!);
            expect(await pressed(page), '押した相手に集約のキーが付き、まとめた線の最初の線を選んだと知らせる').toEqual([
                { hook: 'down', edge: FIRST, aggregate: key },
                { hook: 'select', edge: FIRST, byUser: true },
            ]);
            await press(page, target);
            await expectPlain(page, plain);
            expect((await pressed(page)).at(-1)).toEqual({ hook: 'select', edge: null, byUser: true });
        });
    }

    for (const [line, other] of [
        [FIRST, SECOND],
        [SECOND, FIRST],
    ] as const) {
        test(`@frames 元の項目からの線「${line}」を押すと、その線と 1 本が残り、もう 1 つの元の項目からの線は薄くなる`, async ({ page }) => {
            await openDiagram(page);
            const plain = await looks(page);
            await press(page, line);
            await expectSelected(page, plain, [line, TRUNK, POINT], [other, UNRELATED]);
            expect(await pressed(page), '押した相手に集約のキーは付かない').toEqual([
                { hook: 'down', edge: line, aggregate: null },
                { hook: 'select', edge: line, byUser: true },
            ]);
        });
    }

    test('@frames 元の項目からの線に乗せると、その線と 1 本が太くなり、どの線も薄くならない。離れると元に戻る', async ({ page }) => {
        await openDiagram(page);
        const plain = await looks(page);
        const { x, y } = await spotOf(page, FIRST);
        await page.mouse.move(x, y);
        await settle(page);
        const now = await looks(page);
        for (const name of [FIRST, TRUNK, POINT]) expect(now[name]!.width, `${name} は太い`).toBeGreaterThan(plain[name]!.width);
        for (const name of [SECOND, UNRELATED]) expect(now[name]!.width, `${name} は太らない`).toBeCloseTo(plain[name]!.width, 5);
        for (const [name, look] of Object.entries(now)) expect(look.opacity, `${name} の濃さは変わらない`).toBe(plain[name]!.opacity);
        await page.mouse.move(2, 2);
        await settle(page);
        await expectPlain(page, plain);
    });

    test('@frames 集約の 1 本を選んだまま元の項目からの線を押すと、解けずにその線だけの選択に替わる', async ({ page }) => {
        await openDiagram(page);
        const plain = await looks(page);
        await press(page, TRUNK);
        await pressed(page);
        // 集約の 1 本が知らせる線 (最初の線) と同じ線を押す
        await press(page, FIRST);
        await expectSelected(page, plain, [FIRST, TRUNK, POINT], [SECOND, UNRELATED]);
        expect((await pressed(page)).at(-1)).toEqual({ hook: 'select', edge: FIRST, byUser: true });
    });
});

test.describe('GUI 編集で集約の線を選ぶ @editor', () => {
    test('@editor 集約の 1 本を押すと集約の選択になってまとめた線が全部残り、同じ 1 本をもう 1 度押すと解ける', async ({ page }) => {
        await openEditor(page);
        const plain = await looks(page);
        for (const target of [TRUNK, POINT]) {
            await press(page, target);
            expect(await selection(page), target).toMatchObject({ kind: 'edge', edge: { kind: 'join', aggregate: expect.stringMatching(/^aggregate:[0-9]+>[0-9]+$/) } });
            await expectSelected(page, plain, [FIRST, SECOND, TRUNK, POINT], [UNRELATED]);
            await press(page, target);
            expect(await selection(page), `${target} をもう 1 度`).toEqual({ kind: 'none' });
            await expectPlain(page, plain);
        }
    });

    test('@editor 集約の 1 本を選んだあとに元の項目からの線を押すと、選択を解かずにその線だけの選択に替わる', async ({ page }) => {
        await openEditor(page);
        const plain = await looks(page);
        await press(page, TRUNK);
        const aggregate = await selection(page);
        await press(page, FIRST);
        const line = await selection(page);
        expect(line).toMatchObject({ kind: 'edge', edge: { kind: 'join' } });
        expect(line).not.toHaveProperty('edge.aggregate');
        expect(line).not.toEqual(aggregate);
        await expectSelected(page, plain, [FIRST, TRUNK, POINT], [SECOND, UNRELATED]);
        // 逆に、元の項目からの線から集約の 1 本へも替わる
        await press(page, TRUNK);
        expect(await selection(page)).toEqual(aggregate);
        await expectSelected(page, plain, [FIRST, SECOND, TRUNK, POINT], [UNRELATED]);
    });
});
