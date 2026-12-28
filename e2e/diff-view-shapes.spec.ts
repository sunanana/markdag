// 項目の書き方ごとに、差分の印が変わった語だけに付くことを、ブラウザの図で確かめる: 中身を包む段落、番号、1 行目が文字でない項目、
// 1 つの項目に 2 つの項目がある書き方、前か後の片方だけにある書き方。どれも、既読にすると差分のない図と同じ DOM に戻る。
// 差分を出したまま、タスクの絵を押すことと、GUI 編集で書き換えることも確かめる
import { expect, test, type Page } from '@playwright/test';
import type { DocumentDiff } from '../src/core';
import type { MarkdagEditor } from '../src/editor';
import type { DiffLabWindow } from './diff-view-harness';

interface Drawn {
    contents: Array<[id: string, status: string | null, html: string]>;
    outer: string;
}

type ShapesPage = DiffLabWindow & {
    graph: MarkdagEditor;
    before: string;
    read: (root: Element) => Drawn;
};

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.evaluate(() => {
        // 長い SVG と、見る所ではない属性を短くする。印の付いたタスクの絵は ■
        const clean = (html: string): string =>
            html
                .replace(/<svg([^>]*)>.*?<\/svg>/gs, (_, attributes: string) => (attributes.includes('data-diff-task') ? '■' : '□'))
                .replace(/ (?:role|data-lines|data-diff-only)="[^"]*"/g, '')
                .replace(/\n\s*/g, '⏎')
                .replace(/class="mdag-(diff-)?/g, 'class="');
        Object.assign(window, {
            read: (root: Element): Drawn => ({
                contents: [...root.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map((node) => [
                    node.dataset.id ?? '',
                    node.dataset.diff ?? null,
                    clean(node.querySelector('.mdag-content')?.innerHTML ?? ''),
                ]),
                // 図ごとに替わる番号と、空の style をそろえる
                outer: root.innerHTML.replace(/mdag-svg\d+/g, 'mdag-svg').replace(/mdag-\d+-/g, 'mdag-').replace(/ style=""/g, ''),
            }),
        });
    });
});

const KEY = '---\nmarkdag: {}\n---\n';
const TURN = '設計 <span class="del">甲</span><span class="ins">乙</span>';
const task = (inner: string): string => `<span class="task-label">${inner}</span>`;

