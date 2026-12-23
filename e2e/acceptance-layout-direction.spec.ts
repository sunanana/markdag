// 縦積みと枠ごとの向きの受け入れテスト (ブラウザの面)。testdata/acceptance/layout-direction/ の例を 1 件ずつ回し、期待に書いた全部の欄を照らす。
// - library の例 (34 件): render の onLayout の値と枠の属性を図の座標で測る。手順 (call.actions) は setFolded と update
// - screen の例 (11 件): 描いた要素 (線の両端と矢じり、開閉の丸、文字の矩形) も測る。開閉は開閉の丸を実際に押す。
//   call.mount: edit の例は GUI 編集で開き、ノードを押して選んでつまみの出る辺を測る
// - standalone の例 (4 件): buildStandaloneHtml か CLI の markdag html の HTML を開いて測る
// 公開の入口 (配布物と CLI のバイナリ) だけを呼ぶ。測り方はページに入れる部品 (window.layoutDirectionProbe) が受け持つ。
// 期待は expect.yaml から読み、ここに写さない。先に npm run build (cli-html は cargo build -p markdag-cli も)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { actionsOf, compare, listExamples, readExampleFile, specProblems, stepsOf, type LayoutDirectionExample } from '../test/acceptance/layout-direction-examples';

// 例を書き起こしたときの大きさと背景 (expect.yaml の api の欄の 1800x1100、theme: dark)
const VIEWPORT = { width: 1800, height: 1100 };
const IIFE = resolve('dist/markdag.iife.js');
const STANDALONE = resolve('dist/standalone.js');
const CLI = resolve('target/debug/markdag');
const PROBE = readFileSync(resolve('e2e/layout-direction-probe.js'), 'utf8');

type Measured = Record<string, unknown>;

test.use({ viewport: VIEWPORT, colorScheme: 'dark' });

const nextFrames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

function watchErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(`ページの例外: ${error.message}`));
    return errors;
}

// ---- library と screen: 1800x1100 の要素 #a に描き、図と onLayout の最後の値を window.__state に置く ----

async function openRender(page: Page, source: string): Promise<void> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    await page.setContent(`<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`);
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.addScriptTag({ content: PROBE });
    await page.evaluate(async (source) => {
        const { markdag } = window as any;
        await markdag.init();
        const state: any = { api: markdag, snapshot: null, source };
        state.diagram = markdag.render(document.getElementById('a')!, source, { animate: false, theme: 'dark', onLayout: (value: unknown) => (state.snapshot = value) });
        (window as any).__state = state;
    }, source);
    await nextFrames(page);
}

