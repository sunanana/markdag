// パンを速くする変更 (外の層と図の層の 2 段、図の層の地、引いた倍率のズームの LoD) のレビューで確かめた指摘の回帰テスト。
// 受け入れの例 (testdata/acceptance/pan-zoom-perf/) とは別に、直した挙動だけを確かめる。
// - 図の層の地 (.mdag-ground) は、図の層の中に描く文字 (ノード、枠のラベルとロゴ、ノード番号、線の束ねの数) を全部覆う。
//   地は図の地と同じ色なので、地の色が不透明なら、地のある絵とない絵は同じ (合成の層を使う描き方では、地は層の中の文字の描かれ方を
//   変える。それが地の役目なので、地の色が見えないことは、合成の層を切った描き方で確かめる)
// - LoD を使い始めても、箱の中でフォーカスを持つ要素 (リンク、詳細の印のボタン) からフォーカスを外さない (blur も focusout も起こさない)。
//   LoD の間の絵は、フォーカスがあってもなくても同じ (フォーカスのある箱の中身も見えない)。GUI 編集のモードでも同じ
// 閲覧の図は開発サーバの入口 (e2e/harness.html)、GUI 編集は配布物の markdag/editor (e2e/editor-harness.html。先に npm run build) で描く
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { Harness } from './harness';
import type { MarkdagDiagram, ViewTransform } from '../src/index';
import type { MarkdagEditor } from '../src/editor';

type TestWindow = Window & {
    harness: Harness;
    editorHarness: EditorHarness;
    diagram?: MarkdagDiagram;
    editor?: MarkdagEditor;
    // 閲覧の図か GUI 編集の図の view (開いた方)
    view?: MarkdagDiagram['view'];
    // フォーカスが外れた出来事の数 (watchFocus が数える)
    focusLost?: { blur: number; focusout: number };
    // LoD を外すタイマーを止めている間に、図が掛けたタイマー (holdLod が預かる)
    heldLod?: Array<() => void> | null;
};

// 枠のあるグループ (ラベルとロゴの絵文字)、ノード番号、閉じた枝に寄せて束ねた関係の線 (下ごしらえ → 公開 の ×2 の数) を持つ文書。
// 枠は図の左上の端にあり、ラベルの行はいちばん上のノードより上に、ノード番号は左の列のノードより左に出る
const FRAMED = [
    '---',
    'markdag:',
    '    icons:',
    '        fire: "🔥"',
    '    groups:',
    '        g1:',
    '            label: 設計のグループ',
    '            color: "#3366cc"',
    '            boundary: true',
    '            icon: fire',
    '    relations:',
    '        depends:',
    '            - 部品 A --> 公開',
    '            - 部品 B --> 公開',
    '---',
    '',
    '# 設計 %g1',
    '',
    '## 画面',
    '',
    '## API',
    '',
    '# 実装',
    '',
    '## 下ごしらえ <!-- markdag: fold -->',
    '',
    '- 部品 A',
    '- 部品 B',
    '',
    '## 公開',
    '',
].join('\n');

// 箱の中にフォーカスを持てる要素がある文書: 名前のリンク (Linked) と、詳細の印のボタン (詳細を押して出す Child)
const FOCUSABLE = ['---', 'markdag:', '    details:', '        display: click', '---', '', '# Root', '', '## [link](https://example.com/) Linked', '', '- Child', '  > details text', ''].join('\n');

// LoD を使わない倍率に置き、ズームの操作で LoD を使う倍率まで引く。倍率は画面の画素の大きさで割る (詳細の文字の高さが、画面の画素で
// 13 x 0.7 = 9.1 から、zoomBy では 13 x 0.56 = 7.3、ホイール (120) では 13 x 0.59 = 7.7 になる)
const BEFORE_LOD: ViewTransform = { x: 40.5, y: 30.25, k: 0.7 };
const LOD_FACTOR = 0.8;
const ZOOM_POINT = { x: 300, y: 200 };

