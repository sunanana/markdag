// グループの枠を押している間に図が描き直されても、離したときに、押した枠のクリック (続けて押せばダブルクリック) が 1 回だけ届くこと。
// 描き直しで離した所に別のものが来ても、それは押したことにならない。ビルドした配布物で確かめる (先に npm run build)
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, MarkdagView } from '../src/core';
import type { MarkdagEditor } from '../src/editor';
import { openLab, requireDist, type LabWindow } from './teardown-probe';

interface Point {
    x: number;
    y: number;
}

// 枠の、押す所
type Part = '枠' | '名前' | '絵文字' | 'ロゴ';
// 離す所の下に来るもの
type Under = '何もない所' | '別の枠' | 'タスク' | 'リンク' | '線' | '合流の丸' | '開閉の円';

interface Stage {
    // GUI 編集では null
    diagram: MarkdagDiagram | null;
    // GUI 編集のときだけ
    editor: MarkdagEditor | null;
    // GUI 編集の選択の知らせ (onSelectionChange) と、図の領域の押下の相手 (onCanvasPointerDown)
    selections: string[];
    presses: string[];
    view: MarkdagView;
    log: string[];
    // その枠の部分の、押せる点 (画面の座標)
    spot(group: string, index: number, part: Part): Point;
    // 表示位置をずらして、at に under を持ってくる。来なければ例外
    bring(under: Under, at: Point): void;
    // 次の押下の中で (図の受け口の中で) 1 度だけ行う
    arm(work: () => void): void;
    // 描いた枠でない、枠の層の要素
    leftovers(): Element[];
}

interface PressWindow extends LabWindow {
    SOURCE: string;
    stage: Stage;
    mount(options?: { source?: string; animate?: boolean; edit?: boolean }): void;
}

const LOGO = 'simple-icons:github';
// 枠は 前 の p (0 番目)、中 の p (1 番目)、後 の q
// ノードの番号: 計画 1、前 2、前1 3、前2 4、前3 5、前4 6、中 7、中1 8、中2 9、後 10、q1 11、q2 12、リンク 13、する 14、終 15
const SOURCE = `---
markdag:
    icons:
        fire: "🔥"
        gh: ${LOGO}
    legend:
        position: bottom-right
    relations:
        join:
            - 後/q1 & 後/q2 --> 終
    groups:
        p:
            label: 上の枠
            boundary: true
            icon: fire
        q:
            label: 下の枠
            boundary: true
            icon: gh
---

# 計画

## 前
- 前1 %p
- 前2 %p
- 前3
- 前4

## 中
- 中1 %p
- 中2 %p

## 後
- q1 %q
- q2 %q
- [リンク](#pressed)
- [ ] する

## 終
`;

test.beforeAll(requireDist);

