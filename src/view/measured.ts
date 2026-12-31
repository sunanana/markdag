// 線をつなぐ高さと、線がよける場所を決めるために、描いたあとの DOM から読む値。
// 題の 1 行目の場所 (ノードの箱の中) と、枠のラベルの幅。読むだけで、箱の中身は変えない
import type { MeasuredTitle } from '../layout/layout';
import { contentParts, stackedLineOf } from './tag-line';

export interface TitleTarget {
    id: number;
    box: HTMLElement;
    // 詳細をノードの中に開いているか
    open: boolean;
    // CSS の動きで、字の場所が読む時刻ごとに変わるか
    isMoving: boolean;
}

// 既定の書体の行の高さで、1 行だけのノードの高さ。このときの題の場所は、測らなくても配置の側の既定と同じになる
const ROW_HEIGHT = 20;
// 行の高さと違う高さになりうるもの。中には入らず、1 つの矩形として見る
const REPLACED = 'img, svg, input, button, video, canvas, .katex';
// 題の右に並ぶ別の部品。線がこの上を通らないように、題の右端に含める
const BESIDE_TITLE = ':scope > :is(.mdag-labels, .mdag-tags, .mdag-note-mark)';
// 題の右の部品が、線の高さを横切るとみなす幅
const LINE_REACH = 2;

// ブラウザごとの小さな差で線の道筋が変わらないように丸める
const toHalf = (value: number): number => Math.round(value * 2) / 2;

interface FirstLine {
    top: number;
    bottom: number;
    right: number;
    // 行の高さより高いもの (数式、画像) が入っているか
    isTall: boolean;
}

// 文字の矩形と置き換え要素の矩形を、先頭から順に。until に当たる要素に着いたらやめる。段落などの箱は、幅が詳細の幅になるので数えない
function rectsInOrder(roots: readonly Element[], until: (element: Element) => boolean): Array<{ rect: DOMRect; isReplaced: boolean }> {
    const found: Array<{ rect: DOMRect; isReplaced: boolean }> = [];
    const visit = (parent: Element): boolean => {
        for (const child of parent.childNodes) {
            if (child instanceof Text) {
                if (child.data.trim() === '') continue;
                const range = document.createRange();
                range.selectNodeContents(child);
                for (const rect of range.getClientRects()) found.push({ rect, isReplaced: false });
            } else if (child instanceof Element) {
                if (until(child)) return false;
                if (child.matches(REPLACED)) found.push({ rect: child.getBoundingClientRect(), isReplaced: true });
                else if (!visit(child)) return false;
            }
        }
        return true;
    };
    roots.every(visit);
    return found.filter(({ rect }) => rect.width > 0 && rect.height > 0);
}

// 1 行目に並ぶものを 1 つの矩形にまとめる。行より高いものがあれば、行をその高さまで広げてから続ける。rowHeight が Infinity なら、先頭の字の高さを行とみなす
function firstLineOf(roots: readonly Element[], rowHeight: number, until: (element: Element) => boolean): FirstLine | null {
    const rects = rectsInOrder(roots, until);
    const [first] = rects;
    if (!first) return null;
    const line = { top: first.rect.top, bottom: first.rect.top + Math.min(first.rect.height, rowHeight), right: first.rect.right, isTall: false };
    for (const { rect, isReplaced } of rects) {
        const shared = Math.min(line.bottom, rect.bottom) - Math.max(line.top, rect.top);
        if (shared <= Math.min(rect.height, line.bottom - line.top) / 2) continue;
        line.top = Math.min(line.top, rect.top);
        line.bottom = Math.max(line.bottom, rect.bottom);
        line.right = Math.max(line.right, rect.right);
        if (isReplaced && rect.height > rowHeight) line.isTall = true;
    }
    return line;
}

// 字の場所と大きさを変えないプロパティ (getKeyframes の書き方の名前)
const PAINT_ONLY = /^(opacity|visibility|filter|fill|stroke|(box|text)Shadow|(.*C|c)olor)$/;
const KEYFRAME_FIELDS = new Set(['offset', 'computedOffset', 'easing', 'composite']);

// 色や濃さだけを変える動きか。動いている間に字の場所を読んでも、値が変わらない
export const isPaintOnly = (effect: KeyframeEffect): boolean =>
    effect.getKeyframes().every((frame) => Object.keys(frame).every((name) => KEYFRAME_FIELDS.has(name) || PAINT_ONLY.test(name)));

// 行の高さ (px)。数で決まっていない (normal) か、読めなければ null
export function rowHeightOf(element: Element): number | null {
    const height = parseFloat(getComputedStyle(element).lineHeight);
    return height > 0 ? height : null;
}

