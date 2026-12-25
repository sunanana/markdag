// 一致から、図に付ける印 (薄くしない相手、「i」の印、今の一致) と、色を付ける文字と、閉じた枝の「中に N 件」の札を決める所を確かめる。
// 期待は要件から導く: 色は画面に出ている一致にだけ付き、「i」の印は吹き出しに出る詳細かタグに一致があるノードだけ、薄くするのは一致がある間だけ。
// 図に付いたあとの見た目と、札の置き場所は、ブラウザの受け入れテストが見る
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isInPopover, marksOf, paintTargetsOf } from '../src/search/attach';
import { corpusOf, type Corpus } from '../src/search/find';
import { InsideLabels } from '../src/search/labels';
import { HighlightPaint, type PaintTarget } from '../src/search/paint';
import { changeSettings, INITIAL_STATE, openSearch, pick, typeText, type SearchState } from '../src/search/session';
import { docOf, FakeElement, FakeFigure, FakeHighlight, FakeStaticRange, fire, openFakePage, textIn, type FakePage } from './search-dom';

let page: FakePage;

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

// 2 は名前と詳細、3 はタグだけ、4 は詳細だけ、5 は一致なし、6 は名前。2 と 6 はグループ「決済 の組」のメンバー
const DOC = docOf(
    [
        { parent: null, name: '開店' },
        { parent: 1, name: '決済の画面', details: '控えに決済' },
        { parent: 1, name: '帳票', tags: [['決済', '済']] },
        { parent: 1, name: '入金', details: '月末に決済' },
        { parent: 1, name: '在庫', details: '棚卸し' },
        { parent: 1, name: '決済の記録' },
    ],
    [{ id: 'pay', label: '決済  の組', members: [2, 6] }],
);

function figureOf(places: ConstructorParameters<typeof FakeFigure>[1] = {}): FakeFigure {
    const figure = new FakeFigure(DOC, places);
    const [details, tags] = ['mdag-details', 'mdag-tags'];
    const draw = (id: number, name: string, inside: string | null, tagLine: string | null): void => {
        const content = new FakeElement('DIV', 'mdag-content', new FakeElement('SPAN', '', name), ...(inside === null ? [] : [new FakeElement('BLOCKQUOTE', details, inside)]));
        figure.nodes.set(id, new FakeElement('DIV', 'mdag-node', new FakeElement('DIV', 'mdag-box', content, ...(tagLine === null ? [] : [new FakeElement('DIV', tags, tagLine)]))));
    };
    draw(2, '決済の画面', '控えに決済', null);
    draw(3, '帳票', null, '#決済:済');
    draw(4, '入金', '月末に決済', null);
    draw(5, '在庫', '棚卸し', null);
    draw(6, '決済の記録', null, null);
    return figure;
}

// 「決済」と打って、current の一致へ移った状態
function searched(figure: FakeFigure, current: string | null = null, more: { details?: boolean; text?: string } = {}): { state: SearchState; corpus: Corpus } {
    const corpus = corpusOf(DOC.parsed, DOC.model, DOC.read);
    const context = { corpus, shown: (id: number) => figure.port.places(id), onScreen: () => false };
    let state = typeText(openSearch(INITIAL_STATE, context, figure.folded), context, more.text ?? '決済');
    if (more.details === false) state = changeSettings(state, context, { details: false, folded: true });
    if (current !== null) state = pick(state, context, current);
    return { state, corpus };
}