test.beforeEach(async ({ page }) => {
    await openLab(page);
    await page.evaluate(
        ({ SOURCE, LOGO }) => {
            const target = window as unknown as PressWindow;
            const { lab } = target;
            target.SOURCE = SOURCE;
            target.mount = ({ source = SOURCE, animate = false, edit = false } = {}) => {
                const host = lab.host({ style: 'height: 560px' });
                const log: string[] = [];
                const diagram = edit ? null : lab.core.render(host, source, { animate });
                const selections: string[] = [];
                const presses: string[] = [];
                const editor = edit ? lab.editor.mountEditor(host, source, { animate, mode: 'edit', onSelectionChange: (selection) => void selections.push(JSON.stringify(selection)) }) : null;
                const { view } = (diagram ?? editor)!;
                view.setIconSvg(LOGO, '<svg viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/></svg>');
                view.setTransform({ x: 40, y: 280, k: 1 });
                let armed: (() => void) | null = null;
                const keys = (event: MouseEvent): string => ['ctrlKey', 'shiftKey', 'metaKey'].filter((key) => event[key as 'ctrlKey']).join('+');
                view.addHooks({
                    onSelectGroup: (id, byUser) => void log.push(`選択 ${id} ${byUser}`),
                    onSelectEdge: (edge) => void log.push(`線の選択 ${edge === null ? null : 'あり'}`),
                    onFrameClick: (id, event, frame) => void log.push(['枠', id, frame, keys(event)].filter((part) => part !== '').join(' ')),
                    onFrameDoubleClick: (id, _event, frame) => void log.push(`枠を 2 回 ${id} ${frame}`),
                    onCanvasClick: () => void log.push('何もない所'),
                    onNodeClick: (node) => void log.push(`ノード ${node.refText}`),
                    onEdgeClick: () => void log.push('線'),
                    onFoldChange: () => void log.push('開閉'),
                    onCanvasPointerDown: (_event, target) => {
                        presses.push(target.kind === 'frame' ? `枠 ${target.id}` : target.kind);
                        const work = armed;
                        armed = null;
                        work?.();
                    },
                });
                const all = <T extends Element>(selector: string): T[] => [...host.querySelectorAll<T>(selector)];
                const center = (element: Element): Point => {
                    const { x, y, width, height } = element.getBoundingClientRect();
                    return { x: x + width / 2, y: y + height / 2 };
                };
                const node = (name: string): Element => all('.mdag-content').find((element) => element.textContent?.trim() === name)!;
                const FIND: Record<Under, () => { at: Point; hits: string }> = {
                    何もない所: () => {
                        const { x, y } = all('.mdag-frame')[0]!.getBoundingClientRect();
                        return { at: { x: x + 20, y: y - 300 }, hits: '.mdag-viewport' };
                    },
                    別の枠: () => {
                        const { right, y, height } = all('.mdag-frame[data-group="q"]')[0]!.getBoundingClientRect();
                        return { at: { x: right - 3, y: y + height / 2 }, hits: '[data-group="q"]' };
                    },
                    タスク: () => ({ at: center(node('する')), hits: '.mdag-box' }),
                    リンク: () => ({ at: center(all('.mdag-content a')[0]!), hits: '.mdag-box a' }),
                    線: () => {
                        const hit = all<SVGPathElement>('.mdag-edge-hit').find((element) => element.dataset.key!.startsWith('tree:1>'))!;
                        const { x, y } = hit.getPointAtLength(hit.getTotalLength() / 2).matrixTransform(hit.getScreenCTM()!);
                        return { at: { x, y }, hits: '.mdag-edge-hit' };
                    },
                    合流の丸: () => ({ at: center(all('.mdag-aggregate-point')[0]!), hits: '.mdag-aggregate-point' }),
                    開閉の円: () => ({ at: center(all('.mdag-fold[data-id="10"]')[0]!), hits: '.mdag-fold' }),
                };
                target.stage = {
                    diagram,
                    editor,
                    selections,
                    presses,
                    view,
                    log,
                    spot: (group, index, part) => {
                        const own = (selector: string): Element => all(`${selector}[data-group="${group}"]`)[index]!;
                        if (part !== '枠') return center(own(part === '名前' ? '.mdag-frame-label' : '.mdag-frame-icon'));
                        const { right, y, height } = own('.mdag-frame').getBoundingClientRect();
                        return { x: right - 3, y: y + height / 2 };
                    },
                    bring: (under, at) => {
                        const now = FIND[under]();
                        const { x, y, k } = view.getTransform();
                        view.setTransform({ x: x + at.x - now.at.x, y: y + at.y - now.at.y, k });
                        const found = document.elementFromPoint(at.x, at.y);
                        const isBlank = found?.closest('[data-group], .mdag-box, .mdag-edge-hit, .mdag-aggregate-point, .mdag-fold') === null;
                        if (!found?.closest(now.hits) || (under === '何もない所' && !isBlank)) throw new Error(`${under} が来ない: ${found?.outerHTML.slice(0, 120)}`);
                    },
                    arm: (work) => (armed = work),
                    leftovers: () => [...host.querySelector('.mdag-frames')!.children].filter((element) => !element.matches('[data-group], .mdag-search-plate')),
                };
            };
        },
        { SOURCE, LOGO },
    );
});

const mount = (page: Page, options: { source?: string; animate?: boolean; edit?: boolean } = {}): Promise<void> => page.evaluate((options) => (window as unknown as PressWindow).mount(options), options);
const spot = (page: Page, group: string, index = 0, part: Part = '枠'): Promise<Point> => page.evaluate(({ group, index, part }) => (window as unknown as PressWindow).stage.spot(group, index, part), { group, index, part });
const logOf = (page: Page): Promise<string[]> => page.evaluate(() => [...(window as unknown as PressWindow).stage.log]);
const clearLog = (page: Page): Promise<void> => page.evaluate(() => void ((window as unknown as PressWindow).stage.log.length = 0));
// 同じ所に描き直す (枠の要素は作り直しになる)
const redraw = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as PressWindow).stage.view.setOptions({ animate: false }));
const leftovers = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as PressWindow).stage.leftovers().length);
// 届くなら届いている時間を待つ (届かないことを見る前に)
const settle = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as LabWindow).lab.frames(3));

