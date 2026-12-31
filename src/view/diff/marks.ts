// 差分を出している図の、ノードの印。変化の種類ごとに、描いたノードの要素に目印を付け、消えたものを差し込む。
// 付けたものを戻す関数もここが持ち、既読にしたとき、ノードを作り直さずに差分のない図に戻す。
// 前の原文から来た中身は、文字か、静的な形にした絵だけで組み立てる
import type { NodeDiff, VisibleDiff } from '../../diff/diff';
import type { GraphModel } from '../../model/model';
import type { OutlineNode } from '../../parse/document';
import { runAll } from '../../run-all';
import { groupsOfNode } from '../group-parts';
import { iconMark } from '../icon-mark';
import { canDrawLogo, IconSvgStore, nodeIconRefs, type IconRenderContext } from '../icons';
import { matchParts } from '../tag-line';
import { chipsOf, type Chip } from './chips';
import { type ContentMarks, goneContent, keepContent, markContent } from './content';
import { addClass, DELETED, deletedSpan, FRAMED, GONE, goneSpace, insertBefore, KEPT, NEW_LOGO, type Undo, wrapText } from './dom-marks';
import type { CanDrawIcon, ViewDiff } from './prepare';
import { staticContent } from './static-content';
import { markTags } from './tag-marks';

export interface NodeMarkSource {
    // 図に残っている変化 (薄れている間も引ける)
    changeOf: (id: number) => NodeDiff | undefined;
    // 出しているか。薄れている間は false で、新しい印を付けない
    isShown: () => boolean;
    // 後のドキュメントのロゴを引く文脈
    icons: () => IconRenderContext | null;
    // 図の置き場にある SVG (set:name)
    svgOf: (ref: string) => string | null | undefined;
}

// 前のドキュメントのロゴを引く文脈。相対パスの絵は、前のドキュメントと一緒に渡されたものだけを使う
// (図の置き場にあるのは今の中身なので、前の絵とは限らない)
function baseIconContext({ base }: ViewDiff, svgOf: (ref: string) => string | null | undefined): IconRenderContext {
    const given = new IconSvgStore();
    for (const [ref, svg] of Object.entries(base.logos)) given.set(ref, svg);
    return { icons: base.model.icons, svgOf: (ref) => (ref.includes(':') ? svgOf(ref) : given.get(ref)) };
}

export class NodeMarks {
    // 前のドキュメントのロゴを引く文脈
    readonly baseIcons: IconRenderContext;
    private readonly undos: Undo[] = [];
    // 差分を出している間だけ、薄く表示するのをやめた要素
    private readonly dimmed = new Set<HTMLElement>();
    // ロゴの絵が届くか文字に戻ると付け直す印を、場所 (ノードの要素、吹き出しの中身、タグの行) ごとに外すもの
    private readonly areas = new Map<HTMLElement, Undo>();
    private readonly chips = new Map<number, { box: HTMLElement; element: HTMLElement; shown: Chip[] }>();

    constructor(
        private readonly diff: ViewDiff,
        private readonly model: GraphModel,
        private readonly source: NodeMarkSource,
    ) {
        this.baseIcons = baseIconContext(diff, source.svgOf);
    }

    // 図の置き場にある今の絵で、前か後のドキュメントのロゴを描けるか
    readonly canDraw: CanDrawIcon = (name, side) => canDrawLogo(name, side === 'base' ? this.baseIcons : this.source.icons());

    // 既読にしたときに戻すものを足す
    onEnd(undo: Undo): void {
        this.undos.push(undo);
    }

    // 薄れ始めた。薄く表示するのをやめていたノードは、印と一緒に元の薄さへ戻っていく
    fade(): void {
        for (const element of this.dimmed) element.dataset.dimmed = '';
        this.dimmed.clear();
    }

