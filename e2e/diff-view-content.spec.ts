// 差分の文字の印 (増えた文字、消えた文字、コードの行、数式、画像) を、ブラウザの図で確かめる:
// 見出し・詳細・吹き出しに付くこと、構造を壊さないこと、戻すと付ける前と同じになること、前の文字が HTML として動かないこと
import { expect, test, type Page } from '@playwright/test';
import type { RenderOptions } from '../src/core';
import type { DiffLabWindow } from './diff-view-harness';

const HEAD = '---\nmarkdag:\n    icons: { gh: "set:gh", aws: "set:aws" }\n---\n\n';
const doc = (body: string): string => `${HEAD}# 計画\n\n${body}`;
// 記法のないドキュメント。項目の 1 行目に書いた HTML も、文字にならずに通る
const plain = (body: string): string => `# 計画\n\n${body}`;

// 本物と同じ形を返す、数式とコードの飾りの代わり。コードは語ごとと、行をまたぐ注釈を span で囲む
const decorate = (page: Page) =>
    page.evaluate(() => {
        const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        Object.assign(window, {
            katex: {
                renderToString: (tex: string) =>
                    `<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>${escape(tex)}</mi></mrow><annotation encoding="application/x-tex">${escape(tex)}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="base"><span class="strut" style="height:1em"></span>${escape(tex)}</span></span></span>`,
            },
            hljs: {
                getLanguage: (name: string) => name === 'js' || name === 'ts',
                highlight: (code: string) => ({
                    value: code.replace(/\/\*[\s\S]*?\*\/|[A-Za-z0-9]+|[^A-Za-z0-9]/g, (piece) => {
                        if (piece.startsWith('/*')) return `<span class="hljs-comment">/* <span class="hljs-doctag">${escape(piece.slice(3, -2))}</span>*/</span>`;
                        return /^[A-Za-z]/.test(piece) ? `<span class="hljs-keyword">${piece}</span>` : escape(piece);
                    }),
                }),
            },
        });
    });

