// 枝の開閉と操作の解釈の切り替えのあとの、線、合流の丸、ノードの要素の並びと太さ。同じ開閉の状態で 1 回で描いた図と同じになること、
// 残る要素を動かさないこと、消えた線の太さが次に出たときに残らないことを、ビルドした配布物で確かめる (先に npm run build)
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import { openLab, requireDist, type LabWindow } from './teardown-probe';

interface OrderWindow extends LabWindow {
    main: MarkdagDiagram;
    // 図の要素 (線の層、枠の層、開閉の円、見えているノード) を、上から順に文字にする
    pictureOf(root: Element): string[];
    // 同じ開閉の状態の図を 1 回で描いて、その要素を文字にする
    freshOf(options: RenderOptions): string[];
}

// 合流、×N、交差する線、枠、枝を閉じると端の替わる線のある文書。A を閉じると、A1→B3、C→D1、A→B3 の順が A→B3、C→D1 に替わる。
// ノードの行の終わりに印を足すと、初めから閉じた図になる
const docWith = (edgeHighlight: boolean, direction = 'LR'): string => `---
markdag:
    direction: ${direction}
    edgeHighlight: ${edgeHighlight}
    relations:
        depends:
            - A/A1 --> B/B3
            - C --> D/D1
            - A --> B/B3
            - A/A2 --> B/B3
            - D/D2 --> A/A3
            - B/B1 --> D/D1
        join:
            - A/A1 & B/B1 --> C/C1
            - C/* --> D
    groups:
        g1:
            label: 一つ目の枠
            boundary: true
---

# 計画

## A %g1
- A1
    - A11
    - A12
- A2
- A3

## B
- B1
    - B11
- B2
- B3

## C %g1
- C1
- C2

## D
- D1
- D2
`;

test.beforeAll(requireDist);

// first は、図を初めに描く文書 (書かなければ source)。開閉のほかは source と同じもの
const open = async (page: Page, source: string, options: RenderOptions = {}, first = source): Promise<void> => {
    await openLab(page);
    await page.evaluate(
        ({ source, options, first }) => {
            const target = window as unknown as OrderWindow;
            const { lab } = target;
            const host = lab.host({ style: 'height: 520px' });
            const other = document.createElement('div');
            other.style.height = '520px';
            document.body.append(other);
            const describe = (element: Element): string => {
                const { attributes, style } = element as SVGElement;
                // 矢じりの定義の番号は図ごとに違う。空の style と class は、ないのと同じ
                const pairs = [...attributes].filter(({ name, value }) => !['marker-end', 'style'].includes(name) && !(name === 'class' && value === '')).map(({ name, value }) => `${name}=${value}`);
                const own = element.tagName === 'text' ? element.textContent : '';
                return [element.tagName, ...pairs.sort(), style.cssText === '' ? '' : `{${style.cssText.replace(/\s*marker-end:[^;]*;/, '')}}`, element.hasAttribute('marker-end') ? '矢じり' : '', own].filter(Boolean).join(' ');
            };
            target.pictureOf = (root) => {
                const shown = [...root.querySelectorAll<HTMLElement>('.mdag-node')].filter((node) => node.style.display !== 'none');
                // まとまった線が 1 本に戻ると、×N の要素は空の文字で残る (画面には出ない)
                const layers = ['.mdag-frames', '.mdag-edges', '.mdag-controls'].flatMap((layer) => [...root.querySelector(layer)!.children]).filter((element) => element.tagName !== 'marker' && !(element.tagName === 'text' && element.textContent === ''));
                return [...layers, ...shown].map(describe);
            };
            target.freshOf = (extra) => {
                const { view } = target.main;
                const folded = new Set(view.getFolded());
                const lines = source.split('\n');
                for (const node of view.getDocument()!.parsed.nodes) {
                    // 印は、行の終わりのグループの前に書く
                    if (folded.has(node.id)) lines[node.lines!.start] = lines[node.lines!.start]!.replace(/( %g1)?$/, ' <!-- markdag: fold -->$1');
                }
                const fresh = lab.core.render(other, lines.join('\n'), { animate: false, ...options, ...extra });
                const picture = target.pictureOf(other);
                if (fresh.diagnostics.length > 0) throw new Error(fresh.diagnostics.map(({ message }) => message).join());
                if (String(fresh.view.getFolded()) !== String([...folded])) throw new Error(`閉じ方が違う ${fresh.view.getFolded().join()} ${[...folded].join()}`);
                fresh.destroy();
                return picture;
            };
            target.main = lab.core.render(host, first, { animate: false, ...options });
            // 枠の名前は描いた文字の幅でずらす。webkit では測る幅が倍率で少し変わるので、1 回で描く図が初めに置くときと同じ等倍にそろえる
            target.main.view.setTransform({ x: 0, y: 260, k: 1 });
        },
        { source, options, first },
    );
};

