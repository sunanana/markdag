// 図を作る途中の例外。例外は呼んだ側にそのまま届き、作りかけた図もリスナーも残らず、同じ要素に続けて描けることを、
// ビルドした配布物で確かめる (先に npm run build)
import { expect, test } from '@playwright/test';
import type { MarkdagDiagram, StandaloneDiagram } from '../src/core';
import type { MarkdagEditor } from '../src/editor';
import { openLab, OTHER, requireDist, SOURCE, type Attributes, type LabWindow } from './teardown-probe';

test.beforeAll(requireDist);

// 描く前の要素
const TAGS: Attributes[] = [{}, { class: 'app', style: 'color: red' }];
// 例外を出す所。turn は onLayout の何回目か (GUI 編集のモードで開くと、初めのモードを反映するときにもう 1 度配置する)
const THROWS = [
    { kind: 'render', turn: 1 },
    { kind: 'mountEditor', turn: 1 },
    { kind: 'mountEditor', turn: 2 },
] as const;

for (const { kind, turn } of THROWS) {
    test(`${kind} の ${turn} 回目の onLayout が例外を投げると、同じ例外が届き、何も残らず、続けて描ける`, async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ kind, turn, source, tags }) => {
                const { lab, liveListeners } = window as unknown as LabWindow;
                return tags.map((attributes) => {
                    const host = lab.host(attributes);
                    const before = JSON.stringify([lab.state(host), lab.emptied(host)]);
                    const thrown = new Error('アプリの受け口の例外');
                    let count = 0;
                    const onLayout = (): void => {
                        if (++count === turn) throw thrown;
                    };
                    lab.log.length = 0;
                    let caught: unknown = null;
                    try {
                        if (kind === 'render') lab.draw('A', source, { onLayout });
                        else lab.edit('A', source, { onLayout });
                    } catch (error) {
                        caught = error;
                    }
                    const failed = { same: caught === thrown, tag: JSON.stringify([lab.state(host), lab.emptied(host)]) === before, left: host.childNodes.length, live: liveListeners(), ends: lab.log.filter((item) => item === 'A.onDestroy').length };
                    const next: MarkdagDiagram | MarkdagEditor = kind === 'render' ? lab.draw('B', source) : lab.edit('B', source);
                    const nodes = host.querySelectorAll('.mdag-node').length;
                    next.destroy();
                    return { failed, nodes, tag: JSON.stringify([lab.state(host), lab.emptied(host)]) === before, live: liveListeners() };
                });
            },
            { kind, turn, source: SOURCE, tags: TAGS },
        );
        const clean = { failed: { same: true, tag: true, left: 0, live: [], ends: 1 }, nodes: 8, tag: true, live: [] };
        expect(seen).toEqual(TAGS.map(() => clean));
    });
}

test('mountStandalone が描いたあとの復元で例外を出すと、その例外が届き、何も残らず、続けて描ける', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        async ({ source, tags }) => {
            const { lab, liveListeners } = window as unknown as LabWindow;
            const results: object[] = [];
            for (const attributes of tags) {
                const host = lab.host(attributes);
                const before = JSON.stringify([lab.state(host), lab.emptied(host)]);
                // 型の外の値。閉じている枝の復元で例外になる
                const caught: unknown = await lab.core.mountStandalone(host, { source, state: { folded: 5 as unknown as number[] } }).then(
                    () => null,
                    (error: unknown) => error,
                );
                const failed = { error: caught instanceof TypeError, tag: JSON.stringify([lab.state(host), lab.emptied(host)]) === before, left: host.childNodes.length, live: liveListeners() };
                const next: StandaloneDiagram = await lab.core.mountStandalone(host, { source });
                const nodes = host.querySelectorAll('.mdag-node').length;
                next.destroy();
                results.push({ failed, nodes, tag: JSON.stringify([lab.state(host), lab.emptied(host)]) === before, live: liveListeners() });
            }
            return results;
        },
        { source: SOURCE, tags: TAGS },
    );
    expect(seen).toEqual(TAGS.map(() => ({ failed: { error: true, tag: true, left: 0, live: [] }, nodes: 8, tag: true, live: [] })));
});

