// GUI 編集の作り直し。同じ要素に別の図か GUI 編集を描くと、前の GUI 編集がその場で片付くこと、あとで前のほうを捨てても操作しても
// 新しいほうに触らないこと、図の受け口の途中で描き直されても編集の層を残さないことを、ビルドした配布物で確かめる (先に npm run build)
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram } from '../src/core';
import type { MarkdagEditor } from '../src/editor';
import { openLab, OTHER as PLAIN_OTHER, requireDist, SOURCE as PLAIN_SOURCE, type Attributes, type LabWindow } from './teardown-probe';

type Drawn = MarkdagDiagram | MarkdagEditor;
type Kind = 'editor' | 'render';

interface RemountWindow extends LabWindow {
    drawn: Record<string, Drawn>;
}

// 凡例のパネルがノードを覆わないように、右下に出す
const LEGEND = '    legend:\n        position: bottom-right\n';
const SOURCE = PLAIN_SOURCE.replace('    groups:\n', `${LEGEND}    groups:\n`);
const OTHER = PLAIN_OTHER.replace('markdag: {}\n', `markdag:\n${LEGEND}`);

const EDITOR_MARKS = { 'data-editor-mode': 'edit', 'data-editor-tool': 'select', tabindex: '-1' };

test.beforeAll(requireDist);

test.beforeEach(async ({ page }) => {
    await openLab(page);
    await page.evaluate(() => {
        (window as unknown as RemountWindow).drawn = {};
    });
});

const draw = (page: Page, name: string, kind: Kind, source: string): Promise<void> =>
    page.evaluate(
        ({ name, kind, source }) => {
            const { lab, drawn } = window as unknown as RemountWindow;
            drawn[name] = kind === 'editor' ? lab.edit(name, source) : lab.draw(name, source);
        },
        { name, kind, source },
    );

const destroy = (page: Page, name: string): Promise<void> => page.evaluate((name) => (window as unknown as RemountWindow).drawn[name]!.destroy(), name);

// 図を置いた要素の、GUI 編集が付けるものの様子
const stateOf = (page: Page): Promise<{ marks: Attributes; layers: number; inputs: number; viewports: number }> =>
    page.evaluate(() => {
        const host = document.querySelector('#host')!;
        const marks = Object.fromEntries(['data-editor-mode', 'data-editor-tool', 'tabindex'].flatMap((name) => (host.hasAttribute(name) ? [[name, host.getAttribute(name)!]] : [])));
        const count = (selector: string): number => host.querySelectorAll(selector).length;
        return { marks, layers: count('.mdag-editor'), inputs: count('.mdag-editor-name-input'), viewports: count('.mdag-viewport') };
    });

const takeLog = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as RemountWindow).lab.log.splice(0));

const nodeOf = (page: Page, text: string) => page.locator(`#host .mdag-content:text-is("${text}")`);