    // ノードの目印と、絵の変わったロゴの目印。ロゴだけが変わったノードは、絵のあるなしで図に出る変化が替わるので、呼ぶたびに付け直す
    // parts は、内容の要素 (題と続きに分けたノードでは 2 つ)
    node(id: number, element: HTMLElement, parts: readonly HTMLElement[]): void {
        this.clear(element);
        const change = this.source.changeOf(id);
        if (!change) return;
        const undos: Undo[] = [];
        const mark = (name: string, value: string): void => {
            element.dataset[name] = value;
            undos.push(() => delete element.dataset[name]);
        };
        mark('diff', change.status);
        if (!change.counted) mark('diffPlain', '');
        if (change.milestone?.to) mark('diffMilestone', 'added');
        // 薄く表示するタスクでも、変わったものは元の濃さで見せる
        if (element.dataset.dimmed !== undefined) {
            delete element.dataset.dimmed;
            this.dimmed.add(element);
            undos.push(() => {
                if (this.dimmed.delete(element)) element.dataset.dimmed = '';
            });
        }
        const logos = parts.flatMap((part) => [...part.querySelectorAll<HTMLElement>('.mdag-icon')]);
        undos.push(keepRedefined(logos.filter((logo) => logo.closest('.mdag-details') === null), change, 'node'));
        undos.push(keepRedefined(logos.filter((logo) => logo.closest('.mdag-details') !== null), change, 'details'));
        this.areas.set(element, () => runAll(undos));
    }

    // 吹き出しの詳細の、絵の変わったロゴの目印。ノードと同じく、呼ぶたびに付け直す
    popoverLogos(id: number, body: HTMLElement): void {
        this.clear(body);
        const change = this.source.changeOf(id);
        if (change && this.source.isShown()) this.areas.set(body, keepRedefined(body.querySelectorAll<HTMLElement>('.mdag-icon'), change, 'details'));
    }

    // 見出し、詳細、タスクの記号の印。返すのは、印のために外してある元の要素 (中身の全体にかける処理を、これにもかける)。
    // 飾りとリンク先だけの変更は、印を付けずに、ぼかさないで残す
    content(node: OutlineNode, content: HTMLElement): HTMLElement[] {
        const change = this.source.changeOf(node.id);
        if (!change) return [];
        const marks: ContentMarks[] = [];
        if (change.content) marks.push(markContent([content], change.content, { isHeading: true, drawIcon: this.drawIcon }));
        if (change.details && !change.details.format) {
            const quotes = [...content.querySelectorAll<HTMLElement>(':scope > .mdag-details')];
            if (node.details !== null) marks.push(markContent(quotes, change.details.content, { isHeading: false, drawIcon: this.drawIcon }));
            else {
                // 詳細を丸ごと消した。前の詳細を、詳細を開いて見せる図でだけ見える要素にして、最後に置く
                const quote = this.goneDetails(change.details, `mdag-details ${GONE}`);
                content.append(quote);
                marks.push({ undo: () => quote.remove(), held: [] });
            }
        }
        if (change.format) this.onEnd(keepContent([content], true));
        if (change.details?.format) this.onEnd(keepContent([...content.querySelectorAll<HTMLElement>(':scope > .mdag-details')], false));
        for (const { undo } of marks) this.onEnd(undo);
        if (change.task) this.task(node, content, change);
        return marks.flatMap(({ held }) => held);
    }

    // 外したマイルストーンの ◆。今のマイルストーンの ◆ と同じく、タスクの記号より前で、名前と同じ行 (名前を包む段落があれば、その中) に置く
    milestone(id: number, content: HTMLElement): void {
        const milestone = this.source.changeOf(id)?.milestone;
        if (!milestone || milestone.to) return;
        const line = content.querySelector(NAME_PARAGRAPH) ?? content;
        this.onEnd(insertBefore(line, deletedSpan('◆ '), line.firstChild));
    }

