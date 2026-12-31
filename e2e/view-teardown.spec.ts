// 図の片付け。捨てたあとに図を置いた要素が描く前の形に戻ること、同じ要素に描き直すと前の図が片付くこと、
// 片付いた図が新しい図に触らず、何も知らせないことを、ビルドした配布物で確かめる (先に npm run build)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Route } from '@playwright/test';
import type { MarkdagDiagram, MarkdagView, RenderOptions } from '../src/core';
import type { Harness } from './harness';
import { openLab, OTHER, requireDist, SOURCE, type Attributes, type LabWindow } from './teardown-probe';

test.beforeAll(requireDist);

const KINDS = ['render', 'mountEditor', 'mountStandalone'] as const;
// 描く前の要素
const TAGS: Attributes[] = [{}, { class: 'app markdag' }, { style: 'height: 300px; color: red' }, { style: 'height: 0px !important' }, { 'data-details': 'x' }, { class: ' app  main ', style: 'color:red' }, { class: 'markdag-dark  app' }, { class: '', style: '' }];
const STATES = ['そのまま', '暗いテーマ', '線を選んだまま', '代わりの絵のまま', 'GUI 編集の操作のまま'] as const;

test.describe('捨てたあとの要素', () => {
    for (const kind of KINDS) {
        test(`${kind} で描いて捨てると、要素の class とスタイルの値と高さとほかの属性が、描く前と同じ`, async ({ page }) => {
            await openLab(page);
            const { wrong, checked } = await page.evaluate(
                async ({ kind, tags, states, source }) => {
                    const { lab } = window as unknown as LabWindow;
                    const wrong: string[] = [];
                    let checked = 0;
                    for (const attributes of tags) {
                        for (const state of states) {
                            const host = lab.host(attributes);
                            const before = JSON.stringify(lab.state(host));
                            const at = `${JSON.stringify(attributes)} ${state}`;
                            const diagram =
                                kind === 'render'
                                    ? lab.core.render(host, source, { animate: false })
                                    : kind === 'mountEditor'
                                      ? lab.editor.mountEditor(host, source, { animate: false, mode: 'edit' })
                                      : await lab.core.mountStandalone(host, { source });
                            const { view } = diagram;
                            const marks: Record<(typeof states)[number], { act: () => void; shown: () => boolean }> = {
                                そのまま: { act: () => undefined, shown: () => host.classList.contains('markdag') && host.clientHeight > 0 },
                                暗いテーマ: { act: () => view.setOptions({ theme: 'dark' }), shown: () => host.classList.contains('markdag-dark') },
                                線を選んだまま: { act: () => view.selectEdge(lab.edgeKey(view)), shown: () => host.hasAttribute('data-edge-selected') },
                                代わりの絵のまま: {
                                    act: () => {
                                        view.setTransform({ x: 0, y: 0, k: 0.2 });
                                        view.zoomBy(0.9, { x: 50, y: 50 });
                                    },
                                    shown: () => host.hasAttribute('data-lod'),
                                },
                                'GUI 編集の操作のまま': {
                                    act: () => view.setOptions({ interaction: 'edit', dragToPan: 'both' }),
                                    shown: () => host.dataset.interaction === 'edit' && host.dataset.dragToPan === 'both',
                                },
                            };
                            marks[state].act();
                            if (!marks[state].shown()) wrong.push(`${at}: 目印が付いていない`);
                            diagram.destroy();
                            const after = JSON.stringify(lab.state(host));
                            if (after !== before) wrong.push(`${at}: ${before} → ${after}`);
                            if (lab.emptied(host).length > 0) wrong.push(`${at}: 空の属性が残っている ${lab.emptied(host).join()}`);
                            if (host.childNodes.length > 0) wrong.push(`${at}: 中身が残っている`);
                            checked += 1;
                        }
                    }
                    return { wrong, checked };
                },
                { kind, tags: TAGS, states: [...STATES], source: SOURCE },
            );
            expect(wrong).toEqual([]);
            expect(checked).toBe(TAGS.length * STATES.length);
        });
    }

    test('使う側が描いたあとに変えた高さと class と属性は、捨てても残る', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                const first = lab.host();
                const alone = lab.draw('A', source);
                const given = first.style.height;
                first.style.height = '222px';
                first.classList.add('mine');
                first.dataset.tags = 'mine';
                alone.destroy();
                const one = lab.tag(first);

                // 描き直しをまたいでも、使う側の高さのほうが残る
                const second = lab.host();
                lab.draw('A', source);
                second.style.height = '222px';
                lab.draw('B', source).destroy();
                const two = lab.tag(second);

                // 使う側が何も変えていなければ、2 枚目を捨てたときに 1 枚目が付けた高さも戻る
                const third = lab.host();
                lab.draw('A', source);
                const kept = lab.draw('B', source);
                const height = third.clientHeight;
                kept.destroy();
                const three = lab.tag(third);

                // 使う側が見えない高さに替え、2 枚目がまた高さを付けたときは、使う側の高さに戻る
                const fourth = lab.host();
                lab.draw('A', source);
                fourth.style.height = '0px';
                const last = lab.draw('B', source);
                const again = fourth.style.height;
                last.destroy();
                return { given, one, two, height, three, again, four: lab.tag(fourth) };
            },
            { source: SOURCE },
        );
        expect(seen).toEqual({
            given: '480px',
            one: { class: 'mine', 'data-tags': 'mine', id: 'host', style: 'height: 222px;' },
            two: { id: 'host', style: 'height: 222px;' },
            height: 480,
            three: { id: 'host' },
            again: '480px',
            four: { id: 'host', style: 'height: 0px;' },
        });
    });

    test('使う側が class を足したあとに捨てると、足した class と、描く前の class が残る', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                const after = (given: string, change: (host: HTMLElement) => void): string[] => {
                    const host = lab.host({ class: given });
                    const diagram = lab.draw('A', source);
                    change(host);
                    diagram.destroy();
                    return lab.state(host).classes;
                };
                return {
                    足す: after('markdag-dark  app', (host) => host.classList.add('mine')),
                    書き換える: after('app', (host) => host.setAttribute('class', 'mine  own')),
                    // 改行しない空白は class の区切りではなく、名前の一部
                    名前を分ける: after('mine\u00a0own', (host) => {
                        host.classList.remove('mine\u00a0own');
                        host.classList.add('mine', 'own');
                    }),
                    名前はそのまま: after('  mine\u00a0own\tapp', () => undefined),
                };
            },
            { source: SOURCE },
        );
        expect(seen).toEqual({ 足す: ['app', 'markdag-dark', 'mine'], 書き換える: ['mine', 'own'], 名前を分ける: ['mine', 'own'], 名前はそのまま: ['app', 'mine\u00a0own'] });
    });

    test('使う側が先に書いた値と同じ値を markdag が書いたあとは、その値を markdag のものとして戻し、使う側があとから書いた値は残す', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                // 使う側が書いた値と同じ値を、あとから markdag が書く
                const same = lab.host();
                const first = lab.draw('A', source, { interaction: 'edit' });
                first.view.setOptions({ interaction: 'view' });
                same.setAttribute('data-interaction', 'edit');
                first.view.setOptions({ interaction: 'edit' });
                first.destroy();
                const rewritten = lab.tag(same);
                // markdag が外したあとに、使う側が書く
                const own = lab.host();
                const second = lab.draw('B', source, { interaction: 'edit' });
                own.removeAttribute('data-interaction');
                second.view.setOptions({ interaction: 'view' });
                own.setAttribute('data-interaction', 'edit');
                second.destroy();
                return { rewritten, kept: lab.tag(own) };
            },
            { source: SOURCE },
        );
        expect(seen).toEqual({ rewritten: { id: 'host' }, kept: { 'data-interaction': 'edit', id: 'host' } });
    });

    test('MarkdagView だけで描いた図には高さを付けない', async ({ page }) => {
        await openLab(page);
        const heights = await page.evaluate(
            ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                const host = lab.host();
                const view = new lab.core.MarkdagView(host);
                const parsed = lab.core.parseDocument(source);
                view.setDocument(parsed, lab.core.buildModel(parsed.nodes, parsed.frontmatter, source));
                const drawn = host.style.height;
                view.destroy();
                return { drawn, tag: lab.tag(host) };
            },
            { source: SOURCE },
        );
        expect(heights).toEqual({ drawn: '', tag: { id: 'host' } });
    });
});

