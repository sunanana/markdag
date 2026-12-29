// 差分の線 (足した線、消した線、残像へ入る線) と、移動の線・コピーを、ブラウザの図で確かめる: 端が箱に付くこと、元の線との分担、
// 閉じた枝でまとまった線、コピーの着く所と見た目、開閉と動きの途中、既読のあとの図
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { DiffLabWindow } from './diff-view-harness';

interface Line {
    mark: string;
    role: string;
    // 端に付いているノードと、その箱の側。残像の名前は前に * を付ける。どこにも付いていなければ座標
    from: string;
    to: string;
    d: string;
    hasArrow: boolean;
    // 線の色と、矢じりの色 (矢じりがなければ null)
    stroke: string;
    arrow: string | null;
}

type LinesPage = DiffLabWindow & {
    diagram: MarkdagDiagram;
    lines: () => Line[];
    // 線の矢じりの色
    arrowOf: (path: Element) => string | null;
    // 図の線のうち、差分の目印の付いたもの (`種類 始点 > 終点 = 目印`)
    marked: () => string[];
    edgeOf: (source: string, target: string) => SVGPathElement | undefined;
    idOf: (name: string) => number;
    // 線の折れ線。角を丸める前の、線分ごとの「横は y、縦は x」の並び
    runsOf: (d: string) => string[];
    // ノードと残像の、配置の矩形
    rects: () => Array<{ name: string; x: number; y: number; width: number; height: number }>;
};

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.evaluate(() => {
        const target = window as unknown as LinesPage;
        const isDisplayed = (element: Element): boolean => element.getClientRects().length > 0;
        const nameOf = (element: Element): string => {
            const name = (element.querySelector('.mdag-content')?.textContent ?? '').replace(/^↪ /, '').trim();
            return element.classList.contains('mdag-diff-ghost') ? `*${name}` : name;
        };
        target.rects = () =>
            [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node, .mdag-diff-ghost')].filter(isDisplayed).map((element) => {
                // 縦が 0 なら、Firefox は「translate(16px)」と縮めて返す
                const [, x, y = '0'] = /translate\(([-\d.e]+)px(?:, ([-\d.e]+)px)?\)/.exec(element.style.transform) ?? [];
                const box = element.querySelector<HTMLElement>('.mdag-box');
                // 図は、字のはみ出しも箱の大きさに数えて配置する (Firefox は、絵文字などの字が行の外へ出た分もはみ出しに数える)
                return { name: nameOf(element), x: Number(x) - 8, y: Number(y), width: (box?.scrollWidth ?? 0) + 16, height: box?.scrollHeight ?? 0 };
            });
        const spotOf = ({ x, y }: DOMPoint): string => {
            const near = (left: number, top: number): boolean => Math.hypot(x - left, y - top) < 1.5;
            for (const rect of target.rects()) {
                // ノードから出る線と木の線は下線の端に、入る矢印は題の高さに付く。残像には下線がないので、どれも箱の枠の真ん中に付く
                const isGhost = rect.name.startsWith('*');
                const inset = isGhost ? 5 : 0;
                const [left, middle, right, bottom] = [rect.x + inset, rect.x + rect.width / 2, rect.x + rect.width - inset, rect.y + rect.height];
                const [title, line] = [rect.y + 10, isGhost ? rect.y + rect.height / 2 : bottom];
                if (near(left, line)) return `${rect.name}:左`;
                if (near(right, line)) return `${rect.name}:右`;
                // 残像へ木の線と矢印の両方が入るときは、矢印を 4 上へ、木の線を 6 下へ分ける
                if (isGhost && near(left, line - 4)) return `${rect.name}:左の上寄り`;
                if (isGhost && near(left, line + 6)) return `${rect.name}:左の下寄り`;
                if (near(left, title)) return `${rect.name}:左の題`;
                if (near(right, title)) return `${rect.name}:右の題`;
                // 矢じりを付ける線は、上の辺から 4 離れて止まる。上から矢印も入るノードへは、木の線は 12 左に入る。開閉の丸のあるノードからは、丸の下の端から出る
                if (near(middle, rect.y) || near(middle, rect.y - 4)) return `${rect.name}:上`;
                if (near(middle - 12, rect.y) || near(middle - 12, rect.y - 4)) return `${rect.name}:上の左寄り`;
                if (Math.abs(x - middle) < 1 && y > bottom - 1 && y < bottom + 16) return `${rect.name}:下`;
            }
            return `${Math.round(x)},${Math.round(y)}`;
        };
        target.arrowOf = (path) => {
            const id = /#([^")]+)/.exec(getComputedStyle(path).markerEnd)?.[1];
            const head = id === undefined ? null : document.querySelector(`#${CSS.escape(id)} path`);
            return head && getComputedStyle(head).fill;
        };
        target.lines = () =>
            [...document.querySelectorAll<SVGPathElement>('.mdag-diff-lines .mdag-diff-line')].filter(isDisplayed).map((path) => ({
                mark: path.dataset.diff ?? '',
                role: path.dataset.line ?? '',
                from: spotOf(path.getPointAtLength(0)),
                to: spotOf(path.getPointAtLength(path.getTotalLength())),
                d: path.getAttribute('d') ?? '',
                hasArrow: getComputedStyle(path).markerEnd !== 'none',
                stroke: getComputedStyle(path).stroke,
                arrow: target.arrowOf(path),
            }));
        target.runsOf = (d) => {
            // 角は、丸める前の点 (Q の 1 つ目の点) で読む
            const points = [...d.matchAll(/[MLQ]\s*([-\d.e]+)[, ]([-\d.e]+)/g)].map(([, x, y]) => [Number(x), Number(y)] as const);
            const runs = points.slice(1).flatMap(([x, y], index) => {
                const [fromX, fromY] = points[index] as readonly [number, number];
                if (Math.hypot(x - fromX, y - fromY) < 0.1) return [];
                return [Math.abs(y - fromY) < Math.abs(x - fromX) ? `y${y.toFixed(1)}` : `x${x.toFixed(1)}`];
            });
            return runs.filter((run, index) => run !== runs[index - 1]);
        };
        target.idOf = (name) => target.diagram.view.getDocument()?.parsed.nodes.find((node) => node.refText === name)?.id ?? 0;
        const nodeName = (id: string): string => target.diagram.view.getDocument()?.parsed.nodes[Number(id) - 1]?.refText ?? '';
        target.marked = () =>
            [...document.querySelectorAll<SVGPathElement>('.mdag-edge[data-diff]')].map((path) => {
                const [, kind, source, end] = /^(\w+):(.+)>(\d+)$/.exec(path.dataset.key ?? '') ?? [];
                return `${kind} ${kind === 'aggregate' ? '●' : nodeName(source ?? '')} > ${nodeName(end ?? '')} = ${path.dataset.diff}`;
            });
        target.edgeOf = (source, end) =>
            [...document.querySelectorAll<SVGPathElement>('.mdag-edge')].find((path) => new RegExp(`:${target.idOf(source)}>${target.idOf(end)}$`).test(path.dataset.key ?? ''));
    });
});

