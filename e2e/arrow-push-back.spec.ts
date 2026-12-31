// GUI 編集の矢印キーで、行き先がないときの反応。選んだノードと、それに付いている部品が、押した向きへ画面の 6px 動いて元の位置へ戻る。
// 動きを減らす設定のときは、何も動かず、選択の枠の押した側の辺が光って消える。
// ビルドした配布物の図で、キーを押して画面の箱を測る。先に npm run build。
// 動きの途中は、時間で待たずに見る: 反応の動きを作った所で、決めた時刻に留める (進む速さをほぼ 0 にする。一時停止にすると、図の側からは終わった動きと
// 同じに見える)。配置の動きは、ページの時計を偽にして進める
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { EditorOptions, MarkdagEditor } from '../src/editor';

type PushWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
    // 新しく始まる反応を留める時刻 (ms)。null なら留めない
    holdAt: number | null;
    // 始まった反応 (始まった順)。moving は、始まったときに図が配置の動きの途中だったか、finished は、途中でやめずに終わりまで動いたか
    pushes: Array<{ label: string; moving: boolean; finished: boolean }>;
    // アプリの受け口が呼ばれた記録
    heard: string[];
    reactions(): Animation[];
};
type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
type Places = Record<string, [x: number, y: number, width: number, height: number]>;

const AREA = { width: 1400, height: 1000 };
// いちばん遠い所に着く時刻 (ms) と、そのときの画面の px
const FARTHEST = 84;
const DISTANCE = 6;
const STEP: Record<ArrowKey, [x: number, y: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 左から右。企画 は左の端、聞き取り は上の端、単体 は右の端、バック は下の端
const LR = md([
    '---',
    'markdag:',
    '    relations:',
    '        depends:',
    '            - 調査 --> 設計',
    '            - 実装 --> テスト',
    '    groups:',
    '        dev: { label: 開発, boundary: true }',
    '---',
    '# 企画',
    '## 調査',
    '- 聞き取り',
    '- 競合の比較',
    '## 設計',
    '- 画面',
    '- API',
    '## 実装 %dev',
    '- フロント',
    '- バック',
    '    > 下請けに出す分を先に決める',
    '## テスト',
    '- 単体',
    '- 結合',
]);
const TB = md(['---', 'markdag:', '    direction: TB', '---', '# 新機能', '## 設計', '### 画面', '### API', '## 実装', '### [ ] 図']);

// 差分の図に使う。枠と矢印のない形
const DIFFED = md(['# 企画', '## 調査', '- 聞き取り', '- 競合の比較', '## 設計', '- 画面', '- API', '## 実装', '- フロント', '- バック', '## テスト', '- 単体', '- 結合']);

// 光る辺が明るくなりきった時刻 (ms)
const LIT = 100;

const FRAME_PARTS = ['子の +', '兄弟の +', '線を引く点の入れ物', '線を引く点'];

let errors: string[] = [];

test.beforeEach(({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
});
test.afterEach(() => {
    expect(errors, 'ページのエラー').toEqual([]);
});

async function frames(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

async function mount(page: Page, source: string, options: Pick<EditorOptions, 'animate' | 'diffFrom' | 'mode'> = {}): Promise<void> {
    await page.setViewportSize(AREA);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, area, options }) => {
            const target = window as unknown as PushWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            container.style.width = `${area.width}px`;
            container.style.height = `${area.height}px`;
            target.holdAt = null;
            target.pushes = [];
            target.heard = [];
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
                if (target.holdAt !== null) {
                    animation.playbackRate = 1e-6;
                    animation.currentTime = target.holdAt;
                }
                const view = target.editor?.view;
                const node = this.classList.contains('mdag-edge-light') ? this.parentElement : this;
                if (view && node instanceof HTMLElement && node.classList.contains('mdag-node')) {
                    const id = Number(node.dataset.id);
                    const [now, goal] = [view.nodeRects([id]).get(id), view.nodeRects([id], { settled: true }).get(id)];
                    const push = {
                        label: view.getDocument()?.parsed.nodes.find((node) => node.id === id)?.refText ?? '',
                        moving: !now || !goal || Math.hypot(now.x - goal.x, now.y - goal.y) > 0.01,
                        finished: false,
                    };
                    target.pushes.push(push);
                    animation.addEventListener('finish', () => (push.finished = true));
                }
                return animation;
            };
            target.editor = target.editorHarness.editor.mountEditor(container, source, {
                mode: 'edit',
                animate: false,
                ...options,
                onChange: () => target.heard.push('change'),
                onSelectionChange: () => target.heard.push('selection'),
                onFoldChange: () => target.heard.push('fold'),
                onTransform: () => target.heard.push('transform'),
            });
        },
        { source, area: AREA, options },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await frames(page);
}

async function selected(page: Page): Promise<string> {
    return page.evaluate(() => {
        const selection = (window as unknown as PushWindow).editor!.getSelection();
        return selection.kind === 'nodes' ? selection.nodes.map((node) => node.refText).join() : selection.kind;
    });
}

// 画面に出ている、ノードと部品と線と枠の矩形 (画面の px)
async function places(page: Page): Promise<Places> {
    return page.evaluate(() => {
        const container = document.getElementById('a')!;
        const { view } = (window as unknown as PushWindow).editor!;
        const nodes = view.getDocument()?.parsed.nodes ?? [];
        const found: Places = {};
        const add = (name: string, element: Element): void => {
            if (!element.checkVisibility()) return;
            const { x, y, width, height } = element.getBoundingClientRect();
            let key = name;
            for (let count = 2; key in found; count += 1) key = `${name} ${count}`;
            found[key] = [x, y, width, height];
        };
        const labelOf = (element: Element | null): string => nodes.find((node) => String(node.id) === (element as HTMLElement | null)?.dataset.id)?.refText ?? '';
        for (const [name, selector] of [
            ['箱', '.mdag-node:not(.mdag-diff-ghost) > .mdag-box, .mdag-node:not(.mdag-diff-ghost) .mdag-box'],
            ['下線', '.mdag-underline'],
            ['丸', '.mdag-fold'],
        ] as const) {
            for (const element of container.querySelectorAll(selector)) {
                const owner = element.closest('[data-id]');
                if (owner) add(`${name} ${labelOf(owner)}`, element);
            }
        }
        for (const [name, selector] of [
            ['線', '.mdag-edges path'],
            ['枠', '.mdag-frames > *'],
            ['残像', '.mdag-diff-ghost'],
            ['増えた印', '.mdag-diff-pulses > div > div > *'],
            ['子の +', '[data-handle="child"]'],
            ['兄弟の +', '[data-handle="sibling"]'],
            ['線を引く点の入れ物', '.mdag-editor-handle-anchor'],
            ['線を引く点', '[data-handle="link"]'],
            ['全体から線を引く点', '[data-handle="join"]'],
            ['外枠', '.mdag-editor-selection-bounds'],
            ['チェック', '.mdag-editor-task-check'],
            ['コンテキストメニュー', '.mdag-editor-bar'],
            ['名前の入力', '.mdag-editor-name-input'],
            ['吹き出し', '.mdag-popover'],
            ['アプリの要素', '.app-overlay'],
            ['光る辺', '.mdag-edge-light'],
        ] as const) {
            for (const element of container.querySelectorAll(selector)) add(name, element);
        }
        return found;
    });
}