const idOf = (page: Page, name: string): Promise<number> => page.evaluate((name) => (window as unknown as OrderWindow).main.view.getDocument()!.parsed.nodes.find((node) => node.refText === name)!.id, name);
const setFolded = (page: Page, ids: number[]): Promise<void> => page.evaluate((ids) => (window as unknown as OrderWindow).main.view.setFolded(ids), ids);

for (const [title, edgeHighlight, direction] of [
    ['線の帯がある図', true, 'LR'],
    ['線の帯がない図 (edgeHighlight: false)', false, 'LR'],
    ['上から下の図', true, 'TB'],
] as const) {
    test(`${title}: 枝の開閉と操作の解釈の切り替えを 40 通りの順で行っても、そのたびに 1 回で描いた図と同じ`, async ({ page }) => {
        // 初めは A と B を閉じておく (中のノードの要素は、C と D のものよりあとに作られる)
        const source = docWith(edgeHighlight, direction);
        await open(page, source, {}, source.replace('## A', '## A <!-- markdag: fold -->').replace('## B', '## B <!-- markdag: fold -->'));
        const seen = await page.evaluate(() => {
            const target = window as unknown as OrderWindow;
            const { view } = target.main;
            const branches = view.getDocument()!.parsed.nodes.filter((node, _index, nodes) => node.parent !== null && nodes.some((child) => child.parent === node.id));
            // 決まった順に出る乱数
            let seed = 20261226;
            const random = (limit: number): number => {
                seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
                return Math.floor((seed / 2 ** 32) * limit);
            };
            const wrong: string[] = [];
            let compared = 0;
            let interaction: 'view' | 'edit' = 'view';
            const states = new Set<string>();
            for (let course = 0; course < 40; course++) {
                view.setFolded([]);
                const steps: string[] = [];
                for (let turn = 0; turn < 5; turn++) {
                    if (random(4) === 0) {
                        interaction = interaction === 'view' ? 'edit' : 'view';
                        view.setOptions({ interaction });
                        steps.push(interaction);
                    } else {
                        const branch = branches[random(branches.length)]!;
                        const folded = new Set(view.getFolded());
                        if (!folded.delete(branch.id)) folded.add(branch.id);
                        view.setFolded(folded);
                        steps.push(`${folded.has(branch.id) ? '閉' : '開'}${branch.refText}`);
                    }
                    states.add(`${interaction} ${view.getFolded().join()}`);
                    const now = target.pictureOf(document.querySelector('#host')!);
                    const fresh = target.freshOf({ interaction });
                    compared += 1;
                    if (now.join('\n') === fresh.join('\n')) continue;
                    const at = fresh.findIndex((line, index) => line !== now[index]);
                    wrong.push(`${steps.join(' ')}: ${at} 番目 (今 ${now.length}、1 回 ${fresh.length})\n  今 ${now[at]?.slice(0, 160)}\n  1 回 ${fresh[at]?.slice(0, 160)}`);
                }
            }
            return { wrong: wrong.slice(0, 5), count: wrong.length, compared, states: states.size };
        });
        expect(seen.wrong).toEqual([]);
        expect(seen).toMatchObject({ count: 0, compared: 200 });
        expect(seen.states).toBeGreaterThan(20);
    });
}

