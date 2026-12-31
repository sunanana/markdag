// 差分を出している図と、ほかの機能の組み合わせを、ブラウザの図で確かめる: 線とグループの選択、検索、ノードの選択と入力、GUI 編集、
// 全体表示と移動、パンとズーム、重ね置き、遅れて届く画像、アプリのフックを呼ぶ回数
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { EditorOptions, MarkdagEditor } from '../src/editor';
import type { DiffLabWindow } from './diff-view-harness';

type ComboPage = DiffLabWindow & {
    diagram: MarkdagDiagram;
    editor: MarkdagEditor;
    nodeOf: (name: string) => HTMLElement;
    ghostOf: (name: string) => HTMLElement;
    idOf: (name: string) => number;
    painted: () => Promise<void>;
    // ノードごとの、差分のぼかしと薄さと、強調から外れた薄さ。残像、差分の線、重ねる色、コピーは、画面での薄さ
    looks: () => Record<string, string>;
};

const HEAD = `---
markdag:
    legend: { display: [] }
    groups:
        be: { label: 裏, color: "rgb(200, 0, 0)" }
        fe: { label: 表, color: "rgb(0, 0, 200)" }
RELATIONS---

# 計画

`;
const doc = (body: string, ...relations: string[]): string => HEAD.replace('RELATIONS', relations.length === 0 ? '' : `    relations:\n        depends:\n${relations.map((relation) => `            - ${relation}\n`).join('')}`) + body;

const BEFORE = doc(
    `- 変わらない $a
    - 子
- 前の 見出し です $b
- 組に 入る %fe
- 消える $c
    - 消える 子
- 動く 項目 $e
- 受け手 $d
- 終わり $z
`,
    '$a --> $d',
    '$c --> $z',
);
const AFTER = doc(
    `- 変わらない $a
    - 子
- 後の 見出し です $b
- 組に 入る %fe %be
- 受け手 $d
    - 動く 項目 $e
- 足す $f
- 終わり $z
`,
    '$a --> $d',
    '$b --> $f',
);

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.evaluate(() => {
        const nameOf = (node: Element): string => {
            const content = node.querySelector('.mdag-content')?.cloneNode(true) as Element | undefined;
            content?.querySelectorAll('[data-diff-only]').forEach((element) => element.remove());
            return (content?.textContent ?? '').trim();
        };
        const findIn = (selector: string, name: string): HTMLElement => {
            const nodes = [...document.querySelectorAll<HTMLElement>(selector)];
            const found = nodes.find((node) => nameOf(node) === name);
            if (!found) throw new Error(`${name} がない: ${nodes.map(nameOf).join(' / ')}`);
            return found;
        };
        const nodeOf = (name: string): HTMLElement => findIn('.mdag-nodes > .mdag-node', name);
        // 図の層までの、要素の薄さを掛けたもの。動いている薄さ (明滅) は除く
        const shade = (element: Element): string => {
            let opacity = 1;
            for (let at: Element | null = element; at && !at.matches('.mdag-canvas'); at = at.parentElement) {
                const { filter } = getComputedStyle(at);
                opacity *= Number(/opacity\(([\d.]+)\)/.exec(filter)?.[1] ?? 1);
                if (!at.getAnimations().some((animation) => (animation.effect as KeyframeEffect).getKeyframes().some((frame) => 'opacity' in frame))) opacity *= Number(getComputedStyle(at).opacity);
            }
            return String(Math.round(opacity * 100) / 100);
        };
        const looks = (): Record<string, string> => {
            const found: Record<string, string> = {};
            for (const node of document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')) {
                if (node.style.display === 'none') continue;
                const [box, content] = [node.querySelector('.mdag-box'), node.querySelector('.mdag-content')] as Element[];
                const isBlurred = getComputedStyle(box as Element).filter !== 'none' || getComputedStyle(content as Element).textShadow !== 'none';
                const line = document.querySelector(`.mdag-underline[data-id="${node.dataset.id}"]`) as Element;
                found[nameOf(node)] = `${isBlurred ? 'ぼかす' : 'くっきり'} ${shade(box as Element)}${getComputedStyle(line).filter === 'none' ? '' : ' 下線もぼかす'}`;
            }
            const all = (selector: string): string => [...new Set([...document.querySelectorAll(selector)].map(shade))].sort().join();
            const nodes = [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node[data-diff]')];
            for (const pulse of document.querySelectorAll('.mdag-diff-pulse')) {
                const { x, y, width, height } = pulse.getBoundingClientRect();
                const [px, py] = [x + width / 2, y + height / 2];
                const under = nodes.find((node) => {
                    const rect = (node.querySelector('.mdag-box') as Element).getBoundingClientRect();
                    return px >= rect.left && px <= rect.right && py >= rect.top && py <= rect.bottom;
                });
                found[`色: ${under ? nameOf(under) : '?'}`] = shade(pulse);
            }
            return { ...found, 残像: all('.mdag-diff-ghost'), 差分の線: all('.mdag-diff-line:not([data-line="flow"])'), コピー: all('.mdag-diff-copy, .mdag-diff-glow') };
        };
        Object.assign(window, {
            nodeOf,
            ghostOf: (name: string) => findIn('.mdag-diff-ghost', name),
            idOf: (name: string) => Number(nodeOf(name).dataset.id),
            painted: () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
            looks,
        });
    });
});

const draw = (page: Page, before = BEFORE, after = AFTER, options: RenderOptions = {}): Promise<void> =>
    page.evaluate(
        async ([before, after, options]) => {
            const target = window as unknown as ComboPage;
            target.diagram = target.lab.draw(after as string, { ...(options as RenderOptions), diffFrom: before as string });
            await target.painted();
        },
        [before, after, options] as const,
    );
const edit = (page: Page, before = BEFORE, after = AFTER, options: EditorOptions = {}): Promise<void> =>
    page.evaluate(
        async ([before, after, options]) => {
            const target = window as unknown as ComboPage;
            target.editor = target.lab.edit(after as string, { ...(options as EditorOptions), diffFrom: before as string });
            await target.painted();
        },
        [before, after, options] as const,
    );
const looks = (page: Page): Promise<Record<string, string>> => page.evaluate(() => (window as unknown as ComboPage).looks());
const shown = (page: Page): Promise<string[] | null> =>
    page.evaluate(() => {
        const { lab, editor, diagram } = window as unknown as ComboPage;
        return lab.shown(editor ?? diagram);
    });
// 画面での、ノードか残像の文字の上
async function pointOn(page: Page, name: string, kind: 'node' | 'ghost' = 'node'): Promise<{ x: number; y: number }> {
    return page.evaluate(
        ([name, kind]) => {
            const target = window as unknown as ComboPage;
            const node = kind === 'ghost' ? target.ghostOf(name as string) : target.nodeOf(name as string);
            const { x, y, height } = (node.querySelector('.mdag-content') as Element).getBoundingClientRect();
            return { x: x + 6, y: y + height / 2 };
        },
        [name, kind] as const,
    );
}