// 前から動いた部品と、動いた量 (小数の桁 digits より小さい差は数えない)。大きさが変わったものと、増えたか消えたものは名前だけを返す
function moves(before: Places, after: Places, digits = 2): Record<string, [number, number] | '変わった'> {
    const unit = 10 ** digits;
    const result: Record<string, [number, number] | '変わった'> = {};
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const [from, to] = [before[name], after[name]];
        if (!from || !to || Math.abs(from[2] - to[2]) > 1 / unit || Math.abs(from[3] - to[3]) > 1 / unit) {
            result[name] = '変わった';
            continue;
        }
        const [dx, dy] = [to[0] - from[0], to[1] - from[1]].map((value) => Math.round(value * unit) / unit + 0);
        if (dx !== 0 || dy !== 0) result[name] = [dx ?? 0, dy ?? 0];
    }
    return result;
}

const allMoved = (names: readonly string[], key: ArrowKey, distance = DISTANCE): Record<string, [number, number]> =>
    Object.fromEntries(names.map((name) => [name, [STEP[key][0] * distance + 0, STEP[key][1] * distance + 0]]));

async function centerOf(page: Page, label: string): Promise<{ x: number; y: number }> {
    const box = (await places(page))[`箱 ${label}`];
    if (!box) throw new Error(`「${label}」の箱がない`);
    return { x: box[0] + box[2] / 2, y: box[1] + box[3] / 2 };
}

// 選択を外してからノードを押して選び、マウスカーソルを図の右下の隅へ離す
async function choose(page: Page, ...labels: string[]): Promise<void> {
    await page.keyboard.press('Escape');
    await expect.poll(() => selected(page), 'Esc で選択を外した').toBe('none');
    for (const [index, label] of labels.entries()) {
        const { x, y } = await centerOf(page, label);
        if (index > 0) await page.keyboard.down('Shift');
        // 上のノードを選んでいると、その下に出る兄弟の + が箱の真ん中に重なるので、箱の左寄りを押す
        await page.mouse.click(index > 0 ? x - 25 : x, y);
        if (index > 0) await page.keyboard.up('Shift');
    }
    expect(await selected(page)).toBe(labels.join());
    await page.mouse.move(AREA.width - 5, AREA.height - 5);
    await expect(page.locator('#a .mdag-popover')).toBeHidden();
    await frames(page);
}

// ノードの中心が図の真ん中に来るように倍率を変えてから選ぶ
async function chooseAt(page: Page, label: string, k: number): Promise<void> {
    await page.evaluate(
        ({ label, k, area }) => {
            const { view } = (window as unknown as PushWindow).editor!;
            const id = view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id ?? 0;
            view.setTransform({ x: 0, y: 0, k });
            const rect = view.nodeRects([id]).get(id);
            if (!rect) throw new Error(`「${label}」の箱がない`);
            view.setTransform({ x: area.width / 2 - rect.x - rect.width / 2, y: area.height / 2 - rect.y - rect.height / 2, k });
        },
        { label, k, area: AREA },
    );
    await choose(page, label);
}

// 差分を表示した図で動いた部品。増えた印はいつも脈打っているので除く。描く細かさが変わると、ブラウザの測る値が 0.1px まで変わる
const movedParts = async (page: Page, before: Places): Promise<ReturnType<typeof moves>> =>
    Object.fromEntries(Object.entries(moves(before, await places(page), 1)).filter(([name]) => !name.startsWith('増えた印')));
// 差分を表示した図で、ノードと丸が自分で持つ倍率
const shareOf = (page: Page): Promise<number> => page.evaluate(() => Number(getComputedStyle(document.querySelector('#a .mdag-node')!).scale));
const hold = (page: Page, at: number | null): Promise<void> => page.evaluate((at) => void ((window as unknown as PushWindow).holdAt = at), at);
const pushes = (page: Page): Promise<PushWindow['pushes']> => page.evaluate(() => (window as unknown as PushWindow).pushes);
const running = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as PushWindow).reactions().length);
const heard = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as PushWindow).heard);

// 留めた反応を、いつもの速さで終わりまで進める
async function finish(page: Page): Promise<void> {
    await page.evaluate(() => {
        const target = window as unknown as PushWindow;
        target.holdAt = null;
        for (const animation of target.reactions()) animation.playbackRate = 1;
    });
    await expect.poll(() => running(page), '反応が終わる').toBe(0);
}

// 反応が終わるのを待ち、始まった反応の名前と、終わりまで動いたかを返す
async function settledPushes(page: Page): Promise<Array<[string, boolean]>> {
    await expect.poll(() => running(page), '反応が終わる').toBe(0);
    await frames(page);
    return (await pushes(page)).map(({ label, finished }) => [label, finished]);
}

// 動きのある図で、閉じた 実装 を開いた直後に → と ↓ で フロント、バック と動き、端の バック で行き先をなくす。ページの時計は止めておく
async function pushWhileMoving(page: Page): Promise<void> {
    await page.clock.install();
    await mount(page, LR, { animate: true });
    await page.evaluate(() => {
        const { view } = (window as unknown as PushWindow).editor!;
        view.setFolded((view.getDocument()?.parsed.nodes ?? []).filter((node) => node.refText === '実装').map((node) => node.id));
    });
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { view } = (window as unknown as PushWindow).editor!;
                const goals = view.nodeRects(undefined, { settled: true });
                return [...view.nodeRects()].every(([id, rect]) => Math.hypot(rect.x - (goals.get(id)?.x ?? 0), rect.y - (goals.get(id)?.y ?? 0)) < 0.01);
            }),
        )
        .toBe(true);
    await choose(page, '実装');
    await page.clock.pauseAt(Date.now() + 60_000);
    await page.evaluate(() => (window as unknown as PushWindow).editor!.view.setFolded([]));
    await page.keyboard.press('ArrowRight');
    expect(await selected(page)).toBe('フロント');
    await page.keyboard.press('ArrowDown');
    for (let count = 0; count < 3; count += 1) await page.keyboard.down('ArrowDown');
    expect(await selected(page)).toBe('バック');
    await page.clock.runFor(200);
    // 待っている間に届く押し続けの続きでは、取り消さない
    await page.keyboard.down('ArrowDown');
    expect(await pushes(page), '図が動いている間').toEqual([]);
}

const viewState = (page: Page): Promise<unknown> =>
    page.evaluate(() => {
        const editor = (window as unknown as PushWindow).editor!;
        return { selection: editor.getSelection(), folded: editor.view.getFolded(), transform: editor.view.getTransform(), source: editor.getSource() };
    });

