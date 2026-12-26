// 配布する CSS (コメントと空白を削ったもの) で描いた図が、元のスタイルシートで描いた図と同じになることを、実際のブラウザで確かめる。
// 比べるのは、ブラウザが読んだ規則の文字、図の中の全部の要素の計算済みのスタイル、画面の画素の 3 つで、どれも完全に同じであることを求める。
// CSS ごとに新しいページを開き、CSS を読み込んでから初めから描く。描いたあとに差し替えると、要素の大きさの実測と文字の計測が前の CSS のまま残る。
// 先に同じ CSS で 2 回描いて同じになることを見る。ならない場面では、違いが CSS によるものか分からない。
// 後ろの半分は、配布物がページに足す <style> と、書き出した HTML の <style> が、この CSS と同じ文字であることを見る。
// 先に npm run build
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { Diagnostic, init as Init, render as Render } from '../src/core';
import type { buildStandaloneHtml as BuildStandaloneHtml, init as InitStandalone } from '../src/standalone';

type Theme = 'light' | 'dark';
type StageWindow = Window & { editorHarness: EditorHarness };

const DIST = resolve('dist');
const readSource = (): string => readFileSync(resolve('src/style.css'), 'utf8');
const readDist = (): string => readFileSync(join(DIST, 'style.css'), 'utf8');

const LOGO_SVG = '<svg viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/></svg>';

// 枠、関係の線、まとめの線、タスクの 4 つの状態、マイルストーン、薄くしたノード、タグ、詳細、コード、印、表、リンク、取り消し線、ロゴ、凡例を持つ文書
const docWith = (display: 'always' | 'click'): string => `---
title: 配布する CSS
markdag:
    relations:
        fork:
            - 要件 --> 設計/*
        join:
            - 実装/* --> 公開
        depends:
            - 画面 --> 登録
    groups:
        design:
            label: 設計チーム
            color: "#3B7DD8"
            boundary: true
        build:
            label: 開発チーム
            color: "#8A5FC2"
            boundary: true
            icon: gh
    icons:
        gh: simple-icons:github
        fire: "🔥"
    tags:
        display: ${display}
    details:
        display: ${display}
    tasks:
        cycle: [' ', '/', 'x']
        dim:
            states: ['x', '-']
            details: hover
            tags: keep
    legend:
        position: bottom-right
        display:
            - groups
            - branches
    branches:
        - 要件
        - 設計
        - 実装
---

# 配布する CSS

## 要件

- ==印== と ~~取り消し~~ と \`code\` と [リンク](https://example.com/) と *斜体*
- :fire: と :gh: のロゴ

## 設計 %design

### 画面
### 通信

## 実装 %build

- [x] 一覧 #owner:bob
- [/] 登録 #owner:alice,bob #priority:high
    > 送信先は **API**。
    >
    > - \`POST\` で送る
    > - 誤りは項目の下に出す
- [ ] 検索
- [-] 削除
    > 今回の範囲から外した。

## 資料

| 項目 | 値 |
| - | - |
| 幅 | 10 |

\`\`\`js
const width = 10;
\`\`\`

## **公開**
`;

interface Scene {
    name: string;
    layer: 'view' | 'edit';
    source: string;
    act?: (page: Page, source: string) => Promise<void>;
    // この場面で見えているはずのもの。1 つでも欠けたら、比べても意味がない
    shows: string[];
}

// 1 行目の文字が text のノード
const nodeSelector = (page: Page, source: string, text: string): Promise<string> =>
    page.evaluate(
        ({ source, text }) => {
            const node = (window as unknown as StageWindow).editorHarness.core.parseDocument(source).nodes.find((item) => item.refText === text);
            if (!node) throw new Error(`ノード「${text}」がない`);
            return `#a .mdag-node[data-id="${node.id}"]`;
        },
        { source, text },
    );

// 要素が表に出ている点を、真ん中に近い順に探して押す。図の領域はスクロールを戻すので、座標を決めて押す
async function press(page: Page, selector: string): Promise<void> {
    const point = await page.evaluate((selector) => {
        const element = [...document.querySelectorAll(selector)].find((item) => item.checkVisibility());
        if (!element) return null;
        const { left, top, width, height } = element.getBoundingClientRect();
        const steps = [0.5, 0.3, 0.7, 0.1, 0.9];
        for (const fy of steps) {
            for (const fx of steps) {
                const [x, y] = [left + width * fx, top + height * fy];
                if (element.contains(document.elementFromPoint(x, y))) return { x, y };
            }
        }
        return null;
    }, selector);
    if (!point) throw new Error(`押せる点がない: ${selector}`);
    await page.mouse.click(point.x, point.y);
    await settle(page);
}

