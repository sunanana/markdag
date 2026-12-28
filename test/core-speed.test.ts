// 境界と解析の包みの速さの直しで、結果が変わらないことと、むだな仕事をしないこと
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as core from '../src/core';
import { layoutDocument } from '../src/layout/layout';
import { buildModel, checkFrontmatter, renderDocument } from '../src/model/model';
import { CODE_SCRIPT_URL, loadDecorators, loadScriptTag, MATH_SCRIPT_URL, resetDecoratorLoads, type ScriptLoader } from '../src/parse/decorators';
import { CODE_STYLE_URL, MATH_STYLE_URL, parseDocument } from '../src/parse/document';
import { givesCode, recordRedraw, repeatsRedraw } from '../src/parse/redraw-record';
import { parseMarked, reviveMarks } from '../src/wasm/boundary';

afterEach(() => {
    vi.restoreAllMocks();
});

// run の間に呼ばれた JSON.parse の、文字と、reviver を渡したか
function parsesDuring(run: () => unknown): Array<{ text: string; revived: boolean }> {
    const parse = vi.spyOn(JSON, 'parse');
    run();
    const calls = parse.mock.calls.map(([text, reviver]) => ({ text, revived: reviver !== undefined }));
    parse.mockRestore();
    return calls;
}

describe('境界の JSON を戻す所', () => {
    const PLAIN = '---\nmarkdag:\n    types:\n        $ref: ./types.yaml\n    groups:\n        g:\n            boundary: true\n---\n# R\n\n- a %g #owner:x\n- b\n    - c\n';

    it('印のない結果では、値を 1 つずつ戻す関数を呼ばない', () => {
        const calls = parsesDuring(() => {
            const parsed = parseDocument(PLAIN);
            buildModel(parsed.nodes, parsed.frontmatter, PLAIN);
            renderDocument(PLAIN);
            checkFrontmatter(parsed.frontmatter);
        });
        expect(calls.length).toBeGreaterThanOrEqual(4);
        // $ref のように $ で始まるほかのキーや文字列は、印と見なさない
        expect(calls.some((call) => call.text.includes('"$ref":'))).toBe(true);
        expect(calls.filter((call) => call.revived)).toEqual([]);
    });

    it('配置の結果でも呼ばない', () => {
        const nodes = [1, 2].map((id) => ({ id, label: `n${id}`, width: 40, height: 20, groups: [] }));
        const calls = parsesDuring(() => layoutDocument({ name: 'x', nodes, treeEdges: [{ source: 1, target: 2 }], relations: [], suppressRootLine: [], folded: [] }, { groups: [], groupsOf: new Map() }));
        expect(calls.map((call) => call.revived)).toEqual([false]);
    });

    it('印のある結果では、有限でない数と、印の形の利用者のオブジェクトを戻す', () => {
        const source = '---\nfoo:\n    a: .nan\n    b: [.inf, -.inf]\n    c:\n        $number: NaN\n    d:\n        $undefined: true\n    e:\n        $object: []\n---\n# R\n';
        let parsed: ReturnType<typeof parseDocument> | null = null;
        const calls = parsesDuring(() => {
            parsed = parseDocument(source);
        });
        expect(calls.map((call) => call.revived)).toEqual([true]);
        expect(parsed!.frontmatter).toStrictEqual({
            foo: { a: Number.NaN, b: [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY], c: { $number: 'NaN' }, d: { $undefined: true }, e: { $object: [] } },
        });
    });

    const TEXTS: Record<string, string> = {
        有限でない数: '{"a":{"$number":"NaN"},"b":[{"$number":"Infinity"},{"$number":"-Infinity"}]}',
        '$number だけの利用者のオブジェクト': '{"x":{"$object":[["$number","NaN"]]}}',
        '印の形でない $number': '{"x":{"$number":"12"},"y":{"$number":"NaN","z":1}}',
        'undefined の欄と配列の要素': '{"a":{"$undefined":true},"b":[1,{"$undefined":true},null],"c":{"$object":[["$undefined",{"$undefined":true}]]}}',
        '印のキーと同じ並びを含む文字列': '{"label":"\\"$number\\": を書く","other":"x \\"$undefined\\":true"}',
        '逃がした印の並びで始まる文字列': '{"label":"\\"$number\\":","next":"\\\\"}',
        'バックスラッシュで終わる文字列のあとの印': '{"label":"a\\\\","$number":1,"b":{"$number":"NaN"}}',
        '$ で始まるほかのキーと文字列': '{"$ref":"$number","$id":"$object","list":["$undefined"]}',
        '特別な名前と、整数に見えるキー': '{"b":1,"10":2,"2":3,"__proto__":{"x":1},"constructor":4,"a":5}',
        '印のないふつうの値': '{"a":[1,-0,1e3,"x",null,true,{"b":{}}],"c":""}',
        最上位の印: '{"$number":"NaN"}',
        文字列だけ: '"$number"',
    };

    it.each(Object.entries(TEXTS))('戻した値は、いつも 1 つずつ戻したときと同じ: %s', (_name, text) => {
        const value = parseMarked(text);
        const expected = JSON.parse(text, reviveMarks) as unknown;
        expect(value).toStrictEqual(expected);
        if (value !== null && typeof value === 'object') expect(Object.keys(value)).toEqual(Object.keys(expected as object));
    });
});

