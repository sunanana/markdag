// 付け替えのドラッグで、離す前に結果を知らせる部品を、偽物の頁を相手に確かめる: 図の線の見た目をまとめて変える入口 (view)、
// 離したときの結果の読み取り (commands)、ポインタに付いてくる箱の行と置き場、相手が替わったときだけ計算すること、やめ方ごとの片付け (pointer)、
// マウスカーソルを動かさずに図だけが動いたとき (パン、ズーム、枝の開閉、文書の差し替え) に、知らせ (view) を受けてやり直すかやめること (pointer)。
// 文字の幅と折り返し、点滅、実際の色は、ブラウザのテストで見る
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { NodeTarget, OutlineNode, Rect } from '../src/core';
import { parseDocument } from '../src/core';
import { previewMove } from '../src/editor/commands';
import { PointerInput } from '../src/editor/pointer';
import type { MovePreview } from '../src/editor/ui/move-ghost';
import { MarkdagView } from '../src/view/view';
import { docOf, FakeElement, openFakeFrames, openFakePage } from './search-dom';

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('図の線の見た目をまとめて変える', () => {
    // 1 計画 ─ 2 設計 (子 3 画面、4 部品)、5 実装 (子 6 試験)、7 公開
    const DOC = docOf(
        [
            { parent: null, name: '計画' },
            { parent: 1, name: '設計' },
            { parent: 2, name: '画面' },
            { parent: 2, name: '部品' },
            { parent: 1, name: '実装' },
            { parent: 5, name: '試験' },
            { parent: 1, name: '公開' },
        ],
    );
    const RELATIONS = [
        { source: 3, target: 5, kind: 'depends' as const, origin: 'r1' },
        { source: 4, target: 5, kind: 'depends' as const, origin: 'r2' },
        { source: 2, target: 7, kind: 'chain' as const, origin: 'r3' },
        { source: 3, target: 7, kind: 'join' as const, origin: 'r4' },
        { source: 5, target: 7, kind: 'join' as const, origin: 'r4' },
    ];
    const ends = (...pairs: Array<[number, number]>) => pairs.map(([source, target]) => ({ source, target }));

    let root: FakeElement;
    let view: MarkdagView;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        openFakePage(DOC.read);
        // まとめた線の本数の字の大きさを測るときに読む
        vi.stubGlobal('getComputedStyle', () => ({ font: '' }));
        const frames = openFakeFrames();
        root = new FakeElement('DIV', 'markdag');
        view = new MarkdagView(root as unknown as HTMLElement);
        view.setDocument(DOC.parsed, { ...DOC.model, relations: RELATIONS }, false);
        frames.advance(50);
    });
    afterEach(() => view.destroy());

    const lines = (): FakeElement[] => root.querySelectorAll('path.mdag-edge');
    const look = (line: FakeElement) => [line.style.stroke, line.style.strokeDasharray || '', line.style.strokeLinecap || '', line.style.strokeWidth || '', line.hasAttribute('data-blink')];
    const looks = (): Array<[string | undefined, ...unknown[]]> => lines().map((line) => [line.dataset.key, ...look(line)]);
    const dotted = (): Array<string | undefined> => looks().flatMap(([key, ...rest]) => (JSON.stringify(rest) === JSON.stringify(['var(--markdag-diff-removed)', '0.1 5', 'round', '2', true]) ? [key] : [])).sort();
    const isAggregate = (key: string | undefined): boolean => key?.startsWith('aggregate:') ?? false;

    test('始点と終点の組に当たる線だけを変え、空の集まりで全部を元に戻す', () => {
        const before = looks();
        view.setRelationsLook(ends([3, 5], [2, 7]));
        expect(dotted()).toEqual(['chain:2>7', 'depends:3>5']);
        expect(looks().filter(([key]) => key !== 'chain:2>7' && key !== 'depends:3>5')).toEqual(before.filter(([key]) => key !== 'chain:2>7' && key !== 'depends:3>5'));
        view.setRelationsLook([]);
        expect(looks()).toEqual(before);
    });

    test('相手を替えると、前の線は元に戻る', () => {
        view.setRelationsLook(ends([3, 5]));
        view.setRelationsLook(ends([4, 5]));
        expect(dotted()).toEqual(['depends:4>5']);
    });

    test('枝を閉じて 1 本にまとまった線は、元の線が 1 本でも入っていれば変わる。開けば、入っている線だけに戻る', () => {
        view.setRelationsLook(ends([3, 5]));
        view.setFolded([2]);
        expect(dotted()).toEqual(['depends:2>5']);
        view.setFolded([]);
        expect(dotted()).toEqual(['depends:3>5']);
        view.setRelationsLook([]);
        expect(dotted()).toEqual([]);
    });

    test('合流の集約点から先の 1 本は、そこへ入る線の全部が入っているときだけ変わり、太さも元に戻る', () => {
        const before = looks();
        expect(before.filter(([key]) => isAggregate(key))).toHaveLength(1);
        view.setRelationsLook(ends([3, 7]));
        expect(dotted()).toEqual(['join:3>7']);
        view.setRelationsLook(ends([3, 7], [5, 7]));
        expect(dotted().filter(isAggregate)).toHaveLength(1);
        expect(dotted().filter((key) => !isAggregate(key))).toEqual(['join:3>7', 'join:5>7']);
        view.setRelationsLook([]);
        expect(looks()).toEqual(before);
    });

    test('ツリーの線は、同じ組でも変えない', () => {
        view.setRelationsLook(ends([1, 2], [5, 6]));
        expect(dotted()).toEqual([]);
    });

    test('線の要素をそろえ直すのは、本数によらず 1 回。変えていないときに空の集まりを渡しても、そろえ直さない', () => {
        const sync = vi.spyOn(view as unknown as { syncEdgeElements(): void }, 'syncEdgeElements');
        view.setRelationsLook([]);
        expect(sync).toHaveBeenCalledTimes(0);
        view.setRelationsLook(ends([3, 5], [4, 5], [2, 7]));
        expect(sync).toHaveBeenCalledTimes(1);
        view.setRelationsLook([]);
        expect(sync).toHaveBeenCalledTimes(2);
    });

    test('ドキュメントを差し替えると消える', () => {
        const before = looks();
        view.setRelationsLook(ends([3, 5]));
        view.setDocument(DOC.parsed, { ...DOC.model, relations: RELATIONS }, false);
        expect(looks()).toEqual(before);
    });
});