function titleOf({ box, open, isMoving }: TitleTarget, usualRow: () => number | null): MeasuredTitle | null {
    const whole = box.querySelector(':scope > .mdag-content');
    if (!(whole instanceof HTMLElement) || box.offsetWidth === 0) return null;
    // 題の下に縦に並べたタグの行。題が 1 行なら、行の上の端が題の行の高さになる
    const line = stackedLineOf(box);
    const content = (line === null && !whole.hasChildNodes() ? contentParts(box)[1] : null) ?? whole;
    const isOneRow = line === null ? box.offsetHeight === ROW_HEIGHT : line.offsetTop === ROW_HEIGHT && content.hasChildNodes();
    if (!open && isOneRow && usualRow() === ROW_HEIGHT) return null;
    const row = rowHeightOf(content);
    // 字の矩形は動きの途中の場所を返すので、動きの入らない箱の場所から決める
    if (isMoving) return { middle: toHalf(content.offsetTop + (row ?? ROW_HEIGHT) / 2), right: toHalf(box.offsetWidth), open };

    const bounds = box.getBoundingClientRect();
    // 図の拡大と縮小の分。字の矩形は画面の px で返るので、図の px に戻す
    const scale = bounds.width / box.offsetWidth;
    if (!(scale > 0)) return null;
    // タグの行が題の下に見えている箱では、続きは題ではない
    const title = firstLineOf(line === null ? contentParts(box) : [content], (row ?? Infinity) * scale, (element) => element === line || element.classList.contains('mdag-details'));
    // 題がないとき、代わりに 1 行目になるもの
    const stand = title === null ? (line ?? box.querySelector('.mdag-details')) : null;
    let middle = (content.getBoundingClientRect().top - bounds.top) / scale + (row ?? ROW_HEIGHT) / 2;
    if (title && (title.isTall || row === null)) {
        // 大きさの決まった枠で切り取った画像の矩形は、見えない所まで含む。箱の外は数えない
        const [top, bottom] = [Math.max(title.top, bounds.top), Math.min(title.bottom, bounds.bottom)];
        middle = ((top + bottom) / 2 - bounds.top) / scale;
    }
    if (stand) {
        const padding = parseFloat(getComputedStyle(stand).paddingTop);
        middle = (stand.getBoundingClientRect().top - bounds.top) / scale + padding + (rowHeightOf(stand) ?? ROW_HEIGHT) / 2;
    }
    if (!open) return { middle: toHalf(middle), right: toHalf(box.offsetWidth), open };

    const first = title ?? (stand && firstLineOf([stand], (rowHeightOf(stand) ?? Infinity) * scale, () => false));
    let right = first ? (first.right - bounds.left) / scale : box.offsetWidth;
    for (const part of box.querySelectorAll(BESIDE_TITLE)) {
        const rect = part.getBoundingClientRect();
        const [top, bottom] = [(rect.top - bounds.top) / scale, (rect.bottom - bounds.top) / scale];
        if (rect.width > 0 && top <= middle + LINE_REACH && bottom >= middle - LINE_REACH) right = Math.max(right, (rect.right - bounds.left) / scale);
    }
    return { middle: toHalf(middle), right: toHalf(right), open };
}

// 題の 1 行目の場所を、ノードの番号ごとに返す。既定と同じになるノードと、描かれていないノードは入れない。
// usualRow は、図の書体の行の高さ (rowHeightOf)。既定の高さなら、1 行だけのノードを測らずに済ませる
export function measureTitles(targets: Iterable<TitleTarget>, usualRow: () => number | null): Map<number, MeasuredTitle> {
    const titles = new Map<number, MeasuredTitle>();
    for (const target of targets) {
        const title = titleOf(target, usualRow);
        if (title) titles.set(target.id, title);
    }
    return titles;
}

interface LabelEntry {
    key: string;
    width: number;
    // 描いた直後の幅には、ほかの書体で描く字の分が入っていないことがあるので、次のコマで 1 回だけ測り直す
    isFresh: boolean;
}

// 枠のラベルの幅の控え。同じ文字とロゴなら測り直さない
export class LabelWidths {
    private entries = new Map<number, LabelEntry>();

    // labels は、グループの番号と、幅を決めるもの (文字、ロゴ) の組。measure は書き込みを伴ってよい。
    // 幅が 0 の控えは使わない (図が隠れている間は、どの文字も 0 と測れる)
    widthsOf(labels: Iterable<readonly [group: number, key: string]>, measure: (group: number) => number): Map<number, number> {
        const next = new Map<number, LabelEntry>();
        for (const [group, key] of labels) {
            const known = this.entries.get(group);
            next.set(group, known?.key === key && known.width > 0 ? known : { key, width: toHalf(measure(group)), isFresh: true });
        }
        this.entries = next;
        return new Map([...next].map(([group, { width }]) => [group, width]));
    }

    // 測り直しを待っているものがあるか
    get hasFresh(): boolean {
        return [...this.entries.values()].some(({ isFresh }) => isFresh);
    }

    // 待っているものを測り直し、どれかの幅が変わったかを返す
    settle(measure: (group: number) => number): boolean {
        let isChanged = false;
        for (const [group, entry] of this.entries) {
            if (!entry.isFresh) continue;
            const width = toHalf(measure(group));
            isChanged ||= width !== entry.width;
            this.entries.set(group, { ...entry, width, isFresh: false });
        }
        return isChanged;
    }

    // 書体やロゴが届いて幅が変わりうるとき。groups を省くと全部
    refresh(groups?: Iterable<number>): void {
        for (const group of groups ?? [...this.entries.keys()]) {
            const entry = this.entries.get(group);
            if (entry) this.entries.set(group, { ...entry, isFresh: true });
        }
    }

    clear(): void {
        this.entries.clear();
    }
}
