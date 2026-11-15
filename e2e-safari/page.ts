// 測る頁を作る部品。単体の HTML に、四隅の目印 (marks.ts) と計測の関数 (probe.ts) を足す。
// 今のビルドの頁は target/release/markdag html で書き出した単体の HTML から作る (CLI はビルドした dist を焼き込むので、先に npm run build と
// cargo build -p markdag-cli --release を回す)。0.13.0 の頁は保存した 0.13.0 の単体の HTML から同じ形で作る。
// 足すものは最後の </body> の前に、CSS、JavaScript、目印、計測の関数の順に置く (承認した絵を撮った頁と同じ並び)。
// 使う側のアプリ zu の形 (図の入れ物をコンテナで包みカーソルを書き換える) は、足す前に元の HTML を書き換えて写す。
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformWithOxc } from 'vite';
import { fileSha256 } from './compare';
import { marksHtml } from './marks';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export const TOOL_DIR = here('./');
export const REPO = here('../');
export const CLI = `${REPO}target/release/markdag`;
export const NO_COMPOSITE_CSS = here('./no-composite.css');
export const APP_CSS = {
    'dags-viewer': { css: here('./app-css/dags-viewer.css'), js: here('./app-css/dags-viewer.js'), zu: false },
    'projects-dag': { css: here('./app-css/projects-dag.css'), js: here('./app-css/projects-dag.js'), zu: false },
    zu: { css: here('./app-css/zu.css'), js: null, zu: true },
} as const;
export type AppName = keyof typeof APP_CSS;

export interface BuiltPage {
    file: string;
    sha256: string;
    from: { path: string; sha256: string };
    css: Array<{ path: string; sha256: string }>;
    js: Array<{ path: string; sha256: string }>;
    zu: boolean;
    marks: boolean;
}

export const sha256Of = (file: string): string => fileSha256(readFileSync(file));

let probeCache: string | null = null;
async function probeScript(): Promise<string> {
    if (probeCache === null) {
        const source = here('./probe.ts');
        const { code } = await transformWithOxc(readFileSync(source, 'utf8'), source);
        probeCache = `<script type="module">\n${code}</script>`;
    }
    return probeCache;
}

function inject(html: string, kind: 'markdag' | 'blank', extra: string): string {
    if (!/<html[^>]*>/.test(html) || !html.includes('</body>')) throw new Error('単体の HTML に <html> か </body> がありません');
    const end = html.lastIndexOf('</body>');
    const tagged = `${html.slice(0, end)}${extra}\n${html.slice(end)}`;
    return tagged.replace(/<html([^>]*)>/, `<html$1 data-probe-page="${kind}">`);
}

const cssHtml = (css: string): string => `<style data-probe-css="${basename(css)}">\n${readFileSync(css, 'utf8')}</style>\n`;
const jsHtml = (js: string): string => `<script data-probe-js="${basename(js)}">\n${readFileSync(js, 'utf8')}</script>\n`;

// ---- zu の形 ----
// 写した元 (2026-11-04 に読んだ zu): src/hooks/useDiagramInteraction.ts の onMouseDown / onMouseUp、src/theme/markdagTheme.ts のビューポートのカーソルの上書き、
// src/components/MarkdagRenderer.tsx のコンテナ (overflow: hidden、cursor: grab) と、その中の図の入れ物 (クラス zu-markdag)。zu には手を入れない
const ZU_STAGE_CLASS = 'zu-markdag';
const ZU_CONTAINER_ATTRIBUTE = 'data-zu-container';
const ZU_CURSOR_CSS = `.markdag.${ZU_STAGE_CLASS} .mdag-viewport,.markdag.${ZU_STAGE_CLASS} .mdag-viewport:active{cursor:inherit}`;
const ZU_SCRIPT = `(function () {
    var el = document.querySelector('[${ZU_CONTAINER_ATTRIBUTE}]');
    el.addEventListener('mousedown', function (e) {
        if (e.button === 0) {
            el.style.cursor = 'grabbing';
        } else if (e.button === 2) {
            el.style.cursor = 'zoom-in';
            e.stopPropagation();
        }
    }, true);
    el.addEventListener('mouseup', function (e) {
        if (e.button === 0) {
            el.style.cursor = 'grab';
        } else if (e.button === 2) {
            el.style.cursor = 'grab';
            e.stopPropagation();
        }
    }, true);
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
})();`;
const STANDALONE_CONTAINER = '<div class="mdag-standalone"></div>';

