// 丸ごと消した詳細を、差分を出している間だけ吹き出しで見せることを、ブラウザの図で確かめる:
// 見せ方ごとの開き方と丸い印、タグとの並び、既読にしたあとが差分を出さなかった図と同じこと、GUI 編集、検索、前のドキュメントのロゴ
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { MarkdagEditor } from '../src/editor';
import type { DiffLabWindow } from './diff-view-harness';

type GonePage = DiffLabWindow & {
    diagram: MarkdagDiagram | MarkdagEditor;
    calls: string[];
    // 吹き出しの中身 (開いていなければ null)
    popover: () => string | null;
    // 図とその吹き出しの HTML。始めの表示位置 (残像と印の分だけ違う)、図ごとの番号、隠れた吹き出しに残る中身と場所をそろえる
    shape: () => string;
};

const HEAD = '---\nmarkdag:\n    icons: { gh: "set:gh" }\n---\n\n';
const GONE = '    > 前の **文**\n    > - 一\n';
const doc = (body: string, head = HEAD): string => `${head}# 計画\n\n${body}- 別\n`;
const BEFORE = doc(`- 項目\n${GONE}`);
const AFTER = doc('- 項目\n');
const withTags = (text: string, display: string): string => text.replace('markdag:\n', `markdag:\n    tags: { display: ${display} }\n`);

const del = (text: string): string => `<span class="del">${text}</span>`;
const OLD = `<div class="gone"><div>${del('前の 文')}</div><ul><li>${del('一')}</li></ul></div>`;

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.evaluate(() => {
        const target = window as unknown as GonePage;
        const clean = (element: Element): string => {
            const copy = element.cloneNode(true) as HTMLElement;
            for (const inner of copy.querySelectorAll('*')) for (const name of ['role', 'data-lines', 'data-diff-only']) inner.removeAttribute(name);
            return copy.innerHTML.replace(/\n\s*/g, '').replace(/class="mdag-(diff-)?/g, 'class="');
        };
        Object.assign(target, {
            calls: [],
            popover: () => {
                const popover = document.querySelector<HTMLElement>('.mdag-popover');
                return popover === null || popover.hidden ? null : clean(popover.querySelector('.mdag-details') as Element);
            },
            shape: () => {
                target.diagram.view.setTransform({ x: 60, y: 300, k: 1 });
                const host = document.querySelector('#host')?.cloneNode(true) as HTMLElement;
                const popover = host.querySelector<HTMLElement>('.mdag-popover');
                if (popover?.hidden) popover.replaceWith('閉じた吹き出し');
                for (const element of [host, ...host.querySelectorAll('*')]) {
                    const attributes = [...element.attributes].map(({ name, value }) => [name, value] as const).sort(([a], [b]) => (a < b ? -1 : 1));
                    for (const [name] of attributes) element.removeAttribute(name);
                    for (const [name, value] of attributes) element.setAttribute(name, value);
                }
                return host.outerHTML.replace(/mdag-svg\d+/g, 'mdag-svg').replace(/mdag-\d+-/g, 'mdag-').replace(/ style=""/g, '');
            },
        });
    });
});

const draw = (page: Page, before: string | null, after: string, options: RenderOptions = {}): Promise<void> =>
    page.evaluate(
        ([before, after, options]) => {
            const target = window as unknown as GonePage;
            target.calls = [];
            target.diagram = target.lab.draw(after, {
                ...options,
                ...(before === null ? {} : { diffFrom: before }),
                hooks: {
                    beforeDetailsShow: ({ node }) => void target.calls.push(`問い合わせ ${node.id}`),
                    onDetailsShow: ({ node, pinned }) => void target.calls.push(`開いた ${node.id}${pinned ? ' 固定' : ''}`),
                    onDetailsHide: ({ node }) => void target.calls.push(`閉じた ${node.id}`),
                },
            });
        },
        [before, after, options] as const,
    );
const shown = (page: Page): Promise<string | null> => page.evaluate(() => (window as unknown as GonePage).popover());
const shape = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as GonePage).shape());
const calls = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as GonePage).calls.splice(0));
const clear = (page: Page, ms: number): Promise<void> => page.evaluate((ms) => (window as unknown as GonePage).diagram.clearDiff(ms), ms);
const hover = (page: Page, id = 2): Promise<void> => page.hover(`.mdag-node[data-id="${id}"] .mdag-content`, { position: { x: 4, y: 8 } });
const mark = (page: Page, id = 2) => page.locator(`.mdag-nodes .mdag-node[data-id="${id}"] .mdag-note-mark`);
const chips = (page: Page, id = 2): Promise<string[]> => page.locator(`.mdag-node[data-id="${id}"] .mdag-diff-chip`).allTextContents();
// 重ねてから開くまでの待ちより長く待つ
const settle = (page: Page): Promise<void> => page.waitForTimeout(400);
const away = async (page: Page): Promise<void> => {
    await page.mouse.move(2, 2);
    await settle(page);
};

