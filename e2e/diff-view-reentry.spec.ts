// 図を描いている途中に呼ばれるアプリのコード (フック、カスタム要素、配置の関数) が、既読にするか更新したときの図を確かめる:
// 要素が 2 つにならないこと、同じ知らせを余分に呼ばないこと、差分が残らないこと、例外が片付けを止めないこと
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { DiffLabWindow } from './diff-view-harness';

type ReentryPage = DiffLabWindow & {
    diagram: MarkdagDiagram;
    decorated: number[];
    // 場所ごとに 1 度だけ、描いている途中から呼ぶもの。null なら何もしない
    act: { place: string; run: () => void } | null;
    reach: (place: string) => void;
    options: () => RenderOptions;
    // 図の要素の HTML。図ごとの番号、属性の並び、隠れた吹き出しをそろえる
    shape: () => string;
    ids: () => string[];
};

const HEAD = '---\nmarkdag:\n    groups:\n        g: { label: 組, color: "rgb(200, 0, 0)" }\n---\n\n';
const DETAILS = '\n> 詳細 前 <x-reach></x-reach>\n\n';
const BEFORE = `${HEAD}# A #t:1\n${DETAILS}## 群\n\n- [ ] 一 #k:1\n- 消える\n`;
const AFTER = `${HEAD}# A #t:2\n${DETAILS.replace('前', '後')}## 群 %g\n\n- [x] 一\n\n## B #n\n`;

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.evaluate(() => {
        const target = window as unknown as ReentryPage;
        Object.assign(target, {
            decorated: [],
            act: null,
            reach: (place: string) => {
                const { act } = target;
                if (act?.place !== place) return;
                target.act = null;
                act.run();
            },
            options: (): RenderOptions => ({
                hooks: {
                    decorateNode: ({ node }) => {
                        target.decorated.push(node.id);
                        target.reach(`decorateNode ${node.id}`);
                    },
                    onDetailsHide: () => target.reach('onDetailsHide'),
                    onLayout: () => target.reach('onLayout'),
                },
            }),
            shape: () => {
                const host = document.querySelector('#host')?.cloneNode(true) as HTMLElement;
                host.querySelector('.mdag-popover')?.remove();
                for (const element of host.querySelectorAll('*')) {
                    const attributes = [...element.attributes].map(({ name, value }) => [name, value] as const).sort(([a], [b]) => (a < b ? -1 : 1));
                    for (const [name] of attributes) element.removeAttribute(name);
                    for (const [name, value] of attributes) element.setAttribute(name, value);
                }
                return host.innerHTML.replace(/mdag-svg\d+/g, 'mdag-svg').replace(/mdag-\d+-/g, 'mdag-').replace(/ style=""/g, '');
            },
            ids: () => [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map((element) => element.dataset.id ?? ''),
        });
        customElements.define(
            'x-reach',
            class extends HTMLElement {
                connectedCallback(): void {
                    target.reach('connectedCallback');
                }
            },
        );
    });
});

const openPopover = async (page: Page): Promise<void> => {
    await page.hover('.mdag-node[data-id="1"] .mdag-content');
    await expect(page.locator('.mdag-popover')).toBeVisible();
};

test.describe('描いている途中に既読にする', () => {
    const PLACES = ['decorateNode 1', 'decorateNode 2', 'decorateNode 3', 'decorateNode 4', 'connectedCallback', 'onDetailsHide', 'onLayout'];
    for (const place of PLACES) {
        test(`${place}: 要素は 1 つずつで、decorateNode はノードごとに 1 回。差分は消え、差分なしで更新した図と同じになる`, async ({ page }) => {
            const update = async (isDiff: boolean): Promise<{ ids: string[]; decorated: number[]; shape: string; shown: unknown[]; isReached: boolean }> => {
                await page.mouse.move(0, 0);
                await page.evaluate((before) => {
                    const target = window as unknown as ReentryPage;
                    target.diagram = target.lab.draw(before, target.options());
                }, BEFORE);
                if (place === 'onDetailsHide') await openPopover(page);
                return page.evaluate(
                    async ({ place, before, after, isDiff }) => {
                        const target = window as unknown as ReentryPage;
                        const { lab, diagram } = target;
                        target.decorated.length = 0;
                        const shown: unknown[] = [];
                        let cleared: Promise<void> | null = null;
                        target.act = {
                            place,
                            run: () => {
                                if (!isDiff) return;
                                cleared = diagram.clearDiff(0);
                                shown.push(lab.shown(diagram));
                            },
                        };
                        diagram.update(after, isDiff ? { diffFrom: before } : {});
                        const isReached = target.act === null;
                        const isResolved = await Promise.race([(cleared ?? Promise.resolve()).then(() => true), lab.sleep(200).then(() => false)]);
                        shown.push(lab.shown(diagram), document.querySelectorAll('[data-diff], [data-diff-only], [class*="mdag-diff"]').length, isResolved);
                        return { ids: target.ids(), decorated: [...target.decorated], shape: target.shape(), shown, isReached };
                    },
                    { place, before: BEFORE, after: AFTER, isDiff },
                );
            };
            const plain = await update(false);
            const cleared = await update(true);
            expect(cleared.isReached).toBe(true);
            expect(cleared.ids).toEqual(['1', '2', '3', '4']);
            expect(cleared.decorated).toEqual([1, 2, 3, 4]);
            expect(cleared.shown).toEqual([null, null, 0, true]);
            expect(cleared.shape).toBe(plain.shape);
        });

        test(`${place}: 時間をかけて既読にしても、要素は 1 つずつで、薄れ終わると差分なしの図と同じになる`, async ({ page }) => {
            const errors: string[] = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await page.evaluate((before) => {
                const target = window as unknown as ReentryPage;
                target.diagram = target.lab.draw(before, target.options());
            }, BEFORE);
            if (place === 'onDetailsHide') await openPopover(page);
            const found = await page.evaluate(
                async ({ place, before, after }) => {
                    const target = window as unknown as ReentryPage;
                    const { lab, diagram } = target;
                    target.decorated.length = 0;
                    let cleared: Promise<void> | null = null;
                    target.act = { place, run: () => void (cleared = diagram.clearDiff(80)) };
                    diagram.update(after, { diffFrom: before });
                    const shown: unknown[] = [lab.shown(diagram)];
                    await cleared;
                    shown.push(lab.shown(diagram), document.querySelectorAll('[data-diff], [data-diff-only], [class*="mdag-diff"]').length);
                    const result = { ids: target.ids(), decorated: [...target.decorated], shown, shape: target.shape() };
                    diagram.update(after);
                    const { shape } = target;
                    lab.draw(before, target.options()).update(after);
                    return { ...result, plain: shape() };
                },
                { place, before: BEFORE, after: AFTER },
            );
            expect(found.ids).toEqual(['1', '2', '3', '4']);
            expect(found.decorated).toEqual([1, 2, 3, 4]);
            expect(found.shown).toEqual([null, null, 0]);
            expect(found.shape).toBe(found.plain);
            expect(errors).toEqual([]);
        });
    }

    test('前の差分が薄れている間の更新で、閉じた吹き出しの知らせの中から時間をかけて既読にすると、新しい差分が消えてから解決する', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as ReentryPage;
            const [before, after, next] = [lab.BEFORE, lab.AFTER, lab.NEXT].map((text) => text.replace('- 画面\n', '- 画面\n    > 詳細\n')) as [string, string, string];
            let asked: Promise<void> | null = null;
            let isAsking = false;
            const diagram = lab.draw(after, {
                diffFrom: before,
                details: 'click',
                hooks: {
                    onDetailsHide: () => {
                        if (isAsking) asked ??= diagram.clearDiff(300);
                    },
                },
            });
            document.querySelector<HTMLElement>('.mdag-node[data-id="3"] .mdag-note-mark')?.click();
            void diagram.clearDiff(5000);
            await lab.sleep(50);
            const isFading = document.querySelector('#host')?.hasAttribute('data-diff-fading');
            isAsking = true;
            diagram.update(next, { diffFrom: after });
            let isDone = false;
            void (asked as Promise<void> | null)?.then(() => (isDone = true));
            const look = () => ({ isDone, hasMarks: document.querySelector('#host [data-diff]') !== null });
            await lab.sleep(100);
            const early = look();
            await lab.sleep(500);
            return { isFading, isAsked: asked !== null, early, late: look() };
        });
        expect(found).toEqual({ isFading: true, isAsked: true, early: { isDone: false, hasMarks: true }, late: { isDone: true, hasMarks: false } });
    });

    test('配置の関数 (layoutOverride) の中から既読にしても、印の分の大きさと件数が残らない', async ({ page }) => {
        const found = await page.evaluate(
            async ({ before, after }) => {
                const target = window as unknown as ReentryPage;
                const { lab } = target;
                let clear: (() => void) | null = null;
                const layoutOverride: RenderOptions['layoutOverride'] = (graph) => {
                    const run = clear;
                    clear = null;
                    run?.();
                    let y = 0;
                    const rects = new Map(graph.nodes.map(({ id, width, height, depth }) => [id, { x: depth * 200, y: (y += 60), width, height }]));
                    return { rects, edges: [] };
                };
                const draw = async (isDiff: boolean): Promise<string> => {
                    const diagram = lab.draw(before, { layoutOverride });
                    diagram.view.setFolded([2]);
                    if (isDiff) clear = () => void diagram.clearDiff(0);
                    diagram.update(after, isDiff ? { diffFrom: before } : {});
                    await Promise.resolve();
                    diagram.view.setTransform({ x: 0, y: 0, k: 1 });
                    return target.shape();
                };
                return { plain: await draw(false), cleared: await draw(true) };
            },
            { before: '# 題\n\n- 一\n    - 二\n- 三 $a\n', after: '# 題\n\n- 一\n    - 二 足した\n- 三 $b\n' },
        );
        expect(found.cleared).toBe(found.plain);
    });

    test('消えたタグだけの吹き出しを出す前の問い合わせで既読にしたら、空の吹き出しが残らない', async ({ page }) => {
        await page.evaluate(() => {
            const target = window as unknown as ReentryPage;
            const before = '---\nmarkdag:\n    tags:\n        display: hover\n---\n# 題 #owner:a\n\n- 項目\n';
            target.diagram = target.lab.draw(before.replace(' #owner:a', ''), { diffFrom: before, hooks: { beforeDetailsShow: () => void target.diagram.clearDiff(0) } });
        });
        await page.hover('.mdag-node[data-id="1"] .mdag-content');
        await page.waitForFunction(() => (window as unknown as ReentryPage).diagram.getDiff() === null);
        await expect(page.locator('.mdag-popover')).toBeHidden();
    });
});

