// GUI 編集の矢印キーは、親・子・兄弟によらず、押した向きで見た目にいちばん近いノードへ動く。手前のノードは飛び越さず、行き先がなければ選択を変えない。
// 近さの式の細かい所は行き先の計算の単体テストが見るので、ここではビルドした配布物の図で、箱と線が正しく渡ること (倍率、パン、動きの途中、閉じた枝、
// 差分の残像によらない)、閉じた枝を開かないこと、来たノードへ戻ること、図の外のノードを見せることを、キーを押して選んだノードで見る。先に npm run build。
// 期待は要件の式から手で計算した。図の座標 (倍率 1 のときの px) の箱は、画面で測った値を図ごとのコメントに書く。
//   すき間: 選んだノードの辺から相手の手前の辺まで。横のずれ: 直角の向きの箱と箱のあいだ (重なれば 0 で、正面)
//   近さ = (すき間 + 横のずれ × 2) × 重み。重みは、正面と線の先が 1、斜めが 1.5、ほぼ真横 (横のずれがすき間の 2 倍を超える) が 3
//   いちばん小さい値の 1.1 倍 + 2px までは同じ近さで、線の先、中心のずれが小さいもの、上 (↑ ↓ では左) の順に選ぶ
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { EditorOptions, MarkdagEditor } from '../src/editor';

type NearestWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
    // onSelectionChange で選んだノードの名前と、その時に図の動きの途中だったか
    visited: Array<{ label: string; moving: boolean }>;
};
type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

const KEYS: readonly ArrowKey[] = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
const AREA = { width: 1400, height: 1000 };

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 左から右。設計 には 調査 からの矢印、テスト には 実装 からの矢印が入り、どちらにもルートからの線はない
//   企画 x 8..40 y -10..10
//   調査 x 108..140 y -81..-61、聞き取り x 208..272 y -117..-97、競合の比較 x 208..288 y -90..-70
//   設計 x 208..240 y -46..-26、画面 x 308..340 y -59..-39、API x 308..335 y -32..-12
//   実装 x 108..176 y 34..54、フロント x 244..344 y 21..41、バック x 244..328 y 47..67
//   テスト x 420..503 y 34..54、単体 x 571..639 y 21..41、結合 x 571..639 y 47..67
const LR = md([
    '---',
    'markdag:',
    '    relations:',
    '        depends:',
    '            - 調査 --> 設計',
    '            - 実装 --> テスト',
    '    groups:',
    '        dev: { label: 開発, boundary: true }',
    '        test: { label: 確認, boundary: true }',
    '---',
    '# 企画',
    '## 調査',
    '- 聞き取り',
    '- 競合の比較',
    '## 設計',
    '- 画面',
    '- API',
    '## 実装 %dev',
    '- フロント',
    '- バック',
    '## テスト %test',
    '- 単体',
    '- 結合',
]);

// 上から下。左に矢印でつないだ 3 つの見出し、右に左から右の枠 (見出し 2 つが縦に並び、項目はその右に縦に並ぶ)
//   進める順番 x -40..40 y 0..20
//   計画書を直す x -250..-132 y 60..80、計算を作る x -242..-140 y 120..140、図に描く x -234..-148 y 180..200
//   答え待ち x -80..20 y 108..128、言語を決める x 89..242 y 82..102、名前を決める 同じ x y 108..128、範囲を決める 同じ x y 135..155
//   決まり x -80..4 y 179..199、進める場所 x 73..188 y 166..186、書く場所 x 73..172 y 193..213
const TB = md([
    '---',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    '            - 計画書を直す --> 計算を作る --> 図に描く',
    '    groups:',
    '        memo: { label: メモ, boundary: true, direction: LR }',
    '---',
    '# 進める順番',
    '## [ ] 計画書を直す',
    '## [ ] 計算を作る',
    '## [ ] 図に描く',
    '## 答え待ち %memo',
    '- [ ] 言語を決める',
    '- [ ] 名前を決める',
    '- [ ] 範囲を決める',
    '## 決まり %memo',
    '- 進める場所',
    '- 書く場所',
]);

