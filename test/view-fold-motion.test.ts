// 枝の開け閉めの動きを、描いた図を相手に 1 コマずつ確かめる。
// 期待は要件から導く: 動きの間は、終わったあとの道筋を、動いているノードに合わせて伸び縮みさせて描く。線は横と縦だけで、
// 端はノードから離れず、集約点は集まる線の上にある。道筋は計算し直さない。止まったあとは、初めから描いた図と同じになる。
// 頁と時計は偽物で、文字の幅はない。見た目は、ブラウザで動かして見る
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Layout from '../src/layout/layout';
import { buildModel, parseDocument } from '../src/index';
import type { DrawnRoute } from '../src/view/edges/drawn';
import type * as Measured from '../src/view/measured';
import { MarkdagView } from '../src/view/view';
import { commandsIn, cornersIn, slantedIn } from './edge-parts-common';
import { FakeElement, fragment, openFakeFrames, openFakePage, text, type FakeFrames } from './search-dom';

const counted = vi.hoisted(() => ({ layouts: 0 }));
vi.mock('../src/layout/layout', async (original) => {
    const layout = await original<typeof Layout>();
    return {
        ...layout,
        layoutDocument: (...args: Parameters<typeof layout.layoutDocument>) => {
            counted.layouts += 1;
            return layout.layoutDocument(...args);
        },
    };
});

// 偽物の頁には字の矩形がないので、題の場所は手で決める
const given = vi.hoisted(() => ({ titles: new Map<number, { middle: number; right: number; open: boolean }>() }));
vi.mock('../src/view/measured', async (original) => ({ ...(await original<typeof Measured>()), measureTitles: () => new Map(given.titles) }));

// 1 番目の子に、孫が 5 つ。閉じると、ほかの子への線がまっすぐになったり曲がったりする
const TREE = ['# 計画', '## 一', ...[1, 2, 3, 4, 5].map((n) => `- 孫 ${n}`), '## 二', '## 三'].join('\n');
const joined = (direction: 'LR' | 'TB'): string =>
    [
        '---',
        'markdag:',
        `    direction: ${direction}`,
        '    relations:',
        '        chain:',
        '            - 要件 --> 実装',
        '        join:',
        '            - 実装/* --> 公開',
        '    groups:',
        '        build: { label: 開発, boundary: true, direction: LR }',
        '---',
        '# 流れ',
        '## 要件',
        '- 聞き取り',
        '- まとめ',
        '## 実装 %build',
        '- 画面',
        '- 保存',
        '    - 表',
        '- 通知',
        '## 公開',
    ].join('\n');
const DOCS = [
    { name: '子 3 つと孫 5 つ', source: TREE, folds: [2] },
    { name: '左から右の合流', source: joined('LR'), folds: [2, 5] },
    { name: '上から下の合流', source: joined('TB'), folds: [2, 5] },
];

const DURATION = 350;
const FRAME = 10;

let frames: FakeFrames;
let views: MarkdagView[];

function draw(source: string, animate: boolean): { view: MarkdagView; root: FakeElement } {
    const root = new FakeElement('DIV', 'markdag');
    const view = new MarkdagView(root as unknown as HTMLElement);
    views.push(view);
    view.setOptions({ animate });
    const parsed = parseDocument(source);
    view.setDocument(parsed, buildModel(parsed.nodes, parsed.frontmatter, source), false);
    frames.advance(50);
    return { view, root };
}

const linesOf = (root: FakeElement): Map<string, string> => new Map(root.querySelectorAll('.mdag-edge').map((path) => [path.dataset.key as string, path.getAttribute('d') ?? '']));

// 描いた線、縁取り、幹、集約点、下線、丸、枠の、要素の数と形。偽物の層では並びが定まらないので、並びは見ない
const SHAPES = ['.mdag-edge', '.mdag-edge-casing', '.mdag-edge-hit', '.mdag-edge-trunk', '.mdag-edge-badge', '.mdag-underline', '.mdag-frame', '.mdag-frame-label', 'circle'];
const PLACES = ['d', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'x', 'y', 'width', 'height'];
const pictureOf = (root: FakeElement): string[] =>
    SHAPES.flatMap((name) =>
        root
            .querySelectorAll(name)
            .map((element) => [name, element.dataset.key ?? element.dataset.id ?? '', ...PLACES.map((key) => element.getAttribute(key) ?? '')].join(' '))
            .sort(),
    );

// ノードごとの、このコマの左上
const placesOf = (root: FakeElement): Map<number, [number, number]> =>
    new Map(
        root.querySelectorAll('.mdag-node').flatMap((element) => {
            const [, x, y] = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(String(element.style.transform)) ?? [];
            return x === undefined || y === undefined ? [] : [[Number(element.dataset.id), [Number(x), Number(y)]] as const];
        }),
    );

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    openFakePage(() => fragment(text('名前')));
    vi.stubGlobal('getComputedStyle', () => ({ font: '' }));
    frames = openFakeFrames();
    views = [];
});

