// 付け替え (moveNode) で、親子の線とぶつかる relations の線を消したときの、公開の入口 (markdag/core) の editSource の結果のテスト。
// 知らせ (EditNote の lines、新しい 2 つの code) と断る理由が、境界を通って公開の型の形で届くことを見る。
// どの線を消し、式をどう書くかの細かい決まりは、Rust のテストが見る。
import { describe, expect, it } from 'vitest';
import * as core from '../src/core';

type Edited = Extract<core.EditOutcome, { status: 'edited' }>;

function targetOf(source: string, name: string): core.NodeTarget {
    const node = core.parseDocument(source).nodes.find((item) => item.refText === name);
    if (node === undefined) throw new Error(`${name} のノードがない: ${JSON.stringify(source)}`);
    return { id: node.id, refText: node.refText };
}

const move = (source: string, node: string, parent: string): core.EditOutcome =>
    core.editSource(source, { kind: 'moveNode', node: targetOf(source, node), parent: targetOf(source, parent) });
const remove = (source: string, node: string): core.EditOutcome => core.editSource(source, { kind: 'deleteNodes', nodes: [targetOf(source, node)] });

function edited(outcome: core.EditOutcome): Edited {
    if (outcome.status !== 'edited') throw new Error(`書き換えるはず: ${JSON.stringify(outcome)}`);
    return outcome;
}

const document = (relations: string, body: string): string => `---\nmarkdag:\n    relations:\n${relations}---\n\n# 計画\n\n${body}`;
const FLAT = '- 企画\n- 設計\n- 実装\n- 公開\n';
const CHAIN = document('        chain:\n            - 企画 --> 設計 --> 実装 --> 公開\n', FLAT);

describe('付け替えでぶつかる線を消す (moveNode の知らせ)', () => {
    it('輪になる線を消し、chain の前後をつないで、消した線とつないだ線を移す前の id で返す', () => {
        const [plan, design, build] = ['企画', '設計', '実装'].map((name) => targetOf(CHAIN, name)) as [core.NodeTarget, core.NodeTarget, core.NodeTarget];
        const outcome = edited(move(CHAIN, '設計', '実装'));
        expect(outcome.source).toBe(
            document('        chain:\n            - 企画 --> 実装 --> 公開\n', '- 企画\n- 実装\n    - 設計\n- 公開\n'),
        );
        expect(outcome.notes).toEqual([
            {
                code: 'relations-removed',
                count: 2,
                message: '輪になるので、線「企画 --> 設計」「設計 --> 実装」を消し、「企画 --> 実装」をつなぎました',
                lines: {
                    removed: [
                        { kind: 'chain', source: plan, target: design },
                        { kind: 'chain', source: design, target: build },
                    ],
                    joined: [{ kind: 'chain', source: plan, target: build }],
                },
            },
        ]);
    });

    it('新しい親子の線と重なる線を消す', () => {
        const source = document('        depends:\n            - 設計 --> 実装\n', FLAT);
        const outcome = edited(move(source, '実装', '設計'));
        expect(outcome.notes).toEqual([
            {
                code: 'relations-removed',
                count: 1,
                message: '親子の線と重なるので、線「設計 --> 実装」を消しました',
                lines: { removed: [{ kind: 'depends', source: targetOf(source, '設計'), target: targetOf(source, '実装') }], joined: [] },
            },
        ]);
        expect(core.parseDocument(outcome.source).frontmatter).toEqual({ markdag: null });
    });

    it('範囲の項に入って増えた線 (relations-added) と、図に出なくなった線 (relations-undrawn) を、lines なしで返す', () => {
        const added = document('        depends:\n            - 企画/* --> 公開\n', '- 企画\n    - 調査\n- 設計\n- 公開\n');
        expect(edited(move(added, '設計', '企画')).notes).toEqual([
            { code: 'relations-added', count: 1, message: '線「設計 --> 公開」が増えました' },
        ]);
        const undrawn = document('        depends:\n            - 設計 & 実装/* --> 実装\n', FLAT);
        expect(edited(move(undrawn, '設計', '実装')).notes.map((note) => [note.code, 'lines' in note])).toEqual(
            expect.arrayContaining([['relations-undrawn', false]]),
        );
    });

    it('ノードの削除の relations-removed には lines が付かない', () => {
        const notes = edited(remove(CHAIN, '設計')).notes;
        expect(notes.map((note) => note.code)).toContain('relations-removed');
        for (const note of notes) expect(Object.keys(note).sort()).toEqual(['code', 'count', 'message']);
    });

    it('消す線があって frontmatter を書き直せなければ、移さずに断る。理由は、ノードの削除が返すものと同じ', () => {
        const source = document('        chain: [\n            企画 --> 設計 --> 実装, # 本線\n        ]\n', FLAT);
        const outcome = move(source, '設計', '実装');
        expect(outcome).toEqual({
            status: 'refused',
            reason: { code: 'flow-style', message: expect.stringMatching(/\S/), path: 'markdag.relations.chain' },
        });
        expect(outcome).toEqual(remove(source, '設計'));
        expect(edited(move(source, '公開', '企画')).notes).toEqual([]);
    });
});