async function openView(page: Page, markdown: string, options: Record<string, unknown> = {}): Promise<void> {
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
    await page.evaluate(
        ({ markdown, options }) => {
            const target = window as unknown as TestWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            target.diagram = target.harness.markdag.render(container, markdown, { animate: false, ...options });
            target.view = target.diagram.view;
        },
        { markdown, options },
    );
    await settle(page);
}

async function openEditor(page: Page, markdown: string): Promise<void> {
    if (!existsSync(resolve('dist/editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate((markdown) => {
        const target = window as unknown as TestWindow;
        const container = document.getElementById('a');
        if (!container) throw new Error('#a がない');
        target.editor = target.editorHarness.editor.mountEditor(container, markdown, { mode: 'edit', animate: false });
        target.view = target.editor.view;
    }, markdown);
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await settle(page);
}

// 描画の数コマと少しの時間を待つ
async function settle(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));
}

const lodShown = (page: Page): Promise<boolean> => page.evaluate(() => document.querySelector('#a')?.hasAttribute('data-lod') ?? false);

// ---- 地 ----

interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

interface GroundShape {
    ground: Box;
    texts: Array<{ what: string; box: Box }>;
    // 図の倍率 (図の 1px が画面の上で何 px か)
    k: number;
}

// 地の矩形と、図の層の中の文字の矩形 (画面の座標)。大きさのない要素 (描いていないもの) は除く
async function groundAndTexts(page: Page): Promise<GroundShape> {
    return page.evaluate(() => {
        const boxOf = (element: Element): { left: number; top: number; right: number; bottom: number } => {
            const { left, top, right, bottom } = element.getBoundingClientRect();
            return { left, top, right, bottom };
        };
        const ground = document.querySelector('#a .mdag-ground');
        if (!ground) throw new Error('地がない');
        const selectors = ['.mdag-box', '.mdag-frame-label', '.mdag-frame-icon', '.mdag-id', '.mdag-edge-badge'];
        const texts = selectors.flatMap((selector) =>
            [...document.querySelectorAll(`#a .mdag-canvas ${selector}`)]
                .filter((element) => {
                    const rect = element.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0 && (element.textContent ?? '').trim() !== '';
                })
                .map((element) => ({ what: `${selector} ${(element.textContent ?? '').trim().slice(0, 20)}`, box: boxOf(element) })),
        );
        return { ground: boxOf(ground), texts, k: (window as unknown as TestWindow).view!.getTransform().k };
    });
}

// 地の外にはみ出した文字。地の位置はレイアウトの最小単位 (Firefox は 1/60 px、Chromium は 1/64 px) に丸められるので、
// その 1 つ分 (画面の上では倍率を掛けた長さ) と、浮動小数の誤差 0.01px までは許す
function outsideGround({ ground, texts, k }: GroundShape): string[] {
    const slack = 0.01 + k / 60;
    return texts
        .filter(({ box }) => box.left < ground.left - slack || box.top < ground.top - slack || box.right > ground.right + slack || box.bottom > ground.bottom + slack)
        .map(({ what, box }) => `${what}: (${box.left}, ${box.top})-(${box.right}, ${box.bottom}) が地 (${ground.left}, ${ground.top})-(${ground.right}, ${ground.bottom}) の外`);
}