const doc = (body: string, head = ''): string => `---\nmarkdag:\n    legend: { display: [] }\n${head}---\n\n${body}`;
const depends = (...lines: string[]): string => (lines.length === 0 ? '' : `    relations:\n        depends:\n${lines.map((line) => `            - ${line}\n`).join('')}`);
const joins = (...lines: string[]): string => `    relations:\n        join:\n${lines.map((line) => `            - ${line}\n`).join('')}`;

const draw = (page: Page, before: string, after: string, options: RenderOptions = {}): Promise<void> =>
    page.evaluate(
        ([before, after, options]) => {
            const target = window as unknown as LinesPage;
            target.diagram = target.lab.draw(after as string, { ...(options as RenderOptions), diffFrom: before as string });
        },
        [before, after, options] as const,
    );
const lines = (page: Page): Promise<Line[]> => page.evaluate(() => (window as unknown as LinesPage).lines());
const marked = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as LinesPage).marked());
const brief = (found: Line[], role?: string): string[] => found.filter((line) => role === undefined || line.role === role).map(({ mark, from, to }) => `${mark} ${from} > ${to}`);

// 消す前の図の線の折れ線を、同じ箱の残像へ入る線の折れ線に直す。残像には下線がないので、横から入る木の線は、下線の高さではなく
// 箱の真ん中 (1 行なら 10 上。矢印も入るなら 4 上) に入る。まっすぐだった線には、そのための段が 1 つできる (段の場所は drawn のまま)
const intoGhost = (runs: string[], drawn: string[], hasArrow = false): string[] => {
    const last = runs[runs.length - 1] ?? '';
    if (!last.startsWith('y')) return runs;
    const end = `y${(Number(last.slice(1)) - (hasArrow ? 4 : 10)).toFixed(1)}`;
    return runs.length === 1 ? [last, drawn[1] ?? '', end] : [...runs.slice(0, -1), end];
};

