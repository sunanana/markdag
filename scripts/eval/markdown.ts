// Markdown の説明書から、確かめる相手 (コード例、表、見出し、文) を行番号つきで取り出す。ファイルは読まない純粋な関数だけを置く。
// 読むのは説明書で使う書き方だけで、Markdown の全部ではない。囲みの読み違いは、続くコード例が黙って検査から外れることになるので、
// 読めない囲みは飛ばさずに例外にする

// 見つけたずれ。at は「文書:行」か、説明書の側に行が無いときは直す相手
export interface Problem {
    at: string;
    message: string;
}

// 確かめの結果。checked は確かめた相手の数
export interface Checked {
    problems: Problem[];
    checked: number;
}

// 説明書と対応表が食い違い、説明書の側に行が無いときの at
export const SPEC_FILE = 'scripts/eval/spec.ts';

// コード例。code は字下げも含めて元のまま。line は code の 1 行目の、文書での行番号 (1 始まり)
export interface CodeBlock {
    doc: string;
    // 直前の見出し (# を除いたまま)。見出しより前にあるものは空文字
    heading: string;
    // 同じ見出しの下のコード例の中での番号 (1 始まり)
    index: number;
    lang: 'ts' | 'js';
    // html から取り出した script の種類 (ブラウザで動くもの。classic は type="module" でないもの)。囲みそのものがコード例なら null
    script: 'classic' | 'module' | null;
    line: number;
    code: string;
}

// 表。cells は両端の空白を除いた、\| を | に戻した文字。数は header にそろえてある
export interface DocTable {
    doc: string;
    heading: string;
    header: string[];
    line: number;
    rows: Array<{ line: number; cells: string[] }>;
}

export interface Heading {
    line: number;
    text: string;
}

// 説明書の決まった行で読めなくなったこと。at は「文書:行」
export class DocError extends Error {
    readonly at: string;

    constructor(doc: string, line: number, message: string) {
        super(message);
        this.name = 'DocError';
        this.at = `${doc}:${line}`;
    }
}

type Part =
    | { kind: 'heading'; line: number; text: string }
    // line は中身の 1 行目
    | { kind: 'fence'; line: number; info: string; code: string }
    | { kind: 'text'; line: number; text: string };

const LANGS = new Map<string, 'ts' | 'js' | 'html'>([
    ['ts', 'ts'],
    ['typescript', 'ts'],
    ['js', 'js'],
    ['javascript', 'js'],
    ['html', 'html'],
]);

// ` の囲みの言葉に ` は入らない (入るものは、行の途中で閉じる文の中のコード)
const FENCE = /^([ \t]*)(`{3,}(?!.*`)|~{3,})[ \t]*(.*?)[ \t]*$/;
const FENCE_AFTER_MARKER = /^[ \t]*((?:(?:>|[-*+]|\d+[.)])[ \t]*)+)(?:`{3,}(?!.*`)|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?=[ \t]|$)(.*)$/;
const CLOSING_HASHES = /[ \t]+#+[ \t]*$/;

interface Fence {
    indent: string;
    mark: string;
    info: string;
}

function fenceOf(line: string): Fence | null {
    const match = FENCE.exec(line);
    return match ? { indent: match[1] ?? '', mark: match[2] ?? '', info: match[3] ?? '' } : null;
}

// 閉じる行の番号 (0 始まり) を探す。無ければ例外にする。
// 言葉つきの囲みを中に書くと、その閉じる行で外側も閉じてしまう。閉じ忘れと見分けられないので、どちらの直し方も伝える
function closingLine(doc: string, lines: string[], opened: number, opening: Fence): number {
    for (let at = opened + 1; at < lines.length; at += 1) {
        const fence = fenceOf(lines[at] ?? '');
        if (!fence || !fence.mark.startsWith(opening.mark)) continue;
        if (fence.info !== '') {
            const longer = fence.mark + fence.mark.charAt(0);
            throw new DocError(
                doc,
                opened + 1,
                `コードの囲みが閉じる前に、${at + 1} 行目で次の囲みが始まる。閉じ忘れなら、その前に ${opening.mark} だけの行を足す。囲みを中に書くなら、外側の囲みの印を ${longer} に長くする`,
            );
        }
        if (fence.indent.length < opening.indent.length + 4) return at;
    }
    throw new DocError(doc, opened + 1, 'コードの囲みが閉じていない');
}