test.describe('同じ要素に描き直す', () => {
    for (const [first, second] of [
        ['editor', 'editor'],
        ['render', 'editor'],
        ['editor', 'render'],
    ] as const) {
        test(`${first} → ${second} のあと、前のほうを捨てても操作しても、新しいほうは変わらず、操作できる`, async ({ page }) => {
            await page.evaluate(() => void (window as unknown as RemountWindow).lab.host());
            await draw(page, 'A', first, SOURCE);
            if (first === 'editor') {
                await nodeOf(page, '聞き取り').click();
                await page.keyboard.press('Enter');
                await page.keyboard.type('書きかけ');
                expect(await stateOf(page)).toMatchObject({ inputs: 1, layers: 1 });
            }
            await takeLog(page);

            await draw(page, 'B', second, OTHER);
            const wanted = second === 'editor' ? { marks: EDITOR_MARKS, layers: 1, inputs: 0, viewports: 1 } : { marks: {}, layers: 0, inputs: 0, viewports: 1 };
            expect(await stateOf(page)).toEqual(wanted);
            expect((await takeLog(page)).filter((item) => item.startsWith('A'))).toEqual(['A.onDestroy']);

            const answers = await page.evaluate((other) => {
                const { drawn } = window as unknown as RemountWindow;
                const a = drawn.A!;
                const source = 'getSource' in a ? a.getSource() : a.source;
                if ('getSource' in a) {
                    const calls = [a.setMode('view'), a.undo(), a.redo(), a.setSource(other).length];
                    a.setTheme('dark');
                    a.fit();
                    a.destroy();
                    return { source, after: a.getSource(), calls };
                }
                a.update(other);
                a.destroy();
                return { source, after: a.source, calls: [] };
            }, OTHER);
            expect(answers).toEqual({ source: SOURCE, after: SOURCE, calls: first === 'editor' ? [false, false, false, 0] : [] });
            expect(await stateOf(page)).toEqual(wanted);
            expect(await takeLog(page)).toEqual([]);

            if (second === 'editor') {
                await nodeOf(page, 'あ').click();
                await page.keyboard.press('Delete');
                await expect(nodeOf(page, 'あ')).toHaveCount(0);
                expect(await page.evaluate(() => ((window as unknown as RemountWindow).drawn.B as MarkdagEditor).getSource())).toBe(OTHER.replace('- あ\n', ''));
                const log = await takeLog(page);
                expect(log.filter((item) => item.startsWith('A'))).toEqual([]);
                expect(log.filter((item) => item === 'B:onChange')).toHaveLength(1);
                expect(log).toContain('B:onSelectionChange');
            }
            await destroy(page, 'B');
            expect(await page.evaluate(() => (({ lab, liveListeners }) => ({ tag: lab.tag(document.querySelector('#host')!), left: document.querySelector('#host')!.childNodes.length, live: liveListeners() }))(window as unknown as RemountWindow))).toEqual({
                tag: { id: 'host' },
                left: 0,
                live: [],
            });
        });
    }

    test('20 回作り直しても、document と window と要素のリスナーは 1 つ分で、最後のものを捨てると残らない', async ({ page }) => {
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab, liveListeners } = window as unknown as RemountWindow;
                const host = lab.host();
                lab.edit('A', source).destroy();
                let last = lab.edit('A', source);
                const one = liveListeners();
                for (let index = 0; index < 20; index++) {
                    if (index % 5 === 4) lab.draw('R', other);
                    last = lab.edit(`B${index}`, index % 2 ? source : other);
                }
                const many = liveListeners();
                const layers = host.querySelectorAll('.mdag-editor').length;
                const ends = lab.log.filter((item) => item.endsWith('.onDestroy')).length;
                last.destroy();
                return { same: JSON.stringify(one) === JSON.stringify(many), some: one.length > 0, many: many.length - one.length, layers, ends, left: liveListeners(), tag: lab.tag(host) };
            },
            { source: SOURCE, other: OTHER },
        );
        // 初めの 2 つ、render の 4 つ、あとの 20 個のうち最後を除く 19 個が、片付いている
        expect(seen).toEqual({ same: true, some: true, many: 0, layers: 1, ends: 25, left: [], tag: { id: 'host' } });
    });

    test('使う側が付けていた tabindex は、作り直しても捨てても残る', async ({ page }) => {
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as RemountWindow;
                const host = lab.host({ tabindex: '0', class: 'app' });
                const a = lab.edit('A', source);
                const b = lab.edit('B', other);
                a.destroy();
                const drawn = host.getAttribute('tabindex');
                b.destroy();
                return { drawn, tag: lab.tag(host) };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({ drawn: '0', tag: { class: 'app', id: 'host', tabindex: '0' } });
    });
});

