// 受け入れの例 own-names の screen の面。置き場の screen/ の例を 1 件ずつ回す。
// 例の render.api の入口 (markdag/core の render) を、その入口の iife の配布物で 1000x700 の要素に描き、
// 例の steps (測る、上書きの CSS を足す、ポインタを乗せる・外す、開閉の円を押す、resetFold、expandAll) を順に通して、
// 測った値と図の診断を expect.yaml の期待と照合する。期待はここに写さない。先に npm run build。
// ページの形と測り方は、例を書き起こしたときの体験の頁と同じ定義にする。
// 書き起こしと同じく、外への要求は全部止める (数式とコードの飾りのスタイルシートを読まない)。
// :hover は JS で作れないので、hover と leave は実際のマウスで動かす。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { APPROVED_COUNTS, compareValue, contentsOf, exampleNames, listExamples, REPO_ROOT, unknownKeys, type OwnNamesExample } from '../test/acceptance/own-names-examples';

const EXAMPLES = listExamples('screen');
// render.api に書いた入口 → その入口の iife の配布物
const BUNDLES: Array<{ api: RegExp; file: string }> = [{ api: /markdag\/core の render\(/, file: 'dist/markdag.core.iife.js' }];
const VIEWPORT = { width: 1600, height: 900 };
const STEP_KINDS = ['measure', 'css', 'hover', 'leave', 'click_fold', 'reset_fold', 'expand_all'];
const WAIT = 20_000;

// 部品の名前 → 図の要素の中のセレクタ (体験の頁の PARTS と同じ)。「部品@ノードの名前」は、そのノードの要素の中だけを探す。どちらも文書順で最初の 1 つ
const PARTS: Record<string, string> = {
    ノードの外側: '.mdag-outer',
    ノードの箱: '.mdag-box',
    ノードの中身: '.mdag-content',
    段落: '.mdag-content > p',
    詳細の段落: '.mdag-details p',
    リンク: '.mdag-content a',
    code: '.mdag-content code:not(pre code)',
    '詳細の code': '.mdag-details code',
    '見出しの code': '.mdag-content h1 code',
    コードの塊: '.mdag-content pre',
    'コードの塊の code': '.mdag-content pre > code',
    'pre の孫の code': '.mdag-content pre * code',
    mark: '.mdag-content mark',
    em: '.mdag-content em',
    strong: '.mdag-content strong',
    b: '.mdag-content b',
    s: '.mdag-content s',
    del: '.mdag-content del',
    table: '.mdag-content table',
    th: '.mdag-content th',
    td: '.mdag-content td',
    img: '.mdag-content img',
    'checkbox の絵': '.mdag-content svg',
    h1: '.mdag-content h1',
};

// 体験の頁と同じ置き方。左の 520px は説明の欄の場所 (ここでは空)、右の舞台の中の class app の要素 (1000x700) に図を描く
const PAGE_HTML = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<style>
    html, body { margin: 0; height: 100%; font: 13px/1.5 system-ui, sans-serif; color: #1f2933; background: #f4f5f7; }
    body { display: grid; grid-template-columns: 520px 1fr; }
    #panel { overflow: auto; padding: 12px 16px; border-right: 1px solid #d5dbe3; background: #ffffff; }
    #stage { position: relative; overflow: hidden; }
    #stage.dark { background: #27272a; }
    .app { position: absolute; left: 16px; top: 16px; width: 1000px; height: 700px; }
    #diagram { width: 100%; height: 100%; }
</style>
</head>
<body>
<div id="panel"></div>
<div id="stage"><div class="app"><div id="diagram"></div></div></div>
</body>
</html>`;

// ---- ページの中で使う測り方 (page.evaluate で入れる。外の変数を読まない) ----

function installProbe(parts: Record<string, string>): void {
    type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
    interface Diagram {
        diagnostics: Array<{ severity: string; code: string; message: string }>;
        view: { getFolded(): number[] };
        resetFold(): void;
        expandAll(): void;
    }
    const target = window as unknown as { ownNames: { diagram: Diagram; nodes: Array<{ id: number; refText: string }> }; ownNamesProbe: unknown };
    const container = document.getElementById('diagram') as HTMLElement;
    const nodes = (): Array<{ id: number; refText: string }> => target.ownNames.nodes;
    const nameOf = (id: number | null): string | null => {
        if (id === null) return null;
        const node = nodes().find((item) => item.id === id);
        return node && node.refText !== '' ? node.refText : `#${id}`;
    };
    const idOf = (name: string): number | null => (/^#\d+$/.test(name) ? Number(name.slice(1)) : (nodes().find((node) => node.refText === name)?.id ?? null));
    const selectorOf = (key: string): string | null => {
        const [part, node] = key.split('@') as [string, string | undefined];
        const selector = parts[part];
        if (!selector) return null;
        if (node === undefined) return `#diagram ${selector}`;
        const id = idOf(node);
        return id === null ? null : `#diagram .mdag-node[data-id="${id}"] ${selector}`;
    };
    const partElement = (key: string): Element | null => {
        const selector = selectorOf(key);
        return selector === null ? null : document.querySelector(selector);
    };
    // 色を混ぜた値 (color(srgb r g b / a)) は rgba(0〜255, …, a) に直す
    const styleValue = (element: Element, property: string): string => {
        const value = getComputedStyle(element).getPropertyValue(property).trim();
        const mixed = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(value);
        if (!mixed) return value;
        const [r, g, b] = [mixed[1], mixed[2], mixed[3]].map((part) => Math.round(Number(part) * 255));
        return mixed[4] === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Number(mixed[4])})`;
    };
    const isMap = (value: Json): value is { [key: string]: Json } => value !== null && typeof value === 'object' && !Array.isArray(value);
    // render が入れたスタイルシートと、図の中の要素の style 属性が var() で読む変数の名前
    const variablesRead = (): Json => {
        const names = new Set<string>();
        const collect = (text: string): void => {
            for (const match of text.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) names.add(match[1] ?? '');
        };
        collect(document.querySelector<HTMLStyleElement>('style[data-markdag-style]')?.textContent ?? '');
        for (const element of container.querySelectorAll('[style]')) collect(element.getAttribute('style') ?? '');
        collect(container.getAttribute('style') ?? '');
        const sorted = [...names].sort();
        return {
            'markdag の名前': sorted.filter((name) => name.startsWith('--markdag-')),
            'ほかの接頭辞の名前': sorted.filter((name) => !name.startsWith('--markdag-') && !name.startsWith('--mdag-')),
        };
    };
    const pick = (all: Record<string, string>, want: Json): Json => (isMap(want) ? Object.fromEntries(Object.keys(want).map((name) => [name, all[name] ?? '(なし)'])) : all);

    const measure = (wanted: Json): Json => {
        const out: Record<string, Json> = {};
        for (const [key, want] of isMap(wanted) ? Object.entries(wanted) : []) {
            if (key === '折りたたみ') {
                const shown = [...container.querySelectorAll<HTMLElement>('.mdag-node[data-id]')]
                    .filter((element) => element.style.display !== 'none')
                    .map((element) => Number(element.dataset.id))
                    .sort((a, b) => a - b);
                out[key] = { 閉じた: target.ownNames.diagram.view.getFolded().map((id) => nameOf(id) ?? ''), 見える: shown.map((id) => nameOf(id) ?? '') };
            } else if (key === '枝の色') {
                const lines = [...container.querySelectorAll<SVGLineElement>('line.mdag-underline')].sort((a, b) => Number(a.dataset.id) - Number(b.dataset.id));
                out[key] = pick(Object.fromEntries(lines.map((line) => [nameOf(Number(line.dataset.id)) ?? '', styleValue(line, 'stroke')])), want);
            } else if (key === '線の色') {
                const all: Record<string, string> = {};
                for (const path of container.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')) {
                    const [kind, ends] = (path.dataset.key ?? '').split(':') as [string, string];
                    const [source, end] = ends.split('>').map(Number) as [number, number];
                    all[`${kind === 'tree' ? '木の線' : `関係の線 (${kind})`} ${nameOf(source)} → ${nameOf(end)}`] = styleValue(path, 'stroke');
                }
                out[key] = pick(all, want);
            } else if (key === 'ノードの文字') {
                const elements = [...container.querySelectorAll<HTMLElement>('.mdag-node[data-id]')].sort((a, b) => Number(a.dataset.id) - Number(b.dataset.id));
                out[key] = Object.fromEntries(elements.map((element) => [nameOf(Number(element.dataset.id)) ?? '', element.querySelector('.mdag-content')?.textContent ?? '']));
            } else if (key === '読む変数') {
                out[key] = variablesRead();
            } else {
                const element = key === '図の要素' ? container : partElement(key);
                const properties = isMap(want) ? Object.keys(want) : [];
                out[key] = element ? Object.fromEntries(properties.map((property) => [property, styleValue(element, property)])) : '(なし)';
            }
        }
        return out;
    };

    target.ownNamesProbe = {
        measure,
        selectorOf,
        hovered: (key: string): boolean => partElement(key)?.matches(':hover') ?? false,
        diagnostics: (): Json => target.ownNames.diagram.diagnostics.map((item) => ({ severity: item.severity, code: item.code, message: item.message })),
        // 開閉の円を押す。押せなければ理由を返す
        clickFold: (name: string): string | null => {
            const id = idOf(name);
            if (id === null) return `ノード「${name}」がない`;
            const circle = container.querySelector(`circle.mdag-fold[data-id="${id}"]`);
            if (!circle) return `ノード「${name}」に開閉の円がない`;
            circle.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            return null;
        },
        resetFold: (): void => target.ownNames.diagram.resetFold(),
        expandAll: (): void => target.ownNames.diagram.expandAll(),
    };
}

interface Probe {
    measure(wanted: unknown): Record<string, unknown>;
    selectorOf(key: string): string | null;
    hovered(key: string): boolean;
    diagnostics(): unknown;
    clickFold(name: string): string | null;
    resetFold(): void;
    expandAll(): void;
}
type ProbeWindow = Window & { ownNamesProbe: Probe; markdag: any; ownNames: unknown };

const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

function bundleOf(api: string): string {
    const found = BUNDLES.find((bundle) => bundle.api.test(api));
    if (!found) throw new Error(`render.api の入口を読めない: ${api}`);
    const path = join(REPO_ROOT, found.file);
    if (!existsSync(path)) throw new Error(`${found.file} がない (npm run build を先に実行する)`);
    return readFileSync(path, 'utf8');
}

// 期待と実際の照合。違うときは測りの欄ごとに分けて挙げる
function compareMeasured(label: string, expected: unknown, actual: unknown): string[] {
    const whole = compareValue(label, expected, actual);
    if (whole.length === 0) return [];
    const isMap = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
    if (!isMap(expected) || !isMap(actual)) return whole;
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])];
    return keys.flatMap((key) => compareValue(`${label}.${key}`, expected[key] ?? null, actual[key] ?? null));
}

async function runScreen(page: Page, example: OwnNamesExample): Promise<string[]> {
    const { input, spec } = contentsOf(example);
    const problems = unknownKeys(spec, ['kind', 'checks', 'review', 'render', 'steps', 'expect'], example.id);
    problems.push(...unknownKeys(spec.render, ['api', 'theme'], 'render'));
    const theme = spec.render?.theme;
    if (theme !== 'light' && theme !== 'dark') return [...problems, `render.theme: light か dark でない: ${JSON.stringify(theme)}`];
    const steps = spec.steps as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(steps)) return [...problems, `steps: 手順の並びがない: ${JSON.stringify(steps)}`];
    for (const step of steps) {
        const keys = Object.keys(step);
        if (keys.length !== 1 || !STEP_KINDS.includes(keys[0]!)) return [...problems, `steps: 知らない手順: ${JSON.stringify(step)}`];
    }
    const expected = (spec.expect ?? {}) as Record<string, unknown>;
    const labels = steps.filter((step) => 'measure' in step).map((step) => String(step.measure));
    // 期待の欄は diagnostics と測りのラベルだけ。測りのラベルには全部期待がある
    problems.push(...unknownKeys(expected, ['diagnostics', ...labels], 'expect'));
    for (const label of labels) if (!(label in expected)) problems.push(`expect: 測り「${label}」の期待がない`);
    if (!('diagnostics' in expected)) problems.push('expect.diagnostics: 図の診断の期待がない');

    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
    await page.setViewportSize(VIEWPORT);
    await page.setContent(PAGE_HTML);
    await page.addScriptTag({ content: bundleOf(String(spec.render?.api ?? '')) });
    await page.evaluate(() => (window as unknown as ProbeWindow).markdag.init());
    await page.evaluate(
        ({ input, theme }) => {
            const target = window as unknown as ProbeWindow;
            document.getElementById('stage')!.classList.toggle('dark', theme === 'dark');
            const nodes = target.markdag.parseDocument(input).nodes.map((node: { id: number; refText: string }) => ({ id: node.id, refText: node.refText }));
            const diagram = target.markdag.render(document.getElementById('diagram'), input, { theme, animate: false });
            target.ownNames = { diagram, nodes };
        },
        { input, theme },
    );
    await page.evaluate(installProbe, PARTS);
    await frames(page);
    problems.push(...compareMeasured('diagnostics', expected.diagnostics, await page.evaluate(() => (window as unknown as ProbeWindow).ownNamesProbe.diagnostics())));

    for (const step of steps) {
        const [kind, value] = Object.entries(step)[0]!;
        if (kind === 'measure') {
            await frames(page);
            const label = String(value);
            const actual = await page.evaluate((wanted) => (window as unknown as ProbeWindow).ownNamesProbe.measure(wanted), expected[label] ?? null);
            problems.push(...compareMeasured(label, expected[label] ?? null, actual));
        } else if (kind === 'css') {
            await page.evaluate((css) => {
                const style = document.createElement('style');
                style.textContent = css;
                document.head.append(style);
            }, String(value));
        } else if (kind === 'hover' || kind === 'leave') {
            const key = String(value);
            const selector = await page.evaluate((key) => (window as unknown as ProbeWindow).ownNamesProbe.selectorOf(key), key);
            if (selector === null) {
                problems.push(`${kind}: 部品「${key}」を図の中で指せない`);
                continue;
            }
            if (kind === 'hover') await page.locator(selector).first().hover();
            else await page.mouse.move(VIEWPORT.width - 10, VIEWPORT.height - 10);
            await page.waitForFunction(({ key, want }) => (window as unknown as ProbeWindow).ownNamesProbe.hovered(key) === want, { key, want: kind === 'hover' }, { timeout: WAIT });
            await frames(page);
        } else if (kind === 'click_fold') {
            const failed = await page.evaluate((name) => (window as unknown as ProbeWindow).ownNamesProbe.clickFold(name), String(value));
            if (failed !== null) problems.push(`click_fold: ${failed}`);
            await frames(page);
        } else if (kind === 'reset_fold') {
            await page.evaluate(() => (window as unknown as ProbeWindow).ownNamesProbe.resetFold());
            await frames(page);
        } else if (kind === 'expand_all') {
            await page.evaluate(() => (window as unknown as ProbeWindow).ownNamesProbe.expandAll());
            await frames(page);
        }
    }
    for (const error of errors) problems.push(`ページの誤り: ${error}`);
    return problems;
}

test.describe('受け入れの例 own-names: screen', () => {
    test('例の数: 承認した数と、ディレクトリにある例の数と、回す例の数が同じ', () => {
        expect(exampleNames('screen').length).toBe(APPROVED_COUNTS.screen);
        expect(EXAMPLES.map((example) => example.name)).toEqual(exampleNames('screen'));
    });

    // ディレクトリにある例を 1 件残らず試験にする (欠けたファイルや読めない手順は、その例の試験が落とす)
    for (const example of EXAMPLES) {
        test(`${example.id} (${example.spec?.kind ?? '?'})`, async ({ page }) => {
            expect(await runScreen(page, example)).toEqual([]);
        });
    }
});
