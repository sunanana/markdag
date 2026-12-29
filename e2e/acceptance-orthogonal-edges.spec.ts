// 直角の線の受け入れテスト (ブラウザの面)。testdata/acceptance/orthogonal-edges/ の例を 1 件ずつ回し、期待に書いた全部の欄を照らす。
// - library の例: render の onLayout の値と、描いた要素を図の座標で測る
// - screen の例: steps の操作を本物のマウスで順に行い、1 段ごとの期待と、終わったあとの期待を照らす。call.options の mount: edit は GUI 編集で開く
// - standalone の例: buildStandaloneHtml の HTML を開き、画面に描いた図と線が同じかを見る
// 公開の入口 (配布物) だけを呼ぶ。測り方はページに入れる部品 (orthogonal-edges-probe.js と orthogonal-edges-screen.js) が受け持つ。
// 期待は expect.yaml から読み、ここに写さない。先に npm run build
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { compare, DRAWN_KEYS, listExamples, readExampleFile, specProblems, type OrthogonalEdgesExample } from '../test/acceptance/orthogonal-edges-examples';

const IIFE = resolve('dist/markdag.iife.js');
const STANDALONE = resolve('dist/standalone.js');
const [PROBE, SCREEN] = ['e2e/orthogonal-edges-probe.js', 'e2e/orthogonal-edges-screen.js'].map((path) => readFileSync(resolve(path), 'utf8')) as [string, string];
// 例を書き起こしたときの大きさと背景 (expect.yaml の api の欄の 1800x1100、theme: dark)
const VIEWPORT = { width: 1800, height: 1100 };

type Values = Record<string, any>;
type Place = 'a' | 'b';

test.use({ viewport: VIEWPORT, colorScheme: 'dark' });

const nextFrames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

// 図を描く要素 #a と、比べる図を描く要素 #b のあるページ。window.markdag に、描く入口と編集の入口を置く
async function openPage(page: Page, isEditing: boolean): Promise<void> {
    expect(existsSync(IIFE), '先に npm run build').toBe(true);
    if (isEditing) {
        await page.goto('/e2e/editor-harness.html');
        await page.waitForFunction(() => 'editorHarness' in window);
        await page.evaluate(() => {
            const { core, editor } = (window as any).editorHarness;
            (window as any).markdag = { init: core.init, render: core.render, mountEditor: editor.mountEditor };
        });
    } else {
        // 単体 HTML と同じく lang を書かない (書くと字のフォントが替わり、ノードの幅が 1px ほど違う)
        await page.setContent('<!doctype html><html><meta charset="utf-8"><body><div id="a"></div><div id="b"></div></body></html>');
        await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
        await page.evaluate(() => (window as any).markdag.init());
    }
    await page.evaluate(({ width, height }) => {
        document.body.style.margin = '0';
        for (const id of ['a', 'b']) Object.assign((document.getElementById(id) as HTMLElement).style, { position: 'relative', width: `${width}px`, height: `${height}px` });
        (window as any).states = {};
    }, VIEWPORT);
    for (const content of [PROBE, SCREEN]) await page.addScriptTag({ content });
}

async function draw(page: Page, place: Place, source: string, { mount, ...options }: Values = {}): Promise<void> {
    await page.evaluate(
        async ({ place, source, mount, options }) => {
            const { markdag, states } = window as any;
            const element = document.getElementById(place) as HTMLElement;
            const state: any = { snapshot: null };
            const shared = { animate: false, theme: 'dark', onLayout: (value: unknown) => (state.snapshot = value), ...options };
            state.shown = mount === 'edit' ? markdag.mountEditor(element, source, { mode: 'edit', ...shared }) : markdag.render(element, source, { legend: false, ...shared });
            state.shown.view.fit();
            states[place] = state;
            await document.fonts.ready;
        },
        { place, source, mount, options },
    );
    await nextFrames(page);
}

const diagnosticsIn = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).states.a.shown.diagnostics.map(({ code, message }: { code: string; message: string }) => `${code} ${message}`));

