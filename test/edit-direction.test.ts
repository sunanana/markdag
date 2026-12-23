// GUI で向きを変える操作 (setGroupDirection と setDirection) の、公開の入口 (markdag/core の editSource) からのテスト。
// 段 8 の確かめること (design.md 15.8): 足す・置き換える・消す (null)、同じ値なら unchanged (原文の行で判定)、書き間違えた行の書き換え、
// 字下げとコメントとほかのキーの並びを壊さないこと、frontmatter や markdag のキーを作ること、ないグループ、欄の型の誤り。
// 書き換えたあとの原文を解析し直し、向きがそのとおりに読まれて壊れた診断がないことを確かめる (期待の書き誤りを実装の前の赤で見分けるため)。
// ⌘Z (原文の窓口の元に戻す) で 1 回で元の原文に戻ることと、スナックバーの文 (editedNotice) も見る
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as core from '../src/core';
import type { Diagnostic, MarkdagDiagram } from '../src/core';
import { editedNotice } from '../src/editor/commands';
import type { EditorSelection } from '../src/editor/selection';
import { EditorSource, type EditedOutcome } from '../src/editor/source';

type Edited = Extract<core.EditOutcome, { status: 'edited' }>;
type DirectionValue = 'LR' | 'TB' | null;

// 型が足される前でも実行で落ちるよう、op は core.EditOp に読み替えて渡す (型の誤りは tsc で見る)
const setGroupDirectionOp = (group: string, direction: DirectionValue): core.EditOp => ({ kind: 'setGroupDirection', group, direction }) as unknown as core.EditOp;
const setDirectionOp = (direction: DirectionValue): core.EditOp => ({ kind: 'setDirection', direction }) as unknown as core.EditOp;
const setGroupDirection = (source: string, group: string, direction: DirectionValue): core.EditOutcome => core.editSource(source, setGroupDirectionOp(group, direction));
const setDirection = (source: string, direction: DirectionValue): core.EditOutcome => core.editSource(source, setDirectionOp(direction));

function edited(outcome: core.EditOutcome): Edited {
    if (outcome.status !== 'edited') throw new Error(`書き換えるはず: ${JSON.stringify(outcome)}`);
    return outcome;
}

function thrown(run: () => unknown): unknown {
    try {
        run();
    } catch (error) {
        return error;
    }
    throw new Error('投げるはず');
}

function noteCodes(outcome: Edited): core.EditNoteCode[] {
    for (const note of outcome.notes) expect(note.message, JSON.stringify(outcome)).toMatch(/\S/);
    return outcome.notes.map((note) => note.code).sort();
}

// 同じ値: 原文を変えない
function expectUnchanged(outcome: core.EditOutcome): void {
    expect(outcome.status, JSON.stringify(outcome)).toBe('unchanged');
    if (outcome.status !== 'unchanged') return;
    expect(outcome.reason?.code, JSON.stringify(outcome)).toBe('nothing-to-change');
    expect(outcome.reason?.message).toMatch(/\S/);
}

function expectRefused(outcome: core.EditOutcome, code: core.EditReasonCode): void {
    expect(outcome.status, JSON.stringify(outcome)).toBe('refused');
    if (outcome.status !== 'refused') return;
    expect(outcome.reason.code, JSON.stringify(outcome)).toBe(code);
    expect(outcome.reason.message).toMatch(/\S/);
}

function modelOf(source: string): core.GraphModel {
    const parsed = core.parseDocument(source);
    return core.buildModel(parsed.nodes, parsed.frontmatter, source);
}

// YAML とスキーマの誤り、グループの誤り、使われない向き、線と参照の誤り
const isBroken = (code: string): boolean =>
    code.startsWith('yaml-') || code.startsWith('option-') || code.startsWith('ref-') || code.startsWith('relation-') || ['group-invalid', 'direction-unused', 'cycle'].includes(code);
const brokenOf = (model: core.GraphModel): string[] => model.diagnostics.filter((item) => isBroken(item.code)).map((item) => `${item.code}: ${item.message}`);

// direction の値の誤りの診断 (図全体は option-invalid、グループは group-invalid)
const directionValueDiagnostics = (source: string): string[] =>
    modelOf(source)
        .diagnostics.filter((item) => ['option-invalid', 'group-invalid'].includes(item.code) && (item.message.includes('direction') || (item.hint ?? '').includes('TB (上から下)')))
        .map((item) => `${item.code}: ${item.message}`);

