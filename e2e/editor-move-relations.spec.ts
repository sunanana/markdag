// 付け替えのドラッグと relations の線: 重ねた時点の知らせ (ポインタに付いてくる箱の行と、図の中の赤い点線)、離したあとの原文と図とスナックバー、
// 元に戻す・やり直す、やめ方ごとに見た目が残らないこと、箱が図の端で切れないこと、ドラッグの途中で図だけが動いたとき。
// 書き換えの決まりそのものはコアのテストが見る。ビルドした配布物の markdag/editor で確かめる
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { EditorOptions, MarkdagEditor } from '../src/editor';
import type { EditorHarness } from './editor-harness';

// tree は図のいる木 (ページか ShadowRoot)、frame は図を入れた、スクロールする枠
type EditorWindow = Window & { editorHarness: EditorHarness; editor: MarkdagEditor; tree: Document | ShadowRoot; frame?: HTMLElement };
type Point = [number, number];

const doc = (relations: string[], ...body: string[]): string =>
    [...(relations.length === 0 ? ['---', 'markdag:', '---'] : ['---', 'markdag:', '    relations:', ...relations.map((line) => `        ${line}`), '---']), '', ...body, ''].join('\n');

const SIMPLE_LINES = ['depends:', '    - 設計 --> 実装'];
const SIMPLE = doc(SIMPLE_LINES, '# 計画', '', '- 設計', '    - 画面の設計', '- 実装', '- 公開');
const NESTED = doc(SIMPLE_LINES, '# 計画', '', '- 準備', '    - 調査', '- 開発', '    - 設計', '        - 画面の設計', '    - 実装', '        - 画面の実装', '    - テスト');
const JOIN_LINES = ['join:', '    - 画面 & サーバー --> 結合テスト'];
const flowLines = (chain: string): string[] => ['chain:', `    - ${chain}`, ...JOIN_LINES];
const FLOW_LINES = flowLines('企画 --> 設計 --> 実装 --> 公開');
const FLOW = doc(FLOW_LINES, '# アプリの開発', '', '- 企画', '- 設計', '- 実装', '    - 画面', '    - サーバー', '    - 結合テスト', '- 公開');
const FORK_LINES = ['fork:', '    - 設計 --> 実装 & 記録'];
const INSIDE_LINES = ['depends:', '    - 画面の設計 --> 実装', '    - 設計/* & 調査 --> テスト', '    - 設計 --> レビュー', '    - レビュー --> 実装', ...FORK_LINES];
const INSIDE = doc(INSIDE_LINES, '# 計画', '', '- 調査', '- 設計', '    - 画面の設計', '- レビュー', '- 実装', '- テスト', '- 記録');

interface Move {
    from: string;
    to: string;
    // 箱の、名前と「〜の子にする」に続く行
    rows: string[];
    // 赤い点線になる線
    dotted: string[];
    // スナックバーの、「〜の下へ移しました」に続く文
    notice: string | null;
    after: string;
}
const removes = (...lines: string[]): string[] => lines.map((line) => `線「${line}」は消える`);

