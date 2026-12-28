// 残像 (消えたノードと、動いたノードの元の場所) を、ブラウザの図で確かめる: 置き場所と大きさ、原文の HTML が動かないこと、
// 開閉、外へ渡す値、遅れて届く画像、消したあとの図
import { expect, test, type Page } from '@playwright/test';
import type { DiffLabWindow } from './diff-view-harness';

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    // 図に出ているノードと残像の、場所と大きさ (文字の列ごと。残像は、同じ文字のノードと見分けず混ぜて並べる)
    await page.evaluate(() => {
        const placed = (selector: string): string[] =>
            [...document.querySelectorAll<HTMLElement>(selector)]
                .filter((element) => element.style.display !== 'none')
                .map((element) => {
                    const box = element.querySelector<HTMLElement>('.mdag-box');
                    // 縦が 0 なら、Firefox は「translate(16px)」と縮めて返す
                    const [, x, y = '0'] = /translate\(([-\d.e]+)px(?:, ([-\d.e]+)px)?\)/.exec(element.style.transform) ?? [];
                    const place = [x, y].map((value) => Math.round(Number(value) * 100) / 100);
                    return `${(element.querySelector('.mdag-content')?.textContent ?? '').replace(/\s+/g, ' ').trim()} @${place.join()} ${box?.offsetWidth}x${box?.offsetHeight}`;
                })
                .sort();
        // 残像は押せないので、詳細の印は出さない。隠して比べる
        const hideParts = (): void => {
            const style = document.createElement('style');
            style.textContent = '.mdag-note-mark { display: none !important; }';
            document.head.append(style);
        };
        Object.assign(window, { placed, hideParts });
    });
});

type LabPage = DiffLabWindow & { placed: (selector: string) => string[]; hideParts: () => void };

const GHOST = '.mdag-diff-ghost';
const RICH = `
- [x] 済んだ **太字** と \`code\` と [link](https://example.com) $rich
    1. 一
    2. 二
        - 入れ子
- **節目**
- 表
    | 名前 | 値 |
    |:----:|---:|
    | a | 1 |
- コード
    \`\`\`js
    const a = 1;
    \`\`\`
- 式 $x^2$ と 🚀
    > 詳細の文
    > - 詳細のリスト
`;

const doc = (body: string, head = ''): string => `---\nmarkdag:\n    legend: { display: [] }\n${head}---\n\n${body}`;

