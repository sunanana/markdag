// GUI 編集の側が、図の中の検索のために持つ分け方のうち、DOM の要らないものを確かめる: 検索に渡すキー、
// 書き換えて描き直したかを検索の控えに伝える所、操作のあとの選び直しを「使う人が選び直した」に数えるか。
// 期待は要件から導く: 検索の間に使う人が選び直したものは閉じても残す。中身を変えただけの操作は選び直しに数えない。
// Esc の順番、フォーカス、札とつまみの重なりは、ブラウザの受け入れテストが見る
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '../src/core';
import type { EditOutcome, MarkdagDiagram, NodeTarget, ViewDocument } from '../src/core';
import { EditCommands } from '../src/editor/commands';
import { commandForKey } from '../src/editor/keys';
import { nodesSelection, type EditorSelection, type SelectCause } from '../src/editor/selection';
import { EditorSource } from '../src/editor/source';
import { docOf, openFakePage } from './search-dom';

describe('検索に渡すキー', () => {
    it('F は修飾キーがあっても、⇧ を足した G はどの OS でも、編集の命令にしない (⌘F と「前の一致へ」を検索が受けられる)', () => {
        for (const platform of ['mac', 'win'] as const) {
            for (const modifier of [{ metaKey: true, ctrlKey: false }, { metaKey: false, ctrlKey: true }]) {
                const command = (key: string, shiftKey: boolean) => commandForKey({ key, ...modifier, shiftKey, altKey: false }, platform);
                expect([command('f', false), command('F', false), command('G', true), command('g', true)], platform).toEqual([null, null, null, null]);
                expect(command('g', false)).toBe('group');
            }
        }
    });
});

// 原文だけを持つ図。update は、cancels なら原文を変えず (beforeUpdate の取りやめ)、fails なら途中で誤りを出す
function sourceOnly(initial: string) {
    const behavior = { cancels: false, fails: false };
    const diagram = {
        source: initial,
        diagnostics: [],
        update(markdown: string): [] {
            if (behavior.fails) throw new Error('描き直しの途中の誤り');
            if (!behavior.cancels) this.source = markdown;
            return [];
        },
    };
    return { behavior, diagram };
}

describe('書き換えの前とあとに呼ぶ受け口', () => {
    const edited = (source: string): EditOutcome => ({ status: 'edited', source, select: { kind: 'none' }, rename: null, notes: [] });

    function watched() {
        const calls: string[] = [];
        const { behavior, diagram } = sourceOnly('# A\n');
        const source = new EditorSource('# A\n', {
            selection: () => ({ kind: 'none' }),
            beforeRedraw: () => {
                calls.push('before');
                return (drawn) => calls.push(drawn ? 'drawn' : 'not drawn');
            },
            onRedrawn: ({ cause }) => calls.push(`redrawn ${cause}`),
            onNotice: () => undefined,
        });
        source.attach(diagram as unknown as MarkdagDiagram);
        const during = (act: () => void): string[] => {
            calls.length = 0;
            act();
            return [...calls];
        };
        return { source, behavior, calls, during };
    }

    it('操作、元に戻す、やり直すでは、選び直しの前に 1 回だけ「描き直した」と伝える', () => {
        const { source, during } = watched();
        expect(during(() => source.apply(edited('# B\n'), () => undefined))).toEqual(['before', 'drawn', 'redrawn edit']);
        expect(during(() => source.undo())).toEqual(['before', 'drawn', 'redrawn history']);
        expect(during(() => source.redo())).toEqual(['before', 'drawn', 'redrawn history']);
    });

    it('beforeUpdate が取りやめたときと、描き直しの途中で誤りが出たときは、「描き直していない」と 1 回だけ伝える', () => {
        const { source, behavior, calls, during } = watched();
        behavior.cancels = true;
        expect(during(() => source.apply(edited('# B\n'), () => undefined))).toEqual(['before', 'not drawn']);
        behavior.fails = true;
        calls.length = 0;
        expect(() => source.apply(edited('# B\n'), () => undefined)).toThrow('描き直しの途中の誤り');
        expect(calls).toEqual(['before', 'not drawn']);
    });

    it('アプリの差し替え (setSource) では呼ばない (検索は、外からの差し替えとして取り込む)', () => {
        const { source, during } = watched();
        expect(during(() => source.replace('# B\n'))).toEqual(['redrawn replace']);
    });
});

