// 「向き」の切り替え (縦積みと枠ごとの向きの計画、関門 10/13 と 13/13 の答え。2026-12-22)。
// 道具箱の「向き」(図全体、markdag.direction) とグループのコンテキストメニューの「向き」(markdag.groups.<名前>.direction) は、
// 選択肢を出さず、押すたびに 上から下 → 左から右、左から右 → 上から下 と切り替える。押すと必ず LR か TB を書き (行を消さない)、
// 「書かない」は UI から無くなる。行がないときは、今効いている向き (図全体は左から右、グループは外側から受け継いだ向き) の逆を書く。
// ⌘Z で元の原文 (行がなかった形も) に字のとおり戻る。親を含まないグループの「向き」も押せる (関門 9/13 の答え b で 4/7 の無効を取り消した。deviations.md の P9-12、P9-13)。
// ボタンの名前 (title と aria-label) は今の向きと押したときの向きを示し (「向き: 左から右 (押すと上から下)」)、絵は今の向きで変わる (AI の既定)。
// 配布物の markdag/core と markdag/editor を e2e/editor-harness.html で使う。先に npm run build
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type ToggleWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
};

type Direction = 'LR' | 'TB';

const VIEWPORT = { width: 1400, height: 1000 };
const NAMES: Record<Direction, string> = { LR: '左から右', TB: '上から下' };
const other = (direction: Direction): Direction => (direction === 'LR' ? 'TB' : 'LR');
// ボタンの名前 (AI の既定): 今の向きと、押したときの向き
const buttonName = (current: Direction): string => `向き: ${NAMES[current]} (押すと${NAMES[other(current)]})`;

const TOOL = '#a .mdag-editor-toolbox button[data-tool="direction"]';
const GROUP_BUTTON = '#a .mdag-editor-bar-button[data-command="group-direction"]';
const SNACKBAR = '#a .mdag-editor-snackbar';

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 1 新機能 / 2 設計 (%design) / 3 画面 / 4 API / 5 実装 / 6 フロント。design は親 (設計) を含むので向きが使われる
const BODY = md(['# 新機能', '', '## 設計 %design', '### 画面', '### API', '', '## 実装', '### フロント']);
const PLAIN_BODY = md(['# 新機能', '', '## 設計', '### 画面', '### API', '', '## 実装', '### フロント']);

interface WholeCase {
    name: string;
    source: string;
    // 押す前に効いている向き (行がないか書き間違いなら左から右)
    before: Direction;
    // 押したあとの原文 (null なら字の形は決めず、モデルの向きだけを見る)
    after: string | null;
    // スナックバーで向きの文のあとに続く、core の書き換えの知らせ (editedNotice が「。」でつなぐ。省くとなし)
    notes?: string[];
}

// core の editSource が frontmatter や markdag のキーを作ったときに返す知らせ (frontmatter-added、markdag-added)
const FRONTMATTER_ADDED = 'frontmatter がなかったので、文書の先頭に作りました';
const MARKDAG_ADDED = 'frontmatter に markdag: を足しました (行末の %、#、$ は印として読まれます)';

