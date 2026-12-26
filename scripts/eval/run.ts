// 説明書 (使い方の文書と README) が今の API と合っているかを確かめる入口。ずれを「文書:行: 文」で全部出し、1 件でもあれば終了コードを 1 にする。
// いつも初めにビルドして、公開したときと同じ型とファイルを相手にする (古い配布物と比べて、合っていると言わないように)
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, summaryOf } from './evaluate';
import { exportPage } from './sizes';
import { DOCS, EXAMPLES, GIVENS, SIZES, SKIPPED_TABLES, TABLES, USAGE } from './spec';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// 次の回にも使う控え。毎回作って消す一時フォルダとは分ける
const BROTLI_CACHE = join(ROOT, 'node_modules/.cache/markdag-eval/brotli.json');

// cargo が足りない依存を取りに行かず、失敗するようにする
function build(): boolean {
    const result = spawnSync('npm', ['run', 'build'], { cwd: ROOT, env: { ...process.env, CARGO_NET_OFFLINE: 'true' }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.status === 0) return true;
    console.error(`${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `${result.error.message}\n` : ''}`);
    console.error('eval: ビルドが失敗したので確かめていない');
    return false;
}

const start = performance.now();
if (build()) {
    const built = performance.now();
    const spec = { docs: DOCS, tablesIn: USAGE, givens: GIVENS, examples: EXAMPLES, tables: TABLES, skippedTables: SKIPPED_TABLES, sizes: SIZES };
    const { problems, notices, checked } = await evaluate(ROOT, spec, { brotliCache: BROTLI_CACHE, exportPage: (path) => exportPage(ROOT, path) });
    for (const { at, message } of problems) console.log(`${at}: ${message}`);
    for (const notice of notices) console.log(`eval: ${notice}`);
    console.log(summaryOf(problems.length, checked, { total: performance.now() - start, build: built - start }));
    process.exitCode = problems.length > 0 ? 1 : 0;
} else process.exitCode = 1;