test('動きを付けて開閉しても、動き終えたら 1 回で描いた図と同じ', async ({ page }) => {
    await open(page, docWith(true), { animate: true });
    const [a, b, c] = await Promise.all(['A', 'B', 'C'].map((name) => idOf(page, name)));
    for (const ids of [[a!], [a!, b!], [b!], [], [c!], []]) {
        await setFolded(page, ids);
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const target = window as unknown as OrderWindow;
                    return target.pictureOf(document.querySelector('#host')!).join('\n') === target.freshOf({}).join('\n');
                }),
            )
            .toBe(true);
    }
});

test('合流の丸は、枝を閉じて開き直しても、線と縁取りに欠けない', async ({ page }) => {
    await open(page, docWith(true));
    // 丸の中の画素のうち、丸の色でないものの数
    const missing = async (): Promise<{ inside: number; other: number }> => {
        await page.mouse.move(5, 515);
        const dot = await page.evaluate(() => {
            const point = document.querySelector('#host .mdag-aggregate-point')!;
            const { x, y, width, height } = point.getBoundingClientRect();
            return { x: x + width / 2, y: y + height / 2, r: width / 2, color: getComputedStyle(point).fill };
        });
        const size = 40;
        const shot = await page.screenshot({ clip: { x: dot.x - size, y: dot.y - size, width: size * 2, height: size * 2 } });
        return page.evaluate(
            async ({ data, dot, size }) => {
                const image = new Image();
                image.src = `data:image/png;base64,${data}`;
                await image.decode();
                const canvas = document.createElement('canvas');
                canvas.width = image.width;
                canvas.height = image.height;
                const context = canvas.getContext('2d')!;
                context.drawImage(image, 0, 0);
                const pixels = context.getImageData(0, 0, image.width, image.height).data;
                const [red = 0, green = 0, blue = 0] = dot.color.match(/\d+/g)!.map(Number);
                const scale = image.width / (size * 2);
                let inside = 0;
                let other = 0;
                for (let y = 0; y < image.height; y++) {
                    for (let x = 0; x < image.width; x++) {
                        if (Math.hypot(x + 0.5 - size * scale, y + 0.5 - size * scale) > (dot.r - 1.5) * scale) continue;
                        inside += 1;
                        const at = (y * image.width + x) * 4;
                        if (Math.abs(pixels[at]! - red) + Math.abs(pixels[at + 1]! - green) + Math.abs(pixels[at + 2]! - blue) > 60) other += 1;
                    }
                }
                return { inside, other };
            },
            { data: shot.toString('base64'), dot, size },
        );
    };
    // 図の全部が見える所から、丸を大きく見る
    await page.evaluate(() => {
        const { view } = (window as unknown as OrderWindow).main;
        view.fit();
        const { x, y } = document.querySelector('#host .mdag-aggregate-point')!.getBoundingClientRect();
        view.zoomBy(6 / view.getTransform().k, { x, y });
    });
    const before = await missing();
    expect(before.inside).toBeGreaterThan(200);
    expect(before.other).toBe(0);
    const a = await idOf(page, 'A');
    for (let turn = 0; turn < 2; turn++) {
        await setFolded(page, [a]);
        await setFolded(page, []);
    }
    expect(await missing()).toEqual(before);
});