test('重ねて見せる図: ノードに重ねると、前の詳細が消えた文字で出る。丸い印は出さず、「詳細」の文字は残す', async ({ page }) => {
    await draw(page, BEFORE, AFTER);
    expect(await chips(page)).toEqual(['詳細']);
    await expect(mark(page)).toBeHidden();
    await hover(page);
    await expect(page.locator('.mdag-popover')).toBeVisible();
    expect(await shown(page)).toBe(OLD);
    await expect(page.locator('.mdag-popover .mdag-diff-gone[data-diff-only]')).toHaveCount(1);
    expect(await calls(page)).toEqual(['問い合わせ 2', '開いた 2']);
    const look = await page.locator('.mdag-popover .mdag-diff-del').first().evaluate((element) => {
        const { textDecorationLine, color } = getComputedStyle(element);
        const holder = element.closest('.mdag-popover') as Element;
        return { line: textDecorationLine, isRed: color !== getComputedStyle(holder).color, selects: getComputedStyle(element).webkitUserSelect };
    });
    expect(look).toEqual({ line: 'line-through', isRed: true, selects: 'none' });
    await away(page);
    expect(await shown(page)).toBeNull();
    expect(await calls(page)).toEqual(['閉じた 2']);
    // 詳細の消えていないノードには出ない
    await hover(page, 3);
    await settle(page);
    expect(await shown(page)).toBeNull();
});

test('押して見せる図: 差分を出している間だけ丸い印が出て、押すと開き、もう 1 度押すと閉じる。重ねただけでは開かない', async ({ page }) => {
    await draw(page, BEFORE, AFTER, { details: 'click' });
    await expect(mark(page)).toBeVisible();
    await hover(page);
    await settle(page);
    expect(await shown(page)).toBeNull();
    await mark(page).click();
    expect(await shown(page)).toBe(OLD);
    expect(await calls(page)).toEqual(['問い合わせ 2', '開いた 2 固定']);
    await mark(page).click();
    expect(await shown(page)).toBeNull();
    await clear(page, 0);
    await expect(mark(page)).toHaveCount(0);
});

test('書き換えただけの詳細では、重ねて見せる図の丸い印が、差分を出している間も既読のあとも残る', async ({ page }) => {
    const after = doc('- 項目\n    > 後の 文\n');
    await draw(page, BEFORE, after);
    await expect(mark(page)).toBeVisible();
    await clear(page, 0);
    await expect(mark(page)).toBeVisible();
    const cleared = await shape(page);
    await draw(page, null, after);
    expect(cleared).toBe(await shape(page));
});

test('見せ方を切り替えると、印と吹き出しもそれに従う', async ({ page }) => {
    await draw(page, BEFORE, AFTER);
    const change = (details: 'hover' | 'click' | 'always'): Promise<void> => page.evaluate((details) => (window as unknown as GonePage).diagram.view.setOptions({ details }), details);
    await change('click');
    await expect(mark(page)).toBeVisible();
    await mark(page).click();
    expect(await shown(page)).toBe(OLD);
    // ノードの中に出すと、吹き出しに出すものがなくなる
    await change('always');
    expect(await shown(page)).toBeNull();
    await expect(mark(page)).toBeHidden();
    await expect(page.locator('.mdag-node[data-id="2"] .mdag-details')).toBeVisible();
    await change('hover');
    await expect(mark(page)).toBeHidden();
    await expect(page.locator('.mdag-node[data-id="2"] .mdag-details')).toBeHidden();
});

for (const [name, head, body] of [
    ['詳細を出さない完了タスク', HEAD.replace('markdag:\n', 'markdag:\n    tasks: { dim: { states: ["x"], details: never } }\n'), '- [x] 項目\n'],
    ['詳細をノードの中に見せる図', HEAD.replace('markdag:\n', 'markdag:\n    details: { display: always }\n'), '- 項目\n'],
] as const) {
    test(`${name}: 印も吹き出しも出さない`, async ({ page }) => {
        await draw(page, doc(body + GONE, head), doc(body, head));
        await expect(mark(page)).toBeHidden();
        await hover(page);
        await settle(page);
        expect(await shown(page)).toBeNull();
        expect(await calls(page)).toEqual([]);
    });
}