describe('「i」の印と、移ると吹き出しを開くノード', () => {
    const hitOf = (figure: FakeFigure, key: string) => {
        const hit = searched(figure).state.hits.find((item) => item.key === key);
        if (!hit) throw new Error(`${key} が一致しない`);
        return hit;
    };

    const cases: Array<[string, string, Parameters<typeof figureOf>[0], boolean]> = [
        ['名前と詳細に一致があり、詳細が吹き出しに出る', 'n:2', {}, true],
        ['詳細がノードの中に出る', 'n:2', { places: { 2: { details: 'node' } } }, false],
        ['タグだけに一致があり、タグがノードの中に出る', 'n:3', {}, false],
        ['タグだけに一致があり、タグが吹き出しに出る', 'n:3', { places: { 3: { tags: 'popover' } } }, true],
        ['名前だけに一致がある', 'n:6', {}, false],
        ['グループの枠', 'g:pay', {}, false],
    ];

    it('吹き出しに出る詳細かタグに一致があるノードだけ', () => {
        for (const [name, key, places, expected] of cases) {
            const figure = figureOf(places);
            expect(isInPopover(figure.port, hitOf(figure, key)), name).toBe(expected);
        }
    });
});

describe('図に渡す印', () => {
    it('一致したノード、「i」の印のノード、枠の名前の一致、今の一致のノードを渡す。今の一致がグループなら、ノードの代わりに枠と移る先のメンバーを渡す', () => {
        const figure = figureOf({ places: { 4: { details: 'node' } } });
        const { state, corpus } = searched(figure, 'n:4');
        const marks = marksOf(state, corpus, figure.port);
        expect(marks).toMatchObject({ dim: true, current: 4, currentGroup: null });
        expect([...(marks?.nodes ?? [])].sort()).toEqual([2, 3, 4, 6]);
        expect([...(marks?.details ?? [])]).toEqual([2]);
        // 枠の名前と範囲は、続く空白を詰めた、画面に出る文字のもの
        expect([...(marks?.groups ?? [])]).toEqual([['pay', { text: '決済 の組', ranges: [{ start: 0, end: 2 }] }]]);
        expect(marksOf(searched(figure, 'g:pay').state, corpus, figure.port)).toMatchObject({ current: null, currentGroup: { group: 'pay', member: 2 } });
    });

    it('一致がなければ薄くせず、検索を閉じていれば何も渡さない', () => {
        const figure = figureOf();
        const { state, corpus } = searched(figure, null, { text: '返品' });
        expect(marksOf(state, corpus, figure.port)).toEqual({ dim: false, nodes: new Set(), details: new Set(), current: null, groups: new Map(), currentGroup: null });
        expect(marksOf(INITIAL_STATE, corpus, figure.port)).toBeNull();
    });
});