test('枝の開閉の動きの間に押して、0〜150 ms あとに離すと、押した枠が 1 回だけ選ばれる', async ({ page }) => {
    await mount(page, { animate: true });
    await page.evaluate(() => {
        const { stage } = window as unknown as PressWindow;
        document.addEventListener(
            'pointerdown',
            (event) => {
                const frame = event.target instanceof Element ? event.target.closest<SVGElement>('[data-group]') : null;
                const same = [...document.querySelectorAll(`#host .mdag-frame[data-group="${frame?.dataset.group}"]`)];
                stage.log.push(frame ? `押下 ${frame.dataset.group} ${same.length === 1 ? 0 : same.indexOf(frame)}` : '枠の外を押した');
            },
            { capture: true },
        );
    });
    for (const hold of [0, 20, 60, 150]) {
        // 動きの速さによっては、枠の外を押すことがある。どの待ち時間でも、枠に当たった回が 1 回は要る
        let hits = 0;
        for (let round = 0; round < 4 || (hits === 0 && round < 12); round++) {
            const at = await page.evaluate((folded) => {
                const { stage } = window as unknown as PressWindow;
                // 前の回に、枠の外の線を押して選んでいることがある
                stage.view.selectEdge(null);
                stage.view.selectGroup(null);
                stage.view.setFolded(folded);
                stage.log.length = 0;
                return stage.spot('q', 0, '枠');
            }, round % 2 === 0 ? [2] : []);
            await page.waitForTimeout(30);
            await page.mouse.move(at.x, at.y);
            await page.mouse.down();
            if (hold > 0) await page.waitForTimeout(hold);
            await page.mouse.up();
            await settle(page);
            const [pressed, ...rest] = await logOf(page);
            if (pressed !== '押下 q 0') continue;
            hits += 1;
            expect(rest, `${hold} ms、${round} 回目`).toEqual(['選択 q true', '枠 q 0']);
        }
        expect(hits, `${hold} ms あとに離して、枠に当たった回`).toBeGreaterThan(0);
    }
    await expect.poll(() => leftovers(page)).toBe(0);
});

test('押している間に描き直され、離した所に別のものが来ても、押した枠だけが選ばれる', async ({ page }) => {
    for (const [group, index, part] of [
        ['p', 1, '枠'],
        ['p', 1, '名前'],
        ['p', 1, '絵文字'],
        ['q', 0, 'ロゴ'],
    ] as const) {
        for (const under of ['何もない所', '別の枠', 'タスク', '線', '合流の丸', '開閉の円'] as const) {
            await mount(page);
            const at = await spot(page, group, index, part);
            await page.mouse.move(at.x, at.y);
            await page.mouse.down();
            await page.evaluate(
                ({ under, at }) => {
                    const { stage } = window as unknown as PressWindow;
                    stage.view.setOptions({ animate: false });
                    stage.bring(under, at);
                },
                { under, at },
            );
            await page.mouse.up();
            await settle(page);
            expect(await logOf(page), `${group} の${part}、離した所は${under}`).toEqual([`選択 ${group} true`, `枠 ${group} ${index}`]);
        }
    }
});

test('動いていない図で、押している間に配置、ロゴの到着、検索の印の変化が起きても、押した枠が選ばれる', async ({ page }) => {
    await mount(page);
    const press = async (during: () => Promise<void>): Promise<string[]> => {
        await page.evaluate(() => (window as unknown as PressWindow).stage.view.selectGroup(null));
        const at = await spot(page, 'p', 1, '名前');
        await clearLog(page);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await during();
        await page.mouse.up();
        await settle(page);
        return logOf(page);
    };
    const expected = ['選択 p true', '枠 p 1'];
    expect(await press(() => redraw(page))).toEqual(expected);
    expect(await press(() => page.evaluate((logo) => (window as unknown as PressWindow).stage.view.setIconSvg(logo, '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>'), LOGO))).toEqual(expected);
    await page.mouse.move(900, 540);
    await page.keyboard.press('ControlOrMeta+f');
    // 一致した文字に色を付けた名前 (中の tspan) を押す
    await page.keyboard.type('上');
    await expect(page.locator('#host .mdag-frame-label .mdag-search-hit')).toHaveCount(2);
    // 図を押すと検索の欄からフォーカスが外れるので、欄の文字を直に替える
    const retype = (): Promise<void> =>
        page.locator('#host .mdag-search input[type="text"], #host .mdag-search input:not([type])').evaluate((input: HTMLInputElement) => {
            input.value = '上の';
            input.dispatchEvent(new InputEvent('input', { bubbles: true }));
        });
    expect(await press(retype)).toEqual(expected);
    await expect(page.locator('#host .mdag-frame-label .mdag-search-hit').first()).toHaveText('上の');
    expect(await leftovers(page)).toBe(0);
});