const groupOf = (model: core.GraphModel, id: string): core.GroupDef => {
    const group = model.groups.find((item) => item.id === id);
    if (group === undefined) throw new Error(`グループ ${id} がない`);
    return group;
};

// 原文を解析し直したモデルで、図全体の向きがこのとおりで、壊れた診断がない
function expectDirection(source: string, expected: 'LR' | 'TB' | undefined): void {
    const model = modelOf(source);
    expect(model.direction, JSON.stringify(source)).toBe(expected);
    expect(brokenOf(model), JSON.stringify(source)).toEqual([]);
}

// 原文を解析し直したモデルで、グループの向きと枠の有無がこのとおりで、壊れた診断がない
function expectGroupDirection(source: string, group: string, expected: 'LR' | 'TB' | undefined, boundary: boolean): void {
    const model = modelOf(source);
    expect(groupOf(model, group).direction, JSON.stringify(source)).toBe(expected);
    expect(groupOf(model, group).boundary, JSON.stringify(source)).toBe(boundary);
    expect(brokenOf(model), JSON.stringify(source)).toEqual([]);
}

// グループの向きを書き換えた結果: 原文の全体、select がそのグループ、rename が null (setGroupBoundary と同じ)
function expectGroupEdited(source: string, outcome: core.EditOutcome, expected: string, group: string): Edited {
    const result = edited(outcome);
    expect(result.source, JSON.stringify(source)).toBe(expected);
    expect(result.select).toEqual({ kind: 'group', id: group });
    expect(result.rename).toBeNull();
    return result;
}

// 図全体の向きを書き換えた結果: 原文の全体と rename が null (select は実装役が決める。テスト役の既定では見ない)
function expectDiagramEdited(source: string, outcome: core.EditOutcome, expected: string): Edited {
    const result = edited(outcome);
    expect(result.source, JSON.stringify(source)).toBe(expected);
    expect(result.rename).toBeNull();
    return result;
}

// 1 R / 2 設計 (%design) / 3 画面 / 4 API / 5 実装 / 6 フロント。design は親 (設計) を含むので向きが使われる
const BODY = '# R\n## 設計 %design\n- 画面\n- API\n## 実装\n- フロント\n';
const MD = '---\nmarkdag:\n---\n';
const designDef = (lines: string[]): string => `---\nmarkdag:\n    groups:\n        design:\n${lines.map((line) => `            ${line}\n`).join('')}---\n${BODY}`;

describe('setGroupDirection と setDirection の型 (design.md 10.1)', () => {
    it('EditOp に 2 つの操作が足され、direction は Direction か null', () => {
        expectTypeOf<Extract<core.EditOp, { kind: 'setGroupDirection' }>>().toEqualTypeOf<{ kind: 'setGroupDirection'; group: string; direction: core.Direction | null }>();
        expectTypeOf<Extract<core.EditOp, { kind: 'setDirection' }>>().toEqualTypeOf<{ kind: 'setDirection'; direction: core.Direction | null }>();
    });

    it('欄の型の違う操作は MarkdagError (invalid-input)。小文字、BT、空、数の direction も', () => {
        const bad: unknown[] = [
            { kind: 'setGroupDirection', group: 'design', direction: 'tb' },
            { kind: 'setGroupDirection', group: 'design', direction: 'BT' },
            { kind: 'setGroupDirection', group: 'design', direction: '' },
            { kind: 'setGroupDirection', group: 1, direction: 'TB' },
            { kind: 'setGroupDirection', direction: 'TB' },
            { kind: 'setDirection', direction: 'lr' },
            { kind: 'setDirection', direction: 'RL' },
            { kind: 'setDirection', direction: 3 },
        ];
        for (const op of bad) {
            const error = thrown(() => core.editSource(designDef(['boundary: true']), op as core.EditOp));
            expect(error, JSON.stringify(op)).toBeInstanceOf(core.MarkdagError);
            expect(error).toMatchObject({ code: 'invalid-input', functionName: 'edit_source' });
        }
    });
});

