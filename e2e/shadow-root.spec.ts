// Shadow DOM の中の図で、図へのキー (⌘F、検索中のキー、Esc) と、固定した吹き出しを外のクリックで閉じる判定が効くこと。
// document に届く event.target と document.activeElement は、Shadow DOM の外側の要素 (host) になる。
// 普通のページの図を 1 つ並べて置き、互いのキーを取らないことも見る。closed の中は document から見えないので、図の要素は描くときに window に控える
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram } from '../src/index';
import type { Harness } from './harness';

interface Figure {
    root: HTMLElement;
    tree: Document | ShadowRoot;
    diagram: MarkdagDiagram;
}
type FigureName = 'plain' | 'inner';
type ShadowWindow = Window & { harness: Harness; figures: Record<FigureName, Figure>; lastKey: KeyboardEvent | null };

const OPEN = 'ControlOrMeta+f';
const DOC = `---
markdag:
    groups:
        team:
            label: チーム
            color: "#3366cc"
            boundary: true
---
# 計画
- 甲
    > 決済の控え
- 決済 乙 %team
- 丙

    <input type="text" class="own">
- 丁
`;
const DETAILED = 2;

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize({ width: 1300, height: 700 });
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
});

test.afterEach(() => expect(errors).toEqual([]));

const frames = (page: Page): Promise<void> =>
    page.evaluate(async () => {
        for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
    });

// 左に普通の図、右に Shadow DOM の中の図、下に普通の入力欄と、Shadow DOM の中の図の外の入力欄を置く。
// movedIn は、普通の所に描いてから Shadow DOM の中へ移す
async function draw(page: Page, mode: ShadowRootMode, { movedIn = false, source = DOC }: { movedIn?: boolean; source?: string } = {}): Promise<void> {
    await page.evaluate(
        async ({ mode, movedIn, source }) => {
            const target = window as unknown as ShadowWindow;
            const { render } = target.harness.markdag;
            const box = (): HTMLElement => {
                const element = document.createElement('div');
                Object.assign(element.style, { width: '600px', height: '500px' });
                return element;
            };
            const plain = box();
            const outside = document.createElement('input');
            outside.id = 'outside';
            const host = document.createElement('div');
            const row = document.createElement('div');
            row.style.display = 'flex';
            row.append(plain, host);
            document.body.replaceChildren(row, outside);
            const plainDiagram = render(plain, source, { animate: false });

            const shadow = host.attachShadow({ mode });
            const style = document.createElement('style');
            style.textContent = [...document.querySelectorAll('style')].map((element) => element.textContent).join('\n');
            const inner = box();
            const beside = document.createElement('input');
            beside.className = 'beside';
            shadow.append(style, beside);
            (movedIn ? document.body : shadow).append(inner);
            const innerDiagram = render(inner, source, { animate: false });
            if (movedIn) shadow.append(inner);
            target.figures = { plain: { root: plain, tree: document, diagram: plainDiagram }, inner: { root: inner, tree: shadow, diagram: innerDiagram } };
            target.lastKey = null;
            window.addEventListener('keydown', (event) => (target.lastKey = event));
            await document.fonts.ready;
        },
        { mode, movedIn, source },
    );
    await frames(page);
}

interface Shown {
    open: boolean;
    count: string;
    current: string | null;
    // 見えている吹き出しの文字
    popover: string | null;
    faded: number;
    // 図の中のフォーカスのある要素の class。図の要素そのものなら root、図の外なら null
    focus: string | null;
}

const shown = (page: Page, name: FigureName): Promise<Shown> =>
    page.evaluate((name) => {
        const { root, tree } = (window as unknown as ShadowWindow).figures[name];
        const popover = root.querySelector<HTMLElement>('.mdag-popover');
        const active = tree.activeElement;
        return {
            open: root.querySelector('.mdag-search') !== null,
            count: root.querySelector('.mdag-search-count')?.textContent ?? '',
            current: root.querySelector('.mdag-node[data-search-current]')?.getAttribute('data-id') ?? null,
            popover: popover && !popover.hidden ? (popover.textContent?.trim() ?? '') : null,
            faded: root.querySelectorAll('.mdag-node[data-faded]').length,
            focus: active === root ? 'root' : root.contains(active) ? (active?.className ?? null) : null,
        };
    }, name);

// 図の中の要素の画面の上の中央。selector がなければ、何もない所 (右下の隅のそば)
async function spot(page: Page, name: FigureName, selector: string | null = null): Promise<[number, number]> {
    return page.evaluate(
        ({ name, selector }) => {
            const { root } = (window as unknown as ShadowWindow).figures[name];
            const element = selector === null ? root : root.querySelector(selector);
            if (!element) throw new Error(`${selector} がない`);
            const { left, top, right, bottom } = element.getBoundingClientRect();
            return selector === null ? [right - 15, bottom - 15] : [(left + right) / 2, (top + bottom) / 2];
        },
        { name, selector },
    );
}