// 上から下で、閉じる枝のある図。設計 を閉じた形:
//   新機能 x -24..24 y 0..20、設計 x -43..-11 y 60..80、実装 x 11..43 y 60..80、図 x 19..35 y 120..140
const TB_BRANCH = md(['---', 'markdag:', '    direction: TB', '---', '# 新機能', '## 設計', '### 画面', '### API', '## 実装', '### 図']);

// 上から下で、矢印でつないだ 3 つの見出しが縦に並ぶ図 (手順書の形)。3 つとも閉じた形:
//   進める順番 x -40..40 y 0..20、1 回目 x -22..22 y 60..80、2 回目 同じ x y 120..140、3 回目 同じ x y 180..200
const LANE = md([
    '---',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    '            - 1 回目 --> 2 回目 --> 3 回目',
    '---',
    '# 進める順番',
    '## 1 回目',
    '### 調べる',
    '## 2 回目',
    '### 作る',
    '## 3 回目',
    '### 確かめる',
]);

// 親を含まない枠 (アプリ) の根の 検索API が、内側のグループ (API班) で向きを全体と同じに戻す図
const nested = (whole: 'LR' | 'TB'): string =>
    md([
        '---',
        'markdag:',
        `    direction: ${whole}`,
        '    groups:',
        `        app: { label: アプリ, boundary: true, direction: ${whole === 'LR' ? 'TB' : 'LR'} }`,
        `        api: { label: API班, boundary: true, direction: ${whole} }`,
        '---',
        '# 新機能',
        '## 運用',
        '### 一覧画面 %app',
        '### 登録画面 %app',
        '### 検索API %app %api',
        '- 条件',
        '- 並び順',
        '### 監視',
    ]);

let errors: string[] = [];

test.beforeEach(({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
});
test.afterEach(() => {
    expect(errors, 'ページのエラー').toEqual([]);
});

async function frames(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

async function mount(page: Page, source: string, options: Pick<EditorOptions, 'animate' | 'diffFrom'> = {}): Promise<void> {
    await page.setViewportSize(AREA);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, area, options }) => {
            const target = window as unknown as NearestWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            container.style.width = `${area.width}px`;
            container.style.height = `${area.height}px`;
            target.visited = [];
            target.editor = target.editorHarness.editor.mountEditor(container, source, {
                mode: 'edit',
                animate: false,
                ...options,
                onSelectionChange: (selection) => {
                    const view = target.editor?.view;
                    const id = selection.kind === 'nodes' ? selection.nodes[0]?.id : undefined;
                    if (!view || id === undefined) return;
                    const [now, goal] = [view.nodeRects([id]).get(id), view.nodeRects([id], { settled: true }).get(id)];
                    target.visited.push({
                        label: view.getDocument()?.parsed.nodes.find((node) => node.id === id)?.refText ?? '',
                        moving: !now || !goal || Math.hypot(now.x - goal.x, now.y - goal.y) > 1,
                    });
                },
            });
        },
        { source, area: AREA, options },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await frames(page);
}

// 選んでいるノードの名前 (2 つ以上なら , でつなぐ)。ノードの選択でなければ種類
async function selected(page: Page): Promise<string> {
    return page.evaluate(() => {
        const editor = (window as unknown as NearestWindow).editor!;
        const selection = editor.getSelection();
        return selection.kind === 'nodes' ? selection.nodes.map((node) => node.refText).join() : selection.kind;
    });
}

async function boxOf(page: Page, label: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const rect = await page.evaluate((label) => {
        const { view } = (window as unknown as NearestWindow).editor!;
        const id = view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id;
        return (id === undefined ? undefined : view.nodeRects([id]).get(id)) ?? null;
    }, label);
    if (!rect) throw new Error(`「${label}」の箱がない`);
    return rect;
}

