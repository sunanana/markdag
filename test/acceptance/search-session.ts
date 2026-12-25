// 図の中の検索の受け入れの例を、playwright の本物のマウスとキーで通す口。受け入れテストと、例を全部回す台本が使う。
// 例を通すページを開いて図を描き、操作をマウスとキーにし、押す点と見えるものはページの側の部品に聞く。
// 単体 HTML の例は、公開の入口で組み立てた HTML を 1 つのページとして開き、そこへページの側の部品を足す。
import type { CDPSession, Page } from '@playwright/test';
import { CommandDriver, type DriveCommand } from './gui-editor-examples';
import type { MountPlan, SearchDriver, SearchSession } from './search-examples';
import type { SearchStage } from './search-page';
import type { SearchStageWindow } from './search-stage';

export interface SessionOptions {
    // 図を描く入口。dist はビルドした配布物、src は開発中のソース
    from: 'dist' | 'src';
    browserName: string;
}

// 図の右にある、図の外の欄の幅
const BESIDE = 180;
const STAGE = '/test/acceptance/search-stage.html';
const STANDALONE = '/search-standalone.html';
const READER = `import { createSearchStage } from '/test/acceptance/search-page.ts'; window.searchStage = createSearchStage(null, null);`;
const OUTSIDE = /https?:\/\/(?!localhost\b)/;

// 外への通信を止め、ページの例外とコンソールの誤りを集める。止めた通信の誤りは数えない
export async function watchSearchPage(page: Page): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(`ページの例外: ${error.message}`));
    page.on('console', (message) => {
        const { url } = message.location();
        if (message.type() === 'error' && !OUTSIDE.test(`${url} ${message.text()}`)) errors.push(`コンソールの誤り: ${message.text()} (${url})`);
    });
    await page.route(OUTSIDE, (route) => route.abort());
    return errors;
}

// 変換は chromium の CDP で起こす
function searchDriver(page: Page, chromium: boolean): SearchDriver {
    let client: CDPSession | null = null;
    const cdp = async (): Promise<CDPSession> => (client ??= await page.context().newCDPSession(page));
    const drive = async (command: DriveCommand): Promise<void> => {
        if (command.op === 'move') await page.mouse.move(command.x, command.y, { steps: command.steps });
        else if (command.op === 'down') await page.mouse.down({ button: command.button });
        else if (command.op === 'up') await page.mouse.up({ button: command.button });
        else if (command.op === 'click') await page.mouse.click(command.x, command.y, { button: command.button, clickCount: command.count });
        else if (command.op === 'keyDown') await page.keyboard.down(command.key);
        else if (command.op === 'keyUp') await page.keyboard.up(command.key);
        else if (command.op === 'press') await page.keyboard.press(command.key);
        else if (command.op === 'type') await page.keyboard.type(command.text);
        else if (command.op === 'wheel') await page.mouse.wheel(command.dx, command.dy);
        else if (command.op === 'compose') {
            if (command.commit) await (await cdp()).send('Input.insertText', { text: command.text });
            else await (await cdp()).send('Input.imeSetComposition', { text: command.text, selectionStart: command.text.length, selectionEnd: command.text.length });
        } else if (command.op === 'composeKey') {
            // 日本語入力が受けたあとのキーは keyCode 229 で届く
            const event = { key: command.key, code: command.key, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 };
            for (const type of ['rawKeyDown', 'keyUp'] as const) await (await cdp()).send('Input.dispatchKeyEvent', { type, ...event });
        }
    };
    return Object.assign(new CommandDriver('playwright のマウスとキー', drive, chromium), {
        selectAll: () => page.keyboard.press('ControlOrMeta+a'),
        erase: () => page.keyboard.press('Backspace'),
    });
}

export async function openSearchSession(page: Page, { from, browserName }: SessionOptions): Promise<SearchSession> {
    let standalone = '';
    await page.route(`**${STANDALONE}`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: standalone }));
    const ready = async (): Promise<void> => void (await page.waitForFunction(() => 'searchStage' in window));
    const ask = <K extends keyof SearchStage>(name: K, ...args: Parameters<SearchStage[K]>): Promise<Awaited<ReturnType<SearchStage[K]>>> =>
        page.evaluate(
            ({ name, args }) => {
                const stage = (window as unknown as SearchStageWindow).searchStage as unknown as Record<string, (...values: unknown[]) => unknown>;
                return stage[name]?.(...args);
            },
            { name: name as string, args: args as unknown[] },
        ) as Promise<Awaited<ReturnType<SearchStage[K]>>>;

    const openStandalone = async ({ sources: [source = ''], search, animate, platform, width, height, ...rest }: MountPlan): Promise<void> => {
        standalone = await page.evaluate((options) => (window as unknown as SearchStageWindow).buildSearchStandalone!(options), {
            source,
            ...(search === null && animate === null ? {} : { view: { ...(search === null ? {} : { search }), ...(animate === null ? {} : { animate }) } }),
            // 図を描く前に見せかけるので、ページの部品ではなく HTML の頭で行う
            head: `<script>Object.defineProperty(Navigator.prototype, 'platform', { get: () => ${JSON.stringify(platform)} })</script>`,
        });
        await page.setViewportSize({ width, height });
        await page.goto(STANDALONE);
        await page.addScriptTag({ type: 'module', content: READER });
        await ready();
        await ask('adopt', { ...rest, sources: [source], search, animate, platform, width, height });
    };
    return {
        driver: searchDriver(page, browserName === 'chromium'),
        ask,
        async open(plan) {
            const width = plan.width * plan.sources.length + BESIDE;
            await page.setViewportSize({ width, height: plan.height });
            await page.emulateMedia({ reducedMotion: plan.reducedMotion ? 'reduce' : 'no-preference' });
            await page.goto(`${STAGE}?from=${from}`);
            await ready();
            if (plan.by === 'standalone') return openStandalone(plan);
            // 前の例で図の上にあったマウスカーソルを、図の外へ出す
            await page.mouse.move(width - 4, plan.height - 4);
            await ask('mount', plan);
        },
    };
}
