// 外と向きの違う枠の根 (境の枠の根) を選んだときの、図の下の案内の兄弟の文 (縦積みと枠ごとの向きの計画、承認の関門の答え 12/15 = b、11/15 = a、2026-12-23)。
// 兄弟の文 (足す側、移る側) は、足した兄弟が出る側で書く。兄弟の並ぶ向きは矢印キーと同じ決まり:
// 親を含まない枠のメンバーはその枠の向き、それ以外は親のいる範囲の向き、ルートは自分の向き。
// + の文 (「右と下の +」「下と右の +」) は + の置き場に合わせ、枠の中の向きのまま変えない。
// 選んでいるときと名前の入力中の両方で見る。案内は全体の文を比べず、兄弟の文と + の文だけを抜き出して比べる。
// 選ぶ前に、ノードと親の nodeDirection が見本の形になっていることを確かめる。
// 配布物の markdag/core と markdag/editor を e2e/editor-harness.html で使う。先に npm run build。
// 入力の Markdown は計画の状態の表の見本 (s-tb、s-lr、s-tb-leaf) の写しと、その変種
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type HintWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
};

type Direction = 'LR' | 'TB';
type Side = '上' | '下' | '左' | '右';

interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

const VIEWPORT = { width: 1400, height: 1000 };
const HINT = '#a .mdag-editor-hint';
const NAME_INPUT = '#a .mdag-editor-name-input[data-for="node"]';
const DIRECTION_TOOL = '#a .mdag-editor-toolbox button[data-tool="direction"]';
const ADDED = '新しいノード';

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

const group = (key: string, label: string, direction?: Direction): string[] => [
    `        ${key}:`,
    `            label: ${label}`,
    '            boundary: true',
    ...(direction ? [`            direction: ${direction}`] : []),
];

const S_TB = md([
    '---',
    'title: 上から下の図に左から右の枠',
    'markdag:',
    '    direction: TB',
    '    groups:',
    ...group('same', '準備チーム'),
    ...group('build', '開発チーム', 'LR'),
    '---',
    '',
    '# 新機能',
    '',
    '## 準備 %same',
    '### 調査',
    '### 見積',
    '',
    '## 設計',
    '### 画面',
    '### API',
    '',
    '## 実装 %build',
    '- [ ] フロント',
    '- [ ] バック',
    '',
    '## 検証',
    '- [ ] E2E',
]);

const S_LR = md([
    '---',
    'title: 左から右の図に上から下の枠',
    'markdag:',
    '    groups:',
    ...group('design', '設計チーム', 'TB'),
    ...group('app', 'アプリ担当', 'TB'),
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面',
    '### API',
    '',
    '## 実装',
    '### フロント',
    '### バック',
    '',
    '## 運用',
    '### 一覧画面 %app',
    '### 登録画面 %app',
    '### 検索API',
]);

const S_TB_LEAF = md([
    '---',
    'title: 上から下の図に左から右の枠 (枠の根に子がない)',
    'markdag:',
    '    direction: TB',
    '    groups:',
    ...group('build', '開発チーム', 'LR'),
    '---',
    '',
    '# 新機能',
    '',
    '## 設計',
    '### 画面',
    '### API',
    '',
    '## 実装 %build',
    '',
    '## 検証',
    '### E2E',
]);

// 変種: 左から右の図の中の上から下の枠の中に、左から右の枠がある形。画面 の向きは図全体と同じで、親のいる範囲とだけ違う
const NESTED = md([
    '---',
    'title: 上から下の枠の中に左から右の枠',
    'markdag:',
    '    groups:',
    ...group('design', '設計チーム', 'TB'),
    ...group('screen', '画面チーム', 'LR'),
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面 %screen',
    '#### 一覧',
    '#### 詳細',
    '### API',
    '',
    '## 実装',
]);

const PLAIN = md(['# 新機能', '', '## 設計', '### 画面', '### API', '', '## 実装']);

const PLUSES: Record<Direction, string> = { LR: '右と下の + で子と兄弟を足す', TB: '下と右の + で子と兄弟を足す' };
const SIDES: Record<Direction, { after: Side; before: Side }> = { LR: { after: '下', before: '上' }, TB: { after: '右', before: '左' } };