test.beforeEach(async ({ page }) => {
    await page.route('**/e2e/picture-*.png', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' }));
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
});

// 差分を出した図の、1 つのノードの中身の HTML (印のほかの要素の属性は、見る所だけ残す)
async function drawn(page: Page, before: string, after: string, { id = 2, options = {} }: { id?: number; options?: RenderOptions } = {}): Promise<string> {
    return page.evaluate(
        ([before, after, id, options]) => {
            const { lab } = window as unknown as DiffLabWindow;
            lab.draw(after as string, { ...(options as RenderOptions), diffFrom: before as string });
            const content = document.querySelector(`.mdag-node[data-id="${id}"] .mdag-content`)?.cloneNode(true) as HTMLElement;
            for (const element of content.querySelectorAll('*')) for (const name of ['role', 'data-lines', 'data-diff-only']) element.removeAttribute(name);
            return content.innerHTML.replace(/\n\s*/g, '⏎').replace(/class="mdag-(diff-)?/g, 'class="');
        },
        [before, after, id, options] as const,
    );
}

const ins = (text: string): string => `<span class="ins">${text}</span>`;
const del = (text: string): string => `<span class="del">${text}</span>`;

test.describe('見出しの印', () => {
    test('増えた文字と消えた文字を、リンクや太字の構造を壊さずに囲む', async ({ page }) => {
        expect(await drawn(page, doc('- 設計 する $a\n'), doc('- 設計を **します** [先の 頁](https://example.com) $a\n'))).toBe(
            `設計${ins('を')} <strong>${ins('しま')}す${del('る')}</strong>${ins(' ')}<a href="https://example.com">${ins('先の 頁')}</a>`,
        );
        expect(await drawn(page, doc('- 版 **1** と [前](x) $a\n'), doc('- 版 **2** と [後](x) $a\n'))).toBe(`版 <strong>${del('1')}${ins('2')}</strong> と <a href="x">${del('前')}${ins('後')}</a>`);
        // 行の頭と終わりで消えた文字
        expect(await drawn(page, doc('- 旧い 版 1 $a\n'), doc('- 版 $a\n'))).toBe(`${del('旧い ')}版${del(' 1')}`);
    });

    test('印の要素は、足した・消したの役割を持つ。消えた文字には、差分のためだけの印が付く', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                lab.draw(after as string, { diffFrom: before });
                return [...document.querySelectorAll('.mdag-content span')].map((element) => [element.className, element.getAttribute('role'), element.hasAttribute('data-diff-only')]);
            },
            [doc('- 版 1\n'), doc('- 版 2\n')],
        );
        expect(found).toEqual([
            ['mdag-diff-del', 'deletion', true],
            ['mdag-diff-ins', 'insertion', false],
        ]);
    });

    test('番号付きの項目、タスク、段落で始まる項目でも付く。記号と番号には付けない', async ({ page }) => {
        const found: string[] = [];
        for (const [before, after] of [
            ['1. 版 1\n2. 次\n', '1. 版 2\n2. 次\n'],
            ['1. 版 1\n\n   続き\n2. 次\n', '1. 版 2\n\n   続き 2\n2. 次\n'],
            ['- [x] 版 1\n', '- [x] 版 2\n'],
            ['- [ ] 版 1\n\n  続き\n', '- [x] 版 2\n\n  続き 2\n'],
            ['- [/] 版 1\n', '- [-] 版 2\n'],
            ['1. [ ] 版 1\n2. 次\n', '1. [x] 版 2\n2. 次\n'],
        ] as const) {
            const html = await drawn(page, doc(before), doc(after));
            found.push(html.replace(/<svg.*?<\/svg>/g, '□'));
        }
        const task = (html: string): string => `<span class="task-label">${html}</span>`;
        expect(found).toEqual([
            `1. 版 ${del('1')}${ins('2')}`,
            `1. ⏎<p>版 ${del('1')}${ins('2')}</p>⏎<p>続き${ins(' 2')}</p>`,
            task(`□ 版 ${del('1')}${ins('2')}`),
            task(`⏎<p>□ 版 ${del('1')}${ins('2')}</p>⏎<p>続き${ins(' 2')}</p>`),
            task(`□ 版 ${del('1')}${ins('2')}`),
            task(`1. □ 版 ${del('1')}${ins('2')}`),
        ]);
    });

    test('テーブルは、消えた行と列を行とマスのまま置く', async ({ page }) => {
        const table = (rows: string[][]): string => {
            const [head = [], ...body] = rows.map((row) => `    | ${row.join(' | ')} |\n`);
            return `- 表\n${head}    |${'--|'.repeat(rows[0]?.length ?? 0)}\n${body.join('')}`;
        };
        const cells = (...values: string[]): string => `<tr>⏎${values.map((value) => `<td>${value}</td>⏎`).join('')}</tr>⏎`;
        const html = await drawn(page, doc(table([['名', '値'], ['あ', '1'], ['い', '2'], ['う', '3']])), doc(table([['名', '値'], ['あ', '9'], ['う', '3'], ['え', '4']])));
        expect(html).toBe(
            `表⏎<table>⏎<thead>⏎<tr>⏎<th>名</th>⏎<th>値</th>⏎</tr>⏎</thead>⏎<tbody>⏎${cells('あ', `${del('1')}${ins('9')}`).slice(0, -1)}<tr class="gone"><td>${del('い')}</td><td>${del('2')}</td></tr>⏎${cells('う', '3')}${cells(ins('え'), ins('4'))}</tbody>⏎</table>`,
        );
        const column = await drawn(page, doc(table([['名', '値'], ['あ', '1']])), doc(table([['名'], ['あ']])));
        expect(column).toContain(`<th>名</th><th class="gone">${del('値')}</th>`);
        expect(column).toContain(`<td>あ</td><td class="gone">${del('1')}</td>`);
        // 見出しの行のすぐ後ろで消えた行は、見出しの側に入れない
        const first = await drawn(page, doc(table([['名'], ['あ'], ['い']])), doc(table([['名'], ['い']])));
        expect(first).toContain(`</thead>⏎<tbody>⏎<tr class="gone"><td>${del('あ')}</td></tr><tr>⏎<td>い</td>`);
        const headOnly = await drawn(page, doc(table([['名'], ['あ']])), doc(table([['名']])));
        expect(headOnly).toMatch(new RegExp(`</thead>⏎</table><table class="gone"><tbody><tr><td>${del('あ')}</td></tr></tbody></table>$`));
        // テーブルごと消えたら、テーブルの形で置く
        const all = await drawn(page, doc(table([['名'], ['あ']])), doc('- 表\n'));
        expect(all).toBe(`表<table class="gone"><tbody><tr><td>${del('名')}</td></tr><tr><td>${del('あ')}</td></tr></tbody></table>`);
    });

    test('囲みの半分だけが消えた文字も、項目と行の並びの中の、元の順の所に置く', async ({ page }) => {
        const quoted = (lines: string[]): string => doc(`- a\n${lines.map((line) => `    > ${line}\n`).join('')}`);
        const always = { options: { details: 'always' as const } };
        const list = await drawn(page, quoted(['- 一', '- 親の 文', '    - 中の 項目 です']), quoted(['- 一', '- 中の 項目 です']), always);
        expect(list).toContain(`<li>一</li><li class="gone">${del('親の 文')}</li>⏎<li>中の 項目 です</li>`);
        const merged = await drawn(page, quoted(['前の 文', '', '後ろの 文']).replace('> \n', '>\n'), quoted(['前の 文 後ろの 文']), always);
        expect(merged).toMatch(/^a⏎<blockquote class="details">⏎<p>前の 文(<span class="ins"> <\/span>| )後ろの 文<\/p>/);
    });

    test('数式は、新しいほうを枠で囲み、前の TeX を前に置く。画像も、消えたほうを前に置く', async ({ page }) => {
        await decorate(page);
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                lab.draw(after as string, { diffFrom: before });
                const content = document.querySelector('.mdag-node[data-id="2"] .mdag-content');
                return [...(content?.children ?? [])].map((element) => {
                    const image = element.matches('img') ? element : element.querySelector('img');
                    return [element.className, image ? image.getAttribute('src') : element.querySelector('annotation')?.textContent ?? element.textContent];
                });
            },
            [doc('- a $x^2$ と ![前](/e2e/before.png) $n\n'), doc('- a $x^3$ と ![後](/e2e/after.png) $n\n')],
        );
        expect(found).toEqual([
            ['mdag-diff-del', 'x^2'],
            ['mdag-math mdag-diff-new', 'x^3'],
            ['mdag-diff-del', '/e2e/before.png'],
            ['mdag-diff-new', '/e2e/after.png'],
        ]);
    });

    test('消えたロゴは文字で前に置き、増えたロゴは元のまま残す', async ({ page }) => {
        const html = await drawn(page, doc('- a :gh: b\n'), doc('- a :aws: b\n'));
        expect(html).toBe(`a ${del('<span class="icon" data-icon="gh">:gh:</span>')}<span class="icon mdag-diff-logo" data-icon="aws">:aws:</span> b`);
    });

    test('飾りとリンク先だけの変更では、印も枠も付けず、ぼかさない目印だけを付ける。詳細でも同じ。ぼかしのない吹き出しには目印も付けない', async ({ page }) => {
        expect(await drawn(page, doc('- **設計** [先](a)\n'), doc('- *設計* [先](b)\n'))).toBe('<em class="kept">設計</em> <a href="b" class="kept">先</a>');
        const [before, after] = [doc('- a\n    > **詳細** の 文\n'), doc('- a\n    > *詳細* の 文\n')];
        expect(await drawn(page, before, after, { options: { details: 'always' } })).toBe('a⏎<blockquote class="details">⏎<p class="kept"><em>詳細</em> の 文</p>⏎</blockquote>');
        const popover = await page.evaluate(
            ([before, after]) => {
                (window as unknown as DiffLabWindow).lab.draw(after as string, { details: 'click', diffFrom: before });
                document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-note-mark')?.click();
                const body = document.querySelector('.mdag-popover .mdag-details');
                return [body?.className, body?.querySelector('p')?.innerHTML];
            },
            [before, after],
        );
        expect(popover).toEqual(['mdag-details mdag-content', '<em>詳細</em> の 文']);
    });

    test('名前の文字が全部消えたタスクでは、消えた文字を記号の後ろに置く', async ({ page }) => {
        const children = '    - 子の 名前\n    - 孫の 名前\n';
        const html = await drawn(page, plain(`- [ ] 消えた 文\n${children}`), plain(`- [ ] <!-- x -->\n${children}`));
        expect(html.replace(/<svg.*?<\/svg>/, '□')).toBe(`<span class="task-label">□${del('消えた 文')} <!-- x --></span>`);
    });

    test('図形や入力欄の中の文字は、中に印を足さず、要素ごと枠で囲む', async ({ page }) => {
        const shape = (word: string): string => plain(`- a <svg width="40" height="20"><text y="15">一 ${word}</text></svg>\n`);
        expect(await drawn(page, shape('二'), shape('三'))).toBe(`a ${del('二')}<svg width="40" height="20" class="new"><text y="15">一 三</text></svg>`);
        const field = (word: string): string => plain(`- a <textarea>一 ${word}</textarea>\n`);
        expect(await drawn(page, field('二'), field('三'))).toBe(`a ${del('二')}<textarea class="new">一 三</textarea>`);
    });

    test('消えた文字は、文字の選択に入らない', async ({ page }) => {
        await drawn(page, doc('- 版 前の 字 $a\n'), doc('- 版 後の 字 $a\n'));
        const styles = await page.evaluate(() => {
            const selectable = (selector: string) => {
                const style = getComputedStyle(document.querySelector(selector) as Element);
                return style.getPropertyValue('user-select') || style.getPropertyValue('-webkit-user-select');
            };
            return { gone: selectable('.mdag-content .mdag-diff-del'), kept: selectable('.mdag-content .mdag-diff-ins') };
        });
        expect(styles.gone).toBe('none');
        expect(styles.kept).not.toBe('none');
    });

    test('描いた中身が差分と合わなければ、語の印をやめて、部品ごと枠で囲む', async ({ page }) => {
        // 閉じ方の合わない HTML を、頁は差分の計算と違う形に直す
        const body = (word: string): string => `- ${word}\n    <pre>a<p>b</p>\n    ${word}</pre>\n    > 詳細 ${word}\n`;
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                const diagram = lab.draw(after as string, { diffFrom: before });
                const content = document.querySelector('.mdag-node[data-id="2"] .mdag-content');
                const seen = { framed: content?.className, inDetails: content?.querySelectorAll('.mdag-details .mdag-diff-ins').length, inName: content?.querySelectorAll(':scope > .mdag-diff-ins, pre .mdag-diff-ins').length };
                await diagram.clearDiff(0);
                return { ...seen, cleared: content?.className };
            },
            [doc(body('版 1')), doc(body('版 2'))],
        );
        expect(found).toEqual({ framed: 'mdag-content mdag-diff-whole', inDetails: 1, inName: 0, cleared: 'mdag-content' });
    });
});