test.describe('線の端が箱に付く', () => {
    const BEFORE = '- 甲 $a\n    - 子\n- 乙 $b\n    - 消える $c\n        - 消える 子\n- 丙 $d\n- 動く $e\n';
    const AFTER = '- 甲 $a\n    - 子\n    - 動く $e\n- 乙 $b\n    - 足す $f\n- 丙 $d\n';
    const FROM = ['$a --> $c', '$a --> $d', '$c --> $d', '$b --> $d'];
    const TO = ['$b --> $d', '$a --> $f', '$f --> $d'];

    test('左から右', async ({ page }) => {
        await draw(page, doc(`# 計画\n\n${BEFORE}`, depends(...FROM)), doc(`# 計画\n\n${AFTER}`, depends(...TO)));
        const found = await lines(page);
        expect(brief(found, 'ghost')).toEqual(['removed 乙:右 > *消える:左の下寄り', 'removed *消える:右 > *消える 子:左', 'moved 計画:右 > *動く:左']);
        expect(brief(found, 'flow').sort()).toEqual(['added 乙:右 > 足す:左', 'added 甲:右 > 動く:左', 'added 甲:右 > 足す:左の題', 'added 足す:右 > 丙:左の題'].sort());
        expect(brief(found, 'relation')).toEqual(['removed 甲:右 > *消える:左の上寄り', 'removed 甲:右 > 丙:左の題', 'removed *消える:右 > 丙:左の題']);
        expect(await marked(page)).toEqual(expect.arrayContaining(['tree 乙 > 足す = added', 'tree 甲 > 動く = added', 'depends 甲 > 足す = added', 'depends 足す > 丙 = added']));
        expect(await marked(page)).toHaveLength(4);
        // 矢じりは関係の線だけ。色は線と同じ
        for (const { hasArrow, arrow, stroke } of found) expect(arrow).toBe(hasArrow ? stroke : null);
        expect(new Set(found.map(({ stroke }) => stroke)).size).toBe(3);
        expect(found.filter(({ hasArrow }) => hasArrow).map(({ role, to }) => `${role} ${to}`).sort()).toEqual(['flow 丙:左の題', 'flow 足す:左の題', 'relation *消える:左の上寄り', 'relation 丙:左の題', 'relation 丙:左の題'].sort());
    });

    test('上から下', async ({ page }) => {
        await draw(page, doc(`# 計画\n\n${BEFORE}`, `    direction: TB\n${depends(...FROM)}`), doc(`# 計画\n\n${AFTER}`, `    direction: TB\n${depends(...TO)}`));
        const found = await lines(page);
        expect(brief(found, 'ghost')).toEqual(['removed 乙:下 > *消える:上の左寄り', 'removed *消える:下 > *消える 子:上', 'moved 計画:下 > *動く:上']);
        expect(brief(found, 'flow').sort()).toEqual(['added 乙:下 > 足す:上の左寄り', 'added 甲:下 > 動く:上', 'added 甲:下 > 足す:上', 'added 足す:下 > 丙:上'].sort());
        expect(brief(found, 'relation')).toEqual(['removed 甲:下 > *消える:上', 'removed 甲:下 > 丙:上', 'removed *消える:下 > 丙:上']);
    });

    test('向きの違うグループをまたぐ: 上から下の枠の中へも、線の進む向きのまま横から入る。手前へ戻る線は、枠の外の行き先の右に入る', async ({ page }) => {
        const head = '    groups:\n        g: { boundary: true, direction: TB }\n';
        const before = '# 計画\n\n- 外 $a\n- 枠 %g\n    - 中 $b\n    - 消える $c\n    - 残る\n- 動く $e\n- 他 $z\n';
        const after = '# 計画\n\n- 外 $a\n- 枠 %g\n    - 中 $b\n        - 動く $e\n    - 残る\n    - 足す $f\n- 他 $z\n';
        await draw(page, doc(before, head + depends('$a --> $b', '$a --> $c', '$c --> $z')), doc(after, head + depends('$a --> $f')));
        const found = await lines(page);
        expect(brief(found, 'relation')).toEqual(['removed 外:右 > 中:左の題', 'removed 外:右 > *消える:左', 'removed *消える:左 > 他:右の題']);
        for (const { from, to, d } of [...found].filter(({ role }) => role !== 'move')) {
            expect(from, d).toMatch(/:[左右上下]/);
            expect(to, d).toMatch(/:[左右上下]/);
        }
        expect(brief(found, 'flow')).toHaveLength(3);
    });

    test('残像へ入る線の通り道は、消す前の図の線と同じで、最後だけ箱の枠の真ん中へ入る', async ({ page }) => {
        const before = '# 計画\n\n- 枠 %g\n    - 一\n    - 消える 甲\n        - 消える 乙\n        - 消える 丙\n    - 三\n- 親\n    - 四 %h\n    - 消える 丁 %h\n    - 五 %h\n- 後ろ\n    - 消える 戊\n';
        const after = before.split('\n').filter((line) => !line.includes('消える')).join('\n');
        for (const head of ['', '    direction: TB\n', '    groups:\n        g: { boundary: true, direction: TB }\n        h: { boundary: true, direction: TB }\n']) {
            const found = await page.evaluate(
                ([before, after]) => {
                    const target = window as unknown as LinesPage;
                    target.diagram = target.lab.draw(before as string);
                    // 開閉の丸のあるノードから下へ出る線は、丸のない残像では始まりが変わるので、子のあるノードは入る線だけを比べる
                    const want = ['消える 甲', '消える 丁', '消える 戊'].map((name) => [...document.querySelectorAll('.mdag-edge')].find((path) => (path as SVGElement).dataset.key?.endsWith(`>${target.idOf(name)}`))?.getAttribute('d') ?? '');
                    target.diagram = target.lab.draw(after as string, { diffFrom: before });
                    const got = target.lines();
                    return { want: want.map(target.runsOf), got: got.filter(({ to }) => !/乙|丙/.test(to)).map(({ d }) => target.runsOf(d)), count: got.length };
                },
                [doc(before, head), doc(after, head)],
            );
            expect(found.count).toBe(5);
            // 後ろの親は、子が消えて開閉の丸がなくなるので、上から下では始まりが変わる
            const compared = head.includes('direction: TB\n') ? 2 : 3;
            found.got.slice(0, compared).forEach((runs, index) => expect(runs, found.want[index]?.join(' ')).toEqual(intoGhost(found.want[index] as string[], runs)));
        }
    });

    test('残像へ入る線が枠に入ってくる側を、文字を避ける線がよける', async ({ page }) => {
        const head = '    direction: TB\n    groups:\n        g: { boundary: true, direction: TB }\n        h: { boundary: true, direction: LR }\n';
        const before = doc('# 計画\n\n- 甲 $a\n- 乙 $b %g\n- 丙 $c %g\n- 丁 $d %h\n- 消える %h\n', head + depends('$a --> $c', '$d --> $b', '$d --> $a'));
        const found = await page.evaluate(
            ([before, after]) => {
                const target = window as unknown as LinesPage;
                target.diagram = target.lab.draw(before as string);
                const want = target.edgeOf('丁', '甲')?.getAttribute('d');
                target.diagram = target.lab.draw(after as string, { diffFrom: before });
                return { want, got: target.edgeOf('丁', '甲')?.getAttribute('d') };
            },
            [before, before.replace('- 消える %h\n', '')],
        );
        // ノードと枠をよけて曲がる線
        expect(found.want).toMatch(/Q.*Q.*Q/);
        expect(found.got).toBe(found.want);
    });

    // 残像から残ったノードへの関係の線は配置に入らず、残像のグループは並ぶ列の隣で決まるので、消す前と場所がそろわない組もある。
    // ノードと枠の場所がそろった組だけで、線の通り道を比べる
    test('乱数で作った 1,200 組: ノードと枠の場所が消す前と同じなら、残った線と残像へ入る木の線も、消す前と同じ所を通る', async ({ page }) => {
        // 図を 2,400 回描く。ほかのテストと並べて回すと、Firefox では既定の時間を超える
        test.setTimeout(120_000);
        const found = await page.evaluate((intoGhostText) => {
            const target = window as unknown as LinesPage;
            const intoGhost = new Function(`return ${intoGhostText}`)() as (runs: string[], drawn: string[], hasArrow: boolean) => string[];
            let seed = 5;
            const rand = (count: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % count;
            const wrong: string[] = [];
            const tally = { compared: 0, lines: 0, ghosts: 0, bent: 0 };
            for (let round = 0; round < 1200; round++) {
                const count = 5 + rand(6);
                const depths: number[] = [];
                for (let index = 0; index < count; index++) depths.push(index === 0 ? 0 : rand((depths[index - 1] as number) + 2));
                const childrenOf = (index: number): number[] => {
                    const inside = depths.slice(index + 1).findIndex((depth) => depth <= (depths[index] as number));
                    const end = inside < 0 ? count : index + 1 + inside;
                    return Array.from({ length: end - index - 1 }, (_, offset) => index + 1 + offset).filter((child) => depths[child] === (depths[index] as number) + 1);
                };
                // 親に子が残るものだけを消す (子がなくなると開閉の丸がなくなり、そこから出る線の始まりが変わる)
                const parentOf = (index: number): number => depths.slice(0, index).lastIndexOf((depths[index] as number) - 1);
                const gone = new Set<number>();
                for (let index = count - 1; index > 0; index--) {
                    const siblings = depths[index] === 0 ? [0] : childrenOf(parentOf(index)).filter((other) => other !== index && !gone.has(other));
                    if (childrenOf(index).length === 0 && siblings.length > 0 && rand(2) === 0) gone.add(index);
                }
                if (gone.size === 0) continue;
                // 半分の組は、並んだノードに枠がかかりやすくする (文字を避ける線が、枠の入口のある側をよける場面が増える)
                const framed = round % 2 === 1;
                const groups = depths.map(() => ['', ' %g', ' %h', ' %g', ' %g'][rand(framed ? 5 : 3)]);
                const relations = Array.from({ length: rand(4) }, () => [rand(count), rand(count)] as const).filter(([from, to]) => !gone.has(from) || gone.has(to));
                const direction = framed ? '    direction: TB\n' : ['', '    direction: TB\n'][rand(2)];
                const inner = [['TB', 'TB'], ['TB', 'LR']][rand(2)] as string[];
                const source = (has: (index: number) => boolean): string => {
                    const kept = relations.filter((ends) => ends.every(has)).map(([a, b]) => `            - $n${a} --> $n${b}\n`);
                    const head = `${direction}    legend: { display: [] }\n    groups:\n        g: { boundary: true, direction: ${inner[0]} }\n        h: { boundary: true, direction: ${inner[1]} }\n${kept.length > 0 ? `    relations:\n        depends:\n${kept.join('')}` : ''}`;
                    return `---\nmarkdag:\n${head}---\n\n# 計画\n\n${depths.map((depth, index) => (has(index) ? `${'    '.repeat(depth)}- 項目${index} $n${index}${groups[index]}\n` : '')).join('')}`;
                };
                const nameOf = (id: string | undefined): string => target.diagram.view.getDocument()?.parsed.nodes[Number(id) - 1]?.refText ?? '';
                const look = (): Map<string, string> =>
                    new Map(
                        [...document.querySelectorAll<SVGElement>('.mdag-edge')].map((path) => {
                            const [, kind, from, to] = /^(\w+):(\d+)>(\d+)$/.exec(path.dataset.key ?? '') ?? [];
                            return [`${kind} ${nameOf(from)} > ${nameOf(to)}`, path.getAttribute('d') ?? ''];
                        }),
                    );
                const placesNow = (): string =>
                    [
                        ...target.rects().map(({ name, x, y, width, height }) => [name.replace('*', ''), x, y, width, height].join()),
                        ...[...document.querySelectorAll('.mdag-frame')].map((frame) => ['x', 'y', 'width', 'height'].map((name) => frame.getAttribute(name)).join()),
                    ]
                        .sort()
                        .join('\n');
                const before = source(() => true);
                target.diagram = target.lab.draw(before);
                const want = look();
                const places = placesNow();
                const after = source((index) => !gone.has(index));
                target.diagram = target.lab.draw(after, { diffFrom: before });
                if (placesNow() !== places) continue;
                tally.compared += 1;
                const label = `${round}\n${before}\n消す: ${[...gone].join()}`;
                // 角の丸みは、同じ角を曲がる消えた線とそろえるので、丸める前の折れ線で比べる
                const shapeOf = (d: string): string => target.runsOf(d).join(' ');
                for (const [key, d] of look()) {
                    tally.lines += 1;
                    if (shapeOf(want.get(key) ?? '') !== shapeOf(d)) wrong.push(`${label}\n${key}\n${want.get(key)}\n${d}`);
                }
                const all = target.lines();
                const drawn = all.filter(({ role }) => role === 'ghost');
                const ghosts = new Map(drawn.map(({ to, d }) => [/^\*(項目\d+):/.exec(to)?.[1], target.runsOf(d)]));
                const incoming = [...gone].flatMap((index) => [...want].filter(([key]) => key.startsWith('tree ') && key.endsWith(` > 項目${index}`)).map(([, d]) => [index, target.runsOf(d)] as const));
                tally.ghosts += drawn.length;
                if (ghosts.size !== incoming.length) wrong.push(`${label}\n残像へ入る線の数 ${incoming.length} と ${ghosts.size}`);
                for (const [index, runs] of incoming) {
                    if (runs.length > 1) tally.bent += 1;
                    const found = ghosts.get(`項目${index}`) ?? [];
                    const wanted = intoGhost(runs, found, all.some(({ role, to }) => role === 'relation' && to.startsWith(`*項目${index}:左`)));
                    // 0.1 に丸めた数なので、0.1 の違いは同じとみなす
                    const isSame = wanted.length === found.length && wanted.every((run, at) => run[0] === found[at]?.[0] && Math.abs(Number(run.slice(1)) - Number(found[at]?.slice(1))) < 0.15);
                    if (!isSame) wrong.push(`${label}\n残像 項目${index} へ入る線\n${wanted.join(' ')}\n${found.join(' ')}`);
                }
            }
            return { wrong, tally };
        }, intoGhost.toString());
        expect(found.wrong.slice(0, 1), `${found.wrong.length} か所`).toEqual([]);
        expect(found.tally.compared).toBeGreaterThan(200);
        expect(found.tally.ghosts).toBeGreaterThan(100);
        expect(found.tally.bent).toBeGreaterThan(10);
    });
});

test.describe('足した線と、元の線', () => {
    const before = doc('# 計画\n\n- 甲 $a\n- 乙 $b\n- 丙 $c\n', depends('$a --> $b'));
    const after = doc('# 計画\n\n- 甲 $a\n- 乙 $b\n- 丙 $c\n', depends('$a --> $b', '$b --> $c'));

    test('差分の層の線は元の線と同じ形で、元の線は色だけを消す。線を選んでいる間は入れ替わる', async ({ page }) => {
        await draw(page, before, after);
        const look = () =>
            page.evaluate(() => {
                const target = window as unknown as LinesPage;
                const path = target.edgeOf('乙', '丙') as SVGPathElement;
                const { stroke, markerEnd } = getComputedStyle(path);
                const other = getComputedStyle(target.edgeOf('甲', '乙') as SVGPathElement);
                return {
                    lines: target.lines().map(({ d }) => d === path.getAttribute('d')),
                    hidden: /rgba\(\d+, \d+, \d+, 0\)|transparent/.test(stroke),
                    stroke,
                    arrow: target.arrowOf(path),
                    hasArrow: markerEnd !== 'none',
                    other: { hidden: /, 0\)$/.test(other.stroke), hasArrow: other.markerEnd !== 'none' },
                    yields: document.querySelector('.markdag')?.hasAttribute('data-diff-yield'),
                };
            });
        expect(await look()).toMatchObject({ lines: [true], hidden: true, hasArrow: false, other: { hidden: false, hasArrow: true }, yields: false });
        // 押す帯は元の線のものが残る
        const at = await page.evaluate(() => {
            const target = window as unknown as LinesPage;
            const path = target.edgeOf('乙', '丙') as SVGPathElement;
            const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM() ?? undefined);
            return { x, y };
        });
        await page.mouse.move(at.x, at.y);
        const width = (selector: string) => page.evaluate((selector) => Number.parseFloat(getComputedStyle(document.querySelector(selector) as Element).strokeWidth), selector);
        expect(await width('.mdag-diff-line')).toBeGreaterThan(2.4);
        await page.mouse.move(2, 2);
        expect(await width('.mdag-diff-line')).toBe(2.4);
        await page.mouse.click(at.x, at.y);
        const selected = await look();
        expect(selected).toMatchObject({ lines: [], hidden: false, hasArrow: true, yields: true });
        // 選んだ元の線は、矢じりも含めて、差分の線と同じ緑
        expect(selected.arrow).toBe(selected.stroke);
        expect(selected.stroke).toBe(await page.evaluate(() => getComputedStyle(document.querySelector('.mdag-diff-line[data-diff="added"]') as Element).stroke));
        await page.keyboard.press('Escape');
        await page.evaluate(() => (window as unknown as LinesPage).diagram.view.selectEdge(null));
        expect(await look()).toMatchObject({ lines: [true], hidden: true, yields: false });
    });

    test('矢じりの定義は、足した線が何本あっても、描き直しても、種類ごとに 1 つ', async ({ page }) => {
        const body = '# 計画\n\n- 甲 $a\n- 乙 $b\n- 丙 $c\n- 丁 $d\n';
        await draw(page, doc(body, depends('$a --> $b')), doc(body, depends('$a --> $c', '$b --> $d', '$a --> $d')));
        const look = () =>
            page.evaluate(() => ({
                arrows: [...document.querySelectorAll<SVGPathElement>('.mdag-diff-line[marker-end]')].map((path) => path.dataset.diff).sort(),
                ids: [...document.querySelectorAll('.mdag-diff-lines marker')].map(({ id }) => id),
            }));
        const first = await look();
        expect(first.arrows).toEqual(['added', 'added', 'added', 'removed']);
        expect(first.ids).toHaveLength(2);
        expect(new Set(first.ids).size).toBe(2);
        await page.evaluate(() => {
            const { diagram } = window as unknown as LinesPage;
            diagram.view.setFolded([1]);
            diagram.view.expandAll();
        });
        expect(await look()).toEqual(first);
    });

    test('配置が動いている間は、流れる破線の絵を 1 枚だけにし、止まったら全部戻す', async ({ page }) => {
        const body = '# 計画\n\n- 甲 $a\n- 乙 $b\n    - 子\n- 丙 $c\n';
        await draw(page, doc(body, depends('$a --> $b')), doc(body, depends('$a --> $b', '$b --> $c')), { animate: true });
        const frames = () => page.evaluate(() => document.querySelectorAll('.mdag-diff-frame').length);
        await expect.poll(frames).toBe(7);
        const moving = await page.evaluate(async () => {
            const { diagram, idOf, lab } = window as unknown as LinesPage;
            diagram.view.setFolded([idOf('乙')]);
            await lab.sleep(60);
            return document.querySelectorAll('.mdag-diff-frame').length;
        });
        expect(moving).toBe(1);
        await expect.poll(frames).toBe(7);
    });

    test('検索の文字を打っている間も入れ替わる', async ({ page }) => {
        await draw(page, before, after, { search: true });
        await page.locator('.markdag').click({ position: { x: 3, y: 3 } });
        await page.keyboard.press('ControlOrMeta+f');
        await page.locator('.mdag-search-input').fill('乙');
        await expect.poll(() => lines(page)).toEqual([]);
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await lines(page)).length).toBe(1);
    });

    test('種類だけが変わった線は、印を描かず、ぼかさない目印だけを付ける', async ({ page }) => {
        const to = doc('# 計画\n\n- 甲 $a\n- 乙 $b\n- 丙 $c\n', '    relations:\n        chain:\n            - $a --> $b\n');
        await draw(page, before, to);
        expect(await lines(page)).toEqual([]);
        expect(await marked(page)).toEqual(['chain 甲 > 乙 = changed']);
    });

    test('名前のないルートが足されたら、そこから出る線のうち、動いた項目と足した項目への線にだけ印を付ける', async ({ page }) => {
        await draw(page, doc('# 計画\n\n- 甲\n    - 子\n- 乙\n'), doc('- 甲\n    - 子\n- 乙\n\n1. 足す\n'));
        expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.mdag-node[data-diff-plain]')].map((element) => element.dataset.id))).toEqual(['1']);
        expect(await marked(page)).toEqual(['tree  > 甲 = added', 'tree  > 乙 = added', 'tree  > 1. 足す = added']);
        const found = await lines(page);
        expect(found.filter(({ role }) => role === 'flow').map(({ from, to }) => [from.split(':')[0], to])).toEqual([['', '甲:左'], ['', '乙:左'], ['', '1. 足す:左']]);
        expect(found.filter(({ to }) => to.startsWith(':'))).toEqual([]);
    });

    test('題のなくなったルートから出ていた関係を消すと、名前のないルートの箱から、消した線が出る', async ({ page }) => {
        const body = '- 甲 $a\n    - 乙 $b\n- 丙\n';
        await draw(page, `---\ntitle: 計画\nmarkdag:\n    relations:\n        depends:\n            - 計画 --> $b\n---\n\n${body}`, doc(body));
        expect(brief(await lines(page))).toEqual(['removed 計画:右 > 乙:左の題']);
    });
});

