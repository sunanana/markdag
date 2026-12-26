// 描き直し、開閉、テーマの切り替え、GUI 編集の書き換えを繰り返しても、前の配置の枠が残らないことを、
// ビルドした配布物で確かめる (先に npm run build)。回収を起こせる chromium だけで見る
import { expect, test } from '@playwright/test';
import type { MarkdagDiagram, MarkdagView } from '../src/core';
import type { MarkdagEditor } from '../src/editor';
import { openLab, requireDist, type LabWindow } from './teardown-probe';

interface GrowthWindow extends LabWindow {
    diagram: MarkdagDiagram | MarkdagEditor;
    // 途中の配置の枠
    old: WeakRef<object>;
    // 繰り返した回数のうち、原文が変わった回数
    changed: number;
}

const TIMES = 200;

// どちらも、線が枠の名前の行を通る (名前の幅を測ってずらす) 文書。ノード 3 は「聞き取り」、2 は「調べる」
const docWith = (relations: string[]): string => `---
markdag:
    direction: TB
    legend:
        position: bottom-right
    relations:
${relations.map((line) => `        ${line}`).join('\n')}
    groups:
        team:
            label: とても長い名前のチームの枠
            boundary: true
        make:
            label: 作る人たちの長い名前の枠
            boundary: true
---

# 計画

## 調べる %team
- 聞き取り
- 比較

## 作る %make
- 画面
- 保存
- 公開
`;
const DOCS = {
    向きのある図: docWith(['depends:', '    - 調べる/比較 --> 作る/画面', '    - 調べる/聞き取り --> 作る/保存']),
    合流のある図: docWith(['join:', '    - 調べる/* --> 作る']),
};

test.beforeAll(requireDist);

for (const [name, source] of Object.entries(DOCS)) {
    for (const action of ['描き直し', '開閉', 'テーマの切り替え', 'GUI 編集の書き換え'] as const) {
        test(`${name}: ${action}を ${TIMES} 回繰り返しても、途中の配置の枠は回収される`, async ({ page, browserName }) => {
            test.skip(browserName !== 'chromium', '回収を起こす口が chromium にしかない');
            await openLab(page);
            const edits = action === 'GUI 編集の書き換え';
            const before = await page.evaluate(
                ({ source, edits }) => {
                    const target = window as unknown as GrowthWindow;
                    target.lab.host({ style: 'height: 700px' });
                    target.changed = 0;
                    target.diagram = edits ? target.lab.edit('A', source, { onChange: () => void target.changed++ }) : target.lab.draw('A', source);
                    return { frames: document.querySelectorAll('#host .mdag-frame').length, joins: document.querySelectorAll('#host .mdag-aggregate-point').length };
                },
                { source, edits },
            );
            expect(before).toEqual({ frames: 2, joins: name === '合流のある図' ? 1 : 0 });
            if (edits) await page.locator('#host .mdag-content:text-is("聞き取り")').click();

            await page.evaluate(
                ({ action, times, source }) => {
                    const target = window as unknown as GrowthWindow;
                    const { diagram } = target;
                    const { view } = diagram as { view: MarkdagView };
                    const framesOf = (): object[] => (view as unknown as { frames: object[] }).frames;
                    const step: Record<typeof action, (index: number) => void> = {
                        描き直し: () => void (diagram as MarkdagDiagram).update(source),
                        開閉: (index) => view.setFolded(index % 2 ? [] : [3 - 1]),
                        テーマの切り替え: (index) => view.setOptions({ theme: index % 2 ? 'light' : 'dark' }),
                        // 選んだノードを、タスクにする、外す
                        'GUI 編集の書き換え': () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })),
                    };
                    for (let index = 0; index < times; index++) {
                        step[action](index);
                        if (index === times / 2) target.old = new WeakRef(framesOf()[0]!);
                    }
                    // テーマの切り替えだけでは配置が替わらないことがあるので、最後に 1 度描き直して、いまの配置の枠を別のものにする
                    if ('update' in diagram) diagram.update(source.replace('保存', '保管'));
                    else diagram.setSource(source.replace('保存', '保管'));
                },
                { action, times: TIMES, source },
            );
            if (edits) expect(await page.evaluate(() => (window as unknown as GrowthWindow).changed)).toBe(TIMES);

            const cdp = await page.context().newCDPSession(page);
            await expect
                .poll(async () => {
                    await cdp.send('HeapProfiler.collectGarbage');
                    return page.evaluate(() => (window as unknown as GrowthWindow).old.deref() === undefined);
                }, { timeout: 5000 })
                .toBe(true);
            expect(await page.evaluate(() => document.querySelectorAll('#host .mdag-frame').length)).toBe(2);
        });
    }
}
