// 受け入れの例 own-names (置き場の <面>/<名前>/) を読む道具。vitest と playwright の両方から使う (Node の側だけで動く)。
// 例のファイルは読むだけで書き換えない。期待はテストのコードに写さず、expect.yaml から読む。
// 面のディレクトリの下にあるディレクトリは全部を例として返し (input.md か expect.yaml が欠けていても落とさない)、
// どのランナーも「ディレクトリにある例の数 = 回した例の数」になるようにする。置き場の一番上にある体験の頁のファイルは例ではないので数えない。
// 照合は「食い違いの一覧」を返す形にして、どちらの試験の道具でも expect(problems).toEqual([]) で落とせるようにする。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseYaml } from 'yaml';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// MARKDAG_OWN_NAMES_ACCEPTANCE で別の置き場 (例を写して期待を変えた一時の置き場など) を指せる。期待を変えた例で試験が落ちることを確かめるため
export const ACCEPTANCE_ROOT = process.env.MARKDAG_OWN_NAMES_ACCEPTANCE ?? join(REPO_ROOT, 'testdata/acceptance/own-names');

export type Surface = 'screen' | 'library' | 'cli' | 'script';

// 承認した例の数。例のディレクトリを消して緑になるのを防ぐ
export const APPROVED_COUNTS: Record<Surface, number> = { screen: 27, library: 16, cli: 5, script: 5 };

export interface OwnNamesExample {
    id: string;
    surface: Surface;
    name: string;
    dir: string;
    // input.md と expect.yaml の中身。欠けていれば null (ランナーはその例を落とす)
    input: string | null;
    spec: Record<string, any> | null;
}

export function exampleNames(surface: Surface): string[] {
    const base = join(ACCEPTANCE_ROOT, surface);
    return readdirSync(base, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
}

export function listExamples(surface: Surface): OwnNamesExample[] {
    return exampleNames(surface).map((name) => {
        const dir = join(ACCEPTANCE_ROOT, surface, name);
        const inputPath = join(dir, 'input.md');
        const expectPath = join(dir, 'expect.yaml');
        return {
            id: `${surface}/${name}`,
            surface,
            name,
            dir,
            input: existsSync(inputPath) ? readFileSync(inputPath, 'utf8') : null,
            spec: existsSync(expectPath) ? ((parseYaml(readFileSync(expectPath, 'utf8')) ?? {}) as Record<string, any>) : null,
        };
    });
}

// input.md と expect.yaml がそろった例の中身。欠けていれば投げる (例を黙って飛ばさない)
export function contentsOf(example: OwnNamesExample): { input: string; spec: Record<string, any> } {
    if (example.input === null) throw new Error(`${example.id}: input.md がない`);
    if (example.spec === null) throw new Error(`${example.id}: expect.yaml がない`);
    return { input: example.input, spec: example.spec };
}

// 知らない欄が期待にあれば落とす (新しい欄を黙って見逃さないため)
export function unknownKeys(values: unknown, known: readonly string[], label: string): string[] {
    if (values === null || typeof values !== 'object' || Array.isArray(values)) return [`${label}: 写像でない: ${JSON.stringify(values)}`];
    const extra = Object.keys(values).filter((key) => !known.includes(key));
    return extra.length === 0 ? [] : [`${label}: テストが読まない欄がある: ${extra.join(', ')}`];
}

// px の数の文字 (例 21.44px)。計算した値の小数の桁はブラウザごとに違う (webkit は h1 の余白を 21.4375px と返す) ので、
// 期待と実際がどちらもこの形なら差が PX_TOLERANCE 未満を同じとみなす。ほかの値は厳密に比べる
const PX_VALUE = /^-?(?:\d+(?:\.\d*)?|\.\d+)px$/;
export const PX_TOLERANCE = 0.01;
// 浮動小数の引き算の誤差で、差がちょうど 0.01px の 2 つ (2.03px と 2.02px など) を同じとみなさないための余裕
const FLOAT_SLACK = 1e-9;

// 期待と実際が同じか。写像はキーの集まりと値、並びは順と値まで同じであること (YAML の写像のキーの順は問わない)。
// 写像と並びの中の値も同じ規則で比べる
export function sameValue(expected: unknown, actual: unknown): boolean {
    if (typeof expected === 'string' && typeof actual === 'string' && PX_VALUE.test(expected) && PX_VALUE.test(actual)) {
        return Math.abs(Number.parseFloat(expected) - Number.parseFloat(actual)) < PX_TOLERANCE - FLOAT_SLACK;
    }
    if (Array.isArray(expected) && Array.isArray(actual)) {
        return expected.length === actual.length && expected.every((item, index) => sameValue(item, actual[index]));
    }
    const isPlainMap = (value: unknown): value is Record<string, unknown> =>
        value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
    if (isPlainMap(expected) && isPlainMap(actual)) {
        const keys = Object.keys(expected);
        return keys.length === Object.keys(actual).length && keys.every((key) => Object.hasOwn(actual, key) && sameValue(expected[key], actual[key]));
    }
    return isDeepStrictEqual(expected, actual);
}

// 期待と実際の照合 (同じかどうかは sameValue)
export function compareValue(label: string, expected: unknown, actual: unknown): string[] {
    return sameValue(expected, actual) ? [] : [`${label}: 期待 ${JSON.stringify(expected)}、実際 ${JSON.stringify(actual)}`];
}

// 並びの照合。違うときは違う番目を全部挙げる (ノードの並びのように長いものの差を読みやすくするため)
export function compareRows(label: string, expected: unknown, actual: unknown[]): string[] {
    if (!Array.isArray(expected)) return [`${label}: 期待が並びでない: ${JSON.stringify(expected)}`];
    if (sameValue(expected, actual)) return [];
    const problems: string[] = [];
    if (expected.length !== actual.length) problems.push(`${label}: 期待 ${expected.length} 件、実際 ${actual.length} 件`);
    for (let index = 0; index < Math.max(expected.length, actual.length); index++) {
        if (!sameValue(expected[index], actual[index])) problems.push(`${label}[${index}]: 期待 ${JSON.stringify(expected[index] ?? null)}、実際 ${JSON.stringify(actual[index] ?? null)}`);
    }
    return problems;
}