// 今の選択のまま、ノードの箱の真ん中を押す
async function click(page: Page, label: string): Promise<void> {
    const box = await boxOf(page, label);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => selected(page), `「${label}」を押した`).toBe(label);
}

// 選択を外してから押す (コンテキストメニューが、押したいノードに重なっていることがあるため)
async function choose(page: Page, label: string): Promise<void> {
    await page.keyboard.press('Escape');
    await expect.poll(() => selected(page), 'Esc で選択を外した').toBe('none');
    await click(page, label);
}

// キーを順に押し、着いたノードを確かめる
async function walk(page: Page, steps: ReadonlyArray<readonly [ArrowKey, string]>): Promise<void> {
    for (const [index, [key, label]] of steps.entries()) {
        await page.keyboard.press(key);
        await expect.poll(() => selected(page), `${index + 1} つ目の ${key}`).toBe(label);
    }
}

// 行き先のないキー。選択は変わらず、知らせも出ない
async function expectStay(page: Page, key: ArrowKey, label: string): Promise<void> {
    const count = (): Promise<number> => page.evaluate(() => (window as unknown as NearestWindow).visited.length);
    const before = await count();
    await page.keyboard.press(key);
    await frames(page);
    expect(await selected(page), `${key} では動かない`).toBe(label);
    expect(await count(), `${key} では選択の知らせも出ない`).toBe(before);
}

async function fold(page: Page, labels: string[]): Promise<void> {
    await page.evaluate((labels) => {
        const { view } = (window as unknown as NearestWindow).editor!;
        view.setFolded((view.getDocument()?.parsed.nodes ?? []).filter((node) => labels.includes(node.refText)).map((node) => node.id));
    }, labels);
    await expect.poll(() => folded(page)).toEqual(labels);
}

async function folded(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const { view } = (window as unknown as NearestWindow).editor!;
        return view.getFolded().map((id) => view.getDocument()?.parsed.nodes.find((node) => node.id === id)?.refText ?? '');
    });
}

async function sourceOf(page: Page): Promise<string> {
    return page.evaluate(() => (window as unknown as NearestWindow).editor!.getSource());
}

async function setSource(page: Page, source: string): Promise<void> {
    await page.evaluate((source) => (window as unknown as NearestWindow).editor!.setSource(source), source);
}

test.describe('上から下の図', () => {
    // どの段も、次の項目が正面ですき間 6〜11px。見出しの 答え待ち は横のずれ 68px なので、(6 + 137) × 3 = 429 で遠い
    test('@editor 縦に並んだタスクを ↓ で下り、次の見出しの項目へ続けて進み、↑ で上る。端では動かない', async ({ page }) => {
        await mount(page, TB);
        await choose(page, '言語を決める');
        await walk(page, [
            ['ArrowDown', '名前を決める'],
            ['ArrowDown', '範囲を決める'],
            // 親の違う項目。すき間 166 - 155 = 11、正面
            ['ArrowDown', '進める場所'],
            ['ArrowDown', '書く場所'],
        ]);
        // 書く場所 の下の辺 213 より先に、ノードはない
        await expectStay(page, 'ArrowDown', '書く場所');
        await walk(page, [
            ['ArrowUp', '進める場所'],
            ['ArrowUp', '範囲を決める'],
            ['ArrowUp', '名前を決める'],
            ['ArrowUp', '言語を決める'],
        ]);
    });

    test('@editor 枠の中の見出しから ← で枠の外のタスクへ動き、→ で戻る', async ({ page }) => {
        await mount(page, TB);
        await choose(page, '答え待ち');
        await walk(page, [
            // 計算を作る: 正面ですき間 60。計画書を直す: すき間 53、上へ 28 で (53 + 57) × 1.5 = 165
            ['ArrowLeft', '計算を作る'],
            // 答え待ち: 正面ですき間 60。決まり: すき間 60、下へ 39 で (60 + 78) × 1.5 = 207
            ['ArrowRight', '答え待ち'],
        ]);
    });

    test('@editor 列の端とルートで、行き先のないキーを押しても反対の端へ回らない', async ({ page }) => {
        await mount(page, TB);
        await choose(page, '図に描く');
        // 下の辺 200 より先に始まるノードはない (書く場所 の上の辺は 193)
        await expectStay(page, 'ArrowDown', '図に描く');
        await expectStay(page, 'ArrowLeft', '図に描く');
        await choose(page, '進める順番');
        await expectStay(page, 'ArrowUp', '進める順番');
    });
});

