// SVG の文字と丸が占める矩形を、線の太さと文字の余白を含めずに測る。
// getBoundingClientRect は線の太さ (文字の縁取りも) を足すブラウザ (firefox) と足さないブラウザ (chromium、webkit) があり、
// firefox の文字の getBBox は字の送りの範囲より左右に 2 ずつ広い。文字の横は送り幅、丸は getBBox から測ると、どのブラウザでも同じ意味の矩形になる。
// chromium では getBoundingClientRect と同じ値になる。
export interface InkRect {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

export interface InkBounds {
    // 文字の矩形 (画面の px)
    text(item: SVGTextElement): InkRect;
    // 文字の矩形 (図の座標)
    textInDiagram(item: SVGTextElement): InkRect;
    // 線の太さを含まない丸の矩形 (画面の px)
    disc(item: SVGCircleElement): InkRect;
}

export type InkWindow = Window & { inkBounds: InkBounds };

// ページの中で動かす (page.evaluate に渡す) ので、外の名前を使わない
export function installInkBounds(): void {
    const onScreen = (item: SVGGraphicsElement, { left, right, top, bottom }: InkRect): InkRect => {
        const matrix = item.getScreenCTM();
        if (!matrix) throw new Error('図に出ていない要素は測れない');
        return { left: matrix.a * left + matrix.e, right: matrix.a * right + matrix.e, top: matrix.d * top + matrix.f, bottom: matrix.d * bottom + matrix.f };
    };
    const textInDiagram = (item: SVGTextElement): InkRect => {
        const box = item.getBBox();
        const center = box.x + box.width / 2;
        const half = item.getComputedTextLength() / 2;
        return { left: center - half, right: center + half, top: box.y, bottom: box.y + box.height };
    };
    (window as unknown as InkWindow).inkBounds = {
        text: (item) => onScreen(item, textInDiagram(item)),
        textInDiagram,
        disc: (item) => {
            const box = item.getBBox();
            return onScreen(item, { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height });
        },
    };
}