describe('数式とコードの飾りの控え', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        resetDecoratorLoads();
    });

    const BOTH = { styleUrls: [MATH_STYLE_URL, CODE_STYLE_URL] };

    // 呼ばれた回数を数える偽のライブラリ。settings は、ページがあとから変えられる設定
    function fakeKatex(name = 'k') {
        const settings = { name, refuse: '' };
        const renderToString = vi.fn((tex: string, { displayMode }: { displayMode: boolean }) => {
            if (settings.refuse !== '' && tex.includes(settings.refuse)) throw new Error(`組めない: ${tex}`);
            return `<b>${settings.name} ${displayMode ? '別行' : '行中'} ${tex.replace(/</g, '&lt;')}</b>`;
        });
        return { version: '0.16.18', settings, renderToString };
    }
    function fakeHljs(name = 'h') {
        const languages = new Set(['js', 'py']);
        const settings = { name };
        const highlight = vi.fn((code: string, { language }: { language: string }) => ({ value: `<i>${settings.name} ${language} ${code.length}</i>` }));
        return { versionString: '11.11.1', settings, languages, getLanguage: (language: string) => languages.has(language), highlight };
    }
    type Katex = ReturnType<typeof fakeKatex>;
    type Hljs = ReturnType<typeof fakeHljs>;
    const counts = (katex: Katex, hljs: Hljs): [number, number] => {
        const found: [number, number] = [katex.renderToString.mock.calls.length, hljs.highlight.mock.calls.length];
        katex.renderToString.mockClear();
        hljs.highlight.mockClear();
        return found;
    };

    // markdag が読み込んだことにする: 読み込みの関数がグローバルに置き、置いた実体を返す
    const placing =
        (katex: unknown, hljs: unknown): ScriptLoader =>
        async (url) => {
            const [name, library] = url === MATH_SCRIPT_URL ? ['katex', katex] : ['hljs', hljs];
            vi.stubGlobal(name as string, library);
            return library as object;
        };

    const math = (from: number, to: number): string => Array.from({ length: to - from }, (_, index) => `- 式 ${from + index} $x_{${from + index}}$\n`).join('');
    const code = (from: number, to: number): string => Array.from({ length: to - from }, (_, index) => `- コード ${from + index}\n\n  \`\`\`js\n  const x = ${from + index};\n  \`\`\`\n`).join('');
    const TEN = `# R\n\n${math(0, 10)}${code(0, 10)}`;
    const htmlOf = (source: string): string => renderDocument(source).parsed.nodes.map((node) => node.html).join('\n');

    it('markdag が読み込んだライブラリでは、変わっていない数式とコードをもう一度は作らない', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        await expect(loadDecorators(BOTH, placing(katex, hljs))).resolves.toBe(true);
        const first = htmlOf(TEN);
        expect(counts(katex, hljs)).toEqual([10, 10]);
        expect(first).toContain('<b>k 行中 x_{3}</b>');
        expect(htmlOf(TEN)).toBe(first);
        expect(counts(katex, hljs)).toEqual([0, 0]);
        const edited = htmlOf(TEN.replace('x_{3}', 'y').replace('const x = 4;', 'const xyz = 4;'));
        expect(counts(katex, hljs)).toEqual([1, 1]);
        expect(edited).toBe(first.replace('行中 x_{3}', '行中 y').replace(/(コード 4[^]*?<i>h js )(\d+)/, (_whole, before: string, length: string) => `${before}${Number(length) + 2}`));
    });

    it('控えるのは今と 1 つ前の描画で使ったものだけで、使わなくなったものは 2 回あとの描画では消えている', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        await loadDecorators(BOTH, placing(katex, hljs));
        htmlOf(TEN);
        htmlOf('# R\n\n- 式 $x_{0}$\n');
        counts(katex, hljs);
        // x_{0} だけは 1 つ前の描画でも使っている
        htmlOf(TEN);
        expect(counts(katex, hljs)).toEqual([9, 10]);
        // 数式もコードもない文書も 1 回に数える
        htmlOf('# R\n');
        htmlOf(TEN);
        expect(counts(katex, hljs)).toEqual([10, 10]);
        htmlOf(TEN);
        expect(counts(katex, hljs)).toEqual([0, 0]);
    });

    it('同じ文書の中で同じ式とコードは 1 回だけ作り、行中と別行、言語の違いは取り違えない', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        await loadDecorators(BOTH, placing(katex, hljs));
        const source = '# R\n\n- $a<b$ と $a<b$\n- 別行\n\n  $$a<b$$\n- 一\n\n  ```js\n  x\n  ```\n- 二\n\n  ```py\n  x\n  ```\n- 三\n\n  ```rb\n  x\n  ```\n';
        const first = htmlOf(source);
        expect(counts(katex, hljs)).toEqual([2, 2]);
        expect(first.match(/k 行中 a&lt;b/g)).toHaveLength(2);
        expect(first.match(/k 別行 a&lt;b/g)).toHaveLength(1);
        expect(first).toMatch(/h js \d/);
        expect(first).toMatch(/h py \d/);
        expect(first).toContain('<code class="language-rb">x');
        // 言語があとから足されたら色が付く
        hljs.languages.add('rb');
        const added = htmlOf(source);
        expect(counts(katex, hljs)).toEqual([0, 1]);
        expect(added).toMatch(/h rb \d/);
    });

    it('投げた式は控えに残さず、次も投げる', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        await loadDecorators(BOTH, placing(katex, hljs));
        katex.settings.refuse = 'x_{5}';
        expect(() => htmlOf(TEN)).toThrow('組めない: x_{5}');
        expect(() => htmlOf(TEN)).toThrow('組めない: x_{5}');
        katex.settings.refuse = '';
        expect(htmlOf(TEN)).toContain('<b>k 行中 x_{5}</b>');
    });

    it('関数を差し替えたら、前の描画の控えは使わない', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        await loadDecorators(BOTH, placing(katex, hljs));
        const first = htmlOf(TEN);
        const [oldKatex, oldHljs] = [katex.renderToString, hljs.highlight];
        const [nextKatex, nextHljs] = [fakeKatex('K2'), fakeHljs('H2')];
        katex.renderToString = nextKatex.renderToString;
        hljs.highlight = nextHljs.highlight;
        const second = htmlOf(TEN);
        expect(second).toBe(first.replace(/<b>k /g, '<b>K2 ').replace(/<i>h /g, '<i>H2 '));
        expect(counts(nextKatex, nextHljs)).toEqual([10, 10]);
        // 差し替えたあとのものは、また使い回す
        expect(htmlOf(TEN)).toBe(second);
        expect(counts(nextKatex, nextHljs)).toEqual([0, 0]);
        // 元の関数に戻しても、元の関数で作り直す
        katex.renderToString = oldKatex;
        hljs.highlight = oldHljs;
        counts(katex, hljs);
        expect(htmlOf(TEN)).toBe(first);
        expect(counts(katex, hljs)).toEqual([10, 10]);
    });

    it('同じ文書を付ける途中で関数か言語の定義が差し替わったら、その文書の控えも使わない', async () => {
        const katex = fakeKatex();
        await loadDecorators(BOTH, placing(katex, fakeHljs()));
        const next = fakeKatex('K2');
        const original = katex.renderToString;
        katex.renderToString = vi.fn((tex, options) => {
            const made = original(tex, options);
            katex.renderToString = next.renderToString;
            return made;
        });
        expect(htmlOf('# R\n\n- $a$\n- $a$\n- $a$\n').match(/<b>\w+ /g)).toEqual(['<b>k ', '<b>K2 ', '<b>K2 ']);
        expect(next.renderToString).toHaveBeenCalledTimes(1);

        // 2 つ目のコードを付ける前に、言語の定義が入れ替わる
        const [before, after] = [{ name: 'js 1' }, { name: 'js 2' }];
        let definition = after;
        const getLanguage = vi.fn(() => (definition = getLanguage.mock.calls.length === 1 ? before : after));
        const highlight = vi.fn(() => ({ value: `<i>${definition.name}</i>` }));
        resetDecoratorLoads();
        vi.unstubAllGlobals();
        await loadDecorators(BOTH, placing(fakeKatex(), { versionString: '11.11.1', getLanguage, highlight }));
        const block = '- c\n\n  ```js\n  x\n  ```\n';
        expect(htmlOf(`# R\n\n${block.repeat(3)}`).match(/js \d/g)).toEqual(['js 1', 'js 2', 'js 2']);
        expect(highlight).toHaveBeenCalledTimes(2);
    });

    it('投げる関数に差し替えたら、控えがあっても投げる', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        await loadDecorators(BOTH, placing(katex, hljs));
        const first = htmlOf(TEN);
        const { renderToString } = katex;
        const refusing = (what: string) =>
            vi.fn((): never => {
                throw new Error(`${what} は止めた`);
            });
        katex.renderToString = refusing('数式');
        expect(() => htmlOf(TEN)).toThrow('数式 は止めた');
        expect(() => htmlOf(TEN)).toThrow('数式 は止めた');
        katex.renderToString = renderToString;
        htmlOf(TEN);
        hljs.highlight = refusing('コード');
        expect(() => htmlOf(TEN)).toThrow('コード は止めた');
        hljs.highlight = fakeHljs().highlight;
        expect(htmlOf(TEN)).toBe(first);
    });

    it('言語の定義を入れ替えたら、その言語のコードだけを作り直す', async () => {
        // 本物と同じく、定義の実体を返すライブラリ
        const definitions = new Map([
            ['js', { name: 'js 1' }],
            ['py', { name: 'py 1' }],
        ]);
        const highlight = vi.fn((code: string, { language }: { language: string }) => ({ value: `<i>${definitions.get(language)?.name} ${code.length}</i>` }));
        const hljs = { versionString: '11.11.1', getLanguage: vi.fn((language: string) => definitions.get(language)), highlight };
        await loadDecorators(BOTH, placing(fakeKatex(), hljs));
        const source = '# R\n\n- 一\n\n  ```js\n  x\n  ```\n- 二\n\n  ```py\n  x\n  ```\n';
        const first = htmlOf(source);
        expect(first).toMatch(/js 1[^]*py 1/);
        highlight.mockClear();
        definitions.set('js', { name: 'js 2' });
        expect(htmlOf(source)).toBe(first.replace('js 1', 'js 2'));
        expect(highlight.mock.calls.map(([, { language }]) => language)).toEqual(['js']);
        // 定義を取り除いたら、印のまま描く
        definitions.delete('js');
        expect(htmlOf(source)).toContain('<code class="language-js">x');
        // 言語があるかは、控えがあっても毎回聞く
        hljs.getLanguage.mockClear();
        htmlOf(source);
        expect(hljs.getLanguage.mock.calls).toEqual([['js'], ['py']]);
    });

    // ページが用意したライブラリと、出所の分からないライブラリ。設定の変更がすぐに表れることまで見る
    function expectCalledEveryTime(katex: Katex, hljs: Hljs): void {
        counts(katex, hljs);
        const first = htmlOf(TEN);
        expect(counts(katex, hljs)).toEqual([10, 10]);
        expect(htmlOf(TEN)).toBe(first);
        expect(counts(katex, hljs)).toEqual([10, 10]);
        katex.settings.name = 'K2';
        hljs.settings.name = 'H2';
        expect(htmlOf(TEN)).toBe(first.replace(/<b>\w+ /g, '<b>K2 ').replace(/<i>\w+ /g, '<i>H2 '));
        katex.settings.refuse = 'x_{1}';
        expect(() => htmlOf(TEN)).toThrow('組めない: x_{1}');
        katex.settings.refuse = '';
        counts(katex, hljs);
    }

    it('ページが用意したライブラリは毎回呼び、設定の変更がすぐに表れる', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        vi.stubGlobal('katex', katex);
        vi.stubGlobal('hljs', hljs);
        await expect(loadDecorators(BOTH, placing(fakeKatex(), fakeHljs()))).resolves.toBe(false);
        expectCalledEveryTime(katex, hljs);
    });

    it('ページが用意したライブラリでは、飾りの文字を見る参照の案内も今の設定のもの', () => {
        const katex = fakeKatex();
        vi.stubGlobal('katex', katex);
        const source = '---\nmarkdag:\n    relations:\n        depends:\n            - 新しい --> a\n---\n# R\n\n- a\n\n| $x$ |\n|---|\n';
        const hints = (): string[] => {
            const parsed = parseDocument(source);
            return buildModel(parsed.nodes, parsed.frontmatter, source).diagnostics.map((item) => item.hint ?? '');
        };
        expect(hints().some((hint) => hint.includes('名前を持たないノードの中の文字'))).toBe(false);
        katex.settings.name = '新しい';
        expect(hints().some((hint) => hint.includes('名前を持たないノードの中の文字'))).toBe(true);
    });

    it('読み込みの関数が実体を返さなければ、出所が分からないので毎回呼ぶ', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        await expect(
            loadDecorators(BOTH, async (url) => {
                await placing(katex, hljs)(url);
            }),
        ).resolves.toBe(true);
        expectCalledEveryTime(katex, hljs);
    });

    it('自分の読み込みが失敗し、待つ間にページのものが現れたら毎回呼ぶ', async () => {
        const [katex, hljs] = [fakeKatex(), fakeHljs()];
        await expect(
            loadDecorators(BOTH, async (url) => {
                await placing(katex, hljs)(url);
                throw new Error('offline');
            }),
        ).resolves.toBe(true);
        expectCalledEveryTime(katex, hljs);
    });

    it('読み込んだあとにページのものへ差し替わったら毎回呼び、戻ったら使い回す', async () => {
        const [katex, hljs, pageKatex, pageHljs] = [fakeKatex(), fakeHljs(), fakeKatex('p'), fakeHljs('q')];
        await loadDecorators(BOTH, placing(katex, hljs));
        const first = htmlOf(TEN);
        vi.stubGlobal('katex', pageKatex);
        vi.stubGlobal('hljs', pageHljs);
        expectCalledEveryTime(pageKatex, pageHljs);
        vi.stubGlobal('katex', katex);
        vi.stubGlobal('hljs', hljs);
        expect(htmlOf(TEN)).toBe(first);
        counts(katex, hljs);
        expect(htmlOf(TEN)).toBe(first);
        expect(counts(katex, hljs)).toEqual([0, 0]);
    });

    it('markdag/core の入口から使っても、控えを通すかは実体の出所だけで決まる', async () => {
        const [katex, hljs, pageKatex, pageHljs] = [fakeKatex(), fakeHljs(), fakeKatex('p'), fakeHljs('q')];
        await loadDecorators(BOTH, placing(katex, hljs));
        const first = renderDocument(TEN).parsed;
        counts(katex, hljs);
        expect(core.parseDocument(TEN)).toStrictEqual(first);
        expect(counts(katex, hljs)).toEqual([0, 0]);
        vi.stubGlobal('katex', pageKatex);
        vi.stubGlobal('hljs', pageHljs);
        core.parseDocument(TEN);
        core.parseDocument(TEN);
        expect(counts(pageKatex, pageHljs)).toEqual([20, 20]);
    });

    describe('script の要素で読む', () => {
        // document を持たない環境なので、loadScriptTag が触る分だけの偽の document を置く。読み込みを終えるのは試験の側
        function stubDocument(): Map<string, () => void> {
            const loaded = new Map<string, () => void>();
            vi.stubGlobal('document', {
                createElement: () => {
                    const script = {
                        src: '',
                        setAttribute: () => undefined,
                        addEventListener: (type: string, listener: () => void) => {
                            if (type === 'load') loaded.set(script.src, listener);
                        },
                    };
                    return script;
                },
                head: { append: () => undefined },
            });
            return loaded;
        }
        // 2 つの script が place を動かしてから load を出す。after は、load を受けたあとの同じ同期の処理
        async function load(place: () => void, after: () => void = () => undefined): Promise<void> {
            const loaded = stubDocument();
            const done = loadDecorators(BOTH, loadScriptTag);
            place();
            for (const url of [MATH_SCRIPT_URL, CODE_SCRIPT_URL]) loaded.get(url)?.();
            after();
            await expect(done).resolves.toBe(true);
        }
        const put = (katex: unknown, hljs: unknown) => () => {
            vi.stubGlobal('katex', katex);
            vi.stubGlobal('hljs', hljs);
        };

        it('自分の script が置いた実体は使い回す', async () => {
            const [katex, hljs] = [fakeKatex(), fakeHljs()];
            await load(put(katex, hljs));
            htmlOf(TEN);
            htmlOf(TEN);
            expect(counts(katex, hljs)).toEqual([10, 10]);
        });

        it('load を受けた同じ同期の処理の中でページが差し替えたら、毎回呼ぶ', async () => {
            const [pageKatex, pageHljs] = [fakeKatex('p'), fakeHljs('q')];
            await load(put(fakeKatex(), fakeHljs()), put(pageKatex, pageHljs));
            expectCalledEveryTime(pageKatex, pageHljs);
        });

        it('markdag のものが先に届き、あとからページのものに置き換わったら毎回呼ぶ', async () => {
            const [katex, hljs, pageKatex, pageHljs] = [fakeKatex(), fakeHljs(), fakeKatex('p'), fakeHljs('q')];
            await load(put(katex, hljs));
            htmlOf(TEN);
            put(pageKatex, pageHljs)();
            expectCalledEveryTime(pageKatex, pageHljs);
        });

        it('ページのものが先に届き、markdag のものに置き換わったら使い回す', async () => {
            const [katex, hljs] = [fakeKatex(), fakeHljs()];
            await load(() => {
                put(fakeKatex('p'), fakeHljs('q'))();
                put(katex, hljs)();
            });
            htmlOf(TEN);
            htmlOf(TEN);
            expect(counts(katex, hljs)).toEqual([10, 10]);
        });

        it('版が固定した版と違えば、毎回呼ぶ', async () => {
            const [katex, hljs] = [fakeKatex(), fakeHljs()];
            await load(put(Object.assign(katex, { version: '0.16.1' }), Object.assign(hljs, { versionString: '11.11.10' })));
            expectCalledEveryTime(katex, hljs);
        });

        it('版の欄がなければ、毎回呼ぶ', async () => {
            const [katex, hljs] = [fakeKatex(), fakeHljs()];
            await load(put(Object.assign(katex, { version: undefined }), Object.assign(hljs, { versionString: undefined })));
            expectCalledEveryTime(katex, hljs);
        });

        it('グローバルの欄が受け口 (getter) なら、読まずに毎回呼ぶ', async () => {
            const [katex, hljs] = [fakeKatex(), fakeHljs()];
            const read = vi.fn();
            try {
                await load(
                    () => {
                        for (const [name, library] of Object.entries({ katex, hljs })) {
                            Object.defineProperty(globalThis, name, {
                                configurable: true,
                                get: () => {
                                    read();
                                    return library;
                                },
                            });
                        }
                    },
                    () => expect(read).not.toHaveBeenCalled(),
                );
                expectCalledEveryTime(katex, hljs);
            } finally {
                Reflect.deleteProperty(globalThis, 'katex');
                Reflect.deleteProperty(globalThis, 'hljs');
            }
        });
    });
});

