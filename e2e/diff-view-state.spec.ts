// 差分を出している・薄れているの状態と、更新の呼び出しを、ブラウザの図で確かめる。
// 出来事ごとに、なし・出している・薄れているの 3 つの状態から始めて、行き先の状態、clearDiff の Promise、描き直しの回数を見る
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { DiffLabWindow, DiffStateName } from './diff-view-harness';

const STATES: DiffStateName[] = ['none', 'shown', 'fading'];
const AFTER_DIFF = ['added 保存', 'added 公開', 'removed 古い項目'];

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
});

interface Outcome {
    shown: string[] | null;
    // clearDiff の Promise が解決したか (薄れているから始めたときだけ意味がある)
    cleared: boolean;
    layouts: number;
}

// 状態を作って act を呼び、直後の様子と、薄れ終わる時刻を過ぎた後の様子を返す
type Act = (args: { diagram: MarkdagDiagram; lab: DiffLabWindow['lab'] }) => unknown;
async function run(page: Page, state: DiffStateName, act: Act, options = ''): Promise<{ now: Outcome; later: Outcome }> {
    return page.evaluate(
        async ({ state, act, options }) => {
            const { lab } = window as unknown as DiffLabWindow;
            const make = new Function('lab', `return (${options || '{}'})`) as (lab: unknown) => RenderOptions;
            const { diagram, cleared } = await lab.diagramIn(state, make(lab));
            const call = new Function('args', `return (${act})(args)`) as (args: unknown) => unknown;
            await call({ diagram, lab });
            await lab.sleep(0);
            const look = () => ({ shown: lab.shown(diagram), cleared: cleared(), layouts: lab.log.filter((line) => line === 'layout').length });
            const now = look();
            await lab.sleep(500);
            return { now, later: look() };
        },
        { state, act: act.toString(), options },
    );
}

