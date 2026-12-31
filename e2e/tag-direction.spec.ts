// タグの並ぶ向き (markdag.tags.direction) を、ブラウザの図で確かめる。TB (書かないときもこれ) は、題のすぐ下に 1 行に 1 つずつ並べ、
// 題のあとのまとまり (詳細、コード、表、段落) はその下に置く。LR は題の右に 1 列。
// タグの行が見えないノードは、向きによらず同じ図になる (LR の図を基準にする)
import { expect, test, type Page } from '@playwright/test';
import type { DiagramSearch, HookModule, MarkdagDiagram, RenderOptions } from '../src/core';
import type { EditorOptions, MarkdagEditor } from '../src/editor';
import type { DiffLabWindow } from './diff-view-harness';

type DirectionPage = DiffLabWindow & { diagram: MarkdagDiagram; editor: MarkdagEditor; search: DiagramSearch; events: string[] };

interface Edges {
    left: number;
    top: number;
    right: number;
    bottom: number;
}
interface Drawn {
    // 箱の大きさ (図の px)。ほかの場所は、どれも箱の左上から
    width: number;
    height: number;
    title: { text: string; words: Edges | null };
    // 見えているタグの行と、行の中のタグ
    line: Edges | null;
    tags: Array<{ text: string; at: Edges }>;
    after: { text: string; at: Edges; words: Edges | null } | null;
    // 見えている部品の名前と場所
    parts: Record<string, Edges>;
    // ノードの上の端から箱の上の端まで
    offset: number;
}

interface Settings {
    direction?: 'TB' | 'LR';
    tags?: string;
    details?: string;
    extra?: string;
}
const doc = (body: string, { direction, tags = 'always', details = 'always', extra = '' }: Settings = {}): string =>
    [
        '---',
        'markdag:',
        '    groups:',
        '        色なし: {}',
        '        色あり: { color: "#c33" }',
        `    details: { display: ${details} }`,
        '    tags:',
        `        display: ${tags}`,
        ...(direction === undefined ? [] : [`        direction: ${direction}`]),
        ...(extra === '' ? [] : [extra]),
        '---',
        body,
    ].join('\n');

const nth = (id: number, inner = ''): string => `.mdag-nodes > .mdag-node[data-id="${id}"] ${inner}`.trim();
const LOGO = '<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>';
const IMAGE = '/direction/box.svg';

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    const body = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="45"><rect width="60" height="45" fill="red"/></svg>';
    // コードと数式のスタイルは CDN から読むので、断つ (WebKit は、読み込みを待つ間、そのあとに足したスタイルを効かせない)
    await page.route(/^https:/, (route) => route.abort());
    await page.route(`**${IMAGE}`, (route) => route.fulfill({ contentType: 'image/svg+xml', body }));
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.addStyleTag({ content: '#host { width: 1100px; height: 800px; } body { margin: 0; }' });
});
test.afterEach(() => expect(errors).toEqual([]));

// 図の置き場所。どの場所も画面の px の端数なしで測れるように、倍率を 1 にする
const AT = { x: 60, y: 300, k: 1 };
// badge は、題に「札」のあるノードに付ける短い文字
const draw = (page: Page, source: string, options: RenderOptions = {}, badge = '', at = AT): Promise<void> =>
    page.evaluate(
        ([source, options, badge, at]) => {
            const target = window as unknown as DirectionPage;
            target.events = [];
            const say = (text: string): void => void target.events.push(text);
            const hooks: HookModule = { decorateNode: ({ node }) => (badge !== '' && node.text.includes('札') ? { badge } : null) };
            target.diagram = target.lab.draw(source, { hooks, ...options });
            target.diagram.view.addHooks({
                onNodeClick: (node) => say(`クリック ${node.id}`),
                onNodeDoubleClick: (node, place) => say(`ダブル ${node.id} ${place}`),
                onToggleTask: (node) => say(`タスク ${node.id}`),
            });
            target.diagram.view.setTransform(at);
        },
        [source, options, badge, at] as const,
    );
const edit = (page: Page, source: string, options: EditorOptions = {}): Promise<void> =>
    page.evaluate(
        ([source, options, at]) => {
            const target = window as unknown as DirectionPage;
            target.editor = target.lab.edit(source, options);
            target.editor.view.setTransform(at);
        },
        [source, options, AT] as const,
    );

const drawnOf = (page: Page, id: number, layer = '.mdag-nodes > .mdag-node'): Promise<Drawn> =>
    page.evaluate(
        ([id, layer]) => {
            const node = (id > 0 ? document.querySelector(`${layer}[data-id="${id}"]`) : document.querySelector(layer)) as HTMLElement;
            const box = node.querySelector('.mdag-box') as HTMLElement;
            const bounds = box.getBoundingClientRect();
            const round = (value: number): number => Math.round(value * 10) / 10;
            const within = (rects: DOMRect[]): Edges | null => {
                const seen = rects.filter(({ width, height }) => width > 0 && height > 0);
                if (seen.length === 0) return null;
                return {
                    left: round(Math.min(...seen.map(({ left }) => left)) - bounds.left),
                    top: round(Math.min(...seen.map(({ top }) => top)) - bounds.top),
                    right: round(Math.max(...seen.map(({ right }) => right)) - bounds.left),
                    bottom: round(Math.max(...seen.map(({ bottom }) => bottom)) - bounds.top),
                };
            };
            // side は、内容の要素の中にある消えたタグの行 (row) の、前か後ろだけを見るときの向き
            const row = box.querySelector('.mdag-gone-tags');
            const isOn = (node: Node, side: number): boolean => side === 0 || ((row as Element).compareDocumentPosition(node) & side) !== 0;
            const wordsOf = (element: Element, side = 0): Edges | null => {
                const rects: DOMRect[] = [...element.querySelectorAll('img, svg')].filter((drawn) => isOn(drawn, side)).map((drawn) => drawn.getBoundingClientRect());
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                    if ((text as Text).data.trim() === '' || !isOn(text, side)) continue;
                    const range = document.createRange();
                    range.selectNodeContents(text);
                    rects.push(...range.getClientRects());
                }
                return within(rects);
            };
            const textOf = (element: Element): string => (element.textContent ?? '').replace(/\s+/g, ' ').trim();
            const one = (selector: string): HTMLElement | null => box.querySelector(`:scope > ${selector}`);
            const line = one('.mdag-tags') ?? row?.querySelector<HTMLElement>('.mdag-tags') ?? null;
            const after = one('.mdag-after');
            const parts: Record<string, Edges> = {};
            for (const name of ['bands', 'labels', 'note-mark', 'badge', 'diff-chips']) {
                const part = one(`.mdag-${name}`);
                const at = part && within([part.getBoundingClientRect()]);
                if (at) parts[name] = at;
            }
            // タグごとの要素に分けた行では要素を、1 つの文字で描いた行では改行までの字を、行の高さに広げて測る
            const tagsOf = (line: HTMLElement): Drawn['tags'] => {
                const elements = [...line.querySelectorAll(':scope > .mdag-tag')];
                if (elements.length > 0) return elements.flatMap((tag) => { const at = within([tag.getBoundingClientRect()]); return at ? [{ text: textOf(tag), at }] : []; });
                const text = line.firstChild;
                if (!(text instanceof Text) || line.childNodes.length > 1 || line.closest('[data-tag-direction]') === null) return [];
                let start = 0;
                return text.data.split('\n').flatMap((row) => {
                    const range = document.createRange();
                    range.setStart(text, start);
                    range.setEnd(text, start + row.length);
                    start += row.length + 1;
                    const at = within([...range.getClientRects()]);
                    const middle = at && (at.top + at.bottom) / 2;
                    return at && middle !== null ? [{ text: row, at: { ...at, top: middle - 7.5, bottom: middle + 7.5 } }] : [];
                });
            };
            const title = one('.mdag-content') as HTMLElement;
            const textBeside = (side: number): string => {
                const range = document.createRange();
                range.selectNodeContents(title);
                if (side === Node.DOCUMENT_POSITION_PRECEDING) range.setEndBefore(row as Element);
                else range.setStartAfter(row as Element);
                return range.toString().replace(/\s+/g, ' ').trim();
            };
            const [before, following] = [Node.DOCUMENT_POSITION_PRECEDING, Node.DOCUMENT_POSITION_FOLLOWING];
            const blocks = row === null ? [] : [...title.querySelectorAll('p, pre, table, .mdag-details')].filter((block) => isOn(block, following));
            const rest = blocks.length === 0 ? null : { text: textBeside(following), at: within(blocks.map((block) => block.getBoundingClientRect())) as Edges, words: wordsOf(title, following) };
            return {
                width: box.offsetWidth,
                height: box.offsetHeight,
                title: row === null ? { text: textOf(title), words: wordsOf(title) } : { text: textBeside(before), words: wordsOf(title, before) },
                line: line && within([line.getBoundingClientRect()]),
                tags: line ? tagsOf(line) : [],
                after: after === null ? rest : { text: textOf(after), at: within([after.getBoundingClientRect()]) as Edges, words: wordsOf(after) },
                parts,
                offset: round(bounds.top - node.getBoundingClientRect().top),
            };
        },
        [id, layer] as const,
    );

const near = (actual: number | undefined, wanted: number, slack = 0.6): void => {
    expect(Math.abs((actual ?? NaN) - wanted), `${actual} が ${wanted} に近い`).toBeLessThanOrEqual(slack);
};

// 測った場所の丸めの差 (0.2px まで) を除いて、2 つの箱が同じ形か
const expectSameShape = (actual: Drawn, wanted: Drawn): void => {
    const numbersOf = (drawn: Drawn): number[] => (JSON.stringify(drawn).match(/-?\d+(?:\.\d+)?(?=[,}])/g) ?? []).map(Number);
    const wordsOf = (drawn: Drawn): string => JSON.stringify(drawn).replace(/-?\d+(?:\.\d+)?(?=[,}])/g, '0');
    expect(wordsOf(actual)).toBe(wordsOf(wanted));
    for (const [index, value] of numbersOf(actual).entries()) near(value, numbersOf(wanted)[index] ?? NaN, 0.2);
};

// 見えている字を、行ごとにまとめたもの。left は行の左の端 (px)、row は 1 行目から数えた行 (行の高さは 15px)
const rowsOf = (page: Page, selector: string): Promise<Array<{ text: string; left: number; row: number }>> =>
    page.locator(selector).evaluate((line) => {
        const rows: Array<{ text: string; left: number; middle: number }> = [];
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
            for (let at = 0; at < node.length; at += 1) {
                const range = document.createRange();
                range.setStart(node, at);
                range.setEnd(node, at + 1);
                const { left, top, width, height } = range.getBoundingClientRect();
                if (width === 0) continue;
                const last = rows.at(-1);
                if (last && Math.abs(last.middle - (top + height / 2)) < 4) last.text += node.data[at];
                else rows.push({ text: node.data[at] as string, left, middle: top + height / 2 });
            }
        }
        const { left, top } = line.getBoundingClientRect();
        const padding = Number.parseFloat(getComputedStyle(line).paddingTop);
        return rows.map((row) => ({ text: row.text.trim(), left: Math.round(row.left - left) || 0, row: Math.round((row.middle - top - padding - 7.5) / 15) || 0 }));
    });

