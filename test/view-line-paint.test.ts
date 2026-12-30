// 図を描いて、線の要素から画面に見えている所を読み、色と、選んだときと、押したときの線を確かめる。
// 期待は要件から導く: ツリーの線は枝分かれするまでが親の色で、その先が子の色。線を選ぶと、ほかの線と共有している所も含めて
// 始点から行き先までが濃く、薄い線が何本重なっても 1 本分の濃さ。重なった所では、いちばん上に描いた 1 本が選ばれる。
// 頁は偽物で、箱はどれも同じ大きさ
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildModel, parseDocument } from '../src/index';
import { boundsOf, type PlacedEdge, type Rect } from '../src/layout/layout';
import type { Point } from '../src/view/edges/polyline';
import { MarkdagView } from '../src/view/view';
import { cornersIn } from './edge-parts-common';
import { passesOf, piecesIn, placesOn, pointOn, shownRanges, within, type StrokePiece, type StrokePlace } from './edge-paint';
import { FakeElement, fire, fragment, openFakeFrames, openFakePage, text, type FakeFrames } from './search-dom';

const plan = (direction: 'LR' | 'TB'): string =>
    [
        '---',
        'markdag:',
        `    direction: ${direction}`,
        '    relations:',
        '        chain:',
        '            - 要件 --> 実装',
        '            - 要件 --> 公開',
        '        depends:',
        '            - 要件 --> 案内',
        '            - 案内 --> 要件',
        '            - 試験 --> 案内',
        '        join:',
        '            - 実装/* --> 公開',
        '            - 実装/* --> 振り返り',
        '    groups:',
        '        build: { label: 開発, boundary: true, direction: TB }',
        '---',
        '# 予約サイト',
        '## 要件',
        '- 聞き取り',
        '- まとめ',
        '- 試験',
        '## 実装 %build',
        '- 画面',
        '- 保存',
        '- 通知',
        '## 公開',
        '- 案内',
        '- 告知',
        '## 振り返り',
    ].join('\n');
// 子が 3 つの枝、子が 1 つの枝、孫のある枝
const TREE = ['# 計画', '## 一', '- 甲', '- 乙', '- 丙', '## 二', '- 丁', '## 三', '- 戊', '    - 己', '    - 庚', '- 辛'].join('\n');
const DOCS: Array<[name: string, source: string]> = [
    ['左から右の、枠と合流のある図', plan('LR')],
    ['上から下の、枠と合流のある図', plan('TB')],
    ['左から右のツリーだけの図', TREE],
    ['上から下のツリーだけの図', `---\nmarkdag:\n    direction: TB\n---\n${TREE}`],
];

// 線の層の並びをブラウザと同じにする。偽物の要素は、前後の要素を答えない
Object.defineProperties(FakeElement.prototype, {
    firstElementChild: { get(this: FakeElement) { return this.children[0] ?? null; } },
    nextElementSibling: { get(this: FakeElement) { const siblings = this.parentElement?.children ?? []; return siblings[siblings.indexOf(this) + 1] ?? null; } },
});

let views: MarkdagView[];

interface Diagram {
    view: MarkdagView;
    root: FakeElement;
    frames: FakeFrames;
    edges: PlacedEdge[];
    rects: Rect[];
    chosen: Array<string | null>;
}

const keyOf = ({ kind, source, target }: PlacedEdge['edge']): string => `${kind}:${source}>${target}`;