test.describe('コードの行', () => {
    const code = (language: string, lines: string[]): string => `- コード\n    \`\`\`${language}\n${lines.map((line) => `    ${line}\n`).join('')}    \`\`\`\n`;
    // 行ごとの、印の種類と文字と、行の中の印
    const linesOf = (page: Page, before: string, after: string) =>
        page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                lab.draw(after as string, { diffFrom: before });
                const pre = document.querySelector('.mdag-node[data-id="2"] pre');
                return {
                    label: pre?.querySelector('.mdag-diff-note')?.textContent ?? null,
                    frame: pre?.classList.contains('mdag-diff-new'),
                    lines: [...(pre?.querySelectorAll('.mdag-diff-row') ?? [])].map((line) => {
                        const kind = ['ins', 'del'].find((name) => line.classList.contains(`mdag-diff-${name}`)) ?? '';
                        const inner = [...line.querySelectorAll('.mdag-diff-ins, .mdag-diff-del')].map((mark) => `${mark.classList.contains('mdag-diff-ins') ? '+' : '-'}${mark.textContent}`);
                        return [kind, line.textContent, ...inner];
                    }),
                    colored: [...(pre?.querySelectorAll('.mdag-diff-row') ?? [])].map((line) => line.querySelectorAll('[class^="hljs-"]').length),
                    code: pre?.querySelector('code')?.className,
                };
            },
            [before, after],
        );

    test('行ごとに、増えた行、消えた行、行の中で変わった所に印を付ける。色は、消えた行にも残る', async ({ page }) => {
        await decorate(page);
        const found = await linesOf(page, doc(code('js', ['const a = 1;', 'gone(a);', 'same();'])), doc(code('js', ['const a = 2;', 'same();', 'added();'])));
        expect(found).toEqual({
            label: null,
            frame: false,
            lines: [
                ['', 'const a = 12;\n', '-1', '+2'],
                ['del', 'gone(a);\n'],
                ['', 'same();\n'],
                ['ins', 'added();\n'],
            ],
            colored: [2, 2, 1, 1],
            code: 'language-js',
        });
    });

    test('行をまたぐ色は、行ごとに閉じて開き直す', async ({ page }) => {
        await decorate(page);
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                lab.draw(after as string, { diffFrom: before });
                return [...document.querySelectorAll('.mdag-node[data-id="2"] .mdag-diff-row')].map((line) => line.innerHTML.replace(/ role="\w+"/g, ''));
            },
            [doc(code('js', ['/* 一', '', '二 */', 'x'])), doc(code('js', ['/* 一', '', '三 */', 'x']))],
        );
        expect(found).toEqual([
            '<span class="hljs-comment">/* <span class="hljs-doctag">一</span></span>\n',
            '\n',
            '<span class="hljs-comment"><span class="hljs-doctag"><span class="mdag-diff-del" data-diff-only="">二</span><span class="mdag-diff-ins">三</span> </span>*/</span>\n',
            '<span class="hljs-keyword">x</span>\n',
        ]);
    });

    test('言語だけの変更は、枠と「js → ts」', async ({ page }) => {
        await decorate(page);
        const found = await linesOf(page, doc(code('js', ['x();'])), doc(code('ts', ['x();'])));
        expect(found).toEqual({ label: 'js → ts', frame: true, lines: [['', 'x();\n']], colored: [1], code: 'language-ts' });
        expect((await linesOf(page, doc(code('', ['x();'])), doc(code('ts', ['x();'])))).label).toBe('なし → ts');
    });

    test('増えたコードは全部の行が増えた行、消えたコードは取り消しの行のまま残る', async ({ page }) => {
        await decorate(page);
        const added = await linesOf(page, doc('- コード\n'), doc(code('js', ['a', 'b'])));
        expect(added.lines).toEqual([['ins', 'a\n'], ['ins', 'b\n']]);
        const removed = await linesOf(page, doc(code('js', ['a', 'b'])), doc('- コード\n'));
        expect(removed.lines).toEqual([['del', 'a\n'], ['del', 'b\n']]);
        expect(removed.colored).toEqual([1, 1]);
    });
});