test('GUI 編集を作ったあとに使う側が変えた tabindex は、作り直しても捨てても残る', async ({ page }) => {
    const seen = await page.evaluate(
        ({ source, other }) => {
            const { lab } = window as unknown as RemountWindow;
            const run = (change: (host: HTMLElement) => void): Array<string | null> => {
                const host = lab.host();
                const first = lab.edit('A', source);
                const values = [host.getAttribute('tabindex')];
                change(host);
                const second = lab.edit('B', other);
                values.push(host.getAttribute('tabindex'));
                first.destroy();
                second.destroy();
                values.push(host.getAttribute('tabindex'));
                // 作り直さずに捨てる
                const alone = lab.edit('C', source);
                change(host);
                alone.destroy();
                return [...values, host.getAttribute('tabindex')];
            };
            return {
                変えない: run(() => undefined),
                替える: run((host) => void (host.tabIndex = 0)),
                外す: run((host) => host.removeAttribute('tabindex')),
            };
        },
        { source: SOURCE, other: OTHER },
    );
    expect(seen).toEqual({ 変えない: ['-1', '-1', null, null], 替える: ['-1', '0', '0', '0'], 外す: ['-1', '-1', null, null] });
});

test.describe('受け口の途中で、同じ要素に別のものを描く', () => {
    for (const kind of ['editor', 'render'] as const) {
        for (const turn of [1, 2]) {
            test(`作っている途中の ${turn} 回目の onLayout の中で ${kind} を描くと、前のほうの編集の層も目印もリスナーも残らない`, async ({ page }) => {
                const seen = await page.evaluate(
                    ({ source, other, kind, turn }) => {
                        const { lab, liveListeners } = window as unknown as RemountWindow;
                        const drawB = (): Drawn => (kind === 'editor' ? lab.edit('B', other) : lab.draw('B', other));
                        const look = (): object => ({ tag: lab.tag(host), live: liveListeners(), layers: host.querySelectorAll('.mdag-editor').length, nodes: host.querySelectorAll('.mdag-node').length });
                        const host = lab.host({ class: 'app' });
                        const straight = drawB();
                        const wanted = JSON.stringify(look());
                        straight.destroy();
                        lab.log.length = 0;

                        let count = 0;
                        let b: Drawn | null = null;
                        const a = lab.edit('A', source, {
                            onLayout: () => {
                                if (++count === turn) b = drawB();
                            },
                        });
                        const drawn = JSON.stringify(look());
                        const log = lab.log.filter((item) => item.startsWith('A')).slice(-1);
                        lab.log.length = 0;
                        const calls = [a.setMode('view'), a.undo(), a.getSource() === source, a.getMode(), a.getSelection().kind];
                        a.setTheme('dark');
                        a.fit();
                        a.destroy();
                        const after = JSON.stringify(look());
                        const late = lab.log.slice();
                        b!.destroy();
                        return { count, drawn: drawn === wanted || drawn, after: after === wanted || after, log, calls, late, tag: lab.tag(host), left: host.childNodes.length, live: liveListeners() };
                    },
                    { source: SOURCE, other: OTHER, kind, turn },
                );
                expect(seen).toEqual({ count: turn, drawn: true, after: true, log: ['A.onDestroy'], calls: [false, false, true, 'edit', 'none'], late: [], tag: { class: 'app', id: 'host' }, left: 0, live: [] });
            });
        }
    }

    for (const search of [false, true]) {
        for (const trigger of ['B を描く', '捨てる'] as const) {
            test(`前のほうのフックの onDestroy の中で GUI 編集を作ると、その目印とキーの操作が残る (${trigger}、検索は${search ? '開いたまま' : '閉じたまま'})`, async ({ page }) => {
                await page.evaluate(
                    ({ source, other }) => {
                        const { lab, drawn } = window as unknown as RemountWindow;
                        lab.host({ class: 'app' });
                        drawn.A = lab.edit('A', source, {
                            hooks: lab.module('A', (event) => {
                                if (event === 'onDestroy') drawn.C = lab.edit('C', other);
                            }),
                        });
                    },
                    { source: SOURCE, other: OTHER },
                );
                await nodeOf(page, '聞き取り').click();
                if (search) {
                    await page.keyboard.press('ControlOrMeta+f');
                    await expect(page.locator('#host .mdag-search')).toBeVisible();
                }
                if (trigger === '捨てる') await destroy(page, 'A');
                else await draw(page, 'B', 'editor', SOURCE);
                const wanted = { marks: EDITOR_MARKS, layers: 1, inputs: 0, viewports: 1 };
                expect(await stateOf(page)).toEqual(wanted);
                await destroy(page, 'A');
                if (trigger === 'B を描く') await destroy(page, 'B');
                expect(await stateOf(page)).toEqual(wanted);

                await nodeOf(page, 'あ').click();
                await takeLog(page);
                await page.keyboard.press('Delete');
                await expect(nodeOf(page, 'あ')).toHaveCount(0);
                expect((await takeLog(page)).filter((item) => !item.startsWith('C'))).toEqual([]);
                await destroy(page, 'C');
                expect(await page.evaluate(() => (({ lab, liveListeners }) => ({ tag: lab.tag(document.querySelector('#host')!), live: liveListeners() }))(window as unknown as RemountWindow))).toEqual({ tag: { class: 'app', id: 'host' }, live: [] });
            });
        }
    }

    test('モードを替える途中 (名前を決めた onChange、替えたあとの onLayout) で作り直すと、新しいほうのモードの目印は変わらず、前のほうの onModeChange は呼ばれない', async ({ page }) => {
        await page.evaluate(
            ({ source, other }) => {
                const { lab, drawn } = window as unknown as RemountWindow;
                lab.host();
                drawn.A = lab.edit('A', source, { mode: 'switch', onChange: () => void (drawn.B = lab.edit('B', other)) });
                (drawn.A as MarkdagEditor).setMode('edit');
            },
            { source: SOURCE, other: OTHER },
        );
        await nodeOf(page, '聞き取り').click();
        await page.keyboard.press('Enter');
        await page.keyboard.type('決めた名前');
        await takeLog(page);
        await page.evaluate(() => void ((window as unknown as RemountWindow).drawn.A as MarkdagEditor).setMode('view'));
        expect(await stateOf(page)).toEqual({ marks: EDITOR_MARKS, layers: 1, inputs: 0, viewports: 1 });
        expect((await takeLog(page)).filter((item) => item.startsWith('A:'))).not.toContain('A:onModeChange');

        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as RemountWindow;
                const host = lab.host();
                let ready = false;
                const a = lab.edit('A', source, {
                    mode: 'switch',
                    onLayout: () => {
                        if (!ready) return;
                        ready = false;
                        lab.edit('B', other);
                    },
                });
                lab.log.length = 0;
                ready = true;
                a.setMode('edit');
                return { drew: !ready, log: lab.log.filter((item) => item.startsWith('A:')), mode: host.dataset.editorMode, layers: host.querySelectorAll('.mdag-editor').length };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({ drew: true, log: [], mode: 'edit', layers: 1 });
    });

    test('元に戻す途中の onLayout と、線を選んだ onSelectEdge の中で作り直すと、前のほうの onChange と onSelectionChange は呼ばれない', async ({ page }) => {
        // 起きた出来事が name のときに、1 度だけ B を描く
        const drawA = (name: string): Promise<void> =>
            page.evaluate(
                ({ source, other, name }) => {
                    const { lab, drawn } = window as unknown as RemountWindow;
                    lab.host();
                    delete drawn.B;
                    drawn.A = lab.edit('A', source, {
                        hooks: lab.module('A', (event) => {
                            if (event === name && drawn.A && !drawn.B && document.body.dataset.ready === 'yes') drawn.B = lab.edit('B', other);
                        }),
                    });
                },
                { source: SOURCE, other: OTHER, name },
            );
        const setReady = (ready: 'yes' | 'no'): Promise<void> => page.evaluate((ready) => void (document.body.dataset.ready = ready), ready);
        const appLog = async (): Promise<string[]> => (await takeLog(page)).filter((item) => /^A:|^A\.onDestroy$/.test(item));

        await setReady('no');
        await drawA('onLayout');
        await nodeOf(page, '聞き取り').click();
        await page.keyboard.press('Delete');
        await expect(nodeOf(page, '聞き取り')).toHaveCount(0);
        expect(await appLog()).toContain('A:onChange');
        await setReady('yes');
        await page.evaluate(() => void ((window as unknown as RemountWindow).drawn.A as MarkdagEditor).undo());
        // onLayout は、アプリの受け口、フックの順に届く
        expect(await appLog()).toEqual(['A:onLayout', 'A.onDestroy']);
        expect(await stateOf(page)).toEqual({ marks: EDITOR_MARKS, layers: 1, inputs: 0, viewports: 1 });

        await setReady('no');
        await drawA('onSelectEdge');
        await takeLog(page);
        await setReady('yes');
        const at = await page.evaluate(() => {
            const path = document.querySelector<SVGPathElement>('#host .mdag-edge-hit')!;
            const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
            return { x, y };
        });
        await page.mouse.click(at.x, at.y);
        expect(await page.evaluate(() => 'B' in (window as unknown as RemountWindow).drawn)).toBe(true);
        expect(await appLog()).toEqual(['A.onDestroy']);
    });

    test('名前を決めた onChange の中で作り直し、アプリがほかの欄にフォーカスを置いたら、前のほうはフォーカスを動かさない', async ({ page }) => {
        await page.evaluate(
            ({ source, other }) => {
                const { lab, drawn } = window as unknown as RemountWindow;
                const field = document.createElement('input');
                field.id = 'field';
                lab.host().after(field);
                drawn.A = lab.edit('A', source, {
                    onChange: () => {
                        drawn.B = lab.edit('B', other);
                        field.focus();
                    },
                });
            },
            { source: SOURCE, other: OTHER },
        );
        await nodeOf(page, '聞き取り').click();
        await page.keyboard.press('Enter');
        await page.keyboard.type('決めた名前');
        await page.keyboard.press('Enter');
        await expect.poll(() => page.evaluate(() => 'B' in (window as unknown as RemountWindow).drawn)).toBe(true);
        expect(await page.evaluate(() => document.activeElement?.id)).toBe('field');
        expect(await stateOf(page)).toEqual({ marks: EDITOR_MARKS, layers: 1, inputs: 0, viewports: 1 });
    });
});