function draw(source: string, animate = false): Diagram {
    openFakePage(() => fragment(text('名前')));
    vi.stubGlobal('getComputedStyle', () => ({ font: '' }));
    const frames = openFakeFrames();
    const root = new FakeElement('DIV', 'markdag');
    let edges: PlacedEdge[] = [];
    let rects: Rect[] = [];
    const chosen: Array<string | null> = [];
    const view = new MarkdagView(root as unknown as HTMLElement, {
        onLayout: (snapshot) => {
            edges = snapshot.edges;
            rects = [...snapshot.rects.values()];
        },
        onSelectEdge: (edge) => void chosen.push(edge && keyOf(edge.edge)),
    });
    views.push(view);
    view.setOptions({ animate });
    const parsed = parseDocument(source);
    view.setDocument(parsed, buildModel(parsed.nodes, parsed.frontmatter, source), false);
    frames.advance(50);
    return { view, root, frames, edges, rects, chosen };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    views = [];
});
afterEach(() => {
    for (const view of views) view.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// 線か幹の要素 1 つの、見えている所と見た目
interface Stroke {
    name: string;
    color: string;
    opacity: number;
    width: number;
    pieces: StrokePiece[];
    isShown: (at: number) => boolean | null;
}
function strokesIn(root: FakeElement): Stroke[] {
    return ['.mdag-edge', '.mdag-edge-trunk'].flatMap((name) =>
        root.querySelectorAll(name).map((element): Stroke => {
            const dashes = element.getAttribute('stroke-dasharray');
            const { stroke, opacity, strokeWidth } = element.style;
            const ranges = dashes === null ? null : shownRanges(dashes);
            return {
                name: element.dataset.key ?? '幹',
                color: String(stroke),
                opacity: opacity ? Number(opacity) : 1,
                width: strokeWidth ? Number(strokeWidth) : 1.6,
                pieces: piecesIn(element.getAttribute('d') ?? ''),
                // d に書く座標は丸めてあるので、破線の境のすぐそばは見ない
                isShown: (at) => ranges === null || within(at, ranges, 0.1),
            };
        }),
    );
}
const strokeOf = (strokes: readonly Stroke[], name: string): Stroke => strokes.find((stroke) => stroke.name === name) as Stroke;

// その所に見えている要素。境のすぐそばなら null
function showing(strokes: readonly Stroke[], { piece, into }: StrokePlace): Stroke[] | null {
    const seen = strokes.map((stroke) => ({ stroke, shown: passesOf(stroke.pieces, piece, into).map(stroke.isShown) }));
    // 1 つの path の中で重なっても、塗りは 1 回
    return seen.some(({ shown }) => shown.includes(null)) ? null : seen.flatMap(({ stroke, shown }) => (shown.includes(true) ? [stroke] : []));
}
const STEP = 5;
const said = ({ name }: Stroke, place: StrokePlace): string => `${name} の (${pointOn(place).map((value) => value.toFixed(1)).join(', ')})`;
const namesOf = (strokes: readonly Stroke[]): string => strokes.map(({ name, opacity }) => `${name} ${opacity}`).join('、') || 'なし';

// 上の階層へ戻る矢印は、どのノードよりも外を回る
test.each(['LR', 'TB'] as const)('図の範囲は、ノードの外を回って戻る線も含む (%s)', (direction) => {
    const { view, edges, rects } = draw(['---', 'markdag:', `    direction: ${direction}`, '    relations:', '        depends:', '            - 二 --> 一', '            - 乙 --> 一', '            - 丙 --> 一', '---', '# 計画', '## 一', '- 甲', '## 二', '- 乙', '- 丙'].join('\n'));
    const isIn = ({ x, y, width, height }: Rect, [left, top]: Point): boolean => left >= x && left <= x + width && top >= y && top <= y + height;
    const points = edges.flatMap((edge) => edge.points ?? []);
    expect(points.some((point) => !isIn(boundsOf(rects), point))).toBe(true);
    expect(points.filter((point) => !isIn(view.contentBounds() as Rect, point))).toEqual([]);
});

test('子が 1 つの線は、子が親と違う高さにあって曲がっても、始めから行き先まで子の色', () => {
    // 合流に押されて、「公開」は「要件」より下に来る
    const { root, edges } = draw(['---', 'markdag:', '    relations:', '        join:', '            - 甲 & 乙 & 丙 --> 公開', '---', '## 要件', '- 公開', '## 実装', '- 甲', '- 乙', '- 丙'].join('\n'));
    const strokes = strokesIn(root);
    const line = edges.find(({ edge }) => edge.kind === 'tree' && edge.source === 2);
    if (!line) throw new Error('ツリーの線がない');
    expect(line.points?.length).toBeGreaterThan(2);
    const own = strokeOf(strokes, keyOf(line.edge));
    const color = root.querySelectorAll('.mdag-underline').find(({ dataset }) => Number(dataset.id) === line.edge.target)?.style.stroke;
    const seen = placesOn(own.pieces, STEP).flatMap((place) => showing(strokes, place)?.filter(({ name }) => name === own.name || name === '幹') ?? []);
    expect(seen.length).toBeGreaterThan(5);
    expect([...new Set(seen.map((stroke) => stroke.color))]).toEqual([color]);
});

describe.each(DOCS)('%s', (_, source) => {
    test('ツリーの線は、枝分かれするまでが親の色、その先が子の色。まっすぐ届く子も、兄弟と同じ所で色を変える。子が 1 つなら始めから子の色', () => {
        const { root, edges } = draw(source);
        const strokes = strokesIn(root);
        const colorOf = new Map(root.querySelectorAll('.mdag-underline').map((line) => [Number(line.dataset.id), String(line.style.stroke)]));
        const trees = edges.filter(({ edge }) => edge.kind === 'tree');
        const wrong: string[] = [];
        let count = 0;
        for (const parent of new Set(trees.map(({ edge }) => edge.source))) {
            const children = trees.filter(({ edge }) => edge.source === parent);
            const at = children[0]?.points?.[0]?.[0] === children[0]?.points?.[1]?.[0] ? 1 : 0;
            // 曲がって入る子の、分かれ目の線の場所。兄弟の全員で 1 本の親だけを見る
            const forks = [...new Set(children.flatMap(({ points = [] }) => (points.length === 4 ? [points[1]?.[at] as number] : [])))];
            if (forks.length > 1 || (children.length > 1 && forks.length === 0)) continue;
            for (const { edge } of children) {
                const own = strokeOf(strokes, `tree:${edge.source}>${edge.target}`);
                for (const place of placesOn(own.pieces, STEP)) {
                    const isPast = children.length === 1 || pointOn(place)[at] > (forks[0] as number) + 0.01;
                    const wanted = colorOf.get(isPast ? edge.target : edge.source);
                    const seen = showing(strokes, place)?.filter(({ name }) => name === own.name || name === '幹');
                    if (!seen) continue;
                    count += 1;
                    if (seen.length !== 1 || seen[0]?.color !== wanted) wrong.push(`${said(own, place)} は ${wanted} のはずが ${seen.map(({ name, color }) => `${name} ${color}`).join('、')}`);
                }
            }
        }
        expect(count).toBeGreaterThan(30);
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test('矢印の線の色は、出発のノードの色。配置の計算から外した、戻る線だけは決まった色', () => {
        const { root, edges } = draw(source);
        const strokes = strokesIn(root);
        const colorOf = new Map(root.querySelectorAll('.mdag-underline').map((line) => [Number(line.dataset.id), String(line.style.stroke)]));
        for (const { edge } of edges) {
            const { color, width } = strokeOf(strokes, keyOf(edge));
            if (edge.kind === 'chain' || edge.kind === 'depends') expect([keyOf(edge), color, width]).toEqual([keyOf(edge), edge.excludedFromLayout ? 'var(--markdag-edge-excluded)' : colorOf.get(edge.source), 1.6]);
        }
    });

    test('外へ知らせる線の点は、描いた折れ線の、角を丸める前の点。合流の線は、集約点を通って行き先まで', () => {
        const { root, edges } = draw(source);
        const cornersOf = (name: string): Point[] => cornersIn(root.querySelectorAll('.mdag-edge').find(({ dataset }) => dataset.key === name)?.getAttribute('d') ?? '');
        for (const { edge, points = [] } of edges) {
            const key = keyOf(edge);
            const own = cornersOf(key);
            const aggregates = root.querySelectorAll('.mdag-edge-aggregate').map(({ dataset }) => dataset.key as string).filter((name) => name.endsWith(`>${edge.target}`));
            if (edge.kind === 'join') expect(aggregates, key).not.toEqual([]);
            const ways = edge.kind === 'join' ? aggregates.map((name) => [...own, ...cornersOf(name)]) : [own];
            const told = cornersIn(`M${points.map((point) => point.join()).join('L')}`);
            // 集約点でまっすぐつながる所は、角ではないので除く
            const drawn = ways.map((way) => cornersIn(`M${way.map((point) => point.join()).join('L')}`));
            const isSame = (way: readonly Point[]): boolean => way.length === told.length && way.every(([x, y], index) => Math.hypot(x - (told[index]?.[0] ?? NaN), y - (told[index]?.[1] ?? NaN)) < 0.02);
            expect(drawn.some(isSame), `${key} ${JSON.stringify([told, drawn])}`).toBe(true);
        }
    });

    test('どの線を選んでも、始点から行き先までが濃く、どの場所も 1 回しか塗らない。描かれない所はない', () => {
        const { view, root, edges } = draw(source);
        const before = strokesIn(root).map(({ isShown: _isShown, ...stroke }) => stroke);
        const wrong: string[] = [];
        let count = 0;
        for (const { edge, target } of edges) {
            const key = keyOf(edge);
            view.selectEdge(key);
            const strokes = strokesIn(root);
            const lines = strokes.filter(({ name }) => name !== '幹');
            expect(lines.some(({ opacity }) => opacity < 1), key).toBe(true);
            // 合流の線は、集約点から行き先までの 1 本も含む
            const isEnd = ({ pieces }: Stroke): boolean => {
                const last = pieces.at(-1);
                const [x, y] = last?.kind === 'line' ? last.to : [NaN, NaN];
                return Math.hypot(x - target[0], y - target[1]) < 0.02;
            };
            const chosen = [strokeOf(strokes, key), ...(edge.kind === 'join' ? lines.filter((stroke) => stroke.name.startsWith('aggregate') && isEnd(stroke)) : [])];
            if (!isEnd(chosen.at(-1) as Stroke)) wrong.push(`${key} が行き先まで続かない`);
            for (const line of lines) {
                for (const place of placesOn(line.pieces, STEP)) {
                    const seen = showing(strokes, place);
                    if (!seen) continue;
                    count += 1;
                    if (seen.length !== 1) wrong.push(`${key} を選ぶと、${said(line, place)} に見えるのは ${namesOf(seen)}`);
                    if (chosen.includes(line) && !seen.every(({ opacity, width }) => opacity === 1 && width >= 3)) wrong.push(`${key} を選んでも、${said(line, place)} は ${namesOf(seen)}`);
                }
            }
        }
        expect(count).toBeGreaterThan(1000);
        expect(wrong.slice(0, 5)).toEqual([]);
        view.selectEdge(null);
        expect(strokesIn(root).map(({ isShown: _isShown, ...stroke }) => stroke)).toEqual(before);
    });

    test('線を選んだまま枝を開け閉めしても、動きの間のどのこまでも、選んだ線は途切れず、どの場所も 1 回しか塗らない', () => {
        const { view, root, frames, edges } = draw(source, true);
        const parents = [...new Set(edges.flatMap(({ edge }) => (edge.kind === 'tree' ? [edge.source] : [])))];
        const wrong: string[] = [];
        let count = 0;
        const look = (name: string, key: string): void => {
            const strokes = strokesIn(root);
            const lines = strokes.filter((stroke) => stroke.name !== '幹');
            // 選んだ線が閉じた枝に入ると、選択が解けて、どの線も同じ濃さに戻る
            if (!lines.some(({ opacity }) => opacity < 1)) return;
            for (const line of lines) {
                for (const place of placesOn(line.pieces, 15)) {
                    if (place.piece.length < 0.5) continue;
                    const seen = showing(strokes, place);
                    if (!seen) continue;
                    count += 1;
                    if (seen.length !== 1) wrong.push(`${name}: ${said(line, place)} に見えるのは ${namesOf(seen)}`);
                    if (line.name === key && !seen.every(({ opacity }) => opacity === 1)) wrong.push(`${name}: 選んだ ${said(line, place)} は ${namesOf(seen)}`);
                }
            }
        };
        // どの線も 1 度ずつ選び、開け閉めする枝は順に替える
        const branches = parents.filter((parent) => parent !== 1);
        edges.forEach(({ edge }, index) => {
            const key = keyOf(edge);
            const id = branches[index % branches.length] as number;
            view.selectEdge(key);
            for (const folded of [[id], []]) {
                view.setFolded(folded);
                // 動いている線がほかの線の真上を通り過ぎる一瞬は、2 回塗る。どの図でも、それに当たらない間隔で見る
                for (let time = 0; time < 360; time += 75) {
                    look(`${key} を選んで ${folded.length > 0 ? `${id} を閉じる` : `${id} を開ける`} ${time}ms`, key);
                    frames.advance(75);
                }
            }
        });
        expect(count).toBeGreaterThan(300);
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test('線を選んだまま、ほかの線にカーソルを次々に乗せて離しても、線の要素は、乗せる前か、全部を描き分け直したときと同じ', () => {
        const { view, root } = draw(source);
        const hits = root.querySelectorAll('.mdag-edge-hit');
        const seen = (): string[] =>
            ['.mdag-edge', '.mdag-edge-trunk', '.mdag-edge-casing', '.mdag-aggregate-point'].flatMap((name) =>
                root.querySelectorAll(name).map((element, index) => {
                    const { opacity, strokeWidth, markerEnd, visibility } = element.style;
                    return [name, index, element.dataset.key, ...['d', 'r', 'stroke-dasharray'].map((attribute) => element.getAttribute(attribute)), opacity, strokeWidth, markerEnd, visibility].join(' ');
                }),
            );
        for (const chosen of [null, hits.at(0)?.dataset.key as string, hits.at(-1)?.dataset.key as string]) {
            view.selectEdge(chosen);
            const rest = seen();
            for (const hit of hits) {
                fire(hit, 'pointerenter');
                const hovered = seen();
                // 見た目の指定をやめる操作は、何もなくても全部を描き分け直す
                view.setRelationsLook([{ source: -1, target: -1 }]);
                expect(hovered, `${chosen} を選んで ${hit.dataset.key} に乗せる`).toEqual(seen());
                fire(hit, 'pointerleave');
                expect(seen(), `${hit.dataset.key} から離す`).toEqual(rest);
            }
        }
    });

    test('重なった所を押すと、いちばん上に描いた 1 本が選ばれる。カーソルを乗せて太くなる線は、押して選ばれる線と同じ', () => {
        const { view, root, chosen } = draw(source);
        const { x: left, y: top, k } = view.getTransform();
        const lines = strokesIn(root).filter(({ name }) => name !== '幹');
        const hits = new Map(root.querySelectorAll('.mdag-edge-hit').map((hit) => [hit.dataset.key, hit]));
        const thickNow = (): string => strokesIn(root).filter(({ name, width }) => name !== '幹' && width >= 3).map(({ name }) => name).join('、');
        // 角の丸みのそばは、角の点を通る線と同じ近さなので見ない
        const isByCorner = ({ pieces }: Stroke, [x, y]: Point): boolean => pieces.some((piece) => piece.kind === 'arc' && Math.hypot(piece.corner[0] - x, piece.corner[1] - y) < 8);
        const wrong: string[] = [];
        let shared = 0;
        for (const line of lines) {
            for (const place of placesOn(line.pieces, 15)) {
                const point = pointOn(place);
                if (lines.some((other) => isByCorner(other, point))) continue;
                const passing = lines.filter(({ pieces }) => passesOf(pieces, place.piece, place.into).length > 0);
                if (passing.length > 1) shared += 1;
                const at = { clientX: left + point[0] * k, clientY: top + point[1] * k };
                // 重なった所では、どの線の帯に知らせが来ても同じ
                for (const { name } of passing) {
                    const hit = hits.get(name) as FakeElement;
                    fire(hit, 'pointerenter', at);
                    const hovered = thickNow();
                    fire(hit, 'pointerdown', at);
                    fire(hit, 'click', at);
                    const picked = chosen.at(-1);
                    fire(hit, 'pointerleave');
                    const selected = thickNow();
                    view.selectEdge(null);
                    // 合流の 1 本を押したときは、まとめた関係の 1 つが知らされる
                    const uppermost = passing.at(-1)?.name as string;
                    if (!uppermost.startsWith('aggregate') && picked !== uppermost) wrong.push(`${said(line, place)} の ${name} の帯で選ばれたのは ${picked}、いちばん上は ${uppermost}`);
                    if (hovered !== selected) wrong.push(`${said(line, place)} に乗せると太いのは ${hovered}、押すと ${selected}`);
                }
            }
        }
        expect(shared).toBeGreaterThan(5);
        expect(wrong.slice(0, 5)).toEqual([]);
    });
});
