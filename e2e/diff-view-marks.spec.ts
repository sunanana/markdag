// ノードの印 (タスクの記号、マイルストーン、グループ、タグ、ロゴ、箱の終わりの短い文字と件数、残像の中身) を、ブラウザの図で確かめる:
// 変化の種類ごとに付くこと、見せ方と開閉に合わせて替わること、作り直しても残ること、戻すと差分のない図と同じになること
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions, VisibleDiff } from '../src/core';
import type { DiffLabWindow } from './diff-view-harness';

const HEAD = `---
markdag:
    legend: { display: [] }
    icons: { gh: "set:gh", aws: "set:aws", own: "./own.svg", 旗: "🚩" }
    groups:
        be: { label: 裏, color: "rgb(200, 0, 0)" }
        fe: { label: 表, color: "rgb(0, 0, 200)" }
        ops: { label: 運用 }
        qa: { label: 検査 }
    tags:
        keys:
            env: { type: { list: string } }
            host: { icon: aws }
            kind: { icons: { one: gh, two: aws } }
---

# 計画

`;
const doc = (body: string, head = HEAD): string => head + body;
// タグの見せ方は原文が決める (何も書かなければ always)
type TagMode = 'always' | 'click' | 'never';
const showTags = (source: string, mode: TagMode): string => source.replace('    tags:\n', `    tags:\n        display: ${mode}\n`);
// タグの並ぶ向き。何も書かなければ TB (題の下に縦)
const DIRECTIONS = ['TB', 'LR'] as const;
const directed = (source: string, direction: (typeof DIRECTIONS)[number]): string => (direction === 'TB' ? source : source.replace('    tags:\n', '    tags:\n        direction: LR\n'));

type MarksPage = DiffLabWindow & {
    diagram: MarkdagDiagram;
    // 要素の中身の HTML。長い SVG と、見る所ではない属性を短くする
    html: (selector: string) => string | null;
    texts: (selector: string) => string[];
    // ロゴの要素の、絵の幅 (どの絵かを見分ける)
    widths: (selector: string) => number[];
    node: (id: number, inner?: string) => string;
};

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.evaluate(() => {
        const clean = (html: string): string =>
            html
                .replace(/<svg[^>]*class="([^"]*)"[^>]*>.*?<\/svg>/g, '□($1)')
                .replace(/<svg.*?<\/svg>/g, '□')
                .replace(/ (?:role|data-lines|data-diff-only|title|aria-label|data-icon-color|data-icon-kind)="[^"]*"/g, '')
                .replace(/\n\s*/g, '⏎')
                .replace(/class="mdag-(diff-)?/g, 'class="');
        Object.assign(window, {
            html: (selector: string) => {
                const element = document.querySelector(selector);
                return element && clean(element.innerHTML);
            },
            texts: (selector: string) => [...document.querySelectorAll(selector)].map((element) => element.textContent ?? ''),
            widths: (selector: string) => [...document.querySelectorAll(`${selector} > svg path`)].map((path) => Number(/^M0 0h(\d+)/.exec(path.getAttribute('d') ?? '')?.[1])),
            node: (id: number, inner = '') => `.mdag-node[data-id="${id}"] ${inner}`,
        });
    });
});

const draw = (page: Page, before: string, after: string, options: RenderOptions = {}): Promise<void> =>
    page.evaluate(
        ([before, after, options]) => {
            const target = window as unknown as MarksPage;
            target.diagram = target.lab.draw(after as string, { ...(options as RenderOptions), diffFrom: before as string });
        },
        [before, after, options] as const,
    );
const html = (page: Page, selector: string): Promise<string | null> => page.evaluate((selector) => (window as unknown as MarksPage).html(selector), selector);
const texts = (page: Page, selector: string): Promise<string[]> => page.evaluate((selector) => (window as unknown as MarksPage).texts(selector), selector);
const clear = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as MarksPage).diagram.clearDiff(0));

const nth = (id: number, inner = ''): string => `.mdag-node[data-id="${id}"] ${inner}`.trim();
const ins = (text: string): string => `<span class="ins">${text}</span>`;
const del = (text: string): string => `<span class="del">${text}</span>`;
// 消えたものの前の空白。検索と文字の選択から外すので、普通の文字ではない
const GAP = '<span> </span>';

test('ノードの要素に、足した・動いた・変わったの目印が付く。名前のないルートは、足しても枠を付けない。既読で全部なくなる', async ({ page }) => {
    // 最上位の見出しがなくなり、項目が 2 つ並ぶので、名前のないルートが足される
    const before = doc('- 設計\n    - 画面\n- 作る\n    - 部品\n    - 残る\n    - 色 $a\n');
    const after = doc('- 設計\n    - 部品\n- 作る\n    - 残る\n    - 色 版 $a\n    - 新しい\n', HEAD.replace('# 計画\n\n', ''));
    await draw(page, before, after);
    const found = await page.evaluate(async () => {
        const { diagram } = window as unknown as MarksPage;
        const marks = () => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map((element) => [element.dataset.id, element.dataset.diff ?? null]));
        const want = Object.fromEntries(diagram.getDiff()?.nodes.map((node) => [String(node.id), node.status]) ?? []);
        const plain = [...document.querySelectorAll<HTMLElement>('[data-diff-plain]')].map((element) => Number(element.dataset.id));
        const uncounted = diagram.getDiff()?.nodes.filter((node) => !node.counted).map((node) => node.id);
        const shown = marks();
        await diagram.clearDiff(0);
        return { shown, want, plain, uncounted, cleared: Object.values(marks()), rest: document.querySelectorAll('[data-diff], [data-diff-plain], [data-diff-only]').length };
    });
    expect(new Set(Object.values(found.want))).toEqual(new Set(['added', 'moved', 'changed']));
    expect(Object.fromEntries(Object.entries(found.shown).filter(([, status]) => status !== null))).toEqual(found.want);
    expect(Object.values(found.shown)).toContain(null);
    expect(found.uncounted?.length).toBeGreaterThan(0);
    expect(found.plain).toEqual(found.uncounted);
    expect(found.cleared.every((status) => status === null)).toBe(true);
    expect(found.rest).toBe(0);
});

test('図の要素の目印は、図に描く変化があるときだけ付く。既読と、差分のない更新と、片付けで外れる', async ({ page }) => {
    const base = doc('- 設計 $a\n- 作る $b\n');
    const linked = base.replace('    legend:', '    relations:\n        depends:\n            - $a --> $b\n    legend:');
    const found = await page.evaluate(
        async ([base, linked, titled, listed]) => {
            const { lab } = window as unknown as MarksPage;
            const host = (): string | null | undefined => document.querySelector('#host')?.getAttribute('data-diff');
            const drawn = (before: string, after: string) => {
                const diagram = lab.draw(after, { diffFrom: before });
                return { diagram, mark: host() };
            };
            const [b, l, t, i] = [base, linked, titled, listed] as [string, string, string, string];
            const marks = { same: drawn(b, b).mark, title: drawn(b, t).mark, relation: drawn(b, l).mark, node: drawn(b, i).mark, off: '' as string | null | undefined };
            const { diagram } = drawn(b, i);
            await diagram.clearDiff(0);
            const cleared = host();
            diagram.update(b, { diffFrom: i });
            const again = host();
            diagram.update(b);
            marks.off = host();
            diagram.update(b, { diffFrom: i });
            diagram.destroy();
            return { ...marks, cleared, again, destroyed: host() };
        },
        [base, linked, base.replace('markdag:', 'title: 題\nmarkdag:'), `${base}- 足す\n`],
    );
    expect(found).toEqual({ same: null, title: null, relation: '', node: '', cleared: null, again: '', off: null, destroyed: null });
});

test.describe('タスクとマイルストーン', () => {
    test('タスクの記号は、進めても戻しても、足しても枠で囲む。消えた記号は取り消し線で前に置く', async ({ page }) => {
        const before = doc('## 記号\n\n- [ ] 進める\n- [x] 戻す\n- 足す\n- [/] 消す\n- [ ] そのまま\n\n## 番号付き\n\n1. [x] 番号\n2. 印\n');
        const after = doc('## 記号\n\n- [x] 進める\n- [ ] 戻す\n- [/] 足す\n- 消す\n- [ ] そのまま 版\n\n## 番号付き\n\n1. 番号\n2. [/] 印\n');
        await draw(page, before, after);
        expect(await html(page, nth(3, '.mdag-content'))).toBe('<span class="task-label">□(mdag-diff-new) 進める</span>');
        expect(await html(page, nth(4, '.mdag-content'))).toBe('<span class="task-label">□(mdag-diff-new) 戻す</span>');
        expect(await html(page, nth(5, '.mdag-content'))).toBe('<span class="task-label">□(mdag-diff-new) 足す</span>');
        expect(await html(page, nth(6, '.mdag-content'))).toBe(`${del('□ ')}消す`);
        expect(await html(page, nth(7, '.mdag-content'))).toBe(`<span class="task-label">□ そのまま${ins(' 版')}</span>`);
        // 番号の付いた項目では、番号の後ろ
        const numbered = await page.evaluate(() => {
            const { texts } = window as unknown as MarksPage;
            return texts('.mdag-content').slice(-2);
        });
        expect(numbered).toEqual(['1.  番号', '2.  印']);
        expect(await html(page, nth(9, '.mdag-content'))).toBe(`1. ${del('□ ')}番号`);
        expect(await html(page, nth(10, '.mdag-content'))).toBe('<span class="task-label">2. □(mdag-diff-new) 印</span>');
        await clear(page);
        expect(await html(page, nth(6, '.mdag-content'))).toBe('消す');
        expect(await html(page, nth(10, '.mdag-content'))).toBe('<span class="task-label">2. □ 印</span>');
    });

    test('マイルストーンは、付けたら目印、外したら取り消し線の ◆ を前に置く。GUI 編集では、記号のクリックでタスクを進められる', async ({ page }) => {
        const before = doc('- 付ける\n- **外す**\n- [ ] **外す 札**\n');
        const after = doc('- **付ける**\n- 外す\n- [ ] 外す 札\n');
        await draw(page, before, after);
        expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-diff-milestone]')].map(({ dataset }) => [dataset.id, dataset.diffMilestone]))).toEqual([['2', 'added']]);
        expect(await html(page, nth(3, '.mdag-content'))).toBe(`${del('◆ ')}外す`);
        await clear(page);
        expect(await page.locator('[data-diff-milestone]').count()).toBe(0);
        const source = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as MarksPage;
                const editor = lab.edit(after as string, { diffFrom: before });
                await lab.sleep(50);
                return { first: document.querySelector('.mdag-node[data-id="4"] .mdag-content')?.textContent, editor: editor.getSource() === after };
            },
            [before, after],
        );
        expect(source).toEqual({ first: '◆  外す 札', editor: true });
        await page.locator('.mdag-node[data-id="4"] .mdag-task-label > svg').click();
        await expect(page.locator('.mdag-node[data-id="4"]')).not.toHaveAttribute('data-task', 'todo');
    });
});