test.describe('出来事ごとの状態の移り変わり', () => {
    test('アプリの更新 (diffFrom あり): どの状態からも、新しい相手で出す', async ({ page }) => {
        for (const state of STATES) {
            const { now, later } = await run(page, state, ({ diagram, lab }) => diagram.update(lab.NEXT, { diffFrom: lab.AFTER }));
            expect(now, state).toEqual({ shown: ['added 見直し'], cleared: state === 'fading', layouts: 1 });
            expect(later, state).toEqual(now);
        }
    });

    test('アプリの更新 (diffFrom なし): どの状態からも、差分のない図になる', async ({ page }) => {
        for (const state of STATES) {
            const { now, later } = await run(page, state, ({ diagram, lab }) => diagram.update(lab.NEXT));
            expect(now, state).toEqual({ shown: null, cleared: state === 'fading', layouts: 1 });
            expect(later, state).toEqual(now);
        }
    });

    test('beforeUpdate が取りやめた更新: どの状態も変わらない (薄れ続ける)', async ({ page }) => {
        for (const state of STATES) {
            const { now, later } = await run(page, state, ({ diagram, lab }) => diagram.update(lab.NEXT, { diffFrom: lab.NEXT, types: {}, logos: {} }), '{ hooks: { beforeUpdate: () => false } }');
            const shown = state === 'shown' ? AFTER_DIFF : null;
            expect(now, state).toEqual({ shown, cleared: false, layouts: 0 });
            expect(later, state).toEqual({ shown, cleared: state === 'fading', layouts: state === 'fading' ? 1 : 0 });
        }
    });

    test('clearDiff: なしではすぐ解決、出しているなら薄れる、薄れている間は同じ Promise', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const isDone = async (promise: Promise<void>): Promise<boolean> => (await Promise.race([promise.then(() => true), lab.sleep(0).then(() => false)])) as boolean;
            const none = (await lab.diagramIn('none')).diagram;
            const noneDone = await isDone(none.clearDiff());
            const noneLayouts = lab.log.length;

            const { diagram } = await lab.diagramIn('shown');
            const first = diagram.clearDiff(300);
            const second = diagram.clearDiff(300);
            const fading = { same: first === second, done: await isDone(first), diff: diagram.getDiff(), visible: diagram.getVisibleDiff() };
            const third = diagram.clearDiff(0);
            const early = lab.log.length;
            const cut = { same: first === third, done: await isDone(first), early, layouts: lab.log.length };

            const instant = [];
            for (const ms of [0, -5, NaN, Infinity]) {
                const target = (await lab.diagramIn('shown')).diagram;
                const promise = target.clearDiff(ms);
                // 呼んだ直後は、まだ描き直していない
                instant.push({ early: lab.log.length, diff: target.getDiff(), visible: target.getVisibleDiff(), done: await isDone(promise), layouts: lab.log.length });
            }

            const byDefault = (await lab.diagramIn('shown')).diagram;
            const started = performance.now();
            await byDefault.clearDiff();
            return { noneDone, noneLayouts, fading, cut, instant, took: performance.now() - started };
        });
        expect(found.noneDone).toBe(true);
        expect(found.noneLayouts).toBe(0);
        expect(found.fading).toEqual({ same: true, done: false, diff: null, visible: null });
        expect(found.cut).toEqual({ same: true, done: true, early: 0, layouts: 1 });
        expect(found.instant).toEqual(Array.from({ length: 4 }, () => ({ early: 0, diff: null, visible: null, done: true, layouts: 1 })));
        expect(found.took).toBeGreaterThanOrEqual(1490);
        expect(found.took).toBeLessThan(2500);
    });

    test('clearDiff に時間を渡したすぐあとに、同じコードの中で 0 を渡すと、薄れさせずに戻る', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const { diagram } = await lab.diagramIn('shown');
            const marks = (): number => document.querySelectorAll('#host [data-diff]').length;
            const before = marks();
            const [first, second] = [diagram.clearDiff(5000), diagram.clearDiff(0)];
            const isDone = await Promise.race([first.then(() => true), lab.sleep(50).then(() => false)]);
            return { hadMarks: before > 0, isSame: first === second, isDone, marks: marks() };
        });
        expect(found).toEqual({ hadMarks: true, isSame: true, isDone: true, marks: 0 });
    });

    for (const reducedMotion of ['no-preference', 'reduce'] as const) {
        test(`図に描く変化のない差分では、clearDiff に時間を渡してもすぐ戻る (動きの設定は ${reducedMotion})`, async ({ page }) => {
            await page.emulateMedia({ reducedMotion });
            const found = await page.evaluate(async () => {
                const { lab } = window as unknown as DiffLabWindow;
                const source = '---\ntitle: 前\nmarkdag: {}\n---\n# 題\n\n- 項目 %be\n    - 子\n';
                const steps: unknown[] = [];
                for (const next of [source, source.replace('前', '後'), source.replace('- 子', '- 子 %be')]) {
                    const diagram = lab.draw(next, { diffFrom: source });
                    const had = diagram.getDiff() !== null;
                    const cleared = diagram.clearDiff(150);
                    await Promise.resolve();
                    const isFading = document.querySelector('#host')?.hasAttribute('data-diff-fading');
                    const isDone = await Promise.race([cleared.then(() => true), lab.sleep(0).then(() => false)]);
                    steps.push([had, isFading, isDone, diagram.getDiff()]);
                }
                return steps;
            });
            expect(found).toEqual([[true, false, true, null], [true, false, true, null], [true, false, true, null]]);
        });
    }

    test('薄れ終わると、差分のない図に戻る。ノードの要素を作り直さず、表示位置と開閉を保つ', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            let decorated = 0;
            const { diagram } = await lab.diagramIn('shown', { hooks: { decorateNode: () => void (decorated += 1) } });
            diagram.view.setFolded([2]);
            diagram.view.setTransform({ x: 33, y: 44, k: 1.5 });
            const elements = [...document.querySelectorAll('.mdag-node[data-id]')];
            decorated = 0;
            await diagram.clearDiff(50);
            const now = [...document.querySelectorAll('.mdag-node[data-id]')];
            return { decorated, same: now.length === elements.length && now.every((element, index) => element === elements[index]), transform: diagram.view.getTransform(), folded: diagram.view.getFolded(), diff: diagram.getDiff() };
        });
        expect(found).toEqual({ decorated: 0, same: true, transform: { x: 33, y: 44, k: 1.5 }, folded: [2], diff: null });
    });

    test('タスクの切り替えと api.update: 出しているなら同じ相手で比べ直して 1 回で描く。薄れているなら打ち切ってなし', async ({ page }) => {
        const acts: Array<[string, Act, string[]]> = [
            ['タスク', ({ diagram }) => diagram.toggleTasks([6]), ['added 保存', 'changed 部品', 'added 公開', 'removed 古い項目']],
            [
                '印のクリック',
                () => document.querySelector<HTMLElement>('.mdag-node[data-id="6"] .mdag-content')?.click(),
                ['added 保存', 'changed 部品', 'added 公開', 'removed 古い項目'],
            ],
            ['api.update', () => (window as unknown as { api: { update(markdown: string): void } }).api.update((window as unknown as DiffLabWindow).lab.NEXT), ['added 保存', 'added 公開', 'added 見直し', 'removed 古い項目']],
        ];
        for (const [name, act, expected] of acts) {
            for (const state of STATES) {
                const { now, later } = await run(page, state, act, '{ hooks: { onDocument: ({ api }) => { window.api = api; } } }');
                expect(now, `${name} ${state}`).toEqual({ shown: state === 'shown' ? expected : null, cleared: state === 'fading', layouts: 1 });
                expect(later, `${name} ${state}`).toEqual(now);
            }
        }
    });

    test('GUI 編集、元に戻す、やり直す: 出しているなら差分が残る。薄れているなら打ち切ってなし', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const result: Record<string, unknown> = {};
            for (const state of ['none', 'shown', 'fading'] as const) {
                const editor = lab.edit(lab.AFTER, state === 'none' ? {} : { diffFrom: lab.BEFORE });
                const host = document.querySelector<HTMLElement>('#host')!;
                const press = (key: string, options: KeyboardEventInit = {}) => (document.activeElement ?? host).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
                const select = (id: number) => {
                    const box = document.querySelector<HTMLElement>(`.mdag-node[data-id="${id}"] .mdag-content`)!;
                    const { x, y } = box.getBoundingClientRect();
                    for (const type of ['pointerdown', 'pointerup']) box.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x + 3, clientY: y + 3, button: 0, pointerId: 1, isPrimary: true }));
                    host.focus();
                };
                let isCleared = false;
                const steps: unknown[] = [];
                const step = async (act: () => unknown) => {
                    lab.log.length = 0;
                    act();
                    await lab.sleep(0);
                    steps.push({ shown: lab.shown(editor), layouts: lab.log.filter((line) => line === 'layout').length > 0, cleared: isCleared });
                };
                if (state === 'fading') void editor.clearDiff(60_000).then(() => (isCleared = true));
                await Promise.resolve();
                select(4);
                await step(() => press('x'));
                await step(() => editor.undo());
                await step(() => editor.redo());
                result[state] = { steps, source: editor.getSource().includes('- [ ] 保存') };
                editor.destroy();
            }
            return result;
        });
        const step = (shown: string[] | null, cleared: boolean) => ({ shown, layouts: true, cleared });
        expect(found.none).toEqual({ steps: Array.from({ length: 3 }, () => step(null, false)), source: true });
        expect(found.shown).toEqual({ steps: Array.from({ length: 3 }, () => step(AFTER_DIFF, false)), source: true });
        expect(found.fading).toEqual({ steps: Array.from({ length: 3 }, () => step(null, true)), source: true });
    });

    test('飾りのライブラリの到着: 出しているなら同じ相手のまま、薄れているならなしに戻ってから描き直す', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const result: Record<string, unknown> = {};
            for (const state of ['none', 'shown', 'fading'] as const) {
                const { diagram, arrive } = lab.drawWithDecorators(lab.AFTER, state === 'none' ? {} : { diffFrom: lab.BEFORE });
                const before = diagram.getDiff();
                let isCleared = false;
                if (state === 'fading') void diagram.clearDiff(200).then(() => (isCleared = true));
                await Promise.resolve();
                const first = document.querySelector('.mdag-node');
                const isRedrawn = () => document.querySelector('.mdag-node') !== first;
                lab.log.length = 0;
                await arrive();
                const now = { redrawn: isRedrawn(), shown: lab.shown(diagram), sameDiff: diagram.getDiff() === before, cleared: isCleared, layouts: lab.log.length };
                await lab.sleep(300);
                result[state] = { now, later: { redrawn: isRedrawn(), shown: lab.shown(diagram), cleared: isCleared, layouts: lab.log.length } };
            }
            return result;
        });
        expect(found.none).toEqual({ now: { redrawn: true, shown: null, sameDiff: true, cleared: false, layouts: 1 }, later: { redrawn: true, shown: null, cleared: false, layouts: 1 } });
        expect(found.shown).toEqual({ now: { redrawn: true, shown: AFTER_DIFF, sameDiff: true, cleared: false, layouts: 1 }, later: { redrawn: true, shown: AFTER_DIFF, cleared: false, layouts: 1 } });
        // 薄れ終わりの配置と、待たせた描き直しの配置
        expect(found.fading).toEqual({ now: { redrawn: false, shown: null, sameDiff: false, cleared: false, layouts: 0 }, later: { redrawn: true, shown: null, cleared: true, layouts: 2 } });
    });

    test('枝の開閉と詳細の見せ方: 出しているなら getVisibleDiff が今の図に合う。薄れているなら薄れ続ける', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const before = '---\nmarkdag: {}\n---\n# 題\n\n- 親\n    > 前の説明\n\n    - 子\n';
            const after = '---\nmarkdag: {}\n---\n# 題\n\n- 親\n    > 後の説明\n\n    - 子\n    - 孫\n';
            const diagram = lab.draw(after, { diffFrom: before });
            const look = () => {
                const visible = diagram.getVisibleDiff();
                return visible && { nodes: visible.nodes.map(({ id, shown, hidden }) => [id, shown.map(({ kind }) => kind), hidden.map(({ kind }) => kind)]), closed: visible.closed };
            };
            const open = look();
            diagram.view.setFolded([2]);
            const closed = look();
            diagram.view.setFolded([]);
            diagram.view.setOptions({ details: 'always' });
            const always = look();
            let isCleared = false;
            void diagram.clearDiff(200).then(() => (isCleared = true));
            await Promise.resolve();
            diagram.view.setFolded([2]);
            diagram.view.setOptions({ details: 'hover' });
            await lab.sleep(0);
            const fading = { visible: look(), cleared: isCleared };
            await lab.sleep(300);
            return { open, closed, always, fading, cleared: isCleared, folded: diagram.view.getFolded() };
        });
        expect(found.open).toEqual({ nodes: [[2, [], ['details']], [4, [], []]], closed: [] });
        expect(found.closed).toEqual({ nodes: [[2, [], ['details']]], closed: [{ id: 2, added: 1, changed: 0, moved: 0, removed: 0 }] });
        expect(found.always).toEqual({ nodes: [[2, ['details'], []], [4, [], []]], closed: [] });
        expect(found.fading).toEqual({ visible: null, cleared: false });
        expect(found.cleared).toBe(true);
        expect(found.folded).toEqual([2]);
    });

    test('線とグループの選択、検索、画像の到着では、状態が変わらない', async ({ page }) => {
        const found = await page.evaluate(async (states) => {
            const { lab } = window as unknown as DiffLabWindow;
            const before = '---\nmarkdag:\n    groups:\n        team:\n            label: チーム\n    relations:\n        depends:\n            - $a -> $b\n---\n# 題\n\n- 一つ目 $a %team\n- 二つ目 $b\n- 前だけ\n';
            const after = before.replace('前だけ', '後だけ');
            const steps: unknown[] = [];
            for (const act of ['線', 'グループ', '検索', '画像']) {
                for (const state of states) {
                    const events: string[] = [];
                    const diagram = lab.draw(after, {
                        ...(state === 'none' ? {} : { diffFrom: before }),
                    });
                    diagram.view.addHooks({ onSelectEdge: (edge) => void events.push(edge ? '線' : ''), onSelectGroup: (id) => void events.push(id ? 'グループ' : '') });
                    let cleared = false;
                    if (state === 'fading') void diagram.clearDiff(400).then(() => (cleared = true));
                    await Promise.resolve();
                    const wasShown = lab.shown(diagram);
                    if (act === '線') diagram.view.selectEdge(document.querySelector<HTMLElement>('#host .mdag-edge-hit, #host [data-key^="depends"]')?.dataset.key ?? '');
                    if (act === 'グループ') diagram.view.selectGroup('team');
                    if (act === '検索') {
                        const search = lab.core.attachSearch(diagram.view);
                        search.open();
                        if (search.isOpen) events.push('検索');
                    }
                    if (act === '画像') {
                        const image = document.createElement('img');
                        const loaded = new Promise((resolve) => image.addEventListener('load', resolve));
                        image.src = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>')}`;
                        document.querySelector('.mdag-node[data-id="2"] .mdag-content')?.append(image);
                        await loaded;
                        events.push('画像');
                    }
                    await lab.sleep(100);
                    const now = { shown: lab.shown(diagram), cleared };
                    await lab.sleep(400);
                    steps.push({ act, state, events, wasShown, now, later: { shown: lab.shown(diagram), cleared } });
                }
            }
            return steps;
        }, STATES);
        const expected = ['線', 'グループ', '検索', '画像'].flatMap((act) =>
            STATES.map((state) => {
                const shown = state === 'shown' ? ['changed 後だけ'] : null;
                return { act, state, events: [act], wasShown: shown, now: { shown, cleared: false }, later: { shown, cleared: state === 'fading' } };
            }),
        );
        expect(found).toEqual(expected);
    });

    test('destroy: 要素を空にし、Promise を解決し、あとから何も起こさない', async ({ page }) => {
        for (const state of STATES) {
            const { now, later } = await run(page, state, ({ diagram }) => diagram.destroy());
            expect(now, state).toEqual({ shown: null, cleared: state === 'fading', layouts: 0 });
            expect(later, state).toEqual(now);
            expect(await page.evaluate(() => document.querySelector('#host')?.outerHTML)).toBe('<div id="host"></div>');
        }
    });

    test('捨てた図では、clearDiff はすぐ解決し、getDiff と getVisibleDiff は null', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const { diagram } = await lab.diagramIn('shown');
            const { view } = diagram;
            diagram.destroy();
            await Promise.all([diagram.clearDiff(), view.clearDiff(50)]);
            diagram.update(lab.NEXT, { diffFrom: lab.BEFORE });
            return [diagram.getDiff(), diagram.getVisibleDiff(), view.getDiff(), view.getVisibleDiff()];
        });
        expect(found).toEqual([null, null, null, null]);
    });
});

