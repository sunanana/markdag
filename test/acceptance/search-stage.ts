// 図の中の検索の受け入れの例を通すページの入口。図を描いて読む口を window.searchStage に置く。
// ?from=dist ではビルドした配布物、ほかでは開発中のソースで図を描く。
// 単体 HTML の例では、このページは HTML の文字列を組み立てるだけに使う (図は、その HTML を開いたページで読む)。
import type { buildStandaloneHtml, StandaloneOptions } from '../../src/standalone';
import { createSearchStage, type MarkdagEntries, type SearchStage } from './search-page';

export interface SearchStageWindow extends Window {
    searchStage?: SearchStage;
    buildSearchStandalone?: (options: StandaloneOptions) => Promise<string>;
}

const FROM_DIST = new URLSearchParams(location.search).get('from') === 'dist';
// 場所は変数で渡す (文字のまま書くと、型の検査が配布物のファイルを探しに行く)
const path = (dist: string, source: string): string => (FROM_DIST ? `/dist/${dist}` : `/src/${source}`);
const load = async <T>(url: string): Promise<T> => (await import(/* @vite-ignore */ url)) as T;

const style = document.createElement('link');
style.rel = 'stylesheet';
style.href = path('style.css', 'style.css');
const styled = new Promise((done, fail) => Object.assign(style, { onload: done, onerror: fail }));
document.head.append(style);

const main = await load<MarkdagEntries & { init(source: URL): Promise<void> }>(path('markdag.js', 'index.ts'));
const editor = await load<Pick<MarkdagEntries, 'mountEditor'>>(path('editor.js', 'editor.ts'));
const wasm = new URL('/dist/markdag.wasm', location.href);
await main.init(wasm);
await styled;

const target = window as unknown as SearchStageWindow;
const element = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
target.buildSearchStandalone = async (options) => {
    const standalone = await load<{ buildStandaloneHtml: typeof buildStandaloneHtml; init(source: URL): Promise<void> }>(path('standalone.js', 'standalone.ts'));
    await standalone.init(wasm);
    return standalone.buildStandaloneHtml(options);
};
target.searchStage = createSearchStage({ ...main, mountEditor: editor.mountEditor }, { figures: [element('figure-1'), element('figure-2')], input: element('outside-input'), blank: element('outside-blank') });