test.describe('詳細と吹き出し', () => {
    const list = (items: string[]): string => items.map((item) => `    > - ${item}\n`).join('');
    const BEFORE = doc(`- a\n    > 前の文\n    >\n${list(['一', '二', '三'])}\n    > 終わり\n`);
    const AFTER = doc(`- a\n    > 後の文\n    >\n${list(['一', '三', '四'])}\n    > 終わり 2\n`);
    const FIRST = `<p>${del('前')}${ins('後')}の文</p>⏎<ul>⏎<li>一</li><li class="gone">${del('二')}</li>⏎<li>三</li>⏎<li>${ins('四')}</li>⏎</ul>⏎`;
    const SECOND = `<p>終わり${ins(' 2')}</p>⏎`;

    test('ノードの中の詳細と、吹き出しの詳細に、同じ印が付く。引用ブロックが複数でも続けて付く', async ({ page }) => {
        const always = await drawn(page, BEFORE, AFTER, { options: { details: 'always' } });
        expect(always).toBe(`<p>a</p>⏎<blockquote class="details">⏎${FIRST}</blockquote>⏎<blockquote class="details">⏎${SECOND}</blockquote>`);
        await drawn(page, BEFORE, AFTER, { options: { details: 'click' } });
        await page.locator('.mdag-node[data-id="2"] .mdag-note-mark').click();
        const popover = await page.evaluate(() => {
            const body = document.querySelector('.mdag-popover .mdag-details') as HTMLElement;
            const copy = body.cloneNode(true) as HTMLElement;
            for (const element of copy.querySelectorAll('*')) for (const name of ['role', 'data-lines', 'data-diff-only']) element.removeAttribute(name);
            return copy.innerHTML.replace(/\n\s*/g, '⏎').replace(/class="mdag-(diff-)?/g, 'class="');
        });
        expect(popover).toBe(FIRST + SECOND.slice(0, -1));
    });

    test('既読にすると、開いている吹き出しは、印だけがほどけて開いたまま残る。大きさに合わせて置き直す', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                const popover = () => document.querySelector<HTMLElement>('.mdag-popover');
                const open = () => document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-note-mark')?.click();
                lab.draw(after as string, { details: 'click' });
                open();
                const want = popover()?.innerHTML;
                const hidden: unknown[] = [];
                const diagram = lab.draw(after as string, { details: 'click', diffFrom: before, hooks: { onDetailsHide: () => void hidden.push(1) } });
                open();
                const marked = popover()?.innerHTML;
                await diagram.clearDiff(10);
                const [place, isOpen, closed] = [popover()?.style.transform, popover()?.hidden === false, hidden.length];
                const same = popover()?.innerHTML === want;
                // 閉じて開き直したときと同じ場所に置いてある
                open();
                open();
                return { differs: marked !== want, same, isPlaced: Boolean(place) && popover()?.style.transform === place, hidden: closed, open: isOpen };
            },
            [BEFORE, AFTER],
        );
        expect(found).toEqual({ differs: true, same: true, isPlaced: true, hidden: 0, open: true });
    });

    test('開いたまま比べ直すと、新しい差分の印に替わる', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                const diagram = lab.draw(after as string, { details: 'click', diffFrom: before });
                document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-note-mark')?.click();
                const marks = () => [...document.querySelectorAll('.mdag-popover .mdag-diff-ins, .mdag-popover .mdag-diff-del')].map((element) => element.textContent);
                const first = marks().length;
                diagram.update(after as string, { diffFrom: (after as string).replace('四', '五') });
                const second = marks();
                diagram.update(after as string);
                return { first, second, none: marks() };
            },
            [BEFORE, AFTER],
        );
        expect(found).toEqual({ first: 5, second: ['五', '四'], none: [] });
    });

    test('詳細を丸ごと消したら、開いて見せる設定では、前の詳細を消えた文字として最後に置く。吹き出しの設定では、ノードの中には置かない', async ({ page }) => {
        const [before, after] = [doc('- a\n    > 前の **文**\n    > - 一\n\n    ```js\n    x\n    ```\n'), doc('- a\n\n    ```js\n    x\n    ```\n')];
        const html = await drawn(page, before, after, { options: { details: 'always' } });
        expect(html).toMatch(new RegExp(`</pre>(⏎)?<div class="details mdag-diff-gone"><div>${del('前の 文')}</div><ul><li>${del('一')}</li></ul></div>$`));
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                const diagram = lab.draw(after as string, { details: 'click', diffFrom: before });
                const gone = () => document.querySelector<HTMLElement>('.mdag-node[data-id="2"] .mdag-details');
                const height = () => gone()?.offsetHeight ?? -1;
                const hidden = height();
                diagram.view.setOptions({ details: 'always' });
                const shown = height();
                await diagram.clearDiff(0);
                return { hidden, isShown: shown > 10, cleared: gone() };
            },
            [before, after],
        );
        expect(found).toEqual({ hidden: 0, isShown: true, cleared: null });
    });
});

