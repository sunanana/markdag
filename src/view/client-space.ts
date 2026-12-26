// 画面の px (getBoundingClientRect とマウスの位置) を、図の要素の中の px に直す。
// 図の要素の中の px は、transform、offsetWidth、表示位置の移動で使う px で、親の CSS の transform や zoom を掛ける前のもの。
// 親が図を縮めていると 2 つの px の大きさが違うので、図の内側の計算と、部品の間で渡す位置と長さは、読んだその場でこちらにそろえる。
// 回転と傾きは扱わない
import type { Rect } from '../layout/layout';

// 図の要素の左上を原点にした、図の要素の中の px への直し方
export interface ClientSpace {
    // 図の要素の大きさ
    readonly width: number;
    readonly height: number;
    readonly scale: ParentScale;
    // 画面の矩形
    rect(screen: { left: number; top: number; width: number; height: number }): Rect;
    // マウスの位置
    point(clientX: number, clientY: number): { x: number; y: number };
    // 画面の縦の長さ (スクロールの量など)。図のズームの倍率は含まない
    lengthY(screen: number): number;
}

// 図の要素の中の 1px が、画面の何 px か
export interface ParentScale {
    readonly x: number;
    readonly y: number;
}

// 測り方の誤差とみなす、倍率と 1 の差。縮んでいない図の計算を、引き算だけのときと 1 ビットも変えないため
const SCALE_ERROR = 0.0001;

// 画面の大きさ screen を、style の大きさ (getComputedStyle の「1000px」) で割った倍率。測れなければ 1
function ratioOf(screen: number, style: string | undefined): number {
    const ratio = screen / Number.parseFloat(style ?? '');
    return !Number.isFinite(ratio) || ratio <= 0 || Math.abs(ratio - 1) < SCALE_ERROR ? 1 : ratio;
}

// element は box-sizing が border-box の要素。
// 大きさは offsetWidth では読まない (整数に丸められ、大きさに端数のある図では、遠いノードほど大きくずれる)
export function parentScaleOf(element: HTMLElement): ParentScale {
    const { width, height } = element.getBoundingClientRect();
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(element) : undefined;
    return { x: ratioOf(width, style?.width), y: ratioOf(height, style?.height) };
}

// 測り方の誤差を除いて、同じ倍率か
export const isSameScale = (a: ParentScale, b: ParentScale): boolean => Math.abs(a.x - b.x) < SCALE_ERROR && Math.abs(a.y - b.y) < SCALE_ERROR;

// 画面の矩形が area の要素の左上を原点にした直し方
export function spaceFrom(area: DOMRect, scale: ParentScale = { x: 1, y: 1 }): ClientSpace {
    const { left, top } = area;
    return {
        width: area.width / scale.x,
        height: area.height / scale.y,
        scale,
        rect: (screen) => ({ x: (screen.left - left) / scale.x, y: (screen.top - top) / scale.y, width: screen.width / scale.x, height: screen.height / scale.y }),
        point: (clientX, clientY) => ({ x: (clientX - left) / scale.x, y: (clientY - top) / scale.y }),
        lengthY: (screen) => screen / scale.y,
    };
}

// 測るのは呼んだときの 1 回だけなので、使うたびに作り直す
export function clientSpaceOf(element: HTMLElement): ClientSpace {
    return spaceFrom(element.getBoundingClientRect(), parentScaleOf(element));
}
