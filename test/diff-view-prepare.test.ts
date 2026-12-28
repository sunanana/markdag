// 差分を図に渡すまでの、DOM の要らない部分を確かめる: 前と後のドキュメントから図に渡す値を作る (prepareViewDiff)、入力の形の誤り、
// 前の原文を今の図に触らずに変換する (transformBase)、差分を出している・薄れているの状態
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHookBridge } from '../src/bridge';
import * as core from '../src/core';
import { diffDocuments, type DiffInput } from '../src/diff/diff';
import * as entry from '../src/index';
import { buildModel, renderDocument, type Diagnostic } from '../src/model/model';
import { parseDocument } from '../src/parse/document';
import { differingNodes, drawnPartOf, prepareViewDiff, type ViewDiff } from '../src/view/diff/prepare';
import { DiffState, type DiffStateHost } from '../src/view/diff/state';
import { MarkdagError } from '../src/wasm/boundary';

const BEFORE = '---\nmarkdag:\n    types:\n        $ref: ./types.yaml\n    icons:\n        own: ./own.svg\n---\n\n# 計画\n\n- 設計 #size:s\n- 実装\n';
const AFTER = '---\nmarkdag:\n    types:\n        $ref: ./types.yaml\n    icons:\n        own: ./own.svg\n---\n\n# 計画\n\n- 設計 #size:m :own:\n- 公開\n';
const TYPES = { './types.yaml': { size: { type: 'enum', values: ['s', 'm'] } } };
const SVG = '<svg viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>';

describe('図に出るロゴの変化', () => {
    // タグのロゴの名前が old から new に、名前のロゴ 2 つ (one、two) の定義が替わる
    const doc = (set: string, name: string): string => `---\nmarkdag:\n    icons: { one: "${set}:one", two: "${set}:two", ${name}: "set:${name}" }\n    tags: { keys: { host: { icon: ${name} } } }\n---\n\n# :one: :two: 題 #host:a\n`;
    const { diff } = prepareViewDiff(doc('a', 'old'), doc('b', 'new'));
    const partWith = (...drawn: string[]) => drawnPartOf(diff, (name, side) => drawn.includes(`${side} ${name}`));
    const iconsWith = (...drawn: string[]) => partWith(...drawn).nodes[0]?.icons ?? [];

    it('増えたロゴは後の絵、消えたロゴは前の絵、定義の替わったロゴはどちらかの絵で、名前ごとに見る', () => {
        const [node, tags] = [{ surface: 'node', added: [], removed: [], redefined: ['one', 'two'] }, { surface: 'tags', added: ['new'], removed: ['old'], redefined: [] }];
        expect(diff.nodes[0]?.icons).toEqual([node, tags]);
        expect(iconsWith()).toEqual([]);
        expect(iconsWith('base new', 'next old')).toEqual([]);
        expect(iconsWith('next new')).toEqual([{ ...tags, removed: [] }]);
        expect(iconsWith('base old')).toEqual([{ ...tags, added: [] }]);
        expect(iconsWith('base one')).toEqual([{ ...node, redefined: ['one'] }]);
        expect(iconsWith('next two')).toEqual([{ ...node, redefined: ['two'] }]);
        expect(iconsWith('base one', 'next one', 'next two', 'next new', 'base old')).toEqual([node, tags]);
    });

    it('同じ場所で、描けるロゴの名前だけが違っても、付け直すノードに数える', () => {
        expect(differingNodes(partWith('next one'), partWith('next two'))).toEqual(new Set([1]));
        expect(differingNodes(partWith('next one'), partWith('base one'))).toEqual(new Set());
    });
});