test.describe('同じ要素への描き直し', () => {
    test('前の図は描き直したときに片付き、あとで捨てても操作しても、新しい図に触らず何も知らせない', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as LabWindow;
                const host = lab.host({ class: 'app' });
                const a = lab.draw('A', source);
                const key = lab.edgeKey(a.view);
                lab.log.length = 0;
                const b = lab.draw('B', source);
                const atRedraw = lab.log.filter((item) => item.startsWith('A.'));
                lab.log.length = 0;

                const before = JSON.stringify({ tag: lab.tag(host), nodes: host.querySelectorAll('.mdag-node').length, viewports: host.querySelectorAll('.mdag-viewport').length });
                const { diagnostics } = a;
                a.view.selectEdge(key);
                a.view.setOptions({ theme: 'dark', interaction: 'edit', dragToPan: 'both', details: 'always' });
                a.view.setTransform({ x: 0, y: 0, k: 0.2 });
                a.view.zoomBy(0.9, { x: 50, y: 50 });
                a.view.setFolded([2]);
                a.view.expandAll();
                const updated = a.update(other);
                const toggled = a.toggleTasks([7]);
                a.view.setIconSvg('a:b', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>');
                a.view.attachOverlay(document.createElement('div'), { target: { node: 1 }, place: 'top' });
                a.destroy();
                a.view.destroy();
                const after = JSON.stringify({ tag: lab.tag(host), nodes: host.querySelectorAll('.mdag-node').length, viewports: host.querySelectorAll('.mdag-viewport').length });
                const quiet = [...lab.log];

                // 新しい図は動いたまま (線を選ぶと 1 回、枝を閉じてその線がなくなると、もう 1 回届く)
                b.view.selectEdge(lab.edgeKey(b.view));
                const selected = host.hasAttribute('data-edge-selected');
                host.querySelector('.mdag-fold')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                const folded = b.view.getFolded().length;
                const working = lab.log.filter((item) => item === 'B.onFoldChange' || item === 'B.onSelectEdge');
                b.destroy();
                return { atRedraw, before, after, quiet, sameDiagnostics: updated === diagnostics, sameSource: a.source === source, toggled, folded, selected, working, tag: lab.tag(host), left: host.childNodes.length };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen.atRedraw).toEqual(['A.onDestroy']);
        expect(seen.after).toBe(seen.before);
        expect(JSON.parse(seen.before)).toMatchObject({ nodes: 8, viewports: 1 });
        expect(seen.quiet).toEqual([]);
        expect(seen).toMatchObject({ sameDiagnostics: true, sameSource: true, toggled: false, folded: 1, selected: true, working: ['B.onSelectEdge', 'B.onSelectEdge', 'B.onFoldChange'], tag: { class: 'app', id: 'host' }, left: 0 });
    });

    test('20 回描き直しても、リスナーは 1 枚分で、最後の 1 枚を捨てると何も残らない', async ({ page, browserName }) => {
        await openLab(page);
        const { one, many } = await page.evaluate(
            async ({ source }) => {
                const target = window as unknown as LabWindow & { last: MarkdagDiagram | null; views: WeakRef<object>[] };
                const { lab } = target;
                const host = lab.host();
                target.views = [];
                const draw = async (): Promise<string[]> => {
                    target.last = lab.draw('A', source);
                    await lab.frames();
                    host.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 5, bubbles: true }));
                    return target.liveListeners();
                };
                const one = await draw();
                for (let round = 0; round < 19; round++) {
                    target.views.push(new WeakRef(target.last!.view));
                    await draw();
                }
                return { one, many: target.liveListeners() };
            },
            { source: SOURCE },
        );
        expect(one).toEqual(expect.arrayContaining(['document keydown', 'host pointermove']));
        expect(many).toEqual(one);
        if (browserName === 'chromium') {
            // 集める時機はずれるので、0 になるか上限の回数になるまで、間を置いて集め直す
            let left = 19;
            for (let attempt = 0; attempt < 10 && left > 0; attempt++) {
                await page.waitForTimeout(200);
                await page.requestGC();
                left = await page.evaluate(() => (window as unknown as { views: WeakRef<object>[] }).views.filter((view) => view.deref()).length);
            }
            expect(left).toBe(0);
        }
        await page.evaluate(() => (window as unknown as { last: MarkdagDiagram }).last.destroy());
        await expect.poll(() => page.evaluate(() => (window as unknown as LabWindow).liveListeners())).toEqual([]);
    });

    test('検索を閉じたときに付いた tabindex は片付き、アプリが替えた tabindex は、描き直しても捨てても残る', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as LabWindow;
                const run = (change: (host: HTMLElement) => void, end: (first: MarkdagDiagram) => void): Array<string | null> => {
                    const host = lab.host({ style: 'height: 500px' });
                    const first = lab.core.render(host, source, { animate: false });
                    const search = lab.core.attachSearch(first.view);
                    search.open();
                    search.close();
                    const lent = host.getAttribute('tabindex');
                    change(host);
                    end(first);
                    return [lent, host.getAttribute('tabindex'), host.getAttribute('data-search-focus')];
                };
                const ends: Record<string, (first: MarkdagDiagram) => void> = {
                    描き直す: () => void lab.core.render(document.querySelector<HTMLElement>('#host')!, other, { animate: false }),
                    捨てる: (first) => first.destroy(),
                };
                return Object.fromEntries(Object.entries(ends).map(([name, end]) => [name, { 替えない: run(() => undefined, end), 替える: run((host) => void (host.tabIndex = 0), end) }]));
            },
            { source: SOURCE, other: OTHER },
        );
        const wanted = { 替えない: ['-1', null, null], 替える: ['-1', '0', null] };
        expect(seen).toEqual({ 描き直す: wanted, 捨てる: wanted });
    });

    test('高さのない要素に描き直しても、ページのスクロールの位置が動かない', async ({ page }) => {
        await openLab(page);
        const { before, after } = await page.evaluate(
            async ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                const host = lab.host();
                for (const place of ['before', 'after'] as const) {
                    const spacer = document.createElement('div');
                    spacer.style.height = '700px';
                    host[place](spacer);
                }
                lab.draw('A', source);
                window.scrollTo(0, 10_000);
                await lab.frames();
                const before = window.scrollY;
                lab.draw('B', source);
                await lab.frames();
                return { before, after: window.scrollY };
            },
            { source: SOURCE },
        );
        expect(before).toBeGreaterThan(900);
        expect(after).toBe(before);
    });

    test('前の図のロゴが描き直しのあとに届いても、前の図は何も知らせない', async ({ page }) => {
        await openLab(page);
        const log = await page.evaluate(
            async ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                lab.host();
                const icons = source.replace('markdag:\n', 'markdag:\n    icons:\n        a: x:a\n        b: x:b\n').replace('- 聞き取り', '- :a: 聞き取り :b:');
                const settle: Array<() => void> = [];
                const a = lab.draw('A', icons, {
                    resolveIcon: (ref) =>
                        new Promise((done, fail) => settle.push(() => (ref === 'x:a' ? done('<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>') : fail(new Error('届かない'))))),
                });
                a.view.addHooks({ onIconSvg: () => void lab.log.push('A.onIconSvg') });
                lab.draw('B', source);
                lab.log.length = 0;
                const waiting = settle.length;
                for (const run of settle) run();
                await lab.sleep(50);
                return { waiting, log: lab.log };
            },
            { source: SOURCE },
        );
        expect(log).toEqual({ waiting: 2, log: [] });
    });
});