test('グループは、増えた色帯と名前に印を付け、外れたものを前の色で残す。色帯が 1 本もなくなっても残す', async ({ page }) => {
    const before = doc('- 甲 %be %ops\n    - 子\n- 乙 %be\n- 丙 %ops\n- 丁 %be\n');
    const after = doc('- 甲 %fe %qa\n    - 子 版\n- 乙\n- 丙\n- 丁 版 %be %fe\n');
    await draw(page, before, after);
    const bands = (): Promise<unknown> =>
        page.evaluate(() =>
            Object.fromEntries(
                [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map((element) => [
                    element.dataset.id,
                    [...element.querySelectorAll<HTMLElement>('.mdag-bands > i')].map((band) => [band.className.replace(/mdag-diff-/g, ''), band.title, band.style.background || band.style.borderColor, band.hasAttribute('data-diff-only')]),
                ]),
            ),
        );
    const [red, blue] = ['rgb(200, 0, 0)', 'rgb(0, 0, 200)'];
    expect(await bands()).toEqual({
        1: [],
        2: [['new', '表', blue, false], ['gone', '裏', red, true]],
        3: [['new', '表', blue, false], ['gone', '裏', red, true]],
        4: [['gone', '裏', red, true]],
        5: [],
        6: [['', '裏', red, false], ['new', '表', blue, false]],
    });
    expect(await html(page, nth(2, '.mdag-labels'))).toBe(`${ins('%検査')}${GAP}${del('%運用')}`);
    expect(await html(page, nth(5, '.mdag-labels'))).toBe(del('%運用'));
    await clear(page);
    expect(await bands()).toEqual({ 1: [], 2: [['', '表', blue, false]], 3: [['', '表', blue, false]], 4: [], 5: [], 6: [['', '裏', red, false], ['', '表', blue, false]] });
    expect(await html(page, nth(2, '.mdag-labels'))).toBe('%検査');
    expect(await page.evaluate(() => [document.querySelectorAll('.mdag-bands').length, document.querySelectorAll('.mdag-labels').length])).toEqual([3, 2]);
});

test.describe('タグ', () => {
    const line = (id: number): string => nth(id, '.mdag-tags');

    for (const direction of DIRECTIONS) test(`キーと値の単位で、増えた値と消えた値に印を付ける (向きは ${direction})`, async ({ page }) => {
        const before = directed(doc('- 甲 #env:prod,dev #p:1 #same:x\n- 乙 #env:prod,dev\n- 丙 #env\n- 丁 #env:a\n- 戊 #note:"a b"\n- 己\n'), direction);
        const after = directed(doc('- 甲 #env:prod,qa,"q a" #q:2,3 #same:x\n- 乙 #env:prod\n- 丙 #env:a,b\n- 丁 #env\n- 戊 #note:"a c"\n- 己 #新\n'), direction);
        await draw(page, before, after);
        // 縦の行では、タグの間が改行になる。消えたタグの前の空白は、CSS が行の区切りにする
        const between = direction === 'TB' ? '⏎' : ' ';
        expect(await html(page, line(2))).toBe(`#env:prod,${del('dev')}${ins('qa')},${ins('"q a"')}${between}${ins('#q:2,3')}${between}#same:x${GAP}${del('#p:1')}`);
        expect(await html(page, line(3))).toBe(`#env:prod${del(',dev')}`);
        expect(await html(page, line(4))).toBe(`#env:${ins('a')},${ins('b')}`);
        expect(await html(page, line(5))).toBe(`#env${del(':a')}`);
        expect(await html(page, line(6))).toBe(`#note:${del('"a b"')}${ins('"a c"')}`);
        expect(await html(page, line(7))).toBe(ins('#新'));
        await clear(page);
        expect(await html(page, line(2))).toBe(['#env:prod,qa,"q a"', '#q:2,3', '#same:x'].join(between));
    });

    test('GUI 編集の、タグごとに分けた行でも同じ印。切り替えても残る', async ({ page }) => {
        const before = doc('- 甲 #env:prod,dev #p:1 #same:x\n- 乙 #env:prod,dev #same:x\n');
        const after = doc('- 甲 #env:prod,qa #q:2 #same:x\n- 乙 #env:prod #same:x\n');
        await draw(page, before, after);
        const joined = await html(page, line(2));
        const states = await page.evaluate((selector) => {
            const { diagram, html } = window as unknown as MarksPage;
            diagram.view.setOptions({ interaction: 'edit' });
            const edited = html(selector);
            const tail = html('.mdag-node[data-id="3"] .mdag-tags');
            const keys = [...document.querySelectorAll<HTMLElement>(`${selector} .mdag-tag`)].map((tag) => tag.dataset.tagKey);
            diagram.view.setOptions({ interaction: 'view' });
            return { edited, keys, tail, back: html(selector) };
        }, line(2));
        const tag = (key: string, inner: string): string => `<span class="tag" data-tag-key="${key}">${inner}</span>`;
        expect(states.edited).toBe(`${tag('env', `#env:prod,${del('dev')}${ins('qa')}`)} ${tag('q', ins('#q:2'))} ${tag('same', '#same:x')}${GAP}${del('#p:1')}`);
        expect(states.keys).toEqual(['env', 'q', 'same']);
        // 終わりの値が消えたときも、そのタグの要素の中に置く
        expect(states.tail).toBe(`${tag('env', `#env:prod${del(',dev')}`)} ${tag('same', '#same:x')}`);
        expect(states.back).toBe(joined);
    });

    test('最後のタグが消えたノード: 開いて見せる設定では消えたタグだけの行、吹き出しの設定では吹き出しの中。既読で行ごとなくなる', async ({ page }) => {
        const before = doc('- 甲 #env:prod #p\n- 乙 #env:prod\n    > 詳細\n');
        const after = doc('- 甲\n- 乙\n    > 詳細\n');
        await draw(page, before, after);
        expect(await html(page, line(2))).toBe(del('#env:prod') + GAP + del('#p'));
        expect(await page.locator(line(2)).isVisible()).toBe(true);
        await clear(page);
        expect(await page.locator('.mdag-tags').count()).toBe(0);

        await draw(page, showTags(before, 'click'), showTags(after, 'click'), { details: 'click' });
        expect(await page.locator(line(2)).isVisible()).toBe(false);
        await page.locator(nth(2, '.mdag-note-mark')).click();
        expect(await html(page, '.mdag-popover .mdag-popover-tags')).toBe(del('#env:prod') + GAP + del('#p'));
        await page.locator(nth(2, '.mdag-note-mark')).click();
        // 詳細のあるノードでは、詳細と並ぶ。既読にすると、詳細だけを残して開いたまま
        await page.locator(nth(3, '.mdag-note-mark')).click();
        expect(await texts(page, '.mdag-popover .mdag-popover-tags')).toEqual(['#env:prod']);
        await clear(page);
        expect(await page.evaluate(() => [document.querySelector<HTMLElement>('.mdag-popover')?.hidden, document.querySelector('.mdag-popover .mdag-popover-tags')])).toEqual([false, null]);
    });

    test('吹き出しのタグの行にも同じ印が付き、既読でほどける', async ({ page }) => {
        await draw(page, showTags(doc('- 甲 #env:prod,dev\n'), 'click'), showTags(doc('- 甲 #env:prod,qa\n'), 'click'), { details: 'click' });
        await page.locator(nth(2, '.mdag-note-mark')).click();
        expect(await html(page, '.mdag-popover-tags')).toBe(`#env:prod,${del('dev')}${ins('qa')}`);
        await clear(page);
        expect(await html(page, '.mdag-popover-tags')).toBe('#env:prod,qa');
    });

    test('閉じた吹き出しには、消えたタグの文字も印も残らない。別のノードで開き直しても、既読のあとも同じ', async ({ page }) => {
        const [before, after] = ['- 甲 #env:prod,dev #p:1\n    > 詳細 前\n- 乙 #env:prod,dev\n', '- 甲 #env:prod,qa\n    > 詳細 後\n- 乙 #env:prod,qa\n'].map((body) => showTags(doc(body), 'click')) as [string, string];
        await draw(page, before, after, { details: 'click' });
        const marks = (): Promise<unknown> =>
            page.evaluate(() => {
                const popover = document.querySelector<HTMLElement>('.mdag-popover');
                return { hidden: popover?.hidden, marks: popover?.querySelectorAll('[data-diff-only], [class*="mdag-diff"]').length, tags: popover?.querySelector('.mdag-popover-tags')?.innerHTML };
            });
        const plain = { hidden: true, marks: 0, tags: '#env:prod,qa' };
        await page.locator(nth(2, '.mdag-note-mark')).click();
        expect(await html(page, '.mdag-popover-tags')).toContain(del('dev'));
        await page.locator(nth(2, '.mdag-note-mark')).click();
        expect(await marks()).toEqual(plain);
        // 開いたまま、別のノードの吹き出しに替えてから閉じる
        await page.locator(nth(2, '.mdag-note-mark')).click();
        await page.evaluate(() => document.querySelector<HTMLElement>('.mdag-node[data-id="3"] .mdag-note-mark')?.click());
        expect(await html(page, '.mdag-popover-tags')).toContain(del('dev'));
        await page.evaluate(() => document.querySelector<HTMLElement>('.mdag-node[data-id="3"] .mdag-note-mark')?.click());
        expect(await marks()).toEqual(plain);
        await clear(page);
        expect(await marks()).toEqual(plain);
        await page.evaluate((next) => void (window as unknown as MarksPage).diagram.update(next), doc('- 別の文書\n'));
        expect(await marks()).toEqual(plain);
    });

    const LOGOS = { 'set:gh': 11, 'set:aws': 12 };
    const keyed = (body: string, host: string, kind = 'kind: { icons: { one: gh, two: aws } }'): string =>
        doc(body, HEAD.replace('host: { icon: aws }', host).replace('kind: { icons: { one: gh, two: aws } }', kind));
    const drawLogos = (page: Page, before: string, after: string, isLate = false): Promise<void> =>
        page.evaluate(
            async ([before, after, logos, isLate]) => {
                const target = window as unknown as MarksPage;
                const waiting: Array<() => void> = [];
                const svgOf = (ref: string): string => target.lab.svg(logos[ref] ?? 0);
                target.diagram = target.lab.draw(after, { diffFrom: before, resolveIcon: (ref) => (isLate ? new Promise((resolve) => waiting.push(() => resolve(svgOf(ref)))) : svgOf(ref)) });
                for (const arrive of waiting) arrive();
                await target.lab.sleep(30);
            },
            [before, after, LOGOS as Record<string, number>, isLate] as const,
        );
    const logosOf = (page: Page, area: string): Promise<{ gone: number[]; added: number[]; all: number[]; words: number; text: string }> =>
        page.evaluate((area) => {
            const { widths } = window as unknown as MarksPage;
            const line = document.querySelector(area);
            return {
                gone: widths(`${area} .mdag-diff-del .mdag-icon`),
                added: widths(`${area} .mdag-diff-logo`),
                all: widths(`${area} .mdag-icon`),
                words: [...(line?.querySelectorAll('.mdag-diff-ins, .mdag-diff-del') ?? [])].filter((mark) => mark.textContent !== '').length,
                text: line?.textContent ?? '',
            };
        }, area);

    for (const direction of DIRECTIONS) for (const isLate of [false, true]) {
        test(`値の変わらないタグで、ロゴの対応だけが替わったときも、消えたロゴを取り消し線で前に置き、増えたロゴに目印を付ける (${isLate ? '遅れて届く' : '初めからある'}ロゴ、向きは ${direction})`, async ({ page }) => {
            const body = '- 甲 #p #host:bob #x\n';
            const text = '#p #host:bob #x';
            const under = (...args: Parameters<typeof keyed>): string => directed(keyed(...args), direction);
            await drawLogos(page, under(body, 'host: { icon: gh }'), under(body, 'host: { icon: aws }'), isLate);
            expect(await logosOf(page, line(2))).toEqual({ gone: [11], added: [12], all: [11, 12], words: 0, text });
            // 縦の行では、消えたロゴも、そのタグの要素の中に置く
            const host = `${line(2)} ${direction === 'TB' ? '> [data-tag-key="host"]' : ''}`.trim();
            expect(await page.evaluate((host) => document.querySelector(host)?.innerHTML.replace(/<span.*<\/span>/, '□'), host)).toBe(direction === 'TB' ? '□#host:bob' : '#p □#host:bob #x');
            await clear(page);
            expect(await logosOf(page, line(2))).toEqual({ gone: [], added: [], all: [12], words: 0, text });

            // 外しただけ、付けただけ。縦の図でも、今の文書のロゴのない行は、タグごとに分けずに改行でつなぐ
            await drawLogos(page, under(body, 'host: { icon: gh }'), under(body, 'host: {}'), isLate);
            expect(await logosOf(page, line(2))).toEqual({ gone: [11], added: [], all: [11], words: 0, text: direction === 'TB' ? text.replaceAll(' ', '\n') : text });
            await drawLogos(page, under(body, 'host: {}'), under(body, 'host: { icon: gh }'), isLate);
            expect(await logosOf(page, line(2))).toEqual({ gone: [], added: [11], all: [11], words: 0, text });

            // 値のロゴ。同じタグの、変わらないロゴには付けない
            const valued = '- 甲 #kind:one,two\n';
            await drawLogos(page, under(valued, '', 'kind: { icons: { one: gh, two: aws } }'), under(valued, '', 'kind: { icons: { one: aws, two: aws } }'), isLate);
            expect(await logosOf(page, line(2))).toMatchObject({ gone: [11], added: [12], all: [11, 12, 12] });
        });
    }

    test('ロゴの対応だけが替わったタグの印は、GUI 編集のタグごとの要素でも、吹き出しでも同じ', async ({ page }) => {
        const body = '- 甲 #p #host:bob #x\n';
        const [before, after] = [keyed(body, 'host: { icon: gh }'), keyed(body, 'host: { icon: aws }')];
        await drawLogos(page, before, after);
        await page.evaluate(() => (window as unknown as MarksPage).diagram.view.setOptions({ interaction: 'edit' }));
        expect(await logosOf(page, `${line(2)} [data-tag-key="host"]`)).toEqual({ gone: [11], added: [12], all: [11, 12], words: 0, text: '#host:bob' });
        await drawLogos(page, showTags(before, 'click'), showTags(after, 'click'));
        await page.locator(nth(2, '.mdag-note-mark')).click();
        expect(await logosOf(page, '.mdag-popover-tags')).toMatchObject({ gone: [11], added: [12] });
    });

    // ロゴの絵 (幅で見分ける) は、前の相対パスは diffFrom の logos、後は resolveIcon から。書いていなければ引けない
    interface Pictures {
        base?: Record<string, number>;
        next?: Record<string, number>;
    }
    const marksWith = (page: Page, before: string, after: string, { base = {}, next = {} }: Pictures, options: RenderOptions = {}): Promise<{ gone: number[]; added: number[]; all: number[]; host: boolean; node: boolean; icons: unknown }> =>
        page.evaluate(
            ([before, after, base, next, options]) => {
                const target = window as unknown as MarksPage;
                const { lab, widths } = target;
                const logos = Object.fromEntries(Object.entries(base).map(([ref, width]) => [ref, lab.svg(width)]));
                target.diagram = lab.draw(after, { ...options, diffFrom: { source: before, logos }, resolveIcon: (ref) => (next[ref] === undefined ? null : lab.svg(next[ref])) });
                const line = '.mdag-node[data-id="2"] .mdag-tags';
                const change = target.diagram.getDiff()?.nodes.find(({ id }) => id === 2);
                return {
                    gone: widths(`${line} .mdag-diff-del .mdag-icon`),
                    added: widths(`${line} .mdag-diff-logo`),
                    all: widths(`${line} .mdag-icon`),
                    host: document.querySelector('#host')?.hasAttribute('data-diff') ?? false,
                    node: document.querySelector('.mdag-node[data-id="2"]')?.hasAttribute('data-diff') ?? false,
                    icons: change?.icons?.find(({ surface }) => surface === 'tags') ?? null,
                };
            },
            [before, after, base, next, options] as const,
        );
    const SETS = { 'set:gh': 11, 'set:aws': 12 };
    const GH_OLD = '{ gh: "set:gh-old"';

    // 前後のタグの行、ロゴの対応、絵 → 消えたロゴ、目印の付くロゴ、行に出る全部
    const LOGO_CASES: Array<{ name: string; before: string; after: string; pictures: Pictures; gone: number[]; added: number[]; all: number[] }> = [
        {
            name: '2 つの値のロゴを入れ替えた',
            before: keyed('- 甲 #kind:one,two\n', '', 'kind: { icons: { one: gh, two: aws } }'),
            after: keyed('- 甲 #kind:one,two\n', '', 'kind: { icons: { one: aws, two: gh } }'),
            pictures: { next: SETS }, gone: [11, 12], added: [12, 11], all: [11, 12, 12, 11],
        },
        {
            name: '値のロゴが、キーのロゴに替わった',
            before: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: gh } }'),
            after: keyed('- 甲 #kind:one\n', '', 'kind: { icon: gh }'),
            pictures: { next: SETS }, gone: [11], added: [11], all: [11, 11],
        },
        {
            name: '1 つの値からロゴが外れ、増えた値に同じロゴが付いた',
            before: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: gh } }'),
            after: keyed('- 甲 #kind:one,two\n', '', 'kind: { icons: { two: gh } }'),
            pictures: { next: SETS }, gone: [11], added: [11], all: [11, 11],
        },
        {
            name: 'ほかのタグの値だけが替わり、前の絵が渡されていない',
            before: keyed('- 甲 #host:bob #env:a\n', 'host: { icon: own }'),
            after: keyed('- 甲 #host:bob #env:b\n', 'host: { icon: own }'),
            pictures: { next: { './own.svg': 13 } }, gone: [], added: [], all: [13],
        },
        {
            name: 'ほかのタグの値だけが替わり、後の絵が引けない',
            before: keyed('- 甲 #host:bob #env:a\n', 'host: { icon: own }'),
            after: keyed('- 甲 #host:bob #env:b\n', 'host: { icon: own }'),
            pictures: { base: { './own.svg': 13 } }, gone: [], added: [], all: [],
        },
        {
            name: '同じタグの値だけが替わり、キーのロゴの前の絵が渡されていない',
            before: keyed('- 甲 #host:bob\n', 'host: { icon: own }'),
            after: keyed('- 甲 #host:alice\n', 'host: { icon: own }'),
            pictures: { next: { './own.svg': 13 } }, gone: [], added: [], all: [13],
        },
        {
            name: '値が、同じロゴの別の値に替わった',
            before: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: gh, two: gh } }'),
            after: keyed('- 甲 #kind:two\n', '', 'kind: { icons: { one: gh, two: gh } }'),
            pictures: { next: SETS }, gone: [], added: [], all: [11],
        },
        {
            name: '値が替わり、同じ名前のロゴの定義も替わった',
            before: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: gh, two: gh } }').replace('{ gh: "set:gh"', GH_OLD),
            after: keyed('- 甲 #kind:two\n', '', 'kind: { icons: { one: gh, two: gh } }'),
            pictures: { next: { ...SETS, 'set:gh-old': 14 } }, gone: [14], added: [11], all: [14, 11],
        },
        {
            name: '後のドキュメントで使わないロゴの付いた値とタグが消えた',
            before: keyed('- 甲 #kind:one,two #host:bob\n', 'host: { icon: own }').replace('own: "./own.svg"', 'own: "set:own"'),
            after: keyed('- 甲 #kind:two\n', 'host: { icon: own }').replace('own: "./own.svg"', 'own: "set:own"'),
            pictures: { next: { ...SETS, 'set:own': 13 } }, gone: [11, 13], added: [], all: [11, 12, 13],
        },
        {
            name: '同じ値を 2 つ書いた',
            before: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: gh } }'),
            after: keyed('- 甲 #kind:one,one,two\n', '', 'kind: { icons: { one: gh } }'),
            pictures: { next: SETS }, gone: [], added: [], all: [11, 11],
        },
        {
            name: '同じ値を 2 つ書いたタグで、値のロゴが替わった',
            before: keyed('- 甲 #kind:one,one\n', '', 'kind: { icons: { one: gh } }'),
            after: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: aws } }'),
            pictures: { next: SETS }, gone: [11], added: [12], all: [11, 12],
        },
        {
            name: '残った値のロゴが、消えた値のロゴに替わった',
            before: keyed('- 甲 #kind:one,two\n', '', 'kind: { icons: { one: gh, two: aws } }'),
            after: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: aws } }'),
            pictures: { next: SETS }, gone: [11, 12], added: [12], all: [11, 12, 12],
        },
        {
            name: '値が、同じロゴの別の値に替わり、前の絵が渡されていない',
            before: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: own, two: own } }'),
            after: keyed('- 甲 #kind:two\n', '', 'kind: { icons: { one: own, two: own } }'),
            pictures: { next: { './own.svg': 13 } }, gone: [], added: [], all: [13],
        },
        {
            name: '値が、同じロゴの別の値に替わり、後の絵が引けない',
            before: keyed('- 甲 #kind:one\n', '', 'kind: { icons: { one: own, two: own } }'),
            after: keyed('- 甲 #kind:two\n', '', 'kind: { icons: { one: own, two: own } }'),
            pictures: { base: { './own.svg': 13 } }, gone: [], added: [], all: [],
        },
        {
            name: 'ロゴの絵だけが替わった',
            before: keyed('- 甲 #host:bob\n', 'host: { icon: gh }').replace('{ gh: "set:gh"', GH_OLD),
            after: keyed('- 甲 #host:bob\n', 'host: { icon: gh }'),
            pictures: { next: { ...SETS, 'set:gh-old': 14 } }, gone: [], added: [11], all: [11],
        },
        {
            name: 'ロゴの絵が替わり、後の絵が引けない',
            before: keyed('- 甲 #host:bob\n', 'host: { icon: gh }').replace('{ gh: "set:gh"', GH_OLD),
            after: keyed('- 甲 #host:bob\n', 'host: { icon: gh }'),
            pictures: { next: { 'set:gh-old': 14 } }, gone: [14], added: [], all: [14],
        },
        {
            name: '対応が替わり、後の絵が引けない',
            before: keyed('- 甲 #host:bob\n', 'host: { icon: gh }'),
            after: keyed('- 甲 #host:bob\n', 'host: { icon: aws }'),
            pictures: { next: { 'set:gh': 11 } }, gone: [11], added: [], all: [11],
        },
    ];
    for (const { name, before, after, pictures, gone, added, all } of LOGO_CASES) {
        test(`ロゴは、キーと値ごとに前と後を比べる: ${name}`, async ({ page }) => {
            for (const interaction of ['view', 'edit'] as const) {
                const found = await marksWith(page, before, after, pictures, { interaction });
                expect({ gone: found.gone, added: found.added, all: found.all }, interaction).toEqual({ gone, added, all });
                // ロゴだけの変化は、印が出るときに限ってノードに目印を付ける
                if (found.icons !== null) expect([found.host, found.node]).toEqual([gone.length + added.length > 0, gone.length + added.length > 0]);
            }
        });
    }

    test('乱数で作った 200 組: 消えた文字を除くと後のタグの行になり、囲んだ値が差分の値と一致する (分けた行でも)', async ({ page }) => {
        let seed = 7;
        const random = (count: number): number => (seed = (seed * 48271) % 2147483647) % count;
        const VALUES = ['prod', 'dev', '"q a"', 'one', 'two', '"a,b"', '1', '日本', '🚀'];
        const KEYS = ['env', 'kind', 'host', 'x', '新'];
        const line = (): string => {
            const keys = KEYS.filter(() => random(3) > 0);
            return keys.map((key) => { const values = VALUES.filter(() => random(4) === 0); return values.length === 0 ? `#${key}` : `#${key}:${values.join(',')}`; }).join(' ');
        };
        const pairs = Array.from({ length: 200 }, () => [doc(`- 甲 ${line()}\n`), doc(`- 甲 ${line()}\n`)] as const);
        const wrong = await page.evaluate((pairs) => {
            const { lab } = window as unknown as DiffLabWindow;
            const wrong: string[] = [];
            const svg = lab.svg(3);
            for (const interaction of ['view', 'edit'] as const) for (const [before, after] of pairs) {
                const want = lab.draw(after, { interaction, resolveIcon: () => svg });
                const text = document.querySelector('.mdag-node[data-id="2"] .mdag-tags')?.textContent ?? '';
                want.destroy();
                const diagram = lab.draw(after, { interaction, diffFrom: before, resolveIcon: () => svg });
                const line = document.querySelector('.mdag-node[data-id="2"] .mdag-tags')?.cloneNode(true) as Element | undefined;
                const tags = diagram.getDiff()?.nodes.find((node) => node.id === 2)?.tags ?? [];
                const inserted = [...(line?.querySelectorAll('.mdag-diff-ins') ?? [])].length;
                const added = tags.reduce((sum, tag) => sum + (tag.status === 'added' ? 1 : tag.added.length), 0);
                for (const gone of line?.querySelectorAll('[data-diff-only]') ?? []) gone.remove();
                if ((line?.textContent ?? '').trim() !== text || inserted !== added) wrong.push([before.split('\n').at(-2), after.split('\n').at(-2), line?.innerHTML, inserted, added].join('\n'));
            }
            return wrong;
        }, pairs);
        expect(wrong.slice(0, 3), `${wrong.length} 件`).toEqual([]);
    });
});

