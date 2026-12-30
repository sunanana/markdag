// 付け替えのドラッグでポインタに付いてくる箱。1 行目に動かすノードの名前を出し、移す先が決まっている間は、今離したときの結果
// (どこの子になるか、消える線、つなぐ線) を 1 行ずつ続ける。どの線が消えるかの図の中の印は図の側が付ける。
// 図の領域の端で切れないように内側へ寄せる。図の領域より高くなるときは初めの 2 行を 1 行にまとめ、それでも入らなければ下をそろえて、
// 線の行を残す。大きさは、行か図の領域の大きさが替わったときだけ測る (ポインタが動くたびには測らない)
import type { EditLine, NodeTarget } from '../../core';

// 今離したときの結果。parent は移す先の名前 (名前がなければ空)
export interface MovePreview {
    parent: string;
    removed: readonly EditLine[];
    joined: readonly EditLine[];
}

interface Size {
    width: number;
    height: number;
}

// ポインタから離す量 (図の要素の中の px。ポインタの下の移す先の枠を隠さないよう、右下にずらす)
const OFFSET = { x: 14, y: 12 };

// これより多い線は、名前を並べずに数で書く
const MAX_LISTED = 2;

// 行の中の字の続き。幅が足りないときに縮めて省くのは名前だけで、「は消える」などの続きは残す
type Part = string | { name: string };
interface Row {
    kind: 'node' | 'parent' | 'removed' | 'joined';
    parts: Part[];
}

const nameOf = ({ id, refText }: NodeTarget): string => refText || `#${id}`;
const lineName = ({ source, target }: EditLine): Part => ({ name: `${nameOf(source)} --> ${nameOf(target)}` });

function lineRows({ removed, joined }: MovePreview): Row[] {
    const rows: Row[] = [];
    if (removed.length > MAX_LISTED) rows.push({ kind: 'removed', parts: [`線 ${removed.length} 本は消える`] });
    else for (const line of removed) rows.push({ kind: 'removed', parts: ['線「', lineName(line), '」は消える'] });
    if (joined.length > MAX_LISTED) rows.push({ kind: 'joined', parts: [`線 ${joined.length} 本をつなぐ`] });
    else if (joined.length > 0) rows.push({ kind: 'joined', parts: [...joined.flatMap((line) => ['「', lineName(line), '」']), 'をつなぐ'] });
    return rows;
}

export class MoveGhost {
    private readonly element: HTMLDivElement;
    private preview: MovePreview | null = null;
    // 測ったときの図の領域と、そのときの箱の大きさ。行が替わったら測り直す
    private measured: { area: Size; own: Size } | null = null;

    // name は動かすノードの名前 (名前がなければ空)
    constructor(
        layer: HTMLElement,
        private readonly name: string,
    ) {
        this.element = document.createElement('div');
        this.element.className = 'mdag-editor-ghost';
        layer.append(this.element);
    }

    // 移す先が替わったときの結果。移す先がないか、断られる組み合わせなら null で、名前だけを出す
    show(preview: MovePreview | null): void {
        this.preview = preview;
        this.measured = null;
    }

    // ポインタの位置に合わせて置く (point と area は、図の領域の左上からの、図の要素の中の px)
    place(point: { x: number; y: number }, area: Size): void {
        const { width, height } = this.sizeIn(area);
        Object.assign(this.element.style, {
            left: `${Math.min(Math.max(0, point.x + OFFSET.x), Math.max(0, area.width - width))}px`,
            top: `${Math.min(Math.max(0, point.y + OFFSET.y), area.height - height)}px`,
        });
    }

    remove(): void {
        this.element.remove();
    }

    private sizeIn(area: Size): Size {
        const known = this.measured;
        if (known && known.area.width === area.width && known.area.height === area.height) return known.own;
        let own = this.write(false);
        if (own.height > area.height && this.preview) own = this.write(true);
        this.measured = { area: { width: area.width, height: area.height }, own };
        return own;
    }

    // 行を書いて、箱の大きさを測る。packed なら、名前と移す先を 1 行にまとめる
    private write(packed: boolean): Size {
        const elements = this.rows(packed).map(({ kind, parts }) => {
            const row = document.createElement('div');
            row.dataset.row = kind;
            for (const part of parts) {
                const text = document.createElement('span');
                if (typeof part === 'string') text.textContent = part;
                else {
                    text.className = 'mdag-editor-ghost-name';
                    text.textContent = part.name;
                }
                row.append(text);
            }
            return row;
        });
        this.element.replaceChildren(...elements);
        // 字の幅には端数があり、offsetWidth はそれを丸めて答えるので、右の辺が切れないように 1px 広く見る
        return { width: this.element.offsetWidth + 1, height: this.element.offsetHeight };
    }

    private rows(packed: boolean): Row[] {
        const { name, preview } = this;
        const whole: Part = { name: name || '名前のないノード' };
        if (!preview) return [{ kind: 'node', parts: [whole] }];
        // 名前のない項目は、子が付くと図から消え、動かしたノードは 1 つ上の子になることがあるので、どこの子かは書かない
        const isNamed = preview.parent !== '';
        const to: Part[] = isNamed ? ['「', { name: preview.parent }, '」の子にする'] : ['ここへ移す'];
        if (!packed) return [{ kind: 'node', parts: [whole] }, { kind: 'parent', parts: to }, ...lineRows(preview)];
        const from: Part[] = name === '' ? [whole] : ['「', whole, '」'];
        return [{ kind: 'parent', parts: [...from, 'を', ...to] }, ...lineRows(preview)];
    }
}
