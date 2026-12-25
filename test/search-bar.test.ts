// 検索バーが出すもの (件数、読み上げの文、ボタンとチェックボックスの状態、一覧の行) と、知らせること (打った文字、キー、押した行) を確かめる。
// 期待は要件から導く: 件数は「今の番号 / 件数」で、0 件と今の一致なしは「N 件」。行は一致の鍵で使い回し、残る行の要素を動かさない。
// 見た目、位置、本物の日本語入力は、ブラウザの受け入れテストが見る
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchBar, type BarContent, type BarHandlers } from '../src/search/bar';
import { barKey, inputKey, pageKey, type KeyPress } from '../src/search/keys';
import type { ResultRow } from '../src/search/rows';
import { docOf, FakeElement, FakeNode, fire, openFakePage, press } from './search-dom';

const rowOf = (key: string, title: string, more: Partial<ResultRow> = {}): ResultRow => ({ key, title: [{ text: title, hit: false }], marks: [], path: '', excerpt: null, detailCount: 0, ...more });

// 1 行目は詳細に 3 か所の一致がある (件数はノードの数で、文字の出現の数ではない)
const ROWS = [rowOf('n:2', '決済の画面', { marks: ['details'], excerpt: [{ text: '決済', hit: true }], detailCount: 3 }), rowOf('n:5', '決済の契約'), rowOf('g:pay', '決済チーム', { marks: ['group'] })];
const CONTENT: BarContent = { searching: true, at: 2, rows: ROWS, current: 'n:5', follows: true, settings: { details: true, folded: true } };

// 検索バーと、知らせを届いた順に書き留めたもの
function openBar(apple = true) {
    const told: Array<[string, unknown]> = [];
    const handlers: BarHandlers = {
        onText: (text) => told.push(['text', text]),
        onKey: (key) => told.push(['key', key]),
        onPick: (key) => told.push(['pick', key]),
        onSettings: (settings) => told.push(['settings', settings]),
    };
    const bar = new SearchBar(handlers, apple);
    const root = bar.element as unknown as FakeElement;
    const part = (className: string): FakeElement => {
        const [found, ...others] = root.querySelectorAll(`.${className}`);
        if (!found || others.length > 0) throw new Error(`${className} が 1 つではない`);
        return found;
    };
    return {
        bar,
        told,
        root,
        part,
        input: part('mdag-search-input'),
        list: part('mdag-search-list'),
        rows: () => root.querySelectorAll('.mdag-search-item'),
        buttons: root.querySelectorAll('.mdag-search-button'),
        checkboxes: part('mdag-search-options').children.map((label) => label.children[0] as FakeElement),
        render: (content: Partial<BarContent> = {}, height = 600) => bar.render({ ...CONTENT, ...content }, height),
    };
}

