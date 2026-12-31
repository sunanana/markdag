// 矢印キーにかかわる図の状態を、マウスとキーで起こす部品。状態ごとに同じ操作をして、起きることを見るテストが使う。
// ビルドした配布物の図で動かす。先に npm run build。
// 途中を見る状態は、時間で待たずに作る: 反応は進む速さをほぼ 0 にして留め (一時停止にすると、図の側からは終わった動きと同じに見える)、
// 配置の動きはページの時計を止めて、テストが進める
import { expect, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { EditorOptions, MarkdagEditor } from '../src/editor';

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
export type StateWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
    // 新しく始まる反応を留めるか
    isHeld: boolean;
    // 始まった反応のノードの名前 (始まった順)
    started: string[];
    reactions(): Animation[];
    // 最後の keydown で、ブラウザの既定の動きを止めたか
    isDefaultPrevented: boolean | null;
};

// 図に見えているもの
export interface Look {
    // 選んでいるノードの名前 (2 つ以上は + でつなぐ。名前が空なら「(空)」)。ノードでなければ none、group、edge
    selection: string;
    hasMenu: boolean;
    // moving は 6px の動きの途中、light は辺が光っている途中
    reaction: 'none' | 'moving' | 'light';
    folded: string[];
    transform: { x: number; y: number; k: number };
    // 図の要素がなければ (片付けたあと) none
    mode: 'edit' | 'view' | 'none';
    isDragging: boolean;
    // 合流させる先を選ぶ途中か
    isJoining: boolean;
    hasNameInput: boolean;
    hasSearch: boolean;
    snackbar: string;
    source: string;
}

export interface State {
    // 動きを減らす設定にする
    isReduced?: boolean;
    // 始まった反応を留める
    isHeld?: boolean;
    // 配置の動きの途中で始める。時計は止まっている
    isMoving?: boolean;
    setup(page: Page): Promise<void>;
}

export const AREA = { width: 1400, height: 900 };
// 図の外でも、ノードの近くでもない所
export const BLANK = { x: 700, y: 30 };

export const documentOf = (direction?: 'TB', hearing = '聞き取り'): string =>
    [
        '---',
        'markdag:',
        ...(direction ? [`    direction: ${direction}`] : []),
        '    relations:',
        '        depends:',
        '            - 調査 --> 設計',
        '            - 実装 --> テスト',
        '    groups:',
        '        dev: { label: 開発, boundary: true }',
        '    tasks:',
        "        dim: { states: ['x'] }",
        '---',
        '# 企画',
        '## 調査',
        `- ${hearing}`,
        '- 競合の比較',
        '## 設計',
        '- 画面',
        '- API',
        '## 実装 %dev',
        '- [x] フロント',
        '- [ ] バック',
        '## テスト',
        '- 単体',
        '- 結合',
        '- ',
        '',
    ].join('\n');

// 外からの差し替えに使うドキュメント。上の図と、1 つのノードの名前だけが違う
export const REPLACED = documentOf(undefined, '聞き取りの準備');

export const evaluateEditor = <T>(page: Page, run: (editor: MarkdagEditor) => T): Promise<T> =>
    page.evaluate((code) => {
        const act = new Function('editor', `return (${code})(editor);`) as (editor: MarkdagEditor | undefined) => T;
        return act((window as unknown as StateWindow).editor);
    }, String(run));

export async function nodeId(page: Page, label: string): Promise<number> {
    const id = await page.evaluate((label) => (window as unknown as StateWindow).editor?.view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id, label);
    if (id === undefined) throw new Error(`「${label}」のノードがない`);
    return id;
}

