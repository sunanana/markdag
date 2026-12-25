// 図の中の検索の受け入れの例 (置き場の <面>/<名前>/ の input.md、expect.yaml、差し替える文書とロゴ) を読み、段を順に通し、期待と実際を照らす部品。
// Node の側 (テストと台本) とブラウザ (確認ページ) が同じ定義を使う。例のファイルは読むだけで書き換えない。期待はコードに写さず、expect.yaml から読む。
// 押す点を探すことと画面を読むことはページの側の部品に、マウスとキーは運び手に任せる。ここは DOM に触らない。
import { parse as parseYaml } from 'yaml';
import type { Driver } from './gui-editor-examples';
import type { FigureView, SearchStage, Seen } from './search-page';

export const SEARCH_SURFACES = ['screen', 'editor', 'standalone'] as const;
export type SearchSurface = (typeof SEARCH_SURFACES)[number];

// ---- 語彙 ----

// 値の形。file は例の中のファイル、node はノードの名前、mark はノードの名前か「枠:名前」
type Leaf = 'text' | 'flag' | 'whole' | 'amount' | 'file' | 'node' | 'mark';
export type Shape =
    | Leaf
    | RegExp
    | { words: readonly string[] }
    | { only: true }
    | { list: Shape }
    | { by: Shape; to: Shape }
    // one は、欄を 1 つだけ書く
    | { fields: Readonly<Record<string, Shape>>; one?: true }
    | { either: readonly Shape[] }
    // 自分を中に含む形
    | { later: () => Shape };

const words = (...list: string[]): Shape => ({ words: list });
const list = (item: Shape): Shape => ({ list: item });
const by = (key: Shape, to: Shape): Shape => ({ by: key, to });
const fields = (record: Readonly<Record<string, Shape>>): Shape => ({ fields: record });
const YES: Shape = { only: true };

const KEY = /^((mod|shift|alt|ctrl|meta)\+)*(Enter|Escape|Arrow(Down|Up|Left|Right)|Delete|Backspace|Tab|.)$/u;
const COUNT = /^(|\d+ 件|\d+ \/ \d+)$/;
const SELECTION = /^(none|nodes:.+|group:.+)$/;
const DEFAULT_ID = /^U\d+$/;
const CHECKBOX_NAMES = ['詳細も探す', '畳まれているノードも探す'] as const;
const BUTTON_NAMES = ['前へ', '次へ', '閉じる'] as const;

// same_as_off で比べられる欄
const OFF_FIELDS = ['drawing', 'transform', 'folded', 'popover', 'focus', 'source', 'changes', 'diagnostics', 'mode', 'selection', 'input', 'input_value', 'tool', 'left_to_browser'] as const;
type OffField = (typeof OFF_FIELDS)[number];

const TARGET = {
    node: 'node',
    fold: 'node',
    row: 'mark',
    inside: 'node',
    button: words(...BUTTON_NAMES),
    checkbox: words(...CHECKBOX_NAMES),
    checkbox_text: words(...CHECKBOX_NAMES),
    empty: YES,
    outside: words('input', 'blank'),
    handle: words('link'),
    menu: words('join-existing', 'rename', 'tag-add'),
    segment: words('view', 'edit'),
    info: 'node',
    legend_color: 'text',
    tool: words('details'),
} satisfies Record<string, Shape>;
const target: Shape = { fields: TARGET, one: true };

const NOTICE = { by_user: 'flag', folded: list('node') } satisfies Record<string, Shape>;
const EXPECT = {
    // 検索バー
    search_bar: words('open', 'closed'),
    text: 'text',
    text_selected: 'flag',
    count: COUNT,
    current: { either: [words('none'), 'mark'] },
    rows: list('mark'),
    row_details: by('mark', fields({ badges: list(words('詳細', 'タグ', 'グループ', '閉じた枝')), path: 'text', excerpt: 'text', excerpt_lines: 'whole', places: 'text', name: 'text', colored: list('text'), colored_in_view: YES })),
    current_row_visible: YES,
    checkboxes: by(words(...CHECKBOX_NAMES), 'flag'),
    bar_parts: list(words('入力欄', '件数', ...BUTTON_NAMES, ...CHECKBOX_NAMES, '一覧')),
    bar_corner: words('右上'),
    bar_covers: list(words('凡例', 'モードの切り替え', 'コンテキストメニュー')),
    checkboxes_below_input: YES,
    list_below_input: YES,
    // 図
    colored: by('mark', list('text')),
    popover_colored: list('text'),
    faded: { either: [words('others', 'none'), list('node')] },
    lines_faded: 'flag',
    insides: by('node', 'text'),
    inside_dots: list('node'),
    insides_clear: YES,
    info_colored: list('node'),
    folded: list('node'),
    drawn: list('node'),
    not_drawn: list('node'),
    popover: { either: [words('none'), 'node'] },
    in_view: list('mark'),
    out_of_view: list('mark'),
    popover_in_view: YES,
    match_in_view: YES,
    readable: YES,
    // 段の前と比べるもの
    zoom: 'amount',
    map: words('still', 'panned', 'enlarged'),
    travel: words('shown', 'cut'),
    never_in_view: list('mark'),
    inside_gap: by('node', words('wider', 'narrower', 'same')),
    same_place: list('mark'),
    stays_open: list('node'),
    fold_notices: list(fields(NOTICE)),
    last_notice: fields(NOTICE),
    notices_by_user: 'whole',
    // フォーカスとキー
    focus: words('search', 'diagram', 'none', 'outside', 'name', 'details'),
    left_to_browser: 'flag',
    // 原文と GUI 編集
    source: 'file',
    changes: 'whole',
    diagnostics: list(fields({ code: 'text', severity: words('error', 'warning', 'info') })),
    mode: words('view', 'edit'),
    selection: SELECTION,
    input: words('name', 'details', 'group-name', 'none'),
    input_value: 'text',
    tool: words('select', 'join-target'),
    panel: words('tags', 'color', 'details-view', 'none'),
    menu_usable: YES,
    menu_side: words('above', 'below'),
    menu_left_of_bar: YES,
    // ほかの図と比べるもの
    second: { later: (): Shape => fields(EXPECT) },
    same_as_off: { later: (): Shape => fields({ steps: list(step), fields: list(words(...OFF_FIELDS)) }) },
} satisfies Record<string, Shape>;