// 画面での、関係の線の真ん中
const pointOnLine = (page: Page, from: string, to: string): Promise<{ x: number; y: number }> =>
    page.evaluate(
        ([from, to]) => {
            const { idOf } = window as unknown as ComboPage;
            const path = document.querySelector(`.mdag-edge[data-key="depends:${idOf(from as string)}>${idOf(to as string)}"]`) as SVGPathElement;
            const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM() as DOMMatrix);
            return { x, y };
        },
        [from, to] as const,
    );

// 差分を出している図の初めの見え方
const REST = {
    計画: 'ぼかす 0.55 下線もぼかす', 変わらない: 'ぼかす 0.55 下線もぼかす', 子: 'ぼかす 0.55 下線もぼかす', '後の 見出し です': 'ぼかす 1', '組に 入る': 'ぼかす 1',
    受け手: 'ぼかす 0.55 下線もぼかす', '動く 項目': 'くっきり 1', 足す: 'くっきり 1', 終わり: 'ぼかす 0.55 下線もぼかす',
    '色: 後の 見出し です': '1', '色: 組に 入る': '1', '色: 足す': '1', 残像: '1', 差分の線: '1', コピー: '1',
};
// 強調されたノード (とその上の色とコピー) は元の濃さ、ほかは強調から外れた薄さ
const yielded = (...strong: string[]): Record<string, string> =>
    Object.fromEntries(
        Object.keys(REST).map((name) => {
            const node = name === 'コピー' ? '動く 項目' : name.replace('色: ', '');
            const shade = strong.includes(node) ? '1' : '0.35';
            return [name, name in { 残像: 0, 差分の線: 0, コピー: 0 } || name.startsWith('色: ') ? shade : `くっきり ${shade}`];
        }),
    );

test.describe('線とグループの選択', () => {
    test('線をクリックして選んでいる間は、ぼかしを外して今の強調だけにする。残像と差分の線は、強調から外れたノードと同じ薄さ。空いた所のクリックで差分に戻る', async ({ page }) => {
        await draw(page);
        expect(await looks(page)).toEqual(REST);
        const line = await pointOnLine(page, '後の 見出し です', '足す');
        await page.mouse.click(line.x, line.y);
        expect(await looks(page)).toEqual(yielded('計画', '後の 見出し です', '足す'));
        await page.mouse.move(5, 5);
        await page.mouse.click(5, 5);
        expect(await looks(page)).toEqual(REST);
    });

    test('グループの選択でも同じ。描き直しと開閉のあとも保つ', async ({ page }) => {
        await draw(page);
        const act = (run: string): Promise<void> => page.evaluate(async (run) => { new Function('diagram', 'idOf', run)((window as unknown as ComboPage).diagram, (window as unknown as ComboPage).idOf); await (window as unknown as ComboPage).painted(); }, run);
        await act(`diagram.view.selectGroup('be')`);
        const picked = yielded('計画', '組に 入る');
        expect(await looks(page)).toEqual(picked);
        await act(`diagram.view.setFolded([idOf('変わらない')]); diagram.view.setFolded([]);`);
        expect(await looks(page)).toEqual(picked);
        await act(`diagram.view.selectGroup(null)`);
        expect(await looks(page)).toEqual(REST);
    });

    test('選んでいる間に飾りが変わって、色とコピーを作り直しても、薄いまま', async ({ page }) => {
        await page.addStyleTag({ content: '.narrow .mdag-content { width: 40px; white-space: normal; }' });
        const found = await page.evaluate(
            ([before, after]) => {
                const target = window as unknown as ComboPage;
                let className = 'wide';
                const { view } = target.lab.draw(after as string, { diffFrom: before, hooks: { decorateNode: () => ({ className }) } });
                view.selectGroup('be');
                const read = (): string[] => ['.mdag-diff-pulse', '.mdag-diff-copies > *'].map((selector) => [...document.querySelectorAll(selector)].map((mark) => Number(mark.hasAttribute('data-diff-faded'))).join(''));
                const old = document.querySelector('.mdag-diff-copies > *');
                const first = read();
                className = 'narrow';
                view.refreshDecorations();
                return { first, second: read(), isNew: old !== document.querySelector('.mdag-diff-copies > *') };
            },
            [BEFORE, AFTER.replace('後の 見出し です', 'とても 長い 言葉を 並べた 後の 見出し です')],
        );
        expect(found.isNew).toBe(true);
        // 強調に残るのは「組に 入る」の印だけ。折り返して行が増えた分も、下のノードと同じ
        expect(found.first[1]).toMatch(/^1+$/);
        expect(found.second[1]).toMatch(/^1+$/);
        expect(found.second[0]?.length).toBeGreaterThan(found.first[0]?.length ?? 0);
        const strong = (marks = ''): number => [...marks].filter((mark) => mark === '0').length;
        expect(strong(found.first[0])).toBeGreaterThan(0);
        expect(strong(found.second[0])).toBe(strong(found.first[0]));
    });

    test('GUI 編集では、線を選んで Esc で差分に戻る', async ({ page }) => {
        await edit(page);
        const line = await pointOnLine(page, '後の 見出し です', '足す');
        await page.mouse.click(line.x, line.y);
        await page.mouse.move(5, 5);
        expect(await looks(page)).toEqual(yielded('計画', '後の 見出し です', '足す'));
        await page.keyboard.press('Escape');
        expect(await looks(page)).toEqual(REST);
    });
});