test('GUI 編集の選択のツールで、ダブルクリックの途中に枠が描き直されても、押した枠に名前の入力欄が 1 つ出る', async ({ page }) => {
    for (const [name, index, turns] of [
        ['1 回目の押下だけ', 0, [true, false]],
        ['2 回目の押下だけ', 1, [false, true]],
        ['両方', 0, [true, true]],
        ['両方 (もう 1 つの枠)', 1, [true, true]],
    ] as const) {
        await mount(page, { edit: true });
        await page.locator('#host [data-tool="select"]').click();
        await expect(page.locator('#host')).toHaveAttribute('data-editor-tool', 'select');
        const at = await spot(page, 'p', index, '枠');
        const label = await spot(page, 'p', index, '名前');
        await page.mouse.move(at.x, at.y);
        for (const [turn, redraws] of turns.entries()) {
            await page.mouse.down({ clickCount: turn + 1 });
            if (redraws) await redraw(page);
            await page.mouse.up({ clickCount: turn + 1 });
        }
        const input = page.locator('.mdag-editor-name-input[data-for="group"]:visible');
        await expect(input, name).toHaveCount(1);
        const box = (await input.boundingBox())!;
        expect(Math.hypot(box.x + box.width / 2 - label.x, box.y + box.height / 2 - label.y), name).toBeLessThan(60);
        expect(
            (await logOf(page)).filter((item) => item.startsWith('枠')),
            name,
        ).toEqual([`枠 p ${index}`, `枠 p ${index}`, `枠を 2 回 p ${index}`]);
    }
});

test('押している間に同じグループの別の枠が消えると、詰まったあとの番号が届く。押した枠が消えると、何も起きない', async ({ page }) => {
    const pressWhile = async (index: number, folded: number[], under: Under | null): Promise<string[]> => {
        await mount(page);
        const at = await spot(page, 'p', index);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.evaluate(
            ({ folded, under, at }) => {
                const { stage } = window as unknown as PressWindow;
                stage.view.setFolded(folded);
                if (under) stage.bring(under, at);
                stage.log.length = 0;
            },
            { folded, under, at },
        );
        await page.mouse.up();
        await settle(page);
        return logOf(page);
    };
    expect(await pressWhile(1, [2], null)).toEqual(['選択 p true', '枠 p 0']);
    // 押した枠は消え、同じグループの枠はもう 1 つ残る
    for (const under of ['何もない所', '別の枠', 'タスク', '線', '開閉の円'] as const) expect(await pressWhile(1, [7], under), under).toEqual([]);
    expect(await pressWhile(0, [2, 7], '別の枠')).toEqual([]);
});

test('枠を押している間に、その枠の中の枝が閉じるか開いても、押した枠が選ばれる', async ({ page }) => {
    // r の枠は 2 つ (前 と 後)。前 の枠は、枝を閉じると見出しだけを囲む形で残る
    const source = `---\nmarkdag:\n    groups:\n        r: { label: 枝の枠, boundary: true }\n---\n\n# 計画\n\n## 前 %r\n- 前1\n- 前2\n\n## 中\n- 中1\n\n## 後 %r\n- 後1\n- 後2\n`;
    for (const { index, from, to } of [
        { index: 0, from: [], to: [2] },
        { index: 0, from: [2], to: [] },
        { index: 1, from: [], to: [2, 7] },
        { index: 1, from: [7], to: [5] },
    ]) {
        for (const under of ['その場', '何もない所'] as const) {
            await mount(page, { source });
            await page.evaluate((from) => (window as unknown as PressWindow).stage.view.setFolded(from), from);
            const at = await spot(page, 'r', index, '名前');
            await page.mouse.move(at.x, at.y);
            await page.mouse.down();
            await page.evaluate(
                ({ to, under, at }) => {
                    const { stage } = window as unknown as PressWindow;
                    stage.view.setFolded(to);
                    if (under !== 'その場') stage.bring(under, at);
                    stage.log.length = 0;
                },
                { to, under, at },
            );
            await expect(page.locator('#host .mdag-frame[data-group="r"]')).toHaveCount(2);
            await page.mouse.up();
            await settle(page);
            expect(await logOf(page), JSON.stringify({ index, from, to, under })).toEqual(['選択 r true', `枠 r ${index}`]);
        }
    }
});