const ACTION = {
    look: YES,
    search: 'text',
    type: 'text',
    retype: 'text',
    key: KEY,
    compose: { either: ['text', fields({ commit: 'text' })] },
    compose_key: KEY,
    click: target,
    dblclick: target,
    hover: target,
    drag: fields({ from: target, to: target, release: 'flag' }),
    up: YES,
    place: fields({ node: 'node', at: list('amount'), zoom: 'amount' }),
    update: 'file',
    api: words('search.attach', 'search.open', 'search.close'),
    reload: YES,
} satisfies Record<string, Shape>;
const WITH_ACTION = { mod: words('shift'), times: 'whole', midway: YES, in: words('second'), expect: fields(EXPECT) } satisfies Record<string, Shape>;
const step: Shape = fields({ ...ACTION, ...WITH_ACTION });

const MOUNT = {
    by: words('render', 'editor', 'view', 'standalone'),
    mode: words('document', 'view', 'edit', 'switch'),
    search: 'flag',
    size: list('whole'),
    logos: by('text', 'file'),
    second: 'file',
    animate: 'flag',
    reduced_motion: 'flag',
} satisfies Record<string, Shape>;

// 期待のもとになった要件の、節の名前。既定 U<番号> は、要件で決まらず既定を置いた所
const SECTION = /^(決まったこと|枝の開閉|文字の比べ方|件数と順番|検索バー|キー|詳細|GUI 編集|変えないこと|既定 U\d+)$/;
const EXAMPLE = {
    kind: words('正常', '境界', '誤り'),
    checks: 'text',
    spec: list(by(SECTION, 'text')),
    undecided: list(DEFAULT_ID),
    os: words('mac', 'win'),
    requires: list(words('ime')),
    mount: fields(MOUNT),
    steps: list(step),
} satisfies Record<string, Shape>;

export const SEARCH_VOCABULARY = { example: EXAMPLE, mount: MOUNT, action: ACTION, withAction: WITH_ACTION, target: TARGET, expect: EXPECT };

export type Expected = Record<string, unknown>;
export type SearchStep = Record<string, unknown> & { expect?: Expected; times?: number; midway?: true; in?: 'second'; mod?: string };

export interface SearchSpec {
    kind: string;
    checks: string;
    spec: Array<Record<string, string>>;
    undecided?: string[];
    os?: 'mac' | 'win';
    requires?: string[];
    mount?: { by?: MountBy; mode?: MountMode; search?: boolean; size?: [number, number]; logos?: Record<string, string>; second?: string; animate?: boolean; reduced_motion?: boolean };
    steps: SearchStep[];
}

export interface SearchExample {
    // <面>/<名前>
    id: string;
    surface: SearchSurface;
    name: string;
    // ファイルの名前ごとの中身
    files: ReadonlyMap<string, string>;
    spec: SearchSpec;
}

export type MountBy = 'render' | 'editor' | 'view' | 'standalone';
export type MountMode = 'document' | 'view' | 'edit' | 'switch';

// 図 1 枚 (2 つ並べる例では 2 枚) の作り方
export interface MountPlan {
    by: MountBy;
    mode: MountMode;
    // null はオプションを渡さない
    search: boolean | null;
    animate: boolean | null;
    // OS の「視差効果を減らす」
    reducedMotion: boolean;
    sources: string[];
    width: number;
    height: number;
    logos: Record<string, string>;
    platform: string;
    // 初めの置き方の、左の端の位置 (図の幅に対する割合)
    left: number;
    theme: 'light' | 'dark';
}

const PLATFORMS = { mac: 'MacIntel', win: 'Win32' } as const;
const DEFAULT_SIZE = [1000, 700] as const;

const fileOf = (example: SearchExample, name: string): string => {
    const text = example.files.get(name);
    if (text === undefined) throw new Error(`${example.id} に ${name} がない`);
    return text;
};

export function mountPlanOf(example: SearchExample, search?: boolean): MountPlan {
    const { mount = {}, os = 'mac' } = example.spec;
    const [width, height] = mount.size ?? DEFAULT_SIZE;
    return {
        by: mount.by ?? ({ screen: 'render', editor: 'editor', standalone: 'standalone' } as const)[example.surface],
        mode: mount.mode ?? 'edit',
        search: search ?? mount.search ?? null,
        animate: mount.animate ?? null,
        reducedMotion: mount.reduced_motion ?? false,
        sources: [fileOf(example, 'input.md'), ...(mount.second ? [fileOf(example, mount.second)] : [])],
        width,
        height,
        logos: Object.fromEntries(Object.entries(mount.logos ?? {}).map(([ref, file]) => [ref, fileOf(example, file)])),
        platform: PLATFORMS[os],
        left: example.surface === 'editor' ? 0.14 : 0.06,
        theme: 'light',
    };
}

// 置き場からの相対のパス (<面>/<名前>/<ファイル>) ごとの中身から、例の一覧を作る
export function searchExamplesFrom(files: Record<string, string>): SearchExample[] {
    const found = new Map<string, Map<string, string>>();
    for (const [path, text] of Object.entries(files)) {
        const [surface, name, file, ...rest] = path.split('/');
        if (!surface || !name || !file || rest.length > 0 || !SEARCH_SURFACES.includes(surface as SearchSurface)) continue;
        const id = `${surface}/${name}`;
        found.set(id, (found.get(id) ?? new Map<string, string>()).set(file, text));
    }
    return [...found]
        .filter(([, own]) => own.has('expect.yaml'))
        .map(([id, own]) => {
            const [surface, name] = id.split('/') as [SearchSurface, string];
            return { id, surface, name, files: own, spec: parseYaml(own.get('expect.yaml') ?? '') as SearchSpec };
        })
        .sort((a, b) => SEARCH_SURFACES.indexOf(a.surface) - SEARCH_SURFACES.indexOf(b.surface) || (a.name < b.name ? -1 : 1));
}

