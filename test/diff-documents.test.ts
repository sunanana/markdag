// 差分の計算が数える「見えている差分」の、最初の状態が、図を最初に描いたときの状態と同じかを確かめる。
// 見本には、ドキュメントごとに、最初に閉じているノードと、詳細かタグが図に出ていないノードを書いてある。
// 計算の側のテストも同じ見本を読むので、描く側のルールが変われば、ここか計算の側のどちらかが落ちる。
// 終わりに、32 ビットで、スタックの小さい環境でだけ起きることを、公開するのと同じ wasm で確かめる。
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type DocumentDiff, diffDocuments } from '../src/core';
import { buildModel } from '../src/model/model';
import { parseDocument } from '../src/parse/document';
import { searchPortOf } from '../src/view/search-port';
import { MarkdagView } from '../src/view/view';
import { FakeElement, fragment, openFakePage } from './search-dom';

interface VisibilitySample {
    name: string;
    source: string;
    folded: number[];
    // 詳細かタグを持つノードのうち、図の中に出ていないもの
    detailsHidden: number[];
    tagsHidden: number[];
}

const SAMPLES = JSON.parse(readFileSync(new URL('../crates/markdag-core/tests/fixtures/diff/visibility.json', import.meta.url), 'utf8')) as VisibilitySample[];

describe('図を最初に描いたときの開閉と見せ方が、差分の計算と同じ見本に合う', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each(SAMPLES)('$name', ({ source, folded, detailsHidden, tagsHidden }) => {
        openFakePage((html) => fragment(html));
        const parsed = parseDocument(source);
        const view = new MarkdagView(new FakeElement('DIV', 'markdag') as unknown as HTMLElement);
        view.setDocument(parsed, buildModel(parsed.nodes, parsed.frontmatter, source), false);
        const port = searchPortOf(view);
        if (!port) throw new Error('図から見せ方を読めない');
        const hidden = (surface: 'details' | 'tags', has: (node: (typeof parsed.nodes)[number]) => boolean): number[] =>
            parsed.nodes.filter((node) => has(node) && port.places(node.id)[surface] !== 'node').map(({ id }) => id);

        expect(view.getFolded()).toEqual(folded);
        expect(hidden('details', ({ details }) => details !== null)).toEqual(detailsHidden);
        expect(hidden('tags', ({ tags }) => tags.length > 0)).toEqual(tagsHidden);
        view.destroy();
    });
});

const counts = ({ summary, limited }: DocumentDiff): Record<string, unknown> => {
    const { added, removed, changed, moved } = summary;
    return { added, removed, changed, moved, limited };
};

// 計算の量の上限と中身は、計算の側のテストで見る。ここでは、32 ビットで、スタックが 1 MiB の環境でだけ起きることを見る
describe('公開するのと同じ wasm で比べる', () => {
    // 同じものどうしの組の数が、ちょうど 32 ビットからあふれる (4 種類の語が 32,768 個ずつで、32,768² × 4)。
    // 項目の名前どうしも、語どうしも、同じ所で数える。項目を 65,536 個並べる例は、時間がかかるので計算の側のテストにある
    it('同じ語の組が 32 ビットに収まらない数でも、異常終了せずに粗くする', () => {
        const words = '確認設計'.repeat(32_766);
        const base = `- **確**認設計確認設**計**${words}旧\n`;
        const next = `- ${words}確認設計**確**認設**計**新\n`;
        expect(counts(diffDocuments(base, next))).toEqual({ added: 0, removed: 0, changed: 1, moved: 0, limited: true });
    });

    it('入れ子の上限 (500 段) まで深いドキュメントでも、異常終了せずに比べる', () => {
        const nested = (name: string): string => Array.from({ length: 500 }, (_, depth) => `${'  '.repeat(depth)}- ${depth === 499 ? name : `a${depth}`}\n`).join('');
        expect(counts(diffDocuments(nested('設計'), nested('設計後')))).toEqual({ added: 0, removed: 0, changed: 1, moved: 0, limited: false });
        // 枝ごと消えて、残像が 499 段続く
        expect(counts(diffDocuments(nested('設計'), '- a0\n'))).toEqual({ added: 0, removed: 499, changed: 0, moved: 0, limited: false });
    });
});