async function selectNode(page: Page, source: string, text: string): Promise<void> {
    await press(page, `${await nodeSelector(page, source, text)} .mdag-box`);
}

const SCENES: Scene[] = [
    {
        name: '表示の図',
        layer: 'view',
        source: docWith('always'),
        shows: [
            '.mdag-frame',
            '.mdag-frame-label',
            '.mdag-frame-icon',
            '.mdag-edge',
            '.mdag-aggregate-point',
            '.mdag-node[data-task="todo"]',
            '.mdag-node[data-task="doing"]',
            '.mdag-node[data-task="done"][data-dimmed]',
            '.mdag-node[data-task="canceled"][data-dimmed]',
            '.mdag-node[data-milestone]',
            '.mdag-tags',
            '.mdag-details li',
            '.mdag-content pre > code',
            '.mdag-content code',
            '.mdag-content mark',
            '.mdag-content table td',
            '.mdag-content a',
            '.mdag-content s',
            '.mdag-content em',
            '.mdag-icon svg',
            '.mdag-legend li',
        ],
    },
    {
        name: '詳細とタグの吹き出し',
        layer: 'view',
        source: docWith('click'),
        act: async (page, source) => press(page, `${await nodeSelector(page, source, '登録')} .mdag-note-mark`),
        shows: ['.mdag-node[data-pinned]', '.mdag-popover .mdag-details li', '.mdag-popover .mdag-popover-tags'],
    },
    {
        name: '検索を開いて、一致と今の一致がある図',
        layer: 'view',
        source: docWith('always'),
        act: async (page) => {
            await page.mouse.move(SCREEN.width / 2, SCREEN.height - 10);
            await page.keyboard.press('ControlOrMeta+f');
            await page.locator('.mdag-search-input').fill('設計');
            await expect(page.locator('.mdag-search-item')).toHaveCount(2);
            // 1 つ目の一致は枠の名前なので、ノードの文字の一致へ進める
            await page.keyboard.press('Enter');
            await expect(page.locator('#a .mdag-node[data-search-current]')).toHaveCount(1);
            // ノードの文字の上の色 (::highlight) は要素を持たないので、登録されていることだけをここで見て、色は画面で比べる
            expect(await page.evaluate(() => [...CSS.highlights.values()].reduce((sum, highlight) => sum + highlight.size, 0))).toBeGreaterThan(0);
        },
        shows: ['.mdag-search', '.mdag-search-item[aria-selected="true"]', '.mdag-search-item mark', '.mdag-node[data-search-current]', '.mdag-search-hit'],
    },
    {
        name: 'GUI 編集でノードを選んだ図',
        layer: 'edit',
        source: docWith('always'),
        act: (page, source) => selectNode(page, source, '通信'),
        shows: ['.mdag-node[data-selected]', '.mdag-editor-toolbox', '.mdag-editor-bar-button', '.mdag-editor-handle', '.mdag-editor-legend-row'],
    },
    {
        name: 'GUI 編集で詳細の入力を開いた図',
        layer: 'edit',
        source: docWith('always'),
        act: async (page, source) => {
            await selectNode(page, source, '通信');
            await press(page, '#a .mdag-editor-bar-button[data-command="details"]');
        },
        shows: ['.mdag-editor-details-editor > textarea', '.mdag-editor-details-button[data-action="save"]'],
    },
    {
        name: 'GUI 編集でタグのパネルを開いた図',
        layer: 'edit',
        source: docWith('always'),
        act: async (page, source) => {
            await selectNode(page, source, '通信');
            await press(page, '#a .mdag-editor-bar-button[data-command="tag-select"]');
        },
        shows: ['.mdag-editor-tag-panel', '.mdag-editor-tag-row'],
    },
    {
        name: 'GUI 編集で凡例のグループの色を開いた図',
        layer: 'edit',
        source: docWith('always'),
        act: (page) => press(page, '#a .mdag-editor-legend-row[data-group="design"] .mdag-editor-legend-chip'),
        shows: ['.mdag-editor-legend[data-open]', '.mdag-editor-color-picker', '.mdag-editor-swatch'],
    },
];

// 動きが終わり、図の要素が 3 コマ続けて同じ所にあるまで待つ
const settle = (page: Page): Promise<void> =>
    page.evaluate(async () => {
        await document.fonts.ready;
        const shape = (): string =>
            JSON.stringify(
                [...document.querySelectorAll('#a *')].map((element) => {
                    const { left, top, width, height } = element.getBoundingClientRect();
                    return [left, top, width, height];
                }),
            );
        for (let last = shape(), same = 0; same < 3; ) {
            await new Promise((done) => requestAnimationFrame(done));
            const now = shape();
            same = now === last && document.getAnimations().every((animation) => animation.playState !== 'running') ? same + 1 : 0;
            last = now;
        }
    });