beforeEach(() => {
    openFakePage(docOf([]).read);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('件数と読み上げの文', () => {
    it('今の一致があれば番号と件数、なければ「N 件」、何も打っていなければ何も出さない。読み上げは今の一致の名前まで', () => {
        const cases: Array<[Partial<BarContent>, string, string]> = [
            [{ searching: false, at: null, rows: [], current: null }, '', ''],
            [{ at: null, rows: [], current: null }, '0 件', '0 件'],
            [{ at: null, current: null }, '3 件', '3 件'],
            [{}, '2 / 3', '3 件中 2 件目 決済の契約'],
        ];
        for (const [content, count, status] of cases) {
            const { render, part } = openBar();
            render(content);
            expect([part('mdag-search-count').textContent, part('mdag-search-status').textContent]).toEqual([count, status]);
        }
    });

    it('読み上げの文は、件数か今の一致が変わったときだけ書き換える (同じ文を読み直させない)', () => {
        const { render, part } = openBar();
        render();
        const [written] = part('mdag-search-status').childNodes;
        render({ settings: { details: false, folded: true } });
        expect(part('mdag-search-status').childNodes[0]).toBe(written);
        render({ at: 1, current: 'n:2' });
        expect(part('mdag-search-status').textContent).toBe('3 件中 1 件目 決済の画面');
    });

    it('変換の途中は読み上げの文を変えず、確定したあとに出す', () => {
        const { render, part, input } = openBar();
        render();
        fire(input, 'compositionstart');
        render({ at: null, rows: ROWS.slice(0, 1), current: null });
        expect(part('mdag-search-status').textContent).toBe('3 件中 2 件目 決済の契約');
        fire(input, 'compositionend');
        expect(part('mdag-search-status').textContent).toBe('1 件');
    });
});

describe('ボタン、チェックボックス、入力欄', () => {
    it('0 件のときの前へと次へは、無効と伝えるだけで、フォーカスを失う disabled にはしない', () => {
        const { render, buttons } = openBar();
        const states = () => buttons.map((button) => [button.getAttribute('aria-label'), button.getAttribute('aria-disabled') === 'true', button.disabled]);
        render({ at: null, rows: [], current: null });
        expect(states()).toEqual([['前の一致へ', true, false], ['次の一致へ', true, false], ['検索を閉じる', false, false]]);
        render();
        expect(states()).toEqual([['前の一致へ', false, false], ['次の一致へ', false, false], ['検索を閉じる', false, false]]);
    });

    it('描き直しても、入力欄に打っている文字を書き換えない', () => {
        const { bar, render, input } = openBar();
        bar.fill('決済');
        input.value = '決済の';
        render();
        expect(input.value).toBe('決済の');
    });

    it('入力欄のほかを押しても、フォーカスが移る既定の動きを止める', () => {
        const { render, rows, buttons, checkboxes, input } = openBar();
        render();
        for (const target of [...rows(), ...buttons, ...checkboxes]) expect(fire(target, 'mousedown').defaultPrevented, target.className).toBe(true);
        expect(fire(input, 'mousedown').defaultPrevented).toBe(false);
    });


});

describe('一覧の行', () => {
    // 行の中の、文字のある部品を上から
    const partsOf = (row: FakeElement): Array<[string, string]> =>
        ['name', 'mark', 'path', 'excerpt', 'more'].flatMap((name) => row.querySelectorAll(`.mdag-search-${name}`).map((part): [string, string] => [name, part.textContent]));
    const colored = (node: FakeNode): string[] => [...node.childNodes].flatMap((child) => (child.nodeName === 'MARK' ? [child.textContent] : colored(child)));

    it('名前、印、親の道筋、詳細の前後の文、「詳細に N か所」を出し、一致した所だけに色を付ける。文字は HTML として読まない', () => {
        const { render, rows } = openBar();
        render({
            rows: [
                rowOf('n:5', '', {
                    title: [{ text: '決済', hit: true }, { text: 'の <b>契約</b>', hit: false }],
                    marks: ['details', 'tags', 'group', 'closed'],
                    path: '開発 › Web',
                    excerpt: [{ text: '月末に', hit: false }, { text: '決済', hit: true }, { text: 'する', hit: false }],
                    detailCount: 2,
                }),
                rowOf('n:2', '決済の画面'),
                rowOf('n:6', '契約', { marks: ['details'], excerpt: [{ text: '決済', hit: true }], detailCount: 1 }),
            ],
            at: 1,
        });
        const [row, ...others] = rows() as [FakeElement, ...FakeElement[]];
        expect(partsOf(row)).toEqual([
            ['name', '決済の <b>契約</b>'],
            ...['詳細', 'タグ', 'グループ', '閉じた枝'].map((text) => ['mark', text]),
            ['path', '開発 › Web'],
            ['excerpt', '月末に決済する'],
            ['more', '詳細に 2 か所'],
        ]);
        expect(colored(row)).toEqual(['決済', '決済']);
        // ないものの部品は作らない。詳細の一致が 1 か所なら「詳細に N か所」も出さない
        expect(others.map(partsOf)).toEqual([[['name', '決済の画面']], [['name', '契約'], ['mark', '詳細'], ['excerpt', '決済']]]);
    });

    it('一覧が変わっても、同じ一致の行は要素を残し、変わった中身だけを書き換える。残る行は一覧から外さず動かさない', () => {
        const { render, rows, list } = openBar();
        render();
        const [first, second, third] = rows() as [FakeElement, FakeElement, FakeElement];
        const [unchanged] = third.childNodes;
        const moved = vi.spyOn(list, 'insertBefore');
        render({ rows: [rowOf('n:1', '決済の計画'), rowOf('n:5', '決済の見直し'), rowOf('n:7', '決済の検収'), ROWS[2] as ResultRow] });
        expect(rows().map((row) => row.textContent)).toEqual(['決済の計画', '決済の見直し', '決済の検収', '決済チームグループ']);
        expect(rows()[1]).toBe(second);
        expect(rows()[3]).toBe(third);
        expect(third.childNodes[0]).toBe(unchanged);
        expect(first.parentElement).toBeNull();
        expect(moved.mock.calls.map(([row]) => row)).toEqual([rows()[0], rows()[2]]);
    });

    it('今の一致の行だけを選ばれた行と伝え、今の一致がなくなれば伝えない', () => {
        const { render, rows, input } = openBar();
        const selected = () => rows().map((row) => row.getAttribute('aria-selected'));
        render();
        expect(selected()).toEqual(['false', 'true', 'false']);
        expect(input.getAttribute('aria-activedescendant')).toBe(rows()[1]?.id);
        render({ at: 3, current: 'g:pay' });
        expect(selected()).toEqual(['false', 'false', 'true']);
        expect(input.getAttribute('aria-activedescendant')).toBe(rows()[2]?.id);
        render({ at: null, current: null });
        expect(selected()).toEqual(['false', 'false', 'false']);
        expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    });

    it('図が 2 つある頁でも、一覧と行の id が重ならない。id にグループの id の文字を入れない', () => {
        const ids = [openBar(), openBar()].flatMap(({ render, rows, list, input }) => {
            render({ rows: [rowOf('g:a "b" <c>', '決済')], at: 1, current: 'g:a "b" <c>' });
            expect(input.getAttribute('aria-controls')).toBe(list.id);
            return [list.id, ...rows().map((row) => row.id)];
        });
        expect(new Set(ids).size).toBe(4);
        for (const id of ids) expect(id).toMatch(/^mdag-search-[\w-]+$/);
    });

    it('今の一致の行が見える所まで送るのは、移ったときだけ。文書か開閉が変わっただけなら、使う人が送った所を保つ', () => {
        const { render, rows, list } = openBar();
        list.clientHeight = 100;
        const many = Array.from({ length: 10 }, (_, index) => rowOf(`n:${index + 1}`, `決済 ${index + 1}`));
        render({ rows: many, at: 1, current: 'n:1' });
        rows().forEach((row, index) => Object.assign(row, { offsetTop: index * 40, offsetHeight: 40 }));
        render({ rows: many, at: 8, current: 'n:8', follows: false });
        expect(list.scrollTop).toBe(0);
        render({ rows: many, at: 8, current: 'n:8' });
        expect(list.scrollTop).toBeGreaterThanOrEqual(8 * 40 - 100);
        expect(list.scrollTop).toBeLessThanOrEqual(7 * 40);
        list.scrollTop = 0;
        render({ rows: [...many], at: 8, current: 'n:8', follows: false });
        expect(list.scrollTop).toBe(0);
    });
});

describe('検索バーのキーと変換', () => {
    it('受けたキーはブラウザの動きを止める。図とアプリまで届けないのは Esc だけ', () => {
        const { input, told } = openBar();
        const events = [press(input, 'Enter'), press(input, 'ArrowUp'), press(input, 'f', { metaKey: true }), press(input, 'Escape')];
        expect(told).toEqual([['key', 'next'], ['key', 'previous'], ['key', 'open'], ['key', 'close']]);
        expect(events.map(({ defaultPrevented, stopped }) => [defaultPrevented, stopped])).toEqual([[true, false], [true, false], [true, false], [true, true]]);
        expect(press(input, 'a').defaultPrevented).toBe(false);
    });

    it('ボタンとチェックボックスの上の Enter、Space、矢印は、その部品に任せる。⌘G と Esc は受ける', () => {
        const { buttons, checkboxes, told } = openBar();
        for (const target of [...buttons, ...checkboxes]) {
            for (const key of ['Enter', ' ', 'ArrowDown', 'ArrowUp']) expect(press(target, key).defaultPrevented).toBe(false);
        }
        expect(told).toEqual([]);
        press(buttons[2] as FakeElement, 'g', { metaKey: true });
        press(checkboxes[0] as FakeElement, 'Escape');
        expect(told).toEqual([['key', 'next'], ['key', 'close']]);
    });

    it('確定した直後に、変換中の印のない普通の Enter が続けて届いても、次へ移らない。そのあとの Enter では移る', () => {
        vi.useFakeTimers();
        const { input, told } = openBar();
        fire(input, 'compositionstart');
        fire(input, 'compositionend');
        told.length = 0;
        press(input, 'Enter');
        expect(told).toEqual([]);
        vi.runAllTimers();
        press(input, 'Enter');
        expect(told).toEqual([['key', 'next']]);
    });
});

describe('検索の操作にしないキー (入力欄、検索バーのほかの部品、図で同じ)', () => {
    const key = (name: string, more: Partial<KeyPress>): KeyPress => ({ key: name, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 0, ...more });
    const places = [inputKey, barKey, pageKey];

    it('修飾キー付きの Esc と、macOS のほかでの、⇧ や ⌥ を足した Ctrl+F、⌥ を足した Ctrl+G、⌘ と Ctrl の両方の G、変換中の Ctrl は受けない', () => {
        for (const more of [{ shiftKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: true }]) {
            for (const apple of [true, false]) expect(places.map((keyOf) => keyOf(key('Escape', more), apple)), JSON.stringify(more)).toEqual([null, null, null]);
        }
        const presses = [
            key('F', { ctrlKey: true, shiftKey: true }),
            key('f', { ctrlKey: true, altKey: true }),
            key('g', { ctrlKey: true, altKey: true }),
            key('g', { ctrlKey: true, metaKey: true }),
            key('f', { ctrlKey: true, isComposing: true }),
            key('g', { ctrlKey: true, keyCode: 229 }),
        ];
        for (const event of presses) expect(places.map((keyOf) => keyOf(event, false)), JSON.stringify(event)).toEqual([null, null, null]);
    });
});