const FLOW_CHILDREN = ['    - 画面', '    - サーバー', '    - 結合テスト'];
const FLOW_NO_JOIN = ['chain:', '    - 企画 --> 設計 --> 実装 --> 公開', 'depends:', '    - サーバー --> 結合テスト'];
const EXAMPLES: Array<{ name: string; source: string; moves: Move[] }> = [
    {
        name: '線が 1 本だけの文書',
        source: SIMPLE,
        moves: [
            {
                from: '設計',
                to: '実装',
                rows: removes('設計 --> 実装'),
                dotted: ['depends:設計>実装'],
                notice: '輪になるので、線「設計 --> 実装」を消しました',
                after: doc([], '# 計画', '', '- 実装', '    - 設計', '        - 画面の設計', '- 公開'),
            },
            {
                from: '実装',
                to: '設計',
                rows: removes('設計 --> 実装'),
                dotted: ['depends:設計>実装'],
                notice: '親子の線と重なるので、線「設計 --> 実装」を消しました',
                after: doc([], '# 計画', '', '- 設計', '    - 画面の設計', '    - 実装', '- 公開'),
            },
        ],
    },
    {
        name: '線が 1 段深い所にある文書',
        source: NESTED,
        moves: [
            {
                from: '設計',
                to: '実装',
                rows: removes('設計 --> 実装'),
                dotted: ['depends:設計>実装'],
                notice: '輪になるので、線「設計 --> 実装」を消しました',
                after: doc([], '# 計画', '', '- 準備', '    - 調査', '- 開発', '    - 実装', '        - 画面の実装', '        - 設計', '            - 画面の設計', '    - テスト'),
            },
            {
                from: '実装',
                to: '設計',
                rows: removes('設計 --> 実装'),
                dotted: ['depends:設計>実装'],
                notice: '親子の線と重なるので、線「設計 --> 実装」を消しました',
                after: doc([], '# 計画', '', '- 準備', '    - 調査', '- 開発', '    - 設計', '        - 画面の設計', '        - 実装', '            - 画面の実装', '    - テスト'),
            },
            {
                from: '設計',
                to: '画面の実装',
                rows: removes('設計 --> 実装'),
                dotted: ['depends:設計>実装'],
                notice: '輪になるので、線「設計 --> 実装」を消しました',
                after: doc([], '# 計画', '', '- 準備', '    - 調査', '- 開発', '    - 実装', '        - 画面の実装', '            - 設計', '                - 画面の設計', '    - テスト'),
            },
            {
                from: '設計',
                to: 'テスト',
                rows: [],
                dotted: [],
                notice: null,
                after: doc(SIMPLE_LINES, '# 計画', '', '- 準備', '    - 調査', '- 開発', '    - 実装', '        - 画面の実装', '    - テスト', '        - 設計', '            - 画面の設計'),
            },
        ],
    },
    {
        name: 'chain と join のある文書',
        source: FLOW,
        moves: [
            {
                from: '設計',
                to: '公開',
                rows: [...removes('企画 --> 設計', '設計 --> 実装'), '「企画 --> 実装」をつなぐ'],
                dotted: ['chain:企画>設計', 'chain:設計>実装'],
                notice: '輪になるので、線「企画 --> 設計」「設計 --> 実装」を消し、「企画 --> 実装」をつなぎました',
                after: doc(flowLines('企画 --> 実装 --> 公開'), '# アプリの開発', '', '- 企画', '- 実装', ...FLOW_CHILDREN, '- 公開', '    - 設計'),
            },
            {
                from: '設計',
                to: '実装',
                rows: [...removes('企画 --> 設計', '設計 --> 実装'), '「企画 --> 実装」をつなぐ'],
                dotted: ['chain:企画>設計', 'chain:設計>実装'],
                notice: '輪になるので、線「企画 --> 設計」「設計 --> 実装」を消し、「企画 --> 実装」をつなぎました',
                after: doc(flowLines('企画 --> 実装 --> 公開'), '# アプリの開発', '', '- 企画', '- 実装', ...FLOW_CHILDREN, '    - 設計', '- 公開'),
            },
            {
                from: '公開',
                to: '実装',
                rows: removes('実装 --> 公開'),
                dotted: ['chain:実装>公開'],
                notice: '親子の線と重なるので、線「実装 --> 公開」を消しました',
                after: doc(flowLines('企画 --> 設計 --> 実装'), '# アプリの開発', '', '- 企画', '- 設計', '- 実装', ...FLOW_CHILDREN, '    - 公開'),
            },
            {
                from: '画面',
                to: '結合テスト',
                rows: removes('画面 --> 結合テスト'),
                dotted: ['join:画面>結合テスト'],
                notice: '輪になるので、線「画面 --> 結合テスト」を消しました',
                after: doc(FLOW_NO_JOIN, '# アプリの開発', '', '- 企画', '- 設計', '- 実装', '    - サーバー', '    - 結合テスト', '        - 画面', '- 公開'),
            },
            {
                from: '実装',
                to: '設計',
                rows: [...removes('設計 --> 実装', '実装 --> 公開'), '「設計 --> 公開」をつなぐ'],
                dotted: ['chain:実装>公開', 'chain:設計>実装'],
                notice: '親子の線と重なるので、線「設計 --> 実装」「実装 --> 公開」を消し、「設計 --> 公開」をつなぎました',
                after: doc(flowLines('企画 --> 設計 --> 公開'), '# アプリの開発', '', '- 企画', '- 設計', '    - 実装', ...FLOW_CHILDREN.map((line) => `    ${line}`), '- 公開'),
            },
            {
                from: '企画',
                to: '実装',
                rows: removes('企画 --> 設計'),
                dotted: ['chain:企画>設計'],
                notice: '輪になるので、線「企画 --> 設計」を消しました',
                after: doc(flowLines('設計 --> 実装 --> 公開'), '# アプリの開発', '', '- 設計', '- 実装', ...FLOW_CHILDREN, '    - 企画', '- 公開'),
            },
            {
                from: '結合テスト',
                to: '画面',
                rows: removes('画面 --> 結合テスト'),
                dotted: ['join:画面>結合テスト'],
                notice: '親子の線と重なるので、線「画面 --> 結合テスト」を消しました',
                after: doc(FLOW_NO_JOIN, '# アプリの開発', '', '- 企画', '- 設計', '- 実装', '    - 画面', '        - 結合テスト', '    - サーバー', '- 公開'),
            },
            {
                from: '画面',
                to: '企画',
                rows: [],
                dotted: [],
                notice: null,
                after: doc(FLOW_LINES, '# アプリの開発', '', '- 企画', '    - 画面', '- 設計', '- 実装', '    - サーバー', '    - 結合テスト', '- 公開'),
            },
        ],
    },
    {
        name: '配下から出る線、fork、範囲の項のある文書',
        source: INSIDE,
        moves: [
            {
                from: '設計',
                to: '実装',
                rows: ['線 3 本は消える'],
                dotted: ['depends:画面の設計>実装', 'depends:設計>レビュー', 'fork:設計>実装'],
                notice: '輪になるので、線 3 本を消しました',
                after: doc(
                    ['depends:', '    - 設計/* & 調査 --> テスト', '    - レビュー --> 実装', '    - 設計 --> 記録'],
                    '# 計画', '', '- 調査', '- レビュー', '- 実装', '    - 設計', '        - 画面の設計', '- テスト', '- 記録',
                ),
            },
            {
                from: '設計',
                to: 'テスト',
                rows: removes('画面の設計 --> テスト'),
                dotted: ['depends:画面の設計>テスト'],
                notice: '輪になるので、線「画面の設計 --> テスト」を消しました',
                after: doc(
                    ['depends:', '    - 画面の設計 --> 実装', '    - 調査 --> テスト', '    - 設計 --> レビュー', '    - レビュー --> 実装', ...FORK_LINES],
                    '# 計画', '', '- 調査', '- レビュー', '- 実装', '- テスト', '    - 設計', '        - 画面の設計', '- 記録',
                ),
            },
        ],
    },
];

let errors: string[] = [];

