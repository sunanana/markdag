// 説明書の表に並べた名前と行ごとの欄を、公開の型と比べる。表 1 つを検査用のファイル 1 つにし、名前 1 つの検査を 1 行に置いて、
// 誤りの出た行から表のどの行の何のずれかを引く。どの表をどの型と比べるかは、対応表から受け取る
import { readCell, SPEC_FILE, splitPairs, type CellNames, type Checked, type DocTable, type Heading, type Problem } from './markdown';
import { checkFiles, leftNames, NONE_HELPER, type CheckFile, type Sandbox, type TscMessage } from './types';

// 見出しと、表の見出しの行で、説明書の表を指す
interface TableAddress {
    heading: string;
    header: string[];
}

export interface TableSpec extends TableAddress {
    // ずれの文に出す、名前の集まりの呼び名
    label: string;
    // 1 列目に並ぶはずの名前の全部になる型の式
    names: string;
    // 行ごとの欄の一覧。column は列の名前、of は 1 列目の名前 1 つから、その行に並ぶはずの欄の全部になる型の式を作る
    fields?: { column: string; of: (name: string) => string };
}

export interface SkippedTable extends TableAddress {
    why: string;
}

export interface TableTable {
    tables: TableSpec[];
    skipped: SkippedTable[];
}

export interface DocTables {
    doc: string;
    headings: Heading[];
    tables: DocTable[];
}

const addressOf = ({ heading, header }: TableAddress): string => `「${heading}」の | ${header.join(' | ')} |`;

// 対応表の項目を表に結び付ける。結び付かない項目も、項目の無い表もずれにする (表を足したときに、照合するかを決められるように)
function matchSpecs({ doc, headings, tables }: DocTables, { tables: specs, skipped }: TableTable): { matched: Map<DocTable, TableSpec>; problems: Problem[] } {
    const matched = new Map<DocTable, TableSpec>();
    const problems = new Map<string, Problem>();
    const add = (at: string, message: string): void => void problems.set(`${at}: ${message}`, { at, message });
    const known = new Set<DocTable>();
    for (const entry of [...specs, ...skipped]) {
        const found = tables.filter((table) => addressOf(table) === addressOf(entry));
        const secondHeading = headings.filter((heading) => heading.text === entry.heading)[1];
        const [table, second] = found;
        if (secondHeading) add(`${doc}:${secondHeading.line}`, `同じ見出しが 2 つあり、対応表の指す表が決まらない: ${entry.heading}`);
        else if (second) add(`${doc}:${second.line}`, `同じ見出しの下に同じ列の表が 2 つあり、対応表の指す表が決まらない: ${addressOf(entry)}`);
        else if (!table) add(SPEC_FILE, `対応表の表が説明書に無い: ${addressOf(entry)}`);
        else if (known.has(table)) add(SPEC_FILE, `対応表の 2 つの項目が同じ表を指している: ${addressOf(entry)}`);
        else if ('names' in entry) matched.set(table, entry);
        for (const item of found) known.add(item);
    }
    for (const table of tables) if (!known.has(table)) add(`${doc}:${table.line}`, `照合するかが対応表に無い表: ${addressOf(table)}`);
    return { matched, problems: [...problems.values()] };
}

interface Listed {
    name: string;
    line: number;
}

// 比べる集まり 1 つ。owner は、行ごとの欄のときの、その行の名前
interface Subject {
    word: '名前' | '欄';
    label: string;
    owner?: string;
}

// 検査用のファイルの 1 行。name があれば余りの検査、無ければ抜けの検査
interface Check {
    subject: Subject;
    line: number;
    name?: string;
}

interface Sheet {
    table: DocTable;
    spec: TableSpec;
    file: CheckFile;
    checks: Map<number, Check>;
    // 型を見る前に分かったずれ
    problems: Array<{ line: number; message: string }>;
}

const NAME = /^[A-Za-z_$][\w$-]*$/;
const HEAD = (names: string): string[] => [NONE_HELPER, 'declare function has<Name>(name: Name): void;', `type Names = ${names};`];

const quoted = (names: string[]): string => names.map((name) => `\`${name}\``).join('、');

// 行の名前それぞれの欄。名前とセルが同じ数に / で分かれていれば順に組にし、分かれていなければ、どの名前もセルの欄を全部持つものとする。
// まとめて比べると、組の取り違えが見えない。text は読むセルの文字、owners はそれを欄に持つ名前
function fieldsOf(names: string[], cell: string): Array<{ owners: string[]; text: string }> {
    if (names.length === 0) return [];
    const parts = splitPairs(cell);
    return parts.length === names.length ? names.map((owner, index) => ({ owners: [owner], text: parts[index] ?? '' })) : [{ owners: names, text: cell }];
}

// セルの、名前として読めない書き方。label はそのセルの呼び名
function misspelled({ crowded, stray }: CellNames, label: string): string[] {
    const found = crowded.map((code) => `名前は 1 つずつ \` で囲む: ${label}: \`${code}\``);
    return stray === '' ? found : [...found, `\` で囲んでいない文字がある: ${label}: ${stray}`];
}

// 欄が無いことを表す書き方。ほかの書き方を通すと、` を付け忘れた欄が「無い」と読まれる
const NO_FIELDS = 'none';

// 欄のセルの、読めない書き方
function misspelledFields(text: string, cell: CellNames, label: string): string[] {
    if (cell.names.length > 0 || (cell.stray !== '' && cell.stray !== NO_FIELDS)) return misspelled(cell, label);
    return text === '' || cell.stray === NO_FIELDS ? [] : [`欄が無いことは、空のセルか ${NO_FIELDS} で書く: ${label}: ${text}`];
}