// 道具箱の「向き」: frontmatter の形ごとの書き換え (段 8 のテスト (test/edit-direction.test.ts) と同じ形)
const WHOLE_CASES: WholeCase[] = [
    {
        name: 'frontmatter のない文書',
        source: PLAIN_BODY,
        before: 'LR',
        after: `---\nmarkdag:\n    direction: TB\n---\n\n${PLAIN_BODY}`,
        notes: [FRONTMATTER_ADDED, MARKDAG_ADDED],
    },
    {
        name: 'frontmatter はあるが markdag のキーがない文書',
        source: `---\ntitle: T\n---\n${PLAIN_BODY}`,
        before: 'LR',
        after: `---\ntitle: T\nmarkdag:\n    direction: TB\n---\n${PLAIN_BODY}`,
        notes: [MARKDAG_ADDED],
    },
    {
        name: 'markdag はあるが direction の行がない文書 (グループの定義の中には書かない)',
        source: `---\ntitle: T\nmarkdag:\n    edgeHighlight: true\n    groups:\n        design:\n            label: 設計チーム\n            boundary: true\nfoot: 1\n---\n${BODY}`,
        before: 'LR',
        after: `---\ntitle: T\nmarkdag:\n    edgeHighlight: true\n    groups:\n        design:\n            label: 設計チーム\n            boundary: true\n    direction: TB\nfoot: 1\n---\n${BODY}`,
    },
    {
        name: 'direction: TB の文書 (値だけを置き換え、行末のコメントを残す)',
        source: `---\nmarkdag:\n    direction: TB # 全体\n---\n${PLAIN_BODY}`,
        before: 'TB',
        after: `---\nmarkdag:\n    direction: LR # 全体\n---\n${PLAIN_BODY}`,
    },
    {
        name: 'direction: LR の文書',
        source: `---\nmarkdag:\n    direction: LR\n---\n${PLAIN_BODY}`,
        before: 'LR',
        after: `---\nmarkdag:\n    direction: TB\n---\n${PLAIN_BODY}`,
    },
    {
        name: '空のフロー形式の markdag (`markdag: {}`。字下げの形に書き直してから足す)',
        source: `---\nmarkdag: {}\n---\n${PLAIN_BODY}`,
        before: 'LR',
        after: `---\nmarkdag:\n    direction: TB\n---\n${PLAIN_BODY}`,
    },
    {
        name: 'フロー形式の markdag に direction: TB',
        source: `---\nmarkdag: { direction: TB, edgeHighlight: true }\n---\n${PLAIN_BODY}`,
        before: 'TB',
        after: null,
    },
    {
        name: '字下げ 2 とコメントの行のある markdag (コメントの行の前に足す)',
        source: `---\nmarkdag:\n  edgeHighlight: true # 強調\n  # markdag の終わりのコメント\n---\n${PLAIN_BODY}`,
        before: 'LR',
        after: `---\nmarkdag:\n  edgeHighlight: true # 強調\n  direction: TB\n  # markdag の終わりのコメント\n---\n${PLAIN_BODY}`,
    },
    {
        name: '書き間違えた direction: tb (効いている向きは左から右。値を TB に置き換える)',
        source: `---\nmarkdag:\n    direction: tb\n    edgeHighlight: true\n---\n${PLAIN_BODY}`,
        before: 'LR',
        after: `---\nmarkdag:\n    direction: TB\n    edgeHighlight: true\n---\n${PLAIN_BODY}`,
    },
];

// グループ design の定義の行 (label と boundary のあとに extra)。whole は図全体の向きの行 (null なら書かない)
const groupDoc = (whole: Direction | null, extra: string[]): string =>
    md([
        '---',
        'title: グループの向きを切り替える',
        'markdag:',
        ...(whole === null ? [] : [`    direction: ${whole}`]),
        '    groups:',
        '        design:',
        '            label: 設計チーム',
        '            boundary: true',
        ...extra.map((line) => `            ${line}`),
        '---',
        '',
    ]) + BODY;

interface GroupCase {
    name: string;
    source: string;
    before: Direction;
    after: string;
}

const GROUP_CASES: GroupCase[] = [
    {
        name: '向きの行のないグループ (外側は書かない図 = 左から右。上から下を定義の末尾に足す)',
        source: groupDoc(null, []),
        before: 'LR',
        after: groupDoc(null, ['direction: TB']),
    },
    {
        name: '向きの行のないグループ (外側は direction: TB の図。左から右を定義の末尾に足す)',
        source: groupDoc('TB', []),
        before: 'TB',
        after: groupDoc('TB', ['direction: LR']),
    },
    {
        name: 'direction: TB のグループ (左から右の図の中。値だけを置き換える)',
        source: groupDoc(null, ['direction: TB']),
        before: 'TB',
        after: groupDoc(null, ['direction: LR']),
    },
    {
        name: 'direction: LR のグループ (上から下の図の中。値だけを置き換える)',
        source: groupDoc('TB', ['direction: LR']),
        before: 'LR',
        after: groupDoc('TB', ['direction: TB']),
    },
];