test.describe('検索', () => {
    const type = async (page: Page, text: string): Promise<void> => {
        await page.locator('.mdag-search-input').fill(text);
        await page.evaluate(() => (window as unknown as ComboPage).painted());
    };
    const open = (page: Page): Promise<void> =>
        page.evaluate(() => {
            const { lab, diagram } = window as unknown as ComboPage;
            lab.core.attachSearch(diagram.view).open();
        });
    // 色を付けた文字。ページに登録した範囲から読む
    const painted = (page: Page): Promise<string[]> =>
        page.evaluate(() =>
            ['mdag-search', 'mdag-search-current'].flatMap((name) =>
                [...((CSS.highlights.get(name) ?? []) as Iterable<StaticRange>)].map((ends) => {
                    const range = document.createRange();
                    range.setStart(ends.startContainer, ends.startOffset);
                    range.setEnd(ends.endContainer, ends.endOffset);
                    const holder = ends.startContainer.parentElement;
                    return `${range.toString()}${holder?.closest('[data-diff-only]') ? ' (差分だけの文字)' : ''}${holder?.closest('.mdag-popover') ? ' (吹き出し)' : ''}`;
                }),
            ).sort(),
        );

    test('一致がある間は、選択と同じく譲る。文字を消すか閉じると差分に戻る', async ({ page }) => {
        await draw(page);
        await open(page);
        expect(await looks(page)).toEqual(REST);
        await type(page, '足す');
        expect(await looks(page)).toEqual(yielded('足す'));
        await type(page, '');
        expect(await looks(page)).toEqual(REST);
        await type(page, '動く');
        expect(await looks(page)).toEqual(yielded('動く 項目'));
        await page.keyboard.press('Escape');
        expect(await looks(page)).toEqual(REST);
    });

    const OLD = doc('- 昔の 言葉 と 今 %be #env:mukashi,ima\n    > 昔の 詳細\n    - 昔の 子\n- 昔 だけ\n- 引っ越す 昔\n- 受ける\n- 無印 #mukashi\n- 昔 %fe\n');
    const NEW = doc('- 新しい 言葉 と 今 #env:ima\n    > 新しい 詳細\n    - 新しい 子\n- 受ける\n    - 引っ越す 昔\n- 無印\n- 昔\n');

    test('消えた文字と残像の文字は、一致に数えず、色も塗らない。増えた文字は、印で分かれていても続けて一致する', async ({ page }) => {
        await draw(page, OLD, NEW, { details: 'always' });
        await open(page);
        const count = (): Promise<string> => page.locator('.mdag-search-count').innerText();
        await type(page, '昔');
        expect(await painted(page)).toEqual(['昔', '昔']);
        expect(await count()).toMatch(/\/ ?2|2 ?件/);
        for (const gone of ['mukashi', '%裏', '昔の', '% 表']) {
            await type(page, gone);
            expect(await painted(page), gone).toEqual([]);
        }
        // 見出しは「新しい」だけに印が付くので、文字のノードは分かれている
        await type(page, '新しい 言葉 と');
        expect(await painted(page)).toEqual(['新しい 言葉 と']);
        await type(page, '新しい 詳細');
        expect(await painted(page)).toEqual(['新しい 詳細']);
        await type(page, 'env:ima');
        // 間に消えた値があるので、その前と後ろに分けて塗る
        expect(await painted(page)).toEqual(['env:', 'ima']);
    });

    test('吹き出しの中でも、消えた文字には塗らない', async ({ page }) => {
        await draw(page, OLD, NEW, { details: 'click' });
        await open(page);
        await type(page, '新しい 詳細');
        await expect.poll(() => painted(page)).toEqual(['新しい 詳細 (吹き出し)']);
        // 縁が透明だと、一致の色を付けた文字を描かないブラウザがある (ノードの中は、一致したノードの縁を戻してある)
        expect(await page.locator('.mdag-popover .mdag-diff-ins').first().evaluate((mark) => getComputedStyle(mark).webkitTextStrokeColor)).not.toMatch(/, 0\)$/);
        await type(page, '昔の');
        expect(await painted(page)).toEqual([]);
    });

    test('原文の HTML に、差分だけの文字と同じ目印が書いてあっても、差分を出していない図では、検索も選択もロゴも普通の文字と同じ', async ({ page }) => {
        const source = (mark: string): string => `---\nmarkdag:\n    icons:\n        own: ./own.svg\n---\n\n# 計画\n\n- 項目\n    > 前の 字 <span${mark}>中の 字 :own:</span> 後の 字 <b${mark}>太い 字</b> 終わり\n- 昔\n`;
        const read = async (mark: string, isCleared: boolean): Promise<unknown> => {
            await page.evaluate(
                async ([after, before]) => {
                    const target = window as unknown as ComboPage & { arrive: () => void };
                    const svg = target.lab.svg(3);
                    target.diagram = target.lab.draw(after as string, {
                        details: 'always',
                        ...(before === '' ? {} : { diffFrom: before }),
                        resolveIcon: () => new Promise((resolve) => (target.arrive = () => resolve(svg))),
                    });
                    await target.diagram.clearDiff(0);
                    target.arrive();
                    await target.painted();
                },
                [source(mark), isCleared ? source(mark).replace('昔', '今') : ''],
            );
            await open(page);
            const found: Record<string, string[]> = {};
            for (const query of ['中の', '前の 字 中の', '後の 字 太い 字 終わり', '太い']) {
                await type(page, query);
                found[query] = (await painted(page)).map((text) => text.replace(' (差分だけの文字)', ''));
            }
            await page.keyboard.press('Escape');
            const rest = await page.evaluate(() => {
                const content = document.querySelector('.mdag-node[data-id="2"] .mdag-content') as Element;
                const selection = getSelection() as Selection;
                selection.selectAllChildren(content);
                const selected = selection.toString().replace(/\s+/g, ' ').trim();
                selection.removeAllRanges();
                return { selected, styles: [...content.querySelectorAll('span, b')].map((element) => getComputedStyle(element).webkitUserSelect), logos: (window as unknown as ComboPage).lab.logos() };
            });
            return { found, ...rest };
        };
        const plain = await read('', false);
        expect(plain).toMatchObject({ found: { 中の: ['中の'], '前の 字 中の': ['前の 字 中の'], '後の 字 太い 字 終わり': ['後の 字 太い 字 終わり'], 太い: ['太い'] }, logos: [3] });
        expect((plain as { selected: string }).selected).toContain('中の 字');
        expect(await read(' data-diff-only', false)).toEqual(plain);
        expect(await read(' data-diff-only', true)).toEqual(plain);
    });

    // タグを縦に並べる図では、タグの行が題の下に入る。消えたタグだけの行もそこに出るので、差分のあるなしで、まとまりの並びは変わる。
    // 消えたコードが題のすぐあとに出ると、そこにあった改行 (描かれない) は続きの側に付く。中身は変わらないので、前後の空白を除いて、並びによらずに比べる
    for (const direction of ['LR', 'TB'] as const) test(`乱数で作った 300 組: 図の文字のまとまりが、差分のあるなしで同じになる (タグの向きは ${direction})`, async ({ page }) => {
        const found = await page.evaluate(
            async ([head, direction]) => {
                const { lab } = window as unknown as ComboPage;
                const { runsOf } = await import('/src/search/runs.ts' as string);
                const PIECES = ['設計', '画面', '一覧', 'api', '**太い 字**', '`符号`', '[先](x)', '==強調==', '🚀', '1.', 'a-b', '<br>', '~~消す~~'];
                const TAGS = ['#env:a,b', '#env:b', '#host:h', '#kind', '%be', '%fe', '%be', '%fe'];
                const BLOCKS = ['    > 詳細 一\n    > 詳細 二\n', '    > 詳細 二\n', '    > | 甲 | 乙 |\n    > |--|--|\n    > | 1 | 2 |\n', '    > | 甲 | 乙 |\n    > |--|--|\n    > | 1 | 3 |\n    > | 4 | 5 |\n', '    > - 一\n    > - 二\n    >     - 三\n', '    > - 二\n    > - 四\n', '    ```js\n    const a = 1;\n    const b = 2;\n    ```\n', '    ```js\n    const b = 3;\n    call();\n    ```\n'];
                let state = 7;
                const random = (limit: number): number => {
                    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
                    return Math.floor((((state ^ (state >>> 13)) >>> 0) / 2 ** 32) * limit);
                };
                const pick = <T>(list: readonly T[]): T => list[random(list.length)] as T;
                const words = (): string => Array.from({ length: 1 + random(4) }, () => pick(PIECES)).join(' ');
                const item = (tail: string): string => `- 項目 ${words()} ${Array.from({ length: random(5) }, () => pick(TAGS)).filter((tag, index, all) => all.indexOf(tag) === index).join(' ')} ${tail}\n${random(2) ? pick(BLOCKS) : ''}`;
                const inOrder = (runs: string[]): string[] => (direction === 'LR' ? runs : runs.map((run) => run.split('|').map((text) => text.trim()).join('|')).sort());
                const read = (): string[] =>
                    [...document.querySelectorAll('.mdag-nodes > .mdag-node')].map((node) =>
                        inOrder([...node.querySelectorAll('.mdag-content, .mdag-details, .mdag-labels, .mdag-tags')]
                            .flatMap((root) => (runsOf(root, root.matches('.mdag-content') ? 'name' : 'all', true) as Array<{ text: string; pieces: Array<{ node: Node; start: number; length: number }> }>).map((run) => `${run.text}|${run.pieces.map(({ node, start, length }) => (node.nodeValue ?? '').slice(start, start + length)).join('')}`)))
                            .join('\n'),
                    );
                const wrong: string[] = [];
                let marks = 0;
                for (let round = 0; round < 100; round++) {
                    const names = ['$a', '$b', '$c'];
                    const [before, after] = [names, names].map((ids) => head + ids.map(item).join(''));
                    lab.draw(after as string, { details: 'always' });
                    const want = read();
                    lab.draw(after as string, { details: 'always', diffFrom: before });
                    marks += document.querySelectorAll('.mdag-nodes [data-diff-only]').length;
                    const got = read();
                    want.forEach((texts, index) => {
                        if (got[index] !== texts) wrong.push(`${before}\n${after}\n---\n${texts}\n---\n${got[index]}`);
                    });
                }
                return { wrong, marks };
            },
            // グループの名前を文字で出すのは、色のないグループだけ
            [HEAD.replace('RELATIONS', `    tags: { direction: ${direction} }\n`).replace(/, color: "[^"]*"/g, ''), direction],
        );
        expect(found.wrong.slice(0, 1), `${found.wrong.length} 件`).toEqual([]);
        expect(found.marks).toBeGreaterThan(300);
    });

    test('一致へ移って枝が開いたら、件数の短い文字が消え、中の印と残像が出る', async ({ page }) => {
        await draw(page);
        await page.evaluate(() => {
            const { diagram, idOf } = window as unknown as ComboPage;
            diagram.view.setFolded([idOf('受け手')]);
        });
        const read = () =>
            page.evaluate(() => ({
                chips: [...document.querySelectorAll('.mdag-diff-chip[data-diff-chip="closed"]')].map((chip) => chip.textContent),
                copies: document.querySelectorAll('.mdag-diff-copy').length,
                seen: (window as unknown as ComboPage).diagram.getVisibleDiff()?.closed.length,
            }));
        expect(await read()).toEqual({ chips: ['▸ ↪1'], copies: 0, seen: 1 });
        await open(page);
        await type(page, '動く');
        await page.keyboard.press('Enter');
        await page.evaluate(() => (window as unknown as ComboPage).painted());
        expect(await read()).toEqual({ chips: [], copies: 1, seen: 0 });
        expect(await looks(page)).toEqual(yielded('動く 項目'));
    });
});

