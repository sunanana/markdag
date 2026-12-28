// 図の線、下線、枠、開閉の丸にかけるぼかし。WebKit は SVG の中の要素に CSS の blur() をかけても効かないので、SVG のフィルターを参照させる。
// 参照は CSS 変数で渡し、どの要素にかけるかは CSS が決める
import type { Rect } from '../../layout/layout';
import { svgElement } from '../svg';

const REFERENCE = '--mdag-diff-line-blur';
// 図の外側に取る余白 (px)。枠と、遠回りする線がこの中に入る
const MARGIN = 400;
// 薄れるときに、ぼかしの強さを何段で 0 にするか。替えるたびに線を全部描き直すので、毎コマは替えない
const FADE_STEPS = 10;
// 画面の上でこの大きさ (画素) に満たないぼかしは、かけない。もともと見えないうえに、WebKit は小さいぼかしを 2 画素分に切り上げるので、
// 縮めて見せた線が太く薄くなってしまう
const LEAST = 0.5;

export class LineBlur {
    readonly element: SVGSVGElement;
    private readonly definition: SVGFilterElement;
    private readonly blur: SVGFEGaussianBlurElement;
    private readonly reference: string;
    // ぼかしの強さに掛ける割合。薄れるにつれて 0 になる
    private strength = 1;
    // 変数で決まるぼかしの強さ (図の座標の px) と、図の 1px を描く画素の数
    private radius: number | null = null;
    private pixels = 1;
    private timer: ReturnType<typeof setInterval> | null = null;

    // holder は、図の線と枠の層を全部含む要素。element は使う側が図の層に置く
    constructor(
        id: string,
        private readonly holder: HTMLElement,
    ) {
        this.element = svgElement('svg', 'mdag-diff-blur');
        this.element.setAttribute('aria-hidden', 'true');
        this.definition = svgElement('filter');
        this.definition.id = id;
        // 要素の大きさに合わせた範囲だと、真横の線 (高さ 0) に効かない
        this.definition.setAttribute('filterUnits', 'userSpaceOnUse');
        this.definition.setAttribute('color-interpolation-filters', 'sRGB');
        this.blur = svgElement('feGaussianBlur');
        this.definition.append(this.blur);
        this.element.append(this.definition);
        this.reference = `url(#${id})`;
    }

    // 今のコマの図の範囲と、変数で決まるぼかしの強さに合わせる。範囲の外は描かれない
    fit(bounds: Rect): void {
        const region = { x: bounds.x - MARGIN, y: bounds.y - MARGIN, width: bounds.width + MARGIN * 2, height: bounds.height + MARGIN * 2 };
        for (const name of ['x', 'y', 'width', 'height'] as const) this.write(this.definition, name, String(Math.round(region[name])));
        this.applyRadius();
        // 線を組み立てたあと (強さを読むと組み立てが済む) に参照を付ける。線と同時に付けると、WebKit は初めの描画でその線を描かない
        this.refer();
    }

    // 図の 1px を何画素で描くかが変わったら呼ぶ。線を組み立てる前なら、覚えておくだけにする
    follow(pixels: number): void {
        this.pixels = pixels;
        if (this.radius !== null) this.refer();
    }

    fade(ms: number): void {
        const started = performance.now();
        this.stop();
        this.timer = setInterval(() => {
            const passed = Math.min(1, (performance.now() - started) / ms);
            this.strength = Math.round((1 - passed) * FADE_STEPS) / FADE_STEPS;
            this.applyRadius();
            if (passed === 1) this.stop();
        }, ms / FADE_STEPS);
    }

    remove(): void {
        this.stop();
        this.holder.style.removeProperty(REFERENCE);
        this.element.remove();
    }

    private stop(): void {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
    }

    // 変数の値は、長さとして読める線の太さを通して px で受け取る (em などの単位や計算式でも書けるように)
    private applyRadius(): void {
        this.radius = Number.parseFloat(getComputedStyle(this.blur).strokeWidth) || 0;
        this.write(this.blur, 'stdDeviation', String(this.radius * this.strength));
    }

    private refer(): void {
        const wanted = (this.radius ?? 0) * this.pixels < LEAST ? '' : this.reference;
        if (this.holder.style.getPropertyValue(REFERENCE) === wanted) return;
        if (wanted === '') this.holder.style.removeProperty(REFERENCE);
        else this.holder.style.setProperty(REFERENCE, wanted);
    }

    private write(element: SVGElement, name: string, value: string): void {
        if (element.getAttribute(name) !== value) element.setAttribute(name, value);
    }
}
