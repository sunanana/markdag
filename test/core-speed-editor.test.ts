// 編集の層が引くノードの原文の事実 (inspectNode) の控え。同じ原文では 1 度だけ引き、投げたときの扱いは控えのないときと同じ。
// 図の側は描いた文書を返すだけの作り物、原文の持ち主は本物の EditorSource に、原文を差し替えるだけの図の作り物をつなぐ。
// 帯と + の側 (mountEditor の中) は DOM が要るので、ビルドした配布物の e2e で見る
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '../src/core';
import type { Diagnostic, MarkdagDiagram, NodeTarget, ViewDocument } from '../src/core';
import { EditCommands } from '../src/editor/commands';
import { nodeFacts } from '../src/editor/facts';
import { nodesSelection, type EditorSelection } from '../src/editor/selection';
import { EditorSource } from '../src/editor/source';

// 編集の層が呼んだ inspectNode の相手 (id) と、次に投げる回数
const calls: number[] = [];
let failures = 0;
vi.mock('../src/edit/edit', async (importOriginal) => {
    const original = await importOriginal<typeof import('../src/edit/edit')>();
    return {
        ...original,
        inspectNode: (source: string, node: NodeTarget) => {
            calls.push(node.id);
            if (failures > 0) {
                failures -= 1;
                throw new Error('wasm の異常終了');
            }
            // 結果は共有されるので、引いた側が書き換えたら落ちるようにする
            return Object.freeze(original.inspectNode(source, node));
        },
    };
});
const taken = (): number[] => calls.splice(0);

// 部品が要素を作るときに触るものだけの作り物
const element = (): unknown => {
    const children: unknown[] = [];
    const known: Record<string, unknown> = { dataset: {}, style: {}, classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined }, childNodes: children, children, value: '', isConnected: false, querySelectorAll: () => [] };
    return new Proxy(known, {
        get: (target, name) => (typeof name === 'string' && name in target ? target[name] : name === 'contains' ? () => false : name === 'getBoundingClientRect' ? () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }) : () => null),
        set: (target, name, value) => {
            target[name as string] = value;
            return true;
        },
    });
};

beforeEach(() => {
    vi.stubGlobal('Node', class {});
    vi.stubGlobal('document', { createElement: element, createElementNS: element, createTextNode: element, activeElement: null, hasFocus: () => false });
    taken();
    failures = 0;
});
afterEach(() => {
    vi.unstubAllGlobals();
});

const DOC = '---\nmarkdag: {}\n---\n# R\n\n## 見出し\n\n- 一\n\n  > 詳しく\n- [ ] 二\n- 三\n';
const target = (source: string, refText: string): NodeTarget => {
    const node = core.parseDocument(source).nodes.find((item) => item.refText === refText);
    if (node === undefined) throw new Error(`「${refText}」のノードがない`);
    return { id: node.id, refText };
};

function harness(markdown: string, selected: readonly NodeTarget[] = []) {
    let selection: EditorSelection = nodesSelection(selected);
    const notices: string[] = [];
    const diagram = {
        source: markdown,
        diagnostics: [] as Diagnostic[],
        update(next: string): Diagnostic[] {
            this.source = next;
            return [];
        },
    };
    const source = new EditorSource(markdown, { selection: () => selection, onRedrawn: () => undefined, onNotice: (text) => notices.push(text) });
    source.attach(diagram as unknown as MarkdagDiagram);
    const getDocument = (): ViewDocument => {
        const parsed = core.parseDocument(diagram.source);
        return { parsed, model: core.buildModel(parsed.nodes, parsed.frontmatter, diagram.source) };
    };
    const host = {
        view: { getDocument, ensureVisible: () => undefined, attachOverlay: () => () => undefined },
        source,
        keyPlatform: 'mac',
        editing: () => true,
        selection: () => selection,
        select: (next: EditorSelection) => {
            selection = next;
        },
        pressedFrame: () => null,
        notice: (text: string) => notices.push(text),
        focusContainer: () => undefined,
        onInputChange: () => undefined,
        onInputCancel: () => undefined,
        popoverPinned: () => false,
        attachToLegend: () => null,
        area: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    };
    const commands = new EditCommands(host as unknown as ConstructorParameters<typeof EditCommands>[0]);
    return { commands, source, notices, diagram, text: (): string => diagram.source };
}

