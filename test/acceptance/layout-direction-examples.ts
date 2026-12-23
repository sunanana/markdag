// 縦積みと枠ごとの向きの受け入れの例 (testdata/acceptance/layout-direction/) を読む道具。vitest と playwright の両方から使う (Node の側だけで動く)。
// 例のファイルは読むだけで書き換えない。期待はテストのコードに写さず、expect.yaml から読む。
// 読み方と照らし方 (オブジェクトは期待に書いた欄だけ、配列は全体) はグループの枠の例と同じ部品を使い、ここにはこの例だけの決まりを置く:
// 面ごとに書ける欄、図を動かす手順の形、比べる値のない欄を見つけること。
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listExamples as listExamplesIn, readExampleFile, unknownKeys, type FramesExample, type Surface } from './frames-examples';

export { compare, diagnosticsOf, namer, readExampleFile } from './frames-examples';

// MARKDAG_LAYOUT_DIRECTION_ACCEPTANCE で別の置き場 (例を写して期待を変えた一時の置き場など) を指せる。試験が見ていない欄がないかを確かめるため
export const ACCEPTANCE_ROOT = process.env.MARKDAG_LAYOUT_DIRECTION_ACCEPTANCE ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../testdata/acceptance/layout-direction');

export type LayoutDirectionExample = FramesExample;

export const listExamples = (surface: Surface): LayoutDirectionExample[] => listExamplesIn(surface, ACCEPTANCE_ROOT);

// 例の説明の欄 (kind、checks、combos、states、decisions) はテストにしない
const SPEC_KEYS: Record<Surface, readonly string[]> = {
    library: ['kind', 'checks', 'combos', 'states', 'decisions', 'call', 'expect'],
    screen: ['kind', 'checks', 'combos', 'states', 'decisions', 'call', 'steps', 'expect'],
    standalone: ['kind', 'checks', 'combos', 'states', 'decisions', 'call', 'expect'],
};
const CALL_KEYS: Record<Surface, readonly string[]> = { library: ['api', 'actions'], screen: ['api', 'mount'], standalone: ['api', 'cli'] };
const ACTION_KEYS = ['setFolded', 'update'] as const;
const STEP_KEYS = ['measure', 'click_fold', 'update', 'select'] as const;

// 配置の欄 (onLayout の値と枠の属性から測るもの) と、描いた要素から測る欄
const LAYOUT_KEYS = ['visible', 'direction', 'group_directions', 'directions', 'direction_counts', 'places', 'relation_places', 'frames', 'overlap', 'intrusions', 'aggregates', 'edges', 'edge_summary'] as const;
const DRAWN_KEYS = ['arrowheads', 'arrow_edges', 'aggregate_points', 'fold_circles', 'drawn_edges', 'line_crosses', 'label_on_text'] as const;
// ノードを選んだあとの測りだけにある欄
const SELECTED_KEYS = ['handles', 'selection'] as const;

export type Action = Partial<{ setFolded: string[]; update: string }>;
export type Step = Partial<Record<(typeof STEP_KEYS)[number], string>>;

export const actionsOf = (example: LayoutDirectionExample): Action[] => example.spec.call?.actions ?? [];
export const stepsOf = (example: LayoutDirectionExample): Step[] => example.spec.steps ?? [{ measure: '初め' }];
const measuresOf = (example: LayoutDirectionExample): string[] => stepsOf(example).flatMap((step) => (typeof step.measure === 'string' ? [step.measure] : []));

// library の手順を通したあとに描かれている原文 (最後の update の中身。なければ input.md)
export function finalSourceOf(example: LayoutDirectionExample): string {
    const updated = actionsOf(example).flatMap((action) => (action.update === undefined ? [] : [action.update])).at(-1);
    return updated === undefined ? example.input : readExampleFile(example, updated);
}

// 期待の値のうち照合が比べるものの数。オブジェクトは中の欄だけを比べるので、空のオブジェクトは 0 (何も比べない)。配列は長さも比べる
function comparedCount(expected: unknown): number {
    if (expected === undefined) return 0;
    if (expected === null || typeof expected !== 'object') return 1;
    const inner = Object.values(expected).reduce<number>((sum, value) => sum + comparedCount(value), 0);
    return Array.isArray(expected) ? inner + 1 : inner;
}

// 期待の欄の食い違い: 読まない欄がある、欄が 1 つもない、比べる値のない欄がある
function expectProblems(expected: Record<string, unknown> | undefined, known: readonly string[], label: string): string[] {
    const entries = Object.entries(expected ?? {});
    if (entries.length === 0) return [`${label}: 比べる欄がない`];
    return [...unknownKeys(expected, known, label), ...entries.flatMap(([key, value]) => (comparedCount(value) === 0 ? [`${label}.${key}: 比べる値がない`] : []))];
}

// 手順は 1 つに 1 つの操作。知らない操作や、2 つ以上の操作を書いた手順を黙って飛ばさない
const sequenceProblems = (items: ReadonlyArray<object>, known: readonly string[], label: string): string[] =>
    items.flatMap((item, index) => {
        const keys = Object.keys(item);
        return keys.length === 1 && known.includes(keys[0]!) ? [] : [`${label}[${index}]: 知らない手順: ${JSON.stringify(item)}`];
    });

// 例の書き方のうち、テストが読まないもの。空でなければその例を落とす
export function specProblems(example: LayoutDirectionExample): string[] {
    const { id, spec, surface } = example;
    const problems = [...unknownKeys(spec, SPEC_KEYS[surface], id), ...unknownKeys(spec.call, CALL_KEYS[surface], `${id}.call`)];
    if (surface === 'library') {
        return [...problems, ...sequenceProblems(actionsOf(example), ACTION_KEYS, `${id}.call.actions`), ...expectProblems(spec.expect, ['diagnostics', ...LAYOUT_KEYS], `${id}.expect`)];
    }
    if (surface === 'standalone') return [...problems, ...expectProblems(spec.expect, ['diagnostics', 'folded', ...LAYOUT_KEYS, ...DRAWN_KEYS], `${id}.expect`)];
    const measures = measuresOf(example);
    return [
        ...problems,
        ...sequenceProblems(stepsOf(example), STEP_KEYS, `${id}.steps`),
        ...expectProblems(spec.expect, ['diagnostics', ...measures], `${id}.expect`),
        ...measures.flatMap((measure) => expectProblems(spec.expect?.[measure], [...LAYOUT_KEYS, ...DRAWN_KEYS, ...SELECTED_KEYS], `${id}.expect.${measure}`)),
    ];
}