function* walk(doc: string, text: string): Generator<Part> {
    const lines = text.split(/\r?\n/);
    for (let at = 0; at < lines.length; at += 1) {
        const line = lines[at] ?? '';
        const opening = fenceOf(line);
        if (opening) {
            const closing = closingLine(doc, lines, at, opening);
            yield { kind: 'fence', line: at + 2, info: opening.info, code: lines.slice(at + 1, closing).join('\n') };
            at = closing;
            continue;
        }
        const markers = FENCE_AFTER_MARKER.exec(line)?.[1];
        // 引用は、どの行にも > が付くので、次の行から始めても読めない
        if (markers?.includes('>')) throw new DocError(doc, at + 1, '引用 (>) の中のコードの囲みは読めない。囲みを引用の外に出す');
        if (markers) throw new DocError(doc, at + 1, '箇条書きの印と同じ行で始まるコードの囲みは読めない。囲みを次の行から始め、箇条書きの中身と同じだけ字下げする');
        const heading = HEADING.exec(line);
        if (heading) yield { kind: 'heading', line: at + 1, text: (heading[1] ?? '').replace(CLOSING_HASHES, '').trim() };
        else yield { kind: 'text', line: at + 1, text: line };
    }
}

const COMMENT_OR_SCRIPT = /<!--[\s\S]*?-->|<script\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)(?:<\/script\s*>|$)/gi;
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const SCRIPT_TYPE = /^(?:|module|(?:text|application)\/(?:javascript|ecmascript))$/i;

// html の中の、そのページに書いた JavaScript。line は渡した html の 1 行目の行番号
function scriptsIn(html: string, line: number): Array<Pick<CodeBlock, 'script' | 'line' | 'code'>> {
    const scripts: ReturnType<typeof scriptsIn> = [];
    for (const match of html.matchAll(COMMENT_OR_SCRIPT)) {
        const [, attributes, body] = match;
        if (attributes === undefined || body === undefined || body.trim() === '') continue;
        const given = new Map([...attributes.matchAll(ATTRIBUTE)].map(([, name = '', double, single, bare]) => [name.toLowerCase(), double ?? single ?? bare ?? '']));
        const type = (given.get('type') ?? '').trim();
        if (given.has('src') || !SCRIPT_TYPE.test(type)) continue;
        // タグだけの行は中身に数えない
        const blank = /^(?:[ \t]*\n)*/.exec(body)?.[0] ?? '';
        const start = match.index + '<script>'.length + attributes.length + blank.length;
        scripts.push({ script: type.toLowerCase() === 'module' ? 'module' : 'classic', line: line + html.slice(0, start).split('\n').length - 1, code: body.slice(blank.length).trimEnd() });
    }
    return scripts;
}

