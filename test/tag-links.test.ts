// タグの値のリンクの公開の形: 解析の結果 (NodeTag.links)、タグを本文の形に戻す formatTag、図に描く字を作る tagLabel、
// フックに渡る値、書き換えの操作に足した欄と結果、図のタグの行の組み立て。リンクの読み方と書き戻し方そのものは Rust のテストが見る。
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as core from '../src/core';
import * as markdag from '../src/index';
import { createHookDocument } from '../src/model/hooks';
import { renderDocument } from '../src/model/model';
import { tagLabel } from '../src/model/tags';
import type { TagLineStyle } from '../src/view/icons';
import { fillTagLine } from '../src/view/tag-line';
import { reset } from '../src/wasm';
import { initFromFile } from '../src/wasm/node';

const HEAD = '---\nmarkdag:\n---\n# R\n';
const nodeOf = (marks: string): core.OutlineNode => core.parseDocument(`${HEAD}- n ${marks}\n`).nodes[1] as core.OutlineNode;
const tagsOf = (marks: string): core.NodeTag[] => nodeOf(marks).tags;
const tagOf = (mark: string): core.NodeTag => {
    const tags = tagsOf(mark);
    expect(tags, mark).toHaveLength(1);
    return tags[0] as core.NodeTag;
};
// 位置を除いたタグ
const bare = ({ at, ...tag }: core.NodeTag): Omit<core.NodeTag, 'at'> => tag;

// 種から決まる乱数
function randomOf(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
}

describe('公開の型', () => {
    it('どちらの入口からも同じ型と関数', () => {
        expect(markdag.formatTag).toBe(core.formatTag);
        expectTypeOf<core.TagLink>().toEqualTypeOf<{ index: number; href: string; title?: string; written?: string }>();
        expectTypeOf<markdag.TagLink>().toEqualTypeOf<core.TagLink>();
        expectTypeOf<core.NodeTag['links']>().toEqualTypeOf<core.TagLink[] | undefined>();
        expectTypeOf<core.TagRef>().toEqualTypeOf<{ key: string; value: string | null; written?: string }>();
        expectTypeOf<markdag.TagRef>().toEqualTypeOf<core.TagRef>();
        expectTypeOf(core.formatTag).toBeCallableWith({ key: 'k', values: ['v'] });
        expect(core).not.toHaveProperty('tagLabel');
        expect(markdag).not.toHaveProperty('tagLabel');
    });
});

describe('解析の結果', () => {
    it('リンクのある値は、表示の文字とリンクに分かれる', () => {
        expect(bare(tagOf('#pr:[PR 12](https://a.b/12 "題"),x,https://a.b'))).toEqual({
            key: 'pr',
            values: ['PR 12', 'x', 'https://a.b'],
            links: [
                { index: 0, href: 'https://a.b/12', title: '題', written: '[PR 12](https://a.b/12 "題")' },
                { index: 2, href: 'https://a.b' },
            ],
        });
    });

    it('リンクのないタグには links の欄がない', () => {
        expect(bare(tagOf('#pr:a,"b c"'))).toEqual({ key: 'pr', values: ['a', 'b c'] });
    });

    it('モデルのタグにはリンクがあり、フックに渡るのはキーと値だけ', () => {
        const { parsed, model } = renderDocument(`${HEAD}- n #pr:[PR 12](https://a.b/12),x #k\n`);
        expect(model.tagsOf.get(2)).toEqual(parsed.nodes[1]?.tags);
        const { nodes, frontmatter } = parsed;
        const document = createHookDocument({ nodes, model, frontmatter, source: () => '', folded: () => [], diagnostics: () => [] });
        expect(document.node(2)?.tags).toEqual([
            { key: 'pr', values: ['PR 12', 'x'] },
            { key: 'k', values: [] },
        ]);
    });
});

