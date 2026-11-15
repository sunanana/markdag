// 確認用の WKWebView のアプリ (wkwebview-app/) を、Safari と同じ形で動かす部品。使う側のアプリ (Tauri。macOS では WKWebView で描く) と
// 同じ描き方で、速さと見た目の例を確かめるためのもの。
// useWkWebView でアプリのパスを渡している間、safari.ts のウィンドウの操作と頁の JavaScript の関数がこちらへ切り替わる。
// アプリは 127.0.0.1 の HTTP で頼みを受ける (main.swift の先頭のコメント)。ウィンドウは 1 つでタブはなく、ウィンドウの id は CGWindowID。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// System Events の前面のアプリの名前 (Info.plist の CFBundleName)
export const APP_NAME = 'MdagWK';

let appPath: string | null = null;
const port = 8765;
const base = `http://127.0.0.1:${port}`;

export const enabled = (): boolean => appPath !== null;

// 渡したアプリで切り替える。null で Safari に戻す
export function useWkWebView(app: string | null): void {
    appPath = app;
    checkedWindow = null;
}

interface AppInfo {
    windowId: number;
    pid: number;
    visible: boolean;
    frontWindowId: number;
    loading: boolean;
    lastLoadError: string | null;
    webKitVersion: string;
}

const sleepSync = (ms: number): void => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// 頼みを送り、本文を返す。200 でなければ誤り。curl を同期で呼ぶ (Safari の osascript と同じく、呼んだ所で結果を待つ形にそろえる)
function request(path: string, body = '', timeoutSec = 180): string {
    const out = execFileSync('curl', ['-sS', '--max-time', String(timeoutSec), '-X', 'POST', '--data-binary', '@-', '-w', '\n%{http_code}', `${base}${path}`], {
        input: body,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const at = out.lastIndexOf('\n');
    const status = Number(out.slice(at + 1));
    const text = out.slice(0, at);
    if (status !== 200) throw new Error(`確認用の WKWebView のアプリが ${path} に ${status} を返しました: ${text}`);
    return text;
}

export function running(): boolean {
    try {
        return request('/ping', '', 2) === 'ok';
    } catch {
        return false;
    }
}

export function info(): AppInfo {
    return JSON.parse(request('/info')) as AppInfo;
}

function assertWindow(id: number): void {
    const current = info().windowId;
    if (current !== id) throw new Error(`確認用の WKWebView のアプリのウィンドウは ${current} です (渡された id は ${id})`);
}

// 頁の JavaScript は回数が多いので、ウィンドウの番号の確かめは最初の 1 回だけにする
let checkedWindow: number | null = null;
function assertWindowCached(id: number): void {
    if (checkedWindow === id) return;
    assertWindow(id);
    checkedWindow = id;
}

export function windowIds(): number[] {
    if (!running()) return [];
    const current = info();
    return current.visible ? [current.windowId] : [];
}

export function bounds(id: number): { left: number; top: number; right: number; bottom: number } {
    assertWindow(id);
    const [left, top, right, bottom] = request('/bounds').split(',').map(Number);
    return { left: left ?? 0, top: top ?? 0, right: right ?? 0, bottom: bottom ?? 0 };
}

export function setBounds(id: number, b: { left: number; top: number; right: number; bottom: number }): void {
    assertWindow(id);
    request('/bounds', `${b.left},${b.top},${b.right},${b.bottom}`);
}

export function frontWindowId(): number | null {
    if (!running()) return null;
    const current = info();
    return current.frontWindowId >= 0 ? current.frontWindowId : null;
}

// NSApp.activate は頼んだだけでは前面にならないことがあるので、System Events の frontmost も使う
export function front(id: number): void {
    assertWindow(id);
    request('/front');
    execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of first application process whose name is "${APP_NAME}" to true`]);
}

export function evaluate(id: number, code: string): string {
    assertWindowCached(id);
    return request('/eval', code);
}

export function navigate(id: number, file: string): void {
    assertWindow(id);
    request('/navigate', file, 120);
}

// アプリを起動してウィンドウを開き、ウィンドウの id を返す。もう動いていれば誤り (計測用のウィンドウは 1 つだけ)
export function open(file: string, options: { left: number; top: number; width: number; height: number }): number {
    if (!appPath) throw new Error('確認用の WKWebView のアプリが選ばれていません');
    if (running()) throw new Error(`確認用の WKWebView のアプリがもう 127.0.0.1:${port} で動いています`);
    execFileSync('open', ['-n', appPath, '--args', '--port', String(port), '--page', file, '--left', String(options.left), '--top', String(options.top), '--width', String(options.width), '--height', String(options.height)]);
    for (let i = 0; i < 100 && !running(); i += 1) sleepSync(100);
    if (!running()) throw new Error('確認用の WKWebView のアプリが 10 秒で受け始めませんでした');
    for (let i = 0; i < 600 && info().loading; i += 1) sleepSync(100);
    const current = info();
    if (current.lastLoadError) throw new Error(`頁を読み込めませんでした: ${current.lastLoadError}`);
    checkedWindow = current.windowId;
    return current.windowId;
}

export function close(id: number): void {
    if (!running()) return;
    assertWindow(id);
    const pid = info().pid;
    request('/quit');
    for (let i = 0; i < 50; i += 1) {
        if (!alive(pid)) return;
        sleepSync(100);
    }
    throw new Error(`確認用の WKWebView のアプリ (pid ${pid}) が終わりませんでした`);
}

// 前の回で残ったアプリがあれば終わらせる (計測用のウィンドウは 1 つだけにするため)
export function quitLeftover(): void {
    if (!running()) return;
    const pid = info().pid;
    request('/quit');
    for (let i = 0; i < 50 && alive(pid); i += 1) sleepSync(100);
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

// wkwebview-app/ の Swift のソースを swiftc でビルドし、<outDir>/MdagWK.app を返す (ad-hoc の codesign。Xcode のプロジェクトは作らない)
export function buildApp(sourceDir: string, outDir: string, log: (line: string) => void): string {
    const app = join(outDir, 'MdagWK.app');
    rmSync(app, { recursive: true, force: true });
    mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
    execFileSync('cp', [join(sourceDir, 'Info.plist'), join(app, 'Contents/Info.plist')]);
    log(execFileSync('swiftc', ['-O', '-swift-version', '5', '-framework', 'AppKit', '-framework', 'WebKit', '-o', join(app, 'Contents/MacOS/MdagWK'), join(sourceDir, 'main.swift')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    log(execFileSync('codesign', ['--force', '--sign', '-', app], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    if (!existsSync(join(app, 'Contents/MacOS/MdagWK'))) throw new Error('確認用の WKWebView のアプリをビルドできませんでした');
    return app;
}