// 更新の途中のタスクの進みは、その更新の相手を引き継ぐ。先に既読にしていれば、更新の外で同じ順に呼んだときと同じく、引き継がない
test.describe('差分付きの更新の途中に、既読にすることとタスクを進めることを続けて行う', () => {
    for (const isFading of [false, true]) {
        test(`${isFading ? '前の差分が薄れている図' : '差分のない図'}: 既読にしたら、進めたあとにも差分は残らない`, async ({ page }) => {
            const found = await page.evaluate(async (isFading) => {
                const { lab } = window as unknown as ReentryPage;
                const doc = (word: string): string => `---\nmarkdag: { details: click }\n---\n\n# 一\n\n> 詳細 ${word}\n\n- [ ] 二 ${word}\n`;
                const run = async (act: (diagram: MarkdagDiagram) => void): Promise<unknown> => {
                    let armed: (() => void) | null = null;
                    const onDetailsHide = (): void => {
                        const once = armed;
                        armed = null;
                        once?.();
                    };
                    const diagram = lab.draw(doc('一'), { ...(isFading ? { diffFrom: doc('古') } : {}), hooks: { onDetailsHide } });
                    document.querySelector<HTMLElement>('.mdag-node[data-id="1"] .mdag-note-mark')?.click();
                    if (isFading) void diagram.clearDiff(5000);
                    await Promise.resolve();
                    armed = () => act(diagram);
                    diagram.update(doc('二'), { diffFrom: doc('一') });
                    await lab.sleep(0);
                    return { isRun: armed === null, isDone: diagram.source.includes('[x]'), isShown: diagram.getDiff() !== null, isMarked: document.querySelector('[data-diff]') !== null };
                };
                return {
                    toggled: await run((diagram) => void diagram.toggleTasks([2])),
                    readFirst: await run((diagram) => (void diagram.clearDiff(0), diagram.toggleTasks([2]))),
                    readLast: await run((diagram) => (diagram.toggleTasks([2]), void diagram.clearDiff(0))),
                };
            }, isFading);
            const gone = { isRun: true, isDone: true, isShown: false, isMarked: false };
            expect(found).toEqual({ toggled: { ...gone, isShown: true, isMarked: true }, readFirst: gone, readLast: gone });
        });
    }
});

test.describe('既読の片付けの途中の例外', () => {
    for (const ms of [0, 60]) {
        test(`clearDiff(${ms}): onLayout が例外を投げても、Promise を返して解決し、図を片付け終え、例外は window の error に出る`, async ({ page }) => {
            const found = await page.evaluate(
                async ({ ms, before, after }) => {
                    const target = window as unknown as ReentryPage;
                    const { lab } = target;
                    const errors: string[] = [];
                    window.addEventListener('error', (event) => {
                        errors.push((event.error as Error).message);
                        event.preventDefault();
                    });
                    const plain = lab.draw(after);
                    plain.view.setTransform({ x: 0, y: 0, k: 1 });
                    const want = target.shape();
                    let isBroken = false;
                    const diagram = lab.draw(after, {
                        diffFrom: before,
                        onLayout: () => {
                            if (isBroken) throw new Error('配置の知らせで失敗');
                        },
                    });
                    diagram.view.setTransform({ x: 0, y: 0, k: 1 });
                    isBroken = true;
                    let outcome = 'なし';
                    try {
                        const cleared = diagram.clearDiff(ms);
                        outcome = (await Promise.race([cleared.then(() => '解決'), lab.sleep(500).then(() => '待ち続けた')])) as string;
                    } catch (error) {
                        outcome = `同期の例外 ${(error as Error).message}`;
                    }
                    isBroken = false;
                    await lab.sleep(20);
                    return { outcome, errors, isSame: target.shape() === want, diff: lab.shown(diagram) };
                },
                { ms, before: BEFORE, after: AFTER },
            );
            expect(found).toEqual({ outcome: '解決', errors: ['配置の知らせで失敗'], isSame: true, diff: null });
        });
    }

    test('薄れている途中の clearDiff(0) でも同じ。2 度目の呼び出しも、同じ Promise を返す', async ({ page }) => {
        const found = await page.evaluate(
            async ({ before, after }) => {
                const { lab } = window as unknown as ReentryPage;
                const errors: string[] = [];
                window.addEventListener('error', (event) => {
                    errors.push((event.error as Error).message);
                    event.preventDefault();
                });
                let isBroken = false;
                const diagram = lab.draw(after, {
                    diffFrom: before,
                    onLayout: () => {
                        if (isBroken) throw new Error('配置の知らせで失敗');
                    },
                });
                const first = diagram.clearDiff(5000);
                await Promise.resolve();
                isBroken = true;
                const second = diagram.clearDiff(0);
                await second;
                await lab.sleep(20);
                return { isSame: first === second, errors, marks: document.querySelectorAll('[data-diff], [data-diff-only]').length };
            },
            { before: BEFORE, after: AFTER },
        );
        expect(found).toEqual({ isSame: true, errors: ['配置の知らせで失敗'], marks: 0 });
    });
});

test.describe('既読の知らせの中の操作', () => {
    // 前は詳細のないノードにタグだけがあり、後で消える。吹き出しは、既読にすると中身がなくなって閉じる
    const LOST = '---\nmarkdag:\n    tags:\n        display: click\n---\n# 題 #owner:a\n\n- 項目\n';
    const PLAIN = LOST.replace(' #owner:a', '');

    for (const place of ['onLayout', 'onDetailsHide'] as const) {
        for (const first of [0, 40]) {
            test(`${place} の中で別の差分に更新して、時間をかけて既読にすると、その時間で薄れる (外側は clearDiff(${first}))`, async ({ page }) => {
                const found = await page.evaluate(
                    async ({ place, first, before, after }) => {
                        const target = window as unknown as ReentryPage;
                        const { lab } = target;
                        const diagram = lab.draw(after, { diffFrom: before, hooks: { onLayout: () => target.reach('onLayout'), onDetailsHide: () => target.reach('onDetailsHide') } });
                        document.querySelector<HTMLElement>('.mdag-node[data-id="1"] .mdag-note-mark')?.click();
                        const read = (): unknown => ({
                            time: document.querySelector<HTMLElement>('.mdag-viewport')?.style.getPropertyValue('--mdag-diff-time'),
                            fading: document.querySelector('#host')?.hasAttribute('data-diff-fading'),
                            ids: target.ids(),
                        });
                        let inner: Promise<void> | null = null;
                        target.act = {
                            place,
                            run: () => {
                                diagram.update(`${after}- 足す\n`, { diffFrom: after });
                                inner = diagram.clearDiff(400);
                            },
                        };
                        const outer = diagram.clearDiff(first);
                        const isSoon = await Promise.race([outer.then(() => true), lab.sleep(200).then(() => false)]);
                        const during = read();
                        await inner;
                        return { isSoon, during, after: document.querySelectorAll('[data-diff], [data-diff-only], [data-diff-fading]').length };
                    },
                    { place, first, before: LOST, after: PLAIN },
                );
                expect(found).toEqual({ isSoon: true, during: { time: '400ms', fading: true, ids: ['1', '2', '3'] }, after: 0 });
            });
        }
    }

    for (const ms of [0, 60]) {
        test(`clearDiff(${ms}): onLayout が例外を投げても、閉じた吹き出しは、Promise の解決のあとに 1 度だけ onDetailsHide で知らせる`, async ({ page }) => {
            const found = await page.evaluate(
                async ({ ms, before, after }) => {
                    const { lab } = window as unknown as ReentryPage;
                    const log: string[] = [];
                    window.addEventListener('error', (event) => {
                        log.push((event.error as Error).message);
                        event.preventDefault();
                    });
                    let isBroken = false;
                    const diagram = lab.draw(after, {
                        diffFrom: before,
                        onLayout: () => {
                            if (isBroken) throw new Error('配置の知らせで失敗');
                        },
                        hooks: { onDetailsHide: ({ node, pinned }) => void log.push(`閉じた ${node.id} ${pinned}`) },
                    });
                    document.querySelector<HTMLElement>('.mdag-node[data-id="1"] .mdag-note-mark')?.click();
                    isBroken = true;
                    await diagram.clearDiff(ms);
                    isBroken = false;
                    await lab.sleep(20);
                    return { log, hidden: document.querySelector<HTMLElement>('.mdag-popover')?.hidden };
                },
                { ms, before: LOST, after: PLAIN },
            );
            expect(found).toEqual({ log: ['閉じた 1 true', '配置の知らせで失敗'], hidden: true });
        });
    }

    test('例外を投げる onLayout が先に別のドキュメントに替えていたら、閉じた吹き出しは知らせない', async ({ page }) => {
        const found = await page.evaluate(
            async ({ before, after }) => {
                const { lab } = window as unknown as ReentryPage;
                const log: string[] = [];
                window.addEventListener('error', (event) => {
                    log.push((event.error as Error).message);
                    event.preventDefault();
                });
                let isBroken = false;
                const diagram: MarkdagDiagram = lab.draw(after, {
                    diffFrom: before,
                    onLayout: () => {
                        if (!isBroken) return;
                        isBroken = false;
                        diagram.update('# 別\n');
                        throw new Error('配置の知らせで失敗');
                    },
                    hooks: { onDetailsHide: ({ node }) => void log.push(`閉じた ${node.id}`) },
                });
                document.querySelector<HTMLElement>('.mdag-node[data-id="1"] .mdag-note-mark')?.click();
                isBroken = true;
                await diagram.clearDiff(0);
                await lab.sleep(20);
                return { log, texts: lab.texts() };
            },
            { before: LOST, after: PLAIN },
        );
        expect(found).toEqual({ log: ['配置の知らせで失敗'], texts: ['別'] });
    });
});