describe('formatTag', () => {
    it('リンクの形の値は書いた字、ほかは今までの囲み方', () => {
        for (const mark of ['#pr:[PR 12](u)', '#pr:[a, "b"](u "題"),x,"y z"', '#url:https://a.b,[t](v)', '#"a b":[x](y)', '#k:"",[x](y)', '#k:[draft', '#k']) {
            expect(core.formatTag(tagOf(mark)), mark).toBe(mark);
        }
    });

    it('links のない引数も受け取り、書いた字のないリンクの値は文字のまま', () => {
        expect(core.formatTag({ key: 'k', values: ['a', 'b c'] })).toBe('#k:a,"b c"');
        expect(core.formatTag({ key: 'k', values: ['https://a.b'], links: [{ index: 0, href: 'https://a.b' }] })).toBe('#k:https://a.b');
    });

    it('リンクに読まれうる文字の値だけを囲む', () => {
        for (const [values, written] of [
            [['[a](b)'], '#k:"[a](b)"'],
            [['[a', 'b](c)'], '#k:"[a",b](c)'],
            [['x', '[a', 'y', 'b](c)'], '#k:x,"[a",y,b](c)'],
            // 前にあるものは、あとの `](` とつながらない
            [['a](b)', '[c'], '#k:a](b),[c'],
            [['a[b](c)'], '#k:a[b](c)'],
            [['[a]', '(b)'], '#k:[a],(b)'],
        ] as Array<[string[], string]>) {
            expect(core.formatTag({ key: 'k', values }), written).toBe(written);
            expect(bare(tagOf(written)), written).toEqual({ key: 'k', values });
        }
        // 後ろのリンクの形の値とつながるものも囲む
        const tag = tagOf('#k:"[a",[b](u)');
        expect(core.formatTag(tag)).toBe('#k:"[a",[b](u)');
    });

    it('書いた字を読み直すと、同じキーと値とリンクになる (乱数)', () => {
        const random = randomOf(20261231);
        const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
        const pieces = ['[', ']', '(', ')', '](', '](u)', ',', '"', '\\', ' ', 'a', 'b', '<', '>', '`', '!', '#', '%', '$', '&amp;', 'https://a.b', '日本', '\u3000', '*', '_'];
        const keys = ['k', '1', 'a b', '日本', '[k](u)', 'a"b\\', '#k'];
        const links = ['[a](u)', '[a, b](u "題")', '[\\]](<u v>)', '[](u)', '[a `]` b](u)'];
        let withLinks = 0;
        for (let round = 0; round < 6000; round += 1) {
            const values = Array.from({ length: 1 + Math.floor(random() * 4) }, () => Array.from({ length: Math.floor(random() * 5) }, () => pick(pieces)).join(''));
            const texts = { key: pick(keys), values };
            const written = core.formatTag(texts);
            // URL をそのまま書いた値には、書いた字の欄のないリンクが付く
            const { links: found, ...read } = bare(tagOf(written));
            expect(read, written).toEqual(texts);
            expect((found ?? []).filter((link) => link.written !== undefined), written).toEqual([]);
            // リンクの形の値を混ぜる
            const mixed = Array.from({ length: 1 + Math.floor(random() * 4) }, () => (random() < 0.5 ? pick(links) : core.formatTag({ key: 'k', values: [pick(values)] }).slice(3)));
            const [first, ...rest] = tagsOf(`#k:${mixed.join(',')}`);
            if (first === undefined || rest.length > 0) continue;
            withLinks += first.links?.some((link) => link.written !== undefined) ? 1 : 0;
            const again = core.formatTag(first);
            expect(bare(tagOf(again)), `${mixed.join(',')} → ${again}`).toEqual(bare(first));
        }
        expect(withLinks).toBeGreaterThan(2000);
    });
});

