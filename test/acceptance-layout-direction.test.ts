// 縦積みと枠ごとの向きの受け入れテスト (library の面のうち、配置の実測の要らない欄)。testdata/acceptance/layout-direction/library/ の例を 1 件ずつ回す。
// 公開の入口 (parseDocument と buildModel) だけを呼ぶ。期待は expect.yaml から読み、ここに写さない。
// ノードの置き場、線の出入り、集約点は描いた図の実測が要るので、ブラウザの受け入れテストが同じ例の全部の欄を照らす。
// ここで確かめるのは、手順を通したあとの原文 (update があればその中身) の:
// - diagnostics、direction (図全体に書いた向き)、group_directions (グループごとに書いた向き)
// - frames の members に書いたノードが、そのグループを groupsOf に持ち、そのグループが boundary: true であること
//   (どのノードがどの枠に入るかは配置で決まるのでブラウザの側)
import { describe, expect, it } from 'vitest';
import { buildModel, parseDocument } from '../src/index';
import { compare, diagnosticsOf, finalSourceOf, listExamples, namer, specProblems, type LayoutDirectionExample } from './acceptance/layout-direction-examples';

const EXAMPLES = listExamples('library');

// 照らした欄の名前と、食い違いの一覧
function checkModel(example: LayoutDirectionExample): { checked: string[]; problems: string[] } {
    const source = finalSourceOf(example);
    const parsed = parseDocument(source);
    const model = buildModel(parsed.nodes, parsed.frontmatter, source);
    const want = example.spec.expect as Record<string, any>;
    const checked: string[] = [];
    const problems: string[] = [];
    const facts: Record<string, unknown> = {
        diagnostics: diagnosticsOf(model.diagnostics),
        direction: model.direction ?? null,
        group_directions: Object.fromEntries(model.groups.map((group) => [group.id, group.direction ?? null])),
    };
    for (const [key, actual] of Object.entries(facts)) {
        if (want[key] === undefined) continue;
        checked.push(key);
        compare(want[key], actual, `expect.${key}`, problems);
    }
    if (want.frames !== undefined) {
        checked.push('frames');
        const { idOf } = namer(parsed.nodes);
        const boundary = new Set(model.groups.filter((group) => group.boundary).map((group) => group.id));
        for (const [index, frame] of (want.frames as Array<{ group: string; members: string[] }>).entries()) {
            const label = `expect.frames[${index}]`;
            if (!boundary.has(frame.group)) problems.push(`${label}: グループ ${frame.group} が boundary: true でない`);
            for (const text of frame.members) {
                const id = idOf(text);
                const groups = id === undefined ? undefined : (model.groupsOf.get(id) ?? []);
                if (!groups) problems.push(`${label}.members: ノード「${text}」がない`);
                else if (!groups.includes(frame.group)) problems.push(`${label}.members: 「${text}」の groupsOf ${JSON.stringify(groups)} に ${frame.group} がない`);
            }
        }
    }
    return { checked, problems };
}

describe('受け入れの例 @layout-direction: library (配置の実測の要らない欄)', () => {
    it('@layout-direction library の例が 34 件ある', () => {
        expect(EXAMPLES.length).toBe(34);
    });

    for (const example of EXAMPLES) {
        it(`@layout-direction ${example.id} (${example.spec.kind})`, () => {
            expect(specProblems(example)).toEqual([]);
            const { checked, problems } = checkModel(example);
            expect(checked, '照らした欄').not.toEqual([]);
            expect(problems).toEqual([]);
        });
    }
});