test.describe('ロゴ', () => {
    // ロゴの幅で、どの絵かを見分ける。消えた・増えたの順に並べて返す
    const logosIn = (page: Page, selector: string): Promise<number[]> =>
        page.evaluate((selector) => (window as unknown as MarksPage).lab.logos(selector), selector);

    test('消えたロゴの絵は、前の logos か、resolveIcon で取った絵。どちらもなければ書いたとおりの文字', async ({ page }) => {
        const before = doc('- 甲 :own: の :gh: 終\n');
        const after = doc('- 甲 :aws: の 終\n');
        const found = await page.evaluate(
            ([before, after]) => {
                const target = window as unknown as MarksPage;
                const { lab } = target;
                const asked: string[] = [];
                const resolveIcon = (ref: string): string => {
                    asked.push(ref);
                    return lab.svg(ref === 'set:gh' ? 11 : 12);
                };
                target.diagram = lab.draw(after as string, { diffFrom: { source: before as string, logos: { './own.svg': lab.svg(13) } }, resolveIcon });
                const logos = lab.logos('.mdag-content');
                const gone = lab.logos('.mdag-content .mdag-diff-del');
                const added = target.widths('.mdag-content .mdag-diff-logo');
                lab.draw(after as string, { diffFrom: before as string });
                return { asked: asked.sort(), logos, gone, added, texts: target.texts('.mdag-content .mdag-diff-del') };
            },
            [before, after],
        );
        expect(found.logos.length).toBe(3);
        expect(found.gone.sort()).toEqual([11, 13]);
        expect(found.added).toEqual([12]);
        expect(found.asked).toEqual(['set:aws', 'set:gh']);
        expect(found.texts.join('')).toMatch(/:own:.*:gh:/);
    });

    for (const direction of DIRECTIONS) test(`遅れて届いたロゴは、消えたロゴと残像では前の絵、増えたロゴでは印を付けたまま描き直す。タグの行の印も残る (向きは ${direction})`, async ({ page }) => {
        const before = directed(doc('- 甲 :gh: 終 #kind:one #host:a\n- 消える :gh: 項 #host:b\n'), direction);
        const after = directed(doc('- 甲 :aws: 終 #kind:two #host:c\n'), direction);
        // 縦の行では、同じ中身がタグごとの要素に入る
        const tag = (key: string, inner: string): string => (direction === 'TB' ? `<span class="tag" data-tag-key="${key}">${inner}</span>` : inner);
        const found = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as MarksPage;
                const { lab } = target;
                const waiting = new Map<string, (svg: string) => void>();
                target.diagram = lab.draw(after as string, { diffFrom: before, resolveIcon: (ref) => new Promise((resolve) => waiting.set(ref, resolve)) });
                const early = { gone: target.texts('.mdag-nodes .mdag-content .mdag-diff-del'), ghost: target.texts('.mdag-diff-ghost .mdag-content') };
                waiting.get('set:gh')?.(lab.svg(11));
                waiting.get('set:aws')?.(lab.svg(12));
                await lab.sleep(50);
                const late = {
                    gone: lab.logos('.mdag-nodes .mdag-content .mdag-diff-del'),
                    added: target.widths('.mdag-nodes .mdag-content .mdag-diff-logo'),
                    ghost: lab.logos('.mdag-diff-ghost .mdag-content'),
                    ghostTags: lab.logos('.mdag-diff-ghost .mdag-tags'),
                    tags: target.html('.mdag-nodes .mdag-tags')?.replace(/<span class="icon"[^>]*>□<\/span>/g, '◎').replace(/<span class="icon mdag-diff-logo"[^>]*>□<\/span>/g, '★'),
                    goneTags: lab.logos('.mdag-nodes .mdag-tags .mdag-diff-del'),
                };
                await target.diagram.clearDiff(0);
                return { early, late, cleared: [document.querySelectorAll('.mdag-diff-logo').length, lab.logos('.mdag-nodes .mdag-content').join(), lab.logos('.mdag-nodes .mdag-tags').join()] };
            },
            [before, after],
        );
        expect(found.early).toEqual({ gone: [':gh:'], ghost: ['消える :gh: 項'] });
        expect(found.late).toEqual({
            gone: [11],
            added: [12],
            ghost: [11],
            ghostTags: [12],
            // 値に付いていたロゴ (one の gh) は、消えたロゴとしてタグの前に置く
            tags: `${tag('kind', `${del('◎')}★#kind:${del('one')}${ins('two')}`)} ${tag('host', `◎#host:${del('a')}${ins('c')}`)}`,
            goneTags: [11],
        });
        expect(found.cleared).toEqual([0, '12', '12,12']);
    });

    test('同じ名前で前と後の絵が違うとき、消えたロゴは前の絵のまま。前の絵が渡されていない相対パスは、今の絵にせず文字で出す', async ({ page }) => {
        const body = (first: string): string => `- 甲の 項目 ${first}終\n- 乙の 項目 :gh: と :own:\n`;
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab, texts } = window as unknown as MarksPage;
                const waiting: Array<() => void> = [];
                const widths: Record<string, number> = { 'set:gh': 11, 'set:gh-old': 12, './own.svg': 13 };
                lab.draw(after as string, { diffFrom: before, resolveIcon: (ref) => new Promise((resolve) => waiting.push(() => resolve(lab.svg(widths[ref] ?? 0)))) });
                for (const arrive of waiting) arrive();
                await lab.sleep(50);
                const gone = '.mdag-node[data-id="2"] .mdag-diff-del';
                return { gone: lab.logos(gone), text: texts(gone), now: lab.logos('.mdag-node[data-id="3"]') };
            },
            [doc(body(':gh: :own: '), HEAD.replace('gh: "set:gh"', 'gh: "set:gh-old"')), doc(body(''))],
        );
        expect(found.now).toEqual([11, 13]);
        expect(found.gone).toEqual([12]);
        expect(found.text.join('')).toContain(':own:');
    });

    test('絵の変わったロゴは、増えたロゴと同じ目印を付けて、元のまま残す (見出し、詳細、タグ、吹き出し)', async ({ page }) => {
        const body = '- 甲の 項目 :gh: と :aws: #kind:one #host:a\n    > 詳細 :gh: 終\n';
        const before = doc(body, HEAD.replace('gh: "set:gh"', 'gh: "set:gh-old"'));
        const found = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as MarksPage;
                const diagram = target.lab.draw(after as string, { details: 'click', diffFrom: before, resolveIcon: (ref) => target.lab.svg(ref === 'set:gh' ? 11 : 12) });
                document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-note-mark')?.click();
                const count = () => ['.mdag-task-label, .mdag-node .mdag-content', '.mdag-node .mdag-details', '.mdag-tags', '.mdag-popover'].map((area) => document.querySelectorAll(`:is(${area}) .mdag-diff-logo`).length);
                const shown = { count: count(), widths: target.widths('.mdag-diff-logo'), gone: document.querySelectorAll('.mdag-diff-del').length };
                await diagram.clearDiff(0);
                return { shown, cleared: count() };
            },
            [before, doc(body)],
        );
        // 見出しと詳細で 2 つ、そのうち詳細の中が 1 つ
        expect(found).toEqual({ shown: { count: [2, 1, 1, 1], widths: [11, 11, 11, 11], gone: 0 }, cleared: [0, 0, 0, 0] });
    });

    test('薄れている間に届いたロゴでは、付いていた印を残して描き直し、薄れ終わりで全部外れる', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as MarksPage;
                const waiting: Array<() => void> = [];
                const diagram = lab.draw(after as string, { diffFrom: before, resolveIcon: () => new Promise((resolve) => waiting.push(() => resolve(lab.svg(12)))) });
                const count = (): number[] => ['.mdag-tags .mdag-diff-ins', '.mdag-tags .mdag-diff-del', '.mdag-content .mdag-diff-logo'].map((selector) => document.querySelectorAll(selector).length);
                const shown = count();
                const cleared = diagram.clearDiff(150);
                await Promise.resolve();
                for (const arrive of waiting) arrive();
                await lab.sleep(20);
                const fading = { marks: count(), logos: lab.logos('.mdag-tags').length > 0 };
                await cleared;
                return { shown, fading, after: count(), rest: document.querySelectorAll('[data-diff-only]').length };
            },
            [doc('- 甲の 項目 #kind:one #x:1\n'), doc('- 甲の 項目 :aws: #kind:two #x:2\n')],
        );
        // 絵が届くと、値に付いていた前のロゴ (gh) も消えたロゴとして出る
        expect(found).toEqual({ shown: [2, 2, 1], fading: { marks: [2, 3, 1], logos: true }, after: [0, 0, 0], rest: 0 });
    });

    test('残像では、原文の HTML でロゴの印と同じ形に書かれたものを、HTML に組み立てない', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as MarksPage;
                Object.assign(window, { fired: 0 });
                lab.draw(after as string, { diffFrom: before });
                await lab.sleep(100);
                const ghost = document.querySelector('.mdag-diff-ghost');
                return { fired: (window as unknown as { fired: number }).fired, images: ghost?.querySelectorAll('img').length, text: ghost?.textContent?.includes('偽の印') };
            },
            [doc(`- 残る\n- 消える 項目\n    <span class="mdag-icon" data-icon="x&quot;><img src=x onerror=window.fired++>">偽の印</span>\n`), doc('- 残る\n')],
        );
        expect(found).toEqual({ fired: 0, images: 0, text: true });
    });

    test('吹き出しの詳細で消えたロゴも、遅れて届いた前の絵になる', async ({ page }) => {
        await page.evaluate(
            ([before, after]) => {
                const target = window as unknown as MarksPage & { arrive: () => void };
                target.diagram = target.lab.draw(after as string, { details: 'click', diffFrom: before, resolveIcon: () => new Promise((resolve) => (target.arrive = () => resolve(target.lab.svg(11)))) });
            },
            [doc('- 甲\n    > 詳細 :gh: 終\n'), doc('- 甲\n    > 詳細 終\n')],
        );
        await page.locator(nth(2, '.mdag-note-mark')).click();
        expect(await texts(page, '.mdag-popover .mdag-diff-del')).toEqual([':gh: ']);
        await page.evaluate(async () => {
            const { lab, arrive } = window as unknown as MarksPage & { arrive: () => void };
            arrive();
            await lab.sleep(20);
        });
        expect(await logosIn(page, '.mdag-popover .mdag-diff-del')).toEqual([11]);
    });
});