test('片付くときは、アプリの受け口が止まり、編集の目印が外れてから、フックの onDestroy が呼ばれる', async ({ page }) => {
    for (const trigger of ['捨てる', '描き直す'] as const) {
        const seen = await page.evaluate(
            ({ source, other, trigger }) => {
                const { lab } = window as unknown as RemountWindow;
                const host = lab.host();
                let at: object | null = null;
                const a: MarkdagEditor = lab.edit('A', source, {
                    hooks: lab.module('A', (event) => {
                        if (event !== 'onDestroy') return;
                        const { view } = a;
                        view.setTransform({ x: 1, y: 2, k: 1 });
                        at = { marks: ['data-editor-mode', 'data-editor-tool', 'tabindex'].filter((name) => host.hasAttribute(name)), layers: host.querySelectorAll('.mdag-editor').length, nodes: view.getDocument()?.parsed.nodes.length, switched: a.setMode('view') };
                    }),
                });
                lab.log.length = 0;
                if (trigger === '捨てる') a.destroy();
                else lab.edit('B', other);
                return { at, log: lab.log.filter((item) => item.startsWith('A')) };
            },
            { source: SOURCE, other: OTHER, trigger },
        );
        expect(seen, trigger).toEqual({ at: { marks: [], layers: 0, nodes: 8, switched: false }, log: ['A.onDestroy'] });
    }
});