test('見えるもののない詳細 (水平線、空の引用、中身のない要素、空白だけの文字とコード) を消したときは、「詳細」の文字だけを出し、空の吹き出しと丸い印を出さない', async ({ page }) => {
    test.setTimeout(60_000);
    const fenced = (line: string): string => `    > \`\`\`js\n${line}    > \`\`\`\n`;
    for (const old of ['    > ---\n', '    >\n', '    > <x-none></x-none>\n', '    > &nbsp;\n', '    > <pre></pre>\n', fenced(''), fenced('    >    \n    >\n')]) {
        for (const details of ['hover', 'click'] as const) {
            await page.mouse.move(2, 2);
            await draw(page, doc(`- 項目\n${old}`), AFTER, { details });
            expect(await chips(page), old).toEqual(['詳細']);
            await expect(mark(page), old).toBeHidden();
            await hover(page);
            await settle(page);
            expect(await shown(page), old).toBeNull();
        }
    }
});

test.describe('タグと並べる', () => {
    for (const [name, tags, line, isOpenAfter] of [
        ['残っているタグ', '#env:prod', '#env:prod', true],
        ['値の替わったタグ', '#env:qa', `#env:${del('prod')}<span class="ins">qa</span>`, true],
        ['全部消えたタグ', '', del('#env:prod'), false],
    ] as const) {
        for (const ms of [0, 60]) {
            test(`${name}: 前の詳細のあとに並ぶ。${ms === 0 ? 'すぐ' : '時間をかけて'}既読にすると、タグ${isOpenAfter ? 'だけを残して開いたまま' : 'もなくなって閉じる'}`, async ({ page }) => {
                const [before, after] = [doc(`- 項目 #env:prod\n${GONE}`), doc(`- 項目 ${tags}\n`)].map((text) => withTags(text, 'hover')) as [string, string];
                await draw(page, before, after);
                await expect(mark(page)).toHaveCount(1);
                await hover(page);
                await expect(page.locator('.mdag-popover')).toBeVisible();
                expect(await shown(page)).toBe(`${OLD}<p class="popover-tags">${line}</p>`);
                await calls(page);
                await clear(page, ms);
                expect(await shown(page)).toBe(isOpenAfter ? `<p class="popover-tags">${tags}</p>` : null);
                expect(await calls(page)).toEqual(isOpenAfter ? [] : ['閉じた 2']);
                const cleared = await shape(page);
                await page.mouse.move(2, 2);
                await draw(page, null, after);
                if (isOpenAfter) {
                    await hover(page);
                    await expect(page.locator('.mdag-popover')).toBeVisible();
                }
                expect(cleared).toBe(await shape(page));
            });
        }
    }
});

test.describe('重ねて開くのを待っている間の操作 (差分のない図)', () => {
    const PLAIN = doc('- 一\n    > 一の詳細\n- 二\n    > 二の詳細\n');
    for (const [name, act, want] of [
        ['何もしなければ、移った先が開く', '', ['開いた 2', '開いた 3']],
        ['Esc で閉じると、移った先も開かない', 'Esc', ['開いた 2', '閉じた 2']],
        ['ドキュメントを差し替えると、開かない', '差し替え', ['開いた 2', '閉じた 2']],
        ['詳細をノードの中に見せる形に替えると、前のノードの吹き出しが閉じるだけで、空の吹き出しは出ない', 'always', ['開いた 2', '閉じた 2']],
    ] as const) {
        test(name, async ({ page }) => {
            await draw(page, null, PLAIN);
            // Esc を受けるのは、最後のポインタの位置が図の上にあるとき。ノードのない所へ動かしておく
            const area = await page.locator('.mdag-viewport').boundingBox();
            if (area !== null) await page.mouse.move(area.x + area.width - 5, area.y + area.height - 5);
            const found = await page.evaluate(
                async ([act, next]) => {
                    const { diagram, lab, popover, calls } = window as unknown as GonePage & { diagram: MarkdagDiagram };
                    const send = (id: number, type: string) => document.querySelector(`.mdag-nodes .mdag-node[data-id="${id}"] .mdag-box`)?.dispatchEvent(new PointerEvent(type));
                    send(2, 'pointerenter');
                    await lab.sleep(330);
                    send(2, 'pointerleave');
                    send(3, 'pointerenter');
                    await lab.sleep(60);
                    if (act === 'Esc') document.querySelector('.mdag-viewport')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                    if (act === '差し替え') diagram.update(next);
                    if (act === 'always') diagram.view.setOptions({ details: 'always' });
                    await lab.sleep(400);
                    return { calls: calls.filter((text) => !text.startsWith('問い合わせ')), isOpen: popover() !== null };
                },
                [act, doc('- 三\n    > 三の詳細\n')] as const,
            );
            expect(found).toEqual({ calls: want, isOpen: act === '' });
        });
    }
    test('前の吹き出しがないときに、詳細をノードの中に見せる形に替えても、空の吹き出しは出ない', async ({ page }) => {
        await draw(page, null, PLAIN);
        const found = await page.evaluate(async () => {
            const { diagram, lab, popover, calls } = window as unknown as GonePage;
            document.querySelector('.mdag-nodes .mdag-node[data-id="2"] .mdag-box')?.dispatchEvent(new PointerEvent('pointerenter'));
            await lab.sleep(60);
            diagram.view.setOptions({ details: 'always' });
            await lab.sleep(400);
            return { calls, isOpen: popover() !== null };
        });
        expect(found).toEqual({ calls: [], isOpen: false });
    });
});

