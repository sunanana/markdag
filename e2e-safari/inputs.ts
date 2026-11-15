// 受け入れの入力のうち、Git で追跡しない計画の記録 (docs/ignore/feature/pan-zoom-perf/records/) にあるものの置き場所と確かめ。
// 0.13.0 の基準 (単体の HTML と入力の文書と条件とハッシュ)、許した改善後の画像、既知の壊れの画像、場面の条件のファイル、承認した LoD の絵。
// 別の計画書の中身を Git に入れないため、追跡するパスへは写さずにここから読む。無ければ何が無いかを書いて失敗にする (飛ばさない)。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileSha256, pixelHash } from './compare';
import { readPng } from './png';
import { REPO } from './page';

export const PLAN = join(REPO, 'docs/ignore/feature/pan-zoom-perf');
export const RECORDS = join(PLAN, 'records');
export const ACCEPTANCE = join(REPO, 'testdata/acceptance/pan-zoom-perf');

export const rel = (path: string): string => relative(REPO, path).split('\\').join('/');
export const fromRepo = (path: string): string => join(REPO, path);

export const INPUTS = {
    document: { path: join(RECORDS, 'baseline/keycloak-go-plan.md'), what: '入力の文書 (keycloak-go の計画書の写し)' },
    baselineHtml: { path: join(RECORDS, 'baseline/keycloak-go-plan.html'), what: '0.13.0 の単体の HTML (使う側の CSS の 0.13.0 の頁を作る元)' },
    baselinePage: { path: join(RECORDS, 'baseline/measure.html'), what: '0.13.0 の基準の頁 (目印と計測の関数つき)' },
    baselineConditions: { path: join(RECORDS, 'baseline/conditions.json'), what: '0.13.0 の基準の条件 (速さの組)' },
    baselineHashes: { path: join(RECORDS, 'baseline/hashes.txt'), what: '0.13.0 の基準のハッシュ' },
    acceptedDiffs: { path: join(RECORDS, 'accepted-diffs.md'), what: '許した差の記録' },
    g2Variants: { path: join(RECORDS, 'g2-baseline-variants.md'), what: 'G2 の 0.13.0 の揺れの記録 (0.13.0 が同じ場面で描いた別の絵)' },
    knownBad: { path: join(RECORDS, 'known-bad/bold-after-recreate.png'), what: '既知の壊れの絵 (層を作り直したあと)' },
    knownBadUser: { path: join(RECORDS, 'known-bad/bold-user-state.png'), what: '既知の壊れの絵 (ユーザーが見つけた状態)' },
    knownGood: { path: join(RECORDS, 'known-bad/reference-no-layer.png'), what: '既知の壊れと組の正しい絵' },
    visual2: { path: join(RECORDS, 'visual-2/conditions.json'), what: '全部の場面の組の条件' },
    visual2Apps: { path: join(RECORDS, 'visual-2-apps/conditions.json'), what: '使う側の CSS の組の条件 (印あり)' },
    lodRerun: { path: join(RECORDS, 'lod-g2/rerun/conditions.json'), what: 'LoD が付いて外れる組の条件 (1 px 動かして戻す手順つき)' },
} as const;

export type InputKey = keyof typeof INPUTS;

export class MissingInputError extends Error {
    override name = 'MissingInputError';
}

export function requireFile(path: string, what: string): string {
    if (!existsSync(path)) throw new MissingInputError(`受け入れの入力がない: ${rel(path)} (${what})`);
    return path;
}

export function requireInputs(keys: InputKey[] = Object.keys(INPUTS) as InputKey[]): void {
    const missing = keys.filter((key) => !existsSync(INPUTS[key].path)).map((key) => `${rel(INPUTS[key].path)} (${INPUTS[key].what})`);
    if (missing.length > 0) throw new MissingInputError(`受け入れの入力がない: ${missing.join('、')}`);
}

// records/baseline/hashes.txt に書いた sha256 と、今のファイルを突き合わせる (0.13.0 の基準が変わっていないこと。計画の G2)
export function verifyBaselineHashes(): Array<{ path: string; expected: string; actual: string | null; ok: boolean }> {
    const lines = readFileSync(INPUTS.baselineHashes.path, 'utf8').split('\n').filter((line) => /^[0-9a-f]{64}\s+\S/.test(line));
    return lines
        .map((line) => {
            const [expected = '', path = ''] = line.trim().split(/\s+/);
            return { expected, path };
        })
        .filter(({ path }) => path.startsWith('docs/ignore/feature/pan-zoom-perf/records/baseline/') && !path.endsWith('.png'))
        .map(({ expected, path }) => {
            const file = fromRepo(path);
            const actual = existsSync(file) ? fileSha256(readFileSync(file)) : null;
            return { path, expected, actual, ok: actual === expected };
        });
}

// ---- 許した改善後の画像 ----

export interface AcceptedImage {
    sha256: string;
    // records/accepted-diffs.md の行の最初の列 (組の名前) と節の見出し
    label: string;
    section: string;
    file: string | null;
    pixelHash: string | null;
}

