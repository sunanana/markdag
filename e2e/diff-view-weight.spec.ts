// 差分を出している図を軽くする仕組みが、見た目を変えないことを確かめる: 図の倍率を図の層と中身に分けて持っても、描く場所が同じであること、
// 分け方を替える時機、変わったノードを後に重ねても、開閉の丸の上には出ないこと、消したあとに何も残らないこと。
// 重さの数字は、ここでは見ない (ほかの処理の影響で揺れるため、計測のツールで測る)
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { DiffLabWindow } from './diff-view-harness';

type WeightPage = DiffLabWindow & {
    diagram: MarkdagDiagram;
    // 図の層が持つ倍率と、中身に持たせた倍率
    shares: () => [outer: number, inner: number];
    // 図の層の中の全部の要素の、画面の上の矩形 (要素の名前と、x y 幅 高さ)
    places: () => Array<[string, number[]]>;
    canvas: () => HTMLElement;
};

const HEAD = `---
markdag:
    groups:
        be: { label: 裏, color: "rgb(200, 0, 0)" }
        fe: { label: 表, color: "rgb(0, 0, 200)", boundary: true }
RELATIONS---

# 計画

`;
const doc = (body: string, ...relations: string[]): string => HEAD.replace('RELATIONS', `    relations:\n        depends:\n${relations.map((relation) => `            - ${relation}\n`).join('')}`) + body;
const BEFORE = doc('- 変わらない $a\n    - 子\n    - 消える 子\n- 前の 見出し $b\n    - 甲 %fe\n    - 乙 %fe\n- [ ] 進める\n- 組に 入る\n- 消える $c\n- 動く 項目 $e\n    - 末\n- 受け手 $d\n- 終わり $z\n', '$a --> $d', '$b --> $z', '$c --> $z');
const AFTER = doc('- 変わらない $a\n    - 子\n- 後の 見出し $b\n    - 甲 %fe\n    - 乙 %fe\n    - 動く 項目 $e\n        - 末\n- [x] 進める\n- 組に 入る %be\n- 足す $n\n- 受け手 $d\n- 終わり $z\n', '$a --> $d', '$a --> $n', '$n --> $z');

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => (window as unknown as DiffLabWindow).lab !== undefined);
    await page.addStyleTag({ content: '#host { width: 1200px; height: 760px; }' });
    await page.evaluate(() => {
        const target = window as unknown as WeightPage;
        target.canvas = () => document.querySelector('.mdag-canvas') as HTMLElement;
        target.shares = () => [new DOMMatrix(target.canvas().style.transform).a, Number(target.canvas().style.getPropertyValue('--mdag-diff-raster') || '1')];
        target.places = () => {
            // 動きは同じ時刻に止めて読む
            for (const animation of document.getAnimations()) {
                animation.pause();
                animation.currentTime = 300;
            }
            return [...target.canvas().querySelectorAll('*')].flatMap((element): Array<[string, number[]]> => {
                // 中身を持つだけの層は、自分では何も描かない (1px 四方の大きさは倍率の分け方で変わる)
                if (element.closest('defs, filter') || element.matches('.mdag-diff-blur, .mdag-nodes, .mdag-controls, .mdag-diff-ghosts, .mdag-diff-tint, .mdag-diff-lines, .mdag-diff-lines div')) return [];
                const { x, y, width, height } = element.getBoundingClientRect();
                return [[`${element.localName}.${element.getAttribute('class') ?? ''}`, [x, y, width, height]]];
            });
        };
    });
});

const draw = (page: Page, options: RenderOptions = {}, next: string = AFTER): Promise<void> =>
    page.evaluate(
        async ({ before, next, options }) => {
            const target = window as unknown as WeightPage;
            target.diagram = target.lab.draw(next, { diffFrom: before, ...options });
            await target.lab.sleep(80);
        },
        { before: BEFORE, next, options },
    );