describe('操作のあとの選び直しを、使う人の選び直しに数えるか', () => {
    beforeEach(() => {
        openFakePage(docOf([]).read);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const DOC = '---\nmarkdag:\n  groups:\n    g1:\n      label: 設計\n      boundary: true\n---\n\n# 計画\n\n- 画面 %g1\n- [ ] 帳票 %g1\n- 公開\n';

    function commandsOn(names: readonly string[]) {
        const { diagram } = sourceOnly(DOC);
        const nodeOf = (name: string): NodeTarget => {
            const node = core.parseDocument(diagram.source).nodes.find(({ refText }) => refText === name);
            if (!node) throw new Error(`「${name}」のノードがない`);
            return { id: node.id, refText: node.refText };
        };
        const causes: SelectCause[] = [];
        let selection: EditorSelection = nodesSelection(names.map(nodeOf));
        const source = new EditorSource(DOC, { selection: () => selection, onRedrawn: () => undefined, onNotice: () => undefined });
        source.attach(diagram as unknown as MarkdagDiagram);
        const getDocument = (): ViewDocument => {
            const parsed = core.parseDocument(diagram.source);
            return { parsed, model: core.buildModel(parsed.nodes, parsed.frontmatter, diagram.source) };
        };
        const host = {
            view: { getDocument, ensureVisible: () => undefined },
            source,
            keyPlatform: 'mac',
            editing: () => true,
            selection: () => selection,
            select: (next: EditorSelection, cause: SelectCause) => {
                selection = next;
                causes.push(cause);
            },
            pressedFrame: () => null,
            notice: () => undefined,
            focusContainer: () => undefined,
            onInputChange: () => undefined,
            onInputCancel: () => undefined,
            popoverPinned: () => false,
            attachToLegend: () => null,
            area: () => ({}),
        };
        const commands = new EditCommands(host as unknown as ConstructorParameters<typeof EditCommands>[0]);
        return { commands, nodeOf, causes, changed: () => diagram.source !== DOC };
    }

    type Act = (on: ReturnType<typeof commandsOn>) => void;

    it.each<[SelectCause, string, Array<[string, Act]>]>([
        [
            'result',
            '消す、移す、線を引く、グループを解くは、ほかのものを選び直すので数える',
            [
                ['消す', ({ commands, nodeOf }) => commands.deleteNodes([nodeOf('画面')])],
                ['移す', ({ commands, nodeOf }) => commands.moveNode(nodeOf('画面'), nodeOf('公開'))],
                ['線を引く', ({ commands, nodeOf }) => commands.addRelation(nodeOf('画面'), nodeOf('公開'))],
                ['グループを解く', ({ commands }) => commands.ungroup('g1')],
            ],
        ],
        [
            'keep',
            'タスクの印と向きは、選んでいるものが同じなので数えない',
            [
                ['タスクの印', ({ commands, nodeOf }) => commands.toggleTaskMark([nodeOf('画面')])],
                ['図全体の向き', ({ commands }) => commands.setDirection('TB')],
                ['グループの向き', ({ commands }) => commands.setGroupDirection('g1', 'TB')],
            ],
        ],
        [
            'user',
            'グループの色と枠は、選んでいないグループにも凡例から当てられるので、選んでいるものが変わったときに数える',
            [
                ['色', ({ commands }) => commands.setGroupColor('g1', '#2E9E6B')],
                ['枠', ({ commands }) => commands.setGroupBoundary('g1', false)],
            ],
        ],
    ])('%s: %s', (cause, _, acts) => {
        for (const [name, act] of acts) {
            const on = commandsOn(['画面']);
            act(on);
            expect(on.changed(), name).toBe(true);
            expect(on.causes, name).toEqual([cause]);
        }
    });
});