test.describe('左から右の図', () => {
    test('@editor → で子へ進み、← で親へ戻る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, '設計');
        await walk(page, [
            // 画面 と API はどちらも正面ですき間 68、中心のずれ 13。同じなので上の 画面
            ['ArrowRight', '画面'],
            // 設計: 線の先ですき間 68。競合の比較: すき間 20、上へ 11 で (20 + 23) × 1.5 = 64。同じ近さなので線の先
            ['ArrowLeft', '設計'],
        ]);
    });

    test('@editor ↑ ↓ は兄弟に限らず、ほかの枝のノードへ動く。端では動かない', async ({ page }) => {
        await mount(page, LR);
        await choose(page, '競合の比較');
        await walk(page, [
            // 設計: 正面ですき間 25。画面: すき間 11、右へ 20 で (11 + 40) × 1.5 = 77
            ['ArrowDown', '設計'],
            // フロント: すき間 47、右へ 4 で (47 + 8) × 1.5 = 82。実装: すき間 60、左へ 32 で (60 + 65) × 1.5 = 186
            ['ArrowDown', 'フロント'],
            ['ArrowDown', 'バック'],
        ]);
        await expectStay(page, 'ArrowDown', 'バック');
        await walk(page, [
            ['ArrowUp', 'フロント'],
            // API: 正面ですき間 33。来た 設計 とは線でつながっていないので、近いほうへ動く
            ['ArrowUp', 'API'],
        ]);
    });

    test('@editor relations の矢印を ← でさかのぼり、→ で矢印の先へ戻る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, '設計');
        await walk(page, [
            // 調査: 矢印の元で、すき間 68、上へ 16 で 68 + 31 = 99。企画: すき間 168、下へ 16 で (168 + 31) × 1.5 = 299
            ['ArrowLeft', '調査'],
            // いちばん近いのは正面の 競合の比較 (68)。来た 設計 は矢印の先で、同じ列にある
            ['ArrowRight', '設計'],
        ]);
    });

    // 調査 --> 画面 と書き、画面 のある枝を閉じた形: 企画 x 8..40 y -10..10、調査 x 108..140 y -77..-57、設計 x 208..240 y -32..-12
    test('@editor 閉じた枝の中へ向かう矢印は、枝の見えているノードにつながる線として数える', async ({ page }) => {
        await mount(page, LR.replace('調査 --> 設計', '調査 --> 画面'));
        await fold(page, ['設計']);
        await choose(page, '設計');
        // 調査: 矢印の元で、すき間 68、上へ 25 で 68 + 49 = 117。企画: ルートからの線の元で、すき間 168、下へ 2 で 168 + 5 = 173。
        // 矢印を数えなければ 調査 は 117 × 1.5 = 176 で、同じ近さの中から線の先の 企画 が選ばれる
        await walk(page, [['ArrowLeft', '調査']]);
        expect(await folded(page)).toEqual(['設計']);
    });
});