// 親を含まないグループ: side は兄弟 (画面、API) だけを囲む (向きを書いていない)。written は兄弟 (フロント、バック) だけを囲み direction を書いた
const PARENTLESS_DOC = md([
    '---',
    'markdag:',
    '    groups:',
    '        side:',
    '            label: 横',
    '            boundary: true',
    '        written:',
    '            label: 書いた',
    '            boundary: true',
    '            direction: TB',
    '---',
    '',
    '# Root',
    '',
    '## 設計',
    '### 画面 %side',
    '### API %side',
    '',
    '## 実装',
    '### フロント %written',
    '### バック %written',
]);

function collectErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    return errors;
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
            const target = window as unknown as ToggleWindow;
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

async function sourceOf(page: Page): Promise<string> {
    return page.evaluate(() => (window as unknown as ToggleWindow).editor!.getSource());
}

async function wholeDirection(page: Page): Promise<string | null> {
    return page.evaluate(() => (window as unknown as ToggleWindow).editor!.view.getDocument()?.model.direction ?? null);
}

async function groupDirection(page: Page, group: string): Promise<string | null> {
    return page.evaluate((group) => (window as unknown as ToggleWindow).editor!.view.getDocument()?.model.groups.find((item) => item.id === group)?.direction ?? null, group);
}

// ボタンの絵 (SVG の中身の文字)
async function iconOf(page: Page, selector: string): Promise<string> {
    return page.locator(`${selector} svg`).evaluate((svg) => svg.innerHTML);
}

// 向きの選択肢 (前の版の flyout) が DOM のどこにもなく、見えている選択肢もない
async function expectNoDirectionChoices(page: Page, what: string): Promise<void> {
    await expect(page.locator('#a .mdag-editor-flyout-item[data-direction]'), `${what}: 向きの選択肢の項目がない`).toHaveCount(0);
    await expect(page.locator('#a .mdag-editor-flyout[aria-label="図全体の向き"]'), `${what}: 図全体の向きの選択肢がない`).toHaveCount(0);
    await expect(page.locator('#a .mdag-editor-flyout[aria-label="グループの向き"]'), `${what}: グループの向きの選択肢がない`).toHaveCount(0);
    const shown = await page.evaluate(() => [...document.querySelectorAll('#a .mdag-editor-flyout')].filter((element) => (element as HTMLElement).checkVisibility()).length);
    expect(shown, `${what}: 見えている選択肢がない`).toBe(0);
    await expect(page.locator('#a').getByText('書かない', { exact: false }), `${what}: 「書かない」の字がない`).toHaveCount(0);
}

async function expectName(page: Page, selector: string, current: Direction, what: string): Promise<void> {
    await expect(page.locator(selector), `${what}: title`).toHaveAttribute('title', buttonName(current));
    await expect(page.locator(selector), `${what}: aria-label`).toHaveAttribute('aria-label', buttonName(current));
}

async function pressTool(page: Page): Promise<void> {
    await page.locator(TOOL).click();
    await settle(page);
}

async function undo(page: Page): Promise<void> {
    await page.keyboard.press('Meta+KeyZ');
    await settle(page);
}