test.describe('動き', () => {
    for (const k of [0.4, 1, 2]) {
        test(`@editor 倍率 ${k}: 4 つの向きとも、ノードと付いている部品だけが、押した向きへ画面の 6px 動き、終わると元の位置に戻る`, async ({ page }) => {
            for (const [source, label, key, names] of [
                // ルートには兄弟の + がない
                [LR, '企画', 'ArrowLeft', ['箱 企画', '下線 企画', '丸 企画', '子の +', '線を引く点の入れ物', '線を引く点', 'チェック']],
                [LR, '聞き取り', 'ArrowUp', ['箱 聞き取り', '下線 聞き取り', ...FRAME_PARTS, 'チェック']],
                [LR, '単体', 'ArrowRight', ['箱 単体', '下線 単体', ...FRAME_PARTS, 'チェック']],
                [LR, 'バック', 'ArrowDown', ['箱 バック', '下線 バック', ...FRAME_PARTS, 'チェック']],
                [TB, '新機能', 'ArrowUp', ['箱 新機能', '下線 新機能', '丸 新機能', '子の +', '線を引く点の入れ物', '線を引く点', 'チェック']],
                // タスクにはチェックを出さない
                [TB, '図', 'ArrowDown', ['箱 図', '下線 図', ...FRAME_PARTS]],
            ] as const) {
                await mount(page, source);
                await chooseAt(page, label, k);
                const before = await places(page);
                expect(Object.keys(before), '前提: 動かない部品も出ている').toEqual(expect.arrayContaining(['コンテキストメニュー', '線', '下線 設計', '丸 設計', ...(source === LR ? ['枠'] : [])]));
                await hold(page, FARTHEST);
                await page.keyboard.press(key);
                expect(moves(before, await places(page)), `「${label}」で ${key}`).toEqual(allMoved(names, key));
                await finish(page);
                expect(moves(before, await places(page)), `「${label}」で ${key} のあと`).toEqual({});
            }
        });
    }

    // 差分を表示した図は、倍率の一部をノードと丸が自分で持つ
    for (const k of [0.4, 0.7, 2]) {
        test(`@editor 差分を表示した図でも、倍率 ${k} で、付いている部品が全部そろって画面の 6px 動く`, async ({ page }) => {
            for (const [label, key, names] of [
                ['企画', 'ArrowLeft', ['箱 企画', '下線 企画', '丸 企画', '子の +', '線を引く点の入れ物', '線を引く点', 'チェック']],
                ['結合', 'ArrowDown', ['箱 結合', '下線 結合', ...FRAME_PARTS, 'チェック']],
            ] as const) {
                await mount(page, DIFFED, { diffFrom: DIFFED.replace('- API\n', '') });
                await chooseAt(page, label, k);
                await expect.poll(() => shareOf(page), '前提: 倍率の一部をノードが持つ').toBe(Math.min(1, k));
                const before = await places(page);
                await hold(page, FARTHEST);
                await page.keyboard.press(key);
                expect(await movedParts(page, before), `「${label}」で ${key}`).toEqual(allMoved(names, key));
                await finish(page);
            }
        });
    }

    test('@editor 差分を表示した図を縮めた直後 (描く細かさを合わせ直す前) に出しても、6px のまま動き、途中で位置が飛ばない', async ({ page }) => {
        await mount(page, DIFFED, { diffFrom: DIFFED.replace('- API\n', '') });
        await chooseAt(page, '結合', 1);
        await expect.poll(() => shareOf(page)).toBe(1);
        // 半分より小さくしないと、細かさは 0.2 秒あとに合わせ直される
        await page.evaluate(() => (window as unknown as PushWindow).editor!.view.zoomBy(0.6, { x: 700, y: 500 }));
        await frames(page);
        expect(await shareOf(page), '前提: まだ合わせ直していない').toBe(1);
        const before = await places(page);
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        const expected = allMoved(['箱 結合', '下線 結合', ...FRAME_PARTS, 'チェック'], 'ArrowDown');
        expect(await movedParts(page, before)).toEqual(expected);
        await expect.poll(() => shareOf(page), '細かさを合わせ直したあと').toBe(0.6);
        await frames(page);
        expect(await movedParts(page, before)).toEqual(expected);
    });

    test('@editor 0.24 秒の間に、0.084 秒で 6px まで動いて戻る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        const before = await places(page);
        await hold(page, 0);
        await page.keyboard.press('ArrowDown');
        const lengths = await page.evaluate(() => (window as unknown as PushWindow).reactions().map((animation) => animation.effect?.getComputedTiming().endTime));
        expect(new Set(lengths)).toEqual(new Set([240]));
        // 行きは cubic-bezier(0.2, 0.8, 0.3, 1)、戻りは cubic-bezier(0.4, 0, 0.3, 1)。値は 3 次のベジェ曲線の式を別に解いたもの
        for (const [at, distance] of [[0, 0], [21, 4.31], [42, 5.58], [84, 6], [120, 5.02], [162, 1.72], [200, 0.34], [239.9, 0]] as const) {
            await page.evaluate((at) => {
                for (const animation of (window as unknown as PushWindow).reactions()) animation.currentTime = at;
            }, at);
            const after = await places(page);
            for (const name of ['箱 バック', '下線 バック', '子の +']) expect((after[name]?.[1] ?? 0) - (before[name]?.[1] ?? 0), `${at}ms の ${name}`).toBeCloseTo(distance, 1);
        }
    });

    test('@editor 終わりまで待って 20 回、途中で 20 回押し直しても、押す前の位置からずれない', async ({ page }) => {
        test.slow();
        await mount(page, LR);
        await choose(page, 'バック');
        const before = await places(page);
        for (let count = 1; count <= 20; count += 1) {
            await page.keyboard.press('ArrowDown');
            await expect.poll(async () => (await pushes(page)).filter(({ finished }) => finished).length).toBe(count);
        }
        expect(moves(before, await places(page)), '終わりまで待って 20 回').toEqual({});
        await hold(page, FARTHEST);
        const names = ['箱 バック', '下線 バック', ...FRAME_PARTS, 'チェック'];
        for (let count = 1; count <= 20; count += 1) {
            await page.keyboard.press('ArrowDown');
            expect(moves(before, await places(page)), `途中で ${count} 回目`).toEqual(allMoved(names, 'ArrowDown'));
        }
        await finish(page);
        expect(moves(before, await places(page)), '途中で 20 回').toEqual({});
        expect(await pushes(page)).toHaveLength(40);
    });

    // 左から右の枠の中で詳細を開いたノードは、箱の下ではなく題の右に下線を引く。右へ出る線がなければ引かず、下へも線が出れば箱の下にも引く
    test('@editor 詳細を開いたノードの下線は、2 本でも 0 本でも箱と一緒に動く', async ({ page }) => {
        const source = md([
            '---',
            'markdag:',
            '    direction: TB',
            '    relations:',
            '        depends:',
            '            - 親 --> 外',
            '    groups:',
            '        side: { label: 横, boundary: true, direction: LR }',
            '---',
            '# 根',
            '## 親 %side',
            '> 親の詳細を、題の右に線を引けるだけ長く書いておく',
            '### 子 %side',
            '> 子の詳細を、題の右に線を引けるだけ長く書いておく',
            '## 外',
        ]);
        await mount(page, source);
        await page.evaluate(() => {
            const { view } = (window as unknown as PushWindow).editor!;
            view.setOptions({ details: 'always' });
            view.setTransform({ x: 400, y: 300, k: 1 });
        });
        await frames(page);
        for (const [label, key, underlines] of [['親', 'ArrowLeft', ['下線 親', '下線 親 2']], ['子', 'ArrowRight', []]] as const) {
            await choose(page, label);
            const before = await places(page);
            expect(Object.keys(before).filter((name) => name.startsWith(`下線 ${label}`)), `前提: 「${label}」の下線`).toEqual(underlines);
            await hold(page, FARTHEST);
            await page.keyboard.press(key);
            const moved = moves(before, await places(page));
            expect(Object.keys(moved).filter((name) => /^(箱|下線)/.test(name)).sort(), `「${label}」で ${key}`).toEqual([...underlines, `箱 ${label}`].sort());
            for (const [name, by] of Object.entries(moved)) expect(by, name).toEqual([STEP[key][0] * DISTANCE, 0]);
            await finish(page);
            expect(moves(before, await places(page))).toEqual({});
        }
    });

    test('@editor 図を置いた親が縮んでいるときは、選択の枠や + と同じく、動く距離も親と一緒に縮む', async ({ page }) => {
        await mount(page, LR);
        await page.evaluate(() => Object.assign(document.body.style, { transform: 'scale(.5)', transformOrigin: '0 0' }));
        await frames(page);
        await choose(page, 'バック');
        const before = await places(page);
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        expect(moves(before, await places(page))).toEqual(allMoved(['箱 バック', '下線 バック', ...FRAME_PARTS, 'チェック'], 'ArrowDown', DISTANCE / 2));
    });
});

