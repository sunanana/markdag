// 差分の線の層。図の線の層のすぐ上に置き、足した線、消した線、残像へ入る線、移動の線を描く。差分がなくなったら層ごと外す。
// 足した線は図の線と同じ形で重ね、図の線は色だけを消す (押す帯と、選んだときの強調は、図の線のものを使う)。
// SVG の中の要素を動かすと、WebKit は動きのある間ずっと線の層を描き直す。動くのは SVG を包む div の透け具合だけにする:
// 流れる破線は、破線を少しずつずらした絵を何枚か重ねて順に見せ、消した線は、まとめて 1 つの div で明滅させる
import type { VisibleDiff } from '../../diff/diff';
import { LAYOUT_DEFAULTS, type ExtraLine, type PlacedAggregate, type PlacedEdge, type Rect } from '../../layout/layout';
import type { Direction } from '../../model/model';
import type { Point } from '../edges/polyline';
import { arrowMarker, placeAfter, svgElement } from '../svg';
import { idOf } from './ghosts';
import { dashStarts, linkBetween, reachingBoxes, shapeThrough, type LineShape } from './links';
import type { ViewDiff } from './prepare';

// 図の線の印。added は全部が足したもの。changed は、まとまった関係の一部だけが変わったか、種類だけが変わったもの
// (線を描き足さず、ぼかさずに残すだけ)
export type EdgeMark = 'added' | 'changed';

// 図の線か、集約した 1 本。key は図の線の要素を引くキー
export interface DrawnEdge {
    key: string;
    placed: PlacedEdge;
}

export interface LineLayout {
    seen: VisibleDiff;
    edges: readonly DrawnEdge[];
    aggregates: readonly PlacedAggregate[];
    // 残像へ入る木の線
    ghostEdges: readonly DrawnEdge[];
    // 消した線のうち、同じ両端を結ぶ線が図にないもの
    gone: readonly ExtraLine[];
    // 今の配置に場所のあるノードと残像
    isPlaced: (id: number) => boolean;
}

// 1 コマ分の場所。id は残像なら負の数
export interface LinePlaces {
    // 図の線、残像へ入る線、消した線の形
    shapeOf: (key: string) => LineShape | undefined;
    // ノードのいる範囲の向き
    directionOf: (id: number) => Direction;
    boxOf: (id: number) => Rect | null;
}

export interface Move {
    ghost: number;
    node: number;
}

export interface LineSource {
    changeOf: (id: number) => { status: string; counted: boolean } | undefined;
    // 出しているか。薄れている間は false で、新しい印を付けない
    isShown: () => boolean;
}

type Role = 'ghost' | 'flow' | 'relation' | 'move';

interface Line {
    key: string;
    role: Role;
    mark: 'added' | 'removed' | 'moved';
    // 決まった太さがなければ CSS に任せる
    width?: number;
    hasArrow: boolean;
    source: number;
    target: number;
}

// 箱の外側に引く枠までの幅。線は枠の外で切る
const BOX_MARGIN = 3;

// 流れる線の絵ごとの、破線のずれ (参照する側が付け、線の側が足す)
const FLOW = '--mdag-flow';
// 流れる破線の絵の枚数。破線の 1 周期 (14px) を、この枚数で送る。CSS の、絵を順に見せる動きの割合と、破線の長さも同じ数で書いてある
const FLOW_FRAMES = 7;
const DASH_PERIOD = 14;
// 種類ごとの、破線の 1 周期 (CSS の stroke-dasharray の和)。終わりで重なる線の、破線をそろえるのに使う
const PERIODS: Partial<Record<Role, number>> = { flow: DASH_PERIOD, relation: 5.1 };

const centerOf = ({ x, y, width, height }: Rect): Point => [x + width / 2, y + height / 2];

const layer = (className: string): HTMLDivElement => {
    const element = document.createElement('div');
    element.className = className;
    return element;
};

const roleGroup = (role: Role): SVGGElement => {
    const group = svgElement('g');
    group.dataset.line = role;
    return group;
};