test.describe('形', () => {
    const BODY = '# 計画\n\n- 題 #tagid:1281@mbp #started_at:2026-12-30T17:45\n  > 詳細の文\n- 題だけ #a:1\n- タグなし\n';

    test('何も書かない文書も TB も、題、タグ 1 行ずつ、詳細の順に、左をそろえて並ぶ', async ({ page }) => {
        const shapes: Drawn[][] = [];
        for (const direction of [undefined, 'TB'] as const) {
            await draw(page, doc(BODY, direction === undefined ? {} : { direction }));
            await expect(page.locator('#host')).toHaveAttribute('data-tag-direction', 'TB');
            shapes.push([await drawnOf(page, 2), await drawnOf(page, 3), await drawnOf(page, 4)]);
        }
        expect(shapes[1]).toEqual(shapes[0]);
        const [full, plain, bare] = shapes[0] as [Drawn, Drawn, Drawn];
        expect(full.title.text).toBe('題');
        expect(full.tags.map(({ text }) => text)).toEqual(['#tagid:1281@mbp', '#started_at:2026-12-30T17:45']);
        expect(full.after?.text).toBe('詳細の文');
        // 題の 20px のあと、上に 2px、15px が 2 行、下に 3px
        expect(full.line).toMatchObject({ left: 0, top: 20, bottom: 55 });
        for (const [index, { at }] of full.tags.entries()) {
            near(at.left, 0);
            near(at.top, 22 + 15 * index);
        }
        // 短いタグの右の空いた所は、タグではない
        expect(full.tags[0]?.at.right).toBeLessThan((full.tags[1]?.at.right ?? NaN) - 20);
        expect(full.after?.at).toMatchObject({ left: 0, top: 55, bottom: full.height });
        expect([plain.height, plain.after, plain.line?.top, plain.line?.bottom]).toEqual([40, null, 20, 40]);
        expect([bare.height, bare.line, bare.after]).toEqual([20, null, null]);
        expect(await page.locator(nth(2, '.mdag-tags')).evaluate((tag) => [getComputedStyle(tag).fontSize, getComputedStyle(tag).lineHeight])).toEqual(['11px', '15px']);
    });

    test('タグの行と、すぐ下の詳細の間は 3px で、コードや段落との間と同じ。段落のあとの詳細と、LR の詳細の上の余白は変わらない', async ({ page }) => {
        const written = ['題 #a:1\n  > 詳細', '[ ] 題 %色なし #a:1\n  > 詳細', '#a:1\n  > 詳細', '題 #a:1\n\n  二つ目', '題 #a:1\n  ```js\n  let a = 1\n  ```', '題 #a:1\n\n  二つ目\n\n  > 詳細', '[ ] 題 #a:1\n\n  二つ目\n\n  > 詳細'];
        const source = (direction: 'TB' | 'LR'): string => doc(`# 計画\n\n${written.map((text) => `- ${text}\n`).join('')}`, { direction });
        // 詳細か、題のあとのまとまりの初めの要素の、上の端と、その前にあるもの (タグの文字の行か、前の要素か、題) の下の端との間
        const gapsOf = (): Promise<number[]> =>
            page.evaluate(() =>
                [2, 3, 4, 5, 6, 7, 8].map((id) => {
                    const box = document.querySelector(`.mdag-nodes > .mdag-node[data-id="${id}"] .mdag-box`) as HTMLElement;
                    const line = box.querySelector<HTMLElement>(':scope > .mdag-tags');
                    const block = (box.querySelector('.mdag-details') ?? box.querySelector('.mdag-after')?.firstElementChild) as HTMLElement;
                    const before = block.previousElementSibling?.getBoundingClientRect().bottom;
                    const rows = line === null ? 0 : line.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(line).paddingBottom);
                    return Math.round((block.getBoundingClientRect().top - (before ?? rows)) * 10) / 10;
                }),
            );
        await draw(page, source('TB'));
        expect(await gapsOf()).toEqual([3, 3, 3, 3, 3, 3, 3]);
        const heights = await Promise.all([2, 3, 4].map(async (id) => (await drawnOf(page, id)).height));
        // 題の 20px (題がなければ 0)、タグの行の 20px、詳細の 22px と下の余白の 4px
        expect(heights).toEqual([66, 66, 46]);
        await draw(page, source('LR'));
        expect(await page.locator(nth(2, '.mdag-details')).evaluate((details) => getComputedStyle(details).marginTop)).toBe('3px');
    });

    test('下線は箱の下に引く。LR は題の右に 1 列で、向きの印も分けた要素もない。片付けると印が外れる', async ({ page }) => {
        await draw(page, doc(BODY));
        const gapOf = (): Promise<number> =>
            page.evaluate((selector) => {
                const box = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
                const lines = [...document.querySelectorAll('.mdag-underline')].map((line) => line.getBoundingClientRect());
                return Math.min(...lines.filter(({ left, right }) => left <= box.left && right >= box.right).map(({ top }) => Math.abs(top - box.bottom)));
            }, nth(3, '.mdag-box'));
        expect(await gapOf()).toBeLessThan(3);
        await draw(page, doc(BODY, { direction: 'LR' }));
        expect(await page.locator('#host').getAttribute('data-tag-direction')).toBeNull();
        expect(await page.locator('.mdag-after, .mdag-tag, .mdag-stacked').count()).toBe(0);
        const beside = await drawnOf(page, 3);
        expect(beside.height).toBe(20);
        near(beside.line?.left, (beside.title.words?.right ?? 0) + 4, 1);
        await draw(page, doc(BODY));
        await page.evaluate(() => (window as unknown as DirectionPage).diagram.destroy());
        expect(await page.locator('#host').getAttribute('data-tag-direction')).toBeNull();
    });

    // 内容ごとの、題に残る文字と、タグの下に来る文字
    const CONTENTS: Array<{ name: string; written: string; title: string; after: string | null }> = [
        { name: '題だけ', written: '題 #a:1 #b:2', title: '題', after: null },
        { name: '続きの行', written: '題 #a:1 #b:2\n  続き', title: '題 続き', after: null },
        { name: '詳細', written: '題 #a:1 #b:2\n  > 詳細', title: '題', after: '詳細' },
        { name: '続きの行と詳細', written: '題 #a:1 #b:2\n  続き\n  > 詳細', title: '題 続き', after: '詳細' },
        { name: 'コード', written: '題 #a:1 #b:2\n  ```js\n  let a = 1\n  ```', title: '題', after: 'let a = 1' },
        { name: '表', written: '題 #a:1 #b:2\n\n  | 甲 | 乙 |\n  | - | - |\n  | 丙 | 丁 |', title: '題', after: '甲 乙 丙 丁' },
        { name: '段落 2 つ', written: '題 #a:1 #b:2\n\n  二つ目\n\n  三つ目', title: '題', after: '二つ目 三つ目' },
        { name: '詳細のあとの段落', written: '題 #a:1 #b:2\n  > 詳細\n\n  後の段落', title: '題', after: '詳細 後の段落' },
        { name: 'HTML', written: '題 #a:1 #b:2\n  <div>中身</div>', title: '題', after: '中身' },
        { name: '画像と詳細', written: `![絵](${IMAGE}) #a:1 #b:2\n  > 詳細`, title: '', after: '詳細' },
        { name: '数式の題と詳細', written: '$$x^2$$ #a:1 #b:2\n  > 詳細', title: 'x^2', after: '詳細' },
        { name: '題の中の数式と詳細', written: '面積 $$x^2$$ です #a:1 #b:2\n  > 詳細', title: '面積 x^2 です', after: '詳細' },
        { name: '段落の題の中の数式', written: '面積 $$x^2$$ です #a:1 #b:2\n\n  二つ目', title: '面積 x^2 です', after: '二つ目' },
        { name: 'タスクと詳細', written: '[ ] 題 #a:1 #b:2\n  > 詳細', title: '題', after: '詳細' },
        { name: '題が段落になるタスクと詳細', written: '[ ] 題 #a:1 #b:2\n\n  > 詳細', title: '題', after: '詳細' },
        { name: '中止と、コードと詳細', written: '[-] 題 #a:1 #b:2\n\n  ```js\n  let a = 1\n  ```\n\n  > 詳細', title: '題', after: 'let a = 1 詳細' },
        { name: '番号と詳細', written: '[ ] 題 #a:1 #b:2\n  続き\n\n  二つ目', title: '題 続き', after: '二つ目' },
        { name: 'マイルストーンと段落', written: '**題** #a:1 #b:2\n\n  二つ目\n\n  > 詳細', title: '題', after: '二つ目 詳細' },
        { name: '題がなく、詳細だけ', written: '#a:1 #b:2\n  > 詳細', title: '', after: '詳細' },
        { name: '題も詳細もない', written: '#a:1 #b:2', title: '', after: null },
    ];
    for (const { name, written, title, after } of CONTENTS) {
        test(`題、タグ、そのあとのまとまりの順に並ぶ: ${name}`, async ({ page }) => {
            const source = (direction: 'TB' | 'LR'): string => doc(`# 計画\n\n- ${written}\n- 隣\n`, { direction });
            await draw(page, source('LR'));
            const flat = await page.locator(nth(2, '.mdag-content')).innerHTML();
            await draw(page, source('TB'));
            await page.waitForFunction(() => [...document.images].every(({ complete }) => complete));
            const node = await drawnOf(page, 2);
            expect(node.title.text).toBe(title);
            expect(node.after?.text ?? null).toBe(after);
            expect(node.tags.map(({ text }) => text)).toEqual(['#a:1', '#b:2']);
            expect(node.offset).toBe(0);
            const top = node.title.words === null ? 0 : (node.line?.top ?? NaN);
            if (node.title.words !== null) expect(node.title.words.bottom).toBeLessThanOrEqual(top + 0.6);
            expect(node.line).toMatchObject({ left: 0, top, bottom: top + 35 });
            if (node.after) {
                near(node.after.at.top, top + 35, 0.2);
                near(node.after.at.bottom, node.height, 0.6);
            } else near(node.height, top + 35);
            // 中身は減りも増えもしない。タスクの文字の包みが 2 つに分かれるだけ
            const joined = await page.locator(nth(2, '.mdag-box')).evaluate((box) => [...box.querySelectorAll(':scope > .mdag-content')].map((part) => part.innerHTML).join(''));
            expect(joined.replace('</span><span class="mdag-task-label">', '')).toBe(flat);
            // 空白だけの包みは作らない (続きの初めの要素が、タグのすぐ下のまとまりになる)
            expect(await page.locator(nth(2, '.mdag-task-label')).evaluateAll((labels) => labels.filter((label) => label.textContent?.trim() === '').length)).toBe(0);
        });
    }

    test('見出しでも同じ。マイルストーンの ◆ は、題に 1 つだけ', async ({ page }) => {
        await draw(page, doc('# 計画 #k:v\n\n> 詳細\n\n- **節目** #a:1\n\n  二つ目\n\n- **節目** #a:1\n  > 詳細\n- **節目** #a:1\n'));
        const root = await drawnOf(page, 1);
        expect([root.title.text, root.after?.text]).toEqual(['計画', '詳細']);
        const marks = await page.evaluate(() =>
            [2, 3, 4].map((id) =>
                [...document.querySelectorAll(`.mdag-nodes > .mdag-node[data-id="${id}"] :is(.mdag-content, .mdag-content p)`)]
                    .filter((element) => getComputedStyle(element, '::before').content.includes('◆'))
                    .map((element) => element.closest('.mdag-after') === null),
            ),
        );
        expect(marks).toEqual([[true], [true], [true]]);
    });
});

