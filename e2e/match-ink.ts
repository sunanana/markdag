// 検索で一致した文字が読めるかを、画面の色で見る。色を付ける範囲や CSS の値が正しくても、ブラウザが文字を別の色で塗ることがあるため。
// 範囲ごとに、地の色と文字の色の画素が占める割合を数える。文字が地や背景の色に塗りつぶされるか、消えると、どちらかが小さくなる
import type { Page } from '@playwright/test';

export interface MatchInk {
    text: string;
    // 文字のある要素
    owner: string;
    current: boolean;
    // 文字の色の画素と、地の色の画素の割合 (0〜1)
    ink: number;
    plate: number;
    // 要素の縁取りの太さ
    stroke: string;
    // 縁取りの色が、文字の色と同じか
    strokeIsText: boolean;
    // 縁取りと塗りの順
    order: string;
}

// 図の中で、画面に出ている一致の全部。文書の順
export async function matchInks(page: Page, figure: string): Promise<MatchInk[]> {
    const image = (await page.screenshot({ scale: 'device' })).toString('base64');
    return page.evaluate(
        async ({ figure, image }) => {
            const root = document.querySelector(figure) as HTMLElement;
            const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [drawn.width, drawn.height];
            const pen = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
            pen.drawImage(drawn, 0, 0);
            const scale = drawn.width / window.innerWidth;
            const probe = document.createElement('i');
            root.append(probe);
            const colorOf = (variable: string): number[] => {
                probe.style.color = `var(${variable})`;
                return (getComputedStyle(probe).color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
            };
            const kinds = [
                { name: 'mdag-search', current: false, text: colorOf('--markdag-search-text'), plate: colorOf('--markdag-search-bg') },
                { name: 'mdag-search-current', current: true, text: colorOf('--markdag-search-current-text'), plate: colorOf('--markdag-search-current-bg') },
            ];
            probe.remove();
            const near = (pixels: Uint8ClampedArray, color: number[]): number => {
                let count = 0;
                for (let at = 0; at < pixels.length; at += 4) {
                    if (Math.hypot(...color.map((value, channel) => value - (pixels[at + channel] ?? 0))) < 72) count++;
                }
                return count / (pixels.length / 4);
            };
            const found = kinds.flatMap(({ name, current, text, plate }) =>
                [...((CSS.highlights.get(name) ?? new Set()) as unknown as Set<AbstractRange>)].map((ends) => {
                    const range = document.createRange();
                    range.setStart(ends.startContainer, ends.startOffset);
                    range.setEnd(ends.endContainer, ends.endOffset);
                    const { left, top, width, height } = range.getBoundingClientRect();
                    const owner = ends.startContainer.parentElement as HTMLElement;
                    const style = getComputedStyle(owner);
                    // 行の高さの全部に地が付くとは限らないので、上下を少し除いて数える
                    const pixels = pen.getImageData(left * scale, (top + height * 0.15) * scale, Math.max(1, width * scale), Math.max(1, height * 0.7 * scale)).data;
                    return {
                        range,
                        ink: {
                            text: range.toString(),
                            owner: owner.className || owner.nodeName.toLowerCase(),
                            current,
                            ink: near(pixels, text),
                            plate: near(pixels, plate),
                            stroke: style.webkitTextStrokeWidth,
                            strokeIsText: style.webkitTextStrokeColor === style.color,
                            order: style.paintOrder,
                        },
                    };
                }),
            );
            return found.sort((a, b) => a.range.compareBoundaryPoints(Range.START_TO_START, b.range)).map(({ ink }) => ink);
        },
        { figure, image },
    );
}