// 飾りのライブラリは既定の入口だけが読むので、ソースの入口の土台で見る。CDN への要求は差し替え、放すまで待たせる
// 属性の変化を見張るカスタム要素では、class と属性を 1 つ書くたびにアプリのコードが動く。その全部の所で、同じ要素に別の図を描く
test('class と属性と高さを書くどの途中で同じ要素に描かれても、あとの図だけが残り、捨てると要素が描く前に戻る', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        ({ source, other }) => {
            const { lab } = window as unknown as LabWindow;
            let onWrite: (() => void) | null = null;
            customElements.define(
                'app-watcher',
                class extends HTMLElement {
                    static observedAttributes = ['class', 'style', 'data-details', 'data-tags', 'data-edge-selected', 'data-interaction', 'data-drag-to-pan'];
                    attributeChangedCallback(): void {
                        onWrite?.();
                    }
                },
            );
            const draw = (host: HTMLElement, text: string, options: RenderOptions = {}): MarkdagDiagram => lab.core.render(host, text, { animate: false, ...options });
            // 途中で描く図のテーマは、描いてある図と変える
            const actions: Record<string, { theme: 'light' | 'dark'; act: (host: HTMLElement, first: MarkdagDiagram | null) => void }> = {
                初めて描く: { theme: 'light', act: (host) => void draw(host, source, { theme: 'dark' }) },
                描き直す: { theme: 'light', act: (host) => void draw(host, source, { theme: 'dark' }) },
                暗いテーマにする: { theme: 'light', act: (_, first) => first!.view.setOptions({ theme: 'dark' }) },
                明るいテーマに戻す: { theme: 'dark', act: (_, first) => first!.view.setOptions({ theme: 'light' }) },
                編集の操作にする: { theme: 'dark', act: (_, first) => first!.view.setOptions({ interaction: 'edit', dragToPan: 'both' }) },
                線を選ぶ: { theme: 'dark', act: (_, first) => first!.view.selectEdge(lab.edgeKey(first!.view)) },
                捨てる: { theme: 'light', act: (_, first) => first!.destroy() },
            };
            const wrong: string[] = [];
            const turns: Record<string, number> = {};
            for (const [name, { theme, act }] of Object.entries(actions)) {
                // 途中で描いた図は、テーマを替えてから捨てる場合と、描いたまま捨てる場合を見る (替えると、控えが新しくなる)
                for (const [attributes, changes] of [
                    [{}, true],
                    [{}, false],
                    [{ class: 'app  main', style: 'color:red' }, true],
                    [{ class: 'app  main', style: 'color:red' }, false],
                ] as Array<[Attributes, boolean]>) {
                    for (let turn = 1; ; turn += 1) {
                        const host = document.createElement('app-watcher');
                        host.id = 'host';
                        for (const [key, value] of Object.entries(attributes)) host.setAttribute(key, value);
                        const frame = document.createElement('style');
                        frame.textContent = 'app-watcher { display: block; }';
                        document.body.replaceChildren(frame, host);
                        const before = JSON.stringify(lab.state(host));
                        const first = name === '初めて描く' ? null : draw(host, source, { theme: name === '明るいテーマに戻す' || name === '捨てる' ? 'dark' : 'light' });
                        if (name === '捨てる') first!.view.selectEdge(lab.edgeKey(first!.view));
                        let writes = 0;
                        let last: MarkdagDiagram | null = null;
                        onWrite = () => {
                            writes += 1;
                            if (writes !== turn) return;
                            onWrite = null;
                            last = draw(host, other, { theme });
                        };
                        const at = `${name} ${JSON.stringify(attributes)} ${turn} 回目`;
                        try {
                            act(host, first);
                        } catch (error) {
                            wrong.push(`${at}: ${String(error)}`);
                        }
                        onWrite = null;
                        const drawn = last as MarkdagDiagram | null;
                        if (drawn === null) {
                            turns[name] = turn - 1;
                            break;
                        }
                        const marks = (): string => `${host.classList.contains('markdag')} ${host.classList.contains('markdag-dark')} ${host.querySelectorAll('.mdag-viewport').length} ${host.clientHeight}`;
                        if (marks() !== `true ${theme === 'dark'} 1 480`) wrong.push(`${at}: 描いたあと ${marks()}`);
                        if (host.dataset.interaction !== undefined || host.dataset.edgeSelected !== undefined) wrong.push(`${at}: 前の図の属性が残っている`);
                        if (changes) {
                            drawn.view.setOptions({ theme: theme === 'dark' ? 'light' : 'dark' });
                            if (marks() !== `true ${theme !== 'dark'} 1 480`) wrong.push(`${at}: テーマを替えたあと ${marks()}`);
                        }
                        drawn.destroy();
                        first?.destroy();
                        const after = JSON.stringify(lab.state(host));
                        if (after !== before || lab.emptied(host).length > 0 || host.childNodes.length > 0) wrong.push(`${at}: ${before} → ${after} (中身 ${host.childNodes.length})`);
                    }
                }
            }
            return { wrong, turns };
        },
        { source: SOURCE, other: OTHER },
    );
    expect(seen.wrong).toEqual([]);
    for (const [name, count] of Object.entries(seen.turns)) expect(count, `${name}の途中に描けた回数`).toBeGreaterThan(0);
});

test('markdag が高さを書いた所で、アプリが別の高さに書き替えると、描き直しても捨てても、アプリの高さが残る', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        ({ source, other }) => {
            const { lab } = window as unknown as LabWindow;
            let wanted: string | null = null;
            customElements.define(
                'app-tall',
                class extends HTMLElement {
                    static observedAttributes = ['style'];
                    attributeChangedCallback(): void {
                        if (wanted === null || this.style.height !== '480px') return;
                        this.style.height = wanted;
                    }
                },
            );
            const run = (given: string, height: string | null, work: (host: HTMLElement) => void): Array<string | null> => {
                const host = document.createElement('app-tall');
                host.id = 'host';
                const sheet = document.createElement('style');
                sheet.textContent = 'app-tall { display: block; }';
                document.body.replaceChildren(sheet, host);
                if (given !== '') host.setAttribute('style', given);
                wanted = height;
                work(host);
                wanted = null;
                return [host.getAttribute('style'), host.style.color];
            };
            const once = (host: HTMLElement): void => lab.core.render(host, source, { animate: false }).destroy();
            const twice = (host: HTMLElement): void => {
                lab.core.render(host, source, { animate: false });
                lab.core.render(host, other, { animate: false }).destroy();
            };
            return {
                書き替える: run('', '300px', once),
                書き替えて描き直す: run('', '300px', twice),
                ほかのスタイルと一緒に: run('color:red', '300px', once),
                書き替えない: run('color:red', null, once),
                書き替えずに描き直す: run('', null, twice),
            };
        },
        { source: SOURCE, other: OTHER },
    );
    expect(seen).toEqual({
        書き替える: ['height: 300px;', ''],
        書き替えて描き直す: ['height: 300px;', ''],
        ほかのスタイルと一緒に: ['color: red; height: 300px;', 'red'],
        書き替えない: ['color: red;', 'red'],
        書き替えずに描き直す: [null, ''],
    });
});

test('height と、同じ寸法を決める論理プロパティを一緒に書いた要素は、捨てるとスタイルの値も実際の高さも元に戻る', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        ({ source, other, styles }) => {
            const { lab } = window as unknown as LabWindow;
            return styles.flatMap((style) =>
                [1, 2].map((times) => {
                    const host = lab.host({ style });
                    const before = lab.state(host);
                    let diagram = lab.core.render(host, source, { animate: false });
                    const drawn = host.clientHeight;
                    if (times === 2) diagram = lab.core.render(host, other, { animate: false });
                    diagram.destroy();
                    return { style, before, drawn, after: lab.state(host) };
                }),
            );
        },
        {
            source: SOURCE,
            other: OTHER,
            styles: [
                'height: 77px; block-size: 0px',
                'height: 77px; block-size: 0px;',
                'height:77px;color:red;block-size:0px',
                'height: 77px !important; block-size: 0px !important',
                'block-size: 77px; height: 0px',
                'writing-mode: vertical-rl; height: 77px; inline-size: 0px',
                'writing-mode: vertical-rl; inline-size: 77px; height: 0px;',
            ],
        },
    );
    expect(seen).toHaveLength(14);
    for (const { style, before, drawn, after } of seen) {
        expect(before).toMatchObject({ height: 0 });
        // !important の付いた block-size には、図の書く高さが負ける
        expect(drawn).toBe(style.includes('!important') ? 0 : 480);
        expect(after).toEqual(before);
    }
});

test('描く前に style を 1 つずつ付けた要素は、捨てるとスタイルの値も実際の高さも元に戻る', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        ({ source, other, orders }) => {
            const { lab } = window as unknown as LabWindow;
            return orders.flatMap((order) =>
                [1, 2].map((times) => {
                    const host = lab.host();
                    // ブラウザは、文字から読み直すと !important の宣言の順を変えることがある。1 つずつ付けると、付けた順のまま
                    for (const [name = '', value = '', priority = ''] of order) host.style.setProperty(name, value, priority);
                    const before = lab.state(host);
                    let diagram = lab.core.render(host, source, { animate: false });
                    const drawn = host.clientHeight;
                    if (times === 2) diagram = lab.core.render(host, other, { animate: false });
                    diagram.destroy();
                    return { before, drawn, after: lab.state(host) };
                }),
            );
        },
        {
            source: SOURCE,
            other: OTHER,
            orders: [
                [['color', 'red', 'important'], ['height', '77px'], ['block-size', '0px']],
                [['height', '77px'], ['color', 'red', 'important'], ['block-size', '0px']],
                [['height', '77px'], ['block-size', '0px'], ['color', 'red', 'important']],
                [['height', '77px'], ['block-size', '0px']],
                [['color', 'red', 'important'], ['width', '50%'], ['margin', '0px', 'important']],
                [['writing-mode', 'vertical-rl', 'important'], ['height', '77px'], ['inline-size', '0px']],
            ],
        },
    );
    expect(seen).toHaveLength(12);
    for (const { before, drawn, after } of seen) {
        expect(before).toMatchObject({ height: 0 });
        expect(drawn).toBe(480);
        expect(after).toEqual(before);
    }
});