// ノードの箱の真ん中 (画面の px)
export async function spotOf(page: Page, label: string): Promise<{ x: number; y: number }> {
    const box = await page.locator(`#a .mdag-node[data-id="${await nodeId(page, label)}"] .mdag-box`).boundingBox();
    if (!box) throw new Error(`「${label}」の箱がない`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export async function clickNode(page: Page, label: string, options: { shift?: boolean } = {}): Promise<void> {
    const { x, y } = await spotOf(page, label);
    if (options.shift) await page.keyboard.down('Shift');
    await page.mouse.click(x, y);
    if (options.shift) await page.keyboard.up('Shift');
}

// 枝を閉じる (マウスカーソルは動かさない)。ほかの枝は開く
export async function foldOnly(page: Page, ...labels: string[]): Promise<void> {
    const ids: number[] = [];
    for (const label of labels) ids.push(await nodeId(page, label));
    await page.evaluate((ids) => (window as unknown as StateWindow).editor?.view.setFolded(ids), ids);
}

// key を押したまま、続きの keydown を times 回にして届け、離す
export async function holdKey(page: Page, key: string, times: number): Promise<void> {
    for (let count = 0; count < times; count += 1) await page.keyboard.down(key);
    await page.keyboard.up(key);
}

export const look = (page: Page): Promise<Look> =>
    page.evaluate(() => {
        const target = window as unknown as StateWindow;
        const container = document.getElementById('a');
        const { editor } = target;
        if (!container || !editor) throw new Error('図がない');
        const selection = editor.getSelection();
        const nodes = editor.view.getDocument()?.parsed.nodes ?? [];
        const isShown = (selector: string): boolean => (container.querySelector(selector)?.getBoundingClientRect().width ?? 0) > 0;
        const hasFigure = container.querySelector('.mdag-node') !== null;
        return {
            selection: selection.kind === 'nodes' ? selection.nodes.map((node) => node.refText || '(空)').join('+') : selection.kind,
            hasMenu: isShown('.mdag-editor-bar'),
            reaction: container.querySelector('.mdag-edge-light') ? ('light' as const) : target.reactions().length > 0 ? ('moving' as const) : ('none' as const),
            folded: editor.view.getFolded().map((id) => nodes.find((node) => node.id === id)?.refText ?? `?${id}`),
            transform: editor.view.getTransform(),
            mode: hasFigure ? editor.getMode() : ('none' as const),
            isDragging: container.querySelector('.mdag-editor-ghost') !== null,
            isJoining: container.querySelector('.mdag-editor-hint')?.textContent.includes('合流させる先のノードをクリック') === true,
            hasNameInput: isShown('.mdag-editor-name-input'),
            hasSearch: isShown('.mdag-search'),
            snackbar: container.querySelector('.mdag-editor-snackbar')?.textContent ?? '',
            source: editor.getSource(),
        };
    });

// 状態を起こしたあとに始まった反応の、ノードの名前
export const startedReactions = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as StateWindow).started);

// 留めていた反応を、いつもの速さで進める
export const releaseReactions = (page: Page): Promise<void> =>
    page.evaluate(() => {
        const target = window as unknown as StateWindow;
        target.isHeld = false;
        for (const animation of target.reactions()) animation.playbackRate = 1;
    });

const isClockPaused = new WeakSet<Page>();

async function pauseClock(page: Page): Promise<void> {
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    isClockPaused.add(page);
}

// 図を開き、マウスカーソルを図の右下の隅に置いて、図にフォーカスを移す
export async function mountFigure(page: Page, source: string, options: Pick<EditorOptions, 'animate' | 'diffFrom' | 'mode'> = {}): Promise<void> {
    if (isClockPaused.delete(page)) await page.clock.resume();
    await page.setViewportSize(AREA);
    await page.mouse.move(AREA.width - 5, AREA.height - 5);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, area, options }) => {
            const target = window as unknown as StateWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            Object.assign(container.style, { width: `${area.width}px`, height: `${area.height}px` });
            document.getElementById('b')?.remove();
            Object.assign(target, { isHeld: false, started: [], isDefaultPrevented: null });
            document.addEventListener('keydown', (event) => void setTimeout(() => (target.isDefaultPrevented = event.defaultPrevented)), { capture: true });
            // 図とエディタの動きのうち、translate を 1 回だけ動かすものと、光る辺の明るさ
            const isReaction = ({ effect }: Animation): boolean =>
                effect instanceof KeyframeEffect &&
                effect.getComputedTiming().iterations === 1 &&
                (effect.target?.classList.contains('mdag-edge-light') === true || effect.getKeyframes().some((frame) => 'translate' in frame));
            target.reactions = () => document.getAnimations().filter(isReaction);
            const { animate } = Element.prototype;
            Element.prototype.animate = function (...args) {
                const animation = animate.apply(this, args);
                if (!isReaction(animation)) return animation;
                if (target.isHeld) animation.playbackRate = 1e-6;
                const node = this.classList.contains('mdag-edge-light') ? this.parentElement : this;
                if (node instanceof HTMLElement && node.classList.contains('mdag-node')) {
                    target.started.push(target.editor?.view.getDocument()?.parsed.nodes.find(({ id }) => id === Number(node.dataset.id))?.refText ?? '');
                }
                return animation;
            };
            target.editor = target.editorHarness.editor.mountEditor(container, source, { mode: 'edit', animate: false, ...options });
            container.focus();
        },
        { source, area: AREA, options },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
}

// 配置の動きが終わっているか
export const isSettled = (page: Page): Promise<boolean> =>
    evaluateEditor(page, ({ view }) => {
        const goals = view.nodeRects(undefined, { settled: true });
        return [...view.nodeRects()].every(([id, rect]) => Math.hypot(rect.x - (goals.get(id)?.x ?? 0), rect.y - (goals.get(id)?.y ?? 0)) < 0.01);
    });

// 動きのある図で バック を選び、設計 の枝を閉じる動きの初めで時計を止める
async function selectWhileMoving(page: Page): Promise<void> {
    await clickNode(page, 'バック');
    await expect.poll(() => isSettled(page), '初めの配置が終わる').toBe(true);
    await pauseClock(page);
    await foldOnly(page, '設計');
}

