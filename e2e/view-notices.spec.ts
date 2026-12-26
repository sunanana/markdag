// 線とグループの選択、枝の開閉の知らせ。図の側の都合で選択がなくなったら null が 1 回届くこと、知らせの途中で別の操作が済んだら
// 外の操作の知らせを重ねないこと、ほかの知らせの列は変わらないことを、ビルドした配布物で確かめる (先に npm run build)
import { expect, test, type Page } from '@playwright/test';
import type { HookModule, MarkdagDiagram, MarkdagView, RenderOptions } from '../src/core';
import { openLab, requireDist, type LabWindow } from './teardown-probe';

// 知らせの種類。「飾り」は記録しない
type Notice = '線' | 'グループ' | '配置' | '開閉' | '文書' | '飾り';

interface Scene {
    diagram: MarkdagDiagram;
    view: MarkdagView;
    // work の間に届いた知らせ。module は、フックのモジュールに届いたもの
    heard(work: () => unknown): string[];
    module: string[];
    // 次の知らせを記録したあとに、1 度だけ work を行う
    once(notice: Notice, work: () => void): void;
}

interface NoticeWindow extends LabWindow {
    PLAN: string;
    scene(source?: string, options?: RenderOptions): Scene;
    // list の中の text の数
    count(list: string[], text: string): number;
    // グループに属しうるノード (A1、A2、B2) のうち、薄くなっていないもの
    bright(): string[];
}

// ノードの番号: 計画 1、A 2、A1 3、A2 4、B 5、B1 6、B2 7
const PLAN = `---
markdag:
    relations:
        depends:
            - A/A1 --> B
            - A/A2 --> B/B1
    groups:
        g:
            label: 一つ目
            boundary: true
        h:
            label: 二つ目
            boundary: true
---

# 計画

## A
- A1 %g
- A2 %g

## B
- B1
- B2 %h
`;
const LINE = 'depends:3>5';
const OTHER_LINE = 'depends:4>6';

test.beforeAll(requireDist);

test.beforeEach(async ({ page }) => {
    await openLab(page);
    await page.evaluate((plan) => {
        const target = window as unknown as NoticeWindow;
        const { lab } = target;
        target.PLAN = plan;
        target.count = (list, text) => list.filter((item) => item === text).length;
        target.bright = () => [...document.querySelectorAll('#host .mdag-node:not([data-faded]) .mdag-content')].map((node) => node.textContent!.trim()).filter((name) => ['A1', 'A2', 'B2'].includes(name));
        target.scene = (source = plan, options = {}) => {
            const log: string[] = [];
            const waiting: Array<{ notice: Notice; work: () => void }> = [];
            const heard = (notice: Notice, text: string | null): void => {
                if (text !== null) log.push(text);
                const at = waiting.findIndex((item) => item.notice === notice);
                if (at !== -1) waiting.splice(at, 1)[0]!.work();
            };
            const module: string[] = [];
            const hooks: HookModule = {
                decorateNode: () => {
                    heard('飾り', null);
                    return null;
                },
                onDocument: () => heard('文書', '文書'),
                onSelectEdge: ({ edge, byUser }) => void module.push(`線 ${edge ? `${edge.kind}:${edge.from.id}>${edge.to.id}` : null} ${byUser}`),
                onSelectGroup: ({ group, byUser }) => void module.push(`グループ ${group?.id ?? null} ${byUser}`),
            };
            const diagram = lab.core.render(lab.host({ style: 'height: 500px' }), source, { animate: false, hooks, ...options });
            const { view } = diagram;
            view.addHooks({
                onSelectEdge: (edge, byUser) => heard('線', `線 ${edge ? `${edge.edge.kind}:${edge.edge.source}>${edge.edge.target}` : null} ${byUser}`),
                onSelectGroup: (id, byUser) => heard('グループ', `グループ ${id} ${byUser}`),
                onLayout: () => heard('配置', '配置'),
                onFoldChange: (folded, byUser) => heard('開閉', `開閉 [${folded.join()}] ${byUser}`),
            });
            return {
                diagram,
                view,
                module,
                heard: (work) => {
                    log.length = 0;
                    module.length = 0;
                    work();
                    return [...log];
                },
                once: (notice, work) => void waiting.push({ notice, work }),
            };
        };
    }, PLAN);
});

const clickCircle = `(id) => document.querySelector('#host .mdag-fold[data-id="' + id + '"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`;

test('選んだ線が、枝を閉じるか文書の差し替えでなくなると、null が 1 回届く', async ({ page }) => {
    const seen = await page.evaluate(
        ({ LINE, clickCircle }) => {
            const { scene, PLAN } = window as unknown as NoticeWindow;
            const press = (0, eval)(clickCircle) as (id: number) => void;
            const run = (work: (diagram: MarkdagDiagram) => unknown, source = PLAN): unknown => {
                const { diagram, view, heard, module } = scene(source);
                view.selectEdge(LINE);
                const log = heard(() => work(diagram));
                const inModule = [...module];
                const marked = document.querySelector('#host')!.hasAttribute('data-edge-selected');
                const again = heard(() => view.selectEdge(null));
                return { log, module: inModule, marked, again };
            };
            return {
                クリックで閉じる: run(() => press(2)),
                setFolded: run(({ view }) => view.setFolded([2])),
                木の形が同じ文書: run((diagram) => diagram.update(PLAN.replace('            - A/A1 --> B\n', ''))),
                木の形が違う文書: run((diagram) => diagram.update(PLAN.replace('- B2 %h', '- B2 %h\n- B3'))),
                描くノードのない文書: run(({ view }) => {
                    const { parsed, model } = view.getDocument()!;
                    view.setDocument({ ...parsed, nodes: [] }, model, false);
                }),
            };
        },
        { LINE, clickCircle },
    );
    const gone = { module: ['線 null false'], marked: false, again: [] };
    expect(seen).toEqual({
        クリックで閉じる: { ...gone, log: ['線 null false', '配置', '開閉 [2] true'] },
        setFolded: { ...gone, log: ['線 null false', '配置', '開閉 [2] false'] },
        木の形が同じ文書: { ...gone, log: ['線 null false', '配置', '文書'] },
        木の形が違う文書: { ...gone, log: ['線 null false', '配置', '文書'] },
        // 描くものがないので、図の要素の目印は次に描くときに直る
        描くノードのない文書: { ...gone, log: ['線 null false'], marked: true },
    });
});