interface Capture {
    rules: string[];
    // 要素の名前と、その要素と疑似要素の計算済みのスタイルの番号 (styles の添字)
    elements: Array<{ name: string; styles: number[] }>;
    styles: string[];
    screen: Buffer;
}

// 図を画面いっぱいに描く
const SCREEN = { width: 1280, height: 800 };
const PSEUDOS = ['', '::before', '::after', '::selection'];

async function capture(context: BrowserContext, css: string, scene: Scene, theme: Theme): Promise<Capture> {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize(SCREEN);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    const sheet = await page.addStyleTag({ content: css });
    const diagnostics = await page.evaluate(
        ({ layer, source, theme, svg }): Diagnostic[] => {
            document.getElementById('b')?.remove();
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            Object.assign(container.style, { width: '100vw', height: '100vh' });
            const { core, editor } = (window as unknown as StageWindow).editorHarness;
            const options = { injectStyle: false, animate: false, theme, resolveIcon: () => svg };
            return layer === 'view' ? core.render(container, source, options).diagnostics : editor.mountEditor(container, source, { ...options, mode: 'edit' }).diagnostics;
        },
        { layer: scene.layer, source: scene.source, theme, svg: LOGO_SVG },
    );
    expect(diagnostics).toEqual([]);
    await settle(page);
    await scene.act?.(page, scene.source);
    await settle(page);
    for (const selector of scene.shows) expect(await page.locator(`#a ${selector}`).filter({ visible: true }).count(), `${selector} が見えている`).toBeGreaterThan(0);

    const rules = await sheet.evaluate((element) => {
        const texts: string[] = [];
        const walk = (list: CSSRuleList): void => {
            for (const rule of list) {
                texts.push(rule.cssText);
                if ('cssRules' in rule) walk(rule.cssRules as CSSRuleList);
            }
        };
        walk((element as HTMLStyleElement).sheet!.cssRules);
        return texts;
    });
    // CSS 変数を計算済みのスタイルの一覧に出すかはブラウザによって違うので、スタイルシートが定める名前を渡して必ず読む
    const variables = [...new Set(readSource().match(/--[\w-]+(?=\s*:)/g))];
    const read = await page.evaluate(
        ({ pseudos, variables }) => {
            const numbers = new Map<string, number>();
            const elements = [...document.querySelectorAll('#a, #a *')].map((element, index) => {
                const id = element.closest('[data-id]')?.getAttribute('data-id');
                const name = `${index}: ${element.localName}.${element.getAttribute('class') ?? ''}${id ? ` (ノード ${id})` : ''}`;
                const styles = pseudos.map((pseudo) => {
                    const style = getComputedStyle(element, pseudo || null);
                    // 一覧の並びはページごとに変わることがあるので、名前の順にそろえる
                    const properties = [...new Set([...style, ...variables])].sort();
                    const text = properties.map((property) => `${property}: ${style.getPropertyValue(property)}`).join('\n');
                    const number = numbers.get(text) ?? numbers.size;
                    numbers.set(text, number);
                    return number;
                });
                return { name, styles };
            });
            return { elements, styles: [...numbers.keys()] };
        },
        { pseudos: PSEUDOS, variables },
    );
    const screen = await page.screenshot({ animations: 'disabled' });
    expect(errors).toEqual([]);
    await page.close();
    return { rules, ...read, screen };
}

// 違う所を、読める形で 10 件まで並べる。同じなら空
async function differences(a: Capture, b: Capture, info: TestInfo, label: string): Promise<string[]> {
    const found: string[] = [];
    if (!a.screen.equals(b.screen)) {
        found.push('画面の画素が違う');
        await info.attach(`${label}-1.png`, { body: a.screen, contentType: 'image/png' });
        await info.attach(`${label}-2.png`, { body: b.screen, contentType: 'image/png' });
    }
    if (a.rules.length !== b.rules.length) found.push(`規則の数: ${a.rules.length} / ${b.rules.length}`);
    a.rules.forEach((rule, index) => {
        if (rule !== b.rules[index]) found.push(`規則 ${index}: ${rule} / ${b.rules[index]}`);
    });
    if (a.elements.length !== b.elements.length) found.push(`要素の数: ${a.elements.length} / ${b.elements.length}`);
    a.elements.forEach((element, index) => {
        const other = b.elements[index];
        if (other?.name !== element.name) found.push(`要素: ${element.name} / ${other?.name}`);
        PSEUDOS.forEach((pseudo, at) => {
            const [mine, theirs] = [a.styles[element.styles[at] ?? -1]?.split('\n') ?? [], b.styles[other?.styles[at] ?? -1]?.split('\n') ?? []];
            if (mine.join('\n') === theirs.join('\n')) return;
            const changed = mine.flatMap((line, row) => (line === theirs[row] ? [] : [`${line} → ${theirs[row]}`]));
            found.push(`スタイル ${element.name}${pseudo}: ${changed.slice(0, 5).join('; ')}`);
        });
    });
    return found.slice(0, 10);
}