describe('setGroupDirection: グループの向き (design.md 10.1、10.2、15.8)', () => {
    it('direction のないグループに、定義の末尾に行を足す (TB と LR)。select はグループ、rename は null、notes は空', () => {
        const source = designDef(['label: 設計', 'boundary: true']);
        expectGroupDirection(source, 'design', undefined, true);
        for (const value of ['TB', 'LR'] as const) {
            const expected = designDef(['label: 設計', 'boundary: true', `direction: ${value}`]);
            expectGroupDirection(expected, 'design', value, true);
            const outcome = expectGroupEdited(source, setGroupDirection(source, 'design', value), expected, 'design');
            expect(noteCodes(outcome)).toEqual([]);
        }
    });

    it('direction の行があれば値だけを置き換える。行の場所と行末のコメントは残る', () => {
        const source = designDef(['label: 設計', 'direction: LR # 横', 'boundary: true']);
        const expected = designDef(['label: 設計', 'direction: TB # 横', 'boundary: true']);
        expectGroupDirection(expected, 'design', 'TB', true);
        expectGroupEdited(source, setGroupDirection(source, 'design', 'TB'), expected, 'design');
        expectGroupEdited(expected, setGroupDirection(expected, 'design', 'LR'), source, 'design');
    });

    it('原文の行の値が字のとおり同じなら unchanged', () => {
        for (const value of ['TB', 'LR'] as const) expectUnchanged(setGroupDirection(designDef(['boundary: true', `direction: ${value}`]), 'design', value));
        expectUnchanged(setGroupDirection(designDef(['direction: TB # 縦', 'boundary: true']), 'design', 'TB'));
    });

    it('null は direction の行を消し、boundary と label の行は残る。行がなければ unchanged', () => {
        const expected = designDef(['label: 設計', 'boundary: true']);
        expectGroupDirection(expected, 'design', undefined, true);
        let source = designDef(['label: 設計', 'boundary: true', 'direction: TB']);
        const outcome = expectGroupEdited(source, setGroupDirection(source, 'design', null), expected, 'design');
        expect(noteCodes(outcome)).toEqual([]);
        source = designDef(['label: 設計', 'direction: LR # 横', 'boundary: true']);
        expectGroupEdited(source, setGroupDirection(source, 'design', null), expected, 'design');
        for (const unchanged of [expected, `${MD}${BODY}`, BODY]) expectUnchanged(setGroupDirection(unchanged, 'design', null));
    });

    it('direction だけの定義から外したあとも、design は残り向きはなく壊れた診断がない (空の定義の扱いは実装役が決める)', () => {
        const source = designDef(['direction: TB']);
        expectGroupDirection(source, 'design', 'TB', false);
        const result = edited(setGroupDirection(source, 'design', null));
        expectGroupDirection(result.source, 'design', undefined, false);
        expect(result.source.endsWith(BODY)).toBe(true);
        expect(result.select).toEqual({ kind: 'group', id: 'design' });
    });

    it('枠のないグループ (boundary を書かない、false) にも書ける (U3 の決定 b)', () => {
        let source = designDef(['label: 設計']);
        let expected = designDef(['label: 設計', 'direction: TB']);
        expectGroupDirection(expected, 'design', 'TB', false);
        expectGroupEdited(source, setGroupDirection(source, 'design', 'TB'), expected, 'design');
        source = designDef(['label: 設計', 'boundary: false']);
        expected = designDef(['label: 設計', 'boundary: false', 'direction: LR']);
        expectGroupDirection(expected, 'design', 'LR', false);
        expectGroupEdited(source, setGroupDirection(source, 'design', 'LR'), expected, 'design');
    });

    it('定義のないグループ (%design だけ) には direction だけの定義を作る。frontmatter がなければ作る', () => {
        let source = `${MD}${BODY}`;
        let expected = designDef(['direction: TB']);
        expectGroupDirection(expected, 'design', 'TB', false);
        let outcome = expectGroupEdited(source, setGroupDirection(source, 'design', 'TB'), expected, 'design');
        expect(noteCodes(outcome)).toEqual([]);
        source = BODY;
        expected = `---\nmarkdag:\n    groups:\n        design:\n            direction: TB\n---\n\n${BODY}`;
        expectGroupDirection(expected, 'design', 'TB', false);
        outcome = expectGroupEdited(source, setGroupDirection(source, 'design', 'TB'), expected, 'design');
        expect(noteCodes(outcome)).toContain('frontmatter-added');
    });

    it('定義にも本文の印にもないグループ名は group-unknown (null も)', () => {
        for (const source of [designDef(['boundary: true']), `${MD}${BODY}`, BODY]) {
            expectRefused(setGroupDirection(source, 'nothing', 'TB'), 'group-unknown');
            expectRefused(setGroupDirection(source, 'nothing', null), 'group-unknown');
        }
    });

    it('フロー形式の定義は字下げの形に書き直してから足す (D-050)。置き換えと外しは書き換えたあとのモデルで見る', () => {
        let source = `---\nmarkdag:\n    groups:\n        design: { boundary: true }\n---\n${BODY}`;
        const expected = designDef(['boundary: true', 'direction: TB']);
        expectGroupEdited(source, setGroupDirection(source, 'design', 'TB'), expected, 'design');
        source = `---\nmarkdag:\n    groups: { design: { boundary: true } }\n---\n${BODY}`;
        expectGroupDirection(edited(setGroupDirection(source, 'design', 'TB')).source, 'design', 'TB', true);
        source = `---\nmarkdag:\n    groups:\n        design: { boundary: true, direction: LR }\n---\n${BODY}`;
        expectGroupDirection(source, 'design', 'LR', true);
        expectGroupDirection(edited(setGroupDirection(source, 'design', 'TB')).source, 'design', 'TB', true);
        expectGroupDirection(edited(setGroupDirection(source, 'design', null)).source, 'design', undefined, true);
        expectUnchanged(setGroupDirection(source, 'design', 'LR'));
    });

    it('字下げ 2、コメントの行、ほかのグループと markdag のほかのキーの並びを変えない。外すと元に戻る', () => {
        const head = '---\n# 先頭のコメント\ntitle: T\nmarkdag:\n  edgeHighlight: true\n  groups:\n    # design の前のコメント\n    design:\n      label: 設計 # 名前\n      boundary: true\n';
        const tail = '    # impl の前のコメント\n    impl:\n      label: 実装\n  groupHighlight: true\n---\n# R\n## 設計 %design\n- 画面\n## 実装 %impl\n- フロント\n';
        const source = `${head}${tail}`;
        const expected = `${head}      direction: TB\n${tail}`;
        expectGroupDirection(expected, 'design', 'TB', true);
        expectGroupEdited(source, setGroupDirection(source, 'design', 'TB'), expected, 'design');
        expectGroupEdited(expected, setGroupDirection(expected, 'design', null), source, 'design');
    });

    it('CRLF の文書では足す行に \\r を付ける', () => {
        const source = '---\r\nmarkdag:\r\n    groups:\r\n        design:\r\n            boundary: true\r\n---\r\n# R\r\n## 設計 %design\r\n- 画面\r\n';
        const expected = '---\r\nmarkdag:\r\n    groups:\r\n        design:\r\n            boundary: true\r\n            direction: TB\r\n---\r\n# R\r\n## 設計 %design\r\n- 画面\r\n';
        expectGroupDirection(expected, 'design', 'TB', true);
        expectGroupEdited(source, setGroupDirection(source, 'design', 'TB'), expected, 'design');
        expectGroupEdited(expected, setGroupDirection(expected, 'design', null), source, 'design');
    });

    it('書き間違えた行 (lr、BT、tb。B-13): null で消え、LR / TB で置き換わる (unchanged にならない)。書き換えたあとに値の誤りの診断がない', () => {
        for (const wrong of ['lr', 'BT', 'tb']) {
            const source = designDef(['label: 設計', 'boundary: true', `direction: ${wrong}`]);
            expect(directionValueDiagnostics(source), wrong).not.toEqual([]);
            expect(groupOf(modelOf(source), 'design').direction).toBeUndefined();
            const removed = designDef(['label: 設計', 'boundary: true']);
            expectGroupEdited(source, setGroupDirection(source, 'design', null), removed, 'design');
            expect(directionValueDiagnostics(removed)).toEqual([]);
            for (const value of ['TB', 'LR'] as const) {
                const expected = designDef(['label: 設計', 'boundary: true', `direction: ${value}`]);
                expectGroupDirection(expected, 'design', value, true);
                expectGroupEdited(source, setGroupDirection(source, 'design', value), expected, 'design');
                expect(directionValueDiagnostics(expected)).toEqual([]);
            }
        }
    });
});

