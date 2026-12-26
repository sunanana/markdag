// マウスカーソルを乗せて開いた詳細の吹き出しが、文書の差し替えのあとも、カーソルがまだそのノードの上にあれば開いたままで、
// 外れていれば閉じること。Shadow DOM の中の図でも、普通のページと同じになることを、ビルドした配布物で確かめる (先に npm run build)
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram } from '../src/core';
import { openLab, requireDist, type LabWindow } from './teardown-probe';

interface PopoverWindow extends LabWindow {
    // closed の Shadow DOM の中は document から見えないので、図を置く要素を控える
    figure: { root: HTMLElement; diagram: MarkdagDiagram };
    source(turn: number): string;
}

const PLACES = ['普通のページ', 'open の Shadow DOM', 'closed の Shadow DOM', '二重の Shadow DOM', '描いてから Shadow DOM へ移した図'] as const;
type Place = (typeof PLACES)[number];

test.beforeAll(requireDist);

async function draw(page: Page, place: Place): Promise<void> {
    await openLab(page);
    await page.evaluate(async (place) => {
        const target = window as unknown as PopoverWindow;
        const { lab } = target;
        target.source = (turn) => `---\nmarkdag: {}\n---\n\n# 計画\n\n- 甲\n    > 甲の詳細\n- 乙\n    > 乙の詳細\n- 丙 ${turn}\n`;
        // 図の要素の座標が、ページの座標と違う所に置く
        const host = lab.host({ style: 'margin: 30px 0 0 50px; width: 800px; height: 500px' });
        const root = document.createElement('div');
        root.style.height = '500px';
        // 描いたあとにスタイルシートが届くと、箱の大きさが変わって配置し直しになり、カーソルを乗せる所がずれる。届いてから描く
        const styled = async (parent: HTMLElement, mode: ShadowRootMode): Promise<ShadowRoot> => {
            const shadow = parent.attachShadow({ mode });
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = '/dist/style.css';
            const loaded = new Promise((done) => link.addEventListener('load', done, { once: true }));
            shadow.append(link);
            await loaded;
            return shadow;
        };
        const inside = async (): Promise<Element | ShadowRoot> => {
            if (place === '普通のページ') return host;
            const shadow = await styled(host, place === 'closed の Shadow DOM' ? 'closed' : 'open');
            if (place !== '二重の Shadow DOM') return shadow;
            const nested = document.createElement('div');
            shadow.append(nested);
            return styled(nested, 'open');
        };
        const parent = await inside();
        const moves = place === '描いてから Shadow DOM へ移した図';
        (moves ? document.body : parent).append(root);
        const diagram = lab.core.render(root, target.source(1), { animate: false });
        if (moves) parent.append(root);
        target.figure = { root, diagram };
        await lab.frames(3);
        diagram.fit();
    }, place);
}

// 名前のノードの箱の、左の端のそば (差し替えで名前が伸びても、箱の中にある)
const spotOf = (page: Page, name: string): Promise<{ x: number; y: number }> =>
    page.evaluate((name) => {
        const { root } = (window as unknown as PopoverWindow).figure;
        const box = [...root.querySelectorAll('.mdag-box')].find((element) => element.querySelector('.mdag-content')?.textContent?.trim().startsWith(name))!;
        const { x, y, height } = box.getBoundingClientRect();
        return { x: x + 8, y: y + height / 2 };
    }, name);

// 出ている吹き出しの文字 (出ていなければ null)
const shown = (page: Page): Promise<string | null> =>
    page.evaluate(() => {
        const popover = (window as unknown as PopoverWindow).figure.root.querySelector<HTMLElement>('.mdag-popover')!;
        return popover.hidden ? null : popover.textContent!.trim();
    });

// 文書を差し替え、その場の (待たずに見た) 吹き出しの文字を返す
const replace = (page: Page, turn: number): Promise<string | null> =>
    page.evaluate((turn) => {
        const { figure, source } = window as unknown as PopoverWindow;
        figure.diagram.update(source(turn));
        const popover = figure.root.querySelector<HTMLElement>('.mdag-popover')!;
        return popover.hidden ? null : popover.textContent!.trim();
    }, turn);

async function hover(page: Page, name: string): Promise<void> {
    const { x, y } = await spotOf(page, name);
    await page.mouse.move(x - 2, y);
    await page.mouse.move(x, y);
    await expect.poll(() => shown(page)).toBe(`${name}の詳細`);
}

for (const place of PLACES) {
    test(`${place}: 差し替えのあとも、カーソルの下のノードの吹き出しは開いたまま。カーソルを外してから差し替えると閉じる`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await draw(page, place);
        await hover(page, '甲');
        // 続けて差し替えても、閉じたり出直したりしない
        for (const turn of [2, 3]) expect(await replace(page, turn)).toBe('甲の詳細');
        await page.waitForTimeout(400);
        expect(await shown(page)).toBe('甲の詳細');

        // 何もない所 (図の領域の中) へ外し、閉じるのを待たずに差し替える
        await page.mouse.move(60, 500);
        expect(await replace(page, 4)).toBeNull();

        // 別のノードの上へ移してから差し替えると、前のノードの吹き出しは残らない
        await hover(page, '甲');
        const other = await spotOf(page, '丙');
        await page.mouse.move(other.x, other.y);
        expect(await replace(page, 5)).toBeNull();
        expect(errors).toEqual([]);
    });

    test(`${place}: カーソルの下のノードが、図の外から重ねたものに隠れていれば、差し替えると吹き出しは閉じる`, async ({ page }) => {
        await draw(page, place);
        // 重ねる所。図のいるツリーと、その外側のツリーを、document まで順に
        const levels = place === '普通のページ' ? 1 : place === '二重の Shadow DOM' ? 3 : 2;
        for (let level = 0; level < levels; level += 1) {
            for (const through of [false, true]) {
                await hover(page, '甲');
                const left = await page.evaluate(
                    ({ level, through, turn }) => {
                        const { figure, source } = window as unknown as PopoverWindow;
                        let tree = figure.root.getRootNode();
                        for (let up = 0; up < level; up += 1) tree = (tree as ShadowRoot).host.getRootNode();
                        const menu = document.createElement('div');
                        menu.style.cssText = `position: fixed; inset: 0; z-index: 99; pointer-events: ${through ? 'none' : 'auto'}`;
                        (tree instanceof Document ? tree.body : tree).appendChild(menu);
                        figure.diagram.update(source(turn));
                        const popover = figure.root.querySelector<HTMLElement>('.mdag-popover')!;
                        menu.remove();
                        return popover.hidden ? null : popover.textContent!.trim();
                    },
                    { level, through, turn: 10 + level * 2 + Number(through) },
                );
                // 操作を通すものは、隠していない
                expect(left, `${level} 段外、操作を${through ? '通す' : '受ける'}`).toBe(through ? '甲の詳細' : null);
                await page.mouse.move(60, 500);
                expect(await replace(page, 20 + level * 2 + Number(through))).toBeNull();
            }
        }
    });
}