test.describe('出し方', () => {
    test('@editor 押し続けている間は 1 回だけ出し、離して押すともう 1 回出す', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        // down を続けて呼ぶと、2 回目からは押し続けの keydown (repeat) になる
        for (let count = 0; count < 5; count += 1) await page.keyboard.down('ArrowDown');
        expect(await settledPushes(page), '押し続けの続きでは、出した反応を止めない').toEqual([['バック', true]]);
        for (let count = 0; count < 5; count += 1) await page.keyboard.down('ArrowDown');
        await page.keyboard.up('ArrowDown');
        expect(await settledPushes(page), '終わったあとも押し続けている').toHaveLength(1);
        await page.keyboard.press('ArrowDown');
        expect(await settledPushes(page)).toEqual([['バック', true], ['バック', true]]);
    });

    test('@editor 押し続けの途中でほかのノードをクリックして、また端に着いても、2 回目は出さない', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        for (let count = 0; count < 3; count += 1) await page.keyboard.down('ArrowDown');
        expect(await settledPushes(page)).toEqual([['バック', true]]);
        const { x, y } = await centerOf(page, '競合の比較');
        await page.mouse.click(x, y);
        expect(await selected(page)).toBe('競合の比較');
        for (let count = 0; count < 10; count += 1) await page.keyboard.down('ArrowDown');
        expect(await selected(page)).toBe('バック');
        expect(await settledPushes(page), '同じ押し続けの中').toHaveLength(1);
        await page.keyboard.up('ArrowDown');
        await page.keyboard.press('ArrowDown');
        expect(await settledPushes(page), '離して押し直した').toHaveLength(2);
    });

    // ウィンドウを切り替える間に離すと、離した知らせが届かない
    for (const [name, isPressSeen] of [['ページの中の入力欄で押し始めた', true], ['ページの外で押し始めた', false]] as const) {
        test(`@editor キーを離した知らせが届かなかったあと、${name}キーの続きが、行き先のないまま図に届いても出さない`, async ({ page }) => {
            await mount(page, LR);
            await choose(page, 'フロント');
            await page.evaluate(
                ({ isPressSeen }) => {
                    const input = document.createElement('input');
                    input.style.position = 'fixed';
                    document.body.append(input);
                    const press = (repeat: boolean): void => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', repeat, bubbles: true, cancelable: true }));
                    document.getElementById('a')!.focus();
                    press(false);
                    if (isPressSeen) {
                        input.focus();
                        press(false);
                    } else window.dispatchEvent(new Event('blur'));
                    document.getElementById('a')!.focus();
                    press(true);
                },
                { isPressSeen },
            );
            expect(await selected(page)).toBe('バック');
            expect(await settledPushes(page)).toEqual([]);
        });
    }

    test('@editor 押し続けて端に着いたら、着いた所で 1 回出す', async ({ page }) => {
        await mount(page, LR);
        await choose(page, '競合の比較');
        for (let count = 0; count < 10; count += 1) await page.keyboard.down('ArrowDown');
        await page.keyboard.up('ArrowDown');
        expect(await selected(page)).toBe('バック');
        expect(await settledPushes(page)).toEqual([['バック', true]]);
    });

    test('@editor 図の外で押し始めたキーが、押し続けたまま図に届いたら、端に着くまで動いたときだけ出す', async ({ page }) => {
        await mount(page, LR);
        await page.evaluate(() => {
            const input = document.createElement('input');
            input.id = 'outside';
            // 図の下に並べると、フォーカスでページがスクロールする
            input.style.position = 'fixed';
            document.body.append(input);
        });
        const enterHolding = async (key: ArrowKey): Promise<void> => {
            await page.locator('#outside').focus();
            await page.keyboard.down(key);
            await page.locator('#a').focus();
            for (let count = 0; count < 6; count += 1) await page.keyboard.down(key);
            await page.keyboard.up(key);
        };
        await choose(page, 'バック');
        await enterHolding('ArrowDown');
        expect(await settledPushes(page), '行き先のないまま届いた').toEqual([]);
        await choose(page, 'フロント');
        await page.keyboard.press('ArrowDown');
        expect(await selected(page)).toBe('バック');
        await enterHolding('ArrowDown');
        expect(await settledPushes(page), '図の中で動いて離したあとに、行き先のないまま届いた').toEqual([]);
        await choose(page, '競合の比較');
        await enterHolding('ArrowDown');
        expect(await selected(page)).toBe('バック');
        expect(await settledPushes(page), '動いて端に着いた').toEqual([['バック', true]]);
    });

    // 重ねた部品の大きさの知らせは、選んだ次のコマに来る。続けて届いたキーの反応が、そこで消えない
    test('@editor 端のノードへ動いた直後に、同じコマの中で行き先がなくなっても出る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'フロント');
        await page.evaluate(() => {
            const container = document.getElementById('a')!;
            for (let count = 0; count < 2; count += 1) container.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', repeat: count > 0, bubbles: true, cancelable: true }));
        });
        expect(await selected(page)).toBe('バック');
        expect(await settledPushes(page)).toEqual([['バック', true]]);
    });

    test('@editor 反応の途中で行き先のあるキーを押すと、すぐ動き、前のノードは元の位置に戻る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        const before = await places(page);
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        expect(moves(before, await places(page))).toHaveProperty('箱 バック');
        await page.keyboard.press('ArrowUp');
        expect(await selected(page)).toBe('フロント');
        expect(await running(page)).toBe(0);
        const after = await places(page);
        for (const name of ['箱 バック', '下線 バック', '箱 フロント']) expect(after[name], name).toEqual(before[name]);
    });

    test('@editor 反応の途中で行き先のないキーを押し直すと、初めから出し直す', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        const before = await places(page);
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        await hold(page, 0);
        await page.keyboard.press('ArrowDown');
        expect(moves(before, await places(page)), '2 回目の初め').toEqual({});
        await finish(page);
        expect(await settledPushes(page)).toEqual([['バック', false], ['バック', true]]);
        // 違う向きを押し直しても同じ
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        await choose(page, '結合');
        await page.keyboard.press('ArrowRight');
        const rest = await places(page);
        await page.keyboard.press('q');
        expect(moves(rest, await places(page))['箱 結合']).toEqual([-DISTANCE, 0]);
    });

    test('@editor 2 つ以上選んでいるときは、最後に選んだノードだけを動かし、選択は変えない', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'フロント', 'バック');
        const before = await places(page);
        expect(Object.keys(before)).toEqual(expect.arrayContaining(['外枠', '全体から線を引く点', 'コンテキストメニュー']));
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        expect(moves(before, await places(page))).toEqual(allMoved(['箱 バック', '下線 バック'], 'ArrowDown'));
        await finish(page);
        expect(await selected(page)).toBe('フロント,バック');
        expect(moves(before, await places(page))).toEqual({});
    });

    test('@editor 何も選んでいないときと、ドラッグの途中は出さない', async ({ page }) => {
        await mount(page, LR);
        await page.locator('#a').focus();
        await page.keyboard.press('ArrowLeft');
        expect(await selected(page), '選ぶだけ').not.toBe('none');
        expect(await settledPushes(page)).toEqual([]);
        await choose(page, 'バック');
        const { x, y } = await centerOf(page, 'バック');
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (const distance of [0, 30]) {
            await page.mouse.move(x, y + distance);
            await page.keyboard.press('ArrowDown');
            expect(await settledPushes(page), `押してから ${distance}px 動かした`).toEqual([]);
        }
        await page.keyboard.press('Escape');
        await page.mouse.up();
        await page.keyboard.press('ArrowDown');
        expect(await settledPushes(page), 'ドラッグをやめたあと').toEqual([['バック', true]]);
    });

    for (const [name, source, key] of [
        ['左から右の →', md(['# 根', '## 親', '### 子']), 'ArrowRight'],
        ['上から下の ↓', md(['---', 'markdag:', '    direction: TB', '---', '# 根', '## 親', '### 子']), 'ArrowDown'],
    ] as const) {
        test(`@editor 閉じた枝のノードで子へ進むキーを押し、行き先がなければ、枝を開かずに出す: ${name}`, async ({ page }) => {
            await mount(page, source);
            await page.evaluate(() => (window as unknown as PushWindow).editor!.view.setFolded([2]));
            await choose(page, '親');
            const before = await viewState(page);
            await page.evaluate(() => void ((window as unknown as PushWindow).heard = []));
            await page.keyboard.press(key);
            expect(await settledPushes(page)).toEqual([['親', true]]);
            expect(before, '前提: 枝は閉じている').toMatchObject({ folded: [2] });
            expect(await viewState(page)).toEqual(before);
            expect(await heard(page)).toEqual([]);
        });
    }

    test('@editor 選択、開閉、表示位置、Markdown を変えず、アプリの受け口も呼ばない。図の外のノードでも、図を動かさずに出す', async ({ page }) => {
        await mount(page, LR);
        await page.evaluate(() => (window as unknown as PushWindow).editor!.view.setFolded([5]));
        await choose(page, 'バック');
        for (const dy of [0, AREA.height]) {
            await page.evaluate((dy) => (window as unknown as PushWindow).editor!.view.panBy(0, dy), dy);
            await page.evaluate(() => void ((window as unknown as PushWindow).heard = []));
            const before = await viewState(page);
            await page.evaluate(() => void ((window as unknown as PushWindow).pushes = []));
            await page.keyboard.press('ArrowDown');
            expect(await settledPushes(page)).toEqual([['バック', true]]);
            expect(await viewState(page)).toEqual(before);
            expect(await heard(page)).toEqual([]);
        }
    });
});