test('倍率を図の層と中身に分けて持っても、どの要素も、分けないときと同じ場所と大きさになる', async ({ page }) => {
    await draw(page);
    for (const k of [0.07, 0.31, 0.8, 1, 2.4]) {
        const found = await page.evaluate(async (k) => {
            const { diagram, lab, shares, places, canvas } = window as unknown as WeightPage;
            diagram.view.setTransform({ x: 123.4, y: 380.7, k });
            await lab.sleep(260);
            const [split, shared] = [shares(), places()];
            // 分けない形: 図の層が全部の倍率を持つ
            const { transform } = canvas().style;
            canvas().style.transform = transform.replace(/scale\(.*\)/, `scale(${k})`);
            canvas().style.setProperty('--mdag-diff-raster', '1');
            const ground = document.querySelector('.mdag-ground') as HTMLElement;
            const { transformOrigin } = ground.style;
            ground.style.removeProperty('transform-origin');
            const whole = places();
            canvas().style.transform = transform;
            canvas().style.setProperty('--mdag-diff-raster', String(split[1]));
            ground.style.transformOrigin = transformOrigin;
            const names = new Set(shared.flatMap(([name]) => name.split('.')[1]?.split(' ')));
            const gaps = shared.flatMap(([name, rect], index) => {
                const [other, wanted] = whole[index] as [string, number[]];
                const gap = Math.max(...rect.map((value, at) => Math.abs(value - (wanted[at] as number))));
                return name === other && gap < 0.1 ? [] : [`${name} ${rect.join()} / ${other} ${wanted.join()}`];
            });
            return { split, names: [...names], count: shared.length, gaps };
        }, k);
        const inner = Math.min(1, k);
        expect(found.split[1]).toBeCloseTo(inner, 6);
        expect(found.split[0]).toBeCloseTo(k / inner, 5);
        expect(found.names).toEqual(expect.arrayContaining(['mdag-ground', 'mdag-frame', 'mdag-edge', 'mdag-node', 'mdag-fold', 'mdag-diff-ghost', 'mdag-diff-line', 'mdag-diff-pulse', 'mdag-diff-copy', 'mdag-diff-glow']));
        expect(found.count).toBeGreaterThan(150);
        expect(found.gaps, `倍率 ${k}`).toEqual([]);
    }
});

test('ズームの間は中身の倍率を替えず、止まってから合わせる。半分より小さくなったときは待たない', async ({ page }) => {
    await draw(page);
    const seen = await page.evaluate(async () => {
        const { diagram, lab, shares } = window as unknown as WeightPage;
        const found: Array<[number, number, number]> = [];
        for (const [k, wait] of [[0.2, 0], [0.3, 0], [0.3, 400], [2, 0], [2, 400], [0.6, 0], [0.4, 0], [0.4, 400]] as const) {
            diagram.view.setTransform({ x: 10, y: 10, k });
            if (wait > 0) await lab.sleep(wait);
            const [outer, inner] = shares();
            found.push([k, inner, Math.round(outer * inner * 1e4) / 1e4]);
        }
        return found;
    });
    expect(seen.map(([, inner]) => inner)).toEqual([0.2, 0.2, 0.3, 0.3, 1, 1, 0.4, 0.4]);
    for (const [k, , shown] of seen) expect(shown).toBeCloseTo(k, 3);
});

test('画面で 0.5 画素に満たない線のぼかしは、かけない。薄さは残り、大きく見せるとぼかしが戻る', async ({ page }) => {
    await draw(page);
    const seen = await page.evaluate(async () => {
        const { diagram, lab } = window as unknown as WeightPage;
        const found: Array<[string, string]> = [];
        for (const pixels of [0.4, 0.6, 3, 0.4]) {
            diagram.view.setTransform({ x: 60, y: 300, k: pixels / window.devicePixelRatio });
            await lab.sleep(260);
            const { filter, opacity } = getComputedStyle(document.querySelector('.mdag-edge:not([data-diff])') as Element);
            found.push([filter === 'none' ? 'なし' : 'あり', opacity]);
        }
        return found;
    });
    expect(seen).toEqual([['なし', '0.55'], ['あり', '0.55'], ['あり', '0.55'], ['なし', '0.55']]);
    // ぼかしの強さを変数で変えていれば、見えるかどうかもその強さで決まる
    await page.addStyleTag({ content: '#host { --markdag-diff-blur: 4px; }' });
    await draw(page);
    const strong = await page.evaluate(async () => {
        const { diagram, lab } = window as unknown as WeightPage;
        diagram.view.setTransform({ x: 60, y: 300, k: 0.2 / window.devicePixelRatio });
        await lab.sleep(260);
        return getComputedStyle(document.querySelector('.mdag-edge:not([data-diff])') as Element).filter;
    });
    expect(strong).not.toBe('none');
});

