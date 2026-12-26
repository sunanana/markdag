// 図を捨てる、同じ要素に描き直す、途中で例外が出る、のテストの共通の部品。
// ページの中に置く lab が、図を置く要素を作り、描いた図の受け口とフックの知らせを 1 本の記録に並べる。
// 要素のリスナーは、付けたときから外れるまで控える (数えるのは window と document と、図を置く要素の分)
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { HookModule, MarkdagDiagram, MarkdagView, RenderOptions } from '../src/core';
import type { EditorOptions, MarkdagEditor } from '../src/editor';
import type { EditorHarness } from './editor-harness';

export type Attributes = Record<string, string>;

export interface Lab extends EditorHarness {
    // 起きた順の知らせ (「図の名前.出来事」)
    log: string[];
    // ページの中身を捨て、図を置く要素を 1 つだけ作り直す
    host(attributes?: Attributes): HTMLElement;
    // 要素のタグ (属性の全部)
    tag(element: Element): Attributes;
    // 描いて捨てたあとに、描く前と同じになるもの: ほかの属性、class の組、スタイルの値、実際の高さ。文字の書き方 (並び、空白の数) は見ない
    state(element: HTMLElement): ElementState;
    // 空の文字のまま残っている class と style
    emptied(element: Element): string[];
    // 呼ばれた出来事を記録するフック。act は、記録したあとに呼ぶ
    module(name: string, act?: (event: string) => void): HookModule;
    // 知らせを記録する図を render で描く
    draw(name: string, source: string, options?: RenderOptions): MarkdagDiagram;
    // 知らせを記録する図を、GUI 編集のモードの mountEditor で描く。アプリの受け口の知らせは「図の名前:受け口」で並べる
    edit(name: string, source: string, options?: EditorOptions): MarkdagEditor;
    edgeKey(view: MarkdagView): string;
    frames(count?: number): Promise<void>;
    sleep(ms: number): Promise<void>;
}

export interface ElementState {
    attributes: Attributes;
    classes: string[];
    styles: string[];
    height: number;
}

export interface LabWindow extends Window {
    lab: Lab;
    startRecording(): void;
    liveListeners(): string[];
}

// ノードの番号: 計画 1、調べる 2、聞き取り 3、比較 4、作る 5、画面 6、保存 7、公開 8
export const SOURCE = `---
markdag:
    relations:
        depends:
            - 調べる/比較 --> 作る/画面
    groups:
        team:
            label: チーム
---

# 計画

## 調べる %team
- 聞き取り
    > 詳細の 1 行目
- 比較

## 作る
- 画面
- [ ] 保存
- [ ] 公開
`;

export const OTHER = `---
markdag: {}
---

# 別の計画

## 甲
- あ
- い
`;

export function requireDist(): void {
    for (const file of ['core.js', 'editor.js', 'markdag.wasm']) {
        if (!existsSync(join(resolve('dist'), file))) throw new Error(`dist/${file} がない (npm run build を先に実行する)`);
    }
}

