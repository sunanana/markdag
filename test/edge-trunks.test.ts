// ツリーの線の幹 (同じ親から出る線の、親の色で描く側) の要素と、線を選んだときの描き分けを確かめる。
// 頁は偽物で、画素は持たない。重なりが濃く見えないことは、ブラウザで動かして見る
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rounded, type Point } from '../src/view/edges/polyline';
import { Trunks, type TrunkLook, type TrunkOwner } from '../src/view/edges/trunks';
import type { TrunkLine } from '../src/view/edges/trunk-path';
import { MarkdagView } from '../src/view/view';
import { docOf, FakeElement, openFakeFrames, openFakePage } from './search-dom';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('幹の要素', () => {
    let layer: FakeElement;
    let next: FakeElement;
    let trunks: Trunks;

    beforeEach(() => {
        openFakePage(docOf([{ parent: null, name: '計画' }]).read);
        layer = new FakeElement('g');
        next = new FakeElement('path', 'next');
        layer.append(next);
        trunks = new Trunks();
    });

    // 高さ y の子へ入る線。親の色で描くのは、折れるところ (x = 40) まで
    const lineTo = (y: number): TrunkLine => {
        const points: Point[] = y === 0 ? [[0, 0], [80, 0]] : [[0, 0], [40, 0], [40, y], [80, y]];
        return { drawn: rounded(points), until: 30 };
    };
    // 1 から順のまとまりの持ち主。親の番号は、まとまりの番号の 10 倍
    const owned = (...colors: string[]): Map<number, TrunkOwner> => new Map(colors.map((color, index) => [index + 1, { parent: (index + 1) * 10, color }]));
    const look = (change: Partial<TrunkLook> = {}): TrunkLook => ({ opacity: '', width: '1.75', mark: undefined, ...change });
    const paint = (...looks: TrunkLook[]): void => trunks.paint(1, looks.map((one, index) => ({ ...one, line: lineTo(index * 20) })));
    const elements = (bundle = 1): FakeElement[] => trunks.elementsOf(bundle) as unknown as FakeElement[];
    const place = (): void => elements().forEach((element) => layer.insertBefore(element, next));
    const startsOf = (element: FakeElement | undefined): number => (element?.getAttribute('d') ?? '').split('M').length - 1;

    it('まとまりごとに 1 つ作り、親の色を付ける。色が変わっても同じ要素のまま塗り替える', () => {
        trunks.sync(owned('red', 'blue'));
        const [first] = elements();
        expect([first?.className, first?.style.stroke, elements(2)[0]?.style.stroke]).toEqual(['mdag-edge-trunk', 'red', 'blue']);
        trunks.sync(owned('green', 'blue'));
        expect(elements()).toEqual([first]);
        expect(first?.style.stroke).toBe('green');
    });

    it('まとまりの番号が振り直されても、同じ親の要素を使い続ける', () => {
        trunks.sync(owned('red', 'blue'));
        const [gone, kept] = [elements(1)[0], elements(2)[0]];
        layer.append(gone!);
        trunks.sync(new Map([[1, { parent: 20, color: 'blue' }], [2, { parent: 30, color: 'green' }]]));
        expect(elements(1)).toEqual([kept]);
        expect(elements(2)[0]).not.toBe(gone);
        expect(layer.children).toEqual([next]);
    });

    it('見た目が同じ線は、何本あっても 1 つの path に並べる', () => {
        trunks.sync(owned('red'));
        place();
        paint(look(), look(), look());
        expect(elements()).toHaveLength(1);
        expect(startsOf(elements()[0])).toBe(3);
        expect([elements()[0]?.style.strokeWidth, elements()[0]?.style.opacity, elements()[0]?.hasAttribute('data-diff')]).toEqual(['1.75', '', false]);
    });

    it('濃さの違う線があれば組ごとに分け、濃いものほど上に置く。層の中では続けて並ぶ', () => {
        trunks.sync(owned('red'));
        place();
        paint(look({ width: '3' }), look({ opacity: '0.3' }), look({ opacity: '0.3' }), look({ opacity: '0' }));
        expect(elements().map(({ style }) => style.opacity)).toEqual(['0', '0.3', '']);
        expect(elements().map(startsOf)).toEqual([1, 2, 1]);
        expect(elements().every(({ style }) => style.stroke === 'red')).toBe(true);
        expect(layer.children).toEqual([...elements(), next]);
    });

    it('描く線がなくなったまとまりの要素に、前の太さと濃さと印が残らない', () => {
        trunks.sync(owned('red'));
        place();
        paint(look({ width: '3', opacity: '0.3', mark: 'added' }));
        paint();
        const [left] = elements();
        expect(elements()).toHaveLength(1);
        expect([left?.style.strokeWidth, left?.style.opacity, left?.getAttribute('d'), left?.getAttribute('data-diff')]).toEqual(['', '', '', null]);
    });

    it('太さと差分の印の違いでも分ける。印は要素の属性に書く', () => {
        trunks.sync(owned('red'));
        place();
        paint(look(), look({ width: '3' }), look({ mark: 'added' }));
        expect(elements().map((element) => [element.style.strokeWidth, element.getAttribute('data-diff')])).toEqual([['1.75', null], ['3', null], ['1.75', 'added']]);
        paint(look(), look(), look());
        expect(elements().map((element) => element.getAttribute('data-diff'))).toEqual([null]);
    });

    it('見た目がそろったら、初めの要素に戻し、分けた要素を層から外す', () => {
        trunks.sync(owned('red'));
        place();
        const [first] = elements();
        paint(look(), look());
        const before = first?.getAttribute('d');
        paint(look({ opacity: '0.3' }), look());
        paint(look(), look());
        expect(elements()).toEqual([first]);
        expect([first?.getAttribute('d'), first?.style.opacity]).toEqual([before, '']);
        expect(layer.children).toEqual([first, next]);
    });

    it('描く所を絞った線は、その所だけを描く。描く線がなくなっても、並べる場所の要素は 1 つ残る', () => {
        trunks.sync(owned('red'));
        place();
        trunks.paint(1, [{ ...look(), line: { ...lineTo(0), ranges: [[10, 20]] } }]);
        expect(elements()[0]?.getAttribute('d')).toBe('M10,0L20,0');
        paint();
        expect(elements().map((element) => element.getAttribute('d'))).toEqual(['']);
        expect(layer.children).toEqual([...elements(), next]);
    });

    it('なくなったまとまりと、片付けたときの要素は、分けたものも全部外れる', () => {
        trunks.sync(owned('red'));
        place();
        paint(look(), look({ opacity: '0.3' }));
        trunks.sync(new Map());
        expect([elements(), layer.children]).toEqual([[], [next]]);
        trunks.sync(owned('red'));
        place();
        trunks.clear();
        expect([elements(), layer.children]).toEqual([[], [next]]);
    });

    it('知らないまとまりを描こうとしても、何も作らない', () => {
        trunks.paint(7, [{ ...look(), line: lineTo(0) }]);
        expect(elements(7)).toEqual([]);
    });
});