test('wasm を読み込む前に描くと、WasmNotReadyError が届き、何も残らず、フックの onDestroy は呼ばれない。読み込んだあとは描ける', async ({ page }) => {
    await openLab(page, { init: false });
    const seen = await page.evaluate(
        async ({ source, tags }) => {
            const { lab, liveListeners } = window as unknown as LabWindow;
            const kinds = {
                render: async () => lab.draw('A', source),
                mountEditor: async () => lab.edit('A', source),
                mountStandalone: async () => lab.core.mountStandalone(document.querySelector<HTMLElement>('#host')!, { source }),
            };
            const run = async (): Promise<string[]> => {
                const lines: string[] = [];
                for (const [kind, make] of Object.entries(kinds)) {
                    for (const attributes of tags) {
                        const host = lab.host(attributes);
                        const before = JSON.stringify([lab.state(host), lab.emptied(host)]);
                        lab.log.length = 0;
                        const result = await make().then(
                            (diagram) => {
                                const nodes = host.querySelectorAll('.mdag-node').length;
                                diagram.destroy();
                                return `${nodes} nodes`;
                            },
                            (error: unknown) => (error instanceof Error ? error.name : String(error)),
                        );
                        const ends = lab.log.filter((item) => item === 'A.onDestroy').length;
                        lines.push(`${kind}: ${result}、要素${JSON.stringify([lab.state(host), lab.emptied(host)]) === before ? '元のまま' : `が変わった ${JSON.stringify([lab.state(host), lab.emptied(host)])}`}、中身 ${host.childNodes.length}、リスナー ${liveListeners().length}、onDestroy ${ends}`);
                    }
                }
                return lines;
            };
            const early = await run();
            await lab.core.init('/dist/markdag.wasm');
            return { early, ready: await run() };
        },
        { source: SOURCE, tags: TAGS },
    );
    const lines = (result: string, ends: (kind: string) => number): string[] =>
        ['render', 'mountEditor', 'mountStandalone'].flatMap((kind) => TAGS.map(() => `${kind}: ${result}、要素元のまま、中身 0、リスナー 0、onDestroy ${ends(kind)}`));
    expect(seen.early).toEqual(lines('WasmNotReadyError', () => 0));
    expect(seen.ready).toEqual(lines('8 nodes', (kind) => (kind === 'mountStandalone' ? 0 : 1)));
});

test('生きている図のある要素で、描き直す途中に例外が出ると、前の図は片付いていて、要素は元のまま。続けて描ける', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        ({ source, other }) => {
            const { lab, liveListeners } = window as unknown as LabWindow;
            const host = lab.host({ class: 'app' });
            const a = lab.draw('A', source, { theme: 'dark' });
            const errors: string[] = [];
            for (const make of [lab.draw, lab.edit]) {
                try {
                    make('B', other, {
                        onLayout: () => {
                            throw new Error('B の例外');
                        },
                    });
                } catch (error) {
                    errors.push(String(error));
                }
            }
            const failed = { tag: lab.tag(host), left: host.childNodes.length, live: liveListeners(), ends: lab.log.filter((item) => item.endsWith('.onDestroy')) };
            const c = lab.edit('C', other);
            a.destroy();
            const drawn = { nodes: host.querySelectorAll('.mdag-node').length, mode: host.dataset.editorMode };
            c.destroy();
            return { errors, failed, drawn, tag: lab.tag(host), live: liveListeners() };
        },
        { source: SOURCE, other: OTHER },
    );
    expect(seen).toEqual({
        errors: ['Error: B の例外', 'Error: B の例外'],
        failed: { tag: { class: 'app', id: 'host' }, left: 0, live: [], ends: ['A.onDestroy', 'B.onDestroy', 'B.onDestroy'] },
        drawn: { nodes: 4, mode: 'edit' },
        tag: { class: 'app', id: 'host' },
        live: [],
    });
});