describe('ノードの原文の事実の控え', () => {
    it('同じ原文と同じノードでは 1 度だけ引き、返す値は毎回引いたときと同じ', () => {
        const { source } = harness(DOC);
        const node = target(DOC, '一');
        const first = nodeFacts(source, node);
        expect(first).toStrictEqual(core.inspectNode(DOC, node));
        taken();
        expect(nodeFacts(source, { ...node })).toBe(first);
        expect(taken()).toEqual([]);
        expect(nodeFacts(source, target(DOC, '二'))).toMatchObject({ kind: 'item', task: true });
        expect(taken()).toHaveLength(1);
    });

    it('原文が変わったら引き直し、前の原文の答えを返さない', () => {
        const { source } = harness(DOC);
        const node = target(DOC, '一');
        expect(nodeFacts(source, node)).toMatchObject({ details: '詳しく' });
        source.replace(DOC.replace('詳しく', 'もっと'));
        expect(nodeFacts(source, node)).toMatchObject({ details: 'もっと' });
        expect(taken()).toEqual([node.id, node.id]);
        source.replace(DOC.replace('- 一', '- 零\n- 一'));
        expect(nodeFacts(source, node)).toBeNull();
    });

    it('図と原文が合わないノードの null も控える。id が同じでも名前が違えば別のもの', () => {
        const { source } = harness(DOC);
        const node = target(DOC, '一');
        const wrong = { id: node.id, refText: '違う名前' };
        expect(nodeFacts(source, wrong)).toBeNull();
        expect(nodeFacts(source, wrong)).toBeNull();
        expect(taken()).toEqual([node.id]);
        expect(nodeFacts(source, node)).not.toBeNull();
    });

    it('投げたときは控えずにそのまま投げ、次はもう一度引く', () => {
        const { source } = harness(DOC);
        const node = target(DOC, '一');
        failures = 1;
        expect(() => nodeFacts(source, node)).toThrow('wasm の異常終了');
        expect(nodeFacts(source, node)).toMatchObject({ kind: 'item' });
        expect(taken()).toEqual([node.id, node.id]);
    });

    it('原文の持ち主ごとに別に持つ', () => {
        const node = target(DOC, '一');
        const [a, b] = [harness(DOC).source, harness(DOC.replace('詳しく', '別')).source];
        expect(nodeFacts(a, node)).toMatchObject({ details: '詳しく' });
        expect(nodeFacts(b, node)).toMatchObject({ details: '別' });
        expect(nodeFacts(a, node)).toMatchObject({ details: '詳しく' });
        expect(taken()).toHaveLength(2);
    });

    it('操作の始めの原文を渡せば、今の原文が変わっていてもその原文で見る', () => {
        const { source } = harness(DOC);
        const node = target(DOC, '一');
        source.replace(DOC.replace('詳しく', 'あと'));
        expect(nodeFacts(source, node, DOC)).toMatchObject({ details: '詳しく' });
        expect(nodeFacts(source, node)).toMatchObject({ details: 'あと' });
    });
});

describe('命令の部品が引くノードの原文の事実', () => {
    it('同じ原文の間は、名前、詳細、タグ、タスクの操作が 1 度引いた事実を使い回す', () => {
        const node = target(DOC, '一');
        const { commands, source } = harness(DOC, [node]);
        nodeFacts(source, node);
        expect(taken()).toEqual([node.id]);
        commands.rename(node);
        commands.closeInput();
        commands.openDetails(node);
        commands.closeInput();
        expect(commands.openTags('add')).toBe(true);
        commands.closeTags();
        expect(taken()).toEqual([]);
        // 書き換えると、そのあとは新しい原文で引く
        commands.toggleTaskMark([node]);
        expect(source.source).toContain('- [ ] 一');
        expect(taken()).toEqual([]);
        commands.openDetails(node);
        expect(taken()).toEqual([node.id]);
    });

    it('親の名前の入力へ移るとき、飛ばす入れ物の判定も控えを使う', () => {
        const lists = '---\nmarkdag: {}\n---\n# R\n\n- a\n- b\n\n1. c\n2. d\n';
        const nodes = core.parseDocument(lists).nodes;
        const node = target(lists, '1. c');
        const container = nodes.find((item) => item.id === nodes.find((found) => found.id === node.id)?.parent);
        expect(container?.refText).toBe('');
        const { commands, notices } = harness(lists, [node]);
        for (let round = 0; round < 3; round += 1) {
            commands.renameToward('parent', node);
            commands.closeInput();
        }
        const found = taken();
        expect(found.filter((id) => id === container?.id)).toHaveLength(1);
        expect(found.filter((id) => id === 1)).toHaveLength(1);
        expect(notices).toEqual([]);
    });

    it.each([
        ['名前', (commands: EditCommands, node: NodeTarget) => commands.rename(node)],
        ['詳細', (commands: EditCommands, node: NodeTarget) => commands.openDetails(node)],
        ['タグ', (commands: EditCommands) => commands.openTags('add')],
    ] as const)('%s: 1 回目に投げたら理由を知らせて開かず、2 回目は開く', (_name, open) => {
        const node = target(DOC, '一');
        const { commands, notices } = harness(DOC, [node]);
        failures = 1;
        open(commands, node);
        expect(notices).toHaveLength(1);
        expect(commands.isInputOpen || commands.tagPanelKind !== null).toBe(false);
        open(commands, node);
        expect(notices).toHaveLength(1);
        expect(commands.isInputOpen || commands.tagPanelKind !== null).toBe(true);
        expect(taken()).toEqual([node.id, node.id]);
    });

    it('タスクの操作: 投げたノードは同じ操作の間は引き直さず、次の操作で引き直す', () => {
        const node = target(DOC, '一');
        const { commands, text } = harness(DOC, [node]);
        failures = 1;
        commands.markTask(node);
        // 1 回目は事実がないので何もしない (同じ操作の中のほかの判定でも引き直さない)
        expect(text()).toBe(DOC);
        expect(taken()).toEqual([node.id]);
        commands.markTask(node);
        expect(text()).toContain('- [ ] 一');
    });

    it('図と原文が合わないノードの断り方は、何度引いても同じ', () => {
        const node = { ...target(DOC, '一'), refText: '古い名前' };
        const { commands, notices } = harness(DOC, [node]);
        commands.rename(node);
        commands.rename(node);
        commands.openDetails(node);
        commands.openTags('add');
        expect(notices).toHaveLength(4);
        expect(notices[0]).toBe(notices[1]);
        expect(taken()).toEqual([node.id]);
    });
});