test.describe('配置の動きの途中', () => {
    test('@editor 枝を開く動きが終わってから 1 回出す', async ({ page }) => {
        await pushWhileMoving(page);
        await page.clock.runFor(300);
        expect((await pushes(page)).map(({ label, moving }) => ({ label, moving }))).toEqual([{ label: 'バック', moving: false }]);
        await page.clock.runFor(1000);
        await expect.poll(async () => (await pushes(page)).map(({ finished }) => finished)).toEqual([true]);
        expect(await running(page)).toBe(0);
    });

    test('@editor 動きの最後のこまでアプリのコードが例外を投げても、そのあとの反応は出る', async ({ page }) => {
        await mount(page, LR, { animate: true });
        await choose(page, 'バック');
        await page.evaluate(() => {
            const { view } = (window as unknown as PushWindow).editor!;
            const element = document.createElement('div');
            element.className = 'app-overlay';
            const at = (settled: boolean): string => JSON.stringify([...view.nodeRects(undefined, { settled })]);
            const target = window as unknown as { isArmed: boolean };
            target.isArmed = false;
            view.attachOverlay(element, {
                target: { node: 1 },
                place: 'top',
                within: () => {
                    if (target.isArmed && at(false) === at(true)) {
                        target.isArmed = false;
                        throw new Error('アプリの例外');
                    }
                    return null;
                },
            });
            view.setFolded([2]);
            target.isArmed = true;
        });
        await expect.poll(() => errors, '前提: 動きの終わりで例外が出た').toEqual(['Error: アプリの例外']);
        errors = [];
        await page.keyboard.press('ArrowDown');
        expect(await settledPushes(page)).toEqual([['バック', true]]);
    });

    test('@editor 待っている間に修飾キーだけを押しても、動きが終わってから 1 回出す', async ({ page }) => {
        await pushWhileMoving(page);
        for (const key of ['Shift', 'Meta', 'Control', 'Alt']) await page.keyboard.press(key);
        await page.clock.runFor(2000);
        expect((await pushes(page)).map(({ label }) => label)).toEqual(['バック']);
    });

    // 検索で一致へ移るとき、図の表示位置が 0.25 秒動く
    test.describe('検索で図が動いている途中', () => {
        const FAR = md(['# 根', ...Array.from({ length: 30 }, (_, at) => `## 項目 ${at}`), '- 目当て']);

        const placeOf = (page: Page): Promise<string> => page.evaluate(() => JSON.stringify((window as unknown as PushWindow).editor!.view.getTransform()));

        async function pushWhileSliding(page: Page): Promise<void> {
            await page.clock.install();
            await mount(page, FAR, { animate: true });
            await choose(page, '根');
            await page.evaluate(() => (window as unknown as PushWindow).editor!.view.zoomBy(3, { x: 300, y: 200 }));
            await page.keyboard.press('ControlOrMeta+f');
            await page.keyboard.type('目当て');
            const isShown = (): Promise<boolean> =>
                page.evaluate((area) => {
                    const { view } = (window as unknown as PushWindow).editor!;
                    const id = view.getDocument()?.parsed.nodes.find((node) => node.refText === '目当て')?.id ?? 0;
                    const rect = view.nodeRects([id]).get(id);
                    return rect !== undefined && rect.y > 0 && rect.y + rect.height < area.height;
                }, AREA);
            await expect.poll(isShown, '初めの一致へ移った').toBe(true);
            await page.clock.runFor(1000);
            await page.clock.pauseAt(Date.now() + 60_000);
            await page.evaluate(() => (window as unknown as PushWindow).editor!.view.panBy(900, 900));
            await page.keyboard.press('Enter');
            await page.keyboard.press('Escape');
            expect(await selected(page)).toBe('目当て');
            await page.clock.runFor(60);
            const before = await placeOf(page);
            await page.keyboard.press('ArrowDown');
            await page.clock.runFor(32);
            expect(await placeOf(page), '前提: 図が動いている').not.toBe(before);
            expect(await selected(page)).toBe('目当て');
            expect(await running(page), '動いている間').toBe(0);
        }

        test('@editor 動きが終わってから 1 回出す', async ({ page }) => {
            await pushWhileSliding(page);
            await page.clock.runFor(300);
            const place = await placeOf(page);
            await page.clock.runFor(1000);
            await expect.poll(async () => (await pushes(page)).map(({ label, finished }) => [label, finished])).toEqual([['目当て', true]]);
            expect(await placeOf(page), '出したあとは図が動かない').toBe(place);
        });

        // 倍率も変わる移動の途中で枝が閉じると、表示位置とノードが別々に動く
        test('@editor 途中でアプリが枝を閉じて、ノードも動くときは、どちらの動きも終わってから 1 回出す', async ({ page }) => {
            await page.clock.install();
            await mount(page, FAR.replace('## 項目 3\n', '## 項目 3\n- 足した行\n- もう 1 行\n'), { animate: true });
            await choose(page, '根');
            await page.keyboard.press('ControlOrMeta+f');
            await page.keyboard.type('目当て');
            await page.clock.runFor(1000);
            await page.clock.pauseAt(Date.now() + 60_000);
            await page.evaluate(() => (window as unknown as PushWindow).editor!.view.zoomBy(0.2, { x: 300, y: 200 }));
            await page.keyboard.press('Enter');
            await page.keyboard.press('Escape');
            await page.clock.runFor(48);
            await page.evaluate(() => {
                const { view } = (window as unknown as PushWindow).editor!;
                view.setFolded((view.getDocument()?.parsed.nodes ?? []).filter((node) => node.refText === '項目 3').map((node) => node.id));
            });
            expect(await selected(page)).toBe('目当て');
            await page.keyboard.press('ArrowDown');
            await page.clock.runFor(240);
            const place = await placeOf(page);
            await page.clock.runFor(48);
            expect(await placeOf(page), '前提: 表示位置の動きは先に終わっている').toBe(place);
            expect(await running(page), 'ノードが動いている間').toBe(0);
            await page.clock.runFor(2000);
            await expect.poll(async () => (await pushes(page)).map(({ label, moving, finished }) => [label, moving, finished])).toEqual([['目当て', false, true]]);
        });

        for (const [name, act] of [
            ['パン', (page) => page.evaluate(() => (window as unknown as PushWindow).editor!.view.panBy(10, 0))],
            ['マウスを押す', (page) => page.mouse.down({ button: 'right' })],
            ['図の片付け', (page) => page.evaluate(() => (window as unknown as PushWindow).editor!.destroy())],
        ] as ReadonlyArray<[string, (page: Page) => Promise<unknown>]>) {
            test(`@editor 待っている間に別の操作があれば出さない: ${name}`, async ({ page }) => {
                await pushWhileSliding(page);
                await act(page);
                await page.clock.runFor(2000);
                expect((await pushes(page)).filter(({ finished }) => finished)).toEqual([]);
                expect(await running(page)).toBe(0);
            });
        }
    });

    for (const [name, act] of [
        ['行き先のあるキー', (page) => page.keyboard.press('ArrowUp')],
        ['図を描き直さないほかのキー', (page) => page.keyboard.press('h')],
        ['マウスを押す', (page) => page.mouse.down({ button: 'right' })],
        ['パン', (page) => page.evaluate(() => (window as unknown as PushWindow).editor!.view.panBy(10, 0))],
        ['描き直し', (page) => page.evaluate(() => (window as unknown as PushWindow).editor!.setTheme('dark'))],
        ['ドキュメントの差し替え', (page) => page.evaluate((source) => void (window as unknown as PushWindow).editor!.setSource(source), LR.replace('- 結合', '- 結合の確認'))],
        ['図の片付け', (page) => page.evaluate(() => (window as unknown as PushWindow).editor!.destroy())],
    ] as ReadonlyArray<[string, (page: Page) => Promise<unknown>]>) {
        test(`@editor 待っている間に別の操作があれば出さない: ${name}`, async ({ page }) => {
            await pushWhileMoving(page);
            await act(page);
            await page.clock.runFor(2000);
            expect(await pushes(page)).toEqual([]);
        });
    }
});