describe('図が動いたことの知らせ', () => {
    // 1 根 ─ 2 枝 (子 3)、4 葉
    const DOC = docOf([
        { parent: null, name: '根' },
        { parent: 1, name: '枝' },
        { parent: 2, name: '子' },
        { parent: 1, name: '葉' },
    ]);
    let view: MarkdagView;
    let frames: ReturnType<typeof openFakeFrames>;
    let heard: number;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        openFakePage(DOC.read);
        frames = openFakeFrames();
        view = new MarkdagView(new FakeElement('DIV', 'markdag') as unknown as HTMLElement);
        view.setDocument(DOC.parsed, DOC.model, false);
        frames.advance(50);
        heard = 0;
        view.setMoveListener(() => {
            heard += 1;
        });
    });
    afterEach(() => view.destroy());

    test('重ねた要素がなくても、パン、ズーム、枝の開閉、文書の差し替えで知らせる', () => {
        const before = heard;
        view.panBy(10, 0);
        expect(heard).toBeGreaterThan(before);
        const panned = heard;
        view.zoomBy(0.5, { x: 100, y: 100 });
        expect(heard).toBeGreaterThan(panned);
        const zoomed = heard;
        view.setFolded([2]);
        expect(heard).toBeGreaterThan(zoomed);
        const folded = heard;
        view.setDocument(DOC.parsed, DOC.model, false);
        expect(heard).toBeGreaterThan(folded);
    });

    test('重ねた要素がなくても、図の領域の大きさだけが変わったときも知らせる', () => {
        const observed: Array<{ run: () => void; targets: unknown[] }> = [];
        vi.stubGlobal(
            'ResizeObserver',
            class {
                private readonly targets: unknown[] = [];
                constructor(run: () => void) {
                    observed.push({ run, targets: this.targets });
                }
                observe(target: unknown): void {
                    this.targets.push(target);
                }
                unobserve(): void {}
                disconnect(): void {}
            },
        );
        const root = new FakeElement('DIV', 'markdag');
        const resized = new MarkdagView(root as unknown as HTMLElement);
        resized.setDocument(DOC.parsed, DOC.model, false);
        frames.advance(50);
        const told = vi.fn();
        resized.setMoveListener(told);
        expect((resized as unknown as { overlays: unknown[] }).overlays).toHaveLength(0);
        for (const { run, targets } of observed) if (targets.includes(root.querySelector('.mdag-viewport'))) run();
        expect(told).toHaveBeenCalledTimes(1);
        resized.destroy();
    });

    test('受け取った文書の数は、差し替えの知らせの中でもう増えている。ほかの動きでは増えない', () => {
        const [{ documentCount }, seen] = [view, new Set<number>()];
        view.setMoveListener(() => void seen.add(view.documentCount));
        view.panBy(10, 0);
        view.setFolded([2]);
        expect([...seen]).toEqual([documentCount]);
        seen.clear();
        view.setDocument(DOC.parsed, DOC.model, false);
        expect([...seen]).toEqual([documentCount + 1]);
    });

    test('外したあとと、図を片付けたあとは知らせない', () => {
        view.setMoveListener(null);
        view.panBy(10, 0);
        expect(heard).toBe(0);
        view.setMoveListener(() => {
            heard += 1;
        });
        view.destroy();
        expect(heard).toBe(0);
    });
});