// 時間を渡さない既読は、描いているノードと残像を合わせて 500 を超えると、薄れさせない
test.describe('大きな図の既読', () => {
    interface Drawn {
        // 描いているノードと残像
        drawn: number;
        fades: boolean;
    }
    type Clear = (args: { diagram: MarkdagDiagram; lab: DiffLabWindow['lab'] }) => void;
    // 題と、書き換えた項目を含めて nodes 個のノードがある図。closed 個は閉じた枝の中、gone 個は消えたもの
    const clearIn = (page: Page, { nodes, closed = 0, gone = 0 }: { nodes: number; closed?: number; gone?: number }, clear: Clear, options = '{}'): Promise<Drawn> =>
        page.evaluate(
            async ([nodes, closed, gone, clear, options]) => {
                const { lab } = window as unknown as DiffLabWindow;
                const items = (count: number, name: string, head = ''): string => Array.from({ length: count }, (_, index) => `${head}- ${name} ${index}\n`).join('');
                const doc = (word: string, rest: string): string => `---\nmarkdag: {}\n---\n\n# 計画\n\n- ${word} 見出し\n${items(closed as number, '中', '    ')}${items((nodes as number) - (closed as number) - 2, '項目')}${rest}`;
                const diagram = lab.draw(doc('後の', ''), { ...(new Function(`return (${options})`)() as RenderOptions), diffFrom: doc('前の', items(gone as number, '消える')) });
                if ((closed as number) > 0) diagram.view.setFolded([2]);
                (new Function('args', `(${clear})(args)`) as (args: unknown) => void)({ diagram, lab });
                await Promise.resolve();
                const root = document.querySelector('#host') as HTMLElement;
                const fades = root.hasAttribute('data-diff-fading');
                if (fades !== root.hasAttribute('data-diff')) throw new Error('薄れていないのに、差分が残っている');
                const layers = document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node, .mdag-diff-ghosts > .mdag-node');
                return { drawn: [...layers].filter(({ style }) => style.display !== 'none').length, fades };
            },
            [nodes, closed, gone, clear.toString(), options] as const,
        );
    const byDefault: Clear = ({ diagram }) => void diagram.clearDiff();

    test('500 までは薄れ、501 からはすぐ消える。閉じた枝の中は数えず、残像は数える', async ({ page }) => {
        expect(await clearIn(page, { nodes: 500 }, byDefault), '500').toEqual({ drawn: 500, fades: true });
        expect(await clearIn(page, { nodes: 501 }, byDefault), '501').toEqual({ drawn: 501, fades: false });
        expect(await clearIn(page, { nodes: 520, closed: 20 }, byDefault), '閉じて 500').toEqual({ drawn: 500, fades: true });
        expect(await clearIn(page, { nodes: 521, closed: 20 }, byDefault), '閉じて 501').toEqual({ drawn: 501, fades: false });
        expect(await clearIn(page, { nodes: 499, gone: 1 }, byDefault), '残像を足して 500').toEqual({ drawn: 500, fades: true });
        // 消えたあとなので、残像はもう描いていない
        expect(await clearIn(page, { nodes: 500, gone: 1 }, byDefault), '残像を足して 501').toEqual({ drawn: 500, fades: false });
    });

    test('配置を外の関数が決める図は、残像を描かないので数えない', async ({ page }) => {
        const override = '{ layoutOverride: ({ nodes }) => ({ rects: new Map(nodes.map(({ id, width, height }, index) => [id, { x: 0, y: index * 30, width, height }])), edges: [] }) }';
        expect(await clearIn(page, { nodes: 500, gone: 1 }, byDefault, override)).toEqual({ drawn: 500, fades: true });
    });

    test('時間を渡したら、図の大きさによらず、その時間で薄れる。0 はすぐ消える', async ({ page }) => {
        expect((await clearIn(page, { nodes: 501 }, ({ diagram }) => void diagram.clearDiff(1500))).fades).toBe(true);
        expect((await clearIn(page, { nodes: 501 }, ({ diagram }) => void diagram.view.clearDiff(60))).fades).toBe(true);
        expect((await clearIn(page, { nodes: 20 }, ({ diagram }) => void diagram.clearDiff(0))).fades).toBe(false);
        // 薄れている途中で、時間を渡さずにもう 1 度呼んでも、打ち切らない
        const again: Clear = ({ diagram }) => {
            void diagram.clearDiff(1500);
            queueMicrotask(() => void diagram.clearDiff());
        };
        expect((await clearIn(page, { nodes: 501 }, again)).fades).toBe(true);
        await page.waitForTimeout(100);
        expect(await page.evaluate(() => document.querySelector('#host')?.hasAttribute('data-diff-fading'))).toBe(true);
    });

    test('数えるのは、始めるとき。呼んだあとの同じコードの中で枝を閉じて 500 になれば薄れ、開いて 501 になればすぐ消える', async ({ page }) => {
        const thenClose: Clear = ({ diagram }) => {
            diagram.view.setFolded([]);
            void diagram.clearDiff();
            diagram.view.setFolded([2]);
        };
        expect(await clearIn(page, { nodes: 501, closed: 1 }, thenClose)).toEqual({ drawn: 500, fades: true });
        const thenOpen: Clear = ({ diagram }) => {
            void diagram.clearDiff();
            diagram.view.setFolded([]);
        };
        expect(await clearIn(page, { nodes: 501, closed: 1 }, thenOpen)).toEqual({ drawn: 501, fades: false });
    });

    test('編集の窓口でも同じ', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const doc = (word: string, count: number): string => `---\nmarkdag: {}\n---\n\n# 計画\n\n- ${word} 見出し\n${Array.from({ length: count - 2 }, (_, index) => `- 項目 ${index}\n`).join('')}`;
            const fades: boolean[] = [];
            for (const [count, ms] of [[500, undefined], [501, undefined], [501, 1500]] as const) {
                const editor = lab.edit(doc('後の', count), { diffFrom: doc('前の', count) });
                void editor.clearDiff(ms);
                await Promise.resolve();
                fades.push(document.querySelector('#host')?.hasAttribute('data-diff-fading') ?? false);
            }
            return fades;
        });
        expect(found).toEqual([true, false, true]);
    });
});

