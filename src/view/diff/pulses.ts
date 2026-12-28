// 増えた文字、足したノード、増えた色帯の上に重ねる印。色が強まったり弱まったり、色帯が伸び縮みしたりを繰り返す。
// ノードの中の背景の色を動かすと、WebKit は動きのある間ずっと図の層を描き直す。そこで、図の上に置いた 1 枚の層にまとめて描き、
// その層の透け具合だけを動かす。字の上から薄い色を重ねるので、コードの地や表の中でも同じに見える。
// ノードの要素には触らない。場所は描いてある要素から読むので、配置が動いている間は隠す
import type { ParentScale } from '../client-space';
import { INSERTED, FRAMED } from './dom-marks';

type Kind = 'text' | 'node' | 'band';

interface Pulse {
    kind: Kind;
    // 印のあるノードの要素
    node: HTMLElement;
    // left, top, width, height (図の座標)
    place: [number, number, number, number];
    color?: string;
}

export class PulseLayer {
    readonly element: HTMLDivElement;
    // まとめて明滅させる色の層
    private readonly tint: HTMLDivElement;
    // tint の中で、図の座標に置いた印を持つ入れ物 (描く細かさを変えるため、層と分ける)
    private readonly marks = document.createElement('div');
    // 置いてある印と、その下のノード
    private readonly owners = new Map<HTMLElement, HTMLElement>();

    constructor() {
        this.element = document.createElement('div');
        this.element.className = 'mdag-diff-pulses';
        this.element.dataset.diffOnly = '';
        this.element.setAttribute('aria-hidden', 'true');
        this.tint = document.createElement('div');
        this.tint.className = 'mdag-diff-tint';
        this.tint.append(this.marks);
        this.element.append(this.tint);
    }

    // nodes は図に出ているノードの要素。origin は、図の座標の原点に置いた 1px 四方の、画面の上の矩形。scale は、図の 1px が画面の何 px か。
    // 倍率は origin の幅では読まない (Firefox は矩形を 1/60 px に丸めるので、原点から離れた印ほど大きくずれる)
    show(nodes: Iterable<HTMLElement>, origin: DOMRect, scale: ParentScale): void {
        this.element.style.display = '';
        if (origin.width <= 0 || origin.height <= 0) return;
        const placed = (node: HTMLElement, element: Element, kind: Kind): Pulse[] =>
            [...element.getClientRects()].flatMap(({ left, top, width, height }) =>
                width > 0 && height > 0 ? [{ kind, node, place: [(left - origin.left) / scale.x, (top - origin.top) / scale.y, width / scale.x, height / scale.y] }] : [],
            );
        const tints: Pulse[] = [];
        const bands: Pulse[] = [];
        for (const node of nodes) {
            const status = node.dataset.diff;
            if (status === undefined) continue;
            const box = node.querySelector('.mdag-box');
            if (status === 'added' && node.dataset.diffPlain === undefined && box) tints.push(...placed(node, box, 'node'));
            for (const mark of node.querySelectorAll(`.${INSERTED}`)) tints.push(...placed(node, mark, 'text'));
            for (const band of node.querySelectorAll<HTMLElement>(`.mdag-bands > .${FRAMED}`)) bands.push(...placed(node, band, 'band').map((pulse) => ({ ...pulse, color: band.style.background })));
        }
        this.owners.clear();
        fill(this.marks, tints, null, this.owners);
        fill(this.element, bands, this.tint, this.owners);
        this.followShade();
    }

    // 選択か検索の強調から外れたノードの上の印を、そのノードと同じ薄さにする
    followShade(): void {
        for (const [mark, node] of this.owners) mark.toggleAttribute('data-diff-faded', node.hasAttribute('data-faded'));
    }

    hide(): void {
        this.element.style.display = 'none';
    }

    remove(): void {
        this.element.remove();
    }
}

// first の後ろの子を、今の印にそろえる。場所の変わらない印は書き直さない
function fill(layer: HTMLElement, pulses: readonly Pulse[], first: Element | null, owners: Map<HTMLElement, HTMLElement>): void {
    const nextOf = (element: Element | null): HTMLElement | null => (element === null ? layer.firstElementChild : element.nextElementSibling) as HTMLElement | null;
    let previous = first;
    for (const { kind, node, place, color } of pulses) {
        let mark = nextOf(previous);
        if (mark === null) {
            mark = document.createElement('i');
            mark.className = 'mdag-diff-pulse';
            layer.append(mark);
        }
        if (mark.dataset.pulse !== kind) mark.dataset.pulse = kind;
        const [left, top, width, height] = place.map((value) => `${Math.round(value * 100) / 100}px`);
        const css = `left: ${left}; top: ${top}; width: ${width}; height: ${height};${color ? ` background: ${color};` : ''}`;
        if (mark.dataset.place !== css) {
            mark.dataset.place = css;
            mark.style.cssText = css;
        }
        owners.set(mark, node);
        previous = mark;
    }
    for (let extra = nextOf(previous); extra !== null; extra = nextOf(previous)) extra.remove();
}