// 選んでいるときの兄弟の文と + の文。siblings は兄弟の並ぶ向き、pluses は + の置き場の向き
function selectWords(siblings: Direction, pluses: Direction): string[] {
    const { after, before } = SIDES[siblings];
    return [`兄弟を${after}に足す`, `兄弟を${before}に足す`, `${after} / ${before}の兄弟の名前へ`, PLUSES[pluses]];
}

// 名前の入力中の兄弟の文 (+ の文はない)
function inputWords(siblings: Direction): string[] {
    const { after, before } = SIDES[siblings];
    return [`決めて兄弟を${after}に足す`, `決めて兄弟を${before}に足す`, `決めて${after} / ${before}の兄弟へ`];
}

// 案内に出ている兄弟の文と + の文を、足す、移る、+ の順に抜き出す
async function hintWords(page: Page): Promise<string[]> {
    await expect(page.locator(HINT)).toBeVisible();
    const text = (await page.locator(HINT).textContent()) ?? '';
    return [/(?:決めて)?兄弟を[上下左右]に足す/g, /(?:決めて)?[上下左右] \/ [上下左右]の兄弟(?:の名前)?へ/g, /[上下左右]と[上下左右]の \+ で子と兄弟を足す/g].flatMap((pattern) =>
        [...text.matchAll(pattern)].map((match) => match[0]),
    );
}

async function settle(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 200)))));
}

async function mount(page: Page, source: string): Promise<void> {
    await page.setViewportSize(VIEWPORT);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, viewport }) => {
            const target = window as unknown as HintWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            container.style.width = `${viewport.width}px`;
            container.style.height = `${viewport.height}px`;
            target.editor = target.editorHarness.editor.mountEditor(container, source, { mode: 'edit', animate: false });
        },
        { source, viewport: VIEWPORT },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await settle(page);
}

async function nodeId(page: Page, label: string): Promise<number> {
    const id = await page.evaluate((label) => {
        const editor = (window as unknown as HintWindow).editor!;
        return editor.view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id ?? null;
    }, label);
    if (id === null) throw new Error(`「${label}」のノードがない`);
    return id;
}

async function expectDirections(page: Page, expected: Record<string, Direction>): Promise<void> {
    const actual: Record<string, string> = {};
    for (const label of Object.keys(expected)) {
        const id = await nodeId(page, label);
        actual[label] = await page.evaluate((id) => (window as unknown as HintWindow).editor!.view.nodeDirection(id), id);
    }
    expect(actual, '見本の nodeDirection (選ぶ前の確かめ)').toEqual(expected);
}

// ノードの箱 (ページの座標)
async function boxOf(page: Page, label: string): Promise<Box> {
    const id = await nodeId(page, label);
    const box = await page.evaluate((id) => {
        const rect = (window as unknown as HintWindow).editor!.view.nodeRects([id]).get(id);
        const layer = document.querySelector('#a .mdag-editor');
        if (!rect || !layer) return null;
        const origin = layer.getBoundingClientRect();
        return { x: origin.x + rect.x, y: origin.y + rect.y, width: rect.width, height: rect.height };
    }, id);
    if (!box) throw new Error(`「${label}」の箱がない`);
    return box;
}

async function selectedLabels(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const editor = (window as unknown as HintWindow).editor!;
        const selection = editor.getSelection();
        const nodes = editor.view.getDocument()?.parsed.nodes ?? [];
        return selection.kind === 'nodes' ? selection.nodes.map((node) => nodes.find((item) => item.id === node.id)?.refText ?? `?${node.id}`) : [];
    });
}

async function selectNode(page: Page, label: string): Promise<void> {
    const box = await boxOf(page, label);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(page);
    expect(await selectedLabels(page), `「${label}」を選んでいる`).toEqual([label]);
}

async function fold(page: Page, label: string): Promise<void> {
    const id = await nodeId(page, label);
    await page.evaluate((id) => (window as unknown as HintWindow).editor!.view.setFolded([id]), id);
    await settle(page);
}