test('検索が開いた枝の線を選び、次の一致へ移って枝が閉じ直されると、null が 1 回届く', async ({ page }) => {
    await page.evaluate(() => {
        const { scene, PLAN } = window as unknown as NoticeWindow;
        const drawn = scene(PLAN.replace('## A', '## A <!-- markdag: fold -->').replace('- A1', '- A1 さがす').replace('A/A1', 'A/A1 さがす').replace('- B2', '- B2 さがす'));
        (window as unknown as { drawn: Scene }).drawn = drawn;
    });
    await page.mouse.click(600, 480);
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('さがす');
    const folded = (): Promise<string> => page.evaluate(() => (window as unknown as { drawn: Scene }).drawn.view.getFolded().join());
    for (let turn = 0; turn < 3 && (await folded()) !== ''; turn++) await page.keyboard.press('Enter');
    expect(await folded()).toBe('');
    await page.evaluate((key) => {
        const { drawn } = window as unknown as { drawn: Scene };
        drawn.view.selectEdge(key);
        // 記録を空にして、あとから読む
        drawn.heard(() => undefined);
    }, LINE);
    await page.keyboard.press('Enter');
    await expect.poll(folded).toBe('2');
    expect(await page.evaluate(() => (window as unknown as { drawn: Scene }).drawn.module)).toEqual(['線 null false']);
});

test('なくなったのではない選択の知らせの列は変わらない', async ({ page }) => {
    const seen = await page.evaluate(
        ({ LINE, OTHER_LINE }) => {
            const { scene, PLAN } = window as unknown as NoticeWindow;
            const { diagram, view, heard } = scene();
            const click = (selector: string): void => {
                const element = document.querySelector(`#host ${selector}`)!;
                element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            };
            const lineHit = (key: string): string => `.mdag-edge-hit[data-key="${key}"]`;
            return {
                線を選ぶ: heard(() => view.selectEdge(LINE)),
                残る開閉: heard(() => view.setFolded([5])),
                残る開閉を戻す: heard(() => view.setFolded([])),
                残る差し替え: heard(() => diagram.update(PLAN.replace('一つ目', '名前を変えた'))),
                別の線: heard(() => view.selectEdge(OTHER_LINE)),
                グループへ: heard(() => view.selectGroup('g')),
                代表の同じ足し選び: heard(() => view.selectGroups(['g', 'h'])),
                線へ: heard(() => view.selectEdge(LINE)),
                解く: heard(() => view.selectEdge(null)),
                もう一度解く: heard(() => view.selectEdge(null)),
                ない線: heard(() => view.selectEdge('depends:1>7')),
                ないグループ: heard(() => view.selectGroup('ない')),
                クリックで選ぶ: heard(() => click(lineHit(LINE))),
                クリックでグループへ: heard(() => click('.mdag-frame[data-group="g"]')),
                クリックで線へ: heard(() => click(lineHit(LINE))),
                クリックで解く: heard(() => click(lineHit(LINE))),
                グループを選んで差し替え: heard(() => {
                    view.selectGroup('g');
                    diagram.update(PLAN);
                }),
                // グループの線を選んだまま、ない線を選ぶ (グループの選択は外れる)
                グループからない線へ: heard(() => view.selectEdge('depends:1>7')),
            };
        },
        { LINE, OTHER_LINE },
    );
    expect(seen).toEqual({
        線を選ぶ: [`線 ${LINE} false`],
        残る開閉: ['配置', '開閉 [5] false'],
        残る開閉を戻す: ['配置', '開閉 [] false'],
        残る差し替え: ['配置', '文書'],
        別の線: [`線 ${OTHER_LINE} false`],
        グループへ: ['グループ g false', '線 null false'],
        代表の同じ足し選び: [],
        線へ: [`線 ${LINE} false`, 'グループ null false'],
        解く: ['線 null false'],
        もう一度解く: [],
        ない線: ['線 null false'],
        ないグループ: ['グループ ない false'],
        クリックで選ぶ: [`線 ${LINE} true`],
        クリックでグループへ: ['グループ g true', '線 null true'],
        クリックで線へ: [`線 ${LINE} true`, 'グループ null true'],
        クリックで解く: ['線 null true'],
        グループを選んで差し替え: ['グループ g false', '配置', '文書'],
        グループからない線へ: ['線 null false', 'グループ null false'],
    });

    // Esc は、図の上の操作のあとに受ける
    await page.evaluate((key) => {
        const drawn = (window as unknown as NoticeWindow).scene();
        (window as unknown as { drawn: Scene }).drawn = drawn;
        drawn.view.selectEdge(key);
        drawn.heard(() => undefined);
    }, LINE);
    await page.mouse.move(600, 480);
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => (window as unknown as { drawn: Scene }).drawn.module)).toEqual(['線 null true']);
});