test.describe('箱の終わりの短い文字', () => {
    const chips = (page: Page, id: number): Promise<string[]> => texts(page, nth(id, '.mdag-diff-chip'));

    test('画面に出ない変化と、見えていない詳細とタグを出す。見せ方を切り替えると替わる', async ({ page }) => {
        const before = doc('## 前半\n\n- 甲の 項目 $a\n- 乙の 項目 $b\n    - 乙の 子\n- 丙の 項目\n    > 前の 詳細\n- 丁の 項目 #env:a\n- 戊の 項目\n\n## 己の 項目\n\n- 己の 子\n');
        const after = doc('## 前半\n\n- 甲の 項目 $x\n- 乙の 項目 <!-- markdag: foldAll -->\n    - 乙の 子\n- 丙の 項目 $c\n    > 後の 詳細\n- 丁の 項目 #env:b\n- 戊の 項目 #env\n    > 足した\n- 己の 項目\n    - 己の 子\n');
        await draw(page, showTags(before, 'click'), showTags(after, 'click'), { details: 'click' });
        const idOf = await page.evaluate(() => Object.fromEntries(((window as unknown as MarksPage).diagram.view.getDocument()?.parsed.nodes ?? []).map((node) => [node.refText, node.id])));
        const all = async (): Promise<Record<string, string[]>> => {
            const found: Record<string, string[]> = {};
            for (const name of ['甲', '乙', '丙', '丁', '戊', '己']) found[name] = await chips(page, idOf[`${name}の 項目`] ?? 0);
            return found;
        };
        const fixed = { 甲: ['$id a → x'], 乙: ['$id b → なし', '折りたたみ なし → 配下も'], 己: ['見出し → 項目'] };
        expect(await all()).toEqual({ ...fixed, 丙: ['詳細', '$id なし → c'], 丁: ['タグ'], 戊: ['詳細', 'タグ'] });
        await page.evaluate(() => (window as unknown as MarksPage).diagram.view.setOptions({ details: 'always' }));
        expect(await all()).toEqual({ ...fixed, 丙: ['$id なし → c'], 丁: [], 戊: [] });
        await page.evaluate(
            ([before, after]) => {
                const { diagram } = window as unknown as MarksPage;
                diagram.view.setOptions({ details: 'click' });
                diagram.update(after as string, { diffFrom: before });
            },
            [before, after],
        );
        expect(await all()).toEqual({ ...fixed, 丙: ['詳細', '$id なし → c'], 丁: [], 戊: ['詳細'] });
        await clear(page);
        expect(await page.locator('.mdag-diff-chips, .mdag-diff-chip').count()).toBe(0);
    });

    test('薄く表示のタスクでは、そのノードの見せ方で決まる', async ({ page }) => {
        const head = HEAD.replace('    legend:', "    tasks: { dim: { states: ['x'], details: click, tags: click } }\n    legend:");
        const body = (word: string, value: string): string => doc(`- [x] 済み #env:${value}\n    > 詳細 ${word}\n- [ ] まだ #env:${value}\n    > 詳細 ${word}\n`, head);
        await draw(page, body('一', 'a'), body('二', 'b'), { details: 'always' });
        expect(await chips(page, 2)).toEqual(['詳細', 'タグ']);
        expect(await chips(page, 3)).toEqual([]);
        expect(await page.evaluate(() => [...document.querySelectorAll('.mdag-tags')].map((line) => line.querySelectorAll('.mdag-diff-ins').length))).toEqual([1, 1]);
    });

    test('decorateNode のバッジの後ろに並び、箱の大きさに入る。バッジを付け直しても替わらない', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as MarksPage;
                const width = () => document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-box')?.offsetWidth ?? 0;
                const hooks = { decorateNode: () => ({ badge: '札' }) };
                lab.draw(after as string, { hooks });
                const plain = width();
                const diagram = lab.draw(after as string, { diffFrom: before, hooks });
                const order = () => {
                    const [badge, chips] = ['.mdag-badge', '.mdag-diff-chips'].map((name) => document.querySelector(`.mdag-node[data-id="2"] ${name}`)?.getBoundingClientRect());
                    return badge !== undefined && chips !== undefined && chips.left >= badge.right;
                };
                const first = order();
                diagram.view.refreshDecorations();
                const [box, chips] = ['.mdag-box', '.mdag-diff-chips'].map((name) => document.querySelector(`.mdag-node[data-id="2"] ${name}`)?.getBoundingClientRect());
                const inside = box !== undefined && chips !== undefined && chips.right <= box.right + 1;
                return { first, again: order(), grows: width() > plain + 20, inside };
            },
            [doc('- 甲 $a\n'), doc('- 甲 $b\n')],
        );
        expect(found).toEqual({ first: true, again: true, grows: true, inside: true });
    });
});