// Rust が診断の文に書く、同じタグの字
function labelInDiagnostic(marks: string): string {
    const source = `---\nmarkdag:\n    tags:\n        unknownKey: deny\n---\n# R\n- n ${marks}\n`;
    const [issue] = renderDocument(source).model.diagnostics;
    const found = /^2 .*?の (.*) は、markdag\.tags\.keys に定義のないキーです$|の (#.*) は、markdag\.tags\.keys に定義のないキーです$/su.exec(issue?.message ?? '');
    return found?.[1] ?? found?.[2] ?? `読めない診断: ${issue?.message}`;
}

describe('tagLabel', () => {
    const MARKS = [
        '#k',
        '#"a b"',
        '#k:""',
        '#k:a,"b c",d',
        '#pr:[PR 12](u)',
        '#pr:[a, "b"](u "題"),x,"y z"',
        '#url:https://a.b,[t](v)',
        '#k:"https://a.b/x,y"',
        '#k:"[a](u)"',
        '#k:"[a",b](u)',
        '#k:[a](b)tail)',
        '#k:[draft',
        '#"a b":"[x](y)",[x](y)',
        '#k:[日本😀](u),[x](y)',
        '#k:[a&#13;&#10;b&#10;](u),"c d",[x](y)',
        '#k:[a&#8232;b&#8233;](u),"c d",[x](y)',
        '#k:"a\u2028b",[x](y)',
    ];

    it('リンクの表示の改行は、1 字ずつ空白にする。値と書いた字は変えない', () => {
        for (const [entity, value] of [['&#8232;', '\u2028'], ['&#8233;', '\u2029']] as const) {
            const tag = tagOf(`#k:[a${entity}b](u),"c${value}d"`);
            const { text, values } = tagLabel(tag);
            expect(text).toBe(`#k:a b,"c${value}d"`);
            expect(values.map(({ link }) => link && text.slice(link.from, link.to))).toEqual(['a b', undefined]);
            expect(tag.values).toEqual([`a${value}b`, `c${value}d`]);
        }
        const tag = tagOf('#k:[a&#13;&#10;b&#10;](u),c');
        const { text, values } = tagLabel(tag);
        expect(text).toBe('#k:a  b ,c');
        expect(values.map(({ from, to }) => text.slice(from, to))).toEqual(['a  b ', 'c']);
        expect(values.map(({ link }) => link && text.slice(link.from, link.to))).toEqual(['a  b ', undefined]);
        expect(tag.values).toEqual(['a\r\nb\n', 'c']);
        expect(tag.links?.map(({ written }) => written)).toEqual(['[a&#13;&#10;b&#10;](u)']);
    });

    it('Rust が診断に書く字と同じ', () => {
        for (const mark of MARKS) expect(tagLabel(tagOf(mark)).text, mark).toBe(labelInDiagnostic(mark));
    });

    it('リンクのないタグでは、0.17.0 の formatTag と同じ囲み方で、リンクに見える値も囲まない', () => {
        for (const [values, text] of [
            [[], '#k'],
            [[''], '#k:""'],
            [['a', 'b c', 'd"e'], '#k:a,"b c","d\\"e"'],
            [['[a](b)'], '#k:[a](b)'],
            [['[a', 'b](c)'], '#k:[a,b](c)'],
        ] as Array<[string[], string]>) {
            expect(tagLabel({ key: 'k', values }).text).toBe(text);
        }
    });

    it('値ごとの範囲は囲みの " を含み、リンクの範囲は含まない', () => {
        const parts = (mark: string): Array<{ value: string; link?: [string, string] }> => {
            const { text, values } = tagLabel(tagOf(mark));
            return values.map(({ from, to, link }) => ({ value: text.slice(from, to), ...(link ? { link: [text.slice(link.from, link.to), link.target.href] as [string, string] } : {}) }));
        };
        expect(parts('#k')).toEqual([]);
        expect(parts('#k:a,"b c",""')).toEqual([{ value: 'a' }, { value: '"b c"' }, { value: '""' }]);
        expect(parts('#pr:x,[PR 12](u "題"),"y z",https://a.b')).toEqual([{ value: 'x' }, { value: 'PR 12', link: ['PR 12', 'u'] }, { value: '"y z"' }, { value: 'https://a.b', link: ['https://a.b', 'https://a.b'] }]);
        expect(parts('#k:"https://a.b/x,y"')).toEqual([{ value: '"https://a.b/x,y"', link: ['https://a.b/x,y', 'https://a.b/x,y'] }]);
        // 同じキーを 2 回書いたタグ
        expect(parts('#k:[a](u) #k:b,[c](v)')).toEqual([{ value: 'a', link: ['a', 'u'] }, { value: 'b' }, { value: 'c', link: ['c', 'v'] }]);
    });
});

describe('図のタグの行', () => {
    const style = (isStacked: boolean, isEditing: boolean): TagLineStyle => ({ isStacked, isEditing });
    const filled = (tags: core.NodeTag[], how: TagLineStyle): { html?: string; text?: string } => {
        const line = { innerHTML: undefined, textContent: undefined } as unknown as HTMLElement;
        fillTagLine(line, tags, [], null, how);
        return line.innerHTML === undefined ? { text: line.textContent ?? '' } : { html: line.innerHTML };
    };

    it('リンクのない行は、縦に並べる図では改行で、ほかは空白でつないだ文字 1 つ。編集ではタグごとに分ける', () => {
        const tags = [tagOf('#k:a,"b c"'), tagOf('#x')];
        expect(filled(tags, style(false, false))).toEqual({ text: '#k:a,"b c" #x' });
        expect(filled(tags, style(true, false))).toEqual({ text: '#k:a,"b c"\n#x' });
        const parted = { html: '<span class="mdag-tag" data-tag-key="k">#k:a,&quot;b c&quot;</span> <span class="mdag-tag" data-tag-key="x">#x</span>' };
        expect(filled(tags, style(false, true))).toEqual(parted);
        expect(filled(tags, style(true, true))).toEqual(parted);
    });

    it('リンクのある行は、縦に並べる図と編集ではタグごとに分け、横に並べる図では分けない', () => {
        const tags = [tagOf('#k:[a](u "題"),b'), tagOf('#x')];
        const link = '#k:<a href="u" title="題">a</a>,b';
        const parted = { html: `<span class="mdag-tag" data-tag-key="k">${link}</span> <span class="mdag-tag" data-tag-key="x">#x</span>` };
        expect(filled(tags, style(false, false))).toEqual({ html: `${link} #x` });
        for (const how of [style(true, false), style(false, true), style(true, true)]) expect(filled(tags, how)).toEqual(parted);
    });

    it('HTML で描くと消える U+0000 は、リンクのある行でだけ、U+FFFD の 1 字にする', () => {
        const [nul, link, bare] = [{ key: 'k', values: ['a\0b'] }, { key: 'm', values: ['2'], links: [{ index: 0, href: 'u' }] }, { key: 'x', values: ['1'] }].map((tag) => ({ ...tag, at: { line: 1, column: 1, length: 1 } })) as [core.NodeTag, core.NodeTag, core.NodeTag];
        expect(filled([nul, link], style(false, false))).toEqual({ html: '#k:a\uFFFDb #m:<a href="u">2</a>' });
        expect(filled([nul, link], style(true, false)).html).toContain('#k:a\uFFFDb<');
        expect(filled([nul, bare], style(true, false))).toEqual({ text: '#k:a\0b\n#x:1' });
        expect(filled([nul, bare], style(true, true)).html).toContain('#k:a\0b<');
    });

    it('リンクのある行を組み立てるのは 1 度だけ', () => {
        for (const how of [style(false, false), style(true, false), style(false, true), style(true, true)]) {
            let reads = 0;
            const link = {
                index: 0,
                get href() {
                    reads += 1;
                    return 'u';
                },
            };
            filled([{ key: 'k', values: ['a', 'b'], links: [link], at: { line: 1, column: 1, length: 1 } }], how);
            expect(reads, JSON.stringify(how)).toBe(1);
        }
    });
});

describe('editSource', () => {
    const source = `${HEAD}- n #owner:[alice](https://a.b/x),bob\n- m #owner:carol\n`;
    const nodes = [{ id: 2, refText: 'n' }];
    const lineOf = (outcome: core.EditOutcome): string => (outcome.status === 'edited' ? (outcome.source.split('\n')[4] as string) : `${outcome.status} ${outcome.reason?.code}`);

    it('replace と input: 指した値だけを、欄に打った字で直し、いま付いている値を返す', () => {
        const replace = { key: 'owner', value: 'bob' };
        const texts = core.editSource(source, { kind: 'setTag', nodes, key: 'owner', value: 'carol', replaceKey: null, replace, input: true });
        expect(lineOf(texts)).toBe('- n #owner:[alice](https://a.b/x),carol');
        expect(texts).toMatchObject({ status: 'edited', tag: { key: 'owner', value: 'carol' } });
        const linked = core.editSource(source, { kind: 'setTag', nodes, key: 'owner', value: '[carol](u)', replaceKey: null, replace, input: true });
        expect(lineOf(linked)).toBe('- n #owner:[alice](https://a.b/x),[carol](u)');
        expect(linked).toMatchObject({ tag: { key: 'owner', value: 'carol', written: '[carol](u)' } });
    });

    it('input がなければ、value はリンクの形でも文字の値', () => {
        const outcome = core.editSource(`${HEAD}- n\n`, { kind: 'setTag', nodes, key: 'pr', value: '[PR 12](u)', replaceKey: null });
        expect(lineOf(outcome)).toBe('- n #pr:"[PR 12](u)"');
    });

    it('指した値がなければ tag-not-found で断る', () => {
        const outcome = core.editSource(source, { kind: 'setTag', nodes, key: 'owner', value: 'x', replaceKey: null, replace: { key: 'owner', value: 'dave' } });
        expect(outcome).toEqual({ status: 'refused', reason: { code: 'tag-not-found', message: expect.stringMatching(/\S/), path: null } });
    });

    it('removeTag の tag と、toggleTag の exact と written', () => {
        const alice = { key: 'owner', value: 'alice', written: '[alice](https://a.b/x)' };
        expect(lineOf(core.editSource(source, { kind: 'removeTag', nodes, key: 'owner', tag: alice }))).toBe('- n #owner:bob');
        const added = core.editSource(source, { kind: 'toggleTag', nodes, key: ' owner ', value: 'dave', exact: true, written: '[dave](v)' });
        expect(lineOf(added)).toBe('- n #owner:[alice](https://a.b/x),bob #" owner ":[dave](v)');
    });

    it('足した欄を省くか undefined なら 0.17.0 と同じで、結果に tag の欄がない', () => {
        for (const extra of [{}, { replace: undefined, input: undefined }]) {
            const outcome = core.editSource(source, { kind: 'setTag', nodes, key: 'owner', value: 'x', replaceKey: null, ...extra });
            expect(lineOf(outcome)).toBe('- n #owner:x');
            expect(outcome).not.toHaveProperty('tag');
        }
        for (const op of [
            { kind: 'removeTag', nodes, key: 'owner', tag: undefined },
            { kind: 'toggleTag', nodes, key: 'k', value: null, exact: undefined, written: undefined },
            { kind: 'renameNode', node: nodes[0] as core.NodeTarget, label: 'z' },
        ] as core.EditOp[]) {
            const outcome = core.editSource(source, op);
            expect(outcome.status).toBe('edited');
            expect(outcome).not.toHaveProperty('tag');
        }
    });
});

// wasm を外すので最後に置き、読み直してから終える
describe('init の前', () => {
    it('formatTag と tagLabel は、リンクのある値でも、リンクに見える値でも呼べる', async () => {
        const tags = ['#pr:[PR 12](u)', '#k:"[a](u)"', '#k:https://a.b'].map(tagOf);
        reset();
        try {
            expect(() => core.parseDocument('')).toThrow(core.WasmNotReadyError);
            expect(tags.map(core.formatTag)).toEqual(['#pr:[PR 12](u)', '#k:"[a](u)"', '#k:https://a.b']);
            expect(tags.map((tag) => tagLabel(tag).text)).toEqual(['#pr:PR 12', '#k:[a](u)', '#k:https://a.b']);
        } finally {
            await initFromFile(fileURLToPath(new URL('../target/wasm32-unknown-unknown/release/markdag_wasm.wasm', import.meta.url)));
        }
    });
});
