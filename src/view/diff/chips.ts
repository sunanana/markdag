// 箱の終わりに出す短い文字。図の中に印を付ける場所のない変化 (番号、開閉の印、書き方)、見えていない詳細とタグ、閉じた枝の中の件数。
// 図に印を付けない変化 (タグのリンク先だけ) は、タグが見えていなくても知らせない
// DOM に触らない
import type { ChangeRef, NodeDiff, NodeKind, VisibleDiff } from '../../diff/diff';

export type ClosedCount = VisibleDiff['closed'][number];

export interface Chip {
    kind: 'details' | 'tags' | 'node-kind' | 'ref-id' | 'fold' | 'closed';
    text: string;
}

const KINDS: Record<NodeKind, string> = { heading: '見出し', item: '項目', root: 'ルート', block: '表・コード・画像' };
const FOLDS = ['なし', 'あり', '配下も'] as const;

// hidden は、そのノードの変化のうち今の見せ方で見えていないもの。closed は、ノードが閉じた枝の親のときの、中に隠れた件数
export function chipsOf(change: NodeDiff | undefined, hidden: readonly ChangeRef[], closed: ClosedCount | undefined): Chip[] {
    const chips: Chip[] = [];
    if (hidden.some(({ surface }) => surface === 'details')) chips.push({ kind: 'details', text: '詳細' });
    if (hidden.some(({ kind, surface }) => surface === 'tags' && kind !== 'tag-link')) chips.push({ kind: 'tags', text: 'タグ' });
    if (change?.nodeKind) chips.push({ kind: 'node-kind', text: `${KINDS[change.nodeKind.from]} → ${KINDS[change.nodeKind.to]}` });
    if (change?.refId) chips.push({ kind: 'ref-id', text: `$id ${change.refId.from ?? 'なし'} → ${change.refId.to ?? 'なし'}` });
    if (change?.fold) chips.push({ kind: 'fold', text: `折りたたみ ${FOLDS[change.fold.from]} → ${FOLDS[change.fold.to]}` });
    const counts = closed === undefined ? '' : countsOf(closed);
    if (counts !== '') chips.push({ kind: 'closed', text: `▸ ${counts}` });
    return chips;
}

function countsOf({ added, changed, moved, removed }: ClosedCount): string {
    const parts: Array<[string, number]> = [['+', added], ['~', changed], ['↪', moved], ['−', removed]];
    return parts.flatMap(([sign, count]) => (count === 0 ? [] : [`${sign}${count}`])).join(' ');
}
