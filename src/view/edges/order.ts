// 線の要素を描く順 (あとのものほど上)。同じ所を通る線では、太い線が上に見えるようにする。計算だけで、DOM に触らない
export interface OrderedLine {
    key: string;
    // 線の出るノードの番号
    source: number;
    isTree: boolean;
    // 強調していないときの太さ
    width: number;
    // 重ねて描く線のまとまり。道筋のない線にはない
    bundle: number | undefined;
}

// 線か、まとまりの幹 (親の色で描く側をまとめた線)
export type DrawnItem = { line: string } | { trunk: number };

// ツリーの線だけのまとまりを先に、relations の線のあるまとまりをあとに、どちらも線の出るノードの順に並べる
// (枝を閉じて中の線が減っても、残った線の順は変わらない)。
// 1 つのまとまりの中では、ツリーの線と幹、relations の線の 2 組を、太いほうがあとになるように並べる (同じ太さなら relations があと)
export function drawingOrder(lines: readonly OrderedLine[]): DrawnItem[] {
    const bundles = new Map<number | string, { bundle: number | undefined; trees: OrderedLine[]; relations: OrderedLine[] }>();
    for (const line of lines) {
        const id = line.bundle ?? line.key;
        const known = bundles.get(id) ?? { bundle: line.bundle, trees: [], relations: [] };
        bundles.set(id, known);
        (line.isTree ? known.trees : known.relations).push(line);
    }
    const widest = (group: readonly OrderedLine[]): number => Math.max(0, ...group.map(({ width }) => width));
    const itemsOf = (group: readonly OrderedLine[]): DrawnItem[] => group.map(({ key }) => ({ line: key }));
    const sourceOf = ({ trees, relations }: { trees: OrderedLine[]; relations: OrderedLine[] }): number => (trees[0] ?? relations[0])!.source;
    const all = [...bundles.values()].sort((a, b) => sourceOf(a) - sourceOf(b));
    return [...all.filter(({ relations }) => relations.length === 0), ...all.filter(({ relations }) => relations.length > 0)].flatMap(({ bundle, trees, relations }) => {
        const branches = [...itemsOf(trees), ...(trees.length > 0 && bundle !== undefined ? [{ trunk: bundle }] : [])];
        return widest(trees) > widest(relations) ? [...itemsOf(relations), ...branches] : [...branches, ...itemsOf(relations)];
    });
}
