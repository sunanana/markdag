// 道具が成り立つことの確かめ (計画の G1)。毎回の最初に回し、通らなければ全部の例を失敗にする。
//   同じ絵: 改善した描き方、合成の層を切った描き方、0.13.0 の基準の頁を全体の倍率のまま 1 秒あけて 2 回撮り、切り抜きとウィンドウの画像の両方で差 0 画素
//   既知の壊れ: records/known-bad/ の壊れた絵と正しい絵の組を、見た目の判定 (U4 の線) と太いタイルの判定の両方が不合格にする。正しい絵どうしは合格
//   空白とずれ: 目印を消した頁、空白の頁、目印を 1 つ動かした頁、ページの寸法の合わない切り抜きで、切り抜きの確かめが誤りで止まる
//   環境の記録: 前面のアプリ、ウィンドウの id と寸法、タブの数、devicePixelRatio、rAF、uptime、HIDIdleTime、GPU の使用率が欠けずに残る
import { join } from 'node:path';
import { capturePage, CropError, locatePage } from './capture';
import { compareFiles, compareImages, formatComparison, type FileComparison } from './compare';
import { ensureFrontAt60, guarded, recordEnvironment, writeJson, type EnvironmentRecord } from './env';
import { INPUTS, rel } from './inputs';
import { analyzeBold } from './long-ops';
import { readPng } from './png';
import { callProbe, navigate, runJs, sleep, waitForProbe } from './safari';

export interface CheckItem {
    name: string;
    pass: boolean;
    lines: string[];
}

export interface SelfCheck {
    pass: boolean;
    items: CheckItem[];
    env: { before: EnvironmentRecord | null; after: EnvironmentRecord | null };
}

function expectCropError(run: () => unknown): { stopped: boolean; error: string } {
    try {
        run();
        return { stopped: false, error: '' };
    } catch (error) {
        if (error instanceof CropError) return { stopped: true, error: error.message };
        throw error;
    }
}

const ENV_FIELDS = ['time', 'frontApp', 'window.id', 'window.width', 'window.height', 'window.tabs', 'page.devicePixelRatio', 'page.innerWidth', 'page.innerHeight', 'idleFrames.medianMs', 'uptime', 'hidIdleSeconds', 'gpuUtilization'];

function missingFields(record: EnvironmentRecord): string[] {
    return ENV_FIELDS.filter((path) => {
        const value = path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], record);
        return value === undefined || value === null || value === '' || (typeof value === 'number' && Number.isNaN(value));
    });
}

const line = (c: FileComparison): string => formatComparison(c);

async function load(windowId: number, page: string): Promise<void> {
    navigate(windowId, page);
    await waitForProbe(windowId);
    await callProbe(windowId, 'settle', [30], { expectedMs: 1500 });
    await ensureFrontAt60(windowId);
}