// 許した画像を探す場所 (accepted-diffs.md に書いた置き場)
const ACCEPTED_DIRS = ['visual-1b/A3/improved', 'visual-2/shots/improved', 'visual-2-apps/shots/improved', 'lod-fix/edit-check/new/improved', 'accepted-2026-11-10/improved'];

function pngsIn(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
        .filter((name) => name.endsWith('.png') && !name.endsWith('.window.png'))
        .map((name) => join(dir, name))
        .filter((file) => statSync(file).isFile());
}

function otherBrowserDirs(): string[] {
    const base = join(RECORDS, 'visual-other/shots');
    if (!existsSync(base)) return [];
    return readdirSync(base).flatMap((browser) => {
        const dir = join(base, browser);
        return statSync(dir).isDirectory() ? readdirSync(dir).map((pass) => join(dir, pass, 'improved')) : [];
    });
}

// accepted-diffs.md の表の行から、許した改善後の画像の sha256 と行の名前を読み、置き場から同じ sha256 の画像を探して画素のハッシュを出す。
// 「判断待ち」の節の行は許した画像に数えない
export function loadAcceptedImages(): AcceptedImage[] {
    const text = readFileSync(INPUTS.acceptedDiffs.path, 'utf8');
    const rows: Array<{ sha256: string; label: string; section: string }> = [];
    let section = '';
    for (const line of text.split('\n')) {
        const heading = /^#{2,4}\s+(.*)$/.exec(line);
        if (heading?.[1]) {
            section = heading[1].trim();
            continue;
        }
        if (section === '判断待ち' || !line.startsWith('|')) continue;
        const label = line.split('|')[1]?.trim() ?? '';
        for (const match of line.matchAll(/`([0-9a-f]{64})`/g)) rows.push({ sha256: match[1] ?? '', label, section });
    }
    const wanted = new Set(rows.map((row) => row.sha256));
    const files = new Map<string, string>();
    for (const dir of [...ACCEPTED_DIRS.map((d) => join(RECORDS, d)), ...otherBrowserDirs()]) {
        for (const file of pngsIn(dir)) {
            const sha = fileSha256(readFileSync(file));
            if (wanted.has(sha) && !files.has(sha)) files.set(sha, file);
        }
    }
    const pixel = new Map<string, string>();
    const seen = new Set<string>();
    return rows
        .filter((row) => {
            if (seen.has(row.sha256)) return false;
            seen.add(row.sha256);
            return true;
        })
        .map((row) => {
            const file = files.get(row.sha256) ?? null;
            if (file && !pixel.has(row.sha256)) pixel.set(row.sha256, pixelHash(readPng(file)));
            return { ...row, file, pixelHash: file ? (pixel.get(row.sha256) ?? null) : null };
        });
}

// ---- G2 の 0.13.0 の揺れ ----

// 0.13.0 の頁そのものが同じ場面で回ごとに違う絵になるブラウザで、記録した 0.13.0 の絵。G2 はこの記録のどれかと画素で同じなら差 0 とみなす
export interface G2Variant {
    browser: string;
    combo: string;
    sha256: string;
    file: string;
    pixelHash: string;
}

// 記録の表の行 (| ブラウザ | 組 | `sha256` | records/ の下の画像 | 見た回 |) を読み、画像のファイルの sha256 が表と同じことを確かめる
export function loadG2Variants(): G2Variant[] {
    const text = readFileSync(INPUTS.g2Variants.path, 'utf8');
    const variants: G2Variant[] = [];
    for (const line of text.split('\n')) {
        if (!line.startsWith('|')) continue;
        const cells = line.split('|').map((cell) => cell.trim());
        const sha = /^`([0-9a-f]{64})`$/.exec(cells[3] ?? '')?.[1];
        if (!sha) continue;
        const file = join(RECORDS, cells[4] ?? '');
        if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`${rel(INPUTS.g2Variants.path)} の画像 ${cells[4]} がありません`);
        const actual = fileSha256(readFileSync(file));
        if (actual !== sha) throw new Error(`${rel(INPUTS.g2Variants.path)} の画像 ${cells[4]} の sha256 が表と違います (${actual})`);
        variants.push({ browser: cells[1] ?? '', combo: cells[2] ?? '', sha256: sha, file, pixelHash: pixelHash(readPng(file)) });
    }
    return variants;
}

export function matchG2Variant(variants: G2Variant[], combo: string, image: { sha256: string; pixelHash: string }): G2Variant | null {
    return variants.find((v) => v.combo === combo && (v.sha256 === image.sha256 || v.pixelHash === image.pixelHash)) ?? null;
}

// 撮った画像が許した画像のどれかと同じか (ファイルの sha256 が同じか、画素が全部同じ)。allowed を渡すと、その sha256 の画像だけに限る
export function matchAccepted(accepted: AcceptedImage[], image: { sha256: string; pixelHash: string }, allowed?: string[]): AcceptedImage | null {
    const pool = allowed ? accepted.filter((a) => allowed.includes(a.sha256)) : accepted;
    return pool.find((a) => a.sha256 === image.sha256 || (a.pixelHash !== null && a.pixelHash === image.pixelHash)) ?? null;
}