// 図の形の欄。名前や線を指して測るもの (gaps、apart など) は、期待に書いてあるものだけを測る
const measure = (page: Page, place: Place, expected: Values): Promise<Values> =>
    page.evaluate(
        ({ place, expected }) => {
            const { states, orthogonalEdgesProbe } = window as any;
            const { snapshot, shown } = states[place];
            const facts = orthogonalEdgesProbe.facts(document.getElementById(place), snapshot, shown.view);
            const each = (name: string, read: (key: string) => unknown) => Object.fromEntries(Object.keys(expected[name] ?? {}).map((key) => [key, read(key)]));
            const countOf = (kind: string): number => facts.broken.filter((text: string) => text.split(' ')[0] === kind).length;
            return { ...facts, gaps: each('gaps', facts.gap), apart: each('apart', facts.apart), columns: each('columns', facts.columns), label_after_line: each('label_after_line', facts.labelAfterLine), broken_kinds: each('broken_kinds', countOf) };
        },
        { place, expected },
    );

// 操作のあとの画面から測る欄。target は、線を引いている相手のノード
const measureDrawn = (page: Page, expected: Values, target: string | null): Promise<Values> =>
    page.evaluate(
        ({ expected, target }) => {
            const { states, orthogonalEdgesProbe, orthogonalEdgesScreen: tools } = window as any;
            const { snapshot, shown } = states.a;
            const root = document.getElementById('a');
            const facts = orthogonalEdgesProbe.facts(root, snapshot, shown.view);
            const { nodes } = shown.view.getDocument().parsed as { nodes: Array<{ id: number; refText: string }> };
            const rects = [...(snapshot.rects as Map<number, { width: number }>)].filter(([, { width }]) => width > 0);
            facts.boxes = Object.fromEntries(rects.map(([id, rect]) => [nodes.find((node) => node.id === id)?.refText ?? `消えた ${id}`, rect]));
            const read: Record<string, () => unknown> = {
                nodes: () => Object.fromEntries(Object.keys(expected.nodes).map((name) => [name, facts.ruleOf(name)])),
                selected: () => tools.selected(root, facts),
                diff_lines: () => tools.diffLines(root, facts),
                draft: () => tools.draft(root, facts, shown.view, target),
                colors: () => tools.colors(root),
            };
            return Object.fromEntries(Object.entries(read).flatMap(([key, value]) => (expected[key] === undefined ? [] : [[key, value()]])));
        },
        { expected, target },
    );

// ノードの中身か、開閉の丸の真ん中
const placeOf = (page: Page, name: string, part: 'content' | 'fold' = 'content'): Promise<{ x: number; y: number }> =>
    page.evaluate(
        ({ name, part }) => {
            const { nodes } = (window as any).states.a.shown.view.getDocument().parsed as { nodes: Array<{ id: number; refText: string }> };
            const id = nodes.find((node) => node.refText === name)?.id;
            const box = document.querySelector(part === 'fold' ? `#a circle.mdag-fold[data-id="${id}"]` : `#a .mdag-node[data-id="${id}"] .mdag-content`)?.getBoundingClientRect();
            if (!box) throw new Error(`「${name}」がない`);
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        },
        { name, part },
    );

const settle = (page: Page): Promise<void> => page.evaluate(() => (window as any).orthogonalEdgesScreen.settle());
const moveAway = (page: Page): Promise<void> => page.mouse.move(2, 2);

// 同じ原文を、同じ開閉で初めから描いた図と違う線。isPlain なら、差分を出さない図と比べる
async function linesUnlikeFresh(page: Page, source: string, options: Values, isPlain: boolean): Promise<string[]> {
    const { diffFrom, ...rest } = options;
    await draw(page, 'b', source, { ...rest, ...(isPlain || diffFrom === undefined ? {} : { diffFrom }), animate: false });
    return page.evaluate((isPlain) => {
        const { states, orthogonalEdgesProbe: probe } = window as any;
        const { a, b } = states;
        b.shown.view.setFolded(a.shown.view.getFolded());
        type Lines = Record<string, Array<[number, number]>>;
        const [mine, theirs] = [a, b].map((state, index) => probe.facts(document.getElementById(index === 0 ? 'a' : 'b'), state.snapshot, state.shown.view).points) as [Lines, Lines];
        const isNear = (one: Lines[string] | undefined, other: Lines[string] | undefined): boolean => one !== undefined && other !== undefined && one.length === other.length && one.every(([x, y], index) => Math.abs(x - (other[index]?.[0] ?? NaN)) <= 0.2 && Math.abs(y - (other[index]?.[1] ?? NaN)) <= 0.2);
        const keys = isPlain ? Object.keys(theirs) : [...new Set([...Object.keys(mine), ...Object.keys(theirs)])];
        b.shown.destroy();
        return keys.filter((key) => !isNear(mine[key], theirs[key])).map((key) => `${key} ${JSON.stringify(mine[key])} | ${JSON.stringify(theirs[key])}`);
    }, isPlain);
}