const hover = async (page: Page, name: FigureName, selector: string | null = null): Promise<void> => page.mouse.move(...(await spot(page, name, selector)));
const click = async (page: Page, name: FigureName, selector: string | null = null): Promise<void> => page.mouse.click(...(await spot(page, name, selector)));
const taken = (page: Page): Promise<boolean | undefined> => page.evaluate(() => (window as unknown as ShadowWindow).lastKey?.defaultPrevented);
const focusInner = (page: Page, selector: string): Promise<void> => page.evaluate((selector) => (window as unknown as ShadowWindow).figures.inner.tree.querySelector<HTMLElement>(selector)?.focus(), selector);

for (const mode of ['open', 'closed'] as const) {
    test.describe(`${mode} の Shadow DOM の中 @shadow-root`, () => {
        test('⌘F で開き、打った文字を探し、Enter と ⌘G で移り、Esc で閉じるとフォーカスが図に戻る @shadow-root', async ({ page }) => {
            await draw(page, mode);
            await hover(page, 'inner');
            await page.keyboard.press(OPEN);
            expect(await taken(page)).toBe(true);
            expect(await shown(page, 'inner')).toMatchObject({ open: true, focus: 'mdag-search-input' });
            await page.keyboard.type('決済');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '1 / 2', current: '2', popover: '決済の控え' });
            await page.keyboard.press('Enter');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '2 / 2', current: '3', popover: null });
            await page.keyboard.press('ControlOrMeta+g');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '1 / 2', popover: '決済の控え' });
            await page.keyboard.press('ControlOrMeta+Shift+g');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '2 / 2' });
            await page.keyboard.press('Escape');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ open: false, focus: 'root' });
            expect(await shown(page, 'plain')).toMatchObject({ open: false });

            // フォーカスが図にあるので、カーソルが図の外でも、もう一度開ける
            await page.mouse.move(5, 690);
            await page.keyboard.press(OPEN);
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ open: true, focus: 'mdag-search-input' });
            expect(await shown(page, 'plain')).toMatchObject({ open: false });
        });

        test('検索中にフォーカスが図のどこにもなくても、カーソルが図の上にあれば ⌘G で移り、Esc で閉じる @shadow-root', async ({ page }) => {
            await draw(page, mode);
            await hover(page, 'inner');
            await page.keyboard.press(OPEN);
            await page.keyboard.type('決済');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '1 / 2' });
            await page.evaluate(() => ((window as unknown as ShadowWindow).figures.inner.tree.activeElement as HTMLElement | null)?.blur());
            await page.keyboard.press('ControlOrMeta+g');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '2 / 2' });
            await page.keyboard.press('Escape');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ open: false });
        });

        test('検索中でも、図の中のほかの入力欄に打っているキーは受けない @shadow-root', async ({ page }) => {
            await draw(page, mode);
            await hover(page, 'inner');
            await page.keyboard.press(OPEN);
            await page.keyboard.type('決済');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '1 / 2' });
            await focusInner(page, '.mdag-nodes .own');
            expect(await shown(page, 'inner')).toMatchObject({ focus: 'own' });
            await page.keyboard.press('ControlOrMeta+g');
            expect(await taken(page)).toBe(false);
            await frames(page);
            expect(await shown(page, 'inner')).toMatchObject({ open: true, count: '1 / 2', focus: 'own' });
        });

        test('Esc で、固定した吹き出しが閉じ、グループの強調が解ける。もう一方の図はそのまま @shadow-root', async ({ page }) => {
            await draw(page, mode);
            for (const name of ['plain', 'inner'] as const) {
                await page.evaluate((name) => (window as unknown as ShadowWindow).figures[name].diagram.view.selectGroup('team'), name);
                await page.evaluate(({ name, id }) => (window as unknown as ShadowWindow).figures[name].root.querySelector<HTMLElement>(`.mdag-node[data-id="${id}"] .mdag-note-mark`)?.click(), { name, id: DETAILED });
            }
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            const before = await shown(page, 'plain');
            expect(before).toMatchObject({ popover: '決済の控え' });
            expect(before.faded).toBeGreaterThan(0);
            expect(await shown(page, 'inner')).toMatchObject({ popover: '決済の控え', faded: before.faded });

            await hover(page, 'inner');
            await page.keyboard.press('Escape');
            expect(await shown(page, 'inner')).toMatchObject({ popover: null, faded: 0 });
            expect(await shown(page, 'plain')).toMatchObject({ popover: '決済の控え', faded: before.faded });

            await hover(page, 'plain');
            await page.keyboard.press('Escape');
            expect(await shown(page, 'plain')).toMatchObject({ popover: null, faded: 0 });
        });

        test('固定した吹き出しは、その中を押しても閉じず、図の何もない所か図の外を押すと閉じる @shadow-root', async ({ page }) => {
            await draw(page, mode);
            const pin = async (): Promise<void> => {
                await click(page, 'inner', `.mdag-node[data-id="${DETAILED}"] .mdag-note-mark`);
                await page.mouse.move(...(await spot(page, 'inner')));
                expect(await shown(page, 'inner')).toMatchObject({ popover: '決済の控え' });
            };
            await pin();
            await click(page, 'inner', '.mdag-popover .mdag-details');
            expect(await shown(page, 'inner')).toMatchObject({ popover: '決済の控え' });
            await click(page, 'inner');
            expect(await shown(page, 'inner')).toMatchObject({ popover: null });
            await pin();
            await page.locator('#outside').click();
            expect(await shown(page, 'inner')).toMatchObject({ popover: null });
            await pin();
            await click(page, 'plain');
            expect(await shown(page, 'inner')).toMatchObject({ popover: null });
        });

        test('検索が開いた吹き出しは、検索バーのボタンと切り替えを押しても閉じない @shadow-root', async ({ page }) => {
            await draw(page, mode);
            await hover(page, 'inner');
            await page.keyboard.press(OPEN);
            await page.keyboard.type('控え');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '1 / 1', popover: '決済の控え' });
            await click(page, 'inner', '.mdag-search-button');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ popover: '決済の控え', focus: 'mdag-search-input' });
            await click(page, 'inner', '.mdag-search-item');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ popover: '決済の控え', focus: 'mdag-search-input' });
        });

        test('ほかの入力欄にフォーカスがあるときは、カーソルが図の上にあっても ⌘F を受けない @shadow-root', async ({ page }) => {
            await draw(page, mode);
            await hover(page, 'inner');
            for (const focus of [() => page.locator('#outside').focus(), () => focusInner(page, '.beside')]) {
                await focus();
                await page.keyboard.press(OPEN);
                expect(await taken(page)).toBe(false);
                expect([(await shown(page, 'inner')).open, (await shown(page, 'plain')).open]).toEqual([false, false]);
            }
        });

        test('⌘F は、カーソルが上にある図だけが受ける @shadow-root', async ({ page }) => {
            await draw(page, mode);
            await hover(page, 'plain');
            await page.keyboard.press(OPEN);
            expect([(await shown(page, 'plain')).open, (await shown(page, 'inner')).open]).toEqual([true, false]);
            await page.keyboard.press('Escape');
            expect((await shown(page, 'plain')).open).toBe(false);
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await hover(page, 'inner');
            await page.keyboard.press(OPEN);
            expect([(await shown(page, 'plain')).open, (await shown(page, 'inner')).open]).toEqual([false, true]);
        });

        test('カーソルが、Shadow DOM の中の図の外へ出たら ⌘F を受けない @shadow-root', async ({ page }) => {
            await draw(page, mode);
            await hover(page, 'inner');
            await page.mouse.move(5, 690);
            await page.keyboard.press(OPEN);
            expect(await taken(page)).toBe(false);
            expect((await shown(page, 'inner')).open).toBe(false);
        });

        test('普通の所に描いてから Shadow DOM の中へ移した図でも、⌘F で開き、Esc で閉じる @shadow-root', async ({ page }) => {
            await draw(page, mode, { movedIn: true });
            await hover(page, 'inner');
            await page.keyboard.press(OPEN);
            await page.keyboard.type('決済');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ open: true, count: '1 / 2' });
            await page.keyboard.press('Escape');
            await expect.poll(() => shown(page, 'inner')).toMatchObject({ open: false, focus: 'root' });
        });
    });
}

test('open の Shadow DOM の中で、検索の行を押してから離すまでに行が並び直しても、押した行の一致へ移る @shadow-root', async ({ page }) => {
    const listed = (...names: string[]): string => `# 計画\n${names.map((name) => `- ${name}\n`).join('')}`;
    await draw(page, 'open', { source: listed('決済 A', '決済 B', '決済 C') });
    await hover(page, 'inner');
    await page.keyboard.press(OPEN);
    await page.keyboard.type('決済');
    await expect.poll(() => shown(page, 'inner')).toMatchObject({ count: '1 / 3' });
    await page.mouse.move(...(await spot(page, 'inner', '.mdag-search-item:nth-child(2)')));
    await page.mouse.down();
    await page.evaluate((next) => void (window as unknown as ShadowWindow).figures.inner.diagram.update(next), listed('決済 新', '決済 A', '決済 B', '決済 C'));
    await frames(page);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => (window as unknown as ShadowWindow).figures.inner.root.querySelector('.mdag-node[data-search-current] .mdag-content')?.textContent)).toBe('決済 B');
});