test.describe('style 属性を禁じたページ', () => {
    test.beforeEach(async ({ page }) => {
        await page.route('**/e2e/editor-harness.html', async (route) => {
            const response = await route.fetch();
            await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "style-src-attr 'none'" } });
        });
        await openLab(page);
    });

    // 描く前の属性の文字 (このページでは効かない) と、そのあとに JavaScript で付けたもの
    const GIVEN: Array<{ text?: string; set?: string[]; again?: string }> = [
        {},
        { text: '' },
        { text: ';' },
        { text: 'height: 77px' },
        { text: 'height: 77px;' },
        { text: 'color:red;height:300px' },
        { set: ['color', 'red'] },
        { set: ['height', '0px'] },
        // JavaScript で付けたあとに、属性の文字を書き替えた
        { set: ['height', '0px'], again: 'height:0px' },
        { set: ['color', 'red'], again: 'width: 5px' },
    ];

    test('効いているスタイルの値も、実際の高さも、描く前に戻る', async ({ page }) => {
        const { blocked, seen } = await page.evaluate(
            ({ source, other, given }) => {
                const { lab } = window as unknown as LabWindow;
                const seen = given.flatMap(({ text, set, again }) =>
                    [1, 2].map((times) => {
                        const host = lab.host(text === undefined ? {} : { style: text });
                        if (set) host.style.setProperty(set[0]!, set[1]!);
                        if (again !== undefined) host.setAttribute('style', again);
                        const before = lab.state(host);
                        let diagram = lab.core.render(host, source, { animate: false });
                        const drawn = host.clientHeight;
                        if (times === 2) diagram = lab.core.render(host, other, { animate: false });
                        diagram.destroy();
                        return { before, drawn, after: lab.state(host), emptied: lab.emptied(host) };
                    }),
                );
                return { blocked: lab.host({ style: 'height: 77px' }).clientHeight, seen };
            },
            { source: SOURCE, other: OTHER, given: GIVEN },
        );
        expect(blocked).toBe(0);
        expect(seen).toHaveLength(GIVEN.length * 2);
        for (const { before, drawn, after, emptied } of seen) {
            expect(before).toMatchObject({ height: 0 });
            expect(drawn).toBe(480);
            expect(after).toEqual(before);
            expect(emptied).toEqual([]);
        }
    });

    test('戻す途中で同じ要素に描かれたら、その図の高さを変えず、その図を捨てると高さが残らない', async ({ page }) => {
        const { wrong, turns } = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as LabWindow;
                let onWrite: (() => void) | null = null;
                customElements.define(
                    'app-watcher',
                    class extends HTMLElement {
                        static observedAttributes = ['style'];
                        attributeChangedCallback(): void {
                            onWrite?.();
                        }
                    },
                );
                const wrong: string[] = [];
                const turns: number[] = [];
                for (const text of [null, 'height: 77px', 'color:red']) {
                    for (let turn = 1; ; turn += 1) {
                        const host = document.createElement('app-watcher');
                        host.id = 'host';
                        if (text !== null) host.setAttribute('style', text);
                        const frame = document.createElement('style');
                        frame.textContent = 'app-watcher { display: block; }';
                        document.body.replaceChildren(frame, host);
                        const first = lab.core.render(host, source, { animate: false });
                        let writes = 0;
                        let last: MarkdagDiagram | null = null;
                        onWrite = () => {
                            writes += 1;
                            if (writes !== turn) return;
                            onWrite = null;
                            last = lab.core.render(host, other, { animate: false });
                        };
                        first.destroy();
                        onWrite = null;
                        const drawn = last as MarkdagDiagram | null;
                        if (drawn === null) {
                            turns.push(turn - 1);
                            break;
                        }
                        const at = `${text} ${turn} 回目`;
                        if (host.clientHeight !== 480) wrong.push(`${at}: 描いたあとの高さ ${host.clientHeight}`);
                        if (host.style.cssText !== 'height: 480px;') wrong.push(`${at}: 描いたあとのスタイル ${host.style.cssText}`);
                        drawn.destroy();
                        if (host.clientHeight !== 0 || host.style.length > 0) wrong.push(`${at}: 捨てたあとの高さ ${host.clientHeight}、スタイル ${host.style.cssText}`);
                    }
                }
                return { wrong, turns };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(wrong).toEqual([]);
        for (const count of turns) expect(count).toBeGreaterThan(0);
    });
});

test('片付いた図に要素を重ねようとしても、何もしない。ほかの図に重ねた要素も奪わない', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        ({ source, other }) => {
            const { lab } = window as unknown as LabWindow;
            lab.host();
            const first = lab.draw('A', source);
            const second = lab.draw('B', other);
            const label = document.createElement('button');
            label.textContent = 'アプリの要素';
            label.style.transform = 'translate(4px, 6px)';
            let asked = 0;
            const late = { target: { node: 2 }, place: 'cover', within: () => ((asked += 1), null) } as const;
            const spare = label.cloneNode(true) as HTMLElement;
            const detachSpare = first.view.attachOverlay(spare, late);
            const untouched = [spare.parentNode === null, spare.getAttribute('style')];
            detachSpare();

            const detach = second.view.attachOverlay(label, { target: { node: 3 }, place: 'cover' });
            const placed = label.getAttribute('style');
            const detachLate = first.view.attachOverlay(label, late);
            detachLate();
            const kept = [label.isConnected, label.getAttribute('style') === placed];
            second.view.panBy(10, 0);
            const follows = label.getAttribute('style') !== placed;
            detach();
            return { untouched, kept, follows, asked, left: [label.isConnected, label.style.transform, spare.getAttribute('style')] };
        },
        { source: SOURCE, other: OTHER },
    );
    expect(seen).toEqual({ untouched: [true, 'transform: translate(4px, 6px);'], kept: [true, true], follows: true, asked: 0, left: [false, 'translate(4px, 6px)', 'transform: translate(4px, 6px);'] });
});

test.describe('飾りのライブラリの読み込みの途中の描き直し', () => {
    const SCRIPT = 'https://cdn.jsdelivr.net/npm/katex@0.16.18/dist/katex.min.js';
    const STUB = 'window.katex = { renderToString: (tex) => `<b class="stub-katex">${tex}</b>` };';

    for (const fails of [false, true]) {
        test(`前の図の読み込みが${fails ? '失敗しても' : '終わっても'}、前の図は描き直さず、フックも呼ばない`, async ({ page }) => {
            let release: () => void = () => undefined;
            const held = new Promise<void>((done) => (release = done));
            await page.route('https://cdn.jsdelivr.net/**', async (route: Route) => {
                if (route.request().url().endsWith('.css')) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
                await held;
                if (fails) return route.abort();
                return route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: STUB });
            });
            await page.goto('/e2e/harness.html');
            await page.waitForFunction(() => 'harness' in window);
            await page.evaluate(
                ({ script, integrity }) => {
                    const target = window as unknown as { harness: Harness; log: string[]; finished: boolean };
                    const { harness } = target;
                    harness.overrideScriptIntegrity(script, integrity);
                    const host = document.querySelector<HTMLElement>('#a')!;
                    const draw = (name: string, text: string): MarkdagDiagram =>
                        harness.markdag.render(host, text, {
                            onDiagnostic: () => void target.log.push(`${name}.onDiagnostic`),
                            hooks: { transformSource: () => void target.log.push(`${name}.transformSource`), onDocument: () => void target.log.push(`${name}.onDocument`) },
                        });
                    target.log = [];
                    draw('A', '---\nmarkdag: {}\n---\n\n# Root\n\n- Math $a^2$\n');
                    draw('B', '---\nmarkdag: {}\n---\n\n# B\n\n- plain\n');
                    target.log.length = 0;
                    const tag = document.querySelector('script[data-markdag-asset]')!;
                    for (const type of ['load', 'error']) tag.addEventListener(type, () => (target.finished = true));
                },
                { script: SCRIPT, integrity: `sha384-${createHash('sha384').update(STUB).digest('base64')}` },
            );
            release();
            await page.waitForFunction(() => (window as unknown as { finished?: boolean }).finished === true);
            await page.waitForTimeout(100);
            const seen = await page.evaluate(() => ({
                log: (window as unknown as { log: string[] }).log,
                loaded: 'katex' in window,
                nodes: [...document.querySelectorAll('#a .mdag-node .mdag-content')].map((node) => node.textContent),
            }));
            expect(seen).toEqual({ log: [], loaded: !fails, nodes: ['B', 'plain'] });
        });
    }

    test('描く途中で片付いた図のためには、読みに行かない', async ({ page }) => {
        const asked: string[] = [];
        await page.route('https://cdn.jsdelivr.net/**', (route) => {
            const script = route.request().url().endsWith('.js');
            if (script) asked.push(route.request().url());
            return route.fulfill({ status: 200, contentType: script ? 'text/javascript' : 'text/css', headers: { 'access-control-allow-origin': '*' }, body: '' });
        });
        await page.goto('/e2e/harness.html');
        await page.waitForFunction(() => 'harness' in window);
        const seen = await page.evaluate(async () => {
            const { harness } = window as unknown as { harness: Harness };
            const host = document.querySelector<HTMLElement>('#a')!;
            let replaced = false;
            harness.markdag.render(host, '---\nmarkdag: {}\n---\n\n# Root\n\n- Math $a^2$\n', {
                onLayout: () => {
                    if (replaced) return;
                    replaced = true;
                    harness.markdag.render(host, '---\nmarkdag: {}\n---\n\n# B\n\n- plain\n');
                },
            });
            await new Promise((done) => setTimeout(done, 200));
            return {
                nodes: [...host.querySelectorAll('.mdag-node .mdag-content')].map((node) => node.textContent),
                scripts: document.querySelectorAll('script[data-markdag-asset]').length,
            };
        });
        expect(seen).toEqual({ nodes: ['B', 'plain'], scripts: 0 });
        expect(asked).toEqual([]);
    });
});

