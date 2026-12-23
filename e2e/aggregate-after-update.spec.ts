// 更新のあとも集約点と集約点から先の線が残ること (縦積みと枠ごとの向きの計画、直す「更新のあとも集約点と集約点から先の線を残す」。design.md 8 章)。
// 集約 1 つに、集約点の丸 (circle.mdag-aggregate-point) と集約点から行き先への 1 本 (path.mdag-edge-aggregate、data-key は aggregate:…) が 1 組ある (8.5)。
// 開いた直後の数を取り、更新の入口 (render の update、GUI 編集の setSource、開閉の丸、タスクの印と toggleTasks、GUI 編集の兄弟を足すキー) のあとも
// 同じ数で、DOM につながり、線の d が空でないことを見る。開いた直後だけを見るテストでは見つからない形なので、操作のあとを必ず見る。
// 閉じている間は 8.1 の決まり (折りたたみで始点が代表ノードにまとまり 1 本になれば集約しない) の数を見る。
// 数は動きのあとに落ち着くまで expect.poll で待ち、少し待ってからもう 1 度数える (動きの途中にだけ合う形を通さない)。
// 配布物の markdag/core と markdag/editor を e2e/editor-harness.html で使う。先に npm run build。
// 入力の Markdown は計画の確認用の見本 (u5-same-members、d005-no-direction、d002-double-star) と design/samples/plan.md (C-4) の写し
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagDiagram } from '../src/core';
import type { MarkdagEditor } from '../src/editor';

type AggregateWindow = Window & {
    editorHarness: EditorHarness;
    diagram?: MarkdagDiagram;
    editor?: MarkdagEditor;
};

interface Counts {
    // 集約点の丸
    points: number;
    // 集約点から行き先への 1 本
    lines: number;
    // 線のうち d が空でないもの
    drawn: number;
}

interface Sample {
    name: string;
    source: string;
    // 開いた直後の集約の数
    aggregates: number;
    // 閉じて開く枝 (1 行目の文字) と、閉じている間の集約の数
    fold: { label: string; closed: number };
    // GUI 編集で兄弟を足すノード。source は集約の元の項目の 1 つ (下に足すと行き先の id がずれ、集約のキーが変わる)、
    // target は集約の行き先 (文書の最後のノード。下に足しても集約のキーは変わらない)
    sibling: { source: string; target: string };
    // GUI 編集で名前を変えるノード (ルート。集約の元の項目でも行き先でもない)
    root: string;
}

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