describe('読み込みを待つ間に積まれた描き直しを省けるかの判定', () => {
    const MATH_DOC = '# R\n\n- $a$\n';
    const BOTH_DOC = `${MATH_DOC}- code\n\n  \`\`\`js\n  x\n  \`\`\`\n`;
    const katex = { version: '0.16.18', renderToString: (tex: string) => `<b>${tex}</b>` };
    const hljs = { versionString: '11.11.1', getLanguage: () => true, highlight: (code: string) => ({ value: code }) };
    const both = { styleUrls: [MATH_STYLE_URL, CODE_STYLE_URL] };

    afterEach(() => {
        vi.unstubAllGlobals();
        resetDecoratorLoads();
    });

    // url を読んだら実体をグローバルに置き、markdag のものとして返す読み込み。fail にある URL は失敗する
    const loader =
        (fail: readonly string[] = []): ScriptLoader =>
        async (url) => {
            if (fail.includes(url)) throw new Error('offline');
            const [name, library] = url === MATH_SCRIPT_URL ? ['katex', katex] : ['hljs', hljs];
            vi.stubGlobal(name, library);
            return library;
        };
    const record = (source: string) => recordRedraw(parseDocument(source));

    it('markdag が読み込んだもので付け、そのあと何も変わっていなければ省ける', async () => {
        await loadDecorators(both, loader());
        const made = record(BOTH_DOC);
        expect(repeatsRedraw(made)).toBe(true);
        expect(repeatsRedraw(made)).toBe(true);
        expect(repeatsRedraw(null)).toBe(false);
    });

    it.each([
        ['読めたとき', []],
        ['読めなかったとき', [CODE_SCRIPT_URL]],
    ])('記録のあとに別の読み込みが終わったら省かない: %s', async (_name, fail) => {
        await loadDecorators({ styleUrls: [MATH_STYLE_URL] }, loader(fail));
        const made = record(MATH_DOC);
        expect(repeatsRedraw(made)).toBe(true);
        await loadDecorators({ styleUrls: [CODE_STYLE_URL] }, loader(fail));
        expect(repeatsRedraw(made)).toBe(false);
        expect(repeatsRedraw(record(MATH_DOC))).toBe(true);
    });

    it('待ちは、どれも読み込みの終わりを数えたあとに解ける', async () => {
        await loadDecorators({ styleUrls: [MATH_STYLE_URL] }, loader());
        const made = record(MATH_DOC);
        // 待ちが 3 つ積まれてから届く読み込み
        const place = loader();
        const load: ScriptLoader = async (url) => {
            await new Promise((resolve) => setTimeout(resolve));
            return place(url);
        };
        const code = { styleUrls: [CODE_STYLE_URL] };
        const answers = [1, 2, 3].map(() => loadDecorators(code, load).then((loaded) => [loaded, repeatsRedraw(made)]));
        expect(repeatsRedraw(made)).toBe(true);
        expect(await Promise.all(answers)).toEqual([
            [true, false],
            [true, false],
            [true, false],
        ]);
    });

    it('その場で投げた読み込みは数えず、投げたまま伝える', async () => {
        await loadDecorators({ styleUrls: [MATH_STYLE_URL] }, loader());
        const made = record(MATH_DOC);
        const failing = (() => {
            throw new Error('blocked');
        }) as unknown as ScriptLoader;
        await expect(loadDecorators({ styleUrls: [CODE_STYLE_URL] }, failing)).rejects.toThrow('blocked');
        expect(repeatsRedraw(made)).toBe(true);
    });

    it('印のまま描いたライブラリは、今もなければ省け、現れたら省かない', async () => {
        await loadDecorators(both, loader([CODE_SCRIPT_URL]));
        const made = record(BOTH_DOC);
        expect(repeatsRedraw(made)).toBe(true);
        vi.stubGlobal('hljs', hljs);
        expect(repeatsRedraw(made)).toBe(false);
    });

    it('文書が使わない飾りのライブラリは見ない', async () => {
        await loadDecorators(both, loader());
        const made = record(MATH_DOC);
        vi.stubGlobal('hljs', { ...hljs });
        expect(repeatsRedraw(made)).toBe(true);
        expect(repeatsRedraw(record('# R\n'))).toBe(true);
    });

    it('ページのライブラリで付けた文書と、出所の分からない実体で付けた文書は省かない', async () => {
        vi.stubGlobal('katex', katex);
        expect(repeatsRedraw(record(MATH_DOC))).toBe(false);
        // 読み込みの関数が実体を返さなければ、markdag のものと確かめられない
        await loadDecorators({ styleUrls: [CODE_STYLE_URL] }, async () => void vi.stubGlobal('hljs', hljs));
        expect(repeatsRedraw(record('# R\n\n- code\n\n  ```js\n  x\n  ```\n'))).toBe(false);
    });

    it('グローバルにあるのに使えない形のものは、ないとは見なさない', () => {
        vi.stubGlobal('katex', { version: '0.16.18' });
        expect(repeatsRedraw(record(MATH_DOC))).toBe(false);
        vi.stubGlobal('katex', undefined);
        expect(repeatsRedraw(record(MATH_DOC))).toBe(false);
    });

    it('描いたあとにページが差し替えたか、受け口 (getter) に替えたら省かない。受け口は動かさない', async () => {
        await loadDecorators(both, loader());
        const made = record(BOTH_DOC);
        vi.stubGlobal('katex', { ...katex });
        expect(repeatsRedraw(made)).toBe(false);
        vi.stubGlobal('katex', katex);
        expect(repeatsRedraw(made)).toBe(true);
        const read = vi.fn(() => katex);
        const before = Object.getOwnPropertyDescriptor(globalThis, 'katex')!;
        try {
            Object.defineProperty(globalThis, 'katex', { configurable: true, get: read });
            expect(repeatsRedraw(made)).toBe(false);
            expect(read).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(globalThis, 'katex', before);
        }
    });

    it('解析の結果として覚えていない値には、記録を作らない', () => {
        expect(recordRedraw({ nodes: [] })).toBeNull();
    });

    it('呼び出し側が渡した値に、関数かフックが 1 つでもあるか', () => {
        const nothing = [undefined, null, true, 'dark', {}, 1];
        expect(givesCode(undefined, undefined, nothing)).toBe(false);
        expect(givesCode([], {}, nothing)).toBe(false);
        expect(givesCode({}, undefined, [])).toBe(true);
        expect(givesCode([{}], undefined, [])).toBe(true);
        expect(givesCode(undefined, { './hooks.js': null }, [])).toBe(true);
        expect(givesCode(undefined, undefined, [...nothing, () => undefined])).toBe(true);
    });
});
