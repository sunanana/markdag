// タグのパネルのうち、リンクの付いた値と、値を 2 つ以上持つタグの扱い (DOM を使わない部品) を確かめる。
// 付いているタグの行 (キー、表示の文字、書いた字の組)、付け外しの一覧と最近使ったタグの行 (キーと表示の文字)、行の文字、値の欄に出す字、
// 絞り込み、書き換えの入口へ渡す操作、結果の文を見る。欄に出した字と操作は、本物の書き換えに通して原文で確かめる
import { describe, expect, it } from 'vitest';
import * as core from '../src/core';
import type { EditOp, EditOutcome, GraphModel, NodeTag, NodeTarget } from '../src/core';
import { editedNotice, removeTagOp, setTagOp, toggleTagOp } from '../src/editor/commands';
import { tagLabel } from '../src/model/tags';
import { attachedTags, filterTags, hasTag, hasTagValue, mergeTags, registeredTags, rememberTag, sameTag, sameTagValue, tagFieldText, tagSource, tagState, tagText, tagValueStates, type TagChoice } from '../src/editor/tags';

const LINK = '[PR 12](https://a.b/12)';
const OTHER = '[PR 12](https://a.b/other "題")';

const docOf = (...items: string[]): string => ['---', 'markdag:', '---', '# R', '', ...items, ''].join('\n');

function modelOf(source: string): GraphModel {
    const { nodes, frontmatter } = core.parseDocument(source);
    return core.buildModel(nodes, frontmatter, source);
}

const targetOf = (source: string, id: number): NodeTarget => ({ id, refText: core.parseDocument(source).nodes.find((node) => node.id === id)?.refText ?? '' });
const targetsOf = (source: string, ids: number[]): NodeTarget[] => ids.map((id) => targetOf(source, id));

const text = (key: string, value: string | null = null): TagChoice => ({ key, value });
const link = (key: string, value: string, written: string): TagChoice => ({ key, value, written });

type Edited = Extract<EditOutcome, { status: 'edited' }>;

function edited(source: string, op: EditOp): Edited {
    const outcome = core.editSource(source, op);
    if (outcome.status !== 'edited') throw new Error(`${JSON.stringify(op)}: ${JSON.stringify(outcome)}`);
    return outcome;
}

const rowOf = (source: string, ids: number[], index: number): TagChoice => {
    const row = attachedTags(modelOf(source), ids)[index];
    if (!row) throw new Error(`行がない: ${index}`);
    return row;
};

