// 直角の線の受け入れの例 (testdata/acceptance/orthogonal-edges/) を読む部品。vitest と playwright の両方から使う (Node の側だけで動く)。
// 例のファイルは読むだけで書き換えない。期待はテストのコードに写さず、expect.yaml から読む。
// 比べ方: オブジェクトは期待に書いた欄だけ、配列は全体、数は 0.5 まで同じとみなし、文字の ">=10"・"<=1"・">52" は大きさで比べる
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listExamples as listExamplesIn, unknownKeys, type FramesExample, type Surface } from './frames-examples';

export { diagnosticsOf, readExampleFile } from './frames-examples';

// MARKDAG_ORTHOGONAL_EDGES_ACCEPTANCE で別の置き場 (例を写して期待を変えた一時の置き場など) を指せる。テストが見ていない欄がないかを確かめるため
export const ACCEPTANCE_ROOT = process.env.MARKDAG_ORTHOGONAL_EDGES_ACCEPTANCE ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../testdata/acceptance/orthogonal-edges');

export type OrthogonalEdgesExample = FramesExample;
export const listExamples = (surface: Surface): OrthogonalEdgesExample[] => listExamplesIn(surface, ACCEPTANCE_ROOT);

// 期待の欄。geometry は配置と描いた線から、drawn は操作のあとの画面から測る
const GEOMETRY_KEYS = ['lines', 'frames', 'joins', 'badges', 'crossings', 'gaps', 'apart', 'columns', 'broken', 'broken_kinds', 'label_after_line'] as const;
export const DRAWN_KEYS = ['nodes', 'selected', 'diff_lines', 'draft', 'colors'] as const;
const SAME_KEYS = ['same_as_fresh', 'same_as_plain', 'motion'] as const;
const STEP_KEYS = ['press_fold', 'again_after', 'press_line', 'part', 'press_ground', 'set', 'update', 'link', 'release', 'expect'] as const;

function differences(expected: unknown, actual: unknown, path: string): string[] {
    const said = (value: unknown): string => JSON.stringify(value)?.slice(0, 400) ?? 'undefined';
    if (Array.isArray(expected)) {
        if (!Array.isArray(actual)) return [`${path}: ${said(expected)} のはずが ${said(actual)}`];
        if (expected.length !== actual.length) return [`${path}: ${expected.length} 件のはずが ${actual.length} 件 ${said(actual)}`];
        return expected.flatMap((item, index) => differences(item, actual[index], `${path}[${index}]`));
    }
    if (expected !== null && typeof expected === 'object') {
        if (actual === null || typeof actual !== 'object') return [`${path}: 値がない (${said(actual)})`];
        return Object.entries(expected).flatMap(([key, value]) => differences(value, (actual as Record<string, unknown>)[key], `${path}.${key}`));
    }
    const [, sign, limit] = (typeof expected === 'string' && /^(>=|<=|>|<)\s*(-?[\d.]+)$/.exec(expected)) || [];
    if (sign !== undefined && limit !== undefined) {
        const isMet = typeof actual === 'number' && { '>=': actual >= Number(limit), '<=': actual <= Number(limit), '>': actual > Number(limit), '<': actual < Number(limit) }[sign];
        return isMet ? [] : [`${path}: ${expected} のはずが ${said(actual)}`];
    }
    const isSame = typeof expected === 'number' && typeof actual === 'number' ? Math.abs(expected - actual) <= 0.5 : expected === actual;
    return isSame ? [] : [`${path}: ${said(expected)} のはずが ${said(actual)}`];
}
export const compare = (expected: unknown, actual: unknown, label = 'expect'): string[] => differences(expected, actual, label);

// 例の書き方のうち、テストが読まないもの。空でなければその例を落とす
export function specProblems({ id, spec, surface }: OrthogonalEdgesExample): string[] {
    const steps = (spec.steps ?? []) as Array<Record<string, unknown>>;
    const known = { library: ['same_gaps', ...GEOMETRY_KEYS], screen: [...GEOMETRY_KEYS, ...DRAWN_KEYS, ...SAME_KEYS], standalone: ['lines', 'different', 'extra', 'diagonal'] }[surface];
    const isOff = [spec.expect, ...steps.map((step) => step.expect)].some((expected) => ['same_as_fresh', 'same_as_plain'].some((key) => ![undefined, true].includes(expected?.[key])));
    const empty = Object.keys(spec.expect ?? {}).length === 0 ? [`${id}.expect: 比べる欄がない`] : [];
    return [
        ...unknownKeys(spec, ['kind', 'checks', 'spec', 'decisions', 'call', 'expect', ...(surface === 'screen' ? ['steps'] : [])], id),
        ...unknownKeys(spec.call, ['api', 'options', 'compare'], `${id}.call`),
        ...unknownKeys(spec.expect, ['diagnostics', ...known], `${id}.expect`),
        ...steps.flatMap((step, index) => [...unknownKeys(step, STEP_KEYS, `${id}.steps[${index}]`), ...unknownKeys(step.expect as Record<string, unknown> | undefined, ['diagnostics', ...known], `${id}.steps[${index}].expect`)]),
        ...empty,
        ...(isOff ? [`${id}: same_as_fresh と same_as_plain に書けるのは true だけ`] : []),
    ];
}
