// 編集の層の原文の窓口のうち、比べる相手と参照先の中身を伴う差し替えを、図の代わりの偽物で確かめる。
// 今と同じ原文でも相手か参照先を渡せば描き直すこと、履歴に積まないこと、取りやめと入力の形の誤りで何も変えないこと、
// 編集・元に戻す・やり直すは相手を引き継ぐ更新を頼むこと
import { describe, expect, it } from 'vitest';
import type { Diagnostic, EditOutcome, MarkdagDiagram, UpdateOptions } from '../src/core';
import { EditorSource, type Redraw } from '../src/editor/source';

type Call = [markdown: string, options: UpdateOptions | 'inherit'];

// answer は、更新が通ったか。例外を返すと、原文を替えたあとの受け口が投げたことにする
function setup(initial: string, answer: (call: Call) => boolean | Error = () => true) {
    let current = initial;
    const calls: Call[] = [];
    const redraws: Redraw[] = [];
    const changes: string[] = [];
    let historyChanges = 0;
    const diagram = {
        get source(): string {
            return current;
        },
        get diagnostics(): Diagnostic[] {
            return [];
        },
        update: () => {
            throw new Error('相手を引き継ぐかを選べない更新は使わない');
        },
    } as unknown as MarkdagDiagram;
    const subject = new EditorSource(initial, {
        selection: () => ({ kind: 'none' }),
        onRedrawn: (redraw) => redraws.push(redraw),
        onNotice: () => undefined,
        onChange: (markdown) => changes.push(markdown),
        onHistoryChange: () => {
            historyChanges += 1;
        },
    });
    subject.attach(diagram, (markdown, options) => {
        calls.push([markdown, options]);
        const applied = answer([markdown, options]);
        if (applied !== false) current = markdown;
        if (applied instanceof Error) throw applied;
        return { applied, diagnostics: [] };
    });
    return { subject, calls, redraws, changes, historyChanges: () => historyChanges };
}

const edited = (source: string): EditOutcome => ({ status: 'edited', source, select: { kind: 'none' }, rename: null, notes: [] });

describe('比べる相手を伴う差し替え (setSource)', () => {
    it('違う原文は、渡されたオプションで更新し、履歴に 1 つ積む', () => {
        const { subject, calls, redraws } = setup('# A\n');
        subject.replace('# B\n', { diffFrom: '# A\n' });
        subject.replace('# C\n');
        expect(calls).toEqual([
            ['# B\n', { diffFrom: '# A\n' }],
            ['# C\n', {}],
        ]);
        expect(redraws).toEqual([{ cause: 'replace' }, { cause: 'replace' }]);
        expect(subject.canUndo).toBe(true);
    });

    it.each<UpdateOptions>([{ diffFrom: '# 前\n' }, { types: {} }, { icons: {} }, { logos: {} }])('今と同じ原文でも %j を渡せば描き直す。履歴には積まない', (options) => {
        const { subject, calls, redraws, changes, historyChanges } = setup('# A\n');
        subject.replace('# A\n', options);
        expect(calls).toEqual([['# A\n', options]]);
        expect(redraws).toEqual([{ cause: 'replace' }]);
        expect(subject.canUndo).toBe(false);
        expect(historyChanges()).toBe(0);
        expect(changes).toEqual([]);
    });

    it.each([undefined, {}, { diffFrom: undefined, types: undefined }])('今と同じ原文で何も渡さなければ (%j) 何もしない', (options) => {
        const { subject, calls, redraws } = setup('# A\n');
        subject.replace('# A\n', options);
        expect(calls).toEqual([]);
        expect(redraws).toEqual([]);
    });

    it.each(['# A\n', '# B\n'])('オプションは、クラスの getter でも、名前で 1 度ずつ読む (%j)', (next) => {
        const reads: string[] = [];
        class Compare {
            get diffFrom(): string {
                reads.push('diffFrom');
                return reads.length === 1 ? '# 前\n' : '# 2 度目\n';
            }
            get logos(): Record<string, string> {
                reads.push('logos');
                return {};
            }
        }
        const { subject, calls } = setup('# A\n');
        subject.replace(next, new Compare());
        // 渡した先が読んでも、もう 1 度は読まれない
        expect(calls).toEqual([[next, { diffFrom: '# 前\n', logos: {} }]]);
        expect(calls.map(([, options]) => options !== 'inherit' && options.diffFrom)).toEqual(['# 前\n']);
        expect(reads).toEqual(['diffFrom', 'logos']);
    });

    it('相手だけが替わる更新が取りやめられたら、描き直したことを知らせない', () => {
        const { subject, calls, redraws, historyChanges } = setup('# A\n', () => false);
        subject.replace('# A\n', { diffFrom: '# 前\n' });
        subject.replace('# B\n', { diffFrom: '# 前\n' });
        expect(calls).toHaveLength(2);
        expect(redraws).toEqual([]);
        expect(historyChanges()).toBe(0);
        expect(subject.canUndo).toBe(false);
        expect(subject.source).toBe('# A\n');
    });

    it('入力の形の誤りは呼んだ側に届き、履歴も描き直しの知らせもない', () => {
        const { subject, redraws, historyChanges } = setup('# A\n', () => {
            throw new TypeError('形が違う');
        });
        expect(() => subject.replace('# B\n', { diffFrom: 1 as unknown as string })).toThrow('形が違う');
        expect(redraws).toEqual([]);
        expect(historyChanges()).toBe(0);
        expect(subject.canUndo).toBe(false);
    });
});

describe('編集の層の書き換えは相手を引き継ぐ', () => {
    it('操作、元に戻す、やり直すの更新', () => {
        const { subject, calls } = setup('# A\n');
        subject.apply(edited('# B\n'), () => undefined);
        expect(subject.undo()).toBe(true);
        expect(subject.redo()).toBe(true);
        expect(calls).toEqual([
            ['# B\n', 'inherit'],
            ['# A\n', 'inherit'],
            ['# B\n', 'inherit'],
        ]);
    });
});

describe('元に戻すとやり直すの更新が例外になったとき', () => {
    // A → B → C と進めて B に戻したところから、1 回だけ失敗させる。failure が null なら、原文を替える前に断る
    const run = (step: 'undo' | 'redo', failure: Error | null) => {
        let isArmed = false;
        const errors: string[] = [];
        const { subject } = setup('# A\n', () => {
            if (!isArmed) return true;
            isArmed = false;
            if (failure !== null) return failure;
            throw Object.assign(new Error('断った'), { code: 'update-in-transform' });
        });
        subject.replace('# B\n');
        subject.replace('# C\n');
        subject.undo();
        isArmed = true;
        try {
            subject[step]();
        } catch (error) {
            errors.push((error as Error).message);
        }
        const sources = [subject.source];
        while (subject.undo()) sources.push(subject.source);
        while (subject.redo()) sources.push(subject.source);
        return { errors, sources };
    };

    it.each(['undo', 'redo'] as const)('原文を替えたあとの受け口の例外では、%s で動かした履歴はそのまま', (step) => {
        const found = run(step, new Error('受け口の例外'));
        const at = step === 'undo' ? ['# A\n'] : ['# C\n', '# B\n', '# A\n'];
        expect(found).toEqual({ errors: ['受け口の例外'], sources: [...at, '# B\n', '# C\n'] });
    });

    it.each(['undo', 'redo'] as const)('変換の途中で断られたら、%s で動かした履歴を元に戻す', (step) => {
        expect(run(step, null)).toEqual({ errors: ['断った'], sources: ['# B\n', '# A\n', '# B\n', '# C\n'] });
    });
});