test('図の要素を用意する所で例外が出ると、要素には触れず、生きている図はそのまま使える', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        ({ source, other }) => {
            const { lab, liveListeners } = window as unknown as LabWindow;
            const host = lab.host({ class: 'app' });
            const a = lab.edit('A', source);
            const look = (): string => JSON.stringify([lab.tag(host), liveListeners(), host.querySelectorAll('.mdag-node').length, host.querySelectorAll('.mdag-editor').length]);
            const before = look();
            lab.log.length = 0;
            const Original = window.ResizeObserver;
            const results: string[] = [];
            // 監視は 2 つ作る (重ね置きの測り直しと、大きさの変化)。どちらで失敗しても同じ
            for (const at of [1, 2]) {
                for (const make of [lab.draw, lab.edit]) {
                    let count = 0;
                    window.ResizeObserver = class extends Original {
                        constructor(callback: ResizeObserverCallback) {
                            super(callback);
                            if (++count === at) throw new Error(`${at} つ目の監視を作れない`);
                        }
                    };
                    try {
                        make('B', other);
                        results.push('描けた');
                    } catch (error) {
                        results.push(`${String(error)} ${look() === before ? '前のまま' : look()}`);
                    }
                    window.ResizeObserver = Original;
                }
            }
            const log = lab.log.slice();
            a.setSource(other);
            const updated = host.querySelectorAll('.mdag-node').length;
            a.destroy();
            return { results, log, updated, tag: lab.tag(host), live: liveListeners() };
        },
        { source: SOURCE, other: OTHER },
    );
    const line = (at: number): string => `Error: ${at} つ目の監視を作れない 前のまま`;
    expect(seen).toEqual({ results: [line(1), line(1), line(2), line(2)], log: [], updated: 4, tag: { class: 'app', id: 'host' }, live: [] });
});

test('例外のあとにロゴと予約したものが届いても、何も起きない', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    await openLab(page);
    const seen = await page.evaluate(
        async ({ source }) => {
            const { lab } = window as unknown as LabWindow;
            const host = lab.host();
            const icons = source.replace('markdag:\n', 'markdag:\n    icons:\n        a: x:a\n        b: x:b\n').replace('- 聞き取り', '- :a: 聞き取り :b:');
            const settle: Array<() => void> = [];
            let caught = '';
            try {
                lab.draw('A', icons, {
                    animate: true,
                    onLayout: () => {
                        throw new Error('アプリの受け口の例外');
                    },
                    resolveIcon: (ref) =>
                        new Promise((done, fail) => settle.push(() => (ref === 'x:a' ? done('<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>') : fail(new Error('届かない'))))),
                });
            } catch (error) {
                caught = String(error);
            }
            lab.log.length = 0;
            const waiting = settle.length;
            for (const run of settle) run();
            await lab.sleep(400);
            return { caught, waiting, log: lab.log, left: host.childNodes.length, tag: lab.tag(host) };
        },
        { source: SOURCE },
    );
    expect(seen).toEqual({ caught: 'Error: アプリの受け口の例外', waiting: 2, log: [], left: 0, tag: { id: 'host' } });
    expect(pageErrors).toEqual([]);
});

test('作る途中の例外のあとの片付けでも例外が出ると、届くのは作る途中のほうで、片付けのほうは console.error に出る', async ({ page }) => {
    const logged: string[] = [];
    page.on('console', (message) => {
        if (message.type() === 'error') logged.push(message.text());
    });
    await openLab(page);
    const seen = await page.evaluate(
        async ({ source }) => {
            const { lab, liveListeners } = window as unknown as LabWindow;
            const { disconnect } = ResizeObserver.prototype;
            // 作る途中の例外を出し、そのあとの片付け (監視を外す所) でも例外が出るようにする
            const fail = (): never => {
                ResizeObserver.prototype.disconnect = function () {
                    disconnect.call(this);
                    throw new Error('片付けの例外');
                };
                throw new Error('作る途中の例外');
            };
            const results: object[] = [];
            const makes: Array<() => Promise<unknown>> = [
                async () => lab.draw('A', source, { onLayout: fail }),
                async () => {
                    let count = 0;
                    return lab.edit('A', source, {
                        onLayout: () => {
                            if (++count === 2) fail();
                        },
                    });
                },
                async () => {
                    const folded = { [Symbol.iterator]: fail };
                    return lab.core.mountStandalone(document.querySelector<HTMLElement>('#host')!, { source, state: { folded: folded as unknown as number[] } });
                },
            ];
            for (const make of makes) {
                const host = lab.host({ class: 'app' });
                const caught = await make().then(
                    () => '描けた',
                    (error: unknown) => String(error),
                );
                ResizeObserver.prototype.disconnect = disconnect;
                results.push({ caught, tag: lab.tag(host), left: host.childNodes.length, live: liveListeners() });
            }
            return results;
        },
        { source: SOURCE },
    );
    const clean = { caught: 'Error: 作る途中の例外', tag: { class: 'app', id: 'host' }, left: 0, live: [] };
    expect(seen).toEqual([clean, clean, clean]);
    expect(logged.filter((text) => text.includes('markdag: 作りかけた図の片付けに失敗しました'))).toHaveLength(3);
});
