// 図の側が、図の中の検索のために持つ動きを、描いた図を相手に確かめる: 一致へ移るときに表示位置を動かして見せる所、
// 重ね置きが矩形 (検索バー) をよける置き方、選んだノードを薄くしない所。
// 期待は要件から導く: 枝の開閉を伴わない移動は 0.25 秒で動いて着く。使う人かアプリが表示位置を変えたら、そこで止まる。
// よける矩形に重なる置き場は、その左へずらし、左に入らなければ次の置き場、どれも重なれば最後の置き場。
// 頁は偽物で、文字の大きさと配置の見た目は持たない。時計とコマも偽物なので、実時間は待たない。
// 途中のなめらかさ、画面の上での重なりの見え方、使う人がドラッグでパンしたときは、ブラウザで動かして見る
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rect } from '../src/layout/layout';
import { searchPortOf, type SearchMarks, type SearchPort, type Travel } from '../src/view/search-port';
import { MarkdagView, type OverlayAnchor, type ViewTransform } from '../src/view/view';
import { docOf, FakeElement, fire, openFakeFrames, openFakePage, type FakeFrames } from './search-dom';

// 1 計画 ┬ 2 決済の画面
//        ├ 3 開発 ─ 4 決済の契約
//        ├ 5 在庫
//        └ 6 決済の記録。5 と 6 は枠 pay のメンバー
const DOC = docOf(
    [
        { parent: null, name: '計画' },
        { parent: 1, name: '決済の画面', details: '決済の控え' },
        { parent: 1, name: '開発' },
        { parent: 3, name: '決済の契約' },
        { parent: 1, name: '在庫', details: '棚卸し' },
        { parent: 1, name: '決済の記録' },
    ],
    [{ id: 'pay', members: [5, 6] }],
);

let frames: FakeFrames;
let root: FakeElement;
let view: MarkdagView;
let port: SearchPort;
// 外へ知らせた表示位置
let told: Array<{ at: ViewTransform; byUser: boolean }>;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    openFakePage(DOC.read);
    frames = openFakeFrames();
    root = new FakeElement('DIV', 'markdag');
    told = [];
    view = new MarkdagView(root as unknown as HTMLElement, { onTransform: (at, byUser) => void told.push({ at, byUser }) });
    view.setDocument(DOC.parsed, DOC.model, false);
    const found = searchPortOf(view);
    if (!found) throw new Error('図に検索の口がない');
    port = found;
    // 描いた直後に図が予約したコマを済ませ、あとの数に混ぜない
    frames.advance(50);
    told = [];
});