test('選んだグループは、枝を閉じて枠が消えても残る。文書からなくなると null が 1 回届く', async ({ page }) => {
    const seen = await page.evaluate(() => {
        const { scene, PLAN } = window as unknown as NoticeWindow;
        const { diagram, view, heard, module } = scene();
        const faded = (): string => [...document.querySelectorAll<HTMLElement>('#host .mdag-node[data-faded]')].filter((node) => node.style.display !== 'none').length.toString();
        view.selectGroup('g');
        const before = faded();
        const close = heard(() => view.setFolded([2]));
        const open = heard(() => view.setFolded([]));
        const after = faded();
        const gone = heard(() => diagram.update(PLAN.replaceAll(' %g', '')));
        const inModule = [...module];
        diagram.update(PLAN);
        view.selectGroups(['g', 'h']);
        const other = heard(() => diagram.update(PLAN.replaceAll(' %h', '')));
        const reshaped = heard(() => diagram.update(PLAN.replace('- B2 %h', '- B2 %h\n- B3')));
        return { before, close, open, after, gone, inModule, other, reshaped };
    });
    expect(seen.before).not.toBe('0');
    expect(seen).toEqual({
        before: seen.before,
        close: ['配置', '開閉 [2] false'],
        open: ['配置', '開閉 [] false'],
        after: seen.before,
        gone: ['グループ null false', '配置', '文書'],
        inModule: ['グループ null false'],
        // 代表が残れば、一緒に選んだグループがなくなっても知らせない
        other: ['配置', '文書'],
        reshaped: ['グループ null false', '配置', '文書'],
    });
});

test('一緒に強調したグループは、文書からなくなると強調が外れ、文書に戻っても戻らない', async ({ page }) => {
    const seen = await page.evaluate(() => {
        const { scene, PLAN, bright } = window as unknown as NoticeWindow;
        const { diagram, view } = scene();
        view.selectGroups(['g', 'h']);
        const both = bright();
        diagram.update(PLAN.replaceAll(' %h', ''));
        const gone = bright();
        diagram.update(PLAN);
        return { both, gone, back: bright() };
    });
    expect(seen).toEqual({ both: ['A1', 'A2', 'B2'], gone: ['A1', 'A2'], back: ['A1', 'A2'] });
});

test('配置となくなった知らせの中で選び直すか外すと、届くのは自分の操作の分だけ', async ({ page }) => {
    const seen = await page.evaluate(
        ({ LINE, OTHER_LINE }) => {
            const { scene, PLAN } = window as unknown as NoticeWindow;
            const run = (prepare: (scene: Scene) => void, work: (scene: Scene) => void): string[] => {
                const drawn = scene();
                drawn.view.selectEdge(LINE);
                prepare(drawn);
                return drawn.heard(() => work(drawn));
            };
            const reshaped = PLAN.replace('- B2 %h', '- B2 %h\n- B3');
            return {
                残る配置の中で外す: run(
                    ({ once, view }) => once('配置', () => view.selectEdge(null)),
                    ({ view }) => view.setFolded([5]),
                ),
                なくなった知らせの中で選び直して外す: run(
                    ({ once, view }) =>
                        once('線', () => {
                            view.selectEdge('tree:1>2');
                            view.selectEdge(null);
                        }),
                    ({ view }) => view.setFolded([2]),
                ),
                なくなった知らせの中で選び直す: run(
                    ({ once, view }) => once('線', () => view.selectEdge('tree:1>2')),
                    ({ view }) => view.setFolded([2]),
                ),
                選び替えの中で描き直す: run(
                    ({ once, diagram }) => once('グループ', () => void diagram.update(`${PLAN}\n`)),
                    ({ view }) => view.selectGroup('g'),
                ),
                選び替えの中で開閉する: run(
                    ({ once, view }) => once('グループ', () => view.setFolded([2])),
                    ({ view }) => view.selectGroup('g'),
                ),
                選び替えの中で選び直す: run(
                    ({ once, view }) => once('グループ', () => view.selectEdge(OTHER_LINE)),
                    ({ view }) => view.selectGroup('g'),
                ),
                選び替えの中で選び直して外す: run(
                    ({ once, view }) =>
                        once('グループ', () => {
                            view.selectEdge(OTHER_LINE);
                            view.selectEdge(null);
                        }),
                    ({ view }) => view.selectGroup('g'),
                ),
                選び替えの中でグループだけを足す: run(
                    ({ once, view }) => once('グループ', () => view.selectGroups(['g', 'h'])),
                    ({ view }) => view.selectGroup('g'),
                ),
                差し替えの途中の飾りで選び直す: run(
                    ({ once, view }) => once('飾り', () => view.selectEdge(OTHER_LINE)),
                    ({ diagram }) => void diagram.update(reshaped),
                ),
                差し替えの途中の飾りで選び直して外す: run(
                    ({ once, view }) =>
                        once('飾り', () => {
                            view.selectEdge(OTHER_LINE);
                            view.selectEdge(null);
                        }),
                    ({ diagram }) => void diagram.update(reshaped),
                ),
                差し替えの途中の飾りでグループを選ぶ: run(
                    ({ once, view }) => once('飾り', () => view.selectGroup('g')),
                    ({ diagram }) => void diagram.update(reshaped),
                ),
                グループからの選び替えの中で選び直して外す: run(
                    ({ once, view }) => {
                        view.selectGroup('g');
                        once('線', () => {
                            view.selectGroup('h');
                            view.selectGroup(null);
                        });
                    },
                    ({ view }) => view.selectEdge(LINE),
                ),
                グループの差し替えの途中の飾りで選び直して外す: run(
                    ({ once, view }) => {
                        view.selectGroup('g');
                        once('飾り', () => {
                            view.selectGroup('h');
                            view.selectGroup(null);
                        });
                    },
                    ({ diagram }) => void diagram.update(reshaped),
                ),
            };
        },
        { LINE, OTHER_LINE },
    );
    expect(seen).toEqual({
        残る配置の中で外す: ['配置', '線 null false', '開閉 [5] false'],
        なくなった知らせの中で選び直して外す: ['線 null false', '線 tree:1>2 false', '線 null false', '配置', '開閉 [2] false'],
        なくなった知らせの中で選び直す: ['線 null false', '線 tree:1>2 false', '配置', '開閉 [2] false'],
        選び替えの中で描き直す: ['グループ g false', '配置', '文書', '線 null false'],
        選び替えの中で開閉する: ['グループ g false', '配置', '開閉 [2] false', '線 null false'],
        選び替えの中で選び直す: ['グループ g false', `線 ${OTHER_LINE} false`, 'グループ null false'],
        選び替えの中で選び直して外す: ['グループ g false', `線 ${OTHER_LINE} false`, 'グループ null false', '線 null false'],
        選び替えの中でグループだけを足す: ['グループ g false', '線 null false'],
        差し替えの途中の飾りで選び直す: [`線 ${OTHER_LINE} false`, '配置', '文書'],
        差し替えの途中の飾りで選び直して外す: [`線 ${OTHER_LINE} false`, '線 null false', '配置', '文書'],
        差し替えの途中の飾りでグループを選ぶ: ['グループ g false', '線 null false', '配置', '文書'],
        グループからの選び替えの中で選び直して外す: [`線 ${LINE} false`, 'グループ h false', '線 null false', 'グループ null false'],
        グループの差し替えの途中の飾りで選び直して外す: ['グループ h false', 'グループ null false', '配置', '文書'],
    });
});