test.describe('知らせの途中の片付け', () => {
    test('最初の onLayout の中か、捨てるときの onDestroy の中で同じ要素に描くと、あとから描いた図だけが残る', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as LabWindow;
                const look = (host: HTMLElement): object => ({
                    viewports: host.querySelectorAll('.mdag-viewport').length,
                    root: host.querySelector('.mdag-node .mdag-content')?.textContent,
                    theme: host.classList.contains('markdag-dark'),
                    log: [...lab.log],
                });
                // 描いている途中
                const first = lab.host();
                let b: MarkdagDiagram | null = null;
                const a = lab.draw('A', source, {
                    onLayout: () => {
                        if (b) return;
                        lab.log.push('ここから');
                        b = lab.draw('B', other, { theme: 'dark', hooks: undefined });
                        lab.log.push('ここまで');
                    },
                });
                const whileDrawing = look(first);
                a.destroy();
                const afterDestroy = first.querySelectorAll('.mdag-node').length;
                const updated = a.update(source).length + first.querySelectorAll('.mdag-node').length;
                b!.destroy();
                const restored = lab.tag(first);

                // 捨てている途中
                lab.log.length = 0;
                const second = lab.host();
                const c = lab.draw('C', source, { hooks: { onDestroy: () => void lab.draw('D', other, { theme: 'dark', hooks: undefined }) } });
                c.destroy();
                return { whileDrawing, afterDestroy, updated, restored, whileDestroying: look(second), silent: a.source === source };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({
            whileDrawing: { viewports: 1, root: '別の計画', theme: true, log: ['ここから', 'A.onDestroy', 'ここまで'] },
            afterDestroy: 4,
            updated: 4,
            restored: { id: 'host' },
            whileDestroying: { viewports: 1, root: '別の計画', theme: true, log: [] },
            silent: true,
        });
    });

    test('描き直しで片付く図の onDestroy の中で、また別の図を描くと、いちばんあとの図だけが残る', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source, other }) => {
                const target = window as unknown as LabWindow;
                const { lab } = target;
                const host = lab.host({ class: 'app' });
                let c: MarkdagDiagram | null = null;
                lab.draw('A', source, { hooks: { onDestroy: () => void (c = lab.draw('C', other, { theme: 'dark' })) } });
                lab.log.length = 0;
                const b = lab.draw('B', source, { interaction: 'edit' });
                const drawn = { viewports: host.querySelectorAll('.mdag-viewport').length, root: host.querySelector('.mdag-node .mdag-content')?.textContent, tag: lab.tag(host) };
                const log = lab.log.filter((item) => item.startsWith('B.'));
                const silent = { diagnostics: b.update(source).length, toggled: b.toggleTasks([7]) };
                b.destroy();
                const nodes = host.querySelectorAll('.mdag-node').length;
                c!.destroy();
                return { drawn, log, silent, nodes, tag: lab.tag(host), left: host.childNodes.length, listeners: target.liveListeners() };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({
            drawn: { viewports: 1, root: '別の計画', tag: { class: 'app markdag markdag-dark', 'data-details': 'hover', 'data-tag-direction': 'TB', 'data-tags': 'always', id: 'host', style: 'height: 480px;' } },
            log: [],
            silent: { diagnostics: 0, toggled: false },
            nodes: 4,
            tag: { class: 'app', id: 'host' },
            left: 0,
            listeners: [],
        });
    });

    test('描く途中で別の文書に替えると、onDocument は替えた文書の 1 回だけで、最初の描画なら全体が収まっている', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as LabWindow;
                lab.host();
                const straight = lab.draw('A', other);
                const wanted = straight.view.getTransform();
                straight.destroy();
                const titles: unknown[] = [];
                let left = 1;
                const nested = lab.draw('B', source, {
                    hooks: {
                        onLayout: ({ api }) => {
                            if (left-- > 0) api.update(other);
                        },
                        onDocument: ({ doc }) => void titles.push(doc.nodes()[0]?.text),
                    },
                });
                const first = { fits: JSON.stringify(nested.view.getTransform()) === JSON.stringify(wanted), titles: titles.splice(0) };
                nested.view.setTransform({ x: 11, y: 22, k: 0.5 });
                left = 1;
                nested.update(source);
                return { first, second: { at: nested.view.getTransform(), titles } };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({ first: { fits: true, titles: ['別の計画'] }, second: { at: { x: 11, y: 22, k: 0.5 }, titles: ['別の計画'] } });
    });

    // 1 つの出来事を聞く相手: render の受け口、フックのモジュール 2 つ、view に足した受け口 2 つ (この順に呼ばれる)
    for (const action of ['destroy', '描き直し'] as const) {
        test(`受け口の 1 つが onLayout の中で${action === 'destroy' ? '捨てる' : '同じ要素に描く'}と、残りの受け口と、そのあとの知らせは届かない`, async ({ page }) => {
            await openLab(page);
            const wrong = await page.evaluate(
                ({ action, source, other }) => {
                    const { lab } = window as unknown as LabWindow;
                    const wrong: string[] = [];
                    const triggers: Record<string, (diagram: MarkdagDiagram) => unknown> = {
                        開閉: (diagram) => diagram.view.setFolded([2]),
                        差し替え: (diagram) => diagram.update(other),
                        'まとめて進める': (diagram) => diagram.toggleTasks([7, 8]),
                        '印のクリック': () => document.querySelector<HTMLElement>('#host .mdag-node[data-id="7"] .mdag-task-label')!.click(),
                    };
                    for (const actor of ['render', 'm1', 'm2', 'add1', 'add2']) {
                        for (const [trigger, run] of Object.entries(triggers)) {
                            const host = lab.host();
                            let armed = false;
                            let diagram: MarkdagDiagram | null = null;
                            const act = (name: string): void => {
                                if (!armed || name !== actor) return;
                                armed = false;
                                lab.log.push('ここから');
                                if (action === 'destroy') diagram!.destroy();
                                else lab.draw('B', other, { hooks: undefined, onChange: undefined, onDiagnostic: undefined });
                            };
                            const listen = (name: string): { onLayout: () => void; onFoldChange: () => void } => ({
                                onLayout: () => {
                                    lab.log.push(`${name}.onLayout`);
                                    act(name);
                                },
                                onFoldChange: () => void lab.log.push(`${name}.onFoldChange`),
                            });
                            const hook = (name: string) => lab.module(name, (event) => event === 'onLayout' && act(name));
                            diagram = lab.draw('A', source, { ...listen('render'), hooks: [hook('m1'), hook('m2')] });
                            for (const name of ['add1', 'add2']) diagram.view.addHooks({ ...listen(name), onToggleTask: () => void lab.log.push(`${name}.onToggleTask`) });
                            lab.log.length = 0;
                            armed = true;
                            run(diagram);
                            const after = lab.log.slice(lab.log.indexOf('ここから') + 1);
                            if (armed || after.join() !== 'm1.onDestroy,m2.onDestroy') wrong.push(`${actor} ${trigger}: ${armed ? '起きていない' : after.join()}`);
                            const viewports = host.querySelectorAll('.mdag-viewport').length;
                            if (viewports !== (action === 'destroy' ? 0 : 1)) wrong.push(`${actor} ${trigger}: 図が ${viewports} 枚`);
                        }
                    }
                    return wrong;
                },
                { action, source: SOURCE, other: OTHER },
            );
            expect(wrong).toEqual([]);
        });
    }

    // 足した受け口がない図でも、ある図でも同じ
    for (const added of [false, true]) {
        test(`MarkdagView に渡した取りやめを聞く受け口の中で捨てると、その操作をやめる (足した受け口が${added ? 'ある' : 'ない'}図)`, async ({ page }) => {
            await openLab(page);
            const seen = await page.evaluate(
                ({ added, source }) => {
                    const { lab } = window as unknown as LabWindow;
                    const { MarkdagView, buildModel, parseDocument } = lab.core;
                    const parsed = parseDocument(source);
                    const model = buildModel(parsed.nodes, parsed.frontmatter, source);
                    const click = (selector: string): unknown => document.querySelector(`#host ${selector}`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                    const runs = {
                        beforeFold: () => click('.mdag-fold[data-id="2"]'),
                        beforeSelectEdge: () => click('.mdag-edge-hit'),
                        beforeSelectGroup: (view) => view.selectGroup('team'),
                        beforeDetailsShow: () => click('.mdag-note-mark'),
                    } satisfies Record<string, (view: InstanceType<typeof MarkdagView>) => unknown>;
                    return Object.entries(runs).map(([event, run]) => {
                        const log: string[] = [];
                        const listeners = Object.fromEntries(['onFoldChange', 'onSelectEdge', 'onSelectGroup', 'onDetailsShow', 'onLayout', 'onTransform'].map((name) => [name, () => void log.push(name)]));
                        const view = new MarkdagView(lab.host({ style: 'height: 500px' }), {
                            ...listeners,
                            [event]: () => {
                                log.push(event);
                                view.destroy();
                                return true;
                            },
                        });
                        view.setOptions({ animate: false });
                        view.setDocument(parsed, model);
                        if (added) view.addHooks({ onIconSvg: () => undefined });
                        log.length = 0;
                        run(view);
                        const { selectedEdge, selectedGroup } = view as unknown as { selectedEdge: string | null; selectedGroup: string | null };
                        return { event, log, folded: view.getFolded(), edge: selectedEdge, group: selectedGroup };
                    });
                },
                { added, source: SOURCE },
            );
            expect(seen).toEqual(['beforeFold', 'beforeSelectEdge', 'beforeSelectGroup', 'beforeDetailsShow'].map((event) => ({ event, log: [event], folded: [], edge: null, group: null })));
        });
    }

    test('フックの中で捨ててから、取りやめるか例外を投げるか違う型を返しても、捨てたあとに診断も誤りも届かない', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as LabWindow;
                const click = (selector: string): unknown => document.querySelector(`#host ${selector}`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                const runs: Record<string, (diagram: MarkdagDiagram) => unknown> = {
                    beforeUpdate: (diagram) => diagram.update(other),
                    beforeTaskToggle: (diagram) => diagram.toggleTasks([7, 8]),
                    beforeFold: () => click('.mdag-fold[data-id="2"]'),
                    beforeSelectEdge: () => click('.mdag-edge-hit'),
                    beforeSelectGroup: (diagram) => diagram.view.selectGroup('team'),
                    beforeDetailsShow: () => click('.mdag-note-mark'),
                    transformSource: (diagram) => diagram.update(other),
                    decorateNode: (diagram) => diagram.update(other),
                    onLayout: (diagram) => diagram.view.setFolded([2]),
                };
                const wrong: string[] = [];
                for (const [event, run] of Object.entries(runs)) {
                    for (const [way, finish] of Object.entries({
                        取りやめる: (): unknown => false,
                        例外: (): unknown => {
                            throw new Error('捨てたあと');
                        },
                        違う型: (): unknown => 5,
                    })) {
                        lab.host({ style: 'height: 500px' });
                        let armed = false;
                        const diagram: MarkdagDiagram = lab.draw('A', source, {
                            hooks: {
                                onDestroy: () => void lab.log.push('onDestroy'),
                                [event]: () => {
                                    if (!armed) return undefined;
                                    armed = false;
                                    lab.log.push('ここから');
                                    diagram.destroy();
                                    return finish();
                                },
                            },
                            onHookError: (_error, { event }) => void lab.log.push(`onHookError ${event}`),
                        });
                        lab.log.length = 0;
                        armed = true;
                        run(diagram);
                        if (lab.log.join() !== 'ここから,onDestroy') wrong.push(`${event} ${way}: ${lab.log.join()}`);
                    }
                }
                // onDestroy 自身の誤りは、今までどおり届く
                lab.host();
                const last = lab.draw('A', source, {
                    hooks: {
                        onDestroy: () => {
                            throw new Error('片付け');
                        },
                    },
                    onHookError: (_error, { event }) => void lab.log.push(`onHookError ${event}`),
                });
                lab.log.length = 0;
                last.destroy();
                return { wrong, last: lab.log };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({ wrong: [], last: ['onHookError onDestroy', 'A.onDiagnostic hook-failed'] });
    });

    test('タスクを進める確かめの途中で文書が替わると、進めるのをやめ、替えた文書の原文を書き換えない', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(() => {
            const { lab } = window as unknown as LabWindow;
            const first = '---\nmarkdag: {}\n---\n# 計画\n## 章\n- 項目\n## ほか\n- [ ] 買う\n- [ ] 払う\n';
            const next = first.replace('計画', '新しい計画').replace('買う', '消す').replace('払う', 'しまう');
            // 直に差し替えるか、開閉 → 選択がなくなった知らせ → 差し替え、の順に起きるか
            return (['直に', '選択の知らせから'] as const).flatMap((route) =>
                (['印のクリック', 'まとめて進める', '断る', '2 つ目で替える'] as const).map((mode) => {
                    lab.host({ style: 'height: 500px' });
                    const log: string[] = [];
                    let asked = 0;
                    const diagram = lab.core.render(document.querySelector<HTMLElement>('#host')!, first, {
                        animate: false,
                        onChange: () => void log.push('onChange'),
                        onDiagnostic: ({ code }) => void log.push(code),
                        hooks: {
                            beforeTaskToggle: ({ node, api }) => {
                                log.push(`確かめ ${node.text}`);
                                asked += 1;
                                if (asked === (mode === '2 つ目で替える' ? 2 : 1)) {
                                    if (route === '直に') api.update(next);
                                    else api.setFolded([2]);
                                }
                                return mode !== '断る';
                            },
                            onSelectEdge: ({ edge, api }) => {
                                if (!edge) api.update(next);
                            },
                            onTaskToggle: ({ node }) => void log.push(`進めた ${node.text}`),
                            onFoldChange: ({ doc }) => void log.push(`開閉 ${doc.nodes()[0]!.text}`),
                        },
                    });
                    diagram.view.selectEdge('tree:2>3');
                    log.length = 0;
                    let toggled: boolean | null = null;
                    if (mode === '印のクリック') document.querySelector<HTMLElement>('#host .mdag-node[data-id="5"] .mdag-task-label')!.click();
                    else toggled = diagram.toggleTasks([5, 6]);
                    const kept = diagram.source === next;
                    // このあとのフックが読む文書も、替えた文書
                    diagram.view.setFolded([4]);
                    return { route, mode, toggled, kept, log };
                }),
            );
        });
        const logOf = (route: string, mode: string): string[] => {
            const asked = mode === '2 つ目で替える' ? ['確かめ 買う', '確かめ 払う'] : ['確かめ 買う'];
            // 確かめの中の開閉は、差し替えのあとにも残っているので、替えた文書の開閉として届く
            const folded = route === '直に' ? [] : ['開閉 新しい計画'];
            return [...asked, 'onChange', ...folded, ...(mode === '断る' ? ['hook-rejected'] : []), '開閉 新しい計画'];
        };
        expect(seen).toEqual(
            ['直に', '選択の知らせから'].flatMap((route) =>
                ['印のクリック', 'まとめて進める', '断る', '2 つ目で替える'].map((mode) => ({ route, mode, toggled: mode === '印のクリック' ? null : false, kept: true, log: logOf(route, mode) })),
            ),
        );
    });

    test('ノードを押した知らせの中で文書が替わるか図が片付くと、クリックの続き (タスクを進める) をしない', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(() => {
            const { lab } = window as unknown as LabWindow;
            const first = '---\nmarkdag: {}\n---\n# 計画\n## 章\n- 項目\n## ほか\n- [ ] 買う\n- [ ] 払う\n';
            const next = first.replace('計画', '新しい計画').replace('買う', '消す').replace('払う', 'しまう');
            const acts: Record<string, (diagram: MarkdagDiagram) => unknown> = {
                何もしない: () => undefined,
                枝を閉じるだけ: ({ view }) => view.setFolded([2]),
                直に差し替える: (diagram) => diagram.update(next),
                選択の知らせから差し替える: ({ view }) => {
                    view.selectEdge('tree:2>3');
                    view.setFolded([2]);
                },
                捨てる: (diagram) => diagram.destroy(),
                同じ要素に描く: () => lab.core.render(document.querySelector<HTMLElement>('#host')!, next, { animate: false }),
            };
            return Object.entries(acts).flatMap(([name, act]) =>
                (['フック', '足した受け口'] as const).map((place) => {
                    const host = lab.host({ style: 'height: 500px' });
                    const log: string[] = [];
                    const diagram: MarkdagDiagram = lab.core.render(host, first, {
                        animate: false,
                        onChange: () => void log.push('onChange'),
                        hooks: {
                            onNodeClick: () => void (place === 'フック' && act(diagram)),
                            onSelectEdge: ({ edge }) => void (edge || diagram.update(next)),
                            beforeTaskToggle: ({ node }) => void log.push(`確かめ ${node.text}`),
                            onTaskToggle: ({ node }) => void log.push(`進めた ${node.text}`),
                        },
                    });
                    if (place === '足した受け口') diagram.view.addHooks({ onNodeClick: () => void act(diagram) });
                    diagram.view.addHooks({ onToggleTask: () => void log.push('onToggleTask') });
                    host.querySelector<HTMLElement>('.mdag-node[data-id="5"] .mdag-task-label')!.click();
                    return { name, place, log, source: diagram.source === first ? '前のまま' : diagram.source === next ? '替えた文書のまま' : diagram.source.split('## ほか')[1]!.trim() };
                }),
            );
        });
        const done = { log: ['確かめ 買う', 'onChange', '進めた 買う', 'onToggleTask'], source: '- [x] 買う\n- [ ] 払う' };
        const wanted: Record<string, { log: string[]; source: string }> = {
            何もしない: done,
            枝を閉じるだけ: done,
            直に差し替える: { log: [], source: '替えた文書のまま' },
            選択の知らせから差し替える: { log: [], source: '替えた文書のまま' },
            捨てる: { log: [], source: '前のまま' },
            同じ要素に描く: { log: [], source: '前のまま' },
        };
        expect(seen).toEqual(Object.entries(wanted).flatMap(([name, rest]) => ['フック', '足した受け口'].map((place) => ({ name, place, ...rest }))));
    });

    test('同期で答える resolveIcon の中で文書を替えると、替えた文書だけが描かれ、onDocument も 1 回だけ届く', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(() => {
            const { lab } = window as unknown as LabWindow;
            const plan = (title: string, ref: string): string => `---\nmarkdag:\n    icons:\n        logo: ${ref}\n---\n# ${title}\n- :logo: あ\n- い\n`;
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8z"/></svg>';
            return (['差し替えの途中', '初めて描く途中', '差し替えの途中で捨てる'] as const).map((when) => {
                const host = lab.host({ style: 'height: 500px' });
                const log: string[] = [];
                let update: ((markdown: string) => void) | null = null;
                let diagram: MarkdagDiagram | null = null;
                let armed = when === '初めて描く途中';
                const third = plan('三つ目', 'set:c');
                diagram = lab.core.render(host, plan('一つ目', 'set:a'), {
                    animate: false,
                    onChange: () => void log.push('onChange'),
                    resolveIcon: () => {
                        if (armed) {
                            armed = false;
                            if (when === '差し替えの途中で捨てる') diagram!.destroy();
                            else update!(third);
                        }
                        return svg;
                    },
                    hooks: {
                        transformSource: ({ api, source }) => {
                            update = (markdown) => api.update(markdown);
                            return source;
                        },
                        onDocument: ({ doc }) => void log.push(`文書 ${doc.nodes()[0]!.text}`),
                        onDestroy: () => void log.push('片付け'),
                    },
                });
                if (when !== '初めて描く途中') {
                    log.length = 0;
                    armed = true;
                    diagram.update(plan('二つ目', 'set:b'));
                }
                const { view } = diagram;
                const drawn = view.getTransform();
                view.fit();
                const fitted = view.getTransform();
                return {
                    when,
                    log,
                    source: diagram.source === third,
                    root: host.querySelector('.mdag-node[data-id="1"] .mdag-content')?.textContent ?? null,
                    logos: host.querySelectorAll('.mdag-node svg').length,
                    // 初めて描いた図は、全体が収まっている
                    fits: Math.abs(drawn.x - fitted.x) + Math.abs(drawn.y - fitted.y) + Math.abs(drawn.k - fitted.k) < 0.01,
                };
            });
        });
        expect(seen.map(({ fits, ...rest }) => (rest.when === '初めて描く途中' ? { ...rest, fits } : rest))).toEqual([
            { when: '差し替えの途中', log: ['文書 三つ目', 'onChange'], source: true, root: '三つ目', logos: 1 },
            { when: '初めて描く途中', log: ['文書 三つ目', 'onChange'], source: true, root: '三つ目', logos: 1, fits: true },
            { when: '差し替えの途中で捨てる', log: ['片付け'], source: false, root: null, logos: 0 },
        ]);
    });

    test('まとめて進めたときの onToggleTask の中で捨てると、残りの受け口と残りのタスクの分は届かない', async ({ page }) => {
        await openLab(page);
        const log = await page.evaluate(
            ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                lab.host();
                const diagram = lab.draw('A', source, { hooks: undefined });
                diagram.view.addHooks({
                    onToggleTask: ({ id }) => {
                        lab.log.push(`add1 ${id}`);
                        diagram.destroy();
                    },
                });
                diagram.view.addHooks({ onToggleTask: ({ id }) => void lab.log.push(`add2 ${id}`) });
                const toggled = diagram.toggleTasks([7, 8]);
                return { toggled, log: lab.log, marks: diagram.source.match(/\[.\]/g) };
            },
            { source: SOURCE },
        );
        expect(log).toEqual({ toggled: true, log: ['A.onChange', 'add1 7'], marks: ['[x]', '[x]'] });
    });

    for (const action of ['destroy', '描き直し'] as const) {
        test(`取りやめを聞くフックの中で${action === 'destroy' ? '捨てる' : '同じ要素に描く'}と、原文を変えずにやめる`, async ({ page }) => {
            await openLab(page);
            const seen = await page.evaluate(
                ({ action, source, other }) => {
                    const { lab } = window as unknown as LabWindow;
                    const runs: Record<string, { event: string; run: (diagram: MarkdagDiagram) => unknown }> = {
                        差し替え: { event: 'beforeUpdate', run: (diagram) => diagram.update(other) === diagram.diagnostics },
                        'まとめて進める': { event: 'beforeTaskToggle', run: (diagram) => diagram.toggleTasks([7, 8]) },
                        '印のクリック': { event: 'beforeTaskToggle', run: () => document.querySelector<HTMLElement>('#host .mdag-node[data-id="7"] .mdag-task-label')!.click() },
                    };
                    return Object.entries(runs).map(([name, { event, run }]) => {
                        lab.host();
                        let diagram: MarkdagDiagram | null = null;
                        let b: MarkdagDiagram | null = null;
                        const m1 = lab.module('m1', (called) => {
                            if (called !== event || !diagram) return;
                            lab.log.push('ここから');
                            if (action === 'destroy') diagram.destroy();
                            else b = lab.draw('B', other, { hooks: undefined });
                        });
                        diagram = lab.draw('A', source, { hooks: [m1, lab.module('m2')] });
                        const { diagnostics } = diagram;
                        lab.log.length = 0;
                        const result = run(diagram);
                        return {
                            name,
                            result: result ?? null,
                            log: lab.log.slice(lab.log.indexOf('ここから')),
                            kept: diagram.source === source && diagram.diagnostics === diagnostics && (b === null || (b as MarkdagDiagram).source === other),
                        };
                    });
                },
                { action, source: SOURCE, other: OTHER },
            );
            const log = ['ここから', 'm1.onDestroy', 'm2.onDestroy'];
            expect(seen).toEqual([
                { name: '差し替え', result: true, log, kept: true },
                { name: 'まとめて進める', result: false, log, kept: true },
                { name: '印のクリック', result: null, log, kept: true },
            ]);
        });
    }

    test('transformSource の中で捨てると、その先を読まず、描かず、知らせない', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as LabWindow;
                const host = lab.host();
                let diagram: MarkdagDiagram | null = null;
                const options: RenderOptions = {
                    hooks: {
                        ...lab.module('A'),
                        transformSource: () => {
                            diagram?.destroy();
                            return diagram ? other : undefined;
                        },
                    },
                };
                diagram = lab.draw('A', source, options);
                const { diagnostics } = diagram;
                lab.log.length = 0;
                const same = diagram.update(source) === diagnostics;
                return { same, log: lab.log, left: host.childNodes.length };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({ same: true, log: ['A.beforeUpdate', 'A.onDestroy'], left: 0 });
    });

    test('decorateNode の中で捨てると、残りのノードを飾らず、ノードの大きさの監視も残らない', async ({ page }) => {
        // どの ResizeObserver がどの要素を見ているかを控える
        await page.addInitScript(() => {
            const live = new Map<ResizeObserver, Set<Element>>();
            const { observe, unobserve, disconnect } = ResizeObserver.prototype;
            ResizeObserver.prototype.observe = function (target, options) {
                live.set(this, (live.get(this) ?? new Set()).add(target));
                observe.call(this, target, options);
            };
            ResizeObserver.prototype.unobserve = function (target) {
                live.get(this)?.delete(target);
                unobserve.call(this, target);
            };
            ResizeObserver.prototype.disconnect = function () {
                live.delete(this);
                disconnect.call(this);
            };
            Object.assign(window, { observed: () => [...live.values()].reduce((sum, targets) => sum + targets.size, 0) });
        });
        await openLab(page);
        const seen = await page.evaluate(
            ({ source }) => {
                const { lab, observed } = window as unknown as LabWindow & { observed: () => number };
                lab.host();
                let drawn: MarkdagDiagram | null = null;
                let asked = 0;
                const decorateNode = (): null => {
                    if (drawn) asked += 1;
                    drawn?.destroy();
                    return null;
                };
                const diagram = lab.draw('A', source, { hooks: { decorateNode } });
                const watched = observed() > 0;
                drawn = diagram;
                diagram.update(`${source}- 足したノード\n`);
                return { watched, asked, left: observed() };
            },
            { source: SOURCE },
        );
        expect(seen).toEqual({ watched: true, asked: 1, left: 0 });
    });
});

