// 図の中の検索の受け入れテスト。testdata/acceptance/search/ の例を 1 件ずつ回す (テストの名前は 面/名前)。
// - screen の例 (85 件): render で描いた図の閲覧。mountEditor の閲覧と、MarkdagView に自分で検索を付ける例も入る
// - editor の例 (36 件): GUI 編集で開いた図
// - standalone の例 (4 件): buildStandaloneHtml の HTML を 1 つのページとして開いた図
// 段ごとに本物のマウスとキーで操作し、動きが止まるのを待って、期待に書いた全部の欄を照らす。
// 図を描いて見えるものを読むことはページの側の部品、段の順と照らし方は例の読み方の部品が受け持つ (どちらも確認ページと同じ定義)。
// 公開の入口 (配布物) だけを呼ぶ。期待は expect.yaml から読み、ここに写さない。先に npm run build
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { failuresOf, listSearchExamples, runSearchExample, specProblems } from '../test/acceptance/search-examples';
import { openSearchSession, watchSearchPage } from '../test/acceptance/search-session';

const SURFACES = [
    { surface: 'screen', count: 85 },
    { surface: 'editor', count: 36 },
    { surface: 'standalone', count: 4 },
] as const;

test.beforeAll(() => {
    for (const file of ['markdag.js', 'editor.js', 'standalone.js', 'style.css', 'markdag.wasm']) {
        if (!existsSync(resolve('dist', file))) throw new Error(`dist/${file} がない (npm run build を先に実行する)`);
    }
});

for (const { surface, count } of SURFACES) {
    test.describe(`受け入れの例 @search: ${surface}`, () => {
        const examples = listSearchExamples(surface);
        test(`@search ${surface} の例が ${count} 件ある`, () => {
            expect(examples.length).toBe(count);
        });
        for (const example of examples) {
            test(`@search ${example.id} (${example.spec.kind})`, async ({ page, browserName }) => {
                // 図を何度も開き直して比べる例がある
                test.setTimeout(90_000);
                test.skip(example.spec.requires?.includes('ime') === true && browserName !== 'chromium', '日本語入力の変換 (requires の ime) は chromium の CDP (Input.imeSetComposition) でしか起こせない');
                expect(specProblems(example)).toEqual([]);
                const errors = await watchSearchPage(page);
                const run = await runSearchExample(example, await openSearchSession(page, { from: 'dist', browserName }));
                const stopped = run.error === null ? [] : [run.error];
                const skipped = run.skipped === null ? [] : [`飛ばした: ${run.skipped}`];
                expect([...stopped, ...skipped, ...failuresOf(run), ...errors], `${example.id} の通した段: ${run.trace.join(' / ')}`).toEqual([]);
                expect(run.rows.length, '照らした欄の数').toBeGreaterThan(0);
            });
        }
    });
}
