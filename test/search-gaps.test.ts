// 図を破棄するか検索だけを外したあとに、検索が頁に付けたもの (document の受け口、検索バー、文字の色) が残らないことを確かめる。
// 受け入れの例には図を破棄する操作がなく、残っても画面では気づきにくい (次に ⌘F を押したときに、ない図の検索が受ける) ので、ここで見る。
// DOM のない環境なので、図と検索バーが触る所だけを持つ偽物の頁を使う。図には文書を描かず、検索に見せる文書とノードの要素だけを差し替える
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachSearch } from '../src/search/attach';
import { searchPortOf, setSearchPort } from '../src/view/search-port';
import { MarkdagView } from '../src/view/view';
import { docOf, FakeElement, fire, openFakePage, press, type FakePage } from './search-dom';

const shown = docOf([{ parent: null, name: '開店の準備' }, { parent: 1, name: '決済の契約' }]);
let page: FakePage;

const pressOpenKey = () => press(page.document.activeElement ?? page.document.body, 'f', { metaKey: true });

describe('検索の片付け: 頁に残るもの', () => {
    beforeEach(() => {
        page = openFakePage(shown.read);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    // 検索を付けて開き、「決済」と打った図。フォーカスは図の中にある
    function openSearchOn(root: FakeElement): { view: MarkdagView; search: ReturnType<typeof attachSearch>; before: number } {
        const view = new MarkdagView(root as unknown as HTMLElement);
        const before = page.document.listening;
        vi.spyOn(view, 'getDocument').mockReturnValue({ parsed: shown.parsed, model: shown.model });
        const port = searchPortOf(view);
        if (!port) throw new Error('図に検索の口がない');
        const element = new FakeElement('DIV', 'mdag-node', new FakeElement('DIV', 'mdag-box', new FakeElement('DIV', 'mdag-content', '決済の契約')));
        setSearchPort(view, { ...port, places: () => ({ details: 'popover', tags: 'node' }), elementOf: (id) => (id === 2 ? (element as unknown as HTMLElement) : null) });
        const search = attachSearch(view);

        page.document.activeElement = root;
        expect(pressOpenKey().defaultPrevented).toBe(true);
        const [input] = root.querySelectorAll('.mdag-search-input');
        if (!input) throw new Error('検索バーが出ない');
        input.value = '決済';
        fire(input, 'input');
        expect(root.querySelectorAll('.mdag-search-item')).toHaveLength(1);
        expect([...page.highlights].map(([name, { size }]) => `${name} ${size}`)).toEqual(['mdag-search-current 1']);
        expect(page.document.listening).toBeGreaterThan(before);
        return { view, search, before };
    }

    function expectNothingLeft(root: FakeElement): void {
        expect(root.querySelectorAll('.mdag-search')).toEqual([]);
        expect([...page.highlights.keys()]).toEqual([]);
        // 図を置いた要素を使い回して、そこにフォーカスがあっても、⌘F はブラウザの検索に任せる
        page.document.activeElement = root;
        expect(pressOpenKey().defaultPrevented).toBe(false);
        expect(root.querySelectorAll('.mdag-search')).toEqual([]);
    }

    it('検索を開いたまま図を破棄すると、受け口も検索バーも文字の色も残らず、⌘F を受けない', () => {
        const root = new FakeElement();
        const { view, search } = openSearchOn(root);
        view.destroy();
        expect(search.isOpen).toBe(false);
        expect(page.document.listening).toBe(0);
        expectNothingLeft(root);
    });

    it('検索を開いたまま検索だけを外すと、図の受け口だけが残り、⌘F を受けない。付け直せばまた開く', () => {
        const root = new FakeElement();
        const { view, search, before } = openSearchOn(root);
        search.destroy();
        expect(search.isOpen).toBe(false);
        expect(page.document.listening).toBe(before);
        expectNothingLeft(root);
        attachSearch(view);
        expect(pressOpenKey().defaultPrevented).toBe(true);
        expect(root.querySelectorAll('.mdag-search')).toHaveLength(1);
        view.destroy();
        expect(page.document.listening).toBe(0);
    });
});