// 図に直に渡すアプリは、同じ解析の結果とモデルのまま、比べる相手だけを替えられる
test.describe('描いている途中に、同じ parsed と model で渡し直す', () => {
    const PLACES = ['decorateNode 1', 'decorateNode 2', 'decorateNode 4', 'connectedCallback', 'layoutOverride', 'onDetailsHide', 'onLayout'];
    const STATES = ['none', 'first', 'second'] as const;
    for (const place of PLACES) {
        test(`${place}: 要素は 1 つずつで、あとから渡したほうの図になる (差分のあるなしの 9 通り)`, async ({ page }) => {
            const wrong: string[] = [];
            for (const outer of STATES) {
                for (const inner of STATES) {
                    await page.mouse.move(0, 0);
                    await page.evaluate(
                        ({ before, after, other, place }) => {
                            const target = window as unknown as ReentryPage & { give: (name: string) => void; view: MarkdagDiagram['view'] };
                            const { core } = target.lab;
                            const parsed = core.parseDocument(after);
                            const model = core.buildModel(parsed.nodes, parsed.frontmatter);
                            const diffs: Record<string, ReturnType<typeof core.prepareViewDiff> | null> = { none: null, first: core.prepareViewDiff(before, after), second: core.prepareViewDiff(other, after) };
                            target.view?.destroy();
                            target.view = new core.MarkdagView(target.lab.host(), {
                                decorateNode: (node) => (target.decorated.push(node.id), target.reach(`decorateNode ${node.id}`), null),
                                onDetailsHide: () => target.reach('onDetailsHide'),
                                onLayout: () => target.reach('onLayout'),
                            });
                            if (place === 'layoutOverride') {
                                const layoutOverride: RenderOptions['layoutOverride'] = (graph) => {
                                    target.reach('layoutOverride');
                                    let y = 0;
                                    return { rects: new Map(graph.nodes.map(({ id, width, height, depth }) => [id, { x: depth * 200, y: (y += 60), width, height }])), edges: [] };
                                };
                                target.view.setOptions({ layoutOverride });
                            }
                            target.give = (name) => target.view.setDocument(parsed, model, false, diffs[name] ?? null);
                        },
                        { before: BEFORE, after: AFTER, other: AFTER.replace('## B #n', '## C'), place },
                    );
                    if (place === 'onDetailsHide') {
                        await page.evaluate(() => (window as unknown as { give: (name: string) => void }).give('none'));
                        await openPopover(page);
                    }
                    const found = await page.evaluate(
                        async ({ place, outer, inner }) => {
                            const target = window as unknown as ReentryPage & { give: (name: string) => void; view: MarkdagDiagram['view'] };
                            const read = (): string => JSON.stringify([target.ids(), target.view.getDiff()?.summary ?? null, target.shape()]);
                            target.act = { place, run: () => target.give(inner) };
                            target.give(outer);
                            const isReached = target.act === null;
                            const got = read();
                            const ids = target.ids();
                            await target.view.clearDiff(0);
                            const cleared = document.querySelectorAll('[data-diff], [data-diff-only], [class*="mdag-diff"]').length;
                            target.give(inner);
                            return { isReached, ids, isSame: got === read(), cleared };
                        },
                        { place, outer, inner },
                    );
                    if (!found.isReached || !found.isSame || found.ids.join() !== '1,2,3,4' || found.cleared !== 0) wrong.push(`${outer} → ${inner}: ${JSON.stringify(found)}`);
                }
            }
            expect(wrong).toEqual([]);
        });
    }

    test('開いていた吹き出しは、図に直に渡し直しても出したまま。印は、あとから渡した差分のもの', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { core, host } = (window as unknown as ReentryPage).lab;
            const [first, second, after] = ['一', '二', '後'].map((word) => `---\nmarkdag: {}\n---\n\n# A\n\n> 詳細 ${word}\n`) as [string, string, string];
            const parsed = core.parseDocument(after);
            const model = core.buildModel(parsed.nodes, parsed.frontmatter);
            let act: (() => void) | null = null;
            const view = new core.MarkdagView(host(), {
                decorateNode: () => {
                    const run = act;
                    act = null;
                    run?.();
                    return null;
                },
            });
            view.setDocument(parsed, model);
            document.querySelector<HTMLElement>('.mdag-note-mark')?.click();
            const opened = document.querySelector<HTMLElement>('.mdag-popover')?.hidden === false;
            act = () => view.setDocument(parsed, model, false, core.prepareViewDiff(second, after));
            view.setDocument(parsed, model, false, core.prepareViewDiff(first, after));
            const popover = document.querySelector<HTMLElement>('.mdag-popover');
            const result = { opened, hidden: popover?.hidden, gone: [...(popover?.querySelectorAll('.mdag-diff-del') ?? [])].map((mark) => mark.textContent) };
            view.destroy();
            return result;
        });
        expect(found).toEqual({ opened: true, hidden: false, gone: ['二'] });
    });
});

test.describe('重ねてから吹き出しが開くまでの間の既読', () => {
    const TAGS = 'tags: { display: hover }';
    for (const [name, before, after, ms] of [
        ['消えたタグだけのノード、時間をかけた既読', `---\nmarkdag:\n    ${TAGS}\n---\n# 題 #env:old\n\n- 項目\n`, `---\nmarkdag:\n    ${TAGS}\n---\n# 題\n\n- 項目\n`, 1000],
        ['消えたタグだけのノード、すぐ既読', `---\nmarkdag:\n    ${TAGS}\n---\n# 題 #env:old\n\n- 項目\n`, `---\nmarkdag:\n    ${TAGS}\n---\n# 題\n\n- 項目\n`, 0],
        [
            '詳細を出さない完了タスク、すぐ既読',
            `---\nmarkdag:\n    ${TAGS}\n    tasks: { dim: { states: ["x"], details: never } }\n---\n# 題\n\n- [x] 項目 #env:old\n    > 詳細\n`,
            `---\nmarkdag:\n    ${TAGS}\n    tasks: { dim: { states: ["x"], details: never } }\n---\n# 題\n\n- [x] 項目\n    > 詳細\n`,
            0,
        ],
    ] as const) {
        test(`${name}: 空の吹き出しは開かず、問い合わせも知らせも来ない`, async ({ page }) => {
            await page.evaluate(
                ([before, after]) => {
                    const target = window as unknown as ReentryPage & { diagram: MarkdagDiagram; log: string[] };
                    target.log = [];
                    target.diagram = target.lab.draw(after, {
                        diffFrom: before,
                        hooks: { beforeDetailsShow: () => void target.log.push('問い合わせ'), onDetailsShow: () => void target.log.push('開いた'), onDetailsHide: () => void target.log.push('閉じた') },
                    });
                },
                [before, after] as const,
            );
            const id = after.includes('[x]') ? 2 : 1;
            const read = () =>
                page.evaluate(() => {
                    const { log } = window as unknown as { log: string[] };
                    return { log: log.splice(0), hidden: document.querySelector<HTMLElement>('.mdag-popover')?.hidden };
                });
            // 既読にしなければ、重ねて待つと開く
            await page.hover(`.mdag-node[data-id="${id}"] .mdag-content`);
            await page.waitForTimeout(400);
            expect(await read()).toEqual({ log: ['問い合わせ', '開いた'], hidden: false });
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            expect(await read()).toEqual({ log: ['閉じた'], hidden: true });
            await page.evaluate(
                async ([id, ms]) => {
                    const { lab, diagram } = window as unknown as ReentryPage & { diagram: MarkdagDiagram };
                    const box = document.querySelector<HTMLElement>(`.mdag-node[data-id="${id}"] .mdag-box`);
                    const { x, y, width, height } = (box as HTMLElement).getBoundingClientRect();
                    box?.dispatchEvent(new PointerEvent('pointerenter', { clientX: x + width / 2, clientY: y + height / 2 }));
                    await lab.sleep(35);
                    void diagram.clearDiff(ms);
                    await lab.sleep(400);
                },
                [id, ms] as const,
            );
            expect(await read()).toEqual({ log: [], hidden: true });
        });
    }
});

// 開いたままほかのノードへ切り替えるときは、閉じたことを知らせない。閉じる途中で開いたときも同じで、最後の知らせは開いているノードのもの
test.describe('既読で吹き出しが閉じる途中に、別の吹き出しを開く', () => {
    for (const ms of [0, 20]) {
        test(`${ms === 0 ? 'すぐ既読' : '時間をかけた既読'}: 開いた吹き出しが残り、閉じた知らせは来ない`, async ({ page }) => {
            const found = await page.evaluate(async (ms) => {
                const { lab } = window as unknown as ReentryPage;
                const press = (id: number) => document.querySelector(`.mdag-node[data-id="${id}"] .mdag-note-mark`)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                const head = '---\nmarkdag:\n    details: click\n    tags: { display: click }\n---\n';
                const run = async (opens: boolean) => {
                    const log: string[] = [];
                    let isArmed = false;
                    const diagram = lab.draw(`${head}# 題\n\n> 詳細\n\n## 二\n`, {
                        diffFrom: `${head}# 題\n\n> 詳細\n\n## 二 #env:old\n`,
                        hooks: {
                            onLayout: () => {
                                if (!isArmed) return;
                                isArmed = false;
                                press(1);
                            },
                            onDetailsShow: ({ node }) => void log.push(`開いた ${node.id}`),
                            onDetailsHide: ({ node }) => void log.push(`閉じた ${node.id}`),
                        },
                    });
                    press(2);
                    isArmed = opens;
                    await diagram.clearDiff(ms);
                    await lab.sleep(0);
                    const popover = document.querySelector<HTMLElement>('.mdag-popover');
                    return { log, hidden: popover?.hidden, id: popover?.dataset.id, texts: [...(popover?.children ?? [])].map((child) => child.textContent?.trim()) };
                };
                return { opened: await run(true), quiet: (await run(false)).log };
            }, ms);
            expect(found).toEqual({ opened: { log: ['開いた 2', '開いた 1'], hidden: false, id: '1', texts: ['詳細'] }, quiet: ['開いた 2', '閉じた 2'] });
        });
    }
});