describe('離したときの結果', () => {
    const FLOW = '---\nmarkdag:\n    relations:\n        chain: 企画 --> 設計 --> 実装 --> 公開\n---\n\n- 企画\n- 設計\n- 実装\n- 公開\n';
    const node = (source: string, name: string): NodeTarget => {
        const found = parseDocument(source).nodes.find(({ refText }) => refText === name);
        if (!found) throw new Error(`ノードがない: ${name}`);
        return { id: found.id, refText: found.refText };
    };
    const names = (lines: MovePreview['removed']): string[] => lines.map(({ source, target }) => `${source.refText} --> ${target.refText}`);
    const preview = (source: string, from: string, to: string): MovePreview | null => previewMove(source, node(source, from), node(source, to));

    test('消える線とつなぐ線を、移す先の名前と一緒に返す', () => {
        const found = preview(FLOW, '設計', '実装');
        expect(found?.parent).toBe('実装');
        expect(names(found?.removed ?? [])).toEqual(['企画 --> 設計', '設計 --> 実装']);
        expect(names(found?.joined ?? [])).toEqual(['企画 --> 実装']);
    });

    test('消える線がなければ、どちらも空', () => {
        expect(preview('- a\n- b\n', 'a', 'b')).toEqual({ parent: 'b', removed: [], joined: [] });
        const added = '---\nmarkdag:\n    relations:\n        depends: P/* --> T\n---\n\n- P\n    - A\n- X\n- T\n';
        expect(preview(added, 'X', 'P')).toEqual({ parent: 'P', removed: [], joined: [] });
    });

    test('断られるか何も変わらない組み合わせ、図と合わない原文では null', () => {
        expect(preview('- a\n    - b\n', 'a', 'b')).toBeNull();
        const same = '# r\n\n- a\n- b\n';
        expect(preview(same, 'a', 'r')).toBeNull();
        const written = '---\nmarkdag:\n    relations:\n        chain: [\n            a --> b, # メモ\n        ]\n---\n\n- a\n- b\n';
        expect(preview(written, 'a', 'b')).toBeNull();
        expect(previewMove('- a\n- b\n', { id: 9, refText: 'x' }, { id: 2, refText: 'a' })).toBeNull();
    });
});

