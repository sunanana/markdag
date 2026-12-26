// 開発サーバーが依存を探しに読む HTML が、開発で開くページだけになっていることを確かめる。
// 指定がないと、vite はリポジトリの全部の HTML を読む (docs/ignore に溜めた記録も含む)
import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import config from '../vite.config';

const DEV_PAGES = ['docs/ignore/preview/index.html', 'e2e/a.html'];
const OTHER_PAGES = ['docs/ignore/preview/sub/x.html', 'docs/ignore/records/big.html'];
// vite が、指定のないときに使う探し方
const VITE_DEFAULT = '**/*.html';

describe('依存を探しに読む HTML', () => {
    let root: string;
    beforeAll(() => {
        root = mkdtempSync(join(tmpdir(), 'markdag-vite-config-'));
        for (const page of [...DEV_PAGES, ...OTHER_PAGES]) {
            mkdirSync(dirname(join(root, page)), { recursive: true });
            writeFileSync(join(root, page), '<!doctype html>\n');
        }
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it('e2e と確認用のプレビューの直下のページだけを選び、溜めた記録と下の階層は選ばない', () => {
        const entries = config.optimizeDeps?.entries ?? VITE_DEFAULT;
        expect(globSync(entries, { cwd: root }).sort()).toEqual(DEV_PAGES);
    });

    it('指定がなければ全部を選ぶ (置いたページが探し方に掛かることの確かめ)', () => {
        expect(globSync(VITE_DEFAULT, { cwd: root }).sort()).toEqual([...DEV_PAGES, ...OTHER_PAGES].sort());
    });
});