// 閉じた枝のノードも、行き先は見えているノードの中から選ぶ。どのキーでも枝は開かない
test.describe('枠の中を矢印でつないだ図', () => {
    // 続きの見出しは、配置の上では前の見出しの先に並ぶ。それでも木の親は枠の外の 1 つなので、枠の根どうしの線として枠の向きでさかのぼる
    const tasks = (count: number, name: string): string[] => Array.from({ length: count }, (_, index) => `- ${name} ${index + 1}`);

    for (const [name, boundary] of [['枠', 'boundary: true, '], ['枠の線を出さないグループ', '']] as const) {
        test(`@editor 左から右の図の、上から下の${name}: 続きの見出しから ↑ で前の見出しへさかのぼり、↓ で戻る`, async ({ page }) => {
            await mount(
                page,
                md([
                    '---',
                    'markdag:',
                    '    groups:',
                    `        prepare: { label: 準備, ${boundary}direction: TB }`,
                    '    relations:',
                    '        chain:',
                    '            - 設計 --> 実装 --> 確認',
                    '---',
                    '# 手順',
                    '## 設計 %prepare',
                    ...tasks(3, '図面'),
                    '## 実装 %prepare',
                    ...tasks(3, '画面'),
                    '## 確認 %prepare',
                ]),
            );
            await choose(page, '確認');
            await walk(page, [['ArrowUp', '実装'], ['ArrowUp', '設計'], ['ArrowDown', '実装'], ['ArrowDown', '確認']]);
        });
    }

    for (const count of [3, 9]) {
        test(`@editor 上から下の図の、左から右の枠: 前の見出しの項目が ${count} 個でも、続きの見出しから ← で前の見出しへさかのぼる`, async ({ page }) => {
            await mount(
                page,
                md([
                    '---',
                    'markdag:',
                    '    direction: TB',
                    '    groups:',
                    '        prepare: { label: 準備, boundary: true, direction: LR }',
                    '        publish: { label: 公開, boundary: true, direction: LR }',
                    '    relations:',
                    '        chain:',
                    '            - 分ける --> 作る --> 読む --> 組み立て --> 試す --> 出す',
                    '---',
                    '# 手順',
                    '## 分ける %prepare',
                    '## 作る %prepare',
                    ...tasks(count, '部品'),
                    '## 読む %prepare',
                    '## 組み立て %publish',
                    '## 試す %publish',
                    '## 出す %publish',
                ]),
            );
            await choose(page, '読む');
            await walk(page, [['ArrowLeft', '作る'], ['ArrowLeft', '分ける']]);
            await choose(page, '出す');
            await walk(page, [['ArrowLeft', '試す'], ['ArrowLeft', '組み立て']]);
        });
    }

    test('@editor 向きの違う枠が入れ子で、両端が両方の枠の根なら、内側の枠の向きでさかのぼる', async ({ page }) => {
        await mount(
            page,
            md([
                '---',
                'markdag:',
                '    groups:',
                '        outer: { label: 外側, boundary: true, direction: TB }',
                '        inner: { label: 内側, boundary: true, direction: LR }',
                '    relations:',
                '        depends:',
                '            - 前 --> 後',
                '---',
                '# 全体',
                '## 親',
                '- 前 %outer %inner',
                ...tasks(12, '部品').map((line) => `    ${line}`),
                '- 後 %outer %inner',
                '- 別 %outer',
                '- 残り %outer',
            ]),
        );
        await choose(page, '後');
        await walk(page, [['ArrowLeft', '前']]);
    });
});