test.describe('閉じた枝でまとまった線', () => {
    const body = '# 計画\n\n- 箱 $x\n    - 甲 $a\n    - 乙 $b\n- 先 $c\n';
    const fold = (page: Page, ...names: string[]): Promise<void> =>
        page.evaluate((names) => {
            const target = window as unknown as LinesPage;
            target.diagram.view.setFolded(names.map(target.idOf));
        }, names);

    test('全部が足した線なら緑、一部だけなら目印だけ。束ねた数の字も同じ', async ({ page }) => {
        await draw(page, doc(body), doc(body, depends('$a --> $c', '$b --> $c')));
        await fold(page, '箱');
        expect(await marked(page)).toEqual(['depends 箱 > 先 = added']);
        expect(brief(await lines(page))).toEqual(['added 箱:右 > 先:左']);
        expect(await page.evaluate(() => [...document.querySelectorAll<SVGElement>('.mdag-edge-badge')].map((badge) => [badge.textContent, badge.dataset.diff]))).toEqual([['×2', 'added']]);
        await draw(page, doc(body, depends('$a --> $c')), doc(body, depends('$a --> $c', '$b --> $c')));
        expect(await marked(page)).toEqual(['depends 乙 > 先 = added']);
        await fold(page, '箱');
        expect(await marked(page)).toEqual(['depends 箱 > 先 = changed']);
        expect(await lines(page)).toEqual([]);
    });

    test('消した線は、同じ両端の線が今の図にあれば描かず、その線に目印を付ける。同じ両端になった消した線は 1 本', async ({ page }) => {
        await draw(page, doc(body, depends('$a --> $c', '$b --> $c')), doc(body, depends('$a --> $c')));
        expect(brief(await lines(page))).toEqual(['removed 乙:右 > 先:左']);
        await fold(page, '箱');
        expect(await lines(page)).toEqual([]);
        expect(await marked(page)).toEqual(['depends 箱 > 先 = changed']);
        await draw(page, doc(body, depends('$a --> $c', '$b --> $c')), doc(body));
        await fold(page, '箱');
        expect(brief(await lines(page))).toEqual(['removed 箱:右 > 先:左の題']);
        // 閉じた枝の中どうしの線は出ない
        await draw(page, doc(body, depends('$a --> $b')), doc(body));
        await fold(page, '箱');
        expect(await lines(page)).toEqual([]);
    });

    test('合流の集約した 1 本と丸も、全部が足したものなら緑、一部だけなら目印だけ', async ({ page }) => {
        const head = '    groups:\n        g: { boundary: true, direction: TB }\n';
        const flat = '# 計画\n\n- 段 %g\n    - 甲 $a\n    - 乙 $b\n    - 丙 $d\n- 先 $c\n';
        const look = async () => ({
            marked: (await marked(page)).filter((line) => line.startsWith('aggregate')),
            points: await page.evaluate(() => [...document.querySelectorAll<SVGElement>('.mdag-aggregate-point')].map((point) => point.dataset.diff)),
            // 集約点へ入る線には矢じりを付けず、出る 1 本に付ける
            arrows: (await lines(page)).map(({ hasArrow, to }) => `${hasArrow} ${/:/.test(to) ? to : '●'}`).sort(),
        });
        await draw(page, doc(flat, head), doc(flat, head + joins('$a & $b --> $c')));
        expect(await look()).toEqual({ marked: ['aggregate ● > 先 = added'], points: ['added'], arrows: ['false ●', 'false ●', 'true 先:左の題'] });
        await draw(page, doc(flat, head + joins('$a & $b --> $c')), doc(flat, head + joins('$a & $b & $d --> $c')));
        expect(await look()).toEqual({ marked: ['aggregate ● > 先 = changed'], points: ['changed'], arrows: ['false ●'] });
    });
});