describe('付け替えのドラッグ', () => {
    const AREA = { width: 800, height: 600 };
    // 2 設計、3 実装、4 公開 が、100 の間を空けて横に並ぶ
    const rowAt = (y: number): Map<number, Rect> => new Map([2, 3, 4].map((id, index) => [id, { x: 100 + 200 * index, y, width: 60, height: 20 }]));
    const target = (id: number, refText: string): NodeTarget => ({ id, refText });
    const line = (source: string, to: string) => ({ kind: 'chain' as const, source: target(0, source), target: target(0, to) });
    const NONE: MovePreview = { parent: '実装', removed: [], joined: [] };

    class FakeShadowRoot extends EventTarget {
        // outer は、host のいる木 (ページか、外側の ShadowRoot)
        constructor(outer: EventTarget) {
            super();
            this.host = { getRootNode: () => outer };
        }
        readonly host: { getRootNode(): EventTarget };
    }

    let layer: FakeElement;
    let page: EventTarget;
    let input: PointerInput;
    let area: { width: number; height: number };
    let result: MovePreview | null;
    let source: NodeTarget;
    let documents: number;
    let rects: Map<number, Rect>;
    // 知らせの記録 (枠の相手、計算した相手、離した所)
    let told: string[];
    // 図の見た目を替える頼みの中で起きること
    let nested: () => void;
    // 押したことを知らせる中で起きること
    let pressed: () => void;
    let isEditing: boolean;

    beforeEach(() => {
        const { document } = openFakePage(() => new FakeElement() as never);
        // 箱の大きさは行の数と字の数で決める (1 行 18px、1 字 12px、幅は 240px まで)
        const create = document.createElement.bind(document);
        document.createElement = (name) => {
            const element = create(name);
            if (element instanceof FakeElement) {
                Object.defineProperties(element, {
                    offsetHeight: { get: () => (element.className === 'mdag-editor-ghost' ? 6 + 18 * element.children.length : 0) },
                    offsetWidth: { get: () => Math.min(240, area.width, 18 + 12 * Math.max(0, ...element.children.map((row) => row.textContent.length))) },
                });
            }
            return element;
        };
        page = new EventTarget();
        vi.stubGlobal('window', page);
        layer = new FakeElement('DIV', 'mdag-editor');
        vi.stubGlobal('ShadowRoot', FakeShadowRoot);
        Object.assign(layer, { getRootNode: () => page });
        area = AREA;
        result = NONE;
        source = target(2, '設計');
        rects = rowAt(100);
        documents = 1;
        told = [];
        nested = () => undefined;
        pressed = () => undefined;
        isEditing = true;
        const unused = (): never => {
            throw new Error('使わない');
        };
        input = new PointerInput(
            layer as unknown as HTMLElement,
            {
                editing: () => isEditing,
                selectDrag: () => true,
                takesBlankClick: () => false,
                pressNode: () => pressed(),
                boxNodes: unused,
                clickBlank: unused,
                toFigure: (x, y) => ({ x, y }),
                figureSize: () => area,
                nodeRects: () => rects,
                linkDraft: (sources, end) => {
                    told.push(`線 ${sources.join()} → ${'node' in end ? `ノード ${end.node}` : `${end.x},${end.y}`}`);
                    return { paths: sources.map(() => 'M0,0'), end: { x: 0, y: 0 }, scale: 1 };
                },
                documentCount: () => documents,
                isShown: (id) => rects.has(id),
                moveSource: () => source,
                canDropOn: (_source, id) => id !== source.id,
                showDropTarget: (id) => {
                    told.push(`枠 ${id}`);
                    nested();
                },
                previewMove: (_source, id) => {
                    told.push(`計算 ${id}`);
                    nested();
                    return result;
                },
                dropNode: (_source, id) => void told.push(`離した ${id}`),
                clickEdge: unused,
                linkTo: (_sources, id) => void told.push(`引いた ${id}`),
            },
            new AbortController().signal,
        );
    });

    const pointer = (type: string, x: number, y: number) => Object.assign(new Event(type), { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'mouse' });
    const press = (): void => input.hooks.onNodePointerDown?.({ id: 2 } as OutlineNode, pointer('pointerdown', 130, 110) as unknown as PointerEvent);
    const moveTo = (x: number, y: number): void => void page.dispatchEvent(pointer('pointermove', x, y));
    const release = (x: number, y: number): void => void page.dispatchEvent(pointer('pointerup', x, y));
    const box = (): FakeElement | null => layer.querySelector('.mdag-editor-ghost');
    const rows = (): string[] | undefined => box()?.children.map((row) => row.textContent);
    const place = () => [box()?.style.left, box()?.style.top];
    const taken = (): string[] => told.splice(0);

    test('相手が替わったときだけ計算する。同じノードの上で動かすだけでは計算しない', () => {
        press();
        moveTo(132, 110);
        expect([taken(), box()]).toEqual([[], null]);
        moveTo(200, 110);
        expect(taken()).toEqual([]);
        for (const x of [310, 320, 330]) moveTo(x, 110);
        expect(taken()).toEqual(['枠 3', '計算 3']);
        moveTo(510, 110);
        expect(taken()).toEqual(['枠 4', '計算 4']);
        moveTo(130, 110);
        expect(taken()).toEqual(['枠 null']);
        moveTo(310, 110);
        expect(taken()).toEqual(['枠 3', '計算 3']);
    });

    test('箱の行: 相手がなければ名前だけ、相手の上では、どうなるか、消える線、つなぐ線を続ける', () => {
        press();
        moveTo(200, 110);
        expect(rows()).toEqual(['設計']);
        moveTo(310, 110);
        expect(rows()).toEqual(['設計', '「実装」の子にする']);
        result = { ...NONE, removed: [line('設計', '実装')] };
        moveTo(510, 110);
        expect(rows()).toEqual(['設計', '「実装」の子にする', '線「設計 --> 実装」は消える']);
        result = { ...NONE, removed: [line('企画', '設計'), line('設計', '実装')], joined: [line('企画', '実装')] };
        moveTo(310, 110);
        expect(rows()).toEqual(['設計', '「実装」の子にする', '線「企画 --> 設計」は消える', '線「設計 --> 実装」は消える', '「企画 --> 実装」をつなぐ']);
        moveTo(200, 110);
        expect(rows()).toEqual(['設計']);
    });

    test('箱の行: 3 本以上は数、断られる相手では名前だけ、名前のないノードは「ここへ移す」と番号', () => {
        press();
        result = { ...NONE, removed: ['a', 'b', 'c'].map((name) => line('設計', name)), joined: ['a', 'b', 'c'].map((name) => line(name, '実装')) };
        moveTo(310, 110);
        expect(rows()).toEqual(['設計', '「実装」の子にする', '線 3 本は消える', '線 3 本をつなぐ']);
        result = null;
        moveTo(510, 110);
        expect(rows()).toEqual(['設計']);
        result = { parent: '', removed: [{ kind: 'depends', source: target(7, ''), target: target(3, '実装') }], joined: [line('a', '実装'), line('b', '実装')] };
        moveTo(310, 110);
        expect(rows()).toEqual(['設計', 'ここへ移す', '線「#7 --> 実装」は消える', '「a --> 実装」「b --> 実装」をつなぐ']);
    });

    test('消える線の行だけに、色を付ける目印がある', () => {
        press();
        result = { ...NONE, removed: [line('設計', '実装')], joined: [line('企画', '実装')] };
        moveTo(310, 110);
        expect(box()?.children.map((row) => row.dataset.row)).toEqual(['node', 'parent', 'removed', 'joined']);
    });

    test('箱は、図の領域の右と下で切れないように内側へ寄せる。図の領域の大きさが替わったら測り直す', () => {
        press();
        moveTo(200, 110);
        expect(place()).toEqual(['214px', '122px']);
        moveTo(790, 590);
        expect(place()).toEqual([`${800 - 43}px`, `${600 - 24}px`]);
        result = { ...NONE, removed: [line('設計', '実装')] };
        moveTo(310, 110);
        area = { width: 340, height: 140 };
        moveTo(320, 110);
        expect(place()).toEqual([`${340 - 211}px`, `${140 - 60}px`]);
        area = { width: 325, height: 130 };
        moveTo(322, 110);
        expect(place()).toEqual([`${325 - 211}px`, `${130 - 60}px`]);
    });

    test('図の領域より高くなるときは、名前と移す先を 1 行にまとめ、それでも入らなければ下をそろえて線の行を残す', () => {
        // 相手を図の領域の上の端に置き、箱が下にはみ出すようにする
        rects = rowAt(0);
        press();
        result = { ...NONE, removed: [line('企画', '設計'), line('設計', '実装')], joined: [line('企画', '実装')] };
        const lines = ['線「企画 --> 設計」は消える', '線「設計 --> 実装」は消える', '「企画 --> 実装」をつなぐ'];
        const shownAt = (height: number) => {
            area = { width: 800, height };
            moveTo(310, 10);
            return [rows(), place()[1]];
        };
        const all = ['設計', '「実装」の子にする', ...lines];
        const packed = ['「設計」を「実装」の子にする', ...lines];
        expect(shownAt(600)).toEqual([all, '22px']);
        expect(shownAt(96)).toEqual([all, '0px']);
        expect(shownAt(95)).toEqual([packed, `${95 - 78}px`]);
        expect(shownAt(60)).toEqual([packed, `${60 - 78}px`]);
        expect(shownAt(600)).toEqual([all, '22px']);
    });

    test('まとめた 1 行の、名前のない相手と、名前のないノード', () => {
        rects = rowAt(0);
        source = target(2, '');
        press();
        area = { width: 800, height: 50 };
        result = { parent: '', removed: [line('設計', '実装')], joined: [] };
        moveTo(310, 10);
        expect(rows()).toEqual(['名前のないノードをここへ移す', '線「設計 --> 実装」は消える']);
    });

    test('名前のないノードを動かすときの 1 行目', () => {
        source = target(2, '');
        press();
        moveTo(200, 110);
        expect(rows()).toEqual(['名前のないノード']);
    });

    test('図の左と上の外へ出しても切れない。図の領域より高い箱は、左上の外でも下をそろえる', () => {
        press();
        moveTo(-100, 110);
        expect(place()).toEqual(['0px', '122px']);
        moveTo(200, -50);
        expect(place()).toEqual(['214px', '0px']);
        moveTo(-100, -50);
        expect(place()).toEqual(['0px', '0px']);
        area = { width: 800, height: 20 };
        moveTo(-100, -51);
        expect(place()).toEqual(['0px', `${20 - 24}px`]);
    });

    test('押したことを知らせる中で閲覧に替わったら、付け替えを始めない', () => {
        pressed = () => {
            isEditing = false;
            input.cancel();
        };
        press();
        expect(input.dragging).toBe(false);
        moveTo(310, 110);
        release(310, 110);
        expect([taken(), box()]).toEqual([[], null]);
    });

    test('押したことを知らせる中で文書が替わっただけなら、付け替えは新しい文書で始まる', () => {
        pressed = () => {
            documents += 1;
            input.figureMoved();
        };
        press();
        moveTo(310, 110);
        expect(taken()).toEqual(['枠 3', '計算 3']);
    });

    test.each([
        ['付け替え', press, '離した 3'],
        ['線を引く', () => input.beginLink(pointer('pointerdown', 130, 110) as unknown as PointerEvent, [target(2, '設計')]), '引いた 3'],
    ])('%s: 離して枠と点線を外したことで文書が替わったら、離した所を知らせない', (_name, begin, told_) => {
        for (const changes of [false, true]) {
            begin();
            moveTo(310, 110);
            taken();
            nested = () => {
                if (changes) documents += 1;
            };
            release(310, 110);
            expect(taken()).toEqual(changes ? ['枠 null'] : ['枠 null', told_]);
        }
    });

    test('ドラッグの間だけ、ページのスクロールで絵を合わせ直す。矩形選択では何もしない', () => {
        const scrolled = (dx: number): void => {
            rects = new Map([...rects].map(([id, rect]) => [id, { ...rect, x: rect.x + dx }]));
            page.dispatchEvent(new Event('scroll'));
        };
        press();
        moveTo(200, 110);
        taken();
        scrolled(-110);
        expect([taken(), rows()]).toEqual([['枠 3', '計算 3'], ['設計', '「実装」の子にする']]);
        scrolled(110);
        expect([taken(), rows()]).toEqual([['枠 null'], ['設計']]);
        input.cancel();
        scrolled(-110);
        expect([taken(), box()]).toEqual([[], null]);
    });

    test.each([
        ['付け替え', press, '離した'],
        ['線を引く', () => input.beginLink(pointer('pointerdown', 130, 110) as unknown as PointerEvent, [target(2, '設計')]), '引いた'],
    ])('%s: 何も届かないまま図の位置だけがずれたとき、その場で離せば枠を付けていた相手に、動いて離せばそこにいるノードに当たる', (_name, begin, told_) => {
        for (const [x, id] of [[310, 3], [311, 4]] as const) {
            rects = rowAt(100);
            begin();
            moveTo(310, 110);
            rects = new Map([...rects].map(([each, rect]) => [each, { ...rect, x: rect.x - 200 }]));
            release(x, 110);
            expect(taken().at(-1)).toBe(`${told_} ${id}`);
        }
    });

    test('図が Shadow DOM の中にあれば、外側のものも含めて、どの ShadowRoot のスクロールでも絵を合わせ直す。やめたあとは受けない', () => {
        const outer = new FakeShadowRoot(page);
        const inner = new FakeShadowRoot(outer);
        Object.assign(layer, { getRootNode: () => inner });
        for (const tree of [inner, outer]) {
            rects = rowAt(100);
            press();
            moveTo(200, 110);
            taken();
            rects = new Map([...rects].map(([id, rect]) => [id, { ...rect, x: rect.x - 110 }]));
            tree.dispatchEvent(new Event('scroll'));
            expect([taken(), rows()]).toEqual([['枠 3', '計算 3'], ['設計', '「実装」の子にする']]);
            input.cancel();
            taken();
            tree.dispatchEvent(new Event('scroll'));
            expect([taken(), box()]).toEqual([[], null]);
        }
    });

    test.each<[string, () => void]>([
        ['Esc', () => void input.cancelDrag()],
        ['pointercancel', () => void page.dispatchEvent(pointer('pointercancel', 310, 110))],
        ['フォーカスが外れる', () => void page.dispatchEvent(new Event('blur'))],
        ['閲覧への切り替え', () => input.cancel()],
        ['離す', () => release(310, 110)],
    ])('%s で終わると、箱を消し、「相手なし」を 1 回だけ知らせる', (name, end) => {
        press();
        moveTo(310, 110);
        taken();
        end();
        expect(taken()).toEqual(name === '離す' ? ['枠 null', '離した 3'] : ['枠 null']);
        expect(box()).toBeNull();
        moveTo(510, 110);
        release(510, 110);
        expect(taken()).toEqual([]);
    });

    describe('マウスカーソルを動かさずに図だけが動いたとき', () => {
        const pressLink = (...ids: number[]): void => input.beginLink(pointer('pointerdown', 130, 110) as unknown as PointerEvent, ids.map((id) => target(id, `${id}`)));
        const shifted = (dx: number): Map<number, Rect> => new Map([...rects].map(([id, rect]) => [id, { ...rect, x: rect.x + dx }]));
        const without = (...ids: number[]): Map<number, Rect> => new Map([...rects].filter(([id]) => !ids.includes(id)));
        // 図を動かして知らせる
        const figure = (next: Map<number, Rect>): void => {
            rects = next;
            input.figureMoved();
        };

        test('矩形選択は何もしない。文書が替わっても続ける', () => {
            input.hooks.onCanvasPointerDown?.(pointer('pointerdown', 10, 10) as unknown as PointerEvent, { kind: 'blank' });
            moveTo(50, 60);
            const marquee = (): unknown[] => layer.querySelectorAll('.mdag-editor-marquee').map(({ style }) => [style.left, style.top, style.width, style.height]);
            expect(marquee()).toEqual([['10px', '10px', '40px', '50px']]);
            documents += 1;
            figure(shifted(30));
            expect(marquee()).toEqual([['10px', '10px', '40px', '50px']]);
            expect(input.marqueeing).toBe(true);
        });

        test.each([
            ['付け替え', press],
            ['線を引く', () => pressLink(2)],
        ])('%s: 文書が替わったらやめる。描いている途中の図には何も頼まない', (_name, begin) => {
            begin();
            moveTo(310, 110);
            taken();
            documents += 1;
            input.figureMoved();
            expect(taken()).toEqual([]);
            expect(layer.children).toEqual([]);
            expect(input.dragging).toBe(false);
            moveTo(510, 110);
            release(510, 110);
            expect(taken()).toEqual([]);
        });

        test.each([
            ['付け替え', press, []],
            ['線を引く', () => pressLink(2), []],
            ['合流させる (始点の 1 つだけが隠れる)', () => pressLink(3, 2), [3]],
        ])('%s: 始点が閉じた枝の中に入ったらやめ、枠と点線を元に戻す', (_name, begin, extra) => {
            begin();
            moveTo(510, 110);
            taken();
            figure(without(2));
            expect([taken(), layer.children, input.dragging, extra.every((id) => rects.has(id))]).toEqual([['枠 null'], [], false, true]);
            release(510, 110);
            expect(taken()).toEqual([]);
        });

        test.each([
            ['付け替え', press],
            ['線を引く', () => pressLink(2)],
        ])('%s: 押してから 4px 動かす前でも、文書が替わるか始点が隠れたらやめる。そのほかでは何もしない', (_name, begin) => {
            const ends: Array<() => void> = [
                () => {
                    documents += 1;
                    input.figureMoved();
                },
                () => figure(without(2)),
            ];
            for (const end of ends) {
                rects = rowAt(100);
                begin();
                figure(shifted(-180));
                expect([taken(), layer.children, input.dragging]).toEqual([[], [], true]);
                end();
                expect(input.dragging).toBe(false);
                moveTo(310, 110);
                release(310, 110);
                expect(taken()).toEqual([]);
            }
        });

        test('付け替え: 同じ位置のまま、ポインタの下のノードが替わったら、枠、箱の行、点線を替える', () => {
            press();
            moveTo(310, 110);
            expect(taken()).toEqual(['枠 3', '計算 3']);
            input.figureMoved();
            expect(taken()).toEqual([]);
            result = { ...NONE, parent: '公開', removed: [line('設計', '公開')] };
            figure(shifted(-200));
            expect(taken()).toEqual(['枠 4', '計算 4']);
            expect(rows()).toEqual(['設計', '「公開」の子にする', '線「設計 --> 公開」は消える']);
            figure(shifted(-200));
            expect([taken(), rows()]).toEqual([['枠 null'], ['設計']]);
            figure(rowAt(100));
            release(310, 110);
            expect(taken()).toEqual(['枠 3', '計算 3', '枠 null', '離した 3']);
        });

        test('線を引く: 同じ位置のまま線を引き直し、ポインタの下のノードが替わったら、枠と線の行き先を替える', () => {
            pressLink(2);
            moveTo(310, 110);
            expect(taken()).toEqual(['線 2 → ノード 3', '枠 3']);
            input.figureMoved();
            expect(taken()).toEqual(['線 2 → ノード 3']);
            figure(shifted(-200));
            expect(taken()).toEqual(['線 2 → ノード 4', '枠 4']);
            figure(shifted(-100));
            expect(taken()).toEqual(['線 2 → 310,110', '枠 null']);
        });

        test('図の領域が狭まったら、箱を内側へ寄せ直す', () => {
            press();
            moveTo(310, 110);
            area = { width: 400, height: 600 };
            input.figureMoved();
            expect(place()).toEqual([`${400 - 127}px`, '122px']);
        });

        test('やり直しの中で図の見た目が替わり、同じ知らせが入れ子に来ても、計算は 1 回で止まる', () => {
            press();
            moveTo(200, 110);
            taken();
            nested = () => input.figureMoved();
            figure(shifted(-100));
            expect(taken()).toEqual(['枠 3', '計算 3']);
            expect(rows()).toEqual(['設計', '「実装」の子にする']);
        });

        test('ドラッグしていないときは何もしない', () => {
            input.figureMoved();
            expect([taken(), layer.children]).toEqual([[], []]);
        });
    });
});
