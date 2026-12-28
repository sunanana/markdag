// 差分のある単体の HTML の書き出し。埋める素材 (Rust のコマンドと同じ期待値)、断る parsed と通す parsed、diffFrom を渡さないページが
// 変わらないことを、DOM のない所で確かめる。開いたページの見え方と、DOM のある所での見分けはブラウザの試験が見る
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { DiffInput } from '../src/diff/diff';
import { parseDocument, type ParsedDocument } from '../src/parse/document';
import { DATA_ID, renderStandalonePage, type StandaloneOptions, type StandaloneRuntime } from '../src/standalone/page';
import { MarkdagError, reset } from '../src/wasm';
import { initFromFile } from '../src/wasm/node';

const RUNTIME: StandaloneRuntime = { script: 'var markdag = { mountStandalone() {} };', style: '.markdag { color: red; }' };
const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../testdata/diff-page/${path}`, import.meta.url)), 'utf8');

const BEFORE: DiffInput = {
    source: read('before/plan.md'),
    types: { './types.yaml': parseYaml(read('before/types.yaml')) },
    icons: { './icons.yaml': parseYaml(read('before/icons.yaml')) },
    logos: { './logos/gh.svg': read('before/logos/gh.svg'), './logos/old.svg': read('before/logos/old.svg'), './logos/person.svg': read('before/logos/person.svg') },
};
const AFTER: StandaloneOptions = {
    source: read('after/plan.md'),
    types: { './types.yaml': parseYaml(read('after/types.yaml')) },
    hookScripts: { './badge.js': read('after/badge.js') },
    iconAliases: { './icons.yaml': parseYaml(read('after/icons.yaml')) },
    icons: { './logos/gh.svg': read('after/logos/gh.svg'), './logos/new.svg': read('after/logos/new.svg') },
};

function embeddedData(html: string): Record<string, unknown> {
    const match = new RegExp(`<script id="${DATA_ID}" type="application/json">([\\s\\S]*?)</script>`).exec(html);
    if (!match) throw new Error('埋め込んだ JSON が見つからない');
    return JSON.parse(match[1] ?? '') as Record<string, unknown>;
}
const page = (options: StandaloneOptions): Record<string, unknown> => embeddedData(renderStandalonePage(options, RUNTIME));

// 断ったときの誤り。断らなければ試験を落とす
function refusal(options: StandaloneOptions): MarkdagError {
    try {
        renderStandalonePage(options, RUNTIME);
    } catch (error) {
        if (error instanceof MarkdagError) return error;
        throw error;
    }
    throw new Error('断らなかった');
}

const DOC = [
    '---',
    'title: 計画',
    'ratio: .nan',
    'markdag:',
    '    groups:',
    '        run: { label: 実行 }',
    '        rest: { label: 残り }',
    '    relations:',
    '        depends:',
    '            - 設計 --> 作る',
    '---',
    '# 計画',
    '## 設計 %run',
    '- [ ] 画面 #owner:alice',
    '- ![図](a.png "題") の "字"',
    '    > ![詳細](c.png)',
    '',
    '    続き <img alt="b > c src=1" src=\'b.png\'> <video src="v.mp4"></video> です',
    '## 作る',
    '- $a$',
    '',
].join('\n');
const OLD = DOC.replace('画面', '画面の案');

type Edit = (parsed: ParsedDocument) => ParsedDocument;
const editNode =
    (id: number, change: (node: ParsedDocument['nodes'][number]) => Partial<ParsedDocument['nodes'][number]>): Edit =>
    (parsed) => ({ ...parsed, nodes: parsed.nodes.map((node) => (node.id === id ? { ...node, ...change(node) } : node)) });
const editHtml = (id: number, from: string, to: string): Edit =>
    editNode(id, ({ html }) => {
        if (!html.includes(from)) throw new Error(`「${from}」がない: ${html}`);
        return { html: html.replace(from, to) };
    });
const given = (edit: Edit): StandaloneOptions => ({ source: DOC, parsed: edit(parseDocument(DOC)), diffFrom: OLD });

describe('diffFrom を渡した書き出し', () => {
    it('コマンドが書くページと同じ素材を埋める', () => {
        const data = page({ ...AFTER, diffFrom: BEFORE });
        expect(data).toEqual(JSON.parse(read('data.json')));
        expect(Object.keys(data)).toEqual(['parsed', 'source', 'types', 'hookScripts', 'iconAliases', 'icons', 'diff']);
        expect(Object.keys(data.diff as object)).toEqual(['result', 'base']);
        expect(Object.keys((data.diff as { base: object }).base)).toEqual(['parsed', 'types', 'iconAliases', 'icons']);
    });

    it('文字だけの diffFrom では、使わない欄を埋めない', () => {
        const data = page({ source: DOC, diffFrom: OLD });
        expect(Object.keys(data)).toEqual(['parsed', 'source', 'diff']);
        expect(data.parsed).toEqual(JSON.parse(JSON.stringify(parseDocument(DOC))));
        expect(data.diff).toMatchObject({ result: { summary: { changed: 1, added: 0, removed: 0 } }, base: { parsed: JSON.parse(JSON.stringify(parseDocument(OLD))) } });
        expect(Object.keys((data.diff as { base: object }).base)).toEqual(['parsed']);
    });

    it('ロゴは渡されたままの文字で比べ、埋める前に sanitizeSvg を通す', () => {
        const source = '---\nmarkdag:\n    icons: { a: ./a.svg, b: ./b.svg }\n---\n# R\n## :a: :b: N\n';
        const dirty = (width: number): string => `<svg viewBox="0 0 9 9" onload="alert(1)"><path d="M0 0h${width}"/></svg>`;
        const clean = (width: number): string => `<svg viewBox="0 0 9 9"><path d="M0 0h${width}"/></svg>`;
        const data = page({ source, icons: { './a.svg': dirty(1), './b.svg': dirty(3) }, diffFrom: { source, logos: { './a.svg': dirty(2), './b.svg': dirty(3) } } });
        expect(data).toMatchObject({
            icons: { './a.svg': clean(1), './b.svg': clean(3) },
            diff: { result: { external: [{ kind: 'logo', ref: './a.svg', status: 'changed' }] }, base: { icons: { './a.svg': clean(2), './b.svg': clean(3) } } },
        });
        // 読めないロゴが混ざっていても、渡さないページと同じく書ける
        const broken = { './a.svg': 'not an svg', './b.svg': null as unknown as string };
        expect(page({ source, icons: broken, diffFrom: source })).toMatchObject({ icons: {} });
    });

    it('表示の指定とページの指定は、渡さないページと同じ所に入る', () => {
        const rest: StandaloneOptions = { title: '題', lang: 'ja', view: { theme: 'dark' }, state: { folded: [2] }, tasks: 'scratch', css: ['.a {}'], head: '<meta name="x">', containerClass: 'b' };
        const plain = renderStandalonePage({ ...rest, source: DOC, parsed: parseDocument(DOC) }, RUNTIME);
        const compared = renderStandalonePage({ ...rest, source: DOC, diffFrom: OLD }, RUNTIME);
        expect(compared.replace(/,"diff":\{.*\}(?=\}<\/script>)/, '')).toBe(plain);
    });
});

describe('diffFrom と一緒に渡す parsed', () => {
    it('解析したままの parsed と、画像の URL だけを書き換えた parsed は通り、渡したものを埋める', () => {
        const edits: Edit[] = [
            (parsed) => parsed,
            (parsed) => JSON.parse(JSON.stringify(parsed)) as ParsedDocument,
            editHtml(4, 'src="a.png"', 'src="data:image/png;base64,AAAA"'),
            editHtml(4, "src='b.png'", 'src="data:image/png;base64,BBBB"'),
            editHtml(4, 'src="a.png"', "src='x>y.png'"),
            // 詳細の画像は、本文に残した引用と一緒に書き換える
            editNode(4, ({ html, details }) => ({ html: html.replace('c.png', 'd.png'), details: details?.replace('c.png', 'd.png') ?? null })),
        ];
        for (const [index, edit] of edits.entries()) {
            const options = given(edit);
            expect(page(options).parsed, `${index}`).toEqual(JSON.parse(JSON.stringify(options.parsed)));
        }
        // 元の番号の付け方も見ておく (番号がずれると、上の書き換えが別のノードに当たる)
        expect(parseDocument(DOC).nodes.map(({ id, refText }) => `${id} ${refText}`)).toEqual(['1 計画', '2 設計', '3 画面', expect.stringContaining('4 '), '5 作る', expect.stringContaining('6 ')]);
    });

    const swapped: Edit = (parsed) => {
        const nodes = parsed.nodes.map((node) => ({ ...node }));
        const [, , third, fourth] = nodes;
        if (!third || !fourth) throw new Error('兄弟がない');
        [nodes[2], nodes[3]] = [{ ...fourth, id: 3 }, { ...third, id: 4 }];
        return { ...parsed, nodes };
    };
    const markdagOf = (parsed: ParsedDocument): Record<string, unknown> => parsed.frontmatter.markdag as Record<string, unknown>;
    const withMarkdag =
        (change: (markdag: Record<string, unknown>) => Record<string, unknown>): Edit =>
        (parsed) => ({ ...parsed, frontmatter: { ...parsed.frontmatter, markdag: change(markdagOf(parsed)) } });

    const REFUSED: Array<[string, Edit, string]> = [
        ['兄弟を並べ替えた', swapped, 'ノード 3'],
        ['文字の違う', editHtml(3, '画面', '画面 2'), 'ノード 3「画面」の html'],
        ['relations の違う', withMarkdag((markdag) => ({ ...markdag, relations: { depends: ['作る --> 設計'] } })), 'frontmatter'],
        ['グループの定義の順が違う', withMarkdag((markdag) => ({ ...markdag, groups: Object.fromEntries(Object.entries(markdag.groups as object).reverse()) })), 'frontmatter'],
        ['題の違う', (parsed) => ({ ...parsed, frontmatter: { ...parsed.frontmatter, title: '別' } }), 'frontmatter'],
        ['ノードの足りない', (parsed) => ({ ...parsed, nodes: parsed.nodes.slice(0, -1) }), 'ノードの数'],
        ['ノードの多い', (parsed) => ({ ...parsed, nodes: [...parsed.nodes, { ...(parsed.nodes[5] as ParsedDocument['nodes'][number]), id: 7 }] }), 'ノードの数'],
        ['画像の代替文字の違う', editHtml(4, 'alt="図"', 'alt="絵"'), 'ノード 4'],
        ['画像の題の違う', editHtml(4, 'title="題"', 'title="別"'), 'ノード 4'],
        ['画像の消えた', editHtml(4, '<img src="a.png" alt="図" title="題">', ''), 'ノード 4'],
        ['動画の URL の違う', editHtml(4, 'v.mp4', 'w.mp4'), 'ノード 4'],
        ['詳細の違う', editNode(4, () => ({ details: null })), 'ノード 4'],
        ['タスクの違う', editNode(3, ({ task }) => ({ task: task && { ...task, state: 'done', checked: true } })), 'の task'],
        ['タスクの欄の足りない', editNode(3, ({ task }) => ({ task: { line: task?.line, state: task?.state } as unknown as typeof task })), 'の task'],
        ['タグの違う', editNode(3, () => ({ tags: [] })), 'の tags'],
        ['グループの違う', editNode(2, () => ({ groups: ['rest'] })), 'の groups'],
        ['行の違う', editNode(3, () => ({ lines: { start: 0, end: 1 } })), 'の lines'],
        ['欄の足りない', editNode(3, () => ({ foldHint: undefined as unknown as number })), 'の foldHint'],
        ['飾りの有無の違う', (parsed) => ({ ...parsed, styleUrls: [] }), 'styleUrls'],
        ['抽出の有無の違う', (parsed) => ({ ...parsed, extracted: false }), 'extracted'],
        ['記号の絵のない', (parsed) => ({ ...parsed, taskIcons: null }), 'taskIcons'],
    ];
    it.each(REFUSED)('%s parsed は断り、違う所を知らせる', (_name, edit, where) => {
        const error = refusal(given(edit));
        expect(error.code).toBe('invalid-input');
        expect(error.functionName).toBe('buildStandaloneHtml');
        expect(error.message).toContain(where);
        expect(error.message).toContain('source');
        // diffFrom がなければ、これまでどおり確かめずに書く
        const { parsed, source } = given(edit);
        expect(() => renderStandalonePage({ parsed, source }, RUNTIME)).not.toThrow();
    });

    // 抜けた要素は、埋める JSON では null になり、開いたページが読めない
    const drop = <T>(list: readonly T[], at: number): T[] => {
        const copy = [...list];
        delete copy[at];
        return copy;
    };
    const HOLES: Array<[string, Edit, string]> = [
        ['タグ', editNode(3, ({ tags }) => ({ tags: drop(tags, 0) })), 'ノード 3「画面」の tags'],
        ['タグの値', editNode(3, ({ tags }) => ({ tags: tags.map((tag) => ({ ...tag, values: drop(tag.values, 0) })) })), 'ノード 3「画面」の tags'],
        ['グループ', editNode(2, ({ groups }) => ({ groups: drop(groups, 0) })), 'ノード 2「設計」の groups'],
        ['ノード', (parsed) => ({ ...parsed, nodes: drop(parsed.nodes, 2) }), 'ノード 3「画面」'],
        ['飾りの URL', (parsed) => ({ ...parsed, styleUrls: drop(parsed.styleUrls, 0) }), 'styleUrls'],
    ];
    it.each(HOLES)('%s の抜けた配列のある parsed は断る', (_name, edit, where) => {
        const error = refusal(given(edit));
        expect(error).toMatchObject({ code: 'invalid-input', functionName: 'buildStandaloneHtml' });
        expect(error.message).toContain(where);
    });
    it.each([
        ['undefined の入ったタグ', editNode(3, () => ({ tags: [undefined] as unknown as ParsedDocument['nodes'][number]['tags'] })), 'の tags'],
        ['null のノード', (parsed) => ({ ...parsed, nodes: parsed.nodes.map((node) => (node.id === 3 ? (null as unknown as typeof node) : node)) }), 'ノード 3'],
        ['nodes のない', (parsed) => ({ ...parsed, nodes: undefined as unknown as ParsedDocument['nodes'] }), 'ノードの数'],
        ['並びでない nodes', (parsed) => ({ ...parsed, nodes: { length: 6 } as unknown as ParsedDocument['nodes'] }), 'ノードの数'],
        ['JSON にすると変わる欄', editNode(3, ({ tags }) => ({ tags: Object.assign([...tags], { toJSON: () => [] }) })), 'の tags'],
    ] as Array<[string, Edit, string]>)('%s parsed も、例外ではなく同じ誤りで断る', (_name, edit, where) => {
        const error = refusal(given(edit));
        expect(error).toMatchObject({ code: 'invalid-input', functionName: 'buildStandaloneHtml' });
        expect(error.message).toContain(where);
    });

    // 画像の要素ではなく、文字として読まれる所の「<img src="t.png">」
    const IMAGE = '<img src="t.png">';
    const inBody = (html: string): string => `---\nmarkdag: {}\n---\n# 題\n\n- 甲\n\n    続き ${html} です\n`;
    const rewritten = (html: string): StandaloneOptions => {
        const source = inBody(html);
        const parsed = parseDocument(source);
        const nodes = parsed.nodes.map((node) => ({ ...node, html: node.html.replace(IMAGE, '<img src="data:image/png;base64,AAAA">'), details: node.details?.replace(IMAGE, '<img src="data:image/png;base64,AAAA">') ?? null }));
        if (nodes.every(({ html }, index) => html === parsed.nodes[index]?.html)) throw new Error(`画像の字がない: ${JSON.stringify(parsed.nodes.map((node) => node.html))}`);
        return { source, parsed: { ...parsed, nodes }, diffFrom: `${source}\n- 前だけ\n` };
    };
    it.each([
        ['textarea', `<textarea>${IMAGE}</textarea>`],
        ['大文字と属性のある textarea', `<TEXTAREA rows="2" title="a > b">x ${IMAGE}</TextArea >`],
        ['閉じていない textarea', `<textarea>${IMAGE}`],
        ['似た名前の閉じタグのある textarea', `<textarea></textareas>${IMAGE}</textarea>`],
        ...['title', 'style', 'script', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'].map((name) => [name, `<${name}>${IMAGE}</${name}>`]),
        ['plaintext', `<plaintext>${IMAGE}`],
        ['コメント', `<!-- ${IMAGE} -->`],
        ['途中に > のあるコメント', `<!-- a > b ${IMAGE} -->`],
        ['属性の値', `<b title='${IMAGE}'>太字</b>`],
        ['SVG の CDATA', `<svg><text><![CDATA[<q> ${IMAGE}]]></text></svg>`],
        ['途中に > のない SVG の CDATA', `<svg><text><![CDATA[${IMAGE}]]></text></svg>`],
        // 読み分けきれないので、同じ中身の中の画像の URL も、同じであることを求める
        ['CDATA のあと', `<svg><text><![CDATA[x]]></text></svg> ${IMAGE}`],
    ] as Array<[string, string]>)('%s の中の、画像の書き方をした字の違いは、画像の URL の違いとはみなさない', (_name, html) => {
        const error = refusal(rewritten(html));
        expect(error.code).toBe('invalid-input');
        expect(error.message).toContain('ノード 2');
    });
    it.each([
        ['textarea のあと', `<textarea>x</textarea> ${IMAGE}`],
        ['コメントのあと', `<!-- x --> ${IMAGE} <!-- y -->`],
        ['空のコメントのあと', `<!----> ${IMAGE} <!-- y -->`],
        ['引用符の片方だけある文字の間', `<b>it's</b> ${IMAGE} <b>it's</b>`],
        ['名前の頭が同じ要素の中', `<titles>${IMAGE}</titles>`],
        ['要素の中', `<b title="a > b">${IMAGE}</b>`],
        ['CDATA ではない、似た字のあと', `<b>[CDATA[ x ]]</b> ${IMAGE}`],
    ] as Array<[string, string]>)('%s の画像は、URL を書き換えても通る', (_name, html) => {
        const options = rewritten(html);
        expect(page(options).parsed).toEqual(JSON.parse(JSON.stringify(options.parsed)));
    });

    // 読むたびに値の替わる入力でも、照合した値とは別の値を埋めない。何回目の読みで替わっても、断るか、照合した値を埋めるかのどちらか
    describe('読むたびに値の替わる入力', () => {
        // after 回読むまでは初めの値、そのあとは other。isReversed なら逆
        const flipping = <T extends object>(holder: T, key: keyof T, other: unknown, after: number, isReversed = false): T => {
            const { [key]: value } = holder;
            let reads = 0;
            return Object.defineProperty({ ...holder }, key, { get: () => (reads++ < after !== isReversed ? value : other), enumerable: true, configurable: true });
        };
        const [first, second, third] = parseDocument(DOC).nodes as [ParsedDocument['nodes'][number], ParsedDocument['nodes'][number], ParsedDocument['nodes'][number]];
        const CHANGING: Array<[string, (after: number) => ParsedDocument]> = [
            ['ノードの html の getter', (after) => ({ ...parseDocument(DOC), nodes: parseDocument(DOC).nodes.map((node) => (node.id === 3 ? flipping(node, 'html', '別の字', after) : node)) })],
            ['初めは違う値を返す html の getter', (after) => ({ ...parseDocument(DOC), nodes: parseDocument(DOC).nodes.map((node) => (node.id === 3 ? flipping(node, 'html', '別の字', after, true) : node)) })],
            ['nodes の getter', (after) => flipping(parseDocument(DOC), 'nodes', [first, third, second], after)],
            ['frontmatter の getter', (after) => flipping(parseDocument(DOC), 'frontmatter', { title: '別' }, after)],
            [
                '呼ばれるたびに違う値を返す toJSON',
                (after) => {
                    let calls = 0;
                    const parsed = parseDocument(DOC);
                    return Object.assign({ ...parsed }, { toJSON: () => (calls++ < after ? parsed : { ...parsed, nodes: [first] }) });
                },
            ],
        ];
        it.each(CHANGING)('%s', (_name, make) => {
            const expected = JSON.parse(JSON.stringify(parseDocument(DOC))) as ParsedDocument;
            const outcomes = new Set<string>();
            for (let after = 0; after < 12; after += 1) {
                let data: Record<string, unknown> | null = null;
                try {
                    data = page({ source: DOC, parsed: make(after), diffFrom: OLD });
                } catch (error) {
                    expect(error).toMatchObject({ code: 'invalid-input' });
                }
                if (data !== null) expect(data.parsed, `${after} 回読んだあとに替わる`).toEqual(expected);
                outcomes.add(data === null ? '断る' : '埋める');
            }
            expect([...outcomes].sort()).toEqual(['埋める', '断る']);
        });

        it.each([
            ['null', null],
            ['undefined', undefined],
            ['数', 1],
            ['並び', []],
        ])('JSON にすると %s になる parsed は断る', (_name, value) => {
            const parsed = { ...parseDocument(DOC), toJSON: () => value };
            expect(refusal({ source: DOC, parsed, diffFrom: OLD })).toMatchObject({ code: 'invalid-input', functionName: 'buildStandaloneHtml', message: expect.stringContaining('parsed が') as string });
        });

        it('ロゴの getter: 比べた絵を埋める', () => {
            const source = '---\nmarkdag:\n    icons: { a: ./a.svg }\n---\n# R\n## :a: N\n';
            const svg = (width: number): string => `<svg viewBox="0 0 9 9"><path d="M0 0h${width}"/></svg>`;
            for (let after = 0; after < 6; after += 1) {
                const icons = flipping({ './a.svg': svg(1) }, './a.svg', svg(2), after);
                const data = page({ source, icons, diffFrom: { source, logos: { './a.svg': svg(1) } } }) as { icons: Record<string, string>; diff: { result: { external: unknown[] } } };
                expect(data.diff.result.external.length === 0, `${after} 回読んだあとに替わる`).toBe(data.icons['./a.svg'] === svg(1));
            }
        });

        it('参照先と原文の getter: 比べた中身を埋める', () => {
            const source = '---\nmarkdag:\n    types: { $ref: ./t.yaml }\n---\n# R\n';
            const [same, other] = [{ groups: { a: { label: 'A' } } }, { groups: { a: { label: 'B' } } }];
            for (let after = 0; after < 12; after += 1) {
                const types = flipping({ './t.yaml': same as Record<string, unknown> }, './t.yaml', other, after);
                const data = page({ source, types, diffFrom: { source, types: { './t.yaml': same } } }) as { types: Record<string, unknown>; diff: { result: { external: unknown[] } } };
                expect(data.diff.result.external.length === 0, `${after} 回読んだあとに替わる`).toBe(JSON.stringify(data.types['./t.yaml']) === JSON.stringify(same));
                const texts = page(flipping<StandaloneOptions>({ source, diffFrom: source }, 'source', source.replace('# R', '# S'), after)) as { source: string; parsed: ParsedDocument };
                expect(texts.source, `${after} 回読んだあとに替わる`).toContain(`# ${texts.parsed.nodes[0]?.refText}`);
            }
        });
    });

    it('source のない書き出しと、形の違う diffFrom は断る', () => {
        const parsed = parseDocument(DOC);
        for (const options of [{ parsed }, {}]) {
            expect(refusal({ ...options, diffFrom: OLD })).toMatchObject({ code: 'invalid-input', functionName: 'buildStandaloneHtml', message: expect.stringMatching(/diffFrom を渡すときは、source/) as string });
        }
        for (const [diffFrom, where] of [
            [1, 'diffFrom'],
            [null, 'diffFrom'],
            [{ types: {} }, 'diffFrom.source'],
            [{ source: OLD, types: [] }, 'diffFrom.types'],
            [{ source: OLD, logos: { './a.svg': 1 } }, './a.svg'],
        ] as Array<[unknown, string]>) {
            expect(refusal({ source: DOC, diffFrom: diffFrom as string })).toMatchObject({ code: 'invalid-input', functionName: 'buildStandaloneHtml', message: expect.stringContaining(where) as string });
        }
    });
});

