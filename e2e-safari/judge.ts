// 見た目の判定。撮った 3 つの描き方の組を、時点 (t0、t5) ごとに次の 3 つで比べる。
//   改善 と 0.13.0: U4 の線で合格か、許した改善後の画像 (records/accepted-diffs.md) と画素が全部同じなら通る。どちらでもなければ「判断待ち」で、
//                   差の場所の切り抜き (0.13.0 / 改善後 / 差) を書く。許した画像を使えない例 (expect に許した画像がない) は線だけで決める。
//   切った描き方 と 0.13.0 (G2): 差 0 画素でなければ失敗。ただし 0.13.0 の揺れの記録 (records/g2-baseline-variants.md) がある組は、
//                   切った描き方と 0.13.0 の絵が両方とも記録のどれかと画素で同じなら通す (0.13.0 そのものが回ごとに違う絵になるブラウザのため)。
//   改善 と 切った描き方: 数値だけ残す (合成の層による差を見るため)。
// 手順のあとの表示の位置、閉じた枝、吹き出しが描き方の間と期待で合わない組も失敗にする (同じ状態を比べていないため)。
import { join } from 'node:path';
import { compareFiles, type FileComparison } from './compare';
import { matchAccepted, matchG2Variant, rel, type AcceptedImage, type G2Variant } from './inputs';
import { TRANSFORM_TOLERANCE, type ComboRun, type Renderer, type Shot, type Transform } from './scenes';

export type Verdict = '通過' | '失敗' | '判断待ち' | '環境待ち' | '測れない' | '未実行';

export interface PairNumbers {
    diffPixels: number;
    diffRatio: number;
    strongPixels: number;
    maxDiff: number;
    u4: boolean;
    diffImage: string | null;
    crops: string[];
}

export const numbersOf = (c: FileComparison): PairNumbers => ({
    diffPixels: c.diffPixels,
    diffRatio: c.diffRatio,
    strongPixels: c.strongPixels,
    maxDiff: c.maxDiff,
    u4: c.u4,
    diffImage: c.diffImage ? rel(c.diffImage) : null,
    crops: c.crops.map(rel),
});

export interface VisualRow {
    combo: string;
    time: 't0' | 't5';
    images: Partial<Record<Renderer, string>>;
    // 改善 と 0.13.0
    a: PairNumbers | null;
    verdictA: '合格' | '許した差と同じ' | '判断待ち' | null;
    accepted: { label: string; section: string; sha256: string } | null;
    // 切った描き方 と 0.13.0 (G2)
    b: PairNumbers | null;
    g2: boolean | null;
    // G2 を 0.13.0 の揺れの記録で通したか、記録にない 0.13.0 の絵が出たか (それ以外は空)
    g2Note: string;
    // 改善 と 切った描き方 (数値だけ)
    c: PairNumbers | null;
    stateMatch: boolean;
    stateNote: string;
    // 描き方の間の表示位置 (x、y、k) の差の絶対値の最大 (表示位置を読めない描き方があれば null)
    transformSpread: number | null;
}

export interface JudgeOptions {
    diffDir: string;
    accepted: AcceptedImage[];
    // 許した画像を使ってよいか。使ってよいとき、allowed (sha256) を渡すとその画像だけに限る
    allowAccepted: boolean;
    allowed?: string[];
    // G2 を確かめるか (切った描き方を撮らない比べでは false)
    g2: boolean;
    // このブラウザの 0.13.0 の揺れの記録
    g2Variants?: G2Variant[];
}

// 閉じた枝、吹き出し、テーマは完全に一致を求める。表示位置は transformSpread で TRANSFORM_TOLERANCE まで同じとみなす
const stateKey = (shot: Shot): string => JSON.stringify({ f: shot.state.folded, p: shot.state.popover, d: shot.state.dark });

function spreadOf(transforms: Array<Transform | null>): number | null {
    if (transforms.some((t) => t === null)) return null;
    const list = transforms as Transform[];
    let max = 0;
    for (const a of list) for (const b of list) max = Math.max(max, Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.k - b.k));
    return max;
}

function g2Of(b: FileComparison | null, combo: string, noComposite: Shot | undefined, baseline: Shot | undefined, variants: G2Variant[]): { g2: boolean | null; g2Note: string } {
    if (!b) return { g2: null, g2Note: '' };
    if (b.diffPixels === 0 || !noComposite || !baseline) return { g2: b.diffPixels === 0, g2Note: '' };
    const recorded = variants.filter((v) => v.combo === combo);
    if (recorded.length === 0) return { g2: false, g2Note: '' };
    const n = matchG2Variant(recorded, combo, noComposite);
    const z = matchG2Variant(recorded, combo, baseline);
    if (n && z) return { g2: true, g2Note: `0.13.0 の揺れの記録と同じ (0.13.0 ${z.sha256.slice(0, 10)}…、切った描き方 ${n.sha256.slice(0, 10)}…)` };
    const missing = [z ? null : `0.13.0 の絵 ${baseline.sha256.slice(0, 10)}…`, n ? null : `切った描き方の絵 ${noComposite.sha256.slice(0, 10)}…`].filter((x): x is string => x !== null);
    return { g2: false, g2Note: `0.13.0 の揺れの記録にない: ${missing.join('、')} (記録に足すかをユーザーに聞く)` };
}