function zuSource(html: string): string {
    const body = html.indexOf('<body>');
    const at = body < 0 ? -1 : html.indexOf(STANDALONE_CONTAINER, body);
    const end = html.lastIndexOf('</body>');
    if (at < 0 || end < at) throw new Error('単体の HTML に図の入れ物 (<div class="mdag-standalone"></div>) か </body> がありません');
    const wrapped =
        `<div ${ZU_CONTAINER_ATTRIBUTE} style="width: 100%; height: 100%; overflow: hidden; cursor: grab;">` +
        `<div class="mdag-standalone ${ZU_STAGE_CLASS}"></div></div>`;
    const extra = `<style data-zu-cursor>\n${ZU_CURSOR_CSS}\n</style>\n<script data-zu-cursor>\n${ZU_SCRIPT}\n</script>\n`;
    return `${html.slice(0, at)}${wrapped}${html.slice(at + STANDALONE_CONTAINER.length, end)}${extra}${html.slice(end)}`;
}

// ---- 頁を作る ----

// 文書を今のビルドの CLI で単体の HTML に書き出す
export function exportHtml(doc: string, out: string): { file: string; sha256: string; cli: { path: string; version: string; sha256: string } } {
    const html = execFileSync(CLI, ['html', doc], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, html);
    return { file: out, sha256: fileSha256(Buffer.from(html)), cli: { path: CLI, version: execFileSync(CLI, ['--version'], { encoding: 'utf8' }).trim(), sha256: sha256Of(CLI) } };
}

// 単体の HTML に、css、js (使う側のアプリの印)、目印、計測の関数を足す。zu なら先に zu の形に書き換える
export async function buildPage(options: { html: string; out: string; css?: string[]; js?: string[]; zu?: boolean; marks?: boolean }): Promise<BuiltPage> {
    const marks = options.marks ?? true;
    const source = readFileSync(options.html, 'utf8');
    const edited = options.zu ? zuSource(source) : source;
    const css = options.css ?? [];
    const js = options.js ?? [];
    const html = inject(edited, 'markdag', `${css.map(cssHtml).join('')}${js.map(jsHtml).join('')}${marks ? marksHtml() : ''}\n${await probeScript()}`);
    mkdirSync(dirname(options.out), { recursive: true });
    writeFileSync(options.out, html);
    return {
        file: options.out,
        sha256: fileSha256(Buffer.from(html)),
        from: { path: options.html, sha256: fileSha256(Buffer.from(source)) },
        css: css.map((path) => ({ path, sha256: sha256Of(path) })),
        js: js.map((path) => ({ path, sha256: sha256Of(path) })),
        zu: options.zu ?? false,
        marks,
    };
}

// 目印と計測の関数だけを置いた白い頁 (空白の頁を切り抜きの確かめが止めるかを見る)
export async function buildBlankPage(options: { out: string }): Promise<BuiltPage> {
    const source = '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>blank</title>\n<style>html, body { margin: 0; height: 100%; background: #ffffff; }</style>\n</head>\n<body>\n</body>\n</html>\n';
    const html = inject(source, 'blank', `${marksHtml()}\n${await probeScript()}`);
    mkdirSync(dirname(options.out), { recursive: true });
    writeFileSync(options.out, html);
    return { file: options.out, sha256: fileSha256(Buffer.from(html)), from: { path: '(白い頁)', sha256: fileSha256(Buffer.from(source)) }, css: [], js: [], zu: false, marks: true };
}