test.describe('ノードの選択と入力 (GUI 編集)', () => {
    const select = async (page: Page, name: string): Promise<void> => {
        const { x, y } = await pointOn(page, name);
        await page.mouse.click(x + (name === '後の 見出し です' ? 40 : 0), y);
        await expect(page.locator('.mdag-nodes > .mdag-node[data-selected]')).toHaveCount(1);
    };

    test('選んだノードは、変わっていないものも変わったものも、下線と開閉の丸も含めて、ぼかさない。外すと戻る', async ({ page }) => {
        await edit(page);
        const { x, y } = await pointOn(page, '変わらない');
        await page.mouse.click(x, y);
        expect(await looks(page)).toEqual({ ...REST, 変わらない: 'くっきり 1' });
        const fold = (name: string): Promise<string> => page.evaluate((name) => getComputedStyle(document.querySelector(`.mdag-fold[data-id="${(window as unknown as ComboPage).idOf(name)}"]`) as Element).filter, name);
        expect(await fold('変わらない')).toBe('none');
        expect(await fold('受け手')).not.toBe('none');
        const other = await pointOn(page, '後の 見出し です');
        await page.keyboard.down('Shift');
        await page.mouse.click(other.x + 40, other.y);
        await page.keyboard.up('Shift');
        expect(await looks(page)).toEqual({ ...REST, 変わらない: 'くっきり 1', '後の 見出し です': 'くっきり 1' });
        await page.keyboard.press('Escape');
        expect(await looks(page)).toEqual(REST);
    });

    test('名前と詳細を書いている間のノードも、ぼかさない', async ({ page }) => {
        await edit(page);
        const { x, y } = await pointOn(page, '子');
        await page.mouse.dblclick(x, y);
        await expect(page.locator('.mdag-editor-name-input')).toBeVisible();
        expect(await looks(page)).toEqual({ ...REST, 子: 'くっきり 1' });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        expect(await looks(page)).toEqual(REST);
        await page.mouse.click(x, y);
        await page.keyboard.press('d');
        await expect(page.locator('.mdag-editor-details-editor')).toBeVisible();
        expect(await looks(page)).toEqual({ ...REST, 子: 'くっきり 1' });
    });

    test('既読で薄れている間も、選んだノードの文字はぼかさない', async ({ page }) => {
        await edit(page);
        await select(page, '後の 見出し です');
        const motionOf = (name: string): Promise<string> => page.evaluate((name) => getComputedStyle((window as unknown as ComboPage).nodeOf(name).querySelector('.mdag-content') as Element).animationName, name);
        await page.evaluate(() => void (window as unknown as ComboPage).editor.clearDiff(2000));
        await page.waitForTimeout(60);
        expect(await page.locator('.markdag[data-diff-fading]').count()).toBe(1);
        expect(await motionOf('後の 見出し です')).toBe('none');
        expect(await motionOf('組に 入る')).toContain('mdag-fading-');
    });

    test('強制カラーでは、選んだノードの文字を灰色にせず、譲っている間の残像を灰色にする', async ({ page }) => {
        await page.emulateMedia({ forcedColors: 'active' });
        test.skip(!(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)), '強制カラーを試せないブラウザ');
        await edit(page);
        const colors = (): Promise<Record<string, boolean>> =>
            page.evaluate(() => {
                const { nodeOf, ghostOf } = window as unknown as ComboPage;
                const probe = document.createElement('i');
                probe.style.color = 'GrayText';
                document.body.append(probe);
                const gray = getComputedStyle(probe).color;
                probe.remove();
                const isGray = (node: HTMLElement): boolean => getComputedStyle(node.querySelector('.mdag-box') as Element).color === gray;
                return { 受け手: isGray(nodeOf('受け手')), 終わり: isGray(nodeOf('終わり')), 残像: isGray(ghostOf('消える')) };
            });
        expect(await colors()).toEqual({ 受け手: true, 終わり: true, 残像: false });
        await select(page, '受け手');
        expect(await colors()).toEqual({ 受け手: false, 終わり: true, 残像: false });
        await page.keyboard.press('Escape');
        await page.evaluate(() => (window as unknown as ComboPage).editor.view.selectGroup('be'));
        expect(await colors()).toEqual({ 受け手: true, 終わり: true, 残像: true });
        expect(await page.evaluate(() => getComputedStyle((window as unknown as ComboPage).ghostOf('消える')).opacity)).toBe('1');
    });

    test('差分のない図では、下線と開閉の丸に選択の目印を付けない', async ({ page }) => {
        await edit(page);
        await page.evaluate(() => (window as unknown as ComboPage).editor.clearDiff(0));
        const { x, y } = await pointOn(page, '変わらない');
        await page.mouse.click(x, y);
        const marked = page.locator('.mdag-canvas :is(.mdag-underline, .mdag-fold)[data-selected]');
        expect(await marked.count()).toBe(0);
        expect(await page.locator('.mdag-node[data-selected]').count()).toBe(1);
        // 検索の強調は、選んだノードがあると下線と丸も見直す
        await page.evaluate(() => {
            const { lab, editor } = window as unknown as ComboPage;
            lab.core.attachSearch(editor.view).open();
        });
        await page.locator('.mdag-search-input').fill('足す');
        await expect(page.locator('.mdag-node[data-faded]')).not.toHaveCount(0);
        expect(await marked.count()).toBe(0);
    });
});