test.describe('既読', () => {
    for (const details of ['hover', 'click'] as const) {
        test(`${details}: 開いている吹き出しは、薄れている間は残り、終わると閉じて 1 度だけ知らせる。図は差分を出さなかったものと同じになり、もう開かない`, async ({ page }) => {
            await draw(page, null, AFTER, { details });
            const plain = await shape(page);
            await draw(page, BEFORE, AFTER, { details });
            if (details === 'hover') await hover(page);
            else await mark(page).click();
            await expect(page.locator('.mdag-popover')).toBeVisible();
            await calls(page);
            const fading = await page.evaluate(async () => {
                const { diagram, lab, popover } = window as unknown as GonePage;
                const cleared = diagram.clearDiff(300);
                await lab.sleep(100);
                const during = popover();
                await cleared;
                return during;
            });
            expect(fading).toBe(OLD);
            expect(await shown(page)).toBeNull();
            expect(await calls(page)).toEqual(['閉じた 2']);
            expect(await shape(page)).toBe(plain);
            await away(page);
            await hover(page);
            await settle(page);
            expect(await shown(page)).toBeNull();
            expect(await calls(page)).toEqual([]);
        });

        test(`${details}: 薄れている間は、新しく開かない`, async ({ page }) => {
            await draw(page, BEFORE, AFTER, { details });
            await page.evaluate(() => void (window as unknown as GonePage).diagram.clearDiff(1500));
            await page.waitForFunction(() => document.querySelector('#host')?.hasAttribute('data-diff-fading'));
            if (details === 'hover') await hover(page);
            else await mark(page).click();
            await settle(page);
            expect(await page.evaluate(() => document.querySelector('#host')?.hasAttribute('data-diff-fading'))).toBe(true);
            expect(await shown(page)).toBeNull();
            expect(await calls(page)).toEqual([]);
        });
    }

    for (const ms of [0, 1000]) {
        test(`重ねて開くのを待つ間に既読にしたら (${ms} ms)、開かない`, async ({ page }) => {
            await draw(page, BEFORE, AFTER);
            const found = await page.evaluate(async (ms) => {
                const { diagram, lab, calls, popover } = window as unknown as GonePage;
                const box = document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-box') as HTMLElement;
                const { x, y, width, height } = box.getBoundingClientRect();
                const enter = () => box.dispatchEvent(new PointerEvent('pointerenter', { clientX: x + width / 2, clientY: y + height / 2 }));
                enter();
                await lab.sleep(35);
                void diagram.clearDiff(ms);
                await lab.sleep(400);
                return { calls, popover: popover() };
            }, ms);
            expect(found).toEqual({ calls: [], popover: null });
        });
    }

    // 移った先で待っている間に既読にしても、開くものと閉じるものは、差分を渡さなかった図と同じになる
    const NODES = {
        普通の詳細: { before: '\n    > 普通\n', after: '\n    > 普通\n' },
        消えた詳細: { before: '\n    > 前\n', after: '\n' },
        消えたタグ: { before: ' #env:old\n', after: '\n' },
        '消えた詳細と残っているタグ': { before: ' #env:keep\n    > 前\n', after: ' #env:keep\n' },
        足した詳細: { before: '\n', after: '\n    > 後\n' },
    };
    const KINDS = Object.keys(NODES) as Array<keyof typeof NODES>;
    for (const from of KINDS) {
        test(`重ねる図: 「${from}」のノードから、ほかのノードへ移ってすぐ既読にしても、終わりの吹き出しと知らせは、差分を渡さなかった図と同じ`, async ({ page }) => {
            const cases = KINDS.flatMap((to) =>
                [0, 60, 600].map((ms) => {
                    const [before, after] = (['before', 'after'] as const).map((side) => withTags(doc(`- 一${NODES[from][side]}- 二${NODES[to][side]}`), 'hover'));
                    return { name: `${to}へ、${ms} ms`, before, after, ms };
                }),
            );
            const found = await page.evaluate(async (cases) => {
                const { lab } = window as unknown as GonePage;
                document.body.replaceChildren();
                const play = async (after: string, before: string | undefined, ms: number): Promise<string[]> => {
                    const host = document.createElement('div');
                    document.body.append(host);
                    const told: string[] = [];
                    const diagram = lab.core.render(host, after, {
                        animate: false,
                        ...(before === undefined ? {} : { diffFrom: before }),
                        hooks: { onDetailsShow: ({ node }) => void told.push(`${node.id}`), onDetailsHide: () => void told.push('なし') },
                    });
                    const popover = host.querySelector<HTMLElement>('.mdag-popover') as HTMLElement;
                    const send = (id: number, type: string) => host.querySelector(`.mdag-nodes .mdag-node[data-id="${id}"] .mdag-box`)?.dispatchEvent(new PointerEvent(type));
                    const seen: string[] = [];
                    const look = () => seen.push(`出ている: ${popover.hidden ? 'なし' : `${popover.dataset.id} ${popover.textContent}`}、最後の知らせ: ${told.at(-1) ?? 'なし'}`);
                    send(2, 'pointerenter');
                    await lab.sleep(330);
                    send(2, 'pointerleave');
                    send(3, 'pointerenter');
                    await lab.sleep(60);
                    if (before !== undefined) void diagram.clearDiff(ms);
                    await lab.sleep(750);
                    look();
                    send(3, 'pointerleave');
                    await lab.sleep(300);
                    look();
                    diagram.destroy();
                    host.remove();
                    return seen;
                };
                return Promise.all(cases.map(async ({ name, before, after, ms }) => ({ name, got: await play(after as string, before, ms), want: await play(after as string, undefined, ms) })));
            }, cases);
            for (const { name, got, want } of found) expect(got, name).toEqual(want);
            expect(found).toHaveLength(15);
            // 普通の詳細へ移ったときは、開くはず
            expect(found[0]?.want[0]).toMatch(/^出ている: 3 普通/);
        });
    }

    for (const [name, options] of [
        ['色', { theme: 'dark' }],
        ['番号の表示', { showIds: true }],
    ] as const) {
        test(`${name}を薄れている間に替えても、開いている吹き出しは薄れ終わりまで残り、終わると閉じる`, async ({ page }) => {
            await draw(page, BEFORE, AFTER, { details: 'click' });
            await mark(page).click();
            await calls(page);
            const during = await page.evaluate(async (options) => {
                const { diagram, lab, popover } = window as unknown as GonePage;
                const cleared = diagram.clearDiff(400);
                await Promise.resolve();
                diagram.view.setOptions(options);
                const seen = [popover()];
                await lab.sleep(200);
                seen.push(popover());
                await cleared;
                return seen;
            }, options);
            expect(during).toEqual([OLD, OLD]);
            expect(await shown(page)).toBeNull();
            expect(await calls(page)).toEqual(['閉じた 2']);
        });

        test(`${name}を、詳細のあるノードへ移って待っている間に替えても、移った先の吹き出しが開く`, async ({ page }) => {
            await draw(page, doc(`- 項目\n${GONE}- 次\n    > 次の詳細\n`), doc('- 項目\n- 次\n    > 次の詳細\n'));
            const found = await page.evaluate(async (options) => {
                const { diagram, lab, popover, calls } = window as unknown as GonePage;
                const send = (id: number, type: string) => document.querySelector(`.mdag-nodes .mdag-node[data-id="${id}"] .mdag-box`)?.dispatchEvent(new PointerEvent(type));
                send(2, 'pointerenter');
                await lab.sleep(330);
                send(2, 'pointerleave');
                send(3, 'pointerenter');
                void diagram.clearDiff(1500);
                await Promise.resolve();
                diagram.view.setOptions(options);
                await lab.sleep(400);
                return { calls, popover: popover() };
            }, options);
            expect(found).toEqual({ calls: ['問い合わせ 2', '開いた 2', '問い合わせ 3', '開いた 3'], popover: '<p>次の詳細</p>' });
        });
    }

    for (const [name, before, after, want] of [
        ['タグ', `- 項目 #env:prod\n${GONE}`, '- 項目 #env:prod\n', '<p class="popover-tags">#env:prod</p>'],
        ['詳細', '- 項目 #env:prod\n    > 今\n', '- 項目\n    > 今\n', '<p>今</p>'],
    ] as const) {
        test(`薄れている間に開いた吹き出しには、残っているもの (${name}) だけが入る`, async ({ page }) => {
            const [old, now] = [before, after].map((body) => withTags(doc(body), 'click')) as [string, string];
            await draw(page, old, now, { details: 'click' });
            const opened = await page.evaluate(async () => {
                const { diagram, popover } = window as unknown as GonePage;
                const cleared = diagram.clearDiff(300);
                await Promise.resolve();
                document.querySelector<HTMLElement>('.mdag-nodes .mdag-node[data-id="2"] .mdag-note-mark')?.click();
                const during = popover();
                await cleared;
                return [during, popover()];
            });
            expect(opened).toEqual([want, want]);
        });
    }

    // 差分を出している間だけの丸い印は薄れる。今の詳細か、吹き出しに入れる今のタグもあるノードの印は、既読のあとも残るので薄れない
    const NEVER = 'markdag:\n    tasks: { dim: { states: ["x"], details: never } }\n';
    for (const [name, tags, before, after, fades] of [
        ['消えた詳細', 'click', `- 項目\n${GONE}`, '- 項目\n', true],
        ['消えたタグ', 'click', '- 項目 #env:old\n', '- 項目\n', true],
        ['消えた詳細と、消えたタグ', 'click', `- 項目 #env:old\n${GONE}`, '- 項目\n', true],
        ['消えた詳細と、ノードの中に出るタグ', 'always', `- 項目 #env:a\n${GONE}`, '- 項目 #env:a\n', true],
        ['出さない詳細と、消えたタグ', 'click', '- [x] 項目 #env:old\n    > 今\n', '- [x] 項目\n    > 今\n', true],
        ['消えた詳細と、残っているタグ', 'click', `- 項目 #env:a\n${GONE}`, '- 項目 #env:a\n', false],
        ['今の詳細と、消えたタグ', 'click', '- 項目 #env:old\n    > 今\n', '- 項目\n    > 今\n', false],
        ['書き換えた詳細', 'click', '- 項目\n    > 前\n', '- 項目\n    > 後\n', false],
    ] as const) {
        test(`押して見せる図の丸い印 (${name}): ${fades ? '時間をかけて薄れ、終わると外れる' : '薄れずに残る'}`, async ({ page }) => {
            const [old, now] = [before, after].map((body) => withTags(doc(body, HEAD.replace('markdag:\n', NEVER)), tags)) as [string, string];
            await draw(page, old, now, { details: 'click' });
            await expect(mark(page)).toBeVisible();
            const seen = await mark(page).evaluate(async (mark) => {
                const { diagram, lab } = window as unknown as GonePage;
                const opacity = (): number => Number(getComputedStyle(mark).opacity);
                const values = [opacity()];
                const cleared = diagram.clearDiff(1000);
                await lab.sleep(500);
                values.push(opacity());
                await lab.sleep(350);
                values.push(opacity());
                await cleared;
                return { values, isKept: mark.isConnected && getComputedStyle(mark).display !== 'none' };
            });
            const [first, middle, late] = seen.values as [number, number, number];
            if (fades) {
                expect(first).toBeGreaterThan(0.3);
                expect(middle).toBeLessThan(first * 0.95);
                expect(middle).toBeGreaterThan(late);
                expect(late).toBeLessThan(first * 0.3);
            } else {
                // 差分を出している間は、変わっていない文字と同じく薄い。元の濃さへ戻るだけ
                expect(middle).toBeGreaterThanOrEqual(first);
                expect(late).toBeGreaterThan(0.9);
            }
            expect(seen.isKept).toBe(!fades);
        });
    }

    test('薄れている途中に、重ねる図から押す図へ替えても、押せない丸い印は見えない。前から出ている印は見えたまま', async ({ page }) => {
        const body = '- 残る\n    > 今\n';
        await draw(page, doc(`- 項目\n${GONE}${body}`), doc(`- 項目\n${body}`));
        const seen = await page.evaluate(async () => {
            const { diagram, lab } = window as unknown as GonePage;
            const opacities = (): Array<string | null> =>
                [2, 3].map((id) => {
                    const { display, opacity } = getComputedStyle(document.querySelector(`.mdag-nodes .mdag-node[data-id="${id}"] .mdag-note-mark`) as Element);
                    return display === 'none' ? null : opacity;
                });
            const values = [opacities()];
            const cleared = diagram.clearDiff(1200);
            await lab.sleep(100);
            diagram.view.setOptions({ details: 'click' });
            for (let count = 0; count < 4; count++) {
                values.push(opacities());
                await lab.sleep(100);
            }
            await cleared;
            return values;
        });
        expect(seen).toEqual([[null, '1'], ...Array.from({ length: 4 }, () => ['0', '1'])]);
        await expect(mark(page)).toHaveCount(0);
    });

    test('開いたまま、詳細のある内容に比べ直すと、新しい差分の中身に替わる。差分なしで更新すると閉じる', async ({ page }) => {
        await draw(page, BEFORE, AFTER, { details: 'click' });
        await mark(page).click();
        const update = (after: string, before?: string): Promise<void> =>
            page.evaluate(([after, before]) => {
                const { diagram } = window as unknown as { diagram: MarkdagDiagram };
                diagram.update(after, before === undefined ? {} : { diffFrom: before });
            }, [after, before] as const);
        await update(AFTER, doc('- 項目\n    > 別の 文\n'));
        expect(await shown(page)).toBe(`<div class="gone"><div>${del('別の 文')}</div></div>`);
        await update(doc('- 項目\n    > 新しい\n'), AFTER);
        expect(await shown(page)).toBe('<p><span class="ins">新しい</span></p>');
        await update(AFTER, BEFORE);
        expect(await shown(page)).toBe(OLD);
        await calls(page);
        await update(AFTER);
        expect(await shown(page)).toBeNull();
        expect(await calls(page)).toEqual(['閉じた 2']);
        const updated = await shape(page);
        await draw(page, null, AFTER, { details: 'click' });
        expect(updated).toBe(await shape(page));
    });
});