test('閉じた枝の件数は、どの開閉でも visibleDiff と一致する。0 の種類は書かず、その開閉の丸に目印が付く', async ({ page }) => {
    const before = doc('- 設計\n    - 画面 一\n        - 枠\n        - 色\n    - 消える\n- 作る\n    - 部品\n        - 小 一\n    - 動く 項目\n- 出す\n    - 告知\n');
    const after = doc('- 設計\n    - 画面 二\n        - 枠\n        - 線\n        - 影\n    - 動く 項目\n- 作る\n    - 部品\n        - 小 二\n- 出す\n    - 告知\n');
    await draw(page, before, after);
    const found = await page.evaluate(async () => {
        const { diagram } = window as unknown as MarksPage;
        const parents = [...new Set((diagram.view.getDocument()?.parsed.nodes ?? []).flatMap((node) => (node.parent === null ? [] : [node.parent])))];
        const wrong: unknown[] = [];
        const seen = new Set<string>();
        for (let bits = 0; bits < 2 ** parents.length; bits += 1) {
            const folded = parents.filter((_, index) => (bits >> index) % 2 === 1);
            diagram.view.setFolded(folded);
            const closed = (diagram.getVisibleDiff() as VisibleDiff).closed;
            const want = Object.fromEntries(
                closed.flatMap(({ id, added, changed, moved, removed }) => {
                    const parts = [added && `+${added}`, changed && `~${changed}`, moved && `↪${moved}`, removed && `−${removed}`].filter(Boolean);
                    return parts.length === 0 ? [] : [[id, `▸ ${parts.join(' ')}`]];
                }),
            );
            const isShown = (element: HTMLElement): boolean => element.closest<HTMLElement>('.mdag-node')?.style.display !== 'none';
            const got = Object.fromEntries([...document.querySelectorAll<HTMLElement>('.mdag-diff-chip[data-diff-chip="closed"]')].filter(isShown).map((chip) => [chip.closest<HTMLElement>('.mdag-node')?.dataset.id, chip.textContent]));
            const circles = [...document.querySelectorAll<SVGElement>('.mdag-fold[data-diff="closed"]')].map((circle) => circle.dataset.id);
            if (JSON.stringify(got) !== JSON.stringify(want) || JSON.stringify(circles) !== JSON.stringify(Object.keys(want))) wrong.push({ folded, want, got, circles });
            for (const text of Object.values(want)) seen.add(text);
        }
        await diagram.clearDiff(0);
        return { wrong, seen: [...seen], cases: 2 ** parents.length, rest: document.querySelectorAll('.mdag-diff-chip, .mdag-fold[data-diff]').length };
    });
    expect(found.wrong.slice(0, 3), `${found.wrong.length} 件 / ${found.cases}`).toEqual([]);
    expect(found.cases).toBeGreaterThan(30);
    expect(found.seen.some((text) => /\+\d ~\d ↪\d −\d/.test(text))).toBe(true);
    expect(found.seen).toContain('▸ ~1');
    expect(found.rest).toBe(0);
});

test('残像には、前の色帯、グループの名前、タグ、ロゴ、タスクの記号が、後のドキュメントの見せ方で出る。動いた元は名前だけ', async ({ page }) => {
    const gone = '- [x] 消える :gh: 項目 %be %ops #env:a,b #host:h\n';
    const before = doc(`- 残る\n    - 動く 項目 %be #env:a\n${gone}- 親\n    - 子\n`);
    const after = doc('- 残る\n- 親\n    - 子\n    - 動く 項目 %be #env:a\n');
    const found = await page.evaluate(
        ([before, after, hidden]) => {
            const { lab, html } = window as unknown as MarksPage;
            const resolveIcon = (): string => lab.svg(11);
            lab.draw(before as string, { resolveIcon });
            const parts = ['.mdag-bands', '.mdag-content', '.mdag-labels', '.mdag-tags'];
            const read = (node: string) => parts.map((part) => html(`${node} ${part}`)?.replace(/<span class="(task-label|emoji)">(.*?)<\/span>$/, '$2'));
            const was = read('.mdag-node[data-id="4"]');
            const diagram = lab.draw(after as string, { diffFrom: before, resolveIcon });
            const ghost = read('.mdag-diff-ghost[data-diff="removed"]');
            const moved = document.querySelector('.mdag-diff-ghost[data-diff="moved"] .mdag-box');
            const line = () => document.querySelector<HTMLElement>('.mdag-diff-ghost[data-diff="removed"] .mdag-tags')?.offsetWidth ?? 0;
            const shown = line();
            const icons = lab.logos('.mdag-diff-ghost').length;
            diagram.update(hidden as string, { diffFrom: before });
            return { was, ghost, moved: [moved?.textContent, moved?.children.length], shown: shown > 0, hidden: line(), icons };
        },
        [before, after, showTags(after, 'click')],
    );
    expect(found.was.every((part) => typeof part === 'string' && part !== '')).toBe(true);
    expect(found.ghost).toEqual(found.was);
    expect(found).toMatchObject({ moved: ['↪ 動く 項目', 1], shown: true, hidden: 0, icons: 2 });
});

test('既読にした図が、差分を出さずに描いた図と一致する (見せ方と操作の 6 通り)。薄れている間に開いた枝には印を付けない', async ({ page }) => {
    const before = doc(
        '- [ ] 甲 :gh: 一 %be %ops #env:a,b #host:h $a\n    > 詳細 :gh: 一\n- 乙 🚀 #env:a\n- **丙**\n- [x] 丁 %be\n    - 子 一 :own: #kind:one\n    - 消える :gh: %fe #x\n- 動く 項目 #env:a\n',
    );
    const after = doc(
        '- [x] 甲 :aws: 二 %fe %qa #env:b,c #q $b\n    > 詳細 :aws: 二\n- 乙 🚀\n- 丙\n- 丁 %fe\n    - 動く 項目 #env:b\n    - 子 二 :aws: #kind:two\n- [ ] 足す #env :gh:\n',
    );
    const found = await page.evaluate(
        async ([before, after]) => {
            const { lab } = window as unknown as MarksPage;
            // 写しごとに振り直す番号だけをそろえる
            const shape = (): string => [...document.querySelectorAll('.mdag-nodes, .mdag-controls, .mdag-popover')].map((layer) => layer.outerHTML.replace(/mdag-svg\d+/g, 'mdag-svg').replace(/ style=""/g, '')).join('\n');
            const wrong: string[] = [];
            const resolveIcon = (ref: string): string => lab.svg(ref === 'set:gh' ? 11 : 12);
            for (const interaction of ['view', 'edit'] as const) {
                for (const [details, mode] of [['always', 'always'], ['click', 'click'], ['hover', 'never']] as const) {
                    const options = { details, interaction, resolveIcon };
                    const [from, to] = [before, after].map((source) => source?.replace('    tags:\n', `    tags:\n        display: ${mode}\n`));
                    lab.draw(to as string, options);
                    const want = shape();
                    const diagram = lab.draw(to as string, { ...options, diffFrom: from });
                    if (shape() === want) wrong.push(`${interaction} ${mode}: 印がない`);
                    await diagram.clearDiff(5);
                    if (shape() !== want) wrong.push(`${interaction} ${mode}:\n${want}\n${shape()}`);
                }
            }
            const diagram = lab.draw(after as string, { diffFrom: before });
            const parent = diagram.view.getDocument()?.parsed.nodes.find((node) => node.refText === '丁')?.id ?? 0;
            diagram.view.setFolded([parent]);
            const [closed] = [...document.querySelectorAll('.mdag-diff-chip[data-diff-chip="closed"]')].map((chip) => chip.textContent);
            diagram.update(after as string, { diffFrom: before as string });
            diagram.view.setFolded([parent]);
            const cleared = diagram.clearDiff(80);
            await Promise.resolve();
            diagram.view.setFolded([]);
            const counts = (): number => document.querySelectorAll('.mdag-diff-chip[data-diff-chip="closed"], .mdag-fold[data-diff="closed"]').length;
            const opened = counts();
            diagram.view.setFolded([parent]);
            const late = opened + counts();
            await cleared;
            return { wrong, closed, late, rest: document.querySelectorAll('[class*="mdag-diff"], [data-diff-only]').length };
        },
        [before, after],
    );
    expect(found.wrong.slice(0, 1), `${found.wrong.length} 通り`).toEqual([]);
    expect(found.closed).toMatch(/^▸ .*[+~↪−]\d/);
    expect(found).toMatchObject({ late: 0, rest: 0 });
});