test.describe('更新の呼び出し', () => {
    test('render の diffFrom で、初めの描画から差分を出す。1 回の更新で、ノードの要素を作るのは 1 回', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as DiffLabWindow;
            const decorated: number[] = [];
            const options: RenderOptions = { hooks: { decorateNode: ({ node }) => void decorated.push(node.id) } };
            const created: Element[] = [];
            const create = document.createElement.bind(document);
            document.createElement = ((name: string) => {
                const element = create(name);
                if (name === 'div') created.push(element);
                return element;
            }) as typeof document.createElement;
            const nodes = () => created.splice(0).filter((element) => element.matches('.mdag-node:not(.mdag-diff-ghost)')).length;
            lab.log.length = 0;
            const diagram = lab.draw(lab.AFTER, { ...options, diffFrom: lab.BEFORE });
            const first = { shown: lab.shown(diagram), nodes: nodes(), decorated: decorated.splice(0), layouts: lab.log.splice(0).length };
            diagram.update(lab.NEXT, { diffFrom: lab.BEFORE });
            const second = { shown: lab.shown(diagram), nodes: nodes(), decorated: decorated.splice(0), layouts: lab.log.splice(0).length };
            return { first, second };
        });
        expect(found.first).toEqual({ shown: AFTER_DIFF, nodes: 7, decorated: [1, 2, 3, 4, 5, 6, 7], layouts: 1 });
        expect(found.second).toEqual({ shown: ['added 保存', 'added 公開', 'added 見直し', 'removed 古い項目'], nodes: 8, decorated: [1, 2, 3, 4, 5, 6, 7, 8], layouts: 1 });
    });

    test('同じ原文で相手だけを替えると、新しい相手との差分が出る (render と編集の図)', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as DiffLabWindow;
            const diagram = lab.draw(lab.AFTER);
            const steps: unknown[] = [];
            diagram.update(lab.AFTER, { diffFrom: lab.BEFORE });
            steps.push(lab.shown(diagram));
            diagram.update(lab.AFTER, { diffFrom: lab.AFTER });
            steps.push(lab.shown(diagram));
            const editor = lab.edit(lab.AFTER);
            editor.setSource(lab.AFTER, { diffFrom: lab.BEFORE });
            steps.push(lab.shown(editor), editor.undo());
            // 何も渡さない同じ原文は、何もしない (差分も残る)
            lab.log.length = 0;
            editor.setSource(lab.AFTER);
            steps.push(lab.shown(editor), lab.log.length);
            editor.setSource(lab.NEXT);
            steps.push(lab.shown(editor));
            return steps;
        });
        expect(found).toEqual([AFTER_DIFF, [], AFTER_DIFF, false, AFTER_DIFF, 0, null]);
    });

    test('参照先の中身だけを替えると、図と差分の両方に出る。渡さなければ前の値のまま', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as DiffLabWindow;
            const source = '---\nmarkdag:\n    types:\n        $ref: ./types.yaml\n    tags:\n        lint: warning\n        keys:\n            size: { type: size }\n    icons:\n        $ref: ./icons.yaml\n---\n# 題\n\n- 項目 :star: #size:s\n';
            const types = (values: string[]) => ({ './types.yaml': { size: { type: 'enum', values } } });
            const icons = (emoji: string) => ({ './icons.yaml': { star: emoji } });
            const diagram = lab.draw(source, { types: types(['m']), icons: icons('⭐') });
            const look = () => ({ codes: diagram.diagnostics.map(({ code }) => code), text: lab.texts()[1], external: diagram.getDiff()?.external.map(({ kind, status }) => `${kind} ${status}`) ?? null });
            const steps = [look()];
            const base = { source, types: types(['m']), icons: icons('⭐') };
            diagram.update(source, { types: types(['s', 'm']), diffFrom: base });
            steps.push(look());
            diagram.update(source, { icons: icons('🔥'), diffFrom: base });
            steps.push(look());
            diagram.update(source);
            steps.push(look());
            return steps;
        });
        const [first, second, third, last] = found;
        expect(first?.codes.length).toBeGreaterThan(0);
        expect(first?.external).toBeNull();
        expect(second).toEqual({ codes: [], text: first?.text, external: ['types changed'] });
        expect(third?.text).toContain('🔥');
        expect(third).toEqual({ codes: [], text: third?.text, external: ['types changed', 'icons changed'] });
        expect(last).toEqual({ codes: [], text: third?.text, external: null });
    });

    const REFERRING = '---\nmarkdag:\n    types:\n        $ref: ./types.yaml\n    tags:\n        lint: warning\n        keys:\n            size: { type: size }\n    icons:\n        $ref: ./icons.yaml\n---\n# 題\n\n- 項目 :gh: #size:s\n';
    test('渡した参照先の入れ子をあとから書き換えても、描き直しは受け取ったときの中身で比べて描く (render、update、prepareViewDiff)', async ({ page }) => {
        const found = await page.evaluate((source) => {
            const { lab } = window as unknown as DiffLabWindow;
            const types = () => ({ './types.yaml': { size: { type: 'enum', values: ['m'] } } });
            const icons = (name: string) => ({ './icons.yaml': { gh: name } });
            const steps: Record<string, unknown> = {};
            for (const way of ['render', 'update', 'update のあとの差分'] as const) {
                const next = { types: types(), icons: icons('set:new') };
                const base = { source, types: types(), icons: icons('set:old') };
                let redraw = (): void => undefined;
                const hooks: RenderOptions['hooks'] = { onDocument: ({ api, doc }) => void (redraw = () => api.update(doc.source)) };
                const resolveIcon = (ref: string): string => lab.svg({ 'set:new': 11, 'set:old': 12, 'set:late': 13 }[ref] ?? 0);
                const diagram = way === 'render' ? lab.draw(source, { ...next, diffFrom: base, hooks, resolveIcon }) : lab.draw(source, { ...(way === 'update' ? {} : next), hooks, resolveIcon });
                if (way !== 'render') diagram.update(source, { ...(way === 'update' ? next : {}), diffFrom: base });
                const look = () => ({
                    logo: lab.logos('.mdag-node'),
                    codes: diagram.diagnostics.map(({ code }) => code),
                    redefined: diagram.getDiff()?.nodes.flatMap(({ icons }) => icons?.flatMap((icon) => icon.redefined) ?? []),
                    from: diagram.getDiff()?.definitions.iconAliases.changed.map(({ from, to }) => [JSON.stringify(from), JSON.stringify(to)].map((text) => /set:\w+/.exec(text)?.[0])),
                });
                const before = look();
                next.icons['./icons.yaml'].gh = 'set:late';
                next.types['./types.yaml'].size.values.push('s');
                base.icons['./icons.yaml'].gh = 'set:late';
                base.types['./types.yaml'].size.values.push('s');
                redraw();
                steps[way] = { before, isSame: JSON.stringify(look()) === JSON.stringify(before) };
            }
            const input = { source, types: types(), icons: icons('set:new') };
            const prepared = lab.core.prepareViewDiff(input, source);
            const alias = () => prepared.base.model.icons.aliases.get('gh')?.ref;
            const first = alias();
            input.icons['./icons.yaml'].gh = 'set:late';
            return { steps, prepared: [first, alias()] };
        }, REFERRING);
        const before = { logo: [11], codes: ['tag-type'], redefined: ['gh'], from: [['set:old', 'set:new']] };
        for (const [way, step] of Object.entries(found.steps)) expect(step, way).toEqual({ before: { ...before, codes: expect.any(Array) as unknown }, isSame: true });
        expect(found.prepared).toEqual(['set:new', 'set:new']);
    });

    test('差分を使わない間は、render に渡した参照先を書き換えると、次の描き直しに効く。差分を出したあと、なしに戻しても同じ', async ({ page }) => {
        const found = await page.evaluate((source) => {
            const { lab } = window as unknown as DiffLabWindow;
            const icons = { './icons.yaml': { gh: 'set:a' } };
            const widths: Record<string, number> = { 'set:a': 1, 'set:b': 2, 'set:c': 3, 'set:d': 4 };
            const diagram = lab.draw(source, { icons, resolveIcon: (ref) => lab.svg(widths[ref] ?? 0) });
            const steps = [lab.logos('.mdag-nodes')];
            const write = (name: string): void => void (icons['./icons.yaml'].gh = name);
            write('set:b');
            diagram.update(source);
            steps.push(lab.logos('.mdag-nodes'));
            // 差分を出している間は、出すと決めたときの中身
            write('set:c');
            diagram.update(source, { diffFrom: '# 前\n' });
            write('set:d');
            diagram.view.setFolded([]);
            steps.push(lab.logos('.mdag-nodes'));
            diagram.update(source);
            steps.push(lab.logos('.mdag-nodes'));
            return steps;
        }, REFERRING);
        expect(found).toEqual([[1], [2], [3], [4]]);
    });

    test('同じパスのロゴの SVG だけを替えると、図の絵が替わる。resolveIcon の返事は、遅れて届いても logos の絵を替えない', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const source = '---\nmarkdag:\n    icons:\n        own: ./own.svg\n        other: ./other.svg\n    groups:\n        team:\n            icon: own\n            label: チーム\n---\n# 題\n\n- 項目 :own: %team\n- 別 :other:\n';
            const { svg } = lab;
            const asked: string[] = [];
            const answers = new Map<string, (svg: string) => void>();
            const arrived: string[] = [];
            const diagram = lab.draw(source, {
                resolveIcon: (ref) => {
                    asked.push(ref);
                    return new Promise((resolve) => answers.set(ref, resolve));
                },
            });
            diagram.view.addHooks({ onIconSvg: (ref) => void arrived.push(ref) });
            const names = () => lab.logos();
            const steps: unknown[] = [names()];
            diagram.update(source, { logos: { './own.svg': svg(1) } });
            steps.push(names());
            diagram.update(source, { logos: { './own.svg': svg(2) }, diffFrom: { source, logos: { './own.svg': svg(1) } } });
            steps.push(names(), diagram.getDiff()?.external);
            answers.get('./own.svg')?.(svg(7));
            await lab.sleep(0);
            steps.push(names(), arrived.splice(0));
            // 既読にしたあとも、渡した絵のまま
            await diagram.clearDiff(0);
            steps.push(names());
            // 表から消えたパスは、resolveIcon の道に戻る (前に届いた返事を使う)
            diagram.update(source, { logos: {} });
            steps.push(names());
            // もう 1 度渡せば、届いている返事があっても渡した絵になる
            diagram.update(source, { logos: { './own.svg': svg(1) } });
            steps.push(names(), [...asked]);
            return steps;
        });
        const [none, one, two, external, late, notified, cleared, back, again, asked] = found as [number[], number[], number[], unknown, number[], string[], number[], number[], number[], string[]];
        expect(none).toEqual([]);
        expect(new Set(one)).toEqual(new Set([1]));
        expect(new Set(two)).toEqual(new Set([2]));
        expect(external).toEqual([{ kind: 'logo', ref: './own.svg', status: 'changed' }]);
        expect(late).toEqual(two);
        expect(notified).toEqual([]);
        expect(cleared).toEqual(two);
        expect(new Set(back)).toEqual(new Set([7]));
        expect(again).toEqual(one);
        expect(asked).toEqual(['./own.svg', './other.svg']);
    });

    test('初めから logos にあるパスは resolveIcon に聞かない。set:name は logos に書いても使わない', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as DiffLabWindow;
            const source = '---\nmarkdag:\n    icons:\n        own: ./own.svg\n        gh: set:github\n---\n# 題\n\n- 項目 :own: :gh:\n';
            const { svg } = lab;
            const asked: string[] = [];
            lab.draw(source, {
                logos: { './own.svg': svg(1), 'set:github': svg(2) },
                resolveIcon: (ref) => {
                    asked.push(ref);
                    return svg(3);
                },
            });
            return { asked, names: lab.logos() };
        });
        expect(found).toEqual({ asked: ['set:github'], names: [1, 3] });
    });

    test('入力の形が違う更新は MarkdagError を投げ、原文、参照先、図、差分、履歴、編集中の入力のどれも変えない', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const wrong: Array<[string, unknown, unknown]> = [
                ['後の原文', 1, { diffFrom: lab.BEFORE }],
                ['前の原文', lab.NEXT, { diffFrom: { source: 1 } }],
                ['前が null', lab.NEXT, { diffFrom: null }],
                ['前の types', lab.NEXT, { diffFrom: { source: lab.BEFORE, types: [] } }],
                ['types', lab.NEXT, { types: 'x' }],
                ['icons', lab.NEXT, { icons: [] }],
                ['logos', lab.NEXT, { logos: { './own.svg': 1 } }],
            ];
            const thrown = (act: () => unknown): string => {
                try {
                    act();
                    return 'なし';
                } catch (error) {
                    return `${(error as Error).name} ${(error as { code?: string }).code}`;
                }
            };
            const asked: string[] = [];
            const { diagram } = await lab.diagramIn('shown', { hooks: { beforeUpdate: () => void asked.push('beforeUpdate') } });
            const state = () => JSON.stringify([diagram.source, diagram.diagnostics, document.querySelector('#host')?.outerHTML, diagram.getDiff()]);
            const before = state();
            const errors = wrong.map(([name, markdown, options]) => [name, thrown(() => diagram.update(markdown as string, options as object)), state() === before]);
            const untouched = [asked.length, lab.log.length];
            // 書き換えたあとの更新にも、断った参照先が残っていない
            diagram.update(lab.NEXT, { diffFrom: lab.AFTER });
            const after = lab.shown(diagram);

            const editor = lab.edit(lab.AFTER, { diffFrom: lab.BEFORE });
            const node = document.querySelector<HTMLElement>('.mdag-node[data-id="4"] .mdag-content')!;
            node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
            const input = () => document.querySelector<HTMLElement>('#host input, #host textarea, #host [contenteditable]');
            const opened = input();
            const inEditor = wrong.map(([name, markdown, options]) => [name, thrown(() => editor.setSource(markdown as string, options as object)), input() === opened && opened !== null, editor.getSource() === lab.AFTER, lab.shown(editor)?.length, editor.undo()]);

            const hosted = lab.host();
            const drawn = [{ diffFrom: 1 }, { logos: { a: 1 } }, { diffFrom: lab.BEFORE, types: 'x' }].map((options) => [thrown(() => lab.core.render(hosted, lab.AFTER, options as object)), hosted.outerHTML]);
            return { errors, untouched, after, inEditor, drawn };
        });
        for (const [name, error, same] of found.errors) expect([error, same], String(name)).toEqual(['MarkdagError invalid-input', true]);
        expect(found.untouched).toEqual([0, 0]);
        expect(found.after).toEqual(['added 見直し']);
        for (const [name, ...rest] of found.inEditor) expect(rest, String(name)).toEqual(['MarkdagError invalid-input', true, true, 3, false]);
        expect(found.drawn).toEqual(Array.from({ length: 3 }, () => ['MarkdagError invalid-input', '<div id="host"></div>']));
    });

    test('取りやめた更新では、参照先も、編集中の入力も変わらない', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as DiffLabWindow;
            const source = '---\nmarkdag:\n    icons:\n        own: ./own.svg\n---\n# 題\n\n- 項目 :own:\n';
            const { svg } = lab;
            let isRefused = true;
            const editor = lab.edit(source, { logos: { './own.svg': svg(1) }, hooks: { beforeUpdate: () => !isRefused } });
            const node = document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-content')!;
            node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
            const input = document.querySelector('#host input, #host textarea, #host [contenteditable]');
            const names = () => lab.logos('.mdag-node');
            editor.setSource(source, { logos: { './own.svg': svg(2) }, diffFrom: '# 前\n' });
            const refused = { names: names(), input: input !== null && document.contains(input), diff: lab.shown(editor), undo: editor.undo() };
            isRefused = false;
            editor.setSource(`${source}- 足した\n`);
            return { refused, names: names() };
        });
        expect(found).toEqual({ refused: { names: [1], input: true, diff: null, undo: false }, names: [1] });
    });
});

