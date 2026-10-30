// 受け入れの例 (この置き場の <面>/<名前>/) を体験するページ (index.html から読む)。vite の開発サーバーで作業ツリーの src/ を直接読む。
// 例の置き場のディレクトリではないので、例を集める道具は <面>/<名前>/expect.yaml だけを見る。
// ?example=<screen|library>/<名前> で例を開き、例の steps (上書きの CSS、ポインタ、開閉) を順に通して測った値を、expect.yaml の期待と並べる。
// 例を付けずに開くと例の一覧を出す。cli と script の面は、一覧に打つコマンドを出す。
// 図は markdag/core の render で描く (数式とコードの飾りを外から読まないので、測る値がネットワークに左右されない)。
// 測るのは公開面に出るものだけ: 計算済みのスタイル、CSS 変数の値、図の診断、開閉の状態、線の色、解析の結果の欄。
// :hover は JS で作れないので、hover と leave の手順は人か道具が実際にポインタを動かすのを待つ。進み具合と結果は window.ownNames に置き、道具が読む。
import { parse as parseYaml, stringify } from 'yaml';
import { init, parseDocument, render, type MarkdagDiagram, type OutlineNode } from '../../../src/core';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Step =
    | { measure: string }
    | { css: string }
    | { hover: string }
    | { leave: string }
    | { click_fold: string }
    | { reset_fold: true }
    | { expand_all: true };
interface Spec {
    kind?: string;
    checks?: string;
    render?: { api?: string; theme?: 'light' | 'dark' };
    call?: { api?: string; fields?: string[] };
    command?: string;
    steps?: Step[];
    expect?: Record<string, Json>;
    review?: string;
}
interface Example {
    id: string;
    surface: string;
    name: string;
    dir: string;
    input: string;
    expectText: string;
    spec: Spec;
}
type Waiting = { kind: 'hover' | 'leave'; selector: string; seq: number } | null;

const ROOT = '/testdata/acceptance/own-names';
const SURFACES = ['screen', 'library', 'cli', 'script'];
const expectFiles = import.meta.glob<string>('/testdata/acceptance/own-names/*/*/expect.yaml', { query: '?raw', import: 'default', eager: true });
const inputFiles = import.meta.glob<string>('/testdata/acceptance/own-names/*/*/input.md', { query: '?raw', import: 'default', eager: true });

const EXAMPLES: Example[] = Object.entries(expectFiles)
    .flatMap(([path, text]) => {
        const match = /^\/testdata\/acceptance\/own-names\/([^/]+)\/([^/]+)\/expect\.yaml$/.exec(path);
        if (!match?.[1] || !match[2]) return [];
        const dir = `${ROOT}/${match[1]}/${match[2]}`;
        return [{ id: `${match[1]}/${match[2]}`, surface: match[1], name: match[2], dir, input: inputFiles[`${dir}/input.md`] ?? '', expectText: text, spec: (parseYaml(text) ?? {}) as Spec }];
    })
    .sort((a, b) => SURFACES.indexOf(a.surface) - SURFACES.indexOf(b.surface) || a.name.localeCompare(b.name));

// 部品の名前 → 図の要素の中のセレクタ。「部品@ノードの名前」と書くと、そのノードの要素の中だけを探す。どちらも文書順で最初の 1 つ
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
// 図の要素そのものの欄を書く名前と、部品でない測り方の名前
const DIAGRAM_KEY = '図の要素';
const FOLD_KEY = '折りたたみ';
const UNDERLINE_KEY = '枝の色';
const EDGE_KEY = '線の色';
const VARIABLES_KEY = '読む変数';
const TEXT_KEY = 'ノードの文字';

const params = new URLSearchParams(location.search);
const panel = document.getElementById('panel') as HTMLElement;
const stage = document.getElementById('stage') as HTMLElement;
const container = document.getElementById('diagram') as HTMLElement;
const state: { phase: 'running' | 'waiting' | 'done'; waiting: Waiting; result: { actual: Record<string, Json>; problems: string[] } | null } = { phase: 'running', waiting: null, result: null };
Object.defineProperty(window, 'ownNames', { value: state, configurable: true });

const frames = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    parent.append(element);
    return element;
};

// 打って体験するコマンド (cli と script の面)。リポジトリの根で打つ
function commandOf(example: Example): string {
    const input = `testdata/acceptance/own-names/${example.id}/input.md`;
    if (example.surface === 'cli') return `target/debug/markdag check ${input}`;
    if (example.surface === 'script') return `npm run check -- ${input}`;
    return '';
}

