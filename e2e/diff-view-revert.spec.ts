// 差分を出してから既読にした図が、差分を出さずに同じ操作をした図と同じになることを、機械で作った操作の列で確かめる。
// 出し消しを繰り返しても、要素、受け口、タイマー、メモリが増えないことも確かめる
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram } from '../src/core';
import type { MarkdagEditor } from '../src/editor';
import type { DiffLabWindow } from './diff-view-harness';

test.beforeEach(async ({ page }) => {
    await page.route('**/e2e/revert-*.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>' }));
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
});

interface Outcome {
    // 食い違った列の、操作と 2 つの図の違う所
    wrong: string[];
    // 起きた操作の数と、比べる前に出ていた印の数 (何も試していないテストにならないように)
    acts: Record<string, number>;
    marks: number;
}

const run = (page: Page, kind: 'view' | 'edit', from: number, to: number): Promise<Outcome> =>
    page.evaluate(
        async ([kind, from, to, isRounded]) => {
            const { lab } = window as unknown as DiffLabWindow;
            const randomOf = (seed: number) => {
                let state = seed * 2654435761 + 1;
                return (limit: number): number => {
                    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
                    return Math.floor((((state ^ (state >>> 13)) >>> 0) / 2 ** 32) * limit);
                };
            };
            type Random = ReturnType<typeof randomOf>;
            const pick = <T>(random: Random, list: readonly T[]): T => list[random(list.length)] as T;
            const painted = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

            // 同じ項目の並びから、少しずつ変えた 2 つのドキュメントを作る
            const WORDS = ['設計', '画面', '一覧', 'api', '**太字**', '`符号`', '[先](https://example.com/)', '🚀', ':gh:', '<input type="checkbox">', '![図](/e2e/revert-a.svg)', 'a-b'];
            const TAGS = ['#env:a,b', '#env:b', '#host:h', '#kind', '%be', '%fe', '%ops'];
            const DETAILS = ['', '', '> 詳細 一\n', '> 詳細 二\n> <input type="checkbox"> 済み\n', '> | 甲 | 乙 |\n> |--|--|\n> | 1 | 2 |\n'];
            interface Item {
                key: string;
                mark: string;
                words: string[];
                tags: string[];
                details: string;
                depth: number;
            }
            const itemOf = (random: Random, index: number): Item => ({
                key: `$n${index}`,
                mark: pick(random, ['', '', '[ ] ', '[x] ', '[/] ', '**◆** ']),
                words: [`項目${index}`, ...Array.from({ length: 1 + random(3) }, () => pick(random, WORDS))],
                tags: [...new Set(Array.from({ length: random(3) }, () => pick(random, TAGS)))],
                details: pick(random, DETAILS),
                depth: random(3),
            });
            const edited = (random: Random, items: readonly Item[]): Item[] => {
                const next = items.flatMap((item, index): Item[] => {
                    const fresh = itemOf(random, index + 50);
                    const change = random(8);
                    if (change === 0) return [];
                    if (change === 1) return [item, fresh];
                    if (change === 2) return [{ ...item, words: [...item.words, pick(random, WORDS)] }];
                    if (change === 3) return [{ ...item, mark: fresh.mark, details: fresh.details }];
                    if (change === 4) return [{ ...item, tags: fresh.tags, depth: fresh.depth }];
                    return [item];
                });
                if (next.length > 2 && random(2) === 0) next.push(...next.splice(random(next.length - 1), 1));
                return next.length > 0 ? next : [itemOf(random, 99)];
            };
            const write = (items: readonly Item[], relations: readonly string[], head: string): string => {
                let depth = -1;
                const body = items.map((item) => {
                    depth = Math.min(item.depth, depth + 1);
                    const indent = '    '.repeat(depth);
                    const text = item.mark === '**◆** ' ? `**${item.words[0]}**` : `${item.mark}${item.words.join(' ')}`;
                    return `${indent}- ${text} ${item.tags.join(' ')} ${item.key}\n${item.details.replace(/^(?=.)/gm, `${indent}    `)}`;
                });
                const kept = relations.filter((relation) => relation.split(' --> ').every((key) => items.some((item) => item.key === key)));
                return `---\nmarkdag:\n    tasks: { dim: { states: ['x'] } }\n    icons: { gh: 'set:gh' }\n    groups:\n        be: { label: 裏, color: "rgb(200, 0, 0)" }\n        fe: { label: 表, color: "rgb(0, 0, 200)", boundary: true }\n        ops: { label: 運用 }\n${head}${kept.length > 0 ? `    relations:\n        depends:\n${kept.map((relation) => `            - ${relation}\n`).join('')}` : ''}---\n\n# 計画\n\n${body.join('')}`;
            };
            const pairOf = (random: Random): [string, string] => {
                const items = Array.from({ length: 4 + random(5) }, (_, index) => itemOf(random, index));
                const next = edited(random, items);
                const relation = (list: readonly Item[]): string => `${pick(random, list).key} --> ${pick(random, list).key}`;
                const links = [relation(items), relation(items), relation(next)].filter((link) => new Set(link.split(' --> ')).size === 2);
                const head = pick(random, ['', '', '    direction: TB\n']);
                return [write(items, links.slice(0, 2), head), write(next, links.slice(1), head)];
            };

            const host = (): HTMLElement => document.querySelector('#host') as HTMLElement;
            const acts: Record<string, number> = {};
            let marks = 0;

            type Graph = MarkdagDiagram | MarkdagEditor;
            // 1 つの図で操作の列をして、終わりの姿を返す。from が undefined なら差分を出さない
            const play = async (seed: number, before: string, after: string, isShown: boolean): Promise<{ shape: string; done: string[] }> => {
                const random = randomOf(seed + 1000);
                const done: string[] = [];
                const options = { details: pick(random, ['always', 'click', 'hover'] as const), resolveIcon: () => lab.svg(9), ...(isShown ? { diffFrom: before } : {}) };
                const graph: Graph = kind === 'edit' ? lab.edit(after, options) : lab.draw(after, { ...options, interaction: pick(random, ['view', 'edit'] as const) });
                const { view } = graph;
                const search = lab.core.attachSearch(view);
                const ids = (): number[] => view.getDocument()?.parsed.nodes.map((node) => node.id) ?? [];
                const press = (key: string, extra: KeyboardEventInit = {}): void => void (document.activeElement ?? host()).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
                const type = (selector: string, text: string): HTMLInputElement | null => {
                    const input = document.querySelector<HTMLInputElement>(selector);
                    if (!input) return null;
                    input.focus();
                    input.value = text;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    return input;
                };
                const boxOf = (id: number): HTMLElement | null => {
                    const node = document.querySelector<HTMLElement>(`.mdag-nodes > .mdag-node[data-id="${id}"]`);
                    return node && node.style.display !== 'none' ? node.querySelector<HTMLElement>('.mdag-content') : null;
                };
                const select = (id: number, shiftKey = false): boolean => {
                    const box = boxOf(id);
                    if (!box) return false;
                    const { x, y } = box.getBoundingClientRect();
                    for (const name of ['pointerdown', 'pointerup']) box.dispatchEvent(new PointerEvent(name, { bubbles: true, clientX: x + 2, clientY: y + 2, button: 0, pointerId: 1, isPrimary: true, shiftKey }));
                    host().focus();
                    return true;
                };
                view.setTransform({ x: 40, y: 260, k: 1 });
                const common: Array<[string, () => void | Promise<void>]> = [
                    ['開閉', () => {
                        const id = pick(random, ids());
                        const folded = new Set(view.getFolded());
                        if (!folded.delete(id)) folded.add(id);
                        view.setFolded([...folded]);
                    }],
                    ['線を選ぶ', () => {
                        const lines = view.getDocument()?.model.relations ?? [];
                        const edges = [...document.querySelectorAll<SVGElement>('.mdag-edge')].map((edge) => edge.dataset.key ?? '').filter((key) => key !== '').sort();
                        view.selectEdge(lines.length > 0 && edges.length > 0 ? pick(random, edges) : null);
                    }],
                    ['グループを選ぶ', () => view.selectGroup(pick(random, ['be', 'fe', 'ops', null]))],
                    ['選択を外す', () => {
                        view.selectEdge(null);
                        view.selectGroup(null);
                    }],
                    ['詳細の見せ方', () => view.setOptions({ details: pick(random, ['always', 'click', 'hover'] as const) })],
                    ['検索', async () => {
                        // 検索は画面に見えている一致から始めるので、残像で場所がずれても同じ一致から始まるように、図を外へ出しておく
                        view.setTransform({ x: 40, y: 5000, k: 1 });
                        search.open();
                        type('.mdag-search-input', pick(random, ['項目', '詳細', 'env', '運用', 'ない文字', '設']));
                        for (let count = random(3); count > 0; count--) press('Enter');
                        await painted();
                        if (random(2) === 0) search.close();
                    }],
                    ['検索を閉じる', () => search.close()],
                    ['チェックボックス', () => {
                        const boxes = [...document.querySelectorAll<HTMLInputElement>('.mdag-nodes .mdag-content input[type="checkbox"]')].filter((box) => box.closest('[data-diff-only]') === null && box.offsetWidth > 0);
                        if (boxes.length > 0) pick(random, boxes).click();
                    }],
                    // 詳細かタグの消えたノードの印は、差分を出している間だけのものなので、押す相手に入れない
                    ['吹き出し', () => {
                        const notes = [...document.querySelectorAll<HTMLElement>('.mdag-nodes .mdag-note-mark')].filter((mark) => mark.offsetWidth > 0 && (mark.closest('.mdag-node') as HTMLElement).dataset.hasDetails === '');
                        if (notes.length > 0) pick(random, notes).click();
                    }],
                    ['表示位置', () => view.setTransform({ x: random(200), y: random(300), k: 0.5 + random(10) / 5 })],
                ];
                const viewing = graph as MarkdagDiagram;
                const editing = graph as MarkdagEditor;
                const own: Array<[string, () => void | Promise<void>]> =
                    kind === 'view'
                        ? [
                              ['タスクを進める', () => void viewing.toggleTasks([pick(random, ids())])],
                              ['同じ原文で更新', () => void viewing.update(viewing.source, isShown && viewing.getDiff() !== null ? { diffFrom: before } : {})],
                          ]
                        : [
                              ['ノードを選ぶ', () => void select(pick(random, ids()), random(3) === 0)],
                              ['選択を解く', () => {
                                  host().focus();
                                  press('Escape');
                              }],
                              ['タスク', () => {
                                  if (select(pick(random, ids()))) press('x');
                              }],
                              ['名前', () => {
                                  if (!select(pick(random, ids()))) return;
                                  press('Enter');
                                  if (type('.mdag-editor-name-input', `書き直し ${random(9)}`)) press(pick(random, ['Enter', 'Escape']));
                              }],
                              ['子を足す', () => {
                                  if (!select(pick(random, ids()))) return;
                                  press('Tab');
                                  if (type('.mdag-editor-name-input', `子 ${random(9)}`)) press('Enter');
                              }],
                              ['消す', () => {
                                  if (select(pick(random, ids()))) press('Delete');
                              }],
                              ['元に戻す', () => void editing.undo()],
                              ['やり直す', () => void editing.redo()],
                          ];
                const steps = 5 + random(6);
                // 列の途中か終わりで既読にする。時間をかけるときは、薄れている間も操作を続ける
                const clearAt = random(3) === 0 ? random(steps) : steps;
                const fadeMs = pick(random, [0, 30]);
                let cleared: Promise<void> | null = null;
                for (let step = 0; step <= steps; step++) {
                    if (step === clearAt) {
                        if (isShown) marks += document.querySelectorAll('[class*="mdag-diff"]').length;
                        done.push(`既読 ${fadeMs}`);
                        cleared = isShown ? graph.clearDiff(fadeMs) : Promise.resolve();
                        // 次の操作は、既読を始めたあとと、始める前 (同じコードの続き) のどちらもある
                        if (random(2) === 0) await Promise.resolve();
                    }
                    if (step === steps) break;
                    const [name, act] = pick(random, [...common, ...own, ...own]);
                    done.push(name);
                    if (isShown) acts[name] = (acts[name] ?? 0) + 1;
                    await act();
                }
                await cleared;
                // 書きかけの入力を閉じ、表示位置をそろえる (検索と吹き出しの移動は、残像のある図とない図で違ってよい)
                if (kind === 'edit') for (let count = 0; count < 3; count++) press('Escape');
                if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                view.setTransform({ x: 40, y: 260, k: 1 });
                await Promise.all([...document.querySelectorAll('img')].map((image) => image.decode().catch(() => undefined)));
                await lab.sleep(180);
                await painted();
                const rest = document.querySelectorAll('[class*="mdag-diff"], [data-diff-only], [data-diff], [data-diff-yield], [data-diff-fading], [data-diff-plain], [data-diff-task], [data-diff-milestone]').length;
                const shape = [
                    `印の残り ${rest}`,
                    'source' in graph ? graph.source : graph.getSource(),
                    `閉じた枝 ${view.getFolded()}`,
                    `チェック ${[...document.querySelectorAll<HTMLInputElement>('#host input[type="checkbox"]')].map((box) => Number(box.checked)).join('')}`,
                    host().outerHTML,
                ].join('\n');
                search.destroy();
                return { shape: tidy(shape), done };
            };
            // 見え方に関わらない違いをそろえる: 図ごとの番号、空の style、隠れているノードと吹き出しに残る最後の場所、属性と style の並び、
            // 検索が塊と並ぶ文字を包む属性のない span
            const tidy = (shape: string): string =>
                shape
                    .replace(/mdag-svg\d+/g, 'mdag-svg')
                    .replace(/mdag-\d+-/g, 'mdag-')
                    .replace(/mdag-search-\d+/g, 'mdag-search')
                    .replace(/ style=""/g, '')
                    .replace(/ style="([^"]*)"/g, (_, style: string) => ` style="${style.split('; ').map((part) => part.replace(/;$/, '')).filter((part) => !(style.includes('display: none') && part.startsWith('transform'))).sort().join('; ')}"`)
                    .replace(/<([\w-]+)((?: [\w-]+(?:="[^"]*")?)+)/g, (_, name: string, attributes: string) => `<${name} ${(attributes.match(/[\w-]+(?:="[^"]*")?/g) ?? []).sort().join(' ')}`)
                    .replace(/<span>([^<]*)<\/span>/g, '$1')
                    .replace(/(<div class="mdag-popover"[^>]* hidden="") style="[^"]*"/g, '$1')
                    .replace(/></g, '>\n<');
            // 地の範囲は、画面の矩形を図の座標に戻して決める。矩形を 1/60 px に丸めて答える Firefox では、決めたときの表示位置で端数が変わるので、
            // その分だけ、地の範囲の数の違いを許す
            const slack = isRounded ? 0.01 : 0;
            const isSame = (one: string, other: string): boolean => {
                if (one === other) return true;
                const split = (shape: string): { rest: string; ground: number[] } => {
                    const ground: number[] = [];
                    const rest = shape.replace(/<div class="mdag-ground"[^>]*>/g, (tag) =>
                        tag.replace(/-?\d+(?:\.\d+)?/g, (number) => {
                            ground.push(Number(number));
                            return '~';
                        }),
                    );
                    return { rest, ground };
                };
                const [a, b] = [split(one), split(other)];
                return a.rest === b.rest && a.ground.every((number, at) => Math.abs(number - (b.ground[at] as number)) <= slack);
            };
            const wrong: string[] = [];
            for (let seed = from as number; seed < (to as number); seed++) {
                const [before, after] = pairOf(randomOf(seed));
                const plain = await play(seed, before, after, false);
                const diff = await play(seed, before, after, true);
                if (diff.done.join() !== plain.done.join()) wrong.push(`${seed}: 操作の列が違う\n${plain.done.join(' → ')}\n${diff.done.join(' → ')}`);
                if (isSame(diff.shape, plain.shape)) continue;
                const [want, got] = [plain.shape.split('\n'), diff.shape.split('\n')];
                const at = got.findIndex((line, index) => line !== want[index]);
                wrong.push(`${seed}: ${diff.done.join(' → ')}\n差分なし: ${want.slice(Math.max(0, at - 1), at + 3).join('\n  ')}\n既読: ${got.slice(Math.max(0, at - 1), at + 3).join('\n  ')}`);
            }
            return { wrong, acts, marks };
        },
        [kind, from, to, test.info().project.name === 'firefox'] as const,
    );

const BLOCK = 25;
for (const kind of ['view', 'edit'] as const) {
    for (let block = 0; block < 6; block++) {
        const [from, to] = [block * BLOCK, (block + 1) * BLOCK];
        test(`${kind === 'view' ? '閲覧の図' : 'GUI 編集'}: 操作の列 ${from}〜${to - 1} のあと既読にした図が、差分を出さずに同じ操作をした図と、DOM もチェックボックスも同じ`, async ({ page }) => {
            test.setTimeout(120_000);
            const errors: string[] = [];
            page.on('pageerror', (error) => errors.push(error.message));
            const { wrong, acts, marks } = await run(page, kind, from, to);
            expect(wrong.slice(0, 2).join('\n\n'), `${wrong.length} 件`).toBe('');
            expect(errors).toEqual([]);
            expect(Object.keys(acts).length).toBeGreaterThan(10);
            expect(marks).toBeGreaterThan(200);
        });
    }
}

test('薄れる動きが残っているうちに配置し直しても、ノードの大きさと場所が、差分を出さない図と同じ', async ({ page }) => {
    const found = await page.evaluate(async () => {
        const { lab } = window as unknown as DiffLabWindow;
        const before = '# 計画\n\n- [ ] 項目 `符号`\n- 二 `符号`\n- 三\n';
        const after = '# 計画\n\n- [ ] 項目 `符号` 足した\n- 二 `符号`\n- 足す `符号`\n';
        const look = (): string => [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node, .mdag-underline')].map((element) => `${element.dataset.id} ${element.style.transform} ${element.getAttribute('y1') ?? ''}`).join('\n');
        lab.draw(after);
        const plain = look();
        const cleared: string[] = [];
        for (const ms of [0, 30, 200]) {
            const diagram = lab.draw(after, { diffFrom: before });
            await lab.sleep(40);
            await diagram.clearDiff(ms);
            // 既読の配置と、そのすぐあとの配置
            diagram.view.setOptions({ details: 'click' });
            cleared.push(look());
        }
        return { plain, cleared };
    });
    for (const look of found.cleared) expect(look).toBe(found.plain);
});

test.describe('出し消しの繰り返し', () => {
    const cycle = async (page: Page, times: number, isShown = true): Promise<void> =>
        page.evaluate(async ([times, isShown]) => {
            const target = window as unknown as DiffLabWindow & { diagram?: MarkdagDiagram };
            const { lab } = target;
            const head = '---\nmarkdag:\n    groups:\n        be: { label: 裏 }\n        fe: { label: 表, boundary: true }\n    relations:\n        depends:\n            - $a --> $b\n---\n\n# 計画\n\n';
            const before = `${head}- 一 \`符号\` %be $a\n    > 詳細 前\n- 二 #env:a $b\n- 消える %fe\n    - 消える 子\n- 動く $c\n`;
            const after = `${head}- 一 \`符号\` 足した %fe $a\n    > 詳細 後\n- 二 #env:b $b\n    - 動く $c\n- 足す ![図](/e2e/revert-a.svg)\n    - [ ] 子\n`;
            target.diagram ??= lab.draw(after);
            const { diagram } = target;
            const { view } = diagram;
            for (let count = 0; count < times; count++) {
                diagram.update(after, isShown ? { diffFrom: before } : {});
                const ids = view.getDocument()?.parsed.nodes.map((node) => node.id) ?? [];
                // 中身を作り直す操作も挟む
                if (count % 4 === 0) view.setFolded([ids[2] as number]);
                if (count % 4 === 1) view.selectGroup('fe');
                if (count % 4 === 2) document.querySelector<HTMLElement>('.mdag-nodes .mdag-note-mark')?.click();
                if (count % 5 === 0) await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                await diagram.clearDiff(count % 3 === 0 ? 5 : 0);
                view.selectGroup(null);
                view.setFolded([]);
            }
            await lab.sleep(500);
        }, [times, isShown] as const);

    test('100 回出し消ししても、要素、受け口、監視、タイマー、動きが増えない', async ({ page }) => {
        await page.addInitScript(() => {
            const listeners = new Map<EventTarget, Map<string, Set<unknown>>>();
            const { addEventListener, removeEventListener } = EventTarget.prototype;
            EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
                const target = this ?? window;
                const types = listeners.get(target) ?? new Map<string, Set<unknown>>();
                listeners.set(target, types.set(type, (types.get(type) ?? new Set()).add(listener)));
                addEventListener.call(target, type, listener, options);
            };
            EventTarget.prototype.removeEventListener = function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
                listeners.get(this ?? window)?.get(type)?.delete(listener);
                removeEventListener.call(this ?? window, type, listener, options);
            };
            const watched = new Map<ResizeObserver, Set<Element>>();
            const { observe, unobserve, disconnect } = ResizeObserver.prototype;
            ResizeObserver.prototype.observe = function (element, options) {
                watched.set(this, (watched.get(this) ?? new Set()).add(element));
                observe.call(this, element, options);
            };
            ResizeObserver.prototype.unobserve = function (element) {
                watched.get(this)?.delete(element);
                unobserve.call(this, element);
            };
            ResizeObserver.prototype.disconnect = function () {
                watched.delete(this);
                disconnect.call(this);
            };
            const timers = new Set<number>();
            const { setTimeout, clearTimeout, requestAnimationFrame, cancelAnimationFrame } = window;
            window.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
                const id = setTimeout(() => (timers.delete(id), run()), ms, ...rest);
                timers.add(id);
                return id;
            }) as typeof window.setTimeout;
            window.clearTimeout = (id) => (timers.delete(id as number), clearTimeout(id));
            const frames = new Set<number>();
            window.requestAnimationFrame = (run) => {
                const id = requestAnimationFrame((time) => (frames.delete(id), run(time)));
                frames.add(id);
                return id;
            };
            window.cancelAnimationFrame = (id) => (frames.delete(id), cancelAnimationFrame(id));
            (window as unknown as { census: () => unknown }).census = () => {
                const counts: Record<string, number> = {};
                for (const [target, types] of listeners) {
                    // 図から外した要素の受け口は、要素と一緒に消える
                    if (target instanceof Node && !target.isConnected) continue;
                    const owner = target instanceof MediaQueryList ? 'MediaQueryList' : target instanceof Element ? 'Element' : target.constructor.name;
                    for (const set of types.values()) if (set.size > 0) counts[owner] = (counts[owner] ?? 0) + set.size;
                }
                return { listeners: counts, watched: [...watched.values()].reduce((sum, set) => sum + set.size, 0), timers: timers.size, frames: frames.size, elements: document.querySelectorAll('*').length, animations: document.getAnimations().length, marks: document.querySelectorAll('[class*="mdag-diff"], [data-diff], [data-diff-only]').length, highlights: CSS.highlights?.size ?? 0 };
            };
        });
        await page.reload();
        await page.waitForFunction(() => 'lab' in window);
        const census = (): Promise<{ marks: number; elements: number; watched: number; listeners: Record<string, number> }> => page.evaluate(() => (window as unknown as { census: () => never }).census());
        // 比べる相手は、差分を 1 度も出していない図
        await cycle(page, 4, false);
        const first = await census();
        await cycle(page, 100);
        const last = await census();
        expect(last).toEqual(first);
        expect(first.marks).toBe(0);
        expect(first.elements).toBeGreaterThan(50);
        expect(first.watched).toBeGreaterThan(0);
        expect(first.listeners.Element).toBeGreaterThan(0);
    });

    test('100 回出し消ししても、メモリと、ブラウザが持つ要素と受け口が増えない', async ({ page, browserName }) => {
        test.skip(browserName !== 'chromium', 'メモリは Chromium でしか読めない');
        const session = await page.context().newCDPSession(page);
        await session.send('Performance.enable');
        const read = async (): Promise<Record<string, number>> => {
            for (let count = 0; count < 3; count++) await session.send('HeapProfiler.collectGarbage');
            const { metrics } = await session.send('Performance.getMetrics');
            const of = (name: string): number => metrics.find((metric) => metric.name === name)?.value ?? NaN;
            return { heap: of('JSHeapUsedSize'), nodes: of('Nodes'), listeners: of('JSEventListeners') };
        };
        // 初めの 100 回ほどは、差分のない更新でも同じだけ増える (実行エンジンの準備)
        await cycle(page, 150);
        const first = await read();
        await cycle(page, 100);
        const last = await read();
        expect(last.nodes).toBeLessThanOrEqual((first.nodes ?? 0) + 20);
        expect(last.listeners).toBeLessThanOrEqual((first.listeners ?? 0) + 5);
        expect((last.heap ?? NaN) - (first.heap ?? NaN)).toBeLessThan(250_000);
    });
});