test('図を置いた要素かその祖先に、アプリが data-group を付けていても、枠のクリックとみなさない', async ({ page }) => {
    for (const holder of ['図を置いた要素', '祖先'] as const) {
        await mount(page);
        await page.evaluate((holder) => {
            const { stage } = window as unknown as PressWindow;
            const host = document.querySelector<HTMLElement>('#host')!;
            (holder === '祖先' ? host.parentElement! : host).dataset.group = 'p';
            stage.view.addHooks({ onCanvasPointerDown: (_event, target) => void stage.log.push(`押下 ${target.kind}`) });
        }, holder);
        const at = await spot(page, 'p', 1);
        const blank = { x: at.x, y: 540 };
        await page.mouse.click(blank.x, blank.y);
        await settle(page);
        expect(await logOf(page), holder).toEqual(['押下 blank', '何もない所']);
        // 描いた枠は、今までどおり枠として受ける。そのあとに何もない所を押すと、選択が解ける
        await clearLog(page);
        await page.mouse.click(at.x, at.y);
        await page.mouse.dblclick(blank.x, blank.y);
        await settle(page);
        expect(await logOf(page), holder).toEqual(['押下 frame', '選択 p true', '枠 p 1', '押下 blank', '選択 null true', '何もない所', '押下 blank', '何もない所']);
        await clearLog(page);
        await page.evaluate(() => {
            const send = (selector: string, type: string): void => void document.querySelector(`#host ${selector}`)!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
            for (const type of ['click', 'dblclick']) send('.mdag-viewport', type);
            send('.mdag-box', 'dblclick');
            // 枠の名前とロゴの中の要素も、枠として受ける
            send('.mdag-frame-label[data-group="p"]', 'dblclick');
            send('.mdag-frame-icon[data-group="q"] path', 'dblclick');
        });
        expect(await logOf(page), holder).toEqual(['何もない所', '枠を 2 回 p 0', '枠を 2 回 q 0']);
        await page.evaluate(() => {
            for (const element of document.querySelectorAll<HTMLElement>('body, #host, :has(> #host)')) delete element.dataset.group;
        });
    }
});

for (const place of ['何もない所', '枠'] as const) {
    test(`${place}を押したあとに文書を差し替えると、前の文書を次の押下まで持ち続けない`, async ({ page }) => {
        await mount(page);
        const at = await spot(page, 'p', 1);
        await page.mouse.click(at.x, place === '枠' ? at.y : 540);
        expect(await logOf(page)).toEqual(place === '枠' ? ['選択 p true', '枠 p 1'] : ['何もない所']);
        await page.evaluate(() => {
            const target = window as unknown as PressWindow & { before: WeakRef<object> };
            target.before = new WeakRef(target.stage.view.getDocument()!.parsed);
            target.stage.diagram!.update(target.SOURCE.replace('- 前4', '- 前の 4'));
        });
        let left = true;
        for (let turn = 0; turn < 20 && left; turn += 1) {
            await page.waitForTimeout(50);
            await page.requestGC();
            left = await page.evaluate(() => (window as unknown as { before: WeakRef<object> }).before.deref() !== undefined);
        }
        expect(left).toBe(false);
    });
}

test('右と中のボタンでは選ばれない。修飾キーは、描き直されてもクリックに残る', async ({ page }) => {
    await mount(page);
    const at = await spot(page, 'p', 1);
    await page.mouse.move(at.x, at.y);
    for (const button of ['right', 'middle'] as const) {
        await page.mouse.down({ button });
        await redraw(page);
        await page.mouse.up({ button });
        await settle(page);
        expect(await logOf(page), button).toEqual([]);
        expect(await leftovers(page), button).toBe(0);
    }
    for (const key of ['Shift', 'Meta', 'Control'] as const) {
        const seen: string[][] = [];
        for (const redraws of [false, true]) {
            await page.evaluate(() => (window as unknown as PressWindow).stage.view.selectGroup(null));
            await clearLog(page);
            await page.keyboard.down(key);
            await page.mouse.down();
            if (redraws) await redraw(page);
            await page.mouse.up();
            await page.keyboard.up(key);
            await settle(page);
            seen.push(await logOf(page));
        }
        // 描き直さないときと同じ (Mac の Ctrl は、ブラウザによっては右クリックになる)
        expect(seen[1], key).toEqual(seen[0]);
        if (key !== 'Control') expect(seen[1], key).toEqual(['選択 p true', `枠 p 1 ${key.toLowerCase()}Key`]);
    }
});