test('なくなった知らせと配置の中で別の文書に替えると、届くのも画面に残るのも新しい文書の分だけ', async ({ page }) => {
    const seen = await page.evaluate((LINE) => {
        const { scene, PLAN } = window as unknown as NoticeWindow;
        const next = '# 別の計画\n\n## 甲\n- あ\n    > 詳細\n- い\n';
        const run = (notice: Notice, source: string | null, work: (scene: Scene) => void = ({ view }) => view.setFolded([2])): unknown => {
            const drawn = scene();
            const { diagram, view, heard, once } = drawn;
            view.selectEdge(LINE);
            once(notice, () => {
                if (source !== null) return void diagram.update(source);
                const { parsed, model } = view.getDocument()!;
                view.setDocument({ ...parsed, nodes: [] }, model, false);
            });
            const log = heard(() => work(drawn));
            const nodes = [...document.querySelectorAll('#host .mdag-node')].length;
            return { log, folded: view.getFolded().join(), nodes, root: view.getDocument()!.parsed.nodes[0]?.refText ?? null, controls: document.querySelectorAll('#host .mdag-fold').length, popover: !document.querySelector<HTMLElement>('#host .mdag-popover')!.hidden };
        };
        return {
            なくなった知らせの中で: run('線', next),
            配置の中で: run('配置', next),
            なくなった知らせの中で空の文書に: run('線', null),
            差し替えの知らせの中で: run('線', next, ({ diagram }) => void diagram.update(PLAN.replace('- B2 %h', '- B2 %h\n- B3'))),
            差し替えの配置の中で: run('配置', next, ({ diagram }) => void diagram.update(PLAN.replace('- B2 %h', '- B2 %h\n- B3'))),
        };
    }, LINE);
    const drawn = { folded: '', nodes: 4, root: '別の計画', controls: 2, popover: false };
    expect(seen).toEqual({
        なくなった知らせの中で: { ...drawn, log: ['線 null false', '配置', '文書'] },
        // 配置の知らせは、替える前の 1 回と新しい文書の 1 回
        配置の中で: { ...drawn, log: ['線 null false', '配置', '配置', '文書'] },
        なくなった知らせの中で空の文書に: { folded: '', nodes: 0, root: null, controls: 0, popover: false, log: ['線 null false'] },
        差し替えの知らせの中で: { ...drawn, log: ['線 null false', '配置', '文書'] },
        差し替えの配置の中で: { ...drawn, log: ['線 null false', '配置', '配置', '文書'] },
    });
});

test('差し替えの途中で別の文書に替えても、全体表示、吹き出し、検索の一致は新しい文書のもの', async ({ page }) => {
    const next = '# 別の計画\n\n## 甲\n- あ さがす\n    > 詳細\n- い\n- う さがす\n';
    for (const notice of ['線', '配置'] as const) {
        await page.evaluate(() => {
            const target = window as unknown as NoticeWindow & { drawn: Scene };
            target.drawn = target.scene();
        });
        await page.mouse.click(600, 480);
        await page.keyboard.press('ControlOrMeta+f');
        await page.keyboard.type('さがす');
        const seen = await page.evaluate(
            ({ notice, next, LINE }) => {
                const target = window as unknown as NoticeWindow & { drawn: Scene };
                const { diagram, view, heard, once } = target.drawn;
                view.selectEdge(LINE);
                once(notice, () => void diagram.update(next));
                const log = heard(() => void diagram.update(target.PLAN.replace('- B2 %h', '- B2 %h\n- B3 さがす')));
                const marks = [...document.querySelectorAll('#host .mdag-node[data-search-hit]')].map((node) => (node as HTMLElement).querySelector('.mdag-content')!.textContent!.trim());
                view.fit();
                const fitted = view.getTransform();
                const fresh = target.scene(next);
                fresh.view.fit();
                return { documents: target.count(log, '文書'), marks, sameFit: JSON.stringify(fitted) === JSON.stringify(fresh.view.getTransform()) };
            },
            { notice, next, LINE },
        );
        expect(seen, notice).toMatchObject({ documents: 1, sameFit: true });
        expect(seen.marks.map((mark) => mark.replace(/\s+/g, ' ').split(' ')[0]), notice).toEqual(['あ', 'う']);
    }
});

