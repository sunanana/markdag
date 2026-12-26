// 図に付けた検索の一生 (付ける、開く、移る、閉じる、外す) と、編集の層との口を、描かない図を相手に確かめる。
// 見るのは、検索が図に頼んだこと (開閉、吹き出し、知らせ)、検索バーに出たこと、キーを止めたか、フォーカスの行き先。
// 期待は要件から導く: 開いていないときと外したあとは何もしない。編集の層が断れば開かず移らない。閉じたことと残った開閉は 1 回だけ知らせる。
// 移る計算、動き、実際の画面での見え方は、ブラウザの受け入れテストが見る
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachSearch } from '../src/search/attach';
import { connectSearchHost, type ClosedMatch, type SearchHost } from '../src/search/host';
import { docOf, FakeElement, FakeFigure, fire, openFakePage, press, textIn, type FakeEvent, type FakePage } from './search-dom';

// 「決済」の一致は、2、4 (3 の枝の中)、枠 pay、6 の 4 件
const DOC = docOf(
    [
        { parent: null, name: '計画' },
        { parent: 1, name: '決済の画面', details: '決済の控え' },
        { parent: 1, name: '開発' },
        { parent: 3, name: '決済の契約' },
        { parent: 1, name: '在庫', details: '棚卸し' },
        { parent: 1, name: '決済の記録' },
    ],
    [{ id: 'pay', label: '決済チーム', members: [6] }],
);

let page: FakePage;