// Node の側で、置き場のフォルダーから読む
export function listSearchExamples(surface?: SearchSurface, root?: string): SearchExample[] {
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    const url = process.getBuiltinModule('node:url');
    const base = root ?? process.env.MARKDAG_SEARCH_ACCEPTANCE ?? path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '../../testdata/acceptance/search');
    const files: Record<string, string> = {};
    for (const entry of fs.readdirSync(base, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/^expect\.yaml$|\.(md|svg)$/.test(entry.name)) continue;
        const at = path.join(entry.parentPath, entry.name);
        files[path.relative(base, at).split(path.sep).join('/')] = fs.readFileSync(at, 'utf8');
    }
    return searchExamplesFrom(files).filter((example) => surface === undefined || example.surface === surface);
}

// ---- 例の書き方の検査 ----

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

// 例の中で名前を挙げたもの
export interface Mentioned {
    files: Set<string>;
    nodes: Set<string>;
    // 枠の名前 (「枠:」を除く)
    frames: Set<string>;
}

const FRAME_HEAD = '枠:';
const LEAVES: Record<Leaf, { fits(value: unknown): boolean; name: string }> = {
    text: { fits: (value) => typeof value === 'string', name: '文字列' },
    flag: { fits: (value) => typeof value === 'boolean', name: '真偽' },
    whole: { fits: (value) => Number.isInteger(value), name: '整数' },
    amount: { fits: (value) => typeof value === 'number', name: '数' },
    file: { fits: (value) => typeof value === 'string', name: 'ファイルの名前' },
    node: { fits: (value) => typeof value === 'string', name: 'ノードの名前' },
    mark: { fits: (value) => typeof value === 'string', name: 'ノードか枠の名前' },
};

function shapeProblems(value: unknown, shape: Shape, where: string, mentioned: Mentioned): string[] {
    const wrong = (what: string): string[] => [`${where}: ${what}: ${JSON.stringify(value)}`];
    if (typeof shape === 'string') {
        const { fits, name } = LEAVES[shape];
        if (!fits(value)) return wrong(`${name}でない`);
        if (shape === 'file') mentioned.files.add(String(value));
        else if (shape === 'mark' && String(value).startsWith(FRAME_HEAD)) mentioned.frames.add(String(value).slice(FRAME_HEAD.length));
        else if (shape === 'node' || shape === 'mark') mentioned.nodes.add(String(value));
        return [];
    }
    if (shape instanceof RegExp) return typeof value === 'string' && shape.test(value) ? [] : wrong('書き方が違う');
    if ('words' in shape) return shape.words.includes(value as string) ? [] : wrong(`${shape.words.join('、')} のどれでもない`);
    if ('only' in shape) return value === true ? [] : wrong('true でない');
    if ('later' in shape) return shapeProblems(value, shape.later(), where, mentioned);
    if ('either' in shape) {
        const fitting = shape.either.find((option) => shapeProblems(value, option, where, { files: new Set(), nodes: new Set(), frames: new Set() }).length === 0);
        return fitting === undefined ? wrong('どの形にも当たらない') : shapeProblems(value, fitting, where, mentioned);
    }
    if ('list' in shape) return Array.isArray(value) ? value.flatMap((item, index) => shapeProblems(item, shape.list, `${where}[${index}]`, mentioned)) : wrong('一覧でない');
    if (!isRecord(value)) return wrong('対応 (名前: 値) でない');
    if ('by' in shape) return Object.entries(value).flatMap(([key, item]) => [...shapeProblems(key, shape.by, `${where} の名前`, mentioned), ...shapeProblems(item, shape.to, `${where}.${key}`, mentioned)]);
    const entries = Object.entries(value);
    const count = shape.one && entries.length !== 1 ? wrong('1 つだけ書く') : [];
    return [...count, ...entries.flatMap(([key, item]) => (shape.fields[key] === undefined ? [`${where}: 知らない語: ${key}`] : shapeProblems(item, shape.fields[key], `${where}.${key}`, mentioned)))];
}

export function mentionedIn(example: SearchExample): Mentioned {
    const mentioned: Mentioned = { files: new Set(), nodes: new Set(), frames: new Set() };
    shapeProblems(example.spec, fields(EXAMPLE), '', mentioned);
    return mentioned;
}

const actionsOf = (step: SearchStep): string[] => Object.keys(step).filter((key) => key in ACTION);

function stepProblems(step: SearchStep, where: string): string[] {
    const actions = actionsOf(step);
    const off = step.expect?.same_as_off as { steps?: SearchStep[]; fields?: unknown[] } | undefined;
    return [
        ...(actions.length === 1 ? [] : [`${where}: 操作は 1 つだけ書く (${actions.join('、') || 'なし'})`]),
        ...(step.midway && !(Number(step.times) >= 2) ? [`${where}: midway は、2 回以上の times と一緒に書く`] : []),
        ...(step.expect && Object.keys(step.expect).length === 0 ? [`${where}: 比べる欄がない`] : []),
        ...(off && !off.fields?.length ? [`${where}: same_as_off に比べる欄がない`] : []),
        ...(off?.steps ?? []).flatMap((own, index) => stepProblems(own, `${where} の same_as_off の ${index + 1} 段目`)),
    ];
}

// 例の書き方の誤り。照らす側の知らない欄は照らされずに一致に見えるので、例を回す前に落とす
export function specProblems(example: SearchExample): string[] {
    const { spec, files, surface } = example;
    const problems = shapeProblems(spec, fields(EXAMPLE), 'expect.yaml', { files: new Set(), nodes: new Set(), frames: new Set() });
    if (problems.length > 0) return problems;
    for (const key of ['kind', 'checks', 'spec', 'steps'] as const) if (spec[key] === undefined) problems.push(`${key} がない`);
    if (problems.length > 0) return problems;
    for (const file of mentionedIn(example).files) if (!files.has(file)) problems.push(`例の中にないファイル: ${file}`);
    if (!files.has('input.md')) problems.push('input.md がない');
    if (spec.spec.length === 0) problems.push('spec: 引いた文がない');
    for (const reference of spec.spec) {
        const sections = Object.keys(reference);
        if (sections.length !== 1) problems.push(`spec: 節は 1 つずつ書く: ${sections.join('、')}`);
        for (const section of sections) {
            const id = section.startsWith('既定 ') ? section.slice('既定 '.length) : null;
            if (id !== null && !spec.undecided?.includes(id)) problems.push(`undecided に ${id} がない (spec で引いている)`);
        }
    }
    if (!spec.steps.some((step) => step.expect)) problems.push('期待のある段がない');
    if (surface === 'standalone') for (const step of spec.steps) for (const key of ['update', 'api']) if (key in step) problems.push(`単体 HTML では使えない操作: ${key}`);
    return [...problems, ...spec.steps.flatMap((step, index) => stepProblems(step, `${index + 1} 段目`))];
}