// 兄弟を足すキー。修飾キーは GUI 編集が navigator.platform で分ける (mac は ⌘、win は Ctrl)
async function addSiblingKey(page: Page): Promise<string> {
    const mac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform));
    return mac ? 'Meta+Enter' : 'Control+Enter';
}

// box が base の side の側に、重ならずにあるか
function isOn(side: Side, box: Box, base: Box): boolean {
    if (side === '右') return box.x >= base.x + base.width;
    if (side === '左') return box.x + box.width <= base.x;
    if (side === '下') return box.y >= base.y + base.height;
    return box.y + box.height <= base.y;
}

interface HintCase {
    name: string;
    source: string;
    node: string;
    // 選ぶ前に確かめる nodeDirection (親と自分)
    directions: Record<string, Direction>;
    folded?: boolean;
    // 兄弟の並ぶ向きと、+ の置き場の向き
    siblings: Direction;
    pluses: Direction;
}

const BOUNDARY: HintCase[] = [
    { name: 'R07 上から下の図の中の左から右の枠の根', source: S_TB, node: '実装', directions: { 新機能: 'TB', 実装: 'LR' }, siblings: 'TB', pluses: 'LR' },
    { name: 'R08 左から右の図の中の上から下の枠の根', source: S_LR, node: '設計', directions: { 新機能: 'LR', 設計: 'TB' }, siblings: 'LR', pluses: 'TB' },
    { name: 'R09 子のない枠の根', source: S_TB_LEAF, node: '実装', directions: { 新機能: 'TB', 実装: 'LR' }, siblings: 'TB', pluses: 'LR' },
    { name: 'R11 枝を閉じた枠の根', source: S_TB, node: '実装', directions: { 新機能: 'TB', 実装: 'LR' }, folded: true, siblings: 'TB', pluses: 'LR' },
    {
        name: '入れ子の枠の根 (図全体ではなく親のいる枠の向きで決める)',
        source: NESTED,
        node: '画面',
        directions: { 新機能: 'LR', 設計: 'TB', 画面: 'LR' },
        siblings: 'TB',
        pluses: 'LR',
    },
];

const GUARDS: HintCase[] = [
    { name: 'R01 上から下の範囲のノード', source: S_TB, node: '設計', directions: { 新機能: 'TB', 設計: 'TB' }, siblings: 'TB', pluses: 'TB' },
    { name: 'R04 左から右の範囲のノード', source: S_LR, node: '実装', directions: { 新機能: 'LR', 実装: 'LR' }, siblings: 'LR', pluses: 'LR' },
    { name: 'R05 左から右の枠の中の葉', source: S_TB, node: 'フロント', directions: { 実装: 'LR', フロント: 'LR' }, siblings: 'LR', pluses: 'LR' },
    { name: 'R06 外と同じ向きの枠の根', source: S_TB, node: '準備', directions: { 新機能: 'TB', 準備: 'TB' }, siblings: 'TB', pluses: 'TB' },
    { name: 'R12 親を含まない枠の最初のメンバー', source: S_LR, node: '一覧画面', directions: { 運用: 'LR', 一覧画面: 'TB' }, siblings: 'TB', pluses: 'TB' },
    { name: 'R13 親を含まない枠の最後のメンバー', source: S_LR, node: '登録画面', directions: { 運用: 'LR', 登録画面: 'TB' }, siblings: 'TB', pluses: 'TB' },
    { name: 'R14 上から下の図のルート', source: S_TB, node: '新機能', directions: { 新機能: 'TB' }, siblings: 'TB', pluses: 'TB' },
    { name: 'R15 左から右の図のルート', source: S_LR, node: '新機能', directions: { 新機能: 'LR' }, siblings: 'LR', pluses: 'LR' },
    { name: '向きを書かない図のノード', source: PLAIN, node: '設計', directions: { 新機能: 'LR', 設計: 'LR' }, siblings: 'LR', pluses: 'LR' },
];

async function openCase(page: Page, item: HintCase): Promise<void> {
    await mount(page, item.source);
    if (item.folded) await fold(page, item.node);
    await expectDirections(page, item.directions);
    await selectNode(page, item.node);
}

