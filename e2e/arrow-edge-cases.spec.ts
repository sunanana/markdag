// GUI 編集の矢印キーの、まれな順番と組み合わせ。来た道のノードの名前が変わる、押し始めが図に届かない、押下が取り消される、クリックが来ない、
// 差分の図の描く細かさが替わる、アプリのコードが途中で例外を投げる、枠が 2 つに分かれる。
// ビルドした配布物の図で、キーとマウスを使って見る。先に npm run build
import { expect, test, type Page } from '@playwright/test';
import { AREA, clickNode, documentOf, evaluateEditor, foldOnly, isSettled, look, mountFigure, nodeId, startedReactions, type StateWindow } from './arrow-states';

const press = (page: Page, key: string): Promise<void> => page.keyboard.press(key);
const selection = async (page: Page): Promise<string> => (await look(page)).selection;
const idle = (page: Page): Promise<void> => expect.poll(async () => (await look(page)).reaction, '反応が終わる').toBe('none');
const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise((done) => void requestAnimationFrame(() => requestAnimationFrame(() => done()))));

// 来た道の途中のノードと、いちばん新しい来たノードの名前が、どちらも変わったとき
test('@editor 来た道のノードが 2 つ、外からの差し替えで名前が変わったら、新しいほうも忘れる', async ({ page }) => {
    await mountFigure(page, documentOf());
    await clickNode(page, 'フロント');
    await press(page, 'ArrowUp');
    expect(await selection(page)).toBe('API');
    await press(page, 'ArrowLeft');
    expect(await selection(page)).toBe('設計');
    await evaluateEditor(page, (editor) => void editor.setSource(editor.getSource().replace('フロント', '入口').replace('- API', '- REST')));
    expect(await selection(page)).toBe('設計');
    await press(page, 'ArrowRight');
    expect(await selection(page), '来た REST ではなく、いちばん近いノード').toBe('画面');
});

// 入力欄がキーを外へ伝えないページでは、図は押し始めを受け取れない
test('@editor 図で動いてキーを離したあと、押し始めを外へ伝えない入力欄で押したキーの続きが、行き先のないまま図に届いても、反応を出さない', async ({ page }) => {
    await mountFigure(page, documentOf());
    await page.evaluate(() => {
        const input = document.createElement('input');
        input.id = 'outside';
        input.style.position = 'fixed';
        input.addEventListener('keydown', (event) => event.stopPropagation());
        document.body.append(input);
    });
    await clickNode(page, 'フロント');
    await press(page, 'ArrowDown');
    expect(await selection(page)).toBe('バック');
    await page.locator('#outside').focus();
    await page.keyboard.down('ArrowDown');
    await page.locator('#a').focus();
    await page.keyboard.down('ArrowDown');
    await page.keyboard.up('ArrowDown');
    expect(await selection(page)).toBe('バック');
    expect(await startedReactions(page)).toEqual([]);
});

const PAIR = '# 根\n## 子\n';
const CHILD_PLUS = '#a [data-handle="child"]';

// 子の + の、→ の反応で右へはみ出した端 (元の位置では当たらない所)。反応はいちばん遠い所で留める
async function pushedEdge(page: Page): Promise<{ x: number; y: number }> {
    await mountFigure(page, PAIR);
    await clickNode(page, '子');
    await page.mouse.move(AREA.width - 5, AREA.height - 5);
    const right = (): Promise<{ x: number; y: number }> =>
        page.evaluate((button) => {
            const area = document.querySelector(button)!.getBoundingClientRect();
            const y = Math.round(area.top + area.height / 2);
            for (let x = Math.ceil(area.right) + 14; x > area.left; x -= 1) if (document.elementFromPoint(x, y)?.closest(button)) return { x, y };
            throw new Error('+ に当たる点がない');
        }, CHILD_PLUS);
    const rest = await right();
    await page.evaluate(() => void ((window as unknown as StateWindow).isHeld = true));
    await press(page, 'ArrowRight');
    await frames(page);
    await page.evaluate(() => {
        for (const animation of (window as unknown as StateWindow).reactions()) animation.currentTime = 84;
    });
    const { x, y } = await right();
    expect(x, 'はみ出した端').toBeGreaterThan(rest.x + 3);
    return { x: x - 1, y };
}