describe('付いているタグの行', () => {
    it('書いた字を持つのは [表示](URL) と書いた値だけ。URL をそのまま書いた値と文字の値は持たない', () => {
        const model = modelOf(docOf(`- a #pr:${LINK},https://a.b/c,x #urgent`));
        expect(attachedTags(model, [2])).toStrictEqual([link('pr', 'PR 12', LINK), text('pr', 'https://a.b/c'), text('pr', 'x'), text('urgent')]);
    });

    it('同じ表示でもリンク先が違えば別の行、リンクと同じ字の文字の値も別の行。同じリンクは 1 行', () => {
        const model = modelOf(docOf(`- a #pr:${LINK}`, `- b #pr:${OTHER}`, '- c #pr:"PR 12"', `- d #pr:${LINK}`));
        expect(attachedTags(model, [2, 3, 4, 5])).toStrictEqual([link('pr', 'PR 12', LINK), link('pr', 'PR 12', OTHER), text('pr', 'PR 12')]);
    });

    it('付いているかは、キーと表示の文字と書いた字の組で見る。値のない行は、値のないタグだけを指す', () => {
        const model = modelOf(docOf(`- a #pr:${LINK}`, `- b #pr:${OTHER}`, '- c #pr'));
        const has = (id: number, tag: TagChoice): boolean => hasTagValue(model, id, tag);
        expect([2, 3, 4].map((id) => has(id, link('pr', 'PR 12', LINK)))).toEqual([true, false, false]);
        expect([2, 3, 4].map((id) => has(id, text('pr', 'PR 12')))).toEqual([false, false, false]);
        expect([2, 3, 4].map((id) => has(id, text('pr')))).toEqual([false, false, true]);
        expect(tagValueStates(model, [2, 3])(link('pr', 'PR 12', LINK))).toBe('some');
        expect(tagState(model, [2, 3], link('pr', 'PR 12', LINK))).toBe('all');
    });

    it('付いている数の状態は、ノードを 1 つずつ見たときと同じ。1 つのノードに同じ値が 2 つあっても 1 つに数える', () => {
        const model = modelOf(docOf(`- a #pr:${LINK},x,x,${LINK}`, `- b #pr:${OTHER},x #urgent`, `- c #pr:${LINK} #urgent`, '- d'));
        for (const nodes of [[2], [2, 3], [2, 3, 4], [2, 3, 4, 5], [5], []]) {
            const stateOf = tagValueStates(model, nodes);
            for (const tag of [...attachedTags(model, [2, 3, 4]), text('pr'), text('pr', 'PR 12'), text('none')]) {
                const count = nodes.filter((id) => hasTagValue(model, id, tag)).length;
                expect(stateOf(tag), JSON.stringify([nodes, tag])).toBe(count === 0 ? 'none' : count === nodes.length ? 'all' : 'some');
            }
        }
    });

    it('別々のリンクの値が 4 倍になっても、行と状態を組む手間は 4 倍ほどにしかならない', () => {
        const cost = (count: number): number => {
            let reads = 0;
            const links = Array.from({ length: count }, (_, index) => ({
                get index() {
                    reads += 1;
                    return index;
                },
                href: `u${index}`,
                written: `[v${index}](u${index})`,
            }));
            const tag: NodeTag = { key: 'k', values: links.map((_, index) => `v${index}`), links, at: { line: 1, column: 1, length: 1 } };
            const model = { tagsOf: new Map([[2, [tag]]]) };
            const rows = attachedTags(model, [2]);
            expect(rows).toHaveLength(count);
            expect(rows.map(tagValueStates(model, [2]))).toEqual(rows.map(() => 'all'));
            return reads;
        };
        expect(cost(400) / cost(100)).toBeLessThanOrEqual(5);
    });

    it('同じ行かは、付いているタグでは書いた字も、付け外しの一覧ではキーと表示の文字だけを見る', () => {
        const [first, second] = [link('pr', 'PR 12', LINK), link('pr', 'PR 12', OTHER)];
        expect([sameTag(first, second), sameTagValue(first, second), sameTagValue(first, { ...first })]).toEqual([true, false, true]);
        expect([sameTag(first, text('pr', 'PR 12')), sameTagValue(first, text('pr', 'PR 12'))]).toEqual([true, false]);
    });
});

describe('付け外しの一覧と最近使ったタグの行', () => {
    it('キーと表示の文字で 1 行。書いた字は文書で最初のもの', () => {
        expect(registeredTags(modelOf(docOf(`- a #pr:${OTHER}`, `- b #pr:${LINK}`)))).toStrictEqual([link('pr', 'PR 12', OTHER)]);
        expect(registeredTags(modelOf(docOf('- a #pr:"PR 12"', `- b #pr:${LINK}`)))).toStrictEqual([text('pr', 'PR 12')]);
    });

    it('並びをまとめるときは、先に渡した並びの書いた字を使う', () => {
        expect(mergeTags([link('pr', 'PR 12', LINK)], [link('pr', 'PR 12', OTHER), text('a')])).toStrictEqual([text('a'), link('pr', 'PR 12', LINK)]);
    });

    it('付いているかは表示の文字で見る (書いた字が違っても付いている)', () => {
        const model = modelOf(docOf(`- a #pr:${LINK}`));
        expect([hasTag(model, 2, link('pr', 'PR 12', OTHER)), hasTag(model, 2, text('pr')), hasTag(model, 2, text('pr', 'x'))]).toEqual([true, true, false]);
    });

    it('最近使ったタグは、同じキーと表示の行を新しい書いた字で置き換える', () => {
        expect(rememberTag([link('pr', 'PR 12', LINK), text('a')], link('pr', 'PR 12', OTHER))).toStrictEqual([link('pr', 'PR 12', OTHER), text('a')]);
    });
});