// グループの枠の名前を押してグループを選ぶ
async function selectGroup(page: Page, group: string): Promise<void> {
    const box = await page.locator(`#a .mdag-frame-label[data-group="${group}"]`).boundingBox();
    if (!box) throw new Error(`グループ ${group} の枠の名前がない`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(page);
    const selection = await page.evaluate(() => (window as unknown as ToggleWindow).editor!.getSelection());
    expect(selection, `グループ ${group} を選んでいる`).toEqual({ kind: 'group', id: group });
}

async function pressGroupButton(page: Page): Promise<void> {
    await page.locator(GROUP_BUTTON).click();
    await settle(page);
}

test.describe('道具箱の「向き」は図全体の向きを切り替える', () => {
    for (const item of WHOLE_CASES) {
        test(`@editor ${item.name}: 押すと${NAMES[other(item.before)]}を書き、⌘Z で元の原文に字のとおり戻る`, async ({ page }) => {
            const errors = collectErrors(page);
            await mount(page, item.source);
            const next = other(item.before);
            await expectName(page, TOOL, item.before, '押す前');
            await expect(page.locator(TOOL), 'ボタンの字は「向き」のまま').toHaveText('向き');

            await page.locator(TOOL).hover();
            await settle(page);
            await expectNoDirectionChoices(page, 'ポインタを載せた');

            await pressTool(page);
            await expectNoDirectionChoices(page, '押したあと');
            const after = await sourceOf(page);
            if (item.after !== null) expect(after, '押したあとの原文').toBe(item.after);
            else expect(after, '押したあとの原文は変わる').not.toBe(item.source);
            expect(await wholeDirection(page), '図全体の向き').toBe(next);
            await expect(page.locator(SNACKBAR)).toBeVisible();
            await expect(page.locator(SNACKBAR)).toHaveText([`図全体の向きを${NAMES[next]}にしました`, ...(item.notes ?? [])].join('。'));
            await expectName(page, TOOL, next, '押したあと');

            await undo(page);
            expect(await sourceOf(page), '⌘Z で元の原文').toBe(item.source);
            await expectName(page, TOOL, item.before, '元に戻したあと');
            expect(errors).toEqual([]);
        });
    }

    test('@editor 2 回押すと向きは元の値に戻るが、行は消さずに LR を書く。⌘Z 2 回で元の原文 (frontmatter のない形) に戻る', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, PLAIN_BODY);
        await pressTool(page);
        const once = `---\nmarkdag:\n    direction: TB\n---\n\n${PLAIN_BODY}`;
        expect(await sourceOf(page), '1 回目').toBe(once);
        await pressTool(page);
        expect(await sourceOf(page), '2 回目は LR を書く (行を残す)').toBe(`---\nmarkdag:\n    direction: LR\n---\n\n${PLAIN_BODY}`);
        expect(await wholeDirection(page)).toBe('LR');
        await expect(page.locator(SNACKBAR)).toHaveText('図全体の向きを左から右にしました');
        await expectName(page, TOOL, 'LR', '2 回押したあと');

        await undo(page);
        expect(await sourceOf(page), '⌘Z 1 回目は 1 回目の書き換えのあと').toBe(once);
        await undo(page);
        expect(await sourceOf(page), '⌘Z 2 回目は元の原文').toBe(PLAIN_BODY);
        expect(errors).toEqual([]);
    });

    test('@editor 絵は今の向きで変わり、もう 1 度押して戻すと元の絵に戻る (AI の既定)', async ({ page }) => {
        await mount(page, PLAIN_BODY);
        const lr = await iconOf(page, TOOL);
        await pressTool(page);
        const tb = await iconOf(page, TOOL);
        expect(tb, '上から下の絵は左から右の絵と違う').not.toBe(lr);
        await pressTool(page);
        expect(await iconOf(page, TOOL), '左から右に戻すと元の絵').toBe(lr);
    });
});