describe('setDirection: 図全体の向き (design.md 10.1、10.2、15.8)', () => {
    it('frontmatter のない文書: frontmatter と markdag と direction を作る (閉じの --- のあとに空行 1 つ)。CRLF も', () => {
        const expected = `---\nmarkdag:\n    direction: TB\n---\n\n${BODY}`;
        expectDirection(expected, 'TB');
        const outcome = expectDiagramEdited(BODY, setDirection(BODY, 'TB'), expected);
        expect(noteCodes(outcome)).toContain('frontmatter-added');
        expectDiagramEdited(`\n${BODY}`, setDirection(`\n${BODY}`, 'TB'), expected);
        const crlf = '# R\r\n- a\r\n';
        const crlfExpected = '---\r\nmarkdag:\r\n    direction: LR\r\n---\r\n\r\n# R\r\n- a\r\n';
        expectDirection(crlfExpected, 'LR');
        expectDiagramEdited(crlf, setDirection(crlf, 'LR'), crlfExpected);
    });

    it('markdag のキーがなければ最上位の末尾に作る (markdag-added)。`markdag:` だけならキーの行のあとに入れる', () => {
        let source = `---\ntitle: T\n---\n${BODY}`;
        let expected = `---\ntitle: T\nmarkdag:\n    direction: TB\n---\n${BODY}`;
        expectDirection(expected, 'TB');
        let outcome = expectDiagramEdited(source, setDirection(source, 'TB'), expected);
        expect(noteCodes(outcome)).toEqual(['markdag-added']);
        source = `${MD}${BODY}`;
        expected = `---\nmarkdag:\n    direction: TB\n---\n${BODY}`;
        outcome = expectDiagramEdited(source, setDirection(source, 'TB'), expected);
        expect(noteCodes(outcome)).toEqual([]);
    });

    it('markdag のキーの並びの末尾に足す。groups の中と markdag の外のキーは変えず、グループの向きは書かない。字下げ 2 とコメントの行も保つ', () => {
        const head = '---\ntitle: T\nmarkdag:\n    edgeHighlight: true\n    groups:\n        design:\n            label: 設計\n            boundary: true\n';
        const tail = 'foot: 1\n---\n';
        let source = `${head}${tail}${BODY}`;
        let expected = `${head}    direction: TB\n${tail}${BODY}`;
        expectDirection(expected, 'TB');
        expect(groupOf(modelOf(expected), 'design').direction).toBeUndefined();
        expectDiagramEdited(source, setDirection(source, 'TB'), expected);
        source = `---\nmarkdag:\n  edgeHighlight: true # 強調\n  # markdag の終わりのコメント\n---\n${BODY}`;
        expected = `---\nmarkdag:\n  edgeHighlight: true # 強調\n  direction: LR\n  # markdag の終わりのコメント\n---\n${BODY}`;
        expectDirection(expected, 'LR');
        expectDiagramEdited(source, setDirection(source, 'LR'), expected);
    });

    it('direction の行があれば値だけを置き換える。行の場所、行末のコメント、グループの direction は変えない', () => {
        const source = `---\nmarkdag:\n    direction: LR # 全体\n    groups:\n        design:\n            boundary: true\n            direction: LR\n---\n${BODY}`;
        const expected = `---\nmarkdag:\n    direction: TB # 全体\n    groups:\n        design:\n            boundary: true\n            direction: LR\n---\n${BODY}`;
        expectDirection(expected, 'TB');
        expect(groupOf(modelOf(expected), 'design').direction).toBe('LR');
        expectDiagramEdited(source, setDirection(source, 'TB'), expected);
        expectDiagramEdited(expected, setDirection(expected, 'LR'), source);
    });

    it('原文の行の値が字のとおり同じなら unchanged。direction の行がなければ null は unchanged (frontmatter も markdag も作らない)', () => {
        for (const value of ['TB', 'LR'] as const) expectUnchanged(setDirection(`---\nmarkdag:\n    direction: ${value}\n---\n${BODY}`, value));
        for (const source of [BODY, `---\ntitle: T\n---\n${BODY}`, `${MD}${BODY}`, designDef(['boundary: true', 'direction: TB'])]) expectUnchanged(setDirection(source, null));
    });

    it('null は行を消し、ほかのキーは残る。direction だけの markdag は markdag のキーも消す (frontmatter と title は残る)', () => {
        let source = `---\nmarkdag:\n    edgeHighlight: true\n    direction: TB # 全体\n    groupHighlight: true\n---\n${BODY}`;
        let expected = `---\nmarkdag:\n    edgeHighlight: true\n    groupHighlight: true\n---\n${BODY}`;
        expectDirection(expected, undefined);
        const outcome = expectDiagramEdited(source, setDirection(source, null), expected);
        expect(noteCodes(outcome)).toEqual([]);
        source = `---\ntitle: T\nmarkdag:\n    direction: TB\n---\n${BODY}`;
        expected = `---\ntitle: T\n---\n${BODY}`;
        expectDiagramEdited(source, setDirection(source, null), expected);
        source = `---\nmarkdag:\n    direction: LR\ntitle: T\n---\n${BODY}`;
        expectDiagramEdited(source, setDirection(source, null), expected);
        source = `---\nmarkdag:\n    direction: TB\n---\n${BODY}`;
        expectDiagramEdited(source, setDirection(source, null), `---\n---\n${BODY}`);
    });

    it('フロー形式の markdag は字下げの形に書き直してから足す (D-050)。置き換えと外しは書き換えたあとのモデルで見る', () => {
        let source = `---\nmarkdag: {}\n---\n${BODY}`;
        expectDiagramEdited(source, setDirection(source, 'TB'), `---\nmarkdag:\n    direction: TB\n---\n${BODY}`);
        source = `---\nmarkdag: { direction: LR, edgeHighlight: true }\n---\n${BODY}`;
        expectDirection(source, 'LR');
        expectDirection(edited(setDirection(source, 'TB')).source, 'TB');
        expectDirection(edited(setDirection(source, null)).source, undefined);
        expectUnchanged(setDirection(source, 'LR'));
    });

    it('書き間違えた行 (tb、BT、lr。B-13): null で消え (unchanged でない)、LR / TB で置き換わる。書き換えたあとに値の誤りの診断がない', () => {
        for (const wrong of ['tb', 'BT', 'lr']) {
            const source = `---\nmarkdag:\n    direction: ${wrong}\n    edgeHighlight: true\n---\n${BODY}`;
            expect(directionValueDiagnostics(source), wrong).not.toEqual([]);
            expect(modelOf(source).direction).toBeUndefined();
            const removed = `---\nmarkdag:\n    edgeHighlight: true\n---\n${BODY}`;
            expectDiagramEdited(source, setDirection(source, null), removed);
            expect(directionValueDiagnostics(removed)).toEqual([]);
            for (const value of ['TB', 'LR'] as const) {
                const expected = `---\nmarkdag:\n    direction: ${value}\n    edgeHighlight: true\n---\n${BODY}`;
                expectDirection(expected, value);
                expectDiagramEdited(source, setDirection(source, value), expected);
                expect(directionValueDiagnostics(expected)).toEqual([]);
            }
        }
    });

    it('全体 (tb) とグループ (lr) の両方が書き間違い: それぞれの操作は自分の行だけを直す', () => {
        const source = `---\nmarkdag:\n    direction: tb\n    groups:\n        design:\n            boundary: true\n            direction: lr\n---\n${BODY}`;
        expect(directionValueDiagnostics(source)).toHaveLength(2);
        const whole = `---\nmarkdag:\n    direction: TB\n    groups:\n        design:\n            boundary: true\n            direction: lr\n---\n${BODY}`;
        expectDiagramEdited(source, setDirection(source, 'TB'), whole);
        expect(directionValueDiagnostics(whole)).toHaveLength(1);
        const both = `---\nmarkdag:\n    direction: TB\n    groups:\n        design:\n            boundary: true\n---\n${BODY}`;
        expectGroupEdited(whole, setGroupDirection(whole, 'design', null), both, 'design');
        expect(directionValueDiagnostics(both)).toEqual([]);
        expectDirection(both, 'TB');
    });
});

