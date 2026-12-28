// グループを示すノードの部品。色のあるグループは箱の左の色帯、色のないグループは「%名前」の文字
import { groupTextOf, type GraphModel, type GroupDef } from '../model/model';

export const groupsOfNode = (model: GraphModel, id: number): GroupDef[] =>
    (model.groupsOf.get(id) ?? []).flatMap((group) => model.groups.find((def) => def.id === group) ?? []);

// 色のあるグループがなければ null
export function groupBands(model: GraphModel, id: number): HTMLSpanElement | null {
    const colored = groupsOfNode(model, id).filter((group) => group.color !== null);
    if (colored.length === 0) return null;
    const bands = document.createElement('span');
    bands.className = 'mdag-bands';
    for (const group of colored) {
        const band = document.createElement('i');
        band.style.background = group.color ?? '';
        band.title = group.label;
        bands.append(band);
    }
    return bands;
}

// 色のないグループがなければ null
export function groupLabels(model: GraphModel, id: number): HTMLSpanElement | null {
    const text = groupTextOf(model, id);
    if (text === '') return null;
    const labels = document.createElement('span');
    labels.className = 'mdag-labels';
    labels.textContent = text;
    return labels;
}