test.describe('題の右の部品', () => {
    const LONG = '長い文がずっと右まで続いている';
    // いちばん広いものが、題と部品、タグ、詳細のどれか
    const WIDEST = [
        { name: '題と部品', written: `札の${LONG}${LONG} %色なし %色あり #a:1\n  > 詳細`, widest: 'badge' },
        { name: 'タグ', written: '札 %色なし %色あり #expected_at:2026-12-31T12:00:00+09:00,2026-12-31T13:00:00+09:00\n  > 詳細', widest: 'line' },
        { name: '詳細', written: `札 %色なし %色あり #a:1\n  > ${LONG}`, widest: 'after' },
    ];
    for (const { name, written, widest } of WIDEST) {
        for (const details of ['always', 'hover']) {
            test(`題の文字のすぐ右に並び、箱の幅はいちばん広いものになる (${name}、詳細 ${details})`, async ({ page }) => {
                await draw(page, doc(`# 計画\n\n- ${written}\n`, { details }), {}, '3 件');
                const node = await drawnOf(page, 2);
                const { bands, labels, badge, 'note-mark': mark } = node.parts;
                expect(bands).toMatchObject({ left: 0, top: 0, bottom: node.height });
                near(node.line?.left, (bands?.right ?? NaN) + 4);
                near(labels?.left, (node.title.words?.right ?? NaN) + 4, 1);
                // 部品は 1 行目の高さ (0 から 20px) の中にあり、題の下へはみ出さない
                for (const part of [labels, badge, ...(details === 'hover' ? [mark] : [])]) {
                    expect(part?.top).toBeGreaterThanOrEqual(0);
                    expect(part?.bottom).toBeLessThanOrEqual(20);
                    near(((part?.top ?? NaN) + (part?.bottom ?? NaN)) / 2, 10, 1);
                }
                if (details === 'hover') near(mark?.left, (labels?.right ?? NaN) + 4);
                else expect(mark).toBeUndefined();
                near(badge?.left, ((details === 'hover' ? mark?.right : labels?.right) ?? NaN) + 4);
                expect(node.line?.top).toBe(20);
                const rights = { badge: badge?.right ?? 0, line: node.line?.right ?? 0, after: details === 'always' ? (node.after?.at.right ?? 0) : 0 };
                near(node.width, Math.max(...Object.values(rights)), 1);
                if (widest !== 'after' || details === 'always') near(node.width, rights[widest as keyof typeof rights], 1);
            });
        }
    }

    test('2 行の題では、長いほうの行のすぐ右の、1 行目の高さに来る', async ({ page }) => {
        await draw(page, doc(`# 計画\n\n- 札 %色なし #a:1\n  続きの行は題より長い\n`), {}, '3 件');
        const node = await drawnOf(page, 2);
        near(node.parts.labels?.left, (node.title.words?.right ?? NaN) + 4, 1);
        near(((node.parts.labels?.top ?? NaN) + (node.parts.labels?.bottom ?? NaN)) / 2, 10, 1);
        expect(node.line?.top).toBe(40);
    });

    test('題のないノードでは、タグが箱のいちばん上に来て、部品はその 1 行目の右に並ぶ', async ({ page }) => {
        await draw(page, doc('# 計画\n\n- %色なし #only:tag #b:2\n  > 詳細\n- #only:tag #b:2\n', { details: 'click' }));
        const node = await drawnOf(page, 2);
        expect([node.offset, node.title.text, node.line?.top, node.line?.left]).toEqual([0, '', 0, 0]);
        near(node.parts.labels?.left, (node.line?.right ?? NaN) + 4, 1);
        near(node.parts['note-mark']?.left, (node.parts.labels?.right ?? NaN) + 4, 1);
        expect(node.parts.labels?.top).toBeLessThan(3);
        const alone = await drawnOf(page, 3);
        expect([alone.offset, alone.line?.top, alone.height]).toEqual([0, 0, 35]);
    });
});