// ---- 段を通す ----

export interface SearchDriver extends Driver {
    // フォーカスのある欄の文字を全部選ぶ
    selectAll(): Promise<void>;
    // 選んだ文字を消す
    erase(): Promise<void>;
}

// 図を開いたページの側にしかできないこと
export interface SearchSession {
    readonly driver: SearchDriver;
    // ページを開き (開いてあれば開き直し)、図を描き、初めの置き方にする
    open(plan: MountPlan): Promise<void>;
    ask<K extends keyof SearchStage>(name: K, ...args: Parameters<SearchStage[K]>): Promise<Awaited<ReturnType<SearchStage[K]>>>;
}

export interface SearchRow {
    // 段の番号 (1 から)
    step: number;
    field: string;
    expected: unknown;
    actual: unknown;
    problems: string[];
}

export interface SearchRun {
    example: string;
    driver: string;
    rows: SearchRow[];
    // 通した段の、操作の文
    trace: string[];
    // 途中で止まった理由
    error: string | null;
    // この運び手では通せない理由
    skipped: string | null;
    matched: boolean;
}

// 画面から読めない、段の前の値と比べるもの
interface Before {
    seen: Seen;
}

const comboOf = (text: string, apple: boolean): string =>
    text
        .split('+')
        .map((part) => ({ mod: apple ? 'Meta' : 'Control', shift: 'Shift', alt: 'Alt', ctrl: 'Control', meta: 'Meta' })[part] ?? part)
        .join('+');

const DRAG_STEPS = 12;

async function act(step: SearchStep, example: SearchExample, session: SearchSession, plan: MountPlan): Promise<void> {
    const { driver } = session;
    const figure = step.in === 'second' ? 1 : 0;
    const apple = plan.platform === PLATFORMS.mac;
    const press = (text: string): Promise<void> => driver.press(comboOf(text, apple));
    const pointOf = (target: unknown): Promise<{ x: number; y: number }> => session.ask('pointOf', target as Record<string, unknown>, figure);
    const [action] = actionsOf(step);
    const value = step[action as string];
    const held = step.mod === undefined ? null : comboOf(step.mod, apple);
    if (action === 'look') return;
    if (action === 'search') {
        const { x, y } = await pointOf({ empty: true });
        await driver.move(x, y);
        await press('mod+f');
        await session.ask('settle');
        // 検索が開かないまま打つと、文字が図のショートカットになる
        if ((await session.ask('read', figure)).focus !== 'search') throw new Error('⌘F (Ctrl+F) を押しても、検索の入力欄にフォーカスが来ない');
        await driver.selectAll();
        await driver.erase();
        if (value !== '') await driver.type(String(value));
    } else if (action === 'type') await driver.type(String(value));
    else if (action === 'retype') {
        await driver.selectAll();
        if (value === '') await driver.erase();
        else await driver.type(String(value));
    } else if (action === 'key') await press(String(value));
    else if (action === 'compose') {
        if (isRecord(value)) await driver.compose(String(value.commit), true);
        else await driver.compose(String(value), false);
    } else if (action === 'compose_key') await driver.composeKey(String(value));
    else if (action === 'click' || action === 'dblclick') {
        const { x, y } = await pointOf(value);
        if (held) await driver.keyDown(held);
        await driver.click(x, y, action === 'click' ? 1 : 2);
        if (held) await driver.keyUp(held);
    } else if (action === 'hover') {
        const { x, y } = await pointOf(value);
        await driver.move(x, y);
    } else if (action === 'drag') {
        const { from, to, release = true } = value as { from: unknown; to: unknown; release?: boolean };
        const start = await pointOf(from);
        const end = await pointOf(to);
        if (held) await driver.keyDown(held);
        await driver.move(start.x, start.y);
        await driver.down();
        await driver.move(end.x, end.y, DRAG_STEPS);
        if (release) await driver.up();
        if (held) await driver.keyUp(held);
    } else if (action === 'up') await driver.up();
    else if (action === 'place') await session.ask('place', value as { node: string; at: [number, number]; zoom?: number }, figure);
    else if (action === 'update') await session.ask('update', fileOf(example, String(value)), figure);
    else if (action === 'api') await session.ask('callApi', String(value), figure);
    else if (action === 'reload') await session.open(plan);
    else throw new Error(`知らない操作: ${JSON.stringify(step)}`);
}

// 段を 1 つ通し、動きが終わったあとの画面を読む。繰り返す段は、最後の 1 回の前を「前」にする。
// 動いている途中で繰り返す段は、間に止まった形がないので、1 回目の前を「前」にし、全部の回をひと続きの操作として見る
async function perform(step: SearchStep, example: SearchExample, session: SearchSession, plan: MountPlan): Promise<{ before: Before[]; after: Seen[] }> {
    const figures = plan.sources.map((_, index) => index);
    const readAll = async (): Promise<Seen[]> => {
        const seen: Seen[] = [];
        for (const figure of figures) seen.push(await session.ask('read', figure));
        return seen;
    };
    let before: Seen[] = [];
    const times = step.times ?? 1;
    for (let turn = 1; turn <= times; turn += 1) {
        if (turn > 1 && step.midway) await session.ask('moving');
        else {
            before = await readAll();
            await session.ask('beginStep');
        }
        await act(step, example, session, plan);
        if (turn === times || !step.midway) await session.ask('settle');
    }
    return { before: before.map((seen) => ({ seen })), after: await readAll() };
}