test.describe('反応の途中のほかの操作', () => {
    interface Scene {
        name: string;
        source?: string;
        options?: Pick<EditorOptions, 'diffFrom' | 'mode'>;
        act(page: Page): Promise<unknown>;
        // 操作のあとに出ているはずの部品 (なければ見ない)
        shown?: string;
        // 選んだノードも図も動かさない操作なので、反応を続ける (なければ、その場でやめる)
        goesOn?: boolean;
        // 動きを減らす設定では出ない部品を見る
        needsMotion?: boolean;
    }
    const call = (run: (editor: MarkdagEditor) => unknown) => async (page: Page): Promise<void> => {
        await page.evaluate((code) => {
            const act = new Function('editor', `return (${code})(editor);`) as (editor: MarkdagEditor | undefined) => unknown;
            act((window as unknown as PushWindow).editor);
        }, String(run));
    };
    const SCENES: Scene[] = [
        {
            name: '吹き出しが開く',
            goesOn: true,
            shown: '吹き出し',
            act: async (page) => {
                const { x, y } = await centerOf(page, 'バック');
                await page.mouse.move(x, y);
                await expect(page.locator('#a .mdag-popover')).toBeVisible();
            },
        },
        {
            name: '図に重ねた要素を足す',
            goesOn: true,
            shown: 'アプリの要素',
            act: call(({ view }) => {
                const element = document.createElement('div');
                element.className = 'app-overlay';
                element.textContent = '要素';
                view.attachOverlay(element, { target: { node: 11 }, place: 'left' });
            }),
        },
        {
            name: '重ねた要素の置き場の範囲を答える関数が、図を動かす',
            shown: 'アプリの要素',
            act: call(({ view }) => {
                const element = document.createElement('div');
                element.className = 'app-overlay';
                element.textContent = '要素';
                let isMoved = false;
                const within = (): null => {
                    if (!isMoved) {
                        isMoved = true;
                        view.panBy(10, 0);
                    }
                    return null;
                };
                view.attachOverlay(element, { target: { node: 11 }, place: 'top', within });
            }),
        },
        { name: '図の大きさが変わる (コンテキストメニューなどの置き直し)', goesOn: true, shown: 'コンテキストメニュー', act: call(() => void ((document.getElementById('a') as HTMLElement).style.width = '900px')) },
        // 次のショートカットの用意でしかないので、まだ何も始まっていない
        ...['Shift', 'Meta', 'Control', 'Alt'].map((key) => ({ name: `修飾キーだけを押す (${key})`, goesOn: true, act: (page: Page) => page.keyboard.press(key) })),
        { name: 'パン', act: (page) => page.mouse.wheel(30, 40) },
        { name: 'ズーム', act: call(({ view }) => view.zoomBy(1.5, { x: 300, y: 200 })) },
        { name: '枝を閉じる', act: call(({ view }) => view.setFolded([2])) },
        { name: 'ドキュメントの差し替え', act: call((editor) => editor.setSource(editor.getSource().replace('- 画面', '- 画面の一覧と詳細'))) },
        { name: 'モードの切り替え', options: { mode: 'switch' }, act: call((editor) => editor.setMode('view')) },
        { name: '名前の入力', shown: '名前の入力', act: (page) => page.keyboard.press('Enter') },
        { name: 'タスクにする', act: (page) => page.keyboard.press('x') },
        { name: 'ノードを見える所に入れる', act: call(({ view }) => (view.panBy(0, 700), view.ensureVisible(11))) },
        {
            name: '差分の増えた印の置き直し',
            goesOn: true,
            needsMotion: true,
            source: LR,
            options: { diffFrom: LR.replace('- バック\n    > 下請けに出す分を先に決める\n', '') },
            shown: '増えた印',
            act: call(({ view }) => view.refreshDecorations()),
        },
    ];

    async function placesAfter(page: Page, { source = LR, options = {}, act, shown, goesOn = false }: Scene, pushed: Record<string, [number, number] | '変わった'> | null): Promise<Places> {
        await mount(page, source, options);
        await page.evaluate(() => (window as unknown as PushWindow).editor!.setMode('edit'));
        await choose(page, 'バック');
        if (pushed !== null) {
            const before = await places(page);
            await hold(page, FARTHEST);
            await page.keyboard.press('ArrowDown');
            await frames(page);
            expect(moves(before, await places(page)), '反応の途中').toEqual(pushed);
        }
        await act(page);
        await frames(page);
        if (pushed !== null) expect((await running(page)) > 0, '操作のあとも反応の途中か').toBe(goesOn);
        await finish(page);
        await frames(page);
        const after = await places(page);
        if (shown !== undefined) expect(Object.keys(after)).toContain(shown);
        return after;
    }

    for (const scene of SCENES) {
        test(`@editor 終わったあとの位置が、反応なしで同じことをしたときと同じ: ${scene.name}`, async ({ page }) => {
            const plain = await placesAfter(page, scene, null);
            expect(moves(plain, await placesAfter(page, scene, allMoved(['箱 バック', '下線 バック', ...FRAME_PARTS, 'チェック'], 'ArrowDown')))).toEqual({});
        });
        if (scene.needsMotion) continue;
        // 終わったあとの部品には光る辺も入るので、要素が残らないことも見ている
        test(`@editor 動きを減らす設定で、終わったあとの位置と大きさが、反応なしで同じことをしたときと同じ: ${scene.name}`, async ({ page }) => {
            await page.emulateMedia({ reducedMotion: 'reduce' });
            const plain = await placesAfter(page, scene, null);
            expect(moves(plain, await placesAfter(page, scene, { 光る辺: '変わった' }))).toEqual({});
        });
    }

    test('@editor ノードの位置を読むと、反応の途中でも元の位置が返り、反応は続く', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        const read = (): Promise<unknown> => page.evaluate(() => [undefined, { settled: true }].map((options) => [...(window as unknown as PushWindow).editor!.view.nodeRects(undefined, options)]));
        const [before, rects] = [await places(page), await read()];
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        await frames(page);
        expect(await read()).toEqual(rects);
        expect(moves(before, await places(page))).toHaveProperty('箱 バック', [0, DISTANCE]);
        await finish(page);
        expect(await settledPushes(page)).toEqual([['バック', true]]);
    });

    // 読むたびに初めから待ち直すと、アプリが短い間隔で読み続ける間は、反応が始まらないか遅れる
    test('@editor 出した反応が始まる前にノードの位置を読んでも、初めから待ち直さず、元の位置が返る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        const { waiting, isSame, isKept } = await page.evaluate(() => {
            const target = window as unknown as PushWindow;
            const { view } = target.editor!;
            const read = (): string => JSON.stringify([...view.nodeRects()]);
            const before = read();
            document.getElementById('a')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
            const reactions = target.reactions();
            const waiting = reactions.filter((animation) => animation.pending).length;
            // 待ち直すと、始まりを知らせる約束 (ready) が新しいものに替わる
            const ready = reactions.map((animation) => animation.ready);
            const after = [read(), read()];
            return { waiting, isSame: after.every((rects) => rects === before), isKept: reactions.map((animation, index) => animation.ready === ready[index]) };
        });
        expect(waiting, '前提: まだ始まっていない').toBeGreaterThan(0);
        expect(isKept).toEqual(Array.from({ length: waiting }, () => true));
        expect(isSame).toBe(true);
        expect(await settledPushes(page)).toEqual([['バック', true]]);
    });

    test('@editor マウスを押すと、すぐ元の位置に戻る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        const before = await places(page);
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        await frames(page);
        const { x, y } = await centerOf(page, 'バック');
        await page.mouse.move(x, y);
        await page.mouse.down();
        expect(await running(page)).toBe(0);
        const after = await places(page);
        for (const name of ['箱 バック', '下線 バック', '子の +']) expect(after[name], name).toEqual(before[name]);
        await page.mouse.up();
        expect(await selected(page)).toBe('バック');
    });

    test('@editor 図を片付けると、反応の動きも残らない', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        await hold(page, FARTHEST);
        await page.keyboard.press('ArrowDown');
        const states = await page.evaluate(() => {
            const target = window as unknown as PushWindow;
            const animations = target.reactions();
            target.editor!.destroy();
            return animations.map((animation) => animation.playState);
        });
        expect(states.length).toBeGreaterThan(0);
        expect(new Set(states)).toEqual(new Set(['idle']));
        await frames(page);
        expect(await page.evaluate(() => document.getElementById('a')?.childElementCount)).toBe(0);
    });
});