// 印の付いた中身を、ノードの順に並べる。1 つの項目に項目が 2 つあれば 2 つ
const SHAPES: ReadonlyArray<[name: string, before: string, after: string, marked: string[]]> = [
    ['空行のあるリストのタスク', '- [ ] 設計 甲\n\n- 画面\n', '- [x] 設計 乙\n\n- 画面\n', [task(`⏎<p>■ ${TURN}</p>`)]],
    ['空行のあるリストの、作業中と中止', '- [/] 設計 甲\n\n- 画面\n', '- [-] 設計 乙\n\n- 画面\n', [task(`⏎<p>■ ${TURN}</p>`)]],
    ['番号付きのタスク', '1. [ ] 設計 甲\n1. 画面\n', '1. [x] 設計 乙\n1. 画面\n', [task(`1. ■ ${TURN}`)]],
    ['空行のある番号付きのタスク', '1. [ ] 設計 甲\n\n1. 画面\n', '1. [/] 設計 乙\n\n1. 画面\n', [task(`⏎<p>1. ■ ${TURN}</p>`)]],
    ['空行のある番号付きの項目を、タスクにした', '1. 設計\n\n1. 画面\n', '1. [ ] 設計\n\n1. 画面\n', [task('⏎<p>1. ■ 設計</p>')]],
    ['空行のある番号付きの項目を、タスクから戻した', '1. [x] 設計\n\n1. 画面\n', '1. 設計\n\n1. 画面\n', ['⏎<p>1. <span class="del">□ </span>設計</p>']],
    ['番号付きのタスクを、数字で始まる名前の項目に戻した', '1. [ ] 2026. 設計\n\n1. 画面\n', '- 2026\\. 設計\n\n- 画面\n', ['⏎<p><span class="del">□ </span>2026. 設計</p>']],
    ['番号付きのタスクを、数字で始まる名前の項目に戻して、名前も変えた', '1. [ ] 2026. 設計 甲\n1. 画面\n', '- 2026\\. 設計 乙\n- 画面\n', [`<span class="del">□ </span>2026. ${TURN}`]],
    ['番号のないタスクを、番号付きの項目に戻した', '- [ ] 設計\n- 画面\n', '1. 設計\n1. 画面\n', ['1. <span class="del">□ </span>設計']],
    ['空行のある番号のないタスクを、番号付きの項目に戻した', '- [x] 設計\n\n- 画面\n', '1. 設計\n\n1. 画面\n', ['⏎<p>1. <span class="del">□ </span>設計</p>']],
    ['名前の書式とタスクが一緒に変わった番号付きの項目', '1. [ ] 設計 甲\n1. 画面\n', '1. [x] **設計** 甲\n1. 画面\n', [task('<span class="kept">1. </span>■ <strong class="kept">設計</strong><span class="kept"> 甲</span>')]],
    ['名前がなく、記号が文字のまま出るタスク', '- [ ] \n- 画面\n', '- [x] \n- 画面\n', [task('<span class="new">[x]</span>')]],
    ['名前が 2 行目にある項目', '- 画面\n-\n  設計 甲\n', '- 画面\n-\n  設計 乙\n', [TURN]],
    ['1 行目が囲みのコードの項目', '- 画面\n- ```js\n  let a = 1;\n  let b = 2;\n  ```\n', '- 画面\n- ```js\n  let a = 1;\n  let b = 3;\n  ```\n', [
        '⏎<pre><code class="language-js"><span class="row">let a = 1;⏎</span><span class="row">let b = <span class="del">2</span><span class="ins">3</span>;⏎</span></code></pre>',
    ]],
    ['1 行目が引用の項目', '- 画面\n- > 設計 甲\n', '- 画面\n- > 設計 乙\n', [`⏎<blockquote>⏎<p>${TURN}</p>⏎</blockquote>`]],
    ['1 行目が見出しの項目', '- 画面\n- # 設計 甲\n', '- 画面\n- # 設計 乙\n', [`⏎<h1>${TURN}</h1>`]],
    ['1 行目が表の項目', '- 画面\n- | 設計 甲 | 値 |\n  | - | - |\n', '- 画面\n- | 設計 乙 | 値 |\n  | - | - |\n', [`⏎<table>⏎<thead>⏎<tr>⏎<th>${TURN}</th>⏎<th>値</th>⏎</tr>⏎</thead>⏎</table>`]],
    ['1 行目が HTML の項目', '- 画面\n- <div>設計 甲</div>\n', '- 画面\n- <div>設計 乙</div>\n', [`⏎<div>${TURN}</div>`]],
    ['項目の中の項目だけを書いた行', '- 画面\n- 1. 設計 甲\n', '- 画面\n- 1. 設計 乙\n', [`1. ${TURN}`]],
    ['外側の項目に、段落のある書き方', '- 画面\n- - 設計 甲\n\n  外側 甲\n', '- 画面\n- - 設計 乙\n\n  外側 乙\n', [`⏎<p>${TURN.replace('設計', '外側')}</p>`, TURN]],
    ['外側の番号付きの項目に、段落のある書き方', `${KEY}- 画面\n1. - 設計 甲\n\n   外側 甲\n`, `${KEY}- 画面\n1. - 設計 乙\n\n   外側 乙\n`, [`⏎<p>1. ${TURN.replace('設計', '外側')}</p>`, TURN]],
    ['段落が 2 つある項目', '- 設計\n\n  設計 甲\n\n- 画面\n', '- 設計\n\n  設計 乙\n\n- 画面\n', [`⏎<p>設計</p>⏎<p>${TURN}</p>`]],
    ['コメントの下に段落のある項目', '- <!-- 控え -->\n\n  設計 甲\n- 画面\n', '- <!-- 控え -->\n\n  設計 乙\n- 画面\n', [`⏎<!-- 控え -->⏎<p>${TURN}</p>`]],
    ['見出しの下に並べた、段落とリスト 2 つと表', '# 計画\n\n段落\n\n- 画面\n\n1. 設計 甲\n\n| 設計 甲 | 値 |\n| - | - |\n', '# 計画\n\n段落\n\n- 画面\n\n1. 設計 乙\n\n| 設計 乙 | 値 |\n| - | - |\n', [
        `1. ${TURN}`,
        `<table>⏎<thead>⏎<tr>⏎<th>${TURN}</th>⏎<th>値</th>⏎</tr>⏎</thead>⏎</table>`,
    ]],
    ['前だけに BOM がある', '\ufeff- 設計 甲\n- 画面\n', '- 設計 乙\n- 画面\n', [TURN]],
    ['後だけに BOM がある', '- 設計 甲\n- 画面\n', '\ufeff- 設計 乙\n- 画面\n', [TURN]],
    ['前だけに、折りたたみのコメントがある', '- 設計 甲 <!-- markdag: fold -->\n    - 画面\n', '- 設計 乙\n    - 画面\n', [TURN]],
    ['後だけに、折りたたみのコメントがある', '- 設計 甲\n    - 画面\n', '- 設計 乙 <!-- markdag: fold -->\n    - 画面\n', [TURN]],
    ['前だけに markdag のキーがある', `${KEY}- [ ] 設計 甲\n\n- 画面\n`, '- [x] 設計 乙\n\n- 画面\n', [task(`⏎<p>■ ${TURN}</p>`)]],
    ['後だけに markdag のキーがある', '- 設計 甲\n- 画面\n', `${KEY}- 設計 乙\n- 画面\n`, [TURN]],
];