describe('prepareViewDiff', () => {
    it('2 つの入口が同じ関数を出す', () => {
        expect(core.prepareViewDiff).toBe(prepareViewDiff);
        expect(entry.prepareViewDiff).toBe(prepareViewDiff);
    });

    it('文字で渡すと、比べた結果と、前のドキュメントを解析してモデルにしたものが入る', () => {
        const view = prepareViewDiff(BEFORE, AFTER);
        expect(view.diff).toEqual(diffDocuments(BEFORE, AFTER));
        const { parsed, model } = renderDocument(BEFORE, {});
        expect(view.base).toEqual({ parsed, model, logos: {} });
        expect(view.base.parsed.nodes).toEqual(parseDocument(BEFORE).nodes);
    });

    it('参照先の中身を渡すと、比べる値と前のモデルの両方に使う。ロゴの SVG は前のものを持つ', () => {
        const base: DiffInput = { source: BEFORE, types: TYPES, logos: { './own.svg': SVG } };
        const next: DiffInput = { source: AFTER, types: TYPES, logos: { './own.svg': SVG.replace('h1', 'h2') } };
        const view = prepareViewDiff(base, next);
        expect(view.diff).toEqual(diffDocuments(base, next));
        expect(view.base.model).toEqual(renderDocument(BEFORE, { types: TYPES }).model);
        expect(view.base.model.diagnostics).not.toEqual(renderDocument(BEFORE, {}).model.diagnostics);
        expect(view.base.logos).toEqual({ './own.svg': SVG });
    });

    it('ロゴの値は 1 度だけ読み、確かめたものをそのまま使う', () => {
        let reads = 0;
        const logos = {
            get './own.svg'(): string {
                reads += 1;
                return (reads === 1 ? SVG : undefined) as string;
            },
        };
        expect(prepareViewDiff({ source: BEFORE, types: TYPES, logos }, AFTER).base.logos).toEqual({ './own.svg': SVG });
        expect(reads).toBe(1);
    });

    it.each([
        ['前の source が文字でない', { source: 1 }, AFTER],
        ['前がオブジェクトでも文字でもない', null, AFTER],
        ['後の source がない', BEFORE, {}],
        ['types が並び', { source: BEFORE, types: [] }, AFTER],
        ['icons が文字', BEFORE, { source: AFTER, icons: 'x' }],
        ['logos が文字', { source: BEFORE, logos: 'x' }, AFTER],
        ['logos の値が文字でない', BEFORE, { source: AFTER, logos: { './own.svg': null } }],
    ])('入力の形が違うと MarkdagError (invalid-input) を投げる: %s', (_name, base, next) => {
        const call = (): ViewDiff => prepareViewDiff(base as unknown as string, next as unknown as string);
        expect(call).toThrow(MarkdagError);
        expect(call).toThrow(expect.objectContaining({ code: 'invalid-input' }) as Error);
    });
});