describe('文字の色を付ける所', () => {
    beforeEach(() => {
        page = openFakePage(DOC.read);
    });

    // 色の付いた文字。[一致の色, 今の一致の色]
    function colored(figure: FakeFigure, state: SearchState): [string[], string[]] {
        const paint = new HighlightPaint();
        const targets = paintTargetsOf(state, figure.port);
        paint.paint(targets);
        const textsOf = (name: string): string[] => [...(page.highlights.get(name) ?? [])].map(textIn);
        const found: [string[], string[]] = [textsOf('mdag-search'), textsOf('mdag-search-current')];
        paint.clear();
        return found;
    }
    // どのノードのどの部品に付けるか
    const placesOf = (figure: FakeFigure, state: SearchState): string[] =>
        paintTargetsOf(state, figure.port)
            .map(({ root }) => {
                const element = root as unknown as FakeElement;
                const id = [...figure.nodes].find(([, node]) => node.contains(element))?.[0] ?? '吹き出し';
                return `${id} ${element.className}`;
            })
            .sort();

    it('名前とノードの中のタグに付け、吹き出しに出る詳細 (ノードの中では隠れている) には付けない', () => {
        const figure = figureOf();
        const { state } = searched(figure, 'n:6');
        expect(placesOf(figure, state)).toEqual(['2 mdag-content', '3 mdag-content', '3 mdag-tags', '4 mdag-content', '6 mdag-content']);
        expect(colored(figure, state)).toEqual([['決済', '決済'], ['決済']]);
    });

    it('ノードの右のグループの名前にも付ける。「詳細も探す」を外していても付ける', () => {
        const figure = figureOf();
        figure.nodes.get(3)?.querySelector('.mdag-box')?.append(new FakeElement('SPAN', 'mdag-labels', '%決済の係'));
        const { state } = searched(figure, 'n:3', { details: false });
        expect(placesOf(figure, state)).toContain('3 mdag-labels');
        expect(colored(figure, state)[1]).toEqual(['決済', '決済']);
    });

    describe('開いている吹き出し', () => {
        const popoverOf = (id: number, ...inside: Array<FakeElement | string>) => ({ id, pinned: true, byUser: true, element: new FakeElement('DIV', 'mdag-popover', new FakeElement('DIV', 'mdag-details', ...inside)) });

        it('一致したノードの吹き出しなら、中の詳細に付ける。一致していないノードの吹き出しには付けない', () => {
            const figure = figureOf();
            const { state } = searched(figure, 'n:4');
            figure.popover = popoverOf(4, '月末に決済');
            expect(colored(figure, state)[1]).toEqual(['決済']);
            figure.popover = popoverOf(5, '決済ではない棚卸し');
            expect(colored(figure, state)[1]).toEqual([]);
        });

        it('「詳細も探す」を外している間は、吹き出しの中のタグにだけ付ける', () => {
            const figure = figureOf({ places: { 3: { tags: 'popover' } } });
            const { state } = searched(figure, 'n:3', { details: false });
            figure.popover = popoverOf(3, '決済の詳細', new FakeElement('DIV', 'mdag-popover-tags', '#決済:済'));
            expect(placesOf(figure, state)).toContain('吹き出し mdag-popover-tags');
            expect(colored(figure, state)[1]).toEqual(['決済']);
        });

        it('図を縮めて文字を代わりの絵に替えている間は、ノードの中には付けず、吹き出しの中にだけ付ける', () => {
            const figure = figureOf();
            const { state } = searched(figure, 'n:4');
            figure.popover = popoverOf(4, '月末に決済');
            figure.root.setAttribute('data-lod', '');
            expect(placesOf(figure, state)).toEqual(['吹き出し mdag-details']);
        });
    });


});

