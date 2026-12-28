// 図を差し替える、配置をやり直す、既読にする、吹き出しを開くの途中で、アプリのコードが同期で動く所の全部を、
// そこですること × 差分のあるなしの表で確かめる。
// 動く所は、まず何もせずに 1 度通して呼ばれた順に書き留め、その 1 つずつの中で操作をする。場所を手で挙げないので、増えても漏れない。
// どの組でも、次のことを見る: 図の全体が、最後に渡したドキュメントだけを初めから描いた図と同じになる (同じ番号の要素が 2 つない、
// 前のドキュメントの要素や差分の印と層が残らない)、既読にすると差分のない図に戻る、getDocument が最後に渡したものを返す、吹き出しの中身が
// 今のドキュメントのもの、替えたあとの外側が配置や吹き出しをもう 1 度知らせない、例外が出ない。
// 差し替えで前の図を片付けている間の吹き出しの開閉は、何もしないのと同じ結果になる
import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { DiffLabWindow } from './diff-view-harness';
import { SCENES, type Scene } from './diff-view-midway-scenes';

type View = MarkdagDiagram['view'];

interface Outcome {
    // 何もせずに通したときに呼ばれた所
    places: string[];
    runs: number;
    wrong: string[];
}

interface MidwayPage extends DiffLabWindow {
    midway: (scene: Scene) => Promise<Outcome>;
}