test.describe('GUI 編集', () => {
    const selection = (page: Page): Promise<string[]> =>
        page.evaluate(() => {
            const picked = (window as unknown as ComboPage).editor.getSelection();
            return picked.kind === 'nodes' ? picked.nodes.map((node) => node.refText) : [];
        });
    const drag = async (page: Page, from: { x: number; y: number }, to: { x: number; y: number }, during = async () => undefined as void): Promise<void> => {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(from.x + 10, from.y + 8, { steps: 2 });
        await page.mouse.move(to.x, to.y, { steps: 4 });
        await during();
        await page.mouse.up();
    };

    test('残像とコピーは、クリック、矩形の囲み、付け替え先、線の行き先のどれにもならない', async ({ page }) => {
        await edit(page);
        const source = (): Promise<string> => page.evaluate(() => (window as unknown as ComboPage).editor.getSource());
        const ghost = await pointOn(page, '消える', 'ghost');
        await page.mouse.click(ghost.x, ghost.y);
        expect(await selection(page)).toEqual([]);

        // 残像だけを囲む矩形
        const area = await page.evaluate(() => {
            const rects = ['消える', '消える 子'].map((name) => ((window as unknown as ComboPage).ghostOf(name).querySelector('.mdag-box') as Element).getBoundingClientRect());
            return { left: Math.min(...rects.map((rect) => rect.left)), top: Math.min(...rects.map((rect) => rect.top)), right: Math.max(...rects.map((rect) => rect.right)), bottom: Math.max(...rects.map((rect) => rect.bottom)) };
        });
        await page.keyboard.press('v');
        await drag(page, { x: area.right + 6, y: area.bottom - 2 }, { x: area.left + 2, y: area.top + 2 });
        expect(await selection(page)).toEqual([]);

        // ノードを残像の上へ動かす。枠は付かず、離しても残像の子にならない
        const first = await source();
        const marks = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('[data-drop-target]')].map((node) => node.textContent ?? ''));
        const seen: string[][] = [];
        await drag(page, await pointOn(page, '終わり'), ghost, async () => void seen.push(await marks()));
        expect(seen).toEqual([[]]);
        expect(await source()).toBe(first);
        // 線を残像の上へ引いても、残像へはつながらない (空いた所で離したときと同じになる)
        await page.keyboard.press('Escape');
        const from = await pointOn(page, '子');
        await page.mouse.click(from.x, from.y);
        const handle = await page.locator('.mdag-editor-handle').last().boundingBox();
        if (handle) await drag(page, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, ghost, async () => void seen.push(await marks()));
        expect(seen.at(-1)).toEqual([]);
        expect(await source()).not.toContain('消える');
    });

    test('直した所も、同じ相手との差分として出る。元に戻す、やり直すでも比べ直す', async ({ page }) => {
        await edit(page);
        const rest = await shown(page);
        const { x, y } = await pointOn(page, '変わらない');
        await page.mouse.dblclick(x, y);
        await page.locator('.mdag-editor-name-input').fill('変わらない 新しい');
        await page.keyboard.press('Enter');
        await page.evaluate(() => (window as unknown as ComboPage).painted());
        const changed = await shown(page);
        expect([...(changed ?? [])].sort()).toEqual(['changed 変わらない 新しい', ...(rest ?? [])].sort());
        expect(await page.locator('.mdag-node[data-selected] .mdag-diff-ins').innerText()).toBe(' 新しい');
        await page.evaluate(() => (window as unknown as ComboPage).editor.undo());
        expect(await shown(page)).toEqual(rest);
        await page.evaluate(() => (window as unknown as ComboPage).editor.redo());
        expect(await shown(page)).toEqual(changed);
        // 枝を足すと、足した枝も差分になる。消すと残像になる
        await page.keyboard.press('Escape');
        const last = await pointOn(page, '終わり');
        await page.mouse.click(last.x, last.y);
        await page.keyboard.press('Delete');
        expect(await shown(page)).toContain('removed 終わり');
        expect(await page.evaluate(() => (window as unknown as ComboPage).ghostOf('終わり').dataset.diff)).toBe('removed');
    });
});