describe('行の文字と、値の欄に出す字', () => {
    it('行の文字は図に描く形、本文に書く形は書いたままの字', () => {
        const row = link('pr', 'PR 12', LINK);
        expect([tagText(row), tagSource(row)]).toEqual(['#pr:PR 12', `#pr:${LINK}`]);
        expect([tagText(text('pr', 'PR 12')), tagText(text('a b'))]).toEqual(['#pr:"PR 12"', '#"a b"']);
    });

    it('欄の字は、書いた字があればそれ、リンクに見える文字の値は " で囲んだ字、ほかは囲まない値', () => {
        const cases: Array<[TagChoice, string]> = [
            [link('pr', 'PR 12', LINK), LINK],
            [text('pr', '[a](https://a.b)'), '"[a](https://a.b)"'],
            [text('pr', '"[a](b)"'), String.raw`"\"[a](b)\""`],
            [text('pr', 'a b'), 'a b'],
            [text('pr', 'https://a.b/c,d'), 'https://a.b/c,d'],
            [text('pr', '[draft'), '[draft'],
            [text('pr', 'x [a](b)'), 'x [a](b)'],
            [text('pr'), ''],
        ];
        for (const [tag, field] of cases) expect(tagFieldText(tag), JSON.stringify(tag)).toBe(field);
    });

    it('欄に出した字をそのまま決めても、原文は変わらない', () => {
        const values = [LINK, OTHER, 'https://a.b/c', '"https://a.b/c,d"', '"[a](https://a.b)"', String.raw`"\"[a](https://a.b)\""`, String.raw`"\\[a](https://a.b)"`, '"a b"', '[draft', '[a](b)tail)', '山田', 'x', '[`#x`](https://a.b/(c))'];
        for (const value of values) {
            for (const marks of [`#pr:${value}`, `#pr:first,${value},last`, `#x:1 #pr:${value} %g $id`]) {
                const source = docOf(`- a ${marks}`);
                const row = attachedTags(modelOf(source), [2]).find((tag) => tag.key === 'pr' && !['first', 'last'].includes(tag.value ?? ''));
                if (!row) throw new Error(marks);
                const outcome = core.editSource(source, setTagOp(targetsOf(source, [2]), row.key, tagFieldText(row), row));
                expect(outcome.status, `${marks} ${JSON.stringify(row)}`).toBe('unchanged');
            }
        }
    });

    it('記号を混ぜた文字の値も、リンクの値も、行の文字は図の字と同じで、欄に出した字から同じ値に戻る', () => {
        let seed = 7;
        const pick = (list: readonly string[]): string => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return list[Math.floor((seed / 2147483648) * list.length)] ?? '';
        };
        const PARTS = ['[', ']', '(', ')', '](', '"', '\\', '`', ',', ' ', '\u3000', '#', '%', '$', 'a', 'https://a.b', '日本', '[a](https://a.b)', '[b, c](<u v> "題")', '[a](https://a.b)'];
        const source = docOf('- a #pr:first');
        const nodes = targetsOf(source, [2]);
        const seen = { link: 0, quoted: 0, plain: 0 };
        for (let round = 0; round < 3000; round += 1) {
            const typed = Array.from({ length: 1 + (round % 5) }, () => pick(PARTS)).join('').trim();
            if (typed === '') continue;
            // 半分は文字の値として、半分は欄に打った字として書く
            const written = edited(source, { kind: 'setTag', nodes, key: 'x', value: typed, replaceKey: null, input: round % 2 === 0 }).source;
            const row = rowOf(written, [2], 1);
            const tag = core.parseDocument(written).nodes[1]?.tags[1];
            if (!tag) throw new Error(written);
            expect(tagText(row)).toBe(tagLabel(tag).text);
            const field = tagFieldText(row);
            seen[row.written !== undefined ? 'link' : field === row.value ? 'plain' : 'quoted'] += 1;
            const again = edited(source, setTagOp(nodes, 'x', field, null)).source;
            expect(rowOf(again, [2], 1), JSON.stringify([typed, field])).toStrictEqual(row);
        }
        expect(Math.min(seen.link, seen.quoted, seen.plain), JSON.stringify(seen)).toBeGreaterThan(20);
    });

    it('絞り込みは、行の文字と書いた字の両方を見る', () => {
        const rows = [link('pr', 'PR 12', LINK), text('pr', 'x')];
        expect(filterTags(rows, 'a.b/12')).toEqual([rows[0]]);
        expect(filterTags(rows, '#pr:[pr')).toEqual([rows[0]]);
        expect(filterTags(rows, 'pr 12')).toEqual([rows[0]]);
        expect(filterTags(rows, 'pr')).toEqual(rows);
    });
});