// 検索を付けない同じ図に、書いた段を通して読んだもの。段の番号ごと
async function readOffFigures(example: SearchExample, session: SearchSession, until: number): Promise<Map<number, Seen>> {
    const found = new Map<number, Seen>();
    const { steps } = example.spec;
    for (const [index, step] of steps.entries()) {
        const off = step.expect?.same_as_off as { steps?: SearchStep[] } | undefined;
        if (!off || index >= until) continue;
        const plan = mountPlanOf(example, false);
        await session.open(plan);
        for (const own of off.steps ?? steps.slice(0, index + 1)) await perform(own, example, session, plan);
        found.set(index, await session.ask('read', 0));
        await session.driver.releaseAll();
    }
    return found;
}

export interface RunOptions {
    // この段まで通す (1 から)。途中の図を見るとき
    until?: number;
}

export async function runSearchExample(example: SearchExample, session: SearchSession, { until = Infinity }: RunOptions = {}): Promise<SearchRun> {
    const run: SearchRun = { example: example.id, driver: session.driver.name, rows: [], trace: [], error: null, skipped: null, matched: false };
    if (example.spec.requires?.includes('ime') && !session.driver.ime) return { ...run, skipped: '日本語入力の変換は、この操作の仕方では起こせない' };
    const broken = specProblems(example);
    if (broken.length > 0) return { ...run, error: broken.join('、') };
    let at = 'search: false の図';
    try {
        const offs = await readOffFigures(example, session, until);
        const plan = mountPlanOf(example);
        at = '図を開くところ';
        await session.open(plan);
        for (const [index, step] of example.spec.steps.entries()) {
            if (index >= until) break;
            const said = describeStep(step, example.spec.os);
            at = `${index + 1} 段目 (${said})`;
            run.trace.push(said);
            const { before, after } = await perform(step, example, session, plan);
            const [first, second] = after;
            if (!step.expect || !first) continue;
            const { second: other, ...own } = step.expect;
            run.rows.push(...compareSeen(index + 1, own, first, before[0]?.seen ?? first, example, offs.get(index) ?? null));
            if (other !== undefined && second) {
                run.rows.push(...compareSeen(index + 1, other as Expected, second, before[1]?.seen ?? second, example, null).map((row) => ({ ...row, field: `second.${row.field}` })));
            }
        }
    } catch (error) {
        run.error = `${at} で止まった: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
        await session.driver.releaseAll().catch(() => undefined);
    }
    return { ...run, matched: run.error === null && run.rows.length > 0 && run.rows.every(({ problems }) => problems.length === 0) };
}

// ---- 操作の文 ----

const TARGET_TEXT: Record<string, (value: string) => string> = {
    node: (value) => `ノード「${value}」`,
    fold: (value) => `「${value}」の開閉の丸`,
    row: (value) => `一致の一覧の「${value}」の行`,
    inside: (value) => `「${value}」の所の「中に N 件」`,
    button: (value) => `検索バーの「${value}」ボタン`,
    checkbox: (value) => `「${value}」のチェックボックス`,
    checkbox_text: (value) => `チェックボックスの右の「${value}」の文字`,
    empty: () => '図の何もない所',
    outside: (value) => (value === 'input' ? '図の外の入力欄' : '図の外の空き'),
    handle: () => '選んだノードから線を引く点',
    menu: (value) => `コンテキストメニューの「${{ 'join-existing': '既存のノードへ合流', rename: '名前', 'tag-add': 'タグ追加' }[value] ?? value}」ボタン`,
    segment: (value) => `モードの切り替えの「${value === 'edit' ? 'GUI 編集' : '閲覧'}」`,
    info: (value) => `「${value}」の「i」の印`,
    legend_color: (value) => `凡例の「${value}」の色`,
    tool: () => 'ツールバーの「詳細表示」ボタン',
};
const describeTarget = (target: unknown): string => {
    const [[kind, value] = ['', '']] = Object.entries(target as Record<string, unknown>);
    return TARGET_TEXT[kind]?.(String(value)) ?? JSON.stringify(target);
};
const API_TEXT: Record<string, string> = { 'search.attach': 'attachSearch(view) で検索を付ける', 'search.open': '検索の open() を呼ぶ', 'search.close': '検索の close() を呼ぶ' };
const keyText = (text: string, os: 'mac' | 'win'): string =>
    text
        .split('+')
        .map((part) => ({ mod: os === 'mac' ? '⌘' : 'Ctrl', meta: os === 'mac' ? '⌘' : 'Windows キー', shift: 'Shift', ctrl: 'Ctrl', alt: 'Alt', Escape: 'Esc', ArrowDown: '↓', ArrowUp: '↑' })[part] ?? (part.length === 1 ? part.toUpperCase() : part))
        .join(' + ');

export function describeStep(step: SearchStep, os: 'mac' | 'win' = 'mac'): string {
    const [action = ''] = actionsOf(step);
    const value = step[action];
    const percent = (share: number): string => `${Math.round(share * 100)}%`;
    const texts: Record<string, () => string> = {
        look: () => '何もしない',
        search: () => (value === '' ? '検索を開く' : `検索を開き、「${String(value)}」と打つ`),
        type: () => `「${String(value)}」と打ち足す`,
        retype: () => (value === '' ? '入力欄の文字を全部消す' : `入力欄を「${String(value)}」に打ち直す`),
        key: () => `${keyText(String(value), os)} を押す`,
        compose: () => (isRecord(value) ? `変換を「${String(value.commit)}」で確定する` : `変換の途中の文字を「${String(value)}」にする`),
        compose_key: () => `変換の途中に ${String(value)} を押す`,
        click: () => `${describeTarget(value)}を押す`,
        dblclick: () => `${describeTarget(value)}をダブルクリックする`,
        hover: () => `マウスカーソルを${describeTarget(value)}へ動かす`,
        drag: () => {
            const { from, to, release } = value as { from: unknown; to: unknown; release?: boolean };
            return `${describeTarget(from)}を${describeTarget(to)}までドラッグする${release === false ? ' (ボタンは離さない)' : ''}`;
        },
        up: () => 'マウスのボタンを離す',
        place: () => {
            const { node, at, zoom } = value as { node: string; at: [number, number]; zoom?: number };
            return `図を動かして、「${node}」を左から ${percent(at[0])}、上から ${percent(at[1])} の所へ置く${zoom === undefined ? '' : ` (倍率 ${zoom})`}`;
        },
        update: () => `文書を ${String(value)} に差し替える`,
        api: () => API_TEXT[String(value)] ?? String(value),
        reload: () => 'ページを開き直す',
    };
    return `${step.in === 'second' ? '2 つ目の図で、' : ''}${step.mod ? `${keyText(step.mod, os)} を押しながら、` : ''}${texts[action]?.() ?? action}${step.times ? ` (${step.times} 回${step.midway ? '。2 回目からは、図が動いている途中で' : ''})` : ''}`;
}

// ---- 照らす ----

const PLACE_TOLERANCE = 1;
const MOVE_TOLERANCE = 0.5;
const ZOOM_TOLERANCE = 0.01;
// 途中が見えたと言えるコマの数。1 コマだけなら、描き直しの途中の形でも出る
const TRAVEL_FRAMES = 2;
const SMALLEST_TEXT = 11;

const nfc = (value: unknown): string => String(value).normalize('NFC');
const show = (value: unknown): string => (typeof value === 'string' ? `「${value}」` : JSON.stringify(value));
const plain = (value: unknown): unknown => (typeof value === 'string' ? nfc(value) : Array.isArray(value) ? value.map(plain) : isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [nfc(key), plain(item)])) : value);
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(plain(a)) === JSON.stringify(plain(b));
const sorted = (list: readonly unknown[]): string[] => list.map(nfc).sort();
const differ = (expected: unknown, actual: unknown): string[] => (equal(expected, actual) ? [] : [`期待 ${show(expected)}、実際 ${show(actual)}`]);
const differAsSet = (expected: readonly unknown[], actual: readonly unknown[]): string[] => {
    const wanted = sorted(expected);
    const got = sorted(actual);
    const missing = wanted.filter((name) => !got.includes(name));
    const extra = got.filter((name) => !wanted.includes(name));
    return [...(missing.length > 0 ? [`足りない: ${missing.join('、')}`] : []), ...(extra.length > 0 ? [`余っている: ${extra.join('、')}`] : [])];
};
const lookup = <T>(record: Readonly<Record<string, T>>, name: unknown): T | undefined => Object.entries(record).find(([key]) => nfc(key) === nfc(name))?.[1];

interface Judged {
    // 人に見せる実際の値
    actual: unknown;
    problems: string[];
}
type Judge = (expected: unknown, now: Seen, before: Seen, example: SearchExample) => Judged;

const same = (read: (now: Seen) => unknown): Judge => (expected, now) => ({ actual: read(now), problems: differ(expected, read(now)) });
const asSet = (read: (now: Seen) => readonly string[]): Judge => (expected, now) => ({ actual: read(now), problems: differAsSet(expected as string[], read(now)) });
// 期待に書いた名前だけを比べる
const picked = <T>(read: (now: Seen) => Readonly<Record<string, T>>, judge: (expected: unknown, actual: T | undefined, name: string) => string[]): Judge => (expected, now) => {
    const names = Object.keys(expected as object);
    const values = read(now);
    return {
        actual: Object.fromEntries(names.map((name) => [name, lookup(values, name) ?? null])),
        problems: names.flatMap((name) => judge((expected as Record<string, unknown>)[name], lookup(values, name), name).map((problem) => `${name}: ${problem}`)),
    };
};
const mapWord = (now: FigureView, before: FigureView): string => {
    const moved = Math.hypot(now.x - before.x, now.y - before.y) > MOVE_TOLERANCE;
    const ratio = now.k / before.k;
    if (ratio > 1.001) return 'enlarged';
    if (ratio < 0.999) return 'shrunk';
    return moved ? 'panned' : 'still';
};
const inView = (wanted: boolean): Judge => (expected, now) => {
    const names = expected as string[];
    const stateOf = (name: string): string => ({ true: '見えている', false: '見えていないか、一部が隠れている', undefined: '描かれていない' })[String(lookup(now.inView, name)) as 'true'];
    return { actual: Object.fromEntries(names.map((name) => [name, stateOf(name)])), problems: names.filter((name) => lookup(now.inView, name) !== wanted).map((name) => `${name}: ${stateOf(name)}`) };
};

const JUDGES: Record<keyof typeof EXPECT, Judge> = {
    search_bar: same((now) => now.bar),
    text: same((now) => now.text),
    text_selected: same((now) => now.textSelected),
    count: same((now) => now.count),
    current: (expected, now) => {
        // 選ばれている行と、図の印が同じ相手を指していること
        const marks = expected !== 'none' && lookup(now.inView, expected) !== undefined ? [expected] : [];
        const wrong = differ(expected, now.current);
        return { actual: now.current, problems: [...wrong, ...(equal(marks, now.marks) ? [] : [`図で今の一致の色の印が付いているのは ${now.marks.length === 0 ? 'どれでもない' : now.marks.join('、')}`])] };
    },
    rows: same((now) => now.rows),
    row_details: picked(
        (now) => now.rowDetails,
        (expected, actual) => {
            if (!actual) return ['行がない'];
            return Object.entries(expected as Record<string, unknown>).flatMap(([key, value]) => {
                if (key === 'excerpt') return actual.excerpt.normalize('NFC').includes(nfc(value)) ? [] : [`excerpt: 「${actual.excerpt}」に「${String(value)}」がない`];
                if (key === 'excerpt_lines') return actual.excerptLines > 0 && actual.excerptLines <= Number(value) ? [] : [`excerpt_lines: ${actual.excerptLines} 行`];
                if (key === 'colored_in_view') return actual.coloredInView ? [] : [`colored_in_view: 行の中で、一致した文字が見えていない (名前は「${actual.name}」)`];
                return differ(value, (actual as unknown as Record<string, unknown>)[key]).map((problem) => `${key}: ${problem}`);
            });
        },
    ),
    current_row_visible: same((now) => now.currentRowVisible),
    checkboxes: picked((now) => now.checkboxes, differ),
    bar_parts: asSet((now) => now.barParts),
    bar_corner: same((now) => now.barCorner),
    bar_covers: (expected, now) => ({ actual: now.barCovers, problems: (expected as string[]).filter((part) => !now.barCovers.includes(part)).map((part) => `${part} の上に見えていない`) }),
    checkboxes_below_input: same((now) => now.checkboxesBelowInput),
    list_below_input: same((now) => now.listBelowInput),
    colored: picked((now) => now.colored, (expected, actual) => (actual === undefined ? ['描かれていない'] : differ(expected, actual))),
    popover_colored: same((now) => now.popoverColored),
    faded: (expected, now) => {
        if (expected !== 'others') return { actual: now.faded, problems: differAsSet(expected === 'none' ? [] : (expected as string[]), now.faded) };
        const others = now.drawn.filter((name) => !now.rows.some((row) => equal(row, name)));
        return { actual: now.faded, problems: differAsSet(others, now.faded) };
    },
    lines_faded: (expected, now) => {
        const { all, faded } = now.lines;
        return { actual: `${all} 本のうち ${faded} 本が薄い`, problems: (expected ? all > 0 && faded === all : faded === 0) ? [] : [`${all} 本のうち ${faded} 本が薄い`] };
    },
    insides: (expected, now) => ({ actual: now.insides, problems: equal(Object.entries(expected as object).sort(), Object.entries(now.insides).sort()) ? [] : [`期待 ${show(expected)}、実際 ${show(now.insides)}`] }),
    inside_dots: asSet((now) => now.insideDots),
    insides_clear: (_, now) => ({ actual: now.insideCovers.length === 0 ? '重なっていない' : now.insideCovers, problems: now.insideCovers }),
    info_colored: asSet((now) => now.infoColored),
    folded: asSet((now) => now.folded),
    drawn: (expected, now) => ({ actual: now.drawn, problems: (expected as string[]).filter((name) => !now.drawn.some((drawn) => equal(drawn, name))).map((name) => `${name}: 描かれていない`) }),
    not_drawn: (expected, now) => ({ actual: now.drawn, problems: (expected as string[]).filter((name) => now.drawn.some((drawn) => equal(drawn, name))).map((name) => `${name}: 描かれている`) }),
    popover: same((now) => now.popover),
    in_view: inView(true),
    out_of_view: inView(false),
    popover_in_view: same((now) => now.popoverInView),
    match_in_view: same((now) => now.matchInView),
    readable: (_, now) => ({ actual: now.textSize >= SMALLEST_TEXT - 0.01, problems: now.textSize >= SMALLEST_TEXT - 0.01 ? [] : [`文字は画面で ${now.textSize.toFixed(1)} px`] }),
    zoom: (expected, now) => ({ actual: Math.round(now.transform.k * 1000) / 1000, problems: Math.abs(now.transform.k - Number(expected)) <= ZOOM_TOLERANCE ? [] : [`倍率は ${now.transform.k.toFixed(3)}`] }),
    travel: (expected, now) => ({ actual: `途中の形が見えたコマ: ${now.midwayFrames}`, problems: (expected === 'shown' ? now.midwayFrames >= TRAVEL_FRAMES : now.midwayFrames === 0) ? [] : [expected === 'shown' ? '途中の位置を通らずに切り替わった' : '途中の位置が見えた'] }),
    never_in_view: (expected, now) => {
        const seen = (expected as string[]).filter((name) => now.seenDuring.some((other) => equal(other, name)));
        return { actual: `操作の間に見えたもの: ${now.seenDuring.join('、') || 'なし'}`, problems: seen.map((name) => `${name}: 途中で見えた`) };
    },
    inside_gap: (expected, now, before) => {
        const wordOf = (name: string): string => {
            const [from, to] = [lookup(before.insideGaps, name), lookup(now.insideGaps, name)];
            if (from === undefined || to === undefined) return '印が出ていない';
            return to - from > PLACE_TOLERANCE ? 'wider' : from - to > PLACE_TOLERANCE ? 'narrower' : 'same';
        };
        const actual = Object.fromEntries(Object.keys(expected as object).map((name) => [name, wordOf(name)]));
        return { actual, problems: Object.entries(expected as Record<string, string>).flatMap(([name, word]) => differ(word, actual[name]).map((problem) => `${name}: ${problem}`)) };
    },
    map: (expected, now, before) => ({ actual: mapWord(now.transform, before.transform), problems: differ(expected, mapWord(now.transform, before.transform)) }),
    same_place: (expected, now, before) => {
        const problems = (expected as string[]).flatMap((name) => {
            const from = lookup(before.places, name);
            const to = lookup(now.places, name);
            if (!from || !to) return [`${name}: ${from ? '操作のあと' : '操作の前'}に描かれていない`];
            const [x, y] = [to[0] - from[0], to[1] - from[1]];
            return Math.hypot(x, y) <= PLACE_TOLERANCE ? [] : [`${name}: 右へ ${x.toFixed(1)} px、下へ ${y.toFixed(1)} px 動いた`];
        });
        return { actual: problems.length === 0 ? '前と同じ所' : '動いた', problems };
    },
    stays_open: (expected, now) => {
        const closed = (expected as string[]).filter((name) => now.closedDuring.some((other) => equal(other, name)));
        return { actual: `操作の間に閉じていた枝: ${now.closedDuring.join('、') || 'なし'}`, problems: closed.map((name) => `${name}: 途中で閉じた`) };
    },
    fold_notices: (expected, now) => {
        const wanted = expected as Array<{ by_user: boolean; folded?: string[] }>;
        const matched = wanted.length === now.foldNotices.length && wanted.every((item, index) => noticeProblems(item, now.foldNotices[index]).length === 0);
        return { actual: now.foldNotices, problems: matched ? [] : [`期待 ${show(expected)}、実際 ${show(now.foldNotices)}`] };
    },
    last_notice: (expected, now) => ({ actual: now.foldNotices.at(-1) ?? null, problems: noticeProblems(expected as { by_user: boolean; folded?: string[] }, now.foldNotices.at(-1)) }),
    notices_by_user: same((now) => now.foldNotices.filter(({ by_user: byUser }) => byUser).length),
    focus: same((now) => now.focus),
    left_to_browser: same((now) => now.leftToBrowser),
    source: (expected, now, _, example) => {
        const wanted = fileOf(example, String(expected));
        return { actual: now.source === wanted ? expected : now.source, problems: now.source === wanted ? [] : [`${String(expected)} と違う`] };
    },
    changes: same((now) => now.changes),
    diagnostics: same((now) => now.diagnostics),
    mode: same((now) => now.mode),
    selection: same((now) => now.selection),
    input: same((now) => now.input),
    input_value: same((now) => now.inputValue),
    tool: same((now) => now.tool),
    panel: same((now) => now.panel),
    menu_usable: (_, now) => {
        const covered = now.menu?.covered ?? [];
        return { actual: !now.menu ? '出ていない' : covered.length === 0 ? '全部押せる' : covered, problems: !now.menu ? ['コンテキストメニューが出ていない'] : covered.map((name) => `「${name}」のボタンが、図の外にあるか、隠れている`) };
    },
    menu_side: same((now) => now.menu?.side ?? '出ていない'),
    menu_left_of_bar: same((now) => now.menu?.leftOfBar ?? false),
    second: () => ({ actual: null, problems: ['2 つ目の図がない'] }),
    same_as_off: () => ({ actual: null, problems: ['search: false の図を読んでいない'] }),
};

function noticeProblems(expected: { by_user: boolean; folded?: string[] }, actual: { by_user: boolean; folded: string[] } | undefined): string[] {
    if (!actual) return ['知らせがない'];
    return [...(expected.by_user === actual.by_user ? [] : [`byUser が ${actual.by_user}`]), ...(expected.folded ? differAsSet(expected.folded, actual.folded) : [])];
}

const OFF_VALUES: Record<OffField, (seen: Seen) => unknown> = {
    drawing: (seen) => seen.drawing,
    transform: (seen) => seen.transform,
    folded: (seen) => sorted(seen.folded),
    popover: (seen) => seen.popover,
    focus: (seen) => seen.focus,
    source: (seen) => seen.source,
    changes: (seen) => seen.changes,
    diagnostics: (seen) => seen.diagnostics,
    mode: (seen) => seen.mode,
    selection: (seen) => seen.selection,
    input: (seen) => seen.input,
    input_value: (seen) => seen.inputValue,
    tool: (seen) => seen.tool,
    left_to_browser: (seen) => seen.leftToBrowser,
};

// 図の部品を 1 つずつ比べる。四角は小さな端数を許す
function drawingProblems(off: Seen['drawing'], now: Seen['drawing']): string[] {
    if (off.length !== now.length) {
        const kinds = (list: Seen['drawing']): string => JSON.stringify(list.reduce<Record<string, number>>((counts, { part }) => ({ ...counts, [part]: (counts[part] ?? 0) + 1 }), {}));
        return [`部品の数が違う: search: false は ${kinds(off)}、検索を付けた図は ${kinds(now)}`];
    }
    return off.flatMap((part, index) => {
        const other = now[index];
        if (!other) return [];
        const moved = part.rect.some((value, side) => Math.abs(value - (other.rect[side] ?? 0)) > MOVE_TOLERANCE);
        const looks = Object.keys(part.look).filter((key) => part.look[key] !== other.look[key]);
        if (part.part === other.part && part.text === other.text && !moved && looks.length === 0) return [];
        return [`${part.part}「${part.text}」: ${[...(moved ? [`場所 ${JSON.stringify(part.rect)} が ${JSON.stringify(other.rect)}`] : []), ...looks.map((key) => `${key} ${part.look[key]} が ${other.look[key]}`), ...(part.text === other.text ? [] : [`文字が「${other.text}」`])].join('、')}`];
    });
}

function offRows(step: number, expected: unknown, now: Seen, off: Seen | null): SearchRow[] {
    return (expected as { fields: OffField[] }).fields.map((field) => {
        const read = OFF_VALUES[field];
        const base = { step, field: `same_as_off.${field}`, expected: 'search: false の図と同じ' };
        if (!off) return { ...base, actual: null, problems: ['search: false の図を読んでいない'] };
        if (field === 'drawing') {
            const problems = drawingProblems(off.drawing, now.drawing);
            return { ...base, actual: problems.length === 0 ? `同じ (部品 ${now.drawing.length} 個)` : '違う', problems };
        }
        const matched = field === 'transform' ? mapWord(now.transform, off.transform) === 'still' : equal(read(off), read(now));
        return { ...base, actual: matched ? '同じ' : read(now), problems: matched ? [] : [`search: false の図は ${show(read(off))}、検索を付けた図は ${show(read(now))}`] };
    });
}

export function compareSeen(step: number, expected: Expected, now: Seen, before: Seen, example: SearchExample, off: Seen | null): SearchRow[] {
    return Object.entries(expected).flatMap(([field, value]) => {
        if (field === 'same_as_off') return offRows(step, value, now, off);
        const judge = JUDGES[field as keyof typeof JUDGES] as Judge | undefined;
        return [{ step, field, expected: value, ...(judge ? judge(value, now, before, example) : { actual: null, problems: ['照らし方を知らない欄'] }) }];
    });
}

// 期待と違う所を 1 行ずつ。段、操作、欄、期待、実際
export const failuresOf = ({ rows, trace }: SearchRun): string[] =>
    rows
        .filter(({ problems }) => problems.length > 0)
        .map(({ step, field, expected, actual, problems }) => {
            const told = problems.some((problem) => problem.startsWith('期待 '));
            return `${step} 段目 (${trace[step - 1] ?? ''}) の ${field}: ${told ? '' : `期待 ${JSON.stringify(expected)}、実際 ${JSON.stringify(actual)}。`}${problems.join('、')}`;
        });