export async function runSelfCheck(windowId: number, pages: { improved: string; noComposite: string; baseline: string; noMarks: string; blank: string }, out: string): Promise<SelfCheck> {
    const items: CheckItem[] = [];
    const add = (name: string, pass: boolean, lines: string[]): void => {
        items.push({ name, pass, lines });
    };
    let envBefore: EnvironmentRecord | null = null;
    let envAfter: EnvironmentRecord | null = null;

    await load(windowId, pages.improved);
    envBefore = await recordEnvironment(windowId);
    writeJson(join(out, 'env-before.json'), envBefore);

    // 同じ絵を 2 回撮る
    const same: string[] = [];
    let samePass = true;
    for (const [name, page] of [['improved', pages.improved], ['no-composite', pages.noComposite], ['baseline', pages.baseline]] as const) {
        const shots = await guarded(
            `同じ絵を 2 回撮る (${name})`,
            windowId,
            () => ({ windowId, input: 'none' }),
            async () => {
                const first = capturePage(windowId, { file: join(out, `same-${name}-1.png`) });
                await sleep(1000);
                const second = capturePage(windowId, { file: join(out, `same-${name}-2.png`) });
                return { value: { first: first.page, second: second.page } };
            },
            { invalidLog: join(out, `same-${name}.invalid.json`), prepare: () => load(windowId, page) },
        );
        const crop = compareFiles(join(out, `same-${name}-1.png`), join(out, `same-${name}-2.png`), { diffImage: join(out, `same-${name}-diff.png`) });
        const raw = compareFiles(join(out, `same-${name}-1.window.png`), join(out, `same-${name}-2.window.png`));
        const ok = crop.diffPixels === 0 && raw.diffPixels === 0 && JSON.stringify(shots.value.first) === JSON.stringify(shots.value.second);
        samePass &&= ok;
        same.push(`${name}: 切り抜き ${shots.value.first.width}x${shots.value.first.height} (左上 ${shots.value.first.left},${shots.value.first.top})、切り抜きの差 ${line(crop)}、ウィンドウの画像の差 ${line(raw)}`);
    }
    add('同じ絵を 2 回撮った差が 0 画素', samePass, same);

    // 既知の壊れ
    const bad = readPng(INPUTS.knownBad.path);
    const badUser = readPng(INPUTS.knownBadUser.path);
    const good = readPng(INPUTS.knownGood.path);
    const known: string[] = [];
    let knownPass = true;
    for (const [name, image] of [['bold-after-recreate', bad], ['bold-user-state', badUser]] as const) {
        const u4 = compareImages(image, good).result;
        const bold = analyzeBold(image, good, []);
        const ok = !u4.u4 && bold.suspect;
        knownPass &&= ok;
        known.push(`${name} と reference-no-layer (${u4.width}x${u4.height}): U4 の線で${u4.u4 ? '合格 (捕まえられない)' : '不合格'} (差のある画素 ${u4.diffPixels}、32 を超える差 ${u4.strongPixels}、最大 ${u4.maxDiff})、太いタイルの判定で${bold.suspect ? '疑いあり' : '疑いなし (捕まえられない)'} (凡例と吹き出しの外の 32 を超える差 ${bold.strongOutside}、いちばん多い升 ${bold.topCells[0]?.strongPixels ?? 0})`);
    }
    const goodSelf = compareImages(good, good).result;
    const goodBold = analyzeBold(good, good, []);
    knownPass &&= goodSelf.u4 && !goodBold.suspect;
    known.push(`reference-no-layer どうし: U4 の線で${goodSelf.u4 ? '合格' : '不合格'}、太いタイルの判定で${goodBold.suspect ? '疑いあり' : '疑いなし'}`);
    known.push(`画像: ${rel(INPUTS.knownBad.path)}、${rel(INPUTS.knownBadUser.path)}、${rel(INPUTS.knownGood.path)}`);
    add('既知の壊れを見た目の判定が不合格にする', knownPass, known);

    // 空白とずれ
    await load(windowId, pages.noMarks);
    const noMarks = expectCropError(() => capturePage(windowId, { file: join(out, 'crop-no-marks.png') }));
    await load(windowId, pages.blank);
    const blank = expectCropError(() => capturePage(windowId, { file: join(out, 'crop-blank.png') }));
    await load(windowId, pages.improved);
    runJs(windowId, "(function () { const m = document.querySelector('[data-probe-mark=\"top-right\"]'); m.style.top = '3px'; return 'ok'; })()");
    await callProbe(windowId, 'settle', [5], { expectedMs: 200 });
    const shifted = expectCropError(() => capturePage(windowId, { file: join(out, 'crop-shifted-mark.png') }));
    runJs(windowId, "(function () { const m = document.querySelector('[data-probe-mark=\"bottom-left\"]'); m.remove(); return 'ok'; })()");
    await callProbe(windowId, 'settle', [5], { expectedMs: 200 });
    const removed = expectCropError(() => capturePage(windowId, { file: join(out, 'crop-removed-mark.png') }));
    const raw = readPng(join(out, 'same-improved-1.window.png'));
    const size = envBefore.page;
    const mismatch = expectCropError(() => locatePage(raw, { ...size, innerHeight: size.innerHeight - 10 }));
    const located = locatePage(raw, size);
    const cropPass = noMarks.stopped && blank.stopped && shifted.stopped && removed.stopped && mismatch.stopped;
    add('空白の絵と切り抜きのずれを見分ける', cropPass, [
        `目印を消した頁: ${noMarks.stopped ? '止まった' : '止まらなかった'} 「${noMarks.error}」`,
        `空白の頁: ${blank.stopped ? '止まった' : '止まらなかった'} 「${blank.error}」`,
        `右上の目印を 3 CSS px 下げた頁: ${shifted.stopped ? '止まった' : '止まらなかった'} 「${shifted.error}」`,
        `左下の目印を外した頁: ${removed.stopped ? '止まった' : '止まらなかった'} 「${removed.error}」`,
        `ページの寸法を ${size.innerWidth}x${size.innerHeight - 10} として切る: ${mismatch.stopped ? '止まった' : '止まらなかった'} 「${mismatch.error}」`,
        `正しい寸法では、ウィンドウの画像 ${raw.width}x${raw.height} の (${located.page.left}, ${located.page.top}) から ${located.page.width}x${located.page.height} を切り抜く`,
    ]);

    await load(windowId, pages.improved);
    envAfter = await recordEnvironment(windowId);
    writeJson(join(out, 'env-after.json'), envAfter);
    const missing = [...missingFields(envBefore), ...missingFields(envAfter)];
    add('環境の記録が欠けずに残る', missing.length === 0, [
        `前: 前面 ${envBefore.frontApp}、ウィンドウ ${envBefore.window.id} (${envBefore.window.x},${envBefore.window.y} ${envBefore.window.width}x${envBefore.window.height})、タブ ${envBefore.window.tabs}、devicePixelRatio ${envBefore.page.devicePixelRatio}、ページ ${envBefore.page.innerWidth}x${envBefore.page.innerHeight}、rAF の中央値 ${envBefore.idleFrames.medianMs}ms、HIDIdleTime ${envBefore.hidIdleSeconds}s、GPU ${envBefore.gpuUtilization}%、uptime「${envBefore.uptime}」`,
        `あと: 前面 ${envAfter.frontApp}、タブ ${envAfter.window.tabs}、rAF の中央値 ${envAfter.idleFrames.medianMs}ms、HIDIdleTime ${envAfter.hidIdleSeconds}s、GPU ${envAfter.gpuUtilization}%`,
        `欠けた欄: ${missing.length === 0 ? 'なし' : missing.join('、')}`,
    ]);
    const result: SelfCheck = { pass: items.every((item) => item.pass) && items.length === 4, items, env: { before: envBefore, after: envAfter } };
    writeJson(join(out, 'self-check.json'), result);
    return result;
}
