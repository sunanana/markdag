// 直角の線の受け入れテストのうち、図を描かずに確かめられるもの。testdata/acceptance/orthogonal-edges/ の例を 1 件ずつ読む。
// 線の場所は描いた図の実測が要るので、ブラウザの受け入れテストが同じ例の全部の欄を照らす。ここで見るのは:
// - 例の書き方: テストが読まない欄や、比べる値のない例がないこと
// - 原文の診断 (diagnostics) が期待のとおりであること
// - 例が開くほかのファイル (compare、before、steps の update) があり、原文として読めること
import { describe, expect, it } from 'vitest';
import { buildModel, parseDocument } from '../src/index';
import { compare, listExamples, readExampleFile, specProblems, type OrthogonalEdgesExample } from './acceptance/orthogonal-edges-examples';

const COUNTS = { library: 42, screen: 21, standalone: 2 } as const;

const diagnosticsOf = (source: string): string[] => {
    const parsed = parseDocument(source);
    return buildModel(parsed.nodes, parsed.frontmatter, source).diagnostics.map(({ code, message }) => `${code} ${message}`);
};

const otherFiles = ({ spec }: OrthogonalEdgesExample): string[] =>
    [spec.call?.compare, spec.call?.options?.before, ...(spec.steps ?? []).map((step: { update?: string }) => step.update)].filter((file) => file !== undefined);

for (const surface of ['library', 'screen', 'standalone'] as const) {
    describe(`受け入れの例 @orthogonal-edges: ${surface} (図を描かずに見る欄)`, () => {
        const examples = listExamples(surface);
        it(`@orthogonal-edges ${surface} の例が ${COUNTS[surface]} 件ある`, () => {
            expect(examples.length).toBe(COUNTS[surface]);
        });

        for (const example of examples) {
            it(`@orthogonal-edges ${example.id} (${example.spec.kind})`, () => {
                expect(specProblems(example)).toEqual([]);
                expect(compare(example.spec.expect.diagnostics, diagnosticsOf(example.input), 'expect.diagnostics')).toEqual([]);
                for (const file of otherFiles(example)) expect(parseDocument(readExampleFile(example, file)).nodes.length, file).toBeGreaterThan(0);
            });
        }
    });
}