test.beforeAll(() => {
    if (!existsSync(join(resolve('dist'), 'editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
});

test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(() => void ((window as unknown as EditorWindow).tree = document));
});

test.afterEach(() => expect(errors).toEqual([]));

const frames = (page: Page): Promise<void> =>
    page.evaluate(async () => {
        for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
    });

async function mount(page: Page, source: string, options: Omit<EditorOptions, 'hooks'> = {}): Promise<void> {
    await page.evaluate(
        async ({ source, options }) => {
            const target = window as unknown as EditorWindow;
            target.editor?.destroy();
            target.editor = target.editorHarness.editor.mountEditor(target.tree.querySelector('#a') as HTMLElement, source, { mode: 'edit', animate: false, ...options });
            await document.fonts.ready;
        },
        { source, options },
    );
    await frames(page);
}

const PLACES = ['ページ', '図を入れた枠', 'Shadow DOM の中の枠', '2 重の Shadow DOM の外側の枠'] as const;

// 図の外側の place をスクロールできるようにして、図をその中に置く。図の領域の中では何も動かない
async function enclose(page: Page, place: (typeof PLACES)[number]): Promise<void> {
    // 図の見た目の決まりは、初めて描いたときにページに入る。Shadow DOM の中には届かないので、写して入れる
    await mount(page, SIMPLE);
    await page.evaluate((place) => {
        const target = window as unknown as EditorWindow;
        const figure = target.tree.querySelector<HTMLElement>('#a');
        if (!figure) throw new Error('図の要素がない');
        if (place === 'ページ') {
            document.body.style.height = '3000px';
            return;
        }
        const styles = [...document.querySelectorAll('style')].map((element) => element.textContent).join('\n');
        const shadowOn = (host: HTMLElement, content: HTMLElement): ShadowRoot => {
            const shadow = host.attachShadow({ mode: 'open' });
            shadow.append(Object.assign(document.createElement('style'), { textContent: styles }), content);
            return shadow;
        };
        const [host, frame, inner] = [document.createElement('div'), document.createElement('div'), document.createElement('div')];
        Object.assign(frame.style, { width: '1000px', height: '600px', overflow: 'auto' });
        figure.replaceWith(place === '図を入れた枠' ? frame : host);
        frame.append(place === '2 重の Shadow DOM の外側の枠' ? inner : figure, Object.assign(document.createElement('div'), { style: 'height: 2000px' }));
        if (place !== '図を入れた枠') target.tree = shadowOn(host, frame);
        if (place === '2 重の Shadow DOM の外側の枠') target.tree = shadowOn(inner, figure);
        target.frame = frame;
    }, place);
}

// 図の領域を小さくする。隅の部品と道具箱がノードに重なって押せなくなるので隠す
async function resize(page: Page, width: number, height: number): Promise<void> {
    await page.addStyleTag({ content: `#a { width: ${width}px !important; height: ${height}px !important; } .mdag-editor-corner, .mdag-editor-toolbox { display: none !important; }` });
    await frames(page);
}

// 名前のノードの箱の真ん中 (画面の px)
const middle = (page: Page, name: string): Promise<Point> =>
    page.evaluate((name): [number, number] => {
        const { editor, tree } = window as unknown as EditorWindow;
        const id = editor.view.getDocument()?.parsed.nodes.find((node) => node.refText === name)?.id;
        const box = tree.querySelector(`#a .mdag-node[data-id="${id}"] .mdag-box`)?.getBoundingClientRect();
        if (!box) throw new Error(`見えていないノード: ${name}`);
        return [box.x + box.width / 2, box.y + box.height / 2];
    }, name);

interface Seen {
    rows: string[];
    // 赤い点線の線 (種類:始点の名前>行き先の名前。集約点から行き先への 1 本は aggregate)
    dotted: string[];
    // 移す先の枠の付いたノードの名前
    over: string[];
}

const look = (page: Page): Promise<Seen> =>
    page.evaluate(() => {
        const { editor, tree } = window as unknown as EditorWindow;
        const nodes = editor.view.getDocument()?.parsed.nodes ?? [];
        const nameOf = (id: string | undefined): string => nodes[Number(id) - 1]?.refText ?? '?';
        const all = (selector: string): HTMLElement[] => [...tree.querySelectorAll<HTMLElement>(`#a ${selector}`)];
        // 実線も、ほかの線と重なる所を描かないために破線の指定を使うので、点の並びの値で見分ける
        const isDotted = (line: Element): boolean => /^0\.1(px)?, 5(px)?$/.test(getComputedStyle(line).strokeDasharray);
        return {
            rows: all('.mdag-editor-ghost > div').map((row) => row.textContent ?? ''),
            dotted: all('path.mdag-edge')
                .filter(isDotted)
                .map(({ dataset: { key = '' } }) => (key.startsWith('aggregate:') ? 'aggregate' : key.replace(/^(\w+):(\d+)>(\d+)$/, (_, kind: string, from: string, to: string) => `${kind}:${nameOf(from)}>${nameOf(to)}`)))
                .sort(),
            over: all('.mdag-node[data-drop-target]').map(({ dataset }) => nameOf(dataset.id)),
        };
    });
const NOTHING: Seen = { rows: [], dotted: [], over: [] };

// 線の見た目の全部。ドラッグの前とあとで比べる
const lineStyles = (page: Page): Promise<string[]> =>
    page.evaluate(() => [...document.querySelectorAll('#a path.mdag-edge')].map((line) => `${line.getAttribute('data-key')} ${line.getAttribute('style')} ${line.hasAttribute('data-blink')}`).sort());

const sourceOf = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as EditorWindow).editor.getSource());
const notice = (page: Page) => page.locator('#a .mdag-editor-snackbar:not([hidden])');

// from をつかんで to に重ねる (まだ離さない)
async function hover(page: Page, from: string, to: string): Promise<void> {
    const [start, end] = [await middle(page, from), await middle(page, to)];
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move((start[0] + end[0]) / 2, (start[1] + end[1]) / 2, { steps: 3 });
    await page.mouse.move(...end, { steps: 3 });
    await frames(page);
}

async function release(page: Page): Promise<void> {
    await page.mouse.up();
    await frames(page);
}

// 選んだノードの右下の点から、線を引くドラッグを始める (まだ動かさない)
async function grabLink(page: Page, from: string): Promise<Point> {
    await page.mouse.click(...(await middle(page, from)));
    await frames(page);
    const at = await page.locator('#a [data-handle="link"]:visible').first().evaluate((handle): [number, number] => {
        const { x, y, width, height } = handle.getBoundingClientRect();
        return [x + width / 2, y + height / 2];
    });
    await page.mouse.move(...at);
    await page.mouse.down();
    return at;
}

const viewCall = (page: Page, call: 'panBy' | 'zoomBy' | 'setFolded', ...values: unknown[]): Promise<void> =>
    page
        .evaluate(({ call, values }) => ((window as unknown as EditorWindow).editor.view[call] as (...args: unknown[]) => void)(...values), { call, values })
        .then(() => frames(page));
const idOf = (page: Page, name: string): Promise<number> =>
    page.evaluate((name) => (window as unknown as EditorWindow).editor.view.getDocument()?.parsed.nodes.find((node) => node.refText === name)?.id ?? 0, name);

// 箱が図の領域からはみ出した量 (上、右、下、左。中にあれば 0)
const overflow = (page: Page): Promise<number[]> =>
    page.evaluate(() => {
        const [area, box] = ['.mdag-viewport', '.mdag-editor-ghost'].map((selector) => document.querySelector(`#a ${selector}`)?.getBoundingClientRect());
        if (!area || !box) throw new Error('箱が出ていない');
        return [area.top - box.top, box.right - area.right, box.bottom - area.bottom, area.left - box.left].map((over) => Math.max(0, Math.round(over * 10) / 10));
    });

