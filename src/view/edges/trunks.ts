// ツリーの線の幹 (同じ親から出る線の、親の色で描く側) の要素。まとまりごとに 1 つの path にまとめ、重なりを 1 回しか塗らない。
// 濃さ、太さ、差分の印の違う線があるときだけ、組ごとに分ける。並べるのは呼ぶ側で、押す相手にはならない
import type { EdgeMark } from '../diff/lines';
import { svgElement, writeAttribute } from '../svg';
import { trunkPath, type TrunkLine } from './trunk-path';

export interface TrunkLook {
    // 子の線の要素に付いている値のまま ('' は指定なし)
    opacity: string;
    width: string;
    mark: EdgeMark | undefined;
}

// 幹の持ち主。まとまりの番号は配置のたびに振り直されるので、要素は親のノードで覚える
export interface TrunkOwner {
    parent: number;
    color: string;
}

const opacityOf = ({ opacity }: TrunkLook): number => (opacity === '' ? 1 : Number(opacity));

export class Trunks {
    private readonly elements = new Map<number, TrunkOwner & { paths: SVGPathElement[] }>();

    // 幹のあるまとまりと、その持ち主。同じ親の要素は使い続け、足りない要素を作り (層に入れるのは呼ぶ側)、なくなった親の要素を外す
    sync(owners: ReadonlyMap<number, TrunkOwner>): void {
        const known = new Map([...this.elements.values()].map(({ parent, paths }) => [parent, paths]));
        this.elements.clear();
        for (const [bundle, { parent, color }] of owners) {
            const paths = known.get(parent) ?? [svgElement('path', 'mdag-edge-trunk')];
            known.delete(parent);
            for (const path of paths) path.style.stroke = color;
            this.elements.set(bundle, { parent, color, paths });
        }
        for (const paths of known.values()) for (const path of paths) path.remove();
    }

    elementsOf(bundle: number): readonly SVGPathElement[] {
        return this.elements.get(bundle)?.paths ?? [];
    }

    // まとまりの幹を描く。見た目の同じ線を 1 つの path にし、濃いものほど上に置く
    paint(bundle: number, lines: ReadonlyArray<TrunkLook & { line: TrunkLine }>): void {
        const known = this.elements.get(bundle);
        if (!known) return;
        const looks = new Map<string, { look: TrunkLook; lines: TrunkLine[] }>();
        for (const { line, ...look } of lines) {
            const key = [look.opacity, look.width, look.mark].join('|');
            const group = looks.get(key) ?? { look, lines: [] };
            looks.set(key, group);
            group.lines.push(line);
        }
        const groups = [...looks.values()].sort((a, b) => opacityOf(a.look) - opacityOf(b.look));
        const { color, paths } = known;
        // 幹のないまとまりでも、並べる場所を覚えておくために 1 つは残す
        for (const path of paths.splice(Math.max(1, groups.length))) path.remove();
        while (paths.length < groups.length) {
            const path = svgElement('path', 'mdag-edge-trunk');
            path.style.stroke = color;
            paths.at(-1)?.after(path);
            paths.push(path);
        }
        paths.forEach((path, index) => {
            const group = groups[index];
            writeAttribute(path, 'd', group ? trunkPath(group.lines) : '');
            writeAttribute(path, 'data-diff', group?.look.mark ?? null);
            const { opacity = '', width = '' } = group?.look ?? {};
            if (path.style.opacity !== opacity) path.style.opacity = opacity;
            if (path.style.strokeWidth !== width) path.style.strokeWidth = width;
        });
    }

    clear(): void {
        this.sync(new Map());
    }
}
