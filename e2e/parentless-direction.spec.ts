// 親を含まずに兄弟だけを囲む枠も、書いた direction で枠の中を並べる (関門 9/13 の答え b、2026-12-22。4/7 の決定を取り消す)。
// GUI 側で見ること:
// - 「向き」は親を含まないグループでも押せる。押すと向きを切り替えて書く (q/u4-siblings-frame の app は TB → LR)
// - 矢印キー: 枠の中か外か、親か兄弟かによらず、押した向きで見た目にいちばん近いノードへ動く。手前のノードは飛び越さず、行き先がなければ動かない。
//   期待は要件の式から手で計算した。コメントの (すき間, 横のずれ) は、図の座標 (倍率 1 のときの px) で測った値。横のずれは上と左が負で、0 なら正面
//     近さ = (すき間 + 横のずれの大きさ × 2) × 重み。重みは、正面と線の先が 1、斜めが 1.5、ほぼ真横 (横のずれがすき間の 2 倍を超える) が 3
//     ほぼ真横で、横のずれが ← → では 50、↑ ↓ では 80 を超えるものは外れる (線の先は外れない)
// - 外の親からメンバーへ入る線は枠の向きに合わせて入る (TB の枠は上の辺、LR の枠は左の辺)。どの線もノードの文字と、
//   両端でないメンバーの下線を通らない (前の実装では 実装 → 登録画面 が 一覧画面 の下線に重なっていた)
// - 調べるだけ: 効かない direction のほかの 3 つの形 (同じメンバー、一部だけ重なる、ルートを含む) で「向き」を押したときの動き。
//   期待は決めず、結果を標準出力に PROBE の行で書く (ユーザーに伝えるため)
// 配布物の markdag/core と markdag/editor を e2e/editor-harness.html で使う。先に npm run build
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type ProbeWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
};

type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

const VIEWPORT = { width: 1400, height: 1000 };
const TOOL = '#a .mdag-editor-toolbox button[data-tool="direction"]';
const GROUP_BUTTON = '#a .mdag-editor-bar-button[data-command="group-direction"]';
const SNACKBAR = '#a .mdag-editor-snackbar';

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// q/u4-siblings-frame (tools/samples/build/u4-siblings-frame.md) の写しと変形。whole は図全体、app は枠の向き
const u4 = (whole: 'LR' | 'TB', app: 'LR' | 'TB', children = false): string =>
    md([
        '---',
        'title: 親を含まない枠 (同じ親の下の兄弟だけ)',
        'markdag:',
        `    direction: ${whole}`,
        '    groups:',
        '        app:',
        '            label: アプリ担当',
        '            color: "#3B7DD8"',
        '            boundary: true',
        `            direction: ${app}`,
        '---',
        '',
        '# 新機能',
        '',
        '## 実装',
        '### 一覧画面 %app',
        ...(children ? ['- 一覧の表', '- 絞り込み'] : []),
        '### 登録画面 %app',
        '### 検索API',
        '### 登録API',
    ]);

const U4 = u4('LR', 'TB');