test.describe('重ねてから離すまで', () => {
    for (const { name, source, moves } of EXAMPLES) {
        test(`@editor ${name}: 重ねた時点で箱と赤い点線が出て、離すと原文と図から線が消え、1 回の元に戻すで 1 文字も違わず戻り、やり直せる`, async ({ page }) => {
            test.setTimeout(60_000);
            for (const { from, to, rows, dotted, notice: tail, after } of moves) {
                const what = `${from} → ${to}`;
                await mount(page, source);
                const before = await lineStyles(page);
                await hover(page, from, to);
                expect(await look(page), what).toEqual({ rows: [from, `「${to}」の子にする`, ...rows], dotted, over: [to] });
                expect(await sourceOf(page), what).toBe(source);

                await release(page);
                expect(await sourceOf(page), what).toBe(after);
                expect(await look(page), what).toEqual(NOTHING);
                await expect(notice(page), what).toHaveText([`「${from}」を「${to}」の下へ移しました`, ...(tail === null ? [] : [tail])].join('。'));
                const drawn = await page.evaluate(() => {
                    const { view, diagnostics } = (window as unknown as EditorWindow).editor;
                    const relations = view.getDocument()?.model.relations ?? [];
                    // 1 つの join の式から同じ行き先へ入る 2 本以上の線は、集約点から先の 1 本も描かれる (番号は、その式の 1 本目の線のもの)
                    const joins = relations.map(({ kind, origin, target }) => (kind === 'join' ? `${origin}>${target}` : null));
                    const aggregates = relations.flatMap(({ target }, at) => (joins[at] !== null && joins.indexOf(joins[at] ?? null) === at && joins.indexOf(joins[at] ?? null, at + 1) !== -1 ? [`aggregate:${at}>${target}`] : []));
                    const written = [...relations.map(({ kind, source, target }) => `${kind}:${source}>${target}`), ...aggregates];
                    const lines = [...document.querySelectorAll('#a path.mdag-edge')].flatMap((line) => line.getAttribute('data-key') ?? []);
                    return { diagnostics, written: written.sort(), lines: lines.filter((key) => !key.startsWith('tree:')).sort() };
                });
                expect(drawn.diagnostics, what).toEqual([]);
                expect(drawn.lines, `${what}: 図の線はモデルの線と過不足なく同じ`).toEqual(drawn.written);

                await page.keyboard.press('ControlOrMeta+KeyZ');
                await frames(page);
                expect(await sourceOf(page), `${what}: 元に戻す`).toBe(source);
                expect(await lineStyles(page), `${what}: 元に戻す`).toEqual(before);
                await expect(page.locator('#a .mdag-editor-tool[data-tool="undo"]'), what).toBeDisabled();
                await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
                await frames(page);
                expect(await sourceOf(page), `${what}: やり直す`).toBe(after);
            }
        });
    }

    test('@editor 線のない文書: 箱に「〜の子にする」だけが続き、点線は出ず、離すと移すだけ', async ({ page }) => {
        await mount(page, doc([], '# 計画', '', '- 企画', '- 設計'));
        await hover(page, '企画', '設計');
        expect(await look(page)).toEqual({ rows: ['企画', '「設計」の子にする'], dotted: [], over: ['設計'] });
        await release(page);
        expect(await sourceOf(page)).toBe(doc([], '# 計画', '', '- 設計', '    - 企画'));
        await expect(notice(page)).toHaveText('「企画」を「設計」の下へ移しました');
    });

    test('@editor 書き直せない frontmatter (フロー形式の中にコメント): 箱は名前だけで、点線も付かない。離すと理由がスナックバーに出て、原文も図も変わらない', async ({ page }) => {
        const source = doc(['depends: [', '    設計 --> 実装, # メモ', ']'], '# 計画', '', '- 設計', '- 実装');
        await mount(page, source);
        const before = await lineStyles(page);
        expect(before.some((line) => line.startsWith('depends:'))).toBe(true);
        await hover(page, '設計', '実装');
        expect(await look(page)).toEqual({ rows: ['設計'], dotted: [], over: ['実装'] });
        await release(page);
        expect(await sourceOf(page)).toBe(source);
        expect(await lineStyles(page)).toEqual(before);
        await expect(notice(page)).toContainText('markdag.relations.depends');
        await expect(notice(page)).not.toContainText('移しました');
    });

    test('@editor 図に描く文を替えるフック (transformSource) で番号がずれる文書: 番号がたまたま同じ、関係のない線には点線を付けない', async ({ page }) => {
        const lines = ['depends:', '    - 設計 --> 確認', '    - 確認 --> 実装'];
        const source = doc(lines, '# 計画', '', '- 設計', '- 実装', '- 確認');
        // 図では「確認」の前に「追加」が入り、設計から追加への線は、原文での「設計 --> 確認」と同じ番号になる
        const drawn = doc([...lines, '    - 設計 --> 追加'], '# 計画', '', '- 設計', '- 実装', '- 追加', '- 確認');
        await page.evaluate(
            ({ source, drawn }) => {
                const target = window as unknown as EditorWindow;
                target.editor = target.editorHarness.editor.mountEditor(document.querySelector('#a') as HTMLElement, source, { mode: 'edit', animate: false, hooks: { transformSource: () => drawn } });
            },
            { source, drawn },
        );
        await frames(page);
        expect(await page.locator('#a path.mdag-edge[data-key="depends:2>4"]').count()).toBe(1);
        await hover(page, '設計', '実装');
        expect(await look(page)).toEqual({ rows: ['設計', '「実装」の子にする', ...removes('設計 --> 確認')], dotted: [], over: ['実装'] });
    });

    test('@editor 番号がずれる文書で、始点だけが別のノードになる線にも、点線を付けない', async ({ page }) => {
        const source = doc(['depends:', '    - 画面 --> 実装'], '# 計画', '', '- 設計', '    - 画面', '- 実装');
        // 図では「画面」のところに、設計の配下でない「追加」がいて、追加から実装への線は、原文での「画面 --> 実装」と同じ番号になる
        const drawn = doc(['depends:', '    - 追加 --> 実装'], '# 計画', '', '- 設計', '- 追加', '- 実装');
        await page.evaluate(
            ({ source, drawn }) => {
                const target = window as unknown as EditorWindow;
                target.editor = target.editorHarness.editor.mountEditor(document.querySelector('#a') as HTMLElement, source, { mode: 'edit', animate: false, hooks: { transformSource: () => drawn } });
            },
            { source, drawn },
        );
        await frames(page);
        expect(await page.locator('#a path.mdag-edge[data-key="depends:3>4"]').count()).toBe(1);
        await hover(page, '設計', '実装');
        expect(await look(page)).toEqual({ rows: ['設計', '「実装」の子にする', ...removes('画面 --> 実装')], dotted: [], over: ['実装'] });
    });
});