test.describe('動きを減らす設定', () => {
    const LIGHT = '#a .mdag-edge-light';

    test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: 'reduce' }));

    // 選んだノードの選択の枠 (箱の outline) の線の真ん中が通る四角と、光る辺 (画面の px)
    const measured = (page: Page, label: string, k: number): Promise<{ frame: Places[string]; light: Places[string] | undefined }> =>
        places(page).then(async (all) => {
            const box = all[`箱 ${label}`];
            if (!box) throw new Error(`「${label}」の箱がない`);
            const line = await page.evaluate((label) => {
                const { view } = (window as unknown as PushWindow).editor!;
                const id = view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id ?? 0;
                const { outlineWidth, outlineOffset } = getComputedStyle(document.querySelector(`#a .mdag-node[data-id="${id}"] .mdag-box`)!);
                return parseFloat(outlineOffset) + parseFloat(outlineWidth) / 2;
            }, label);
            const out = line * k;
            return { frame: [box[0] - out, box[1] - out, box[2] + out * 2, box[3] + out * 2], light: all['光る辺'] };
        });

    for (const k of [0.4, 1, 2]) {
        test(`@editor 倍率 ${k}: 4 つの向きとも、選択の枠の押した側の辺の端から端までに、図の 3px の太さの線が重なり、ほかは何も動かない。消えると要素も残らない`, async ({ page }) => {
            for (const [label, key] of [['企画', 'ArrowLeft'], ['聞き取り', 'ArrowUp'], ['単体', 'ArrowRight'], ['バック', 'ArrowDown']] as const) {
                await mount(page, LR);
                await chooseAt(page, label, k);
                const before = await places(page);
                await hold(page, LIT);
                await page.keyboard.press(key);
                expect(moves(before, await places(page)), `「${label}」で ${key}`).toEqual({ 光る辺: '変わった' });
                const { frame, light } = await measured(page, label, k);
                const [x, y, width, height] = frame;
                const half = (3 * k) / 2;
                const expected = {
                    ArrowLeft: [x - half, y, half * 2, height],
                    ArrowRight: [x + width - half, y, half * 2, height],
                    ArrowUp: [x, y - half, width, half * 2],
                    ArrowDown: [x, y + height - half, width, half * 2],
                }[key];
                expected.forEach((value, index) => expect(light?.[index], `「${label}」で ${key} の ${['x', 'y', '幅', '高さ'][index]}`).toBeCloseTo(value, 1));
                await finish(page);
                await expect(page.locator(LIGHT), `「${label}」で ${key} のあと`).toHaveCount(0);
                expect(moves(before, await places(page))).toEqual({});
            }
        });
    }

    test('@editor 0.08 秒で明るくなりきり、0.2 秒まで保ち、0.42 秒で消える', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        await hold(page, 0);
        await page.keyboard.press('ArrowDown');
        const at = (time: number): Promise<number> =>
            page.evaluate((time) => {
                for (const animation of (window as unknown as PushWindow).reactions()) animation.currentTime = time;
                return Number(getComputedStyle(document.querySelector('#a .mdag-edge-light')!).opacity);
            }, time);
        for (const [time, opacity] of [[0, 0], [80, 1], [140, 1], [200, 1], [419.9, 0]] as const) expect(await at(time), `${time}ms`).toBeCloseTo(opacity, 2);
        for (const [early, late] of [[20, 60], [380, 260]] as const) {
            const [low, high] = [await at(early), await at(late)];
            expect(low, `${early}ms`).toBeGreaterThan(0);
            expect(high, `${late}ms は ${early}ms より明るい`).toBeGreaterThan(low);
            expect(high, `${late}ms`).toBeLessThan(1);
        }
        await expect(page.locator(LIGHT)).toHaveCount(1);
        await page.evaluate(() => {
            for (const animation of (window as unknown as PushWindow).reactions()) animation.currentTime = 420;
        });
        await expect(page.locator(LIGHT), '420ms').toHaveCount(0);
    });

    test('@editor 色は選択の枠と同じで、にじみは線をはさんで図の 10px。マウスの相手にならず、読み上げにも出ない', async ({ page }) => {
        await mount(page, LR);
        await page.evaluate(() => document.getElementById('a')!.style.setProperty('--markdag-accent', 'rgb(200, 30, 90)'));
        await choose(page, 'バック');
        await hold(page, LIT);
        await page.keyboard.press('ArrowDown');
        const look = await page.evaluate(() => {
            const light = document.querySelector('#a .mdag-edge-light')!;
            const box = light.parentElement!.querySelector('.mdag-box')!;
            const { left, top, width, height } = light.getBoundingClientRect();
            const [style, frame] = [getComputedStyle(light), getComputedStyle(box)];
            return {
                color: style.backgroundColor,
                frame: frame.outlineColor,
                // 影の、ずれ、ぼけ、広がり (色のあとに書かれることも、前に書かれることもある)
                lengths: style.boxShadow.match(/-?[\d.]+px/g),
                thickness: parseFloat(style.height),
                isHit: document.elementsFromPoint(left + width / 4, top + height / 2).includes(light),
                hidden: light.closest('[aria-hidden="true"]') !== null,
                inBox: light.closest('.mdag-box') !== null,
            };
        });
        expect(look).toMatchObject({ color: 'rgb(200, 30, 90)', frame: 'rgb(200, 30, 90)', lengths: ['0px', '0px', '0px', '3.5px'], thickness: 3, isHit: false, hidden: true, inBox: false });
    });

    test('@editor 押し続けている間は 1 回だけ光り、光っている途中で押し直すと、前のものを消して初めから光る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        for (let count = 0; count < 5; count += 1) await page.keyboard.down('ArrowDown');
        await page.keyboard.up('ArrowDown');
        expect(await settledPushes(page), '押し続けた').toEqual([['バック', true]]);
        await hold(page, LIT);
        await page.keyboard.press('ArrowDown');
        await hold(page, 0);
        await page.keyboard.press('ArrowDown');
        await expect(page.locator(LIGHT)).toHaveCount(1);
        // webkit は、留めた 0 秒に 1 万分の 1 ほどの端数が付くことがある
        expect(Number(await page.evaluate(() => getComputedStyle(document.querySelector('#a .mdag-edge-light')!).opacity)), '2 回目の初め').toBeCloseTo(0, 2);
        await finish(page);
        expect(await settledPushes(page)).toEqual([['バック', true], ['バック', false], ['バック', true]]);
        await expect(page.locator(LIGHT)).toHaveCount(0);
    });

    test('@editor 光っている途中でマウスを押すか、ほかのキーを押すか、図を片付けると、すぐ消える', async ({ page }) => {
        await mount(page, LR);
        for (const [name, act] of [
            ['マウス', () => page.mouse.down({ button: 'right' })],
            ['ほかのキー', () => page.keyboard.press('q')],
            ['行き先のあるキー', () => page.keyboard.press('ArrowUp')],
            ['描き直し', () => page.evaluate(() => (window as unknown as PushWindow).editor!.setTheme('dark'))],
            ['片付け', () => page.evaluate(() => (window as unknown as PushWindow).editor!.destroy())],
        ] as const) {
            await choose(page, 'バック');
            await hold(page, LIT);
            await page.keyboard.press('ArrowDown');
            await expect(page.locator(LIGHT), `${name}の前`).toHaveCount(1);
            // 図の片付けは図の要素ごと消すので、外した要素の側から見る
            const light = await page.locator(LIGHT).elementHandle();
            await act();
            expect(await light?.evaluate((element) => element.parentElement === null), name).toBe(true);
            expect(await page.evaluate(() => (window as unknown as PushWindow).reactions().length), name).toBe(0);
            await page.mouse.up({ button: 'right' });
        }
    });

    test('@editor 2 つ以上選んでいるときは、最後に選んだノードの辺だけが光る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'フロント', 'バック');
        const before = await places(page);
        await hold(page, LIT);
        await page.keyboard.press('ArrowDown');
        expect(moves(before, await places(page))).toEqual({ 光る辺: '変わった' });
        const { frame, light } = await measured(page, 'バック', await page.evaluate(() => (window as unknown as PushWindow).editor!.view.getTransform().k));
        expect(light?.[0]).toBeCloseTo(frame[0], 1);
        expect(light?.[2]).toBeCloseTo(frame[2], 1);
        expect((light?.[1] ?? 0) + (light?.[3] ?? 0) / 2).toBeCloseTo(frame[1] + frame[3], 1);
        expect(await selected(page)).toBe('フロント,バック');
    });

    test('@editor 設定を途中で切り替えると、次に押したときから変わる', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'バック');
        const before = await places(page);
        const moved = allMoved(['箱 バック', '下線 バック', ...FRAME_PARTS, 'チェック'], 'ArrowDown');
        await hold(page, FARTHEST);
        for (const [reducedMotion, expected] of [['reduce', { 光る辺: '変わった' }], ['no-preference', moved], ['reduce', { 光る辺: '変わった' }]] as const) {
            await page.emulateMedia({ reducedMotion });
            await page.keyboard.press('ArrowDown');
            expect(moves(before, await places(page)), reducedMotion).toEqual(expected);
        }
    });

    test('@editor 配置の動きの途中なら、動きが終わってから 1 回光る', async ({ page }) => {
        await pushWhileMoving(page);
        await expect(page.locator(LIGHT)).toHaveCount(0);
        await page.clock.runFor(300);
        expect((await pushes(page)).map(({ label, moving }) => ({ label, moving }))).toEqual([{ label: 'バック', moving: false }]);
        await expect.poll(async () => (await pushes(page)).map(({ finished }) => finished)).toEqual([true]);
        await expect(page.locator(LIGHT)).toHaveCount(0);
    });

    // webkit は色の置き換えをしないので、付ける値だけを確かめることになる
    test('@editor 強制カラーでは、システムの選択色の線だけになり、にじみは付かない', async ({ page }) => {
        await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active', colorScheme: 'light' });
        await mount(page, LR);
        await choose(page, 'バック');
        await hold(page, LIT);
        await page.keyboard.press('ArrowDown');
        const look = await page.evaluate(() => {
            const light = document.querySelector('#a .mdag-edge-light')!;
            const probe = document.createElement('div');
            probe.style.backgroundColor = 'Highlight';
            document.body.append(probe);
            const [style, highlight] = [getComputedStyle(light), getComputedStyle(probe).backgroundColor];
            return { isHighlight: style.backgroundColor === highlight, isFrameColor: getComputedStyle(light.parentElement!.querySelector('.mdag-box')!).outlineColor === highlight, shadow: style.boxShadow, thickness: style.height };
        });
        expect(look).toEqual({ isHighlight: true, isFrameColor: true, shadow: 'none', thickness: '3px' });
    });
});