describe('線を選んだときの幹', () => {
    // 1 計画 ┬ 2 設計
    //        ├ 3 実装 ─ 5 画面
    //        └ 4 公開
    const DOC = docOf([
        { parent: null, name: '計画' },
        { parent: 1, name: '設計' },
        { parent: 1, name: '実装' },
        { parent: 1, name: '公開' },
        { parent: 3, name: '画面' },
    ]);
    let root: FakeElement;
    let view: MarkdagView;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        openFakePage(DOC.read);
        const frames = openFakeFrames();
        root = new FakeElement('DIV', 'markdag');
        view = new MarkdagView(root as unknown as HTMLElement, {});
        view.setDocument(DOC.parsed, DOC.model, false);
        frames.advance(50);
    });
    afterEach(() => view.destroy());

    const trunksIn = (): FakeElement[] => root.querySelectorAll('path.mdag-edge-trunk');
    const lineOf = (key: string): FakeElement | undefined => root.querySelectorAll('path.mdag-edge').find((path) => path.dataset.key === key);
    const lookOfAll = (): unknown[] =>
        root.querySelectorAll('path').map((path) => [path.className, path.dataset.key, path.getAttribute('d'), path.getAttribute('stroke-dasharray'), path.style.opacity ?? '', path.style.strokeWidth ?? '', path.style.markerEnd ?? '']);

    // path の中の、描き始めの点
    const startsIn = (path: FakeElement | undefined): string[] => [...(path?.getAttribute('d') ?? '').matchAll(/M([^A-Z]+)/g)].map(([, point = '']) => point);

    it('ふだんは、親ごとに 1 つ。兄弟の線は、親の色の側を隠す', () => {
        expect(trunksIn()).toHaveLength(2);
        const starts = trunksIn().map(startsIn).find(({ length }) => length > 1);
        expect([starts?.length, new Set(starts).size]).toEqual([3, 1]);
        for (const key of ['tree:1>2', 'tree:1>3', 'tree:1>4']) expect(lineOf(key)?.getAttribute('stroke-dasharray')).toMatch(/^0 [\d.]+ [\d.]+$/);
    });

    it('兄弟の線を 1 本選ぶと、選んだ線の幹だけが濃く太く上に来て、残りの幹は薄いまま下に残る', () => {
        view.selectEdge('tree:1>2');
        const [below, above] = trunksIn().filter((path) => path.style.stroke === trunksIn()[0]?.style.stroke);
        expect(Number(below?.style.opacity)).toBeLessThan(1);
        expect(['', '1']).toContain(above?.style.opacity);
        expect(Number(above?.style.strokeWidth)).toBeGreaterThan(Number(below?.style.strokeWidth));
        // 親から出る所は選んだ線だけが描き、薄い幹は分かれたあとから始まる
        const [start] = startsIn(above);
        expect(startsIn(below).length).toBeGreaterThan(0);
        expect(startsIn(below)).not.toContain(start);
    });

    it('選ぶのをやめると、どの線の形も、濃さも、太さも、描く所も元に戻る', () => {
        const before = lookOfAll();
        for (const key of ['tree:1>2', 'tree:1>3', 'tree:3>5', 'tree:1>4']) {
            view.selectEdge(key);
            expect(lookOfAll()).not.toEqual(before);
        }
        view.selectEdge(null);
        expect(lookOfAll()).toEqual(before);
    });
});