for (const button of ['middle', 'right'] as const) {
    test(`@editor 反応ではみ出した + の端を主ボタンでないボタン (${button}) で押しても、子を足さない`, async ({ page }) => {
        const { x, y } = await pushedEdge(page);
        await page.mouse.move(x, y);
        await page.mouse.down({ button });
        await page.mouse.up({ button });
        await frames(page);
        expect((await look(page)).source).toBe(PAIR);
    });
}

// 押した相手が描き直しで外れると、ブラウザは続くクリックを送らない
test('@editor 代わりに送ったクリックのあとに、ブラウザのクリックが来なくても、キーボードで押したボタンと、次のクリックは届く', async ({ page }) => {
    const spot = await pushedEdge(page);
    await page.evaluate(() => {
        const button = document.createElement('button');
        button.id = 'app';
        button.style.cssText = 'position: fixed; right: 0; top: 0; width: 60px; height: 40px; z-index: 99;';
        const heard: string[] = [];
        button.addEventListener('click', (event) => void heard.push(event.detail === 0 ? 'キーボード' : 'マウス'));
        Object.assign(window, { heard });
        document.body.append(button);
    });
    await page.mouse.click(spot.x, spot.y);
    expect((await look(page)).source, '前提: 代わりに送った').not.toBe(PAIR);
    await page.locator('#app').focus();
    await press(page, 'Enter');
    await page.locator('#app').click();
    expect(await page.evaluate(() => (window as unknown as { heard: string[] }).heard)).toEqual(['キーボード', 'マウス']);
});

// 押下の取り消しと、2 本の指は、合成のポインタで起こす
const pointer = (page: Page, type: string, { x, y }: { x: number; y: number }, pointerId = 1): Promise<void> =>
    page.evaluate(
        ({ type, x, y, pointerId }) => {
            const init = { clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId, isPrimary: pointerId === 1, bubbles: true, cancelable: true, composed: true };
            document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent(type, init));
        },
        { type, x, y, pointerId },
    );

test('@editor 反応ではみ出した + の端の押下が取り消されたら、次に同じ所を押して離しても、子を足さない', async ({ page }) => {
    const spot = await pushedEdge(page);
    await pointer(page, 'pointerdown', spot);
    await pointer(page, 'pointercancel', spot);
    await page.mouse.click(spot.x, spot.y);
    await frames(page);
    expect((await look(page)).source).toBe(PAIR);
});