test('出したままの吹き出しは、なくなった知らせの中で別の文書に替えると、同じ番号のノードに出直さない', async ({ page }) => {
    const seen = await page.evaluate((LINE) => {
        const { scene, PLAN } = window as unknown as NoticeWindow;
        const source = PLAN.replace('- A1 %g', '- A1 %g\n    > 前の詳細');
        const shown = (): string | null => {
            const popover = document.querySelector<HTMLElement>('#host .mdag-popover')!;
            return popover.hidden ? null : popover.textContent!.trim();
        };
        const run = (work: (scene: Scene) => void): Array<string | null> => {
            const drawn = scene(source);
            document.querySelector<HTMLElement>('#host .mdag-note-mark')!.click();
            drawn.view.selectEdge(LINE);
            const before = shown();
            drawn.once('線', () => work(drawn));
            drawn.diagram.update(source.replace('            - A/A1 --> B\n', ''));
            return [before, shown()];
        };
        return {
            替えない: run(() => undefined),
            // 番号 3 のノードに詳細がある
            別の文書に替える: run(({ diagram }) => void diagram.update('# 別の計画\n\n## 甲\n- あ\n    > 新しい詳細\n- い\n')),
        };
    }, LINE);
    expect(seen).toEqual({ 替えない: ['前の詳細', '前の詳細'], 別の文書に替える: ['前の詳細', null] });
});

test('なくなった知らせの中で、選び直す、閉じる、差し替える、片付ける、をしても、知らせは決めたとおりで例外が出ない', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const seen = await page.evaluate((LINE) => {
        const { scene, PLAN } = window as unknown as NoticeWindow;
        const run = (work: (scene: Scene) => void): string[] => {
            const drawn = scene();
            drawn.view.selectEdge(LINE);
            drawn.once('線', () => work(drawn));
            return drawn.heard(() => drawn.view.setFolded([2]));
        };
        return {
            枝を閉じる: run(({ view }) => view.setFolded([2, 5])),
            開閉の保たれる差し替え: run(({ diagram }) => void diagram.update(`${PLAN}\n`)),
            開閉が初めに戻る差し替え: run(({ diagram }) => void diagram.update(PLAN.replace('- B2 %h', '- B2 %h\n- B3'))),
            片付ける: run(({ diagram }) => diagram.destroy()),
        };
    }, LINE);
    expect(seen).toEqual({
        // 外の配置は、もう済んだ新しい配置を知らせ直さない
        枝を閉じる: ['線 null false', '配置', '開閉 [2,5] false'],
        // 見る人の操作が、知らせのないまま消えない
        開閉の保たれる差し替え: ['線 null false', '配置', '文書', '開閉 [2] false'],
        開閉が初めに戻る差し替え: ['線 null false', '配置', '文書'],
        片付ける: ['線 null false'],
    });
    expect(errors).toEqual([]);
});

test('配置の中で同じ枝を閉じ直すと、同じ開閉の状態は 1 度だけ届く', async ({ page }) => {
    const seen = await page.evaluate((clickCircle) => {
        const { scene } = window as unknown as NoticeWindow;
        const press = (0, eval)(clickCircle) as (id: number) => void;
        const operations: Record<string, (view: MarkdagView) => void> = {
            revealNode: (view) => view.revealNode(3),
            ensureVisible: (view) => view.ensureVisible(3),
            focusNode: (view) => view.focusNode(3, 1),
            setFolded: (view) => view.setFolded([]),
            expandAll: (view) => view.expandAll(),
            クリック: () => press(2),
        };
        const run = (during: (view: MarkdagView) => void): Record<string, string> =>
            Object.fromEntries(
                Object.entries(operations).map(([name, operate]) => {
                    const { view, heard, once } = scene();
                    view.setFolded([2]);
                    once('配置', () => during(view));
                    return [name, heard(() => operate(view)).filter((item) => item !== '配置').join('、')];
                }),
            );
        return {
            閉じ直す: run((view) => view.setFolded([2])),
            // 途中で 2 回変えて、外の操作と同じ状態に戻す
            変えて戻す: run((view) => {
                view.setFolded([5]);
                view.setFolded([]);
            }),
            丸で変えて戻す: run(() => {
                press(5);
                press(5);
            }),
        };
    }, clickCircle);
    const names = ['revealNode', 'ensureVisible', 'focusNode', 'setFolded', 'expandAll', 'クリック'];
    expect(seen).toEqual({
        閉じ直す: Object.fromEntries(names.map((name) => [name, '開閉 [2] false'])),
        変えて戻す: Object.fromEntries(names.map((name) => [name, '開閉 [5] false、開閉 [] false'])),
        丸で変えて戻す: Object.fromEntries(names.map((name) => [name, '開閉 [5] true、開閉 [] true'])),
    });
});