afterEach(() => {
    view.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('一致へ移るときに、表示位置を 0.25 秒で動かして見せる', () => {
    const START: ViewTransform = { x: 100, y: 50, k: 1 };
    const GOAL: ViewTransform = { x: -300, y: 250, k: 1 };
    const LATER: ViewTransform = { x: 500, y: -350, k: 1 };

    beforeEach(() => {
        view.setTransform(START);
        told = [];
    });

    const travel = (change: Partial<Travel>): boolean =>
        port.travel({ folded: new Set(view.getFolded()), popover: 'keep', hold: null, zoom: null, fitPopover: null, place: null, animate: true, quiet: false, ...change });
    const goTo = (goal: ViewTransform, change: Partial<Travel> = {}): boolean => travel({ place: () => goal, ...change });
    const at = (): ViewTransform => view.getTransform();
    // from から to までの、どこまで進んだか (0〜1)
    const passed = (from: ViewTransform, to: ViewTransform, { x }: ViewTransform = at()): number => (x - from.x) / (to.x - from.x);
    // 動き終えるまでの、コマごとの表示位置
    function watch(ms = 400): ViewTransform[] {
        const seen: ViewTransform[] = [];
        for (let spent = 0; spent < ms; spent += 10) {
            frames.advance(10);
            seen.push(at());
        }
        return seen;
    }

    it('押したときは前の位置のまま、途中の位置を見せながら、0.25 秒でちょうど着く。着いたあとはコマを頼まない', () => {
        goTo(GOAL);
        expect(at()).toEqual(START);
        frames.advance(240);
        expect(passed(START, GOAL)).toBeGreaterThan(0.9);
        expect(passed(START, GOAL)).toBeLessThan(1);
        frames.advance(10);
        expect(at()).toEqual(GOAL);
        const { asked } = frames;
        frames.advance(500);
        expect([at(), frames.pending, frames.asked]).toEqual([GOAL, 0, asked]);
    });

    it('行き先へまっすぐ、戻らずに進み、初めが速く、着く前にゆるやかになる (U106)', () => {
        goTo(GOAL);
        const seen = watch(250);
        const steps = seen.map((place) => passed(START, GOAL, place));
        expect(new Set(steps).size).toBe(25);
        const moved = steps.map((value, index) => value - (steps[index - 1] ?? 0));
        moved.forEach((step, index) => {
            expect(step, `${index} コマ目`).toBeGreaterThan(0);
            if (index > 0) expect(step, `${index} コマ目`).toBeLessThan(moved[index - 1] as number);
        });
        for (const { x, y } of seen) expect((y - START.y) / (GOAL.y - START.y)).toBeCloseTo((x - START.x) / (GOAL.x - START.x), 10);
    });

    it('拡大を伴うときも 0.25 秒で動き、位置と倍率は同じ割合で変わる (U97)', () => {
        const small: ViewTransform = { x: 100, y: 50, k: 0.25 };
        view.setTransform(small);
        travel({ zoom: () => ({ x: 40, y: 20, k: 1 }), place: () => GOAL });
        const seen = watch(250);
        expect(seen.at(-1)).toEqual(GOAL);
        for (const { x, k } of seen) expect((k - 0.25) / 0.75).toBeCloseTo((x - small.x) / (GOAL.x - small.x), 10);
        expect(seen[5]?.k).toBeGreaterThan(0.25);
        expect(seen[5]?.k).toBeLessThan(1);
    });

    it('画面に出た表示位置だけを、図が動かしたものとして毎コマ知らせる。測るために一度当てた行き先は知らせない (U110)', () => {
        goTo(GOAL, { zoom: () => ({ x: 7, y: 7, k: 1.5 }) });
        expect(told).toEqual([]);
        const seen = watch(250);
        expect(told).toEqual(seen.map((place) => ({ at: place, byUser: false })));
    });

    it('途中で次へ移ると、その途中の位置から向かい、行き先は前の移動が終わった形から測る (U98)', () => {
        goTo(GOAL);
        frames.advance(100);
        const middle = at();
        let measured: ViewTransform | null = null;
        travel({
            place: () => {
                measured = at();
                return LATER;
            },
        });
        expect(measured).toEqual(GOAL);
        expect(at()).toEqual(middle);
        expect(told.map((item) => item.at)).not.toContainEqual(GOAL);
        frames.advance(240);
        expect(passed(middle, LATER)).toBeGreaterThan(0.9);
        expect(at()).not.toEqual(LATER);
        frames.advance(10);
        expect(at()).toEqual(LATER);
    });

    it('続けて押しても、頼まれるコマは 1 つずつで、着く所は 1 回ずつ待ったときと同じ', () => {
        const right = (): boolean => travel({ place: () => ({ ...at(), x: at().x - 100 }) });
        for (let count = 0; count < 5; count++) {
            right();
            expect(frames.pending).toBe(1);
            frames.advance(30);
        }
        frames.advance(250);
        expect(at()).toEqual({ ...START, x: START.x - 500 });
    });

    describe('途中で表示位置が変わると、そこで止まり、行き先へは行かない (U99)', () => {
        const wheel = (deltaY: number): void => {
            const [viewport] = root.querySelectorAll('.mdag-viewport');
            fire(viewport as FakeElement, 'wheel', { clientX: 300, clientY: 200, deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, button: 0, view: globalThis });
        };

        it.each<[string, () => void, boolean]>([
            ['使う人がホイールでズームした', () => wheel(-120), true],
            ['アプリが setTransform で置いた', () => view.setTransform({ x: 11, y: 22, k: 0.9 }), false],
            ['アプリが panBy で動かした', () => view.panBy(30, 40), false],
            ['アプリが zoomBy で拡大した', () => view.zoomBy(1.2, { x: 100, y: 100 }), false],
            ['アプリが focusNode で置いた', () => view.focusNode(5, 1), false],
            ['アプリが fit で全体を収めた', () => view.fit(), false],
        ])('%s', (_name, act, byUser) => {
            goTo(GOAL);
            frames.advance(100);
            const middle = at();
            act();
            const left = at();
            expect(left).not.toEqual(middle);
            expect(told.at(-1)).toEqual({ at: left, byUser });
            expect(frames.pending).toBe(0);
            frames.advance(500);
            expect(at()).toEqual(left);
        });

        it('知らされた値をそのまま返すアプリでは、止まらずに着く', () => {
            let returning = false;
            view.addHooks({
                onTransform: (place) => {
                    if (returning) return;
                    returning = true;
                    view.setTransform(place);
                    returning = false;
                },
            });
            goTo(GOAL);
            frames.advance(250);
            expect(at()).toEqual(GOAL);
        });

        it('アプリが、知らせを受けた中で表示位置を変えても止まる', () => {
            const hold: ViewTransform = { x: 5, y: 5, k: 1 };
            let count = 0;
            view.addHooks({
                onTransform: () => {
                    count += 1;
                    if (count === 3) view.setTransform(hold);
                },
            });
            goTo(GOAL);
            frames.advance(500);
            expect([at(), frames.pending]).toEqual([hold, 0]);
        });
    });

    it('動きを切ってあるときは、途中を見せずに切り替え、1 回だけ知らせる (U101)', () => {
        for (const [name, byApp, bySearch] of [['アプリのオプション', false, true], ['検索が動きを付けずに頼んだ', true, false]] as const) {
            view.setOptions({ animate: byApp });
            view.setTransform(START);
            frames.advance(500);
            told = [];
            goTo(GOAL, { animate: bySearch });
            expect([at(), told, frames.pending], name).toEqual([GOAL, [{ at: GOAL, byUser: false }], 0]);
        }
    });

    it('もう見えていて動かさないときと、行き先が今の位置のときは、コマを頼まず、知らせない', () => {
        const { asked } = frames;
        travel({ place: () => null });
        goTo(START);
        expect([at(), told, frames.asked]).toEqual([START, [], asked]);
    });

    describe('枝の開閉を伴う移動', () => {
        // ノードを置いた所の、画面の横の位置
        const screenX = (id: number): number => {
            const [, x] = /translate\(([-\d.e]+)px/.exec(String((port.elementOf(id) as unknown as FakeElement).style.transform)) ?? [];
            return at().x + Number(x) * at().k;
        };

        it('表示位置は 1 回で替わり、ノードが前の画面の位置から、枝の開閉と一緒に 0.35 秒で動く (U97)', () => {
            const before = screenX(5);
            goTo(GOAL, { folded: new Set([3]) });
            expect([at(), told, view.getFolded()]).toEqual([GOAL, [{ at: GOAL, byUser: false }], [3]]);
            expect(screenX(5)).toBeCloseTo(before, 6);
            const settled = before + GOAL.x - START.x;
            frames.advance(170);
            expect(Math.abs(screenX(5) - settled)).toBeGreaterThan(100);
            frames.advance(170);
            expect(screenX(5)).not.toBeCloseTo(settled, 6);
            frames.advance(10);
            expect(screenX(5)).toBeCloseTo(settled, 6);
            expect(told).toHaveLength(1);
        });

        it('枝の動く途中で、開閉のない次へ移ると、枝の動きを続けながら、待ったときと同じ所へ 0.25 秒で動く', () => {
            const before = screenX(5);
            goTo(GOAL, { folded: new Set([3]) });
            frames.advance(100);
            const middle = screenX(5);
            travel({ place: () => LATER });
            expect(screenX(5)).toBeCloseTo(middle, 6);
            frames.advance(240);
            expect(at()).not.toEqual(LATER);
            frames.advance(10);
            expect(at()).toEqual(LATER);
            frames.advance(200);
            expect(screenX(5)).toBeCloseTo(before + LATER.x - START.x, 6);
        });

        it('拡大が重なったときは、途中を見せずに切り替える (U108)', () => {
            const near: ViewTransform = { ...GOAL, k: 1.5 };
            goTo(near, { folded: new Set([3]), zoom: () => near });
            const after = screenX(5);
            expect([at(), told, view.getFolded()]).toEqual([near, [{ at: near, byUser: false }], [3]]);
            frames.advance(500);
            expect([at(), screenX(5), told.length]).toEqual([near, after, 1]);
        });
    });

    it('途中で検索を閉じても、着く所まで動き終える (U100)', () => {
        goTo(GOAL);
        frames.advance(100);
        travel({ popover: null });
        port.setMarks(null);
        frames.advance(150);
        expect(at()).toEqual(GOAL);
    });

    it('途中で文書が差し替わっても、続きを動かして着く。枝の開閉を直したときも同じ (U107)', () => {
        goTo(GOAL);
        frames.advance(100);
        const middle = at();
        view.setDocument(DOC.parsed, DOC.model, false);
        expect(at()).toEqual(middle);
        frames.advance(50);
        const further = at();
        expect(passed(middle, GOAL)).toBeGreaterThan(0);
        travel({ folded: new Set([3]), animate: false, quiet: true });
        expect([at(), view.getFolded()]).toEqual([further, [3]]);
        frames.advance(250);
        expect(at()).toEqual(GOAL);
    });

    it('途中で図を片付けると、予約したコマを取り消し、そのあとはコマを頼まず、知らせもしない', () => {
        goTo(GOAL);
        frames.advance(100);
        view.destroy();
        const { asked } = frames;
        const count = told.length;
        expect(frames.pending).toBe(0);
        frames.advance(500);
        expect([frames.asked, told.length]).toEqual([asked, count]);
    });

    it('アプリが、知らせを受けた中で図を片付けても、次のコマを頼まない', () => {
        view.addHooks({ onTransform: () => view.destroy() });
        goTo(GOAL);
        frames.advance(10);
        const { asked } = frames;
        frames.advance(500);
        expect([frames.asked, frames.pending]).toEqual([asked, 0]);
    });
});

describe('重ね置きが、矩形をよける', () => {
    const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
    // 図は 1000 × 700、検索バーは右上。幅 400、高さ 60 のメニューを、箱の上か下に 8 px 空けて置く
    const BAR = rect(610, 10, 380, 200);
    const LOW_BAR = rect(610, 10, 380, 110);
    const BOX = rect(600, 100, 100, 30);
    const ABOVE = [450, 32];
    const BELOW = [450, 138];

    function placed(change: Partial<OverlayAnchor>, box = BOX): { spot: () => number[]; menu: FakeElement } {
        const part = (parent: FakeElement, name: string): FakeElement => {
            const [found] = parent.querySelectorAll(name);
            if (!found) throw new Error(`${name} がない`);
            return found;
        };
        part(root, '.mdag-viewport').rect = rect(0, 0, 1000, 700);
        part(port.elementOf(5) as unknown as FakeElement, '.mdag-box').rect = box;
        const menu = new FakeElement('DIV', 'menu');
        menu.offsetWidth = 400;
        menu.offsetHeight = 60;
        view.attachOverlay(menu as unknown as HTMLElement, { target: { node: 5 }, place: ['top', 'bottom'], gap: 8, ...change });
        const spot = (): number[] => {
            const [, x, y] = /^translate\(([-\d.]+)px, ([-\d.]+)px\)$/.exec(String(menu.style.transform)) ?? [];
            return [Number(x), Number(y)];
        };
        return { spot, menu };
    }

    it.each<[string, Partial<OverlayAnchor>, number[]]>([
        ['よける矩形がなければ、入る最初の置き場 (上)', {}, ABOVE],
        ['よける矩形が今はなければ (検索が閉じている)、同じ所', { avoid: () => null }, ABOVE],
        ['重ならなければ、同じ所', { avoid: () => rect(860, 10, 130, 200) }, ABOVE],
        ['辺が接するだけなら、同じ所', { avoid: () => rect(850, 10, 130, 200) }, ABOVE],
        ['重なれば、上のまま、矩形の左へ 8 px 空けてずらす (U111)', { avoid: () => BAR }, [202, 32]],
        ['左に部品があっても、その右に入れば、左へずらす', { avoid: () => BAR, within: () => ({ left: 202, right: 1000 }) }, [202, 32]],
        ['左の部品の右に入らなければ、次の置き場 (下)', { avoid: () => LOW_BAR, within: () => ({ left: 203, right: 1000 }) }, BELOW],
        ['下でも矩形に重なり、左にも入らなければ、最後の置き場 (下) に重なったまま置く (U103)', { avoid: () => BAR, within: () => ({ left: 203, right: 1000 }) }, BELOW],
        ['図の左の端からはみ出すほど狭ければ、左へはずらさない', { avoid: () => rect(400, 10, 590, 200) }, BELOW],
        ['左右を範囲に収めたら重ならなくなるなら、収めた所のまま', { avoid: () => rect(810, 10, 180, 200), within: () => ({ left: 0, right: 800 }) }, [400, 32]],
        ['左右を範囲に収めたら重なり、左にも入らないなら、次の置き場 (下)', { avoid: () => rect(870, 10, 120, 110), within: () => ({ left: 500, right: 1000 }) }, [500, 138]],
    ])('%s', (_name, change, expected) => {
        expect(placed(change).spot()).toEqual(expected);
    });

    it('図の下に入らない置き場は使わず、重なっていても、図に入る置き場に置く', () => {
        const { spot } = placed({ avoid: () => rect(610, 500, 380, 200), within: () => ({ left: 203, right: 1000 }) }, rect(600, 640, 100, 30));
        expect(spot()).toEqual([450, 572]);
    });

    it('どの置き場も図に入らなければ、よける矩形があってもなくても、最初の置き場', () => {
        const tall = rect(600, 40, 100, 620);
        for (const avoid of [undefined, () => BAR]) expect(placed({ ...(avoid ? { avoid } : {}), within: () => ({ left: 203, right: 1000 }) }, tall).spot()).toEqual([450, -28]);
    });

    it('置き直すたびに矩形を読むので、検索バーを開けばずれ、一覧が短くなれば移り、閉じれば元の所へ戻る', () => {
        let bar: Rect | null = null;
        const { spot } = placed({ avoid: () => bar, within: () => ({ left: 203, right: 1000 }) });
        const seen = [null, LOW_BAR, rect(700, 10, 290, 200), null].map((next) => {
            bar = next;
            port.placeOverlays();
            return spot();
        });
        expect(seen).toEqual([ABOVE, BELOW, [292, 32], ABOVE]);
    });

    it('検索の印を外したときにも置き直す (検索を閉じると、メニューが元の所へ戻る)', () => {
        let bar: Rect | null = BAR;
        port.setMarks({ dim: true, nodes: new Set([2]), details: new Set(), current: 2, groups: new Map(), currentGroup: null });
        const { spot } = placed({ avoid: () => bar });
        expect(spot()).toEqual([202, 32]);
        bar = null;
        port.setMarks(null);
        expect(spot()).toEqual(ABOVE);
    });
});

describe('検索の間の薄さと、選んだノード', () => {
    const MATCHED: SearchMarks = { dim: true, nodes: new Set([2, 4, 6]), details: new Set(), current: 2, groups: new Map(), currentGroup: null };
    // 薄くしているノード。見た目の濃さと、ほかの部品の色を決める印がそろっていること
    const faded = (): number[] =>
        DOC.parsed.nodes.flatMap(({ id }) => {
            const element = port.elementOf(id) as unknown as FakeElement;
            const isFaded = element.style.opacity === '0.35';
            expect(element.hasAttribute('data-faded'), `${id} の印`).toBe(isFaded);
            expect(['0.35', ''], `${id} の濃さ`).toContain(element.style.opacity);
            return isFaded ? [id] : [];
        });

    it('一致しないノードを選んでいる間はそのノードを薄くせず、外すとまた薄くする。2 つ以上選んでいれば全部', () => {
        port.setMarks(MATCHED);
        const seen = [[], [3], [3, 5], [5], [2], []].map((ids) => {
            view.setSelection(ids);
            return faded();
        });
        expect(seen).toEqual([[1, 3, 5], [1, 5], [1], [1, 3], [1, 3, 5], [1, 3, 5]]);
    });

    it('検索を開く前から選んでいたノードも薄くせず、一致が替わっても、選んでいる間は薄くしない', () => {
        view.setSelection([3]);
        expect(faded()).toEqual([]);
        port.setMarks(MATCHED);
        expect(faded()).toEqual([1, 5]);
        port.setMarks({ ...MATCHED, nodes: new Set([5]), current: 5 });
        expect(faded()).toEqual([1, 2, 4, 6]);
    });

    it('一致がないときと、検索を閉じたあとは、選んでも外しても、どのノードも薄くしない', () => {
        for (const marks of [{ ...MATCHED, dim: false, nodes: new Set<number>(), current: null }, null]) {
            port.setMarks(MATCHED);
            port.setMarks(marks);
            for (const ids of [[3], []]) {
                view.setSelection(ids);
                expect(faded()).toEqual([]);
            }
        }
    });

    it('グループを選んだときのメンバーは、一致していなければ薄いまま (U102)', () => {
        port.setMarks(MATCHED);
        view.selectGroup('pay');
        expect(faded()).toEqual([1, 3, 5]);
    });

    it('関係の線を選んだときの線と、その両端のノードは薄いままで、線も太くしない。検索を閉じると、線の強調に戻る (U102)', () => {
        view.setDocument(DOC.parsed, { ...DOC.model, relations: [{ source: 3, target: 5, kind: 'chain', origin: 'r1' }] }, false);
        const picked: string[] = [];
        view.addHooks({ onSelectEdge: (edge) => void picked.push(edge ? `${edge.edge.source}>${edge.edge.target}` : '') });
        // 選ぶ線と、つながりのない木の線の、濃さと太さ
        const lines = () =>
            ['chain:3>5', 'tree:1>2'].map((key) => {
                const [line] = root.querySelectorAll(`path.mdag-edge[data-key="${key}"]`);
                return [line?.style.opacity, line?.style.strokeWidth];
            });
        port.setMarks(MATCHED);
        const before = lines();
        expect(before.map(([opacity]) => opacity)).toEqual(['0.35', '0.35']);
        view.selectEdge('chain:3>5');
        expect(picked).toEqual(['3>5']);
        expect([lines(), faded(), root.hasAttribute('data-edge-selected')]).toEqual([before, [1, 3, 5], false]);
        port.setMarks(null);
        const [selected, other] = lines();
        expect(selected?.[0]).toBe('1');
        expect(selected?.[1]).not.toBe(before[0]?.[1]);
        expect(Number(other?.[0])).toBeLessThan(1);
        expect(root.hasAttribute('data-edge-selected')).toBe(true);
    });
});

describe('吹き出しを、使う人が開いたか検索が開いたか', () => {
    const open = (id: number): boolean => port.travel({ folded: new Set(), popover: id, hold: null, zoom: null, fitPopover: null, place: null, animate: true, quiet: false });
    const pressMark = (id: number): void => {
        const [mark] = (port.elementOf(id) as unknown as FakeElement).querySelectorAll('.mdag-note-mark');
        if (!mark) throw new Error('「i」の印がない');
        fire(mark, 'click');
    };
    const shown = () => {
        const popover = port.popover();
        return popover && [popover.id, popover.byUser];
    };

    it('検索が開いたものと、使う人が「i」の印を押して開いたものを分ける。同じノードを開き直しても、使う人のものになる (U112)', () => {
        const seen = [() => open(2), () => pressMark(2), () => pressMark(2), () => open(2), () => pressMark(5), () => open(2)].map((act) => {
            act();
            return shown();
        });
        // 開いているノードの印をもう一度押すと閉じる。使う人が開いている同じノードを検索が頼んでも、使う人のもののまま
        expect(seen).toEqual([[2, false], null, [2, true], [2, true], [5, true], [2, false]]);
    });
});