const U5_SAME_MEMBERS = md([
    '---',
    'title: 同じメンバーの 2 つの枠で向きが違う',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/* --> 実装',
    '    groups:',
    '        phase:',
    '            label: 工程',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            direction: LR',
    '        owner:',
    '            label: 担当',
    '            color: "#E0A100"',
    '            boundary: true',
    '            direction: TB',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %phase %owner',
    '### 画面設計',
    '### API設計',
    '',
    '## 実装',
]);

const D005_NO_DIRECTION = md([
    '---',
    'title: direction を書かない図',
    'markdag:',
    '    relations:',
    '        chain:',
    '            - ブランチを切る --> 変更を入れる --> ビルドする',
    '        join:',
    '            - ビルドする/* --> 公開',
    '    groups:',
    '        dev:',
    '            label: 開発',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '        ci:',
    '            label: CI',
    '            color: "#8A5FC2"',
    '            boundary: true',
    '---',
    '',
    '# 向きを書かない図',
    '',
    '## ブランチを切る %dev',
    '## 変更を入れる %dev',
    '## ビルドする %ci',
    '### 単体テスト',
    '### 結合テスト',
    '## 公開',
]);

const D002_DOUBLE_STAR = md([
    '---',
    'title: 元の項目に共通の親そのものが入る',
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
    '### 画面設計',
    '### API設計',
    '### DB設計',
    '',
    '## 実装',
]);

// C-4: 枠のない集約が 2 つ。タスクのある見本
const PLAN = md([
    '---',
    'title: 機能追加の計画書',
    'markdag:',
    '    relations:',
    '        join:',
    '            - 調査/* --> 調査 完了',
    '            - 実装/* --> 実装 完了',
    '        depends:',
    '            - 調査 完了 --> 実装',
    '    branches:',
    '        - 調査',
    '        - 実装',
    '---',
    '',
    '# 機能追加の計画書',
    '',
    '## 調査',
    '- [x] 既存の実装を読む',
    '- [x] 試作する',
    '- [ ] 範囲を決める',
    '',
    '## [x] **調査 完了**',
    '',
    '## 実装',
    '- [ ] 本体を作る',
    '- [ ] テストを書く',
    '- [ ] ドキュメントを直す',
    '',
    '## [ ] **実装 完了**',
]);

const SAMPLES: Sample[] = [
    { name: 'q/u5-same-members', source: U5_SAME_MEMBERS, aggregates: 1, fold: { label: '設計', closed: 0 }, sibling: { source: '画面設計', target: '実装' }, root: '新機能' },
    { name: 'q/d005-no-direction', source: D005_NO_DIRECTION, aggregates: 1, fold: { label: 'ビルドする', closed: 0 }, sibling: { source: '単体テスト', target: '公開' }, root: '向きを書かない図' },
    { name: 'q/d002-double-star', source: D002_DOUBLE_STAR, aggregates: 1, fold: { label: '設計', closed: 0 }, sibling: { source: '画面設計', target: '実装' }, root: '新機能' },
    // 調査 を閉じると 調査 の集約はまとまって 1 本になり、実装 の集約だけが残る
    { name: 'C-4 plan', source: PLAN, aggregates: 2, fold: { label: '調査', closed: 1 }, sibling: { source: '試作する', target: '実装 完了' }, root: '機能追加の計画書' },
];

const DIST = resolve('dist');
// 数え直す前に待つ時間 (動きの途中にだけ合う形を通さない)
const STILL_MS = 600;

test.beforeAll(() => {
    if (!existsSync(join(DIST, 'editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
});

const expectedCounts = (aggregates: number): Counts => ({ points: aggregates, lines: aggregates, drawn: aggregates });

function watchErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    return errors;
}

async function open(page: Page): Promise<void> {
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
}

// zu と同じ markdag/core の render で描く (動きは既定のまま)
async function renderDiagram(page: Page, source: string): Promise<void> {
    await page.evaluate((source) => {
        const target = window as unknown as AggregateWindow;
        const container = document.getElementById('a');
        if (!container) throw new Error('#a がない');
        target.diagram = target.editorHarness.core.render(container, source, { theme: 'dark' });
    }, source);
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
}

// GUI 編集で描く (動きは既定のまま)
async function mountEditor(page: Page, source: string): Promise<void> {
    await page.evaluate((source) => {
        const target = window as unknown as AggregateWindow;
        const container = document.getElementById('a');
        if (!container) throw new Error('#a がない');
        target.editor = target.editorHarness.editor.mountEditor(container, source, { mode: 'edit', theme: 'dark' });
    }, source);
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
}

function countAggregates(page: Page): Promise<Counts> {
    return page.evaluate(() => {
        const root = document.getElementById('a');
        if (!root) throw new Error('#a がない');
        const points = [...root.querySelectorAll('circle.mdag-aggregate-point')].filter((element) => element.isConnected);
        const lines = [...root.querySelectorAll<SVGPathElement>('path.mdag-edge-aggregate')].filter(
            (element) => element.isConnected && (element.dataset.key ?? '').startsWith('aggregate:'),
        );
        const drawn = lines.filter((element) => (element.getAttribute('d') ?? '').trim() !== '');
        return { points: points.length, lines: lines.length, drawn: drawn.length };
    });
}

// 落ち着くまで待って数え、少し待ってからもう 1 度数える
async function expectAggregates(page: Page, aggregates: number, message: string): Promise<void> {
    const expected = expectedCounts(aggregates);
    await expect.poll(() => countAggregates(page), { message, timeout: 5_000 }).toEqual(expected);
    await page.waitForTimeout(STILL_MS);
    expect(await countAggregates(page), `${message} (${STILL_MS}ms のあと)`).toEqual(expected);
}

function aggregateKeys(page: Page): Promise<string[]> {
    return page.evaluate(() => [...document.querySelectorAll<SVGElement>('#a circle.mdag-aggregate-point')].map((element) => element.dataset.key ?? ''));
}

// GUI 編集で選んでいるノードの id
function selectedIds(page: Page): Promise<number[]> {
    return page.evaluate(() => {
        const selection = (window as unknown as AggregateWindow).editor?.getSelection() as unknown as { kind?: string; nodes?: Array<{ id: number }> } | undefined;
        return selection?.kind === 'nodes' ? (selection.nodes ?? []).map((node) => node.id) : [];
    });
}

function nodeIdOf(page: Page, label: string): Promise<number> {
    return page.evaluate((label) => {
        const target = window as unknown as AggregateWindow;
        const nodes = (target.editor?.view ?? target.diagram?.view)?.getDocument()?.parsed.nodes;
        if (!nodes) throw new Error('図がない');
        const node = nodes.find((item) => item.refText === label) ?? nodes.find((item) => item.refText.includes(label));
        if (!node) throw new Error(`ノードがない: ${label}`);
        return node.id;
    }, label);
}

// ノードの箱の、ほかの要素に覆われていない点を押す
async function pressNode(page: Page, id: number): Promise<void> {
    const point = await page.evaluate((id) => {
        const box = document.querySelector(`#a .mdag-node[data-id="${id}"] .mdag-box`);
        if (!box) return null;
        const rect = box.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const candidates: Array<{ x: number; y: number }> = [];
        for (let y = rect.top + 2; y < rect.bottom; y += 2) for (let x = rect.left + 2; x < rect.right; x += 2) candidates.push({ x, y });
        candidates.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
        return (
            candidates.find((p) => {
                const hit = document.elementFromPoint(p.x, p.y);
                return hit !== null && box.contains(hit) && !hit.closest('svg');
            }) ?? null
        );
    }, id);
    if (!point) throw new Error(`押せる点がない: ${id}`);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.up();
}

for (const sample of SAMPLES) {
    test.describe(`更新のあとも集約点と集約点から先の線が残る ${sample.name} @frames`, () => {
        test(`@frames ${sample.name}: 開いた直後に集約点と集約点から先の線が ${sample.aggregates} 組ある`, async ({ page }) => {
            const errors = watchErrors(page);
            await open(page);
            await renderDiagram(page, sample.source);
            await expectAggregates(page, sample.aggregates, '開いた直後');
            expect(errors).toEqual([]);
        });

        test(`@frames ${sample.name}: render の update に同じ原文を渡したあとも同じ数`, async ({ page }) => {
            const errors = watchErrors(page);
            await open(page);
            await renderDiagram(page, sample.source);
            await expectAggregates(page, sample.aggregates, '開いた直後');
            await page.evaluate((source) => void (window as unknown as AggregateWindow).diagram?.update(source), sample.source);
            await expectAggregates(page, sample.aggregates, 'update (同じ原文) のあと');
            expect(errors).toEqual([]);
        });

        test(`@frames ${sample.name}: render の update に末尾へ 1 文字足した原文を渡したあとも同じ数`, async ({ page }) => {
            const errors = watchErrors(page);
            await open(page);
            await renderDiagram(page, sample.source);
            await expectAggregates(page, sample.aggregates, '開いた直後');
            // 末尾に空白を 1 文字足す (本文の意味は変わらない)
            await page.evaluate((source) => void (window as unknown as AggregateWindow).diagram?.update(`${source} `), sample.source);
            await expectAggregates(page, sample.aggregates, 'update (末尾に 1 文字) のあと');
            expect(errors).toEqual([]);
        });

        test(`@frames ${sample.name}: render の update に title へ 1 文字足した原文を渡したあとも同じ数`, async ({ page }) => {
            const errors = watchErrors(page);
            await open(page);
            await renderDiagram(page, sample.source);
            await expectAggregates(page, sample.aggregates, '開いた直後');
            const next = sample.source.replace(/^title: (.*)$/m, 'title: $1!');
            expect(next).not.toBe(sample.source);
            await page.evaluate((next) => void (window as unknown as AggregateWindow).diagram?.update(next), next);
            await expectAggregates(page, sample.aggregates, 'update (title に 1 文字) のあと');
            expect(errors).toEqual([]);
        });

        test(`@frames @editor ${sample.name}: GUI 編集の setSource で末尾に 1 文字足したあとも同じ数`, async ({ page }) => {
            const errors = watchErrors(page);
            await open(page);
            await mountEditor(page, sample.source);
            await expectAggregates(page, sample.aggregates, '開いた直後 (GUI 編集)');
            await page.evaluate((source) => void (window as unknown as AggregateWindow).editor?.setSource(`${source} `), sample.source);
            await expectAggregates(page, sample.aggregates, 'setSource (末尾に 1 文字) のあと');
            expect(errors).toEqual([]);
        });

        test(`@frames ${sample.name}: 「${sample.fold.label}」を開閉の丸で閉じて開いたあとも同じ数 (閉じている間は ${sample.fold.closed} 組)`, async ({ page }) => {
            const errors = watchErrors(page);
            await open(page);
            await renderDiagram(page, sample.source);
            await expectAggregates(page, sample.aggregates, '開いた直後');
            const id = await nodeIdOf(page, sample.fold.label);
            const circle = page.locator(`#a circle.mdag-fold[data-id="${id}"]`);
            await circle.dispatchEvent('click');
            await expect.poll(() => page.evaluate(() => (window as unknown as AggregateWindow).diagram?.view.getFolded() ?? [])).toContain(id);
            await expectAggregates(page, sample.fold.closed, '閉じている間');
            await circle.dispatchEvent('click');
            await expect.poll(() => page.evaluate(() => (window as unknown as AggregateWindow).diagram?.view.getFolded() ?? [])).not.toContain(id);
            await expectAggregates(page, sample.aggregates, '開き直したあと');
            expect(errors).toEqual([]);
        });

        for (const [role, label] of [
            ['集約の元の項目', sample.sibling.source],
            ['集約の行き先', sample.sibling.target],
        ] as const) {
            test(`@frames @editor ${sample.name}: GUI 編集で${role}「${label}」の兄弟を足したあとも同じ数`, async ({ page }) => {
                const errors = watchErrors(page);
                await open(page);
                await mountEditor(page, sample.source);
                await expectAggregates(page, sample.aggregates, '開いた直後 (GUI 編集)');
                const before = await aggregateKeys(page);
                const id = await nodeIdOf(page, label);
                await pressNode(page, id);
                await expect.poll(() => selectedIds(page)).toEqual([id]);
                // 修飾キーなしの Shift+Enter は選んだノードの下に兄弟を足す。足したノードの名前は仮の名前のまま Enter で決める
                await page.keyboard.press('Shift+Enter');
                await expect.poll(() => page.evaluate(() => (window as unknown as AggregateWindow).editor?.getSource())).not.toBe(sample.source);
                await page.keyboard.press('Enter');
                await expectAggregates(page, sample.aggregates, `兄弟を足したあと (集約のキー: 前 ${before.join(', ')})`);
                expect(errors).toEqual([]);
            });
        }

        test(`@frames @editor ${sample.name}: GUI 編集でルート「${sample.root}」の名前を変えたあとも同じ数`, async ({ page }) => {
            const errors = watchErrors(page);
            await open(page);
            await mountEditor(page, sample.source);
            await expectAggregates(page, sample.aggregates, '開いた直後 (GUI 編集)');
            const id = await nodeIdOf(page, sample.root);
            await pressNode(page, id);
            await expect.poll(() => selectedIds(page)).toEqual([id]);
            await page.keyboard.press('Enter');
            await page.keyboard.press('ControlOrMeta+KeyA');
            await page.keyboard.type(`${sample.root}2`);
            await page.keyboard.press('Enter');
            await expect.poll(() => page.evaluate(() => (window as unknown as AggregateWindow).editor?.getSource())).toContain(`# ${sample.root}2`);
            await expectAggregates(page, sample.aggregates, '名前を変えたあと');
            expect(errors).toEqual([]);
        });
    });
}

test.describe('タスクを切り替えたあとも集約点と集約点から先の線が残る C-4 plan @frames', () => {
    test('@frames C-4 plan: タスクの文字を押してタスクを切り替えたあとも同じ数', async ({ page }) => {
        const errors = watchErrors(page);
        await open(page);
        await renderDiagram(page, PLAN);
        await expectAggregates(page, 2, '開いた直後');
        const id = await nodeIdOf(page, '範囲を決める');
        await page.locator(`#a .mdag-node[data-id="${id}"] .mdag-task-label`).first().click();
        await expect.poll(() => page.evaluate(() => (window as unknown as AggregateWindow).diagram?.source)).not.toBe(PLAN);
        await expectAggregates(page, 2, 'タスクの文字を押したあと');
        expect(errors).toEqual([]);
    });

    test('@frames C-4 plan: toggleTasks でタスクを切り替えたあとも同じ数', async ({ page }) => {
        const errors = watchErrors(page);
        await open(page);
        await renderDiagram(page, PLAN);
        await expectAggregates(page, 2, '開いた直後');
        const id = await nodeIdOf(page, '本体を作る');
        const toggled = await page.evaluate((id) => (window as unknown as AggregateWindow).diagram?.toggleTasks([id]), id);
        expect(toggled).toBe(true);
        await expectAggregates(page, 2, 'toggleTasks のあと');
        expect(errors).toEqual([]);
    });
});