test('検索の移動で枝が開く配置の中で開閉しても、同じ知らせが続けて 2 度届かない', async ({ page }) => {
    for (const way of ['閉じ直す', '変えて戻す'] as const) {
        await page.evaluate((way) => {
            const target = window as unknown as NoticeWindow & { drawn: Scene; folds: string[] };
            target.drawn = target.scene(target.PLAN.replace('## A', '## A <!-- markdag: fold -->').replace('- A1', '- A1 さがす').replace('A/A1', 'A/A1 さがす'));
            const { view, once } = target.drawn;
            target.folds = [];
            view.addHooks({ onFoldChange: (folded, byUser) => void target.folds.push(`[${folded.join()}] ${byUser}`) });
            once('配置', () => {
                if (way === '閉じ直す') view.setFolded([2]);
                else {
                    view.setFolded([5]);
                    view.setFolded([]);
                }
            });
        }, way);
        await page.mouse.click(600, 480);
        await page.keyboard.press('ControlOrMeta+f');
        await page.keyboard.type('さがす');
        await page.keyboard.press('Enter');
        await expect.poll(() => page.evaluate(() => (window as unknown as { folds: string[] }).folds.length), way).toBeGreaterThan(0);
        const folds = await page.evaluate(() => (window as unknown as { folds: string[] }).folds);
        expect(
            folds.filter((item, index) => item === folds[index - 1]),
            `${way} ${folds.join(' ')}`,
        ).toEqual([]);
    }
});

test('検索が開いた枝は、全部開く途中の配置で別の枝を閉じると開いたまま残り、開閉が初めに戻る文書に替えると閉じ直す', async ({ page }) => {
    const folded = (): Promise<string> => page.evaluate(() => (window as unknown as { drawn: Scene }).drawn.view.getFolded().join());
    for (const [way, left] of [
        ['別の枝を閉じる', '5'],
        ['文書を替える', '2'],
    ] as const) {
        await page.evaluate(() => {
            const target = window as unknown as NoticeWindow & { drawn: Scene };
            target.drawn = target.scene(target.PLAN.replace('# 計画', '# 計画 さがす').replace('## A', '## A <!-- markdag: fold -->').replace('- A1', '- A1 さがす').replace('A/A1', 'A/A1 さがす'));
        });
        await page.mouse.click(600, 480);
        await page.keyboard.press('ControlOrMeta+f');
        await page.keyboard.type('さがす');
        for (let turn = 0; turn < 3 && (await folded()) !== ''; turn++) await page.keyboard.press('Enter');
        expect(await folded(), way).toBe('');
        await page.evaluate((way) => {
            const { diagram, view, once } = (window as unknown as { drawn: Scene }).drawn;
            once('配置', () => {
                if (way === '別の枝を閉じる') view.setFolded([5]);
                else diagram.update(diagram.source.replace('- B2 %h', '- B2 %h\n- B3'));
            });
            view.expandAll();
        }, way);
        // 次の一致 (根) へ移る。使う人が開けた枝でなければ、検索が閉じ直す
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
        expect(await folded(), way).toBe(left);
    }
});

test('全部開くと初めに戻すは、変わらなくても毎回届く。移動の途中で文書を差し替えると、知らせも移動もしない', async ({ page }) => {
    const seen = await page.evaluate(() => {
        const { scene, PLAN } = window as unknown as NoticeWindow;
        const { view, heard } = scene();
        const twice = heard(() => {
            view.expandAll();
            view.expandAll();
            view.resetFold();
            view.setFolded([]);
        });
        const inner = (['expandAll', 'resetFold'] as const).map((name) => {
            const drawn = scene();
            drawn.view.setFolded([2]);
            drawn.once('配置', () => drawn.view[name]());
            return drawn.heard(() => drawn.view.revealNode(3)).filter((item) => item !== '配置');
        });
        const moves = (['focusNode', 'ensureVisible'] as const).map((name) => {
            const drawn = scene();
            drawn.view.setFolded([2]);
            // 移るなら表示位置が変わる所に置く
            drawn.view.setTransform({ x: -5000, y: -5000, k: 0.5 });
            const before = JSON.stringify(drawn.view.getTransform());
            drawn.once('配置', () => void drawn.diagram.update(`${PLAN}\n`));
            const log = drawn.heard(() => (name === 'focusNode' ? drawn.view.focusNode(3, 1) : drawn.view.ensureVisible(3)));
            return { log, moved: JSON.stringify(drawn.view.getTransform()) !== before, folded: drawn.view.getFolded().join() };
        });
        return { twice, inner, moves };
    });
    expect(seen.twice).toEqual(['配置', '開閉 [] false', '配置', '開閉 [] false', '配置', '開閉 [] false']);
    expect(seen.inner).toEqual([['開閉 [] false'], ['開閉 [] false']]);
    const still = { log: ['配置', '配置', '文書'], moved: false, folded: '' };
    expect(seen.moves).toEqual([still, still]);
});

