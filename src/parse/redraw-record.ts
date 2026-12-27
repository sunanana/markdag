// 飾りのライブラリを待つ間に積まれた描き直しのうち、もう一度描いても同じ図になるものを見分ける。
// 待つ間に原文を何度も差し替えると、待ちが差し替えの数だけ積まれ、読めたときに続けて解ける。1 つ目で最後の原文を描き直していれば、
// 残りは同じ図を描くだけなので省ける。言い切れないときは、いつも省かないほうに倒す。DOM には触らない
import { decorationsOf, type DecorationKind, type DecorationUse, finishedLoadCount, sameDecoration } from './decoration-memo';

// 成功した描き直し 1 回の記録
export interface RedrawRecord {
    decorations: Array<[DecorationKind, DecorationUse]>;
    // そのとき終わっていた読み込みの数
    finishedLoads: number;
}

// parsed (描いた文書の解析の結果) で描き直しが済んだことの記録。飾りの付け方が分からなければ null
export function recordRedraw(parsed: object): RedrawRecord | null {
    const decorations = decorationsOf(parsed);
    return decorations === null ? null : { decorations, finishedLoads: finishedLoadCount() };
}

// 記録のあとに描き直しても同じ図になるか。別の読み込みが終わっていれば、その間に人が開いた詳細などを描き直しが戻すことがあるので、
// 飾りが同じでも省かない
export function repeatsRedraw(record: RedrawRecord | null): boolean {
    return record !== null && record.finishedLoads === finishedLoadCount() && record.decorations.every(([kind, use]) => sameDecoration(kind, use));
}

// 呼び出し側が渡した値に、関数かフックのモジュールが 1 つでもあるか。あれば描き直しの回数がその側から見えうるので、省く相手にしない。
// 描き直しの中から呼ばれないものも区別しない
export function givesCode(hooks: unknown, hookRefs: unknown, others: readonly unknown[]): boolean {
    if (Array.isArray(hooks) ? hooks.length > 0 : Boolean(hooks)) return true;
    if (hookRefs !== null && typeof hookRefs === 'object' && Object.getOwnPropertyNames(hookRefs).length > 0) return true;
    return others.some((value) => typeof value === 'function');
}