interface Session {
    page: Page;
    example: OrthogonalEdgesExample;
    source: string;
    options: Values;
    target: string | null;
}

async function check({ page, source, options, target }: Session, expected: Values, label: string): Promise<string[]> {
    const { diagnostics, same_gaps: _, same_as_fresh: isFresh, same_as_plain: isPlain, motion, ...rest } = expected;
    const isDrawnKey = (key: string): boolean => (DRAWN_KEYS as readonly string[]).includes(key);
    const [geometry, drawn] = [false, true].map((side) => Object.fromEntries(Object.entries(rest).filter(([key]) => isDrawnKey(key) === side))) as [Values, Values];
    return [
        ...(diagnostics === undefined ? [] : compare(diagnostics, await diagnosticsIn(page), `${label}.diagnostics`)),
        ...compare(geometry, await measure(page, 'a', geometry), label),
        ...compare(drawn, await measureDrawn(page, drawn, target), label),
        ...(motion === undefined ? [] : compare(motion, await page.evaluate(() => (window as any).orthogonalEdgesScreen.watchedFacts()), `${label}.motion`)),
        ...(isFresh ? (await linesUnlikeFresh(page, source, options, false)).map((line) => `${label}: 初めから描いた図と違う線 ${line}`) : []),
        ...(isPlain ? (await linesUnlikeFresh(page, source, options, true)).map((line) => `${label}: 差分を出さない図と違う線 ${line}`) : []),
    ];
}

// steps の 1 段の操作。できなかったことがあれば、その文を返す
async function act(session: Session, step: Values): Promise<string[]> {
    const { page, example } = session;
    if (step.press_fold !== undefined) {
        const { x, y } = await placeOf(page, step.press_fold, 'fold');
        await page.mouse.click(x, y);
        // 動いている途中で、もう 1 度押す
        if (step.again_after !== undefined) {
            await page.waitForTimeout(step.again_after);
            const again = await placeOf(page, step.press_fold, 'fold');
            await page.mouse.click(again.x, again.y);
        }
        await moveAway(page);
    }
    if (step.press_line !== undefined) {
        const place = await page.evaluate(
            ({ line, part }) => {
                const { states, orthogonalEdgesProbe, orthogonalEdgesScreen } = window as any;
                const root = document.getElementById('a');
                const { snapshot, shown } = states.a;
                return orthogonalEdgesScreen.pressPoint(root, orthogonalEdgesProbe.facts(root, snapshot, shown.view), shown.view, { line, part }) as { x: number; y: number } | null;
            },
            { line: step.press_line, part: step.part },
        );
        if (place === null) return ['押す所がない'];
        await page.mouse.click(place.x, place.y);
        await moveAway(page);
    }
    if (step.press_ground) await page.mouse.click(VIEWPORT.width - 20, VIEWPORT.height - 20);
    if (step.set !== undefined) {
        session.options = { ...session.options, ...step.set };
        await page.evaluate((options) => (window as any).states.a.shown.view.setOptions(options), step.set);
    }
    if (step.update !== undefined) {
        session.source = readExampleFile(example, step.update);
        const { diffFrom } = session.options;
        await page.evaluate(({ source, options }) => (window as any).states.a.shown.update(source, options), { source: session.source, options: diffFrom === undefined ? {} : { diffFrom } });
    }
    if (step.link !== undefined) {
        session.target = step.link.to;
        const from = await placeOf(page, step.link.from);
        await page.mouse.click(from.x, from.y);
        await moveAway(page);
        await page.locator('#a [data-handle="link"]').hover();
        await page.mouse.down();
        const to = await placeOf(page, step.link.to);
        await page.mouse.move(to.x + 40, to.y + 40, { steps: 4 });
        await page.mouse.move(to.x, to.y, { steps: 4 });
    }
    if (step.release) {
        await page.mouse.up();
        await moveAway(page);
    }
    await settle(page);
    if (step.release) session.source = await page.evaluate(() => (window as any).states.a.shown.getSource());
    return [];
}