// 図の代わり (原文の窓口の元に戻すを、描画なしで確かめる)
function fakeDiagram(initial: string): MarkdagDiagram {
    let source = initial;
    return {
        get source(): string {
            return source;
        },
        get diagnostics(): Diagnostic[] {
            return [];
        },
        update(markdown: string): Diagnostic[] {
            source = markdown;
            return [];
        },
    } as unknown as MarkdagDiagram;
}

function sourceOf(initial: string): EditorSource {
    const selection: EditorSelection = { kind: 'none' };
    const subject = new EditorSource(initial, {
        selection: () => selection,
        onRedrawn: () => undefined,
        onNotice: () => undefined,
        onChange: () => undefined,
        onHistoryChange: () => undefined,
    });
    subject.attach(fakeDiagram(initial));
    return subject;
}

describe('⌘Z: 向きの書き換えは 1 回の元に戻すで元の原文に戻る (design.md 10.5)', () => {
    const cases: Array<[string, string, core.EditOp]> = [
        ['setDirection で frontmatter を作る', BODY, setDirectionOp('TB')],
        ['setDirection で置き換える', `---\nmarkdag:\n    direction: LR # 全体\n---\n${BODY}`, setDirectionOp('TB')],
        ['setDirection で外し markdag も消える', `---\ntitle: T\nmarkdag:\n    direction: TB\n---\n${BODY}`, setDirectionOp(null)],
        ['setGroupDirection で足す', designDef(['label: 設計', 'boundary: true']), setGroupDirectionOp('design', 'TB')],
        ['setGroupDirection で外す', designDef(['boundary: true', 'direction: lr']), setGroupDirectionOp('design', null)],
        ['setGroupDirection で定義を作る', `${MD}${BODY}`, setGroupDirectionOp('design', 'LR')],
    ];
    for (const [name, source, op] of cases) {
        it(name, () => {
            const subject = sourceOf(source);
            expect(subject.apply(core.editSource(source, op), () => undefined)).toBe('edited');
            expect(subject.source).not.toBe(source);
            expect(subject.undo()).toBe(true);
            expect(subject.source).toBe(source);
            expect(subject.canUndo).toBe(false);
        });
    }

    it('unchanged は履歴に積まない', () => {
        const source = `---\nmarkdag:\n    direction: TB\n---\n${BODY}`;
        const subject = sourceOf(source);
        expect(subject.apply(core.editSource(source, setDirectionOp('TB')), () => undefined)).toBe('unchanged');
        expect(subject.canUndo).toBe(false);
    });
});

