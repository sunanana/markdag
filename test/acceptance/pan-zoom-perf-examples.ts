// 受け入れの例 pan-zoom-perf の挙動の例 (置き場の behavior/<名前>/expect.yaml) を読む道具。playwright の側 (Node) で使う。
// 例のファイルは読むだけで書き換えない。期待はテストのコードに写さず、expect.yaml の expect (sweep は measured.rows の LoD も) から読む。
// 確かめる相手は今のビルドの dist (dist/standalone.js の buildStandaloneHtml で、例を書き起こした頁と同じ文書を単体の HTML にする)。
// 先に npm run build が要る。0.13.0 の頁 (records/baseline/measure.html)、入力の文書 (keycloak-go-plan.md)、cursor-hit の小さな文書と表示位置の条件は
// docs/ignore (計画の records) にあり Git で追跡しない。
// 入力の文書は別のプロジェクトの計画書の写しなので、追跡するパスへは写さず (ユーザーの決め)、そこから読む。
// 無ければ飛ばさず、何が無いかと入力の置き場を書いた誤りで落とす。
// 照合は「食い違いの一覧」を返す形にして、expect(problems).toEqual([]) で落とせるようにする。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseYaml } from 'yaml';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// MARKDAG_PAN_ZOOM_PERF_ACCEPTANCE で別の置き場 (例を写して期待を変えた一時の置き場など) を指せる。期待を変えた例で試験が落ちることを確かめるため
export const ACCEPTANCE_ROOT = process.env.MARKDAG_PAN_ZOOM_PERF_ACCEPTANCE ?? join(REPO_ROOT, 'testdata/acceptance/pan-zoom-perf');

// 承認した挙動の例の数 (2026-11-09 の例の承認の関門)。例のディレクトリを消して緑になるのを防ぐ
export const APPROVED_BEHAVIOR_COUNT = 27;

const PLAN_RECORDS = join(REPO_ROOT, 'docs/ignore/feature/pan-zoom-perf/records');
export const INPUTS = {
    baselinePage: { path: join(PLAN_RECORDS, 'baseline/measure.html'), what: '0.13.0 の単体の HTML (例の conditions の 0.13.0 の頁)' },
    document: { path: join(PLAN_RECORDS, 'baseline/keycloak-go-plan.md'), what: '例を書き起こした頁の文書 (別の計画書の写し)' },
    // 0.13.0 の頁をその場で開いて比べる例 (cursor-hit の計画書の組と sweep) の入力。上の文書から join の行を外した写し。
    // 書かない図でも join に集約点が入るようになり (layout-direction の直す 11)、0.13.0 と配置が違うため、集約点の入らない入力で比べる
    documentNoJoin: { path: join(PLAN_RECORDS, 'baseline/keycloak-go-plan-nojoin.md'), what: '例を書き起こした頁の文書から join の行を外した写し (0.13.0 の頁と比べる例の入力)' },
    // cursor-hit の「全体の倍率」と「倍率 1」の表示位置 (場面 static-fit と static-1)。カーソルの比べを書き起こしたときと同じ位置に置く
    sceneConditions: { path: join(PLAN_RECORDS, 'baseline/conditions.json'), what: '見た目の場面の条件のファイル (cursor-hit の表示位置)' },
    // cursor-hit の「枠とタスクのある小さな文書」と、その表示位置
    framesDocument: { path: join(PLAN_RECORDS, 'runs/cursor/frames/frames-doc.md'), what: 'cursor-hit の枠とタスクのある小さな文書' },
    framesConditions: { path: join(PLAN_RECORDS, 'runs/cursor/frames/conditions.json'), what: 'cursor-hit の小さな文書の場面の条件 (表示位置)' },
} as const;

export type InputKey = keyof typeof INPUTS;

const DIST = {
    standalone: join(REPO_ROOT, 'dist/standalone.js'),
    core: join(REPO_ROOT, 'dist/core.js'),
};

export interface BehaviorExample {
    id: string;
    name: string;
    dir: string;
    // expect.yaml の中身。欠けていれば null (ランナーはその例を落とす)
    spec: Record<string, any> | null;
}