test('消したコード、画像、数式も、前の中身のまま消えたものとして出る', async ({ page }) => {
    await page.route('**/e2e/picture-1.png', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' }));
    await draw(page, doc('- 項目\n    > ![絵](/e2e/picture-1.png)\n    >\n    > ```js\n    > a\n    > ```\n    >\n    > $x^2$\n'), AFTER);
    await hover(page);
    await expect(page.locator('.mdag-popover')).toBeVisible();
    const popover = page.locator('.mdag-popover .mdag-diff-gone').first();
    await expect(popover.locator('.mdag-diff-del img')).toHaveCount(1);
    expect(await popover.locator('pre .mdag-diff-del').allTextContents()).toEqual(['a\n']);
    expect(await popover.locator('.mdag-diff-del').allTextContents()).toContain('x^2');
});

for (const [name, old, drawn] of [
    ['コード', '    > ```js\n    >\n    > a\n    > ```\n', 'pre'],
    ['画像', '    > ![](/e2e/picture-1.png)\n', 'img'],
    ['数式', '    > $x^2$\n', '.mdag-diff-del'],
] as const) {
    test(`${name}だけの詳細を消したときも、押す印と吹き出しが出る`, async ({ page }) => {
        await page.route('**/e2e/picture-1.png', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' }));
        await draw(page, doc(`- 項目\n${old}`), AFTER, { details: 'click' });
        await mark(page).click();
        await expect(page.locator(`.mdag-popover .mdag-diff-gone ${drawn}`)).toHaveCount(1);
    });
}

test('前のドキュメントのロゴは、前の絵で出る。開いたあとに届いても、その場で入る', async ({ page }) => {
    const WITH_LOGO = doc('- 項目\n    > 前の :gh: 終\n');
    await page.evaluate(
        ([before, after]) => {
            const target = window as unknown as GonePage & { arrive: () => void };
            target.diagram = target.lab.draw(after as string, { diffFrom: before, resolveIcon: () => new Promise((resolve) => (target.arrive = () => resolve(target.lab.svg(11)))) });
        },
        [WITH_LOGO, AFTER],
    );
    await hover(page);
    await expect(page.locator('.mdag-popover')).toBeVisible();
    expect(await page.locator('.mdag-popover .mdag-diff-del').allTextContents()).toEqual(['前の :gh: 終']);
    const found = await page.evaluate(async () => {
        const { lab, arrive, diagram } = window as unknown as GonePage & { arrive: () => void };
        arrive();
        await lab.sleep(50);
        const late = lab.logos('.mdag-popover .mdag-diff-gone');
        await diagram.clearDiff(0);
        return { late, rest: document.querySelectorAll('#host [data-diff-only]').length };
    });
    expect(found).toEqual({ late: [11], rest: 0 });

    // 相対パスのロゴは、前のドキュメントと一緒に渡されたもの
    const own = (text: string): string => text.replace('"set:gh"', './own.svg');
    await page.mouse.move(2, 2);
    await page.evaluate(
        ([before, after]) => {
            const target = window as unknown as GonePage;
            const { lab } = target;
            target.diagram = lab.draw(after as string, { logos: { './own.svg': lab.svg(12) }, diffFrom: { source: before as string, logos: { './own.svg': lab.svg(13) } } } as RenderOptions);
        },
        [own(WITH_LOGO), own(AFTER)],
    );
    await hover(page);
    await expect(page.locator('.mdag-popover')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as GonePage).lab.logos('.mdag-popover'))).toEqual([13]);
});