test.describe('図の層の地は、図の層の中の文字を全部覆う', () => {
    const TRANSFORMS: Array<[string, ViewTransform | null]> = [
        ['全体表示', null],
        ['倍率 1 の端数の位置', { x: 60.25, y: 80.5, k: 1 }],
        ['引いた倍率', { x: 120.3, y: 90.7, k: 0.5 }],
    ];

    for (const [name, transform] of TRANSFORMS) {
        test(`枠のラベルとロゴ、ノード番号、線の束ねの数が地の中にある (${name})`, async ({ page }) => {
            const errors: string[] = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await openView(page, FRAMED, { showIds: true });
            if (transform) await page.evaluate((transform) => (window as unknown as TestWindow).view!.setTransform(transform), transform);
            await settle(page);
            const shape = await groundAndTexts(page);
            // 確かめる相手がそろっていること (枠のラベル、ロゴ、ノード番号、束ねの数)
            for (const selector of ['.mdag-frame-label', '.mdag-frame-icon', '.mdag-id', '.mdag-edge-badge']) {
                expect(shape.texts.some(({ what }) => what.startsWith(`${selector} `)), selector).toBe(true);
            }
            expect(outsideGround(shape)).toEqual([]);
            expect(errors).toEqual([]);
        });
    }

    test('ノード番号を出し入れすると、地は番号の分だけ広がり、戻る', async ({ page }) => {
        await openView(page, FRAMED);
        const ground = async (): Promise<Box> => (await groundAndTexts(page)).ground;
        const without = await ground();
        await page.evaluate(() => (window as unknown as TestWindow).view!.setOptions({ showIds: true }));
        await settle(page);
        const shape = await groundAndTexts(page);
        expect(outsideGround(shape)).toEqual([]);
        expect(shape.ground.left).toBeLessThan(without.left);
        await page.evaluate(() => (window as unknown as TestWindow).view!.setOptions({ showIds: false }));
        await settle(page);
        expect(await ground()).toEqual(without);
    });

    test('地の色が不透明なら、地のある絵と地を消した絵は同じ (枠のラベル、ノード番号、線の束ねの数のある所も。合成の層を切った描き方)', async ({ page }) => {
        await openView(page, FRAMED, { showIds: true });
        // 外の層の合成の層を切る (受け入れの道具の e2e-safari/no-composite.css と同じ指定)
        await page.addStyleTag({ content: '.mdag-pan { will-change: auto !important; }' });
        await page.evaluate(() => (window as unknown as TestWindow).view!.setTransform({ x: 60.25, y: 80.5, k: 1 }));
        await settle(page);
        const clip = { x: 0, y: 0, width: 1000, height: 600 };
        const shown = await page.screenshot({ clip });
        await page.addStyleTag({ content: '.mdag-ground { visibility: hidden !important; }' });
        await settle(page);
        const hidden = await page.screenshot({ clip });
        expect(shown.equals(hidden)).toBe(true);
    });
});

// ---- LoD とフォーカス ----

// フォーカスが外れた出来事を数え始める (文書の全体で、捕まえる段階で数える)
async function watchFocus(page: Page): Promise<void> {
    await page.evaluate(() => {
        const target = window as unknown as TestWindow;
        const lost = { blur: 0, focusout: 0 };
        target.focusLost = lost;
        document.addEventListener('blur', () => (lost.blur += 1), true);
        document.addEventListener('focusout', () => (lost.focusout += 1), true);
    });
}

const focusLost = (page: Page): Promise<{ blur: number; focusout: number }> => page.evaluate(() => ({ ...(window as unknown as TestWindow).focusLost! }));

// フォーカスを持つ要素と、その中央を押すと何が受けるか。LoD の間に見えないことは、絵を撮って確かめる (LoD の間の絵の試験)
async function focusState(page: Page): Promise<{ active: string; hit: string }> {
    return page.evaluate(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return { active: String(active?.nodeName), hit: '' };
        const rect = active.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return { active: `${active.nodeName}.${active.className}`, hit: hit ? `${hit.nodeName}.${hit.getAttribute('class')}` : '' };
    });
}