// 差し替えで前の吹き出しを閉じてから前のノードを外し終えるまでの、吹き出しを開く操作は、消える図へのものなので何もしない。
// 描いたあとに出し直すのは、差し替えの前に開いていたものだけ
test.describe('前の図を片付けている途中に、別のノードの吹き出しを開く', () => {
    const doc = (notes: readonly [string, string], rest = '', first = ''): string =>
        `---\nmarkdag: { details: click }\n---\n\n# 親\n\n> <x-reach-out>\n> 親の詳細${first}\n> </x-reach-out>\n\n## 一\n${notes[0] && `\n> ${notes[0]}\n`}\n## 二\n${notes[1] && `\n> ${notes[1]}\n`}${rest}`;
    const BEFORE_NOTES = doc(['First', 'Beta text']);
    const BASE = doc(['First', 'Previous text']);
    const OPEN = 'press(3)';

    // 一の吹き出しを開いた図を next に更新し、place の中で 1 度だけ inner を行う
    const run = (page: Page, { next, place = 'onDetailsHide', inner = OPEN, base = null }: { next: string; place?: string; inner?: string; base?: string | null }) =>
        page.evaluate(
            async ({ start, next, place, inner, base }) => {
                const target = window as unknown as ReentryPage;
                const { lab } = target;
                if (!customElements.get('x-reach-out')) {
                    customElements.define(
                        'x-reach-out',
                        class extends HTMLElement {
                            disconnectedCallback(): void {
                                target.reach('disconnectedCallback');
                            }
                        },
                    );
                }
                const log: string[] = [];
                const press = (id: number): void => void document.querySelector(`.mdag-node[data-id="${id}"] .mdag-note-mark`)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                const diagram = lab.draw(start, {
                    ...(base === null ? {} : { diffFrom: base }),
                    hooks: {
                        onDetailsHide: ({ node }) => (log.push(`閉じた ${node.id}`), target.reach('onDetailsHide')),
                        beforeDetailsShow: ({ node }) => void log.push(`問い合わせ ${node.id}`),
                        onDetailsShow: ({ node }) => void log.push(`開いた ${node.id}`),
                    },
                });
                press(place === 'onDetailsHide' ? 2 : 1);
                log.length = 0;
                const act = new Function('press', 'diagram', 'next', inner) as (press: (id: number) => void, diagram: MarkdagDiagram, next: string) => void;
                target.act = { place, run: () => act(press, diagram, next) };
                diagram.update(next);
                const popover = document.querySelector<HTMLElement>('.mdag-popover');
                const read = () => ({
                    opened: popover?.hidden ? null : `${popover?.dataset.id} ${popover?.textContent?.replace(/\s+/g, ' ').trim()}`,
                    marks: document.querySelectorAll('#host [data-diff-only], #host .mdag-popover [class*="mdag-diff"]').length,
                    pinned: [...document.querySelectorAll<HTMLElement>('.mdag-node[data-pinned]')].map(({ dataset }) => dataset.id).join(),
                });
                const drawn = read();
                await diagram.clearDiff(0);
                return { didRun: target.act === null, log, drawn, cleared: read() };
            },
            { start: BEFORE_NOTES, next, place, inner, base },
        );
    const CLOSED = { opened: null, marks: 0, pinned: '' };

    for (const base of [null, BASE]) {
        const title = base === null ? '差分のない図' : '差分のある図';
        for (const [place, hidden] of [
            ['onDetailsHide', '閉じた 2'],
            ['disconnectedCallback', '閉じた 1'],
        ] as const) {
            test(`${title}の ${place}: 押したノードに新しい詳細がなければ、前の詳細も印も残らず、そのノードの知らせも来ない`, async ({ page }) => {
                const closed = { didRun: true, log: [hidden], drawn: CLOSED, cleared: CLOSED };
                // 親には新しいドキュメントにも詳細があるので、親を開いていたときは、同じ形のドキュメントなら親を出し直す
                const opened = { opened: '1 親の詳細', marks: 0, pinned: '1' };
                const kept = { didRun: true, log: [hidden, '問い合わせ 1', '開いた 1'], drawn: opened, cleared: opened };
                expect(await run(page, { next: doc(['', '']), place, base })).toEqual(place === 'onDetailsHide' ? closed : kept);
                expect(await run(page, { next: doc(['', ''], '\n## 三\n'), place, base })).toEqual(closed);
            });

            test(`${title}の ${place}: 開かずに、前に開いていたほうだけを、新しい中身で出し直す`, async ({ page }) => {
                const id = place === 'onDetailsHide' ? 2 : 1;
                const opened = { opened: id === 2 ? '2 後の一' : '1 親の詳細', marks: 0, pinned: String(id) };
                // 同じノードの印を押しても同じ
                for (const inner of [OPEN, `${OPEN}; ${OPEN}`, `press(${id})`, `press(${id}); press(${id})`]) {
                    const found = await run(page, { next: doc(['後の一', '後の二']), place, inner, base });
                    expect(found, inner).toEqual({ didRun: true, log: [hidden, `問い合わせ ${id}`, `開いた ${id}`], drawn: opened, cleared: opened });
                }
            });
        }
    }
});

// 前の要素を外す途中のアプリのコードは、図を替えずに、図の状態を変えることがある。前の図から引き継ぐ値は外す前に読み、
// 途中で選んだものは残る。どれも、差分を足す前の図と同じ
test.describe('前のノードを外す途中に、図の状態を変える', () => {
    const CHECKS = [
        ['子の状態を外すときに戻すカスタム要素', '<x-uncheck><input type="checkbox"></x-uncheck>'],
        ['フォーカスが外れると戻す入力欄', '<input type="checkbox" class="back">'],
    ] as const;
    for (const [name, html] of CHECKS) {
        for (const diffFrom of [null, '# 前\n']) {
            test(`${name}: チェックの状態を引き継ぐ (${diffFrom === null ? '差分のない図' : '差分のある図'})`, async ({ page }) => {
                const found = await page.evaluate(
                    ({ html, diffFrom }) => {
                        const { lab } = window as unknown as ReentryPage;
                        let isArmed = false;
                        customElements.define(
                            'x-uncheck',
                            class extends HTMLElement {
                                disconnectedCallback(): void {
                                    const input = this.querySelector('input');
                                    if (input && isArmed) input.checked = false;
                                }
                            },
                        );
                        const source = `# A\n\n- ${html}\n`;
                        const diagram = lab.draw(source, diffFrom === null ? {} : { diffFrom });
                        const input = document.querySelector<HTMLInputElement>('.mdag-nodes input') as HTMLInputElement;
                        input.checked = true;
                        if (input.className === 'back') {
                            input.focus();
                            input.addEventListener('blur', () => (input.checked = false));
                        }
                        isArmed = true;
                        diagram.update(source);
                        isArmed = false;
                        const next = document.querySelector<HTMLInputElement>('.mdag-nodes input');
                        return { isNew: next !== input, checked: next?.checked };
                    },
                    { html, diffFrom },
                );
                expect(found).toEqual({ isNew: true, checked: true });
            });
        }
    }

    interface State {
        folded: number[];
        edge: string | null;
        group: string | null;
        selection: number[];
        dropTarget: number | null;
        told: string[];
    }
    const NONE: State = { folded: [], edge: null, group: null, selection: [], dropTarget: null, told: [] };
    // 期待は、差分を足す前のビルドを動かして見た値 (開閉は、要素が 2 つずつ残るほかは同じ)
    for (const [name, before, inside, same, more] of [
        ['枝を閉じる', 'view.setFolded([])', 'view.setFolded([2])', { told: ['開閉'] }, { told: ['開閉'] }],
        ['閉じてあった枝を開く', 'view.setFolded([2])', 'view.setFolded([])', { folded: [2], told: ['開閉'] }, { told: ['開閉'] }],
        ['別の線を選ぶ', "view.selectEdge('tree:1>2')", "view.selectEdge('tree:2>3')", { edge: 'tree:2>3', told: ['線'] }, { edge: 'tree:2>3', told: ['線'] }],
        ['同じ線を選ぶ', "view.selectEdge('tree:1>2')", "view.selectEdge('tree:1>2')", { edge: 'tree:1>2' }, { edge: 'tree:1>2', told: ['線'] }],
        ['線を外す', "view.selectEdge('tree:1>2')", 'view.selectEdge(null)', { told: ['線 なし'] }, { told: ['線 なし'] }],
        ['何も選んでいないときに線を選ぶ', '', "view.selectEdge('tree:2>3')", { edge: 'tree:2>3', told: ['線'] }, { edge: 'tree:2>3', told: ['線'] }],
        ['別のグループを選ぶ', "view.selectGroup('g')", "view.selectGroup('h')", { group: 'h', told: ['組 h'] }, { group: 'h', told: ['組 h'] }],
        ['同じグループを選ぶ', "view.selectGroup('g')", "view.selectGroup('g')", { group: 'g' }, { group: 'g', told: ['組 g'] }],
        ['別のノードを選ぶ', 'view.setSelection([1])', 'view.setSelection([2])', { selection: [2] }, { selection: [2] }],
        ['同じノードを選ぶ', 'view.setSelection([1])', 'view.setSelection([1])', { selection: [1] }, { selection: [1] }],
        ['付け替え先を替える', 'view.setDropTarget(1)', 'view.setDropTarget(2)', { dropTarget: 2 }, { dropTarget: 2 }],
        ['何もしない (線を選んである)', "view.selectEdge('tree:1>2')", '', { edge: 'tree:1>2' }, { told: ['線 なし'] }],
        ['何もしない (グループを選んである)', "view.selectGroup('g')", '', { group: 'g' }, { told: ['組 なし'] }],
        ['何もしない (枝を閉じ、ノードと付け替え先を選んである)', 'view.setFolded([2]); view.setSelection([1]); view.setDropTarget(1)', '', { folded: [2] }, {}],
    ] as ReadonlyArray<readonly [string, string, string, Partial<State>, Partial<State>]>) {
        test(`${name}: 差分を足す前の図と同じ状態になる (木の形が同じ差し替えと、違う差し替え)`, async ({ page }) => {
            const found = await page.evaluate(
                ({ before, inside }) => {
                    const target = window as unknown as ReentryPage;
                    const { core, host } = target.lab;
                    customElements.define(
                        'x-leave',
                        class extends HTMLElement {
                            disconnectedCallback(): void {
                                target.reach('外す');
                            }
                        },
                    );
                    const head = '---\nmarkdag:\n    details: always\n    groups:\n        g: { label: 組, color: "rgb(200, 0, 0)", boundary: true }\n        h: { label: 別, color: "rgb(0, 0, 200)", boundary: true }\n---\n\n';
                    const start = `${head}# 一\n\n> <x-leave>\n> 中\n> </x-leave>\n\n## 二 %g\n\n### 三 %h\n`;
                    const read = (source: string) => {
                        const parsed = core.parseDocument(source);
                        return [parsed, core.buildModel(parsed.nodes, parsed.frontmatter)] as const;
                    };
                    const run = (next: string, base: string | null = null) => {
                        const told: string[] = [];
                        const view = new core.MarkdagView(host(), {
                            onSelectEdge: (edge) => void told.push(edge === null ? '線 なし' : '線'),
                            onSelectGroup: (id) => void told.push(`組 ${id ?? 'なし'}`),
                            onFoldChange: () => void told.push('開閉'),
                        });
                        const [first, act] = [before, inside].map((code) => new Function('view', code) as (view: unknown) => void);
                        view.setOptions({ animate: false });
                        view.setDocument(...read(start), false);
                        first?.(view);
                        told.length = 0;
                        target.act = { place: '外す', run: () => act?.(view) };
                        view.setDocument(...read(next), false, base === null ? null : core.prepareViewDiff(base, next));
                        const inner = view as unknown as { selectedEdge: string | null; selectedGroup: string | null; selection: Set<number>; dropTarget: number | null };
                        const state = { folded: view.getFolded(), edge: inner.selectedEdge, group: inner.selectedGroup, selection: [...inner.selection], dropTarget: inner.dropTarget, told };
                        const ids = target.ids();
                        const didRun = target.act === null;
                        view.destroy();
                        return { state, isWhole: new Set(ids).size === ids.length, didRun };
                    };
                    const same = start.replace('# 一', '# 後');
                    const more = `${same}\n## 四\n`;
                    return [same, more].map((next) => [run(next, null), run(next, start)]);
                },
                { before, inside },
            );
            const wanted = (state: Partial<State>) => ({ state: { ...NONE, ...state }, isWhole: true, didRun: true });
            expect(found).toEqual([
                [wanted(same), wanted(same)],
                [wanted(more), wanted(more)],
            ]);
        });
    }
});