// 印の置き場所が、下のノードと線に合っているか。図の座標でのずれ (px)。光りは、配置に使う丸めた大きさに合わせてあるので 1px までずれる
const CLOSE: Record<string, number> = { 色: 0.6, 光り: 1, 線: 0.6 };
const gaps = (page: Page): Promise<Record<string, number>> =>
    page.evaluate(() => {
        const { nodeOf } = window as unknown as ComboPage;
        const apart = (a: DOMRect, b: DOMRect): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
        const rectOf = (selector: string): DOMRect => (document.querySelector(selector) as Element).getBoundingClientRect();
        const box = (name: string): DOMRect => (nodeOf(name).querySelector('.mdag-box') as Element).getBoundingClientRect();
        const start = (path: SVGPathElement): DOMPoint => path.getPointAtLength(0).matrixTransform(path.getScreenCTM() as DOMMatrix);
        const flow = document.querySelector<SVGPathElement>('path.mdag-diff-line[data-line="flow"]') as SVGPathElement;
        const own = document.querySelector<SVGPathElement>(`.mdag-edge[data-key="${flow.dataset.key ?? ''}"]`) ?? [...document.querySelectorAll<SVGPathElement>('.mdag-edge')].find((path) => path.getAttribute('d') === flow.getAttribute('d'));
        const [from, to] = [start(flow), start(own as SVGPathElement)];
        const k = (own as SVGPathElement).getScreenCTM()?.a ?? 1;
        return {
            // 小さく縮める操作の間は、文字の代わりの絵に替わり、重ねる色を隠す
            色: document.querySelector('.markdag[data-lod]') ? (rectOf('.mdag-diff-pulse').width === 0 ? 0 : 99) : apart(rectOf('.mdag-diff-pulse[data-pulse="node"]'), box('足す')) / k,
            光り: apart(rectOf('.mdag-diff-glow'), box('動く 項目')) / k,
            線: Math.max(Math.abs(from.x - to.x), Math.abs(from.y - to.y)) / k,
        };
    });

test.describe('全体表示と移動、パンとズーム、重ね置き', () => {
    test('focusNode と ensureVisible は、差分のない図と同じ所へ動く', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const target = window as unknown as ComboPage;
                const places = [undefined, before].map((from) => {
                    const { view } = target.lab.draw(after as string, from === undefined ? {} : { diffFrom: from });
                    const area = (document.querySelector('.mdag-viewport') as Element).getBoundingClientRect();
                    const at = (name: string): number[] => {
                        const rect = (target.nodeOf(name).querySelector('.mdag-box') as Element).getBoundingClientRect();
                        return [rect.x - area.x, rect.y - area.y].map(Math.round);
                    };
                    view.focusNode(target.idOf('足す'), 1.5);
                    const focused = [...at('足す'), view.getTransform().k];
                    view.setTransform({ x: 10, y: area.height + 200, k: 1 });
                    view.ensureVisible(target.idOf('終わり'), 30);
                    const rect = (target.nodeOf('終わり').querySelector('.mdag-box') as Element).getBoundingClientRect();
                    return { focused, bottom: Math.round(area.bottom - rect.bottom) };
                });
                return { places, ghosts: document.querySelectorAll('.mdag-diff-ghost').length };
            },
            [BEFORE, AFTER],
        );
        expect(found.places[1]).toEqual(found.places[0]);
        expect(found.ghosts).toBe(3);
    });

    test('残像の番号 (負の番号) を渡しても、番号を受け取る操作は何もしない', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const target = window as unknown as ComboPage;
                const seen: string[] = [];
                const diagram = target.lab.draw(after as string, {
                    diffFrom: before,
                    onTransform: () => void seen.push('onTransform'),
                    onFoldChange: () => void seen.push('onFoldChange'),
                });
                const { view } = diagram;
                const ghosts = [...(diagram.getDiff()?.removed.map(({ baseId }) => -baseId) ?? []), ...(diagram.getDiff()?.nodes.flatMap(({ move, baseId }) => (move && baseId !== null ? [-baseId] : [])) ?? [])];
                const state = (): string => JSON.stringify([view.getTransform(), view.getFolded(), diagram.source, document.querySelectorAll('[data-selected], [data-drop-target]').length]);
                const start = state();
                const wrong: string[] = [];
                const overlay = document.createElement('div');
                const acts: Record<string, (id: number) => unknown> = {
                    focusNode: (id) => view.focusNode(id, 1.5),
                    ensureVisible: (id) => view.ensureVisible(id, 5000),
                    revealNode: (id) => view.revealNode(id),
                    setFolded: (id) => view.setFolded([id]),
                    setSelection: (id) => view.setSelection([id]),
                    setDropTarget: (id) => view.setDropTarget(id),
                    selectEdge: (id) => (view.selectEdge(`tree:1>${id}`), document.querySelectorAll('.mdag-edge[data-selected]').length > 0 ? '選んだ' : undefined),
                    toggleTasks: (id) => diagram.toggleTasks([id]) && 'true',
                    nodeRects: (id) => (view.nodeRects([id]).size > 0 ? '矩形' : undefined),
                    foldOffset: (id) => view.foldOffset(id) ?? undefined,
                    nodeDirection: (id) => (view.nodeDirection(id) === 'LR' ? undefined : view.nodeDirection(id)),
                    attachOverlay: (id) => {
                        const detach = view.attachOverlay(overlay, { target: { node: id }, place: 'cover' });
                        const isPlaced = !overlay.hidden;
                        detach();
                        return isPlaced ? '置いた' : undefined;
                    },
                };
                seen.length = 0;
                for (const id of [...ghosts, 0, 999, 1.5]) {
                    for (const [name, act] of Object.entries(acts)) {
                        const result = act(id);
                        if (result || state() !== start || seen.length > 0) wrong.push(`${name}(${id}) ${String(result)} ${seen.splice(0).join()}`);
                        view.setTransform(JSON.parse(start)[0]);
                        seen.length = 0;
                    }
                }
                return { wrong, ghosts: ghosts.length };
            },
            [`${BEFORE}`.replace('markdag:', 'markdag:\n    direction: TB'), `${AFTER}`.replace('markdag:', 'markdag:\n    direction: TB')],
        );
        expect(found.wrong).toEqual([]);
        expect(found.ghosts).toBe(3);
    });

    test('ホイールでパンとズームをしても、印と線がノードからずれない。表示位置は既読のあとも残る', async ({ page }) => {
        await draw(page);
        const transform = (): Promise<string> => page.evaluate(() => JSON.stringify((window as unknown as ComboPage).diagram.view.getTransform()));
        const first = await transform();
        const check = async (): Promise<void> => {
            await page.evaluate(() => (window as unknown as ComboPage).painted());
            for (const [name, gap] of Object.entries(await gaps(page))) expect(gap, name).toBeLessThan(CLOSE[name] ?? 0);
        };
        await check();
        const { x, y } = await pointOn(page, '受け手');
        await page.mouse.move(x, y);
        await page.mouse.wheel(40, 60);
        await check();
        await page.keyboard.down('Control');
        for (const delta of [-60, -60, 120, 120]) {
            await page.mouse.wheel(0, delta);
            await check();
        }
        await page.keyboard.up('Control');
        await page.waitForTimeout(400);
        await check();
        const moved = await transform();
        expect(moved).not.toBe(first);
        await page.evaluate(() => (window as unknown as ComboPage).diagram.clearDiff(30));
        await page.waitForTimeout(100);
        expect(await transform()).toBe(moved);
    });

    test('重ね置きは、残像で場所のずれたノードと枠に付いていき、既読のあとの場所にも付いていく', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as ComboPage;
                const read = async (from: string | undefined): Promise<string[][]> => {
                    const diagram = target.lab.draw(after as string, from === undefined ? {} : { diffFrom: from });
                    const anchors = [
                        { target: { node: target.idOf('終わり') }, place: 'right' as const },
                        { target: { nodes: [target.idOf('足す'), target.idOf('終わり')] }, place: 'cover' as const },
                        { target: { group: 'fe' }, place: 'label' as const },
                    ];
                    const elements = anchors.map((anchor) => {
                        const element = document.createElement('div');
                        element.style.cssText = 'width: 20px; height: 10px; box-sizing: border-box';
                        diagram.view.attachOverlay(element, anchor);
                        return element;
                    });
                    const offsets = (): string[] => {
                        const [own, other] = ['終わり', '足す'].map((name) => (target.nodeOf(name).querySelector('.mdag-box') as Element).getBoundingClientRect()) as [DOMRect, DOMRect];
                        const frame = (document.querySelector('.mdag-frame[data-group="fe"]') as Element).getBoundingClientRect();
                        const round = (...values: number[]): string => values.map(Math.round).join(' ');
                        const [beside, around, label] = elements.map((element) => element.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
                        return [
                            `${elements.map((element) => element.hidden)}`,
                            round(beside.x - own.right, beside.y - own.y),
                            round(around.x - Math.min(own.x, other.x), around.y - Math.min(own.y, other.y), around.right - Math.max(own.right, other.right), around.bottom - Math.max(own.bottom, other.bottom)),
                            round(label.x - frame.x, label.y - frame.y),
                        ];
                    };
                    const y = (): number => new DOMMatrix(target.nodeOf('終わり').style.transform).f;
                    const [shown, at] = [offsets(), y()];
                    await diagram.clearDiff(5);
                    return [shown, offsets(), [String(Math.round(at - y()))]];
                };
                return { plain: await read(undefined), diff: await read(before) };
            },
            [BEFORE, AFTER].map((source) => source.replace('label: 表,', 'label: 表, boundary: true,')),
        );
        expect(found.diff.slice(0, 2)).toEqual(found.plain.slice(0, 2));
        // 残像の分だけ、ノードの場所は本当にずれている
        expect(found.plain[2]).toEqual(['0']);
        expect(found.diff[2]).not.toEqual(['0']);
    });
});