test('倍率を変えずに画面の画素の密度だけが替わっても、次に動かしたときに、線のぼかしの有無が合う', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', '画面の画素の密度は Chromium でしか替えられない');
    const client = await page.context().newCDPSession(page);
    const setDensity = (deviceScaleFactor: number) => client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor, mobile: false });
    await setDensity(1);
    await draw(page);
    const seen: Array<[number, string]> = [];
    for (const density of [1, 2, 1]) {
        await setDensity(density);
        await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(density);
        seen.push(
            await page.evaluate(async () => {
                const { diagram, lab } = window as unknown as WeightPage;
                if (diagram.view.getTransform().k === 0.4) diagram.view.panBy(5, 0);
                else diagram.view.setTransform({ x: 60, y: 300, k: 0.4 });
                await lab.sleep(260);
                return [window.devicePixelRatio, getComputedStyle(document.querySelector('.mdag-edge:not([data-diff])') as Element).filter === 'none' ? 'なし' : 'あり'];
            }),
        );
    }
    expect(seen).toEqual([[1, 'なし'], [2, 'あり'], [1, 'なし']]);
});

test.describe('隠した所で全体表示にした図 (倍率が 0 になる) を、出してから見せる', () => {
    const OTHER = AFTER.replace('- 足す $n', '- 先に 入る\n    - 一\n    - 二\n- 足す $n');
    for (const [name, isDrawnFirst, wait, show] of [
        ['隠した所に描いて、出してすぐ全体表示', false, 0, 'fit'],
        ['隠した所に描いて、出して落ち着いてから全体表示', false, 200, 'fit'],
        ['出してある図を隠し、別の差分に替えて、出してすぐ全体表示', true, 0, 'fit'],
        ['出してある図を隠し、別の差分に替えて、出して落ち着いてから全体表示', true, 200, 'fit'],
        ['出してある図を隠し、別の差分に替えて、出して落ち着いてから倍率を戻す', true, 200, 'setTransform'],
    ] as const) {
        test(`${name}: 中身がすぐに見え、増えたものに重ねる印がそろう`, async ({ page }) => {
            const found = await page.evaluate(
                async ({ before, next, other, isDrawnFirst, wait, show }) => {
                    const { lab } = window as unknown as WeightPage;
                    const host = lab.host();
                    host.style.display = isDrawnFirst ? '' : 'none';
                    const diagram = lab.core.render(host, before, { animate: false });
                    if (isDrawnFirst) {
                        diagram.update(next, { diffFrom: before });
                        await lab.sleep(100);
                        host.style.display = 'none';
                    }
                    diagram.update(isDrawnFirst ? other : next, { diffFrom: before });
                    diagram.fit();
                    await lab.sleep(100);
                    const hidden = diagram.view.getTransform().k;
                    host.style.display = '';
                    if (wait > 0) await lab.sleep(wait);
                    if (show === 'fit') diagram.fit();
                    else diagram.view.setTransform({ x: 60, y: 300, k: 0.8 });
                    const { width } = document.querySelector('.mdag-nodes > .mdag-node .mdag-content')?.getBoundingClientRect() ?? { width: 0 };
                    await lab.sleep(300);
                    const marks = [...document.querySelectorAll('.mdag-diff-tint [data-pulse]')].map((mark) => mark.getBoundingClientRect());
                    const wanted = [...document.querySelectorAll('.mdag-nodes > [data-diff="added"] .mdag-box, .mdag-nodes .mdag-diff-ins')].flatMap((element) => [...element.getClientRects()]);
                    const near = (a: DOMRect, b: DOMRect): boolean => [a.x - b.x, a.y - b.y, a.width - b.width, a.height - b.height].every((gap) => Math.abs(gap) < 0.6);
                    diagram.destroy();
                    return { hidden, isVisible: width > 0, wanted: wanted.length > 1, missing: wanted.filter((rect) => !marks.some((mark) => near(mark, rect))).length, extra: marks.length - wanted.length };
                },
                { before: BEFORE, next: AFTER, other: OTHER, isDrawnFirst, wait, show },
            );
            expect(found).toEqual({ hidden: 0, isVisible: true, wanted: true, missing: 0, extra: 0 });
        });
    }
});

