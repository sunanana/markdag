// 図を描くコード例を、公開したときと同じファイルを読むブラウザの頁で動かし、描くたびに、図に目当ての要素があるかを数える。
// 頁の読むファイルは配布物と、それが使う外部ライブラリだけで、外への通信は断る
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { Browser } from '@playwright/test';
import { transformWithOxc } from 'vite';
import { matchSpecs, type DocExamples, type ExampleDrawing, type ExampleSpec } from './examples';
import type { Checked, CodeBlock, Problem } from './markdown';

const ORIGIN = 'http://markdag.invalid';
const TIMEOUT = 10_000;
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css' };

interface Manifest {
    name: string;
    module?: string;
    exports?: Record<string, string | { import: string }>;
    dependencies?: Record<string, string>;
}
const LIBRARIES = 'node_modules';

// 名前だけの import の行き先。公開の入口は配布物のファイル、配布物が使う外部ライブラリは ESM の入口
async function importMap(root: string): Promise<string> {
    const read = async (path: string): Promise<Manifest> => JSON.parse(await readFile(join(root, path, 'package.json'), 'utf8')) as Manifest;
    const own = await read('.');
    const imports: Record<string, string> = {};
    for (const [entry, target] of Object.entries(own.exports ?? {})) if (typeof target !== 'string') imports[own.name + entry.slice(1)] = ORIGIN + target.import.slice(1);
    const waiting = Object.keys(own.dependencies ?? {});
    for (const name of waiting) {
        const { module, dependencies } = await read(join(LIBRARIES, name));
        if (module === undefined) throw new Error(`${name} に ESM の入口がない`);
        imports[name] = `${ORIGIN}/${LIBRARIES}/${name}/${module}`;
        waiting.push(...Object.keys(dependencies ?? {}).filter((next) => !waiting.includes(next)));
    }
    return JSON.stringify({ imports });
}

async function drawExample(browser: Browser, root: string, html: string, block: CodeBlock, { before, steps }: ExampleDrawing): Promise<Problem[]> {
    const at = `${block.doc}:${block.line}`;
    // import はどの行にあっても初めに読まれるので、例の前後にそのままつなげる。描くたびに、数え終わるまで次へ進まずに待つ
    const runs = steps.map(({ run }, index) => `${run}\nawait window.markdagEvalCount(${index});`);
    const { code } = await transformWithOxc([before, block.code, ...runs, 'window.markdagEvalDrawn = true;'].join('\n'), `example.${block.lang}`);
    const page = await browser.newPage();
    try {
        const problems: Problem[] = [];
        await page.exposeFunction('markdagEvalCount', async (index: number) => {
            const number = steps.length > 1 ? ` (${index + 1} 回目に描いたあと)` : '';
            for (const [selector, expected] of Object.entries(steps[index]?.shows ?? {})) {
                const actual = await page.locator(selector).count();
                if (actual !== expected) problems.push({ at, message: `コード例の描いた図の要素の数が違う${number}: ${selector} は、対応表では ${expected}、実際は ${actual}` });
            }
        });
        const failures: string[] = [];
        page.on('pageerror', (error) => void failures.push(error.message));
        await page.route('**/*', async (route) => {
            const { origin, pathname } = new URL(route.request().url());
            if (origin !== ORIGIN) return route.abort();
            if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
            if (pathname === '/example.js') return route.fulfill({ contentType: 'text/javascript', body: code });
            if (!['/dist/', `/${LIBRARIES}/`].some((folder) => pathname.startsWith(folder))) return route.fulfill({ status: 404 });
            return route.fulfill({ contentType: TYPES[extname(pathname)] ?? 'application/octet-stream', body: await readFile(join(root, pathname)) });
        });
        await page.goto(`${ORIGIN}/`);
        const drawn = page.waitForFunction(() => 'markdagEvalDrawn' in window, null, { timeout: TIMEOUT }).then(() => null, () => `${TIMEOUT / 1000} 秒で終わらなかった`);
        const failed = page.waitForEvent('pageerror', { timeout: TIMEOUT }).then(() => null, () => null);
        const late = await Promise.race([drawn, failed]);
        const failure = failures[0] ?? late;
        return failure === null ? problems : [...problems, { at, message: `コード例を頁で動かすと失敗した: ${failure}` }];
    } finally {
        await page.close();
    }
}

// 対応表で描くと決めたコード例を描く。1 つもなければブラウザを開かない。項目とコード例の食い違いは型の検査が知らせるので、ここでは出さない
export async function drawExamples(root: string, docs: DocExamples[], examples: ExampleSpec[]): Promise<Checked> {
    const drawings = [...matchSpecs(docs, examples).matched].flatMap(([block, { draw }]) => (draw ? [{ block, draw }] : []));
    if (drawings.length === 0) return { problems: [], checked: 0 };
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.launch();
    try {
        const html = `<!doctype html><script type="importmap">${await importMap(root)}</script><div id="container" style="width: 800px; height: 600px"></div><script type="module" src="/example.js"></script>`;
        const found = await Promise.all(drawings.map(({ block, draw }) => drawExample(browser, root, html, block, draw)));
        return { problems: found.flat(), checked: drawings.length };
    } finally {
        await browser.close();
    }
}