export function readBlocks(doc: string, text: string): CodeBlock[] {
    const blocks: CodeBlock[] = [];
    let heading = '';
    let index = 0;
    const add = (block: Pick<CodeBlock, 'lang' | 'script' | 'line' | 'code'>): void => {
        index += 1;
        blocks.push({ doc, heading, index, ...block });
    };
    for (const part of walk(doc, text)) {
        if (part.kind === 'heading') {
            heading = part.text;
            index = 0;
        } else if (part.kind === 'fence') {
            const lang = LANGS.get((/^[^\s{]*/.exec(part.info)?.[0] ?? '').toLowerCase());
            if (lang === 'html') for (const found of scriptsIn(part.code, part.line)) add({ lang: 'js', ...found });
            else if (lang) add({ lang, script: null, line: part.line, code: part.code });
        }
    }
    return blocks;
}

export function readHeadings(doc: string, text: string): Heading[] {
    const headings: Heading[] = [];
    for (const part of walk(doc, text)) if (part.kind === 'heading') headings.push({ line: part.line, text: part.text });
    return headings;
}

// 囲みの外の行 (見出しは # を除いた文字)
export function readText(doc: string, text: string): Array<{ line: number; text: string }> {
    const lines: Array<{ line: number; text: string }> = [];
    for (const part of walk(doc, text)) if (part.kind !== 'fence') lines.push({ line: part.line, text: part.text });
    return lines;
}

const DELIMITER_CELL = /^:?-+:?$/;

// 表の 1 行をセルに分ける。逆斜線は次の 1 文字を逃がすので、\| は区切りにならない (コードの中でも同じ)
function cellsOf(row: string): string[] {
    const cells: string[] = [];
    let cell = '';
    for (const [part] of row.trim().matchAll(/\\?./gs)) {
        if (part === '|') {
            cells.push(cell);
            cell = '';
        } else cell += part === '\\|' ? '|' : part;
    }
    cells.push(cell);
    // 行の両端の | は枠で、その外側にセルは無い
    if (cells[0] === '') cells.shift();
    if (cells.at(-1) === '') cells.pop();
    return cells.map((item) => item.trim());
}

export function readTables(doc: string, text: string): DocTable[] {
    const tables: DocTable[] = [];
    let heading = '';
    let above: { line: number; text: string } | null = null;
    let open: DocTable | null = null;
    for (const part of walk(doc, text)) {
        if (part.kind !== 'text') {
            if (part.kind === 'heading') heading = part.text;
            above = null;
            open = null;
            continue;
        }
        if (open) {
            if (part.text.trim() === '') {
                open = null;
                continue;
            }
            const cells = cellsOf(part.text);
            open.rows.push({ line: part.line, cells: open.header.map((_, column) => cells[column] ?? '') });
            continue;
        }
        const delimiters = part.text.includes('|') ? cellsOf(part.text) : [];
        const header = above?.text.includes('|') ? cellsOf(above.text) : [];
        if (above && header.length > 0 && header.length === delimiters.length && delimiters.every((cell) => DELIMITER_CELL.test(cell))) {
            open = { doc, heading, header, line: above.line, rows: [] };
            tables.push(open);
            above = null;
        } else above = part;
    }
    return tables;
}

// セルの、丸括弧の外にあるものを順に渡す。丸括弧の中は名前の補足 (`next` (`true` when …)) なので読まない。
// at はセルの中の位置。code はコードの中身で、地の文なら無い。対の無い丸括弧は、名前を補足と読み違えたおそれがあるので、地の文として渡す
function* outsideParentheses(cell: string): Generator<{ at: number; text: string; code?: string }> {
    let depth = 0;
    let end = 0;
    for (const match of cell.matchAll(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)|[()]/g)) {
        const [text, , code] = match;
        const at = match.index;
        if (depth === 0) yield { at: end, text: cell.slice(end, at) };
        end = at + text.length;
        if (text === '(') depth += 1;
        else if (text === ')' && depth > 0) depth -= 1;
        else if (depth === 0) yield { at, text, ...(code === undefined ? {} : { code }) };
    }
    yield { at: end, text: depth === 0 ? cell.slice(end) : '(' };
}

// コード 1 つの中の名前と、名前と引数のあとに残った文字 (`undo()` は undo で、残りは無い)
function nameIn(code: string): { name: string; rest: string } {
    const [head = '', name = ''] = /^\s*([^\s(,/]*)\s*/.exec(code) ?? [];
    let end = head.length;
    if (code[end] === '(') {
        let depth = 0;
        do {
            if (code[end] === '(') depth += 1;
            else if (code[end] === ')') depth -= 1;
            end += 1;
        } while (depth > 0 && end < code.length);
        // 閉じていない引数は、どこまでが引数かが分からない
        if (depth > 0) end = head.length;
    }
    return { name, rest: code.slice(end).trim() };
}

export interface CellNames {
    // 並べた名前。引数の丸括弧は含めない (`undo()` / `redo()` は undo と redo)
    names: string[];
    // 名前 1 つに収まらないコード。names に入るのは初めの名前だけなので、続きを見逃さないために分けて返す
    crowded: string[];
    // 名前・丸括弧の中の補足・区切り (, と /) を除いた残り
    stray: string;
}

export function readCell(cell: string): CellNames {
    const names: string[] = [];
    const crowded: string[] = [];
    let stray = '';
    for (const { text, code } of outsideParentheses(cell)) {
        if (code === undefined) {
            stray += text;
            continue;
        }
        const { name, rest } = nameIn(code);
        names.push(name);
        if (rest !== '') crowded.push(code.trim());
    }
    // [] は、名前に付けたリンクの残り
    return { names, crowded, stray: stray.replaceAll('[]', '').replace(/[\s,/]+/g, ' ').trim() };
}

// 組になった名前のためのセル (`edge` / `group`) を、丸括弧とコードの外にある / で分ける
export function splitPairs(cell: string): string[] {
    const parts: string[] = [];
    let start = 0;
    for (const { at, text, code } of outsideParentheses(cell)) {
        if (code !== undefined) continue;
        for (const slash of text.matchAll(/\//g)) {
            parts.push(cell.slice(start, at + slash.index).trim());
            start = at + slash.index + 1;
        }
    }
    return [...parts, cell.slice(start).trim()];
}