describe('transformBase', () => {
    const NEXT = '---\nmarkdag:\n    hooks:\n        $ref: ./next.js\n---\n\n# 後\n';
    const PREVIOUS = '---\nmarkdag:\n    hooks:\n        $ref: ./previous.js\n---\n\n# 前\n';

    function setup(hookRefs: Record<string, unknown>, hooks: core.HookModule[] = []) {
        const notes: Diagnostic[] = [];
        const errors: unknown[] = [];
        const updates: string[] = [];
        const bridge = createHookBridge({
            source: () => NEXT,
            hooks,
            onDiagnostic: (note) => notes.push(note),
            onHookError: (error) => errors.push(error),
            update: (markdown) => updates.push(markdown),
        });
        const modelOf = (source: string) => {
            const parsed = parseDocument(source);
            return { parsed, model: buildModel(parsed.nodes, parsed.frontmatter, source, { hookRefs }) };
        };
        return { bridge, modelOf, notes, errors, updates };
    }

    it('前のドキュメントが宣言したフック、アプリのフックの順にかける。今の図のフックは使わない', () => {
        const calls: string[] = [];
        const tag =
            (name: string) =>
            ({ source }: { source: string }): string => {
                calls.push(name);
                return `${source}${name}\n`;
            };
        const { bridge, modelOf } = setup({ './next.js': { transformSource: tag('next') }, './previous.js': { transformSource: tag('previous') } }, [{ transformSource: tag('own') }]);
        expect(bridge.transform(modelOf(NEXT).model, NEXT)).toBe(`${NEXT}next\nown\n`);
        calls.length = 0;
        expect(bridge.transformBase(modelOf(PREVIOUS).model, PREVIOUS)).toBe(`${PREVIOUS}previous\nown\n`);
        expect(calls).toEqual(['previous', 'own']);
    });

    it('今の図のフックと、最後に変換した原文の控えを変えない', () => {
        const events: string[] = [];
        const { bridge, modelOf } = setup({
            './next.js': { transformSource: ({ source }: { source: string }) => `${source}\n- 足した\n`, onDocument: () => events.push('next') },
            './previous.js': { transformSource: () => '# 替えた\n', onDocument: () => events.push('previous') },
        });
        const { model } = modelOf(NEXT);
        const rendered = bridge.transform(model, NEXT);
        bridge.transformBase(modelOf(PREVIOUS).model, PREVIOUS);
        const parsed = parseDocument(rendered);
        bridge.setDocument(parsed, model);
        expect(events).toEqual(['next']);
    });

    it('例外を投げたフックはそれだけを飛ばす。診断と例外は知らせず、api は図を変えない', () => {
        const seen: unknown[] = [];
        const { bridge, modelOf, notes, errors, updates } = setup({}, [
            { transformSource: ({ source }) => `${source}1\n` },
            {
                transformSource: () => {
                    throw new Error('壊れたフック');
                },
            },
            { transformSource: (() => 3) as unknown as () => string },
            {
                transformSource: ({ source, api, doc }) => {
                    api.setFolded([1]);
                    api.focusNode(1);
                    api.setTransform({ x: 1, y: 1, k: 1 });
                    api.fit();
                    seen.push(api.getFolded(), api.getTransform(), doc.source, doc.nodes());
                    return `${source}4\n`;
                },
            },
        ]);
        expect(bridge.transformBase(modelOf(PREVIOUS).model, PREVIOUS)).toBe(`${PREVIOUS}1\n4\n`);
        expect(notes).toEqual([]);
        expect(errors).toEqual([]);
        expect(updates).toEqual([]);
        // ドキュメントの窓口は、後の原文の変換と同じ。変換する前の原文は source だけで渡す
        expect(seen).toEqual([[], { x: 0, y: 0, k: 1 }, NEXT, []]);
    });

    it('api の読むだけの関数は、後の原文の変換と同じ今の図の値を返し、図を変える関数は何もしない', () => {
        const seen: Array<{ folded: number[]; transform: unknown }> = [];
        const { bridge, modelOf } = setup({}, [
            {
                transformSource: ({ api }) => {
                    seen.push({ folded: api.getFolded(), transform: api.getTransform() });
                    api.setFolded([]);
                    api.revealNode(2);
                    api.focusNode(2, 3);
                    api.fit();
                    api.setTransform({ x: 0, y: 0, k: 1 });
                    api.refreshDecorations();
                },
            },
        ]);
        const changes: string[] = [];
        const change = (name: string) => (): void => void changes.push(name);
        const view = { getFolded: () => [2], getTransform: () => ({ x: 3, y: 4, k: 0.5 }) } as unknown as core.MarkdagView;
        for (const name of ['setFolded', 'revealNode', 'focusNode', 'fit', 'setTransform', 'refreshDecorations', 'setIconSvg'] as const) Object.assign(view, { [name]: change(name) });
        bridge.attach(view);
        bridge.transformBase(modelOf(PREVIOUS).model, PREVIOUS);
        expect(changes).toEqual([]);
        bridge.transform(modelOf(NEXT).model, NEXT);
        expect(seen).toEqual([{ folded: [2], transform: { x: 3, y: 4, k: 0.5 } }, { folded: [2], transform: { x: 3, y: 4, k: 0.5 } }]);
        // 後の原文の変換では、同じ関数が図に届く
        expect(changes).toEqual(['setFolded', 'revealNode', 'focusNode', 'fit', 'setTransform', 'refreshDecorations']);
    });

    describe('前の原文の変換の途中の api.update', () => {
        const rewriting: core.HookModule[] = [
            {
                transformSource: ({ api, source }) => {
                    api.update('# 書き換え\n');
                    return `${source}1\n`;
                },
            },
            { transformSource: ({ source }) => `${source}2\n` },
        ];

        it('アプリの update は呼ばないので、いまの原文は前の原文の内容にならない', () => {
            const OLD = '# 計画\n\n- 設計\n';
            let source = '# 計画\n\n- 設計\n- 実装\n';
            const update = vi.fn((markdown: string) => void (source = markdown));
            const dated: core.HookModule = { transformSource: ({ source: text, api }) => void (text.includes('更新日') || api.update(`${text}- 更新日\n`)) };
            const bridge = createHookBridge({ source: () => source, hooks: [dated], update });
            const modelOf = (text: string) => {
                const { nodes, frontmatter } = parseDocument(text);
                return buildModel(nodes, frontmatter, text);
            };
            bridge.transform(modelOf(source), source);
            const updated = '# 計画\n\n- 設計\n- 実装\n- 更新日\n';
            expect(source).toBe(updated);
            expect(bridge.transformBase(modelOf(OLD), OLD)).toBe(OLD);
            expect(source).toBe(updated);
            expect(update).toHaveBeenCalledTimes(1);
        });

        it('update-in-transform で断り、例外を捕まえないフックだけを飛ばす。診断と例外は知らせない', () => {
            const { bridge, modelOf, notes, errors, updates } = setup({}, rewriting);
            expect(bridge.transformBase(modelOf(PREVIOUS).model, PREVIOUS)).toBe(`${PREVIOUS}2\n`);
            expect([updates, notes, errors]).toEqual([[], [], []]);

            const caught: unknown[] = [];
            const patient = setup({}, [
                {
                    transformSource: ({ api, source }) => {
                        try {
                            api.update('# 書き換え\n');
                        } catch (error) {
                            caught.push(error);
                        }
                        return `${source}1\n`;
                    },
                },
            ]);
            expect(patient.bridge.transformBase(patient.modelOf(PREVIOUS).model, PREVIOUS)).toBe(`${PREVIOUS}1\n`);
            expect(caught).toEqual([expect.any(MarkdagError)]);
            expect(caught[0]).toMatchObject({ code: 'update-in-transform', functionName: 'update' });
            expect(patient.updates).toEqual([]);
        });

        it('後の原文の変換では、アプリの update に届く。比べる間はアプリが断れば、前と後の結果がそろう', () => {
            const { bridge, modelOf, updates } = setup({}, rewriting);
            expect(bridge.transform(modelOf(NEXT).model, NEXT)).toBe(`${NEXT}1\n2\n`);
            expect(updates).toEqual(['# 書き換え\n']);

            const update = vi.fn(() => {
                throw new Error('断る');
            });
            const refusing = createHookBridge({ source: () => NEXT, hooks: rewriting, update });
            expect(refusing.transform(modelOf(NEXT).model, NEXT)).toBe(`${NEXT}2\n`);
            expect(refusing.transformBase(modelOf(NEXT).model, NEXT)).toBe(`${NEXT}2\n`);
            expect(update).toHaveBeenCalledTimes(1);
        });

        it('変換の途中で橋渡しを片付けたら、どちらの変換でも何もしない', () => {
            for (const name of ['transform', 'transformBase'] as const) {
                const errors: unknown[] = [];
                const { bridge, modelOf, updates } = setup({}, [
                    {
                        transformSource: ({ api }) => {
                            bridge.destroy();
                            try {
                                api.update('# 書き換え\n');
                            } catch (error) {
                                errors.push(error);
                            }
                        },
                    },
                ]);
                bridge[name](modelOf(NEXT).model, NEXT);
                expect([errors, updates], name).toEqual([[], []]);
            }
        });

        it('アプリが update を渡していなければ、どちらの変換でも何もせずに続く。知らせは後の原文の変換の 1 度だけ', () => {
            const notes: string[] = [];
            const bridge = createHookBridge({ source: () => NEXT, hooks: rewriting, onDiagnostic: ({ code }) => notes.push(code) });
            const { model } = setup({}).modelOf(NEXT);
            expect(bridge.transform(model, NEXT)).toBe(`${NEXT}1\n2\n`);
            expect(bridge.transformBase(model, NEXT)).toBe(`${NEXT}1\n2\n`);
            expect(notes).toEqual(['hook-failed']);
        });
    });

    it('終わった橋渡しでは、フックを呼ばずに渡された文を返す', () => {
        const transformSource = vi.fn(() => '# x\n');
        const { bridge, modelOf } = setup({}, [{ transformSource }]);
        const { model } = modelOf(PREVIOUS);
        bridge.destroy();
        expect(bridge.transformBase(model, PREVIOUS)).toBe(PREVIOUS);
        expect(transformSource).not.toHaveBeenCalled();
    });
});