export function judgeCombo(runs: Partial<Record<Renderer, ComboRun>>, options: JudgeOptions): VisualRow[] {
    const rows: VisualRow[] = [];
    const improved = runs.improved;
    const noComposite = runs.noComposite;
    const baseline = runs.baseline;
    const combo = improved?.comboId ?? baseline?.comboId ?? noComposite?.comboId ?? '?';
    for (const time of ['t0', 't5'] as const) {
        const shot = (r: ComboRun | undefined): Shot | undefined => r?.shots[time];
        const prefix = (pair: string): string => join(options.diffDir, pair, `${combo}-${time}`);
        const a = improved && baseline ? compareFiles(shot(baseline)!.image, shot(improved)!.image, { diffImage: `${prefix('baseline-vs-improved')}-diff.png`, cropPrefix: join(options.diffDir, 'crops', `${combo}-${time}`), labels: ['0.13.0', 'improved'] }) : null;
        const b = options.g2 && noComposite && baseline ? compareFiles(shot(baseline)!.image, shot(noComposite)!.image, { diffImage: `${prefix('baseline-vs-no-composite')}-diff.png`, cropPrefix: join(options.diffDir, 'crops-g2', `${combo}-${time}`), labels: ['0.13.0', 'no-composite'] }) : null;
        const c = improved && noComposite ? compareFiles(shot(noComposite)!.image, shot(improved)!.image, { diffImage: `${prefix('no-composite-vs-improved')}-diff.png` }) : null;
        let verdictA: VisualRow['verdictA'] = null;
        let accepted: VisualRow['accepted'] = null;
        if (a && improved) {
            if (a.u4) verdictA = '合格';
            else {
                const match = options.allowAccepted ? matchAccepted(options.accepted, shot(improved)!, options.allowed) : null;
                if (match) {
                    verdictA = '許した差と同じ';
                    accepted = { label: match.label, section: match.section, sha256: match.sha256 };
                } else verdictA = '判断待ち';
            }
        }
        const { g2, g2Note } = g2Of(b, combo, shot(noComposite), shot(baseline), options.g2Variants ?? []);
        const shots = [improved, noComposite, baseline].map(shot).filter((s): s is Shot => s !== undefined);
        const keys = new Set(shots.map(stateKey));
        const transformSpread = spreadOf(shots.map((s) => s.state.transform));
        const transformSame = transformSpread !== null && transformSpread <= TRANSFORM_TOLERANCE;
        const matched = [improved, noComposite, baseline].filter((r): r is ComboRun => r !== undefined).map((r) => r.matched);
        const mismatch = matched.flatMap((m) => [m.transform === false ? '表示の位置' : null, m.folded === false ? '閉じた枝' : null, m.popover === false ? '吹き出し' : null]).filter((x): x is string => x !== null);
        const stateMatch = keys.size <= 1 && transformSame && mismatch.length === 0;
        rows.push({
            combo,
            time,
            images: Object.fromEntries(Object.entries(runs).map(([renderer, run]) => [renderer, rel(run!.shots[time].image)])),
            a: a ? numbersOf(a) : null,
            verdictA,
            accepted,
            b: b ? numbersOf(b) : null,
            g2,
            g2Note,
            c: c ? numbersOf(c) : null,
            stateMatch,
            stateNote: stateMatch
                ? ''
                : `${keys.size > 1 ? '描き方の間で閉じた枝、吹き出し、テーマのどれかが違う。' : ''}${!transformSame ? `描き方の間で表示位置が違う (差の最大 ${transformSpread ?? '読めない'})。` : ''}${mismatch.length > 0 ? `期待と違う: ${[...new Set(mismatch)].join('、')}` : ''}`,
            transformSpread,
        });
    }
    return rows;
}

// 行の並びから例の判定を出す。G2 の差、状態の食い違いは失敗。改善と基準の判断待ちが残れば判断待ち
export function verdictOfRows(rows: VisualRow[]): { verdict: Verdict; reasons: string[] } {
    const reasons: string[] = [];
    for (const row of rows) {
        if (!row.stateMatch) reasons.push(`${row.combo} ${row.time}: ${row.stateNote}`);
        if (row.g2 === false) reasons.push(`${row.combo} ${row.time}: G2 (切った描き方と 0.13.0) に ${row.b?.diffPixels} 画素の差${row.g2Note ? `。${row.g2Note}` : ''}`);
    }
    const pending = rows.filter((row) => row.verdictA === '判断待ち').map((row) => `${row.combo} ${row.time}: 改善と 0.13.0 が U4 の線を超え (${row.a?.diffPixels} / ${row.a?.strongPixels} / ${row.a?.maxDiff})、許した画像とも違う`);
    if (reasons.length > 0) return { verdict: '失敗', reasons: [...reasons, ...pending] };
    if (pending.length > 0) return { verdict: '判断待ち', reasons: pending };
    return { verdict: '通過', reasons: [] };
}