test.describe('閉じた枝', () => {
    // 設計 を閉じた形: 設計 x 208..240 y -44..-24、調査 y -70..-50、競合の比較 y -70..-50、フロント y 10..30、バック y 36..56、テスト x 420..503 y 23..43
    test('@editor 左から右: 閉じたノードから 4 つのキーで動いても、枝は開かない', async ({ page }) => {
        await mount(page, LR);
        await fold(page, ['設計']);
        for (const [key, label] of [
            // 矢印の元で、すき間 68、上へ 6
            ['ArrowLeft', '調査'],
            // 正面ですき間 6
            ['ArrowUp', '競合の比較'],
            // すき間 34、右へ 4 で (34 + 8) × 1.5 = 63。実装 は (47 + 65) × 1.5 = 168
            ['ArrowDown', 'フロント'],
            // すき間 4、下へ 34。ほぼ真横だが 50 以下なので残る。バック は下へ 60 で外れ、テスト の手前には フロント がある
            ['ArrowRight', 'フロント'],
        ] as const) {
            await choose(page, '設計');
            await walk(page, [[key, label]]);
            expect(await folded(page), `${key} では開かない`).toEqual(['設計']);
        }
    });

    test('@editor 上から下: 閉じたノードから 4 つのキーで動いても、枝は開かない', async ({ page }) => {
        await mount(page, TB_BRANCH);
        await fold(page, ['設計']);
        await choose(page, '設計');
        await expectStay(page, 'ArrowLeft', '設計');
        for (const [key, label] of [
            ['ArrowUp', '新機能'],
            ['ArrowRight', '実装'],
            // 下にあるのは、すき間 40、右へ 30 の 図 だけ
            ['ArrowDown', '図'],
        ] as const) {
            await choose(page, '設計');
            await walk(page, [[key, label]]);
            expect(await folded(page), `${key} では開かない`).toEqual(['設計']);
        }
    });

    test('@editor 閉じた見出しの並びを ↓ で下りて ↑ で上っても、1 つも開かない', async ({ page }) => {
        const closed = ['1 回目', '2 回目', '3 回目'];
        await mount(page, LANE);
        await fold(page, closed);
        await choose(page, '1 回目');
        await walk(page, [
            ['ArrowDown', '2 回目'],
            ['ArrowDown', '3 回目'],
        ]);
        await expectStay(page, 'ArrowDown', '3 回目');
        await walk(page, [
            ['ArrowUp', '2 回目'],
            ['ArrowUp', '1 回目'],
        ]);
        expect(await folded(page)).toEqual(closed);
    });

    // 閉じた形: 登録画面 x 386..497 y -21..-1、検索API x 526..674 y 1..21、監視 x 224..256 y 63..83
    test('@editor 親を含まない枠の根が内側で向きを左から右に戻す形: 子の並ぶ → でも、枠の向きの ↓ でも開かない', async ({ page }) => {
        await mount(page, nested('LR'));
        await fold(page, ['検索API']);
        await choose(page, '検索API');
        // 下にあるのは 監視 だけで、左へ 270 ずれている (ほぼ真横で、80 を超えるので外れる)
        await expectStay(page, 'ArrowDown', '検索API');
        // いちばん右のノード
        await expectStay(page, 'ArrowRight', '検索API');
        expect(await folded(page)).toEqual(['検索API']);
    });

    // 閉じた形: 検索API x -92..56 y 239..259、監視 x 106..138 y 120..140
    test('@editor 親を含まない枠の根が内側で向きを上から下に戻す形: 子の並ぶ ↓ でも、枠の向きの → でも開かない', async ({ page }) => {
        await mount(page, nested('TB'));
        await fold(page, ['検索API']);
        await choose(page, '検索API');
        // いちばん下のノード
        await expectStay(page, 'ArrowDown', '検索API');
        // 右にあるのは 監視 だけで、すき間 50、上へ 99 (すき間の 2 倍を超えない)
        await walk(page, [['ArrowRight', '監視']]);
        expect(await folded(page)).toEqual(['検索API']);
    });
});