test('動かすだけのときは、図の層に何も書かない (外の層だけが動く)', async ({ page }) => {
    await draw(page);
    const seen = await page.evaluate(async () => {
        const { diagram, lab, canvas } = window as unknown as WeightPage;
        await lab.sleep(260);
        const before = canvas().getAttribute('style');
        const pan = document.querySelector('.mdag-pan') as HTMLElement;
        const at = pan.style.transform;
        // 同じ値の書き直しは属性に出ないので、呼ばれた数も見る
        const { style } = canvas();
        const { setProperty } = style;
        let written = 0;
        style.setProperty = (...given) => {
            written += 1;
            setProperty.apply(style, given);
        };
        for (let index = 0; index < 20; index += 1) diagram.view.panBy(7, 3);
        const found = { same: canvas().getAttribute('style') === before, moved: pan.style.transform !== at, written };
        diagram.view.setTransform({ x: 0, y: 300, k: 0.1 });
        return { ...found, isCounted: written > 0 };
    });
    expect(seen).toEqual({ same: true, moved: true, written: 0, isCounted: true });
});

test('差分を消すと、倍率は図の層だけに戻り、差分を出さずに描いた図と同じ style になる。出し直すと、今の倍率で分ける', async ({ page }) => {
    const found = await page.evaluate(
        async ({ before, next }) => {
            const { lab, shares, canvas } = window as unknown as WeightPage;
            const styles = (): Array<string | null> => ['.mdag-pan', '.mdag-canvas', '.mdag-ground'].map((selector) => document.querySelector(selector)?.getAttribute('style') ?? null);
            const place = { x: 31, y: 300, k: 0.4 };
            const plain = lab.draw(next);
            plain.view.setTransform(place);
            await lab.sleep(80);
            const wanted = styles();
            const diagram = lab.draw(next, { diffFrom: before });
            diagram.view.setTransform(place);
            await lab.sleep(260);
            const split = shares();
            await diagram.clearDiff(60);
            await lab.sleep(80);
            const after = styles();
            // 分け直しを待っている間に消しても、あとから書かない
            diagram.update(before);
            diagram.update(next, { diffFrom: before });
            const again = shares();
            diagram.view.setTransform({ ...place, k: 0.5 });
            void diagram.clearDiff(0);
            await lab.sleep(300);
            return { split, wanted, after, again, late: canvas().style.getPropertyValue('--mdag-diff-raster'), scale: new DOMMatrix(canvas().style.transform).a };
        },
        { before: BEFORE, next: AFTER },
    );
    expect(found.split).toEqual([1, 0.4]);
    expect(found.after).toEqual(found.wanted);
    expect(found.again).toEqual([1, 0.4]);
    expect(found.late).toBe('');
    expect(found.scale).toBeCloseTo(0.5, 6);
});