test.describe('赤い点線', () => {
    const FOLDED = doc(
        ['depends:', '    - 甲1 & 甲2 & 甲3 --> 乙', '    - 甲1 --> 乙1'],
        '# 計画', '', '- 甲', '    - 甲1', '    - 甲2', '    - 甲3', '- 乙', '    - 乙1',
    );

    test('@editor 閉じた枝どうしの間で、消える線 3 本と残る線 1 本が 1 本にまとまっていれば、その 1 本が点線になる。閉じたまま移せる', async ({ page }) => {
        await mount(page, FOLDED);
        await viewCall(page, 'setFolded', [await idOf(page, '甲'), await idOf(page, '乙')]);
        await hover(page, '甲', '乙');
        expect(await look(page)).toEqual({ rows: ['甲', '「乙」の子にする', '線 3 本は消える'], dotted: ['depends:甲>乙'], over: ['乙'] });
        await release(page);
        expect(await sourceOf(page)).toBe(doc(['depends:', '    - 甲1 --> 乙1'], '# 計画', '', '- 乙', '    - 乙1', '    - 甲', '        - 甲1', '        - 甲2', '        - 甲3'));
    });

    test('@editor 合流: 一部の線だけが消えるときは集約点から先は実線のままで、全部が消えるときは点線になる', async ({ page }) => {
        const source = doc(['join:', '    - 画面 & サーバー --> 試験'], '# 計画', '', '- 開発', '    - 画面', '    - サーバー', '- 試験');
        await mount(page, source);
        expect(await page.locator('#a path.mdag-edge-aggregate').count()).toBe(1);
        await hover(page, '画面', '試験');
        expect((await look(page)).dotted).toEqual(['join:画面>試験']);
        await page.keyboard.press('Escape');
        await release(page);
        await hover(page, '開発', '試験');
        expect((await look(page)).dotted).toEqual(['aggregate', 'join:サーバー>試験', 'join:画面>試験']);
        await page.keyboard.press('Escape');
        expect(await look(page)).toEqual(NOTHING);
        await release(page);
    });

    test('@editor 差分の消えた線と同じ見た目で点滅し、動きを減らす設定では点滅しない', async ({ page }) => {
        await mount(page, SIMPLE);
        await hover(page, '設計', '実装');
        const style = () =>
            page.locator('#a path.mdag-edge[data-key^="depends:"]').evaluate((line) => {
                const { stroke, strokeDasharray, strokeLinecap, strokeWidth, animationName } = getComputedStyle(line);
                const probe = document.createElement('i');
                probe.style.color = 'var(--markdag-diff-removed)';
                line.closest('.markdag')?.append(probe);
                const isRemovedColor = getComputedStyle(probe).color === stroke;
                probe.remove();
                return { isRemovedColor, dash: strokeDasharray.replaceAll('px', ''), strokeLinecap, strokeWidth, animationName };
            });
        const dots = { isRemovedColor: true, dash: '0.1, 5', strokeLinecap: 'round', strokeWidth: '2px' };
        expect(await style()).toEqual({ ...dots, animationName: 'mdag-diff-blink' });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect(await style()).toEqual({ ...dots, animationName: 'none' });
    });
});

test('@editor 動きを減らす設定で、検索がほかの線を薄くしている間も、今離すと消える線は薄くならない', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mount(page, FLOW);
    await page.mouse.move(...(await middle(page, '設計')));
    await page.keyboard.press('ControlOrMeta+KeyF');
    await page.keyboard.type('公');
    await frames(page);
    await hover(page, '設計', '実装');
    const shades = await page.evaluate(() =>
        [...document.querySelectorAll('#a path.mdag-edge:not([data-key^="tree:"])')].map((line) => ({ isGoing: line.hasAttribute('data-blink'), opacity: Number(getComputedStyle(line).opacity) })),
    );
    const [going, others] = [true, false].map((isGoing) => shades.filter((line) => line.isGoing === isGoing).map(({ opacity }) => opacity));
    expect(going?.length).toBeGreaterThan(0);
    expect(new Set(going)).toEqual(new Set([1]));
    expect(Math.max(...(others ?? []))).toBeLessThan(1);
    await page.keyboard.press('Escape');
    await release(page);
});

test.describe('差分を出している図の赤い点線', () => {
    const BODY = ['# 計画', '', '- 設計', '- 実装', '- 公開'];
    // 線の計算後の見た目と、上に重ねた緑の流れる線の数と、差分のぼかしが戻るか
    const drawnLook = (page: Page) =>
        page.evaluate(() => {
            const host = document.querySelector('#a.markdag, #a .markdag');
            const probe = document.createElement('i');
            probe.style.color = 'var(--markdag-diff-removed)';
            host?.append(probe);
            const removed = getComputedStyle(probe).color;
            probe.remove();
            const lines = [...document.querySelectorAll('#a path.mdag-edge:not([data-key^="tree:"])')].map((line) => {
                const { stroke, strokeDasharray, filter, opacity } = getComputedStyle(line);
                return { key: line.getAttribute('data-key'), stroke, dash: strokeDasharray.replaceAll('px', ''), isBlurred: filter !== 'none', opacity };
            });
            const flowing = [...document.querySelectorAll('#a .mdag-diff-lines [data-line="flow"]')].filter((line) => line.getClientRects().length > 0).length;
            const blurred = [...document.querySelectorAll('#a .mdag-nodes > .mdag-node .mdag-box')].filter((box) => getComputedStyle(box).filter !== 'none').length;
            return { removed, lines, flowing, blurred, yields: host?.hasAttribute('data-diff-yield') };
        });

    for (const { name, before } of [
        { name: '増えた線', before: doc([], ...BODY) },
        { name: '変わっていない線', before: doc(SIMPLE_LINES, ...BODY.slice(0, -1)) },
    ]) {
        test(`@editor ${name}も、重ねている間は赤い点線になり、緑の線もぼかしも重ならない。Esc で、重ねる前の見た目に戻る`, async ({ page }) => {
            // 点滅は濃さを動かすので、止めて見る
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await mount(page, doc(SIMPLE_LINES, ...BODY), { diffFrom: before });
            const plain = await drawnLook(page);
            expect([plain.flowing > 0, plain.lines[0]?.isBlurred]).toEqual(name === '増えた線' ? [true, false] : [plain.flowing > 0, true]);
            expect(plain.lines).toHaveLength(1);
            await hover(page, '設計', '実装');
            const { removed, lines, flowing, blurred } = await drawnLook(page);
            expect({ lines, flowing, blurred }).toEqual({ lines: [{ key: plain.lines[0]?.key, stroke: removed, dash: '0.1, 5', isBlurred: false, opacity: '1' }], flowing: 0, blurred: 0 });
            await page.keyboard.press('Escape');
            await frames(page);
            // 押したノードは選んだまま残り、ぼけない
            const { blurred: _hidden, ...rest } = await drawnLook(page);
            const { blurred: _shown, ...expected } = plain;
            expect(rest).toEqual(expected);
            await release(page);
        });
    }

    test('@editor 増えた線がほかの線と重なる所も、差分のない図と同じに、点線だけを描く', async ({ page }) => {
        const body = ['# 計画', '', '- 企画', '- 設計', '- 確認', '- 実装'];
        const source = doc(['depends:', '    - 企画 & 設計 & 確認 --> 実装'], ...body);
        const shares: unknown[] = [];
        for (const diffFrom of [undefined, doc([], ...body), doc(['depends:', '    - 企画 & 確認 --> 実装'], ...body)]) {
            await mount(page, source, diffFrom === undefined ? {} : { diffFrom });
            await hover(page, '設計', '実装');
            shares.push(
                await page.evaluate(() =>
                    [...document.querySelectorAll<SVGElement>('#a path.mdag-edge')].map((line) => [line.getAttribute('data-key'), line.getAttribute('stroke-dasharray'), line.style.strokeDasharray]),
                ),
            );
            await page.keyboard.press('Escape');
            await release(page);
        }
        expect(shares[1]).toEqual(shares[0]);
        expect(shares[2]).toEqual(shares[0]);
    });
});