test.describe('移動', () => {
    const TAGS = '    icons: { gh: "set:gh" }\n    groups:\n        be: { label: 裏, color: "rgb(200, 0, 0)" }\n        ops: { label: 運用 }\n    tags:\n        keys:\n            env: { type: { list: string } }\n            host: { icon: gh }\n';
    const RICH = '- [x] 動く :gh: **太字** と `code` 🚀 %be %ops #env:a #host:h\n    | 名前 | 値 |\n    |:----:|---:|\n    | a | 1 |\n';
    const before = doc(`# 計画\n\n- 設計\n    - 画面\n- 作る\n    - 部品\n${RICH}`, TAGS);
    const after = doc(`# 計画\n\n- 設計\n    - 画面\n${RICH.replace(/^(?=.)/gm, '    ')}- 作る\n    - 部品\n`, TAGS);

    // コピーを、着く直前か、出るところで止める
    const pauseAt = (page: Page, where: 'start' | 'end'): Promise<{ count: number; copy: number[]; body: number[]; ghost: number[] }> =>
        page.evaluate((where) => {
            const copies = [...document.querySelectorAll<HTMLElement>('.mdag-diff-copy')];
            for (const copy of copies) {
                for (const animation of copy.getAnimations()) {
                    const frames = (animation.effect as KeyframeEffect).getKeyframes().filter((frame) => frame.transform !== undefined);
                    const arrival = frames.find((frame) => frame.transform === frames.at(-1)?.transform)?.computedOffset ?? 1;
                    animation.pause();
                    animation.currentTime = where === 'start' ? 0 : Number(animation.effect?.getTiming().duration) * arrival - 0.01;
                }
            }
            const rect = (element: Element | null | undefined): number[] => {
                const { left, top, width, height } = element?.getBoundingClientRect() ?? new DOMRect();
                return [left, top, width, height];
            };
            // 残像の箱は、配置に使う高さ (字のはみ出しを含む) で測る
            const ghostBox = document.querySelector('.mdag-diff-ghost .mdag-box') as HTMLElement;
            const [left, top, width, height] = rect(ghostBox) as [number, number, number, number];
            return {
                count: copies.length,
                copy: rect(copies[0]?.querySelector('.mdag-box')),
                body: rect(document.querySelector('.mdag-nodes [data-diff="moved"] .mdag-box')),
                ghost: [left, top, width, (height * ghostBox.scrollHeight) / ghostBox.offsetHeight],
            };
        }, where);

    for (const [name, head] of [['左から右', ''], ['上から下', '    direction: TB\n']] as const) {
        test(`${name}: コピーは残像の中央から出て、着いた所が本体と 1px 以内。線は 2 つの箱の外だけにあり、箱に接する`, async ({ page }) => {
            const add = (source: string): string => source.replace('markdag:\n', `markdag:\n${head}`);
            await draw(page, add(before), add(after));
            const start = await pauseAt(page, 'start');
            expect(start.count).toBe(1);
            const middle = ([x, y, width, height]: number[]): [number, number] => [(x as number) + (width as number) / 2, (y as number) + (height as number) / 2];
            const apart = (a: number[], b: number[]): number => Math.max(...a.map((value, index) => Math.abs(value - (b[index] as number))));
            expect(apart(middle(start.copy), middle(start.ghost))).toBeLessThan(1);
            const end = await pauseAt(page, 'end');
            expect(apart(end.copy, end.body)).toBeLessThan(1);

            const found = await page.evaluate(() => {
                const target = window as unknown as LinesPage;
                const path = document.querySelector<SVGPathElement>('.mdag-diff-line[data-line="move"]');
                const boxes = target.rects().filter(({ name }) => name.startsWith('*') || name.startsWith('動く') || name.includes('動く'));
                const length = path?.getTotalLength() ?? 0;
                const gap = (point: DOMPoint, { x, y, width, height }: (typeof boxes)[number]): number =>
                    Math.max(x + 8 - point.x, point.x - (x + width - 8), y - point.y, point.y - (y + height));
                const points = Array.from({ length: 41 }, (_, index) => path?.getPointAtLength((length * index) / 40) ?? new DOMPoint());
                return {
                    count: document.querySelectorAll('.mdag-diff-line[data-line="move"]').length,
                    boxes: boxes.map(({ name }) => name[0]).sort(),
                    nearest: Math.min(...points.flatMap((point) => boxes.map((box) => gap(point, box)))),
                    ends: [points[0], points[40]].map((point) => Math.min(...boxes.map((box) => gap(point as DOMPoint, box)))),
                    fromGhost: gap(points[0] as DOMPoint, boxes.find(({ name }) => name.startsWith('*')) as (typeof boxes)[number]),
                };
            });
            expect(found.count).toBe(1);
            expect(found.boxes).toHaveLength(2);
            expect(found.nearest).toBeGreaterThanOrEqual(0);
            for (const end of found.ends) expect(end).toBeLessThan(5);
            expect(found.fromGhost).toBeLessThan(5);
        });
    }

    test('コピーの見た目は本体と同じ (色帯、グループの名前、ロゴ、タスクの記号、タグ、表)', async ({ page }) => {
        await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as LinesPage;
                const resolveIcon = (): string => '<svg viewBox="0 0 9 9"><linearGradient id="g"><stop stop-color="red"/></linearGradient><path fill="url(#g)" d="M0 0h9v9z"/></svg>';
                target.diagram = target.lab.draw(after as string, { diffFrom: before, resolveIcon });
                // 枠だけは本体と違う。ほかのノードは、大きさが変わって配置し直しにならないように、見えなくするだけ
                const style = document.createElement('style');
                style.textContent = '.mdag-diff-copy .mdag-box, .mdag-node .mdag-box { outline: none !important; } .mdag-diff-glow, .mdag-edges, .mdag-diff-lines, .mdag-diff-ghosts, .mdag-controls { display: none !important; } .mdag-nodes > .mdag-node:not([data-diff="moved"]) { visibility: hidden; }';
                document.head.append(style);
                target.diagram.view.setTransform({ x: 20, y: 120, k: 1 });
                // ロゴが入ると箱の大きさが変わり、次のコマで配置し直す
                await target.lab.sleep(80);
            },
            [before, after],
        );
        expect(await page.evaluate(() => (window as unknown as LinesPage).lab.logos('.mdag-nodes').length)).toBe(2);
        const { body } = await pauseAt(page, 'end');
        const [x, y, width, height] = body as [number, number, number, number];
        const clip = { x: x - 4, y: y - 4, width: width + 8, height: height + 8 };
        const only = async (layer: string): Promise<string> => {
            await page.evaluate((layer) => {
                for (const name of ['.mdag-nodes', '.mdag-diff-copies']) (document.querySelector(name) as HTMLElement).style.visibility = name === layer ? '' : 'hidden';
            }, layer);
            return (await page.screenshot({ clip })).toString('base64');
        };
        await page.evaluate(() => (document.querySelector('.mdag-diff-copy') as HTMLElement).getAnimations().forEach((animation) => animation.cancel()));
        await page.evaluate(() => {
            const body = document.querySelector<HTMLElement>('.mdag-nodes [data-diff="moved"]');
            const copy = document.querySelector('.mdag-diff-copy') as HTMLElement;
            copy.style.transform = body?.style.transform ?? '';
            copy.style.opacity = '1';
        });
        const shots = [await only('.mdag-nodes'), await only('.mdag-diff-copies')];
        // 層が違うと、字と絵の縁の画素がわずかに変わる。大きく違う画素がないことを見る
        const { different, inked } = await page.evaluate(async (shots) => {
            const [a, b] = await Promise.all(
                shots.map(async (shot) => {
                    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
                    const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d') as OffscreenCanvasRenderingContext2D;
                    canvas.drawImage(image, 0, 0);
                    return canvas.getImageData(0, 0, image.width, image.height).data;
                }),
            );
            let [different, inked] = [0, 0];
            a?.forEach((value, index) => {
                if (Math.abs(value - (b?.[index] ?? 0)) > 40) different += 1;
                if (value < 128) inked += 1;
            });
            return { different, inked };
        }, shots);
        expect(inked).toBeGreaterThan(2000);
        expect(different).toBe(0);
        const parts = await page.evaluate(() => {
            const names = ['.mdag-bands i', '.mdag-labels', '.mdag-tags', '.mdag-tags svg', '.mdag-content .mdag-icon svg', '.mdag-content table td', '.mdag-emoji'];
            const ids = [...document.querySelectorAll('[id]')].map(({ id }) => id);
            return {
                counts: names.map((name) => document.querySelectorAll(`.mdag-diff-copy ${name}`).length > 0),
                // 絵の中の id が本体の絵と重ならず、塗りの参照は同じ絵の中を指す
                repeated: ids.length - new Set(ids).size,
                fills: [...document.querySelectorAll('.mdag-diff-copy svg [fill^="url("]')].map((path) => {
                    const id = /#([^")]+)/.exec(path.getAttribute('fill') ?? '')?.[1] ?? '';
                    return path.closest('svg')?.querySelector(`#${CSS.escape(id)}`) !== null;
                }),
            };
        });
        expect(parts).toEqual({ counts: [true, true, true, true, true, true, true], repeated: 0, fills: [true, true] });
    });

    test('コピーは押せず、番号を持たず、原文の HTML を動かさない。アプリのフックも呼ばない', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as LinesPage & { ran?: number };
                let connected = 0;
                customElements.define(
                    'move-probe',
                    class extends HTMLElement {
                        connectedCallback() {
                            connected += 1;
                        }
                    },
                );
                const decorated: string[] = [];
                target.diagram = target.lab.draw(after as string, { diffFrom: before, hooks: { decorateNode: ({ node }) => (decorated.push(node.text), { className: 'mine', badge: '印' }) } });
                await target.lab.sleep(60);
                const layer = document.querySelector<HTMLElement>('.mdag-diff-copies');
                const copy = layer?.querySelector<HTMLElement>('.mdag-diff-copy');
                return {
                    inert: layer?.inert,
                    only: layer?.dataset.diffOnly,
                    ids: layer?.querySelectorAll('[data-id], [id], [data-lines]').length,
                    live: layer?.querySelectorAll('video, iframe, script, move-probe, input, a[href], button:not(.mdag-note-mark)').length,
                    mine: copy?.classList.contains('mine'),
                    badge: copy?.querySelector('.mdag-badge')?.textContent,
                    ran: target.ran ?? 0,
                    connected,
                    decorated: decorated.length,
                    order: [...(layer?.parentElement?.children ?? [])].map((element) => element.getAttribute('class')),
                };
            },
            [
                '# 計画\n\n- 甲\n- <span>動く</span> <move-probe>x</move-probe> <video src="/none.mp4" muted autoplay></video> <img src="/none.png" onerror="window.ran = (window.ran ?? 0) + 1"> <input type="checkbox"> [先](https://example.com)\n- 乙\n    - 丙\n',
                '# 計画\n\n- 甲\n- 乙\n    - 丙\n    - <span>動く</span> <move-probe>x</move-probe> <video src="/none.mp4" muted autoplay></video> <img src="/none.png" onerror="window.ran = (window.ran ?? 0) + 1"> <input type="checkbox"> [先](https://example.com)\n',
            ],
        );
        // 本体の分だけ
        expect(found.ran).toBeLessThanOrEqual(1);
        expect(found).toMatchObject({ inert: true, only: '', ids: 0, live: 0, mine: true, badge: '印', connected: 1, decorated: 5 });
        expect(found.order).toEqual(['mdag-diff-blur', 'mdag-ground', 'mdag-frames', 'mdag-edges', 'mdag-diff-lines', 'mdag-diff-ghosts', 'mdag-nodes', 'mdag-diff-pulses', 'mdag-diff-copies', 'mdag-controls']);
    });

    test('コピーと本体の光りは、同じ長さで同じ位相。長さは線に合わせて 1.4 秒から 3.2 秒', async ({ page }) => {
        const far = Array.from({ length: 40 }, (_, index) => `- 項目 ${index}\n`).join('');
        await draw(page, doc(`# 計画\n\n- 遠い\n${far}- 甲\n- 近い\n- 乙\n`), doc(`# 計画\n\n${far}- 近い\n- 甲\n- 乙\n    - 遠い\n`));
        const found = await page.evaluate(() => {
            const timing = (element: Element) => {
                const [animation] = element.getAnimations();
                const { duration, iterations } = animation?.effect?.getTiming() ?? {};
                return { duration: Number(duration), forever: iterations === Infinity, startTime: animation?.startTime };
            };
            const all = (selector: string) => [...document.querySelectorAll(selector)].map(timing);
            return { copies: all('.mdag-diff-copy'), glows: all('.mdag-diff-glow') };
        });
        expect(found.copies.length).toBeGreaterThanOrEqual(2);
        expect(found.glows).toEqual(found.copies);
        // ページの時計の 0 から数えるので、いつ作り直しても同じ位相になる
        expect(found.copies.map(({ startTime }) => startTime)).toEqual(found.copies.map(() => 0));
        const durations = found.copies.map(({ duration }) => duration);
        for (const { duration, forever } of found.copies) {
            expect(duration).toBeGreaterThanOrEqual(1400);
            expect(duration).toBeLessThanOrEqual(3200);
            expect(forever).toBe(true);
        }
        expect(Math.max(...durations)).toBe(3200);
        expect(Math.min(...durations)).toBe(1400);
    });

    test('残像か本体が閉じた枝の中なら、線もコピーも出ない。出ているほうは残る。開くと戻る', async ({ page }) => {
        const from = doc('# 計画\n\n- 設計\n    - 動く\n    - 画面\n- 作る\n    - 部品\n');
        const to = doc('# 計画\n\n- 設計\n    - 画面\n- 作る\n    - 部品\n    - 動く\n');
        await draw(page, from, to);
        const look = (...names: string[]) =>
            page.evaluate((names) => {
                const target = window as unknown as LinesPage;
                target.diagram.view.setFolded(names.map(target.idOf));
                const count = (selector: string): number => [...document.querySelectorAll(selector)].filter((element) => element.getClientRects().length > 0).length;
                return { move: count('.mdag-diff-line[data-line="move"]'), copy: count('.mdag-diff-copy'), glow: count('.mdag-diff-glow'), ghost: count('.mdag-diff-ghost'), body: count('.mdag-nodes [data-diff="moved"]') };
            }, names);
        expect(await look()).toEqual({ move: 1, copy: 1, glow: 1, ghost: 1, body: 1 });
        expect(await look('設計')).toEqual({ move: 0, copy: 0, glow: 0, ghost: 0, body: 1 });
        expect(await look('作る')).toEqual({ move: 0, copy: 0, glow: 0, ghost: 1, body: 0 });
        expect(await look('設計', '作る')).toEqual({ move: 0, copy: 0, glow: 0, ghost: 0, body: 0 });
        expect(await look()).toEqual({ move: 1, copy: 1, glow: 1, ghost: 1, body: 1 });
    });

    test('配置が動いている間はコピーを隠し、止まってから新しい場所で作り直す', async ({ page }) => {
        const from = doc('# 計画\n\n- 上\n    - 一\n    - 二\n    - 三\n- 設計\n    - 動く\n    - 画面\n- 作る\n    - 部品\n');
        const to = doc('# 計画\n\n- 上\n    - 一\n    - 二\n    - 三\n- 設計\n    - 画面\n- 作る\n    - 部品\n    - 動く\n');
        await draw(page, from, to, { animate: true });
        const found = await page.evaluate(async () => {
            const target = window as unknown as LinesPage;
            const isShown = (): boolean => (document.querySelector('.mdag-diff-copy')?.getClientRects().length ?? 0) > 0;
            const first = isShown();
            const path = (): string | null | undefined => document.querySelector('.mdag-diff-line[data-line="move"]')?.getAttribute('d');
            const before = path();
            target.diagram.view.setFolded([target.idOf('上')]);
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
            const moving = isShown();
            await target.lab.sleep(900);
            const [copy] = document.querySelectorAll<HTMLElement>('.mdag-diff-copy');
            const [animation] = copy?.getAnimations() ?? [];
            const last = (animation?.effect as KeyframeEffect).getKeyframes().filter((frame) => frame.transform !== undefined).at(-1)?.transform;
            const body = document.querySelector<HTMLElement>('.mdag-nodes [data-diff="moved"]')?.style.transform;
            return { first, moving, after: isShown(), changed: path() !== before, last, body };
        });
        expect(found).toMatchObject({ first: true, moving: false, after: true, changed: true });
        const numbers = (text: string | null | undefined): number[] => (String(text).match(/-?[\d.]+/g) ?? []).map(Number);
        numbers(String(found.last)).forEach((value, index) => expect(Math.abs(value - (numbers(found.body)[index] as number))).toBeLessThan(0.1));
    });

    test('遅れて届いたロゴは、コピーにも出る', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as LinesPage;
                let give = (_: string): void => undefined;
                target.diagram = target.lab.draw(after as string, { diffFrom: before, resolveIcon: () => new Promise((resolve) => (give = resolve)) });
                const first = target.lab.logos('.mdag-diff-copies').length;
                give(target.lab.svg(11));
                await target.lab.sleep(60);
                return [first, target.lab.logos('.mdag-diff-copies')];
            },
            [before, after],
        );
        expect(found).toEqual([0, [11, 11]]);
    });

    test('箱の大きさが変わらない描き直し (広い表の下のロゴ、飾りの付け直し) でも、コピーが替わる', async ({ page }) => {
        const wide = '- 動く :gh:\n    | とても長い見出しの列 | もう 1 つの長い見出しの列 |\n    |---|---|\n    | a | b |\n';
        const head = '    icons: { gh: "set:gh" }\n';
        const found = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as LinesPage;
                let give = (_: string): void => undefined;
                let className = 'first';
                let layouts = 0;
                target.diagram = target.lab.draw(after as string, {
                    diffFrom: before,
                    resolveIcon: () => new Promise((resolve) => (give = resolve)),
                    hooks: { decorateNode: () => ({ className }) },
                    onLayout: () => (layouts += 1),
                });
                const first = layouts;
                give(target.lab.svg(11));
                await target.lab.sleep(60);
                const logos = target.lab.logos('.mdag-diff-copies');
                className = 'second';
                target.diagram.view.refreshDecorations();
                await target.lab.sleep(60);
                const copy = document.querySelector('.mdag-diff-copy');
                return { again: layouts - first, logos, classes: ['first', 'second'].map((name) => copy?.classList.contains(name)) };
            },
            [doc(`# 計画\n\n- 甲\n- 乙\n${wide}`, head), doc(`# 計画\n\n- 甲\n${wide.replace(/^(?=.)/gm, '    ')}- 乙\n`, head)],
        );
        expect(found).toEqual({ again: 0, logos: [11], classes: [false, true] });
    });
});