// 外側の差し替えは、途中でもっと新しいドキュメントに替わったらやめる。やめる前に外した選択は 1 度だけ知らせ、続けなかった差し替えの控えは使わない
test.describe('前のノードを外す途中か、差分の印が付くときに、別のドキュメントに替える', () => {
    for (const [place, hasDiff] of [
        ['外す', false],
        ['外す', true],
        ['印', true],
    ] as const) {
        test(`選んでいた線とグループがなくなった知らせは 1 度だけ (${place}、${hasDiff ? '差分のある図' : '差分のない図'})`, async ({ page }) => {
            const found = await page.evaluate(
                ({ place, hasDiff }) => {
                    const target = window as unknown as ReentryPage;
                    const { core, host } = target.lab;
                    customElements.define(
                        'x-leave',
                        class extends HTMLElement {
                            disconnectedCallback(): void {
                                target.reach('外す');
                            }
                        },
                    );
                    customElements.define(
                        'x-marked',
                        class extends HTMLElement {
                            static observedAttributes = ['data-diff'];
                            attributeChangedCallback(): void {
                                target.reach('印');
                            }
                        },
                    );
                    const head = '---\nmarkdag:\n    details: always\n    groups:\n        g: { label: 組, color: "rgb(200, 0, 0)", boundary: true }\n---\n\n';
                    const start = `${head}# 一\n\n> <x-leave>\n> 中\n> </x-leave>\n\n## 二 %g\n\n### 三\n`;
                    const read = (source: string) => {
                        const parsed = core.parseDocument(source);
                        return [parsed, core.buildModel(parsed.nodes, parsed.frontmatter)] as const;
                    };
                    const run = (select: string, last: string) => {
                        const element = document.createElement('x-marked');
                        host().append(element);
                        const told: string[] = [];
                        const view = new core.MarkdagView(element, {
                            onSelectEdge: (edge) => void told.push(edge === null ? '線 なし' : '線'),
                            onSelectGroup: (id) => void told.push(`組 ${id ?? 'なし'}`),
                        });
                        view.setOptions({ animate: false });
                        view.setDocument(...read(start), false);
                        (new Function('view', select) as (value: unknown) => void)(view);
                        told.length = 0;
                        target.act = { place, run: () => view.setDocument(...read(last), false) };
                        const next = `${start}\n## 四\n`;
                        view.setDocument(...read(next), false, hasDiff ? core.prepareViewDiff(start, next) : null);
                        const result = { told, didRun: target.act === null, count: target.ids().length };
                        view.destroy();
                        return result;
                    };
                    return ["view.selectEdge('tree:1>2')", "view.selectGroup('g')"].map((select) => [run(select, start), run(select, `${start}\n## 五\n\n## 六\n`)]);
                },
                { place, hasDiff },
            );
            const wanted = (told: string) => [
                { told: [told], didRun: true, count: 3 },
                { told: [told], didRun: true, count: 5 },
            ];
            expect(found).toEqual([wanted('線 なし'), wanted('組 なし')]);
        });
    }

    test('閉じた枝の中のチェックは、やめた差し替えの木の形が違っていても、替えたドキュメントに引き継ぐ', async ({ page }) => {
        const found = await page.evaluate(() => {
            const target = window as unknown as ReentryPage;
            const { lab } = target;
            customElements.define(
                'x-leave',
                class extends HTMLElement {
                    disconnectedCallback(): void {
                        target.reach('外す');
                    }
                },
            );
            const source = '# A <x-leave></x-leave>\n\n## B\n\n- <input type="checkbox">\n';
            const diagram = lab.draw(source);
            const input = (): HTMLInputElement | null => document.querySelector('.mdag-nodes input');
            (input() as HTMLInputElement).checked = true;
            diagram.view.setFolded([2]);
            diagram.update(source);
            const isBuilt = input() !== null;
            target.act = { place: '外す', run: () => void diagram.update(source) };
            diagram.update('# X\n');
            diagram.view.setFolded([]);
            return { isBuilt, didRun: target.act === null, checked: input()?.checked };
        });
        expect(found).toEqual({ isBuilt: false, didRun: true, checked: true });
    });
});

test('吹き出しを切り替えると、新しい中身を作ってから、前の中身を外して入れ替える (差分を足す前の図と同じ順)', async ({ page }) => {
    const found = await page.evaluate(() => {
        const { lab } = window as unknown as ReentryPage;
        const log: string[] = [];
        customElements.define(
            'x-turn',
            class extends HTMLElement {
                constructor() {
                    super();
                    log.push('作る');
                }
                connectedCallback(): void {
                    log.push(`入る ${this.closest('.mdag-popover')?.childElementCount}`);
                }
                disconnectedCallback(): void {
                    log.push('外れる');
                }
            },
        );
        const doc = (word: string): string => `---\nmarkdag: { details: click }\n---\n\n# 一\n\n> <x-turn>${word}</x-turn>\n\n## 二\n\n> <x-turn>${word}</x-turn>\n`;
        return [null, doc('前')].map((diffFrom) => {
            const diagram = lab.draw(doc('後'), diffFrom === null ? {} : { diffFrom });
            const press = (id: number): void => document.querySelector<HTMLElement>(`.mdag-node[data-id="${id}"] .mdag-note-mark`)?.click();
            press(1);
            log.length = 0;
            press(2);
            const seen = [...log];
            diagram.destroy();
            return seen;
        });
    });
    expect(found).toEqual([1, 2].map(() => ['作る', '外れる', '入る 1']));
});

for (const hasDiff of [false, true]) {
    test(`重ねた要素の範囲を答える関数の中で別のドキュメントに更新しても、重ねた要素は、替わった図の相手の位置に置く (差分は${hasDiff ? 'あり' : 'なし'})`, async ({ page }) => {
        const found = await page.evaluate((hasDiff) => {
            const { lab } = window as unknown as ReentryPage;
            const diagram = lab.draw(lab.BEFORE);
            const next = lab.AFTER.replace('## 設計\n', '## 設計\n- とても長い名前の新しい項目を先に足す\n- もう 1 つ\n- さらに\n');
            let isArmed = false;
            const elements = [6, 5].map((node) => {
                const element = document.createElement('div');
                element.style.cssText = 'width: 20px; height: 10px';
                const within = (): null => {
                    if (isArmed) {
                        isArmed = false;
                        diagram.update(next, hasDiff ? { diffFrom: lab.BEFORE } : {});
                    }
                    return null;
                };
                diagram.view.attachOverlay(element, { target: { node }, place: 'top', within });
                return element;
            });
            const placed = (): string => elements.map(({ style }) => style.transform).join();
            const before = placed();
            isArmed = true;
            diagram.view.setTransform({ ...diagram.view.getTransform() });
            const after = placed();
            diagram.view.setTransform({ ...diagram.view.getTransform() });
            return { isMoved: after !== before, isRight: after === placed() };
        }, hasDiff);
        expect(found).toEqual({ isMoved: true, isRight: true });
    });
}

for (const isFading of [false, true]) {
    test(`${isFading ? '薄れている途中に、' : ''}重ねた要素の範囲を答える関数の中で既読にしても、重ねた要素は既読にしたあとの位置に置く`, async ({ page }) => {
        const found = await page.evaluate(async (isFading) => {
            const { core, host } = (window as unknown as ReentryPage).lab;
            const last = '# 一\n\n## 二\n\n- 甲\n- 乙\n\n## 三\n\n## 四\n';
            const parsed = core.parseDocument(last);
            const seen = [];
            for (const turn of [1, 2]) {
                const view = new core.MarkdagView(host());
                view.setOptions({ animate: false });
                view.setDocument(parsed, core.buildModel(parsed.nodes, parsed.frontmatter), true, core.prepareViewDiff(last.replace('## 二', '## 消\n\n- 消1\n- 消2\n- 消3\n\n## 二'), last));
                let asked = 0;
                let armed = 0;
                const elements = [parsed.nodes.length - 1, parsed.nodes.length].map((node) => {
                    const element = document.createElement('div');
                    const within = (): { left: number; right: number } => {
                        asked += 1;
                        if (asked === armed) void view.clearDiff(0);
                        return { left: 0, right: 2000 };
                    };
                    view.attachOverlay(element, { target: { node }, place: 'bottom', within });
                    return element;
                });
                const placed = (): string[] => elements.map(({ style }) => style.transform);
                if (isFading) void view.clearDiff(5000);
                await Promise.resolve();
                const isDrawn = document.querySelector('#host [data-diff-only], .mdag-nodes [data-diff-only]') !== null;
                const before = placed();
                armed = asked + turn;
                view.setTransform({ ...view.getTransform() });
                const isRead = view.getDiff() === null;
                await Promise.resolve();
                const after = placed();
                view.setTransform({ ...view.getTransform() });
                const result = { isDrawn, isRead, isMoved: after[0] !== before[0], isRight: after.join() === placed().join() };
                view.destroy();
                seen.push(result);
            }
            return seen;
        }, isFading);
        expect(found).toEqual([1, 2].map(() => ({ isDrawn: true, isRead: true, isMoved: true, isRight: true })));
    });
}