for (const [name, before, after, marked] of SHAPES) {
    test(`${name}: 変わった語だけに印が付く。既読で、差分のない図と同じ DOM に戻る`, async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab, read } = window as unknown as ShapesPage;
                const at = { x: 0, y: 0, k: 1 };
                const root = () => document.querySelector('#host') as HTMLElement;
                lab.draw(after as string).view.setTransform(at);
                const plain = read(root()).outer;
                const diagram = lab.draw(after as string, { diffFrom: before });
                const drawn = read(root());
                const whole = document.querySelectorAll('.mdag-diff-whole').length;
                await diagram.clearDiff(0);
                diagram.view.setTransform(at);
                return { contents: drawn.contents, whole, isSame: read(root()).outer === plain };
            },
            [before, after] as const,
        );
        const isMarked = (html: string): boolean => /■|class="(?:ins|del|new|kept)"/.test(html);
        expect(found.contents.map(([, , html]) => html).filter(isMarked)).toEqual(marked);
        expect(found.whole).toBe(0);
        expect(found.isSame).toBe(true);
    });
}

test.describe('差分を出している間の、タスクの絵のクリック', () => {
    // 絵の前に何があるかで分ける
    const ICONS: ReadonlyArray<[name: string, before: string, after: string, next: string]> = [
        ['空行のあるリスト', '- [ ] 設計 甲\n\n- 画面\n', '- [ ] 設計 乙\n\n- 画面\n', '- [x] 設計 乙\n\n- 画面\n'],
        ['空行のある番号付きのリスト', '1. [ ] 設計 甲\n\n1. 画面\n', '1. [ ] 設計 乙\n\n1. 画面\n', '1. [x] 設計 乙\n\n1. 画面\n'],
        ['消えた文字が絵の前に入る', '# 計画\n\n- 消える\n  3. 設計\n     続き\n', '# 計画\n\n3. [ ] 設計\n   続き\n', '# 計画\n\n3. [x] 設計\n   続き\n'],
        ['番号を包んで残す', '1. 設計 甲\n1. 画面\n', '1. [ ] **設計** 甲\n1. 画面\n', '1. [x] **設計** 甲\n1. 画面\n'],
    ];
    const ICON = '.mdag-node[data-task] .mdag-task-label svg:not([data-diff-only] *)';

    for (const kind of ['閲覧の図', 'GUI 編集'] as const) {
        for (const [name, before, after, next] of ICONS) {
            test(`${kind}: ${name}。押すと切り替わり、差分は前の版と比べたものに替わる`, async ({ page }) => {
                await page.evaluate(
                    ([kind, before, after]) => {
                        const target = window as unknown as ShapesPage;
                        const { lab } = target;
                        Object.assign(window, { graph: kind === 'GUI 編集' ? lab.edit(after as string, { diffFrom: before }) : lab.draw(after as string, { diffFrom: before }) });
                    },
                    [kind, before, after] as const,
                );
                const icon = page.locator(ICON).first();
                expect(await icon.evaluate((element) => getComputedStyle(element).cursor)).toBe('pointer');
                // 変わった記号の絵はふくらむ動きを続けるので、止まるのを待つ click ではなく、場所を押す
                const { x, y, width, height } = (await icon.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
                await page.mouse.click(x + width / 2, y + height / 2);
                const read = (): Promise<{ source: string; diff: DocumentDiff | null; want: DocumentDiff }> =>
                    page.evaluate((before) => {
                        const { lab, graph } = window as unknown as ShapesPage;
                        const source = 'getSource' in graph ? graph.getSource() : (graph as unknown as { source: string }).source;
                        return { source, diff: graph.getDiff(), want: lab.core.diffDocuments(before, source) };
                    }, before);
                await expect.poll(async () => (await read()).source).toBe(next);
                const { diff, want } = await read();
                expect(diff?.nodes).toEqual(want.nodes);
                expect(diff?.removed).toEqual(want.removed);
            });
        }
    }
});

test.describe('差分を出したままの編集', () => {
    // 「画面」に、名前の変更、詳細、タスクの順で操作する。どの文書も「設計」が前の版から変わっている
    const DOCUMENTS: ReadonlyArray<[name: string, before: string, after: string, steps: string[]]> = [
        [
            '空行のあるリスト',
            `${KEY}- [ ] 設計 甲\n\n- 画面\n\n- 保存\n`,
            `${KEY}- [ ] 設計 乙\n\n- 画面\n\n- 保存\n`,
            [
                `${KEY}- [ ] 設計 乙\n\n- 一覧\n\n- 保存\n`,
                `${KEY}- [ ] 設計 乙\n\n- 一覧\n    > 控え\n\n- 保存\n`,
                `${KEY}- [ ] 設計 乙\n\n- 一覧\n\n- 保存\n`,
                `${KEY}- [ ] 設計 乙\n\n- [ ] 一覧\n\n- 保存\n`,
            ],
        ],
        [
            // 詳細を書くとキーが足され、コードで始まる項目は 2 行に分けて書き直される
            'キーがなく、コードで始まる項目のある文書',
            '- ~~~\n  let a = 1;\n  ~~~\n- 設計 甲\n- 画面\n',
            '- ~~~\n  let a = 1;\n  ~~~\n- 設計 乙\n- 画面\n',
            [
                '- ~~~\n  let a = 1;\n  ~~~\n- 設計 乙\n- 一覧\n',
                `---\nmarkdag:\n---\n\n-\n  ~~~\n  let a = 1;\n  ~~~\n- 設計 乙\n- 一覧\n    > 控え\n`,
                `---\nmarkdag:\n---\n\n-\n  ~~~\n  let a = 1;\n  ~~~\n- 設計 乙\n- 一覧\n`,
                `---\nmarkdag:\n---\n\n-\n  ~~~\n  let a = 1;\n  ~~~\n- 設計 乙\n- [ ] 一覧\n`,
            ],
        ],
    ];

    for (const [name, before, after, steps] of DOCUMENTS) {
        test(`${name}: 名前、詳細、タスク、取り消しのたびに、差分と印が、その原文を初めから差分つきで描いた図と同じになる`, async ({ page }) => {
            await page.evaluate(
                ([before, after]) => {
                    const target = window as unknown as ShapesPage;
                    Object.assign(target, { before, graph: target.lab.edit(after as string, { diffFrom: before }) });
                },
                [before, after] as const,
            );
            const compare = (): Promise<{ source: string; drawn: Drawn['contents']; want: Drawn['contents']; diff: DocumentDiff | null; wantDiff: DocumentDiff }> =>
                page.evaluate(() => {
                    const { lab, graph, before, read } = window as unknown as ShapesPage;
                    const source = graph.getSource();
                    const other = document.createElement('div');
                    document.body.append(other);
                    const fresh = lab.core.render(other, source, { animate: false, details: 'hover', diffFrom: before });
                    const want = read(other).contents;
                    fresh.destroy();
                    other.remove();
                    return { source, drawn: read(document.querySelector('#host') as HTMLElement).contents, want, diff: graph.getDiff(), wantDiff: lab.core.diffDocuments(before, source) };
                });
            const reaches = async (source: string): Promise<void> => {
                await expect.poll(async () => (await compare()).source).toBe(source);
                const { drawn, want, diff, wantDiff } = await compare();
                expect(drawn).toEqual(want);
                expect(diff?.nodes).toEqual(wantDiff.nodes);
                expect(diff?.removed).toEqual(wantDiff.removed);
                expect(drawn.some(([, , html]) => html.includes('<span class="ins">乙</span>'))).toBe(true);
            };
            const target = page.locator('.mdag-nodes .mdag-content').filter({ hasText: /^\s*(画面|一覧)/ });
            const [renamed, noted, plain, checked] = steps as [string, string, string, string];

            await target.click();
            await page.keyboard.press('Enter');
            await page.locator('.mdag-editor-name-input').fill('一覧');
            await page.keyboard.press('Enter');
            await reaches(renamed);
            for (const [text, source] of [['控え', noted], ['', plain]] as const) {
                await page.keyboard.press('d');
                await page.locator('.mdag-editor-details-editor textarea').fill(text);
                await page.keyboard.press('ControlOrMeta+Enter');
                await reaches(source);
            }
            await page.keyboard.press('x');
            await reaches(checked);
            for (const source of [plain, noted, renamed, after]) {
                await page.evaluate(() => (window as unknown as ShapesPage).graph.undo());
                await reaches(source);
            }
        });
    }
});

test.describe('マイルストーンの ◆ は、リストに空行があってもなくても、名前と同じ行に出る', () => {
    const DIM = '---\nmarkdag:\n    tasks: { dim: { states: ["x"] } }\n---\n';
    // 名前 (太字か、太字でなくなった「節目」) の、箱の中での位置。◆ が別の行に出ると下へずれ、出ないと左へずれる
    interface Mark {
        at: [x: number, y: number];
        box: [width: number, height: number];
        drawn: Array<{ color: string; display: string; animation: string; overflow: string; visibility: string }>;
        gone: number;
    }
    // [何を見るか, 前, 後, 名前を見る要素]。項目は 1 行ずつ書き、空行のある形では間を空ける
    const CASES: ReadonlyArray<[name: string, before: string[] | null, after: string[], scope?: string]> = [
        ['名前だけの項目', null, ['- **節目**', '- 画面']],
        ['タスク', null, ['- [ ] **節目**', '- 画面']],
        ['薄く表示するタスク', null, ['- [x] **節目**', '- 画面']],
        ['続きの行と詳細と子', null, ['- **節目**\n  続き\n    > 控え\n    - 子', '- 画面']],
        ['詳細のあるタスク', null, ['- [ ] **節目**\n    > 控え', '- 画面']],
        ['足した ◆', ['- 節目', '- 画面'], ['- **節目**', '- 画面']],
        ['タスクに足した ◆', ['- [ ] 節目', '- 画面'], ['- [ ] **節目**', '- 画面']],
        ['消えた ◆', ['- **節目**', '- 画面'], ['- 節目', '- 画面']],
        ['タスクから消えた ◆', ['- [ ] **節目**', '- 画面'], ['- [ ] 節目', '- 画面']],
        ['項目ごと消えた ◆', ['- **節目**', '- 画面'], ['- 画面'], '.mdag-diff-ghost'],
        ['タスクごと消えた ◆', ['- [ ] **節目**', '- 画面'], ['- 画面'], '.mdag-diff-ghost'],
    ];
    // state は、図が付け外しする状態 [付ける要素, 属性]
    const read = (page: Page, before: string | null, after: string, scope: string, state: [target: string, attribute: string] | null = null): Promise<Mark> =>
        page.evaluate(
            ([before, after, scope, state]) => {
                const { lab } = window as unknown as ShapesPage;
                const diagram = lab.draw(after, { details: 'always', ...(before === null ? {} : { diffFrom: before }) });
                diagram.view.setTransform({ x: 0, y: 0, k: 1 });
                if (state) document.querySelectorAll(state[0]).forEach((element) => element.setAttribute(state[1], ''));
                const node = [...document.querySelectorAll<HTMLElement>(scope)].find((element) => element.textContent?.includes('節目')) as HTMLElement;
                const [box, content] = ['.mdag-box', '.mdag-content'].map((selector) => node.querySelector(selector) as HTMLElement) as [HTMLElement, HTMLElement];
                const texts = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
                while (texts.nextNode() && !texts.currentNode.nodeValue?.includes('節目'));
                const range = document.createRange();
                range.selectNodeContents(texts.currentNode);
                const [name, outer] = [range.getBoundingClientRect(), box.getBoundingClientRect()];
                const drawn = [content, ...content.querySelectorAll('*')].map((element) => getComputedStyle(element, '::before')).filter((style) => style.content.includes('◆'));
                return {
                    at: [name.x - outer.x, name.y - outer.y] as [number, number],
                    box: [outer.width, outer.height] as [number, number],
                    drawn: drawn.map(({ color, display, animationName, overflow, visibility }) => ({ color, display, animation: animationName, overflow, visibility })),
                    gone: [...content.querySelectorAll('.mdag-diff-del')].filter((element) => element.textContent?.includes('◆')).length,
                };
            },
            [before, after, scope, state] as const,
        );
    const near = (found: [number, number], want: [number, number]): void => found.forEach((value, index) => expect(Math.abs(value - (want[index] as number)), `${String(found)} と ${String(want)}`).toBeLessThan(0.6));

    for (const [name, before, after, scope = '.mdag-nodes > .mdag-node'] of CASES) {
        for (const colors of ['none', 'active'] as const) {
            test(`${name}${colors === 'active' ? ' (強制カラー)' : ''}`, async ({ page }) => {
                await page.emulateMedia({ forcedColors: colors });
                const joined = (items: string[] | null, blank: string): string | null => items && `${DIM}# 計画\n\n${items.join(`\n${blank}`)}\n`;
                const reads = async (blank: string): Promise<Mark> => read(page, joined(before, blank), joined(after, blank) as string, scope);
                const [want, found] = [await reads(''), await reads('\n')];
                expect(want.drawn.length + want.gone).toBe(1);
                expect(found.drawn).toEqual(want.drawn);
                expect(found.gone).toBe(want.gone);
                near(found.at, want.at);
                near(found.box, want.box);
            });
        }
    }

    for (const [name, colors, before, state, want] of [
        ['縮小表示の間は、足した ◆ を隠して動かさない', 'none', '- 節目', ['.markdag', 'data-lod'], { visibility: 'hidden', animation: 'none' }],
        ['強調から外れた項目の ◆ は、強制カラーでは GrayText', 'active', null, ['.mdag-node', 'data-faded'], { visibility: 'visible', animation: 'none' }],
    ] as const) {
        test(name, async ({ page }) => {
            await page.emulateMedia({ forcedColors: colors });
            const written = (item: string, blank: string): string => `${KEY}# 計画\n\n${item}\n${blank}- 画面\n`;
            const reads = async (blank: string, on: [string, string] | null): Promise<Mark> =>
                read(page, before && written(before, blank), written('- **節目**', blank), '.mdag-nodes > .mdag-node', on);
            const [plain, tight, loose] = [await reads('', null), await reads('', [...state]), await reads('\n', [...state])];
            expect(tight.drawn).toEqual([expect.objectContaining(want)]);
            expect(tight.drawn).not.toEqual(plain.drawn);
            expect(loose.drawn).toEqual(tight.drawn);
            near(loose.at, tight.at);
            near(loose.box, tight.box);
        });
    }

    test('番号付きの項目には、どちらの形でも ◆ を出さない', async ({ page }) => {
        for (const blank of ['', '\n']) {
            await page.evaluate((source) => (window as unknown as ShapesPage).lab.draw(source), `${KEY}# 計画\n\n1. **節目**\n${blank}2. 画面\n`);
            expect(await page.locator('[data-milestone]').count()).toBe(0);
        }
    });
});
