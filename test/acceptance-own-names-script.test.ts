// 受け入れの例 own-names の script の面。置き場の script/ の例を 1 件ずつ回す。
// 例の command (リポジトリの根で打つ `npm run --silent check -- <文書>`) の引数を、npm の check のスクリプト
// (文書を検査するスクリプト。ビルドした配布物を読む) に渡して npx で起動し、終了コードと標準出力の全体を expect.yaml の期待と照合する。
// 先に npm run build が済んでいること。期待はここに写さない。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPROVED_COUNTS, compareValue, contentsOf, exampleNames, listExamples, REPO_ROOT, unknownKeys, type OwnNamesExample } from './acceptance/own-names-examples';

const EXAMPLES = listExamples('script');
const COMMAND_HEAD = 'npm run --silent check -- ';
// vite-node の起動を含めて 1 件の上限
const TIMEOUT = 120_000;

function checkScript(): string[] {
    const scripts = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
    const check = scripts.check;
    if (check === undefined) throw new Error('package.json に check のスクリプトがない');
    return check.trim().split(/\s+/);
}

function runScript(example: OwnNamesExample): string[] {
    const { spec } = contentsOf(example);
    const problems = unknownKeys(spec, ['kind', 'checks', 'command', 'how', 'expect'], example.id);
    const command = String(spec.command ?? '').trim();
    if (!command.startsWith(COMMAND_HEAD)) return [...problems, `command: 「${COMMAND_HEAD}<文書>」の形でない: ${command}`];
    const args = command.slice(COMMAND_HEAD.length).trim().split(/\s+/);
    const want = spec.expect as Record<string, unknown>;
    problems.push(...unknownKeys(want, ['exit', 'stdout'], 'expect'));
    if (!('exit' in want) || !('stdout' in want)) problems.push('expect: exit と stdout の両方を書く');

    const ran = spawnSync('npx', [...checkScript(), ...args], { cwd: REPO_ROOT, encoding: 'utf8', timeout: TIMEOUT });
    if (ran.error) return [...problems, `起動できない: ${ran.error.message}`];
    problems.push(...compareValue(`exit (stderr: ${JSON.stringify(ran.stderr)})`, want.exit, ran.status));
    problems.push(...compareValue('stdout', want.stdout, ran.stdout));
    return problems;
}

describe('受け入れの例 own-names: script', () => {
    const ran: string[] = [];

    it('例の数: 承認した数と、ディレクトリにある例の数が同じ', () => {
        expect(exampleNames('script').length).toBe(APPROVED_COUNTS.script);
        expect(EXAMPLES.map((example) => example.name)).toEqual(exampleNames('script'));
    });

    for (const example of EXAMPLES) {
        it(
            `${example.id} (${example.spec?.kind ?? '?'})`,
            () => {
                ran.push(example.id);
                expect(runScript(example)).toEqual([]);
            },
            TIMEOUT,
        );
    }

    // 上の例の試験のあとに回る (同じ describe の中は書いた順に 1 つずつ回る)
    it('回した例の数: ディレクトリにある例の数と同じ', () => {
        expect(ran).toEqual(exampleNames('script').map((name) => `script/${name}`));
    });
});