test('動かして離すと選ばれずに図がパンし、押した所へ戻しても、図の外で離しても選ばれない', async ({ page }) => {
    await mount(page);
    const transform = (): Promise<{ x: number; y: number }> => page.evaluate(() => (window as unknown as PressWindow).stage.view.getTransform());
    const drag = async (points: Point[]): Promise<void> => {
        const at = await spot(page, 'p', 1);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await redraw(page);
        for (const { x, y } of points) await page.mouse.move(at.x + x, at.y + y, { steps: 3 });
        await redraw(page);
        await page.mouse.up();
        await settle(page);
    };
    const before = await transform();
    await drag([{ x: 40, y: 20 }]);
    expect(await logOf(page)).toEqual([]);
    const after = await transform();
    expect([after.x - before.x, after.y - before.y].map(Math.round)).toEqual([40, 20]);
    expect(await leftovers(page)).toBe(0);
    await drag([
        { x: 40, y: 20 },
        { x: 0, y: 0 },
    ]);
    expect(await logOf(page)).toEqual([]);
    expect(await leftovers(page)).toBe(0);
    // 図の高さは 560
    await drag([{ x: 0, y: 700 - (await spot(page, 'p', 1)).y }]);
    expect(await logOf(page)).toEqual([]);
    expect(await leftovers(page)).toBe(0);
});

test('GUI 編集の選択のツールで、枠の中を動かして離しても、その枠は選ばれない', async ({ page }) => {
    await mount(page, { edit: true });
    await page.locator('#host [data-tool="select"]').click();
    const at = await spot(page, 'q');
    for (const redraws of [false, true]) {
        await clearLog(page);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        if (redraws) await redraw(page);
        await page.mouse.move(at.x - 1, at.y + 12, { steps: 3 });
        await page.mouse.up();
        await settle(page);
        expect(await logOf(page), String(redraws)).toEqual([]);
        expect(await leftovers(page)).toBe(0);
    }
});

test('押している間に、押せない枠に変わると、離しても何も起きない', async ({ page }) => {
    await page.evaluate(() => {
        const { mount, SOURCE } = window as unknown as PressWindow;
        mount({ source: SOURCE.replace('    legend:', '    groupHighlight: false\n    legend:') });
        (window as unknown as PressWindow).stage.view.setOptions({ interaction: 'edit' });
    });
    const at = await spot(page, 'p', 1);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.evaluate(() => (window as unknown as PressWindow).stage.view.setOptions({ interaction: 'view' }));
    await page.mouse.up();
    await settle(page);
    expect(await logOf(page)).toEqual([]);
});

test('押している間に文書が替わると、離しても何も起きない。次の押下はふつうに効く', async ({ page }) => {
    for (const under of [null, '別の枠', 'タスク'] as const) {
        await mount(page);
        const at = await spot(page, 'p', 1);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        const source = await page.evaluate(
            ({ under, at }) => {
                const { stage, SOURCE } = window as unknown as PressWindow;
                // 枠のグループとメンバーは同じまま
                stage.diagram!.update(SOURCE.replace('- 前4', '- 前の 4'));
                if (under) stage.bring(under, at);
                return stage.diagram!.source;
            },
            { under, at },
        );
        await page.mouse.up();
        await settle(page);
        expect(await logOf(page), String(under)).toEqual([]);
        expect(await page.evaluate(() => (window as unknown as PressWindow).stage.diagram!.source)).toBe(source);
        const next = await spot(page, 'q');
        await page.mouse.click(next.x, next.y);
        expect(await logOf(page)).toEqual(['選択 q true', '枠 q 0']);
    }
});