test.describe('onDestroy', () => {
    test('2 回捨てても、onDestroy の中から捨てても、view を直接捨てても 1 回だけ。あとから使う側が入れた中身は残る', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                const ways: Record<string, (diagram: MarkdagDiagram) => void> = {
                    '2 回': (diagram) => {
                        diagram.destroy();
                        document.querySelector('#host')!.textContent = '使う側の中身';
                        diagram.destroy();
                        diagram.view.destroy();
                    },
                    中から: (diagram) => {
                        diagram.destroy();
                        document.querySelector('#host')!.textContent = '使う側の中身';
                    },
                    直接: (diagram) => {
                        diagram.view.destroy();
                        document.querySelector('#host')!.textContent = '使う側の中身';
                        diagram.destroy();
                    },
                };
                return Object.entries(ways).map(([name, run]) => {
                    const host = lab.host();
                    lab.log.length = 0;
                    const diagram = lab.draw('A', source, { hooks: lab.module('A', (event) => name === '中から' && event === 'onDestroy' && diagram.destroy()) });
                    run(diagram);
                    return { name, count: lab.log.filter((item) => item === 'A.onDestroy').length, text: host.textContent };
                });
            },
            { source: SOURCE },
        );
        const text = '使う側の中身';
        expect(seen).toEqual([
            { name: '2 回', count: 1, text },
            { name: '中から', count: 1, text },
            { name: '直接', count: 1, text },
        ]);
    });

    test('橋渡しを別の view に付け替えたあとに前の view を捨てても、橋渡しは続く。付けた view を捨てると終わる', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source, other }) => {
                const { lab } = window as unknown as LabWindow;
                const { core } = lab;
                lab.host();
                const [first, second] = [document.createElement('div'), document.createElement('div')];
                document.body.append(first, second);
                let text = source;
                const bridge = core.createHookBridge({ source: () => text, hooks: lab.module('A') });
                const draw = (next: string): void => {
                    text = next;
                    const parsed = core.parseDocument(next);
                    bridge.setDocument(parsed, core.buildModel(parsed.nodes, parsed.frontmatter, next));
                };
                const views = [first, second].map((element) => new core.MarkdagView(element, bridge.viewHooks));
                bridge.attach(views[0]!);
                draw(source);
                bridge.attach(views[1]!);
                views[0]!.destroy();
                lab.log.length = 0;
                draw(other);
                const swapped = [...lab.log];
                lab.log.length = 0;
                views[1]!.destroy();
                bridge.destroy();
                draw(source);
                return { swapped, ended: [...lab.log], asked: bridge.beforeUpdate(other), text: bridge.transform(core.buildModel([], {}, ''), 'そのまま'), left: second.childNodes.length };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({ swapped: ['A.onLayout', 'A.onTransform', 'A.onDocument'], ended: ['A.onDestroy'], asked: false, text: 'そのまま', left: 0 });
    });

    test('捨てる前の開閉と表示位置を読める。足した受け口、フックの順に、図の要素があるうちに呼ばれる', async ({ page }) => {
        await openLab(page);
        const seen = await page.evaluate(
            ({ source }) => {
                const { lab } = window as unknown as LabWindow;
                const host = lab.host();
                const count = (): number => host.querySelectorAll('.mdag-node').length;
                const read: unknown[] = [];
                const diagram = lab.draw('A', source, {
                    hooks: {
                        onDestroy: ({ api, doc }) => {
                            read.push({ from: 'フック', folded: api.getFolded(), k: api.getTransform().k, nodes: count(), title: doc.nodes()[0]?.text });
                            // 捨てている途中の図は、頼まれても描き直さない
                            api.update('# 別');
                            api.setFolded([]);
                        },
                    },
                });
                diagram.view.addHooks({ onDestroy: () => void read.push({ from: '足した受け口', nodes: count() }) });
                diagram.view.setFolded([2]);
                diagram.view.setTransform({ x: 10, y: 20, k: 0.75 });
                diagram.destroy();
                return { read, kept: diagram.source === source, left: count() };
            },
            { source: SOURCE },
        );
        expect(seen).toEqual({
            read: [
                { from: '足した受け口', nodes: 8 },
                { from: 'フック', folded: [2], k: 0.75, nodes: 8, title: '計画' },
            ],
            kept: true,
            left: 0,
        });
    });

    test('onDestroy のフックと onHookError が例外を投げても、要素とリスナーは片付き、例外は捨てた側に届く。描き直しでは新しい図が描ける', async ({ page }) => {
        await openLab(page);
        const errors: string[] = [];
        page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
        const seen = await page.evaluate(
            ({ source, other }) => {
                const target = window as unknown as LabWindow;
                const { lab } = target;
                const options: RenderOptions = {
                    hooks: {
                        onDestroy: () => {
                            throw new Error('フックの誤り');
                        },
                    },
                    onHookError: () => {
                        throw new Error('受け口の誤り');
                    },
                };
                const host = lab.host();
                const a = lab.draw('A', source, options);
                a.view.addHooks({
                    onDestroy: () => {
                        throw new Error('最初の誤り');
                    },
                });
                let thrown = '';
                try {
                    a.destroy();
                } catch (error) {
                    thrown = String(error);
                }
                const first = { thrown, tag: lab.tag(host), left: host.childNodes.length, listeners: target.liveListeners() };
                lab.draw('A', source, options);
                const b = lab.draw('B', other, { hooks: undefined });
                const nodes = host.querySelectorAll('.mdag-node').length;
                b.destroy();
                return { first, nodes, tag: lab.tag(host), listeners: target.liveListeners() };
            },
            { source: SOURCE, other: OTHER },
        );
        expect(seen).toEqual({ first: { thrown: 'Error: 最初の誤り', tag: { id: 'host' }, left: 0, listeners: [] }, nodes: 4, tag: { id: 'host' }, listeners: [] });
        expect(errors.filter((text) => text.includes('前の図の片付けに失敗'))).toHaveLength(1);
    });
});