test.describe('置き場所と大きさ', () => {
    // 消しただけの差分では、残像を入れた図は、消す前の図と同じになる
    const PAIRS: Array<[string, string, string, string]> = [
        ['いろいろな中身', '', `# 計画\n\n## 残る\n\n- 項目\n\n## 消える\n${RICH}`, '# 計画\n\n## 残る\n\n- 項目\n'],
        ['詳細を開いて見せる', '    details: { display: always }\n', `# 計画\n\n- 残る\n${RICH}`, '# 計画\n\n- 残る\n'],
        ['上から下', '    direction: TB\n', `# 計画\n\n- 残る\n    - 子\n${RICH}`, '# 計画\n\n- 残る\n    - 子\n'],
        [
            '枠つき',
            '    groups:\n        g: { boundary: true, color: "#3B7DD8" }\n',
            '# 計画\n\n- 前\n- 一 %g\n- 二\n- 三 %g\n- 後ろ\n',
            '# 計画\n\n- 前\n- 一 %g\n- 後ろ\n',
        ],
    ];
    for (const [name, head, before, after] of PAIRS) {
        test(`${name}: 残像を入れた図が、消す前の図と、場所も大きさも同じになる`, async ({ page }) => {
            const found = await page.evaluate(
                ([before, after]) => {
                    const { lab, placed, hideParts } = window as unknown as LabPage;
                    hideParts();
                    const all = '.mdag-nodes > .mdag-node, .mdag-diff-ghosts > .mdag-node';
                    lab.draw(before as string);
                    const want = placed(all);
                    lab.draw(after as string, { diffFrom: before });
                    return { want, got: placed(all), ghosts: placed('.mdag-diff-ghost').length };
                },
                [doc(before, head), doc(after, head)],
            );
            expect(found.ghosts).toBeGreaterThan(0);
            expect(found.got).toEqual(found.want);
        });
    }

    // 関係の線が、残像のいる所を避ける・またぐ図。残像を避ける通り道は、残像が本物のノードだったときと同じになる
    const ROUTED: Array<[string, string, string]> = [
        [
            '左から右の枠の中で、上の兄弟が消えた',
            '    direction: TB\n    groups:\n        g: { boundary: true, direction: LR }\n    relations:\n        depends:\n            - $s --> $y\n',
            '# 計画\n\n- 元 $s\n    - 子\n- 枠 %g\n    - 消える\n    - 消える 2\n    - 行き先 $y\n- 後ろ\n',
        ],
        [
            '上から下の枠の中で、間の兄弟が消えた',
            '    groups:\n        g: { boundary: true, direction: TB }\n    relations:\n        depends:\n            - $x --> $z\n            - $x --> $w\n',
            '# 計画\n\n- 枠 %g\n    - 元 $x\n    - 消える\n    - 消える 2\n        - 消える 3\n    - 残る\n- 先 $z\n- 別の枠 %g\n    - 消える 4\n    - 行き先 $w\n',
        ],
        [
            '兄弟だけの枠の間が消えた',
            '    groups:\n        g: { boundary: true, direction: TB }\n',
            '# 計画\n\n- 親\n    - 一 %g\n    - 消える %g\n    - 三 %g\n- 後ろ\n',
        ],
    ];
    for (const [name, head, before] of ROUTED) {
        test(`${name}: 残った線の通り道と、枠と、兄弟だけの枠の根が、消す前の図と同じになる`, async ({ page }) => {
            const after = before.split('\n').filter((line) => !line.includes('消える')).join('\n');
            const found = await page.evaluate(
                ([before, after]) => {
                    const { lab, placed, hideParts } = window as unknown as LabPage;
                    hideParts();
                    const look = (diagram: ReturnType<typeof lab.draw>) => {
                        const nameOf = (id: string | number): string => diagram.view.getDocument()?.parsed.nodes[Number(id) - 1]?.refText ?? '';
                        const lines = [...document.querySelectorAll<SVGElement>('.mdag-edge')]
                            .map((path) => {
                                const [, kind, source, target] = /^(\w+):(\d+)>(\d+)$/.exec(path.dataset.key ?? '') ?? [];
                                return `${kind} ${nameOf(source ?? 0)} > ${nameOf(target ?? 0)}: ${path.getAttribute('d')}`;
                            })
                            .filter((line) => !line.includes('消える'))
                            .sort();
                        const frames = [...document.querySelectorAll('.mdag-frame')].map((frame) => ['x', 'y', 'width', 'height'].map((name) => frame.getAttribute(name)).join());
                        const roots = diagram.view.siblingFrames().map((frame) => frame.roots.map(nameOf).filter((root) => !root.includes('消える')).join());
                        return { lines, frames, roots, placed: placed('.mdag-node') };
                    };
                    const want = look(lab.draw(before as string));
                    return { want, got: look(lab.draw(after as string, { diffFrom: before })) };
                },
                [doc(before, head), doc(after, head)],
            );
            expect(found.got).toEqual(found.want);
            expect(found.got.lines.length).toBeGreaterThan(2);
            expect(found.got.frames.length).toBeGreaterThan(0);
        });
    }

    test('動いたノードの元の場所には、そのノードだけの残像が出る。題が消えた図では、題の残像が後のルートと同じ列に並ぶ', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after, titled, untitled]) => {
                const { lab } = window as unknown as LabPage;
                const ghosts = () => [...document.querySelectorAll<HTMLElement>('.mdag-diff-ghost')].map((element) => [element.dataset.diff, element.textContent]);
                lab.draw(after as string, { diffFrom: before });
                const moved = ghosts();
                const { view } = lab.draw(untitled as string, { diffFrom: titled });
                const left = (selector: string) => document.querySelector(`${selector} .mdag-box`)?.getBoundingClientRect().left;
                return { moved, removed: ghosts(), sameColumn: left('.mdag-diff-ghost') === left('.mdag-node[data-id="1"]'), known: view.nodeRects().size };
            },
            [doc('# 計画\n\n- 設計\n    - 画面\n- 作る\n    - 部品\n'), doc('# 計画\n\n- 作る\n    - 部品\n    - 設計\n        - 画面\n'), doc('# 計画\n\n- 設計\n'), doc('- 設計\n')],
        );
        expect(found.moved).toEqual([['moved', '↪ 設計']]);
        expect(found.removed[0]).toEqual(['removed', '計画']);
        expect(found.sameColumn).toBe(true);
        expect(found.known).toBeGreaterThan(0);
    });

    test('層はノードの層のすぐ下にあり、押せず、フォーカスが来ない。番号を持たず、アプリのフックを呼ばない', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                const decorated: string[] = [];
                lab.draw(after as string, { diffFrom: before, hooks: { decorateNode: ({ node }) => void decorated.push(node.text) } });
                const layer = document.querySelector<HTMLElement>('.mdag-diff-ghosts');
                const ghost = document.querySelector<HTMLElement>('.mdag-diff-ghost');
                const link = ghost?.querySelector('a');
                link?.focus();
                const rect = ghost?.querySelector('.mdag-box')?.getBoundingClientRect() ?? new DOMRect();
                const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
                return {
                    order: [...(layer?.parentElement?.children ?? [])].map((element) => element.getAttribute('class')),
                    inert: layer?.inert,
                    only: layer?.dataset.diffOnly,
                    ids: document.querySelectorAll('.mdag-diff-ghosts [data-id], .mdag-diff-ghosts [id]').length,
                    href: link?.hasAttribute('href'),
                    focused: document.activeElement === document.body,
                    onGhost: hit?.closest('.mdag-diff-ghosts') !== null,
                    decorated,
                };
            },
            [doc('# 計画\n\n- 残る\n- [消える](https://example.com)\n'), doc('# 計画\n\n- 残る\n')],
        );
        expect(found).toEqual({
            order: ['mdag-diff-blur', 'mdag-ground', 'mdag-frames', 'mdag-edges', 'mdag-diff-lines', 'mdag-diff-ghosts', 'mdag-nodes', 'mdag-diff-pulses', 'mdag-controls'],
            inert: true,
            only: '',
            ids: 0,
            href: false,
            focused: true,
            onGhost: false,
            decorated: ['計画', '残る'],
        });
    });

    test('配置を外の関数が決める図 (layoutOverride) では、残像を出さない', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                const { view } = lab.draw(after as string, { diffFrom: before });
                const shown = () => [...document.querySelectorAll<HTMLElement>('.mdag-diff-ghost')].filter((element) => element.style.display !== 'none').length;
                const first = shown();
                view.setOptions({
                    layoutOverride: (graph) => ({
                        rects: new Map(graph.nodes.map((node, index) => [node.id, { x: 0, y: index * 40, width: node.width, height: node.height }])),
                        edges: [],
                    }),
                });
                const second = shown();
                view.setOptions({ layoutOverride: null });
                return [first, second, shown()];
            },
            [doc('# 計画\n\n- 残る\n- 消える\n'), doc('# 計画\n\n- 残る\n')],
        );
        expect(found).toEqual([1, 0, 1]);
    });
});

