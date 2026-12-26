// 見えている閉じた枝に重ねる「中に N 件」の札。枝ごとの件数を受け取って札をそろえ、押されたら、その枝の中の最初の一致を知らせる。
// 札は枝ごとに使い回し、中身だけを書き換える (押している途中に文書が変わって作り直すと、click が届かない)。
// 図を小さくしてノードの名前が読めない間は、札だけが大きく見えないように、件数だけの丸にする
import type { SearchPort } from '../view/search-port';
import type { MarkdagView } from '../view/view';
import type { HitKey, InsideCount } from './find';
import { READABLE_SIZE } from './place';

interface InsideLabel {
    element: HTMLButtonElement;
    count: number;
    // 押したときに移る先
    first: HitKey;
    detach: () => void;
}

// 図の倍率を掛ける前の、文字の大きさ (px)
export const fontSizeOf = (element: Element): number => Number.parseFloat(getComputedStyle(element).fontSize);

export class InsideLabels {
    private readonly labels = new Map<number, InsideLabel>();
    // 重ね置きの層を、この札のために作ったか
    private madeLayer = false;
    private countOnly = false;
    // ノードの名前のふつうの文字の大きさ。ズームの毎コマ読み直さないように、札をそろえるまで覚えておく
    private fontSize: number | null = null;

    constructor(
        private readonly view: MarkdagView,
        private readonly port: SearchPort,
        private readonly onPick: (key: HitKey) => void,
        // ノードに出ているほかの部品の、箱の辺からいちばん外の端まで (図の要素の中の px)。札はその外に置く
        private readonly reach: (id: number) => number = () => 0,
    ) {}

    sync(counts: readonly InsideCount[]): void {
        const wanted = new Set(counts.map(({ branch }) => branch));
        for (const [branch, { detach }] of this.labels) {
            if (wanted.has(branch)) continue;
            detach();
            this.labels.delete(branch);
        }
        if (counts.length === 0) return;
        this.fontSize = null;
        this.countOnly = this.isTiny();
        for (const inside of counts) {
            const label = this.labels.get(inside.branch);
            if (!label) {
                this.add(inside);
                continue;
            }
            label.first = inside.first;
            label.count = inside.count;
            this.write(label);
        }
    }

    // 倍率が変わったとき。ズームの毎コマ呼ばれるので、札の形が替わるときだけ書き換える
    rescale(): void {
        if (this.labels.size === 0 || this.isTiny() === this.countOnly) return;
        this.countOnly = !this.countOnly;
        for (const label of this.labels.values()) this.write(label);
    }

    // その要素のある札を押したときに移る先。札の中でなければ null
    keyAt(target: EventTarget | null): HitKey | null {
        return [...this.labels.values()].find(({ element }) => target instanceof Node && element.contains(target))?.first ?? null;
    }

    // 全部外し、自分のために作った重ね置きの層も外す
    clear(): void {
        this.sync([]);
        if (this.madeLayer) this.port.dropOverlayLayer();
        this.madeLayer = false;
    }

    // 拡大しても読めるようにならない等倍以上では、名前の文字が小さい文書でも元の札のままにする
    private isTiny(): boolean {
        const { k } = this.view.getTransform();
        return k < 1 && (this.fontSize ??= fontSizeOf(this.port.root)) * k < READABLE_SIZE;
    }

    private write({ element, count }: Pick<InsideLabel, 'element' | 'count'>): void {
        const label = `中に ${count} 件`;
        const text = this.countOnly ? String(count) : label;
        if (element.textContent !== text) element.textContent = text;
        element.toggleAttribute('data-count-only', this.countOnly);
        if (this.countOnly) element.style.setProperty('--mdag-search-digits', String(text.length));
        element.setAttribute('aria-label', label);
        element.title = `${label}。押すと、この枝の中の最初の一致へ移る`;
    }

    private add({ branch, count, first }: InsideCount): void {
        if (this.port.root.querySelector(':scope > .mdag-overlays') === null) this.madeLayer = true;
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'mdag-search-inside';
        // 重ねるときに大きさを測るので、先に中身を入れる
        this.write({ element, count });
        // 入力欄のフォーカスを動かさない
        element.addEventListener('mousedown', (event) => event.preventDefault());
        element.addEventListener('click', () => this.onPick(label.first));
        const { view, port, reach } = this;
        // 置き方と間隔は、向き、倍率、ほかの部品で変わるので、置き直すたびに読ませる
        const detach = view.attachOverlay(element, {
            target: { node: branch },
            get place() {
                return view.nodeDirection(branch) === 'TB' ? 'bottom' : 'right';
            },
            get gap() {
                return Math.max(port.foldGap(branch), reach(branch) + 2);
            },
        });
        const label: InsideLabel = { element, count, first, detach };
        this.labels.set(branch, label);
    }
}