// q/u7-nested-frame の写し。画面チーム (LR) は 設計 の子の 画面設計 と 画面遷移 だけを囲む
const U7_NESTED_FRAME = md([
    '---',
    'title: 入れ子の枠の中から集約する',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/* --> 実装',
    '    groups:',
    '        dept:',
    '            label: 設計部',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '        team:',
    '            label: 画面チーム',
    '            color: "#E0A100"',
    '            boundary: true',
    '            direction: LR',
    '            members:',
    '                - 設計/画面設計',
    '                - 設計/画面遷移',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %dept',
    '### 画面設計',
    '### 画面遷移',
    '### API設計',
    '',
    '## 実装',
]);

// 効かない direction のほかの 3 つの形 (crates/markdag-core/tests/ineffective_direction.rs と同じ見本の写し)
const SAME_MEMBERS = md([
    '---',
    'title: 同じメンバーの 2 つの枠で向きが違う',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        join:',
    '            - 設計/* --> 実装',
    '    groups:',
    '        phase:',
    '            label: 工程',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            direction: LR',
    '        owner:',
    '            label: 担当',
    '            color: "#E0A100"',
    '            boundary: true',
    '            direction: TB',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %phase %owner',
    '### 画面設計',
    '### API設計',
    '',
    '## 実装',
]);

const ROOT_FRAME = md([
    '---',
    'title: ルートを含む枠に向きを書く',
    'markdag:',
    '    direction: TB',
    '    groups:',
    '        all:',
    '            label: 全体',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            direction: LR',
    '---',
    '',
    '# 新機能 %all',
    '',
    '## 設計',
    '### 画面設計',
    '### API設計',
    '',
    '## 実装',
    '### 一覧画面',
]);

const D004 = md([
    '---',
    'title: chain のまとまりで一部共有になる枠',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    '            - 設計 --> 実装 --> 検証',
    '    groups:',
    '        front:',
    '            label: 前半',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            direction: LR',
    '        back:',
    '            label: 後半',
    '            color: "#8A5FC2"',
    '            boundary: true',
    '            direction: LR',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %front',
    '### 画面設計',
    '### API設計',
    '',
    '## 実装 %front %back',
    '### 一覧画面',
    '### 登録画面',
    '',
    '## 検証 %back',
    '### 結合テスト',
    '### 受入テスト',
]);

const U16_LOOSE = md([
    '---',
    'title: 箱にできない枠に向きを書く',
    'markdag:',
    '    direction: TB',
    '    groups:',
    '        a:',
    '            label: 前半',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            members:',
    '                - X/**',
    '                - Y/**',
    '        b:',
    '            label: 後半',
    '            color: "#8A5FC2"',
    '            boundary: true',
    '            direction: LR',
    '            members:',
    '                - Y/**',
    '                - Z/**',
    '---',
    '',
    '# 箱にできない枠',
    '',
    '## X',
    '### x1',
    '### x2',
    '## Y',
    '### y1',
    '### y2',
    '## Z',
    '### z1',
    '### z2',
]);

function collectErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    return errors;
}

async function settle(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 200)))));
}

async function mount(page: Page, source: string): Promise<void> {
    await page.setViewportSize(VIEWPORT);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, viewport }) => {
            const target = window as unknown as ProbeWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            container.style.width = `${viewport.width}px`;
            container.style.height = `${viewport.height}px`;
            target.editor = target.editorHarness.editor.mountEditor(container, source, { mode: 'edit', animate: false });
        },
        { source, viewport: VIEWPORT },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await settle(page);
}

async function sourceOf(page: Page): Promise<string> {
    return page.evaluate(() => (window as unknown as ProbeWindow).editor!.getSource());
}

async function groupDirection(page: Page, group: string): Promise<string | null> {
    return page.evaluate((group) => (window as unknown as ProbeWindow).editor!.view.getDocument()?.model.groups.find((item) => item.id === group)?.direction ?? null, group);
}

async function unusedDiagnostics(page: Page): Promise<string[]> {
    return page.evaluate(() =>
        ((window as unknown as ProbeWindow).editor!.view.getDocument()?.model.diagnostics ?? []).filter((item) => item.code === 'direction-unused').map((item) => item.message),
    );
}

async function nodeId(page: Page, label: string): Promise<number> {
    const id = await page.evaluate((label) => {
        const editor = (window as unknown as ProbeWindow).editor!;
        return editor.view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id ?? null;
    }, label);
    if (id === null) throw new Error(`「${label}」のノードがない`);
    return id;
}

async function directionOf(page: Page, label: string): Promise<string> {
    const id = await nodeId(page, label);
    return page.evaluate((id) => (window as unknown as ProbeWindow).editor!.view.nodeDirection(id), id);
}

async function expectDirections(page: Page, expected: Record<string, string>): Promise<void> {
    const actual: Record<string, string> = {};
    for (const label of Object.keys(expected)) actual[label] = await directionOf(page, label);
    expect(actual, '見本の nodeDirection (押す前の確かめ)').toEqual(expected);
}

// グループの枠の名前を押してグループを選ぶ
async function selectGroup(page: Page, group: string): Promise<void> {
    // 枠どうしが一部だけ重なる図では、名前の一部がノードの下に入る。ノードに隠れていない所を押す
    const at = await page.evaluate((group) => {
        const label = document.querySelector(`#a .mdag-frame-label[data-group="${group}"]`);
        if (!label) return null;
        const { left, top, width, height } = label.getBoundingClientRect();
        const inOrder = [0.5, 0.25, 0.75, 0.1, 0.9];
        const places = inOrder.flatMap((down) => inOrder.map((across) => ({ x: left + width * across, y: top + height * down })));
        return places.find(({ x, y }) => document.elementFromPoint(x, y) === label) ?? null;
    }, group);
    if (!at) throw new Error(`グループ ${group} の枠の名前の、押せる所がない`);
    await page.mouse.click(at.x, at.y);
    await settle(page);
    const selection = await page.evaluate(() => (window as unknown as ProbeWindow).editor!.getSelection());
    expect(selection, `グループ ${group} を選んでいる`).toEqual({ kind: 'group', id: group });
}

// ボタンの真ん中をマウスで押す (aria-disabled のボタンも押せる)
async function pressAt(page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).boundingBox();
    if (!box) throw new Error(`${selector} がない`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(page);
}

async function undo(page: Page): Promise<void> {
    await page.keyboard.press('Meta+KeyZ');
    await settle(page);
}

// ---- 矢印キー (e2e/arrow-boundary.spec.ts と同じ手順) ----

async function selectedLabels(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const editor = (window as unknown as ProbeWindow).editor!;
        const selection = editor.getSelection();
        const nodes = editor.view.getDocument()?.parsed.nodes ?? [];
        return selection.kind === 'nodes' ? selection.nodes.map((node) => nodes.find((item) => item.id === node.id)?.refText ?? `?${node.id}`) : [];
    });
}

async function waitStill(page: Page, id: number): Promise<void> {
    let last = '';
    for (let i = 0; i < 40; i++) {
        const now = await page.evaluate((id) => JSON.stringify((window as unknown as ProbeWindow).editor!.view.nodeRects([id]).get(id) ?? null), id);
        if (now === last) return;
        last = now;
        await page.waitForTimeout(100);
    }
}

async function selectNode(page: Page, label: string): Promise<void> {
    if ((await selectedLabels(page)).join() === label) return;
    const id = await nodeId(page, label);
    if ((await selectedLabels(page)).length > 0) {
        await page.keyboard.press('Escape');
        await settle(page);
        expect(await selectedLabels(page), 'Esc で選択を外した').toEqual([]);
    }
    await waitStill(page, id);
    const box = await page.evaluate((id) => {
        const rect = (window as unknown as ProbeWindow).editor!.view.nodeRects([id]).get(id);
        const layer = document.querySelector('#a .mdag-editor');
        if (!rect || !layer) return null;
        const origin = layer.getBoundingClientRect();
        return { x: origin.x + rect.x, y: origin.y + rect.y, width: rect.width, height: rect.height };
    }, id);
    if (!box) throw new Error(`「${label}」の箱がない`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(page);
    expect(await selectedLabels(page), `「${label}」を選んでいる`).toEqual([label]);
}

async function pressFrom(page: Page, from: string, key: ArrowKey): Promise<string[]> {
    await selectNode(page, from);
    await page.keyboard.press(key);
    await settle(page);
    return selectedLabels(page);
}

// from を選んで 4 つのキーを 1 つずつ押し (毎回 from を選び直す)、選んだノードのラベルを比べる。null は「選択が from のまま」
async function expectKeys(page: Page, from: string, expected: Record<ArrowKey, string | null>): Promise<void> {
    const actual: Record<string, string> = {};
    const want: Record<string, string> = {};
    for (const key of Object.keys(expected) as ArrowKey[]) {
        actual[key] = (await pressFrom(page, from, key)).join();
        want[key] = expected[key] ?? from;
    }
    expect(actual, `「${from}」から押したときに選ぶノード`).toEqual(want);
}

// ---- 描いた線 ----

interface DrawnEdges {
    // 線とノードの文字の矩形の交わり
    textCrossings: string[];
    // 線と、両端でないノードの下線の重なり (下線から 1.5 以内の点が 3 つ以上)
    underlineOverlaps: string[];
    // 木の線の終点 (画面の座標) と、終点のノードの箱 (上の辺と左右は .mdag-node、下は下線)
    ends: Record<string, { x: number; y: number; left: number; right: number; top: number; bottom: number }>;
    lines: number;
}

async function measureEdges(page: Page): Promise<DrawnEdges> {
    return page.evaluate(() => {
        const root = document.getElementById('a')!;
        const labelOf = new Map<string, string>();
        for (const node of (window as unknown as ProbeWindow).editor!.view.getDocument()?.parsed.nodes ?? []) labelOf.set(String(node.id), node.refText);
        const texts: Array<{ id: string; rects: DOMRect[] }> = [];
        for (const element of root.querySelectorAll<HTMLElement>('.mdag-node[data-id]')) {
            const content = element.querySelector('.mdag-content');
            if (!content) continue;
            const range = document.createRange();
            range.selectNodeContents(content);
            texts.push({ id: element.dataset.id!, rects: [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0) });
        }
        const underlines = [...root.querySelectorAll<SVGLineElement>('.mdag-underline[data-id]')].map((line) => {
            const ctm = line.getScreenCTM()!;
            const x1 = ctm.a * line.x1.baseVal.value + ctm.e;
            const x2 = ctm.a * line.x2.baseVal.value + ctm.e;
            const y = ctm.d * line.y1.baseVal.value + ctm.f;
            return { id: line.dataset.id!, left: Math.min(x1, x2), right: Math.max(x1, x2), y };
        });
        const result: DrawnEdges = { textCrossings: [], underlineOverlaps: [], ends: {}, lines: 0 };
        const inset = 0.5;
        for (const path of root.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')) {
            if (!path.getAttribute('d')) continue;
            result.lines += 1;
            const key = path.dataset.key!;
            const ends = /^[a-z]+:([0-9]+)>([0-9]+)$/.exec(key);
            const source = ends?.[1] ?? '';
            const target = ends?.[2] ?? '';
            const name = ends ? `${labelOf.get(source)} → ${labelOf.get(target)}` : key;
            const ctm = path.getScreenCTM()!;
            const length = path.getTotalLength();
            const points: Array<[number, number]> = [];
            for (let at = 0; at <= length; at += 1) {
                const p = path.getPointAtLength(at);
                points.push([ctm.a * p.x + ctm.e, ctm.d * p.y + ctm.f]);
            }
            for (const text of texts) {
                const hit = text.rects.some((rect) => points.some(([x, y]) => x > rect.left + inset && x < rect.right - inset && y > rect.top + inset && y < rect.bottom - inset));
                if (hit) result.textCrossings.push(`${name} が ${labelOf.get(text.id)} の文字を通る`);
            }
            for (const line of underlines) {
                if (line.id === source || line.id === target) continue;
                const near = points.filter(([x, y]) => x > line.left + 1 && x < line.right - 1 && Math.abs(y - line.y) <= 1.5).length;
                if (near >= 3) result.underlineOverlaps.push(`${name} が ${labelOf.get(line.id)} の下線に重なる (${near} 点)`);
            }
            if (ends && key.startsWith('tree:')) {
                const node = root.querySelector<HTMLElement>(`.mdag-node[data-id="${target}"]`);
                const line = underlines.find((item) => item.id === target);
                const end = path.getPointAtLength(length);
                if (node && line) {
                    const box = node.getBoundingClientRect();
                    result.ends[name] = { x: ctm.a * end.x + ctm.e, y: ctm.d * end.y + ctm.f, left: line.left, right: line.right, top: box.top, bottom: line.y };
                }
            }
        }
        return result;
    });
}

function expectEntersFromTop(edges: DrawnEdges, name: string): void {
    const end = edges.ends[name];
    expect(end, `${name} の線がある`).toBeDefined();
    expect(end!.y, `${name} の終点はメンバーの上の辺のあたり`).toBeGreaterThanOrEqual(end!.top - 8);
    expect(end!.y, `${name} の終点はメンバーの上の辺より下へ入り込まない`).toBeLessThanOrEqual(end!.top + 2);
    expect(end!.x, `${name} の終点の x は左右の辺の間`).toBeGreaterThanOrEqual(end!.left);
    expect(end!.x, `${name} の終点の x は左右の辺の間`).toBeLessThanOrEqual(end!.right);
}

function expectEntersFromLeft(edges: DrawnEdges, name: string): void {
    const end = edges.ends[name];
    expect(end, `${name} の線がある`).toBeDefined();
    expect(end!.x, `${name} の終点はメンバーの左の辺のあたり`).toBeGreaterThanOrEqual(end!.left - 8);
    expect(end!.x, `${name} の終点はメンバーの左の辺より右へ入り込まない`).toBeLessThanOrEqual(end!.left + 2);
    expect(end!.y, `${name} の終点の y は上の辺と下線の間`).toBeGreaterThanOrEqual(end!.top - 2);
    expect(end!.y, `${name} の終点の y は上の辺と下線の間`).toBeLessThanOrEqual(end!.bottom + 2);
}

// ---- テスト ----

test.describe('親を含まないグループの「向き」は押せる (関門 9/13 の答え b)', () => {
    test('@editor q/u4-siblings-frame の app: 「向き」は有効で、押すと direction: LR を書き、⌘Z で元の原文に戻る。warning は出ない', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, U4);
        expect(await unusedDiagnostics(page), 'direction-unused は出ない').toEqual([]);
        await expectDirections(page, { 実装: 'LR', 一覧画面: 'TB', 登録画面: 'TB', 検索API: 'LR' });
        await selectGroup(page, 'app');
        await expect(page.locator(GROUP_BUTTON)).not.toHaveAttribute('aria-disabled', 'true');
        await expect(page.locator(GROUP_BUTTON)).toHaveAttribute('title', '向き: 上から下 (押すと左から右)');

        await page.locator(GROUP_BUTTON).click();
        await settle(page);
        expect(await sourceOf(page), '押したあとの原文').toBe(U4.replace('            direction: TB\n', '            direction: LR\n'));
        expect(await groupDirection(page, 'app')).toBe('LR');
        await expect(page.locator(SNACKBAR)).toBeVisible();
        await expect(page.locator(SNACKBAR)).not.toHaveAttribute('data-kind', 'error');
        await expect(page.locator(SNACKBAR)).toHaveText('グループ「アプリ担当」の向きを左から右にしました');
        await expect(page.locator(GROUP_BUTTON)).toHaveAttribute('title', '向き: 左から右 (押すと上から下)');
        // LR の図の LR: 枠の中も上下に並ぶ
        await expectDirections(page, { 一覧画面: 'LR', 登録画面: 'LR' });
        expect(await unusedDiagnostics(page), '押したあとも direction-unused は出ない').toEqual([]);

        await undo(page);
        expect(await sourceOf(page), '⌘Z で元の原文').toBe(U4);
        expect(errors).toEqual([]);
    });
});

test.describe('親を含まない枠の中と外の矢印キー', () => {
    test('@editor q/u4-siblings-frame「一覧画面」: ← 枠の外の親 実装、→ 登録画面、↓ 検索API。上にノードがないので ↑ は動かない', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, U4);
        await expectDirections(page, { 実装: 'LR', 一覧画面: 'TB' });
        // 3 つとも正面。↓ は 検索API がすき間 20 で、登録API (47) の手前にある
        await expectKeys(page, '一覧画面', { ArrowLeft: '実装', ArrowRight: '登録画面', ArrowUp: null, ArrowDown: '検索API' });
        expect(errors).toEqual([]);
    });

    test('@editor q/u4-siblings-frame「登録画面」: ← 一覧画面、↓ 左下の 検索API。↑ と → は動かない', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, U4);
        // ←: 親の 実装 (169, 0) の手前に 一覧画面 (21, 0) がある
        // ↓: 検索API (20, -42) はほぼ真横だが 80 以下なので残り、316。登録API (47, -42) は 197 で近いが、手前に 検索API があるので外れる
        await expectKeys(page, '登録画面', { ArrowLeft: '一覧画面', ArrowRight: null, ArrowUp: null, ArrowDown: '検索API' });
        expect(errors).toEqual([]);
    });

    test('@editor q/u4-siblings-frame の枠の外の兄弟: 検索API の ↑ は枠の中の 一覧画面、検索API と 登録API の → は枠の中の 登録画面。登録API の ↓ は動かない', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, U4);
        // ↑: 一覧画面 が正面ですき間 20。→: 右にあるのは 登録画面 (42, -20) だけ
        await expectKeys(page, '検索API', { ArrowLeft: '実装', ArrowUp: '一覧画面', ArrowDown: '登録API', ArrowRight: '登録画面' });
        // ↑: 検索API が正面ですき間 6。→: 右にあるのは 登録画面 (42, -47) だけ
        await expectKeys(page, '登録API', { ArrowLeft: '実装', ArrowUp: '検索API', ArrowDown: null, ArrowRight: '登録画面' });
        expect(errors).toEqual([]);
    });

    test('@editor 子のある「一覧画面」(TB の枠): ↓ は子の 一覧の表。← 実装、→ 登録画面、↑ は動かない (子のない形と同じ)', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, u4('LR', 'TB', true));
        await expectDirections(page, { 一覧画面: 'TB', 一覧の表: 'TB' });
        // ←: 実装 (123, 16) は線の先
        // ↓: 一覧の表 と 絞り込み は同じ近さ (正面ですき間 40、中心のずれ 47) なので、左の 一覧の表。検索API の手前には、この 2 つがある
        await expectKeys(page, '一覧画面', { ArrowLeft: '実装', ArrowRight: '登録画面', ArrowUp: null, ArrowDown: '一覧の表' });
        expect(errors).toEqual([]);
    });

    test('@editor TB の図の LR の枠: 一覧画面 の ↑ は枠の外の親 実装、↓ は 登録画面、→ は 検索API で、← は動かない。検索API の ↓ は左下の 一覧画面、登録API の → と ↓ は動かない', async ({ page }) => {
        const errors = collectErrors(page);
        const source = u4('TB', 'LR');
        await mount(page, source);
        await expectDirections(page, { 実装: 'TB', 一覧画面: 'LR', 検索API: 'TB' });
        // ↑: 実装 (62, 16) は線の先で 94。検索API (2, 29) はほぼ真横で 180
        // →: 検索API (29, -2)。登録API (109, -2) の手前には 検索API がある
        await expectKeys(page, '一覧画面', { ArrowUp: '実装', ArrowDown: '登録画面', ArrowLeft: null, ArrowRight: '検索API' });
        // ←: 一覧画面 (29, 2) が 50、登録画面 (29, 28) は 129
        // ↓: 一覧画面 (2, -29) はほぼ真横だが 80 以下なので残る。登録画面 (28, -29) は近さでは勝るが、手前に 一覧画面 がある
        await expectKeys(page, '検索API', { ArrowUp: '実装', ArrowLeft: '一覧画面', ArrowRight: '登録API', ArrowDown: '一覧画面' });
        // ↓: 一覧画面 (2, -109) と 登録画面 (28, -109) は、ほぼ真横で 80 を超えるので外れる
        await expectKeys(page, '登録API', { ArrowUp: '実装', ArrowLeft: '検索API', ArrowRight: null, ArrowDown: null });
        expect(errors).toEqual([]);
    });
});

test.describe('外の親から親を含まない枠のメンバーへ入る線 @frames', () => {
    test('@frames q/u4-siblings-frame: 実装 から 一覧画面 と 登録画面 へは上の辺から入り、線はノードの文字と下線を通らない', async ({ page }) => {
        await mount(page, U4);
        const edges = await measureEdges(page);
        expect(edges.lines).toBeGreaterThan(0);
        expectEntersFromTop(edges, '実装 → 一覧画面');
        expectEntersFromTop(edges, '実装 → 登録画面');
        expect(edges.textCrossings, '線とノードの文字').toEqual([]);
        expect(edges.underlineOverlaps, '線と、両端でないノードの下線').toEqual([]);
    });

    test('@frames TB の図の LR の枠: 実装 から 一覧画面 と 登録画面 へは左の辺から入り、線はノードの文字と下線を通らない', async ({ page }) => {
        await mount(page, u4('TB', 'LR'));
        const edges = await measureEdges(page);
        expectEntersFromLeft(edges, '実装 → 一覧画面');
        expectEntersFromLeft(edges, '実装 → 登録画面');
        expect(edges.textCrossings, '線とノードの文字').toEqual([]);
        expect(edges.underlineOverlaps, '線と、両端でないノードの下線').toEqual([]);
    });

    test('@frames q/u7-nested-frame: 設計 から 画面設計 と 画面遷移 へは左の辺から入り、線はノードの文字と下線を通らない', async ({ page }) => {
        await mount(page, U7_NESTED_FRAME);
        await expectDirections(page, { 設計: 'TB', 画面設計: 'LR', 画面遷移: 'LR' });
        expect(await unusedDiagnostics(page), 'direction-unused は出ない').toEqual([]);
        const edges = await measureEdges(page);
        expectEntersFromLeft(edges, '設計 → 画面設計');
        expectEntersFromLeft(edges, '設計 → 画面遷移');
        expect(edges.textCrossings, '線とノードの文字').toEqual([]);
        expect(edges.underlineOverlaps, '線と、両端でないノードの下線').toEqual([]);
    });
});

// 調べるだけ (期待を決めない): ほかの 3 つの形で「向き」を押したときの動き。結果は PROBE の行に書く
interface ProbeCase {
    name: string;
    source: string;
    // グループのキー。null なら道具箱の「向き」(図全体)
    group: string | null;
}

const PROBES: ProbeCase[] = [
    { name: '同じメンバー (q/u5-same-members) の外側 phase', source: SAME_MEMBERS, group: 'phase' },
    { name: '同じメンバー (q/u5-same-members) の内側 owner', source: SAME_MEMBERS, group: 'owner' },
    { name: '一部だけ重なる (q/d004-chain-loose) の back', source: D004, group: 'back' },
    { name: '一部だけ重なる、根が 2 つ (q/u16-loose) の b', source: U16_LOOSE, group: 'b' },
    { name: 'ルートを含む (q/u5-root-frame) の all', source: ROOT_FRAME, group: 'all' },
    { name: 'ルートを含む (q/u5-root-frame) の図全体 (道具箱)', source: ROOT_FRAME, group: null },
];

test.describe('調べる: 効かない direction のほかの形の「向き」', () => {
    for (const item of PROBES) {
        test(`@editor 調べる: ${item.name}`, async ({ page }) => {
            const errors = collectErrors(page);
            await mount(page, item.source);
            const warningsBefore = await unusedDiagnostics(page);
            const selector = item.group === null ? TOOL : GROUP_BUTTON;
            if (item.group !== null) await selectGroup(page, item.group);
            const disabled = (await page.locator(selector).getAttribute('aria-disabled')) === 'true';
            const title = await page.locator(selector).getAttribute('title');
            await pressAt(page, selector);
            const after = await sourceOf(page);
            const before = item.source.split('\n');
            const changed = after.split('\n').filter((line, index) => line !== before[index]);
            const snackbar = (await page.locator(SNACKBAR).count()) > 0 && (await page.locator(SNACKBAR).isVisible()) ? await page.locator(SNACKBAR).textContent() : null;
            const kind = snackbar === null ? null : await page.locator(SNACKBAR).getAttribute('data-kind');
            const warningsAfter = await unusedDiagnostics(page);
            await undo(page);
            const restored = (await sourceOf(page)) === item.source;
            const record = { name: item.name, disabled, title, rewritten: after !== item.source, changedLines: changed, snackbar, kind, warningsBefore, warningsAfter, restoredByUndo: restored };
            console.log(`PROBE ${JSON.stringify(record)}`);
            expect(errors).toEqual([]);
        });
    }
});
