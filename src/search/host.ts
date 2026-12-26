// 図の中の検索と、図に重ねた編集の層をつなぐ内側の口。層は検索への頼みごと (SearchLink) を受け取り、検索は層への問い合わせ (SearchHost) を引く。
// どちらも図ごとの入れ物から使うたびに引くので、付ける順番を問わず、検索を付けていない図では「検索は閉じている」と答える。
// 編集の層は公開の入口しか読めないので、外部と通信しない入口だけがここを出す。公開する型には出さない。
import type { Rect } from '../layout/layout';
import type { MarkdagView } from '../view/view';

// 検索を閉じたときに図に見えていた今の一致。frame は、同じグループの枠のうち描いた順で何番目か
/** @internal */
export type ClosedMatch = { node: number } | { group: string; frame: number };

/** @internal */
export interface SearchHost {
    // 開く前。opening は閉じた状態から開くときに true (もう開いているときの ⌘F では false)。
    // false なら開かない (キーの既定の動きは止めたまま)
    beforeOpen(opening: boolean): boolean;
    // 今の一致が替わる操作の前。開いている名前か詳細の入力を確定する。false なら移らない
    beforeMove(): boolean;
    // 閉じたあと。match は今の一致。見えていないか、今の一致がなければ null
    closed(match: ClosedMatch | null): void;
    // 左のツールバーの右の端 (図の左からの、図の要素の中の px)。なければ 0
    leftInset(): number;
    // そのノードに出ているつまみの、札を置く側 (左から右なら右、上から下なら下) のいちばん外の端。
    // 箱の辺からの、図の要素の中の px で、当たり判定の広がりを含む。つまみがなければ 0
    handleReach(id: number): number;
}

// 文書を書き換える前の検索の状態の控え。どちらかを必ず 1 回呼ぶ
/** @internal */
export interface SearchKeep {
    // 描き直したあと。carry は、書き換える前のノードの番号を、書き換えたあとの同じノードの番号に写す (消えたものは除く)
    restore(carry: (ids: Iterable<number>) => number[]): void;
    // 描き直しが来なかったとき
    cancel(): void;
}

/** @internal */
export interface SearchLink {
    readonly isOpen: boolean;
    // 検索バーか「中に N 件」の札の中か
    contains(target: EventTarget | null): boolean;
    close(): void;
    // 書き換える前に呼ぶ。検索が閉じていれば null
    keepFolds(): SearchKeep | null;
    // つまみが変わったので、「中に N 件」の札を置き直す
    placeLabels(): void;
    // 図に重ねる部品がよける、検索バーの矩形 (図の領域の左上からの、図の要素の中の px)。検索が閉じていれば null
    barRect(): Rect | null;
}

const hosts = new WeakMap<MarkdagView, SearchHost>();
const links = new WeakMap<MarkdagView, SearchLink>();

/** @internal */
export function connectSearchHost(view: MarkdagView, host: SearchHost): SearchLink {
    hosts.set(view, host);
    return {
        get isOpen() {
            return links.get(view)?.isOpen ?? false;
        },
        contains: (target) => links.get(view)?.contains(target) ?? false,
        close: () => links.get(view)?.close(),
        keepFolds: () => links.get(view)?.keepFolds() ?? null,
        placeLabels: () => links.get(view)?.placeLabels(),
        barRect: () => links.get(view)?.barRect() ?? null,
    };
}

/** @internal */
export function searchHostOf(view: MarkdagView): SearchHost | null {
    return hosts.get(view) ?? null;
}

// 検索の側だけが、図に付くときに入れ、外れるときに null で外す
/** @internal */
export function setSearchLink(view: MarkdagView, link: SearchLink | null): void {
    if (link === null) links.delete(view);
    else links.set(view, link);
}