test.describe('遅れて届いたロゴの印が付くときに、図を替えるか、既読にする', () => {
    test('配置は、替えたドキュメントの 1 回だけ。既読は、印の分の配置を済ませてから始まる。何もしなければ、印の分の 1 回', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { core, svg, sleep, host } = (window as unknown as ReentryPage).lab;
            let act: (() => void) | null = null;
            customElements.define(
                'x-marked',
                class extends HTMLElement {
                    static observedAttributes = ['data-diff'];
                    attributeChangedCallback(_name: string, _before: string | null, value: string | null): void {
                        if (value === null) return;
                        const run = act;
                        act = null;
                        run?.();
                    }
                },
            );
            const source = (path: string): string => `---\nmarkdag: { icons: { x: ./${path}.svg } }\n---\n\n# 題 :x:\n\n## 二\n`;
            const run = async (inner: ((diagram: MarkdagDiagram) => void) | null) => {
                const element = document.createElement('x-marked');
                element.style.display = 'block';
                host().append(element);
                let arrive: () => void = () => undefined;
                // 配置のたびの、ノードの数と、図に印が付いているか
                const layouts: string[] = [];
                const diagram = core.render(element, source('new'), {
                    animate: false,
                    diffFrom: source('old'),
                    resolveIcon: (ref) => (ref === './old.svg' ? null : new Promise((resolve) => (arrive = () => resolve(svg(12))))),
                    onLayout: ({ totalNodes }) => void layouts.push(`${totalNodes} ${element.hasAttribute('data-diff') ? '印あり' : '印なし'}`),
                });
                const before = element.hasAttribute('data-diff');
                await sleep(60);
                layouts.length = 0;
                act = inner && (() => inner(diagram));
                arrive();
                await sleep(120);
                const result = { before, didRun: act === null, layouts: [...layouts], isMarked: element.hasAttribute('data-diff'), isShown: diagram.getDiff() !== null };
                diagram.destroy();
                return result;
            };
            return {
                replaced: await run((diagram) => void diagram.update('# 別\n\n## 別の二\n\n## 別の三\n')),
                read: await run((diagram) => void diagram.clearDiff(0)),
                fading: await run((diagram) => void diagram.clearDiff(5000)),
                kept: await run(null),
            };
        });
        expect(found).toEqual({
            replaced: { before: false, didRun: true, layouts: ['3 印なし'], isMarked: false, isShown: false },
            // 同じ形の図の配置は、繰り返さない
            read: { before: false, didRun: true, layouts: ['2 印あり', '2 印なし'], isMarked: false, isShown: false },
            fading: { before: false, didRun: true, layouts: ['2 印あり'], isMarked: true, isShown: false },
            kept: { before: false, didRun: true, layouts: ['2 印あり'], isMarked: true, isShown: true },
        });
    });
});

// 差分のない図でも、前の版と動きの変わる場面。あとから渡したほうの図と、測った値がそろう
test.describe('差分のない図で、途中に別のドキュメントを渡す', () => {
    test('layoutOverride の中で別の parsed に替えると、止まる位置、範囲、全体表示のあとの位置は、画面に出ているドキュメントのもの', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as ReentryPage;
            const { core } = lab;
            const read = (source: string) => {
                const parsed = core.parseDocument(source);
                return [parsed, core.buildModel(parsed.nodes, parsed.frontmatter)] as const;
            };
            const [first, outer, inner] = [read('# S\n'), read('# X\n\n## Y\n'), read('# J\n\n## K\n\n## L\n')];
            const measured = (isReplaced: boolean) => {
                let act: (() => void) | null = null;
                const layouts: number[] = [];
                const view = new core.MarkdagView(lab.host(), { onLayout: ({ totalNodes }) => void layouts.push(totalNodes) });
                view.setOptions({
                    animate: false,
                    layoutOverride: (graph) => {
                        const run = act;
                        act = null;
                        run?.();
                        let y = 0;
                        const left = graph.nodes.length === outer[0].nodes.length ? 1000 : 0;
                        return { rects: new Map(graph.nodes.map(({ id, width, height, depth }) => [id, { x: left + depth * 200, y: (y += 60), width, height }])), edges: [] };
                    },
                });
                view.setDocument(...first);
                if (isReplaced) {
                    act = () => view.setDocument(...inner, false);
                    view.setDocument(...outer, true);
                } else view.setDocument(...inner, true);
                const rects = (settled: boolean) => [...view.nodeRects(undefined, { settled })];
                const values = { settled: rects(true), drawn: rects(false), bounds: view.contentBounds(), at: view.getTransform(), texts: lab.texts(), layouts: layouts.slice(1) };
                view.fit();
                const result = { ...values, fitted: view.getTransform() };
                view.destroy();
                return result;
            };
            return { got: measured(true), want: measured(false) };
        });
        expect(found.got).toEqual(found.want);
        expect(found.got).toMatchObject({ texts: ['J', 'K', 'L'], layouts: [3] });
        expect(found.got.settled).toEqual(found.got.drawn);
        expect(found.got.fitted).toEqual(found.got.at);
    });

    test('枝を閉じて吹き出しが閉じる知らせの中で同じ parsed を渡し直すと、配置も開閉も 1 回ずつ知らせる', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as ReentryPage;
            const { core } = lab;
            const parsed = core.parseDocument('---\nmarkdag: { details: click }\n---\n# A\n\n## B\n\n- C\n    > 詳細\n');
            const model = core.buildModel(parsed.nodes, parsed.frontmatter);
            const log: string[] = [];
            let act: (() => void) | null = null;
            const view = new core.MarkdagView(lab.host(), {
                onLayout: ({ visibleNodes }) => void log.push(`配置 ${visibleNodes}`),
                onFoldChange: (folded) => void log.push(`開閉 ${folded.join()}`),
                onDetailsHide: () => {
                    log.push('閉じた');
                    const run = act;
                    act = null;
                    run?.();
                },
            });
            view.setOptions({ animate: false });
            view.setDocument(parsed, model);
            document.querySelector<HTMLElement>('.mdag-node[data-id="3"] .mdag-note-mark')?.click();
            log.length = 0;
            act = () => view.setDocument(parsed, model, false);
            view.setFolded([2]);
            const result = { log, folded: view.getFolded(), texts: lab.texts(), hidden: document.querySelector<HTMLElement>('.mdag-popover')?.hidden };
            view.destroy();
            return result;
        });
        expect(found).toEqual({ log: ['閉じた', '配置 2', '開閉 2'], folded: [2], texts: ['A', 'B'], hidden: true });
    });
});

