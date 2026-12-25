// 図の中の検索の受け入れテスト (ブラウザの要らない確かめ)。testdata/acceptance/search/ の例を 1 件ずつ読む。
// 検索の動きは描いた図でしか見えないので、ブラウザの受け入れテストが同じ例の全部の期待を照らす。
// ここで確かめるのは、例がそのとおりに照らせる形で書けていること:
// - expect.yaml の欄と値の形、期待のもとになった要件の節と、頼っている既定の番号の書き方
// - 挙げたファイルが全部あり、置いたファイルが全部使われていること。挙げたノードと枠が文書にあること
//   (ないノードの名前は「図に出ていない」の期待で一致に見える)
// - 文書を公開の入口 (parseDocument と buildModel) で読んだ診断。わざと誤らせた文書のほかに error がないこと
import { describe, expect, it } from 'vitest';
import { buildModel, parseDocument, type Diagnostic } from '../src/index';
import { listSearchExamples, mentionedIn, SEARCH_SURFACES, specProblems, type SearchExample } from './acceptance/search-examples';

const COUNTS = { screen: 85, editor: 36, standalone: 4 } as const;
// 検索の間に、書き間違えた frontmatter の文書へ替わる例
const BROKEN: Readonly<Record<string, string[]>> = { 'screen/broken-frontmatter/broken.md': ['yaml-syntax'] };

interface ReadDocument {
    diagnostics: Diagnostic[];
    nodes: string[];
    frames: string[];
}

function readDocument(source: string): ReadDocument {
    const parsed = parseDocument(source);
    const model = buildModel(parsed.nodes, parsed.frontmatter, source);
    return {
        diagnostics: model.diagnostics,
        nodes: parsed.nodes.map((node) => node.refText.normalize('NFC')),
        frames: model.groups.flatMap((group) => (group.boundary ? [group.label.normalize('NFC')] : [])),
    };
}

const documentsOf = ({ files }: SearchExample): Map<string, ReadDocument> => new Map([...files].filter(([name]) => name.endsWith('.md')).map(([name, text]) => [name, readDocument(text)]));

function mentionProblems(example: SearchExample, documents: ReadonlyMap<string, ReadDocument>): string[] {
    const { files, nodes, frames } = mentionedIn(example);
    const known = (list: (document: ReadDocument) => string[]): Set<string> => new Set([...documents.values()].flatMap(list));
    const knownNodes = known((document) => document.nodes);
    const knownFrames = known((document) => document.frames);
    return [
        ...[...example.files.keys()].filter((name) => !['input.md', 'expect.yaml'].includes(name) && !files.has(name)).map((name) => `使っていないファイル: ${name}`),
        ...[...nodes].filter((name) => !knownNodes.has(name.normalize('NFC'))).map((name) => `文書にないノード: ${name}`),
        ...[...frames].filter((name) => !knownFrames.has(name.normalize('NFC'))).map((name) => `文書にない枠: ${name}`),
        // 同じ名前のノードが 2 つあると、名前で書いた期待がどちらを指すか決まらない
        ...[...documents].flatMap(([file, document]) => document.nodes.filter((name, index) => document.nodes.indexOf(name) !== index).map((name) => `${file} に同じ名前のノードがある: ${name}`)),
    ];
}

// 期待に書いた診断と、その段で描いている文書の診断の食い違い
function diagnosticProblems({ spec }: SearchExample, documents: ReadonlyMap<string, ReadDocument>): string[] {
    let shown = 'input.md';
    return spec.steps.flatMap((step, index) => {
        if (typeof step.update === 'string') shown = step.update;
        const wanted = step.expect?.diagnostics;
        if (wanted === undefined) return [];
        const found = documents.get(shown)?.diagnostics.map(({ code, severity }) => ({ code, severity }));
        return JSON.stringify(wanted) === JSON.stringify(found) ? [] : [`${index + 1} 段目の診断: 期待 ${JSON.stringify(wanted)}、${shown} を読んだ診断 ${JSON.stringify(found)}`];
    });
}

describe('受け入れの例 @search: 例の書き方と文書', () => {
    for (const surface of SEARCH_SURFACES) {
        it(`@search ${surface} の例が ${COUNTS[surface]} 件ある`, () => {
            expect(listSearchExamples(surface).length).toBe(COUNTS[surface]);
        });
    }

    for (const example of listSearchExamples()) {
        it(`@search ${example.id} (${example.spec.kind})`, () => {
            expect(specProblems(example)).toEqual([]);
            const documents = documentsOf(example);
            expect(mentionProblems(example, documents)).toEqual([]);
            for (const [name, { diagnostics }] of documents) {
                const errors = diagnostics.filter(({ severity }) => severity === 'error').map(({ code }) => code);
                expect(errors, `${name} の error`).toEqual(BROKEN[`${example.id}/${name}`] ?? []);
            }
            expect(diagnosticProblems(example, documents)).toEqual([]);
        });
    }
});