describe('書き換えの入口へ渡す操作', () => {
    const nodes = [{ id: 2, refText: 'a' }];

    it('新しく付けるときは直す前の値を渡さない。編集では渡す。欄の字はいつも入力として渡す', () => {
        expect(setTagOp(nodes, 'k', 'v', null)).toStrictEqual({ kind: 'setTag', nodes, key: 'k', value: 'v', replaceKey: null, input: true });
        expect(setTagOp(nodes, 'k', '', text('k', 'v'))).toStrictEqual({ kind: 'setTag', nodes, key: 'k', value: null, replaceKey: null, input: true, replace: text('k', 'v') });
        expect(setTagOp(nodes, 'k', 'v', link('k', 'PR 12', LINK))).toMatchObject({ replace: link('k', 'PR 12', LINK) });
    });

    it('外すときは押した行の値を渡し、付け外しでは整えない印と書いた字を渡す', () => {
        expect(removeTagOp(nodes, link('k', 'PR 12', LINK))).toStrictEqual({ kind: 'removeTag', nodes, key: 'k', tag: link('k', 'PR 12', LINK) });
        expect(toggleTagOp(nodes, link('k', 'PR 12', LINK))).toStrictEqual({ kind: 'toggleTag', nodes, key: 'k', value: 'PR 12', exact: true, written: LINK });
        expect(toggleTagOp(nodes, text('k'))).toStrictEqual({ kind: 'toggleTag', nodes, key: 'k', value: null, exact: true });
    });

    it('値を 2 つ以上持つタグの 1 つを直しても、外しても、ほかの値とリンクが残る', () => {
        const owners = docOf('- a #owner:[alice](https://a.b/x),bob');
        const bob = rowOf(owners, [2], 1);
        expect(edited(owners, setTagOp(targetsOf(owners, [2]), 'owner', 'carol', bob)).source).toBe(docOf('- a #owner:[alice](https://a.b/x),carol'));
        expect(edited(owners, removeTagOp(targetsOf(owners, [2]), bob)).source).toBe(docOf('- a #owner:[alice](https://a.b/x)'));
        const plain = docOf('- a #owner:alice,bob');
        expect(edited(plain, setTagOp(targetsOf(plain, [2]), 'owner', 'carol', rowOf(plain, [2], 1))).source).toBe(docOf('- a #owner:alice,carol'));
        expect(edited(plain, removeTagOp(targetsOf(plain, [2]), rowOf(plain, [2], 1))).source).toBe(docOf('- a #owner:alice'));
    });

    // 欄の字は整えてから読むので、URL の中の行の区切りの字は、読み直すと空白になってリンクでなくなる
    it('欄に出たリンクを直さずに決めれば、URL に行の区切りの字があってもリンクのまま。キーだけを変えても残る', () => {
        for (const mark of ['\u2028', '\u2029']) {
            const written = `[a](https://a.b/x${mark}y)`;
            const source = docOf(`- a #k:${written}`);
            const [nodes, row] = [targetsOf(source, [2]), rowOf(source, [2], 0)];
            expect(tagFieldText(row)).toBe(written);
            expect(core.editSource(source, setTagOp(nodes, 'k', tagFieldText(row), row)).status).toBe('unchanged');
            expect(edited(source, setTagOp(nodes, 'm', tagFieldText(row), row)).source).toBe(docOf(`- a #m:${written}`));
        }
    });

    it('直した値がもう付いていれば、直す前の値を外すだけ。結果の値は、直した値', () => {
        const source = docOf('- a #owner:alice,bob');
        const outcome = edited(source, setTagOp(targetsOf(source, [2]), 'owner', 'bob', rowOf(source, [2], 0)));
        expect([outcome.source, outcome.tag]).toEqual([docOf('- a #owner:bob'), text('owner', 'bob')]);
    });

    it('値を空にすると、キーだけが残ったノードがあれば結果の値は null。直す前の値が空の字なら何も変わらず、外す操作なら外れる', () => {
        const source = docOf('- a #k:x', '- b #k:x,y');
        const outcome = edited(source, setTagOp(targetsOf(source, [2, 3]), 'k', '', text('k', 'x')));
        expect([outcome.source, outcome.tag]).toEqual([docOf('- a #k', '- b #k:y'), text('k')]);
        const blank = docOf('- a #k:"",[a](/1)');
        const [nodes, first] = [targetsOf(blank, [2]), rowOf(blank, [2], 0)];
        expect(core.editSource(blank, setTagOp(nodes, 'k', '', first)).status).toBe('unchanged');
        expect(edited(blank, removeTagOp(nodes, first)).source).toBe(docOf('- a #k:[a](/1)'));
    });

    it('選んだノードのうち値を持たないものは、外すときに行を書き直さず、選んだままにする', () => {
        const source = docOf('- a #k:x', '- b   #m:1');
        const outcome = edited(source, removeTagOp(targetsOf(source, [2, 3]), text('k', 'x')));
        expect(outcome.source).toBe(docOf('- a', '- b   #m:1'));
        expect(outcome.select).toMatchObject({ kind: 'nodes', nodes: [{ id: 2 }, { id: 3 }] });
    });
});

