// 受け入れの例 (testdata/acceptance/pan-zoom-perf/<speed|visual>/<名前>/expect.yaml) を読む部品。例のファイルは読むだけで書き換えない。
// 期待の線 (fps、p95、最長フレーム、U4 の線) はコードに写さず expect.yaml の expect の文から読む。読めない文や知らない項目があれば、その例を失敗にする
// (例を消したり期待を足したりしても黙って緑にならないように)。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { U4 } from './compare';
import { ACCEPTANCE } from './inputs';

// 承認した例の数 (2026-11-09 の例の承認の関門)。例のフォルダを消して緑になるのを防ぐ
export const APPROVED_COUNTS = { speed: 14, visual: 25 } as const;

export type Kind = 'speed' | 'visual';

export interface Example {
    id: string;
    kind: Kind;
    name: string;
    dir: string;
    spec: Record<string, unknown>;
}

export function loadExamples(): { examples: Example[]; problems: string[] } {
    const problems: string[] = [];
    const examples: Example[] = [];
    for (const kind of ['speed', 'visual'] as const) {
        const base = join(ACCEPTANCE, kind);
        const names = existsSync(base)
            ? readdirSync(base, { withFileTypes: true })
                  .filter((entry) => entry.isDirectory())
                  .map((entry) => entry.name)
                  .sort()
            : [];
        if (names.length !== APPROVED_COUNTS[kind]) problems.push(`${kind} の例が ${names.length} 個です (承認した数は ${APPROVED_COUNTS[kind]})`);
        for (const name of names) {
            const file = join(base, name, 'expect.yaml');
            if (!existsSync(file)) {
                problems.push(`${kind}/${name} に expect.yaml がありません`);
                continue;
            }
            const spec = (parseYaml(readFileSync(file, 'utf8')) ?? {}) as Record<string, unknown>;
            examples.push({ id: `${kind}/${name}`, kind, name, dir: join(base, name), spec });
        }
    }
    return { examples, problems };
}

// ---- 期待の文を読む ----

export class ExpectationError extends Error {
    override name = 'ExpectationError';
}

export function section(example: Example, key: string): Record<string, unknown> {
    const value = example.spec[key];
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ExpectationError(`${example.id} の ${key} がありません`);
    return value as Record<string, unknown>;
}

// expect の項目が、道具が読む項目だけであることを確かめる (知らない項目は確かめずに通すことになるので失敗にする)
export function expectKeys(example: Example, known: string[]): Record<string, unknown> {
    const expect = section(example, 'expect');
    const unknown = Object.keys(expect).filter((key) => !known.includes(key));
    if (unknown.length > 0) throw new ExpectationError(`${example.id} の expect に道具が読まない項目があります: ${unknown.join('、')}`);
    const missing = known.filter((key) => !(key in expect));
    if (missing.length > 0) throw new ExpectationError(`${example.id} の expect に ${missing.join('、')} がありません`);
    return expect;
}

const text = (example: Example, key: string, value: unknown): string => {
    if (typeof value !== 'string') throw new ExpectationError(`${example.id} の ${key} が文字ではありません (${JSON.stringify(value)})`);
    return value;
};

// 「57 以上 (2 回とも)」「40fps 以上」の数
export function atLeast(example: Example, key: string, value: unknown): { min: number; everyRun: boolean } {
    const s = text(example, key, value);
    const match = /([0-9]+(?:\.[0-9]+)?)\s*(?:fps\s*)?以上/.exec(s);
    if (!match?.[1]) throw new ExpectationError(`${example.id} の ${key} の「以上」の数を読めません: ${s}`);
    return { min: Number(match[1]), everyRun: /2 回とも/.test(s) };
}

// 「20ms 以下」「500ms 以下」の数
export function atMostMs(example: Example, key: string, value: unknown): number {
    const s = text(example, key, value);
    const match = /([0-9]+(?:\.[0-9]+)?)\s*ms\s*以下/.exec(s);
    if (!match?.[1]) throw new ExpectationError(`${example.id} の ${key} の「ms 以下」の数を読めません: ${s}`);
    return Number(match[1]);
}

// U4 の線の文。数が書いてあれば、道具の線 (compare.ts の U4) と同じことを確かめる (違えば道具か例の誤りとして失敗にする)
export function u4Rule(example: Example, value: unknown): { allowAccepted: boolean } {
    const s = text(example, 'U4 の線', value);
    const strong = /([0-9]+)\/255 を超える差 ([0-9]+) 画素/.exec(s);
    const ratio = /差のある画素 ([0-9.]+)% 以下/.exec(s);
    if (strong && (Number(strong[1]) !== U4.strong || Number(strong[2]) !== U4.maxStrongPixels)) throw new ExpectationError(`${example.id} の U4 の線 (${s}) が道具の線と違います`);
    if (ratio && Number(ratio[1]) / 100 !== U4.maxDiffRatio) throw new ExpectationError(`${example.id} の U4 の線 (${s}) が道具の線と違います`);
    if (!/合格|32\/255/.test(s)) throw new ExpectationError(`${example.id} の U4 の線を読めません: ${s}`);
    return { allowAccepted: /許した/.test(s) };
}

// G2 の文 (「差 0」)
export function g2Rule(example: Example, value: unknown): void {
    const s = text(example, 'G2', value);
    if (!/差 0/.test(s)) throw new ExpectationError(`${example.id} の G2 を読めません: ${s}`);
}

export function stringList(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export const isSha256 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