// 残像の中央から今の箱の中央への経路。描く線と同じ所を通る。箱が重なっていて線を引かないときも、横と縦だけで進む
export function movePath(from: Rect, to: Rect, direction: Direction): Point[] {
    const [start, end] = [centerOf(from), centerOf(to)];
    return linkBetween(from, to, direction, BOX_MARGIN)?.path ?? [start, [end[0], start[1]], end];
}

export class DiffLines {
    readonly element: HTMLDivElement;
    // 今の配置で、元の場所と今の場所の両方が図に出ている移動
    moves: Move[] = [];
    // 動かない線 (残像へ入る線) の絵。矢じりの定義も、いつも描いてあるここに置く
    private readonly still: SVGSVGElement;
    private readonly groups: Record<Role, SVGGElement>;
    // 流れる線の絵。1 枚目が線の要素を持ち、残りはそれを破線をずらして参照する
    private readonly flowing: HTMLDivElement;
    private readonly frames: HTMLDivElement[];
    private readonly blinking: HTMLDivElement;
    // 足した線に付く、束ねた数の字。元の字は図の線の層にあって破線の下になるので、同じ所に描き直す
    private readonly counts: SVGSVGElement;
    private readonly elements = new Map<string, SVGPathElement>();
    private readonly arrows = new Map<string, string>();
    private lines: Line[] = [];
    private marks = new Map<string, EdgeMark>();
    private readonly added: ReadonlySet<number>;
    private readonly changed: ReadonlySet<number>;

    constructor(
        private readonly diff: ViewDiff,
        private readonly arrowPrefix: string,
        private readonly source: LineSource,
    ) {
        const { relations } = diff.diff;
        this.added = new Set(relations.added.map(({ index }) => index));
        this.changed = new Set(relations.changed.map(({ index }) => index));
        this.element = layer('mdag-diff-lines');
        this.element.dataset.diffOnly = '';
        this.element.setAttribute('aria-hidden', 'true');
        this.groups = { ghost: roleGroup('ghost'), flow: roleGroup('flow'), move: roleGroup('move'), relation: roleGroup('relation') };
        this.still = svgElement('svg');
        this.still.append(this.groups.ghost);
        for (const role of ['flow', 'move'] as const) this.groups[role].id = `${arrowPrefix}${role}`;
        this.frames = Array.from({ length: FLOW_FRAMES }, (_, index) => this.createFrame(index));
        this.flowing = layer('mdag-diff-flowing');
        this.flowing.append(...this.frames);
        this.blinking = layer('mdag-diff-blink');
        const gone = svgElement('svg');
        gone.append(this.groups.relation);
        this.blinking.append(gone);
        this.counts = svgElement('svg');
        this.element.append(this.still, this.flowing, this.blinking, this.counts);
    }

    // 配置のたびに、線の一覧と、図の線の印を作り直す。薄れている間は、それまであったものだけを残す
    sync(layout: LineLayout): void {
        const isNew = this.source.isShown();
        const marks = this.marksOf(layout);
        this.marks = new Map([...marks].filter(([key]) => isNew || this.marks.has(key)));
        const wanted = [...this.ghostLines(layout), ...this.addedLines(layout), ...this.goneLines(layout), ...this.moveLines(layout)];
        this.lines = wanted.filter(({ key }) => isNew || this.elements.has(key));
        this.moves = this.lines.filter(({ role }) => role === 'move').map(({ source, target }) => ({ ghost: source, node: target }));

        const keys = new Set(this.lines.map(({ key }) => key));
        for (const [key, element] of this.elements) {
            if (keys.has(key)) continue;
            element.remove();
            this.elements.delete(key);
        }
        const last = new Map<Role, Element>();
        for (const line of this.lines) {
            const element = this.elements.get(line.key) ?? this.create(line);
            placeAfter(this.groups[line.role], last.get(line.role) ?? null, element);
            last.set(line.role, element);
        }
        this.flowing.style.display = last.has('flow') || last.has('move') ? '' : 'none';
        this.blinking.style.display = last.has('relation') ? '' : 'none';
    }

