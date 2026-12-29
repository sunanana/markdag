// GUI 編集の部品を、選んだノードのいる範囲の向き (左から右 LR / 上から下 TB) に合わせることの単体テスト (縦積みと枠ごとの向きの計画)。
// 期待は design.md 9 章 (つまみ、線を引くドラッグの予告線、アイコン) と、scope.md の「範囲の確認 3/8」の a (GUI 編集を TB の範囲に合わせる)、
// 「GUI 編集を触る 3/13」から書く。
// - つまみ (Handles): TB は子の + が下、兄弟の + が右。LR と向きを渡さないときは子の + が右、兄弟の + が下。線を引く点はどちらもノードの右下の角
// - 子の + と開閉の丸: 詳細を開いたノードで丸が題の高さに上がっても、丸に重ならない所まで + を下げる
// - 予告線 (LinkPreview): 図の側から渡された線を、図の倍率に合わせた太さで描く (線の形は途中の線の計算のテストが見る)
// - 帯の絵 (ContextBar): TB では子の追加の + が箱の下、兄弟追加の + が箱の右。名前と説明の文は向きで変えない
// 描いた図の上での置き場 (px、開閉の丸との間) は e2e と受け入れの例が見る。ここでは部品が図の側へ頼む置き場と、部品が作る絵だけを見る。
// DOM の層は、部品が作る要素のための小さな作り物 (この中の FakeElement) を document に差し込んで動かす
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '../src/core';
import type { Direction, OverlayAnchor } from '../src/core';
import { ContextBar } from '../src/editor/ui/context-bar';
import { Handles, type PlusHandleKind } from '../src/editor/ui/handles';
import { LinkPreview, type LinkDraft } from '../src/editor/ui/link-preview';

// ---- 部品が作る要素の作り物 ----

class FakeElement {
    readonly children: FakeElement[] = [];
    readonly dataset: Record<string, string> = {};
    readonly style: Record<string, string> = {};
    className = '';
    title = '';
    type = '';
    textContent = '';
    readonly isConnected = false;
    private readonly attributes = new Map<string, string>();

    constructor(readonly tagName: string) {}

    setAttribute(name: string, value: string): void {
        this.attributes.set(name, String(value));
    }

    getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
    }

    append(...nodes: FakeElement[]): void {
        this.children.push(...nodes);
    }

    appendChild(node: FakeElement): FakeElement {
        this.children.push(node);
        return node;
    }

    prepend(...nodes: FakeElement[]): void {
        this.children.unshift(...nodes);
    }

    insertBefore(node: FakeElement, before: FakeElement): void {
        this.children.splice(this.children.indexOf(before), 0, node);
    }

    replaceChildren(...nodes: FakeElement[]): void {
        this.children.splice(0, this.children.length, ...nodes);
    }

    remove(): void {}

    addEventListener(): void {}
}

class FakeResizeObserver {
    observe(): void {}

    disconnect(): void {}
}