test('更新のオプションは、クラスの getter でも読み、読むのは 1 度だけ (図の update と、編集の窓口の setSource)', async ({ page }) => {
    const found = await page.evaluate(() => {
        const { lab } = window as unknown as DiffLabWindow;
        let reads: string[] = [];
        class Compare {
            get diffFrom(): string {
                reads.push('diffFrom');
                return reads.filter((name) => name === 'diffFrom').length === 1 ? '# 前\n' : '# 2 度目\n';
            }
            get logos(): Record<string, string> {
                reads.push('logos');
                return {};
            }
        }
        const source = '# 今\n';
        const seen = [];
        const diagram = lab.draw(source);
        diagram.update(source, new Compare());
        seen.push({ reads: reads.sort().join(), shown: lab.shown(diagram) });
        reads = [];
        const editor = lab.edit(source, {});
        editor.setSource(source, new Compare());
        seen.push({ reads: reads.sort().join(), shown: lab.shown(editor) });
        return seen;
    });
    expect(found.map(({ reads }) => reads)).toEqual(['diffFrom,logos', 'diffFrom,logos']);
    expect(found.map(({ shown }) => shown)).toEqual([['changed 今'], ['changed 今']]);
});

test.describe('フックとの組み合わせ', () => {
    test('同じ原文でも、フックの出力が変わったら比べ直す。変わらなければ比べた結果を使い回す', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            let extra = '';
            const { diagram, arrive } = lab.drawWithDecorators(lab.AFTER, { diffFrom: lab.BEFORE, hooks: { transformSource: ({ source }) => (source === lab.BEFORE ? source : `${source}${extra}`) } });
            const first = diagram.getDiff();
            await arrive();
            const same = diagram.getDiff() === first;
            extra = '- フックが足した\n';
            await arrive();
            return { same, shown: lab.shown(diagram) };
        });
        expect(found).toEqual({ same: true, shown: ['added 保存', 'added 公開', 'added フックが足した', 'removed 古い項目'] });
    });

    // 前の原文の変換でも、更新は後の原文の変換と同じく断る。例外を捕まえたフックの書き換えは残り、捕まえないフックは、後の変換と同じくそれだけを飛ばす
    for (const [name, isCaught, extra] of [
        ['断られた例外を捕まえれば、書き換えは前の原文にも効く', true, []],
        ['捕まえなければ、前の原文ではそのフックを飛ばす', false, ['added どちらにも足す']],
    ] as const) {
        test(`前の原文にも、変換したあとの文を比べる。前の原文のフックが api.update を呼んでも、今の図は変わらない (${name})`, async ({ page }) => {
            const found = await page.evaluate(async (isCaught) => {
                const { lab } = window as unknown as DiffLabWindow;
                const changed: string[] = [];
                const codes: string[] = [];
                const { diagram } = await lab.diagramIn('none', {
                    onChange: () => void changed.push('onChange'),
                    hooks: {
                        transformSource: ({ source, api }) => {
                            try {
                                if (source === lab.BEFORE) api.update('# 書き換え\n');
                            } catch (error) {
                                codes.push((error as { code: string }).code);
                                if (!isCaught) throw error;
                            }
                            return `${source}- どちらにも足す\n`;
                        },
                    },
                });
                diagram.update(lab.AFTER, { diffFrom: lab.BEFORE });
                return { shown: [...(lab.shown(diagram) ?? [])].sort(), source: diagram.source === lab.AFTER, changed, codes, drawn: lab.texts().includes('どちらにも足す') };
            }, isCaught);
            expect(found).toEqual({ shown: [...AFTER_DIFF, ...extra].sort(), source: true, changed: [], codes: ['update-in-transform'], drawn: true });
        });
    }

    test('前の原文の変換でも、api.getFolded と getTransform は今の図の値を返す。同じ原文どうしなら差分は出ない', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const seen: string[] = [];
            const diagram = lab.draw(lab.AFTER, {
                hooks: {
                    transformSource: ({ source, api }) => {
                        seen.push(JSON.stringify([api.getFolded(), api.getTransform()]));
                        return api.getFolded().length > 0 ? `${source}\n## 閉じている\n` : undefined;
                    },
                },
            });
            diagram.view.setFolded([2]);
            diagram.view.setTransform({ x: 5, y: 6, k: 0.5 });
            seen.length = 0;
            diagram.update(lab.AFTER, { diffFrom: lab.AFTER });
            return { seen, shown: lab.shown(diagram), texts: lab.texts().at(-1) };
        });
        expect(found).toEqual({ seen: Array(2).fill('[[2],{"x":5,"y":6,"k":0.5}]'), shown: [], texts: '閉じている' });
    });

    test('前の原文の変換にも、後の原文の変換と同じ ctx.doc を見せる。同じ原文どうしなら差分は出ない', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as DiffLabWindow;
            const seen: unknown[] = [];
            const diagram = lab.draw('# Release\n', {
                hooks: {
                    transformSource: ({ source, doc }) => {
                        seen.push([source, doc.source, doc.nodes().map((node) => node.text)]);
                        return doc.nodes().length === 0 ? source : source.replace('Release', 'Transformed');
                    },
                },
            });
            const first = seen.splice(0);
            diagram.update('# Release\n', { diffFrom: '# Release\n' });
            const same = { diff: diagram.getDiff()?.sourceChanged, shown: lab.shown(diagram), texts: lab.texts(), seen: seen.splice(0) };
            diagram.update('# 次\n', { diffFrom: '# 前\n' });
            return { first, same, seen: seen.splice(0) };
        });
        expect(found.first).toEqual([['# Release\n', '# Release\n', []]]);
        const drawn = ['# Release\n', '# Release\n', ['Release']];
        expect(found.same).toEqual({ diff: false, shown: [], texts: ['Transformed'], seen: [drawn, drawn] });
        // 今の原文は、更新すると決めた時点で新しいものになっている
        expect(found.seen).toEqual([['# 前\n', '# 次\n', ['Transformed']], ['# 次\n', '# 次\n', ['Transformed']]]);
    });

    test('薄れている間に飾りが届き、新しい差分で更新したら、新しい差分が残り、余分に描き直さない', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as DiffLabWindow;
            const { diagram, arrive } = lab.drawWithDecorators(lab.AFTER, { diffFrom: lab.BEFORE });
            void diagram.clearDiff(150);
            await arrive();
            lab.log.length = 0;
            diagram.update(lab.NEXT, { diffFrom: lab.AFTER });
            await lab.sleep(300);
            return { shown: lab.shown(diagram), layouts: lab.log.length };
        });
        expect(found).toEqual({ shown: ['added 見直し'], layouts: 1 });
    });

    const TAGGED = '---\nmarkdag:\n    tags:\n        display: hover\n---\n# 題\n\n- 項目 #owner:a\n- 別\n';
    const UNTAGGED = TAGGED.replace(' #owner:a', '');
    async function openDiffPopover(page: Page): Promise<void> {
        await page.hover('.mdag-node[data-id="2"] .mdag-content');
        await expect(page.locator('.mdag-popover')).toBeVisible();
    }

    test('消えたタグだけのノードの吹き出しは、既読で閉じる。閉じた知らせの中で新しい差分に更新しても、その差分が残る', async ({ page }) => {
        await page.evaluate(
            ({ before, after }) => {
                const target = window as unknown as DiffLabWindow & { diagram: MarkdagDiagram; hidden: unknown[] };
                const { lab } = target;
                target.hidden = [];
                target.diagram = lab.draw(after, {
                    diffFrom: before,
                    hooks: {
                        onDetailsHide: ({ node }) => {
                            target.hidden.push([node.text, target.diagram.getDiff()]);
                            if (target.hidden.length === 1) target.diagram.update(after, { diffFrom: `${after}- 前だけ\n` });
                        },
                    },
                });
            },
            { before: TAGGED, after: UNTAGGED },
        );
        await openDiffPopover(page);
        const found = await page.evaluate(async () => {
            const { lab, diagram, hidden } = window as unknown as DiffLabWindow & { diagram: MarkdagDiagram; hidden: unknown[] };
            lab.log.length = 0;
            await diagram.clearDiff(100);
            const shown = lab.shown(diagram);
            await lab.sleep(200);
            return { hidden, shown, later: lab.shown(diagram), popover: document.querySelector<HTMLElement>('.mdag-popover')?.hidden, layouts: lab.log.length };
        });
        expect(found).toEqual({ hidden: [['項目', null]], shown: ['removed 前だけ'], later: ['removed 前だけ'], popover: true, layouts: 2 });
    });

    test('既読の配置の onLayout で別のドキュメントに更新したら、前の吹き出しの知らせは来ない。Promise は解決する', async ({ page }) => {
        await page.evaluate(
            ({ before, after }) => {
                const target = window as unknown as DiffLabWindow & { diagram: MarkdagDiagram; hidden: string[]; next: string | null };
                target.hidden = [];
                target.next = null;
                target.diagram = target.lab.draw(after, {
                    diffFrom: before,
                    onLayout: () => {
                        const { next } = target;
                        target.next = null;
                        if (next !== null) target.diagram.update(next);
                    },
                    hooks: { onDetailsHide: ({ node }) => void target.hidden.push(node.text) },
                });
            },
            { before: TAGGED, after: UNTAGGED },
        );
        await openDiffPopover(page);
        const found = await page.evaluate(async () => {
            const target = window as unknown as DiffLabWindow & { diagram: MarkdagDiagram; hidden: string[]; next: string | null };
            target.next = '# 別のドキュメント\n\n- 項目 2\n';
            await target.diagram.clearDiff(50);
            return { hidden: target.hidden, texts: target.lab.texts(), popover: document.querySelector<HTMLElement>('.mdag-popover')?.hidden };
        });
        expect(found).toEqual({ hidden: [], texts: ['別のドキュメント', '項目 2'], popover: true });
    });

    test('差分のない部分もある吹き出しは、既読にしても開いたまま', async ({ page }) => {
        const source = '---\nmarkdag: {}\n---\n# 題\n\n- 項目\n    > 後の説明\n- 別\n';
        await page.evaluate((after) => {
            const target = window as unknown as DiffLabWindow & { diagram: MarkdagDiagram };
            target.diagram = target.lab.draw(after, { diffFrom: after.replace('後の', '前の') });
        }, source);
        await openDiffPopover(page);
        const text = await page.evaluate(async () => {
            const { diagram } = window as unknown as DiffLabWindow & { diagram: MarkdagDiagram };
            await diagram.clearDiff(0);
            const popover = document.querySelector<HTMLElement>('.mdag-popover');
            return popover?.hidden === false ? popover.textContent?.trim() : null;
        });
        expect(text).toBe('後の説明');
    });

    test('差分つきの更新の途中で、吹き出しが閉じた知らせのフックが api.update を呼んでも、渡した相手との差分が出る', async ({ page }) => {
        const source = '---\nmarkdag: {}\n---\n# 題\n\n- 項目\n    > 説明\n- 別\n';
        await page.evaluate((markdown) => {
            const target = window as unknown as DiffLabWindow & { diagram: MarkdagDiagram };
            let isFirst = true;
            target.diagram = target.lab.draw(markdown, {
                hooks: {
                    onDetailsHide: ({ api }) => {
                        if (isFirst) api.update(`${markdown}- 更新した\n- フックが足した\n`);
                        isFirst = false;
                    },
                },
            });
        }, source);
        await openDiffPopover(page);
        const shown = await page.evaluate((markdown) => {
            const { lab, diagram } = window as unknown as DiffLabWindow & { diagram: MarkdagDiagram };
            diagram.update(`${markdown}- 更新した\n`, { diffFrom: markdown });
            return lab.shown(diagram);
        }, source);
        expect(shown).toEqual(['added 更新した', 'added フックが足した']);
    });
});

test('markdag/core の部品だけを使うアプリも、作った値を橋渡しと図に渡して同じ差分を出せる', async ({ page }) => {
    const found = await page.evaluate(async () => {
        const { lab } = window as unknown as DiffLabWindow;
        const { core } = lab;
        const bridge = core.createHookBridge({ source: () => lab.AFTER });
        const view = new core.MarkdagView(lab.host(), bridge.viewHooks);
        bridge.attach(view);
        const parsed = core.parseDocument(lab.AFTER);
        const model = core.buildModel(parsed.nodes, parsed.frontmatter, lab.AFTER);
        const prepared = core.prepareViewDiff(lab.BEFORE, lab.AFTER);
        bridge.setDocument(parsed, model, true, prepared);
        const steps: unknown[] = [view.getDiff() === prepared.diff, view.getVisibleDiff()?.visible];
        bridge.setDocument(parsed, model, false);
        steps.push(view.getDiff());
        view.setDocument(parsed, model, false, prepared);
        steps.push(view.getDiff() === prepared.diff);
        await view.clearDiff(0);
        steps.push(view.getDiff(), view.getVisibleDiff());
        return steps;
    });
    expect(found).toEqual([true, 3, null, true, null, null]);
});
