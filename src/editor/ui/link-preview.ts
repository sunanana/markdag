// 線を引くドラッグと合流させるドラッグの途中に出す、引く線。始点のそれぞれから 1 点へ集まる線と、その点の印を描く。
// 入れ物は図の領域と同じ位置と大きさの層に置き、座標はその層の左上から測る。押下は受けない (ポインタの下のノードを隠さない)。
// 線の形と終わりの点は、図の線の決まりを知っている図の側が決める
import { SVG_NS } from './icons';

// 図の倍率が 1 のときの、線の太さと、終わりの点の印の半径 (px)
const LINE_WIDTH = 2;
const END_RADIUS = 3;

// 描く線の d と、集まる点。scale は図の倍率で、図の線と同じ割合で太らせる
export interface LinkDraft {
    paths: readonly string[];
    end: { x: number; y: number };
    scale: number;
}

export class LinkPreview {
    private readonly element: SVGSVGElement;
    private readonly end: SVGCircleElement;
    private lines: SVGPathElement[] = [];

    constructor(private readonly layer: HTMLElement) {
        this.element = document.createElementNS(SVG_NS, 'svg');
        this.element.setAttribute('class', 'mdag-editor-link-layer');
        this.element.setAttribute('aria-hidden', 'true');
        this.end = document.createElementNS(SVG_NS, 'circle');
        this.element.append(this.end);
    }

    // 線を引き直す
    show({ paths, end, scale }: LinkDraft): void {
        while (this.lines.length < paths.length) {
            const line = document.createElementNS(SVG_NS, 'path');
            line.setAttribute('class', 'mdag-editor-link-preview');
            this.element.insertBefore(line, this.end);
            this.lines.push(line);
        }
        for (const line of this.lines.splice(paths.length)) line.remove();
        for (const [index, line] of this.lines.entries()) {
            line.setAttribute('d', paths[index] ?? '');
            line.style.strokeWidth = String(LINE_WIDTH * scale);
        }
        this.end.setAttribute('cx', String(end.x));
        this.end.setAttribute('cy', String(end.y));
        this.end.setAttribute('r', String(END_RADIUS * scale));
        if (!this.element.isConnected) this.layer.append(this.element);
    }

    hide(): void {
        for (const line of this.lines) line.remove();
        this.lines = [];
        this.element.remove();
    }
}