test('@editor 反応ではみ出した + の端を押している間に、先に触れていた別の指が離れても、押した指を離すと子を足す', async ({ page }) => {
    const spot = await pushedEdge(page);
    await pointer(page, 'pointerdown', spot);
    await pointer(page, 'pointerup', { x: 20, y: AREA.height - 20 }, 2);
    expect((await look(page)).source, 'まだ押している').toBe(PAIR);
    await pointer(page, 'pointerup', spot);
    await frames(page);
    expect((await look(page)).source).toMatch(/^# 根\n## 子\n\s*### \S+\n$/);
});

const DIFFED = '# 企画\n## 設計\n- 画面\n- API\n## 実装\n- フロント\n- バック\n';
const rasterOf = (page: Page): Promise<string> => page.evaluate(() => (document.querySelector('#a .mdag-canvas') as HTMLElement).style.getPropertyValue('--mdag-diff-raster'));

test('@editor 差分を表示した図で反応を出しても、描く細かさは図の倍率のまま', async ({ page }) => {
    await mountFigure(page, DIFFED, { diffFrom: DIFFED.replace('- API\n', '') });
    await evaluateEditor(page, ({ view }) => view.setTransform({ x: 300, y: 200, k: 0.4 }));
    await expect.poll(() => rasterOf(page)).toBe('0.4');
    await clickNode(page, 'バック');
    await press(page, 'ArrowDown');
    expect(await startedReactions(page)).toEqual(['バック']);
    expect(await rasterOf(page)).toBe('0.4');
    await idle(page);
    expect(await rasterOf(page)).toBe('0.4');
});

test('@editor 差分を表示した図で、反応を待っている間に描く細かさを合わせ直しても、反応は出る', async ({ page }) => {
    await page.clock.install();
    await mountFigure(page, DIFFED, { diffFrom: DIFFED.replace('- API\n', ''), animate: true });
    await expect.poll(() => isSettled(page)).toBe(true);
    await evaluateEditor(page, ({ view }) => view.setTransform({ x: 300, y: 200, k: 1 }));
    await clickNode(page, 'バック');
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    await foldOnly(page, '設計');
    await evaluateEditor(page, ({ view }) => view.zoomBy(0.8, { x: 0, y: 0 }));
    const before = await rasterOf(page);
    await press(page, 'ArrowDown');
    await page.clock.runFor(250);
    expect(await rasterOf(page), '前提: 合わせ直した').not.toBe(before);
    expect(await startedReactions(page)).toEqual([]);
    await page.clock.runFor(400);
    expect(await startedReactions(page)).toEqual(['バック']);
});

test('@editor 重ねた要素を置き直す所のアプリのコードが、ドキュメントを替えてから例外を投げても、替えた図の動きが終わってから反応が出る', async ({ page }) => {
    await page.clock.install();
    await mountFigure(page, documentOf(), { animate: true });
    await expect.poll(() => isSettled(page)).toBe(true);
    await clickNode(page, 'バック');
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    const [target, folded] = [await nodeId(page, '企画'), await nodeId(page, '設計')];
    await page.evaluate(
        ({ target, folded }) => {
            const editor = (window as unknown as StateWindow).editor!;
            const element = document.createElement('div');
            let calls = 0;
            const within = (): null => {
                calls += 1;
                if (calls === 4) {
                    editor.setSource(editor.getSource().replace('- 画面', '- 画面の一覧と詳細\n- 画面の遷移'));
                    editor.view.setFolded([folded]);
                    throw new Error('アプリの例外');
                }
                return null;
            };
            editor.view.attachOverlay(element, { target: { node: target }, place: 'top', within });
            editor.view.setFolded([folded]);
            window.addEventListener('error', (event) => event.preventDefault());
        },
        { target, folded },
    );
    // 例外が出たこまで止める (次のこまが来ると、動いている印は付け直される)
    for (let count = 0; count < 100 && !(await look(page)).source.includes('画面の遷移'); count += 1) await page.clock.runFor(1).catch(() => undefined);
    expect((await look(page)).source, '前提: 途中で替わった').toContain('画面の遷移');
    expect(await isSettled(page), '前提: 替えた図が動いている').toBe(false);
    if ((await selection(page)) !== 'バック') await clickNode(page, 'バック');
    await press(page, 'ArrowDown');
    expect(await isSettled(page), '前提: まだ動いている').toBe(false);
    expect(await startedReactions(page), '動いている間').toEqual([]);
    await page.clock.runFor(600);
    expect(await startedReactions(page)).toEqual(['バック']);
});

// 名前が空の項目は配置の幅も 0 で、箱は縦に並ぶ兄弟の左の辺と同じ所に立つ
test('@editor 名前が空の兄弟があっても、← は空の兄弟ではなく親へ動く', async ({ page }) => {
    await mountFigure(page, documentOf());
    await clickNode(page, '結合');
    await press(page, 'ArrowLeft');
    expect(await selection(page)).toBe('テスト');
});

// 同じグループのノードが離れた枝にあると、枠は 2 つに分かれる。枠と枠のあいだの線は、外の向きに通る
test('@editor 同じグループの枠が 2 つに分かれていれば、あいだの線をさかのぼるキーは、枠の向きではなく外の向きで決まる', async ({ page }) => {
    const source = (direction: 'LR' | 'TB', inner: 'LR' | 'TB', after: string[]): string =>
        ['---', 'markdag:', `    direction: ${direction}`, '    relations:', '        depends:', '            - 前 --> 後', '    groups:', `        g: { label: 組, boundary: true, direction: ${inner} }`, '---', '# 根', '## 甲', '### 前 %g', '## 乙', '### 後 %g', ...after, ''].join('\n');
    await mountFigure(page, source('LR', 'TB', []));
    await clickNode(page, '後');
    await press(page, 'ArrowLeft');
    expect(await selection(page), '左から右').toBe('前');
    await mountFigure(page, source('TB', 'LR', ['### 下 1', '### 下 2']));
    await clickNode(page, '後');
    await press(page, 'ArrowUp');
    expect(await selection(page), '上から下').toBe('前');
});