test.describe('やめたあとに、箱も枠も点線も残らない', () => {
    test('@editor 押したことを知らせる onSelectionChange の中で閲覧に替えたら、付け替えは始まらない', async ({ page }) => {
        const source = FLOW.replace('markdag:\n', 'markdag:\n    editor:\n        mode: switch\n        default: edit\n');
        await page.evaluate((source) => {
            const target = window as unknown as EditorWindow;
            target.editor = target.editorHarness.editor.mountEditor(document.querySelector('#a') as HTMLElement, source, { animate: false, onSelectionChange: () => void target.editor.setMode('view') });
        }, source);
        await frames(page);
        await hover(page, '設計', '実装');
        expect(await page.evaluate(() => (window as unknown as EditorWindow).editor.getMode())).toBe('view');
        expect(await look(page)).toEqual(NOTHING);
        await release(page);
        expect(await sourceOf(page)).toBe(source);
    });

    const ENDS: Array<{ name: string; end: (page: Page) => Promise<unknown> }> = [
        { name: '相手から外れる', end: async (page) => page.mouse.move(...((at) => [at[0], at[1] + 80] as Point)(await middle(page, '実装')), { steps: 3 }) },
        { name: 'Esc', end: (page) => page.keyboard.press('Escape') },
        { name: 'ウィンドウのフォーカスが外れる', end: (page) => page.evaluate(() => window.dispatchEvent(new Event('blur'))) },
        { name: '閲覧への切り替え', end: (page) => page.evaluate(() => (window as unknown as EditorWindow).editor.setMode('view')) },
    ];
    for (const { name, end } of ENDS) {
        test(`@editor ${name}: 線の見た目も原文も元のまま`, async ({ page }) => {
            const switching = name === '閲覧への切り替え';
            const source = switching ? FLOW.replace('markdag:\n', 'markdag:\n    editor:\n        mode: switch\n        default: edit\n') : FLOW;
            await mount(page, source, switching ? { mode: undefined } : {});
            const before = await lineStyles(page);
            await hover(page, '設計', '実装');
            expect((await look(page)).dotted).toHaveLength(2);
            await end(page);
            await frames(page);
            const seen = await look(page);
            expect({ dotted: seen.dotted, over: seen.over, rows: seen.rows }).toEqual({ dotted: [], over: [], rows: name === '相手から外れる' ? ['設計'] : [] });
            expect(await lineStyles(page)).toEqual(before);
            await release(page);
            expect(await sourceOf(page)).toBe(source);
        });
    }

    for (const kind of ['付け替え', '線を引く'] as const) {
        test(`@editor Shadow DOM の中の Esc: ${kind}ドラッグをやめ、離しても書き換えない`, async ({ page }) => {
            await enclose(page, 'Shadow DOM の中の枠');
            await mount(page, SIMPLE);
            if (kind === '付け替え') await hover(page, '設計', '実装');
            else {
                await grabLink(page, '設計');
                await page.mouse.move(...(await middle(page, '公開')), { steps: 4 });
                await frames(page);
            }
            const preview = page.locator('#a .mdag-editor-link-preview');
            const { rows, over } = await look(page);
            expect({ rows: rows.length, over, lines: await preview.count() }).toEqual(kind === '付け替え' ? { rows: 3, over: ['実装'], lines: 0 } : { rows: 0, over: ['公開'], lines: 1 });
            await page.keyboard.press('Escape');
            await frames(page);
            expect(await look(page)).toEqual(NOTHING);
            await expect(preview).toHaveCount(0);
            await release(page);
            expect(await sourceOf(page)).toBe(SIMPLE);
        });
    }

    test('@editor 途中の setSource: ドラッグをやめ、新しい図には何も付かず、離しても書き換えない', async ({ page }) => {
        await mount(page, FLOW);
        await hover(page, '設計', '実装');
        await page.evaluate((source) => (window as unknown as EditorWindow).editor.setSource(source), INSIDE);
        await frames(page);
        expect(await look(page)).toEqual(NOTHING);
        await page.mouse.move(...(await middle(page, '実装')), { steps: 3 });
        expect(await look(page)).toEqual(NOTHING);
        await release(page);
        expect(await sourceOf(page)).toBe(INSIDE);
    });

    test('@editor 編集の層に知らせの来ない描き直し (同じ文書をもう 1 度描く) でも、やめる', async ({ page }) => {
        await mount(page, FLOW);
        const before = await lineStyles(page);
        await hover(page, '設計', '実装');
        await page.evaluate(() => {
            const { view } = (window as unknown as EditorWindow).editor;
            const drawn = view.getDocument();
            if (drawn) view.setDocument(drawn.parsed, drawn.model, false);
        });
        await frames(page);
        expect(await look(page)).toEqual(NOTHING);
        expect(await lineStyles(page)).toEqual(before);
        await release(page);
        expect(await sourceOf(page)).toBe(FLOW);
    });

    test('@editor 途中の destroy: 要素が残らず、離しても何も起きない', async ({ page }) => {
        await mount(page, FLOW);
        await hover(page, '設計', '実装');
        await page.evaluate(() => (window as unknown as EditorWindow).editor.destroy());
        expect(await page.locator('.mdag-editor-ghost, [data-blink], [data-drop-target]').count()).toBe(0);
        await release(page);
        expect(await sourceOf(page)).toBe(FLOW);
    });
});