test('検索: 前の詳細は一致に数えず、色も塗らない。同じ吹き出しのタグには塗る', async ({ page }) => {
    const [before, after] = [doc(`- 項目 #env:prod\n${GONE}`), doc('- 項目 #env:prod\n')].map((text) => withTags(text, 'click')) as [string, string];
    await draw(page, before, after, { details: 'click' });
    await page.evaluate(() => {
        const { lab, diagram } = window as unknown as GonePage;
        lab.core.attachSearch(diagram.view).open();
    });
    const painted = (): Promise<string[]> =>
        page.evaluate(() =>
            ['mdag-search', 'mdag-search-current'].flatMap((name) =>
                [...((CSS.highlights.get(name) ?? []) as Iterable<StaticRange>)].map(({ startContainer, startOffset, endOffset }) => (startContainer.textContent ?? '').slice(startOffset, endOffset)),
            ),
        );
    const type = (text: string): Promise<void> => page.locator('.mdag-search-input').fill(text);
    await type('env:prod');
    await expect.poll(painted).toEqual(['env:prod']);
    expect(await shown(page)).toBe(`${OLD}<p class="popover-tags">#env:prod</p>`);
    await type('前の');
    await expect.poll(painted).toEqual([]);
    expect(await page.locator('.mdag-search-count').innerText()).not.toMatch(/[1-9]/);
});