test('残る要素は動かさない。ノードはいつも、線は残った線どうしの順が変わらない開閉で', async ({ page }) => {
    await open(page, docWith(true));
    const [a, b, c, d, b1] = await Promise.all(['A', 'B', 'C', 'D', 'B1'].map((name) => idOf(page, name)));
    const seen = await page.evaluate(
        ({ turns }) => {
            const { main } = window as unknown as OrderWindow;
            const host = document.querySelector('#host')!;
            const [nodes, edges] = [host.querySelector('.mdag-nodes')!, host.querySelector('.mdag-edges')!];
            const observer = new MutationObserver(() => undefined);
            observer.observe(nodes, { childList: true });
            observer.observe(edges, { childList: true });
            return turns.map(({ ids, line }) => {
                observer.takeRecords();
                const before = new Set([...nodes.children, ...edges.querySelectorAll('[data-key]')]);
                main.view.setFolded(ids);
                const records = observer.takeRecords();
                const after = new Set([...nodes.children, ...edges.querySelectorAll('[data-key]')]);
                // 前にもあとにもある要素が、外されたか差し込まれた
                const moved = records.flatMap(({ target, addedNodes, removedNodes }) => [...addedNodes, ...removedNodes].filter((node) => before.has(node as Element) && after.has(node as Element)).map(() => (target === nodes ? 'ノード' : '線')));
                return { nodes: moved.includes('ノード'), edges: line && moved.includes('線') };
            });
        },
        {
            turns: [
                // A の線は B の線の前にも後ろにも残る。順が変わらない開閉
                { ids: [d!], line: true },
                { ids: [], line: true },
                { ids: [b1!], line: true },
                { ids: [b!, b1!], line: false },
                { ids: [b1!], line: false },
                { ids: [], line: true },
                // A を閉じると、残った線どうしの順が変わる
                { ids: [a!], line: false },
                { ids: [a!, c!], line: false },
                { ids: [c!], line: false },
                { ids: [], line: false },
            ],
        },
    );
    expect(seen).toEqual(seen.map(() => ({ nodes: false, edges: false })));
});

// ノードに HTML で書いた要素には、ページに入った順で結果の決まるものがある (同じ name のラジオボタンと details、autofocus、カスタム要素)
const block = (name: string, html: string): string => `- ${name}\n\n  ${html}\n`;
const HEAD = '---\nmarkdag: {}\n---\n\n# 計画\n\n';

test('選んだラジオボタンは、別のノードの名前を変えて差し替えても、枝を開いて前にノードが入っても、選んだまま', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate(
        ({ head, plans }) => {
            const { lab } = window as unknown as LabWindow;
            // 描いたノードの番号と、選んでいる値
            const picked = (): string =>
                [
                    [...document.querySelectorAll<HTMLElement>('#host .mdag-node')].map(({ dataset }) => dataset.id).join(''),
                    ...[...document.querySelectorAll<HTMLInputElement>('#host input')].flatMap(({ checked, value }) => (checked ? [value] : [])),
                ].join(' ');
            return plans.map(({ body, pick, rename }) => {
                // 案の前に枝を置き、差し替える前に閉じておく。差し替えたあとは、開くまで子の要素が作られない
                const source = `${head}- 枝\n    - 子\n${body}`;
                const diagram = lab.core.render(lab.host({ style: 'height: 500px' }), source, { animate: false });
                const initial = picked();
                document.querySelector<HTMLInputElement>(`#host input[value="${pick}"]`)!.click();
                const chosen = picked();
                diagram.view.setFolded([2]);
                diagram.update(source.replace(rename, `${rename} 新しい`));
                const renamed = picked();
                diagram.view.setFolded([]);
                return [initial, chosen, renamed, picked()].join(' → ');
            });
        },
        {
            head: HEAD,
            plans: ['A', 'B', 'C'].flatMap((given) =>
                ['A', 'B', 'C'].flatMap((pick) =>
                    ['A', 'B', 'C'].filter((rename) => rename !== pick).map((rename) => ({ body: ['A', 'B', 'C'].map((value) => block(`案${value}`, `<input type="radio" name="plan" value="${value}"${value === given ? ' checked' : ''}>`)).join(''), pick, rename: `案${rename}`, given })),
                ),
            ),
        },
    );
    // 選んだものより後ろにある、初めから選ばれている案の名前を変えると、その案が選び直される (要素を作り直し、文書の順に入れるため。前から同じ)
    const wanted = ['A', 'B', 'C'].flatMap((given) =>
        ['A', 'B', 'C'].flatMap((pick) =>
            ['A', 'B', 'C']
                .filter((rename) => rename !== pick)
                .map((rename) => {
                    const last = rename === given && given > pick ? given : pick;
                    return [`123456 ${given}`, `123456 ${pick}`, `12456 ${last}`, `123456 ${last}`].join(' → ');
                }),
        ),
    );
    expect(seen).toEqual(wanted);
});