beforeEach(() => {
    page = openFakePage(DOC.read);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const target = (element: FakeElement): EventTarget => element as unknown as EventTarget;

function searchOn(figure: FakeFigure) {
    const search = attachSearch(figure.view);
    const find = (className: string): FakeElement[] => figure.root.querySelectorAll(`.${className}`);
    const part = (className: string): FakeElement => {
        const [found] = find(className);
        if (!found) throw new Error(`${className} がない`);
        return found;
    };
    const rows = (): FakeElement[] => find('mdag-search-item');
    return {
        search,
        part,
        bars: () => find('mdag-search').length,
        type: (text: string): void => {
            const input = part('mdag-search-input');
            input.value = text;
            fire(input, 'input');
        },
        key: (key: string, more: object = {}): FakeEvent => press(part('mdag-search-input'), key, more),
        click: (key: string): void => void fire(rows().find((row) => row.dataset.key === key) as FakeElement, 'click'),
        count: () => part('mdag-search-count').textContent,
        current: () => rows().find((row) => row.getAttribute('aria-selected') === 'true')?.dataset.key ?? null,
    };
}

// 編集の層の代わり。呼ばれたことを順に書き留める
function hostOf(answers: { open?: boolean; move?: boolean } = {}) {
    const calls: Array<[string, unknown]> = [];
    const host: SearchHost = {
        beforeOpen: (opening) => {
            calls.push(['beforeOpen', opening]);
            return answers.open ?? true;
        },
        beforeMove: () => {
            calls.push(['beforeMove', null]);
            return answers.move ?? true;
        },
        closed: (match) => void calls.push(['closed', match]),
        leftInset: () => 0,
        handleReach: () => 0,
    };
    return { host, calls, answers, closed: () => calls.filter(([name]) => name === 'closed').map(([, match]) => match) };
}

describe('付ける、外す', () => {
    it('同じ図に 2 回付けても同じ検索で、⌘F の受け口も増えない。外したあとは新しく付けられる', () => {
        const figure = new FakeFigure(DOC);
        const { search, bars } = searchOn(figure);
        expect(attachSearch(figure.view)).toBe(search);
        expect(page.document.listening).toBe(1);
        search.destroy();
        const again = attachSearch(figure.view);
        expect(again).not.toBe(search);
        again.open();
        expect([search.isOpen, again.isOpen, bars()]).toEqual([false, true, 1]);
    });

    it('破棄した図に付けると、何もしない検索が返る', () => {
        const figure = new FakeFigure(DOC);
        figure.destroy();
        const { search, bars } = searchOn(figure);
        for (const act of [search.open, search.close, search.destroy]) act();
        expect([search.isOpen, bars(), page.document.listening]).toEqual([false, 0, 0]);
    });

    it('開いていないときの close() と、外したあとの open()、close()、destroy() は、何も起こさず誰にも知らせない', () => {
        const figure = new FakeFigure(DOC, { folded: [3] });
        const { host, calls } = hostOf();
        connectSearchHost(figure.view, host);
        const { search, bars } = searchOn(figure);
        search.close();
        search.destroy();
        for (const act of [search.open, search.close, search.destroy]) act.call(search);
        expect([search.isOpen, bars(), figure.announced, calls, figure.travels]).toEqual([false, 0, 0, [], []]);
        expect(page.document.activeElement).toBe(page.document.body);
    });

    it('開いたまま検索だけを外すと、閉じたときと同じに残った開閉と今の一致を知らせる。図ごと破棄すると、どちらも知らせない', () => {
        const outcomes = [true, false].map((searchOnly) => {
            const figure = new FakeFigure(DOC, { folded: [3] });
            const { host, closed } = hostOf();
            connectSearchHost(figure.view, host);
            const { search, type, click } = searchOn(figure);
            search.open();
            type('決済');
            click('n:4');
            if (searchOnly) search.destroy();
            else figure.destroy();
            return [figure.announced, closed(), search.isOpen, figure.marks];
        });
        expect(outcomes).toEqual([[1, [{ node: 4 }], false, null], [0, [], false, null]]);
    });

    it('開くときに、フォーカスの外れた欄の受け口が文書を差し替えても、入力欄にフォーカスがあり、差し替えたあとの文書を探す', () => {
        const figure = new FakeFigure(null);
        const outside = new FakeElement('INPUT');
        outside.focus();
        outside.addEventListener('blur', () => figure.replace(DOC, false));
        const { search, part, bars, type, count } = searchOn(figure);
        search.open();
        expect([search.isOpen, bars(), page.document.activeElement === part('mdag-search-input')]).toEqual([true, 1, true]);
        type('決済');
        expect(count()).toBe('1 / 4');
    });

    it('文書のない図でも開けて「0 件」と出し、文書が入ると件数が出る', () => {
        const figure = new FakeFigure(null);
        const { search, type, count, current } = searchOn(figure);
        search.open();
        type('決済');
        expect(count()).toBe('0 件');
        figure.replace(DOC, false);
        expect([count(), current()]).toEqual(['4 件', null]);
    });
});

describe('キー', () => {
    it('ほかが先に受けた ⌘F では開かない', () => {
        const figure = new FakeFigure(DOC);
        const { search } = searchOn(figure);
        press(page.document.body, 'f', { metaKey: true, defaultPrevented: true });
        expect(search.isOpen).toBe(false);
        expect(press(page.document.body, 'f', { metaKey: true }).defaultPrevented).toBe(true);
        expect(search.isOpen).toBe(true);
    });

    it('図の側で受ける ⌘G と Esc は、文字を打つ所、変換中のキー、ほかが先に受けたキーでは動かない', () => {
        const figure = new FakeFigure(DOC);
        const { search, type, current } = searchOn(figure);
        const editable = Object.assign(new FakeElement(), { isContentEditable: true });
        figure.root.append(editable);
        search.open();
        type('決済');
        const ignored: Array<[FakeElement, object]> = [[editable, {}], [figure.root, { isComposing: true }], [figure.root, { keyCode: 229 }], [figure.root, { defaultPrevented: true }]];
        for (const [element, more] of ignored) {
            press(element, 'g', { metaKey: true, ...more });
            press(element, 'Escape', more);
        }
        expect([search.isOpen, current()]).toEqual([true, 'n:2']);
        press(figure.root, 'g', { metaKey: true });
        expect(current()).toBe('n:4');
        press(figure.root, 'Escape');
        expect(search.isOpen).toBe(false);
    });

    it('何も打っていないときと 0 件のときの Enter、⌘G、前へ、次へは、図を動かさず、キーはブラウザにも渡さない', () => {
        const figure = new FakeFigure(DOC);
        const { search, type, key, part } = searchOn(figure);
        search.open();
        for (const text of ['', '返品']) {
            type(text);
            const before = figure.travels.length;
            expect([key('Enter'), key('ArrowUp'), key('g', { metaKey: true })].map(({ defaultPrevented }) => defaultPrevented)).toEqual([true, true, true]);
            for (const button of part('mdag-search-row').querySelectorAll('.mdag-search-button').slice(0, 2)) fire(button, 'click');
            expect(figure.travels.length, text).toBe(before);
        }
        expect(search.isOpen).toBe(true);
    });
});

describe('検索バーと札を押したあとのフォーカス (U114)', () => {
    type On = ReturnType<typeof searchOn>;
    const button = ({ part }: On, index: number): void => void fire(part('mdag-search-row').querySelectorAll('.mdag-search-button')[index] as FakeElement, 'click');
    const presses: Array<[string, (on: On) => void]> = [
        ['一覧の行', ({ click }) => click('n:6')],
        ['前へ', (on) => button(on, 0)],
        ['次へ', (on) => button(on, 1)],
        ['「中に N 件」', ({ part }) => void fire(part('mdag-search-inside'), 'click')],
        ['「詳細も探す」', ({ part }) => void fire(part('mdag-search-options').children[0]?.children.find(({ type }) => type === 'checkbox') as FakeElement, 'change')],
    ];

    // 「決済」と打って 2 にいるところから、focus にフォーカスを置いて押したあとに、フォーカスのある所
    function landed(press: (on: On) => void, focus: (figure: FakeFigure, on: On) => FakeElement): string {
        const figure = new FakeFigure(DOC, { folded: [3] });
        const on = searchOn(figure);
        on.search.open();
        on.type('決済');
        const start = focus(figure, on);
        page.document.activeElement = start;
        press(on);
        const { activeElement } = page.document;
        return activeElement === on.part('mdag-search-input') ? '入力欄' : activeElement === start ? '前と同じ所' : 'ほか';
    }

    it.each(presses)('%s: 図にフォーカスがあれば、入力欄へ移す', (_name, press) => {
        expect(landed(press, ({ root }) => root)).toBe('入力欄');
        const inner = new FakeElement('DIV', 'mdag-editor-layer');
        expect(landed(press, ({ root }) => (root.append(inner), inner))).toBe('入力欄');
    });

    it.each(presses)('%s: 図にフォーカスがなければ、動かさない', (_name, press) => {
        expect(landed(press, () => page.document.body)).toBe('前と同じ所');
        expect(landed(press, () => new FakeElement('INPUT'))).toBe('前と同じ所');
    });

    it.each(presses)('%s: 図の中のほかの欄 (タグのパネルなど) に打っていれば、動かさない (U86)', (_name, press) => {
        const field = new FakeElement('TEXTAREA');
        expect(landed(press, ({ root }) => (root.append(field), field))).toBe('前と同じ所');
    });

    it('「中に N 件」にフォーカスを置いて押すと、枝が開いて札がなくなり、入力欄へ移る', () => {
        expect(landed(({ part }) => void fire(part('mdag-search-inside'), 'click'), (_, { part }) => part('mdag-search-inside'))).toBe('入力欄');
    });
});

describe('吹き出し', () => {
        it('使う人が開いた吹き出しは、吹き出しに一致のない所へ移っても閉じず、吹き出しを開く一致へ移ったときだけ入れ替わる', () => {
        const figure = new FakeFigure(DOC);
        const { search, type, click } = searchOn(figure);
        search.open();
        type('決済の記録');
        figure.pressMark(5);
        type('決済');
        click('g:pay');
        expect(figure.popover?.id).toBe(5);
        click('n:2');
        expect(figure.popover?.id).toBe(2);
    });

    it('打ち足して今の一致が残り、詳細だけが一致しなくなったら、吹き出しを閉じる。図は動かさない', () => {
        const figure = new FakeFigure(DOC);
        const { search, type, current } = searchOn(figure);
        search.open();
        type('決済');
        expect(figure.popover?.id).toBe(2);
        type('決済の画');
        expect([current(), figure.popover]).toEqual(['n:2', null]);
        expect(figure.travels.at(-1)).toMatchObject({ zoom: null, place: null });
    });

    it('検索が開いた吹き出しを使う人が閉じたら、打ち足しでは開き直さず、同じ行を押すとまた開く', () => {
        const figure = new FakeFigure(DOC);
        const { search, type, click, current } = searchOn(figure);
        search.open();
        type('決済');
        figure.popover = null;
        type('決済の');
        expect([current(), figure.popover]).toEqual(['n:2', null]);
        click('n:2');
        expect(figure.popover).toMatchObject({ id: 2 });
    });
});

describe('閉じたときの吹き出し', () => {
    type Act = (figure: FakeFigure, on: ReturnType<typeof searchOn>) => void;
    // 「決済」で最初に移る 2 は、詳細にも一致があるので、検索が吹き出しを開く。5 は一致がなく、詳細がある。
    // 欄は、名前、検索を開く前に使う人が吹き出しを開いておくノード、検索の間にすること、閉じたあとに残る吹き出し
    const cases: Array<[string, number | null, Act, number | null]> = [
        ['検索が開いたものは、検索バーと一緒に閉じる', null, (_, { type }) => type('決済'), null],
        ['検索を開く前に使う人が開いたものは、別のノードへ移っていても残る', 5, (_, { type }) => type('決済の記'), 5],
        ['検索を開く前に使う人が開いていて、そのノードが今の一致になっても残る (U96)', 2, (_, { type }) => type('決済'), 2],
        ['検索の間に、今の一致のノードで使う人が開いたものは残る (U96)', null, (figure, { type }) => (type('決済の画'), figure.pressMark(2)), 2],
        ['検索が開いたものを、使う人が別のノードのものに入れ替えたら残る', null, (figure, { type }) => (type('決済'), figure.pressMark(5)), 5],
        ['検索が開いたものを使う人が閉じ、同じノードで開き直したら残る (U112)', null, (figure, { type }) => (type('決済'), figure.dismissPopover(), figure.pressMark(2)), 2],
        ['開き直したあとに打ち足して、詳細だけが一致しなくなっても残る', null, (figure, { type }) => (type('決済'), figure.dismissPopover(), figure.pressMark(2), type('決済の画')), 2],
        ['使う人が閉じたままなら、閉じるときに開き直さない', null, (figure, { type }) => (type('決済'), figure.dismissPopover()), null],
        ['使う人のものを検索が入れ替えたら、検索のものを閉じ、前のものは開き直さない (U96)', 5, (_, { type }) => type('決済'), null],
    ];

    it.each(cases)('%s', (_name, own, act, left) => {
        for (const way of ['閉じる', '検索だけを外す'] as const) {
            const figure = new FakeFigure(DOC);
            const on = searchOn(figure);
            if (own !== null) figure.pressMark(own);
            on.search.open();
            act(figure, on);
            const folded = [...figure.folded];
            const before = figure.travels.length;
            if (way === '閉じる') on.search.close();
            else on.search.destroy();
            expect(figure.popover?.id ?? null, way).toBe(left);
            // 吹き出しのために図を動かさず、開閉も変えない
            for (const travel of figure.travels.slice(before)) expect(travel, way).toMatchObject({ popover: null, zoom: null, fitPopover: null, place: null });
            expect([...figure.folded], way).toEqual(folded);
        }
    });

    it('検索を開く前から出ていた、使う人の吹き出しは、何も打たずに閉じても残る', () => {
        const figure = new FakeFigure(DOC);
        figure.pressMark(5);
        const shown = figure.popover;
        const { search } = searchOn(figure);
        search.open();
        search.close();
        expect(figure.popover).toBe(shown);
        expect(figure.travels).toEqual([]);
    });
});

describe('一致へ移る動き', () => {
    // 「決済」と打って 4 にいるところから、別の一致へ移る操作
    const moves: Array<[string, (on: ReturnType<typeof searchOn>) => void]> = [
        ['Enter', ({ key }) => void key('Enter')],
        ['次へのボタン', ({ part }) => void fire(part('mdag-search-row').querySelectorAll('.mdag-search-button')[1] as FakeElement, 'click')],
        ['一覧の行', ({ click }) => click('n:6')],
        ['「中に N 件」', ({ click, part }) => (click('n:6'), void fire(part('mdag-search-inside'), 'click'))],
        ['文字を打って選び直す', ({ type }) => type('決済の記')],
        [
            'チェックボックスで選び直す',
            ({ part }) => {
                const box = part('mdag-search-options').children[1]?.children.find(({ type }) => type === 'checkbox');
                if (!box) throw new Error('チェックボックスがない');
                box.checked = false;
                fire(box, 'change');
            },
        ],
        ['閉じて開き直す', ({ search }) => (search.close(), search.open())],
    ];

    it('どの操作で移っても、動きを付けて頼む (U97)。OS の「視差効果を減らす」がオンなら付けない (U101)', () => {
        for (const reduced of [false, true]) {
            const asked: string[] = [];
            vi.stubGlobal('matchMedia', (query: string) => (asked.push(query), { matches: reduced }));
            for (const [name, act] of moves) {
                const figure = new FakeFigure(DOC, { folded: [3] });
                const on = searchOn(figure);
                on.search.open();
                on.type('決済');
                on.click('n:4');
                const before = figure.travels.length;
                act(on);
                const moved = figure.travels.slice(before).filter(({ place }) => place !== null);
                expect(moved.length, name).toBeGreaterThan(0);
                for (const travel of moved) expect(travel.animate, `${name} (視差効果を減らす: ${reduced})`).toBe(!reduced);
            }
            expect(new Set(asked)).toEqual(new Set(['(prefers-reduced-motion: reduce)']));
        }
    });
});

describe('外からの差し替え', () => {
    // ルートの下に、名前を順に並べた文書。1 つ目の番号が 2
    const listed = (...names: string[]) => docOf([{ parent: null, name: '計画' }, ...names.map((name) => ({ parent: 1, name }))]);
    const swap = (figure: FakeFigure, doc: ReturnType<typeof docOf>, kept: boolean): void => {
        page.document.read = doc.read;
        figure.replace(doc, kept);
    };
    // 名前を並べた図で「決済」と打って、current へ移ったところ
    function startOn(names: string[], current: string) {
        const doc = listed(...names);
        page.document.read = doc.read;
        const figure = new FakeFigure(doc);
        const on = searchOn(figure);
        on.search.open();
        on.type('決済');
        on.click(current);
        return { figure, ...on };
    }

    // 欄は、名前、差し替える前の並び、差し替えたあとの並び、あとの今の一致。前の今の一致は、どれも 2 つ目 (n:3)
    const reshaped: Array<[string, string[], string[], string]> = [
        ['前に 1 つ増えて後ろが 1 つ減った', ['決済 A', '決済 B', 'ほか'], ['見出し', '決済 A', '決済 B'], 'n:4'],
        ['一致しないノードと入れ替わった', ['決済 A', '決済 B', 'ほか'], ['決済 A', 'ほか', '決済 B'], 'n:4'],
        ['一致するノードと入れ替わった', ['決済 A', '決済 B', 'ほか'], ['決済 B', '決済 A', 'ほか'], 'n:2'],
        ['名前を書き換えただけなら、同じ番号のまま', ['決済 A', '決済 B', 'ほか'], ['決済 A', '決済 C', 'ほか'], 'n:3'],
        ['前の文書に同じ名前が 2 つあれば、同じ番号のまま', ['決済 B', '決済 B', 'ほか'], ['決済 A', '決済 C', '決済 B'], 'n:3'],
        ['あとの文書に同じ名前が 2 つあれば、同じ番号のまま', ['決済 A', '決済 B', 'ほか'], ['決済 B', '決済 C', '決済 B'], 'n:3'],
    ];

    it.each(reshaped)('木の形が同じ差し替えで、今の一致のノードを名前で見つける (U116): %s', (_name, before, after, expected) => {
        const { figure, current } = startOn(before, 'n:3');
        const moved = figure.travels.length;
        swap(figure, listed(...after), true);
        expect([current(), figure.marks?.current]).toEqual([expected, Number(expected.slice(2))]);
        for (const { place, zoom } of figure.travels.slice(moved)) expect([place, zoom]).toEqual([null, null]);
    });

    describe('一覧の行を押している間に差し替わる', () => {
        const [before, C] = [['決済 A', '決済 B', '決済 C'], 'n:4'];
        const rowsIn = ({ root }: FakeFigure): FakeElement[] => root.querySelectorAll('.mdag-search-item');

        // 「決済 C」の行を押し、離す前に差し替わる。離した所にあるのは、差し替えたあとの index 番目の行
        function pressThrough(after: ReturnType<typeof docOf>, kept: boolean, index: number) {
            const { figure, current } = startOn(before, 'n:2');
            const row = rowsIn(figure).find(({ dataset }) => dataset.key === C) as FakeElement;
            const at = { button: 0, clientX: 700, clientY: 200 };
            fire(row, 'pointerdown', at);
            fire(row, 'mousedown', at);
            swap(figure, after, kept);
            const [left, moved] = [current(), figure.travels.length];
            fire(rowsIn(figure)[index] as FakeElement, 'click', at);
            return { current: current(), left, moves: figure.travels.slice(moved).filter(({ place }) => place !== null).length };
        }

        it('番号がずれても、押した行のノードへ移る。離した所に来た行へは移らない', () => {
            expect(pressThrough(listed('決済 Z', ...before), false, 2)).toMatchObject({ current: 'n:5', moves: 1 });
            expect(pressThrough(listed('ほか', ...before), false, 2)).toMatchObject({ current: 'n:5', moves: 1 });
            expect(pressThrough(listed('決済 C', '決済 A', '決済 B'), true, 2)).toMatchObject({ current: 'n:2', moves: 1 });
        });

        it('押した行のノードが消えたか、同じ名前のノードが 2 つになったら、どこへも移らない', () => {
            for (const after of [listed('決済 Z', '決済 A', '決済 B'), listed('決済 C', '決済 A', '決済 B', '決済 C')]) {
                const { current, left, moves } = pressThrough(after, false, 2);
                expect([current, moves]).toEqual([left, 0]);
            }
        });
    });
});

describe('文字の色の付け直し', () => {
    it('探す文字が変わらない打ち足し (空白を足しただけ) では付け直さず、探す文字か図の要素が変わったら付け直す', () => {
        const figure = new FakeFigure(DOC);
        const draw = (id: number, name: string): void => void figure.nodes.set(id, new FakeElement('DIV', 'mdag-node', new FakeElement('DIV', 'mdag-box', new FakeElement('DIV', 'mdag-content', name))));
        draw(2, '決済の画面');
        draw(6, '決済の記録');
        const { search, type } = searchOn(figure);
        const painted = (): object[] => [...page.highlights.values()].flatMap((highlight) => [...highlight]);
        const isSame = (a: object[], b: object[]): boolean => a.length === b.length && a.every((range) => b.includes(range));
        search.open();
        type('決済');
        const first = painted();
        expect(first.map(textIn)).toEqual(['決済', '決済']);
        type('決済 ');
        type(' 決済 ');
        expect(isSame(first, painted()), '空白を足しただけ').toBe(true);
        type('決済の');
        expect(painted().map(textIn)).toEqual(['決済の', '決済の']);
        draw(6, '記録と決済の');
        figure.listener?.repaint();
        expect(painted().map(textIn)).toEqual(['決済の', '決済の']);
        expect(painted().some((range) => figure.nodes.get(6)?.contains((range as { startContainer: unknown }).startContainer))).toBe(true);
    });
});

describe('図の倍率が変わったとき', () => {
    it('「中に N 件」の札が、ノードの名前が画面で 11 px より小さい間だけ件数だけの丸になる。図は動かさない', () => {
        vi.stubGlobal('getComputedStyle', () => ({ fontSize: '16px' }));
        const figure = new FakeFigure(DOC, { folded: [3] });
        const { search, type, part } = searchOn(figure);
        search.open();
        type('決済');
        const before = figure.travels.length;
        const seen = [1, 0.7, 0.6, 0.7].map((k) => {
            figure.zoomTo(k);
            return part('mdag-search-inside').textContent;
        });
        expect(seen).toEqual(['中に 1 件', '中に 1 件', '1', '中に 1 件']);
        expect(figure.travels.length).toBe(before);
    });
});

describe('閉じる', () => {
    it('見えている今の一致のノードか枠を 1 回だけ知らせ (今の一致なし、閉じた枝の中、枠が出ていなければなし)、開閉は残った枝があるときだけ知らせる', () => {
        const cases: Array<[string, (figure: FakeFigure, on: ReturnType<typeof searchOn>) => void, ClosedMatch | null, number]> = [
            ['見えているノード', (_, { click }) => click('n:2'), { node: 2 }, 0],
            ['検索が開いた枝の中のノード', (_, { click }) => click('n:4'), { node: 4 }, 1],
            [
                'グループの枠',
                (figure, { click }) => {
                    // 移る先のメンバーを含む枠が、2 番目に描かれている
                    figure.frameIndex = (group, member) => (group === 'pay' && member === 6 ? 1 : 0);
                    click('g:pay');
                },
                { group: 'pay', frame: 1 },
                0,
            ],
            ['枠が出ていないグループ', (_, { click }) => click('g:pay'), null, 0],
            ['今の一致なし', (_, { type }) => type('返品'), null, 0],
            [
                '使う人が閉じた枝の中のノード',
                (figure, { click }) => {
                    click('n:4');
                    figure.refold([3]);
                },
                null,
                0,
            ],
        ];
        for (const [name, act, match, announced] of cases) {
            const figure = new FakeFigure(DOC, { folded: [3] });
            const { host, closed } = hostOf();
            connectSearchHost(figure.view, host);
            const on = searchOn(figure);
            on.search.open();
            on.type('決済');
            act(figure, on);
            on.search.close();
            expect([closed(), figure.announced], name).toEqual([[match], announced]);
        }
    });

    it('フォーカスが図へ移ったのを受けてアプリが枝を開け閉めしたら、開け閉めしたあとの枠を知らせる。枠が隠れたら知らせない', () => {
        for (const [after, match] of [
            [0, { group: 'pay', frame: 0 }],
            [null, null],
        ] as const) {
            const figure = new FakeFigure(DOC);
            const { host, closed } = hostOf();
            connectSearchHost(figure.view, host);
            figure.frameIndex = () => 1;
            const { search, type, click } = searchOn(figure);
            search.open();
            type('決済');
            click('g:pay');
            vi.spyOn(figure.root, 'focus').mockImplementation(() => void (figure.frameIndex = () => after));
            search.close();
            expect(closed()).toEqual([match]);
        }
    });

    it('フォーカスは、検索バーの中かどこにもなければ図へ移し、使う人がほかの欄を打っていれば奪わない', () => {
        const outside = new FakeElement('INPUT');
        const landed = (['bar', 'nowhere', 'outside'] as const).map((place) => {
            const figure = new FakeFigure(DOC);
            const { search } = searchOn(figure);
            search.open();
            if (place === 'nowhere') page.document.activeElement = page.document.body;
            if (place === 'outside') outside.focus();
            search.close();
            const { activeElement } = page.document;
            return activeElement === figure.root ? 'figure' : activeElement === outside ? 'outside' : 'other';
        });
        expect(landed).toEqual(['figure', 'figure', 'outside']);
    });

    it('図にフォーカスを置くための印は、フォーカスがほかへ移ると外れ、ウィンドウを切り替えただけでは残る', () => {
        const figure = new FakeFigure(DOC);
        const { search } = searchOn(figure);
        const lent = () => [figure.root.getAttribute('tabindex'), figure.root.hasAttribute('data-search-focus')];
        search.open();
        search.close();
        expect(lent()).toEqual(['-1', true]);
        fire(figure.root, 'blur');
        expect(lent()).toEqual(['-1', true]);
        new FakeElement('INPUT').focus();
        expect(lent()).toEqual([null, false]);
    });

    it('図にフォーカスを置いている間にアプリが替えた tabindex は、フォーカスが移っても、検索を外しても残る', () => {
        const change = (end: (figure: FakeFigure, detach: () => void) => void) => {
            const figure = new FakeFigure(DOC);
            const { search } = searchOn(figure);
            search.open();
            search.close();
            figure.root.tabIndex = 0;
            end(figure, () => search.destroy());
            return [figure.root.getAttribute('tabindex'), figure.root.hasAttribute('data-search-focus')];
        };
        expect(change((figure) => {
            new FakeElement('INPUT').focus();
            fire(figure.root, 'blur');
        })).toEqual(['0', false]);
        expect(change((_, detach) => detach())).toEqual(['0', false]);
    });

    it('もとからフォーカスを受けられる図の tabindex には触らない', () => {
        const figure = new FakeFigure(DOC);
        figure.root.tabIndex = 0;
        const { search } = searchOn(figure);
        search.open();
        search.close();
        new FakeElement('INPUT').focus();
        expect([figure.root.tabIndex, figure.root.hasAttribute('data-search-focus')]).toEqual([0, false]);
    });
});

describe('編集の層との口', () => {
    it('開く前に、閉じた状態から開くのか、もう開いているのかを伝える。断られたら開かず、キーはブラウザにも渡さない', () => {
        const figure = new FakeFigure(DOC);
        const { host, calls, answers } = hostOf({ open: false });
        connectSearchHost(figure.view, host);
        const { search } = searchOn(figure);
        const open = () => press(figure.root, 'f', { metaKey: true }).defaultPrevented;
        expect([open(), search.isOpen]).toEqual([true, false]);
        answers.open = true;
        expect([open(), search.isOpen, open()]).toEqual([true, true, true]);
        expect(calls).toEqual([['beforeOpen', true], ['beforeOpen', true], ['beforeOpen', false]]);
    });

    it('移る前に断られたら、キー、ボタン、行、「中に N 件」のどれでも移らない。キーはブラウザにも渡さない', () => {
        const figure = new FakeFigure(DOC, { folded: [3] });
        const { host, calls } = hostOf({ move: false });
        connectSearchHost(figure.view, host);
        const { search, type, key, click, part, current } = searchOn(figure);
        search.open();
        type('決済');
        const before = figure.travels.length;
        expect(key('Enter').defaultPrevented).toBe(true);
        fire(part('mdag-search-row').querySelectorAll('.mdag-search-button')[1] as FakeElement, 'click');
        click('n:6');
        fire(part('mdag-search-inside'), 'click');
        expect([current(), figure.travels.length]).toEqual(['n:2', before]);
        expect(calls.filter(([name]) => name === 'beforeMove')).toHaveLength(4);
    });

    it('検索のない図では「閉じている」と答え、あとから検索を付けても、同じ口から開閉と中の要素が分かる', () => {
        const figure = new FakeFigure(DOC, { folded: [3] });
        const link = connectSearchHost(figure.view, hostOf().host);
        link.close();
        link.placeLabels();
        expect([link.isOpen, link.contains(target(figure.root)), link.keepFolds()]).toEqual([false, false, null]);
        const { search, type, part } = searchOn(figure);
        expect(link.keepFolds()).toBeNull();
        search.open();
        type('決済');
        const inside = [part('mdag-search-input'), part('mdag-search-inside'), figure.root].map((element) => link.contains(target(element)));
        expect([link.isOpen, inside]).toEqual([true, [true, true, false]]);
        link.close();
        expect(search.isOpen).toBe(false);
        search.destroy();
        expect(link.isOpen).toBe(false);
    });

    it('図に重ねる部品がよける検索バーの矩形は、開いている間だけあり、図の左上から測る (U103)', () => {
        const figure = new FakeFigure(DOC);
        const link = connectSearchHost(figure.view, hostOf().host);
        expect(link.barRect()).toBeNull();
        const { search, part } = searchOn(figure);
        expect(link.barRect()).toBeNull();
        search.open();
        figure.root.rect = { x: 40, y: 30, width: 1000, height: 700 };
        part('mdag-search').rect = { x: 650, y: 40, width: 380, height: 120 };
        expect(link.barRect()).toEqual({ x: 610, y: 10, width: 380, height: 120 });
        search.close();
        expect(link.barRect()).toBeNull();
    });

    it('一覧の高さが変わったあとと、閉じたあとに、重ねた部品を置き直させる (U103)', () => {
        const figure = new FakeFigure(DOC);
        const { search, type } = searchOn(figure);
        // 置き直しを頼まれたときの、検索バーと一覧の行の数
        const placed: Array<[number, number]> = [];
        figure.onPlaceOverlays = () => void placed.push([figure.root.querySelectorAll('.mdag-search').length, figure.root.querySelectorAll('.mdag-search-item').length]);
        search.open();
        for (const text of ['決済', '決済の記', '返品']) {
            type(text);
            expect(placed.at(-1), text).toEqual([1, figure.root.querySelectorAll('.mdag-search-item').length]);
        }
        expect(placed.map(([, rows]) => rows)).toEqual(expect.arrayContaining([4, 1, 0]));
        search.close();
        expect(placed.at(-1)).toEqual([0, 0]);
    });

    it('書き換えの間は図に触らず、描き直したあとに、写した番号で 1 回だけ当てる', () => {
        const figure = new FakeFigure(DOC, { folded: [3] });
        const link = connectSearchHost(figure.view, hostOf().host);
        const { search, type, click, current } = searchOn(figure);
        search.open();
        type('決済');
        click('n:4');
        const before = figure.travels.length;
        const keep = link.keepFolds();
        // 今の一致の前に兄弟を足した文書。描き直した図は、文書の初めの開閉 (「開発」が閉じた形) に戻っている
        const names = ['計画', '決済の画面', '開発', '決済の見積もり', '決済の契約', '在庫', '決済の記録'];
        const added = docOf(names.map((name, index) => ({ parent: [null, 1, 1, 3, 3, 1, 1][index] ?? null, name })));
        page.document.read = added.read;
        figure.replace(added, false);
        // 描き直しに伴う開け閉めは、使う人が閉じたものに数えない
        figure.refold([3]);
        expect(figure.travels.length).toBe(before);
        keep?.restore((ids) => [...ids].map((id) => (id <= 3 ? id : id + 1)));
        expect([current(), [...figure.folded], figure.travels.length]).toEqual(['n:5', [], before + 1]);
        // 使う人が閉じた「開発」は覚えたままなので、ほかへ移ると閉じ直す
        click('n:2');
        expect([...figure.folded]).toEqual([3]);
    });

    it('書き換えが取りやめになったら、今の一致も図も変わらない', () => {
        const figure = new FakeFigure(DOC, { folded: [3] });
        const link = connectSearchHost(figure.view, hostOf().host);
        const { search, type, click, current } = searchOn(figure);
        search.open();
        type('決済');
        click('n:4');
        const before = figure.travels.length;
        link.keepFolds()?.cancel();
        expect([current(), [...figure.folded], figure.travels.length]).toEqual(['n:4', [], before]);
        click('n:6');
        expect([...figure.folded]).toEqual([3]);
    });
});