test('予約した描き直し、枝の動き、文字に戻すタイマーを残して捨てても、そのあとに知らせが届かない', async ({ page }) => {
    await page.route('**/teardown/pic.svg', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>' }));
    await openLab(page);
    const seen = await page.evaluate(
        async ({ source }) => {
            const { lab } = window as unknown as LabWindow;
            const log = (name: string): RenderOptions & { onLayout: () => void } => ({
                animate: true,
                onLayout: () => void lab.log.push(`${name}.onLayout`),
                onTransform: () => void lab.log.push(`${name}.onTransform`),
                onFoldChange: () => void lab.log.push(`${name}.onFoldChange`),
            });
            const starts: Record<string, (view: MarkdagView, host: HTMLElement) => void | Promise<void>> = {
                枝の動き: (view) => view.setFolded([2]),
                文字に戻すタイマー: (view) => {
                    view.setTransform({ x: 0, y: 0, k: 0.2 });
                    view.zoomBy(0.9, { x: 50, y: 50 });
                },
                届いた画像: (_view, host) => {
                    const img = host.querySelector('img')!;
                    img.style.width = '200px';
                    img.dispatchEvent(new Event('load'));
                },
                '画像を待つ間': async (_view, host) => {
                    const img = host.querySelector('img')!;
                    img.style.width = '200px';
                    img.dispatchEvent(new Event('load'));
                    await lab.frames(2);
                },
            };
            const result: Record<string, string[]> = {};
            for (const [name, start] of Object.entries(starts)) {
                const host = lab.host();
                const diagram = lab.draw(name, source.replace('- 比較\n', '- 比較 ![](/teardown/pic.svg)\n').replace('調べる/比較 -->', '調べる/聞き取り -->'), log(name));
                await lab.sleep(500);
                await start(diagram.view, host);
                diagram.destroy();
                lab.log.length = 0;
                await lab.sleep(700);
                result[name] = [...lab.log];
            }
            return result;
        },
        { source: SOURCE },
    );
    expect(seen).toEqual({ 枝の動き: [], 文字に戻すタイマー: [], 届いた画像: [], '画像を待つ間': [] });
});

test('公開の型に、図の側の onDestroy と destroyed を出さない', () => {
    const types = readFileSync(resolve('dist/types/view/view.d.ts'), 'utf8');
    expect(types).toContain('onLayout?:');
    expect(types).not.toMatch(/\bonDestroy\b/);
    expect(types).not.toMatch(/\bdestroyed\b/);
});