test('ノードの中の要素は、文書の順にページに入る', async ({ page }) => {
    await openLab(page);
    await page.evaluate(
        ({ source }) => {
            const { lab } = window as unknown as LabWindow;
            const entered: string[] = [];
            (window as unknown as { entered: string[] }).entered = entered;
            // 入った時点で、前のノードがもうページにある
            customElements.define(
                'app-entered',
                class extends HTMLElement {
                    connectedCallback(): void {
                        entered.push(`${this.id} ${[...document.querySelectorAll<HTMLElement>('#host .mdag-node')].map(({ dataset }) => dataset.id).join('')}`);
                    }
                },
            );
            lab.core.render(lab.host({ style: 'height: 500px' }), source, { animate: false });
        },
        {
            source:
                HEAD +
                block('一', '<details name="g" id="d1" open><summary>a</summary>x</details>') +
                block('二', '<details name="g" id="d2" open><summary>b</summary>x</details>') +
                block('三', '<input id="f1" autofocus>') +
                block('四', '<input id="f2" autofocus>') +
                block('五', '<app-entered id="e1"></app-entered>') +
                block('六', '<app-entered id="e2"></app-entered>') +
                block('七', '<input type="radio" name="r" id="r1" checked>') +
                block('八', '<input type="radio" name="r" id="r2" checked>'),
        },
    );
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('f1');
    const seen = await page.evaluate(() => ({
        open: [...document.querySelectorAll<HTMLDetailsElement>('#host details')].flatMap(({ id, open }) => (open ? [id] : [])),
        checked: [...document.querySelectorAll<HTMLInputElement>('#host input[type="radio"]')].flatMap(({ id, checked }) => (checked ? [id] : [])),
        entered: (window as unknown as { entered: string[] }).entered,
    }));
    expect(seen).toEqual({ open: ['d1'], checked: ['r2'], entered: ['e1 123456', 'e2 1234567'] });
});

test('decorateNode の中から、前のノードの要素がページにある。そこで文書を替えると、替えた文書を 1 回で描いた図になる', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate((head) => {
        const { lab } = window as unknown as LabWindow;
        const plan = (name: string): string => `${head}- ${name}一\n    - ${name}二\n    - ${name}三\n- ${name}四\n`;
        const ids = (): string => [...document.querySelectorAll<HTMLElement>('#host .mdag-node')].map(({ dataset }) => dataset.id).join('');
        const names = (): string => [...document.querySelectorAll('#host .mdag-content')].map(({ textContent }) => textContent!.trim()).join(' ');
        const page: string[] = [];
        const first = lab.core.render(lab.host({ style: 'height: 500px' }), plan('甲').replace('甲一', '甲一 <!-- markdag: fold -->'), {
            animate: false,
            hooks: { decorateNode: ({ node }) => void page.push(`${node.id}: ${ids()}`) },
        });
        first.view.setFolded([]);
        const replaced = [1, 3, 5].map((at) => {
            let armed = false;
            const diagram: MarkdagDiagram = lab.core.render(lab.host({ style: 'height: 500px' }), plan('甲'), {
                animate: false,
                hooks: {
                    decorateNode: ({ node }) => {
                        if (!armed || node.id !== at) return;
                        armed = false;
                        diagram.update(plan('丙'));
                    },
                },
            });
            armed = true;
            diagram.update(plan('乙'));
            const drawn = names();
            diagram.view.setFolded([2]);
            diagram.view.setFolded([]);
            return [drawn, names()];
        });
        return { page, replaced };
    }, HEAD);
    // 閉じていた枝を開くと、間のノードも文書の順の所に入る
    expect(seen.page).toEqual(['1: ', '2: 1', '5: 12', '3: 125', '4: 1235']);
    const third = '計画 丙一 丙二 丙三 丙四';
    expect(seen.replaced).toEqual([1, 3, 5].map(() => [third, third]));
});