test.describe('遅れて届く画像', () => {
    const OLD = doc('- 絵 前の\n- 足す前\n- 消える\n- 動く 項目 $e\n- 受け手 $d\n- 終わり\n');
    const NEW = doc('- 絵 後の ![図](/e2e/combo-late.svg)\n- 足す前\n- 受け手 $d\n    - 動く 項目 $e\n- 足す ![図](/e2e/combo-late.svg)\n- 終わり\n');
    const hold = async (page: Page): Promise<() => void> => {
        let release = (): void => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        await page.route('**/e2e/combo-late.svg', async (route) => {
            await held;
            await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="70"/>' });
        });
        return release;
    };
    const heightOf = (page: Page, name: string): Promise<number> => page.evaluate((name) => ((window as unknown as ComboPage).nodeOf(name).querySelector('.mdag-box') as HTMLElement).offsetHeight, name);
    const places = (page: Page): Promise<string[]> =>
        page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map((node) => `${node.dataset.id} ${node.style.transform} ${(node.querySelector('.mdag-box') as HTMLElement).offsetHeight}`));

    test('差分を出している間に届いたら、1 回の配置で、残像も印も新しい場所に合う', async ({ page }) => {
        const release = await hold(page);
        await draw(page, OLD, NEW);
        expect(await heightOf(page, '足す')).toBeLessThan(60);
        await page.evaluate(() => void ((window as unknown as ComboPage).lab.log.length = 0));
        release();
        await expect.poll(() => heightOf(page, '足す')).toBeGreaterThan(70);
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => (window as unknown as ComboPage).lab.log.filter((line) => line === 'layout').length)).toBe(1);
        for (const [name, gap] of Object.entries(await gaps(page))) expect(gap, name).toBeLessThan(CLOSE[name] ?? 0);
        const boxes = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.mdag-node:not(.mdag-diff-copy, [data-id="1"]) .mdag-box')].map((box) => box.getBoundingClientRect()).filter((rect) => rect.width > 0).map(({ x, y, right, bottom }) => ({ x, y, right, bottom })));
        for (const [index, a] of boxes.entries()) for (const b of boxes.slice(index + 1)) expect(a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y).toBe(true);
    });

    test('薄れている間に届いても、薄れ続けて、差分のない図と同じ場所に落ち着く', async ({ page }) => {
        const release = await hold(page);
        await draw(page, OLD, NEW);
        await page.evaluate(() => {
            const target = window as unknown as ComboPage & { cleared: boolean };
            target.cleared = false;
            void target.diagram.clearDiff(900).then(() => (target.cleared = true));
        });
        release();
        await expect.poll(() => heightOf(page, '足す')).toBeGreaterThan(70);
        expect(await page.evaluate(() => (window as unknown as { cleared: boolean }).cleared)).toBe(false);
        await expect.poll(() => page.evaluate(() => (window as unknown as { cleared: boolean }).cleared)).toBe(true);
        const got = await places(page);
        await page.evaluate((after) => void (window as unknown as ComboPage).lab.draw(after), NEW);
        await expect.poll(() => heightOf(page, '足す')).toBeGreaterThan(70);
        await expect.poll(() => places(page)).toEqual(got);
    });
});