afterEach(() => {
    vi.restoreAllMocks();
    for (const view of views) view.destroy();
    given.titles.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe.each(DOCS)('枝の開け閉めの動き: $name', ({ source, folds }) => {
    // 動きの間の全部のコマで、線の形と、端がノードと一緒に動いていることを見る
    function watch(root: FakeElement): void {
        const from = counted.layouts;
        const seen: Array<{ lines: Map<string, string>; places: Map<number, [number, number]> }> = [];
        const look = (): void => void seen.push({ lines: linesOf(root), places: placesOf(root) });
        look();
        for (let time = 0; time < DURATION; time += FRAME) {
            frames.advance(FRAME);
            look();
        }
        expect(counted.layouts - from).toBe(0);
        const settled = seen.at(-1) as (typeof seen)[number];
        expect(settled.lines.size).toBeGreaterThan(2);
        for (const { lines, places } of seen) {
            expect([...lines.keys()]).toEqual([...settled.lines.keys()]);
            const hubs: Array<readonly number[]> = [];
            for (const [key, d] of lines) {
                expect(commandsIn(d).flatMap(({ numbers }) => numbers).every(Number.isFinite)).toBe(true);
                const [now, goal] = [cornersIn(d), cornersIn(settled.lines.get(key) as string)];
                expect([key, slantedIn(now)]).toEqual([key, 0]);
                const [, kind, source, target] = /^(\w+):(\d+)>(\d+)$/.exec(key) ?? [];
                const moved = (id: number): [number, number] => {
                    const [a, b] = [places.get(id), settled.places.get(id)];
                    return a && b ? [a[0] - b[0], a[1] - b[1]] : [0, 0];
                };
                const near = (point: readonly number[] | undefined, wanted: readonly number[] | undefined, id: number): void => {
                    // 両端が同じ点のコマは、線を描かない
                    if (!point || !wanted) return;
                    const [dx, dy] = moved(id);
                    expect(Math.hypot((point[0] as number) - (wanted[0] as number) - dx, (point[1] as number) - (wanted[1] as number) - dy), `${key} と ${id}`).toBeLessThan(0.02);
                };
                if (kind !== 'aggregate') near(now[0], goal[0], Number(source));
                // 合流の線は、最後の点が集約点
                const hub = kind === 'join' ? now.at(-1) : kind === 'aggregate' ? now[0] : undefined;
                if (hub) hubs.push(hub);
                if (kind !== 'join') near(now.at(-1), goal.at(-1), Number(target));
            }
            // 合流は 1 つだけなので、集まる線の終わりと、出る線の始まりは同じ点
            for (const [x, y] of hubs) expect(Math.hypot((x as number) - (hubs[0]?.[0] as number), (y as number) - (hubs[0]?.[1] as number))).toBeLessThan(0.02);
        }
    }

    // 初めから、その開閉で描いた図
    function matchesFresh(view: MarkdagView, root: FakeElement): void {
        const fresh = draw(source, false);
        fresh.view.setFolded(view.getFolded());
        expect(pictureOf(root)).toEqual(pictureOf(fresh.root));
    }

    it.each(folds)('%s を閉じる、開ける', (id) => {
        const { view, root } = draw(source, true);
        const before = linesOf(root);
        view.setFolded([id]);
        watch(root);
        matchesFresh(view, root);
        view.setFolded([]);
        watch(root);
        expect(linesOf(root)).toEqual(before);
        matchesFresh(view, root);
    });

    it.each(folds)('%s を閉じる途中で開け、開ける途中で閉じる', (id) => {
        const { view, root } = draw(source, true);
        const layouts = counted.layouts;
        view.setFolded([id]);
        frames.advance(140);
        view.setFolded([]);
        // 押すたびに 1 回だけ計算する
        expect(counted.layouts - layouts).toBe(2);
        watch(root);
        matchesFresh(view, root);
        view.setFolded([id]);
        watch(root);
        view.setFolded([]);
        frames.advance(140);
        view.setFolded([id]);
        watch(root);
        matchesFresh(view, root);
    });
});

// 線の重なりの描き分けと、幹、縁取り、集約点の、このコマの属性
const paintOf = (root: FakeElement): string[] =>
    ['.mdag-edge', '.mdag-edge-casing', '.mdag-edge-trunk', '.mdag-aggregate-point'].flatMap((name) =>
        root.querySelectorAll(name).map((element) => [name, element.dataset.key ?? '', element.getAttribute('d'), element.getAttribute('stroke-dasharray'), element.style.opacity, element.style.strokeWidth, element.style.markerEnd, element.style.display].join(' ')),
    );

// 中の並びが変わると、枠の辺をよける線の場所も変わる
const FRAMED = ['---', 'markdag:', '    direction: LR', '    groups:', '        build: { label: 開発, boundary: true, direction: TB }', '---', '# 流れ', '## 実装', '- 準備', '    - 甲', '    - 乙', '- 画面 %build', '    - 丙', '- 保存 %build', '    - 丁', '    - 戊', '## 公開'].join('\n');

it.each([3, 4, 7, 9])('同じ枝 (%s) の 2 回目の開け閉めは、どのコマも 1 回目と同じ', (id) => {
    const { view, root } = draw(FRAMED, true);
    const play = (folded: number[]): string[][] => {
        view.setFolded(folded);
        return Array.from({ length: DURATION / FRAME + 1 }, () => {
            frames.advance(FRAME);
            return pictureOf(root);
        });
    };
    const first = [play([id]), play([])];
    expect([play([id]), play([])]).toEqual(first);
});

describe('動きの間に作り直さないもの', () => {
    it.each(DOCS)('描き分けを初めから計算し直しても、描いてあるものと同じ: $name', ({ source, folds }) => {
        const { view, root } = draw(source, true);
        for (const id of folds) for (const folded of [[id], []]) {
            view.setFolded(folded);
            for (let time = 0; time < DURATION; time += FRAME) {
                frames.advance(FRAME);
                const drawn = paintOf(root);
                (view as unknown as { refreshShares(): void }).refreshShares();
                expect(paintOf(root)).toEqual(drawn);
            }
        }
    });

    it('下線の要素は、着くまで同じもの', () => {
        const { view, root } = draw(joined('LR'), true);
        view.setFolded([5]);
        const first = root.querySelectorAll('.mdag-underline');
        const endsOf = (lines: readonly FakeElement[]): string[] => lines.map((line) => ['x1', 'x2', 'y1', 'y2'].map((name) => line.getAttribute(name)).join(' '));
        const ends = endsOf(first);
        frames.advance(100);
        const later = root.querySelectorAll('.mdag-underline');
        expect(later.length).toBeGreaterThan(2);
        expect(later.every((line) => first.includes(line))).toBe(true);
        expect(endsOf(later)).not.toEqual(ends);
        // どの下線も、このコマの自分のノードの左の端から始まる (文字の左の余白のぶんの差は、どれも同じ)
        const places = placesOf(root);
        expect(new Set(later.map((line) => (Number(line.getAttribute('x1')) - (places.get(Number(line.dataset.id))?.[0] as number)).toFixed(2))).size).toBe(1);
    });

    it('形の変わらない線の d は書き直さない', () => {
        const { view, root } = draw(TREE, true);
        view.setFolded([2]);
        frames.advance(DURATION);
        view.setFolded([]);
        frames.advance(DURATION + FRAME);
        const writes = root.querySelectorAll('.mdag-edge').map((path) => vi.spyOn(path, 'setAttribute'));
        expect(writes.length).toBeGreaterThan(2);
        (view as unknown as { draw(rects: unknown, settled: boolean): void; targets: unknown }).draw((view as unknown as { targets: unknown }).targets, false);
        expect(writes.flatMap(({ mock }) => mock.calls.filter(([name]) => name === 'd'))).toEqual([]);
    });
});

describe('新しいノードが出てくる所', () => {
    const DETAILED = ['# 計画', '## 一', '- 親', '    > 詳細', '    - 子 1', '    - 子 2', '## 二'].join('\n');
    const boxOf = (root: FakeElement, id: number): FakeElement => {
        const box = root.querySelectorAll('.mdag-node').find(({ dataset }) => dataset.id === String(id))?.querySelector('.mdag-box');
        if (!box) throw new Error(`${id} の箱がない`);
        return box;
    };

    // open は、詳細をノードの中に開いているノード (題の高さで線をつなぐ)
    it.each([
        ['どれも閉じている', []],
        ['親だけ開いている', [3]],
        ['子の 1 つだけ開いている', [4]],
        ['親と子が開いている', [3, 4]],
    ])('線をつなぐ高さが、親と同じになる所から出てくる: 詳細が%s', (_, open) => {
        for (const id of open) given.titles.set(id, { middle: 10, right: 40, open: true });
        const { view, root } = draw(DETAILED, true);
        for (const id of open) boxOf(root, id).scrollHeight = 90;
        view.setFolded([3]);
        frames.advance(DURATION + FRAME);
        view.setFolded([]);
        const settled = linesOf(root);
        const parent = placesOf(root).get(3)?.[1] as number;
        const joinAt = parent + (open.includes(3) ? 10 : 20);
        for (const id of [4, 5]) {
            const place = placesOf(root).get(id)?.[1] as number;
            expect(place + (open.includes(id) ? 10 : 20), `子 ${id}`).toBeCloseTo(joinAt, 6);
            expect(settled.has(`tree:3>${id}`)).toBe(true);
        }
        frames.advance(DURATION + FRAME);
        expect(placesOf(root).get(4)?.[1]).not.toBeCloseTo(placesOf(root).get(5)?.[1] as number, 0);
    });
});

describe('閉じた元の項目が並ぶ合流の ×N', () => {
    // 枠の右の辺を越えてから曲がるので、丸の右は、線の上も下も空いている
    const SOURCE = ['---', 'markdag:', '    relations:', '        join:', '            - 実装/* --> 公開', '    groups:', '        build: { label: 開発, boundary: true }', '---', '# 流れ', '## 実装 %build', '- フロント', '    - 画面', '    - 部品', '- バック', '    - 保存', '    - 表', '## 公開'].join('\n');
    const [UPPER, BETWEEN] = [-3.1875, 29];
    // 閉じた項目ごとに、×N の真ん中が丸より上なら -1、下なら 1。hub は集約点の高さ (行き先の題をそこに置く)
    function sidesFor(folded: number[], hub = BETWEEN): number[] {
        // ブラウザの ×N と同じ高さ。偽物の頁の 12 では、枠の中に収まらない
        vi.spyOn(FakeElement.prototype, 'getBBox').mockImplementation(function (this: FakeElement) {
            return { x: 0, y: 0, width: this.getComputedTextLength(), height: 11 };
        });
        const { view, root } = draw(SOURCE, false);
        // 箱の高さは、×N が線のどちら側にも入る大きさ
        given.titles.set(9, { middle: 100 + hub, right: 100, open: false });
        const ids = root.querySelectorAll('.mdag-node').map(({ dataset }) => dataset.id);
        root.querySelectorAll('.mdag-box').forEach((box, index) => (box.scrollHeight = ids[index] === '9' ? 130 : 60));
        view.setFolded(folded);
        expect(Number(root.querySelector('.mdag-aggregate-point')?.getAttribute('cy') ?? hub)).toBeCloseTo(hub, 1);
        const circles = new Map(root.querySelectorAll('circle').map((circle) => [circle.dataset.id, Number(circle.getAttribute('cy'))]));
        const badges = [...(view as unknown as { edgeElements: Map<string, { badge: FakeElement | null }> }).edgeElements].flatMap(([key, { badge }]) => (badge ? [[/^join:(\d+)>/.exec(key)?.[1], badge] as const] : []));
        return badges.map(([source, badge]) => Math.sign(Number(badge.getAttribute('y')) + 12 / 2 - (circles.get(source) as number)));
    }

    it('左から右の図では、線が下へ曲がって集約点へ行く項目は線の上、上へ曲がって行く項目は線の下', () => {
        expect(sidesFor([3, 6])).toEqual([-1, 1]);
    });

    it('まっすぐ集約点へ行く項目は、ほかの元の項目と反対の側', () => {
        expect(sidesFor([3, 6], UPPER)).toEqual([-1, 1]);
        // 全体が上から下の図では、下の項目の線がまっすぐ集約点に届く。すぐ下を行き先への線が通ってふさがることがあるので、先に試す側を見る
        const { view } = draw(SOURCE.replace('markdag:', 'markdag:\n    direction: TB').replace('boundary: true', 'boundary: true, direction: LR'), false);
        view.setFolded([3, 6]);
        const inner = view as unknown as { edges: object[]; edgeKey(placed: object): string; drawnRoutes: { lines: Map<string, DrawnRoute> }; badgeFoldOf(placed: object, line: DrawnRoute | undefined, mates: object[]): { side: number } | undefined };
        const lineOf = (placed: object): DrawnRoute | undefined => inner.drawnRoutes.lines.get(inner.edgeKey(placed));
        const joins = inner.edges.filter((placed) => inner.edgeKey(placed).startsWith('join:'));
        expect(cornersIn(lineOf(joins[1] as object)?.drawn.d ?? '')).toHaveLength(2);
        expect(joins.map((placed) => inner.badgeFoldOf(placed, lineOf(placed), joins)?.side)).toEqual([-1, 1]);
    });

    it('閉じた元の項目が 1 つだけなら、どちらでも線の上', () => {
        // 行き先の題が、開いている項目の高さに近いと、合流はその項目からまっすぐ進む。そうならない高さに置く
        expect([sidesFor([3], 20), sidesFor([6], 20)]).toEqual([[-1], [-1]]);
    });
});

describe('動かさない設定', () => {
    it('animate が false なら、途中のコマを描かずに、着いた形になる', () => {
        const { view, root } = draw(TREE, false);
        view.setFolded([2]);
        const now = pictureOf(root);
        expect(frames.pending).toBe(0);
        frames.advance(500);
        expect(pictureOf(root)).toEqual(now);
    });
});