test.describe('箱の置き場', () => {
    // 図を動かして、名前のノードの真ん中を図の領域の中の場所へ持ってくる
    async function bring(page: Page, name: string, to: (area: { x: number; y: number; width: number; height: number }) => Point): Promise<Point> {
        const area = await page.locator('#a .mdag-viewport').evaluate((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return { x, y, width, height };
        });
        const [at, goal] = [await middle(page, name), to(area)];
        await viewCall(page, 'panBy', goal[0] - at[0], goal[1] - at[1]);
        return goal;
    }

    test('@editor 図の右下の隅で重ねても切れない。重ねたまま図の幅を狭めても、内側へ寄せ直す', async ({ page }) => {
        await resize(page, 900, 500);
        await mount(page, FLOW);
        await hover(page, '設計', '実装');
        await page.mouse.move(...(await bring(page, '実装', ({ x, y, width, height }) => [x + width - 6, y + height - 6])));
        await frames(page);
        expect((await look(page)).rows).toHaveLength(5);
        expect(await overflow(page)).toEqual([0, 0, 0, 0]);

        await page.mouse.move(...(await bring(page, '実装', ({ x, y }) => [x + 500, y + 100])));
        await frames(page);
        const width = 560;
        await resize(page, width, 500);
        expect(await page.locator('#a .mdag-viewport').evaluate((element) => element.getBoundingClientRect().width)).toBe(width);
        expect((await look(page)).rows).toHaveLength(5);
        expect(await overflow(page)).toEqual([0, 0, 0, 0]);
        await page.keyboard.press('Escape');
        await release(page);
    });

    test('@editor 幅 200px、高さ 80px の図でも、名前と移す先を 1 行にまとめて全部の行が入る', async ({ page }) => {
        await resize(page, 200, 80);
        await mount(page, FLOW);
        await page.evaluate(() => (window as unknown as EditorWindow).editor.view.setTransform({ x: 0, y: 0, k: 1 }));
        const start = await bring(page, '設計', ({ x, y }) => [x + 100, y + 40]);
        await page.mouse.move(...start);
        await page.mouse.down();
        await page.mouse.move(start[0] + 20, start[1], { steps: 3 });
        const end = await bring(page, '実装', ({ x, y }) => [x + 100, y + 40]);
        await page.mouse.move(...end, { steps: 3 });
        await frames(page);
        expect((await look(page)).rows).toEqual(['「設計」を「実装」の子にする', ...removes('企画 --> 設計', '設計 --> 実装'), '「企画 --> 実装」をつなぐ']);
        expect(await overflow(page)).toEqual([0, 0, 0, 0]);
        await page.keyboard.press('Escape');
        await release(page);
    });

    test('@editor 長い名前は行の中で省き、「は消える」は残る', async ({ page }) => {
        const long = '箱の幅に入りきらない、とても長い名前のついた作業の項目';
        await mount(page, doc(['depends:', `    - 設計 --> ${long}`], '# 計画', '', '- 設計', `- ${long}`));
        await hover(page, '設計', long);
        const found = await page.locator('#a .mdag-editor-ghost [data-row="removed"]').evaluate((row) => {
            const [box, name, tail] = [row.closest('.mdag-editor-ghost'), row.querySelector('.mdag-editor-ghost-name'), row.lastElementChild].map((element) => element as HTMLElement);
            if (!box || !name || !tail) throw new Error('行の形が違う');
            return { width: box.offsetWidth, isCut: name.scrollWidth > name.clientWidth, tail: tail.textContent, inside: tail.getBoundingClientRect().right <= box.getBoundingClientRect().right };
        });
        expect(found).toEqual({ width: 240, isCut: true, tail: '」は消える', inside: true });
        await page.keyboard.press('Escape');
        await release(page);
    });

    test('@editor 幅 200px の図でも、長い名前の行は図の幅に収まり、「は消える」が残る', async ({ page }) => {
        const long = '箱の幅に入りきらない、とても長い名前のついた作業の項目';
        await resize(page, 200, 200);
        await mount(page, doc(['depends:', `    - 設計 --> ${long}`], '# 計画', '', '- 設計', `- ${long}`));
        await page.evaluate(() => (window as unknown as EditorWindow).editor.view.setTransform({ x: 0, y: 0, k: 1 }));
        const start = await bring(page, '設計', ({ x, y }) => [x + 100, y + 40]);
        await page.mouse.move(...start);
        await page.mouse.down();
        await page.mouse.move(start[0] + 20, start[1], { steps: 3 });
        const end = await bring(page, long, ({ x, y }) => [x + 100, y + 40]);
        await page.mouse.move(...end, { steps: 3 });
        await frames(page);
        expect((await look(page)).rows).toEqual(['設計', `「${long}」の子にする`, ...removes(`設計 --> ${long}`)]);
        expect(await overflow(page)).toEqual([0, 0, 0, 0]);
        const tail = await page.locator('#a .mdag-editor-ghost [data-row="removed"]').evaluate((row) => {
            const [box, last] = [row.closest('.mdag-editor-ghost'), row.lastElementChild].map((element) => element?.getBoundingClientRect());
            return { text: row.lastElementChild?.textContent, inside: (last?.right ?? 0) <= (box?.right ?? 0) };
        });
        expect(tail).toEqual({ text: '」は消える', inside: true });
        await page.keyboard.press('Escape');
        await release(page);
    });

    for (const theme of ['light', 'dark'] as const) {
        test(`@editor ${theme} の配色で、消える線の字と背景の明るさの比が 4.5 以上`, async ({ page }) => {
            await mount(page, SIMPLE, { theme });
            await hover(page, '設計', '実装');
            const ratio = await page.locator('#a .mdag-editor-ghost').evaluate((box) => {
                const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
                const row = box.querySelector('[data-row="removed"]');
                const figure = box.closest('.markdag');
                if (!context || !row || !figure) throw new Error('箱が出ていない');
                const paint = (color: string, alpha: number): number => {
                    context.globalAlpha = alpha;
                    context.fillStyle = color;
                    context.fillRect(0, 0, 1, 1);
                    const [r = 0, g = 0, b = 0] = [...context.getImageData(0, 0, 1, 1).data].map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
                    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
                };
                const alpha = Number(getComputedStyle(box).opacity);
                paint(getComputedStyle(figure).getPropertyValue('--markdag-bg'), 1);
                const back = paint(getComputedStyle(box).backgroundColor, alpha);
                const text = paint(getComputedStyle(row).color, alpha);
                return (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
            });
            expect(ratio).toBeGreaterThanOrEqual(4.5);
            await page.keyboard.press('Escape');
            await release(page);
        });
    }
});

test.describe('ドラッグの途中で図だけが動く', () => {
    const TREE = doc(['depends:', '    - 設計 --> 実装'], '# 計画', '', '- 準備', '    - 調査', '    - 見積', '    - 相談', '- 開発', '    - 設計', '    - 実装', '- 公開');

    // 引いている線の始点と、ノードの箱の右の辺の真ん中のずれ (画面の px)
    const gap = async (page: Page, name: string): Promise<number> =>
        page.evaluate((id) => {
            const { tree } = window as unknown as EditorWindow;
            const line = tree.querySelector<SVGPathElement>('#a .mdag-editor-link-preview');
            const box = tree.querySelector(`#a .mdag-node[data-id="${id}"] .mdag-box`)?.getBoundingClientRect();
            const matrix = line?.getScreenCTM();
            if (!line || !box || !matrix) throw new Error('線を引いていない');
            const start = line.getPointAtLength(line.getTotalLength()).matrixTransform(matrix);
            return Math.max(Math.abs(start.x - box.right), Math.abs(start.y - (box.top + box.bottom) / 2));
        }, await idOf(page, name));

    test('@editor 付け替え: ズーム、パン、関係のない枝の開閉では続き、箱と枠と点線はポインタの下のノードに合う。始点の入った枝を閉じるとやめる', async ({ page }) => {
        await mount(page, TREE);
        const before = await sourceOf(page);
        await hover(page, '設計', '実装');
        const onTarget: Seen = { rows: ['設計', '「実装」の子にする', ...removes('設計 --> 実装')], dotted: ['depends:設計>実装'], over: ['実装'] };
        expect(await look(page)).toEqual(onTarget);
        await viewCall(page, 'panBy', 0, 150);
        expect(await look(page), 'ポインタの下から外れる').toEqual({ rows: ['設計'], dotted: [], over: [] });
        await viewCall(page, 'panBy', 0, -150);
        expect(await look(page), 'ポインタの下へ戻る').toEqual(onTarget);
        const at = await middle(page, '実装');
        const origin = await page.locator('#a .mdag-viewport').evaluate((element): [number, number] => [element.getBoundingClientRect().x, element.getBoundingClientRect().y]);
        await viewCall(page, 'zoomBy', 0.8, { x: at[0] - origin[0], y: at[1] - origin[1] });
        expect(await look(page), 'ポインタの下のままのズーム').toEqual(onTarget);

        await viewCall(page, 'setFolded', [await idOf(page, '準備')]);
        await page.mouse.move(...(await middle(page, '実装')), { steps: 3 });
        await frames(page);
        expect(await look(page), '関係のない枝を閉じる').toEqual(onTarget);

        await viewCall(page, 'setFolded', [await idOf(page, '開発')]);
        expect(await look(page), '始点の入った枝を閉じる').toEqual(NOTHING);
        await page.mouse.move(...(await middle(page, '公開')), { steps: 3 });
        expect(await look(page)).toEqual(NOTHING);
        await release(page);
        expect(await sourceOf(page)).toBe(before);
    });

    test('@editor 線を引く: ズーム、パン、関係のない枝の開閉のどのあとも、始点がノードに付いたまま。始点の入った枝を閉じるとやめる', async ({ page }) => {
        await mount(page, TREE);
        const before = await sourceOf(page);
        const at = await grabLink(page, '設計');
        await page.mouse.move(at[0] + 90, at[1] + 70, { steps: 4 });
        expect(await gap(page, '設計')).toBeLessThanOrEqual(2);
        await viewCall(page, 'zoomBy', 0.7, { x: 600, y: 400 });
        expect(await gap(page, '設計'), 'ズーム').toBeLessThanOrEqual(2);
        await viewCall(page, 'panBy', 40, 30);
        expect(await gap(page, '設計'), 'パン').toBeLessThanOrEqual(2);
        const top = (await middle(page, '設計'))[1];
        await viewCall(page, 'setFolded', [await idOf(page, '準備')]);
        expect(Math.abs((await middle(page, '設計'))[1] - top), '始点の高さが変わる開閉で確かめる').toBeGreaterThan(2);
        expect(await gap(page, '設計'), '枝を閉じる').toBeLessThanOrEqual(2);

        await viewCall(page, 'setFolded', [await idOf(page, '開発')]);
        await expect(page.locator('#a .mdag-editor-link-layer')).toHaveCount(0);
        await page.mouse.move(...(await middle(page, '公開')), { steps: 3 });
        expect(await look(page)).toEqual(NOTHING);
        await release(page);
        expect(await sourceOf(page)).toBe(before);
    });

    for (const place of PLACES) {
        const scroll = async (page: Page, by: number): Promise<void> => {
            await page.evaluate((by) => ((window as unknown as EditorWindow).frame ?? window).scrollBy(0, by), by);
            await frames(page);
        };

        test(`@editor 付け替え: 途中で${place}がスクロールしても、箱と枠と点線は、今ポインタの下にあるノードに合う`, async ({ page }) => {
            await enclose(page, place);
            await mount(page, SIMPLE);
            const [start, target] = [await middle(page, '設計'), await middle(page, '実装')];
            await page.mouse.move(...start);
            await page.mouse.down();
            // 「実装」の 80px 上の、何もない所か、ほかのノードの上
            await page.mouse.move(target[0] + 4, target[1] - 80, { steps: 5 });
            await frames(page);
            expect((await look(page)).over).not.toEqual(['実装']);
            await scroll(page, 80);
            expect(await look(page)).toEqual({ rows: ['設計', '「実装」の子にする', ...removes('設計 --> 実装')], dotted: ['depends:設計>実装'], over: ['実装'] });
            await release(page);
            expect(await sourceOf(page)).toBe(doc([], '# 計画', '', '- 実装', '    - 設計', '        - 画面の設計', '- 公開'));
        });

        test(`@editor 線を引く: 途中で${place}がスクロールしても、線の終わりはポインタに、始点はノードに付いたまま`, async ({ page }) => {
            await enclose(page, place);
            await mount(page, TREE);
            const at = await grabLink(page, '設計');
            const point: Point = [at[0] + 90, at[1] + 70];
            await page.mouse.move(...point, { steps: 4 });
            await frames(page);
            // 線の終わりと、マウスカーソルのずれ (画面の px)
            const lag = (): Promise<number> =>
                page.locator('#a .mdag-editor-link-preview').first().evaluate((path, [x, y]) => {
                    const line = path as SVGPathElement;
                    const matrix = line.getScreenCTM();
                    const ends = [0, line.getTotalLength()].map((length) => line.getPointAtLength(length).matrixTransform(matrix ?? undefined));
                    return Math.min(...ends.map((end) => Math.hypot(end.x - x, end.y - y)));
                }, point);
            const before = await lag();
            await scroll(page, 60);
            expect(await gap(page, '設計')).toBeLessThanOrEqual(2);
            expect(Math.abs((await lag()) - before)).toBeLessThanOrEqual(1);
            await page.keyboard.press('Escape');
            await release(page);
        });
    }

    test('@editor ページの中で図の位置だけがずれても、その場で離すと、箱に出ていた相手の下へ移る', async ({ page }) => {
        await mount(page, SIMPLE);
        const gapToNext = (await middle(page, '公開'))[1] - (await middle(page, '実装'))[1];
        await hover(page, '設計', '実装');
        const shown = await look(page);
        // 大きさもスクロールも変わらないので、図には何も届かない。マウスカーソルの下は「公開」になる
        await page.evaluate((by) => void Object.assign((document.querySelector('#a') as HTMLElement).style, { position: 'relative', top: `${-by}px` }), gapToNext);
        await frames(page);
        expect(await look(page)).toEqual(shown);
        await release(page);
        expect(await sourceOf(page)).toBe(doc([], '# 計画', '', '- 実装', '    - 設計', '        - 画面の設計', '- 公開'));
    });

    test('@editor 押してから動かす前に、始点の入った枝を閉じたときも、付け替えと線のどちらもやめる', async ({ page }) => {
        for (const kind of ['付け替え', '線を引く'] as const) {
            await mount(page, TREE);
            const before = await sourceOf(page);
            if (kind === '線を引く') await grabLink(page, '設計');
            else {
                await page.mouse.move(...(await middle(page, '設計')));
                await page.mouse.down();
            }
            await viewCall(page, 'setFolded', [await idOf(page, '開発')]);
            await page.mouse.move(...(await middle(page, '公開')), { steps: 4 });
            await frames(page);
            expect(await look(page), kind).toEqual(NOTHING);
            await expect(page.locator('#a .mdag-editor-link-layer'), kind).toHaveCount(0);
            await release(page);
            expect(await sourceOf(page), kind).toBe(before);
        }
    });
});