// 図の状態。左から右の図で、縦に 企画 の子 4 つ、その右に孫が並ぶ。バック は下に行き先がなく、上に フロント がある
export const STATES = {
    何も選んでいない: {
        // バック の上にカーソルを置いてから選択を外す
        setup: async (page) => {
            const { x, y } = await spotOf(page, 'バック');
            await page.mouse.move(x, y);
            await page.keyboard.press('Escape');
        },
    },
    '1 つ選んでいる': { setup: (page) => clickNode(page, 'バック') },
    '2 つ選んでいる': {
        setup: async (page) => {
            await clickNode(page, '競合の比較');
            await clickNode(page, 'バック', { shift: true });
        },
    },
    グループを選んでいる: {
        setup: async (page) => {
            const box = await page.locator('#a .mdag-frames text').first().boundingBox();
            if (!box) throw new Error('グループの名前がない');
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        },
    },
    線を選んでいる: {
        // 調査 から 設計 への矢印の、矢印の先の近く
        setup: async (page) => {
            const spot = await page.evaluate(() => {
                const path = [...document.querySelectorAll<SVGPathElement>('#a path.mdag-edge')].find((item) => item.dataset.key?.startsWith('tree') !== true);
                const matrix = path?.getScreenCTM();
                if (!path || !matrix) throw new Error('relations の線がない');
                const { x, y } = path.getPointAtLength(path.getTotalLength() * 0.6).matrixTransform(matrix);
                return { x, y };
            });
            await page.mouse.click(spot.x, spot.y);
        },
    },
    図の外のノードを選んでいる: {
        setup: async (page) => {
            await clickNode(page, 'バック');
            const { y } = await spotOf(page, 'バック');
            await page.evaluate((by) => (window as unknown as StateWindow).editor?.view.panBy(0, by), AREA.height + 30 - y);
        },
    },
    閉じた枝のノードを選んでいる: {
        setup: async (page) => {
            await foldOnly(page, '実装');
            await clickNode(page, '実装');
        },
    },
    '閉じた枝のノードを選んでいて、子の側に何もない': {
        setup: async (page) => {
            await foldOnly(page, '調査', '設計', '実装', 'テスト');
            await clickNode(page, 'テスト');
        },
    },
    薄くしたノードを選んでいる: {
        // フロント は初めから完了のタスク。バック も完了にして薄くする
        setup: async (page) => {
            await clickNode(page, 'バック');
            await page.keyboard.press(' ');
        },
    },
    名前が空の項目を選んでいる: {
        setup: async (page) => {
            await clickNode(page, '結合');
            await page.keyboard.press('ArrowDown');
        },
    },
    反応の途中: {
        isHeld: true,
        setup: async (page) => {
            await clickNode(page, 'バック');
            await page.keyboard.press('ArrowDown');
        },
    },
    押し続けの途中: {
        isHeld: true,
        // フロント から押し続けて バック に着き、反応が 1 回出た。キーは離していない
        setup: async (page) => {
            await clickNode(page, 'フロント');
            await page.keyboard.down('ArrowDown');
            await page.keyboard.down('ArrowDown');
        },
    },
    ドラッグの途中: {
        setup: async (page) => {
            const { x, y } = await spotOf(page, 'バック');
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + 30, y + 60, { steps: 3 });
        },
    },
    配置の動きの途中: { isMoving: true, setup: selectWhileMoving },
    反応を待っている: {
        isMoving: true,
        setup: async (page) => {
            await selectWhileMoving(page);
            await page.keyboard.press('ArrowDown');
        },
    },
    メニューを隠している: {
        // カーソルは バック の上に置いたまま、矢印キーで フロント へ行って戻る
        setup: async (page) => {
            await clickNode(page, 'バック');
            await page.keyboard.press('ArrowUp');
            await page.keyboard.press('ArrowDown');
        },
    },
    動きを減らす設定: { isReduced: true, setup: (page) => clickNode(page, 'バック') },
    来た道がある: {
        // バック から 実装 に来た
        setup: async (page) => {
            await clickNode(page, 'バック');
            await page.keyboard.press('ArrowLeft');
        },
    },
    辺が光っている途中: {
        isReduced: true,
        isHeld: true,
        setup: async (page) => {
            await clickNode(page, 'バック');
            await page.keyboard.press('ArrowDown');
        },
    },
} satisfies Record<string, State>;
export type StateName = keyof typeof STATES;

// 図を開いて状態を起こす。始まった反応の記録は空にしておく。before は、図を開いてから状態を起こすまでの間にすること
export async function enter(page: Page, name: StateName, { before, ...options }: { mode?: EditorOptions['mode']; before?: (page: Page) => Promise<void> } = {}): Promise<void> {
    const state: State = STATES[name];
    await page.emulateMedia({ reducedMotion: state.isReduced ? 'reduce' : 'no-preference' });
    if (state.isMoving) await page.clock.install();
    await mountFigure(page, documentOf(), { animate: state.isMoving ?? false, ...options });
    await page.evaluate((isHeld) => ((window as unknown as StateWindow).isHeld = isHeld), state.isHeld ?? false);
    await before?.(page);
    await state.setup(page);
    await page.evaluate(() => ((window as unknown as StateWindow).started = []));
}