describe('結果の文', () => {
    // 操作を当てて、図に描く形の文を作る
    const noticeOf = (source: string, op: EditOp, context = {}): string => editedNotice(op, edited(source, op), [], context);

    it('付けた値は、書き換えの結果を図に描く形で出す (欄に打った字のままではない)', () => {
        const source = docOf('- a');
        const nodes = targetsOf(source, [2]);
        expect(noticeOf(source, setTagOp(nodes, ' #pr ', LINK, null))).toBe('「a」に #pr:PR 12 を付けました');
        expect(noticeOf(source, setTagOp(nodes, 'pr', '"[a](https://a.b)"', null))).toBe('「a」に #pr:[a](https://a.b) を付けました');
        expect(noticeOf(source, setTagOp(nodes, 'pr', '  a b ', null))).toBe('「a」に #pr:"a b" を付けました');
        expect(noticeOf(source, setTagOp(nodes, 'pr', '', null))).toBe('「a」に #pr を付けました');
    });

    it('キーを変えたら、もとの値と新しい値を出す。変えた先に同じリンクがもうあっても同じ', () => {
        const source = docOf(`- a #owner:x,y`);
        expect(noticeOf(source, setTagOp(targetsOf(source, [2]), 'lead', 'y', rowOf(source, [2], 1)))).toBe('「a」の #owner:y を #lead:y に改めました');
        const both = docOf(`- a #pr:${LINK} #ref:${LINK}`);
        expect(noticeOf(both, setTagOp(targetsOf(both, [2]), 'ref', LINK, rowOf(both, [2], 0)))).toBe('「a」の #pr:PR 12 を #ref:PR 12 に改めました');
    });

    it('値を消したら、外した値を出す (#キー が残るノードと残らないノードを一緒に選んでも同じ)', () => {
        const source = docOf('- a #owner:bob', '- b #owner:alice,bob');
        const bob = rowOf(source, [2], 0);
        for (const ids of [[2], [3], [2, 3]]) {
            const who = ids.length === 1 ? `「${ids[0] === 2 ? 'a' : 'b'}」` : '選んだ 2 個のノード';
            expect(noticeOf(source, setTagOp(targetsOf(source, ids), 'owner', '', bob)), String(ids)).toBe(`${who}から #owner:bob を外しました`);
        }
        const other = docOf('- a #owner:bob #lead:x');
        expect(noticeOf(other, setTagOp(targetsOf(other, [2]), 'lead', '', rowOf(other, [2], 0)))).toBe('「a」から #owner:bob を外しました');
    });

    it('外したときは、押した行の値を出す', () => {
        const source = docOf(`- a #owner:alice,bob #pr:${LINK} #urgent`);
        const nodes = targetsOf(source, [2]);
        expect(attachedTags(modelOf(source), [2]).map((row) => noticeOf(source, removeTagOp(nodes, row)))).toEqual(['#owner:alice', '#owner:bob', '#pr:PR 12', '#urgent'].map((name) => `「a」から ${name} を外しました`));
    });

    it('付け外しでは、押した行を図に描く形で出す', () => {
        const source = docOf('- a');
        const op = toggleTagOp(targetsOf(source, [2]), link('pr', 'PR 12', LINK));
        expect(edited(source, op).source).toBe(docOf(`- a #pr:${LINK}`));
        expect(noticeOf(source, op, { tagAdded: true })).toBe('「a」に #pr:PR 12 を付けました');
    });
});