describe('文字の色の登録 (1 つの頁の全部の図で共有する)', () => {
    beforeEach(() => {
        page = openFakePage(DOC.read);
    });

    const target = (text: string, current = false): PaintTarget => ({ root: new FakeElement('DIV', '', text) as unknown as Node, scope: 'all', query: '決済', current });
    const sizes = (): Record<string, number> => Object.fromEntries([...page.highlights].map(([name, { size }]) => [name, size]));

    it('片方の図の色を外しても、もう片方の色は残る。両方外すと、登録した名前も残らない', () => {
        const [left, right] = [new HighlightPaint(), new HighlightPaint()];
        left.paint([target('決済の決済')]);
        right.paint([target('決済')]);
        left.clear();
        expect(sizes()).toEqual({ 'mdag-search': 1 });
        right.clear();
        expect(sizes()).toEqual({});
    });

    it('ほかの図が空にして登録を消したあとに付け直しても、色が出る', () => {
        const [left, right] = [new HighlightPaint(), new HighlightPaint()];
        left.paint([target('決済')]);
        left.paint([]);
        right.paint([target('決済')]);
        right.clear();
        left.paint([target('決済')]);
        expect(sizes()).toEqual({ 'mdag-search': 1 });
    });

    // Safari は、塊と並べて直に置いた文字に、文字の色付けの色を付けない
    it('一致した文字が塊 (コードの塊、詳細、入れ子の箇条書き) と直に並んでいれば、span で包んでから色を付ける。付け直しても包みは増えず、ほかの文字は包まない', () => {
        const block = (name: string, ...inside: Array<FakeElement | string>): FakeElement => new FakeElement(name, '', ...inside);
        const beside = block('DIV', '決済の画面', block('PRE', '決済'));
        const nested = block('UL', block('LI', '決済の親', block('UL', block('LI', '決済の子'))), block('LI', '控え', block('UL')));
        const split = block('DIV', '済んだ決', block('B', '済'), block('BLOCKQUOTE', '控え'));
        const paint = new HighlightPaint();
        const targets = [beside, nested, split].map((root) => ({ ...target(''), root: root as unknown as Node }));
        const shapeOf = (element: FakeElement): string => element.childNodes.map((node) => (node instanceof FakeElement ? `<${node.nodeName}>${shapeOf(node)}</>` : node.nodeValue)).join('');
        for (const time of ['1 回目', '付け直し']) {
            paint.paint(targets);
            expect([beside, nested, split].map(shapeOf), time).toEqual([
                '<SPAN>決済の画面</><PRE>決済</>',
                '<LI><SPAN>決済の親</><UL><LI>決済の子</></></><LI>控え<UL></></>',
                '<SPAN>済んだ決</><B>済</><BLOCKQUOTE>控え</>',
            ]);
            expect(sizes(), time).toEqual({ 'mdag-search': 5 });
        }
    });

    // 一致が 2,000 件の図でも止まらないための決まり。かかる時間は計る環境で変わるので、呼び方で確かめる
    it('登録する範囲は StaticRange で作る (頁の書き換えのたびに端を直させない)', () => {
        new HighlightPaint().paint([target('決済の決済'), target('決済', true)]);
        const ranges = [...page.highlights.values()].flatMap((highlight) => [...highlight]);
        expect(ranges.map(textIn)).toEqual(['決済', '決済', '決済']);
        expect(ranges.filter((range) => !(range instanceof FakeStaticRange)).length, 'StaticRange でないもの').toBe(0);
    });

    it('自分の範囲だけが登録されているときは、付け直しでも外すときでも、1 つずつ外さずにまとめて空にする', () => {
        const one = vi.spyOn(FakeHighlight.prototype, 'delete');
        const paint = new HighlightPaint();
        paint.paint([target('決済の決済と決済'), target('決済', true)]);
        paint.paint([target('決済の決済')]);
        expect(sizes()).toEqual({ 'mdag-search': 2 });
        paint.clear();
        expect(sizes()).toEqual({});
        expect(one.mock.calls.length, '1 つずつ外した回数').toBe(0);
    });

    it('ほかの図の範囲があるときは、自分の範囲だけを外し、ほかの図の範囲はそのまま残す', () => {
        const [left, right] = [new HighlightPaint(), new HighlightPaint()];
        const registered = (): object[] => [...page.highlights.values()].flatMap((highlight) => [...highlight]);
        right.paint([target('決済'), target('決済', true)]);
        const others = registered();
        left.paint([target('決済の決済'), target('決済', true)]);
        left.paint([target('決済')]);
        expect(registered().filter((range) => others.includes(range))).toEqual(others);
        expect(sizes()).toEqual({ 'mdag-search': 2, 'mdag-search-current': 1 });
        left.clear();
        expect(registered()).toEqual(others);
        right.clear();
        expect(sizes()).toEqual({});
    });

    it('今の一致の色を、ほかの一致の色より上に出す', () => {
        new HighlightPaint().paint([target('決済'), target('決済', true)]);
        const priority = (name: string): number => page.highlights.get(name)?.priority ?? Number.NaN;
        expect(priority('mdag-search-current')).toBeGreaterThan(priority('mdag-search'));
    });

    it('文字の色付けを使えないブラウザでも、誤りにならない', () => {
        const paint = new HighlightPaint();
        for (const [name, value] of [['CSS', undefined], ['CSS', {}], ['Highlight', undefined]] as const) {
            openFakePage(DOC.read);
            vi.stubGlobal(name, value);
            expect(() => {
                paint.paint([target('決済')]);
                paint.clear();
            }, name).not.toThrow();
        }
    });
});

