// 説明書を読み、コード例の型・コード例の実行・表の名前・大きさの確かめを並べて行い、ずれをまとめる。
// ビルドと出力は呼び出す側が行う。ここが受け取るのは、ビルドを終えたパッケージの場所と対応表
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { drawExamples } from './draw';
import { canBlockNetwork, checkExamples, runExamples, type DocExamples, type ExampleSpec, type Given } from './examples';
import { DocError, readBlocks, readHeadings, readTables, type Checked, type Problem } from './markdown';
import { checkSizes, type SizeClaim } from './sizes';
import { checkTables, type DocTables, type SkippedTable, type TableSpec } from './tables';
import { createSandbox } from './types';

export interface EvalSpec {
    docs: string[];
    // 表を比べる文書
    tablesIn: string;
    givens: Record<string, Given>;
    examples: ExampleSpec[];
    tables: TableSpec[];
    skippedTables: SkippedTable[];
    sizes: SizeClaim[];
}

export interface EvalOptions {
    brotliCache: string;
    exportPage: (path: string) => Promise<Buffer>;
    blocksNetwork?: boolean;
}

export interface EvalCounts {
    examples: number;
    runs: number;
    tables: number;
    sizes: number;
}

export interface EvalResult {
    problems: Problem[];
    // ずれではない知らせ
    notices: string[];
    checked: EvalCounts;
}

const NOTHING: Checked = { problems: [], checked: 0 };

// 1 つの単位を確かめる。例外もずれの 1 件にして、ほかの単位の確かめを続ける
async function unit(name: string, run: () => Checked | Promise<Checked>): Promise<Checked> {
    try {
        return await run();
    } catch (error) {
        return { problems: [{ at: error instanceof DocError ? error.at : name, message: error instanceof Error ? error.message : String(error) }], checked: 0 };
    }
}

// 配布物の全部のファイルの名前・大きさ・更新時刻。読めなければ null
function snapshot(dist: string): string | null {
    try {
        return readdirSync(dist, { recursive: true, encoding: 'utf8' })
            .sort()
            .map((file) => {
                const { size, mtimeMs } = statSync(join(dist, file));
                return `${file}:${size}:${mtimeMs}`;
            })
            .join('\n');
    } catch {
        return null;
    }
}

// 文書の順、行の順に並べる。文書の行を指さないものは最後
function inOrder(problems: Problem[], docs: string[]): Problem[] {
    const placeOf = ({ at }: Problem): [number, number] => {
        const [, doc = at, line = '0'] = /^(.*):(\d+)$/.exec(at) ?? [];
        const index = docs.indexOf(doc);
        return [index < 0 ? docs.length : index, Number(line)];
    };
    return problems
        .map((problem) => ({ problem, place: placeOf(problem) }))
        .sort((a, b) => a.place[0] - b.place[0] || a.place[1] - b.place[1])
        .map(({ problem }) => problem);
}

export async function evaluate(root: string, spec: EvalSpec, { brotliCache, exportPage, blocksNetwork = canBlockNetwork }: EvalOptions): Promise<EvalResult> {
    const dist = join(root, 'dist');
    const before = snapshot(dist);
    const docs: Array<DocExamples & DocTables & { text: string }> = [];
    const reading = spec.docs.map((doc) =>
        unit(doc, () => {
            const text = readFileSync(join(root, doc), 'utf8');
            docs.push({ doc, text, headings: readHeadings(doc, text), blocks: readBlocks(doc, text), tables: readTables(doc, text) });
            return NOTHING;
        }),
    );
    const read = await Promise.all(reading);
    // 読めなかった文書を指す項目は、文書の側のずれを出してあるので比べない
    const unread = spec.docs.filter((doc) => !docs.some((item) => item.doc === doc));
    const readable = <Entry extends { doc: string }>(entries: Entry[]): Entry[] => entries.filter((entry) => !unread.includes(entry.doc));
    const examples = readable(spec.examples);
    const tabled = docs.find((item) => item.doc === spec.tablesIn);

    const sandbox = createSandbox(root);
    try {
        const [typed, ran, drawn, compared, measured] = await Promise.all([
            unit('コード例の型', () => checkExamples(sandbox, docs, { givens: spec.givens, examples })),
            unit('コード例の実行', () => runExamples(sandbox, root, docs, examples, { blocksNetwork })),
            unit('コード例の図', () => drawExamples(root, docs, examples)),
            unit('表の名前', () => (tabled ? checkTables(sandbox, tabled, { tables: spec.tables, skipped: spec.skippedTables }) : NOTHING)),
            unit('大きさ', () => checkSizes(docs, readable(spec.sizes), { dist, brotliCache, exportPage })),
        ]);
        const checked: EvalCounts = { examples: typed.checked, runs: ran.checked + drawn.checked, tables: compared.checked, sizes: measured.checked };
        const notices = blocksNetwork ? [] : ['この Node では通信を止められないので、コード例の実行を飛ばした'];
        // 途中で入れ替わった配布物と比べた結果は、合っていてもいなくても当てにならない
        const after = snapshot(dist);
        if (before === null || before !== after) return { problems: [{ at: 'dist', message: '確かめている間に dist が作り直された。もう一度実行する' }], notices, checked };
        return { problems: inOrder([...read, typed, ran, drawn, compared, measured].flatMap(({ problems }) => problems), spec.docs), notices, checked };
    } finally {
        sandbox.remove();
    }
}

const seconds = (ms: number): string => (ms / 1000).toFixed(1);

export function summaryOf(problems: number, { examples, runs, tables, sizes }: EvalCounts, time: { total: number; build: number }): string {
    return `eval: ずれ ${problems} 件 (コード例 ${examples}、うち実行 ${runs}、表 ${tables}、大きさ ${sizes} を確かめた。${seconds(time.total)} 秒、うちビルド ${seconds(time.build)} 秒)`;
}
