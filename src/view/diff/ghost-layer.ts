// 残像の要素を持つ層。ノードの層のすぐ下に置き、差分がなくなったら層ごと外す。
// 要素はノードと同じ組み立てにして、同じスタイルで同じ大きさになるようにする。押せず、フォーカスが来ず、読み上げもしない (inert)。
// ドキュメントのノードではないので番号 (data-id) を持たせず、アプリのフックも呼ばない
import type { GraphModel } from '../../model/model';
import type { NodeTag } from '../../parse/document';
import { wrapEmoji } from '../emoji';
import { groupBands, groupLabels } from '../group-parts';
import { redrawIconMark } from '../icon-mark';
import { nodeIconRefs, type IconRenderContext } from '../icons';
import { placeAfter } from '../svg';
import { arrangeContent, contentParts, fillTagLine } from '../tag-line';
import { planWithout, type Ghost, type GhostPlan } from './ghosts';
import { staticContent } from './static-content';

interface GhostElements {
    element: HTMLElement;
    box: HTMLElement;
}

export interface GhostLayerOptions {
    // 前のドキュメントのモデルと、そのロゴを引く文脈
    model: GraphModel;
    icons: IconRenderContext;
    // 要素を作ったときに、詳細とタグの見せ方の印を付ける
    applyModes: (ghost: Ghost, element: HTMLElement) => void;
    // タグを題の下に縦に並べる図か。残像も、今の図の向きで並べる
    stacksTags: boolean;
    // 箱の大きさの監視を始める、やめる
    observe: (box: HTMLElement) => void;
    unobserve: (box: HTMLElement) => void;
    // 中の画像が届いたか、読めなかった
    onImage: () => void;
}

export class GhostLayer {
    readonly element: HTMLDivElement;
    private readonly elements = new Map<number, GhostElements>();
    private readonly ids = new WeakMap<Element, number>();
    private shownIds: ReadonlySet<number> = new Set();
    // 薄れ始めたときに出ていた残像。薄れ始めるまでは null
    private fadingIds: ReadonlySet<number> | null = null;
    // 配置に使う並び。開いた枝にあるのに出さない残像を除いたもの
    private placedPlan: GhostPlan;

    constructor(
        readonly plan: GhostPlan,
        private readonly options: GhostLayerOptions,
    ) {
        this.placedPlan = plan;
        this.element = document.createElement('div');
        this.element.className = 'mdag-diff-ghosts';
        this.element.inert = true;
        this.element.dataset.diffOnly = '';
        for (const type of ['load', 'error']) {
            this.element.addEventListener(
                type,
                (event) => {
                    if (event.target instanceof HTMLImageElement) this.options.onImage();
                },
                { capture: true },
            );
        }
    }

    // 図に出している残像
    get shown(): ReadonlySet<number> {
        return this.shownIds;
    }

    get placed(): GhostPlan {
        return this.placedPlan;
    }

    // 薄れ始めた。このあと枝を開いても、いま出ていない残像は出さない
    fade(): void {
        this.fadingIds = this.shownIds;
    }

    // 図に出す残像を替える。open は、今の開閉で場所が図に出ているもの。要素は初めて出すときに作り、隠したあとも残す。
    // 並びはドキュメントの順
    show(open: ReadonlySet<number>): void {
        const { fadingIds } = this;
        const shown = fadingIds === null ? open : new Set([...open].filter((id) => fadingIds.has(id)));
        this.shownIds = shown;
        this.placedPlan = planWithout(this.plan, new Set([...open].filter((id) => !shown.has(id))));
        let previous: Element | null = null;
        for (const ghost of this.plan.ghosts.values()) {
            const isShown = shown.has(ghost.id);
            const known = this.elements.get(ghost.id);
            if (!known && !isShown) continue;
            const { element } = known ?? this.create(ghost);
            element.style.display = isShown ? '' : 'none';
            placeAfter(this.element, previous, element);
            previous = element;
        }
    }