test.describe('消したあとの図と、薄れている間', () => {
    const before = doc('# 計画\n\n- 甲 $a\n    - 子\n    - 孫 $g\n- 乙 $b\n    - 消える $c\n- 丙 $d\n- 動く $e\n', depends('$a --> $c', '$a --> $d', '$g --> $b'));
    const after = doc('# 計画\n\n- 甲 $a\n    - 子\n    - 孫 $g\n    - 動く $e\n- 乙 $b\n    - 足す $f\n- 丙 $d\n', depends('$a --> $f', '$b --> $d', '$g --> $d'));

    test('既読にすると、線の層も含めて、差分を出さずに描いた図と一致する (線を押せる図、閉じた枝、線の選択)', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as LinesPage;
                // 隠れているノードに残る、最後に描いた場所は比べない
                const shape = (): string =>
                    (document.querySelector('.mdag-canvas')?.outerHTML ?? '').replace(/ style="[^"]*display: none;"/g, '').replace(/ style=""/g, '').replace(/mdag-\d+-arrow/g, 'arrow')
                        // 属性の並びは、付け直した順で変わる (描いた結果は同じ)
                        .replace(/<path([^>]*)>/g, (_, attributes: string) => `<path ${(attributes.match(/[\w-]+="[^"]*"/g) ?? []).sort().join(' ')}>`);
                const wrong: string[] = [];
                for (const interaction of ['view', 'edit'] as const) {
                    for (const folded of [[], [2]]) {
                        for (const selected of [null, 'depends:2>6']) {
                            const act = (diagram: MarkdagDiagram): void => {
                                diagram.view.setFolded(folded);
                                if (selected) diagram.view.selectEdge(selected);
                            };
                            act(lab.draw(after as string, { interaction }));
                            const want = shape();
                            const diagram = lab.draw(after as string, { interaction, diffFrom: before });
                            act(diagram);
                            if (document.querySelectorAll('.mdag-diff-line').length < 4) wrong.push('線がない');
                            await diagram.clearDiff(5);
                            if (shape() !== want) wrong.push(`${interaction} ${folded.join()} ${selected}:\n${want}\n${shape()}`);
                        }
                    }
                }
                return { wrong, rest: document.querySelectorAll('[class*="mdag-diff"], [data-diff], [data-diff-only], [data-diff-yield]').length };
            },
            [before, after],
        );
        expect(found.wrong.slice(0, 1), `${found.wrong.length} 通り`).toEqual([]);
        expect(found.rest).toBe(0);
    });

    test('薄れている間に開いた枝の、新しく出る線には印を付けない', async ({ page }) => {
        const found = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as LinesPage;
                target.diagram = target.lab.draw(after as string, { diffFrom: before });
                target.diagram.view.setFolded([target.idOf('甲')]);
                const brief = (): string[] => target.lines().map(({ mark, role, from, to }) => `${mark} ${role} ${from} > ${to}`);
                const closed = [brief(), target.marked()];
                const cleared = target.diagram.clearDiff(120);
                await Promise.resolve();
                target.diagram.view.setFolded([]);
                const opened = [brief(), target.marked()];
                await cleared;
                return { closed, opened };
            },
            [before, after],
        );
        const [closed, opened] = [found.closed, found.opened] as [string[][], string[][]];
        expect(closed[0]?.length).toBeGreaterThan(0);
        for (const line of opened[0] ?? []) expect(closed[0]).toContain(line);
        for (const line of opened[1] ?? []) expect(closed[1]).toContain(line);
    });

    test('外へ渡す線の番号に、残像の番号 (負の数) が出ない', async ({ page }) => {
        const found = await page.evaluate(
            ([before, after]) => {
                const target = window as unknown as LinesPage;
                const seen: string[] = [];
                target.diagram = target.lab.draw(after as string, {
                    diffFrom: before,
                    onLayout: ({ edges }) => seen.push(...edges.map(({ edge }) => `${edge.source}>${edge.target}`)),
                });
                return seen;
            },
            [before, after],
        );
        expect(found.length).toBeGreaterThan(0);
        expect(found.filter((key) => key.includes('-'))).toEqual([]);
    });

    test('図に描く変化がなければ、差分の線の層もコピーの層も足さない', async ({ page }) => {
        await draw(page, doc('# 計画\n\n- 甲\n').replace('markdag:', 'title: 一\nmarkdag:'), doc('# 計画\n\n- 甲\n').replace('markdag:', 'title: 二\nmarkdag:'));
        expect(await page.evaluate(() => document.querySelectorAll('.mdag-diff-lines, .mdag-diff-copies').length)).toBe(0);
    });
});