function showIndex(): void {
    add(panel, 'h1', 'own-names の受け入れの例');
    add(panel, 'p', 'screen と library の例はリンクで開く。cli と script の例は、リポジトリの根でコマンドを打つ (cli は先に cargo build -p markdag-cli、script は先に npm run build)。');
    for (const surface of SURFACES) {
        const items = EXAMPLES.filter((example) => example.surface === surface);
        if (items.length === 0) continue;
        add(panel, 'h2', `${surface} (${items.length} 件)`);
        const list = add(panel, 'ul');
        for (const example of items) {
            const item = add(list, 'li');
            if (surface === 'screen' || surface === 'library') {
                const link = add(item, 'a', example.name);
                link.href = `?example=${example.id}`;
            } else add(item, 'code', commandOf(example));
            add(item, 'span', ` ${example.spec.kind ?? ''}: ${example.spec.checks ?? ''}`);
        }
    }
    state.phase = 'done';
    document.body.dataset.ready = '';
}

// ノードの名前 (refText) → id。名前が空のノードは「#id」で指す
function nameOf(nodes: OutlineNode[], id: number | null): string | null {
    if (id === null) return null;
    const node = nodes[id - 1];
    return node && node.refText !== '' ? node.refText : `#${id}`;
}
function idOf(nodes: OutlineNode[], name: string): number | null {
    if (/^#\d+$/.test(name)) return Number(name.slice(1));
    return nodes.find((node) => node.refText === name)?.id ?? null;
}

function partElement(nodes: OutlineNode[], key: string): Element | null {
    const [part, node] = key.split('@') as [string, string | undefined];
    const selector = PARTS[part];
    if (!selector) return null;
    if (node === undefined) return container.querySelector(selector);
    const id = idOf(nodes, node);
    return id === null ? null : container.querySelector(`.mdag-node[data-id="${id}"] ${selector}`);
}

// 色を混ぜた値 (color(srgb r g b / a)) は、読みやすさとブラウザの違いをならすため rgba(0〜255, …, a) に直す
function styleValue(element: Element, property: string): string {
    const value = getComputedStyle(element).getPropertyValue(property).trim();
    const mixed = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(value);
    if (!mixed) return value;
    const [r, g, b] = [mixed[1], mixed[2], mixed[3]].map((part) => Math.round(Number(part) * 255));
    return mixed[4] === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Number(mixed[4])})`;
}

// スタイルシート (render が入れたもの) の規則と、図の中の要素の style 属性が var() で読む変数の名前
function variablesRead(): Json {
    const names = new Set<string>();
    const collect = (text: string): void => {
        for (const match of text.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) names.add(match[1] ?? '');
    };
    const sheet = document.querySelector<HTMLStyleElement>('style[data-markdag-style]');
    collect(sheet?.textContent ?? '');
    for (const element of container.querySelectorAll<HTMLElement | SVGElement>('[style]')) collect(element.getAttribute('style') ?? '');
    collect(container.getAttribute('style') ?? '');
    const sorted = [...names].sort();
    return {
        'markdag の名前': sorted.filter((name) => name.startsWith('--markdag-')),
        'ほかの接頭辞の名前': sorted.filter((name) => !name.startsWith('--markdag-') && !name.startsWith('--mdag-')),
    };
}

function measure(diagram: MarkdagDiagram, nodes: OutlineNode[], wanted: Json): Json {
    const out: Record<string, Json> = {};
    const entries = wanted && typeof wanted === 'object' && !Array.isArray(wanted) ? Object.entries(wanted) : [];
    for (const [key, want] of entries) {
        if (key === FOLD_KEY) {
            const shown = [...container.querySelectorAll<HTMLElement>('.mdag-node[data-id]')].filter((element) => element.style.display !== 'none').map((element) => Number(element.dataset.id)).sort((a, b) => a - b);
            out[key] = { 閉じた: diagram.view.getFolded().map((id) => nameOf(nodes, id) ?? ''), 見える: shown.map((id) => nameOf(nodes, id) ?? '') };
        } else if (key === UNDERLINE_KEY) {
            const lines = [...container.querySelectorAll<SVGLineElement>('line.mdag-underline')].sort((a, b) => Number(a.dataset.id) - Number(b.dataset.id));
            const all = Object.fromEntries(lines.map((line) => [nameOf(nodes, Number(line.dataset.id)) ?? '', styleValue(line, 'stroke')]));
            out[key] = want && typeof want === 'object' && !Array.isArray(want) ? Object.fromEntries(Object.keys(want).map((name) => [name, all[name] ?? '(なし)'])) : all;
        } else if (key === EDGE_KEY) {
            const paths = [...container.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')];
            const all: Record<string, string> = {};
            for (const path of paths) {
                const [kind, ends] = (path.dataset.key ?? '').split(':') as [string, string];
                const [source, target] = ends.split('>').map(Number) as [number, number];
                all[`${kind === 'tree' ? '木の線' : `関係の線 (${kind})`} ${nameOf(nodes, source)} → ${nameOf(nodes, target)}`] = styleValue(path, 'stroke');
            }
            out[key] = want && typeof want === 'object' && !Array.isArray(want) ? Object.fromEntries(Object.keys(want).map((name) => [name, all[name] ?? '(なし)'])) : all;
        } else if (key === TEXT_KEY) {
            const contents = [...container.querySelectorAll<HTMLElement>('.mdag-node[data-id]')].sort((a, b) => Number(a.dataset.id) - Number(b.dataset.id));
            out[key] = Object.fromEntries(contents.map((element) => [nameOf(nodes, Number(element.dataset.id)) ?? '', element.querySelector('.mdag-content')?.textContent ?? '']));
        } else if (key === VARIABLES_KEY) {
            out[key] = variablesRead();
        } else {
            const element = key === DIAGRAM_KEY ? container : partElement(nodes, key);
            const properties = want && typeof want === 'object' && !Array.isArray(want) ? Object.keys(want) : [];
            out[key] = element ? Object.fromEntries(properties.map((property) => [property, styleValue(element, property)])) : '(なし)';
        }
    }
    return out;
}

function diagnosticsOf(diagram: MarkdagDiagram): Json {
    return diagram.diagnostics.map((item) => ({ severity: item.severity, code: item.code, message: item.message }));
}

// ノードの html の頭に置いた checkbox の絵がどれか。絵の文字は解析の結果の taskIcons と 1 文字も違えずに一致するときだけ数える
function checkboxOf(html: string, icons: { todo: string; done: string } | null): string {
    const body = html.replace(/^\n<p data-lines="\d+,\d+">/, '');
    if (icons && body.startsWith(icons.done)) return '完了';
    if (icons && body.startsWith(icons.todo)) return '未完了';
    return 'なし';
}

function libraryActual(example: Example): Record<string, Json> {
    const parsed = parseDocument(example.input);
    const fields = example.spec.call?.fields ?? ['name'];
    const want = example.spec.expect ?? {};
    const actual: Record<string, Json> = {};
    if ('extracted' in want) actual.extracted = parsed.extracted;
    if ('styleUrls' in want) actual.styleUrls = parsed.styleUrls.map((url) => (url.includes('katex') ? 'KaTeX' : url.includes('highlight') ? 'highlight.js' : url));
    actual.nodes = parsed.nodes.map((node) => {
        const row: Record<string, Json> = {};
        for (const field of fields) {
            if (field === 'name') row.name = node.refText;
            else if (field === 'parent') row.parent = nameOf(parsed.nodes, node.parent);
            else if (field === 'lines') row.lines = node.lines ? `${node.lines.start},${node.lines.end}` : null;
            else if (field === 'task') row.task = node.task ? node.task.state : null;
            else if (field === 'checkbox の絵') row[field] = checkboxOf(node.html, parsed.taskIcons);
            else row[field] = (node as unknown as Record<string, Json>)[field] ?? null;
        }
        return row;
    });
    return actual;
}

const same = (a: Json, b: Json): boolean => JSON.stringify(a) === JSON.stringify(b);

function compare(expected: Record<string, Json>, actual: Record<string, Json>): string[] {
    const problems: string[] = [];
    for (const [key, want] of Object.entries(expected)) {
        if (!same(want, actual[key] ?? null)) problems.push(`${key}: 期待と違う`);
    }
    return problems;
}

async function waitFor(kind: 'hover' | 'leave', selector: string, seq: number, element: Element | null, note: HTMLElement): Promise<void> {
    if (!element) {
        note.textContent = `${selector} が見つからない`;
        return;
    }
    element.classList.add('wait-target');
    note.className = 'wait';
    note.textContent = kind === 'hover' ? '点線で囲んだ所にポインタを乗せてください' : 'ポインタを図の外へ出してください';
    state.phase = 'waiting';
    state.waiting = { kind, selector, seq };
    const done = () => (kind === 'hover' ? element.matches(':hover') : !element.matches(':hover'));
    while (!done()) await new Promise((resolve) => setTimeout(resolve, 100));
    await frames();
    element.classList.remove('wait-target');
    note.className = '';
    note.textContent = kind === 'hover' ? 'ポインタが乗った' : 'ポインタが外れた';
    state.phase = 'running';
    state.waiting = null;
}

function showHeader(example: Example): void {
    const index = EXAMPLES.findIndex((item) => item.id === example.id);
    const nav = add(panel, 'p');
    const back = add(nav, 'a', '一覧');
    back.href = '?';
    for (const [label, other] of [['前', EXAMPLES[index - 1]], ['次', EXAMPLES[index + 1]]] as const) {
        if (!other || (other.surface !== 'screen' && other.surface !== 'library')) continue;
        add(nav, 'span', ' / ');
        const link = add(nav, 'a', `${label}: ${other.id}`);
        link.href = `?example=${other.id}`;
    }
    add(panel, 'h1', example.id);
    add(panel, 'p', `${example.spec.kind ?? ''}: ${example.spec.checks ?? ''}`);
    const api = example.spec.render?.api ?? example.spec.call?.api;
    if (api) add(panel, 'p', `呼び方: ${api}`);
    if (example.spec.review) add(panel, 'p', `レビューで比べる: ${example.spec.review}`, 'wait');
}

function showResult(expected: Record<string, Json>, actual: Record<string, Json>, problems: string[], example: Example): void {
    add(panel, 'h2', '結果');
    add(panel, 'p', problems.length === 0 ? `期待と一致 (${Object.keys(expected).length} 項目)` : `期待と違う: ${problems.join('、')}`, problems.length === 0 ? 'ok' : 'ng');
    add(panel, 'h2', '測った値');
    add(panel, 'pre', stringify(actual, { indent: 4, lineWidth: 0 }));
    add(panel, 'h2', 'expect.yaml');
    add(panel, 'pre', example.expectText);
    add(panel, 'h2', 'input.md');
    add(panel, 'pre', example.input);
}

async function runScreen(example: Example): Promise<void> {
    const theme = example.spec.render?.theme ?? 'light';
    stage.classList.toggle('dark', theme === 'dark');
    const nodes = parseDocument(example.input).nodes;
    const diagram = render(container, example.input, { theme, animate: false });
    await frames();
    const expected = example.spec.expect ?? {};
    const actual: Record<string, Json> = {};
    if ('diagnostics' in expected) actual.diagnostics = diagnosticsOf(diagram);
    add(panel, 'h2', '手順');
    const list = add(panel, 'ol');
    const note = add(panel, 'p');
    const toggles = add(panel, 'p');
    let seq = 0;
    for (const step of example.spec.steps ?? [{ measure: '初め' }]) {
        seq += 1;
        const item = add(list, 'li', JSON.stringify(step));
        if ('measure' in step) {
            await frames();
            actual[step.measure] = measure(diagram, nodes, expected[step.measure] ?? null);
        } else if ('css' in step) {
            const style = document.createElement('style');
            style.textContent = step.css;
            document.head.append(style);
            const button = add(toggles, 'button', `上書き ${seq} を外す`);
            button.addEventListener('click', () => {
                style.disabled = !style.disabled;
                button.textContent = `上書き ${seq} を${style.disabled ? '付ける' : '外す'}`;
            });
        } else if ('hover' in step || 'leave' in step) {
            const kind = 'hover' in step ? 'hover' : 'leave';
            const key = 'hover' in step ? step.hover : step.leave;
            const [part, node] = key.split('@') as [string, string | undefined];
            const selector = node === undefined ? (PARTS[part] ?? part) : `.mdag-node[data-id="${idOf(nodes, node)}"] ${PARTS[part] ?? part}`;
            await waitFor(kind, `#diagram ${selector}`, seq, partElement(nodes, key), note);
        } else if ('click_fold' in step) {
            const id = idOf(nodes, step.click_fold);
            container.querySelector(`circle.mdag-fold[data-id="${id}"]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await frames();
        } else if ('reset_fold' in step) {
            diagram.resetFold();
            await frames();
        } else if ('expand_all' in step) {
            diagram.expandAll();
            await frames();
        }
        item.append(' (済み)');
    }
    const problems = compare(expected, actual);
    state.result = { actual, problems };
    showResult(expected, actual, problems, example);
}

function runLibrary(example: Example): void {
    render(container, example.input, { animate: false });
    const expected = example.spec.expect ?? {};
    const actual = libraryActual(example);
    const problems = compare(expected, actual);
    state.result = { actual, problems };
    showResult(expected, actual, problems, example);
}

await init(new URL('/dist/markdag.wasm', location.href));
const requested = EXAMPLES.find((example) => example.id === params.get('example'));
if (!requested) showIndex();
else {
    showHeader(requested);
    if (requested.surface === 'library') runLibrary(requested);
    else if (requested.surface === 'screen') await runScreen(requested);
    else add(panel, 'pre', commandOf(requested));
    state.phase = 'done';
    document.body.dataset.ready = '';
}