test.describe('消えたノードの原文の HTML', () => {
    const ACTIVE = `
- 動くもの
    <video src="/e2e/ghost-probe.mp4" autoplay></video>
    <iframe src="/e2e/ghost-probe.html"></iframe>
    <img src="/e2e/ghost-probe.png" onerror="window.fired.push('onerror')" onload="window.fired.push('onload')" alt="図">
    <object data="/e2e/ghost-probe.svg"></object>
    <input type="checkbox" checked>
    <button onclick="window.fired.push('button')">押す</button>
    <x-probe>カスタムの**中**</x-probe>
    <style>body { outline: 7px solid rgb(1, 2, 3); }</style>
    <script>window.fired.push('script')</script>
    <span style="position: fixed; inset: 0; z-index: 99" class="cover" id="cover">覆う</span>
    <span class="katex"><span style="position: fixed; top: 0; background-image: url(/e2e/ghost-probe-style.png); color: rgb(9, 8, 7)">式</span></span>
    <svg width="30" height="20" viewBox="0 0 3 2"><script>window.fired.push('svg')</script><style>body { color: rgb(1, 2, 3); }</style><path d="M0 0h3v2z" onload="window.fired.push('svg-load')"/><image href="/e2e/ghost-probe-image.png"/></svg>
    <div hidden>見えない文</div>
    <!-- 注記 -->

    <details><summary>畳んだ見出し</summary>

    中の文

    </details>
`;

    test('残像の中では動かず、読み込まず、残像の外に効かない。文字のない要素は名前になる', async ({ page }) => {
        const asked: string[] = [];
        await page.route('**/e2e/ghost-probe*', (route) => {
            asked.push(new URL(route.request().url()).pathname);
            return route.fulfill({ status: 404, body: '' });
        });
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                const fired: string[] = [];
                Object.assign(window, { fired });
                customElements.define('x-probe', class extends HTMLElement {
                    connectedCallback(): void {
                        fired.push('x-probe');
                    }
                });
                lab.draw(after as string, { diffFrom: before });
                await lab.sleep(300);
                const ghost = document.querySelector('.mdag-diff-ghost');
                const colored = [...(ghost?.querySelectorAll<HTMLElement>('.katex span') ?? [])].map((element) => element.getAttribute('style'));
                return {
                    fired,
                    names: [...new Set([...(ghost?.querySelectorAll('*') ?? [])].map((element) => element.localName))].sort(),
                    attributes: [...new Set([...(ghost?.querySelectorAll('.mdag-content *') ?? [])].flatMap((element) => element.getAttributeNames()))].sort(),
                    text: (ghost?.textContent ?? '').replace(/\s+/g, ' '),
                    svg: ghost?.querySelector('svg')?.outerHTML,
                    colored,
                    covers: ghost?.querySelector('.cover')?.hasAttribute('style'),
                    outline: getComputedStyle(document.body).outlineWidth,
                    color: getComputedStyle(document.body).color,
                };
            },
            [doc(`# 計画\n\n- 残る\n${ACTIVE}`), doc('# 計画\n\n- 残る\n')],
        );
        expect(found.fired).toEqual([]);
        // 画像だけは、前の図と同じ絵を出すために読む
        expect([...new Set(asked)]).toEqual(['/e2e/ghost-probe.png']);
        for (const name of ['video', 'iframe', 'object', 'input', 'button', 'x-probe', 'style', 'script', 'details', 'summary']) expect(found.names).not.toContain(name);
        expect(found.attributes.filter((name) => /^on|^id$|href|data-lines/.test(name))).toEqual([]);
        for (const word of ['動くもの', 'video', 'iframe', 'object', 'input', '押す', 'カスタムの', '覆う', '式', '畳んだ見出し', '中の文']) expect(found.text).toContain(word);
        for (const word of ['fired', 'outline', '見えない文', '注記']) expect(found.text).not.toContain(word);
        expect(found.svg).toContain('width="30"');
        expect(found.svg).not.toMatch(/script|style|onload|ghost-probe/);
        expect(found.covers).toBe(false);
        expect(found.colored).toHaveLength(1);
        expect(found.colored[0]).toContain('color: rgb(9, 8, 7)');
        expect(found.colored[0]).not.toMatch(/position|url|image/);
        expect(found.outline).not.toBe('7px');
        expect(found.color).not.toBe('rgb(1, 2, 3)');
    });
});