async function runLibrary(page: Page, example: OrthogonalEdgesExample): Promise<string[]> {
    const expected = example.spec.expect as Values;
    await openPage(page, false);
    await draw(page, 'a', example.input);
    const problems = await check({ page, example, source: example.input, options: {}, target: null }, expected, 'expect');
    // 別の原文の図と、同じ間隔になる組
    if (expected.same_gaps === undefined) return problems;
    await draw(page, 'b', readExampleFile(example, example.spec.call.compare));
    const wanted = { gaps: Object.fromEntries((expected.same_gaps as string[]).map((key) => [key, 0])) };
    const [mine, theirs] = [await measure(page, 'a', wanted), await measure(page, 'b', wanted)];
    const unknown = Object.keys(wanted.gaps).filter((key) => typeof mine.gaps[key] !== 'number');
    return [...problems, ...unknown.map((key) => `expect.same_gaps: 「${key}」の間隔を測れない`), ...compare(theirs.gaps, mine.gaps, 'expect.same_gaps')];
}

async function runScreen(page: Page, example: OrthogonalEdgesExample): Promise<string[]> {
    const { before, media, ...options } = (example.spec.call?.options ?? {}) as Values;
    if (media) await page.emulateMedia(media);
    await openPage(page, options.mount === 'edit');
    const session: Session = { page, example, source: example.input, options: { ...options, ...(before === undefined ? {} : { diffFrom: readExampleFile(example, before) }) }, target: null };
    await draw(page, 'a', session.source, session.options);
    await settle(page);
    const problems: string[] = [];
    for (const [index, step] of ((example.spec.steps ?? []) as Values[]).entries()) {
        const label = `steps[${index}]`;
        await page.evaluate(() => (window as any).orthogonalEdgesScreen.watch());
        problems.push(...(await act(session, step)).map((text) => `${label}: ${text}`));
        if (step.expect) problems.push(...(await check(session, step.expect, `${label}.expect`)));
    }
    return [...problems, ...(await check(session, example.spec.expect, 'expect'))];
}

async function runStandalone(page: Page, example: OrthogonalEdgesExample, file: string): Promise<string[]> {
    await openPage(page, false);
    await draw(page, 'a', example.input);
    const onScreen = await page.evaluate(() => (window as any).orthogonalEdgesScreen.drawn(document.getElementById('a')) as Record<string, string>);
    const { buildStandaloneHtml, init } = (await import(pathToFileURL(STANDALONE).href)) as { init(): Promise<void>; buildStandaloneHtml(options: object): string };
    await init();
    writeFileSync(file, buildStandaloneHtml({ source: example.input }));
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => 'markdagStandalone' in window);
    await page.addScriptTag({ content: SCREEN });
    await settle(page);
    const { drawn, diagonal } = await page.evaluate(() => {
        const { orthogonalEdgesScreen: tools } = window as any;
        const root = document.querySelector('.mdag-standalone') ?? document.body;
        const paths = [...root.querySelectorAll('path.mdag-edge, path.mdag-edge-trunk')];
        return { drawn: tools.drawn(root) as Record<string, string>, diagonal: paths.filter((path) => tools.isBent(path.getAttribute('d') ?? '')).length };
    });
    const keys = Object.keys(onScreen);
    return compare(example.spec.expect, { diagnostics: [], lines: keys.length, different: keys.filter((key) => onScreen[key] !== drawn[key]).length, extra: Object.keys(drawn).length - keys.length, diagonal });
}

const COUNTS = { library: 42, screen: 21, standalone: 2 } as const;
for (const surface of ['library', 'screen', 'standalone'] as const) {
    test.describe(`受け入れの例 @orthogonal-edges: ${surface}`, () => {
        const examples = listExamples(surface);
        test(`@orthogonal-edges ${surface} の例が ${COUNTS[surface]} 件ある`, () => {
            expect(examples.length).toBe(COUNTS[surface]);
        });

        for (const example of examples) {
            test(`@orthogonal-edges ${example.id} (${example.spec.kind})`, async ({ page }, testInfo) => {
                expect(specProblems(example)).toEqual([]);
                const errors: string[] = [];
                page.on('pageerror', (error) => errors.push(error.message));
                const problems = surface === 'library' ? await runLibrary(page, example) : surface === 'screen' ? await runScreen(page, example) : await runStandalone(page, example, testInfo.outputPath('standalone.html'));
                expect(problems).toEqual([]);
                expect(errors, 'ページの例外').toEqual([]);
            });
        }
    });
}
