// ノードの原文の事実 (inspectNode) の控え。inspectNode は原文の全体を解析するので、帯、+、名前と詳細の入力、タグのパネル、タスクの操作が
// 同じ原文の同じノードを引くときは、1 度引いた結果を共有する。原文の持ち主ごとに 1 つ持ち、別の原文で引いたら捨てる。
// 返した事実は共有するので、引いた側は書き換えない。
import { inspectNode, type InspectNodeResult, type NodeTarget } from '../core';
import type { EditorSource } from './source';

interface KeptFacts {
    source: string;
    facts: Map<string, InspectNodeResult | null>;
}

const keptBy = new WeakMap<EditorSource, KeptFacts>();

// source で見たノードの事実。省けば今の原文で見る。図と原文が合わないノードは null。
// 投げたら何も控えずにそのまま投げる (wasm の異常終了のあとは作り直され、次に引けば答えが返るので、投げたことを共有しない)
export function nodeFacts(owner: EditorSource, node: NodeTarget, source: string = owner.source): InspectNodeResult | null {
    let kept = keptBy.get(owner);
    if (kept === undefined || kept.source !== source) {
        kept = { source, facts: new Map() };
        keptBy.set(owner, kept);
    }
    const key = `${node.id}\n${node.refText}`;
    const known = kept.facts.get(key);
    if (known !== undefined) return known;
    const facts = inspectNode(source, node);
    kept.facts.set(key, facts);
    return facts;
}
