// コード例の構文を読んで、文字の一致では見分けられないことに答える (コメントや文字列に同じ名前があっても数えない)。
// 読めないコード例からは何も見つけない。構文の誤りそのものは、型の検査が知らせる
import { Script } from 'node:vm';
import { parseSync, Visitor } from 'vite';

type Lang = 'ts' | 'js';

const parse = (code: string, lang: Lang) => parseSync(`example.${lang}`, code);

// 構文の木の節。種類ごとの形は、使う所で見分ける
interface Node {
    type: string;
    [key: string]: unknown;
}

// `m.HookContext` のように点でつないだ名前は、最後の名前を返す
const lastName = (node: unknown): unknown => {
    const { type, name, right, value } = (node ?? {}) as Node;
    return type === 'TSQualifiedName' ? lastName(right) : (name ?? value);
};

// JSDoc の、型を書くタグの { まで。説明の中の {@link 名前} は型ではない
const JSDOC_TAG = /@(\w+)\s*\{/g;

// JSDoc に書いた型を、ts の文にして並べる
function jsdocTypes(comment: string): string[] {
    const text = comment.replace(/^[ \t]*\*+/gm, '');
    return [...text.matchAll(JSDOC_TAG)].map((match) => {
        const start = match.index + match[0].length;
        let end = start;
        for (let depth = 1; end < text.length; end += 1) {
            if (text[end] === '{') depth += 1;
            else if (text[end] === '}' && --depth === 0) break;
        }
        const type = text.slice(start, end);
        if (match[1] === 'import') return `import type {${type}} from 'jsdoc';`;
        // 型の前後の印 ({...T}、{?T}、{T=}) は JSDoc だけの書き方
        return `type JSDoc = ${type.replace(/^\s*(?:\.\.\.|[?!])/, '').replace(/=\s*$/, '')};`;
    });
}

// names のどれかを、型として使っているか。ts は型の参照と import、js は JSDoc の型を見る
export function usesType(code: string, lang: Lang, names: ReadonlySet<string>): boolean {
    const parsed = parse(code, lang);
    if (lang === 'js') return parsed.comments.some(({ type, value }) => type === 'Block' && value.startsWith('*') && jsdocTypes(value).some((statement) => usesType(statement, 'ts', names)));
    let used = false;
    const see = (node: unknown): void => {
        if (names.has(String(lastName(node)))) used = true;
    };
    new Visitor({
        TSTypeReference: (node) => see(node.typeName),
        TSImportType: (node) => see(node.qualifier),
        ImportSpecifier: (node) => see(node.imported),
    }).visit(parsed.program);
    return used;
}

// 代入の左の側にある変数の名前。分割代入はその中も見る。欄への代入 (`a.b = 1`) は、変数への代入ではない
function targetsOf(target: unknown): string[] {
    const node = (target ?? {}) as Node;
    const list = (value: unknown): string[] => (Array.isArray(value) ? value.flatMap(targetsOf) : []);
    switch (node.type) {
        case 'Identifier':
            return [String(node.name)];
        case 'ObjectPattern':
            return list(node.properties);
        case 'Property':
            return targetsOf(node.value);
        case 'ArrayPattern':
            return list(node.elements);
        case 'AssignmentPattern':
            return targetsOf(node.left);
        case 'RestElement':
            return targetsOf(node.argument);
        default:
            return [];
    }
}

// コード例が代入し直す変数の名前。内側で宣言し直した同じ名前の変数は区別しない
export function assignedNames(code: string, lang: Lang): Set<string> {
    const names = new Set<string>();
    const add = (target: unknown): void => {
        for (const name of targetsOf(target)) names.add(name);
    };
    new Visitor({
        AssignmentExpression: (node) => add(node.left),
        UpdateExpression: (node) => add(node.argument),
        ForOfStatement: (node) => add(node.left),
        ForInStatement: (node) => add(node.left),
    }).visit(parse(code, lang).program);
    return names;
}

// html の普通の script として読めない所。モジュールでしか書けない文 (外側の await、import) は、モジュールとして見る型の検査では見つからない。
// 読むだけで、動かさない。line は code の 1 行目を 1 とする
export function classicScriptError(code: string): { line: number; message: string } | null {
    try {
        new Script(code, { filename: 'script' });
        return null;
    } catch (error) {
        const { message, stack = '' } = error as Error;
        return { line: Number(/^script:(\d+)/.exec(stack)?.[1] ?? 1), message };
    }
}