describe('スナックバーの文 (editedNotice。design.md 10.5)', () => {
    const noticeOf = (source: string, op: core.EditOp, groupLabel?: string): string => {
        const result = edited(core.editSource(source, op)) as EditedOutcome;
        return editedNotice(op, result, [], groupLabel === undefined ? {} : { groupLabel });
    };

    it('グループの向き: 上から下 / 左から右 / 指定を外す', () => {
        const source = designDef(['label: 設計チーム', 'boundary: true']);
        expect(noticeOf(source, setGroupDirectionOp('design', 'TB'), '設計チーム')).toBe('グループ「設計チーム」の向きを上から下にしました');
        expect(noticeOf(source, setGroupDirectionOp('design', 'LR'), '設計チーム')).toBe('グループ「設計チーム」の向きを左から右にしました');
        const written = designDef(['label: 設計チーム', 'boundary: true', 'direction: TB']);
        expect(noticeOf(written, setGroupDirectionOp('design', null), '設計チーム')).toBe('グループ「設計チーム」の向きの指定を外しました');
    });

    it('図全体の向き: 上から下 / 左から右 / 指定を外す', () => {
        const source = `${MD}${BODY}`;
        expect(noticeOf(source, setDirectionOp('TB'))).toBe('図全体の向きを上から下にしました');
        expect(noticeOf(source, setDirectionOp('LR'))).toBe('図全体の向きを左から右にしました');
        const written = `---\nmarkdag:\n    direction: TB\n---\n${BODY}`;
        expect(noticeOf(written, setDirectionOp(null))).toBe('図全体の向きの指定を外しました');
    });
});