const install = (page: Page): Promise<void> =>
    page.evaluate(() => {
        const { lab } = window as unknown as MidwayPage;
        const { core } = lab;
        // 呼ばれた所の記録と、armed 番目に呼ばれたときに 1 度だけすること
        let log: string[] = [];
        // 中ですることが済んだときの、記録の長さ
        let doneAt = Infinity;
        // 吹き出しの開閉の知らせ
        let events: string[] = [];
        let isPinned = true;
        let armed = -1;
        let run: (() => void) | null = null;
        // 次の配置の知らせの中で 1 度だけすること
        let follow: (() => void) | null = null;
        const reach = (place: string): void => {
            log.push(place);
            if (run === null || log.length - 1 !== armed) return;
            const act = run;
            run = null;
            act();
            doneAt = log.length;
        };
        // ドキュメントを替えたか図を片付けたあと、外側が続けて呼んではいけない受け口
        const ENDED = ['layoutOverride', 'decorateNode', 'onLayout', 'beforeDetailsShow', 'onDetailsShow', 'onDetailsHide', 'overlay within'];
        const hostAttributes = ['data-diff', 'data-diff-fading', 'data-diff-yield', 'data-edge-selected', 'data-details', 'data-tags'];
        const isTold = { value: false };
        const told = (place: string): void => {
            if (isTold.value) reach(place);
        };
        customElements.define(
            'x-probe',
            class extends HTMLElement {
                static observedAttributes = ['class'];
                private place = 'node';
                constructor() {
                    super();
                    told('constructor');
                }
                connectedCallback(): void {
                    this.place = this.closest('.mdag-popover') ? 'popover' : 'node';
                    told(`connected ${this.place}`);
                }
                disconnectedCallback(): void {
                    told(`disconnected ${this.place}`);
                }
                attributeChangedCallback(): void {
                    told(`attribute ${this.isConnected ? this.place : 'detached'}`);
                }
            },
        );
        document.addEventListener('blur', ({ target }) => told(`blur ${target instanceof Element && target.closest('.mdag-popover') ? 'popover' : 'node'}`), { capture: true });
        customElements.define(
            'x-host',
            class extends HTMLElement {
                static observedAttributes = hostAttributes;
                attributeChangedCallback(name: string): void {
                    told(`host ${name}`);
                }
            },
        );
        customElements.define(
            'x-over',
            class extends HTMLElement {
                static observedAttributes = ['style', 'hidden'];
                attributeChangedCallback(): void {
                    told('overlay style');
                }
            },
        );

        type Given = { parsed: ReturnType<typeof core.parseDocument>; model: ReturnType<typeof core.buildModel>; source: string };
        const read = (source: string): Given => {
            const parsed = core.parseDocument(source);
            return { parsed, model: core.buildModel(parsed.nodes, parsed.frontmatter), source };
        };
        const diffOf = (base: string | null, source: string): ReturnType<typeof core.prepareViewDiff> | null => (base === null ? null : core.prepareViewDiff(base, source));

        const layoutOverride: RenderOptions['layoutOverride'] = (graph) => {
            told('layoutOverride');
            let y = 0;
            return { rects: new Map(graph.nodes.map(({ id, width, height, depth }) => [id, { x: depth * 200, y: (y += 60), width, height }])), edges: [] };
        };
        const createView = (scene: Scene): { view: View; host: HTMLElement } => {
            const host = document.createElement('x-host');
            host.id = 'host';
            host.style.display = 'block';
            document.body.replaceChildren(host);
            const place = (name: string) => (): void => told(name);
            const view = new core.MarkdagView(host, {
                decorateNode: () => (told('decorateNode'), null),
                onDetailsHide: (node) => (events.push(`閉じた ${node.id}`), told('onDetailsHide')),
                beforeDetailsShow: () => (told('beforeDetailsShow'), true),
                onDetailsShow: (node, pinned) => ((isPinned = pinned), events.push(`開いた ${node.id}`), told('onDetailsShow')),
                onLayout: () => {
                    const act = follow;
                    follow = null;
                    act?.();
                    told('onLayout');
                },
                onTransform: place('onTransform'),
                onFoldChange: place('onFoldChange'),
                onSelectEdge: place('onSelectEdge'),
                onSelectGroup: place('onSelectGroup'),
            });
            view.setOptions({ animate: false, layoutOverride: scene.hasOverride ? layoutOverride : null });
            return { view, host };
        };

        // 図の全体 (吹き出しと凡例のほか)。図ごとの番号、属性の並び、ズームのしかたで変わるものをそろえる
        const shapeOf = (host: HTMLElement): string => {
            const copy = new DOMParser().parseFromString(host.outerHTML, 'text/html').body.firstElementChild as HTMLElement;
            for (const gone of copy.querySelectorAll('.mdag-popover, .mdag-overlays, marker, .mdag-diff-blur > *')) gone.remove();
            for (const hidden of copy.querySelectorAll<HTMLElement>('.mdag-node')) if (hidden.style.display === 'none') hidden.remove();
            for (const element of copy.querySelectorAll('.mdag-ground, .mdag-pan, .mdag-canvas, .mdag-diff-pulse, .mdag-viewport')) for (const name of ['style', 'data-place']) element.removeAttribute(name);
            for (const element of [copy, ...copy.querySelectorAll('*')]) {
                element.removeAttribute('marker-end');
                const attributes = [...element.attributes].map(({ name, value }) => [name, value] as const).filter(([name, value]) => name !== 'data-pinned' && (value !== '' || !['style', 'class'].includes(name)));
                for (const { name } of [...element.attributes]) element.removeAttribute(name);
                for (const [name, value] of attributes.sort(([a], [b]) => (a < b ? -1 : 1))) element.setAttribute(name, value);
            }
            return copy.outerHTML.replace(/mdag-svg\d+/g, 'mdag-svg').replace(/mdag-\d+-/g, 'mdag-');
        };

        const references = new Map<string, string>();
        // given だけを初めから描いた図
        const referenceOf = (scene: Scene, given: Given, base: string | null, folded: number[]): string => {
            const key = JSON.stringify([scene.name, given.source, base, folded]);
            const known = references.get(key);
            if (known !== undefined) return known;
            const { view, host } = createView(scene);
            // 閉じた枝の中のノードは、1 度も描いていなければ要素がない。開閉を保ったまま渡し直して、どちらもその形にする
            view.setDocument(given.parsed, given.model, false);
            view.setFolded(folded);
            view.setDocument(given.parsed, given.model, false, diffOf(base, given.source));
            view.setTransform({ x: 0, y: 0, k: 1 });
            const shape = shapeOf(host);
            view.destroy();
            references.set(key, shape);
            return shape;
        };

        const OTHER = '---\nmarkdag: { details: click }\n---\n\n# 別\n\n> 別の詳細 <x-probe></x-probe>\n\n## 別の二\n\n### 別の三\n';
        const FAR = '# 遠い\n\n## 相手\n';
        const markOf = (id: number | undefined): HTMLElement | null => document.querySelector<HTMLElement>(`.mdag-node[data-id="${id}"] .mdag-note-mark`);
        // click() は、同じ要素の click() の途中では何もしないので、押したときと同じイベントを送る
        const press = (id: number): void => void markOf(id)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        // Esc で閉じる (図の上にポインタがあるときに効く)
        const close = (): void => {
            document.querySelector('.mdag-viewport')?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        };
        // 図の外側を押す (固定した吹き出しが閉じる)
        const pressOutside = (): void => void document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
        // toggle は吹き出しの開閉。opened は、id の吹き出しを開くか閉じる途中にしたあと、開いているはずのノード (null なら閉じている)。
        // 図の差し替えの途中で、もう新しいドキュメントを受け取っていれば、どれが残るかは段によるので決めず、中身と知らせがそろっているかだけを見る。
        // 固定して開いている (その途中を含む) ノードの印は、もう 1 度押すと閉じる。
        // folds は、その前に 4 の枝を閉じる。later は、次の配置の知らせの中で 3 の印を押す (差し替えだけで使う)
        type Act = {
            name: string;
            to?: 'same' | 'other';
            base?: string | null;
            folds?: boolean;
            later?: boolean;
            toggle?: { run: (id: number) => void; opened: (id: number, op: Scene['op']) => number | null };
        };
        const TOGGLES: readonly Act[] = [
            { name: '別のノードの吹き出しを開く', toggle: { run: () => press(1), opened: () => 1 } },
            { name: '2 番目のノードの吹き出しを開く', toggle: { run: () => press(2), opened: () => 2 } },
            { name: '同じノードの印をもう 1 度押す', toggle: { run: (id) => press(id), opened: (id, op) => (op === 'open' ? null : id) } },
            { name: '吹き出しを閉じる', toggle: { run: close, opened: () => null } },
            { name: '閉じてから、同じノードの吹き出しを開く', toggle: { run: (id) => (close(), press(id)), opened: (id) => id } },
            { name: '別のノードの印を 2 回押す', toggle: { run: () => (press(1), press(1)), opened: () => null } },
            { name: '別のノードの吹き出しを開いてから、外側を押す', toggle: { run: () => (press(1), pressOutside()), opened: () => null } },
            { name: '枝を閉じてから、別のノードの吹き出しを開く', folds: true, toggle: { run: () => press(1), opened: () => 1 } },
            { name: '枝を閉じてから、すぐ既読', folds: true },
        ];
        const GIVE_TOGGLES: readonly Act[] = [{ name: '別のノードの吹き出しを開き、配置の知らせの中でもう 1 つ開く', later: true, toggle: { run: () => press(1), opened: () => null } }];
        const ACTS: readonly Act[] = [
            { name: '同じ parsed (差分なし)', to: 'same', base: null },
            { name: '同じ parsed (別の差分)', to: 'same', base: FAR },
            { name: '別の parsed (差分なし)', to: 'other', base: null },
            { name: '別の parsed (差分あり)', to: 'other', base: FAR },
            { name: 'すぐ既読' },
            { name: '図の片付け' },
        ];
        // 既読は描き終えてから始まるので、長さで変わるのは、既読の途中に頼むときだけ
        const READ_ACTS: readonly Act[] = [{ name: '時間をかけた既読' }];
        const BUILDING: readonly string[] = ['decorateNode', 'constructor', 'connected node'];
        const other = read(OTHER);

        interface Run {
            places: string[];
            wrong: string[];
            didAct: boolean;
            // 終わったときに開いている吹き出しのノード (なければ空) と、それまでの開閉の知らせ (このあと確かめのために既読にする分は入れない)
            opened: string;
            events: string[];
        }
        // quiet は、何もせずに通したときの結果
        const runOnce = async (scene: Scene, startBase: string | null, nextBase: string | null, act: Act | null, at: number, quiet: Run | null): Promise<Run> => {
            const wrong: string[] = [];
            const onError = (event: ErrorEvent): void => {
                wrong.push(`例外 ${event.message}`);
                event.preventDefault();
            };
            window.addEventListener('error', onError);
            isTold.value = false;
            const { view, host } = createView(scene);
            const start = read(scene.start);
            const next = scene.next === undefined ? start : read(scene.next);
            // 最後に渡したものと、残るはずの差分の相手
            let last = { given: start, base: startBase };
            view.setDocument(start.parsed, start.model, false, diffOf(startBase, start.source));
            if (scene.edge !== undefined) view.selectEdge(scene.edge);
            if (scene.group !== undefined) view.selectGroup(scene.group);
            const mark = markOf(scene.popover);
            const isOpening = scene.op === 'open' || scene.op === 'hover';
            markOf(isOpening ? scene.from : scene.popover)?.click();
            if (scene.focus !== undefined) {
                document.querySelector<HTMLElement>(scene.focus)?.focus();
                if (!document.activeElement?.matches(scene.focus)) wrong.push('フォーカスが当たらない');
            }
            const overlays: HTMLElement[] = [];
            if (scene.hasOverlay) {
                for (const node of [1, 2]) {
                    const element = document.createElement('x-over');
                    overlays.push(element);
                    view.attachOverlay(element, { target: { node }, place: 'bottom', within: () => (told('overlay within'), { left: 0, right: 2000 }) });
                }
            }
            const waits: Promise<unknown>[] = [];
            doneAt = Infinity;
            let isDestroyed = false;
            let didAct = false;
            // 差し替えで、新しいドキュメントを受け取る前に操作したか
            let isEarly = false;
            let openedLast = '';
            let eventsLast: string[] = [];
            follow = null;
            log = [];
            events = [];
            isPinned = true;
            armed = at;
            run =
                act === null
                    ? null
                    : () => {
                          didAct = true;
                          isEarly = scene.op === 'give' && view.getDocument()?.parsed !== next.parsed;
                          if (act.folds) view.setFolded([4]);
                          if (act.later) follow = () => press(3);
                          if (act.to !== undefined) {
                              const given = act.to === 'same' ? last.given : other;
                              last = { given, base: act.base ?? null };
                              view.setDocument(given.parsed, given.model, false, diffOf(last.base, given.source));
                          } else if (act.name === '図の片付け') {
                              isDestroyed = true;
                              view.destroy();
                          } else if (act.toggle !== undefined) act.toggle.run(scene.popover ?? 0);
                          else {
                              last = { ...last, base: null };
                              waits.push(view.clearDiff(act.name === '時間をかけた既読' ? 15 : 0));
                          }
                      };
            isTold.value = true;
            try {
                if (scene.op === 'give') {
                    const diff = diffOf(nextBase, next.source);
                    last = { given: next, base: nextBase };
                    view.setDocument(next.parsed, next.model, scene.fit === true, diff);
                } else if (scene.op === 'fold') view.setFolded(scene.folded ?? []);
                else if (scene.op === 'open') mark?.click();
                else if (scene.op === 'close') close();
                else if (scene.op === 'hover') {
                    // 重ねてから開くまでの待ちを短くする
                    const { setTimeout: wait } = window;
                    window.setTimeout = ((run: () => void, ms?: number) => wait(run, ms === 250 ? 0 : ms)) as typeof window.setTimeout;
                    mark?.closest('.mdag-box')?.dispatchEvent(new PointerEvent('pointerenter'));
                    window.setTimeout = wait;
                    await lab.sleep(5);
                } else {
                    last = { ...last, base: null };
                    waits.push(view.clearDiff(scene.op === 'read' ? 0 : 15));
                }
            } catch (error) {
                wrong.push(`例外 ${String(error)}`);
            }
            if (waits.length > 0) {
                await Promise.all(waits);
                await lab.sleep(0);
            }
            isTold.value = false;
            const places = log;
            const isReplaced = isDestroyed || act?.to !== undefined;
            // 重ねた要素は、文書が替わったら置き直すので、範囲はもう 1 度聞く
            const extra = log.slice(doneAt).filter((place) => ENDED.includes(place) && (isDestroyed || place !== 'overlay within'));
            if (isReplaced && extra.length > 0) wrong.push(`替えたあとに ${extra.join('、')}`);
            const popover = host.querySelector<HTMLElement>('.mdag-popover');
            if (isDestroyed) {
                if (host.innerHTML !== '' || host.getAttributeNames().sort().join() !== 'id,style') wrong.push(`片付けの残り ${host.outerHTML.slice(0, 200)}`);
            } else {
                const document_ = view.getDocument();
                if (document_?.parsed !== last.given.parsed || document_.model !== last.given.model) wrong.push(`getDocument が ${document_?.parsed.nodes[0]?.refText}`);
                if ((view.getDiff() === null) !== (last.base === null)) wrong.push(`getDiff が ${view.getDiff() === null ? 'null' : 'あり'}`);
                const ids = [...host.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map(({ dataset }) => dataset.id);
                if (new Set(ids).size !== ids.length) wrong.push(`番号 ${ids.join()}`);
                const pinned = [...host.querySelectorAll<HTMLElement>('.mdag-node[data-pinned]')].map(({ dataset }) => dataset.id).join();
                const opened = popover && !popover.hidden ? (popover.dataset.id ?? '') : '';
                openedLast = opened;
                eventsLast = [...events];
                if (pinned !== (isPinned ? opened : '')) wrong.push(`開いている印が「${pinned}」。吹き出しは「${opened}」`);
                if (act?.toggle !== undefined && scene.op === 'give') {
                    const last = events.at(-1);
                    if (opened === '' ? last?.startsWith('開いた') : last !== `開いた ${opened}`) wrong.push(`開いている吹き出しが「${opened}」。知らせは ${events.join('、')}`);
                    if (isEarly && quiet !== null) {
                        const isOpenedLater = act.later === true && quiet.opened === '' && markOf(3) !== null;
                        const wanted = isOpenedLater ? '3' : quiet.opened;
                        if (opened !== wanted) wrong.push(`開いている吹き出しが「${opened}」。正しくは「${wanted}」`);
                        if (act.later !== true && events.join() !== quiet.events.join()) wrong.push(`知らせが ${events.join('、')}。何もしなければ ${quiet.events.join('、')}`);
                    }
                } else if (act?.toggle !== undefined) {
                    // 問い合わせの中で開閉しても、外側はそのあとで開くので、外側のノードになる
                    const wanted = places[at] === 'beforeDetailsShow' ? scene.popover : act.toggle.opened(scene.popover ?? 0, scene.op);
                    if (opened !== String(wanted ?? '')) wrong.push(`開いている吹き出しが「${opened}」。正しくは「${wanted ?? ''}」`);
                    const told = events.at(-1);
                    if (wanted === null ? !told?.startsWith('閉じた') : told !== `開いた ${wanted}`) wrong.push(`知らせが ${events.join('、')}`);
                }
                if (popover && !popover.hidden) {
                    if (popover.childElementCount !== 1) wrong.push(`吹き出しの中身が ${popover.childElementCount} つ`);
                    const holder = document.createElement('div');
                    holder.innerHTML = last.given.parsed.nodes[Number(popover.dataset.id) - 1]?.details ?? '';
                    const copy = popover.cloneNode(true) as HTMLElement;
                    if (last.base === null && copy.querySelector('[data-diff-only], [class*="mdag-diff"]')) wrong.push('吹き出しに差分の印が残る');
                    for (const gone of copy.querySelectorAll('[data-diff-only]')) gone.remove();
                    const [got, want] = [copy, holder].map((element) => (element.textContent ?? '').replace(/\s+/g, ' ').trim());
                    if (got !== want) wrong.push(`吹き出しが「${got}」。正しくは「${want}」`);
                }
                const placed = (): string => overlays.map((element) => `${element.hidden} ${element.style.transform}`).join();
                const kept = placed();
                view.setTransform(view.getTransform());
                if (placed() !== kept) wrong.push(`重ねた要素が「${kept}」。正しくは「${placed()}」`);
                view.selectEdge(null);
                view.selectGroup(null);
                view.setTransform({ x: 0, y: 0, k: 1 });
                const folded = view.getFolded();
                const shapes = [{ name: '図', got: shapeOf(host), base: last.base }];
                if (last.base !== null) {
                    await view.clearDiff(0);
                    shapes.push({ name: '既読のあとの図', got: shapeOf(host), base: null });
                    if (popover && !popover.hidden && popover.querySelector('[data-diff-only], [class*="mdag-diff"]')) wrong.push('既読のあとの吹き出しに差分の印が残る');
                }
                view.destroy();
                for (const { name, got, base } of shapes) {
                    const want = referenceOf(scene, last.given, base, folded);
                    if (got === want) continue;
                    let from = 0;
                    while (got[from] === want[from]) from += 1;
                    wrong.push(`${name}が違う: …${got.slice(Math.max(0, from - 60), from + 80)}… 正しくは …${want.slice(Math.max(0, from - 60), from + 80)}…`);
                }
            }
            window.removeEventListener('error', onError);
            return { places, wrong, didAct, opened: openedLast, events: eventsLast };
        };

        (window as unknown as MidwayPage).midway = async (scene) => {
            const outcome: Outcome = { places: [], runs: 0, wrong: [] };
            const seen = new Set<string>();
            for (const startBase of scene.startBases) {
                for (const nextBase of scene.nextBases ?? [null]) {
                    const title = `[前の図 ${startBase === null ? '差分なし' : '差分あり'}${scene.next === undefined ? '' : `、渡す図 ${nextBase === null ? '差分なし' : '差分あり'}`}]`;
                    const quiet = await runOnce(scene, startBase, nextBase, null, -1, null);
                    for (const place of quiet.places) seen.add(place);
                    for (const text of quiet.wrong) outcome.wrong.push(`${title} 何もしない: ${text}`);
                    for (const [at, place] of quiet.places.entries()) {
                        for (const act of [...ACTS, ...(scene.op === 'read' || scene.op === 'fade' ? READ_ACTS : []), ...(scene.toggles ? TOGGLES : []), ...(scene.toggles && scene.op === 'give' ? GIVE_TOGGLES : [])]) {
                            if (act.to !== undefined && scene.keeps?.includes(place)) continue;
                            // 新しいノードを作って並べている途中の枝の開閉は、差分のない図でも崩れる (前からある動きとして別に扱う)
                            if (act.folds && scene.op === 'give' && BUILDING.includes(place)) continue;
                            const { wrong, didAct } = await runOnce(scene, startBase, nextBase, act, at, quiet);
                            outcome.runs += 1;
                            if (!didAct) wrong.push('そこまで進まなかった');
                            for (const text of wrong) outcome.wrong.push(`${title} ${at + 1} 番目の ${place} の中で ${act.name}: ${text}`);
                        }
                    }
                }
            }
            outcome.places = [...seen];
            return outcome;
        };
    });

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await install(page);
});

for (const scene of SCENES) {
    test(`${scene.name}: どこで何をしても、最後に渡したドキュメントだけの図になる`, async ({ page, browserName }, info) => {
        test.setTimeout(120_000);
        const { places, runs, wrong } = await page.evaluate((scene) => (window as unknown as MidwayPage).midway(scene), scene);
        info.annotations.push({ type: 'places', description: `${runs} 通り: ${places.join('、')}` });
        const expected = [...scene.places, ...(browserName === 'chromium' ? (scene.chromiumPlaces ?? []) : [])];
        expect(expected.filter((place) => !places.includes(place))).toEqual([]);
        if (wrong.length > 0) writeFileSync(info.outputPath('wrong.txt'), wrong.join('\n'));
        expect(wrong.slice(0, 12), `${wrong.length} / ${runs} 通りで違う`).toEqual([]);
    });
}
