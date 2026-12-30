// style から読み戻した値の書き方がブラウザで違っても、線の描き分けが同じになることを、描いた図を相手に確かめる。
// 線の太さは単位なしの数で書くが、Firefox は「3px」のように単位を付けて返す。太さを数として読めないと、重なった所を描く線を選べない。
// 頁は偽物で、同じ図を、書いたまま返す頁と、単位を付けて返す頁に描いて比べる
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MarkdagView } from '../src/view/view';
import { docOf, FakeElement, openFakeFrames, openFakePage } from './search-dom';

// 1 計画 ─ 2、3、4 (4 の子は 5、6)。2 と 3 は合流して 5 へ、2 → 4、2 → 6、3 → 6、6 → 2
const DOC = docOf(
    [
        { parent: null, name: '計画' },
        { parent: 1, name: '画面' },
        { parent: 1, name: '契約' },
        { parent: 1, name: '開発' },
        { parent: 4, name: '試験' },
        { parent: 4, name: '公開' },
    ],
    [],
);
const RELATIONS = [
    { source: 2, target: 5, kind: 'join' as const, origin: 'r1' },
    { source: 3, target: 5, kind: 'join' as const, origin: 'r1' },
    { source: 2, target: 4, kind: 'chain' as const, origin: 'r2' },
    { source: 2, target: 6, kind: 'depends' as const, origin: 'r3' },
    { source: 3, target: 6, kind: 'depends' as const, origin: 'r3' },
    { source: 6, target: 2, kind: 'depends' as const, origin: 'r4' },
    // ツリーの線と同じ所から出る矢印
    { source: 1, target: 6, kind: 'depends' as const, origin: 'r5' },
];
const LINES = ['tree:1>2', 'tree:1>3', 'tree:1>4', 'tree:4>5', 'tree:4>6', 'join:2>5', 'join:3>5', 'chain:2>4', 'depends:2>6', 'depends:3>6', 'depends:6>2', 'depends:1>6'];

let views: MarkdagView[];

// 単位なしの長さに px を付けて返す style
const withUnits = (style: FakeElement['style']): FakeElement['style'] =>
    new Proxy(style, { get: (own, name) => (name === 'strokeWidth' && /^[\d.]+$/.test(String(own[name])) ? `${String(own[name])}px` : own[name as string]) });

function draw(hasUnits: boolean): { view: MarkdagView; root: FakeElement } {
    const { document } = openFakePage(DOC.read);
    if (hasUnits) {
        const create = document.createElementNS.bind(document);
        document.createElementNS = (...names) => {
            const element = create(...names);
            Object.defineProperty(element, 'style', { value: withUnits(element.style) });
            return element;
        };
    }
    const frames = openFakeFrames();
    const root = new FakeElement('DIV', 'markdag');
    const view = new MarkdagView(root as unknown as HTMLElement, {});
    views.push(view);
    view.setDocument(DOC.parsed, { ...DOC.model, relations: RELATIONS }, false);
    frames.advance(50);
    return { view, root };
}

// 線、縁取り、幹、集約点の、描く所と見た目。太さは数にして比べ、図ごとに違う矢じりの番号は除く
const paintIn = (root: FakeElement): string[] =>
    ['.mdag-edge', '.mdag-edge-casing', '.mdag-edge-trunk', '.mdag-aggregate-point'].flatMap((name) =>
        root.querySelectorAll(name).map((element) => {
            const { stroke, opacity, strokeWidth, markerEnd, visibility } = element.style;
            const looks = [stroke, opacity, strokeWidth ? Number.parseFloat(String(strokeWidth)) : '', markerEnd, visibility].map((value) => String(value ?? ''));
            return [name, element.dataset.key ?? '', ...['d', 'stroke-dasharray', 'marker-end'].map((attribute) => element.getAttribute(attribute) ?? ''), ...looks].join('|').replaceAll(/mdag-\d+-/g, 'mdag-');
        }),
    );

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    views = [];
});
afterEach(() => {
    for (const view of views) view.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// 同じことをした 2 つの頁の、描き分け
function compare(act: (view: MarkdagView) => void): { plain: string[]; units: string[]; before: string[] } {
    const [plain, units] = [false, true].map((hasUnits) => {
        const { view, root } = draw(hasUnits);
        const before = paintIn(root);
        act(view);
        if (hasUnits) expect(root.querySelectorAll('.mdag-edge').some(({ style }) => String(style.strokeWidth).endsWith('px'))).toBe(true);
        return { before, after: paintIn(root) };
    }) as [Record<'before' | 'after', string[]>, Record<'before' | 'after', string[]>];
    return { plain: plain.after, units: units.after, before: plain.before };
}

test('何も選んでいない図', () => {
    const { plain, units } = compare(() => undefined);
    expect(plain.filter((line) => line.startsWith('.mdag-edge|')).length).toBeGreaterThan(LINES.length);
    expect(units).toEqual(plain);
});

test.each(LINES)('%s を選んだ図', (key) => {
    const { plain, units, before } = compare((view) => view.selectEdge(key));
    expect(plain).not.toEqual(before);
    expect(units).toEqual(plain);
});

// どの線も同じ濃さのまま描き分けるので、重なった所を描く線が太さで決まる
test.each(LINES.filter((key) => !key.startsWith('tree:') && !key.startsWith('aggregate:')))('%s だけ見た目を変えた図', (key) => {
    const { plain, units, before } = compare((view) => view.setRelationsLook([{ source: Number(key.replace(/^[a-z]+:/, '').split('>')[0]), target: Number(key.split('>')[1]) }]));
    expect(plain).not.toEqual(before);
    expect(units).toEqual(plain);
});
