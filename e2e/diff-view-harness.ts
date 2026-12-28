// 差分を描く図の e2e の土台。入口 (外部と通信しないもの) と編集の層を、ソースのまま window に置く。
// lab は、起きたことを 1 本の記録に並べる図を描く。飾りのライブラリの到着は、loader を渡した図で arrive を呼んだときに起こす
import * as core from '../src/core';
import * as editor from '../src/editor';
import { renderWith } from '../src/render';
import { markContent } from '../src/view/diff/content';

export interface DiffLab {
    core: typeof core;
    editor: typeof editor;
    markContent: typeof markContent;
    log: string[];
    // 図を置く要素を作り直す
    host(): HTMLElement;
    draw(source: string, options?: core.RenderOptions): core.MarkdagDiagram;
    edit(source: string, options?: editor.EditorOptions): editor.MarkdagEditor;
    // 描くたびに飾りのライブラリを待つ図。arrive は、待っている分を読めたことにする
    drawWithDecorators(source: string, options?: core.RenderOptions): { diagram: core.MarkdagDiagram; arrive: () => Promise<void> };
    // 差分を出している図を、なし・出している・薄れているのどれかにする
    diagramIn(state: DiffStateName, options?: core.RenderOptions): Promise<{ diagram: core.MarkdagDiagram; cleared: () => boolean }>;
    // 出している差分の、動いた・変わったなどの要約。出していなければ null
    shown(diagram: { getDiff(): core.DocumentDiff | null }): string[] | null;
    texts(): string[];
    // 幅で見分けるロゴの SVG と、図に出ているロゴの幅 (文書の順)
    svg(width: number): string;
    logos(scope?: string): number[];
    sleep(ms: number): Promise<void>;
    BEFORE: string;
    AFTER: string;
    NEXT: string;
}

export type DiffStateName = 'none' | 'shown' | 'fading';

export interface DiffLabWindow extends Window {
    lab: DiffLab;
}

await core.init(new URL('/dist/markdag.wasm', location.href));

// 後のドキュメントの番号: 計画 1、設計 2、画面 3、保存 4、作る 5、部品 6、公開 7
const BEFORE = '---\nmarkdag: {}\n---\n\n# 計画\n\n## 設計\n- 画面\n- 古い項目\n\n## 作る\n- [ ] 部品\n';
const AFTER = '---\nmarkdag: {}\n---\n\n# 計画\n\n## 設計\n- 画面\n- 保存\n\n## 作る\n- [ ] 部品\n- 公開\n';
const NEXT = '---\nmarkdag: {}\n---\n\n# 計画\n\n## 設計\n- 画面\n- 保存\n\n## 作る\n- [ ] 部品\n- 公開\n- 見直し\n';

const log: string[] = [];
const noted = (options: core.RenderOptions): core.RenderOptions => ({
    animate: false,
    onChange: () => log.push('onChange'),
    ...options,
    onLayout: (snapshot) => {
        log.push('layout');
        options.onLayout?.(snapshot);
    },
});
// 今の図。描き直す前に片付けて、前の図の知らせが記録に混ざらないようにする
let current: { destroy(): void } | null = null;
const keep = <T extends { destroy(): void }>(diagram: T): T => {
    current = diagram;
    return diagram;
};
const host = (): HTMLElement => {
    current?.destroy();
    current = null;
    const element = document.createElement('div');
    element.id = 'host';
    document.body.replaceChildren(element);
    return element;
};

const lab: DiffLab = {
    core,
    editor,
    markContent,
    log,
    host,
    draw: (source, options = {}) => keep(core.render(host(), source, noted(options))),
    edit: (source, options = {}) =>
        keep(
            editor.mountEditor(host(), source, {
                animate: false,
                mode: 'edit',
                onChange: () => log.push('onChange'),
                ...options,
                onLayout: (snapshot) => {
                    log.push('layout');
                    options.onLayout?.(snapshot);
                },
            }),
        ),
    drawWithDecorators: (source, options = {}) => {
        let waiting: Array<(loaded: boolean) => void> = [];
        const diagram = keep(renderWith(host(), source, noted(options), () => new Promise((resolve) => waiting.push(resolve))));
        return {
            diagram,
            arrive: async () => {
                const arrived = waiting;
                waiting = [];
                // 読み込みは同じページで 1 度だけなので、描くたびの待ちのうち、描き直す合図になるのは 1 つ
                arrived.forEach((resolve, index) => resolve(index === arrived.length - 1));
                await new Promise((resolve) => setTimeout(resolve));
            },
        };
    },
    diagramIn: async (state, options = {}) => {
        const diagram = lab.draw(AFTER, { ...options, ...(state === 'none' ? {} : { diffFrom: BEFORE }) });
        let isCleared = false;
        if (state === 'fading') void diagram.clearDiff(400).then(() => (isCleared = true));
        // 既読は、呼んだコードが終わってから始まる
        await Promise.resolve();
        log.length = 0;
        return { diagram, cleared: () => isCleared };
    },
    shown: (diagram) => {
        const diff = diagram.getDiff();
        if (diff === null) return null;
        return [...diff.nodes.map((node) => `${node.status} ${node.label}`), ...diff.removed.map((node) => `removed ${node.label}`)];
    },
    texts: () => [...document.querySelectorAll('.mdag-node[data-id] .mdag-content')].map((element) => element.textContent ?? ''),
    svg: (width) => `<svg viewBox="0 0 9 9"><path d="M0 0h${width}v1z"/></svg>`,
    logos: (scope = '#host') => [...document.querySelectorAll(`${scope} .mdag-icon path`)].map((path) => Number(/^M0 0h(\d+)/.exec(path.getAttribute('d') ?? '')?.[1])),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    BEFORE,
    AFTER,
    NEXT,
};

(window as unknown as DiffLabWindow).lab = lab;
