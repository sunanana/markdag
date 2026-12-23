import { defineConfig, devices } from '@playwright/test';

const PORT = 5199;

// 並列数の既定 8 は mbp のコア数に合わせて決め打ちした値。
// マシンごとに変えたいときは環境変数 MARKDAG_PLAYWRIGHT_WORKERS に正の整数を渡す (例: Mac mini は 4)。
const DEFAULT_WORKERS = 8;
const workersFromEnv = process.env.MARKDAG_PLAYWRIGHT_WORKERS;
const workers = workersFromEnv && /^[1-9]\d*$/.test(workersFromEnv) ? Number(workersFromEnv) : DEFAULT_WORKERS;

export default defineConfig({
    testDir: '.',
    // testDir を書くと .gitignore は既定で効かない。効かせないと、spec を探すときに target/ (cargo の出力、約 100 万ファイル) まで歩き、1 回ごとに 5〜15 秒かかる
    respectGitIgnore: true,
    // 単体テスト (*.test.ts) は Vitest の担当なので、Playwright は *.spec.ts だけを拾う
    testMatch: ['e2e/**/*.spec.ts'],
    outputDir: 'test-results',
    fullyParallel: true,
    // 既定 (論理 CPU の半分) より多くする。chromium の全部で 5 本は 83〜112 秒、8 本は 66 秒で、失敗は増えなかった (2026-09-30)
    workers,
    reporter: 'line',
    use: {
        baseURL: `http://localhost:${PORT}`,
        viewport: { width: 1280, height: 800 },
    },
    projects: [
        { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
        { name: 'webkit', use: { ...devices['Desktop Safari'] } },
        { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    ],
    // 開発サーバの起動と停止は Playwright に任せる (テストのあとにプロセスを残さないため)
    webServer: {
        command: `npx vite --port ${PORT} --strictPort`,
        url: `http://localhost:${PORT}/e2e/harness.html`,
        reuseExistingServer: false,
        timeout: 60_000,
    },
});