test('アプリのフックを呼ぶ回数は、差分のあるなしで変わらない。既読、選択、検索では decorateNode を呼ばない', async ({ page }) => {
    const found = await page.evaluate(
        async ([before, after]) => {
            const target = window as unknown as ComboPage;
            const run = async (from: string | undefined): Promise<Record<string, string>> => {
                const calls: string[] = [];
                const counts: Record<string, string> = {};
                const step = async (name: string, act: () => unknown): Promise<void> => {
                    calls.length = 0;
                    await act();
                    await target.lab.sleep(20);
                    counts[name] = [...new Set(calls)].sort().map((call) => `${call} ${calls.filter((other) => other === call).length}`).join(', ');
                };
                let diagram!: MarkdagDiagram;
                const options = from === undefined ? {} : { diffFrom: from };
                await step('描く', () => {
                    diagram = target.lab.draw(after as string, {
                        ...options,
                        hooks: { decorateNode: ({ node }) => (calls.push(`decorateNode#${node.id}`), { badge: 'x', className: 'own' }) },
                        onFoldChange: () => calls.push('onFoldChange'),
                    });
                    diagram.view.addHooks({ onSelectEdge: () => void calls.push('onSelectEdge'), onSelectGroup: () => void calls.push('onSelectGroup'), onDetailsShow: () => void calls.push('onDetailsShow'), onDetailsHide: () => void calls.push('onDetailsHide') });
                });
                const { view } = diagram;
                await step('線を選ぶ', () => view.selectEdge(`depends:${target.idOf('変わらない')}>${target.idOf('受け手')}`));
                await step('グループを選ぶ', () => view.selectGroup('be'));
                await step('外す', () => view.selectGroup(null));
                await step('閉じる', () => view.setFolded([target.idOf('変わらない')]));
                await step('開く', () => view.setFolded([]));
                await step('見せ方', () => view.setOptions({ details: 'always' }));
                await step('検索', () => {
                    const search = target.lab.core.attachSearch(view);
                    search.open();
                    const input = document.querySelector<HTMLInputElement>('.mdag-search-input') as HTMLInputElement;
                    input.value = '足す';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    search.destroy();
                });
                await step('更新', () => diagram.update(`${after}- もう 1 つ\n`, options));
                await step('既読', () => diagram.clearDiff(10));
                await step('更新 (差分なし)', () => diagram.update(after as string));
                return counts;
            };
            return { plain: await run(undefined), diff: await run(before) };
        },
        [BEFORE, AFTER],
    );
    expect(found.diff).toEqual(found.plain);
    const each = Array.from({ length: 9 }, (_, index) => `decorateNode#${index + 1} 1`);
    expect(found.diff['描く']).toBe(each.sort().join(', '));
    expect(found.diff['更新']).toBe([...each, 'decorateNode#10 1'].sort().join(', '));
    for (const name of ['線を選ぶ', 'グループを選ぶ', '外す', '閉じる', '開く', '見せ方', '検索', '既読']) expect(found.diff[name], name).not.toContain('decorateNode');
});

test('見る人の操作で外へ届く知らせと、外から読める値に、残像の番号と、残像へ入る線が混ざらない', async ({ page }) => {
    const framed = (source: string): string => source.replace('fe: { label: 表', 'fe: { boundary: true, label: 表');
    await draw(page, framed(BEFORE), framed(AFTER));
    type ToldPage = ComboPage & { told: Array<{ name: string; ids: number[] }> };
    await page.evaluate(() => {
        const target = window as unknown as ToldPage;
        target.told = [];
        // 番号の入る欄だけを集める (場所と大きさは負のことがある)
        const idsIn = (value: unknown, name = ''): number[] => {
            if (value instanceof Event || value instanceof Node) return [];
            if (value instanceof Map) return [...value.keys(), ...[...value.values()].flatMap((item) => idsIn(item, name))].filter((id) => typeof id === 'number');
            // 線の端の source と target には、番号のほかに、場所の組 (配列) もある
            if (Array.isArray(value)) return value.flatMap((item) => idsIn(item, name === 'folded' ? name : ''));
            if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([key, item]) => (key === 'gaps' ? [] : idsIn(item, key)));
            return typeof value === 'number' && ['id', 'parent', 'treeParent', 'rootId', 'source', 'target', 'folded'].includes(name) ? [value] : [];
        };
        const NAMES = [
            ...['onNodeClick', 'onNodePointerDown', 'onNodeDoubleClick', 'onToggleTask', 'onTagClick', 'onDetailsShow', 'onDetailsHide', 'onFoldChange', 'onLayout'],
            ...['onSelectEdge', 'onSelectGroup', 'onEdgeClick', 'onFrameClick', 'onFrameDoubleClick', 'onCanvasPointerDown', 'onCanvasClick'],
        ];
        const tell = (name: string) => (...given: unknown[]): void => void target.told.push({ name, ids: idsIn(given, name === 'onFoldChange' ? 'folded' : '') });
        target.diagram.view.addHooks(Object.fromEntries(NAMES.map((name) => [name, tell(name)])));
    });
    const told = (): Promise<ToldPage['told']> => page.evaluate(() => (window as unknown as ToldPage).told.splice(0));
    const pressAll = async (selector: string): Promise<number> => {
        // 押すと線や丸の要素が替わるので、場所は先に全部測る
        const points = await page.evaluate(
            (selector) =>
                [...document.querySelectorAll(selector)].map((element) => {
                    if (element instanceof SVGGeometryElement && element.localName === 'path') {
                        const { x, y } = element.getPointAtLength(element.getTotalLength() / 2).matrixTransform(element.getScreenCTM() as DOMMatrix);
                        return { x, y };
                    }
                    const { x, y, width, height } = element.getBoundingClientRect();
                    return { x: x + Math.min(6, width / 2), y: y + height / 2 };
                }),
            selector,
        );
        for (const { x, y } of points) await page.mouse.click(x, y);
        return points.length;
    };

    // 残像は押せない。押しても、何もない所を押したのと同じになる
    expect(await pressAll('.mdag-diff-ghost .mdag-content')).toBe(3);
    const onGhosts = await told();
    expect([...new Set(onGhosts.map(({ name }) => name))].sort()).toEqual(['onCanvasClick', 'onCanvasPointerDown']);
    expect(onGhosts.flatMap(({ ids }) => ids)).toEqual([]);

    expect(await pressAll('.mdag-diff-line:not([data-line="flow"])')).toBeGreaterThan(3);
    await pressAll('.mdag-nodes > .mdag-node .mdag-content');
    await pressAll('.mdag-edge');
    await pressAll('.mdag-frame-label');
    await pressAll('.mdag-fold');
    const all = await told();
    expect([...new Set(all.map(({ name }) => name))]).toEqual(expect.arrayContaining(['onNodePointerDown', 'onNodeClick', 'onEdgeClick', 'onSelectEdge', 'onFrameClick', 'onSelectGroup', 'onFoldChange', 'onLayout']));

    const found = await page.evaluate(() => {
        const { view } = (window as unknown as ToldPage).diagram;
        const { parsed, model } = view.getDocument() as NonNullable<ReturnType<typeof view.getDocument>>;
        const own = parsed.nodes.map(({ id }) => id);
        const read = {
            ノード: parsed.nodes.flatMap(({ id, parent }) => [id, parent ?? id]),
            関係: model.relations.flatMap(({ source, target }) => [source, target]),
            グループ: [...model.groupsOf.keys()],
            開閉: view.getFolded(),
            場所: [...view.nodeRects().keys()],
            枠: view.siblingFrames().flatMap(({ roots }) => roots),
        };
        return { own, wrong: Object.entries(read).filter(([, ids]) => ids.some((id) => !own.includes(id))), folded: read.開閉.length };
    });
    expect(all.filter(({ ids }) => ids.some((id) => !found.own.includes(id)))).toEqual([]);
    expect(found.wrong).toEqual([]);
    expect(found.folded).toBeGreaterThan(0);
});
