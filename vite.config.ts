import { defineConfig } from 'vitest/config';

export default defineConfig({
    // 依存を探しに読む HTML を、開発で開くページだけにする。既定ではリポジトリの全部の HTML を読み、docs/ignore に溜めた記録でメモリが足りなくなる
    optimizeDeps: { entries: ['e2e/*.html', 'docs/ignore/preview/*.html'] },
    test: {
        // Playwright の spec を Vitest が拾わないよう、対象を単体テストの置き場に限定する
        include: ['test/**/*.test.ts'],
        environment: 'node',
        // 包みは wasm の init を待ってから使う。global-setup で wasm を作り、setup で各ファイルの前に init する
        globalSetup: ['test/global-setup.ts'],
        setupFiles: ['test/setup.ts'],
    },
});