describe('差分を出している・薄れているの状態', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    const DIFF = prepareViewDiff('# a\n', '# b\n');
    const OTHER = prepareViewDiff('# c\n', '# b\n');

    function setup(host: Partial<DiffStateHost> = {}) {
        const log: string[] = [];
        const state: DiffState = new DiffState({ fadeTime: (asked) => asked ?? 700, fade: (ms) => void log.push(`fade ${ms}`), end: (faded) => void log.push(faded ? 'end faded' : 'end'), ...host });
        const clear = (ms?: number, name = 'clear'): Promise<void> => {
            const promise = state.clear(ms);
            void promise.then(() => log.push(`${name} resolved`));
            return promise;
        };
        const seen = () => ({ shown: state.shown, unread: state.unread, isFading: state.isFading });
        return { state, log, clear, seen };
    }
    const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(0).then(() => undefined);
    const NONE = { shown: null, unread: null, isFading: false };

    it('なし: clear は、始めるときに差分がなければ解決し、終わりの処理を呼ばない', async () => {
        const { log, clear, seen } = setup();
        clear(1500);
        expect(seen()).toEqual({ ...NONE, isFading: true });
        await settle();
        expect(log).toEqual(['clear resolved']);
        expect(seen()).toEqual(NONE);
    });

    it('出している → 頼まれた → 薄れている → なし。頼まれてから始めるまで、中の描画には出したまま、外には見せない', async () => {
        const { state, log, clear, seen } = setup();
        state.replace(DIFF);
        expect(seen()).toEqual({ shown: DIFF, unread: DIFF, isFading: false });
        clear(1500);
        expect(seen()).toEqual({ shown: DIFF, unread: null, isFading: true });
        expect(log).toEqual([]);
        await settle();
        expect(seen()).toEqual({ ...NONE, isFading: true });
        await vi.advanceTimersByTimeAsync(1499);
        expect(log).toEqual(['fade 1500']);
        await vi.advanceTimersByTimeAsync(1);
        expect(log).toEqual(['fade 1500', 'end faded', 'clear resolved']);
        expect(seen()).toEqual(NONE);
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('ミリ秒が %s なら、呼んだコードが終わったあとに、薄れさせずに戻す', async (ms) => {
        const { state, log, clear, seen } = setup();
        state.replace(DIFF);
        clear(ms);
        expect(log).toEqual([]);
        await settle();
        expect(log).toEqual(['end', 'clear resolved']);
        expect(seen()).toEqual(NONE);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('何ミリ秒かけるかは、始めるときに、頼まれた長さを渡して図に聞く。頼まれていなければ null を渡す', async () => {
        for (const [asked, given] of [[1000, 1000], [undefined, null]] as const) {
            let length = 300;
            const seen: Array<number | null> = [];
            const { state, log, clear } = setup({ fadeTime: (ms) => (seen.push(ms), length) });
            state.replace(DIFF);
            clear(asked);
            expect(seen).toEqual([]);
            await settle();
            expect([seen, log]).toEqual([[given], ['fade 300']]);
            await vi.advanceTimersByTimeAsync(300);
            state.replace(DIFF);
            clear(asked);
            length = 0;
            await settle();
            expect(log).toEqual(['fade 300', 'end faded', 'clear resolved', 'end', 'clear resolved']);
        }
    });

    it('タイマーに渡せる上限より長いミリ秒でも、すぐには終わらない', async () => {
        const { state, log, clear } = setup();
        state.replace(DIFF);
        clear(2 ** 40);
        await vi.advanceTimersByTimeAsync(1000);
        expect(log).toEqual([`fade ${2 ** 31 - 1}`]);
        expect(state.isFading).toBe(true);
    });

    it('始める前にもう 1 度頼むと同じ Promise を返す。長さは初めのもので、どれかが 0 なら 0', async () => {
        for (const [lengths, wanted] of [
            [[1000, 5000], ['fade 1000']],
            [[1000, 0], ['end', 'first resolved']],
            [[0, 1000], ['end', 'first resolved']],
            [[undefined, 5000], ['fade 700']],
            [[1000, undefined], ['fade 1000']],
            [[undefined, 0], ['end', 'first resolved']],
        ] as const) {
            const { state, log, clear } = setup();
            state.replace(DIFF);
            const first = clear(lengths[0], 'first');
            expect(state.clear(lengths[1])).toBe(first);
            await settle();
            expect(log).toEqual(wanted);
            state.dispose();
        }
    });

    it('薄れている間の clear は同じ Promise を返し、長さを変えない。0 ならそこでなしに戻る', async () => {
        const { state, log, clear } = setup();
        state.replace(DIFF);
        const first = clear(1000, 'first');
        await vi.advanceTimersByTimeAsync(400);
        expect(state.clear(5000)).toBe(first);
        await settle();
        expect(state.clear()).toBe(first);
        await vi.advanceTimersByTimeAsync(599);
        expect(log).toEqual(['fade 1000']);
        expect(state.clear(0)).toBe(first);
        expect(log).toEqual(['fade 1000']);
        await settle();
        expect(log).toEqual(['fade 1000', 'end faded', 'first resolved']);
        await vi.advanceTimersByTimeAsync(5000);
        expect(log).toEqual(['fade 1000', 'end faded', 'first resolved']);
    });

    it.each([
        ['新しい差分', OTHER],
        ['差分なし', null],
    ])('薄れている間にドキュメントが替わる (%s) と、薄れるのを打ち切り、Promise を解決し、終わりの処理は呼ばない', async (_name, next) => {
        const { state, log, clear, seen } = setup();
        state.replace(DIFF);
        clear(1000);
        await settle();
        state.dropRequest();
        state.replace(next);
        expect(seen()).toEqual({ shown: next, unread: next, isFading: false });
        await vi.advanceTimersByTimeAsync(5000);
        expect(log).toEqual(['fade 1000', 'clear resolved']);
        expect(state.shown).toBe(next);
    });

    it('頼まれた既読は、ドキュメントを替え始めると捨てて解決する。替え始めてから頼まれたものは、新しい差分に効く', async () => {
        const { state, log, clear, seen } = setup();
        state.replace(DIFF);
        clear(0, 'before');
        state.dropRequest();
        expect(seen()).toEqual({ shown: DIFF, unread: DIFF, isFading: false });
        clear(1000, 'during');
        state.replace(OTHER);
        expect(seen()).toEqual({ shown: OTHER, unread: null, isFading: true });
        await settle();
        expect(log).toEqual(['before resolved', 'fade 1000']);
        await vi.advanceTimersByTimeAsync(1000);
        expect(log).toEqual(['before resolved', 'fade 1000', 'end faded', 'during resolved']);
    });

    it('前の差分が薄れている間に替え始め、そこで頼まれた既読の Promise は、新しい差分が消えてから解決する', async () => {
        const { state, log, clear } = setup();
        state.replace(DIFF);
        const first = clear(1000, 'first');
        await settle();
        state.dropRequest();
        expect(state.clear(300)).toBe(first);
        state.replace(OTHER);
        await vi.advanceTimersByTimeAsync(299);
        expect(log).toEqual(['fade 1000', 'fade 300']);
        await vi.advanceTimersByTimeAsync(1);
        expect(log).toEqual(['fade 1000', 'fade 300', 'end faded', 'first resolved']);
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([false, true])('片付けると、Promise を解決し、タイマーを残さない (薄れ始めていた: %s)', async (isStarted) => {
        const { state, log, clear, seen } = setup();
        state.replace(DIFF);
        clear(1000);
        if (isStarted) await settle();
        log.length = 0;
        state.dispose();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(5000);
        expect(log).toEqual(['clear resolved']);
        expect(seen()).toEqual(NONE);
    });

    it.each([DIFF, null])('待たせた描き直しは最後の 1 つだけを、なしに戻ったあとに 1 度だけ呼ぶ', async (diff) => {
        const { state, log, clear } = setup();
        state.replace(diff);
        clear(1000);
        state.afterClear(() => log.push('redraw 1'));
        state.afterClear(() => log.push('redraw 2'));
        await vi.advanceTimersByTimeAsync(1000);
        expect(log.filter((line) => line !== 'clear resolved')).toEqual(diff === null ? ['redraw 2'] : ['fade 1000', 'end faded', 'redraw 2']);
        state.replace(OTHER);
        clear(0);
        await settle();
        expect(log.filter((line) => line.startsWith('redraw'))).toEqual(['redraw 2']);
    });

    it.each([
        ['ドキュメントが替わった', (state: DiffState) => (state.dropRequest(), state.replace(OTHER))],
        ['片付けた', (state: DiffState) => state.dispose()],
    ])('待たせた描き直しは、%s ら捨てる', async (_name, drop) => {
        const { state, log, clear } = setup();
        state.replace(DIFF);
        clear(1000);
        state.afterClear(() => log.push('redraw'));
        drop(state);
        await vi.advanceTimersByTimeAsync(5000);
        expect(log).toEqual(['clear resolved']);
    });

    it('終わりの処理の中でドキュメントが替わったら、待たせた描き直しも捨てる。Promise は解決する', async () => {
        const { state, log, clear } = setup({ end: () => (log.push('end'), state.replace(OTHER)) });
        state.replace(DIFF);
        clear(10);
        state.afterClear(() => log.push('redraw'));
        await vi.advanceTimersByTimeAsync(10);
        expect(log).toEqual(['fade 10', 'end', 'clear resolved']);
        expect(state.shown).toBe(OTHER);
    });

    it('終わりの処理が預けた知らせは、Promise を解決したあとに呼ぶ。知らせの中で替わった差分は残る', async () => {
        const { state, log, clear } = setup({
            end: (_faded, later) =>
                later(() => {
                    log.push('announce');
                    state.replace(OTHER);
                }),
        });
        state.replace(DIFF);
        clear(10);
        state.afterClear(() => log.push('redraw'));
        await vi.advanceTimersByTimeAsync(10);
        expect(log).toEqual(['fade 10', 'announce', 'clear resolved']);
        expect(state.shown).toBe(OTHER);
    });

    it('終わりの処理が例外を投げても、預けた知らせを 1 度だけ呼び、Promise を解決する。例外は microtask からそのまま外へ出る', async () => {
        const microtasks: Array<() => void> = [];
        vi.stubGlobal('queueMicrotask', (run: () => void) => void microtasks.push(run));
        const { state, log, clear, seen } = setup({
            end: (_faded, later) => {
                later(() => log.push('announce'));
                throw new Error('受け口の例外');
            },
        });
        state.replace(DIFF);
        const promise = clear(0);
        expect(microtasks).toHaveLength(1);
        expect(() => microtasks[0]?.()).toThrow('受け口の例外');
        await expect(promise).resolves.toBeUndefined();
        expect(log).toEqual(['announce', 'clear resolved']);
        expect(seen()).toEqual(NONE);
    });

    it('終わりの処理の中で新しい差分に替えて頼んだ既読は、その長さで薄れる', async () => {
        const { state, log, clear } = setup({
            end: () => {
                log.push('end');
                if (state.shown !== null || log.includes('fade 400')) return;
                state.replace(OTHER);
                void state.clear(400);
            },
        });
        state.replace(DIFF);
        clear(0);
        await settle();
        expect(log).toEqual(['end', 'fade 400', 'clear resolved']);
        await vi.advanceTimersByTimeAsync(400);
        expect(log).toEqual(['end', 'fade 400', 'clear resolved', 'end']);
        expect(state.isFading).toBe(false);
    });
});