function sheetOf(table: DocTable, spec: TableSpec, unit: string): Sheet {
    const lines = HEAD(spec.names);
    const checks: Sheet['checks'] = new Map();
    const problems: Sheet['problems'] = [];

    const compare = (subject: Subject, type: string, listed: Listed[], line: number): void => {
        const names = new Set<string>();
        for (const item of listed) {
            if (names.has(item.name)) problems.push({ line: item.line, message: `同じ${subject.word}が 2 回並んでいる: ${subject.label}: \`${item.name}\`` });
            else if (!NAME.test(item.name)) problems.push({ line: item.line, message: `${subject.word}として読めない: ${subject.label}: \`${item.name}\`` });
            else names.add(item.name);
        }
        const union = [...names].map((name) => `'${name}'`).join(' | ') || 'never';
        lines.push(`none<\`+\${Exclude<${type}, ${union}> & string}\`>();`);
        checks.set(lines.length, { subject, line });
        for (const item of listed) {
            if (!names.delete(item.name)) continue;
            lines.push(`has<${type}>('${item.name}');`);
            checks.set(lines.length, { subject, line: item.line, name: item.name });
        }
    };

    if (table.rows.length === 0) problems.push({ line: table.line, message: `表に行が無い: ${spec.label}` });
    const rows = table.rows.map((row) => ({ ...row, ...readCell(row.cells[0] ?? '') }));
    for (const row of rows) {
        const messages = row.names.length === 0 ? [`名前の無い行: ${spec.label}: ${row.cells[0] ?? ''}`] : misspelled(row, spec.label);
        for (const message of messages) problems.push({ line: row.line, message });
    }
    compare({ word: '名前', label: spec.label }, 'Names', rows.flatMap((row) => row.names.map((name) => ({ name, line: row.line }))), table.line);

    if (spec.fields) {
        const column = table.header.indexOf(spec.fields.column);
        if (column < 0) throw new Error(`対応表の欄の列が表に無い: ${addressOf(spec)} の ${spec.fields.column}`);
        for (const row of rows) {
            for (const { owners, text } of fieldsOf(row.names.filter((name) => NAME.test(name)), row.cells[column] ?? '')) {
                const labelOf = (names: string[]): string => `${spec.label} の ${quoted(names)}`;
                const cell = readCell(text);
                for (const message of misspelledFields(text, cell, labelOf(owners))) problems.push({ line: row.line, message });
                const fields = cell.names.map((name) => ({ name, line: row.line }));
                for (const owner of owners) compare({ word: '欄', label: labelOf([owner]), owner }, spec.fields.of(owner), fields, row.line);
            }
        }
    }
    return { table, spec, file: { unit, name: `${unit}.ts`, text: lines.join('\n') }, checks, problems };
}

// 名前を比べた結果の誤り (型の引数と、関数の引数が合わない)。ほかの誤りなら、比べる前に型の式が解けていない
const COMPARED = new Set([2344, 2345]);

function explain({ table, spec, checks, problems: known }: Sheet, messages: TscMessage[]): Problem[] {
    const problems = [...known];
    const broken = messages.find((message) => message.line <= HEAD('').length);
    if (broken) return [{ at: `${table.doc}:${table.line}`, message: `対応表の型の式が解けない: ${spec.label}: ${broken.text}` }];

    const absent = new Set<string>();
    const unresolved = new Set<Subject>();
    for (const [line, { subject, line: at, name }] of checks) {
        const found = messages.filter((message) => message.line === line);
        const [first] = found;
        // 型に無い名前の欄は比べようがない
        if (!first || unresolved.has(subject) || (subject.owner !== undefined && absent.has(subject.owner))) continue;
        const other = found.find((message) => !COMPARED.has(message.code));
        const left = leftNames(first.text);
        if (other) {
            unresolved.add(subject);
            problems.push({ line: at, message: `対応表の型の式が解けない: ${subject.label}: ${other.text}` });
        } else if (name !== undefined) {
            if (subject.owner === undefined) absent.add(name);
            problems.push({ line: at, message: `型に無い${subject.word}: ${subject.label}: \`${name}\`` });
        } else if (left.length > 0) problems.push({ line: at, message: `表に無い${subject.word}: ${subject.label}: ${quoted(left)}` });
        // 名前を 1 つも読めないときも、抜けがあることは分かっているので黙って捨てない
        else problems.push({ line: at, message: `表に無い${subject.word}がある: ${subject.label}: ${first.text}` });
    }
    const stray = messages.find((message) => !checks.has(message.line));
    if (stray) problems.push({ line: table.line, message: `表を確かめられない: ${spec.label}: ${stray.text}` });
    return problems.sort((a, b) => a.line - b.line).map(({ line, message }) => ({ at: `${table.doc}:${line}`, message }));
}

export async function checkTables(sandbox: Sandbox, doc: DocTables, table: TableTable): Promise<Checked> {
    const { matched, problems } = matchSpecs(doc, table);
    const sheets = [...matched].map(([item, spec], index) => sheetOf(item, spec, `table-${index + 1}`));
    const messages = await checkFiles(sandbox, 'tables', sheets.map((sheet) => sheet.file));
    const stray = messages.find((message) => !sheets.some((sheet) => sheet.file.name === message.file));
    if (stray) throw new Error(`検査用ではないファイルの誤り: ${stray.file}:${stray.line}: ${stray.text}`);
    const found = sheets.flatMap((sheet) => explain(sheet, messages.filter((message) => message.file === sheet.file.name)));
    return { problems: [...problems, ...found], checked: sheets.length };
}
