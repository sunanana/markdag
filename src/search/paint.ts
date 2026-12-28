// 一致した文字の色。描いた要素の文字を探して範囲を作り、ブラウザの文字の色付け (CSS Custom Highlight API) に登録する。
// ノードの大きさも配置も変えない。モデルの文字で見つけた範囲を当て直さずに、要素の文字で探し直すのは、
// ロゴや絵文字の包みで文字のノードの分かれ方がモデルと違っても合うようにするため。
// 登録はページで 1 つを全部の図が使うので、自分の足した範囲だけを足し引きする。
// 登録するのは、作ったあとに端が変わらない範囲 (StaticRange) にする。Range は頁を書き換えるたびにブラウザが端を直すので、
// 一致が多い図では、外したあとの分まで積もって、一覧や枝を描き直すたびに画面が止まる。
import { isBlock, runsOf, spansOf, type RunScope, type TextRun } from './runs';
import { findRanges, foldText } from './text';

export interface PaintTarget {
    root: Node;
    scope: RunScope;
    // 畳んだ文字
    query: string;
    // 今の一致か
    current: boolean;
}

const HIT_NAME = 'mdag-search';
const CURRENT_NAME = 'mdag-search-current';

// 描いた要素の文字。差分を出している図では、差分のためだけに足した文字を読まない
const drawnRuns = (root: Node, scope: RunScope): TextRun[] => runsOf(root, scope, root.parentElement?.closest('.markdag[data-diff]') != null);

// root の文字から、一致した所の端をその場で探す
function endsIn(root: Node, scope: RunScope, query: string): StaticRangeInit[] {
    return drawnRuns(root, scope).flatMap((run) =>
        findRanges(foldText(run.text, run.pre), query)
            .flatMap((found) => spansOf(run, found))
            .map(({ from, fromAt, to, toAt }) => ({ startContainer: from as Node, startOffset: fromAt, endContainer: to as Node, endOffset: toAt })),
    );
}

// 一致のある文字のまとまりのうち、塊と直に並ぶ文字を span で包む。Safari は、塊と並べるために名前のない箱に入れた文字を、
// ::highlight() の色で塗らない。包んでも見え方は変わらないので、色を外したあとも包んだままにする
function wrapBesideBlocks(root: Node, scope: RunScope, query: string): void {
    for (const run of drawnRuns(root, scope)) {
        if (findRanges(foldText(run.text, run.pre), query).length === 0) continue;
        for (const node of new Set(run.pieces.map((piece) => piece.node as Text))) {
            const parent = node.parentElement;
            if (!parent || !Array.from(parent.children).some(isBlock)) continue;
            const holder = document.createElement('span');
            parent.insertBefore(holder, node);
            holder.append(node);
        }
    }
}

// 一致した所の、画面の矩形を測れる範囲 (登録はしない)
export function rangesIn(root: Node, scope: RunScope, query: string): Range[] {
    return endsIn(root, scope, query).map(({ startContainer, startOffset, endContainer, endOffset }) => {
        const range = document.createRange();
        range.setStart(startContainer, startOffset);
        range.setEnd(endContainer, endOffset);
        return range;
    });
}

// 文字の色付けの登録。使えないブラウザでは undefined (薄さ、枠、印、一覧は同じように出る)
const registry = (): HighlightRegistry | undefined => (typeof CSS === 'undefined' || typeof Highlight === 'undefined' ? undefined : (CSS.highlights as HighlightRegistry | undefined));

// 登録した名前を使い、なければ登録する。ほかの図が空にして消すことがあるので、覚えずに毎回引く
function highlightOf(highlights: HighlightRegistry, name: string): Highlight {
    const registered = highlights.get(name);
    if (registered) return registered;
    const highlight = new Highlight();
    // 今の一致の色を上に出す
    if (name === CURRENT_NAME) highlight.priority = 1;
    highlights.set(name, highlight);
    return highlight;
}

export class HighlightPaint {
    // 登録の名前ごとの、自分の足した範囲
    private painted = new Map<string, StaticRange[]>();

    // 前に足した範囲を全部外して、今の要素から作り直す
    paint(targets: readonly PaintTarget[]): void {
        this.clear();
        const highlights = registry();
        if (!highlights) return;
        for (const { root, scope, query, current } of targets) {
            const name = current ? CURRENT_NAME : HIT_NAME;
            wrapBesideBlocks(root, scope, query);
            for (const ends of endsIn(root, scope, query)) {
                const range = new StaticRange(ends);
                highlightOf(highlights, name).add(range);
                const own = this.painted.get(name);
                if (own) own.push(range);
                else this.painted.set(name, [range]);
            }
        }
    }

    clear(): void {
        const highlights = registry();
        for (const [name, own] of this.painted) {
            const highlight = highlights?.get(name);
            if (!highlight) continue;
            // Firefox は、1 つずつ外すと、数が増えるほど 1 つあたりの時間も延びる
            if (highlight.size === own.length) highlight.clear();
            else for (const range of own) highlight.delete(range);
            if (highlight.size === 0) highlights?.delete(name);
        }
        this.painted.clear();
    }
}