test('ズームのあとの合わせ直しを待っている間に、差分を消すか図を片付けると、待ちも残らない', async ({ page }) => {
    await draw(page);
    const left = await page.evaluate(async () => {
        const target = window as unknown as WeightPage;
        // 待っている間のタイマーのうち、合わせ直しの長さのもの
        const waiting = new Set<number>();
        const [start, stop] = [window.setTimeout.bind(window), window.clearTimeout.bind(window)];
        window.setTimeout = ((run: () => void, ms?: number) => {
            const id = start(() => {
                waiting.delete(id);
                run();
            }, ms);
            if (ms === 200) waiting.add(id);
            return id;
        }) as typeof window.setTimeout;
        window.clearTimeout = ((id?: number) => {
            waiting.delete(id as number);
            stop(id);
        }) as typeof window.clearTimeout;
        const found: number[] = [];
        const zoom = (k: number): void => {
            target.diagram.view.setTransform({ x: 10, y: 10, k });
            found.push(waiting.size);
        };
        zoom(0.9);
        await target.diagram.clearDiff(0);
        found.push(waiting.size);
        target.diagram.update('# 前\n');
        target.diagram.update('# 後\n', { diffFrom: '# 前\n' });
        zoom(0.8);
        target.diagram.destroy();
        found.push(waiting.size);
        return found;
    });
    expect(left).toEqual([1, 0, 1, 0]);
});

test('倍率の分け方を替えても、外へは知らせず、重ねた要素も置き直さない。そのあとのパンは知らせる', async ({ page }) => {
    const found = await page.evaluate(
        async ({ before, next }) => {
            const target = window as unknown as WeightPage;
            const told: string[] = [];
            let placed = 0;
            const diagram = target.lab.draw(before, { onTransform: ({ k }, byUser) => told.push(`${k} ${byUser}`) });
            target.diagram = diagram;
            const element = document.createElement('div');
            diagram.view.attachOverlay(element, { target: { node: 1 }, place: 'cover' });
            await target.lab.sleep(80);
            const watch = new MutationObserver((records) => (placed += records.length));
            const counts: Record<string, unknown> = {};
            const mark = (name: string): void => {
                placed += watch.takeRecords().length;
                counts[name] = [told.splice(0), placed > 0];
                placed = 0;
            };
            mark('始め');
            diagram.update(next, { diffFrom: before });
            await target.lab.sleep(80);
            mark('差分を出す');
            diagram.view.setTransform({ x: 40, y: 200, k: 0.8 });
            watch.observe(element, { attributes: true });
            mark('ズーム');
            await target.lab.sleep(260);
            mark('分け直す');
            const shares = target.shares();
            await diagram.clearDiff(0);
            mark('消す');
            diagram.view.panBy(10, 0);
            mark('パン');
            return { counts, shares };
        },
        { before: BEFORE, next: AFTER },
    );
    expect(found.shares).toEqual([1, 0.8]);
    expect(found.counts).toMatchObject({ 差分を出す: [[], expect.anything()], ズーム: [['0.8 false'], expect.anything()], 分け直す: [[], false], 消す: [[], expect.anything()], パン: [['0.8 false'], true] });
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test(`変わったノードと開閉の丸が重なっても、押せるのは丸のまま (${reducedMotion})`, async ({ page, browserName }) => {
        await page.emulateMedia({ reducedMotion });
        await draw(page);
        const found = await page.evaluate(async () => {
            const { diagram, lab } = window as unknown as WeightPage;
            diagram.view.setTransform({ x: 60, y: 380, k: 1 });
            await lab.sleep(260);
            const nodes = [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')];
            // 丸の真上に、変わったノードを重ねる
            const changed = nodes.find((node) => node.dataset.diff === 'changed') as HTMLElement;
            const circle = document.querySelector('.mdag-fold') as Element;
            const at = circle.getBoundingClientRect();
            const box = (changed.querySelector('.mdag-box') as Element).getBoundingClientRect();
            changed.style.transform += ` translate(${at.x - box.x - 8}px, ${at.y - box.y - 2}px)`;
            const top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
            const under = document.elementsFromPoint(at.x + at.width / 2, at.y + at.height / 2);
            return { top: top?.getAttribute('class'), isCovered: under.some((element) => changed.contains(element)), order: nodes.map((node) => [node.dataset.diff !== undefined, getComputedStyle(node).zIndex]) };
        });
        expect(found.top).toBe('mdag-fold');
        expect(found.isCovered).toBe(true);
        for (const [isChanged, order] of found.order) expect(order).toBe(isChanged && reducedMotion === 'no-preference' && browserName === 'webkit' ? '1' : 'auto');
        expect(found.order.some(([isChanged]) => !isChanged)).toBe(true);
    });
}