    // 色帯。外れたグループは、前の色の枠だけの帯にして、今の帯の後ろに置く
    bands(id: number, box: HTMLElement): void {
        const { base, effective } = this.groupChange(id);
        if (!effective) return;
        const known = box.querySelector<HTMLElement>(':scope > .mdag-bands');
        const colored = groupsOfNode(this.model, id).filter(({ color }) => color !== null);
        for (const [index, group] of colored.entries()) {
            const band = known?.children[index];
            if (band && effective.added.includes(group.id)) this.onEnd(addClass(band, FRAMED));
        }
        const gone = base.filter(({ id, color }) => color !== null && effective.removed.includes(id));
        if (gone.length === 0) return;
        const bands = known ?? document.createElement('span');
        if (known === null) {
            bands.className = 'mdag-bands';
            bands.dataset.diffOnly = '';
            box.prepend(bands);
            this.onEnd(() => bands.remove());
        }
        for (const { color, label } of gone) {
            const band = document.createElement('i');
            band.className = GONE;
            band.dataset.diffOnly = '';
            band.style.borderColor = color ?? '';
            band.title = label;
            bands.append(band);
            this.onEnd(() => band.remove());
        }
    }

    // 色のないグループの名前 (絵文字を包む前に付ける)
    labels(id: number, box: HTMLElement): void {
        const { base, effective } = this.groupChange(id);
        if (!effective) return;
        const known = box.querySelector<HTMLElement>(':scope > .mdag-labels');
        const text = known?.firstChild;
        if (text instanceof Text) {
            let end = text.length;
            for (const group of groupsOfNode(this.model, id).filter(({ color }) => color === null).reverse()) {
                const start = end - `%${group.label}`.length;
                if (effective.added.includes(group.id)) this.onEnd(wrapText(text, start, end));
                end = start - 1;
            }
        }
        const gone = base.filter(({ id, color }) => color === null && effective.removed.includes(id));
        if (gone.length === 0) return;
        const labels = known ?? document.createElement('span');
        if (known === null) {
            labels.className = 'mdag-labels';
            labels.dataset.diffOnly = '';
            box.append(labels);
            this.onEnd(() => labels.remove());
        }
        for (const { label } of gone) {
            if (labels.hasChildNodes()) this.onEnd(insertBefore(labels, goneSpace(), null));
            this.onEnd(insertBefore(labels, deletedSpan(`%${label}`), null));
        }
    }

    // 描き直したばかりのタグの行 (ノードの中か、吹き出しの中) に印を付ける。前に付けた印は、描き直しで要素ごとなくなっているか、
    // 描き直す前に外してある (wasMarked は、外した印があったか)。薄れている間は、それまで印のあった行だけに付け直す
    tags(line: HTMLElement, id: number, wasMarked = this.areas.delete(line)): void {
        const change = this.source.changeOf(id);
        if (!change || change.baseId === null || !(wasMarked || this.source.isShown())) return;
        const icons = change.icons?.find(({ surface }) => surface === 'tags');
        if (!change.tags && !icons) return;
        const { model } = this.diff.base;
        const base = { tags: model.tagsOf.get(change.baseId) ?? [], tagKeys: model.tagKeys, context: this.baseIcons };
        const next = { tags: this.model.tagsOf.get(id) ?? [], tagKeys: this.model.tagKeys, context: this.source.icons() };
        this.areas.set(line, markTags(line, base, next, change.tags ?? [], icons?.redefined ?? []));
    }

    // その場所の、付け直す印を外す。返すのは、印があったか
    clear(area: HTMLElement): boolean {
        const undo = this.areas.get(area);
        this.areas.delete(area);
        undo?.();
        return undo !== undefined;
    }

    // 吹き出しの詳細の、文字の印。詳細を丸ごと消したノードでは、前の詳細を消えた文字で置く。
    // 戻す関数を返し、詳細の文字の変わっていないノードと、薄れている間は null
    popover(body: HTMLElement, { id, details: kept }: OutlineNode): Undo | null {
        const details = this.source.changeOf(id)?.details;
        if (!details || details.format || !this.source.isShown()) return null;
        if (kept !== null) return markContent([body], details.content, { isHeading: false, drawIcon: this.drawIcon }).undo;
        const quote = this.goneDetails(details, GONE);
        body.append(quote);
        return () => quote.remove();
    }