describe('diffFrom を渡さない書き出し', () => {
    it('素材の欄は増えず、undefined を渡しても同じ文字になる', () => {
        const options: StandaloneOptions = { ...AFTER, parsed: parseDocument(AFTER.source ?? ''), tasks: 'scratch', title: 'x' };
        const plain = renderStandalonePage(options, RUNTIME);
        expect(Object.keys(embeddedData(plain))).toEqual(['parsed', 'source', 'types', 'hookScripts', 'tasks', 'iconAliases', 'icons']);
        expect(renderStandalonePage({ ...options, diffFrom: undefined }, RUNTIME)).toBe(plain);
        // 埋める形のほうの欄は、書き出す側の入力ではない
        expect(renderStandalonePage({ ...options, diff: { result: {} } } as StandaloneOptions, RUNTIME)).toBe(plain);
    });

    it('wasm を読む前は、素材を確かめる前に WasmNotReadyError になる', async () => {
        reset();
        try {
            expect(() => renderStandalonePage({ source: DOC, diffFrom: OLD }, RUNTIME)).toThrow(expect.objectContaining({ name: 'WasmNotReadyError' }) as Error);
        } finally {
            await initFromFile(fileURLToPath(new URL('../target/wasm32-unknown-unknown/release/markdag_wasm.wasm', import.meta.url)));
        }
    });
});