// 表の形のテストでは見えない、途中で替えたあとの続き
test.describe('途中で図を替えたあとの続き', () => {
    const CLICK = '---\nmarkdag: { details: click }\n---\n\n';
    const FIRST = `${CLICK}# A\n\n## B\n\n> 前の詳細\n`;

    // 図を置いた要素の属性が変わったときに呼ばれるカスタム要素と、原文を読んで図に渡す関数を、頁に置く
    type StagePage = ReentryPage & {
        told: ((name: string, value: string | null) => void) | null;
        stage: (hooks?: ConstructorParameters<DiffLabWindow['lab']['core']['MarkdagView']>[1]) => MarkdagDiagram['view'];
        give: (view: MarkdagDiagram['view'], source: string, base?: string) => void;
        folds: (view: MarkdagDiagram['view']) => { ids: string[]; folded: number[] };
    };
    test.beforeEach(({ page }) =>
        page.evaluate(() => {
            const target = window as unknown as StagePage;
            const { core } = target.lab;
            customElements.define(
                'x-stage',
                class extends HTMLElement {
                    static observedAttributes = ['data-diff', 'data-edge-selected'];
                    attributeChangedCallback(name: string, _before: string | null, value: string | null): void {
                        target.told?.(name, value);
                    }
                },
            );
            const known = new Map<string, readonly [ReturnType<typeof core.parseDocument>, ReturnType<typeof core.buildModel>]>();
            Object.assign(target, {
                told: null,
                stage: (hooks = {}) => {
                    const host = document.createElement('x-stage');
                    host.id = 'host';
                    host.style.display = 'block';
                    document.body.replaceChildren(host);
                    const view = new core.MarkdagView(host, hooks);
                    view.setOptions({ animate: false });
                    return view;
                },
                // 同じ原文なら、同じ parsed を渡し直す
                give: (view, source, base) => {
                    const parsed = known.get(source)?.[0] ?? core.parseDocument(source);
                    const model = known.get(source)?.[1] ?? core.buildModel(parsed.nodes, parsed.frontmatter);
                    known.set(source, [parsed, model]);
                    view.setDocument(parsed, model, false, base === undefined ? null : core.prepareViewDiff(base, source));
                },
                folds: (view) => ({ ids: target.ids(), folded: view.getFolded() }),
            } satisfies Partial<StagePage>);
        }),
    );

    test('閉じた知らせの中で替えたドキュメントでも、ノードの大きさの変化に合わせて配置し直す', async ({ page }) => {
        const layouts = await page.evaluate(
            async ([first, second, third]) => {
                const { lab, stage, give } = window as unknown as StagePage;
                let count = 0;
                let isFirst = true;
                const view = stage({
                    onLayout: () => void (count += 1),
                    onDetailsHide: () => {
                        if (!isFirst) return;
                        isFirst = false;
                        give(view, third);
                    },
                });
                give(view, first);
                document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-note-mark')?.click();
                give(view, second);
                await lab.sleep(100);
                count = 0;
                const added = document.createElement('div');
                added.style.height = '80px';
                document.querySelector('.mdag-node[data-id="2"] .mdag-content')?.append(added);
                await lab.sleep(100);
                const texts = lab.texts();
                view.destroy();
                return { count, first: texts[0] };
            },
            [FIRST, '# X\n\n## Y\n', '# J\n\n## K\n'] as const,
        );
        expect(layouts).toEqual({ count: 1, first: 'J' });
    });

    for (const [name, next, inner, opened] of [
        ['木の形が同じなら、開いていた吹き出しを出し直す', `${CLICK}# X\n\n## Y\n\n> 後の詳細\n`, null, '後の詳細'],
        ['木の形が違えば、同じ番号のノードに詳細があっても出し直さない', `${CLICK}# X\n\n## Y\n\n> 後の詳細\n\n## Z\n`, null, null],
        ['途中で渡したものが別のドキュメントなら、前の図で開いていた吹き出しは引き継がない', '# X\n\n## Y\n', `${CLICK}# J\n\n## K\n\n> 別の詳細\n`, null],
    ] as const) {
        test(`描いている途中に渡し直す: ${name}`, async ({ page }) => {
            const found = await page.evaluate(
                ([first, next, inner]) => {
                    const { stage, give } = window as unknown as StagePage;
                    const shown = (isNested: boolean): string | null => {
                        let isArmed = false;
                        const view = stage({
                            decorateNode: () => {
                                if (isArmed) {
                                    isArmed = false;
                                    give(view, inner ?? next);
                                }
                                return null;
                            },
                        });
                        give(view, first);
                        document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-note-mark')?.click();
                        isArmed = isNested;
                        give(view, next);
                        const popover = document.querySelector<HTMLElement>('.mdag-popover');
                        const text = popover === null || popover.hidden ? null : (popover.textContent ?? '').trim();
                        view.destroy();
                        return text;
                    };
                    return { nested: shown(true), plain: shown(false) };
                },
                [FIRST, next, inner] as const,
            );
            expect(found.nested).toBe(opened);
            // 渡し直さない差し替えと同じ
            if (inner === null) expect(found.plain).toBe(opened);
        });
    }

    test('木の形の違うドキュメントを描いている途中に渡し直しても、検索は前の図の開閉を引き継がない', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab, stage, give, folds } = window as unknown as StagePage;
            const run = (isNested: boolean) => {
                let isArmed = false;
                const next = '# A\n\n## B\n\n### 語\n\n## C\n\n### 語\n\n## D\n';
                const view = stage({
                    decorateNode: () => {
                        if (isArmed) {
                            isArmed = false;
                            give(view, next);
                        }
                        return null;
                    },
                });
                give(view, '# A\n\n## B\n\n### 語\n\n## C\n\n### 語\n');
                view.setFolded([2, 4]);
                const search = lab.core.attachSearch(view);
                search.open();
                const input = document.querySelector<HTMLInputElement>('.mdag-search-input') as HTMLInputElement;
                input.value = '語';
                input.dispatchEvent(new Event('input', { bubbles: true }));
                const steps = [folds(view)];
                isArmed = isNested;
                give(view, next);
                steps.push(folds(view));
                for (let index = 0; index < 3; index += 1) {
                    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                    steps.push(folds(view));
                }
                search.destroy();
                steps.push(folds(view));
                view.destroy();
                return steps;
            };
            return { nested: run(true), plain: run(false) };
        });
        expect(found.nested).toEqual(found.plain);
        // 検索が枝を開け閉めしていることと、差し替えで開閉が初めの形に戻ったことも見ておく
        expect(found.plain[0]?.folded).not.toEqual([2, 4]);
        expect(found.plain[1]?.folded).toEqual([]);
    });

    for (const isRead of [false, true]) {
        test(`既読で目印を外している途中に、次の差分を出して線を選んだら、その目印は外さない${isRead ? '。続けて既読も頼むと、薄れ終わってから全部外れる' : ''}`, async ({ page }) => {
            const found = await page.evaluate(async (isRead) => {
                const target = window as unknown as StagePage;
                const view = target.stage();
                target.give(view, '# A\n\n## B\n', '# A\n');
                let fade: Promise<void> | null = null;
                target.told = (name, value) => {
                    if (name !== 'data-diff' || value !== null) return;
                    target.told = null;
                    target.give(view, '# A\n\n## B\n', '# C\n\n## B\n');
                    view.selectEdge('tree:1>2');
                    if (isRead) fade = view.clearDiff(200);
                };
                const names = (): string[] => [...(document.querySelector('#host')?.getAttributeNames() ?? [])].filter((name) => name.startsWith('data-diff')).sort();
                await view.clearDiff(0);
                const during = names();
                await fade;
                const after = names();
                view.destroy();
                return { during, after };
            }, isRead);
            expect(found).toEqual(isRead ? { during: ['data-diff', 'data-diff-fading', 'data-diff-yield'], after: [] } : { during: ['data-diff', 'data-diff-yield'], after: ['data-diff', 'data-diff-yield'] });
        });
    }

    for (const [name, act] of [
        ['枝を閉じても', 'view.setFolded([2])'],
        ['見せ方を替えても', "view.setOptions({ details: 'always' })"],
    ] as const) {
        test(`古いノードを外している途中に${name}、外したノードは戻らない`, async ({ page }) => {
            const found = await page.evaluate((act) => {
                const target = window as unknown as StagePage;
                let run: (() => void) | null = null;
                customElements.define(
                    'x-leave',
                    class extends HTMLElement {
                        disconnectedCallback(): void {
                            const once = run;
                            run = null;
                            once?.();
                        }
                    },
                );
                let layouts = 0;
                const view = target.stage({ onLayout: () => void (layouts += 1) });
                target.give(view, '# A <x-leave></x-leave>\n\n## B\n\n### C\n');
                run = () => (new Function('view', act) as (value: typeof view) => void)(view);
                layouts = 0;
                target.give(view, '# X\n\n## Y\n\n### Z\n');
                const result = { texts: target.lab.texts(), ids: target.ids(), layouts, isRun: run === null };
                view.destroy();
                return result;
            }, act);
            // 外している途中に替えた開閉は、差し替えに引き継がない
            expect(found).toEqual({ texts: ['X', 'Y', 'Z'], ids: ['1', '2', '3'], layouts: 1, isRun: true });
        });
    }

    test('線を選んだ目印の変化の中で選択を外したら、差分の印は選択に譲らないまま', async ({ page }) => {
        const found = await page.evaluate(() => {
            const target = window as unknown as StagePage;
            const view = target.stage();
            target.give(view, '# A\n\n## B\n', '# A\n');
            const marks = (): Array<string | null | undefined> => ['data-edge-selected', 'data-diff-yield'].map((name) => document.querySelector('#host')?.getAttribute(name));
            view.selectEdge('tree:1>2');
            const selected = marks();
            view.selectEdge(null);
            target.told = (name, value) => {
                if (name !== 'data-edge-selected' || value === null) return;
                target.told = null;
                view.selectEdge(null);
            };
            view.selectEdge('tree:1>2');
            const left = marks();
            view.destroy();
            return { selected, left };
        });
        expect(found).toEqual({ selected: ['', ''], left: [null, null] });
    });

    test('ノードの中身を作る途中に別の差分で渡し直したら、印を付けるのは新しい要素だけで、既読で残らない', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const target = window as unknown as StagePage;
            let run: (() => void) | null = null;
            // 印を付けた回数 (外した回は数えない)
            let marked = 0;
            customElements.define(
                'x-make',
                class extends HTMLElement {
                    static observedAttributes = ['class'];
                    constructor() {
                        super();
                        const once = run;
                        run = null;
                        once?.();
                    }
                    attributeChangedCallback(_name: string, _before: string | null, value: string | null): void {
                        if (value) marked += 1;
                    }
                },
            );
            const view = target.stage();
            const [source, base] = ['# A\n\n- **B** <x-make></x-make>\n', '# A\n\n## B <x-make></x-make>\n'];
            target.give(view, source);
            run = () => target.give(view, source, base);
            target.give(view, source, '# A\n');
            const chips = (): Array<string | null> => [...document.querySelectorAll('.mdag-diff-chip')].map((chip) => chip.textContent);
            const shown = chips();
            await view.clearDiff(0);
            const left = chips();
            view.destroy();
            return { shown, left, marked, isRun: run === null };
        });
        expect(found).toEqual({ shown: ['見出し → 項目'], left: [], marked: 1, isRun: true });
    });

    test('線のないドキュメントを受け取る途中に既読にしても、前のドキュメントの線は残らない', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const target = window as unknown as StagePage;
            const view = target.stage();
            target.give(view, '# A\n\n## B\n');
            let isTold = false;
            target.told = (name, value) => {
                if (name !== 'data-diff' || value === null) return;
                target.told = null;
                isTold = true;
                void view.clearDiff(100);
            };
            target.give(view, '', '# A\n\n## B\n');
            const count = (): number => document.querySelectorAll('.mdag-edges path').length;
            const during = count();
            await target.lab.sleep(200);
            const after = count();
            view.destroy();
            return { isTold, during, after };
        });
        expect(found).toEqual({ isTold: true, during: 0, after: 0 });
    });
});