    // 箱の終わりの短い文字を、今の開閉と見せ方に合わせる。返すのは、中に隠れた件数を出している、閉じた枝の親。
    // 薄れている間は、出ていたものを減らすだけにする
    showChips(seen: VisibleDiff, boxes: ReadonlyMap<number, HTMLElement>): Set<number> {
        const hidden = new Map(seen.nodes.map((node) => [node.id, node.hidden]));
        const closed = new Map(seen.closed.map((count) => [count.id, count]));
        const parents = new Set<number>();
        for (const [id, box] of boxes) {
            const known = this.chips.get(id);
            const wanted = chipsOf(hidden.has(id) ? this.source.changeOf(id) : undefined, hidden.get(id) ?? [], closed.get(id));
            const isKnown = ({ kind, text }: Chip): boolean => known?.shown.some((chip) => chip.kind === kind && chip.text === text) ?? false;
            const chips = this.source.isShown() ? wanted : wanted.filter(isKnown);
            if (chips.some(({ kind }) => kind === 'closed')) parents.add(id);
            if (chips.length === (known?.shown.length ?? 0) && chips.every(isKnown)) continue;
            if (chips.length === 0) {
                known?.element.remove();
                matchParts(box);
                this.chips.delete(id);
                continue;
            }
            const element = known?.element ?? document.createElement('span');
            element.className = 'mdag-diff-chips';
            element.dataset.diffOnly = '';
            element.replaceChildren(...chips.map(chipElement));
            if (!known) box.append(element);
            matchParts(box);
            this.chips.set(id, { box, element, shown: chips });
        }
        return parents;
    }

    // そのノードの消えた中身を描くのに、前のドキュメントの ref の絵を使うか
    usesLogo(id: number, ref: string): boolean {
        const baseId = this.source.changeOf(id)?.baseId;
        const node = baseId ? this.diff.base.parsed.nodes[baseId - 1] : undefined;
        return node !== undefined && nodeIconRefs(node, this.diff.base.model.tagsOf.get(node.id) ?? [], this.diff.base.model).has(ref);
    }

    // 印を全部外す
    end(): void {
        const undos = [...this.areas.values()];
        this.areas.clear();
        for (const { box, element } of this.chips.values()) {
            undos.push(() => {
                element.remove();
                matchParts(box);
            });
        }
        runAll([...undos, ...this.undos.splice(0).reverse()]);
        this.chips.clear();
    }

    private readonly drawIcon = (alias: string): Node => iconMark(alias, this.baseIcons);

    private goneDetails({ content }: NonNullable<NodeDiff['details']>, className: string): HTMLElement {
        const quote = document.createElement('div');
        quote.className = className;
        quote.dataset.diffOnly = '';
        quote.append(goneContent(content, this.drawIcon));
        return quote;
    }

    private groupChange(id: number): { base: ReturnType<typeof groupsOfNode>; effective: NonNullable<NodeDiff['groups']>['effective'] | null } {
        const change = this.source.changeOf(id);
        if (!change?.groups || change.baseId === null) return { base: [], effective: null };
        return { base: groupsOfNode(this.diff.base.model, change.baseId), effective: change.groups.effective };
    }

    private task(after: OutlineNode, content: HTMLElement, change: NodeDiff): void {
        const { task, baseId } = change;
        if (task?.to) {
            const { node, at } = leadOf(content, { number: true, gone: true });
            if (node instanceof SVGElement && node.localName === 'svg') {
                this.onEnd(addClass(node, FRAMED));
                // ほかの囲んだ絵と違い、ふくらむ動きを付ける
                node.setAttribute('data-diff-task', '');
                this.onEnd(() => node.removeAttribute('data-diff-task'));
            }
            const written = node instanceof Text ? /^\[.\]/.exec(node.data.slice(at)) : null;
            if (written && node instanceof Text) this.onEnd(wrapText(node, at, at + written[0].length, framedSpan()));
            return;
        }
        const html = baseId === null ? undefined : this.diff.base.parsed.nodes[baseId - 1]?.html;
        const found = html === undefined ? null : TASK_MARK.exec(html);
        if (!found) return;
        const [, icon, written] = found;
        const gone = deletedSpan(icon === undefined ? (written ?? '') : staticContent(icon), ' ');
        const { parent, node, at } = leadOf(content, { number: isNumbered(after, change), gone: false });
        const next = node instanceof Text && at > 0 ? node.splitText(at) : node;
        this.onEnd(insertBefore(parent, gone, next));
    }
}