// 図の全部のノードの箱と部品、線の道筋、名前の入力欄を置く場所 (図の領域からの px)
const figureOf = (page: Page): Promise<unknown> =>
    page.evaluate(() => {
        const { diagram } = window as unknown as DirectionPage;
        const round = (value: number): number => Math.round(value * 10) / 10;
        const host = (document.querySelector('#host') as HTMLElement).getBoundingClientRect();
        const rectOf = (element: Element): number[] => {
            const { left, top, width, height } = element.getBoundingClientRect();
            return [left - host.left, top - host.top, width, height].map(round);
        };
        const nodes = [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map((node) => {
            const box = node.querySelector('.mdag-box') as HTMLElement;
            const cover = document.createElement('div');
            const detach = diagram.view.attachOverlay(cover, { target: { node: Number(node.dataset.id) }, place: 'label' });
            const label = rectOf(cover);
            detach();
            const parts = [...box.querySelectorAll<HTMLElement>(':scope > :is(.mdag-bands, .mdag-labels, .mdag-note-mark, .mdag-badge)')].filter(({ offsetWidth }) => offsetWidth > 0);
            return { id: node.dataset.id, box: rectOf(box), label, parts: parts.map((part) => [part.className, ...rectOf(part)]) };
        });
        return { nodes, lines: [...document.querySelectorAll('.mdag-edges path')].map((path) => path.getAttribute('d')), folds: [...document.querySelectorAll('.mdag-fold')].map(rectOf) };
    });

test.describe('見せ方', () => {
    const BODY = [
        '# 計画 #k:v\n\n> 詳細の文\n',
        '- 札の題 %色なし %色あり #a:1 #b:2\n  > 詳細\n',
        '- 札の題 %色なし #a:1\n\n  二つ目\n\n  ```js\n  let a = 1\n  ```\n',
        '- [x] 済んだ題 %色なし #a:1\n  > 詳細\n    - 子 #a:1\n',
        '- [-] 中止の題 #a:1\n  続き\n  > 詳細\n',
        '- **節目** #a:1\n\n  二つ目\n',
        '- #only:tag\n  > 詳細だけ\n',
        '- %色なし #only:tag #b:2\n',
        '- %色なし #only:tag\n  > 部品の右にある詳細\n\n  ```js\n  let a = 1\n  ```\n',
        '- 前 #a:1\n  > 詳細\n\n  後の段落\n',
        '- 題だけ #a:1\n',
        '- タグなし\n  > 詳細\n',
        '- #only:tag\n  ```js\n  let a = 1\n  ```\n',
        '- %色なし #only:tag\n\n  | 表 | 列 |\n  |---|---|\n  | 1 | 2 |\n',
    ].join('');
    const RELATED = '    relations:\n        - "札の題 -> 前"\n        - "中止の題 -> タグなし"';
    const TAGS = ['always', 'hover', 'click', 'never'];
    const DETAILS = ['always', 'hover', 'click', 'never'];
    const isShown = (tags: string, details: string): boolean => tags === 'always' || (details === 'always' && tags !== 'never');

    for (const details of DETAILS) {
        test(`詳細が ${details} のとき、タグが見えないノードは LR と同じ図になり、見えるノードではタグが題の下に出る`, async ({ page }) => {
            for (const tags of TAGS) {
                const figures: unknown[] = [];
                for (const direction of ['LR', 'TB'] as const) {
                    await draw(page, doc(BODY, { direction, tags, details, extra: RELATED }), {}, '3 件');
                    figures.push(await figureOf(page));
                }
                const node = await drawnOf(page, 2);
                expect(node.line !== null, `${tags} / ${details}`).toBe(isShown(tags, details));
                if (isShown(tags, details)) expect(node.line?.top).toBe(20);
                else expect(figures[1], `${tags} / ${details}`).toEqual(figures[0]);
            }
        });
    }

    test('図の上の端が画面の外へ出ていても、題もタグも見えないノードの箱と線は LR と同じになる', async ({ page }) => {
        const body = '# 計画\n\n- 前\n- $code #only:tag\n  ```js\n  let a = 1\n  let b = 1\n  ```\n- $table #only:tag\n\n  | 表 | 列 |\n  |---|---|\n  | 1 | 2 |\n';
        const extra = '    relations:\n        depends:\n            - 前 --> $code\n            - 前 --> $table';
        for (const top of [0, -20, -30]) {
            await page.addStyleTag({ content: `#host { position: absolute; top: ${top}px; }` });
            const figures: unknown[] = [];
            for (const direction of ['LR', 'TB'] as const) {
                await draw(page, doc(body, { direction, tags: 'never', extra }));
                expect(await page.locator('.mdag-edge:not([data-kind="tree"])').count()).toBe(2);
                figures.push(await figureOf(page));
            }
            expect(figures[1], `上の端 ${top}`).toEqual(figures[0]);
        }
    });

    test('薄いノードだけ見せ方が違っても同じ。描いたあとに詳細の見せ方を替えても、初めから描いた図と同じ', async ({ page }) => {
        const dim = (direction: 'TB' | 'LR'): string => doc(BODY, { direction, details: 'click', extra: '    tasks:\n        dim: { states: ["x", "-"], tags: click, details: click }' });
        await draw(page, dim('TB'), {}, '3 件');
        const [done, plain] = [await drawnOf(page, 4), await drawnOf(page, 2)];
        expect([done.line, plain.line?.top]).toEqual([null, 20]);
        await draw(page, dim('LR'), {}, '3 件');
        const beside = await drawnOf(page, 4);
        expect([done.width, done.height, done.parts]).toEqual([beside.width, beside.height, beside.parts]);

        await draw(page, doc(BODY, { tags: 'hover', details: 'hover' }), {}, '3 件');
        await page.evaluate(() => (window as unknown as DirectionPage).diagram.view.setOptions({ details: 'always' }));
        const turned = await figureOf(page);
        await draw(page, doc(BODY, { tags: 'hover', details: 'hover' }), { details: 'always' }, '3 件');
        expect(turned).toEqual(await figureOf(page));
        expect((await drawnOf(page, 2)).line?.top).toBe(20);
    });

    test('詳細の印、コードの塊の縁、幅の上限のある図でも、中身が箱からはみ出さない', async ({ page }) => {
        await page.addStyleTag({ content: '#host.markdag { --markdag-max-width: 180px; }' });
        await draw(page, doc('# 計画\n\n- 札の長い題がとても長く続いて折り返す %色なし #expected_at:2026-12-31T12:00 #a:1\n  > 長い詳細の文が折り返す長い詳細の文が折り返す\n', { details: 'always' }), {}, '3 件');
        const node = await drawnOf(page, 2);
        expect(node.width).toBeLessThanOrEqual(180);
        for (const right of [node.title.words?.right, node.line?.right, node.after?.at.right, node.parts.badge?.right]) expect(right).toBeLessThanOrEqual(node.width + 1);
        expect(node.line?.top).toBeGreaterThanOrEqual((node.title.words?.bottom ?? NaN) - 0.6);
    });
});

// 部品 (色の帯、%名前、札、i のボタン、差分の短い文字) のない箱は上から積むだけで、部品のある箱だけを格子で並べる。
// 部品は描いたあとにも付いたり外れたりするので、そのたびに並べ方が合っているかを、初めからそうだった図と比べて確かめる
test.describe('部品のある箱とない箱', () => {
    const BODY = [
        '# 計画 #k:v\n\n> 詳細の文\n',
        '- 札の題 #a:1 #b:2\n  > 詳細\n',
        '- 札だけ #a:1\n',
        '- 札の長い題がずっと右まで続いている #a:1\n\n  二つ目\n\n  ```js\n  let a = 1\n  ```\n',
        '- [-] 札の中止 #a:1\n  続き\n  > 詳細\n    - 札の子 #a:1\n',
        '- **節目** #expected_at:2026-12-31T12:00:00+09:00\n\n  二つ目\n',
        '- #only:tag #b:2\n  > 詳細だけ\n',
        '- 札の数式 #a:1\n\n  - 入れ子\n',
        '- 題 $$x^2$$ 続き #a:1\n\n  後の段落\n',
        '- タグなしの札\n  > 詳細\n',
    ].join('');
    type Shape = { figure: unknown; nodes: Drawn[]; displays: string[] };
    const shapeOf = async (page: Page): Promise<Shape> => {
        const ids = await page.locator('.mdag-nodes > .mdag-node').evaluateAll((nodes) => nodes.map((node) => Number((node as HTMLElement).dataset.id)));
        const nodes: Drawn[] = [];
        for (const id of ids) nodes.push(await drawnOf(page, id));
        const displays = await page.locator('.mdag-nodes .mdag-box').evaluateAll((boxes) => boxes.map((box) => getComputedStyle(box).display));
        return { figure: await figureOf(page), nodes, displays };
    };
    // 札を、描いたあとで付け外しできる図
    const drawBadges = (page: Page, source: string, isOn: boolean): Promise<void> =>
        page.evaluate(
            ([source, isOn, at]) => {
                const target = window as unknown as DirectionPage & { isOn: boolean };
                target.isOn = isOn;
                target.diagram = target.lab.draw(source, { hooks: { decorateNode: ({ node }) => (target.isOn && node.text.includes('札') ? { badge: '3 件' } : null) } });
                target.diagram.view.setTransform(at);
            },
            [source, isOn, AT] as const,
        );
    const settle = (page: Page): Promise<void> => page.waitForTimeout(80);

    test('部品のない箱は、格子にしたときと字も部品も箱も線も同じになる', async ({ page }) => {
        const isShown = '.mdag-node:is([data-tags="always"], [data-details="always"]:not([data-tags="never"]))';
        // 詳細が hover なら、詳細のあるノードに i のボタンが出る
        for (const [tags, details, count] of [['always', 'always', 10], ['hover', 'always', 10], ['always', 'hover', 6]] as const) {
            await draw(page, doc(BODY, { tags, details }));
            const plain = await shapeOf(page);
            expect(plain.displays.filter((display) => display === 'inline-block')).toHaveLength(count);
            const forced = await page.addStyleTag({ content: `.markdag ${isShown} .mdag-stacked.mdag-stacked { display: inline-grid; grid-template-columns: repeat(6, auto) 1fr; gap: 0; }` });
            await draw(page, doc(BODY, { tags, details }));
            const grid = await shapeOf(page);
            expect(grid.displays.filter((display) => display === 'inline-grid'), `${tags} / ${details}`).toHaveLength(10);
            expect(plain.figure, `${tags} / ${details}`).toEqual(grid.figure);
            for (const [index, node] of plain.nodes.entries()) expectSameShape(node, grid.nodes[index] as Drawn);
            await forced.evaluate((style) => (style as Element).remove());
        }
    });

    test('札があとから付いた図、外れた図は、初めからそうだった図と同じ', async ({ page }) => {
        const wanted: Shape[] = [];
        for (const isOn of [false, true]) {
            await drawBadges(page, doc(BODY), isOn);
            wanted.push(await shapeOf(page));
        }
        expect(wanted[1]?.displays.filter((display) => display === 'inline-grid').length).toBeGreaterThan(4);
        await drawBadges(page, doc(BODY), false);
        for (const isOn of [true, false, true]) {
            await page.evaluate((isOn) => {
                const target = window as unknown as DirectionPage & { isOn: boolean };
                target.isOn = isOn;
                target.diagram.view.refreshDecorations();
            }, isOn);
            await settle(page);
            expect(await shapeOf(page), `札 ${isOn}`).toEqual(wanted[isOn ? 1 : 0]);
        }
    });

    test('詳細の見せ方で i のボタンが出入りしても、初めからその見せ方だった図と同じ', async ({ page }) => {
        const MODES = ['always', 'hover', 'click', 'always'] as const;
        const wanted: Shape[] = [];
        for (const details of MODES) {
            await draw(page, doc(BODY), { details });
            wanted.push(await shapeOf(page));
        }
        await draw(page, doc(BODY), { details: 'hover' });
        for (const [index, details] of MODES.entries()) {
            await page.evaluate((details) => (window as unknown as DirectionPage).diagram.view.setOptions({ details }), details);
            await settle(page);
            expect(await shapeOf(page), details).toEqual(wanted[index]);
        }
    });

    test('%名前と色の帯: 編集で付け外しした図も、差分で消えたものを出して終わった図も、初めからそうだった図と同じ', async ({ page }) => {
        const source = (groups: string): string => doc(`# 計画\n\n- 題 ${groups} #a:1\n  > 詳細\n- 隣 #a:1\n`);
        const GROUPS = ['', '%色なし', '%色あり', '%色なし %色あり'];
        const wanted: Shape[] = [];
        for (const groups of GROUPS) {
            await draw(page, source(groups));
            wanted.push(await shapeOf(page));
        }
        expect(wanted.map(({ displays }) => displays[1])).toEqual(['inline-block', 'inline-grid', 'inline-grid', 'inline-grid']);
        for (const before of GROUPS) {
            for (const [index, after] of GROUPS.entries()) {
                await draw(page, source(before));
                await page.evaluate((next) => (window as unknown as DirectionPage).diagram.update(next), source(after));
                await settle(page);
                expect(await shapeOf(page), `${before} から ${after}`).toEqual(wanted[index]);
                await draw(page, source(after), { diffFrom: source(before) });
                const node = await drawnOf(page, 2);
                // 消えた帯と名前も部品なので、題の行に並び、タグはその下に来る
                expect(node.line?.top, `差分 ${before} から ${after}`).toBe(20);
                for (const part of [node.parts.labels, node.parts['diff-chips']]) if (part) expect(part.bottom).toBeLessThanOrEqual(20);
                await page.evaluate(() => (window as unknown as DirectionPage).diagram.clearDiff(0));
                await settle(page);
                expect(await shapeOf(page), `差分のあと ${before} から ${after}`).toEqual(wanted[index]);
            }
        }
    });

    test('差分の短い文字が、枝を閉じて付き、開いて外れても、題の行に並ぶ', async ({ page }) => {
        const source = (value: number): string => doc(`# 計画\n\n- 親 #a:1\n  > 詳細\n    - 子 #b:${value}\n- 隣 #a:1\n`);
        await draw(page, source(2), { diffFrom: source(1) });
        // 線は、描いた順で道のまとめ方が変わるので、ノードだけを比べる
        const nodesOf = async (): Promise<unknown> => {
            const { nodes, displays, figure } = await shapeOf(page);
            return [nodes, displays, (figure as { nodes: unknown }).nodes];
        };
        const open = await nodesOf();
        const parent = await drawnOf(page, 2);
        expect(parent.parts['diff-chips']).toBeUndefined();
        const toggle = async (): Promise<void> => {
            await page.locator('.mdag-fold[data-id="2"]').first().click();
            await page.waitForTimeout(500);
            await page.evaluate((at) => (window as unknown as DirectionPage).diagram.view.setTransform(at), AT);
        };
        await toggle();
        const closed = await drawnOf(page, 2);
        expect(closed.parts['diff-chips']?.bottom).toBeLessThanOrEqual(20);
        near(closed.parts['diff-chips']?.left, (closed.title.words?.right ?? NaN) + 4, 1);
        expect([closed.line, closed.after]).toEqual([parent.line, parent.after]);
        await toggle();
        expect(await nodesOf()).toEqual(open);
        await toggle();
        await page.evaluate(() => (window as unknown as DirectionPage).diagram.clearDiff(0));
        await settle(page);
        expect(await drawnOf(page, 2)).toEqual(parent);
        expect(await page.locator(nth(2, '.mdag-box')).evaluate((box) => getComputedStyle(box).display)).toBe('inline-block');
    });
});

test.describe('吹き出し', () => {
    const overlapOf = (page: Page): Promise<{ covered: string[]; gap: number; isBelow: boolean; left: number }> =>
        page.evaluate((selector) => {
            const popover = (document.querySelector('.mdag-popover') as HTMLElement).getBoundingClientRect();
            const box = document.querySelector(selector) as HTMLElement;
            const words = [...box.querySelectorAll<HTMLElement>('.mdag-tags, .mdag-content')].filter(({ offsetHeight }) => offsetHeight > 0);
            const covered = words.filter((part) => {
                const rect = part.getBoundingClientRect();
                return rect.bottom > popover.top + 0.5 && popover.bottom > rect.top + 0.5;
            });
            const bounds = box.getBoundingClientRect();
            const isBelow = popover.top >= bounds.top + 1;
            return { covered: covered.map((part) => part.textContent ?? ''), gap: isBelow ? popover.top - bounds.bottom : bounds.top - popover.bottom, isBelow, left: Math.round(popover.left - bounds.left) };
        }, nth(2, '.mdag-box'));

    for (const count of [1, 2, 3]) {
        test(`詳細の吹き出しは、タグ ${count} 個の行を 1 つも隠さない。下に入りきらず上に出るときは、題も隠さない`, async ({ page }) => {
            const tags = ['#a:1', '#b:2', '#c:3'].slice(0, count).join(' ');
            for (const height of [800, 150]) {
                await page.addStyleTag({ content: `#host { height: ${height}px; }` });
                await draw(page, doc(`# 計画\n\n- 題 ${tags}\n  > 詳細の 1 行目\n  >\n  > 詳細の 2 行目\n`, { details: 'click' }), {}, '', { ...AT, y: height === 800 ? 300 : 100 });
                await page.locator(nth(2, '.mdag-note-mark')).click();
                const { covered, gap, isBelow, left } = await overlapOf(page);
                expect(isBelow, `高さ ${height}`).toBe(height === 800);
                expect(covered).toEqual([]);
                near(gap, 2, 1.2);
                expect(left).toBe(-7);
            }
        });
    }

    test('吹き出しに入れたタグも、1 行に 1 つずつ並ぶ。LR では 1 列のまま', async ({ page }) => {
        const shapeOf = async (direction: 'TB' | 'LR'): ReturnType<typeof rowsOf> => {
            await draw(page, doc('# 計画\n\n- 題 #a:1 #b:2 #c:3\n  > 詳細\n', { direction, tags: 'click', details: 'click' }));
            await page.locator(nth(2, '.mdag-note-mark')).click();
            return rowsOf(page, '.mdag-popover-tags');
        };
        expect(await shapeOf('TB')).toEqual(['#a:1', '#b:2', '#c:3'].map((text, index) => ({ text, left: 0, row: index })));
        expect(await shapeOf('LR')).toEqual([{ text: '#a:1 #b:2 #c:3', left: 0, row: 0 }]);
    });
});

test.describe('押す', () => {
    const events = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as DirectionPage).events.splice(0));
    const settle = (page: Page): Promise<void> => page.waitForTimeout(40);
    const BODY = '# 計画\n\n- [ ] 題 #a:1 #b:22222\n\n  後の段落\n\n  > 詳細\n- 題 #a:1\n  <div><input type="checkbox"> 選ぶ</div>\n';

    test('閲覧でタグを押しても、タスクもノードのクリックも起きない。題、あとの段落、詳細は、LR と同じに働く', async ({ page }) => {
        const seen: string[][] = [];
        for (const direction of ['LR', 'TB'] as const) {
            await draw(page, doc(BODY, { direction }));
            // WebKit は、同じ文字列の innerHTML を続けて入れると、前の要素のチェックの状態まで引き継ぐ
            await page.locator(nth(3, 'input')).evaluate((input: HTMLInputElement) => (input.checked = false));
            const log: string[] = [];
            const press = async (name: string, act: () => Promise<void>): Promise<void> => {
                await act();
                await settle(page);
                log.push(`${name}: ${(await events(page)).join(', ')}`);
            };
            const line = page.locator(nth(2, '.mdag-tags'));
            await press('タグ', () => line.click());
            await press('タグを 2 回', () => line.dblclick());
            await press('題', () => page.locator(nth(2, '.mdag-content p')).first().click({ position: { x: 30, y: 10 } }));
            await press('段落', () => page.getByText('後の段落').click());
            await press('段落を 2 回', () => page.getByText('後の段落').dblclick());
            await page.evaluate(() => window.getSelection()?.removeAllRanges());
            await press('詳細を 2 回', () => page.locator(nth(2, '.mdag-details p')).dblclick());
            await page.evaluate(() => window.getSelection()?.removeAllRanges());
            const checked = async (name: string): Promise<void> => void log.push(`${name}: ${await page.locator(nth(3, 'input')).isChecked()}`);
            await press('題 (チェックボックスが 1 つだけあるノード)', () => page.locator(nth(3, '.mdag-content p')).first().click({ position: { x: 5, y: 10 } }));
            await checked('題のあと');
            await press('チェックボックスの文字', () => page.getByText('選ぶ').click());
            await checked('文字のあと');
            await page.locator(nth(3, 'input')).click();
            await checked('箱のあと');
            seen.push(log);
        }
        const [flat, stacked] = seen as [string[], string[]];
        expect(flat.slice(0, 2)).toEqual(['タグ: ', 'タグを 2 回: ']);
        expect(flat).toContain('題のあと: true');
        expect(stacked).toEqual(flat);
    });

    test('編集でタグを押すとタグの編集が開き、題をダブルクリックすると題の所だけに名前の入力が開く', async ({ page }) => {
        await edit(page, doc('# 計画\n\n- 題の文字 #a:1 #b:22222\n  > 詳細\n- #only:tag #b:2\n  > 詳細\n'));
        await page.locator(nth(2, '.mdag-tag')).nth(1).click();
        await expect(page.locator('.mdag-editor-tag-panel')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('.mdag-editor-tag-panel')).toBeHidden();
        // 短いタグの右の空いた所は、タグではない
        const first = await page.locator(nth(2, '.mdag-tag')).first().boundingBox();
        await page.mouse.click((first?.x ?? 0) + (first?.width ?? 0) + 8, (first?.y ?? 0) + 5);
        await settle(page);
        await expect(page.locator('.mdag-editor-tag-panel')).toBeHidden();
        await page.waitForTimeout(500);
        await page.locator(nth(2, '.mdag-content')).first().dblclick({ position: { x: 20, y: 10 } });
        const input = page.locator('.mdag-editor-name-input[data-for="node"]:visible');
        await expect(input).toBeVisible();
        // 入力欄の縁は、題の行から 2px はみ出す (タグの行の上の余白まで)
        const [field, line] = [await input.boundingBox(), await page.locator(nth(2, '.mdag-tags')).boundingBox()];
        expect((field?.y ?? NaN) + (field?.height ?? NaN)).toBeLessThanOrEqual((line?.y ?? NaN) + 2.1);
        await page.keyboard.press('Escape');
        // 題のないノードの置き場は、1 行の高さ
        const heights = await page.evaluate(() => {
            const { editor } = window as unknown as DirectionPage;
            return [2, 3].map((node) => {
                const cover = document.createElement('div');
                const detach = editor.view.attachOverlay(cover, { target: { node }, place: 'label' });
                const height = cover.getBoundingClientRect().height / editor.view.getTransform().k;
                detach();
                return Math.round(height);
            });
        });
        expect(heights).toEqual([20, 20]);
    });
});

