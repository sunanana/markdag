// 図と図の中の検索の間でやり取りする値の型と、検索だけが使う図の内側の口。公開の入口からは出さない。
// 図の側は検索の側のコードを読まないので、両方が使う型を図の側に置く。
// 口は図のメソッドにすると公開の型に出るので、図ごとの入れ物から引く。
import type { Rect } from '../layout/layout';
import type { ClientSpace } from './client-space';
import type { ViewTransform } from './view';

// 元の文字の範囲。UTF-16 の位置で、end は含まない
export interface TextRange {
    start: number;
    end: number;
}

export type Shown = 'node' | 'popover' | 'none';

// 詳細とタグが今どこに出るか。none は文書が出さないと決めたもの
export interface ShownPlaces {
    details: Shown;
    tags: Shown;
}

// 枠の名前の一致。text は SVG の文字と同じ形に詰めた名前で、範囲もその文字の位置
export interface GroupMark {
    text: string;
    ranges: readonly TextRange[];
}

// 図に付ける検索の印と薄さ
export interface SearchMarks {
    // 一致が 1 件以上あるか。false なら強調の見た目を検索で変えない
    dim: boolean;
    // 一致したノード (薄くしない)
    nodes: ReadonlySet<number>;
    // 「i」の印を一致の色にするノード (吹き出しに出る詳細かタグに一致がある)
    details: ReadonlySet<number>;
    // 今の一致のノード
    current: number | null;
    groups: ReadonlyMap<string, GroupMark>;
    // 今の一致のグループ。同じグループの枠が 2 つ以上あっても、印は member を含む 1 つだけに付ける
    currentGroup: { group: string; member: number } | null;
}

// 一致へ移るときの図の変更。1 回の呼び出しで行い、途中の形は画面に出さない。
// 関数の欄は、開閉と吹き出しを当てて動き終えた形になったところで上から順に呼ばれるので、中で要素の矩形を測ってよい
export interface Travel {
    // 図に見せる開閉
    folded: ReadonlySet<number>;
    // 開くノード、閉じる、変えない
    popover: number | null | 'keep';
    // 配置が変わっても画面の位置を保つノード。見えなければ、見えているいちばん近い祖先
    hold: number | null;
    // 文字が小さすぎるときの、拡大した表示位置。null は変えない
    zoom: (() => ViewTransform | null) | null;
    // 開いている吹き出しの高さを、図に収まる大きさにする
    fitPopover: ((element: HTMLElement) => void) | null;
    // 行き先の表示位置。null は動かさない
    place: (() => ViewTransform | null) | null;
    // 前の形から動かして見せるか。開閉が変わらなければ、表示位置だけを動かして見せる
    animate: boolean;
    // 開閉の変更を外へ知らせない
    quiet: boolean;
}

// 図から検索への知らせ
export interface SearchListener {
    // 開いている間、図の側の Esc を飛ばす
    readonly isOpen: boolean;
    // 今の一致の移る先のノード。見せ方の切り替えで描き直すときに、画面の位置を留める相手
    readonly member: number | null;
    // 文字の要素が替わったか、文字を代わりの絵に替えた (戻した)。文字の色を付け直す契機
    repaint(): void;
    // 倍率が変わった。ズームの毎コマ届く。重ね置きを置き直す前に呼ばれるので、中で大きさを変えてよい
    rescaled(): void;
    // 図のオプションが替わった。詳細とタグの出る場所が替わったかもしれない
    restyled(): void;
    // 検索以外の開け閉めのあと、外へ知らせる前。whole は開閉の全体の指定 (全部開く、初めに戻す)
    folded(whole: boolean): void;
    // 文書の差し替えが終わった。kept は木の形も開閉も引き継いだか。popover は描き直す前に吹き出しが出ていたノード
    redrawn(change: { kept: boolean; popover: number | null }): void;
    destroyed(): void;
}

// 矩形は (area のほかは) どれも、図の領域の左上からの、図の要素の中の px で、開閉の動きと表示位置の移動が終わったあとの位置
export interface SearchPort {
    readonly root: HTMLElement;
    // 図の領域の、今の画面の矩形
    area(): DOMRect;
    // 画面の矩形とマウスの位置の、図の要素の中の px への直し方。測るのは呼んだときなので、使うたびに呼ぶ。
    // 持たない図では、画面の px と同じ大きさとみなす
    space?(): ClientSpace;
    // 図がキーを受けるか。フォーカスかポインタが図にあり、図が頁に出ているとき
    ownsKeys(): boolean;
    // 図が待たせている配置 (続けて届く画像) を今すぐ済ませる。検索の操作の始めに、状態と図の矩形を読む前に呼ぶ。
    // 途中でアプリのコードが走り、文書や開閉が替わることがある。図が片付けられたら false
    settle?(): boolean;
    listen(listener: SearchListener | null): void;
    places(id: number): ShownPlaces;
    // ノードの要素。閉じた枝の中なら null
    elementOf(id: number): HTMLElement | null;
    // 出ている吹き出し。pinned は、外を押すまで閉じないもの。byUser は、見る人の操作で開いたもの
    popover(): { id: number; pinned: boolean; byUser: boolean; element: HTMLElement } | null;
    // ノードの箱
    settledRect(id: number): Rect | null;
    // member を含む枠と、その名前 (ロゴを含む)。index は、そのグループの枠のうち描いた順で何番目か
    frameOf(group: string, member: number): { outline: Rect; label: Rect; element: SVGElement; index: number } | null;
    // ノードの箱の外に重ねる札が、開閉の丸を避けるための間隔 (図の要素の中の px)。丸がなければ 0
    foldGap(id: number): number;
    // 重ね置きを今の相手の位置へ置き直す
    placeOverlays(): void;
    // null で、印と薄さを全部外す
    setMarks(marks: SearchMarks | null): void;
    // 途中のフックが文書か開閉を変えて、最後まで当てられなかったら false
    travel(change: Travel): boolean;
    // 今の開閉を、見る人の操作によるものとして外へ 1 回知らせる
    announceFolds(): void;
    // 重ね置きの層が空なら外す
    dropOverlayLayer(): void;
}

const ports = new WeakMap<object, SearchPort>();

export function searchPortOf(view: object): SearchPort | null {
    return ports.get(view) ?? null;
}

// 図の側だけが、作られるときに入れ、片付けるときに null で外す
export function setSearchPort(view: object, port: SearchPort | null): void {
    if (port === null) ports.delete(view);
    else ports.set(view, port);
}