test.describe('倍率、パン、動きによらない', () => {
    // ノードを (at.x, at.y) に置いてから押して選び、キーを 1 回押したあとに選んでいるノード
    async function stepAt(page: Page, label: string, key: ArrowKey, k: number, at: { x: number; y: number }): Promise<string> {
        await page.keyboard.press('Escape');
        await page.evaluate(
            ({ label, k, at }) => {
                const { view } = (window as unknown as NearestWindow).editor!;
                const id = view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id ?? 0;
                view.setTransform({ x: 0, y: 0, k });
                const rect = view.nodeRects([id]).get(id);
                if (!rect) throw new Error(`「${label}」の箱がない`);
                view.setTransform({ x: at.x - rect.x - rect.width / 2, y: at.y - rect.y - rect.height / 2, k });
            },
            { label, k, at },
        );
        await page.mouse.click(at.x, at.y);
        expect(await selected(page), `倍率 ${k} で「${label}」を選んだ`).toBe(label);
        await page.keyboard.press(key);
        return selected(page);
    }

    for (const [name, source, known] of [
        ['左から右', LR, { '設計 ArrowRight': '画面', '競合の比較 ArrowDown': '設計', 'バック ArrowDown': 'バック' }],
        ['上から下', TB, { '答え待ち ArrowLeft': '計算を作る', '範囲を決める ArrowDown': '進める場所', '図に描く ArrowDown': '図に描く' }],
    ] as const) {
        test(`@editor ${name}の図: 全部のノード × 4 つのキーの行き先が、倍率 0.3、1、2 とパンで変わらない`, async ({ page }) => {
            test.slow();
            await mount(page, source);
            const labels = await page.evaluate(() => (window as unknown as NearestWindow).editor!.view.getDocument()?.parsed.nodes.map((node) => node.refText) ?? []);
            const targets: Array<Record<string, string>> = [];
            for (const [k, at] of [
                [1, { x: 700, y: 500 }],
                [0.3, { x: 903.4, y: 611.7 }],
                [2, { x: 520.6, y: 340.2 }],
            ] as const) {
                const found: Record<string, string> = {};
                for (const label of labels) for (const key of KEYS) found[`${label} ${key}`] = await stepAt(page, label, key, k, at);
                targets.push(found);
            }
            const [whole, small, large] = targets;
            expect(whole, '手で計算した行き先').toMatchObject(known);
            expect(small, '倍率 0.3').toEqual(whole);
            expect(large, '倍率 2').toEqual(whole);
        });
    }

    // 箱が閉じた形から開いた形へ動いている間も、行き先は動き終えたあとの位置 (LR の先頭のコメント) で決まる
    for (const animate of [false, true]) {
        test(`@editor 枝を開いた直後に続けて速く押した道筋 (${animate ? '動きのある図' : '動きのない図'})`, async ({ page }) => {
            await mount(page, LR, { animate });
            await fold(page, ['設計', '実装']);
            // 閉じる動きが終わってから選ぶ
            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const { view } = (window as unknown as NearestWindow).editor!;
                        const goals = view.nodeRects(undefined, { settled: true });
                        return [...view.nodeRects()].every(([id, rect]) => Math.hypot(rect.x - (goals.get(id)?.x ?? 0), rect.y - (goals.get(id)?.y ?? 0)) < 0.5);
                    }),
                )
                .toBe(true);
            await choose(page, '設計');
            await page.evaluate(() => {
                const target = window as unknown as NearestWindow;
                target.visited = [];
                target.editor!.view.setFolded([]);
            });
            for (const key of ['ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const) await page.keyboard.press(key);
            const visited = await page.evaluate(() => (window as unknown as NearestWindow).visited);
            expect(visited.map(({ label }) => label)).toEqual([
                // 画面 と API は同じ近さ (正面ですき間 68、中心のずれ 13) で、上の 画面
                '画面',
                'API',
                // 正面ですき間 33
                'フロント',
                // 線の元で、正面ですき間 68
                '実装',
                // フロント と バック は同じ近さ。来た フロント へ戻る
                'フロント',
            ]);
            expect(visited[0]?.moving, '初めの 1 回を押したとき、図は動きの途中').toBe(animate);
        });
    }

    test('@editor 差分の表示で、消えたノードの残像は行き先に入れない', async ({ page }) => {
        const after = LR.replace('- 画面\n', '');
        await mount(page, after, { diffFrom: LR });
        // 残像は 画面 のいた所 (API の真上で、すき間 6) に出る
        await expect(page.locator('#a .mdag-diff-ghost')).toHaveText('画面');
        await choose(page, 'API');
        // 競合の比較: すき間 38、左へ 20 で (38 + 40) × 1.5 = 117。調査 は左へ 168 で、ほぼ真横なので外れる
        await walk(page, [['ArrowUp', '競合の比較']]);
    });
});