// ノードの要素 (部品の並び、属性、文字) と、箱の大きさ、線の道筋
const contentsOf = (page: Page): Promise<{ nodes: string[]; figure: unknown }> =>
    page.evaluate(() => {
        const nodes = [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map((node) => {
            const copy = node.cloneNode(true) as HTMLElement;
            for (const name of ['style', 'data-selected', 'data-pinned']) copy.removeAttribute(name);
            copy.querySelectorAll('.mdag-box').forEach((box) => box.setAttribute('class', [...box.classList].sort().join(' ')));
            const box = node.querySelector('.mdag-box') as HTMLElement;
            return `${box.offsetWidth}x${box.offsetHeight} ${copy.outerHTML}`;
        });
        return { nodes, figure: [...document.querySelectorAll('.mdag-edges path')].map((path) => path.getAttribute('d')) };
    });

test('編集でタグを足す、消す、変える、向きを変える: 続けて直した図が、1 回で描いた図と同じになる', async ({ page }) => {
    const body = (tags: string): string => `# 計画\n\n- 題 ${tags}\n  > 詳細\n\n  後の段落\n- [ ] 次 #x:1\n`;
    const steps = [
        doc(body('')),
        doc(body('#a:1')),
        doc(body('#a:1 #b:2')),
        doc(body('#a:12345678 #b:2')),
        doc(body('#a:12345678 #b:2'), { direction: 'LR' }),
        doc(body('#b:2'), { direction: 'LR' }),
        doc(body('#b:2')),
        doc(body('')),
    ];
    const compare = async (kind: 'draw' | 'edit'): Promise<void> => {
        const open = (source: string): Promise<void> => (kind === 'draw' ? draw(page, source) : edit(page, source));
        const states: unknown[] = [];
        await open(steps[0] as string);
        for (const source of steps) {
            await page.evaluate(
                ([source, kind]) => {
                    const target = window as unknown as DirectionPage;
                    if (kind === 'draw') target.diagram.update(source);
                    else target.editor.setSource(source);
                },
                [source, kind] as const,
            );
            await page.waitForTimeout(60);
            states.push(await contentsOf(page));
        }
        for (const [index, source] of steps.entries()) {
            await open(source);
            await page.waitForTimeout(60);
            expect(states[index], `${kind} ${index}`).toEqual(await contentsOf(page));
        }
    };
    await compare('draw');
    await compare('edit');
});

test('閲覧と編集を切り替えても、タグの場所は変わらない', async ({ page }) => {
    await draw(page, doc('# 計画\n\n- 題 %色なし #a:1 #b:2\n  > 詳細\n'));
    const before = await drawnOf(page, 2);
    await page.evaluate(() => (window as unknown as DirectionPage).diagram.view.setOptions({ interaction: 'edit' }));
    expect(await drawnOf(page, 2)).toEqual(before);
    await page.evaluate(() => (window as unknown as DirectionPage).diagram.view.setOptions({ interaction: 'view' }));
    expect(await drawnOf(page, 2)).toEqual(before);
});

// タグの行は、閲覧でリンクもロゴもなければ 1 つの文字、ほかはタグごとの要素で描く。どちらでも同じ図になる
test.describe('2 つの描き方', () => {
    const VALUES = [
        { name: '値のないタグと 1 つの値と 3 つの値', written: '#a #b:1 #c:x,y,z', count: 3 },
        { name: '続いた空白と、タブと、囲みの中の #', written: '#a:"x   y" #b:"p\t\tq" #c:"1 #2"', count: 3 },
        { name: '長い値', written: `#a:${'long-value-'.repeat(20)} #b:"${'長い 値 '.repeat(20)}" #c:1`, count: 3 },
        { name: '日本語、絵文字、右から書く字', written: '#担当:佐藤 #b:🚀,済 #c:שלום,x #d:"a, b"', count: 4 },
        { name: '1 つだけ', written: '#only:tag', count: 1 },
        { name: 'HTML に見える字', written: '#a:"<b>x</b>" #b:"a&amp;b" #c:"&"', count: 3 },
    ];
    // 1 文字ずつの場所と、箱と行の大きさ
    const lettersOf = (page: Page, selector: string): Promise<{ text: string; places: number[][]; sizes: number[][] }> =>
        page.locator(selector).evaluate((line) => {
            const places: number[][] = [];
            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
            const origin = (line.closest('.mdag-node, .mdag-popover') as HTMLElement).getBoundingClientRect();
            const placeOf = ({ left, top, width, height }: DOMRect): number[] => [left - origin.left, top - origin.top, width, height];
            for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
                for (let at = 0; at < node.length; at += 1) {
                    if (/\s/.test(node.data[at] as string)) continue;
                    const range = document.createRange();
                    range.setStart(node, at);
                    range.setEnd(node, at + 1);
                    places.push(placeOf(range.getBoundingClientRect()));
                }
            }
            const outer = line.closest('.mdag-box') ?? line;
            return { text: (line.textContent ?? '').replaceAll('\n', ' '), places, sizes: [placeOf(line.getBoundingClientRect()), placeOf(outer.getBoundingClientRect())] };
        });
    const expectSamePlaces = (actual: number[][], wanted: number[][]): void => {
        expect(actual).toHaveLength(wanted.length);
        for (const [index, place] of actual.entries()) for (const [side, value] of place.entries()) near(value, wanted[index]?.[side] ?? NaN, 0.05);
    };
    const asEdit = (page: Page, isEdit: boolean): Promise<void> =>
        page.evaluate((interaction) => (window as unknown as DirectionPage).diagram.view.setOptions({ interaction }), isEdit ? ('edit' as const) : ('view' as const));

    for (const { name, written, count } of VALUES) {
        test(`${name}: 字の場所と箱の大きさが同じで、LR と同じ幅の字になる`, async ({ page }) => {
            const line = nth(2, '.mdag-tags');
            await draw(page, doc(`# 計画\n\n- 題 %色なし ${written}\n  > 詳細\n`));
            expect(await page.locator(`${line} > *:not(.mdag-emoji)`).count()).toBe(0);
            const plain = await lettersOf(page, line);
            await asEdit(page, true);
            expect(await page.locator(`${line} > .mdag-tag`).count()).toBe(count);
            const parted = await lettersOf(page, line);
            expect(plain.text).toBe(parted.text);
            expectSamePlaces(plain.places, parted.places);
            expectSamePlaces(plain.sizes, parted.sizes);
            await draw(page, doc(`# 計画\n\n- 題 %色なし ${written}\n  > 詳細\n`, { direction: 'LR' }));
            const flat = await lettersOf(page, line);
            expect(flat.text).toBe(plain.text);
            // 1 文字の幅は、置き場所の端数で丸め方が変わるので、タグ 1 つの幅で比べる (左右の端の丸めの 2px まで)
            const widthsOf = ({ places }: { places: number[][] }): number[] =>
                [...new Set(plain.places.map(([, top]) => top))].map((row) => {
                    const own = places.filter((_, index) => plain.places[index]?.[1] === row);
                    return Math.max(...own.map(([left = NaN, , width = NaN]) => left + width)) - Math.min(...own.map(([left = NaN]) => left));
                });
            const [stacked, inline] = [widthsOf(plain), widthsOf(flat)];
            expect(stacked.length).toBeGreaterThanOrEqual(count);
            for (const [index, width] of stacked.entries()) near(width, inline[index] ?? NaN, 2);
        });
    }

    test('吹き出しでも同じ。幅の上限で折り返す所も同じ', async ({ page }) => {
        const shapes = [];
        for (const isEdit of [false, true]) {
            await draw(page, doc(`# 計画\n\n- 題 #a:1 #b:"x   y" #c:"${'長い 値 '.repeat(20)}" #d:4\n  > 詳細\n`, { tags: 'click', details: 'click' }));
            await asEdit(page, isEdit);
            await page.locator(nth(2, '.mdag-note-mark')).click();
            expect(await page.locator('.mdag-popover-tags > .mdag-tag').count()).toBe(isEdit ? 4 : 0);
            shapes.push(await lettersOf(page, '.mdag-popover-tags'));
        }
        const [plain, parted] = shapes as [Awaited<ReturnType<typeof lettersOf>>, Awaited<ReturnType<typeof lettersOf>>];
        expect(plain.text).toBe(parted.text);
        expectSamePlaces(plain.places, parted.places);
        expectSamePlaces(plain.sizes, parted.sizes);
    });

    test('差分の印の場所と文字も同じ。リンクかロゴのある行だけ、閲覧でもタグごとに分ける', async ({ page }) => {
        const source = (tags: string): string => doc(`# 計画\n\n- 題 ${tags}\n  > 詳細\n- 隣 #a:1 #r:[表示](https://a.b)\n`);
        await draw(page, source('#a:1,9 #d #e:5'), { diffFrom: source('#a:1,2,3 #b:2 #c #d:4 #e:5') });
        const line = nth(2, '.mdag-tags');
        const marksOf = (): Promise<string[]> => page.locator(`${line} :is(.mdag-diff-ins, .mdag-diff-del)`).evaluateAll((marks) => marks.map(({ className, textContent }) => `${className} ${textContent}`));
        expect(await page.locator('.mdag-nodes .mdag-tag').count()).toBe(2);
        const [plain, marks] = [await lettersOf(page, line), await marksOf()];
        expect(marks.length).toBeGreaterThan(3);
        await asEdit(page, true);
        const parted = await lettersOf(page, line);
        expect(await marksOf()).toEqual(marks);
        expect(plain.text).toBe(parted.text);
        expectSamePlaces(plain.places, parted.places);
        expectSamePlaces(plain.sizes, parted.sizes);
    });

    test('ロゴがなくなったタグでは、消えたロゴをタグの字のすぐ前に出す', async ({ page }) => {
        const source = (keys: string): string => doc('# 計画\n\n- 題 #b:2 #s:9\n  > 詳細\n').replace('    tags:\n', `    tags:\n        keys: ${keys}\n`).replace('    groups:', '    icons: { done: "🚀" }\n    groups:');
        await draw(page, source('{ s: {} }'), { diffFrom: source('{ s: { icon: done } }') });
        expect((await rowsOf(page, nth(2, '.mdag-tags'))).map(({ text, row }) => [text.replace(/^[^#]+/, 'ロゴ '), row])).toEqual([['#b:2', 0], ['ロゴ #s:9', 1]]);
    });

    test('あとからロゴが届くと、タグごとに分けた行に替わる', async ({ page }) => {
        const source = doc('# 計画\n\n- 題 #s:1 #b:2\n').replace('    tags:\n', '    tags:\n        keys: { s: { icon: done } }\n').replace('    groups:', '    icons: { done: "x:done" }\n    groups:');
        await draw(page, source);
        expect(await page.locator(nth(2, '.mdag-tag')).count()).toBe(0);
        await page.evaluate((svg) => (window as unknown as DirectionPage).diagram.view.setIconSvg('x:done', svg), LOGO);
        await page.waitForTimeout(80);
        expect(await page.locator(nth(2, '.mdag-tag')).count()).toBe(2);
        expect((await rowsOf(page, nth(2, '.mdag-tags'))).map(({ text, row }) => [text, row])).toEqual([['#s:1', 0], ['#b:2', 1]]);
    });
});

test.describe('検索', () => {
    const openSearch = (page: Page): Promise<void> =>
        page.evaluate(() => {
            const target = window as unknown as DirectionPage;
            target.search = target.lab.core.attachSearch(target.diagram.view);
            target.search.open();
        });
    test('題、タグ、あとのまとまり、詳細のどれにも印が付き、件数は LR と同じ', async ({ page }) => {
        const counts: unknown[] = [];
        for (const direction of ['LR', 'TB'] as const) {
            await draw(page, doc('# 計画\n\n- 探す題 #k:探す\n\n  探す段落\n\n  > 探す詳細\n- [ ] 探す #k:探す\n', { direction }), { search: false });
            await openSearch(page);
            await page.locator('.mdag-search-input').fill('探す');
            await page.waitForTimeout(300);
            const count = await page.locator('.mdag-search-count').textContent();
            const painted = await page.evaluate(() => {
                const ranges = [...(CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.values()].flatMap((group) => [...group]);
                const places = ranges.map((range) => {
                    const node = range.startContainer.parentElement as Element;
                    const place = node.closest('.mdag-details') ? '詳細' : node.closest('.mdag-tags') ? 'タグ' : '内容';
                    return `${node.closest<HTMLElement>('.mdag-node')?.dataset.id} ${place}`;
                });
                return [...new Set(places)].sort().map((place) => `${place} x${places.filter((other) => other === place).length}`);
            });
            counts.push({ count, painted });
        }
        expect(counts[1]).toEqual(counts[0]);
        expect((counts[0] as { painted: string[] }).painted).toEqual(['2 タグ x1', '2 内容 x2', '2 詳細 x1', '3 タグ x1', '3 内容 x1']);
    });

    test('タグの間の空白をまたぐ言葉も、LR と同じに見つかり、2 行の両方に色が付く', async ({ page }) => {
        const QUERIES = [
            { query: '1 #b', found: 2 },
            { query: 'a:1 #b:2 #c', found: 1 },
            { query: '続く 空白" #b', found: 1 },
            { query: '1#b', found: 0 },
            { query: '1  #b', found: 0 },
        ];
        for (const { query, found } of QUERIES) {
            for (const direction of ['LR', 'TB'] as const) {
                await draw(page, doc('# 計画\n\n- 題 #a:1 #b:2 #c:3\n- 別 #a:"続く   空白" #b:2\n- リンク #a:1 #b:[2](https://a.b)\n', { direction }), { search: false });
                await openSearch(page);
                await page.locator('.mdag-search-input').fill(query);
                await page.waitForTimeout(300);
                const painted = await page.evaluate(() => {
                    const ranges = [...(CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.values()].flatMap((group) => [...group]);
                    const nodeOf = (range: Range): string => range.startContainer.parentElement?.closest<HTMLElement>('.mdag-node')?.dataset.id ?? '';
                    const texts: Record<string, string> = {};
                    const isBefore = (a: Range, b: Range): boolean =>
                        a.startContainer === b.startContainer ? a.startOffset < b.startOffset : (a.startContainer.compareDocumentPosition(b.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
                    // 色を付ける範囲は StaticRange で、文字を取り出す関数を持たない
                    const textOf = ({ startContainer, startOffset, endContainer, endOffset }: Range): string => {
                        const live = document.createRange();
                        live.setStart(startContainer, startOffset);
                        live.setEnd(endContainer, endOffset);
                        return live.toString();
                    };
                    for (const range of ranges.sort((a, b) => (isBefore(a, b) ? -1 : 1))) texts[nodeOf(range)] = (texts[nodeOf(range)] ?? '') + textOf(range);
                    return Object.values(texts).map((text) => text.replace(/\s+/g, ' '));
                });
                expect(painted, `${direction} ${query}`).toEqual(Array.from({ length: found }, () => query));
            }
        }
    });

    test('検索で開いた長い吹き出しも、タグの行を隠さない', async ({ page }) => {
        const lines = Array.from({ length: 30 }, (_, index) => `  > 探す ${index}\n  >\n`).join('');
        await draw(page, doc(`# 計画\n\n- 題 #a:1 #b:2 #c:3\n${lines}`, { details: 'click' }), { search: false });
        await openSearch(page);
        await page.locator('.mdag-search-input').fill('探す 1');
        await page.waitForTimeout(500);
        const [popover, line] = [await page.locator('.mdag-popover').boundingBox(), await page.locator(nth(2, '.mdag-tags')).boundingBox()];
        expect(popover?.y).toBeGreaterThanOrEqual((line?.y ?? NaN) + (line?.height ?? NaN) - 0.6);
        expect((popover?.y ?? NaN) + (popover?.height ?? NaN)).toBeLessThanOrEqual(800);
    });
});

test.describe('差分', () => {
    // tags は、印の付いた行の字。書かなければ #a:1 の 1 行
    const CHANGES: Array<{ name: string; before: string; after: string; tags?: string[] }> = [
        { name: '値の変化', before: '題 #a:1 #b:2\n  > 詳細', after: '題 #a:9 #b:2\n  > 詳細', tags: ['#a:19', '#b:2'] },
        { name: '並びの途中と終わりの値が消えた', before: '題 #a:1,2,3 #b:4,5 #c\n  > 詳細', after: '題 #a:1,3 #b:4 #c\n  > 詳細', tags: ['#a:1,2,3', '#b:4,5', '#c'] },
        { name: '値がなくなった', before: '題 #a:1 #b:2\n  > 詳細', after: '題 #a #b:2\n  > 詳細', tags: ['#a:1', '#b:2'] },
        { name: '値の変化と、消えたタグと、足したタグ', before: '題 #a:1 #b:2 #c:3\n  > 詳細', after: '題 #a:9 #d:4\n  > 詳細', tags: ['#a:19', '#d:4', '#b:2', '#c:3'] },
        { name: '消えたタグ', before: '題 #a:1 #b:2 #c:3\n  > 詳細', after: '題 #b:2\n  > 詳細', tags: ['#b:2', '#a:1', '#c:3'] },
        { name: '全部消えたタグ', before: '題 #a:1 #b:2\n  > 詳細', after: '題\n  > 詳細', tags: ['#a:1', '#b:2'] },
        { name: '全部消えたタグ (タスク)', before: '[ ] 題 #a:1 #b:2\n\n  後の段落\n\n  > 詳細', after: '[ ] 題\n\n  後の段落\n\n  > 詳細', tags: ['#a:1', '#b:2'] },
        { name: '全部消えたタグ (部品は残る)', before: '題 %色なし #a:1\n  > 詳細', after: '題 %色なし\n  > 詳細' },
        { name: '足したタグ', before: '題\n  > 詳細', after: '題 #a:1\n  > 詳細' },
        { name: '題の変化', before: '古い題 #a:1\n  > 詳細', after: '新しい題 #a:1\n  > 詳細' },
        { name: '題が消えた', before: '- 親\n    - 題 #a:1\n      > 詳細', after: '- 親\n    - #a:1\n      > 詳細' },
        { name: '題が増えた', before: '- 親\n    - #a:1\n      > 詳細', after: '- 親\n    - 題 #a:1\n      > 詳細' },
        { name: '段落が消えた', before: '題 #a:1\n\n  二つ目\n\n  三つ目', after: '題 #a:1' },
        { name: '1 つ目の段落が消えた', before: '消える題 $n #a:1\n\n  残る段落の文\n\n  三つ目', after: '残る段落の文 $n #a:1\n\n  三つ目' },
        { name: 'コードだけのノードに題が付いた', before: '$n #a:1\n  ```js\n  let a = 1\n  ```\n\n  後の段落', after: '題の文 $n #a:1' },
        { name: '段落が増えた', before: '題 #a:1', after: '題 #a:1\n\n  二つ目' },
        { name: '詳細が丸ごと消えた', before: '題 #a:1\n  > 詳細', after: '題 #a:1' },
        { name: '詳細の変化 (タスク)', before: '[ ] 題 #a:1\n  > 古い詳細', after: '[x] 題 #a:1\n  > 新しい詳細' },
        { name: '節目が外れた', before: '**題** #a:1\n\n  二つ目', after: '題 #a:1\n\n  二つ目' },
        { name: 'コードの変化', before: '題 #a:1\n  ```js\n  let a = 1\n  let b = 2\n  ```', after: '題 #a:1\n  ```js\n  let a = 3\n  let b = 2\n  ```' },
        { name: '題が段落に替わった', before: '題 #a:1\n\n  二つ目', after: '#a:1\n\n  二つ目' },
    ];
    const item = (written: string): string => doc(`# 計画\n\n${written.startsWith('- ') ? written : `- ${written}`}\n- 隣\n`);
    for (const { name, before, after, tags = ['#a:1'] } of CHANGES) {
        test(`${name}: 印の間もタグは題の下に縦に並び、終わったあとは差分のない図と同じ`, async ({ page }) => {
            await draw(page, item(after));
            const plain = await contentsOf(page);
            const id = before.startsWith('- ') ? 3 : 2;
            const { title } = await drawnOf(page, id);
            await draw(page, item(after), { diffFrom: item(before) });
            const node = await drawnOf(page, id);
            // 消えた中身が先にあっても、題はタグの上に残る
            if (title.text !== '') expect(node.title.text).toContain(title.text.slice(0, 1));
            // 生きているタグも、消えたタグも、行の左にそろえて 1 行に 1 つずつ
            const rows = await rowsOf(page, nth(id, '.mdag-tags'));
            expect(rows).toEqual(rows.map(({ text }, row) => ({ text, left: 0, row })));
            expect(rows.map(({ text }) => text)).toEqual(tags);
            if (node.title.words) expect(node.line?.top).toBeGreaterThanOrEqual(node.title.words.bottom - 0.6);
            if (node.after) expect(node.after.at.top).toBeGreaterThanOrEqual((node.line?.bottom ?? NaN) - 0.6);
            expect(node.offset).toBe(0);
            await page.evaluate(() => (window as unknown as DirectionPage).diagram.clearDiff(0));
            await page.waitForTimeout(80);
            expect(await contentsOf(page)).toEqual(plain);
        });
    }

    test('全部消えたタグの行も縦に並び、薄れている間も場所が変わらず、終わると続きが題に戻る', async ({ page }) => {
        const source = (tags: string): string => item(`題 ${tags}\n  > 詳細`);
        await draw(page, source(''), { diffFrom: source('#a:1 #b:22') });
        const shown = await drawnOf(page, 2);
        expect([shown.title.text, shown.line?.top, shown.line?.bottom, shown.after?.text]).toEqual(['題', 20, 55, '詳細']);
        await page.evaluate(() => void (window as unknown as DirectionPage).diagram.clearDiff(300));
        await page.waitForTimeout(60);
        expect((await drawnOf(page, 2)).line).toEqual(shown.line);
        await expect(page.locator(nth(2, '.mdag-after'))).toHaveCount(0);
        await expect(page.locator(nth(2, '.mdag-tags'))).toHaveCount(0);
        expect(await page.locator(nth(2, '.mdag-content')).textContent()).toContain('詳細');
    });

    // 題と詳細の間のまとまりは、消えると差分の間だけ間に出て、終わると外れる。そのとき続きと詳細を動かさない (中の iframe やフォーカスを失わないように)
    test('題と詳細の間のまとまりが変わっても、差分の終わりに続きと詳細を動かさず、描き直した図と同じ形になる', async ({ page }) => {
        const BLOCKS = { なし: '', 段落: '  二つ目\n\n', コード: '  ```js\n  let a = 1\n  ```\n\n', 表: '  | 甲 |\n  | - |\n  | 乙 |\n\n', コメント: '  <!-- 注 -->\n\n' };
        const source = (title: string, block: string): string => item(`${title}#a:1\n\n${block}  > 詳細`);
        const contents = (): Promise<string[]> => page.locator(nth(2, '.mdag-content')).evaluateAll((parts) => parts.map((part) => part.innerHTML));
        const moved: string[] = [];
        for (const title of ['題 ', '[ ] 題 ', '[-] 題 ', '']) {
            for (const [was, before] of Object.entries(BLOCKS)) {
                for (const [now, after] of Object.entries(BLOCKS)) {
                    if (was === now) continue;
                    await draw(page, source(title, after));
                    const [wanted, written] = [await drawnOf(page, 2), await contents()];
                    await draw(page, source(title, after), { diffFrom: source(title, before) });
                    const isKept = await page.evaluate(async (selector) => {
                        const box = document.querySelector(selector) as HTMLElement;
                        const kept = [box.querySelector('.mdag-after'), box.querySelector('.mdag-details')];
                        const taken: Node[] = [];
                        const watch = new MutationObserver((list) => taken.push(...list.flatMap(({ removedNodes }) => [...removedNodes])));
                        watch.observe(box, { childList: true, subtree: true });
                        (window as unknown as DirectionPage).diagram.clearDiff(0);
                        await new Promise((done) => setTimeout(done, 20));
                        taken.push(...watch.takeRecords().flatMap(({ removedNodes }) => [...removedNodes]));
                        watch.disconnect();
                        return kept.every((element) => element !== null && element.isConnected && !taken.includes(element));
                    }, nth(2, '.mdag-box'));
                    if (!isKept) moved.push(`${title}${was} → ${now}`);
                    expectSameShape(await drawnOf(page, 2), wanted);
                    expect(await contents(), `${title}${was} → ${now}`).toEqual(written);
                }
            }
        }
        expect(moved).toEqual([]);
    });

    // 差分の終わりに要素を動かすと、入力欄のフォーカスと選択範囲が外れ、iframe は読み直されて中身を失う
    const FIELDS = '  > <input value="欄の文字">\n  >\n  > <iframe srcdoc="<input>" width="120" height="40"></iframe>';
    const GONE_TAGS: Array<{ name: string; before: string; after: string }> = [
        { name: '題だけ', before: '題 #k:old', after: '題' },
        { name: '題と段落', before: '題 #k:old #m:1\n\n  二つ目', after: '題\n\n  二つ目' },
        { name: '段落が消えた', before: '題 #k:old\n\n  二つ目', after: '題' },
        { name: 'タスク', before: '[ ] 題 #k:old', after: '[ ] 題' },
        { name: '中止したタスクと段落', before: '[-] 題 #k:old\n\n  二つ目', after: '[-] 題\n\n  二つ目' },
        { name: '題がない', before: '$n #k:old\n  ```\n  コード\n  ```', after: '$n\n  ```\n  コード\n  ```' },
        { name: '値だけが変わった', before: '題 #k:old', after: '題 #k:new' },
    ];
    for (const fadeMs of [0, 300]) {
        for (const { name, before, after } of GONE_TAGS) {
            test(`${name}: clearDiff(${fadeMs}) のあとも、詳細の中の入力欄のフォーカスと選択範囲、iframe に打った字が残る`, async ({ page }) => {
                const source = (written: string): string => item(`${written}\n\n${FIELDS}`);
                await draw(page, source(after));
                const plain = await contentsOf(page);
                await draw(page, source(after), { diffFrom: source(before) });
                const details = page.locator(nth(2, '.mdag-details'));
                const framed = details.locator('iframe').contentFrame().locator('input');
                await framed.fill('枠の中');
                await details.locator('input').evaluate((field: HTMLInputElement) => {
                    field.value = '書きかけの文字';
                    field.focus();
                    field.setSelectionRange(2, 5);
                });
                const moved = await page.evaluate(
                    async ([selector, fadeMs]) => {
                        const box = document.querySelector(selector) as HTMLElement;
                        const kept = [...box.querySelectorAll<HTMLElement>('p, pre, .mdag-details')].filter((element) => element.closest('[data-diff-only]') === null);
                        const taken: Node[] = [];
                        const note = (list: MutationRecord[]): void => void taken.push(...list.flatMap(({ removedNodes }) => [...removedNodes]));
                        const watch = new MutationObserver(note);
                        watch.observe(box, { childList: true, subtree: true });
                        await (window as unknown as DirectionPage).diagram.clearDiff(fadeMs);
                        note(watch.takeRecords());
                        watch.disconnect();
                        return kept.filter((element) => taken.includes(element)).map((element) => element.className || element.localName);
                    },
                    [nth(2, '.mdag-box'), fadeMs] as const,
                );
                expect(moved).toEqual([]);
                expect(await details.locator('input').evaluate((field: HTMLInputElement) => [document.activeElement === field, field.value, field.selectionStart, field.selectionEnd])).toEqual([true, '書きかけの文字', 2, 5]);
                expect(await framed.inputValue()).toBe('枠の中');
                expect(await contentsOf(page)).toEqual(plain);
            });
        }
    }

    test('iframe の中の入力欄で書いている間に差分を閉じても、続けて書ける', async ({ page }) => {
        const source = (title: string): string => item(`${title}\n\n${FIELDS}`);
        await draw(page, source('題'), { diffFrom: source('題 #k:old') });
        const framed = page.locator(nth(2, 'iframe')).contentFrame().locator('input');
        await framed.click();
        await page.keyboard.type('ab');
        await page.evaluate(() => (window as unknown as DirectionPage).diagram.clearDiff(0));
        await page.keyboard.type('cd');
        expect(await framed.inputValue()).toBe('abcd');
    });

    test('全部消えたタグの行を押しても、タスクもノードのクリックも起きない。題、段落、詳細は今までどおり働く', async ({ page }) => {
        const events = (): Promise<string[]> => page.evaluate(() => (window as unknown as DirectionPage).events.splice(0));
        const source = (tags: string): string => item(`[-] 題の文字 ${tags}\n\n  二つ目\n\n  > 詳細`);
        const seen: string[][] = [];
        for (const direction of ['LR', 'TB']) {
            const turned = (tags: string): string => source(tags).replace('    tags:\n', `    tags:\n        direction: ${direction}\n`);
            await draw(page, turned(''), { diffFrom: turned('#a:1 #b:2') });
            const log: string[] = [];
            const press = async (name: string, act: () => Promise<void>): Promise<void> => {
                await act();
                await page.waitForTimeout(40);
                log.push(`${name}: ${(await events()).join(', ')}`);
                await page.evaluate(() => window.getSelection()?.removeAllRanges());
            };
            const line = page.locator(nth(2, '.mdag-tags'));
            await press('タグ', () => line.click());
            await press('タグを 2 回', () => line.dblclick());
            await press('題', () => page.locator(nth(2, '.mdag-task-label p')).first().click({ position: { x: 30, y: 10 } }));
            await press('段落を 2 回', () => page.getByText('二つ目').dblclick());
            await press('詳細を 2 回', () => page.locator(nth(2, '.mdag-details p')).dblclick({ position: { x: 12, y: 8 } }));
            log.push(`形: ${await line.evaluate((element) => getComputedStyle(element).cursor)}`);
            // タグの行の上から引くと、図が動く (題の上では動かない)
            const at = async (): Promise<number> => page.evaluate(() => (window as unknown as DirectionPage).diagram.view.getTransform().x);
            const from = await at();
            const place = await line.boundingBox();
            await page.mouse.move((place?.x ?? 0) + 5, (place?.y ?? 0) + 8);
            await page.mouse.down();
            await page.mouse.move((place?.x ?? 0) + 45, (place?.y ?? 0) + 8, { steps: 4 });
            await page.mouse.up();
            log.push(`動いた幅: ${Math.round((await at()) - from)}`);
            seen.push(log);
        }
        expect(seen[0]?.slice(0, 2)).toEqual(['タグ: ', 'タグを 2 回: ']);
        expect(seen[1]).toEqual(seen[0]);
        expect(seen[1]?.at(-1)).toBe('動いた幅: 40');
    });

    test('全部消えたタグの行は検索の題の文字に入らず、中止の取り消し線も及ばない。部品は題の行に並ぶ', async ({ page }) => {
        const source = (tags: string): string => item(`[-] 探す題 %色なし ${tags}\n\n  探す段落\n\n  > 探す詳細`);
        await draw(page, source(''), { diffFrom: source('#探す:探す #b:2'), search: false });
        const node = await drawnOf(page, 2);
        expect([node.title.text, node.after?.text.slice(0, 4)]).toEqual(['探す題', '探す段落']);
        near(((node.parts['labels']?.top ?? NaN) + (node.parts['labels']?.bottom ?? NaN)) / 2, 10, 0.6);
        // 取り消し線は inline-block の中へ及ばない
        expect(await page.locator(nth(2, '.mdag-tags')).evaluate((line) => [getComputedStyle(line).display, line.closest('.mdag-task-label') !== null])).toEqual(['inline-block', true]);
        await page.evaluate(() => {
            const target = window as unknown as DirectionPage;
            target.search = target.lab.core.attachSearch(target.diagram.view);
            target.search.open();
        });
        const paintedFor = async (query: string): Promise<string[]> => {
            await page.locator('.mdag-search-input').fill(query);
            await page.waitForTimeout(300);
            return page.evaluate(() => {
                const ranges = [...(CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.values()].flatMap((group) => [...group]);
                return ranges.map(({ startContainer }) => (startContainer.parentElement?.closest('[data-diff-only]') ? '消えたタグ' : startContainer.parentElement?.closest('.mdag-details') ? '詳細' : '内容')).sort();
            });
        };
        expect(await paintedFor('探す')).toEqual(['内容', '内容', '詳細']);
        expect(await paintedFor('#b:2')).toEqual([]);
    });

    test('全部消えたタグの行があっても、題だけのノードの部品は題のすぐ右に並び、差分を閉じても動かない', async ({ page }) => {
        const source = (tags: string): string => item(`題 %色なし %色あり ${tags}`);
        await draw(page, source(''), { diffFrom: source('#owner:長い名前の人') });
        const partsOf = async (): Promise<unknown> => {
            const { title, parts } = await drawnOf(page, 2);
            return [title.words, parts['labels']];
        };
        const shown = await partsOf();
        near((await drawnOf(page, 2)).parts['labels']?.left, ((await drawnOf(page, 2)).title.words?.right ?? NaN) + 4);
        await page.evaluate(() => (window as unknown as DirectionPage).diagram.clearDiff(0));
        expect(await partsOf()).toEqual(shown);
    });

    test('全部消えたタグの行の上に、名前の入力欄を題の所だけに重ねる', async ({ page }) => {
        const bodies = ['長い題の文字', '長い題の文字\n\n  二つ目の段落のとても長い文', '[-] 長い題の文字\n\n  二つ目の段落のとても長い文', '$n'].map((title) => (tags: string) => `${title.replace(/^(\[-\] )?([^\n]*)/, `$1$2 ${tags}`)}\n\n  > 詳細の文`);
        const placeOf = (): Promise<number[]> =>
            page.evaluate(() => {
                const { view } = (window as unknown as DirectionPage).diagram;
                const cover = document.createElement('div');
                const detach = view.attachOverlay(cover, { target: { node: 2 }, place: 'label' });
                const { left, top, width, height } = cover.getBoundingClientRect();
                detach();
                const box = document.querySelector('.mdag-nodes > .mdag-node[data-id="2"] .mdag-box')?.getBoundingClientRect();
                return [left - (box?.left ?? 0), top - (box?.top ?? 0), width, height].map(Math.round);
            });
        for (const body of bodies) {
            await draw(page, item(body('#a:1')));
            const wanted = await placeOf();
            await draw(page, item(body('')), { diffFrom: item(body('#a:1')) });
            expect(await placeOf(), body('')).toEqual(wanted);
        }
    });

    test('残像と、動きの写しも、消える前と同じ大きさで縦に並ぶ', async ({ page }) => {
        const GONE = '[ ] 消える %色なし %色あり #a:1 #b:22\n\n  後の段落\n\n  > 詳細';
        const MOVED = '- 動く %色あり #a:1 #b:2\n  > 詳細';
        const before = doc(`# 計画\n\n## 甲\n- ${GONE}\n${MOVED}\n\n## 乙\n- 残る\n`);
        await draw(page, before);
        const [was, moving] = [await drawnOf(page, 3), await drawnOf(page, 4)];
        await draw(page, doc(`# 計画\n\n## 甲\n- 別\n\n## 乙\n- 残る\n${MOVED}\n`), { diffFrom: before });
        await page.waitForTimeout(200);
        const ghost = await drawnOf(page, 0, '.mdag-diff-ghost[data-diff="removed"]');
        expectSameShape(ghost, was);
        const copy = await drawnOf(page, 0, '.mdag-diff-copy');
        expectSameShape(copy, moving);
    });

    test('動いたうえにタグが全部消えたノードの、動きの写しも、今のノードと同じ形', async ({ page }) => {
        const moved = (tags: string): string => `- 動く %色あり ${tags}\n\n  後の段落\n\n  > 詳細`;
        const before = doc(`# 計画\n\n## 甲\n${moved('#a:1 #b:2')}\n- 別\n\n## 乙\n- 残る\n`);
        await draw(page, doc(`# 計画\n\n## 甲\n- 別\n\n## 乙\n- 残る\n${moved('')}\n`), { diffFrom: before });
        await page.waitForTimeout(200);
        const id = Number(await page.locator('.mdag-nodes > .mdag-node', { hasText: '動く' }).first().getAttribute('data-id'));
        const node = await drawnOf(page, id);
        expect(node.line?.top).toBe(20);
        expectSameShape(await drawnOf(page, 0, '.mdag-diff-copy'), node);
    });

    test('ロゴが遅れて届いても、縦の並び、続き、差分の印が残る', async ({ page }) => {
        const source = (value: string): string =>
            doc(`# 計画\n\n- 題 :done: #s:${value} #b:2\n  > 詳細 :done:\n- 隣\n`)
                .replace('    tags:\n', '    tags:\n        keys: { s: { icon: done } }\n')
                .replace('    groups:', '    icons: { done: "x:done" }\n    groups:');
        await draw(page, source('9'), { diffFrom: source('1') });
        // 続きの要素は作り直さない (中の iframe やフォーカスを失わないように)
        const first = await page.locator(nth(2, '.mdag-after')).elementHandle();
        const isSame = (): Promise<boolean> => page.locator(nth(2, '.mdag-after')).evaluate((now, first) => now === first, first);
        await page.evaluate((svg) => (window as unknown as DirectionPage).diagram.view.setIconSvg('x:done', svg), LOGO);
        await page.waitForTimeout(80);
        expect(await isSame()).toBe(true);
        const node = await drawnOf(page, 2);
        expect(await page.locator(nth(2, '.mdag-icon svg')).count()).toBe(3);
        expect(node.tags.map(({ at }) => at.left)).toEqual([0, 0]);
        expect(node.after?.text).toBe('詳細');
        expect(await page.locator(nth(2, '.mdag-tags :is(.mdag-diff-ins, .mdag-diff-del)')).allTextContents()).toEqual(['1', '9']);
        await page.evaluate(() => (window as unknown as DirectionPage).diagram.clearDiff(0));
        await page.waitForTimeout(80);
        expect(await page.locator(nth(2, '.mdag-icon svg')).count()).toBe(3);
        expect(await isSame()).toBe(true);
    });

    test('絵の変わったロゴの目印は、続きの中のロゴにも、遅れて届いたロゴにも付く。短い文字は題の行の真ん中に並ぶ', async ({ page }) => {
        const source = (icon: string, title: string): string => doc(`# 計画\n\n- ${title} :done: $n #a:1\n\n  段落 :done:\n\n  > 詳細 :done:\n- 隣\n`).replace('    groups:', `    icons: { done: "${icon}" }\n    groups:`);
        const marks: unknown[] = [];
        for (const direction of ['LR', 'TB']) {
            const turned = (icon: string, title: string): string => source(icon, title).replace('    tags:\n', `    tags:\n        direction: ${direction}\n`);
            await draw(page, turned('✅', '題'), { diffFrom: turned('🚀', '題') });
            const classes = (): Promise<string[]> => page.locator(nth(2, '.mdag-icon')).evaluateAll((logos) => logos.map((logo) => logo.className));
            const drawn = await classes();
            await draw(page, turned('x:new', '題'), { diffFrom: turned('x:old', '題') });
            await page.evaluate((svg) => {
                const { view } = (window as unknown as DirectionPage).diagram;
                view.setIconSvg('x:old', svg);
                view.setIconSvg('x:new', svg.replace('24v24', '12v12'));
            }, LOGO);
            await page.waitForTimeout(80);
            marks.push([...drawn, ...(await classes())]);
        }
        expect(marks[1]).toEqual(marks[0]);
        expect((marks[0] as string[]).filter((name) => name.includes('mdag-diff'))).toHaveLength(6);

        await draw(page, doc('# 計画\n\n- 題 $new #a:1\n- 隣\n'), { diffFrom: doc('# 計画\n\n- 題 $old #a:1\n- 隣\n') });
        const chips = (await drawnOf(page, 2)).parts['diff-chips'];
        near(((chips?.top ?? NaN) + (chips?.bottom ?? NaN)) / 2, 10, 0.2);
    });
});

test.describe('濃さと線', () => {
    test('中止の取り消し線はタグに引かず、済んだタスクはタグも薄くなる。縮めると、続きも帯に替わる', async ({ page }) => {
        await draw(page, doc('# 計画\n\n- [-] 中止 #a:1\n\n  後の段落\n- [x] 済み #a:1\n  > 詳細\n- 題 #a:1\n', { extra: '    tasks:\n        dim: ["x"]' }));
        const lineOf = (selector: string): Promise<string> => page.locator(selector).first().evaluate((element) => getComputedStyle(element).textDecorationLine);
        expect(await lineOf(nth(2, '.mdag-content > .mdag-task-label'))).toBe('line-through');
        expect(await lineOf(nth(2, '.mdag-after > .mdag-task-label'))).toBe('line-through');
        expect(await lineOf(nth(2, '.mdag-tags'))).toBe('none');
        expect(await page.locator(nth(2, '.mdag-task-label .mdag-tags')).count()).toBe(0);
        const colorOf = (id: number): Promise<string> => page.locator(nth(id, '.mdag-tags')).evaluate((element) => getComputedStyle(element).color);
        expect(await colorOf(3)).not.toBe(await colorOf(4));
        await page.evaluate(() => document.querySelector('#host')?.setAttribute('data-lod', ''));
        const hidden = await page.locator(nth(3, '.mdag-box > :is(.mdag-content, .mdag-tags)')).evaluateAll((parts) => parts.map((part) => getComputedStyle(part).visibility));
        expect(hidden).toEqual(['hidden', 'hidden', 'hidden']);
    });

    test('線は題の 1 行目の高さに、題がなければタグの 1 行目の高さに入り、罫線は題のすぐ右から引く', async ({ page }) => {
        const children = '\n    - 子\n';
        await draw(page, doc(`# 計画\n\n- 題 #expected_at:2026-12-31T12:00\n  > 詳細${children}- #only:tag #expected_at:2026-12-31T12:00\n  > 詳細${children}- #only:tag\n  ~~~js\n  let a = 1\n  ~~~\n  > 詳細${children}`));
        const ends = await page.evaluate(() => {
            const layer = (document.querySelector('.mdag-nodes') as HTMLElement).getBoundingClientRect();
            const boxOf = (id: number): DOMRect => (document.querySelector(`.mdag-nodes > .mdag-node[data-id="${id}"] .mdag-box`) as HTMLElement).getBoundingClientRect();
            const lineOf = (key: string): SVGPathElement => document.querySelector(`.mdag-edge[data-key="tree:${key}"]`) as SVGPathElement;
            return [2, 4, 6].map((id) => {
                const [into, out] = [lineOf(`1>${id}`), lineOf(`${id}>${id + 1}`)];
                const box = boxOf(id);
                const rules = [...document.querySelectorAll('.mdag-underline')].map((rule) => rule.getBoundingClientRect()).filter(({ top, left }) => top > box.top && top < box.bottom && left > box.left && left < box.right);
                return {
                    into: into.getPointAtLength(into.getTotalLength()).y - (box.top - layer.top),
                    out: out.getPointAtLength(0).y - (box.top - layer.top),
                    // 題の右から、線の出る所まで引く罫線の、左の端
                    rules: rules.map(({ left }) => left - box.left),
                };
            });
        });
        const [titled, untitled] = [await drawnOf(page, 2), await drawnOf(page, 4)];
        near(ends[0]?.into, 10);
        near(ends[0]?.out, 10);
        for (const { into, out } of ends.slice(1)) {
            near(into, 2 + 15 / 2, 0.2);
            near(out, 2 + 15 / 2, 0.2);
        }
        // 題より広いタグの右からではなく、題のすぐ右から引く。題のないノードでは、タグの上に引かない
        expect(ends[0]?.rules).toHaveLength(1);
        near(ends[0]?.rules[0], titled.title.words?.right ?? NaN, 14);
        for (const left of ends[1]?.rules ?? []) expect(left).toBeGreaterThanOrEqual(untitled.line?.right ?? NaN);
    });

    test('ハイコントラストでも同じ形で、薄いタスクのタグは GrayText になる', async ({ page }) => {
        await page.emulateMedia({ forcedColors: 'active' });
        await draw(page, doc('# 計画\n\n- [x] 済み #a:1 #b:2\n  > 詳細\n', { extra: '    tasks:\n        dim: ["x"]' }));
        const node = await drawnOf(page, 2);
        near(node.line?.top, 20);
        near(node.line?.bottom, 55);
        near(node.after?.at.top, 55);
        const [tag, gray] = await page.locator(nth(2, '.mdag-tags')).evaluate((element) => {
            const probe = document.body.appendChild(Object.assign(document.createElement('i'), { style: 'color: GrayText' }));
            const colors = [getComputedStyle(element).color, getComputedStyle(probe).color];
            probe.remove();
            return colors;
        });
        expect(tag).toBe(gray);
    });
});
