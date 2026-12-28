// markdag を入れても、ほかの npm のパッケージが入らないことを確かめる。
// (a) package.json に、入れた人の環境でも要る依存の欄がない
// (b) 行き先の名前が決まらない import() は、中身が実行時まで決まらない 2 か所だけにある
// (c) ほかに src/ が読むのは、src/ の中のファイルと、そこから作った dist/ の配布物と、Node の標準モジュールだけ。型だけの import も同じ (配布する型定義に残るため)
// 配布物の中身はビルドのあとにしかないので、ここでは見ない
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync, Visitor, type ESTree } from 'vite';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');
// 単体の HTML を書き出す入口は、先に作った自分の配布物を焼き込む
const OWN_PLACES = [SRC, join(ROOT, 'dist')].map((place) => place + sep);
const RUNTIME_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies'];

// import() の行き先が、そのままの文字列でないとき (変数、組み立てた文字列、型を付けた文字列など) に、名前の代わりに控えるもの。
// 書き方を読み解いて名前を出そうとすると、読めない書き方がいつも残るので、まとめて止め、要る所だけを許す
const UNNAMED = '(名前の決まらない import())';
const UNNAMED_PLACES = [
    // 単体の HTML に入れたフックのソースを、その場で作った URL から読む
    join('src', 'standalone', 'mount.ts'),
    // Node の標準モジュールを、ブラウザ向けのまとめに入らないように読む
    join('src', 'wasm', 'boundary.ts'),
];

// 読む先の書き方のすべて
function importsOf(file: string, code: string): string[] {
    const { program, errors } = parseSync(file, code);
    if (errors.length > 0) throw new Error(`${file} を読めない: ${errors[0]?.message}`);
    const found: string[] = [];
    const add = (node: ESTree.Expression | null): void => {
        if (!node) return;
        const name = node.type === 'Literal' ? node.value : node.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0]?.value.cooked : null;
        found.push(typeof name === 'string' ? name : UNNAMED);
    };
    new Visitor({
        ImportDeclaration: (node) => add(node.source),
        ExportNamedDeclaration: (node) => add(node.source),
        ExportAllDeclaration: (node) => add(node.source),
        ImportExpression: (node) => add(node.source),
        TSImportType: (node) => add(node.source),
        TSExternalModuleReference: (node) => add(node.expression),
    }).visit(program);
    return found;
}
// 相対パスは、書いてあるファイルから解決した先まで見る (../ をたどれば、node_modules の中も読めるため)
const isOwn = (file: string, name: string): boolean => {
    if (!/^\.{1,2}\//.test(name)) return name.startsWith('node:');
    const target = resolve(dirname(file), name);
    return OWN_PLACES.some((place) => target.startsWith(place));
};

describe('実行時の依存', () => {
    it('package.json に、入れた人の環境でも要る依存がない', () => {
        const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Record<string, unknown>;
        expect(RUNTIME_FIELDS.filter((field) => field in manifest)).toEqual([]);
    });

    it('src/ が読むのは、src/ の中のファイルと自分の配布物と Node の標準モジュールだけ', () => {
        const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.ts'));
        const read = files.map((path) => join(SRC, path)).flatMap((file) => importsOf(file, readFileSync(file, 'utf8')).map((name) => ({ file, name })));
        const outside = read.filter(({ file, name }) => !isOwn(file, name)).map(({ file, name }) => ({ from: relative(ROOT, file), name }));
        expect(outside.filter(({ name }) => name !== UNNAMED)).toEqual([]);
        expect(outside.map(({ from }) => from).sort()).toEqual(UNNAMED_PLACES);
        expect(read.length).toBeGreaterThan(files.length);
    });

    it('どの書き方の import も見落とさない (上の検査が空回りしていない)', () => {
        const code = `
            import 'a';
            import b from 'b';
            import type { C } from 'c';
            export { d } from 'd';
            export * from 'e';
            const f = await import('f');
            type G = import('g').G;
            import h = require('h');
            const i = await import(\`i\`);
            await import('d3-' + 'zoom');
            await import(name);
            await import(('d3-zoom'));
            await import('d3-zoom' as const);
            import own from './own';
            import up from '../core';
            import { readFile } from 'node:fs';
            import inside from '../../node_modules/j/index.js';
            import outside from '../../scripts/build';
        `;
        const file = join(SRC, 'view/sample.ts');
        expect(importsOf(file, code).filter((name) => !isOwn(file, name)).sort()).toEqual(['../../node_modules/j/index.js', '../../scripts/build', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', UNNAMED, UNNAMED, UNNAMED, UNNAMED].sort());
    });
});