test('ノードの中のカスタム要素が、ページに入ったときに文書を替えると、枝を開いても前の文書のノードが出ない', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate((head) => {
        const { lab } = window as unknown as LabWindow;
        const names = (): string => [...document.querySelectorAll<HTMLElement>('#host .mdag-node')].map((node) => `${node.dataset.id}${node.querySelector('.mdag-content')!.textContent!.trim()}`).join(' ');
        let armed = false;
        let swap = (): void => undefined;
        customElements.define(
            'app-swap',
            class extends HTMLElement {
                connectedCallback(): void {
                    if (!armed) return;
                    armed = false;
                    swap();
                }
            },
        );
        // at は、文書を替える要素を入れるノード
        return [1, 2, 3, 4].map((at) => {
            const old = ['一', '二', '三', '四'].map((name, index) => `- 旧${name}\n${index + 1 === at ? '\n  <app-swap></app-swap>\n' : ''}`).join('');
            const diagram: MarkdagDiagram = lab.core.render(lab.host({ style: 'height: 500px' }), `${head}- 初\n`, { animate: false });
            swap = () => void diagram.update(`${head}- 枝 <!-- markdag: fold -->\n    - 子一\n    - 子二\n- 末\n`);
            armed = true;
            diagram.update(`${head}${old}`);
            const drawn = names();
            diagram.view.setFolded([]);
            return [drawn, names()];
        });
    }, HEAD);
    expect(seen).toEqual([1, 2, 3, 4].map(() => ['1計画 2枝 5末', '1計画 2枝 3子一 4子二 5末']));
});

test('decorateNode の中で文書を替えたあとに飾りを付け直しても、前の飾りが残らない', async ({ page }) => {
    await openLab(page);
    const seen = await page.evaluate((head) => {
        const { lab } = window as unknown as LabWindow;
        const plan = (name: string): string => `${head}- ${name}一\n- ${name}二\n`;
        const read = (): string[] => [...document.querySelectorAll('#host .mdag-node')].map(({ className }) => className);
        let armed = false;
        let turn = '前';
        const diagram: MarkdagDiagram = lab.core.render(lab.host({ style: 'height: 500px' }), plan('甲'), {
            animate: false,
            hooks: {
                decorateNode: ({ node }) => {
                    if (!armed || node.id !== 2) return { className: `${turn}-${node.id}` };
                    armed = false;
                    diagram.update(plan('丙'));
                    return { className: '替わる前の文書' };
                },
            },
        });
        armed = true;
        diagram.update(plan('乙'));
        const drawn = read();
        turn = '後';
        diagram.view.refreshDecorations();
        return { drawn, refreshed: read() };
    }, HEAD);
    const classes = (turn: string): string[] => [1, 2, 3].map((id) => `mdag-node ${turn}-${id}`);
    expect(seen).toEqual({ drawn: classes('前'), refreshed: classes('後') });
});