test.describe('グループの「向き」はグループの向きを切り替える', () => {
    for (const item of GROUP_CASES) {
        test(`@editor ${item.name}: 押すと${NAMES[other(item.before)]}を書き、⌘Z で元の原文に字のとおり戻る`, async ({ page }) => {
            const errors = collectErrors(page);
            await mount(page, item.source);
            const next = other(item.before);
            await selectGroup(page, 'design');
            await expect(page.locator(GROUP_BUTTON)).not.toHaveAttribute('aria-disabled', 'true');
            await expectName(page, GROUP_BUTTON, item.before, '押す前');
            const wholeBefore = await wholeDirection(page);

            await page.locator(GROUP_BUTTON).hover();
            await settle(page);
            await expectNoDirectionChoices(page, 'ポインタを載せた');

            await pressGroupButton(page);
            await expectNoDirectionChoices(page, '押したあと');
            expect(await sourceOf(page), '押したあとの原文').toBe(item.after);
            expect(await groupDirection(page, 'design'), 'グループ design の向き').toBe(next);
            expect(await wholeDirection(page), '図全体の向きは変わらない').toBe(wholeBefore);
            await expect(page.locator(SNACKBAR)).toBeVisible();
            await expect(page.locator(SNACKBAR)).toHaveText(`グループ「設計チーム」の向きを${NAMES[next]}にしました`);
            expect(await page.evaluate(() => (window as unknown as ToggleWindow).editor!.getSelection()), 'design を選んだまま').toEqual({ kind: 'group', id: 'design' });
            await expectName(page, GROUP_BUTTON, next, '押したあと');

            await undo(page);
            expect(await sourceOf(page), '⌘Z で元の原文').toBe(item.source);
            expect(errors).toEqual([]);
        });
    }

    test('@editor 向きの行のないグループを 2 回押すと、外側と同じ向きを書いて行を残す。⌘Z 2 回で行のない元の原文に戻る', async ({ page }) => {
        const errors = collectErrors(page);
        const source = groupDoc(null, []);
        await mount(page, source);
        await selectGroup(page, 'design');
        await pressGroupButton(page);
        expect(await sourceOf(page), '1 回目').toBe(groupDoc(null, ['direction: TB']));
        await pressGroupButton(page);
        expect(await sourceOf(page), '2 回目は LR を書く (行を残す)').toBe(groupDoc(null, ['direction: LR']));
        expect(await groupDirection(page, 'design')).toBe('LR');
        await expect(page.locator(SNACKBAR)).toHaveText('グループ「設計チーム」の向きを左から右にしました');
        await expectName(page, GROUP_BUTTON, 'LR', '2 回押したあと');

        await undo(page);
        expect(await sourceOf(page), '⌘Z 1 回目').toBe(groupDoc(null, ['direction: TB']));
        await undo(page);
        expect(await sourceOf(page), '⌘Z 2 回目は元の原文').toBe(source);
        expect(errors).toEqual([]);
    });

    test('@editor 絵は今の向きで変わる (AI の既定)', async ({ page }) => {
        await mount(page, groupDoc(null, []));
        await selectGroup(page, 'design');
        const lr = await iconOf(page, GROUP_BUTTON);
        await pressGroupButton(page);
        const tb = await iconOf(page, GROUP_BUTTON);
        expect(tb, '上から下の絵は左から右の絵と違う').not.toBe(lr);
        await pressGroupButton(page);
        expect(await iconOf(page, GROUP_BUTTON), '左から右に戻すと元の絵').toBe(lr);
    });

    // P9-12、P9-13: 前は無効 (押しても原文を変えず理由のスナックバー)。関門 9/13 の答え b で、親を含まない枠も向きで並ぶので押せる
    for (const [group, label, before, after] of [
        // side は向きを書いていない (外側の左から右を受け継ぐ)。押すと上から下を定義の末尾に足す
        ['side', '横', 'LR', PARENTLESS_DOC.replace('            label: 横\n            boundary: true\n', '            label: 横\n            boundary: true\n            direction: TB\n')],
        // written は direction: TB。押すと値だけを LR に置き換える
        ['written', '書いた', 'TB', PARENTLESS_DOC.replace('            direction: TB\n', '            direction: LR\n')],
    ] as const) {
        test(`@editor 親を含まないグループ ${group} (${label}) の「向き」も押せる: 押すと${NAMES[other(before)]}を書き、⌘Z で元の原文に戻る`, async ({ page }) => {
            const errors = collectErrors(page);
            await mount(page, PARENTLESS_DOC);
            await selectGroup(page, group);
            await expect(page.locator(GROUP_BUTTON)).not.toHaveAttribute('aria-disabled', 'true');
            await expectName(page, GROUP_BUTTON, before, '押す前');
            await pressGroupButton(page);
            expect(await sourceOf(page), '押したあとの原文').toBe(after);
            expect(await groupDirection(page, group), `グループ ${group} の向き`).toBe(other(before));
            await expect(page.locator(SNACKBAR)).toBeVisible();
            await expect(page.locator(SNACKBAR)).not.toHaveAttribute('data-kind', 'error');
            await expect(page.locator(SNACKBAR)).toHaveText(`グループ「${label}」の向きを${NAMES[other(before)]}にしました`);
            await expectNoDirectionChoices(page, '押したあと');
            await expectName(page, GROUP_BUTTON, other(before), '押したあと');
            await undo(page);
            expect(await sourceOf(page), '⌘Z で元の原文').toBe(PARENTLESS_DOC);
            expect(errors).toEqual([]);
        });
    }
});
