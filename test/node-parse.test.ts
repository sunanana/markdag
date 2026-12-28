// 解析の見直しのうち、公開の入口 (markdag/core) の側でだけ起きることを確かめる。
// 文書の先頭の BOM は、境界を越える前に外して、書き換えたあとに戻す。書き換えない行の字は、境界で置き換わる字も原文のまま残る
import { describe, expect, it } from 'vitest';
import * as core from '../src/core';

const BOM = '\uFEFF';
const HIGH = '\uD83D';

const nodesOf = (source: string): core.NodeTarget[] => core.parseDocument(source).nodes.map(({ id, refText }) => ({ id, refText }));

function target(source: string, name: string): core.NodeTarget {
    const node = nodesOf(source).find((item) => item.refText === name);
    if (node === undefined) throw new Error(`${name} がない: ${JSON.stringify(source)}`);
    return node;
}

const documents = [
    '- a\n- b\n- c\n',
    '1. [ ] a\n2. b\n',
    '- [/] a\n    > 詳細\n- b #k\n',
    '# A\n\n- x\n- y\n',
    'A\n===\n\n- x\n',
    '段落\n\n- a\n',
    '',
    '---\nmarkdag:\n    groups:\n        g:\n            label: 枠\n---\n# R\n\n- a %g\n- [x] b\n',
    '---\ntitle: 題\n---\r\n- a\r\n- b\r\n',
    '---\nmarkdag: { groups: { g: 枠 } }\n---\n- a\n- b\n',
];

function everyOp(source: string): core.EditOp[] {
    const all = nodesOf(source);
    const ops: core.EditOp[] = [
        { kind: 'defineGroup' },
        { kind: 'setDirection', direction: 'TB' },
        { kind: 'renameGroup', group: 'g', label: '新' },
        { kind: 'ungroup', group: 'g' },
        { kind: 'toggleTaskMark', nodes: all },
        { kind: 'groupNodes', nodes: all },
    ];
    all.forEach((node, at) => {
        const other = all[(at + 1) % all.length] as core.NodeTarget;
        ops.push(
            { kind: 'addChild', parent: node, label: '新' },
            { kind: 'addSibling', node, label: '新' },
            { kind: 'addSiblingBefore', node, label: '新' },
            { kind: 'renameNode', node, label: '新' },
            { kind: 'deleteNodes', nodes: [node] },
            { kind: 'moveNode', node, parent: other },
            { kind: 'setDetails', node, text: '詳細' },
            { kind: 'setTag', nodes: [node], key: 'k', value: 'v', replaceKey: null },
            { kind: 'toggleTaskMark', nodes: [node] },
            { kind: 'addRelation', from: node, to: other },
        );
    });
    return ops;
}

describe('文書の先頭の BOM', () => {
    it.each([BOM, BOM + BOM])('全部の操作の結果は、BOM のない文書での結果の頭に BOM を付けたもの (%j)', (bom) => {
        for (const source of documents) {
            expect(core.parseDocument(bom + source)).toEqual(core.parseDocument(source));
            for (const op of everyOp(source)) {
                const plain = core.editSource(source, op);
                const expected = plain.status === 'edited' ? { ...plain, source: bom + plain.source } : plain;
                expect(core.editSource(bom + source, op), JSON.stringify([source, op])).toEqual(expected);
            }
            for (const node of nodesOf(source)) {
                expect(core.inspectNode(bom + source, node)).toEqual(core.inspectNode(source, node));
            }
        }
    });

    it('toggleTask は BOM を残して 1 行目のタスクを進める', () => {
        expect(core.toggleTask(`${BOM}- [ ] a\n- [ ] b\n`, 0)).toBe(`${BOM}- [x] a\n- [ ] b\n`);
        expect(core.toggleTask(`${BOM}${BOM}# [x] a\n`, 0)).toBe(`${BOM}${BOM}# [ ] a\n`);
        expect(core.toggleTask(`${BOM}- a\n- [ ] b\n`, 1)).toBe(`${BOM}- a\n- [x] b\n`);
        expect(core.toggleTask(`${BOM}- a\n`, 0)).toBe(`${BOM}- a\n`);
    });

    it('書き換えない行の、対になっていないサロゲートは変わらない', () => {
        const source = `${BOM}- a\n- b ${HIGH}\n- c\n`;
        const a = target(source, 'a');
        const c = target(source, 'c');
        const written = (text: string, op: core.EditOp): string => {
            const outcome = core.editSource(text, op);
            if (outcome.status !== 'edited') throw new Error(JSON.stringify(outcome));
            return outcome.source;
        };
        expect(written(source, { kind: 'deleteNodes', nodes: [a] })).toBe(`${BOM}- b ${HIGH}\n- c\n`);
        expect(written(source, { kind: 'moveNode', node: a, parent: c })).toBe(`${BOM}- b ${HIGH}\n- c\n    - a\n`);
        const first = `${BOM}- ${HIGH} a\n- b\n`;
        const node = nodesOf(first)[1] as core.NodeTarget;
        expect(written(first, { kind: 'addSiblingBefore', node, label: 'n' })).toBe(`${BOM}- n\n- ${HIGH} a\n- b\n`);
    });
});
