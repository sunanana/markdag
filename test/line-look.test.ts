// 線 1 本だけの見た目を変える入口と、外へ知らせる線の点の列を、描いた図を相手に確かめる。頁は偽物で、箱はどれも同じ大きさ
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PlacedEdge } from '../src/layout/layout';
import { MarkdagView } from '../src/view/view';
import { docOf, FakeElement, openFakeFrames, openFakePage } from './search-dom';

// 1 計画 ─ 2、3、4 (4 の子は 5)。2 と 3 は合流して 5 へ、2 → 4
const DOC = docOf(
    [
        { parent: null, name: '計画' },
        { parent: 1, name: '画面' },
        { parent: 1, name: '契約' },
        { parent: 1, name: '開発' },
        { parent: 4, name: '試験' },
    ],
    [],
);
const RELATIONS = [
    { source: 2, target: 5, kind: 'join' as const, origin: 'r1' },
    { source: 3, target: 5, kind: 'join' as const, origin: 'r1' },
    { source: 2, target: 4, kind: 'chain' as const, origin: 'r2' },
];
const RED = 'var(--markdag-diff-removed)';
const endsOf = (key: string) => { const [source, target] = key.replace(/^[a-z]+:/, '').split('>').map(Number); return [{ source: source ?? 0, target: target ?? 0 }]; };

let root: FakeElement;
let view: MarkdagView;
let edges: PlacedEdge[];

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    openFakePage(DOC.read);
    const frames = openFakeFrames();
    root = new FakeElement('DIV', 'markdag');
    view = new MarkdagView(root as unknown as HTMLElement, { onLayout: (snapshot) => void (edges = snapshot.edges) });
    view.setDocument(DOC.parsed, { ...DOC.model, relations: RELATIONS }, false);
    frames.advance(50);
});

afterEach(() => {
    view.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const lineOf = (key: string): FakeElement => {
    const [line] = root.querySelectorAll(`path.mdag-edge[data-key="${key}"]`);
    if (!line) throw new Error(`線がない: ${key}`);
    return line;
};
const lookOf = (key: string) => {
    const { style } = lineOf(key);
    return [style.stroke, style.strokeDasharray || '', style.strokeLinecap || '', lineOf(key).getAttribute('d')];
};

test.each(['chain:2>4', 'join:2>5'])('%s だけを赤い点線にすると、始点から行き先までの全部が替わり、null で元に戻る', (key) => {
    const others = ['chain:2>4', 'tree:1>3', 'join:2>5', 'tree:4>5'].filter((each) => each !== key);
    const [before, around] = [lookOf(key), others.map((each) => lookOf(each)[0])];
    view.setRelationsLook(endsOf(key));
    expect(lookOf(key)).toEqual([RED, '0.1 5', 'round', before[3]]);
    expect(others.map((each) => lookOf(each)[0])).toEqual(around);
    view.setRelationsLook([]);
    expect(lookOf(key)).toEqual(before);
});

test('枝を開け閉めして描き直しても、替えた見た目が残る', () => {
    view.setRelationsLook(endsOf('chain:2>4'));
    view.setFolded([4]);
    view.setFolded([]);
    expect(lookOf('chain:2>4').slice(0, 3)).toEqual([RED, '0.1 5', 'round']);
});

test('ドキュメントを差し替えると、替えた見た目は消える。キーはノードの番号なので、新しいドキュメントでは別の線を指す', () => {
    const before = lookOf('chain:2>4');
    view.setRelationsLook(endsOf('chain:2>4'));
    view.setDocument(DOC.parsed, { ...DOC.model, relations: RELATIONS }, false);
    expect(lookOf('chain:2>4')).toEqual(before);
});

test('ほかの線を選んでいる間は、選んだ線のほうが、重なる所を描く', () => {
    const shown = (key: string): string => [lineOf(key).getAttribute('stroke-dasharray') ?? '全部', lineOf(key).style.opacity].join('、');
    view.selectEdge('chain:2>4');
    const chosen = shown('chain:2>4');
    view.setRelationsLook(endsOf('join:2>5'));
    expect(chosen).toBe('全部、1');
    expect(shown('chain:2>4')).toBe(chosen);
});

test('線のないキーを指しても、何も起きない', () => {
    const before = lookOf('chain:2>4');
    view.setRelationsLook(endsOf('chain:4>2'));
    expect(lookOf('chain:2>4')).toEqual(before);
});

test('知らせる線は、どれも、横と縦だけの点の列を持ち、両端が source と target。合流に入る線は、集約点を通って行き先まで', () => {
    expect(edges.map(({ edge }) => `${edge.kind}:${edge.source}>${edge.target}`).sort()).toEqual(['chain:2>4', 'join:2>5', 'join:3>5', 'tree:1>2', 'tree:1>3', 'tree:1>4', 'tree:4>5']);
    for (const { source, target, points = [] } of edges) {
        expect(points.length).toBeGreaterThan(1);
        expect([points[0], points.at(-1)]).toEqual([source, target]);
        points.slice(1).forEach(([x, y], index) => expect(x === points[index]?.[0] || y === points[index]?.[1]).toBe(true));
    }
    const joined = edges.filter(({ edge }) => edge.kind === 'join');
    expect(joined[0]?.target).toEqual(joined[1]?.target);
    expect(joined[0]?.source).not.toEqual(joined[1]?.source);
});