test('続けて行うほかのクリックとスクリプトからのクリックに、前の押下を使わない', async ({ page }) => {
    await mount(page);
    const at = await spot(page, 'p', 1);
    const press = async (): Promise<void> => {
        await page.evaluate(() => (window as unknown as PressWindow).stage.view.selectGroup(null));
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await redraw(page);
        await page.mouse.up();
        await settle(page);
        await clearLog(page);
    };
    const script = (selector: string): Promise<void> => page.evaluate((selector) => void document.querySelector(`#host ${selector}`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })), selector);
    await press();
    await script('.mdag-frame[data-group="q"]');
    expect(await logOf(page)).toEqual(['選択 q true', '枠 q 0']);
    await press();
    await script('.mdag-viewport');
    expect(await logOf(page)).toEqual(['選択 null true', '何もない所']);
    await press();
    await script('.mdag-fold[data-id="7"]');
    expect(await logOf(page)).toEqual(['開閉']);
    await page.evaluate(() => (window as unknown as PressWindow).stage.view.setFolded([]));
    await press();
    await page.mouse.click(at.x, 540);
    expect(await logOf(page)).toEqual(['選択 null true', '何もない所']);
    await press();
    await page.locator('#host .mdag-content:text-is("前3")').click();
    expect(await logOf(page)).toEqual(['ノード 前3']);
});

test('押した要素は、押している間だけ、見えず押せず数えられない形で残り、離すか取り消されるとなくなる', async ({ page }) => {
    await mount(page);
    const at = await spot(page, 'p', 1);
    const frames = page.locator('#host .mdag-frame');
    const count = await frames.count();
    const look = (): Promise<unknown> =>
        page.evaluate((at) => {
            const [left, ...rest] = (window as unknown as PressWindow).stage.leftovers();
            if (!left) return null;
            const { visibility, pointerEvents } = getComputedStyle(left);
            // 層の最後にあれば、描いた枠の並びの番号は、押していないときと同じ
            const last = left.parentElement!.lastElementChild === left;
            return { others: rest.length, visibility, pointerEvents, pressed: document.elementFromPoint(at.x, at.y) === left, className: left.getAttribute('class'), last };
        }, at);
    const held = { others: 0, visibility: 'hidden', pointerEvents: 'none', pressed: false, className: null, last: true };
    const down = async (): Promise<number> => {
        await page.mouse.move(at.x, at.y);
        const id = page.evaluate(() => new Promise<number>((done) => document.addEventListener('pointerdown', (event) => done(event.pointerId), { once: true })));
        await settle(page);
        await page.mouse.down();
        await redraw(page);
        await redraw(page);
        expect(await look()).toEqual(held);
        expect(await frames.count()).toBe(count);
        return id;
    };
    const send = (type: string, id: number): Promise<void> =>
        page.evaluate(({ type, id }) => void document.body.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id })), { type, id });

    // 別の指を離しても残り、押した枠が選ばれる
    const id = await down();
    await send('pointerup', id + 50);
    await settle(page);
    expect(await look()).toEqual(held);
    await page.mouse.up();
    await settle(page);
    expect(await look()).toBeNull();
    expect(await logOf(page)).toEqual(['選択 p true', '枠 p 1']);

    await send('pointercancel', await down());
    await settle(page);
    expect(await look()).toBeNull();
    await page.mouse.up();

    // 描き直されなかった枠は、離したあともそのまま
    await page.mouse.down();
    await page.mouse.up();
    await settle(page);
    expect(await look()).toBeNull();
    expect(await frames.count()).toBe(count);

    // 押したまま文書を替える
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await redraw(page);
    await page.evaluate(() => void (window as unknown as PressWindow).stage.diagram!.update('# 別の計画\n'));
    expect(await leftovers(page)).toBe(0);
    await page.mouse.up();
});