test.describe('図に出ない変化', () => {
    interface Case {
        name: string;
        before: string;
        after: string;
        // 図に出るか。ロゴの SVG を渡すか
        isDrawn: boolean;
        hasLogos?: boolean;
    }
    const redefined = HEAD.replace('gh: "set:gh"', 'gh: "set:gh-old"');
    const emoji = HEAD.replace('旗: "🚩"', '旗: "🏁"');
    const oneIcon = (name: string, ref: string): string => `---\nmarkdag:\n    icons: { ${name}: "${ref}" }\n    tags: { keys: { host: { icon: ${name} } } }\n---\n\n# 題\n\n- 甲 #host:a\n`;
    const CASES: Case[] = [
        { name: '親のグループの書き足し (groups.own だけ)', before: doc('- 甲 %be\n    - 子\n'), after: doc('- 甲 %be\n    - 子 %be\n'), isDrawn: false },
        { name: 'グループ (groups.effective)', before: doc('- 甲 %be\n    - 子\n'), after: doc('- 甲 %be\n    - 子 %fe\n'), isDrawn: true },
        { name: '色のないグループ', before: doc('- 甲\n'), after: doc('- 甲 %ops\n'), isDrawn: true },
        { name: 'ノードの種類 (nodeKind)', before: doc('## 甲 $a\n'), after: doc('- 甲 $a\n'), isDrawn: true },
        { name: '名前 (content)', before: doc('- 甲 一\n'), after: doc('- 甲 二\n'), isDrawn: true },
        { name: '飾り (format)', before: doc('- 甲 一\n'), after: doc('- 甲 *一*\n'), isDrawn: true },
        { name: '詳細 (details)', before: doc('- 甲\n    > 一\n'), after: doc('- 甲\n    > 二\n'), isDrawn: true },
        { name: '詳細の飾り (details.format)', before: doc('- 甲\n    > 一\n'), after: doc('- 甲\n    > *一*\n'), isDrawn: true },
        { name: 'タグ (tags)', before: doc('- 甲 #a:1\n'), after: doc('- 甲 #a:2\n'), isDrawn: true },
        { name: 'タスク (task)', before: doc('- [ ] 甲\n'), after: doc('- [x] 甲\n'), isDrawn: true },
        { name: 'マイルストーン (milestone)', before: doc('- 甲\n'), after: doc('- **甲**\n'), isDrawn: true },
        { name: '番号 (refId)', before: doc('- 甲 $a\n'), after: doc('- 甲 $b\n'), isDrawn: true },
        { name: '開閉の印 (fold)', before: doc('- 甲\n    - 子\n'), after: doc('- 甲 <!-- markdag: fold -->\n    - 子\n'), isDrawn: true },
        { name: '並べ替え (move)', before: doc('- 甲\n- 乙\n- 丙\n'), after: doc('- 乙\n- 丙\n- 甲\n'), isDrawn: true },
        { name: '名前のロゴの絵 (icons.redefined)', before: doc('- 甲 :gh:\n', redefined), after: doc('- 甲 :gh:\n'), isDrawn: true, hasLogos: true },
        { name: '名前のロゴの絵、絵がない', before: doc('- 甲 :gh:\n', redefined), after: doc('- 甲 :gh:\n'), isDrawn: false },
        { name: '名前の絵文字', before: doc('- 甲 :flag:\n', emoji.replace('旗:', 'flag:')), after: doc('- 甲 :flag:\n', HEAD.replace('旗:', 'flag:')), isDrawn: true },
        { name: '詳細のロゴの絵', before: doc('- 甲\n    > :gh:\n', redefined), after: doc('- 甲\n    > :gh:\n'), isDrawn: true, hasLogos: true },
        { name: '詳細のロゴの絵、絵がない', before: doc('- 甲\n    > :gh:\n', redefined), after: doc('- 甲\n    > :gh:\n'), isDrawn: false },
        { name: 'タグのロゴの対応 (icons.added と removed)', before: doc('- 甲 #host:a\n', HEAD.replace('{ icon: aws }', '{ icon: gh }')), after: doc('- 甲 #host:a\n'), isDrawn: true, hasLogos: true },
        { name: 'タグのロゴの対応、絵がない', before: doc('- 甲 #host:a\n', HEAD.replace('{ icon: aws }', '{ icon: gh }')), after: doc('- 甲 #host:a\n'), isDrawn: false },
        { name: 'タグのロゴの対応、名前が前と後の片方にだけある', before: oneIcon('old', 'set:gh'), after: oneIcon('new', 'set:aws'), isDrawn: true, hasLogos: true },
        { name: 'タグのロゴの絵、絵がない', before: doc('- 甲 #kind:one\n', redefined), after: doc('- 甲 #kind:one\n'), isDrawn: false },
    ];
    const look = (page: Page, { before, after, hasLogos = false }: Pick<Case, 'before' | 'after' | 'hasLogos'>) =>
        page.evaluate(
            ([before, after, hasLogos]) => {
                const target = window as unknown as MarksPage;
                const options: RenderOptions = hasLogos ? { resolveIcon: (ref) => target.lab.svg(ref === 'set:gh' ? 11 : 12) } : {};
                target.diagram = target.lab.draw(after, { ...options, diffFrom: before });
                return {
                    host: document.querySelector('#host')?.getAttribute('data-diff') ?? null,
                    nodes: [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node[data-diff]')].map((element) => element.dataset.diff),
                    marks: document.querySelectorAll('[data-diff-only], [class*="mdag-diff"], [data-diff-milestone]').length,
                    changed: target.diagram.getDiff()?.nodes.length,
                    counted: (target.diagram.getVisibleDiff()?.visible ?? 0) + (target.diagram.getVisibleDiff()?.hidden ?? 0),
                };
            },
            [before, after, hasLogos] as const,
        );

    for (const item of CASES) {
        test(`${item.name}: ${item.isDrawn ? '図に出るので、目印を付けてぼかす' : '図に出ないので、差分のない図と同じに見せる。getDiff には残る'}`, async ({ page }) => {
            const found = await look(page, item);
            expect(found.changed).toBe(1);
            expect(found.counted).toBe(1);
            expect(found.host).toBe(item.isDrawn ? '' : null);
            expect(found.nodes.length).toBe(item.isDrawn ? 1 : 0);
            if (item.isDrawn) expect(found.marks).toBeGreaterThan(0);
            else expect(found.marks).toBe(0);
        });
    }

    test('ほかに変化があるとき、図に出ない変化だけのノードは変わっていないノードと同じで、閉じた枝の件数にも入れない', async ({ page }) => {
        const before = doc('- 甲 %be\n    - 子\n    - 孫\n- 乙 一\n    - 丙 一\n');
        const after = doc('- 甲 %be\n    - 子 %be\n    - 孫\n- 乙 二\n    - 丙 二\n');
        await draw(page, before, after);
        const found = await page.evaluate(() => {
            const { diagram, texts } = window as unknown as MarksPage;
            const marked = [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node[data-diff]')].map((element) => element.dataset.id);
            diagram.view.setFolded([2, 5]);
            return { marked, chips: texts('.mdag-diff-chip'), folds: [...document.querySelectorAll<SVGElement>('.mdag-fold[data-diff="closed"]')].map((circle) => circle.dataset.id), closed: diagram.getVisibleDiff()?.closed.map(({ id, changed }) => [id, changed]) };
        });
        expect(found).toEqual({ marked: ['5', '6'], chips: ['▸ ~1'], folds: ['5'], closed: [[2, 1], [5, 1]] });
    });

    test('絵が遅れて届いて図に出るようになったら、そこで目印とぼかしが付く。引けなければ付かないまま', async ({ page }) => {
        const [before, after] = [doc('- 甲 :gh:\n- 乙 #kind:one\n- 丙\n', redefined), doc('- 甲 :gh:\n- 乙 #kind:one\n- 丙\n')];
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as MarksPage;
                const state = () => ({
                    host: document.querySelector('#host')?.getAttribute('data-diff') ?? null,
                    nodes: [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node[data-diff]')].map((element) => element.dataset.id),
                    logos: document.querySelectorAll('.mdag-diff-logo').length,
                    lines: document.querySelectorAll('.mdag-diff-lines').length,
                });
                const steps: unknown[] = [];
                for (const svg of [lab.svg(9), null]) {
                    const waiting: Array<() => void> = [];
                    let decorated = 0;
                    const diagram = lab.draw(after, { diffFrom: before, hooks: { decorateNode: () => void (decorated += 1) }, resolveIcon: () => new Promise((resolve) => waiting.push(() => resolve(svg))) });
                    steps.push(state());
                    for (const arrive of waiting) arrive();
                    await lab.sleep(50);
                    steps.push(state());
                    await diagram.clearDiff(0);
                    steps.push(state(), decorated);
                }
                return steps;
            },
            [before, after] as const,
        );
        const off = { host: null, nodes: [], logos: 0, lines: 0 };
        expect(found).toEqual([off, { host: '', nodes: ['2', '3'], logos: 2, lines: 1 }, off, 4, off, off, off, 4]);
    });

    for (const { place, body, details, selector, isOpened } of [
        { place: '見出し', body: '# :aa: と :bb:\n', details: 'click', selector: '.mdag-nodes .mdag-content', isOpened: false },
        { place: '開いて表示した詳細', body: '# 題\n\n> :aa: と :bb:\n', details: 'always', selector: '.mdag-nodes .mdag-details', isOpened: false },
        { place: '吹き出しの詳細', body: '# 題\n\n> :aa: と :bb:\n', details: 'click', selector: '.mdag-popover .mdag-details', isOpened: true },
        { place: 'タグ', body: '# 題 #a:1 #b:1\n', details: 'click', selector: '.mdag-nodes .mdag-tags', isOpened: false },
    ]) {
        test(`${place}: 定義の替わった 2 つのロゴのうち、絵で出るものだけに印が付く。絵が届くか文字に戻るたびに付け直す`, async ({ page }) => {
            const doc = (set: string): string =>
                `---\nmarkdag:\n    details: ${details}\n    icons: { aa: "${set}:aa", bb: "${set}:bb" }\n    tags: { keys: { a: { icon: aa }, b: { icon: bb } } }\n---\n\n${body}`;
            const found = await page.evaluate(
                async ([before, after, selector, isOpened]) => {
                    const target = window as unknown as MarksPage;
                    const { lab } = target;
                    const diagram = lab.draw(after, { diffFrom: before });
                    target.diagram = diagram;
                    if (isOpened) document.querySelector<HTMLElement>('.mdag-note-mark')?.click();
                    const full = JSON.stringify(diagram.getDiff());
                    // 絵で出ているロゴ、印のあるもの (消えたロゴを除く)、ノードと図の目印
                    const read = (): unknown[] => {
                        const logos = [...document.querySelectorAll<HTMLElement>(`${selector} .mdag-icon`)].filter((logo) => logo.closest('[data-diff-only]') === null);
                        const names = (list: HTMLElement[]): string => list.map(({ dataset }) => dataset.icon).join();
                        return [
                            names(logos.filter((logo) => logo.querySelector('svg'))),
                            names(logos.filter((logo) => logo.classList.contains('mdag-diff-logo'))),
                            document.querySelector('.mdag-node')?.hasAttribute('data-diff'),
                            document.querySelector('#host')?.hasAttribute('data-diff'),
                        ];
                    };
                    const steps = [read()];
                    for (const [ref, isDrawn] of [['new:aa', true], ['new:bb', true], ['new:bb', false], ['new:aa', false], ['new:bb', true]] as const) {
                        diagram.view.setIconSvg(ref, isDrawn ? lab.svg(9) : null);
                        await lab.sleep(50);
                        steps.push(read());
                    }
                    const isSame = JSON.stringify(diagram.getDiff()) === full;
                    await diagram.clearDiff(0);
                    return { steps, isSame, left: document.querySelectorAll('.mdag-diff-logo').length };
                },
                [doc('old'), doc('new'), selector, isOpened] as const,
            );
            expect(found).toEqual({
                steps: [
                    ['', '', false, false],
                    ['aa', 'aa', true, true],
                    ['aa,bb', 'aa,bb', true, true],
                    ['aa', 'aa', true, true],
                    ['', '', false, false],
                    ['bb', 'bb', true, true],
                ],
                isSame: true,
                left: 0,
            });
        });
    }

    // ロゴの絵を出し入れして、次のコマのあとの図の状態を見る
    type LogoPage = MarksPage & { state: () => Record<string, unknown>; layouts: number };
    const ready = (page: Page, before: string, after: string, options: RenderOptions, svgs: Record<string, number>): Promise<void> =>
        page.evaluate(
            ([before, after, options, svgs]) => {
                const target = window as unknown as LogoPage;
                const { lab, widths, texts } = target;
                Object.assign(target, {
                    layouts: 0,
                    state: () => ({
                        host: document.querySelector('#host')?.hasAttribute('data-diff'),
                        nodes: [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node[data-diff]')].map((element) => element.dataset.id),
                        logos: widths('.mdag-nodes .mdag-diff-logo'),
                        chips: texts('.mdag-diff-chip'),
                        layers: document.querySelectorAll('.mdag-diff-lines, .mdag-diff-copies, .mdag-diff-pulses').length,
                    }),
                });
                target.diagram = lab.draw(after, { ...options, diffFrom: before, onLayout: () => void (target.layouts += 1), resolveIcon: (ref) => (svgs[ref] === undefined ? null : lab.svg(svgs[ref])) });
            },
            [before, after, options, svgs] as const,
        );
    // 絵を入れ替えて (null は文字に戻す)、次のコマまで待つ
    const put = (page: Page, svgs: Record<string, number | null>): Promise<Record<string, unknown> & { layouts: number }> =>
        page.evaluate(async (svgs) => {
            const target = window as unknown as LogoPage;
            target.layouts = 0;
            for (const [ref, width] of Object.entries(svgs)) target.diagram.view.setIconSvg(ref, width === null ? null : target.lab.svg(width));
            await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
            return { ...target.state(), layouts: target.layouts };
        }, svgs);
    const state = (page: Page): Promise<Record<string, unknown>> => page.evaluate(() => (window as unknown as LogoPage).state());
    const OFF = { host: false, nodes: [], logos: [], chips: [], layers: 0 };

    test('絵にできないロゴの変化は、ほかの変化のあるノードでも、短い文字と目印を出さない。絵が届くと出て、文字に戻ると消える', async ({ page }) => {
        // 本文の変化と、見えていない所にあるロゴの変化を重ねる
        const body = (word: string): string => showTags(doc(`- 甲 ${word} :gh: 終 #kind:one\n    > 詳細 :gh:\n`, HEAD), 'click');
        const [before, after] = [body('一').replace('{ gh: "set:gh"', '{ gh: "set:gh-old"'), body('二')];
        await ready(page, before, after, { details: 'click' }, {});
        const off = { host: true, nodes: ['2'], logos: [], chips: [], layers: 2 };
        expect(await state(page)).toEqual(off);
        expect(await page.evaluate(() => (window as unknown as MarksPage).diagram.getVisibleDiff()?.nodes)).toEqual([
            { id: 2, shown: [{ kind: 'content', surface: 'node' }, { kind: 'icon', surface: 'node' }], hidden: [{ kind: 'icon', surface: 'details' }, { kind: 'icon', surface: 'tags' }] },
        ]);
        expect(await page.locator('.mdag-diff-logo').count()).toBe(0);
        // 名前、詳細、タグ (隠れた行の中にもロゴはある) の順
        expect(await put(page, { 'set:gh': 11 })).toEqual({ ...off, logos: [11, 11, 11], chips: ['詳細', 'タグ'], layouts: 1 });
        expect(await put(page, { 'set:gh': null })).toEqual({ ...off, layouts: 1 });
        expect(await page.locator('.mdag-diff-logo').count()).toBe(0);
        // 前の絵だけがあるときは、タグの前に消えたロゴを出せる
        expect(await put(page, { 'set:gh-old': 14 })).toMatchObject({ ...off, chips: ['詳細', 'タグ'] });
    });

    test('同じノードの名前と詳細のロゴで、片方だけが絵になるなら、もう片方の短い文字は出さない', async ({ page }) => {
        const body = doc('- 甲 :gh:\n    > 詳細 :aws:\n');
        await ready(page, body.replace('"set:gh"', '"set:gh-old"').replace('"set:aws"', '"set:aws-old"'), body, { details: 'click' }, {});
        expect(await put(page, { 'set:gh': 11 })).toMatchObject({ nodes: ['2'], logos: [11], chips: [] });
        expect(await put(page, { 'set:aws': 12 })).toMatchObject({ nodes: ['2'], logos: [11, 12], chips: ['詳細'] });
        expect(await put(page, { 'set:gh': null })).toMatchObject({ nodes: ['2'], logos: [12], chips: ['詳細'] });
    });

    test('絵の変わったロゴと同じ名前の、消えたロゴと増えたロゴの印は、絵を出し入れしても替わらない (名前、詳細、吹き出し)', async ({ page }) => {
        const [before, after] = [
            doc('- 甲 :gh: 一 :gh: 終\n    > :gh: 二 :gh: 終\n- 乙 :gh: 終\n    > :gh: 終\n', redefined),
            doc('- 甲 一 :gh: 終\n    > 二 :gh: 終\n- 乙 :gh: :gh: 終\n    > :gh: :gh: 終\n'),
        ];
        const marked = (): Promise<unknown> =>
            page.evaluate(() => {
                const count = (selector: string): number => document.querySelectorAll(selector).length;
                return ['.mdag-node[data-id="2"]', '.mdag-node[data-id="3"]', '.mdag-popover'].map((place) => [count(`${place} .mdag-diff-del .mdag-icon`), count(`${place} .mdag-diff-del .mdag-diff-logo`), count(`${place} .mdag-diff-logo`)]);
            });
        for (const id of [2, 3]) {
            await ready(page, before, after, { details: 'click' }, {});
            await page.locator(nth(id, '.mdag-note-mark')).click();
            const text = await marked();
            // 消えたロゴには付かない。増えたロゴは文字のままでも付き、絵の変わったロゴは絵のときだけ付く
            expect(text).toEqual([[2, 0, 0], [0, 0, 2], id === 2 ? [1, 0, 0] : [0, 0, 1]]);
            for (let round = 0; round < 2; round += 1) {
                await put(page, { 'set:gh': 11, 'set:gh-old': 14 });
                expect(await marked()).toEqual([[2, 0, 2], [0, 0, 4], id === 2 ? [1, 0, 1] : [0, 0, 2]]);
                await put(page, { 'set:gh': null, 'set:gh-old': null });
                expect(await marked()).toEqual(text);
            }
        }
    });

    test('ノードを作っている途中 (decorateNode) と、ページに入れたとき (カスタム要素) に届いても、次のコマで全部のノードに印がそろう', async ({ page }) => {
        const body = '- 甲 :gh:\n- 乙 :gh:\n    > <late-logo></late-logo>\n    - 丙 :gh:\n- 丁 :gh:\n';
        const [before, after] = [doc(body, redefined), doc(body)];
        await ready(page, before, after, {}, {});
        const found = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as LogoPage;
                const { lab } = target;
                let act: ((place: string) => void) | null = null;
                customElements.define('late-logo', class extends HTMLElement {
                    connectedCallback(): void {
                        act?.('カスタム要素');
                    }
                });
                const steps: unknown[] = [];
                for (const [at, folds] of [['2', false], ['3', false], ['5', false], ['カスタム要素', false], ['カスタム要素', true]] as const) {
                    const diagram = (target.diagram = lab.draw(after, { hooks: { decorateNode: ({ node }) => (act?.(`${node.id}`), null) } }));
                    act = (place) => {
                        if (place !== at) return;
                        act = null;
                        diagram.view.setIconSvg('set:gh', lab.svg(11));
                        // カスタム要素が動くのは、そのノードの要素ができあがったあとなので、続けて配置をやり直せる
                        if (folds) diagram.view.setFolded([3]);
                        if (folds) diagram.view.setFolded([]);
                    };
                    diagram.update(after, { diffFrom: before });
                    await lab.sleep(50);
                    // 作りかけのノードのロゴは、差分のない図でも文字のまま残るので、絵になったロゴだけを見る
                    steps.push([act, target.state().nodes, document.querySelectorAll('.mdag-nodes .mdag-icon:not(.mdag-diff-logo) svg').length]);
                }
                return steps;
            },
            [before, after] as const,
        );
        expect(found).toEqual(Array.from({ length: 5 }, () => [null, ['2', '3', '4', '5'], 0]));
    });

    test('ロゴを文字に戻して、図に出る変化がなくなったら、差分のない図と同じ見た目に戻る。すぐ既読になり、また届けばまた付く', async ({ page }) => {
        const body = '- 甲 :gh:\n- 乙 #kind:one\n    - 丙 :gh:\n';
        await ready(page, doc(body, redefined), doc(body), {}, { 'set:gh': 11 });
        const on = { host: true, nodes: ['2', '3', '4'], logos: [11, 11, 11], chips: [], layers: 2 };
        expect(await state(page)).toEqual(on);
        for (let round = 0; round < 2; round += 1) {
            expect(await put(page, { 'set:gh': null })).toEqual({ ...OFF, layouts: 1 });
            const left = await page.evaluate(() => ({
                marks: document.querySelectorAll('[data-diff], [data-diff-only], [data-diff-yield], [class*="mdag-diff"]:not(.mdag-diff-ghosts)').length,
                kept: (window as unknown as MarksPage).diagram.getDiff()?.nodes.length,
            }));
            expect(left).toEqual({ marks: 0, kept: 3 });
            expect(await put(page, { 'set:gh': 11 })).toEqual({ ...on, layouts: 1 });
        }
        // 閉じた枝の件数と、開閉の丸の目印も合わせる
        await page.evaluate(() => (window as unknown as MarksPage).diagram.view.setFolded([3]));
        expect(await state(page)).toMatchObject({ chips: ['▸ ~1'] });
        await put(page, { 'set:gh': null });
        expect(await page.locator('.mdag-diff-chip, .mdag-fold[data-diff]').count()).toBe(0);
        const waited = await page.evaluate(async () => {
            const { diagram, lab } = window as unknown as MarksPage;
            return Promise.race([diagram.clearDiff(2000).then(() => 'すぐ'), lab.sleep(300).then(() => '待った')]);
        });
        expect(waited).toBe('すぐ');
    });

    for (const [name, first, last, expected] of [
        ['文字に戻してすぐ既読にすると、待たずに終わる', { 'set:gh': 11 }, null, 'すぐ'],
        ['図に出る変化がなかった所へ届いてすぐ既読にすると、付けずに終わる', {}, 11, 'すぐ'],
    ] as const) {
        test(`次のコマより前の操作: ${name}`, async ({ page }) => {
            const body = '- 甲 :gh:\n- 乙 #kind:one\n';
            await ready(page, doc(body, redefined), doc(body), {}, first);
            const found = await page.evaluate(async (last) => {
                const { diagram, lab } = window as unknown as LogoPage;
                diagram.view.setIconSvg('set:gh', last === null ? null : lab.svg(last));
                const cleared = diagram.clearDiff(2000);
                const waited = await Promise.race([cleared.then(() => 'すぐ'), lab.sleep(300).then(() => '待った')]);
                return { waited, marks: document.querySelectorAll('[data-diff], [data-diff-only], [class*="mdag-diff"]').length };
            }, last);
            expect(found).toEqual({ waited: expected, marks: 0 });
        });
    }

    test('次のコマより前に開閉しても、届いたロゴの印と件数がそろい、配置は 1 回で済む', async ({ page }) => {
        const body = '- 甲 :gh:\n- 乙\n    - 丙 :gh:\n';
        await ready(page, doc(body, redefined), doc(body), {}, {});
        const found = await page.evaluate(async () => {
            const target = window as unknown as LogoPage;
            const { diagram, lab } = target;
            target.layouts = 0;
            diagram.view.setIconSvg('set:gh', lab.svg(11));
            diagram.view.setFolded([3]);
            const folded = target.state();
            await lab.sleep(50);
            return { folded, layouts: target.layouts };
        });
        expect(found).toEqual({ folded: { host: true, nodes: ['2', '4'], logos: [11, 11], chips: ['▸ ~1'], layers: 2 }, layouts: 1 });
    });

    test('薄れている間に、ロゴが文字に戻っても届いても、印は増えず、2 度目の clearDiff も同じ長さのまま待つ', async ({ page }) => {
        const body = '- 甲 :gh:\n- 乙 :aws:\n';
        await ready(page, doc(body, redefined.replace('"set:aws"', '"set:aws-old"')), doc(body), {}, { 'set:gh': 11 });
        const found = await page.evaluate(async () => {
            const { diagram, lab, state } = window as unknown as LogoPage;
            const nodes = [state().nodes];
            const cleared = diagram.clearDiff(300);
            await Promise.resolve();
            diagram.view.setIconSvg('set:gh', null);
            diagram.view.setIconSvg('set:aws', lab.svg(12));
            await lab.sleep(60);
            nodes.push(state().nodes);
            const isSame = diagram.clearDiff(300) === cleared;
            const early = await Promise.race([cleared.then(() => true), lab.sleep(60).then(() => false)]);
            await cleared;
            return { nodes, isSame, early, after: state() };
        });
        expect(found).toEqual({ nodes: [['2'], ['2']], isSame: true, early: false, after: OFF });
    });

    test('開いている吹き出しの詳細とタグにも、遅れて届いたロゴの印が付き、文字に戻すと外れる。吹き出しは作り直さず、知らせも出し直さない', async ({ page }) => {
        const body = showTags(doc('- 甲 #kind:one\n    > 詳細 <i class="keep">一</i> :gh: 終\n'), 'click');
        await ready(page, '# 前\n', '# 後\n', {}, {});
        await page.evaluate(
            ([before, after]) => {
                const target = window as unknown as LogoPage & { log: string[] };
                target.log = [];
                const note = (name: string) => (): void => void target.log.push(name);
                target.diagram = target.lab.draw(after, { details: 'click', diffFrom: before, hooks: { beforeDetailsShow: note('before'), onDetailsShow: note('show'), onDetailsHide: note('hide') } });
                document.querySelector<HTMLElement>('.mdag-note-mark')?.click();
                Object.assign(target, { kept: document.querySelector('.mdag-popover .keep') });
            },
            [body.replace('{ gh: "set:gh"', '{ gh: "set:gh-old"'), body] as const,
        );
        const read = (): Promise<unknown> =>
            page.evaluate(() => {
                const target = window as unknown as LogoPage & { log: string[]; kept: Element };
                return { details: target.widths('.mdag-popover .mdag-details .mdag-diff-logo'), all: document.querySelectorAll('.mdag-popover .mdag-diff-logo').length, isKept: target.kept.isConnected, log: target.log };
            });
        expect(await read()).toEqual({ details: [], all: 0, isKept: true, log: ['before', 'show'] });
        for (let round = 0; round < 2; round += 1) {
            await put(page, { 'set:gh': 11 });
            expect(await read()).toMatchObject({ all: 2, isKept: true, log: ['before', 'show'] });
            await put(page, { 'set:gh': null });
            expect(await read()).toMatchObject({ all: 0, isKept: true, log: ['before', 'show'] });
        }
        await put(page, { 'set:gh': 11 });
        await clear(page);
        expect(await read()).toMatchObject({ all: 0, isKept: true, log: ['before', 'show'] });
        // 中身は閉じても残るので、付け直した印も、開いたときの印も、閉じるときに外す
        for (const isLate of [false, true]) {
            await page.evaluate(([before, after]) => (window as unknown as MarksPage).diagram.update(after, { diffFrom: before }), [body.replace('{ gh: "set:gh"', '{ gh: "set:gh-old"'), body] as const);
            expect(await read()).toMatchObject({ all: 2 });
            if (isLate) await put(page, { 'set:gh': null });
            if (isLate) await put(page, { 'set:gh': 11 });
            await page.mouse.click(5, 5);
            expect(await page.evaluate(() => [document.querySelector<HTMLElement>('.mdag-popover')?.hidden, document.querySelectorAll('.mdag-popover .mdag-diff-logo').length])).toEqual([true, 0]);
            await page.locator(nth(2, '.mdag-note-mark')).click();
        }
    });

    test('開いている吹き出しで、絵の変わったロゴの印は詳細にだけ付け直す。タグの行の、同じ名前の消えたロゴには付けない', async ({ page }) => {
        const [before, after] = [
            HEAD.replace('{ gh: "set:gh"', '{ gh: "set:gh-old"').replace('host: { icon: aws }', 'host: { icon: gh }'),
            HEAD.replace('host: { icon: aws }', 'host: {}'),
        ].map((head) => showTags(doc('- 甲 #host:a\n    > 詳細 :gh: 終\n', head), 'click')) as [string, string];
        await ready(page, before, after, { details: 'click' }, {});
        await page.locator(nth(2, '.mdag-note-mark')).click();
        const count = (selector: string): Promise<number> => page.locator(`.mdag-popover ${selector}`).count();
        for (const width of [11, null, 11]) {
            await put(page, { 'set:gh': width, 'set:gh-old': width && 14 });
            expect([await count('.mdag-diff-logo'), await count('.mdag-popover-tags .mdag-diff-logo'), await count('.mdag-popover-tags .mdag-diff-del .mdag-icon')]).toEqual(width === null ? [0, 0, 0] : [1, 0, 1]);
        }
    });

    test('乱数で作った 60 組: ロゴを出し入れしたあとの図と吹き出しが、その絵で初めから描いて開いたものと同じ', async ({ page }) => {
        test.setTimeout(60_000);
        // 前と後で、ロゴの定義、キーと値への対応、本文の 3 つがどれも替わりうる
        const REFS = ['set:a', 'set:b', 'set:c', 'set:d'];
        const wrong = await page.evaluate(async (refs) => {
            const { lab } = window as unknown as MarksPage;
            let seed = 11;
            const random = (count: number): number => (seed = (seed * 48271) % 2147483647) % count;
            const pick = <T,>(items: readonly T[]): T => items[random(items.length)] as T;
            const some = <T,>(items: readonly T[]): T[] => items.filter(() => random(2) === 0);
            const head = (tags: string): string =>
                `---\nmarkdag:\n    icons: { p: "${pick(refs)}", q: "${pick(refs)}" }\n    groups:\n        g: { label: 組, color: "rgb(200, 0, 0)" }\n    tags:\n        display: ${tags}\n        keys:\n            k: { ${some(['icon: p', 'icons: { one: p, two: q }']).join(', ')} }\n            m: { ${some([`icon: ${pick(['p', 'q'])}`]).join('')} }\n    tasks: { dim: { states: ['x'] } }\n---\n\n# 計画\n\n`;
            const body = (): string =>
                ['甲', '乙', '丙'].map((name, index) => {
                    const tags = [some(['one', 'two', 'three']), some(['x'])].map((values, at) => (random(4) === 0 ? '' : ` #${'km'[at]}${values.length > 0 ? `:${values.join(',')}` : ''}`)).join('');
                    return `${index === 1 ? '- ' : '- [x] '}${name}の 項目 ${pick(['一', '一', '二'])} ${some([':p:', ':q:', ':p:']).join(' ')}${index === 2 ? ' %g' : ''}${tags}\n    > 詳細 ${pick(['', '', '三'])} ${some([':p:', ':q:', ':p:']).join(' ')}終\n    - ${name}の 子 :${pick(['p', 'q'])}:${random(3) === 0 ? ' %g' : ''}\n`;
                }).join('');
            const clean = (html: string): string => html.replace(/mdag-svg\d+/g, 'mdag-svg').replace(/mdag-\d+-/g, 'mdag-');
            // 属性は、付け直した順によらない形にそろえる。重ねる色の場所は、画面で測った端数が描くたびにわずかに違うので見ない。
            // 閉じた枝の中のノードには、最後に見えていたときの場所が残る
            const shape = (selector: string): string => {
                const copy = document.querySelector(selector)?.cloneNode(true) as HTMLElement;
                for (const pulse of copy.querySelectorAll('.mdag-diff-pulse')) for (const name of ['style', 'data-place']) pulse.removeAttribute(name);
                for (const node of copy.querySelectorAll<HTMLElement>('.mdag-node')) if (node.style.display === 'none') node.style.transform = '';
                for (const element of [copy, ...copy.querySelectorAll('*')]) {
                    const attributes = [...element.attributes].filter(({ name, value }) => !(name === 'style' && value === '')).map(({ name, value }) => [name, name === 'class' ? value.split(' ').sort().join(' ') : value] as const).sort(([a], [b]) => (a < b ? -1 : 1));
                    for (const { name } of [...element.attributes]) element.removeAttribute(name);
                    for (const [name, value] of attributes) element.setAttribute(name, value);
                }
                return clean(copy.outerHTML);
            };
            const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
            const wrong: string[] = [];
            const seen = { on: 0, off: 0, popover: 0 };
            for (let round = 0; round < 60; round += 1) {
                const same = random(3) === 0 ? body() : null;
                const tags = pick(['always', 'click', 'never'] as const);
                const [before, after] = [head(tags) + (same ?? body()), head(tags) + (same ?? body())];
                const options = { details: pick(['always', 'click'] as const), interaction: pick(['view', 'edit'] as const) };
                const now = new Map<string, string | null>();
                const draw = (): MarkdagDiagram => {
                    const diagram = lab.draw(after, options);
                    for (const [ref, svg] of now) diagram.view.setIconSvg(ref, svg);
                    diagram.update(after, { diffFrom: before });
                    diagram.view.setTransform({ x: 0, y: 0, k: 1 });
                    return diagram;
                };
                const open = (): void => {
                    if (options.details === 'click') document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-note-mark')?.click();
                };
                const diagram = draw();
                open();
                let folded: number[] = [];
                for (let step = 0; step < 6; step += 1) {
                    for (const ref of some(refs)) {
                        const svg = random(3) === 0 ? null : lab.svg(refs.indexOf(ref) + 11);
                        now.set(ref, svg);
                        diagram.view.setIconSvg(ref, svg);
                    }
                    if (random(3) === 0) await frame();
                    if (random(4) === 0) diagram.view.setFolded((folded = some([4, 6])));
                }
                await frame();
                diagram.view.setTransform({ x: 0, y: 0, k: 1 });
                const read = (): string[] => [shape('#host'), shape('.mdag-popover')];
                const got = read();
                const isOpen = document.querySelector<HTMLElement>('.mdag-popover')?.hidden === false;
                const again = draw();
                again.view.setFolded(folded);
                open();
                again.view.setTransform({ x: 0, y: 0, k: 1 });
                const want = read();
                seen[document.querySelector('#host')?.hasAttribute('data-diff') ? 'on' : 'off'] += 1;
                if (isOpen) seen.popover += 1;
                if (got.join() !== want.join()) wrong.push(`${round}: ${before}\n${after}\n${JSON.stringify([...now].map(([ref, svg]) => [ref, svg !== null]))}\n${got.join('\n')}\n${want.join('\n')}`);
            }
            if (seen.on < 10 || seen.off < 1 || seen.popover < 10) wrong.push(JSON.stringify(seen));
            return wrong;
        }, REFS);
        expect(wrong.slice(0, 1), `${wrong.length} 組`).toEqual([]);
    });

    test('60 個のロゴが別々に届いても、配置をやり直すのは次のコマに 1 回だけ (差分のない図と同じ)', async ({ page }) => {
        const names = Array.from({ length: 60 }, (_, index) => `n${index}`);
        const source = (set: string): string => `---\nmarkdag:\n    icons: { ${names.map((name) => `${name}: "${set}:${name}"`).join(', ')} }\n---\n\n# 計画\n\n${names.map((name) => `- 項目 ${name} :${name}:\n`).join('')}`;
        const count = (isDiff: boolean): Promise<number> =>
            page.evaluate(
                async ([before, after, isDiff]) => {
                    const { lab } = window as unknown as MarksPage;
                    const waiting: Array<() => void> = [];
                    lab.draw(after, { ...(isDiff ? { diffFrom: before } : {}), resolveIcon: () => new Promise((resolve) => waiting.push(() => resolve(lab.svg(9)))) });
                    lab.log.length = 0;
                    for (const arrive of waiting) arrive();
                    await lab.sleep(60);
                    return lab.log.filter((line) => line === 'layout').length;
                },
                [source('old'), source('set'), isDiff] as const,
            );
        expect(await count(false)).toBe(1);
        expect(await count(true)).toBe(1);
        expect(await page.locator('.mdag-nodes .mdag-diff-logo').count()).toBe(60);
    });

    test('線を選んでいる間に届いて印が付いても、選択の強調に譲ったままにする', async ({ page }) => {
        const frame = (gh: string): string => doc('- 甲 :gh:\n- 乙\n').replace('{ gh: "set:gh"', `{ gh: "${gh}"`).replace('    tags:\n', '    relations:\n        depends: ["乙 --> 甲"]\n    tags:\n');
        await ready(page, frame('set:gh-old'), frame('set:gh'), {}, {});
        const found = await page.evaluate(async () => {
            const { diagram, lab } = window as unknown as LogoPage;
            const host = document.querySelector('#host');
            diagram.view.selectEdge('depends:3>2');
            const isSelected = host?.hasAttribute('data-edge-selected');
            diagram.view.setIconSvg('set:gh', lab.svg(11));
            await lab.sleep(60);
            const on = [host?.hasAttribute('data-diff'), host?.hasAttribute('data-diff-yield')];
            diagram.view.setIconSvg('set:gh', null);
            await lab.sleep(60);
            return { isSelected, on, off: [host?.hasAttribute('data-diff'), host?.hasAttribute('data-diff-yield')] };
        });
        expect(found).toEqual({ isSelected: true, on: [true, true], off: [false, false] });
    });
});