    // 図から消した線の両端。配置の前に、道筋を求める線として渡す。isPlaced は、見えているノードか出している残像か
    goneIn(seen: VisibleDiff, isPlaced: (id: number) => boolean): ExtraLine[] {
        const found = new Map<string, ExtraLine>();
        for (const { status, index, source, target } of seen.relations) {
            if (status !== 'removed') continue;
            const [from, to] = [idOf(source), idOf(target)];
            if (!isPlaced(from) || !isPlaced(to)) continue;
            const key = `removed:${from}>${to}`;
            const kind = this.diff.diff.relations.removed[index]?.kind ?? 'depends';
            if (!found.has(key)) found.set(key, { key, kind, source: from, target: to });
        }
        return [...found.values()];
    }

    // 図の線 (か集約した 1 本) に付ける目印
    markOf(key: string): EdgeMark | undefined {
        return this.marks.get(key);
    }

    // 足した線の矢じり (marker-end の値)。線を選んでいる間は、図の線がこれを使う
    get addedArrow(): string {
        return this.arrowOf('added');
    }

    // カーソルを重ねた線の太さ。null なら元の太さに戻す
    widen(key: string, width: number | null): void {
        const element = this.elements.get(key);
        if (element) element.style.strokeWidth = width === null ? '' : String(width);
    }

    // 配置が動いている間 (settled が false) は、流れを止めて 1 枚だけを見せる。残りの絵は外し、線の形が替わるたびに写し直させない
    draw(places: LinePlaces, settled: boolean): void {
        this.flowing.toggleAttribute('data-still', !settled);
        for (const frame of this.frames.slice(1)) {
            if (!settled) frame.remove();
            else if (frame.parentNode === null) this.flowing.append(frame);
        }
        const shapes = this.lines.map((line) => this.shapeOf(line, places));
        const starts = dashStarts(this.lines.map(({ role }, index) => ({ kind: role, period: PERIODS[role], shape: shapes[index] })));
        this.lines.forEach(({ key, role }, index) => {
            const element = this.elements.get(key);
            const shape = shapes[index];
            if (!element) return;
            element.style.display = shape === undefined ? 'none' : '';
            if (shape !== undefined) element.setAttribute('d', shape.d);
            const start = starts[index];
            // 流れる線は、参照する側の絵が渡すずれを足す
            const offset = !start ? null : role === 'flow' ? `calc(${start}px + var(${FLOW}, 0px))` : `${start}px`;
            element.style.setProperty('stroke-dashoffset', offset);
        });
    }

    // countOf は、図の線に付いている数の字。その場所が決まったあとに呼ぶ
    showCounts(countOf: (key: string) => SVGTextElement | null | undefined): void {
        const counts = this.lines.flatMap(({ key, role }) => {
            const original = role === 'flow' ? countOf(key) : undefined;
            if (!original?.textContent) return [];
            const count = svgElement('text', 'mdag-diff-count');
            count.dataset.line = role;
            count.textContent = original.textContent;
            for (const name of ['x', 'y'] as const) count.setAttribute(name, original.getAttribute(name) ?? '0');
            return [count];
        });
        if (counts.length > 0 || this.counts.firstChild) this.counts.replaceChildren(...counts);
    }

    remove(): void {
        this.element.remove();
    }

    private shapeOf({ key, role, source, target }: Line, { shapeOf, directionOf, boxOf }: LinePlaces): LineShape | undefined {
        if (role === 'move') {
            const [from, to] = [boxOf(source), boxOf(target)];
            const link = from && to && linkBetween(from, to, directionOf(target), BOX_MARGIN);
            return link ? shapeThrough(link.line) : undefined;
        }
        const shape = shapeOf(key);
        if (role === 'flow') return shape;
        const ghostBox = (id: number): Rect | null => (id < 0 ? boxOf(id) : null);
        return shape && reachingBoxes(shape, ghostBox(source), ghostBox(target), BOX_MARGIN);
    }

    private createFrame(index: number): HTMLDivElement {
        const frame = layer('mdag-diff-frame');
        frame.style.setProperty('--mdag-frame', String(index));
        const drawing = svgElement('svg');
        for (const role of ['flow', 'move'] as const) {
            if (index === 0) {
                drawing.append(this.groups[role]);
                continue;
            }
            const use = svgElement('use');
            use.setAttribute('href', `#${this.groups[role].id}`);
            use.dataset.line = role;
            const shift = `${(-DASH_PERIOD * index) / FLOW_FRAMES}px`;
            use.style.strokeDashoffset = shift;
            use.style.setProperty(FLOW, shift);
            drawing.append(use);
        }
        frame.append(drawing);
        return frame;
    }