// ページのスクリプトより先に差し替える。控えるのは startRecording のあとに付いたものだけ (開発サーバーのリスナーを数えない)
function recordListeners(): void {
    interface Entry {
        target: string;
        type: string;
        capture: boolean;
        listener: unknown;
    }
    const live = new Set<Entry>();
    let recording = false;
    const nameOf = (target: EventTarget): string | null => {
        if (target === window) return 'window';
        if (target === document) return 'document';
        return target instanceof Element && target.id === 'host' ? 'host' : null;
    };
    const captureOf = (options: unknown): boolean => (typeof options === 'object' && options !== null ? Boolean((options as AddEventListenerOptions).capture) : Boolean(options));
    const find = (target: string, type: string, listener: unknown, capture: boolean): Entry | undefined =>
        [...live].find((entry) => entry.target === target && entry.type === type && entry.listener === listener && entry.capture === capture);
    const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
    EventTarget.prototype.addEventListener = function (this: EventTarget | undefined, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
        const self = this ?? window;
        const target = nameOf(self);
        const { signal, once } = typeof options === 'object' ? options : {};
        if (recording && target !== null && listener !== null && !signal?.aborted && !find(target, type, listener, captureOf(options))) {
            const entry: Entry = { target, type, capture: captureOf(options), listener };
            live.add(entry);
            const forget = (): boolean => live.delete(entry);
            if (signal) add.call(signal, 'abort', forget, { once: true });
            if (once) add.call(self, type, forget, { once: true, capture: entry.capture });
        }
        return add.call(self, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (this: EventTarget | undefined, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
        const self = this ?? window;
        const target = nameOf(self);
        const entry = target === null ? undefined : find(target, type, listener, captureOf(options));
        if (entry) live.delete(entry);
        return remove.call(self, type, listener, options);
    };
    Object.assign(window, {
        startRecording: () => (recording = true),
        liveListeners: () => [...live].map((entry) => `${entry.target} ${entry.type}`).sort(),
    });
}

// wasm を読み込む前のページ。使うときに core.init を呼ぶ
const COLD_PAGE = '/e2e/teardown-cold.html';
const COLD_HTML = `<!doctype html><meta charset="utf-8"><style>body { margin: 0; }</style><script type="module">
import * as core from '/dist/core.js';
import * as editor from '/dist/editor.js';
window.editorHarness = { core, editor };
</script>`;

export async function openLab(page: Page, { init = true }: { init?: boolean } = {}): Promise<void> {
    await page.addInitScript(recordListeners);
    if (!init) await page.route(`**${COLD_PAGE}`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: COLD_HTML }));
    await page.goto(init ? '/e2e/editor-harness.html' : COLD_PAGE);
    await page.waitForFunction(() => 'editorHarness' in window);
    // mountStandalone はスタイルシートを差し込まないので、書き出した HTML と同じく、ページに置いておく
    await page.addStyleTag({ url: '/dist/style.css' });
    await page.evaluate(() => {
        const target = window as unknown as LabWindow & { editorHarness: EditorHarness };
        const { core, editor } = target.editorHarness;
        const log: string[] = [];
        const lab: Lab = {
            core,
            editor,
            log,
            host: (attributes = {}) => {
                const element = document.createElement('div');
                for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
                element.id = 'host';
                document.body.replaceChildren(element);
                return element;
            },
            tag: (element) => Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value]).sort(([a = ''], [b = '']) => a.localeCompare(b))),
            state: (element) => {
                const { class: _class, style: _style, ...attributes } = lab.tag(element);
                const { style } = element;
                const styles = [...style].map((name) => `${name}: ${style.getPropertyValue(name)} ${style.getPropertyPriority(name)}`.trim()).sort();
                return { attributes, classes: [...element.classList].sort(), styles, height: element.clientHeight };
            },
            emptied: (element) => ['class', 'style'].filter((name) => element.getAttribute(name) === ''),
            module: (name, act) => {
                // 飾りはノードごとに、原文の差し替えは描くたびに呼ばれるので、知らせの列には入れない
                const events = core.HOOK_EVENTS.filter((event) => event !== 'decorateNode' && event !== 'transformSource');
                return Object.fromEntries(
                    events.map((event) => [
                        event,
                        () => {
                            log.push(`${name}.${event}`);
                            act?.(event);
                        },
                    ]),
                ) as HookModule;
            },
            draw: (name, source, options = {}) =>
                core.render(document.querySelector<HTMLElement>('#host')!, source, {
                    animate: false,
                    onChange: () => void log.push(`${name}.onChange`),
                    onDiagnostic: ({ code }) => void log.push(`${name}.onDiagnostic ${code}`),
                    hooks: lab.module(name),
                    ...options,
                }),
            edit: (name, source, options = {}) => {
                const note = (listener: string) => () => void log.push(`${name}:${listener}`);
                return editor.mountEditor(document.querySelector<HTMLElement>('#host')!, source, {
                    animate: false,
                    mode: 'edit',
                    onChange: note('onChange'),
                    onModeChange: note('onModeChange'),
                    onSelectionChange: note('onSelectionChange'),
                    onLayout: note('onLayout'),
                    onTransform: note('onTransform'),
                    onFoldChange: note('onFoldChange'),
                    onDiagnostic: ({ code }) => void log.push(`${name}:onDiagnostic ${code}`),
                    hooks: lab.module(name),
                    ...options,
                });
            },
            edgeKey: () => document.querySelector<SVGElement>('#host .mdag-edge-hit')!.dataset.key!,
            frames: async (count = 2) => {
                for (let index = 0; index < count; index++) await new Promise((done) => requestAnimationFrame(done));
            },
            sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
        };
        target.lab = lab;
        target.startRecording();
    });
}