function defineCase(item: HintCase): void {
    const { after, before } = SIDES[item.siblings];
    test(`@editor ${item.name}「${item.node}」を選ぶと、兄弟の文は ${after} と ${before}、+ の文は「${PLUSES[item.pluses]}」`, async ({ page }) => {
        await openCase(page, item);
        expect(await hintWords(page)).toEqual(selectWords(item.siblings, item.pluses));
    });

    test(`@editor ${item.name}「${item.node}」の名前の入力中、兄弟の文は ${after} と ${before}`, async ({ page }) => {
        await openCase(page, item);
        await page.keyboard.press('Enter');
        await expect(page.locator(NAME_INPUT)).toBeVisible();
        expect(await hintWords(page)).toEqual(inputWords(item.siblings));
    });
}

test.describe('境の枠の根: 兄弟の文は兄弟が出る側、+ の文は枠の中の向き', () => {
    for (const item of BOUNDARY) defineCase(item);

    test('@editor「実装」を選んだまま道具箱の「向き」で図全体を左から右にすると、兄弟の文が 右 と 左 から 下 と 上 に変わる', async ({ page }) => {
        await mount(page, S_TB);
        await expectDirections(page, { 新機能: 'TB', 実装: 'LR' });
        await selectNode(page, '実装');
        const first = await hintWords(page);
        await page.locator(DIRECTION_TOOL).click();
        await settle(page);
        await expectDirections(page, { 新機能: 'LR', 実装: 'LR' });
        expect(await selectedLabels(page)).toEqual(['実装']);
        expect({ first, second: await hintWords(page) }).toEqual({ first: selectWords('TB', 'LR'), second: selectWords('LR', 'LR') });
    });
});

test.describe('足した兄弟が、文に書いた側に出る', () => {
    for (const item of BOUNDARY.slice(0, 2)) {
        for (const where of ['after', 'before'] as const) {
            const side = SIDES[item.siblings][where];
            const label = where === 'after' ? '⌘Enter' : 'Shift+⌘Enter';
            test(`@editor ${item.name}「${item.node}」で ${label} (win は Ctrl) を押すと、文に書いたとおり ${side} に兄弟が出る`, async ({ page }) => {
                await openCase(page, item);
                const words = await hintWords(page);
                const key = await addSiblingKey(page);
                await page.keyboard.press(where === 'after' ? key : `Shift+${key}`);
                await expect(page.locator(NAME_INPUT)).toBeVisible();
                await settle(page);
                expect(await selectedLabels(page)).toEqual([ADDED]);
                const added = await boxOf(page, ADDED);
                const base = await boxOf(page, item.node);
                expect({ 文: words[where === 'after' ? 0 : 1], 出た側: isOn(side, added, base) ? side : `${side} でない: ${JSON.stringify({ added, base })}` }).toEqual({
                    文: `兄弟を${side}に足す`,
                    出た側: side,
                });
            });
        }
    }
});

// 承認の関門 11/15 の a (states.md の ST-02、R07・R08・R09・R11 の E06 と E07): 足した兄弟は外側の並びに出ても、+ は枠の中の向きの辺のまま
test.describe('境の枠の根の + の置き場は、枠の中の向きの辺', () => {
    for (const item of BOUNDARY) {
        const places: Record<'child' | 'sibling', Side> = item.pluses === 'TB' ? { child: '下', sibling: '右' } : { child: '右', sibling: '下' };
        test(`@editor ${item.name}「${item.node}」を選ぶと、子の + は箱の${places.child}、兄弟の + は箱の${places.sibling}`, async ({ page }) => {
            await openCase(page, item);
            const base = await boxOf(page, item.node);
            for (const kind of ['child', 'sibling'] as const) {
                const plus = await page.locator(`#a .mdag-editor-handle[data-handle="${kind}"]`).boundingBox();
                if (!plus) throw new Error(`${kind} の + がない`);
                expect(isOn(places[kind], plus, base), `${kind} の + ${JSON.stringify(plus)} が箱 ${JSON.stringify(base)} の${places[kind]}`).toBe(true);
            }
        });
    }
});

test.describe('守り: 境でないノード、ルート、親を含まない枠のメンバー、向きを書かない図の文は変えない', () => {
    for (const item of GUARDS) defineCase(item);
});