    private create({ key, role, mark, width, hasArrow }: Line): SVGPathElement {
        const element = svgElement('path', 'mdag-diff-line');
        element.dataset.diff = mark;
        element.dataset.line = role;
        if (width !== undefined) element.style.strokeWidth = String(width);
        if (hasArrow) element.setAttribute('marker-end', this.arrowOf(mark));
        this.elements.set(key, element);
        return element;
    }

    // 矢じりは色ごとに 1 つ。色は CSS が決める
    private arrowOf(mark: Line['mark']): string {
        const known = this.arrows.get(mark);
        if (known !== undefined) return known;
        const marker = arrowMarker(`${this.arrowPrefix}${mark}`);
        marker.dataset.diff = mark;
        this.still.prepend(marker);
        const url = `url(#${marker.id})`;
        this.arrows.set(mark, url);
        return url;
    }

    private marksOf({ edges, aggregates, seen }: LineLayout): Map<string, EdgeMark> {
        const marks = new Map<string, EdgeMark>();
        const set = (key: string, mark: EdgeMark | null): void => void (mark && marks.set(key, mark));
        // 消した線と両端の同じ線には、消えたことを描かないので、変わったことだけを示す
        const gone = new Set(seen.relations.filter(({ status }) => status === 'removed').map(({ source, target }) => `${idOf(source)}>${idOf(target)}`));
        for (const { key, placed } of edges) {
            const { kind, source, target, memberRelationIndexes } = placed.edge;
            if (kind === 'tree') {
                const change = this.source.changeOf(target);
                if (change?.status === 'added' || change?.status === 'moved') set(key, 'added');
            } else set(key, this.relationMark(memberRelationIndexes) ?? (gone.has(`${source}>${target}`) ? 'changed' : null));
        }
        for (const aggregate of aggregates) set(aggregate.key, this.relationMark(aggregate.edges.flatMap((index) => edges[index]?.placed.edge.memberRelationIndexes ?? [])));
        return marks;
    }

    private relationMark(indexes: readonly number[]): EdgeMark | null {
        if (indexes.length > 0 && indexes.every((index) => this.added.has(index))) return 'added';
        return indexes.some((index) => this.added.has(index) || this.changed.has(index)) ? 'changed' : null;
    }

    // 消えたノードと、動いたノードの元の場所へ入る木の線。太さは、前の図でその線が持っていたもの
    private ghostLines({ ghostEdges, seen }: LineLayout): Line[] {
        const movedFrom = new Set(seen.movedFrom);
        return ghostEdges.map(({ key, placed: { edge } }) => ({
            key,
            role: 'ghost',
            mark: movedFrom.has(-edge.target) ? 'moved' : 'removed',
            width: LAYOUT_DEFAULTS.lineWidth(this.diff.base.parsed.nodes[-edge.target - 1]?.depth ?? 1),
            hasArrow: false,
            source: edge.source,
            target: edge.target,
        }));
    }

    private addedLines({ edges, aggregates }: LineLayout): Line[] {
        const lines = [
            ...edges.map(({ key, placed: { edge, aggregate } }) => ({ key, hasArrow: edge.kind !== 'tree' && aggregate === undefined, source: edge.source, target: edge.target })),
            ...aggregates.map(({ key, commonParent, target }) => ({ key, hasArrow: true, source: commonParent, target })),
        ];
        return lines.filter(({ key }) => this.marks.get(key) === 'added').map((line) => ({ ...line, role: 'flow', mark: 'added' }));
    }

    private goneLines({ gone }: LineLayout): Line[] {
        return gone.map(({ key, source, target }) => ({ key, role: 'relation', mark: 'removed', hasArrow: true, source, target }));
    }

    private moveLines({ isPlaced }: LineLayout): Line[] {
        return this.diff.diff.nodes.flatMap(({ id, baseId, move }): Line[] =>
            move && baseId !== null && isPlaced(-baseId) && isPlaced(id) ? [{ key: `move:${id}`, role: 'move', mark: 'moved', hasArrow: false, source: -baseId, target: id }] : [],
        );
    }
}
