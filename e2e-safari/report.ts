// 結果の表 (summary.json と summary.md) を書く部品。出力の置き場にある例ごとの result.json を全部集めて 1 つの表にする
// (例のまとまりごとに分けて回したときも、同じ置き場なら最後に 1 つの表になる)。まだ回していない例は「未実行」と書く。
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJson } from './env';
import type { Example } from './examples';
import { readResult, type ExampleResult } from './handlers';
import type { Verdict } from './judge';

export const VERDICTS: Verdict[] = ['通過', '失敗', '判断待ち', '環境待ち', '測れない', '未実行'];

export interface Summary {
    writtenAt: string;
    counts: Record<Verdict, number>;
    total: number;
    // 測れない例を除いて全部が通過か
    allPassed: boolean;
    results: Array<ExampleResult | { id: string; verdict: '未実行' }>;
    runs: unknown[];
}

export function countLine(counts: Record<Verdict, number>, total: number): string {
    return `通過 ${counts['通過']} / 失敗 ${counts['失敗']} / 判断待ち ${counts['判断待ち']} / 環境待ち ${counts['環境待ち']} / 測れない ${counts['測れない']} / 未実行 ${counts['未実行']} (全 ${total} 例)`;
}

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function writeSummary(out: string, examples: Example[], order: string[], runs: unknown[]): Summary {
    const ids = [...order.filter((id) => examples.some((e) => e.id === id)), ...examples.map((e) => e.id).filter((id) => !order.includes(id))];
    const results = ids.map((id) => readResult(out, id) ?? { id, verdict: '未実行' as const });
    const counts = Object.fromEntries(VERDICTS.map((v) => [v, results.filter((r) => r.verdict === v).length])) as Record<Verdict, number>;
    const allPassed = results.every((r) => r.verdict === '通過' || (r.verdict === '測れない' && r.id === 'visual/dpr-1'));
    const summary: Summary = { writtenAt: new Date().toISOString(), counts, total: results.length, allPassed, results, runs };
    writeJson(join(out, 'summary.json'), summary);
    const lines = [
        '# Safari の受け入れ (速さの例と見た目の例)',
        '',
        `書いた時刻: ${summary.writtenAt}。置き場: ${out}`,
        '',
        `件数: ${countLine(counts, results.length)}`,
        `全部が通過 (visual/dpr-1 の測れないを除く): ${allPassed ? 'はい' : 'いいえ'}`,
        '',
        '## 例ごとの結果',
        '',
        '| 例 | 判定 | 数値 | 通過しなかった理由 | 切り抜き | 回した時刻 | 分 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...results.map((r) => {
            if (!('summary' in r)) return `| ${r.id} | ${r.verdict} | - | - | - | - | - |`;
            const crops = r.crops.slice(0, 6).join('<br>') + (r.crops.length > 6 ? `<br>(ほか ${r.crops.length - 6})` : '');
            return `| ${r.id} | ${r.verdict} | ${cell(r.summary)} | ${cell(r.reasons.slice(0, 8).join(' / ') + (r.reasons.length > 8 ? ` (ほか ${r.reasons.length - 8})` : ''))} | ${crops || '-'} | ${r.runAt} | ${Math.round(r.durationMs / 6000) / 10} |`;
        }),
        '',
        '## 参考の数値 (合否には使わない)',
        '',
        ...results.flatMap((r) => ('references' in r && r.references && r.references.length > 0 ? [`### ${r.id}`, '', ...r.references.map((line) => `- ${line}`), ''] : [])),
        '## 回した回',
        '',
        ...runs.map((run) => `- ${JSON.stringify(run)}`),
        '',
    ];
    writeFileSync(join(out, 'summary.md'), lines.join('\n'));
    return summary;
}
