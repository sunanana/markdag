// e2e の土台。ライブラリの 2 つの入口を、テストから page.evaluate で使えるように window に置く。
import * as core from '../src/core';
import * as markdag from '../src/index';
import { overrideScriptIntegrity } from '../src/parse/decorators';

export interface Harness {
    markdag: typeof markdag;
    core: typeof core;
    // CDN の script の integrity を差し替える口。page.route で返す差し替えの本文を SRI の照合に通すために使う
    overrideScriptIntegrity: typeof overrideScriptIntegrity;
}

// 解析と組み立ては wasm なので、init を待ってから window に置く (試験は harness が置かれるのを待ってから同期の関数を呼ぶ)。
// 開発サーバーでは src/ の入口の隣に .wasm がないので、npm run build (または npm run build:wasm) が書き出す dist/markdag.wasm を読む。
// 2 つの入口は開発サーバーでは同じ境界のモジュールを共有するので、init は 1 回で足りる
await markdag.init(new URL('/dist/markdag.wasm', location.href));

(window as unknown as { harness: Harness }).harness = {
    markdag,
    core,
    overrideScriptIntegrity,
};
