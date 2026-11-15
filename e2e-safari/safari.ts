// Safari を AppleScript (osascript) で動かす部品。
// 計測用のウィンドウを開いてページの領域の寸法を固定し、前に出し、ページの中の JavaScript を動かして結果を待ち、閉じる。
// 操作はすべて window id で指した計測用のウィンドウに向け、ユーザーのほかのウィンドウとタブには触らない。Safari の設定は変えない。
// 前提: Safari のデベロッパの設定で「リモートオートメーションを許可」と「Apple Events からの JavaScript を許可」が有効。
// 確認用の WKWebView のアプリに切り替えている間 (wkwebview.ts の useWkWebView) は、同じ関数がアプリへ向く。
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as wk from './wkwebview';

// 計測用のウィンドウを持つアプリの、System Events の前面のアプリの名前
export const browserApp = (): string => (wk.enabled() ? wk.APP_NAME : 'Safari');

export interface Bounds {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export interface PageSize {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// AppleScript の各行を -e で渡し、値は argv で渡す (文字の逃がしをしないで済むように)
export function osascript(lines: string[], args: string[] = []): string {
    const flags = lines.flatMap((line) => ['-e', line]);
    return execFileSync('osascript', [...flags, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const numbers = (text: string): number[] =>
    text
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .map(Number);

// 見えている Safari のウィンドウの id。閉じたウィンドウも visible が false のまましばらく AppleScript から見えるので除く
export function safariWindowIds(): number[] {
    if (wk.enabled()) return wk.windowIds();
    return numbers(osascript(['tell application "Safari" to get id of every window whose visible is true']));
}

export function windowBounds(id: number): Bounds {
    if (wk.enabled()) return wk.bounds(id);
    const [left = 0, top = 0, right = 0, bottom = 0] = numbers(
        osascript(['on run argv', 'tell application "Safari" to get bounds of window id ((item 1 of argv) as integer)', 'end run'], [String(id)]),
    );
    return { left, top, right, bottom };
}

export function setWindowBounds(id: number, bounds: Bounds): void {
    if (wk.enabled()) return wk.setBounds(id, bounds);
    osascript(
        [
            'on run argv',
            'set b to {(item 2 of argv) as integer, (item 3 of argv) as integer, (item 4 of argv) as integer, (item 5 of argv) as integer}',
            'tell application "Safari" to set bounds of window id ((item 1 of argv) as integer) to b',
            'end run',
        ],
        [String(id), String(bounds.left), String(bounds.top), String(bounds.right), String(bounds.bottom)],
    );
}

export function tabCount(id: number): number {
    if (wk.enabled()) return 1;
    return Number(osascript(['on run argv', 'tell application "Safari" to count tabs of window id ((item 1 of argv) as integer)', 'end run'], [String(id)]));
}

// 前面のアプリの名前 (System Events のプロセス名)
export function frontApp(): string {
    return osascript(['tell application "System Events" to get name of first application process whose frontmost is true']);
}

// 計測用のウィンドウを持つアプリのいちばん前のウィンドウの id。ウィンドウがなければ null
export function frontSafariWindowId(): number | null {
    if (wk.enabled()) return wk.frontWindowId();
    const text = osascript(['tell application "Safari"', 'if (count of windows) is 0 then return ""', 'return id of window 1', 'end tell']);
    return text === '' ? null : Number(text);
}

export function bringToFront(id: number): void {
    if (wk.enabled()) return wk.front(id);
    osascript(['on run argv', 'tell application "Safari"', 'set index of window id ((item 1 of argv) as integer) to 1', 'activate', 'end tell', 'end run'], [String(id)]);
}

export function isInFront(id: number): boolean {
    return frontApp() === browserApp() && frontSafariWindowId() === id;
}

// 前面のアプリを名前で戻す (計測のあとに、計測の前に前面にいたアプリへ戻すため)
export function activateApp(name: string): void {
    osascript(['on run argv', 'tell application "System Events" to set frontmost of first application process whose name is (item 1 of argv) to true', 'end run'], [name]);
}

// タブ 1 で JavaScript を動かし、最後の式の値を文字で返す
export function runJs(id: number, code: string): string {
    if (wk.enabled()) return wk.evaluate(id, code);
    return osascript(
        ['on run argv', 'tell application "Safari" to do JavaScript (item 1 of argv) in tab 1 of window id ((item 2 of argv) as integer)', 'end run'],
        [code, String(id)],
    );
}

export function evalJson<T>(id: number, expression: string): T {
    const text = runJs(id, `JSON.stringify((function () { return (${expression}); })() ?? null)`);
    return JSON.parse(text === '' || text === 'missing value' ? 'null' : text) as T;
}

export async function waitFor(id: number, expression: string, timeoutMs: number, label: string): Promise<void> {
    const start = Date.now();
    for (;;) {
        let value = false;
        try {
            value = evalJson<boolean>(id, `Boolean(${expression})`);
        } catch {
            value = false;
        }
        if (value) return;
        if (Date.now() - start > timeoutMs) throw new Error(`${label} を ${timeoutMs}ms 待っても整いませんでした`);
        await sleep(200);
    }
}

// 頁に埋めた計測の関数 (window.__mdagProbe) を非同期で呼ぶ。結果は頁の中に置かれるので、間をあけて取りに行く。
// 取りに行く do JavaScript も頁の中で動くので、計測の邪魔をしないよう、終わる見込みの時刻 (expectedMs) までは取りに行かない。
// pollMs は見込みの時刻のあとに取りに行く間隔 (省くと 250ms)
let callCount = 0;
export async function callProbe<T>(
    id: number,
    method: string,
    args: unknown[] = [],
    options: { expectedMs?: number; timeoutMs?: number; pollMs?: number } = {},
): Promise<T> {
    callCount += 1;
    const key = `call-${Date.now()}-${callCount}`;
    runJs(id, `window.__mdagProbe.run(${JSON.stringify(key)}, ${JSON.stringify(method)}, ${JSON.stringify(args)}); "started"`);
    const start = Date.now();
    const timeoutMs = options.timeoutMs ?? (options.expectedMs ?? 0) + 120_000;
    await sleep(options.expectedMs ?? 0);
    for (;;) {
        const result = evalJson<{ state: 'pending' } | { state: 'done'; value: T } | { state: 'error'; message: string } | null>(
            id,
            `window.__mdagProbe.take(${JSON.stringify(key)})`,
        );
        if (result === null) throw new Error(`頁の計測の関数の結果がありません (${method})。頁が読み直されたかもしれません`);
        if (result.state === 'done') return result.value;
        if (result.state === 'error') throw new Error(`頁の計測の関数が失敗しました (${method}): ${result.message}`);
        if (Date.now() - start > timeoutMs) throw new Error(`頁の計測の関数が ${timeoutMs}ms で終わりませんでした (${method})`);
        await sleep(options.pollMs ?? 250);
    }
}

export function pageSize(id: number): PageSize {
    return evalJson<PageSize>(id, '({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio })');
}

export function navigate(id: number, file: string): void {
    if (wk.enabled()) return wk.navigate(id, file);
    osascript(
        ['on run argv', 'tell application "Safari" to set URL of tab 1 of window id ((item 2 of argv) as integer) to (item 1 of argv)', 'end run'],
        [pathToFileURL(file).href, String(id)],
    );
}

// 頁を読み込み、計測の関数が整う (図が描かれ、書体が読み込まれた) まで待つ
export async function waitForProbe(id: number, timeoutMs = 60_000): Promise<void> {
    await waitFor(id, 'document.readyState === "complete" && window.__mdagProbe && window.__mdagProbe.ready()', timeoutMs, '頁の読み込み');
}

// 計測用のウィンドウの既定の置き場所 (画面の座標、ポイント) とページの領域 (CSS px)。
// 外部の画面 (CG 座標 x 1512〜4520、y 0〜1692、倍率 2) の左上寄り。内蔵の画面 (幅 1512) には 1600 の幅が収まらない
export const DEFAULT_WINDOW = { left: 1600, top: 80, width: 1600, height: 896 };

export interface OpenOptions {
    left: number;
    top: number;
    width: number;
    height: number;
}

// 計測用のウィンドウを新しく開く (タブ 1 つ)。開いたウィンドウの id を返す。
// 新しいウィンドウが出ずに既存のウィンドウのタブとして開いた場合は、そのタブ (自分が開いたもの) だけを閉じて誤りにする
export async function openWindow(file: string, options: OpenOptions): Promise<number> {
    if (wk.enabled()) {
        const id = wk.open(file, options);
        await waitFor(id, 'document.readyState === "complete"', 60_000, '頁の読み込み');
        await fitPageArea(id, options.width, options.height);
        return id;
    }
    const url = pathToFileURL(file).href;
    const before = new Set(safariWindowIds());
    osascript(['on run argv', 'tell application "Safari" to make new document with properties {URL:(item 1 of argv)}', 'end run'], [url]);
    let id: number | null = null;
    for (let i = 0; i < 50 && id === null; i += 1) {
        id = safariWindowIds().find((candidate) => !before.has(candidate)) ?? null;
        if (id === null) await sleep(100);
    }
    if (id === null) {
        osascript(
            ['on run argv', 'tell application "Safari"', 'repeat with w in windows', 'repeat with t in (tabs of w)', 'if URL of t is (item 1 of argv) then close t', 'end repeat', 'end repeat', 'end tell', 'end run'],
            [url],
        );
        throw new Error('Safari が新しいウィンドウを開きませんでした (タブとして開いたものは閉じました)');
    }
    // 頁の CSS px とウィンドウのポイントは同じ大きさ (ページの拡大が 100% の前提)。ツールバーの高さは開いてから測って足す
    setWindowBounds(id, { left: options.left, top: options.top, right: options.left + options.width, bottom: options.top + options.height + 52 });
    await waitFor(id, 'document.readyState === "complete"', 60_000, '頁の読み込み');
    await fitPageArea(id, options.width, options.height);
    return id;
}

// ページの領域が width x height の CSS px になるよう、ウィンドウの寸法を直す (3 回まで)
export async function fitPageArea(id: number, width: number, height: number): Promise<PageSize> {
    let size = pageSize(id);
    for (let i = 0; i < 3 && (size.innerWidth !== width || size.innerHeight !== height); i += 1) {
        const bounds = windowBounds(id);
        setWindowBounds(id, { ...bounds, right: bounds.right + (width - size.innerWidth), bottom: bounds.bottom + (height - size.innerHeight) });
        await sleep(300);
        size = pageSize(id);
    }
    if (size.innerWidth !== width || size.innerHeight !== height) {
        throw new Error(`ページの領域を ${width}x${height} にできませんでした (今は ${size.innerWidth}x${size.innerHeight})`);
    }
    return size;
}

export async function closeWindow(id: number): Promise<void> {
    if (wk.enabled()) return wk.close(id);
    if (!safariWindowIds().includes(id)) return;
    osascript(['on run argv', 'tell application "Safari" to close window id ((item 1 of argv) as integer)', 'end run'], [String(id)]);
    for (let i = 0; i < 20 && safariWindowIds().includes(id); i += 1) await sleep(100);
    if (safariWindowIds().includes(id)) throw new Error(`計測用のウィンドウ ${id} を閉じられませんでした`);
}

// 計測用のウィンドウにタブを足し、タブ 1 を前に戻す。タブの帯が出てページの領域が縮むので、寸法を合わせ直す
export async function addTab(windowId: number, file: string, width: number, height: number): Promise<void> {
    osascript(
        [
            'on run argv',
            'tell application "Safari"',
            'set w to window id ((item 2 of argv) as integer)',
            'make new tab at end of tabs of w with properties {URL:(item 1 of argv)}',
            'set current tab of w to tab 1 of w',
            'end tell',
            'end run',
        ],
        [pathToFileURL(file).href, String(windowId)],
    );
    await sleep(1500);
    await fitPageArea(windowId, width, height);
}

export function showTab(windowId: number, index: number): void {
    osascript(
        ['on run argv', 'tell application "Safari"', 'set w to window id ((item 1 of argv) as integer)', 'set current tab of w to tab ((item 2 of argv) as integer) of w', 'end tell', 'end run'],
        [String(windowId), String(index)],
    );
}

export function miniaturize(windowId: number, on: boolean): void {
    osascript(['on run argv', `tell application "Safari" to set miniaturized of window id ((item 1 of argv) as integer) to ${on ? 'true' : 'false'}`, 'end run'], [String(windowId)]);
}