test.describe('開閉と、外へ渡す値', () => {
    const BEFORE = doc(
        '# 計画\n\n- 設計 $a\n    - 画面\n        - 一覧\n        - 詳細\n    - 保存 $b\n- 作る $c\n    - 部品\n        - 枠\n    - つなぐ\n- 出す $d\n    - 告知\n',
        '    relations:\n        chain:\n            - $a --> $c --> $d\n            - $b --> $c\n',
    );
    const AFTER = doc(
        '# 計画\n\n- 設計 $a\n    - 画面\n        - 詳細\n- 作る $c\n    - つなぐ\n        - 部品\n            - 枠\n    - 試す\n',
        '    relations:\n        chain:\n            - $a --> $c\n',
    );

    test('どの開閉でも、図に出ている残像が、visibleDiff の消えたノードと移動元に一致する', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                const { view } = lab.draw(after as string, { diffFrom: before });
                const { nodes } = view.getDocument()?.parsed ?? { nodes: [] };
                const labels = lab.core.parseDocument(before as string).nodes.map((node) => node.refText);
                const wrong: string[] = [];
                const counts = new Set<number>();
                const total = 2 ** nodes.length;
                for (let mask = 0; mask < total; mask += total > 256 ? 7 : 1) {
                    view.setFolded(nodes.filter((_, index) => (mask >> index) & 1).map((node) => node.id));
                    const seen = view.getVisibleDiff();
                    const diff = view.getDiff();
                    const counted = new Set(diff?.removed.filter((node) => node.counted).map((node) => node.baseId));
                    const want = [...(seen?.removed ?? []).filter((id) => counted.has(id)).map((id) => labels[id - 1] ?? ''), ...(seen?.movedFrom ?? []).map((id) => `↪ ${labels[id - 1]}`)].sort();
                    const got = [...document.querySelectorAll<HTMLElement>('.mdag-diff-ghost')].filter((element) => element.style.display !== 'none').map((element) => element.textContent ?? '').sort();
                    if (want.join() !== got.join()) wrong.push(`${mask}: ${want.join()} / ${got.join()}`);
                    counts.add(got.length);
                }
                return { wrong, kinds: counts.size, total };
            },
            [BEFORE, AFTER],
        );
        expect(found.wrong).toEqual([]);
        expect(found.kinds).toBeGreaterThan(2);
        expect(found.total).toBeGreaterThan(100);
    });

    test('外へ渡す値 (onLayout、nodeRects、開閉) に、残像の番号と、描かない根が混ざらない', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after, titled, untitled]) => {
                const { lab } = window as unknown as LabPage;
                const wrong: string[] = [];
                // 番号の入る欄だけを集める (場所と大きさは負のことがある)
                const idsIn = (value: unknown, name = ''): number[] => {
                    if (value instanceof Map) return [...value.keys()].concat([...value.values()].flatMap((item) => idsIn(item, name)));
                    if (Array.isArray(value)) return value.flatMap((item) => idsIn(item, name));
                    if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([key, item]) => idsIn(item, key));
                    return typeof value === 'number' && ['id', 'treeParent', 'rootId'].includes(name) ? [value] : [];
                };
                let calls = 0;
                for (const [base, next] of [[before, after], [titled, untitled]]) {
                    const { view } = lab.draw(next as string, {
                        diffFrom: base,
                        onLayout: ({ rects, gaps, graph, edges, visibleNodes }) => {
                            calls += 1;
                            const ids = [...rects.keys(), ...gaps.keys(), ...idsIn(graph.nodes), graph.rootId, ...[...graph.layoutParent].flat(), ...graph.edges.flatMap(({ source, target }) => [source, target]), ...edges.flatMap(({ edge }) => [edge.source, edge.target])];
                            if (ids.some((id) => id <= 0) || rects.size !== visibleNodes) wrong.push(`onLayout ${ids}`);
                        },
                    });
                    const ghosts = document.querySelectorAll('.mdag-diff-ghost').length;
                    if (ghosts === 0) wrong.push('残像がない');
                    if ([...view.nodeRects().keys()].some((id) => id <= 0)) wrong.push('nodeRects');
                    if (view.nodeRects().size !== document.querySelectorAll('.mdag-node[data-id]').length) wrong.push('nodeRects の数');
                    view.setFolded([1]);
                    if (view.getFolded().join() !== '1') wrong.push('getFolded');
                    const dots = [...document.querySelectorAll<SVGElement>('.mdag-fold')].map((element) => Number(element.dataset.id));
                    if (dots.join() !== '1') wrong.push(`開閉の丸 ${dots}`);
                }
                return { wrong, calls };
            },
            [BEFORE, AFTER, doc('# 計画\n\n- 設計\n    - 画面\n- 作る\n'), doc('# 設計\n\n- 画面\n')],
        );
        expect(found.wrong).toEqual([]);
        expect(found.calls).toBeGreaterThanOrEqual(4);
    });

    test('閉じる指定のあるノードから子が全部消えても、消えた子の残像が出て、visibleDiff と一致する', async ({ page }) => {
        const found = await page.evaluate(
            (pairs) => {
                const { lab } = window as unknown as LabPage;
                return pairs.map(([before, after]) => {
                    const { view } = lab.draw(after as string, { diffFrom: before });
                    const shown = [...document.querySelectorAll<HTMLElement>('.mdag-diff-ghost')].filter((element) => element.style.display !== 'none').map((element) => element.textContent);
                    return { shown, seen: view.getVisibleDiff()?.removed.length, folded: view.getFolded() };
                });
            },
            [
                [doc('# 計画\n\n- 設計 <!-- markdag: fold -->\n    - 画面\n- 作る\n'), doc('# 計画\n\n- 設計 <!-- markdag: fold -->\n- 作る\n')],
                [doc('# 計画\n\n- 設計\n    - 画面\n- 作る\n', '    initialExpandLevel: 1\n'), doc('# 計画\n\n- 設計\n- 作る\n    - 部品\n', '    initialExpandLevel: 2\n')],
            ],
        );
        expect(found).toEqual([
            { shown: ['画面'], seen: 1, folded: [] },
            { shown: ['画面'], seen: 1, folded: [3] },
        ]);
    });

    test('全体表示の範囲に残像も入る', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                const { view } = lab.draw(after as string, { diffFrom: before });
                const area = document.querySelector('.mdag-viewport')?.getBoundingClientRect() ?? new DOMRect();
                const inside = [...document.querySelectorAll<HTMLElement>('.mdag-diff-ghost .mdag-box')].every((element) => {
                    const rect = element.getBoundingClientRect();
                    return rect.left >= area.left && rect.right <= area.right && rect.top >= area.top && rect.bottom <= area.bottom;
                });
                return { inside, bounds: view.contentBounds() !== null };
            },
            [doc(`# 計画\n\n- 残る\n${Array.from({ length: 30 }, (_, index) => `- 消える ${index}\n`).join('')}`), doc('# 計画\n\n- 残る\n')],
        );
        expect(found).toEqual({ inside: true, bounds: true });
    });
});