// LoD を外すタイマー (図が LoD を使っている間、倍率が変わるたびに掛け直す 200ms) を預かって、LoD を使ったままにする。
// LoD の間の様子を読む前と絵を撮る間に、LoD が外れないようにするため (頁との往復が 200ms を超えても試験が揺れない)。
// 預かる間に掛かった 200ms のタイマーは全部預かり、releaseLod で掛かった順に走らせる (LoD を外すタイマーは何度走っても同じ)
async function holdLod(page: Page): Promise<void> {
    await page.evaluate(() => {
        const target = window as unknown as TestWindow;
        const real = window.setTimeout;
        target.heldLod = [];
        window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
            if (delay === 200 && target.heldLod && typeof handler === 'function') {
                target.heldLod.push(handler as () => void);
                return 0;
            }
            return (real as (...args: unknown[]) => number).call(window, handler, delay, ...rest);
        }) as typeof window.setTimeout;
        (target as unknown as { releaseTimer: () => void }).releaseTimer = () => {
            window.setTimeout = real;
        };
    });
}

async function releaseLod(page: Page): Promise<void> {
    await page.evaluate(() => {
        const target = window as unknown as TestWindow & { releaseTimer: () => void };
        const held = target.heldLod ?? [];
        target.heldLod = null;
        target.releaseTimer();
        for (const handler of held) handler();
    });
}

const zoomIntoLod = (page: Page): Promise<void> =>
    page.evaluate(({ factor, point }) => (window as unknown as TestWindow).view!.zoomBy(factor, point), { factor: LOD_FACTOR, point: ZOOM_POINT });

const placeBeforeLod = (page: Page): Promise<void> =>
    page.evaluate(({ x, y, k }) => (window as unknown as TestWindow).view!.setTransform({ x, y, k: k / window.devicePixelRatio }), BEFORE_LOD);

const focusIn = (page: Page, selector: string): Promise<void> =>
    page.evaluate((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) throw new Error(`${selector} がない`);
        element.focus({ preventScroll: true });
    }, selector);

const LINK = '#a .mdag-node .mdag-box a[href]';
const NOTE_MARK = '#a .mdag-node .mdag-box button.mdag-note-mark';