test('カーソルを乗せた線を、折りたたみ、update、操作の解釈の切り替えで消してから出すと、ふつうの太さ', async ({ page }) => {
    // 帯は GUI 編集の解釈の間だけある (切り替えで帯だけが消える場合を見るため)
    await open(page, docWith(false), { interaction: 'edit' });
    const a = await idOf(page, 'A');
    const source = docWith(false);
    const thick = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll<SVGElement>('#host .mdag-edge')].filter((line) => Number.parseFloat(line.style.strokeWidth) === 3).map((line) => line.dataset.key!));
    const act = {
        ふつうの線を折りたたむ: { key: 'tree', hide: () => setFolded(page, [a]), show: () => setFolded(page, []) },
        関係の線を折りたたむ: { key: 'depends', hide: () => setFolded(page, [a]), show: () => setFolded(page, []) },
        合流の線を折りたたむ: { key: 'aggregate', hide: async () => setFolded(page, [await idOf(page, 'D'), 1]), show: () => setFolded(page, []) },
        update: {
            key: 'depends',
            hide: () => page.evaluate((next) => void (window as unknown as OrderWindow).main.update(next), source.replace(/ {8}depends:[\s\S]*? {8}join:/, '        join:')),
            show: () => page.evaluate((next) => void (window as unknown as OrderWindow).main.update(next), source),
        },
        操作の解釈の切り替え: {
            key: 'tree',
            hide: () => page.evaluate(() => (window as unknown as OrderWindow).main.view.setOptions({ interaction: 'view' })),
            show: () => page.evaluate(() => (window as unknown as OrderWindow).main.view.setOptions({ interaction: 'edit' })),
        },
    };
    for (const [name, { key, hide, show }] of Object.entries(act)) {
        await page.mouse.move(5, 515);
        await expect.poll(thick, name).toEqual([]);
        // 枝 A の中の線 (合流は、集約点から行き先への 1 本) の、押す帯がいちばん上にある所
        const at = await page.evaluate(
            ({ key, a }) => {
                const { main } = window as unknown as OrderWindow;
                const { nodes } = main.view.getDocument()!.parsed;
                const inside = nodes.filter((node) => node.parent === a).map((node) => node.id);
                for (const hit of document.querySelectorAll<SVGPathElement>('#host .mdag-edge-hit')) {
                    const own = hit.dataset.key!;
                    if (!own.startsWith(key)) continue;
                    if (key !== 'aggregate' && !inside.some((id) => own.endsWith(`>${id}`) || own.includes(`:${id}>`))) continue;
                    for (let step = 1; step < 20; step++) {
                        const { x, y } = hit.getPointAtLength((hit.getTotalLength() * step) / 20).matrixTransform(hit.getScreenCTM()!);
                        if (document.elementFromPoint(x, y) === hit) return { x, y, own };
                    }
                }
                return null;
            },
            { key, a },
        );
        expect(at, name).not.toBeNull();
        await page.mouse.move(at!.x, at!.y);
        await expect.poll(async () => (await thick()).includes(at!.own), name).toBe(true);
        await hide();
        await page.mouse.move(5, 515);
        await show();
        await expect.poll(() => page.evaluate((own) => document.querySelector(`#host .mdag-edge[data-key="${own}"]`) !== null, at!.own), name).toBe(true);
        expect(await thick(), name).toEqual([]);
    }
});

test('カーソルを乗せた線は、線の動かない描き直しをしても、太いまま', async ({ page }) => {
    await open(page, docWith(true));
    const thick = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll<SVGElement>('#host .mdag-edge')].filter((line) => Number.parseFloat(line.style.strokeWidth) === 3).map((line) => line.dataset.key!));
    for (const kind of ['tree', 'depends', 'aggregate']) {
        await page.mouse.move(5, 515);
        await expect.poll(thick, kind).toEqual([]);
        const at = await page.evaluate((kind) => {
            for (const hit of document.querySelectorAll<SVGPathElement>('#host .mdag-edge-hit')) {
                const own = hit.dataset.key!;
                if (!own.startsWith(kind)) continue;
                for (let step = 1; step < 20; step++) {
                    const { x, y } = hit.getPointAtLength((hit.getTotalLength() * step) / 20).matrixTransform(hit.getScreenCTM()!);
                    if (document.elementFromPoint(x, y) === hit) return { x, y, own };
                }
            }
            return null;
        }, kind);
        expect(at, kind).not.toBeNull();
        await page.mouse.move(at!.x, at!.y);
        await expect.poll(async () => (await thick()).includes(at!.own), kind).toBe(true);
        const before = await thick();
        // 配置はやり直すが、線は動かない
        await page.evaluate(() => (window as unknown as OrderWindow).main.view.setOptions({ theme: 'dark' }));
        expect(await thick(), kind).toEqual(before);
    }
});