test.describe('変わっていく図', () => {
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    test('残像の画像が遅れて届いたら、その大きさで配置し直す', async ({ page }) => {
        let release = (): void => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        await page.route('**/e2e/ghost-late.svg', async (route) => {
            await held;
            await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"/>' });
        });
        await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                lab.draw(after as string, { diffFrom: before });
                lab.log.length = 0;
            },
            [doc('# 計画\n\n- 残る\n- 図 ![図](/e2e/ghost-late.svg)\n- 後ろ\n'), doc('# 計画\n\n- 残る\n- 後ろ\n')],
        );
        const look = () => page.evaluate(() => (window as unknown as LabPage).placed('.mdag-node').map((line) => line.split(' ').at(-1)));
        const before = await look();
        release();
        await expect.poll(async () => (await look()).some((size) => Number(size?.split('x')[1]) >= 90)).toBe(true);
        expect(before.every((size) => Number(size?.split('x')[1]) < 60)).toBe(true);
        await page.waitForTimeout(300);
        const after = await page.evaluate(() => {
            const { lab, placed } = window as unknown as LabPage;
            const rects = [...document.querySelectorAll<HTMLElement>('.mdag-node:not([data-id="1"]) .mdag-box')].map((element) => element.getBoundingClientRect()).sort((a, b) => a.top - b.top);
            return { layouts: lab.log.filter((line) => line === 'layout').length, apart: rects.every((rect, index) => index === 0 || rect.top >= (rects[index - 1]?.bottom ?? 0)), placed: placed('.mdag-node') };
        });
        expect(after.layouts).toBe(1);
        expect(after.apart, after.placed.join('\n')).toBe(true);
    });

    test('残像の画像が続けて届くときも、まとめて 1 回で配置する。最後の 1 枚が箱の大きさを変えなくても、届いたらすぐに配置する', async ({ page }) => {
        const releases: Array<() => void> = [];
        for (const name of ['first', 'last']) {
            const held = new Promise<void>((resolve) => releases.push(resolve));
            await page.route(`**/e2e/ghost-${name}.svg`, async (route) => {
                await held;
                await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"/>' });
            });
        }
        await page.clock.install();
        await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                lab.draw(after as string, { diffFrom: before });
                lab.log.length = 0;
            },
            [doc('# 計画\n\n- 残る\n- 図\n    <img src="/e2e/ghost-first.svg">\n- 図 2\n    <img src="/e2e/ghost-last.svg" width="20" height="20">\n'), doc('# 計画\n\n- 残る\n')],
        );
        await page.clock.pauseAt(Date.now() + 60_000);
        const layouts = (): Promise<number> => page.evaluate(() => (window as unknown as LabPage).lab.log.filter((line) => line === 'layout').length);
        const arrive = async (index: number): Promise<void> => {
            releases[index]?.();
            await page.waitForFunction((index) => document.querySelectorAll<HTMLImageElement>('.mdag-diff-ghost img')[index]?.naturalWidth === 120, index, { polling: 20 });
            await page.clock.runFor(40);
        };
        await arrive(0);
        expect(await layouts()).toBe(0);
        await arrive(1);
        expect(await layouts()).toBe(1);
    });

    test('薄れている間に閉じた枝を開いても、出ていなかった残像、移動の線、コピーは現れず、画像も読まず、場所は差分のない図と同じ', async ({ page }) => {
        const asked: string[] = [];
        await page.route('**/e2e/ghost-closed.svg', async (route) => {
            asked.push(route.request().url());
            await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"/>' });
        });
        const before = doc('# 計画\n\n- 親 <!-- markdag: fold -->\n    - 残る\n    - 消える ![図](/e2e/ghost-closed.svg)\n        - 消える 子\n    - 動く\n- 外で消える\n- 行き先\n    - 先客\n');
        const after = doc('# 計画\n\n- 親 <!-- markdag: fold -->\n    - 残る\n- 行き先\n    - 先客\n    - 動く\n');
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab, placed } = window as unknown as LabPage;
                const ghosts = (): string[] => [...document.querySelectorAll<HTMLElement>('.mdag-diff-ghost')].filter((element) => element.style.display !== 'none').map((element) => element.textContent?.trim() ?? '');
                const nodes = '.mdag-nodes > .mdag-node';
                const diagram = lab.draw(after, { diffFrom: before });
                const shown = ghosts();
                void diagram.clearDiff(1200);
                await lab.sleep(180);
                diagram.view.setFolded([]);
                await lab.sleep(50);
                const opened = { ghosts: ghosts(), made: document.querySelectorAll('.mdag-diff-ghost').length, moves: document.querySelectorAll('.mdag-diff-line[data-line="move"], .mdag-diff-copy').length };
                const places = placed(nodes);
                // 出ていた残像は、閉じて開いても残る
                diagram.view.setFolded([4]);
                diagram.view.setFolded([]);
                const again = ghosts();
                // 外の残像だけを残した図と同じ場所になる
                lab.draw(after, { diffFrom: before.replace('- 親 <!-- markdag: fold -->\n    - 残る\n    - 消える ![図](/e2e/ghost-closed.svg)\n        - 消える 子\n    - 動く\n', '- 親 <!-- markdag: fold -->\n    - 残る\n').replace('- 先客\n', '- 先客\n    - 動く\n') }).view.setFolded([]);
                return { shown, opened, places, again, want: placed(nodes) };
            },
            [before, after] as const,
        );
        expect(found.shown).toEqual(['外で消える']);
        expect(found.opened).toEqual({ ghosts: ['外で消える'], made: 1, moves: 0 });
        expect(found.places).toEqual(found.want);
        expect(found.again).toEqual(['外で消える']);
        expect(asked).toEqual([]);
    });

    test('薄れている間に開いた枝の中の残像は、消した線の端にもならない', async ({ page }) => {
        const head = '    relations:\n        depends:\n            - $gone --> $out\n            - $out --> $to\n';
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                const errors: string[] = [];
                window.addEventListener('error', (event) => void errors.push(event.message));
                const diagram = lab.draw(after, { diffFrom: before });
                diagram.view.setFolded([2]);
                void diagram.clearDiff(1200);
                await Promise.resolve();
                diagram.view.setFolded([]);
                const ghosts = [...document.querySelectorAll<HTMLElement>('.mdag-diff-ghost')].filter((element) => element.style.display !== 'none').map((element) => element.textContent?.trim());
                await diagram.clearDiff(0);
                return { ghosts, errors, rest: document.querySelectorAll('[data-diff-only]').length };
            },
            [doc('# 計画\n\n- 親\n    - 残る\n    - 消える $gone\n- 外 $out\n- 先 $to\n', head), doc('# 計画\n\n- 親\n    - 残る\n- 先 $to\n', '')] as const,
        );
        expect(found).toEqual({ ghosts: ['外'], errors: [], rest: 0 });
    });

    test('詳細の見せ方を切り替えると、残像も同じ見せ方になる', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as LabPage;
                const { view } = lab.draw(after as string, { diffFrom: before });
                const height = () => document.querySelector<HTMLElement>('.mdag-diff-ghost .mdag-box')?.offsetHeight ?? 0;
                const closed = height();
                view.setOptions({ details: 'always' });
                const open = height();
                view.setOptions({ details: 'click' });
                return { closed, open, again: height() };
            },
            [doc('# 計画\n\n- 残る\n- 消える\n    > 一行\n    > 二行\n'), doc('# 計画\n\n- 残る\n')],
        );
        expect(found.open).toBeGreaterThan(found.closed + 15);
        expect(found.again).toBe(found.closed);
    });

    test('既読にすると、残像の層がなくなり、差分なしで描いた図と同じ場所に戻る。描き直しと片付けでも残らない', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab, placed } = window as unknown as LabPage;
                const layers = () => document.querySelectorAll('.mdag-diff-ghosts').length;
                lab.draw(after as string);
                const html = () => (document.querySelector('.mdag-nodes')?.outerHTML ?? '') + placed('.mdag-node').join('\n');
                const want = html();
                const diagram = lab.draw(after as string, { diffFrom: before });
                const shown = { layers: layers(), moved: html() !== want };
                await diagram.clearDiff(30);
                const cleared = { layers: layers(), same: html() === want };
                diagram.update(after as string, { diffFrom: before });
                diagram.update(after as string, { diffFrom: before });
                const twice = layers();
                diagram.update(after as string);
                const none = { layers: layers(), same: html() === want };
                diagram.update(after as string, { diffFrom: before });
                diagram.destroy();
                await lab.sleep(50);
                return { shown, cleared, twice, none, destroyed: layers() };
            },
            [BEFORE_RICH, doc('# 計画\n\n- 残る\n- 後ろ\n')],
        );
        expect(found).toEqual({
            shown: { layers: 1, moved: true },
            cleared: { layers: 0, same: true },
            twice: 1,
            none: { layers: 0, same: true },
            destroyed: 0,
        });
    });

    const BEFORE_RICH = doc(`# 計画\n\n- 残る\n${RICH}- 後ろ\n- ![図](data:image/png;base64,${PNG})\n`);
});