test.describe('LoD を使い始めても、箱の中でフォーカスを持つ要素からフォーカスを外さない', () => {
    for (const [name, selector] of [
        ['名前のリンク', LINK],
        ['詳細の印のボタン', NOTE_MARK],
    ] as const) {
        for (const how of ['zoomBy', 'ホイール'] as const) {
            test(`閲覧の図: ${name}にフォーカスがあるまま、${how}で LoD に入って出る`, async ({ page }) => {
                const errors: string[] = [];
                page.on('pageerror', (error) => errors.push(error.message));
                await openView(page, FOCUSABLE);
                await placeBeforeLod(page);
                await settle(page);
                await focusIn(page, selector);
                await watchFocus(page);
                const before = await focusState(page);
                expect(before.hit, 'LoD の前の押下はその要素が受ける').toMatch(/^(A|BUTTON)\./);

                await holdLod(page);
                if (how === 'zoomBy') await zoomIntoLod(page);
                else {
                    await page.mouse.move(ZOOM_POINT.x, ZOOM_POINT.y);
                    await page.mouse.wheel(0, 120);
                }
                await expect.poll(() => lodShown(page), 'LoD を使い始める').toBe(true);
                await settle(page);
                const during = await focusState(page);
                expect(during.active, 'LoD の間もフォーカスは同じ要素').toBe(before.active);
                expect(during.hit, 'LoD の間の押下は箱が受ける').toMatch(/mdag-box/);
                expect(await focusLost(page)).toEqual({ blur: 0, focusout: 0 });

                // ズームが止まったときと同じく、LoD を外すタイマーを走らせる
                await releaseLod(page);
                expect(await lodShown(page), 'LoD を外す').toBe(false);
                await settle(page);
                const after = await focusState(page);
                expect(after.active).toBe(before.active);
                expect(after.hit, 'LoD のあとはまたその要素が押下を受ける').toBe(before.hit);
                expect(await focusLost(page)).toEqual({ blur: 0, focusout: 0 });
                expect(errors).toEqual([]);
            });
        }
    }

    // LoD を使う倍率までズームして、LoD を使ったままの絵を撮る。focus があれば、ズームの前にその要素へフォーカスを移す
    async function shotInLod(page: Page, focus: string | null): Promise<Buffer> {
        await placeBeforeLod(page);
        await settle(page);
        if (focus) await focusIn(page, focus);
        await settle(page);
        await holdLod(page);
        await zoomIntoLod(page);
        expect(await lodShown(page)).toBe(true);
        if (focus) expect((await focusState(page)).active, `${focus} にフォーカスがある`).toMatch(/^(A|BUTTON)\./);
        await settle(page);
        const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 1000, height: 600 } });
        await releaseLod(page);
        expect(await lodShown(page)).toBe(false);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        return shot;
    }

    test('閲覧の図: LoD の間の絵は、箱の中にフォーカスがあってもなくても同じ', async ({ page }) => {
        await openView(page, FOCUSABLE);
        const plain = await shotInLod(page, null);
        expect((await shotInLod(page, LINK)).equals(plain), '名前のリンクにフォーカス').toBe(true);
        expect((await shotInLod(page, NOTE_MARK)).equals(plain), '詳細の印のボタンにフォーカス').toBe(true);
    });

    test('@editor GUI 編集: LoD の間の絵は、箱の中の詳細の印のボタンにフォーカスがあってもなくても同じ', async ({ page }) => {
        await openEditor(page, FOCUSABLE);
        const plain = await shotInLod(page, null);
        expect((await shotInLod(page, NOTE_MARK)).equals(plain), '詳細の印のボタンにフォーカス').toBe(true);
    });

    test('@editor GUI 編集: 名前の入力と、箱の中の詳細の印のボタンからフォーカスを外さず、名前の入力は LoD の間に決まらない', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await openEditor(page, FOCUSABLE);
        const source = await page.evaluate(() => (window as unknown as TestWindow).editor!.getSource());

        // 名前の入力 (図に重ねた入力欄) を開いて書きかけにする
        await placeBeforeLod(page);
        await settle(page);
        const child = page.locator('#a .mdag-node .mdag-box').filter({ hasText: 'Child' });
        await child.click();
        await page.keyboard.press('Enter');
        const input = page.locator('#a .mdag-editor-name-input[data-for="node"]');
        await expect(input).toBeFocused();
        await page.keyboard.press('ControlOrMeta+KeyA');
        await page.keyboard.type('Renamed');
        await watchFocus(page);
        await holdLod(page);
        await zoomIntoLod(page);
        expect(await lodShown(page)).toBe(true);
        await settle(page);
        await expect(input).toBeFocused();
        await releaseLod(page);
        expect(await lodShown(page)).toBe(false);
        await settle(page);
        await expect(input).toBeFocused();
        await expect(input).toHaveValue('Renamed');
        expect(await focusLost(page)).toEqual({ blur: 0, focusout: 0 });
        expect(await page.evaluate(() => (window as unknown as TestWindow).editor!.getSource()), 'LoD の間に名前を決めない').toBe(source);
        await page.keyboard.press('Escape');
        await expect(input).toBeHidden();

        // 箱の中の詳細の印のボタン
        await placeBeforeLod(page);
        await settle(page);
        await focusIn(page, NOTE_MARK);
        await watchFocus(page);
        const before = await focusState(page);
        await holdLod(page);
        await zoomIntoLod(page);
        expect(await lodShown(page)).toBe(true);
        await settle(page);
        const during = await focusState(page);
        expect(during.active).toBe(before.active);
        expect(during.hit, 'LoD の間の押下は箱が受ける').toMatch(/mdag-box/);
        expect(await focusLost(page)).toEqual({ blur: 0, focusout: 0 });
        await releaseLod(page);
        expect(await lodShown(page)).toBe(false);
        await settle(page);
        expect((await focusState(page)).active).toBe(before.active);
        expect(await focusLost(page)).toEqual({ blur: 0, focusout: 0 });
        expect(await page.evaluate(() => (window as unknown as TestWindow).editor!.getSource())).toBe(source);
        expect(errors).toEqual([]);
    });
});