// 空行のあるリストの項目の、名前を包む段落 (詳細を除いた最初の子)。タスクでは、状態の絵と文字を包む span の中にある
const NAME_PARAGRAPH = [
    ':scope > p:nth-child(1 of :not(.mdag-details, [data-diff-only]))',
    ':scope > .mdag-task-label:nth-child(1 of .mdag-task-label) > p:nth-child(1 of :not([data-diff-only]))',
].join(', ');

const redefinedOn = ({ icons }: NodeDiff, surface: 'node' | 'details'): readonly string[] => icons?.find((change) => change.surface === surface)?.redefined ?? [];

// 名前は同じで、絵か定義の変わったロゴを、増えたロゴと同じく元のまま残す。増えたロゴとして印の付いているものと、消えたロゴは、そのままにする
function keepRedefined(logos: Iterable<HTMLElement>, change: NodeDiff, surface: 'node' | 'details'): Undo {
    const redefined = redefinedOn(change, surface);
    const isKept = (logo: HTMLElement): boolean => redefined.includes(logo.dataset.icon ?? '') && !logo.classList.contains(NEW_LOGO) && logo.closest(`.${DELETED}, .${GONE}`) === null;
    const undos = [...logos].filter(isKept).map((logo) => addClass(logo, NEW_LOGO));
    return () => runAll(undos);
}

// 解析が中身の頭に書くタスクの記号。前に来るのは、1 行目を包む段落と、番号付きの項目の番号だけ。絵にならなかった記号は、文字のまま
const TASK_MARK = /^\s*(?:<p(?:\s[^>]*)?>\s*)?(?:\d+\.\s+)?(?:(<svg[\s>][\s\S]*?<\/svg>)|(\[.\]))/;

// 後のノードが、番号付きの項目か。番号は refText の頭にだけ入り、変化の label (1 行目の文字) には入らない
const isNumbered = ({ refText }: OutlineNode, { label }: NodeDiff): boolean => refText !== label && refText.replace(/^\d+\.\s*/, '') === label;

// 中身の頭の場所。段落に包まれていれば段落の中。number なら番号付きの項目の番号を、gone なら先に足した消えた中身を飛ばす。
// node が文字なら、at はその中での場所
function leadOf(content: HTMLElement, skips: { number: boolean; gone: boolean }): { parent: Node; node: Node | null; at: number } {
    const isSkipped = (node: Node): boolean => (node instanceof Text ? node.data.trim() === '' : skips.gone && node instanceof Element && node.hasAttribute('data-diff-only'));
    const drawnFrom = (start: Node | null): Node | null => {
        let node = start;
        while (node !== null && isSkipped(node)) node = node.nextSibling;
        return node;
    };
    const first = drawnFrom(content.firstChild);
    const parent = first instanceof HTMLParagraphElement ? first : content;
    const node = parent === content ? first : drawnFrom(parent.firstChild);
    // ぼかさないで残すために包んだ文字は、包みの中を見る
    const text = node instanceof HTMLSpanElement && node.classList.contains(KEPT) ? node.firstChild : node;
    if (!(text instanceof Text)) return { parent, node, at: 0 };
    const [lead] = (skips.number ? /^\s*(?:\d+\.(?:\s+|$))?/ : /^\s*/).exec(text.data) ?? [''];
    if (lead.length < text.length) return { parent: text.parentNode as Node, node: text, at: lead.length };
    return { parent, node: drawnFrom((node as Node).nextSibling), at: 0 };
}

function framedSpan(): HTMLSpanElement {
    const span = document.createElement('span');
    span.className = FRAMED;
    return span;
}

function chipElement({ kind, text }: Chip): HTMLElement {
    const chip = document.createElement('span');
    chip.className = 'mdag-diff-chip';
    chip.dataset.diffChip = kind;
    chip.textContent = text;
    return chip;
}