test('選択を替える確かめの途中で、もうその選択になっていれば、知らせは 1 回だけ。知らせる線は、確かめのあとの配置のもの', async ({ page }) => {
    const seen = await page.evaluate(
        ({ LINE, OTHER_LINE }) => {
            const { scene, PLAN } = window as unknown as NoticeWindow;
            const without = PLAN.replaceAll(' %g', '').replace('            - A/A1 --> B\n', '');
            const works: Record<string, (drawn: Scene) => void> = {
                枝を閉じる: ({ view }) => view.setFolded([2]),
                文書から消す: ({ diagram }) => void diagram.update(without),
                自分で外す: ({ view }) => {
                    view.selectEdge(null);
                    view.selectGroup(null);
                },
            };
            const result: Record<string, string[]> = {};
            for (const [name, work] of Object.entries(works)) {
                for (const kind of ['線', 'グループ'] as const) {
                    // 枝を閉じてもグループの選択は残る
                    if (name === '枝を閉じる' && kind === 'グループ') continue;
                    for (const way of ['メソッド', '何もない所のクリック'] as const) {
                        const drawn = scene();
                        const { view } = drawn;
                        if (kind === '線') view.selectEdge(LINE);
                        else view.selectGroup('g');
                        let armed = true;
                        const ask = (): boolean => {
                            if (armed) {
                                armed = false;
                                work(drawn);
                            }
                            return true;
                        };
                        view.addHooks({ beforeSelectEdge: ask, beforeSelectGroup: ask });
                        const log = drawn.heard(() => {
                            if (way === 'メソッド') (kind === '線' ? view.selectEdge(null) : view.selectGroup(null));
                            else document.querySelector('#host .mdag-viewport')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                        });
                        result[`${name} ${kind} ${way}`] = log.filter((item) => item.startsWith('線') || item.startsWith('グループ'));
                    }
                }
            }
            // 別の線を選ぶ確かめの途中で配置が変わると、届くのは新しい配置の線
            const drawn = scene();
            let edges: readonly unknown[] = [];
            let heard: unknown = null;
            drawn.view.addHooks({
                beforeSelectEdge: () => {
                    drawn.view.setFolded([5]);
                    return true;
                },
                onLayout: (snapshot) => void (edges = snapshot.edges),
                onSelectEdge: (edge) => void (heard = edge),
            });
            drawn.view.selectEdge(LINE);
            const fresh = edges.includes(heard);
            // 選ぶ線が確かめの途中で消えると、前の選択が外れた知らせの 1 回だけ
            const gone = scene();
            gone.view.selectEdge(OTHER_LINE);
            gone.view.addHooks({
                beforeSelectEdge: () => {
                    gone.view.setFolded([2]);
                    return true;
                },
            });
            return { result, fresh, gone: gone.heard(() => gone.view.selectEdge(LINE)) };
        },
        { LINE, OTHER_LINE },
    );
    expect(seen).toEqual({
        result: Object.fromEntries(
            ['枝を閉じる 線', '文書から消す 線', '文書から消す グループ', '自分で外す 線', '自分で外す グループ'].flatMap((name) => ['メソッド', '何もない所のクリック'].map((way) => [`${name} ${way}`, [`${name.endsWith('グループ') ? 'グループ' : '線'} null false`]])),
        ),
        fresh: true,
        gone: ['線 null false', '配置', '開閉 [2] false'],
    });
});

test('グループをまとめて選ぶ確かめの途中で、同じ代表だけが選ばれても、一緒に強調するグループは頼んだとおり', async ({ page }) => {
    const seen = await page.evaluate(() => {
        const { scene, bright } = window as unknown as NoticeWindow;
        const { view, heard } = scene();
        let armed = true;
        view.addHooks({
            beforeSelectGroup: () => {
                if (armed) {
                    armed = false;
                    view.selectGroup('g');
                }
                return true;
            },
        });
        return { log: heard(() => view.selectGroups(['g', 'h'])), bright: bright() };
    });
    expect(seen).toEqual({ log: ['グループ g false'], bright: ['A1', 'A2', 'B2'] });
});

test('なくなった知らせの受け口が例外を投げても、ほかの受け口と操作の続きは止まらず、例外は console.error に出る', async ({ page }) => {
    const { seen, errors } = await page.evaluate((LINE) => {
        const { scene, PLAN } = window as unknown as NoticeWindow;
        const errors: string[] = [];
        console.error = (...args: unknown[]) => void errors.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
        const without = PLAN.replaceAll(' %g', '').replace('            - A/A1 --> B\n', '');
        const drawing = (): string => JSON.stringify([...document.querySelectorAll('#host .mdag-edge, #host .mdag-node, #host .mdag-frame')].map((element) => [element.getAttribute('data-key') ?? element.getAttribute('data-id'), element.getAttribute('d'), element.getAttribute('style')]));
        const works: Record<string, (drawn: Scene) => unknown> = {
            枝を閉じる: ({ view }) => view.setFolded([2]),
            差し替え: ({ diagram }) => diagram.update(without),
        };
        const seen = Object.entries(works).flatMap(([name, work]) =>
            (['線', 'グループ'] as const).flatMap((kind) => {
                if (name === '枝を閉じる' && kind === 'グループ') return [];
                const clean = scene();
                work(clean);
                clean.view.fit();
                const wanted = drawing();
                const drawn = scene();
                const { view } = drawn;
                if (kind === '線') view.selectEdge(LINE);
                else view.selectGroup('g');
                const later: string[] = [];
                const fail = (chosen: unknown): void => {
                    if (chosen === null) throw new Error(`アプリの例外 ${name} ${kind}`);
                };
                const remove = view.addHooks({ onSelectEdge: fail, onSelectGroup: fail });
                view.addHooks({ onSelectEdge: () => void later.push('線'), onSelectGroup: () => void later.push('グループ') });
                const log = drawn.heard(() => work(drawn));
                view.fit();
                const same = drawing() === wanted;
                remove();
                const next = drawn.heard(() => view.setFolded([5]));
                return [{ name, kind, same, log, later, next }];
            }),
        );
        return { seen, errors };
    }, LINE);
    const next = ['配置', '開閉 [5] false'];
    expect(seen).toEqual([
        { name: '枝を閉じる', kind: '線', same: true, log: ['線 null false', '配置', '開閉 [2] false'], later: ['線'], next },
        { name: '差し替え', kind: '線', same: true, log: ['線 null false', '配置', '文書'], later: ['線'], next },
        { name: '差し替え', kind: 'グループ', same: true, log: ['グループ null false', '配置', '文書'], later: ['グループ'], next },
    ]);
    expect(errors.map((text) => /アプリの例外 (\S+ \S+)/.exec(text)?.[1] ?? text)).toEqual(['枝を閉じる 線', '差し替え 線', '差し替え グループ']);
});

