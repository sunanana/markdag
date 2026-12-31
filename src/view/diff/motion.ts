// 移動のコピー。動いたノードの箱のコピーが、元の場所から今の場所へ進み、着くと消えて、本体が光る。これを繰り返す。
// コピーと光りは、図の座標に置いた別の層の要素で、ノードの要素には触らない。押せず、フォーカスが来ず、読み上げもしない (inert)。
// 位相はページの時計で決める (いつ作り直しても、コピーと光りがずれず、動きが初めに戻らない)
import type { Rect } from '../../layout/layout';
import type { Point } from '../edges/polyline';
import { placeAfter } from '../svg';
import { goneRowOf } from '../tag-line';
import { evenPointsOf, lengthOfPath, travelTimeOf } from './links';
import { staticContent, staticSvg } from './static-content';

export interface MoveView {
    node: number;
    // 今のノードの要素と、箱の場所
    body: HTMLElement;
    box: Rect;
    // 角を丸める前の点
    path: readonly Point[];
}

// 1 回のうち、着いて消える所と、光りが一番強くなる所
const ARRIVAL = 0.85;
const GLOW_PEAK = 0.89;
// 出るときに現れきる所と、着いたあとに消えきる所
const FADE_IN = 0.06;
const FADE_OUT = 0.87;
// 経路を点に分ける間隔 (px) と、点の数の上限
const STEP = 12;
const MOST_STEPS = 120;

// 見た目に効く属性。番号と、選択や検索の印は写さない
const LOOKS = [
    'class', 'data-depth', 'data-milestone', 'data-task', 'data-task-fixed', 'data-dimmed', 'data-has-details', 'data-has-tags', 'data-details', 'data-tags', 'data-diff', 'data-diff-plain',
    'data-diff-milestone',
];

interface Shown {
    body: HTMLElement;
    copy: HTMLElement;
    glow: HTMLElement;
    // コピーした中身と経路。同じなら作り直さない
    looks: string;
    route: string;
}

export class MoveCopies {
    readonly element: HTMLDivElement;
    private readonly shown = new Map<number, Shown>();

    constructor() {
        this.element = document.createElement('div');
        this.element.className = 'mdag-diff-copies';
        this.element.inert = true;
        this.element.dataset.diffOnly = '';
    }

    show(moves: readonly MoveView[]): void {
        const wanted = new Set(moves.map(({ node }) => node));
        for (const [node, found] of this.shown) if (!wanted.has(node)) this.drop(node, found);
        let previous: Element | null = null;
        for (const move of moves) {
            const { copy, glow } = this.sync(move);
            for (const element of [copy, glow]) {
                placeAfter(this.element, previous, element);
                previous = element;
            }
        }
        this.element.style.display = '';
        this.followShade();
    }

    // 選択か検索の強調から外れたノードのコピーと光りを、そのノードと同じ薄さにする
    followShade(): void {
        for (const { body, copy, glow } of this.shown.values()) for (const element of [copy, glow]) element.toggleAttribute('data-diff-faded', body.hasAttribute('data-faded'));
    }

    // 配置が動いている間は隠す
    hide(): void {
        this.element.style.display = 'none';
    }

    remove(): void {
        for (const [node, found] of this.shown) this.drop(node, found);
        this.element.remove();
    }

    private drop(node: number, { copy, glow }: Shown): void {
        for (const element of [copy, glow]) {
            for (const animation of element.getAnimations()) animation.cancel();
            element.remove();
        }
        this.shown.delete(node);
    }

    private sync({ node, body, box, path }: MoveView): Shown {
        const looks = LOOKS.map((name) => body.getAttribute(name)).join('\n') + (body.querySelector(':scope > .mdag-outer')?.outerHTML ?? '');
        const route = [...path, box.width, box.height].join();
        const known = this.shown.get(node);
        if (known?.looks === looks && known.route === route) return known;
        if (known) this.drop(node, known);
        const copy = copyOf(body);
        const glow = document.createElement('div');
        glow.className = 'mdag-diff-glow';
        glow.style.transform = `translate(${box.x}px, ${box.y}px)`;
        glow.style.width = `${box.width}px`;
        glow.style.height = `${box.height}px`;
        const length = lengthOfPath(path);
        const duration = travelTimeOf(length);
        const steps = Math.min(MOST_STEPS, Math.max(1, Math.ceil(length / STEP)));
        const places = evenPointsOf(path, steps).map(([x, y], index) => ({ offset: (index / steps) * ARRIVAL, transform: `translate(${x - box.width / 2}px, ${y - box.height / 2}px)` }));
        const last = places[steps] as Keyframe;
        const seen = [
            { offset: 0, opacity: 0 },
            { offset: FADE_IN, opacity: 1 },
            { offset: ARRIVAL, opacity: 1 },
            { offset: FADE_OUT, opacity: 0 },
            { offset: 1, opacity: 0 },
        ];
        play(copy, [...places, { offset: 1, transform: last.transform as string }, ...seen].sort((a, b) => a.offset - b.offset), duration);
        play(
            glow,
            [
                { offset: 0, opacity: 0 },
                { offset: ARRIVAL, opacity: 0 },
                { offset: GLOW_PEAK, opacity: 1 },
                { offset: 1, opacity: 0 },
            ],
            duration,
        );
        const found = { body, copy, glow, looks, route };
        this.shown.set(node, found);
        return found;
    }
}

function play(element: HTMLElement, keyframes: Keyframe[], duration: number): void {
    element.animate(keyframes, { duration, iterations: Infinity }).startTime = 0;
}

function shellOf(element: Element): HTMLElement {
    const shell = document.createElement(element.localName);
    for (const name of LOOKS) {
        const value = element.getAttribute(name);
        if (value !== null) shell.setAttribute(name, value);
    }
    return shell;
}

// 今の見た目のコピー。原文から来た中身 (見出しと詳細) は静的な形にし、描画の側が作った部品 (色帯、名前、タグ、印) は複製する。
// どちらも、リンクは行き先を外して残す
function copyOf(body: HTMLElement): HTMLElement {
    const copy = shellOf(body);
    copy.classList.add('mdag-diff-copy');
    const outer = document.createElement('div');
    outer.className = 'mdag-outer';
    const box = document.createElement('div');
    const drawn = body.querySelector(':scope > .mdag-outer > .mdag-box');
    box.className = drawn?.className ?? 'mdag-box';
    for (const part of body.querySelectorAll<HTMLElement>(':scope > .mdag-outer > .mdag-box > *')) {
        if (part.classList.contains('mdag-content')) {
            const content = shellOf(part);
            content.append(staticContent(part.innerHTML));
            box.append(content);
        } else box.append(partCopy(part));
    }
    // 消えたタグの行は、内容の要素の中にあっても、描画の側が作った部品
    const goneRow = drawn && goneRowOf(drawn);
    if (goneRow) goneRowOf(box)?.replaceWith(partCopy(goneRow));
    outer.append(box);
    copy.append(outer);
    return copy;
}

function partCopy(part: HTMLElement): Node {
    const copy = part.cloneNode(true) as HTMLElement;
    for (const element of [copy, ...copy.querySelectorAll('*')]) for (const name of ['id', 'title', 'href']) element.removeAttribute(name);
    // 絵の中の id は塗りの参照に使われるので、本体の絵から作り直して付け直す
    const drawn = part.querySelectorAll('svg');
    copy.querySelectorAll('svg').forEach((svg, index) => {
        const own = staticSvg(drawn[index] as Element);
        if (own) svg.replaceWith(own);
        else svg.remove();
    });
    return copy;
}