test.describe('戻すこと', () => {
    test('既読にした図の中身が、差分なしで描いた図の中身と一致する (タスク、絵文字、コード、数式、詳細)', async ({ page }) => {
        await decorate(page);
        const body = (n: number): string =>
            `- [x] 済み ${n} 🚀 と 👨‍👩‍👧${n} **太字${n}** $x^${n}$ :gh:\n    \`\`\`js\n    const s = '🚀${n}'; /* 一\n    ${n} */\n    \`\`\`\n    > 詳細 🎉${n}\n    > | a${n} | b |\n    > |--|--|\n    > | 1 | ${n} |\n    - 子 ${n}\n1. 番号 ${n}\n\n   続き ${n} ![絵](/e2e/picture-${n}.png)\n2. 二\n`;
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                const same: boolean[] = [];
                const marks: number[] = [];
                // 違ったときに見る、初めて違う所の前後
                const gaps: string[] = [];
                const layer = () => document.querySelector('.mdag-nodes') as HTMLElement;
                // 画像が届くとノードの場所が変わるので、届いて配置が済むまで待ってから比べる
                const arrived = async (): Promise<void> => {
                    await Promise.all([...layer().querySelectorAll('img')].map((image) => image.decode()));
                    await lab.sleep(300);
                };
                // WebKit は、ページで初めて描いた図の幅を、まれに 1px 違う値で測る。差分とは関わりがないので、一度描いてから比べ始める
                lab.draw(after as string);
                await arrived();
                for (const details of ['always', 'click'] as const) {
                    lab.draw(after as string, { details });
                    await arrived();
                    const want = layer().cloneNode(true) as HTMLElement;
                    const diagram = lab.draw(after as string, { details, diffFrom: before });
                    marks.push(layer().querySelectorAll('.mdag-diff-ins, .mdag-diff-del').length);
                    await diagram.clearDiff(10);
                    await arrived();
                    const [now, wanted] = [layer().outerHTML, want.outerHTML];
                    const wantedChars = [...wanted];
                    same.push(layer().isEqualNode(want), now === wanted);
                    const at = [...now].findIndex((char, index) => char !== wantedChars[index]);
                    if (now !== wanted) gaps.push([...now].slice(Math.max(0, at - 200), at + 100).join(''), wantedChars.slice(Math.max(0, at - 200), at + 100).join(''));
                }
                return { same, marks, gaps };
            },
            [doc(body(1)), doc(body(2))],
        );
        expect(found.same, found.gaps.join('\n')).toEqual([true, true, true, true]);
        expect(Math.min(...found.marks)).toBeGreaterThan(15);
    });

    // 乱数で作った中身の組。飾りのあるなしと、入れ子のリスト、テーブル、詳細、HTML を混ぜる
    const randomOf = (seed: number) => {
        let state = seed * 2654435761 + 1;
        return (limit: number): number => {
            state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
            return Math.floor((((state ^ (state >>> 13)) >>> 0) / 2 ** 32) * limit);
        };
    };
    const WORDS = [
        ...['設計', '画面', 'api', 'v2', '一覧', 'の', 'を', 'a-b', '&lt;b&gt;', '👨‍👩‍👧', '🇯🇵', '🚀', '1.', '[x]'],
        ...['$x^2$', '$y$', '![p](/e2e/picture-a.png)', '![q](/e2e/picture-b.png)', ':gh:', ':aws:', '`code`', '`c d`', '**太**', '**太い 字**', '*斜*', '~~消~~', '[先](x)', '[先 の **頁**](y)', '<kbd>K</kbd>', 'a<br>b', 'H<sub>2</sub>O'],
    ];
    const pairOf = (seed: number): [string, string] => {
        const random = randomOf(seed);
        const pick = (): string => WORDS[random(WORDS.length)] as string;
        const words = (): string[] => Array.from({ length: 1 + random(6) }, pick);
        // 片方をもう片方から少し変えて作る
        const edited = <T>(items: T[], make: () => T): T[] => items.flatMap((item) => [[item], [item], [item], [item, make()], [], [make()]][random(6)] as T[]);
        const line = (items: string[]): string => items.join(' ') || '空';
        const lines = (count: number): string[][] => Array.from({ length: 1 + random(count) }, words);
        const kinds = [
            (rows: string[][]) => `    | ${line(rows[0] ?? [])} | b |\n    |:--|--:|\n${rows.map((row) => `    | ${line(row)} | ${line(row.slice(0, 1))} |\n`).join('')}`,
            (rows: string[][]) => `    \`\`\`js\n${rows.map((row) => `    ${line(row)}\n`).join('')}    \`\`\`\n`,
            (rows: string[][]) => `\n${rows.map((row) => `    ${line(row)}\n\n`).join('')}`,
            (rows: string[][]) => `${rows.map((row, index) => `    > ${index % 3 === 2 ? '    ' : ''}- ${line(row)}\n`).join('')}\n`,
            (rows: string[][]) => `${rows.map((row) => `    > ${line(row)}\n    >\n`).join('')}\n`,
            (rows: string[][]) => `    > | ${line(rows[0] ?? [])} |\n    > |--|\n${rows.map((row) => `    > | ${line(row)} |\n`).join('')}\n`,
        ];
        const blocks = Array.from({ length: random(4) }, () => ({ kind: random(kinds.length), rows: lines(4) }));
        const mark = ['', '[x] ', '[/] '][random(3)] as string;
        const head = words();
        const bodyOf = (name: string[], parts: typeof blocks): string => `- ${mark}頭 ${line(name)} $node\n${parts.map(({ kind, rows }) => kinds[kind]?.(rows.length > 0 ? rows : [['空']])).join('')}`;
        const later = edited(blocks, () => ({ kind: random(kinds.length), rows: lines(3) })).map(({ kind, rows }) => ({ kind, rows: edited(rows, words).map((row) => edited(row, pick)) }));
        return [bodyOf(head, blocks), bodyOf(edited(head, pick), later)];
    };

    for (const isDecorated of [false, true]) {
        test(`乱数で作った 300 組: 消えた文字を除くと後の文字、増えた文字を除くと前の文字になり、戻すと付ける前の DOM と一致する (飾り${isDecorated ? 'あり' : 'なし'})`, async ({ page }) => {
            if (isDecorated) await decorate(page);
            const pairs = Array.from({ length: 300 }, (_, index) => pairOf(index + 1).map(doc));
            const found = await page.evaluate((pairs) => {
                const { lab } = window as unknown as DiffLabWindow;
                const wrong: string[] = [];
                const tally = { parts: 0, inserted: 0, deleted: 0, codes: 0, framed: 0 };
                const contentOf = (html: string): HTMLElement => {
                    const content = document.createElement('div');
                    content.innerHTML = html;
                    return content;
                };
                // 数式とコードの飾りとロゴによらず、空白を除いた文字にする。画像は 1 字に替える
                const textOf = (root: HTMLElement, skipped: string): string => {
                    const copy = root.cloneNode(true) as HTMLElement;
                    for (const element of copy.querySelectorAll(skipped)) element.remove();
                    for (const math of copy.querySelectorAll('.katex')) math.replaceWith(math.querySelector('annotation')?.textContent ?? '');
                    for (const image of copy.querySelectorAll('img')) image.replaceWith('▣');
                    return (copy.textContent ?? '').replace(/[ \t\n\r\f]+/g, '');
                };
                for (const [before, after] of pairs) {
                    const [base, next] = [before, after].map((source) => lab.core.parseDocument(source as string).nodes);
                    for (const change of lab.core.diffDocuments(before as string, after as string).nodes) {
                        const [old, node] = [base?.[(change.baseId ?? 0) - 1], next?.[change.id - 1]];
                        if (!old || !node) continue;
                        for (const [diff, isHeading] of [[change.content, true], [change.details?.format ? undefined : change.details?.content, false]] as const) {
                            if (!diff || (!isHeading && node.details === null)) continue;
                            const content = contentOf(isHeading ? node.html : `<div>${node.details}</div>`);
                            const held = content.cloneNode(true) as HTMLElement;
                            const roots = isHeading ? [content] : [content.firstElementChild as HTMLElement];
                            const marks = lab.markContent(roots, diff, { isHeading });
                            tally.parts += 1;
                            tally.inserted += content.querySelectorAll('.mdag-diff-ins').length;
                            tally.deleted += content.querySelectorAll('.mdag-diff-del').length;
                            tally.codes += content.querySelectorAll('.mdag-diff-row').length;
                            const isFramed = content.matches('.mdag-diff-whole') || content.querySelector('.mdag-diff-whole') !== null;
                            if (isFramed) {
                                tally.framed += 1;
                                if (diff.parts.some((part) => 'text' in part && part.op !== 'equal' && part.text.trim() !== '')) wrong.push(`合わない: ${before}\n${after}`);
                            } else {
                                const details = isHeading ? ', .mdag-details' : '';
                                const without = (root: HTMLElement, skipped: string) => textOf(root, `.mdag-diff-note${skipped}${details}`).replace(/^\d+\.(?=\[|.)/, (number) => number);
                                if (without(content, ', [data-diff-only]') !== without(held, '')) wrong.push(`後の文字: ${after}`);
                                const mark = /^(\[.\])?/;
                                const was = without(contentOf(isHeading ? old.html : (old.details ?? '')), '').replace(mark, '');
                                const got = without(content, ', .mdag-diff-ins, .mdag-diff-new, .mdag-diff-logo').replace(mark, '');
                                if (got !== was) wrong.push(`前の文字: ${before}\n${after}\n${got}\n${was}`);
                            }
                            marks.undo();
                            if (!content.isEqualNode(held) || content.outerHTML !== held.outerHTML) wrong.push(`戻らない: ${before}\n${after}\n${content.outerHTML}\n${held.outerHTML}`);
                        }
                    }
                }
                return { wrong: wrong.slice(0, 3), count: wrong.length, tally };
            }, pairs);
            expect(found.wrong, `${found.count} 件`).toEqual([]);
            expect(found.tally.parts).toBeGreaterThan(300);
            expect(Math.min(found.tally.inserted, found.tally.deleted, found.tally.codes)).toBeGreaterThan(200);
        });
    }
});