async function openEditor(page: Page, source: string, mode: string): Promise<void> {
    if (!existsSync(resolve('dist/editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.addScriptTag({ content: PROBE });
    await page.evaluate(
        async ({ source, mode, size }) => {
            const { core, editor } = (window as any).editorHarness;
            document.getElementById('b')!.style.display = 'none';
            const element = document.getElementById('a')!;
            Object.assign(element.style, { width: `${size.width}px`, height: `${size.height}px` });
            const state: any = { api: core, snapshot: null, source };
            state.diagram = editor.mountEditor(element, source, { mode, animate: false, theme: 'dark', onLayout: (value: unknown) => (state.snapshot = value) });
            (window as any).__state = state;
            await document.fonts.ready;
        },
        { source, mode, size: VIEWPORT },
    );
    await nextFrames(page);
}

const updateTo = async (page: Page, text: string): Promise<void> => {
    await page.evaluate((text) => {
        const { __state: state } = window as any;
        state.diagram.update(text);
        state.source = text;
    }, text);
    await nextFrames(page);
};

async function idOf(page: Page, text: string): Promise<number> {
    const id = await page.evaluate((text) => {
        const { layoutDirectionProbe, __state: state } = window as any;
        return layoutDirectionProbe.namer(state.api.parseDocument(state.source)).idOf(text) as number | undefined;
    }, text);
    if (id === undefined) throw new Error(`ノード「${text}」がない`);
    return id;
}

const diagnosticsIn = (page: Page): Promise<unknown> => page.evaluate(() => (window as any).layoutDirectionProbe.diagnosticsOf((window as any).__state.diagram.diagnostics));

// 今の図を測る。drawn は描いた要素の欄も測るか。ノードを選んだあと (selected) なら、つまみの出る辺と選択も測る
const measure = (page: Page, drawn: boolean, selected: number | null = null): Promise<Measured> =>
    page.evaluate(
        ({ drawn, selected }) => {
            const { layoutDirectionProbe: probe, __state: state } = window as any;
            if (!state.snapshot) throw new Error('onLayout が呼ばれていない');
            const element = document.getElementById('a')!;
            const parsed = state.api.parseDocument(state.source);
            const model = state.api.buildModel(parsed.nodes, parsed.frontmatter, state.source);
            const { name } = probe.namer(parsed);
            const out = probe.layoutFacts(element, state.snapshot, state.diagram.view, model, parsed, name);
            if (drawn) Object.assign(out, probe.drawnFacts(element, state.snapshot, name));
            if (selected !== null) {
                const selection = state.diagram.getSelection();
                out.handles = probe.handleSides(element, selected);
                out.selection = selection.kind === 'nodes' ? `nodes:${selection.nodes.map((node: { id: number }) => name(node.id)).join(',')}` : selection.kind;
            }
            return out;
        },
        { drawn, selected },
    );

async function runLibrary(page: Page, example: LayoutDirectionExample): Promise<Measured> {
    await openRender(page, example.input);
    for (const action of actionsOf(example)) {
        if (action.setFolded) {
            const ids: number[] = [];
            for (const text of action.setFolded) ids.push(await idOf(page, text));
            await page.evaluate((ids) => (window as any).__state.diagram.view.setFolded(ids), ids);
            await nextFrames(page);
        } else if (action.update) await updateTo(page, readExampleFile(example, action.update));
    }
    return { ...(await measure(page, false)), diagnostics: await diagnosticsIn(page) };
}

async function runScreen(page: Page, example: LayoutDirectionExample): Promise<Measured> {
    const mode = example.spec.call?.mount as string | undefined;
    if (mode === undefined) await openRender(page, example.input);
    else await openEditor(page, example.input, mode);
    const out: Measured = {};
    let selected: number | null = null;
    for (const step of stepsOf(example)) {
        if (step.click_fold !== undefined) {
            await page.locator(`#a circle.mdag-fold[data-id="${await idOf(page, step.click_fold)}"]`).click();
            await nextFrames(page);
        } else if (step.update !== undefined) await updateTo(page, readExampleFile(example, step.update));
        else if (step.select !== undefined) {
            selected = await idOf(page, step.select);
            const box = await page.locator(`#a .mdag-node[data-id="${selected}"] .mdag-box`).boundingBox();
            if (!box) throw new Error(`ノード「${step.select}」の箱がない`);
            // つまみ、線を引く点、タスクのチェックに当たらない、箱の左寄りの所を押す
            await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5);
            await nextFrames(page);
        } else if (step.measure !== undefined) out[step.measure] = await measure(page, true, selected);
    }
    // 最後に描いた文書の診断
    out.diagnostics = await diagnosticsIn(page);
    return out;
}

// ---- standalone: 単体 HTML を開いて測る ----

async function standaloneHtml(example: LayoutDirectionExample): Promise<string> {
    const cli = example.spec.call?.cli as string | undefined;
    if (cli !== undefined) {
        if (cli !== 'markdag html input.md') throw new Error(`${example.id}: 知らない cli: ${cli}`);
        if (!existsSync(CLI)) throw new Error('target/debug/markdag がない (npm run build のあとに cargo build -p markdag-cli を実行する)');
        return execFileSync(CLI, ['html', resolve(example.dir, 'input.md')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    }
    if (!existsSync(STANDALONE)) throw new Error('dist/standalone.js がない (npm run build を先に実行する)');
    const { buildStandaloneHtml, init } = await import(pathToFileURL(STANDALONE).href);
    await init();
    return buildStandaloneHtml({ source: example.input });
}

async function runStandalone(page: Page, example: LayoutDirectionExample): Promise<Measured> {
    await page.setContent(await standaloneHtml(example));
    await page.waitForFunction(() => (window as any).markdagStandalone !== undefined, null, { timeout: 20_000 });
    await nextFrames(page);
    await page.addScriptTag({ content: PROBE });
    // 単体 HTML は onLayout を渡せないので、開いたあとに受け口を足し、全部開いてから元の開閉に戻して配置の値を受ける
    await page.evaluate(() => {
        const { view } = (window as any).markdagStandalone;
        const folded = view.getFolded();
        view.addHooks({ onLayout: (value: unknown) => ((window as any).__snapshot = value) });
        view.expandAll();
        view.setFolded(folded);
    });
    await nextFrames(page);
    return page.evaluate((source) => {
        const { markdag, markdagStandalone: diagram, layoutDirectionProbe: probe, __snapshot: snapshot } = window as any;
        if (!snapshot) throw new Error('onLayout が呼ばれていない');
        const element = document.querySelector('.mdag-standalone');
        const parsed = markdag.parseDocument(source);
        const model = markdag.buildModel(parsed.nodes, parsed.frontmatter, source);
        const { name } = probe.namer(parsed);
        return {
            diagnostics: probe.diagnosticsOf(diagram.diagnostics),
            folded: diagram.view.getFolded().map(name),
            ...probe.layoutFacts(element, snapshot, diagram.view, model, parsed, name),
            ...probe.drawnFacts(element, snapshot, name),
        };
    }, example.input);
}

// ---- 試験 ----

const SURFACES = [
    { surface: 'library', count: 34, run: runLibrary },
    { surface: 'screen', count: 11, run: runScreen },
    { surface: 'standalone', count: 4, run: runStandalone },
] as const;

for (const { surface, count, run } of SURFACES) {
    test.describe(`受け入れの例 @layout-direction: ${surface}`, () => {
        const examples = listExamples(surface);
        test(`@layout-direction ${surface} の例が ${count} 件ある`, () => {
            expect(examples.length).toBe(count);
        });
        for (const example of examples) {
            test(`@layout-direction ${example.id} (${example.spec.kind})`, async ({ page }) => {
                expect(specProblems(example)).toEqual([]);
                const errors = watchErrors(page);
                const measured = await run(page, example);
                // 食い違いがあれば測った値ごと出す (通らない例の出力を記録に残すため)
                expect(compare(example.spec.expect, measured, 'expect'), `${example.id} の測った値: ${JSON.stringify(measured)}`).toEqual([]);
                expect(errors).toEqual([]);
            });
        }
    });
}