beforeEach(() => {
    vi.stubGlobal('document', {
        createElement: (tagName: string) => new FakeElement(tagName),
        createElementNS: (_namespace: string, tagName: string) => new FakeElement(tagName),
    });
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const fake = (element: unknown): FakeElement => element as FakeElement;

// ---- つまみ ----

const NODE = 3;
const PLUSES: readonly PlusHandleKind[] = ['child', 'sibling'];

// 図に重ねる口の作り物。今重ねているつまみと、その相手と置き場を持つ (box を渡さなければ、箱は「見えていない」と答え、当たり判定は作らせない)
type Box = { width: number; height: number; fold: { x: number; y: number } | null };

function handlesOnDiagram(box: Box | null = null): { handles: Handles; placed: () => Record<string, OverlayAnchor>; childAt: () => string } {
    const attached = new Map<FakeElement, OverlayAnchor>();
    const attach = (element: HTMLElement, anchor: OverlayAnchor): (() => void) => {
        attached.set(fake(element), anchor);
        return () => attached.delete(fake(element));
    };
    const handles = new Handles(attach, () => box, { onDragStart: () => {}, onPlus: () => {} }, new AbortController().signal);
    // 線を引く点は入れ物ごと重ねるので、中のつまみの名前で呼ぶ
    const nameOf = (element: FakeElement): string => element.dataset.handle ?? element.children.map((child) => child.dataset.handle).join();
    return {
        handles,
        placed: () => Object.fromEntries([...attached].map(([element, anchor]) => [nameOf(element), anchor])),
        childAt: () => [...attached.keys()].find((element) => nameOf(element) === 'child')!.style.translate!,
    };
}

const placesOf = (placed: Record<string, OverlayAnchor>): Record<string, unknown> => Object.fromEntries(Object.entries(placed).map(([name, anchor]) => [name, anchor.place]));

const LR_PLACES = { link: 'cover', child: 'right', sibling: 'bottom' };
const TB_PLACES = { link: 'cover', child: 'bottom', sibling: 'right' };

describe('つまみの置き場 (Handles): design.md 9 章のつまみの項', () => {
    it.each([
        { name: '上から下の範囲: 子の + は下、兄弟の + は右', direction: 'TB', folds: false, places: TB_PLACES },
        { name: '上から下の範囲で開閉の丸を持つノード: 置き場は同じ', direction: 'TB', folds: true, places: TB_PLACES },
        { name: '左から右の範囲: 子の + は右、兄弟の + は下', direction: 'LR', folds: false, places: LR_PLACES },
        { name: '左から右の範囲で開閉の丸を持つノード: 置き場は同じ', direction: 'LR', folds: true, places: LR_PLACES },
    ] as const)('$name', ({ direction, folds, places }) => {
        const { handles, placed } = handlesOnDiagram();
        handles.show([NODE], PLUSES, direction, folds);
        expect(placesOf(placed())).toEqual(places);
        for (const [name, anchor] of Object.entries(placed())) expect(anchor.target, name).toEqual({ node: NODE });
    });

    it('向きを渡さなければ左から右の置き場 (direction を書かない図は今のまま)', () => {
        const { handles, placed } = handlesOnDiagram();
        handles.show([NODE], PLUSES);
        expect(placesOf(placed())).toEqual(LR_PLACES);
    });

    it('同じノードを選んだまま向きが変わると、+ を新しい向きの置き場へ重ね直す (LR から TB、TB から LR)', () => {
        const { handles, placed } = handlesOnDiagram();
        handles.show([NODE], PLUSES, 'LR');
        handles.show([NODE], PLUSES, 'TB');
        expect(placesOf(placed())).toEqual(TB_PLACES);
        handles.show([NODE], PLUSES, 'LR');
        expect(placesOf(placed())).toEqual(LR_PLACES);
    });

    it('求めた + だけを出す。上から下の範囲のルートは子の + が下で、兄弟の + はない', () => {
        const { handles, placed } = handlesOnDiagram();
        handles.show([NODE], ['child'], 'TB', true);
        expect(placesOf(placed())).toEqual({ link: 'cover', child: 'bottom' });
    });

    it('2 つ以上を選ぶと、上から下の範囲で出していた + を外し、合流させる点だけを選択の全体の右に出す', () => {
        const { handles, placed } = handlesOnDiagram();
        handles.show([NODE], PLUSES, 'TB');
        handles.show([NODE, NODE + 1]);
        expect(placed()).toEqual({ join: expect.objectContaining({ target: { nodes: [NODE, NODE + 1] }, place: 'right' }) });
    });
});

describe('子の + と開閉の丸 (Handles)', () => {
    // 丸は箱の右の端から 8px 右、題の高さ (上から 10px) にある。どれも図の倍率が 1 のときの長さ
    const OPEN = { width: 120, foldX: 128, title: 10 };

    // 丸がないときの置き場からの、子の + のずれ (画面の px)
    function shiftOf(height: number, k: number, foldY: number, direction: Direction = 'LR'): { across: number; down: number } {
        const at = (fold: Box['fold']): number[] => {
            const { handles, childAt } = handlesOnDiagram({ width: OPEN.width * k, height: height * k, fold });
            handles.setZoom(k);
            handles.show([NODE], PLUSES, direction, fold !== null);
            return childAt().split(' ').map(parseFloat);
        };
        const [free, beside] = [at(null), at({ x: OPEN.foldX * k, y: foldY * k })];
        return { across: beside[0]! - free[0]!, down: beside[1]! - free[1]! };
    }

    // 中心どうしを、丸の外の縁 7.5k と間 2k と + の半径 9.6 を足した長さまで離す。横の差は、枠の外の縁 5k とすき間 1 と + の半径 9.6 から、丸までの 8k を引いた長さ
    it.each([
        { name: '詳細 1 行、倍率 1 (19.1 離す。横の差は 7.6)', height: 49, k: 1, down: 10 + Math.sqrt(19.1 ** 2 - 7.6 ** 2) - 49 / 2 },
        { name: '詳細 1 行、倍率 0.5 (14.35 離す。横の差は 9.1)', height: 49, k: 0.5, down: 5 + Math.sqrt(14.35 ** 2 - 9.1 ** 2) - 24.5 / 2 },
        { name: '詳細 1 行、倍率 2 はもう離れている', height: 49, k: 2, down: 0 },
        { name: '詳細 2 行はもう離れている', height: 67, k: 1, down: 0 },
        { name: '詳細 5 行はもう離れている', height: 121, k: 1, down: 0 },
    ])('$name', ({ height, k, down }) => {
        const shift = shiftOf(height, k, OPEN.title);
        expect(shift.across).toBe(0);
        expect(shift.down).toBeCloseTo(down, 6);
    });

    it('下線の高さの丸と、上から下の範囲の下の丸では、+ を動かさない', () => {
        expect(shiftOf(20, 1, 20)).toEqual({ across: 0, down: 0 });
        expect(shiftOf(49, 1, 49)).toEqual({ across: 0, down: 0 });
        const below = (fold: Box['fold']): string => {
            const { handles, childAt } = handlesOnDiagram({ width: 120, height: 49, fold });
            handles.show([NODE], PLUSES, 'TB', fold !== null);
            return childAt().split(' ')[0]!;
        };
        expect(below({ x: 60, y: 53.2 })).toBe(below(null));
    });
});

// ---- 線を引くドラッグの予告線 ----

describe('線を引くドラッグの予告線 (LinkPreview)', () => {
    const draft = (paths: string[], scale = 1): LinkDraft => ({ paths, end: { x: 200, y: 50 }, scale });

    function previewIn(): { preview: LinkPreview; shown: () => { lines: FakeElement[]; dot: FakeElement } } {
        const layer = new FakeElement('div');
        const parts = (tagName: string): FakeElement[] => layer.children[0]!.children.filter((child) => child.tagName === tagName);
        return { preview: new LinkPreview(layer as unknown as HTMLElement), shown: () => ({ lines: parts('path'), dot: parts('circle')[0]! }) };
    }

    it('渡された線を 1 本ずつ描き、終わりの点に丸を置く', () => {
        const { preview, shown } = previewIn();
        preview.show(draft(['M0,0L200,0', 'M0,50L200,50']));
        const { lines, dot } = shown();
        expect(lines.map((line) => line.getAttribute('d'))).toEqual(['M0,0L200,0', 'M0,50L200,50']);
        expect([dot.getAttribute('cx'), dot.getAttribute('cy')]).toEqual(['200', '50']);
    });

    it.each([
        { scale: 0.5, width: '1', radius: '1.5' },
        { scale: 1, width: '2', radius: '3' },
        { scale: 2, width: '4', radius: '6' },
    ])('図の倍率が $scale なら、線の太さは $width px', ({ scale, width, radius }) => {
        const { preview, shown } = previewIn();
        preview.show(draft(['M0,50L200,50'], scale));
        const { lines, dot } = shown();
        expect(lines[0]!.style.strokeWidth).toBe(width);
        expect(dot.getAttribute('r')).toBe(radius);
    });
});

// ---- 帯の絵 ----

const DOC = '# 新機能\n\n## 設計\n### 画面\n';
const FACTS = core.inspectNode(DOC, { id: 2, refText: '設計' });

// ボタンの絵の、+ の印が箱のどちら側にあるか (印を引き始める点と、箱の右と下の辺で見る)
function plusSide(button: FakeElement): '右' | '下' | '重なり' {
    const svg = button.children.find((child) => child.tagName === 'svg')!;
    const [box, plus] = ['rect', 'path'].map((tag) => svg.children.find((child) => child.tagName === tag)!) as [FakeElement, FakeElement];
    const number = (name: string): number => Number(box.getAttribute(name));
    const [x, y] = (plus.getAttribute('d')!.match(/[0-9.]+/g) ?? []).map(Number) as [number, number];
    if (x > number('x') + number('width')) return '右';
    return y > number('y') + number('height') ? '下' : '重なり';
}

function buttons(direction: Direction | undefined): { child: FakeElement; sibling: FakeElement } {
    const bar = new ContextBar(() => {});
    bar.show({ for: 'node', root: false, facts: FACTS, task: { name: 'add', enabled: true }, ...(direction ? { direction } : {}) });
    const find = (command: string): FakeElement => fake(bar.element).children.find((item) => item.dataset.command === command)!;
    return { child: find('child'), sibling: find('sibling') };
}

describe('帯の子の追加と兄弟追加の絵 (ContextBar): design.md 9 章のアイコンの項', () => {
    it.each([
        { name: '上から下の範囲: 子の + は箱の下、兄弟の + は箱の右', direction: 'TB', child: '下', sibling: '右' },
        { name: '左から右の範囲: 子の + は箱の右、兄弟の + は箱の下', direction: 'LR', child: '右', sibling: '下' },
        { name: '向きを渡さなければ左から右の絵', direction: undefined, child: '右', sibling: '下' },
    ] as const)('$name', ({ direction, child, sibling }) => {
        const shown = buttons(direction);
        expect({ child: plusSide(shown.child), sibling: plusSide(shown.sibling) }).toEqual({ child, sibling });
    });

    it('同じノードを選んだまま向きが変わると絵を替える', () => {
        const bar = new ContextBar(() => {});
        const content = { for: 'node', root: false, facts: FACTS, task: { name: 'add', enabled: true } } as const;
        const childSide = (): string => plusSide(fake(bar.element).children.find((item) => item.dataset.command === 'child')!);
        bar.show({ ...content, direction: 'LR' });
        expect(childSide()).toBe('右');
        bar.show({ ...content, direction: 'TB' });
        expect(childSide()).toBe('下');
    });
});
