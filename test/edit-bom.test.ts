// BOM (U+FEFF) で始まり、リストから始まる文書の 1 つ目の項目を、公開の入口 (markdag/core) の editSource で編集する。
// 行を足す・消す・移す操作が BOM のない同じ文書と同じに通り、BOM は 1 行目の頭に 1 つだけ残る。
// タスクの行が新しく 1 行目になるときだけ、BOM のすぐあとではタスクと読まれないので BOM を外し、知らせ bom-removed を添える。
// 全部のノードと文書の形での突き合わせは Rust の側のテストが受け持ち、ここでは境界を通した結果だけを見る
import { describe, expect, it } from 'vitest';
import * as core from '../src/core';

const NEW = '新しいノード';
const BOM = '\uFEFF';

// 操作の相手は、操作を当てる原文の解析の id と refText で指す
function target(source: string, id: number): core.NodeTarget {
    const node = core.parseDocument(source).nodes.find((item) => item.id === id);
    if (node === undefined) throw new Error(`id ${id} のノードがない: ${JSON.stringify(source)}`);
    return { id, refText: node.refText };
}

type Operate = (source: string) => core.EditOp;

const addChild =
    (parent: number): Operate =>
    (source) => ({ kind: 'addChild', parent: target(source, parent), label: NEW });
const addSibling =
    (node: number): Operate =>
    (source) => ({ kind: 'addSibling', node: target(source, node), label: NEW });
const addSiblingBefore =
    (node: number): Operate =>
    (source) => ({ kind: 'addSiblingBefore', node: target(source, node), label: NEW });
const deleteNode =
    (node: number): Operate =>
    (source) => ({ kind: 'deleteNodes', nodes: [target(source, node)] });
const moveNode =
    (node: number, parent: number): Operate =>
    (source) => ({ kind: 'moveNode', node: target(source, node), parent: target(source, parent) });

// 書き換えた結果: 原文の全体と、選ぶノード (id chosen。refText は返した原文の解析のもの)。足す操作は、足したノードの名前の入力を開く
function expectEdited(source: string, operate: Operate, expected: string, chosen: number, adds: boolean, notes: unknown[]): void {
    const node = target(expected, chosen);
    expect(core.editSource(source, operate(source))).toEqual({
        status: 'edited',
        source: expected,
        select: { kind: 'nodes', nodes: [node] },
        rename: adds ? { kind: 'node', node } : null,
        notes,
    });
}

// (操作の名前, 操作, BOM のない文書での期待, 選ぶノードの id, 足す操作か)。1 (容器) / 2 a / 3 b / 4 c
type Case = [string, Operate, string, number, boolean];

describe.each<[string, string, Case[]]>([
    [
        '番号付き',
        '1. a\n2. b\n3. c\n',
        [
            ['1 つ目を消す', deleteNode(2), '1. b\n2. c\n', 1, false],
            ['1 つ目の下に兄弟を足す', addSibling(2), `1. a\n2. ${NEW}\n3. b\n4. c\n`, 3, true],
            ['1 つ目の上に兄弟を足す', addSiblingBefore(2), `1. ${NEW}\n2. a\n3. b\n4. c\n`, 2, true],
            ['1 つ目に子を足す', addChild(2), `1. a\n    - ${NEW}\n2. b\n3. c\n`, 3, true],
            ['2 つ目を 1 つ目の子へ移す', moveNode(3, 2), '1. a\n    - b\n2. c\n', 3, false],
        ],
    ],
    [
        '箇条',
        '- a\n- b\n- c\n',
        [
            ['1 つ目を消す', deleteNode(2), '- b\n- c\n', 1, false],
            ['1 つ目の下に兄弟を足す', addSibling(2), `- a\n- ${NEW}\n- b\n- c\n`, 3, true],
            ['1 つ目の上に兄弟を足す', addSiblingBefore(2), `- ${NEW}\n- a\n- b\n- c\n`, 2, true],
            ['1 つ目に子を足す', addChild(2), `- a\n    - ${NEW}\n- b\n- c\n`, 3, true],
            ['2 つ目を 1 つ目の子へ移す', moveNode(3, 2), '- a\n    - b\n- c\n', 3, false],
        ],
    ],
])('BOM で始まる%sのリスト', (_, list, cases) => {
    it.each(cases)('%s: BOM のない文書 (対照) と同じ原文の先頭に BOM が 1 つ', (_name, operate, expected, chosen, adds) => {
        expectEdited(list, operate, expected, chosen, adds, []);
        expectEdited(`${BOM}${list}`, operate, `${BOM}${expected}`, chosen, adds, []);
    });
});

describe('タスクの行が新しく 1 行目になる', () => {
    it('BOM を外して書き、bom-removed を添える。タスクの状態は残る', () => {
        const list = '- a\n- [/] b\n- c\n';
        const expected = '- [/] b\n- c\n';
        expectEdited(list, deleteNode(2), expected, 1, false, []);
        expectEdited(`${BOM}${list}`, deleteNode(2), expected, 1, false, [{ code: 'bom-removed', count: 1, message: expect.stringContaining('BOM') }]);
        expect(core.parseDocument(expected).nodes.find((node) => node.refText === 'b')?.task?.state).toBe('doing');
    });
});