test('見る人かアプリが選んだときの受け口の例外は、今までどおり呼んだ側に届く', async ({ page }) => {
    const thrown = await page.evaluate((LINE) => {
        const { view } = (window as unknown as NoticeWindow).scene();
        const fail = (): void => {
            throw new Error('アプリの例外');
        };
        view.addHooks({ onSelectEdge: fail, onSelectGroup: fail });
        return [() => view.selectEdge(LINE), () => view.selectEdge(null), () => view.selectGroup('g'), () => view.selectGroup(null)].map((run) => {
            try {
                run();
                return null;
            } catch (error) {
                return (error as Error).message;
            }
        });
    }, LINE);
    expect(thrown).toEqual(['アプリの例外', 'アプリの例外', 'アプリの例外', 'アプリの例外']);
});

test('検索を開いたまま、なくなった知らせの受け口が例外を投げても、検索は替わった文書を数える', async ({ page }) => {
    await page.evaluate((LINE) => {
        const target = window as unknown as NoticeWindow & { drawn: Scene };
        target.drawn = target.scene();
        const { view } = target.drawn;
        target.lab.core.attachSearch(view).open();
        view.selectEdge(LINE);
        view.addHooks({
            onSelectEdge: (edge) => {
                if (edge === null) throw new Error('アプリの例外');
            },
        });
    }, LINE);
    const input = page.locator('#host .mdag-search-input');
    const count = page.locator('#host .mdag-search-count');
    await input.fill('A1');
    await expect(count).toHaveText('1 / 1');
    await page.evaluate(() => {
        try {
            (window as unknown as { drawn: Scene }).drawn.diagram.update('# 次\n## 組\n- ZZZ\n- ZZZ\n');
        } catch {
            // 投げても投げなくても、検索の数を見る
        }
    });
    await expect(count).toHaveText('0 件');
    await input.fill('ZZZ');
    await expect(count).toHaveText('1 / 2');
    await expect(page.locator('#host [data-search-hit]')).toHaveCount(2);
});

test('吹き出しを閉じた知らせの中で、別の文書に替えるか片付けると、外の操作はそこでやめる', async ({ page }) => {
    const seen = await page.evaluate((LINE) => {
        const { scene, PLAN, lab } = window as unknown as NoticeWindow;
        const first = PLAN.replace('- A1 %g', '- A1 %g\n    > 詳細');
        const second = first.replace('# 計画', '# 二つ目').replace('A/A1 --> B', 'A/A1 --> B/B1');
        const third = first.replace('# 計画', '# 三つ目');
        const starts: Record<string, (drawn: Scene) => unknown> = {
            差し替え: ({ diagram }) => diagram.update(second),
            // 吹き出しを出しているノードのある枝を閉じる
            枝を閉じる: ({ view }) => view.setFolded([2]),
        };
        const inner: Record<string, (drawn: Scene) => unknown> = {
            別の文書: ({ diagram }) => diagram.update(third),
            枝を開く: ({ view }) => view.setFolded([]),
            片付ける: ({ diagram }) => diagram.destroy(),
        };
        return Object.entries(starts).flatMap(([start, run]) =>
            Object.entries(inner).flatMap(([name, act]): Array<Record<string, unknown>> => {
                if (start === '差し替え' && name === '枝を開く') return [];
                const errors: string[] = [];
                const drawn = scene(first, { onHookError: (error) => void errors.push(String(error)) });
                const { diagram, view, module } = drawn;
                view.selectEdge(LINE);
                document.querySelector('#host .mdag-node[data-id="3"] .mdag-note-mark')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                view.addHooks({ onDetailsHide: () => void act(drawn) });
                const log = drawn.heard(() => {
                    try {
                        run(drawn);
                    } catch (error) {
                        errors.push(String(error));
                    }
                });
                const told = [...module];
                if (name === '片付ける') return [{ start, name, log, module: told, errors, left: document.querySelector('#host')!.childElementCount }];
                // 画面のノードと線は、最後の原文と開閉で 1 回で描いた図と同じ
                const drawing = (): string => JSON.stringify([...document.querySelectorAll('#host .mdag-edge, #host .mdag-node')].filter((element) => (element as HTMLElement).style.display !== 'none').map((element) => [element.getAttribute('data-key') ?? element.getAttribute('data-id'), element.getAttribute('d'), element.textContent]));
                view.selectEdge(null);
                view.fit();
                const now = drawing();
                const { source } = diagram;
                const folded = view.getFolded();
                const clean = lab.core.render(lab.host({ style: 'height: 500px' }), source, { animate: false });
                clean.view.setFolded(folded);
                clean.view.fit();
                return [{ start, name, log, module: told, errors, title: source.match(/# (.+)/)![1], drawn: view.getDocument()!.parsed.nodes[0]!.refText, folded, same: now === drawing() }];
            }),
        );
    }, LINE);
    // 枝を開閉しただけなら、外の操作は、替わった開閉のまま配置を続ける (開閉の知らせは重ねない)
    const kept = { module: [], errors: [], same: true };
    expect(seen).toEqual([
        { start: '差し替え', name: '別の文書', log: ['配置', '文書'], title: '三つ目', drawn: '三つ目', folded: [], ...kept },
        { start: '差し替え', name: '片付ける', log: [], module: [], errors: [], left: 0 },
        { start: '枝を閉じる', name: '別の文書', log: ['線 null false', '配置', '文書', '開閉 [2] false'], title: '三つ目', drawn: '三つ目', folded: [2], ...kept, module: ['線 null false'] },
        { start: '枝を閉じる', name: '枝を開く', log: ['配置', '開閉 [] false', '配置'], title: '計画', drawn: '計画', folded: [], ...kept },
        { start: '枝を閉じる', name: '片付ける', log: [], module: [], errors: [], left: 0 },
    ]);
});