export function behaviorNames(): string[] {
    const base = join(ACCEPTANCE_ROOT, 'behavior');
    return readdirSync(base, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
}

export function listBehaviorExamples(): BehaviorExample[] {
    return behaviorNames().map((name) => {
        const dir = join(ACCEPTANCE_ROOT, 'behavior', name);
        const file = join(dir, 'expect.yaml');
        return { id: `behavior/${name}`, name, dir, spec: existsSync(file) ? ((parseYaml(readFileSync(file, 'utf8')) ?? {}) as Record<string, any>) : null };
    });
}

export function specOf(example: BehaviorExample): Record<string, any> {
    if (example.spec === null) throw new Error(`${example.id}: expect.yaml がない`);
    return example.spec;
}

// 入力が無いときの誤りの文に添える、入力の置き場と追跡しない理由。別の作業ツリーで落ちたときに、何をどこへ置けば回るかが分かるようにする
const INPUTS_PLACE = relative(REPO_ROOT, PLAN_RECORDS).split(sep).join('/');
const MISSING_INPUTS_NOTE = [
    `入力の置き場: 計画の記録 ${INPUTS_PLACE}/ (docs/ignore の下は Git で追跡しない。.gitignore で外している)。`,
    '追跡しない理由: 例を書き起こした文書 (keycloak-go-plan.md と、それを埋めた 0.13.0 の頁) は別のプロジェクトの計画書の写しで、追跡するパスには写さないとユーザーが決めている。ほかの入力も同じ置き場にまとめてある。',
    `この試験は入力が無いと飛ばさずに落ちる。回すには、計画を作った作業ツリーの ${INPUTS_PLACE}/ を、この作業ツリーの同じパスに置く。`,
].join('\n');

// docs/ignore の入力がそろっているか。無ければ、どれが無いかと入力の置き場を書いて投げる (飛ばさない)
export function requireInputs(...keys: InputKey[]): void {
    const missing = keys.filter((key) => !existsSync(INPUTS[key].path)).map((key) => `- ${relative(REPO_ROOT, INPUTS[key].path).split(sep).join('/')} (${INPUTS[key].what})`);
    if (missing.length > 0) throw new Error([`受け入れの入力がない (${REPO_ROOT} の下を探した):`, ...missing, MISSING_INPUTS_NOTE].join('\n'));
}

export const baselinePageUrl = (): string => pathToFileURL(INPUTS.baselinePage.path).href;

// 見た目の場面の表示位置 (条件のファイルの scenes[].expected)
export function sceneTransform(file: 'sceneConditions' | 'framesConditions', id: string): { x: number; y: number; k: number } {
    requireInputs(file);
    const conditions = JSON.parse(readFileSync(INPUTS[file].path, 'utf8')) as { scenes: Array<{ id: string; expected?: { x: number; y: number; k: number } }> };
    const scene = conditions.scenes.find((item) => item.id === id);
    if (!scene?.expected) throw new Error(`${INPUTS[file].path} に場面 ${id} の表示位置がない`);
    return scene.expected;
}

const pages = new Map<string, Promise<string>>();

// 今のビルドの dist で文書を単体の HTML にする (CLI の markdag html と同じく parsed と source を渡す)。文書ごとに worker で 1 回。
// 例の値を書き起こした 0.13.0 と同じ配置になるように、文書にタグの向き (題の右に並べる) を足す。isAsWritten なら何も足さない
export function currentPageHtml(document: 'document' | 'documentNoJoin' | 'framesDocument' = 'document', isAsWritten = false): Promise<string> {
    const page = `${document}${isAsWritten ? ' (書いたまま)' : ''}`;
    let html = pages.get(page);
    if (!html) {
        html = (async () => {
            for (const file of Object.values(DIST)) if (!existsSync(file)) throw new Error(`${file} がない (npm run build を先に実行する)`);
            requireInputs(document);
            const written = readFileSync(INPUTS[document].path, 'utf8');
            const at = /^    tags:\n/m.test(written) ? '    tags:\n' : 'markdag:\n';
            const source = isAsWritten ? written : written.replace(at, at === 'markdag:\n' ? `${at}    tags: { direction: LR }\n` : `${at}        direction: LR\n`);
            const core = (await import(pathToFileURL(DIST.core).href)) as { init(): Promise<void>; parseDocument(source: string): unknown };
            const standalone = (await import(pathToFileURL(DIST.standalone).href)) as { init(): Promise<void>; buildStandaloneHtml(options: Record<string, unknown>): string };
            await core.init();
            await standalone.init();
            return standalone.buildStandaloneHtml({ parsed: core.parseDocument(source), source });
        })();
        pages.set(page, html);
    }
    return html;
}

const DATA_OPEN = '<script id="markdag-data" type="application/json">';

// 単体の HTML に埋めた図の素材 (JSON)。素材の < は逃がしてあるので、最初の </script> までが素材
export function dataBlockOf(html: string): string {
    const start = html.indexOf(DATA_OPEN);
    const end = start < 0 ? -1 : html.indexOf('</script>', start);
    if (end < 0) throw new Error('単体の HTML に図の素材の script がない');
    return html.slice(start + DATA_OPEN.length, end);
}

// 0.13.0 の単体の HTML (ランタイムとスタイルシートは 0.13.0) の素材だけを、今のビルドで作った頁の素材に替える。
// 0.13.0 の頁がない文書 (cursor-hit の小さな文書) を 0.13.0 で描くため。素材の形が 0.13.0 と同じことは、呼ぶ側が同じ文書の素材を比べて確かめる
export function baselineHtmlWithData(current: string): string {
    requireInputs('baselinePage');
    const baseline = readFileSync(INPUTS.baselinePage.path, 'utf8');
    const start = baseline.indexOf(DATA_OPEN) + DATA_OPEN.length;
    const old = dataBlockOf(baseline);
    return `${baseline.slice(0, start)}${dataBlockOf(current)}${baseline.slice(start + old.length)}`;
}

export const baselineHtml = (): string => {
    requireInputs('baselinePage');
    return readFileSync(INPUTS.baselinePage.path, 'utf8');
};

// 使う側のアプリ zu のカーソルの扱いを単体の HTML に写す (計画の tools/zu-cursor.ts の zuSource と同じ)。
// 図の入れ物をコンテナで包み、コンテナの style.cursor を grab、主ボタンの押下で grabbing、離すと grab に書き換え、ビューポートのカーソルを inherit に上書きする
export function zuPageHtml(html: string): string {
    const container = 'data-zu-container';
    const stage = 'zu-markdag';
    const css = `.markdag.${stage} .mdag-viewport,.markdag.${stage} .mdag-viewport:active{cursor:inherit}`;
    const script = `(function () {
    var el = document.querySelector('[${container}]');
    el.addEventListener('mousedown', function (e) {
        if (e.button === 0) {
            el.style.cursor = 'grabbing';
        } else if (e.button === 2) {
            el.style.cursor = 'zoom-in';
            e.stopPropagation();
        }
    }, true);
    el.addEventListener('mouseup', function (e) {
        if (e.button === 0) {
            el.style.cursor = 'grab';
        } else if (e.button === 2) {
            el.style.cursor = 'grab';
            e.stopPropagation();
        }
    }, true);
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
})();`;
    const standaloneContainer = '<div class="mdag-standalone"></div>';
    const body = html.indexOf('<body>');
    const at = body < 0 ? -1 : html.indexOf(standaloneContainer, body);
    const end = html.lastIndexOf('</body>');
    if (at < 0 || end < at) throw new Error('単体の HTML に図の入れ物 (<div class="mdag-standalone"></div>) か </body> がない');
    const wrapped = `<div ${container} style="width: 100%; height: 100%; overflow: hidden; cursor: grab;"><div class="mdag-standalone ${stage}"></div></div>`;
    const extra = `<style data-zu-cursor>\n${css}\n</style>\n<script data-zu-cursor>\n${script}\n</script>\n`;
    return `${html.slice(0, at)}${wrapped}${html.slice(at + standaloneContainer.length, end)}${extra}${html.slice(end)}`;
}

// 例の conditions.window の「ページの領域 W x H」と「deviceScaleFactor N」(か「devicePixelRatio N」)。
// conditions.deviceScaleFactor があればそれを使う (dpr1 の例)
export function windowOf(spec: Record<string, any>): { width: number; height: number; deviceScaleFactor: number } {
    const text = String(spec.conditions?.window ?? '');
    const size = /ページの領域 (\d+) x (\d+)/.exec(text);
    const ratio = /(?:deviceScaleFactor|devicePixelRatio) (\d+)/.exec(text);
    if (!size || !ratio) throw new Error(`conditions.window から頁の大きさと画面の倍率を読めない: ${JSON.stringify(text)}`);
    const own = spec.conditions?.deviceScaleFactor;
    return { width: Number(size[1]), height: Number(size[2]), deviceScaleFactor: typeof own === 'number' ? own : Number(ratio[1]) };
}

// 知らない欄が期待にあれば落とす (新しい欄を黙って見逃さないため)
export function unknownKeys(values: unknown, known: readonly string[], label: string): string[] {
    if (values === null || typeof values !== 'object' || Array.isArray(values)) return [`${label}: 写像でない: ${JSON.stringify(values)}`];
    const keys = Object.keys(values);
    const extra = keys.filter((key) => !known.includes(key));
    const absent = known.filter((key) => !keys.includes(key));
    return [
        ...(extra.length === 0 ? [] : [`${label}: テストが読まない欄がある: ${extra.join(', ')}`]),
        ...(absent.length === 0 ? [] : [`${label}: 期待の欄がない: ${absent.join(', ')}`]),
    ];
}

// 期待と実際が同じか (写像のキーの順は問わない。数は厳密に比べる)
export function compareValue(label: string, expected: unknown, actual: unknown): string[] {
    return isDeepStrictEqual(expected, actual) ? [] : [`${label}: 期待 ${JSON.stringify(expected)}、実際 ${JSON.stringify(actual)}`];
}

// 期待の文を正規表現で読む。読めなければ投げる (期待の文が変わったのを黙って見逃さないため)
export function readText(label: string, text: unknown, pattern: RegExp): RegExpExecArray {
    const match = typeof text === 'string' ? pattern.exec(text) : null;
    if (!match) throw new Error(`${label}: 期待の文を読めない: ${JSON.stringify(text)}`);
    return match;
}

// 「183〜217ms」「183〜250 (…)」の幅
export function rangeOf(label: string, text: unknown): { min: number; max: number } {
    const match = readText(label, text, /(\d+)〜(\d+)(?:ms)?(?: \(|$)/);
    return { min: Number(match[1]), max: Number(match[2]) };
}

export function inRange(label: string, range: { min: number; max: number }, actual: number, note = ''): string[] {
    return actual >= range.min && actual <= range.max ? [] : [`${label}: 期待 ${range.min}〜${range.max}、実際 ${actual}${note ? ` (${note})` : ''}`];
}

// 「1 以上 (…)」
export function atLeastOf(label: string, text: unknown): number {
    return Number(readText(label, text, /^(\d+) 以上/)[1]);
}

// 「0 点」
export function pointsOf(label: string, text: unknown): number {
    return Number(readText(label, text, /^(\d+) 点$/)[1]);
}

// sweep の例の状態 (sweep-S1 → S1) と、cells の並び (S1-E1 …) の出来事
export function sweepCells(example: BehaviorExample): { state: string; cells: Array<{ id: string; event: string }> } {
    const state = /^sweep-([SL]\d+)$/.exec(example.name)?.[1];
    if (!state) throw new Error(`${example.id}: sweep の例の名前でない`);
    const cells = specOf(example).cells;
    if (!Array.isArray(cells)) throw new Error(`${example.id}: cells が並びでない`);
    return {
        state,
        cells: cells.map((cell: unknown) => {
            const match = typeof cell === 'string' ? /^([SL]\d+)-(E\d+)$/.exec(cell) : null;
            if (!match || match[1] !== state) throw new Error(`${example.id}: cells に状態 ${state} でないマスがある: ${JSON.stringify(cell)}`);
            return { id: cell as string, event: match[2]! };
        }),
    };
}
