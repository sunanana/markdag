// GUI 編集の部品を、選んだノードのいる範囲の向き (左から右 LR / 上から下 TB) に合わせることの単体テスト (縦積みと枠ごとの向きの計画)。
// 期待は design.md 9 章 (つまみ、線を引くドラッグの予告線、アイコン) と、scope.md の「範囲の確認 3/8」の a (GUI 編集を TB の範囲に合わせる)、
// 「GUI 編集を触る 3/13」から書く。
// - つまみ (Handles): TB は子の + が下、兄弟の + が右。LR と向きを渡さないときは子の + が右、兄弟の + が下。線を引く点はどちらもノードの右下の角
// - 予告線 (LinkPreview): TB の始点からは下へ出て上から入る曲線、LR の始点からは右へ出て左から入る曲線
// - 帯の絵 (ContextBar): TB では子の追加の + が箱の下、兄弟追加の + が箱の右。名前と説明の文は向きで変えない
// 描いた図の上での置き場 (px、開閉の丸との間) は e2e と受け入れの例が見る。ここでは部品が図の側へ頼む置き場と、部品が作る絵だけを見る。
// DOM の層は、部品が作る要素のための小さな作り物 (この中の FakeElement) を document に差し込んで動かす
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '../src/core';
import type { Direction, OverlayAnchor } from '../src/core';
import { ContextBar } from '../src/editor/ui/context-bar';
import { Handles, type PlusHandleKind } from '../src/editor/ui/handles';
import { LinkPreview, type PreviewPoint, type PreviewStart } from '../src/editor/ui/link-preview';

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
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const fake = (element: unknown): FakeElement => element as FakeElement;

// ---- つまみ ----

const NODE = 3;
const PLUSES: readonly PlusHandleKind[] = ['child', 'sibling'];

// 図に重ねる口の作り物。今重ねているつまみと、その相手と置き場を持つ (箱の大きさは「見えていない」と答え、当たり判定は作らせない)
function handlesOnDiagram(): { handles: Handles; placed: () => Record<string, OverlayAnchor> } {
    const attached = new Map<FakeElement, OverlayAnchor>();
    const attach = (element: HTMLElement, anchor: OverlayAnchor): (() => void) => {
        attached.set(fake(element), anchor);
        return () => attached.delete(fake(element));
    };
    const handles = new Handles(attach, () => null, { onDragStart: () => {}, onPlus: () => {} }, new AbortController().signal);
    // 線を引く点は入れ物ごと重ねるので、中のつまみの名前で呼ぶ
    const nameOf = (element: FakeElement): string => element.dataset.handle ?? element.children.map((child) => child.dataset.handle).join();
    return { handles, placed: () => Object.fromEntries([...attached].map(([element, anchor]) => [nameOf(element), anchor])) };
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

// ---- 線を引くドラッグの予告線 ----

// 曲線 1 本の始点、制御点 2 つ、終点
function previewCurves(starts: readonly PreviewStart[], end: PreviewPoint): PreviewPoint[][] {
    const layer = new FakeElement('div');
    new LinkPreview(layer as unknown as HTMLElement).show(starts, end);
    const paths = layer.children[0]!.children.filter((child) => child.tagName === 'path');
    return paths.map((path) => {
        const d = path.getAttribute('d') ?? '';
        expect(d.replace(/[^A-Za-z]/g, ''), '曲線 1 本').toBe('MC');
        const numbers = (d.match(/-?[0-9.]+/g) ?? []).map(Number);
        expect(numbers, d).toHaveLength(8);
        return [0, 2, 4, 6].map((at) => ({ x: numbers[at]!, y: numbers[at + 1]! }));
    });
}

const START = { x: 200, y: 100 };

describe('線を引くドラッグの予告線 (LinkPreview): design.md 9 章の予告線の項', () => {
    it.each([
        { name: '右下', end: { x: 320, y: 400 } },
        { name: '左下', end: { x: 40, y: 400 } },
        { name: 'すぐ下', end: { x: 200, y: 110 } },
        { name: '同じ高さの右', end: { x: 500, y: 100 } },
        { name: '上', end: { x: 260, y: 20 } },
    ])('上から下の範囲の始点: ポインタが $name でも、始点から真下へ出て、ポインタへ真上から入る', ({ end }) => {
        const [[from, first, second, to]] = previewCurves([{ ...START, direction: 'TB' }], end) as [[PreviewPoint, PreviewPoint, PreviewPoint, PreviewPoint]];
        expect(from).toEqual(START);
        expect(to).toEqual(end);
        expect(first.x, '出る所は縦').toBe(START.x);
        expect(first.y, '下へ出る').toBeGreaterThan(START.y);
        expect(second.x, '入る所は縦').toBe(end.x);
        expect(second.y, '上から入る').toBeLessThan(end.y);
    });

    it.each([{ direction: 'LR' }, { direction: undefined }] as Array<{ direction: Direction | undefined }>)('左から右の範囲の始点 (direction: $direction): 真右へ出て、ポインタへ真左から入る', ({ direction }) => {
        const end = { x: 60, y: 400 };
        const [[from, first, second, to]] = previewCurves([{ ...START, ...(direction ? { direction } : {}) }], end) as [[PreviewPoint, PreviewPoint, PreviewPoint, PreviewPoint]];
        expect(from).toEqual(START);
        expect(to).toEqual(end);
        expect(first.y, '出る所は横').toBe(START.y);
        expect(first.x, '右へ出る').toBeGreaterThan(START.x);
        expect(second.y, '入る所は横').toBe(end.y);
        expect(second.x, '左から入る').toBeLessThan(end.x);
    });

    it('向きの違う範囲のノードから合流させるとき、曲線は始点ごとの向きで出る', () => {
        const end = { x: 500, y: 400 };
        const curves = previewCurves([{ ...START, direction: 'TB' }, { x: 100, y: 300, direction: 'LR' }], end);
        expect(curves).toHaveLength(2);
        expect(curves[0]![1]!.x, '1 本目は真下へ').toBe(START.x);
        expect(curves[1]![1]!.y, '2 本目は真右へ').toBe(300);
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