// Chromium は変わった所だけを塗り直すので、塗り直しの回数が違うと、同じ図でも角丸の縁の画素がわずかに変わることがある。
// いつも全体を塗らせて、画素を完全に同じかどうかで比べられるようにする
test.use({
    launchOptions: [async ({ browserName }, use) => use(browserName === 'chromium' ? { args: ['--disable-partial-raster'] } : {}), { scope: 'worker' }],
});

test.beforeAll(() => {
    for (const file of ['core.js', 'editor.js', 'standalone.js', 'markdag.iife.js', 'markdag.core.iife.js', 'style.css', 'markdag.wasm']) {
        if (!existsSync(join(DIST, file))) throw new Error(`dist/${file} がない (npm run build を先に実行する)`);
    }
});

test.describe('元のスタイルシートと配布する CSS で描いた図が同じ', () => {
    for (const theme of ['light', 'dark'] as const) {
        for (const scene of SCENES) {
            test(`${scene.name} (${theme})`, async ({ context }, info) => {
                expect(readDist()).not.toBe(readSource());
                const source = await capture(context, readSource(), scene, theme);
                const again = await capture(context, readSource(), scene, theme);
                expect(await differences(source, again, info, 'same-css'), '同じ CSS で 2 回描いて同じになる').toEqual([]);
                const compact = await capture(context, readDist(), scene, theme);
                expect(source.rules.length).toBeGreaterThanOrEqual(300);
                expect(source.elements.length).toBeGreaterThan(100);
                expect(await differences(source, compact, info, 'compact'), '配布する CSS で描いても同じになる').toEqual([]);
            });
        }
    }
});

test.describe('配布物が使う CSS が dist/style.css と同じ文字', () => {
    // 描く前と後の head を比べ、描いたことで足された <style> の文字を返す
    const drawAndReadStyles = (page: Page, from: 'imported' | 'global'): Promise<string[]> =>
        page.evaluate(async (from) => {
            type Entry = { init: typeof Init; render: typeof Render };
            const target = window as unknown as { imported: Entry; markdag: Entry };
            const entry = from === 'imported' ? target.imported : target.markdag;
            await entry.init(from === 'imported' ? new URL('/dist/markdag.wasm', location.href) : undefined);
            const before = new Set(document.head.querySelectorAll('style'));
            const container = document.createElement('div');
            container.style.cssText = 'width: 600px; height: 400px;';
            document.body.append(container);
            entry.render(container, '# A\n\n- b\n', { animate: false });
            return [...document.head.querySelectorAll('style')].filter((style) => !before.has(style)).map((style) => style.textContent ?? '');
        }, from);

    for (const file of ['markdag.js', 'core.js']) {
        test(`ES モジュール版 (${file})`, async ({ page }) => {
            await page.goto('/e2e/editor-harness.html');
            await page.addScriptTag({ type: 'module', content: `import * as imported from '/dist/${file}'; window.imported = imported;` });
            await page.waitForFunction(() => 'imported' in window);
            expect(await drawAndReadStyles(page, 'imported')).toEqual([readDist().replace(/\n$/, '')]);
        });
    }

    for (const file of ['markdag.iife.js', 'markdag.core.iife.js']) {
        test(`IIFE 版 (${file})`, async ({ page }) => {
            await page.setContent('<!doctype html><title>iife</title><body></body>');
            await page.addScriptTag({ path: join(DIST, file) });
            expect(await drawAndReadStyles(page, 'global')).toEqual([readDist().replace(/\n$/, '')]);
        });
    }

    test('書き出した単体 HTML の図の CSS', async ({ page }) => {
        const { buildStandaloneHtml, init } = (await import(pathToFileURL(join(DIST, 'standalone.js')).href)) as { buildStandaloneHtml: typeof BuildStandaloneHtml; init: typeof InitStandalone };
        await init();
        await page.setContent(buildStandaloneHtml({ source: '# A\n\n- b\n' }));
        await expect(page.locator('.mdag-node')).toHaveCount(2);
        expect(await page.evaluate(() => document.querySelector('style')?.textContent)).toBe(`\n${readDist().replace(/\n$/, '')}\n`);
    });
});