test.describe('来たノードへ戻る', () => {
    test('@editor 3 つ進んだら、反対のキー 3 回で同じ道を戻る', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'API');
        await walk(page, [
            ['ArrowLeft', '設計'],
            ['ArrowLeft', '調査'],
            // 線の先で、すき間 68、下へ 51 で 68 + 102 = 170
            ['ArrowLeft', '企画'],
            // どの段も、いちばん近いのは別のノード: 実装 (68 + 48 = 116)、競合の比較 (68)、画面 (68)
            ['ArrowRight', '調査'],
            ['ArrowRight', '設計'],
            ['ArrowRight', 'API'],
        ]);
    });

    test('@editor 矢印キーで来ていなければ、いちばん近いノードへ動く', async ({ page }) => {
        await mount(page, LR);
        for (const [from, to] of [
            ['企画', '実装'],
            ['調査', '競合の比較'],
            ['設計', '画面'],
        ] as const) {
            await choose(page, from);
            await walk(page, [['ArrowRight', to]]);
        }
    });

    test('@editor 行き先のないキーを間に押しても、来た道は忘れない', async ({ page }) => {
        await mount(page, LR);
        await choose(page, '調査');
        await walk(page, [['ArrowLeft', '企画']]);
        await expectStay(page, 'ArrowLeft', '企画');
        await walk(page, [['ArrowRight', '調査']]);
    });

    test('@editor 同じノードを選んだまま X か名前の変更で描き直しても、来た道は忘れない', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'API');
        await walk(page, [['ArrowLeft', '設計']]);
        await page.keyboard.press('x');
        await expect.poll(() => sourceOf(page)).toContain('## [ ] 設計');
        await walk(page, [['ArrowRight', 'API'], ['ArrowLeft', '設計']]);

        await page.keyboard.press('Enter');
        const input = page.locator('#a .mdag-editor-name-input[data-for="node"]');
        await input.fill('仕様');
        await input.press('Enter');
        await expect.poll(() => sourceOf(page)).toContain('## [ ] 仕様');
        await expect.poll(() => selected(page)).toBe('仕様');
        await walk(page, [['ArrowRight', 'API']]);
    });

    test('@editor 同じノードをクリックし直しても忘れず、別のノードをクリックして戻ると忘れる', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'API');
        await walk(page, [['ArrowLeft', '設計']]);
        await click(page, '設計');
        await walk(page, [['ArrowRight', 'API'], ['ArrowLeft', '設計']]);
        await click(page, 'バック');
        await click(page, '設計');
        await walk(page, [['ArrowRight', '画面']]);
    });

    test('@editor 外からの差し替えで来たノードの名前が変わると忘れ、変わらなければ忘れない', async ({ page }) => {
        await mount(page, LR);
        await choose(page, 'API');
        await walk(page, [['ArrowLeft', '設計']]);
        await setSource(page, LR.replace('- 結合', '- 結合の確認'));
        expect(await selected(page)).toBe('設計');
        await walk(page, [['ArrowRight', 'API'], ['ArrowLeft', '設計']]);
        await setSource(page, LR.replace('- API', '- REST'));
        expect(await selected(page)).toBe('設計');
        await walk(page, [['ArrowRight', '画面']]);
    });
});

test('@editor 図の外にあるノードへ動くと、倍率を変えずに見える所まで図が動く', async ({ page }) => {
    await mount(page, LR);
    await choose(page, '設計');
    const inside = async (label: string): Promise<boolean> => {
        const { x, y, width, height } = await boxOf(page, label);
        return x >= 0 && y >= 0 && x + width <= AREA.width && y + height <= AREA.height;
    };
    const zoom = (): Promise<number> => page.evaluate(() => (window as unknown as NearestWindow).editor!.view.getTransform().k);
    const before = await zoom();
    await page.evaluate((dy) => (window as unknown as NearestWindow).editor!.view.panBy(0, dy), AREA.height);
    expect(await inside('画面'), '前提: 行き先は図の外').toBe(false);
    await walk(page, [['ArrowRight', '画面']]);
    await expect.poll(() => inside('画面')).toBe(true);
    expect(await zoom()).toBe(before);
});