test.describe('GUI 編集', () => {
    const edit = (page: Page, before: string | null): Promise<void> =>
        page.evaluate(
            ([before, after]) => {
                const target = window as unknown as GonePage;
                target.diagram = target.lab.edit(after as string, before === null ? {} : { diffFrom: before });
            },
            [before, AFTER] as const,
        );

    test('重ねると前の詳細が出て、ダブルクリックすると、空の詳細の入力が開く', async ({ page }) => {
        await edit(page, BEFORE);
        await hover(page);
        await expect(page.locator('.mdag-popover')).toBeVisible();
        expect(await shown(page)).toBe(OLD);
        await page.locator('.mdag-popover .mdag-diff-del').first().dblclick();
        const input = page.locator('.mdag-editor-details-editor textarea');
        await expect(input).toBeVisible();
        await expect(input).toHaveValue('');
    });

    test('既読にすると、差分を出さなかった編集の図と同じになる', async ({ page }) => {
        // 詳細の見せ方は、編集の層が決める (始めは重ねて見せる)
        const pressing = (): Promise<void> => page.evaluate(() => (window as unknown as GonePage).diagram.view.setOptions({ details: 'click' }));
        await edit(page, null);
        await pressing();
        const plain = await shape(page);
        await edit(page, BEFORE);
        await pressing();
        // 本物の押下はノードも選ぶので、印のクリックだけを送る
        await mark(page).dispatchEvent('click');
        expect(await shown(page)).toBe(OLD);
        await clear(page, 40);
        expect(await shown(page)).toBeNull();
        expect(await shape(page)).toBe(plain);
    });
});