test.describe('原文の変換の途中の更新', () => {
    interface Converted {
        source: string;
        texts: string[];
        shown: string[] | null;
        layouts: number;
        // 途中の更新が投げた例外と、フックの失敗の知らせ
        errors: Array<{ name: string; code: string; functionName: string; message: string }>;
        failed: string[];
        asked: string[];
    }

    // A を描いた図を B に更新し、at の原文の変換の途中に 1 度だけ inner を行う。base があれば、B は base との差分付き
    const run = (page: Page, inner: string, { base = null, at = '# B', isCaught = false }: { base?: string | null; at?: string; isCaught?: boolean } = {}): Promise<Converted> =>
        page.evaluate(
            ({ inner, base, at, isCaught }) => {
                const { lab } = window as unknown as ReentryPage;
                let isFirst = true;
                const errors: Converted['errors'] = [];
                const asked: string[] = [];
                const failed: string[] = [];
                const act = new Function('diagram', 'api', inner) as (diagram: MarkdagDiagram, api: { update: (next: string) => void }) => void;
                const diagram = lab.draw('# A\n', {
                    onDiagnostic: ({ code, message }) => void (code === 'hook-failed' && failed.push(message)),
                    hooks: {
                        transformSource: ({ source, api }) => {
                            if (!source.startsWith(at) || !isFirst) return;
                            isFirst = false;
                            try {
                                act(diagram, api);
                            } catch (error) {
                                const { name, code, functionName, message } = error as Converted['errors'][number];
                                errors.push({ name, code, functionName, message });
                                if (!isCaught) throw error;
                            }
                        },
                        beforeUpdate: ({ next }) => void asked.push(next),
                    },
                });
                lab.log.length = 0;
                diagram.update('# B\n', base === null ? {} : { diffFrom: base });
                const shown = lab.shown(diagram);
                for (const gone of document.querySelectorAll('.mdag-nodes [data-diff-only]')) gone.remove();
                return { source: diagram.source, texts: lab.texts(), shown, layouts: lab.log.filter((line) => line === 'layout').length, errors, failed, asked };
            },
            { inner, base, at, isCaught },
        );

    const REFUSED = { name: 'MarkdagError', code: 'update-in-transform', functionName: 'update' };
    const COMPARED = "diagram.update('# C\\n', { diffFrom: '# Z\\n' })";
    const PLAIN_UPDATE = "diagram.update('# C\\n')";

    for (const [name, inner, base, at] of [
        ['差分のない更新の途中の、差分付きの更新', COMPARED, null, '# B'],
        ['差分付きの更新の途中の、差分のない更新', PLAIN_UPDATE, '# Y\n', '# B'],
        ['差分付きの更新の途中の、差分付きの更新', COMPARED, '# Y\n', '# B'],
        ['差分付きの更新の途中の、フックの api からの更新 (相手を引き継ぐ)', "api.update('# C\\n')", '# Y\n', '# B'],
        ['前の原文の変換の途中の、差分のない更新', PLAIN_UPDATE, '# Y\n', '# Y'],
        ['前の原文の変換の途中の、フックの api からの更新', "api.update('# C\\n')", '# Y\n', '# Y'],
        ['前の原文の変換の途中の、差分付きの更新', COMPARED, '# Y\n', '# Y'],
    ] as const) {
        test(`${name}は断る。beforeUpdate に聞かず、外側の更新がそのまま描く`, async ({ page }) => {
            const found = await run(page, inner, { base, at });
            expect(found).toMatchObject({ source: '# B\n', texts: ['B'], layouts: 1, errors: [REFUSED], asked: ['# B\n'] });
            expect(found.shown === null).toBe(base === null);
            expect(found.errors[0]?.message).toContain('transformSource');
            expect(found.errors[0]?.message).toContain('フックを出てから');
            // 前の原文の変換では、フックの失敗を知らせない (今のドキュメントの診断ではない)
            expect(found.failed.length).toBe(at === '# B' ? 1 : 0);
        });
    }

    test('フックが api.update のあとに原文を書き換えても、同じ原文どうしに差分は出ない。前と後のどちらの変換でも、同じ所で断る', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as ReentryPage;
            const codes: string[] = [];
            const transformSource = ({ source, api }: { source: string; api: { update: (next: string) => void } }): string | undefined => {
                if (!source.startsWith('# B')) return undefined;
                try {
                    api.update('# X\n');
                } catch (error) {
                    codes.push((error as { code: string }).code);
                    throw error;
                }
                return `${source}\n## extra\n`;
            };
            const diagram = lab.draw('# A\n', { hooks: { transformSource } });
            diagram.update('# B\n', { diffFrom: '# B\n' });
            return { codes, summary: diagram.getDiff()?.summary, ghosts: document.querySelectorAll('.mdag-ghost, [data-diff="removed"]').length, texts: lab.texts(), source: diagram.source };
        });
        expect(found).toMatchObject({ codes: ['update-in-transform', 'update-in-transform'], summary: { added: 0, removed: 0, changed: 0 }, ghosts: 0, texts: ['B'], source: '# B\n' });
    });

    test('変換の途中に頼まれた既読は、前の差分へのもの。待っていた飾りの描き直しも始まらず、更新だけが描く', async ({ page }) => {
        const failures: string[] = [];
        page.on('console', (message) => void (message.type() === 'error' && failures.push(message.text())));
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as ReentryPage;
            let cleared: Promise<void> | null = null;
            const { diagram, arrive } = lab.drawWithDecorators('# A\n', {
                hooks: { transformSource: ({ source }) => void (source.startsWith('# C') && (cleared = diagram.clearDiff(0))) },
            });
            diagram.update('# B\n', { diffFrom: '# Y\n' });
            const first = diagram.clearDiff(5000);
            await arrive();
            lab.log.length = 0;
            diagram.update('# C\n', { diffFrom: '# Z\n' });
            await Promise.all([first, cleared]);
            await lab.sleep(20);
            return { isAsked: cleared !== null, source: diagram.source, shown: lab.shown(diagram), layouts: lab.log.filter((line) => line === 'layout').length };
        });
        expect(found).toEqual({ isAsked: true, source: '# C\n', shown: [expect.any(String)], layouts: 1 });
        expect(failures).toEqual([]);
    });

    test('断られたあとにフックが例外を受け止めたら、フックの失敗にはならず、続きの変換も効く', async ({ page }) => {
        expect(await run(page, COMPARED, { isCaught: true })).toMatchObject({ source: '# B\n', texts: ['B'], shown: null, errors: [REFUSED], failed: [] });
    });

    test('差分を出している図でも、途中の更新が相手を引き継がなければ、差分のない更新どうしになる', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as ReentryPage;
            const errors: string[] = [];
            let isFirst = true;
            const diagram = lab.draw('# A\n', {
                diffFrom: '# Z\n',
                hooks: {
                    transformSource: ({ source }) => {
                        if (!source.startsWith('# B') || !isFirst) return;
                        isFirst = false;
                        try {
                            diagram.update('# C\n');
                        } catch (error) {
                            errors.push(String(error));
                        }
                    },
                },
            });
            diagram.update('# B\n');
            return { source: diagram.source, texts: lab.texts(), errors };
        });
        expect(found).toEqual({ source: '# C\n', texts: ['B'], errors: [] });
    });

    test('差分のない更新どうしは、差分を足す前と同じく、外側も描く', async ({ page }) => {
        const found = await run(page, PLAIN_UPDATE);
        expect(found).toMatchObject({ source: '# C\n', texts: ['B'], shown: null, layouts: 2, errors: [] });
    });

    test('原文を変えずに図へ直に渡した別のドキュメントでは、外側も描く。原文と図がそろう', async ({ page }) => {
        const direct = (diff: string): string => `const { core } = window.lab; const parsed = core.parseDocument('# X\\n'); diagram.view.setDocument(parsed, core.buildModel(parsed.nodes, parsed.frontmatter), false, ${diff});`;
        for (const diff of ['null', "core.prepareViewDiff('# Z\\n', '# X\\n')"]) expect(await run(page, direct(diff))).toMatchObject({ source: '# B\n', texts: ['B'], shown: null, errors: [] });
    });

    test('初めて描く図の変換の途中でも、比べる相手があれば断る', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as ReentryPage;
            const errors: string[] = [];
            let isFirst = true;
            const diagram = lab.draw('# B\n', {
                diffFrom: '# Z\n',
                hooks: {
                    transformSource: ({ source, api }) => {
                        if (!source.startsWith('# B') || !isFirst) return;
                        isFirst = false;
                        try {
                            api.update('# C\n');
                        } catch (error) {
                            errors.push((error as { code: string }).code);
                        }
                    },
                },
            });
            for (const gone of document.querySelectorAll('.mdag-nodes [data-diff-only]')) gone.remove();
            return { source: diagram.source, texts: lab.texts(), isShown: diagram.getDiff() !== null, errors };
        });
        expect(found).toEqual({ source: '# B\n', texts: ['B'], isShown: true, errors: ['update-in-transform'] });
    });
});

test.describe('原文の変換の途中の、編集の窓口の操作', () => {
    // A → B → C と進めて B に戻したところから、差分付きで target に更新し、その変換の途中に 1 度だけ inner を行う。
    // そのあと元に戻すとやり直すで行ける所を並べる。途中で何もしなかったときと同じになる
    const walk = (page: Page, target: string, inner: string | null): Promise<{ codes: string[]; steps: string[] }> =>
        page.evaluate(
            async ({ target, inner }) => {
                const { lab } = window as unknown as ReentryPage;
                const codes: string[] = [];
                const onError = (event: ErrorEvent): void => {
                    codes.push((event.error as { code: string }).code);
                    event.preventDefault();
                };
                window.addEventListener('error', onError);
                let isArmed = false;
                const act = new Function('editor', 'target', inner ?? '') as (editor: unknown, target: string) => void;
                const editor = lab.edit('# A\n\n- 子\n', {
                    hooks: {
                        transformSource: ({ source }) => {
                            if (!isArmed || source !== target) return;
                            isArmed = false;
                            try {
                                act(editor, target);
                            } catch (error) {
                                codes.push((error as { code: string }).code);
                            }
                        },
                    },
                });
                for (const word of ['B', 'C']) editor.setSource(`# ${word}\n\n- 子\n`);
                editor.undo();
                const box = document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-content');
                for (const type of ['pointerdown', 'pointerup', 'click']) box?.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, button: 0, pointerId: 1, isPrimary: true }));
                isArmed = inner !== null;
                editor.setSource(target, { diffFrom: '# Z\n' });
                await editor.clearDiff(0);
                const steps = [`${editor.getSource().split('\n')[0]} ${lab.texts().join()}`];
                for (const step of ['undo', 'undo', 'undo', 'redo', 'redo', 'redo'] as const) steps.push(`${step} ${editor[step]()} ${editor.getSource().split('\n')[0]} ${lab.texts().join()}`);
                editor.destroy();
                window.removeEventListener('error', onError);
                return { codes, steps };
            },
            { target, inner },
        );
    for (const [name, inner, isRefused] of [
        ['元に戻す', 'editor.undo()', true],
        ['やり直す', 'editor.redo()', true],
        ['更新先と同じ原文の setSource', 'editor.setSource(target)', false],
        ['更新先と同じ原文の差分付きの setSource', "editor.setSource(target, { diffFrom: '# Q\\n' })", true],
        ['違う原文の setSource', "editor.setSource('# Q\\n')", true],
        ['GUI の編集 (選んだノードを消す)', "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))", true],
    ] as const) {
        test(`${name}を差分付きの更新の途中に行っても、履歴の並びは変わらない (行き先が更新先と同じときも、違うときも)`, async ({ page }) => {
            for (const word of ['A', 'C', 'X']) {
                const target = `# ${word}\n\n- 子\n`;
                const quiet = await walk(page, target, null);
                expect(quiet.steps.slice(0, 3)).toEqual([`# ${word} ${word},子`, 'undo true # B B,子', 'undo true # A A,子']);
                expect(await walk(page, target, inner), `更新先は ${word}`).toEqual({ codes: isRefused ? ['update-in-transform'] : [], steps: quiet.steps });
            }
        });
    }

    test('差分付きの setSource は断られ、履歴に残らない。元に戻すと、描いてある原文の 1 つ前に戻る', async ({ page }) => {
        const found = await page.evaluate(() => {
            const { lab } = window as unknown as ReentryPage;
            const codes: string[] = [];
            let isFirst = true;
            const editor = lab.edit('# A\n', {
                hooks: {
                    transformSource: ({ source }) => {
                        if (!source.startsWith('# B') || !isFirst) return;
                        isFirst = false;
                        try {
                            editor.setSource('# C\n', { diffFrom: '# Z\n' });
                            void editor.clearDiff(0);
                        } catch (error) {
                            codes.push((error as { code: string }).code);
                        }
                    },
                },
            });
            editor.setSource('# B\n');
            const steps = [[editor.getSource(), ...lab.texts()].join()];
            for (const step of ['undo', 'undo', 'redo', 'redo'] as const) steps.push([step, editor[step](), editor.getSource(), ...lab.texts()].join());
            editor.destroy();
            return { codes, steps };
        });
        expect(found).toEqual({ codes: ['update-in-transform'], steps: ['# B\n,B', 'undo,true,# A\n,A', 'undo,false,# A\n,A', 'redo,true,# B\n,B', 'redo,false,# B\n,B'] });
    });

    test('差分付きの更新の途中の、元に戻すとやり直すは断られ、履歴は動かない', async ({ page }) => {
        const found = await page.evaluate(async () => {
            const { lab } = window as unknown as ReentryPage;
            const codes: string[] = [];
            let act: (() => void) | null = null;
            const editor = lab.edit('# A\n', {
                hooks: {
                    transformSource: () => {
                        const run = act;
                        act = null;
                        try {
                            run?.();
                        } catch (error) {
                            codes.push((error as { code: string }).code);
                        }
                    },
                },
            });
            editor.setSource('# B\n');
            editor.setSource('# C\n');
            editor.undo();
            const steps: string[] = [];
            const read = (step: string): void => void steps.push([step, editor.getSource(), ...lab.texts()].join());
            for (const step of ['undo', 'redo'] as const) {
                act = () => void editor[step]();
                editor.setSource('# B\n', { diffFrom: '# B\n' });
                read(`${step} の途中`);
            }
            await editor.clearDiff(0);
            for (const step of ['redo', 'undo', 'undo'] as const) read(`${step} ${editor[step]()}`);
            editor.destroy();
            return { codes, steps };
        });
        expect(found).toEqual({
            codes: ['update-in-transform', 'update-in-transform'],
            steps: ['undo の途中,# B\n,B', 'redo の途中,# B\n,B', 'redo true,# C\n,C', 'undo true,# B\n,B', 'undo true,# A\n,A'],
        });
    });
});