describe('閉じた枝の「中に N 件」の札', () => {
    beforeEach(() => {
        page = openFakePage(DOC.read);
    });

    function labelsOn(figure: FakeFigure, reach: (id: number) => number = () => 0) {
        const picked: string[] = [];
        const labels = new InsideLabels(figure.view, figure.port, (key) => picked.push(key), reach);
        const shown = (): Array<[number, string]> => figure.overlays.map(({ element, options }) => [options.target.node, element.textContent]);
        return { labels, picked, shown };
    }

    it('枝ごとに 1 つ出し、件数が変わっても同じ要素を使う。一致のなくなった枝の札だけを外す', () => {
        const figure = figureOf();
        const { labels, shown } = labelsOn(figure);
        labels.sync([{ branch: 2, count: 2, first: 'n:3' }, { branch: 5, count: 1, first: 'n:6' }]);
        expect(shown()).toEqual([[2, '中に 2 件'], [5, '中に 1 件']]);
        const [kept] = figure.overlays.map(({ element }) => element);
        labels.sync([{ branch: 2, count: 1, first: 'n:4' }]);
        expect(shown()).toEqual([[2, '中に 1 件']]);
        expect(figure.overlays[0]?.element).toBe(kept);
    });

    it('押すと、そのときの枝の中の最初の一致へ移る。押しても入力欄のフォーカスは動かさない', () => {
        const figure = figureOf();
        const { labels, picked } = labelsOn(figure);
        labels.sync([{ branch: 2, count: 2, first: 'n:3' }]);
        labels.sync([{ branch: 2, count: 1, first: 'n:4' }]);
        const element = figure.overlays[0]?.element as FakeElement;
        expect(fire(element, 'mousedown').defaultPrevented).toBe(true);
        fire(element, 'click');
        expect(picked).toEqual(['n:4']);
        expect(labels.keyAt(element as unknown as EventTarget)).toBe('n:4');
        expect(labels.keyAt(figure.root as unknown as EventTarget)).toBeNull();
    });

    it('子の並ぶ側に、開閉の丸とほかの部品の外側まで離して置く。向きと間隔は置き直すたびに読む', () => {
        const figure = figureOf();
        let reach = 0;
        const { labels } = labelsOn(figure, () => reach);
        labels.sync([{ branch: 2, count: 1, first: 'n:3' }]);
        const options = figure.overlays[0]?.options;
        expect([options?.place, options?.gap]).toEqual(['right', 20]);
        figure.direction = 'TB';
        reach = 60;
        expect(options?.place).toBe('bottom');
        expect(options?.gap).toBeGreaterThan(60);
    });

    describe('図を小さくしたとき (件数だけの丸)', () => {
        // 図の文字の大きさ。読んだ回数も数える
        const fontOf = (size: number) => {
            const read = vi.fn(() => ({ fontSize: `${size}px` }));
            vi.stubGlobal('getComputedStyle', read);
            return read;
        };
        const COUNTS = [{ branch: 2, count: 12, first: 'n:3' }, { branch: 5, count: 1, first: 'n:6' }] as const;
        const FULL = ['中に 12 件', '中に 1 件'];
        const ROUND = ['12', '1'];

        // 札を 2 つ出した図。倍率は、図の側が知らせるのと同じに、変えたあとで伝える
        function tinyOn(scale: number) {
            const figure = figureOf();
            figure.transform = { x: 0, y: 0, k: scale };
            const { labels, picked } = labelsOn(figure);
            labels.sync(COUNTS);
            const elements = () => figure.overlays.map(({ element }) => element);
            const zoom = (k: number): void => {
                figure.transform = { x: 0, y: 0, k };
                labels.rescale();
            };
            const texts = () => elements().map(({ textContent }) => textContent);
            const isRound = () => elements().map((element) => element.hasAttribute('data-count-only'));
            return { labels, picked, elements, zoom, texts, isRound };
        }

        it.each([
            [16, 0.6875],
            [20, 0.55],
        ])('文字が %d px の図では、画面で 11 px になる倍率 %d までは「中に N 件」で、それより小さいと件数だけになる。大きくすると戻る', (size, edge) => {
            fontOf(size);
            const { zoom, texts, isRound } = tinyOn(1);
            const seen = [edge, edge - 0.001, 0.1, edge - 0.001, edge, 2].map((k) => {
                zoom(k);
                expect(isRound(), `倍率 ${k}`).toEqual(texts().map((text) => !text.startsWith('中に')));
                return texts();
            });
            expect(seen).toEqual([FULL, ROUND, ROUND, ROUND, FULL, FULL]);
        });

        it('小さい図で初めて出す札も、件数が変わった札も、件数だけの丸にする', () => {
            fontOf(16);
            const { labels, texts, isRound } = tinyOn(0.5);
            expect(texts()).toEqual(ROUND);
            labels.sync([{ branch: 2, count: 3, first: 'n:3' }, { branch: 6, count: 4, first: 'n:4' }]);
            expect([texts(), isRound()]).toEqual([['3', '4'], [true, true]]);
        });

        it('文字の小さい文書でも、等倍以上では丸にしない (拡大しても読めるようにならないため)', () => {
            fontOf(10);
            const { zoom, texts } = tinyOn(1);
            expect(texts()).toEqual(FULL);
            zoom(0.99);
            expect(texts()).toEqual(ROUND);
        });

        it('丸の間も、マウスを重ねて出る説明と読み上げの名前は「中に N 件」のままで、押すと最初の一致へ移る', () => {
            fontOf(16);
            const { elements, zoom, picked } = tinyOn(1);
            const told = () => elements().map((element) => [element.title, element.getAttribute('aria-label')]);
            const before = told();
            for (const [index, [title, name]] of before.entries()) {
                expect(title).toContain(FULL[index]);
                expect(name).toBe(FULL[index]);
            }
            zoom(0.3);
            expect(told()).toEqual(before);
            fire(elements()[0] as FakeElement, 'click');
            expect(picked).toEqual(['n:3']);
        });

        it('境目をまたいだときだけ書き換える。またがない間は、ズームが毎コマ続いても、札に触らず、文字の大きさも読み直さない', () => {
            const read = fontOf(16);
            const { elements, zoom } = tinyOn(1);
            const touched = elements().map((element) => vi.spyOn(element, 'toggleAttribute'));
            const children = () => elements().map((element) => element.firstChild);
            const writes = () => touched.map(({ mock }) => mock.calls.length);
            const steps = [[0.95, 0.9, 0.8, 0.7, 0.6875], [0.68, 0.6, 0.3, 0.05, 0.6], [0.69, 0.9, 3]].map((scales) => {
                zoom(scales[0] as number);
                const [after, inside] = [writes(), children()];
                for (const k of scales) zoom(k);
                expect(writes()).toEqual(after);
                expect(children()).toEqual(inside);
                return after;
            });
            expect(steps).toEqual([[0, 0], [1, 1], [2, 2]]);
            expect(read).toHaveBeenCalledTimes(1);
        });

        it('札が 1 つもなければ、倍率が変わっても文字の大きさを読まない', () => {
            const read = fontOf(16);
            const { labels, zoom } = tinyOn(1);
            labels.sync([]);
            read.mockClear();
            zoom(0.3);
            expect(read).not.toHaveBeenCalled();
        });
    });

    it('全部外すとき、札のために作った重ね置きの層だけを片付ける。前からある層には触らない', () => {
        const figure = figureOf();
        const { labels, shown } = labelsOn(figure);
        labels.sync([{ branch: 2, count: 1, first: 'n:3' }]);
        labels.clear();
        expect(shown()).toEqual([]);
        expect(figure.droppedLayers).toBe(1);

        const used = figureOf();
        used.root.append(new FakeElement('DIV', 'mdag-overlays'));
        const other = labelsOn(used);
        other.labels.sync([{ branch: 2, count: 1, first: 'n:3' }]);
        other.labels.clear();
        expect(used.droppedLayers).toBe(0);
    });
});