    elementOf(id: number): HTMLElement | undefined {
        return this.elements.get(id)?.element;
    }

    boxOf(id: number): HTMLElement | undefined {
        return this.elements.get(id)?.box;
    }

    // 残像の要素の番号
    idOf(element: Element): number | undefined {
        return this.ids.get(element);
    }

    refreshModes(): void {
        for (const ghost of this.plan.ghosts.values()) {
            const element = this.elementOf(ghost.id);
            if (element) this.options.applyModes(ghost, element);
        }
    }

    // 遅れて届いた ref のロゴを使う残像を、今の絵で描き直す
    redrawLogo(ref: string): void {
        for (const ghost of this.plan.ghosts.values()) {
            const { element, box } = this.elements.get(ghost.id) ?? {};
            if (!element || !box || ghost.kind === 'moved' || !nodeIconRefs(ghost.node, this.tagsOf(ghost), this.options.model).has(ref)) continue;
            for (const content of contentParts(box)) this.drawLogos(content);
            const line = element.querySelector<HTMLElement>('.mdag-tags');
            if (line) this.fillTags(line, ghost);
        }
    }

    remove(): void {
        for (const { box } of this.elements.values()) this.options.unobserve(box);
        this.element.remove();
    }

    private create(ghost: Ghost): GhostElements {
        const { node, kind } = ghost;
        const element = document.createElement('div');
        element.className = 'mdag-node mdag-diff-ghost';
        element.dataset.diff = kind;
        element.dataset.depth = String(node.depth);
        const outer = document.createElement('div');
        outer.className = 'mdag-outer';
        const box = document.createElement('div');
        box.className = 'mdag-box';
        const content = document.createElement('div');
        content.className = 'mdag-content';
        if (kind === 'moved') content.textContent = `↪ ${node.refText}`;
        else {
            // 大きさに効く印は、消える前のノードと同じものを付ける
            if (node.milestone) element.dataset.milestone = '';
            if (node.task) element.dataset.task = node.task.state;
            content.append(staticContent(node.html));
            this.drawLogos(content);
            wrapEmoji(content);
        }
        box.append(content);
        if (kind === 'removed') this.addParts(ghost, box);
        outer.append(box);
        element.append(outer);
        this.options.applyModes(ghost, element);
        const found = { element, box };
        this.elements.set(ghost.id, found);
        this.ids.set(element, ghost.id);
        this.options.observe(box);
        return found;
    }

    // 色帯、グループの名前、タグ。出すかどうかは、ノードと同じく見せ方の印で CSS が決める
    private addParts(ghost: Ghost, box: HTMLElement): void {
        const bands = groupBands(this.options.model, ghost.node.id);
        if (bands) box.prepend(bands);
        const labels = groupLabels(this.options.model, ghost.node.id);
        if (labels) {
            wrapEmoji(labels);
            box.append(labels);
        }
        if (this.tagsOf(ghost).length === 0) return;
        const line = document.createElement('span');
        line.className = 'mdag-tags';
        this.fillTags(line, ghost);
        box.append(line);
        arrangeContent(box, this.options.stacksTags);
    }

    private tagsOf({ node }: Ghost): NodeTag[] {
        return this.options.model.tagsOf.get(node.id) ?? [];
    }

    private fillTags(line: HTMLElement, ghost: Ghost): void {
        fillTagLine(line, this.tagsOf(ghost), this.options.model.tagKeys, this.options.icons, { isStacked: this.options.stacksTags, isEditing: false });
        // 本文のリンクと同じく、行き先を外して残す
        for (const link of line.querySelectorAll('a')) for (const name of ['href', 'title']) link.removeAttribute(name);
        wrapEmoji(line);
    }

    private drawLogos(content: HTMLElement): void {
        for (const mark of content.querySelectorAll<HTMLElement>('.mdag-icon[data-icon]')) redrawIconMark(mark, this.options.icons);
    }
}
