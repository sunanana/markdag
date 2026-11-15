// 測る頁の四隅に置く目印。撮った OS のウィンドウの画像の中でページの領域を探し、切り抜きのずれを見分けるためのもの (切り抜きは capture.ts)。
// 6x6 CSS px の四角を position: fixed で置く。下の 2 つは左右の端から MARK_INSET 内へずらす (ウィンドウの下の角が丸く、角に置くと欠ける)。

export const MARK_SIZE = 6;
export const MARK_INSET = 64;

export interface Mark {
    name: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
    // CSS の色 (sRGB)。撮った画像では表示の色空間に変わって数ほどずれるので、探すときは幅を持たせる
    rgb: [number, number, number];
    // 内蔵の画面 (Liquid Retina XDR) に置いたウィンドウを撮ると、画像は Display P3 の値になる。rgb で見つからないときにこの値で探す。
    // 2026-11-09 に内蔵の画面に置いたウィンドウの画像で測った値 (水色は rgb から 117 ずれ、幅に入らない)
    rgbDisplayP3: [number, number, number];
    css: string;
}

// 外部の画面に置いたウィンドウの画像で色が大きく変わらない色を選んだ
export const MARKS: Mark[] = [
    { name: 'top-left', rgb: [255, 0, 255], rgbDisplayP3: [234, 51, 247], css: 'left: 0; top: 0;' },
    { name: 'top-right', rgb: [0, 255, 255], rgbDisplayP3: [117, 251, 253], css: 'right: 0; top: 0;' },
    { name: 'bottom-left', rgb: [0, 0, 255], rgbDisplayP3: [0, 0, 245], css: `left: ${MARK_INSET}px; bottom: 0;` },
    { name: 'bottom-right', rgb: [255, 0, 0], rgbDisplayP3: [234, 51, 35], css: `right: ${MARK_INSET}px; bottom: 0;` },
];

export function marksHtml(): string {
    const style = `<style>[data-probe-mark] { position: fixed; width: ${MARK_SIZE}px; height: ${MARK_SIZE}px; z-index: 2147483647; pointer-events: none; }</style>`;
    const marks = MARKS.map(
        (mark) => `<div data-probe-mark="${mark.name}" aria-hidden="true" style="${mark.css} background: rgb(${mark.rgb.join(', ')});"></div>`,
    ).join('\n');
    return `${style}\n${marks}`;
}