test.describe('指の操作', () => {
    test.use({ hasTouch: true });

    // 続けて同じ所をタップするとダブルタップになるので、前のタップから間を空ける
    const tap = async (page: Page, { x, y }: Point): Promise<void> => {
        await page.waitForTimeout(400);
        await page.touchscreen.tap(x, y);
    };

    test('タップの間に描き直されて別のものが指の下に来ても、選ばれるのは押した枠だけ', async ({ page }) => {
        for (const under of [null, '何もない所', '別の枠', 'タスク', 'リンク', '線', '合流の丸', '開閉の円'] as const) {
            await mount(page);
            const at = await spot(page, 'p', 1);
            await page.evaluate(
                ({ under, at }) => {
                    const { stage } = window as unknown as PressWindow;
                    if (under === null) return;
                    stage.arm(() => {
                        // 前 を閉じる (p の 0 番目の枠が消える)
                        stage.view.setFolded([2]);
                        stage.bring(under, at);
                        stage.log.length = 0;
                    });
                },
                { under, at },
            );
            await tap(page, at);
            await expect.poll(() => logOf(page), String(under)).toEqual(['選択 p true', `枠 p ${under === null ? 1 : 0}`]);
            await settle(page);
            const state = await page.evaluate(() => {
                const { stage, SOURCE } = window as unknown as PressWindow;
                return { log: stage.log.length, same: stage.diagram!.source === SOURCE, hash: location.hash, folded: stage.view.getFolded().join(), leftovers: stage.leftovers().length };
            });
            expect(state, String(under)).toEqual({ log: 2, same: true, hash: '', folded: under === null ? '' : '2', leftovers: 0 });
        }
    });

    test('タップの間に押した枠が消えるか文書が替わると、何が指の下に来ても、何も起きない。次のタップはふつうに効く', async ({ page }) => {
        for (const way of ['枠が消える', '文書が替わる'] as const) {
            for (const under of ['何もない所', '別の枠', 'タスク', 'リンク', '線', '開閉の円'] as const) {
                await mount(page);
                const at = await spot(page, 'p', 1);
                await page.evaluate(
                    ({ way, under, at }) => {
                        const { stage, SOURCE } = window as unknown as PressWindow;
                        stage.arm(() => {
                            if (way === '枠が消える') stage.view.setFolded([7]);
                            else stage.diagram!.update(SOURCE.replace('- 前4', '- 前の 4'));
                            stage.bring(under, at);
                            stage.log.length = 0;
                        });
                    },
                    { way, under, at },
                );
                await tap(page, at);
                await page.waitForTimeout(100);
                const name = `${way}、${under}`;
                expect(await logOf(page), name).toEqual([]);
                const state = await page.evaluate(() => {
                    const { stage } = window as unknown as PressWindow;
                    return { done: stage.diagram!.source.includes('[x]'), hash: location.hash, leftovers: stage.leftovers().length };
                });
                expect(state, name).toEqual({ done: false, hash: '', leftovers: 0 });
                if (under !== '別の枠') continue;
                await tap(page, at);
                await expect.poll(() => logOf(page), name).toEqual(['選択 q true', '枠 q 0']);
            }
        }
    });
});

// 入力の外を押すと、入れたものが決まって図が描き直される。押した枠の要素は、図の領域に押下が届く前に作り直しになる
for (const input of ['名前', '詳細'] as const) {
    test(`GUI 編集で${input}を入力している間に枠を押すと、入れたものが決まり、枠を押したことになり、ノードの選択が残る`, async ({ page }) => {
        for (const [group, part] of [
            ['p', '枠'],
            ['p', '名前'],
            ['p', '絵文字'],
            ['q', 'ロゴ'],
        ] as const) {
            const name = `${group} の${part}`;
            await mount(page, { edit: true });
            await page.locator('#host [data-tool="select"]').click();
            // 終 を選んで、入力を開く (入力の欄が、どの枠にも重ならない)
            const node = page.locator('#host .mdag-node[data-id="15"] .mdag-content');
            if (input === '名前') await node.dblclick();
            else {
                await node.click();
                await page.keyboard.press('d');
            }
            await expect(page.locator(input === '名前' ? '.mdag-editor-name-input:visible' : '.mdag-editor-details-editor:visible'), name).toHaveCount(1);
            await page.keyboard.type('入れたもの');
            const at = await page.evaluate(
                ({ group, part }) => {
                    const { stage } = window as unknown as PressWindow;
                    const at = stage.spot(group, 0, part);
                    if (!document.elementFromPoint(at.x, at.y)?.closest(`[data-group="${group}"]`)) throw new Error('枠が押せる所にない');
                    stage.log.length = stage.selections.length = stage.presses.length = 0;
                    return at;
                },
                { group, part },
            );
            await page.mouse.move(at.x, at.y);
            await page.mouse.down();
            await page.mouse.up();
            await settle(page);
            const seen = await page.evaluate(() => {
                const { editor, presses, selections, log } = (window as unknown as PressWindow).stage;
                const selection = editor!.getSelection();
                const selected = selection.kind === 'nodes' ? selection.nodes.map(({ id }) => id) : selection.kind;
                // 押した要素がなくなったあと、図の領域に click が届くかはブラウザで違う (届いても、選択は外れない)
                return { presses, selections: selections.length, log: log.filter((item) => item !== '何もない所'), selected, entered: editor!.getSource().includes('入れたもの') };
            });
            expect(seen, name).toEqual({
                presses: [`枠 ${group}`],
                // 名前を変えたときだけ、選んでいるノードの名前が変わった知らせが 1 回届く
                selections: input === '名前' ? 1 : 0,
                log: [],
                selected: [15],
                entered: true,
            });
        }
    });
}