test.describe('前のドキュメントの文字', () => {
    test('消えた文字、コード、数式、画像の代わりの文字が、HTML として動かない', async ({ page }) => {
        await decorate(page);
        const evil = '<img src=x onerror=window.fired=1>';
        const escaped = evil.replace(/</g, '&lt;');
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                lab.draw(after as string, { details: 'always', diffFrom: before });
                await lab.sleep(100);
                const content = document.querySelector('.mdag-node[data-id="2"] .mdag-content');
                const gone = [...(content?.querySelectorAll('[data-diff-only]') ?? [])];
                return {
                    fired: 'fired' in window,
                    images: gone.flatMap((element) => [...element.querySelectorAll('img')].map((image) => [image.getAttribute('src'), image.getAttribute('alt'), image.getAttributeNames().sort().join()])),
                    texts: gone.filter((element) => element.textContent?.includes('onerror')).length,
                    scripts: content?.querySelectorAll('script').length,
                };
            },
            [
                doc(`- 前 ${escaped} $\\text{${escaped}}$ ![${escaped}](/e2e/picture-x.png) $node\n    \`\`\`js\n    ${evil}\n    ${evil}\n    \`\`\`\n    > ${escaped}\n`),
                doc('- 後 $node\n    ```js\n    x\n    ```\n'),
            ],
        );
        expect(found.fired).toBe(false);
        expect(found.images).toEqual([['/e2e/picture-x.png', evil, 'alt,src']]);
        expect(found.texts).toBeGreaterThanOrEqual(4);
        expect(found.scripts).toBe(0);
    });

    test('閉じていた枝を開いて初めて描くノードにも付く。薄れている間に初めて描くノードには付けない', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as DiffLabWindow;
                const marks = () => document.querySelectorAll('.mdag-node[data-id="3"] .mdag-diff-ins').length;
                const opened = async (fadeMs: number | null): Promise<number> => {
                    const { view } = lab.draw(after as string, { diffFrom: before });
                    if (fadeMs !== null) void view.clearDiff(fadeMs);
                    await Promise.resolve();
                    view.expandAll();
                    return marks();
                };
                return [await opened(null), await opened(5000)];
            },
            [doc('- a <!-- markdag: fold -->\n    - 子 1\n'), doc('- a <!-- markdag: fold -->\n    - 子 2\n')],
        );
        expect(found).toEqual([1, 0]);
    });
});
