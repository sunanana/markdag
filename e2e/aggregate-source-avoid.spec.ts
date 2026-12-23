// 閉じた集約の元の項目の線を文字の上に通し、×N を線から離す (縦積みと枠ごとの向きの計画、2026-12-23 の承認の関門 8/15 と 10/15 の b)。
// 集約の元の項目から集約点への線が、右にいるほかの元の項目や自分の子の文字を通っていた (組み合わせの表の 4-3) のと、
// 元の項目を 2 つとも閉じると、集約点へ寄る線と集約点から行き先への 1 本が ×2 の文字にかかっていた (N3) のを直す。ユーザーが選んだ形:
//   8/15 (案の絵 records/picked-entry-shapes/approve-examples-answer/for-mini-1223/t4-source-b-over.png。全体 TB、枠 LR):
//     線は フロント の丸の右から、フロント の下線の高さで右へ進み、検索API の文字の上を越えてから集約点へ下りる。×2 は丸の右、線の上側。
//   10/15 (案の絵 t4-source-c-both-badge.png。全体 LR、枠 TB): フロント の ×2 は丸の左、バック の ×2 は丸の右で、どの線もかからない。
//     全体も枠も TB の図の ×N も同じ決まりにする (枠の中の形が同じなので。2026-12-23 に決めた)。
// 描いた svg で見ること (通る側と ×N の側。座標と間隔の px は断定しない):
//   (a) 全体 TB・枠 LR: 元の項目から集約点への線が、どのノードの文字の矩形にも入らない (4-3 のほかは、上を越えるか間を抜けるかを決めない)
//   (b) 同じ線が、どのノードの下線にも、どの枠の辺にも沿わない (横切るのはよい)
//   (c) 同じ線が、元の項目の下線の右の端から出て集約点で終わり、矢じりを持たない
//   (o) 4-3 の フロント の線は、検索API の横の範囲の全部で、その文字より上、枠の上の辺より下を通る
//   (n1) ×N が、閉じた元の項目の丸のすぐそばにある
//   (n2) ×N が、どの線 (自分の線と下線を含む)、ノードの文字、開閉の丸、枠のラベル、ほかの ×N とも重ならない
//   (n3) ×N の側 (4-3 は丸の右で線の上側、2 つとも閉じたときは集約点へ寄る線から離れた側)
// 守り (実装の前から同じ):
//   (s) 集約点の位置、集約点から行き先への 1 本の形、×N の付く線 (閉じた元の項目だけ)
//   (t) 枠が TB の図 (全体は LR か TB) の元の項目からの線の形
//   (r) 開閉の丸を押して開いて閉じて戻すと元と同じ形になり、動き終えた形は動きなしで描いた形と同じ
//   (l) 全体も枠も LR の図と、direction を書かない large-project.md の、集約点への線 (曲線 1 本) と ×N (design.md 7.6 の 3 の候補の所。どれも何かと重なるときだけ、同じ 3 の細かい候補の所)
// 開閉の動きの途中の重なりは見ない (動き終えて消えればよい)。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る (e2e/cross-sibling-under.spec.ts と同じ開き方と測り方)。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { installInkBounds, type InkWindow } from './ink-bounds';

const IIFE = resolve('dist/markdag.iife.js');
const LARGE_PROJECT = readFileSync(resolve('docs/examples/large-project.md'), 'utf8');
const VIEWPORT = { width: 1800, height: 1400 };
// path を点に分ける間隔 (図の座標)
const STEP = 0.5;
// 矩形の内側に入ったとみる深さ、枠の辺に重なるとみる距離、端の点の許容、今の形からのずれの許容
const TOL = 0.5;
// 下線に沿うとみる縦の差と長さ。5px ほどの隣どうしの間を渡る線は、上の下線から 3 ほどになる (それは沿うとみない)
const UNDERLINE_ALONG_TOL = 2;
const UNDERLINE_ALONG_MIN = 5;
// 枠の辺に沿うとみる長さ (横切るときに辺の TOL 以内に入る点の長さより長いもの)
const FRAME_ALONG_MIN = 3;
// 開閉の丸の縁から ×N の文字の箱までの距離の上限 (丸の半径 1 つ分)。案の絵の文字では 1.0〜3.9
const BADGE_NEAR_MAX = 6;
// ×N の箱と文字の箱を縮めてから重なりを見る幅 (e2e/badge-avoid.spec.ts と同じ)。線は縮めない箱で見る
// (縮めると、数字の右の端に縦の線が重なる形 (t4-source-b の 2 つとも閉じた状態) を見落とす)
const INSET = 0.5;
// 集約点は、枠の広げた余白 (design.md 8.3 の room 40) の真ん中にある
const POINT_FROM_FRAME = 20;
// 集約点から行き先への折れ線が枠の辺から離れる距離 (design.md 8.4 の gutter)、角の丸み、上から入る矢じりの手前の空き
const GUTTER = { TB: 20, LR: 40 };
const ROUTE_RADIUS = 8;
const ARROW_GAP = 4;
// 上から下の範囲の、子のあるノードから線が出る高さ (下線から丸の下の端まで。半径 6 と、下げた分 0.7 倍)
const FOLD_EXIT = 6 * 0.7 + 6;
// 文字を避ける線が、隣にノードのない側でノードの辺から離れる距離 (design.md 7.6 の AVOID_MARGIN)
const AVOID_MARGIN = 8;
// ×N と自分の線の間 (design.md 7.6 の BADGE_LINE_GAP)
const BADGE_LINE_GAP = 4;
// 開閉の動き (350ms) が終わったとみる、形が変わらない時間
const STILL_MS = 500;

type Point = [number, number];
type Direction = 'TB' | 'LR';

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

const FRONT = 'フロント';
const BACK = 'バック';

const group = (id: string, label: string, color: string, direction: Direction): string[] => [
    `        ${id}:`,
    `            label: ${label}`,
    `            color: "${color}"`,
    '            boundary: true',
    `            direction: ${direction}`,
];

const buildBody = (folded: string[]): string[] => [
    '## 実装 %build',
    `### ${FRONT}${folded.includes(FRONT) ? ' <!-- markdag: fold -->' : ''}`,
    '- 一覧画面',
    '- 登録画面',
    `### ${BACK}`,
    '- 検索API',
    '- 登録API',
];

// docs/ignore/feature/layout-direction/tools/samples/combos/ の t4-source-b.md、t4-source-c.md、t4-member-b.md の写し
const t4 = (title: string, whole: Direction, frame: Direction, folded: string): string =>
    md([
        '---',
        `title: ${title}`,
        'markdag:',
        `    direction: ${whole}`,
        '    relations:',
        '        chain:',
        '            - 要件 --> 設計 --> 実装',
        '        join:',
        '            - 実装/* --> 検証',
        '    groups:',
        ...group('design', '設計チーム', '#3B7DD8', frame),
        ...group('build', '開発チーム', '#8A5FC2', frame),
        '---',
        '',
        '# 新機能',
        '',
        '## 要件',
        '',
        '## 設計 %design',
        `### 画面${folded === '画面' ? ' <!-- markdag: fold -->' : ''}`,
        '- 一覧',
        '- 登録',
        '### API',
        '',
        ...buildBody([folded]),
        '',
        '## 検証',
    ]);

// 同じ場所の probe/agg-fold-b.md と probe/agg-fold-c.md の写し (集約の元が、子を持つ見出し)
const aggFold = (title: string, whole: Direction, frame: Direction): string =>
    md([
        '---',
        `title: ${title}`,
        'markdag:',
        `    direction: ${whole}`,
        '    relations:',
        '        chain:',
        '            - 要件 --> 実装',
        '        join:',
        '            - 実装/フロント & 実装/バック --> 検証',
        '    groups:',
        ...group('build', '開発チーム', '#8A5FC2', frame),
        '---',
        '',
        '# 新機能',
        '',
        '## 要件',
        '',
        ...buildBody([]),
        '',
        '## 検証',
    ]);

// 想定デザインの見本 C-7 (docs/ignore/feature/layout-direction/design/samples/release-tb-lr-c.md) の写し。集約が 3 つあり、
// 元の項目の幅がそろわないので、短い 一覧画面 からの線が下の 登録フォーム の文字の右の端を通っていた
const C7 = md([
    '---',
    'title: 新機能リリースの流れ',
    'markdag:',
    '    direction: TB',
    '    relations:',
    '        chain:',
    '            - 要件定義 --> 設計',
    '        join:',
    '            - 設計/* --> 実装',
    '            - 実装/* --> 検証',
    '            - 検証/* --> 公開',
    '    groups:',
    ...group('design', '設計チーム', '#3B7DD8', 'LR'),
    ...group('build', '開発チーム', '#8A5FC2', 'LR'),
    ...group('qa', '品質保証', '#E0A100', 'LR'),
    '---',
    '',
    '# 新機能リリースの流れ',
    '',
    '## 要件定義',
    '',
    '## 設計 %design',
    '### 画面設計',
    '### API設計',
    '',
    '## 実装 %build',
    '### フロントエンド',
    '- [x] 一覧画面',
    '- [ ] 登録フォーム',
    '- [ ] テスト',
    '### バックエンド',
    '- [x] 検索API',
    '- [ ] 登録API',
    '- [ ] テスト',
    '',
    '## 検証 %qa',
    '- [ ] 結合テスト',
    '- [ ] 受入テスト',
    '',
    '## **公開**',
]);

const T4_SOURCE_B = t4('表4 集約の元の項目を閉じる b', 'TB', 'LR', FRONT);
const T4_SOURCE_C = t4('表4 集約の元の項目を閉じる c', 'LR', 'TB', FRONT);
const T4_MEMBER_B = t4('表4 枠のメンバーを閉じる b', 'TB', 'LR', '画面');
const AGG_FOLD_B = aggFold('集約点と開閉の丸 b', 'TB', 'LR');
const AGG_FOLD_C = aggFold('集約点と開閉の丸 c', 'LR', 'TB');
// 全体と枠の向きが同じ図 (見本にはない。t4-source の向きだけを替えたもの)
const T4_SOURCE_TB = t4('集約の元の項目を閉じる (全体も枠も TB)', 'TB', 'TB', FRONT);
const T4_SOURCE_LR = t4('集約の元の項目を閉じる (全体も枠も LR)', 'LR', 'LR', FRONT);

interface State {
    name: string;
    source: string;
    // 閉じておく元の項目 (candidates のうち。ほかの見出しの開閉は原文のまま)
    fold: string[];
    candidates: string[];
}

const foldName = (fold: string[]): string => (fold.length === 0 ? 'どちらも開いた状態' : fold.length === 2 ? '2 つとも閉じた状態' : `${fold[0]} だけ閉じた状態`);
const statesOf = (name: string, source: string, folds: string[][], candidates = [FRONT, BACK]): State[] => folds.map((fold) => ({ name: `${name} の${foldName(fold)}`, source, fold, candidates }));
const ALL_FOLDS = [[FRONT], [], [BACK], [FRONT, BACK]];

// 全体 TB・枠 LR。t4-source-b の フロント だけ閉じた状態が開いた直後 (表の 4-3)。t4-member-b は表の 4-1
const TB_STATES: State[] = [
    ...statesOf('t4-source-b', T4_SOURCE_B, ALL_FOLDS),
    ...statesOf('t4-member-b (4-1)', T4_MEMBER_B, [[FRONT], [BACK]]),
    ...statesOf('agg-fold-b', AGG_FOLD_B, [[], [FRONT], [BACK], [FRONT, BACK]]),
];
const C7_STATES = statesOf('C-7', C7, [[], ['フロントエンド'], ['バックエンド']], ['フロントエンド', 'バックエンド']);
// 全体 LR・枠 TB
const LR_STATES: State[] = [...statesOf('t4-source-c', T4_SOURCE_C, ALL_FOLDS), ...statesOf('agg-fold-c', AGG_FOLD_C, [[], [FRONT], [BACK], [FRONT, BACK]])];
// 全体も枠も TB
const ALL_TB_STATES = statesOf('全体も枠も TB の t4-source', T4_SOURCE_TB, ALL_FOLDS);
// ×N が出る状態 (agg-fold の元の項目は見出しそのものなので、閉じても線がまとまらず ×N は出ない)
const BADGE_STATES = [...TB_STATES, ...C7_STATES, ...LR_STATES, ...ALL_TB_STATES].filter((state) => !state.name.startsWith('agg-fold') && state.fold.length > 0);

const T4_SOURCE_B_BOTH = TB_STATES[3]!;
// 組み合わせの表の N3
const T4_SOURCE_C_BOTH = LR_STATES[3]!;
const ALL_TB_BOTH = ALL_TB_STATES[3]!;

interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
interface Line {
    key: string;
    // 線の種類 (data-key の : の前。tree、chain、join、aggregate など)
    kind: string;
    // 「元 → 行き先」(ノードの 1 行目の文字)。集約の 1 本は「集約点 → 行き先」
    name: string;
    source: string;
    target: string;
    d: string;
    marker: string | null;
    points: Point[];
}
interface NodeBox extends Box {
    label: string;
    // 下線の太さ
    underline: number;
}
interface Badge {
    key: string;
    text: string;
    box: Box;
    // 文字の x、y の属性と text-anchor
    x: number;
    y: number;
    anchor: string;
}
interface Drawn {
    lines: Line[];
    frames: Array<Box & { label: string }>;
    frameLabels: Array<Box & { label: string }>;
    // ノードの配置の矩形 (下の辺が下線)
    nodes: NodeBox[];
    // ノードの文字の行の矩形
    texts: Array<Box & { label: string }>;
    badges: Badge[];
    // 開閉の丸 (reach は半径 + 線の太さの半分)
    folds: Array<{ label: string; x: number; y: number; reach: number }>;
    points: Point[];
}

function iife(): string {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    return readFileSync(IIFE, 'utf8');
}

async function openBlank(page: Page): Promise<void> {
    await page.setViewportSize(VIEWPORT);
    await page.setContent(
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>.mdag-legend{display:none!important}</style></head><body style="margin:0"><div id="a" style="width:${VIEWPORT.width}px;height:${VIEWPORT.height}px"></div></body></html>`,
    );
    await page.addScriptTag({ content: iife() });
    await page.evaluate(() => (window as any).markdag.init());
    await page.evaluate(installInkBounds);
}

// 描いて、folding があれば candidates の開閉を fold の組にし、図を画面の左上に寄せる
async function render(page: Page, source: string, folding: Pick<State, 'fold' | 'candidates'> | null, animate = false): Promise<void> {
    await page.evaluate(
        async ({ source, folding, animate }) => {
            const w = window as any;
            const settle = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
            w.__d?.destroy();
            w.__snapshot = null;
            const element = document.getElementById('a')!;
            w.__d = w.markdag.render(element, source, { animate, theme: 'dark', onLayout: (snapshot: unknown) => (w.__snapshot = snapshot) });
            await document.fonts.ready;
            await settle();
            const view = w.__d.view;
            if (folding) {
                const idOf = (label: string): number => view.nodes.find((node: any) => node.refText === label).id;
                const candidates = folding.candidates.map(idOf);
                view.setFolded([...view.getFolded().filter((id: number) => !candidates.includes(id)), ...folding.fold.map(idOf)]);
                await settle();
            }
            const bounds = view.contentBounds();
            view.setTransform({ x: 40 - bounds.x, y: 40 - bounds.y, k: 1 });
            await settle();
        },
        { source, folding: folding && { fold: folding.fold, candidates: folding.candidates }, animate },
    );
}

// 描いてあるものを図の座標で返す
async function read(page: Page): Promise<Drawn> {
    return page.evaluate((step) => {
        const w = window as any;
        const element = document.getElementById('a')!;
        const view = w.__d.view;
        const labelOf = (id: number): string => view.nodes.find((node: any) => node.id === id)?.refText ?? '';
        // 線と枠と下線と丸と文字が同じ座標系で描かれていること (図の座標をそのまま比べるため)
        const sameCtm = (a: DOMMatrix, b: DOMMatrix) => ['a', 'b', 'c', 'd', 'e', 'f'].every((name) => Math.abs((a as any)[name] - (b as any)[name]) < 1e-6);
        const paths = [...element.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')].filter((path) => path.getAttribute('d'));
        const frameRects = [...element.querySelectorAll<SVGRectElement>('rect.mdag-frame')];
        const labels = [...element.querySelectorAll<SVGGraphicsElement>('.mdag-frame-label')];
        const underlines = [...element.querySelectorAll<SVGLineElement>('line.mdag-underline')];
        const circles = [...element.querySelectorAll<SVGCircleElement>('circle.mdag-fold')];
        const points = [...element.querySelectorAll<SVGCircleElement>('circle.mdag-aggregate-point')].filter((point) => point.style.display !== 'none');
        const badgeTexts = [...element.querySelectorAll<SVGTextElement>('text.mdag-edge-badge')].filter((badge) => badge.textContent);
        const reference = paths[0]?.getScreenCTM();
        if (!reference) throw new Error('線がない');
        for (const item of [...paths, ...frameRects, ...labels, ...underlines, ...circles, ...points, ...badgeTexts])
            if (!sameCtm(item.getScreenCTM()!, reference)) throw new Error('線、枠、下線、丸、文字の座標系が違う');
        const boxOf = (item: SVGGraphicsElement) => {
            if (item instanceof SVGTextElement) return (window as unknown as InkWindow).inkBounds.textInDiagram(item);
            const { x, y, width, height } = item.getBBox();
            return { left: x, right: x + width, top: y, bottom: y + height };
        };
        const numberOf = (item: Element, name: string): number => Number(item.getAttribute(name));
        const rects = w.__snapshot.rects as Map<number, { x: number; y: number; width: number; height: number }>;
        // 下線はノードの配置の矩形の下の辺 (測る前提)
        const strokes = new Map<number, number>();
        for (const underline of underlines) {
            const id = Number(underline.dataset.id);
            const rect = rects.get(id);
            if (!rect) throw new Error('下線のノードが配置にない');
            const off = [numberOf(underline, 'x1') - rect.x, numberOf(underline, 'x2') - (rect.x + rect.width), numberOf(underline, 'y1') - (rect.y + rect.height)];
            if (off.some((value) => Math.abs(value) > 1e-6)) throw new Error('下線が配置の矩形の下の辺でない');
            strokes.set(id, Number.parseFloat(getComputedStyle(underline).strokeWidth));
        }
        const lines = paths.map((path) => {
            const key = path.dataset.key!;
            const kind = key.split(':')[0]!;
            const ends = /([0-9]+)>([0-9]+)$/.exec(key);
            if (!ends) throw new Error(`線のキー「${key}」が読めない`);
            const source = kind === 'aggregate' ? '集約点' : labelOf(Number(ends[1]));
            const target = labelOf(Number(ends[2]));
            const length = path.getTotalLength();
            const track: Array<[number, number]> = [];
            for (let at = 0; at < length; at += step) {
                const p = path.getPointAtLength(at);
                track.push([p.x, p.y]);
            }
            const last = path.getPointAtLength(length);
            track.push([last.x, last.y]);
            return { key, kind, name: `${source} → ${target}`, source, target, d: path.getAttribute('d')!, marker: path.getAttribute('marker-end'), points: track };
        });
        const frames = frameRects.map((rect) => {
            let next = rect.nextElementSibling;
            while (next && !next.classList.contains('mdag-frame-label')) next = next.nextElementSibling;
            return { label: next?.textContent ?? '', ...boxOf(rect) };
        });
        const nodes = [...rects]
            .filter(([, rect]) => rect.width > 0 && rect.height > 0)
            .map(([id, rect]) => ({ label: labelOf(id), underline: strokes.get(id) ?? 0, left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height }));
        const inverse = reference.inverse();
        const texts = [...element.querySelectorAll<HTMLElement>('.mdag-node .mdag-content')].flatMap((content) => {
            const range = document.createRange();
            range.selectNodeContents(content);
            return [...range.getClientRects()]
                .filter((rect) => rect.width > 0 && rect.height > 0)
                .map((rect) => {
                    const from = new DOMPoint(rect.left, rect.top).matrixTransform(inverse);
                    const to = new DOMPoint(rect.right, rect.bottom).matrixTransform(inverse);
                    return { label: content.textContent?.trim() ?? '', left: from.x, right: to.x, top: from.y, bottom: to.y };
                });
        });
        return {
            lines,
            frames,
            frameLabels: labels.map((label) => ({ label: label.textContent ?? '', ...boxOf(label) })),
            nodes,
            texts,
            badges: badgeTexts.map((badge) => ({
                key: badge.dataset.key!,
                text: badge.textContent!,
                box: boxOf(badge),
                x: numberOf(badge, 'x'),
                y: numberOf(badge, 'y'),
                anchor: getComputedStyle(badge).textAnchor,
            })),
            folds: circles.map((circle) => ({
                label: labelOf(Number(circle.dataset.id)),
                x: numberOf(circle, 'cx'),
                y: numberOf(circle, 'cy'),
                reach: numberOf(circle, 'r') + Number.parseFloat(getComputedStyle(circle).strokeWidth) / 2,
            })),
            points: points.map((point) => [numberOf(point, 'cx'), numberOf(point, 'cy')] as [number, number]),
        };
    }, STEP);
}

async function draw(page: Page, state: State): Promise<Drawn> {
    await render(page, state.source, state);
    return read(page);
}

function only<T>(found: T[], what: string): T {
    if (found.length !== 1) throw new Error(`${what} がちょうど 1 つでない (${found.length})`);
    return found[0]!;
}

const nodeOf = (drawn: Drawn, label: string): NodeBox =>
    only(
        drawn.nodes.filter((node) => node.label === label),
        `ノード「${label}」`,
    );
const frameOf = (drawn: Drawn, label: string): Box =>
    only(
        drawn.frames.filter((frame) => frame.label === label),
        `枠「${label}」`,
    );
const foldOf = (drawn: Drawn, label: string) =>
    only(
        drawn.folds.filter((fold) => fold.label === label),
        `「${label}」の開閉の丸`,
    );
// 元の項目から集約点への線 (見本の join はどれも集約にまとまる)
const sourceLines = (drawn: Drawn): Line[] => drawn.lines.filter((line) => line.kind === 'join');
const sourceLineOf = (drawn: Drawn, label: string): Line =>
    only(
        sourceLines(drawn).filter((line) => line.source === label),
        `「${label}」から集約点への線`,
    );
const badgeOf = (drawn: Drawn, label: string): Badge => {
    const { key } = sourceLineOf(drawn, label);
    return only(
        drawn.badges.filter((badge) => badge.key === key),
        `「${label}」の ×N`,
    );
};
const pointOf = (drawn: Drawn): Point => only(drawn.points, '集約点');

const centerX = (box: Box): number => (box.left + box.right) / 2;
const centerY = (box: Box): number => (box.top + box.bottom) / 2;
const insideBox = (box: Box, [x, y]: Point, inset: number): boolean => x > box.left + inset && x < box.right - inset && y > box.top + inset && y < box.bottom - inset;
// 2 つの箱を INSET ずつ縮めてから、縦にも横にも INSET より深く重なるか (e2e/badge-avoid.spec.ts と同じ)
const boxesMeet = (a: Box, b: Box): boolean =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 3 * INSET && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3 * INSET;
// 点から箱までの距離 (中なら 0)
const distanceToBox = (box: Box, [x, y]: Point): number => Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));

const fmt = ([x, y]: Point): string => `(${x.toFixed(2)}, ${y.toFixed(2)})`;

// 下線の横の範囲の中で、下線との縦の差が UNDERLINE_ALONG_TOL 以内の点の数を長さにしたもの
const alongUnderline = (line: Line, node: Box): number =>
    line.points.filter(([x, y]) => x > node.left && x < node.right && Math.abs(y - node.bottom) <= UNDERLINE_ALONG_TOL).length * STEP;

// 枠の 4 つの辺のそれぞれで、辺から TOL 以内に続けて入る点の並びのいちばん長いもの (長さ)
function longestAlongFrame(line: Line, frame: Box): number {
    const sides: Array<(p: Point) => boolean> = [
        ([x, y]) => Math.abs(x - frame.left) <= TOL && y >= frame.top - TOL && y <= frame.bottom + TOL,
        ([x, y]) => Math.abs(x - frame.right) <= TOL && y >= frame.top - TOL && y <= frame.bottom + TOL,
        ([x, y]) => Math.abs(y - frame.top) <= TOL && x >= frame.left - TOL && x <= frame.right + TOL,
        ([x, y]) => Math.abs(y - frame.bottom) <= TOL && x >= frame.left - TOL && x <= frame.right + TOL,
    ];
    let best = 0;
    for (const near of sides) {
        let run = 0;
        for (const point of line.points) {
            run = near(point) ? run + 1 : 0;
            best = Math.max(best, (run - 1) * STEP);
        }
    }
    return best;
}

// 線が入るノードの文字の矩形 (「線 が ノード に入る (最初の点)」)
function nodeHits(drawn: Drawn, lines: Line[]): string[] {
    return lines.flatMap((line) =>
        drawn.nodes.flatMap((node) => {
            const inside = line.points.filter((point) => insideBox(node, point, TOL));
            return inside.length > 0 ? [`${line.source} → 集約点 が ${node.label} に ${inside.length} 点 (${fmt(inside[0]!)} から)`] : [];
        }),
    );
}

const cubic = (from: Point, c1: Point, c2: Point, to: Point): Point[] => {
    const points: Point[] = [];
    for (let i = 0; i <= 400; i += 1) {
        const t = i / 400;
        const [a, b, c, d] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3];
        points.push([a * from[0] + b * c1[0] + c * c2[0] + d * to[0], a * from[1] + b * c1[1] + c * c2[1] + d * to[1]]);
    }
    return points;
};
// 両端で縦向きの曲線と、両端で横向きの曲線 (design.md 7.1)
const downCurve = (from: Point, to: Point): Point[] => {
    const y = (from[1] + to[1]) / 2;
    return cubic(from, [from[0], y], [to[0], y], to);
};
const acrossCurve = (from: Point, to: Point): Point[] => {
    const x = (from[0] + to[0]) / 2;
    return cubic(from, [x, from[1]], [x, to[1]], to);
};
const straight = (from: Point, to: Point): Point[] => Array.from({ length: 101 }, (_, i): Point => [from[0] + ((to[0] - from[0]) * i) / 100, from[1] + ((to[1] - from[1]) * i) / 100]);

function distanceToSegment([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
    const [dx, dy] = [bx - ax, by - ay];
    const size = dx * dx + dy * dy;
    const t = size === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / size));
    return Math.hypot(ax + dx * t - x, ay + dy * t - y);
}

// 描いた線と、今の形の点の列の間のいちばん大きいずれ (互いに相手の折れ線までの距離の最大)
function farthest(line: Line, expected: Point[]): number {
    const far = (from: Point[], to: Point[]) => Math.max(...from.map((point) => Math.min(...to.slice(1).map((next, index) => distanceToSegment(point, to[index]!, next)))));
    return Math.max(far(line.points, expected), far(expected, line.points));
}

const numbersOf = (d: string): number[] => (d.match(/-?[0-9]+(?:\.[0-9]+)?(?:e-?[0-9]+)?/g) ?? []).map(Number);

function expectSameNumbers(actual: string, expected: number[], what: string): void {
    const numbers = numbersOf(actual);
    const same = numbers.length === expected.length && numbers.every((value, index) => Math.abs(value - expected[index]!) <= 0.05);
    expect(same, `${what}: ${actual} が ${expected.map((value) => value.toFixed(2)).join(' ')} と同じ`).toBe(true);
}

// 集約点の位置と、集約点から行き先への 1 本の、今の形 (design.md 8.3、8.4、8.6)
function expectAggregateAsBefore(drawn: Drawn, whole: Direction, inner: Direction): void {
    const frame = frameOf(drawn, '開発チーム');
    const target = nodeOf(drawn, '検証');
    const sources = sourceLines(drawn).map((line) => nodeOf(drawn, line.source));
    const [px, py] = pointOf(drawn);
    const middle = (values: number[]): number => (Math.min(...values) + Math.max(...values)) / 2;
    // 向きが同じなら共通の親 (実装) の列、違えば元の項目の線の出る所の真ん中
    const column = whole === inner ? centerX(nodeOf(drawn, '実装')) : middle(sources.map(centerX));
    const expected: Point = inner === 'LR' ? [frame.right - POINT_FROM_FRAME, middle(sources.map((node) => node.bottom + node.underline / 2))] : [column, frame.bottom - POINT_FROM_FRAME];
    expect(Math.hypot(px - expected[0], py - expected[1]), `集約点 ${fmt([px, py])} は今の位置 ${fmt(expected)}`).toBeLessThanOrEqual(0.05);
    const route = only(
        drawn.lines.filter((line) => line.kind === 'aggregate'),
        '集約点から行き先への 1 本',
    );
    const r = ROUTE_RADIUS;
    if (whole === inner) {
        const x = centerX(target);
        const end = target.top - ARROW_GAP;
        expectSameNumbers(route.d, [px, py, px, (py + end) / 2, x, (py + end) / 2, x, end], '集約点から行き先への 1 本');
    } else if (whole === 'TB') {
        const y = frame.bottom + GUTTER.TB;
        const x = centerX(target);
        const end = target.top - ARROW_GAP;
        expectSameNumbers(route.d, [px, py, px, y - r, px, y, px - r, y, x + r, y, x, y, x, y + r, x, end], '集約点から行き先への 1 本');
    } else {
        const x = frame.right + GUTTER.LR;
        const y = target.bottom;
        expectSameNumbers(route.d, [px, py, x - r, py, x, py, x, py - r, x, y + r, x, y, x + r, y, target.left, y], '集約点から行き先への 1 本');
    }
    expect(route.marker, '集約点から行き先への 1 本に矢じりがある').toBeTruthy();
}

// ×N に重なるもの (線は自分の線と下線を含む)
function badgeOverlaps(drawn: Drawn, badge: Badge): string[] {
    const { box } = badge;
    const found: string[] = [];
    for (const line of drawn.lines) if (line.points.some((point) => insideBox(box, point, 0))) found.push(`線 ${line.name}${line.key === badge.key ? ' (自分の線)' : ''}`);
    for (const node of drawn.nodes)
        if (Math.min(box.right, node.right) - Math.max(box.left, node.left) > 3 * INSET && node.bottom > box.top + 3 * INSET && node.bottom < box.bottom - 3 * INSET) found.push(`下線 ${node.label}`);
    for (const text of drawn.texts) if (boxesMeet(box, text)) found.push(`文字 ${text.label}`);
    for (const fold of drawn.folds) if (distanceToBox(box, [fold.x, fold.y]) < fold.reach - TOL) found.push(`開閉の丸 ${fold.label}`);
    for (const label of drawn.frameLabels) if (boxesMeet(box, label)) found.push(`枠のラベル ${label.label}`);
    for (const other of drawn.badges) if (other !== badge && boxesMeet(box, other.box)) found.push(`×N ${other.key}`);
    return found;
}

// ×N のふだんの候補に、空いていて自分の線がいちばん近い所がないときの、細かい候補: 線を FINE_STEPS に分けた点の上と下で、線からの間隔が FINE_GAPS
const FINE_STEPS = 24;
const FINE_GAPS = [BADGE_LINE_GAP, 1.5];
// 細かい候補との差の上限。急な線では、線を点に分ける位置の違いで高さが 1 近く変わる
const FINE_TOL = 1;

// 線の長さの比の点の、線の上と下に置いた ×N の箱
function besideLine(line: Line, { left, right, top, bottom }: Box, ratio: number, gap: number): Box[] {
    const [width, height] = [right - left, bottom - top];
    const x = line.points[Math.round((line.points.length - 1) * ratio)]![0];
    const ys = line.points.filter(([px]) => px >= x - width / 2 && px <= x + width / 2).map(([, y]) => y);
    const [above, below] = [Math.min(...ys) - gap, Math.max(...ys) + gap];
    return [
        { left: x - width / 2, right: x + width / 2, top: above - height, bottom: above },
        { left: x - width / 2, right: x + width / 2, top: below, bottom: below + height },
    ];
}

// 左から右の線の ×N の、design.md 7.6 の 3 の候補 (両端の中点の 4 上、線の長さの 1/2、1/3、2/3 の点の上と下) のどれかにあるか。
// 空いていて自分の線がいちばん近い候補がそこにないときだけ、細かい候補のうち、重なりがどの候補よりも多くない所にあってよい。
function onLrCandidate(drawn: Drawn, line: Line, badge: Badge): boolean {
    if (badge.anchor !== 'middle') return false;
    const [start, end] = [line.points[0]!, line.points[line.points.length - 1]!];
    const { box } = badge;
    const near = (a: Box, b: Box, tolerance = TOL) => Math.abs(a.left - b.left) <= tolerance && Math.abs(a.top - b.top) <= tolerance;
    const [dx, dy] = [(start[0] + end[0]) / 2 - badge.x, (start[1] + end[1]) / 2 - BADGE_LINE_GAP - badge.y];
    const usual: Box[] = [
        { left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy },
        ...[1 / 2, 1 / 3, 2 / 3].flatMap((ratio) => besideLine(line, box, ratio, BADGE_LINE_GAP)),
    ];
    // 重なるものの数。置くときの決まりと同じく、縦横とも INSET より深い重なりを数える。自分の線と下線は数えない
    const meet = (a: Box, b: Box): boolean => Math.min(a.right, b.right) - Math.max(a.left, b.left) > INSET && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > INSET;
    const others = drawn.badges.filter((item) => item !== badge).map((item) => item.box);
    const folds = drawn.folds.map(({ x, y, reach }): Box => ({ left: x - reach, right: x + reach, top: y - reach, bottom: y + reach }));
    const hits = (at: Box): number =>
        [...drawn.texts, ...drawn.frameLabels, ...others, ...folds].filter((item) => meet(at, item)).length +
        drawn.lines.filter((item) => item !== line && item.points.some((point) => insideBox(at, point, INSET))).length;
    const fine = FINE_GAPS.flatMap((gap) => Array.from({ length: FINE_STEPS - 1 }, (_, index) => besideLine(line, box, (index + 1) / FINE_STEPS, gap)).flat());
    // どの線の数かが見て分かるように、自分の線がいちばん近い空いた所があれば、そこにある。
    // 近さが並ぶ所は、線を点に分ける位置の違いでどちらにもなるので、はっきり近い所だけを「空いた所がある」と数える
    const distanceTo = (item: Line, at: Box): number => Math.min(...item.points.map(([x, y]) => Math.hypot(x - centerX(at), y - centerY(at))));
    const ownNearest = (at: Box, margin: number): boolean => drawn.lines.every((item) => item === line || distanceTo(item, at) > distanceTo(line, at) + margin);
    const clearIn = (candidates: Box[]): boolean => candidates.some((candidate) => hits(candidate) === 0 && ownNearest(candidate, TOL));
    const own = ownNearest(box, -TOL);
    // 開閉の丸を、置くときは線の太さを含めて避けるので、ふだんの候補は余裕を持って空いているものだけを数える
    const grown = ({ left, right, top, bottom }: Box): Box => ({ left: left - FINE_TOL, right: right + FINE_TOL, top: top - FINE_TOL, bottom: bottom + FINE_TOL });
    const usualClear = clearIn(usual.filter((candidate) => hits(grown(candidate)) === 0));
    if (usual.some((candidate) => near(box, candidate))) return !usualClear || own;
    const least = Math.min(...usual.map(hits));
    return !usualClear && (hits(box) < least || (hits(box) === least && own)) && fine.some((candidate) => near(box, candidate, FINE_TOL)) && (own || !clearIn(fine));
}

// 集約点への線 (矢じりのない join の線で、集約点で終わるもの) が、下線の右の端からの曲線 1 本で、×N が今の候補の所にある
function expectLrAggregateAsBefore(drawn: Drawn): { lines: number; badges: number } {
    const lines = sourceLines(drawn).filter((line) => !line.marker);
    const off: string[] = [];
    let badges = 0;
    for (const line of lines) {
        const end = line.points[line.points.length - 1]!;
        const point = drawn.points.find(([x, y]) => Math.hypot(x - end[0], y - end[1]) <= TOL);
        const source = nodeOf(drawn, line.source);
        if (!point) {
            off.push(`${line.name}: 集約点で終わらない ${fmt(end)}`);
            continue;
        }
        const distance = farthest(line, acrossCurve([source.right, source.bottom], point));
        if (distance > TOL) off.push(`${line.name}: 曲線 1 本から ${distance.toFixed(2)} ずれる`);
        for (const badge of drawn.badges.filter((item) => item.key === line.key)) {
            badges += 1;
            if (!onLrCandidate(drawn, line, badge)) off.push(`${line.name} の ${badge.text}: 候補の所にない (${fmt([badge.box.left, badge.box.top])})`);
        }
    }
    expect(off, '今の形と違う線と ×N').toEqual([]);
    return { lines: lines.length, badges };
}

test.beforeEach(async ({ page }) => openBlank(page));

test.describe('全体 TB・枠 LR: 元の項目から集約点への線がノードの文字を通らない @frames', () => {
    for (const state of [...TB_STATES, ...C7_STATES]) {
        test(`@frames ${state.name}: (a) 元の項目から集約点への線が、どのノードの文字の矩形にも入らない`, async ({ page }) => {
            const drawn = await draw(page, state);
            expect(sourceLines(drawn).length, '元の項目から集約点への線が 2 本以上').toBeGreaterThanOrEqual(2);
            expect(nodeHits(drawn, sourceLines(drawn))).toEqual([]);
        });

        test(`@frames ${state.name}: (b) 同じ線が、どのノードの下線にも、どの枠の辺にも沿わない`, async ({ page }) => {
            const drawn = await draw(page, state);
            const along = sourceLines(drawn).flatMap((line) => [
                ...drawn.nodes.flatMap((node) => {
                    const length = alongUnderline(line, node);
                    return length >= UNDERLINE_ALONG_MIN ? [`${line.source} → 集約点 が ${node.label} の下線に ${length}`] : [];
                }),
                ...drawn.frames.flatMap((frame) => {
                    const length = longestAlongFrame(line, frame);
                    return length >= FRAME_ALONG_MIN ? [`${line.source} → 集約点 が ${frame.label} の枠の辺に ${length}`] : [];
                }),
            ]);
            expect(along, `下線から縦に ${UNDERLINE_ALONG_TOL} 以内を ${UNDERLINE_ALONG_MIN} 以上、枠の辺から ${TOL} 以内を ${FRAME_ALONG_MIN} 以上走る線`).toEqual([]);
        });
    }

    for (const state of TB_STATES) {
        test(`@frames ${state.name}: (c) 同じ線が、元の項目の下線の右の端から出て集約点で終わり、矢じりを持たない`, async ({ page }) => {
            const drawn = await draw(page, state);
            const point = pointOf(drawn);
            for (const line of sourceLines(drawn)) {
                const node = nodeOf(drawn, line.source);
                const [start, end] = [line.points[0]!, line.points[line.points.length - 1]!];
                expect(Math.hypot(start[0] - node.right, start[1] - node.bottom), `始点 ${fmt(start)} は ${line.source} の下線の右の端`).toBeLessThanOrEqual(TOL);
                expect(line.points[Math.round(2 / STEP)]![0], `${line.source} から右へ出る`).toBeGreaterThan(start[0]);
                expect(Math.hypot(end[0] - point[0], end[1] - point[1]), `終点 ${fmt(end)} は集約点 ${fmt(point)}`).toBeLessThanOrEqual(TOL);
                expect(line.marker, `${line.source} → 集約点 の矢じり`).toBeNull();
            }
        });
    }

    test('@frames t4-source-b の開いた直後 (4-3): (o) フロント → 集約点 は 検索API の横の範囲の全部で、その文字より上、枠の上の辺より下を通る', async ({ page }) => {
        await render(page, T4_SOURCE_B, null);
        const drawn = await read(page);
        const line = sourceLineOf(drawn, FRONT);
        const over = nodeOf(drawn, '検索API');
        const frame = frameOf(drawn, '開発チーム');
        expect(over.left, '検索API は フロント より右にいる').toBeGreaterThan(nodeOf(drawn, FRONT).right);
        const part = line.points.filter(([x]) => x > over.left && x < over.right);
        expect(Math.min(...part.map(([x]) => x)), `検索API の左の端 (${over.left}) まで渡る`).toBeLessThanOrEqual(over.left + 2 * STEP);
        expect(Math.max(...part.map(([x]) => x)), `検索API の右の端 (${over.right}) まで渡る`).toBeGreaterThanOrEqual(over.right - 2 * STEP);
        const outside = part.filter(([, y]) => !(y < over.top && y > frame.top + TOL));
        expect(outside.length, `検索API の上の辺 (${over.top}) と枠の上の辺 (${frame.top}) の間の外の点 (${outside.slice(0, 3).map(fmt).join('、')})`).toBe(0);
    });
});

test.describe('閉じた元の項目の ×N が線から離れて丸のそばにある @frames', () => {
    for (const state of BADGE_STATES) {
        test(`@frames ${state.name}: (n1) ×N が自分の丸のすぐそば (丸の縁から ${BADGE_NEAR_MAX} まで) にある`, async ({ page }) => {
            const drawn = await draw(page, state);
            for (const label of state.fold) {
                const badge = badgeOf(drawn, label);
                const fold = foldOf(drawn, label);
                const distance = distanceToBox(badge.box, [fold.x, fold.y]) - fold.reach;
                expect(distance, `${label} の丸 ${fmt([fold.x, fold.y])} の縁から ×N (左上 ${fmt([badge.box.left, badge.box.top])}) まで`).toBeLessThanOrEqual(BADGE_NEAR_MAX);
            }
        });

        test(`@frames ${state.name}: (n2) ×N がどの線 (自分の線と下線を含む)、文字、丸、枠のラベル、ほかの ×N とも重ならない`, async ({ page }) => {
            const drawn = await draw(page, state);
            const overlaps = state.fold.flatMap((label) => badgeOverlaps(drawn, badgeOf(drawn, label)).map((what) => `${label} の ×N と ${what}`));
            expect(overlaps).toEqual([]);
        });
    }

    test('@frames t4-source-b の開いた直後 (4-3): (n3) フロント の ×2 は丸の右で、線の上側にある', async ({ page }) => {
        await render(page, T4_SOURCE_B, null);
        const drawn = await read(page);
        const { box } = badgeOf(drawn, FRONT);
        const fold = foldOf(drawn, FRONT);
        expect(box.left, `×2 の左の端は丸の右の縁 (${fold.x + fold.reach}) より右`).toBeGreaterThanOrEqual(fold.x + fold.reach - 1);
        const under = sourceLineOf(drawn, FRONT).points.filter(([x]) => x >= box.left && x <= box.right);
        expect(under.length, '×2 の横の範囲に自分の線がある').toBeGreaterThan(0);
        expect(Math.min(...under.map(([, y]) => y)), `自分の線は ×2 の下の端 (${box.bottom}) より下`).toBeGreaterThanOrEqual(box.bottom);
    });

    for (const state of [T4_SOURCE_C_BOTH, ALL_TB_BOTH]) {
        test(`@frames ${state.name}: (n3) フロント の ×2 は丸の左、バック の ×2 は丸の右 (集約点へ寄る線から離れた側) にある`, async ({ page }) => {
            const drawn = await draw(page, state);
            const [front, back] = [foldOf(drawn, FRONT), foldOf(drawn, BACK)];
            expect(front.x, 'フロント は バック の左に並ぶ').toBeLessThan(back.x);
            const [frontBox, backBox] = [badgeOf(drawn, FRONT).box, badgeOf(drawn, BACK).box];
            expect(frontBox.right, `フロント の ×2 の右の端は丸の左の縁 (${front.x - front.reach}) より左`).toBeLessThanOrEqual(front.x - front.reach + 1);
            expect(backBox.left, `バック の ×2 の左の端は丸の右の縁 (${back.x + back.reach}) より右`).toBeGreaterThanOrEqual(back.x + back.reach - 1);
        });
    }

    // 案の絵がない形。丸の外側 (ほかの元の項目と反対側) で右寄りを既定にした
    test('@frames t4-source-b の 2 つとも閉じた状態: (n3) フロント の ×2 は丸の右上、バック の ×2 は丸の右下にある', async ({ page }) => {
        const drawn = await draw(page, T4_SOURCE_B_BOTH);
        const [front, back] = [foldOf(drawn, FRONT), foldOf(drawn, BACK)];
        expect(front.y, 'フロント は バック の上に並ぶ').toBeLessThan(back.y);
        const [frontBox, backBox] = [badgeOf(drawn, FRONT).box, badgeOf(drawn, BACK).box];
        expect(centerY(frontBox), `フロント の ×2 の中央は丸の中心 (${front.y}) より上`).toBeLessThan(front.y);
        expect(centerX(frontBox), `フロント の ×2 の中央は丸の中心 (${front.x}) より右`).toBeGreaterThan(front.x);
        expect(centerY(backBox), `バック の ×2 の中央は丸の中心 (${back.y}) より下`).toBeGreaterThan(back.y);
        expect(centerX(backBox), `バック の ×2 の中央は丸の中心 (${back.x}) より右`).toBeGreaterThan(back.x);
    });
});

test.describe('集約点と行き先への 1 本、ほかの線は今と同じ @frames', () => {
    for (const state of [...TB_STATES, ...LR_STATES, ...ALL_TB_STATES]) {
        test(`@frames ${state.name}: (s) 集約点と、集約点から行き先への 1 本と、×N の付く線は今と同じ`, async ({ page }) => {
            const drawn = await draw(page, state);
            expectAggregateAsBefore(drawn, LR_STATES.includes(state) ? 'LR' : 'TB', TB_STATES.includes(state) ? 'LR' : 'TB');
            const labeled = drawn.badges.map((badge) => `${only(drawn.lines.filter((line) => line.key === badge.key), badge.key).source} ${badge.text}`).sort();
            const expected = BADGE_STATES.includes(state) ? state.fold.map((label) => `${label} ×2`).sort() : [];
            expect(labeled, '×N が付くのは、線がまとまった閉じた元の項目だけ').toEqual(expected);
        });
    }

    // 上から下の枠の中で、見出しから出る線が子の文字を避けて縦に通る所。左右のノードの真ん中か、左にノードがなければ右のノードの 8 左。書かない線は曲線 1 本
    type Passage = { left?: string; right: string };
    const PASSAGES: Array<[State, Record<string, Passage>]> = [
        [LR_STATES[0]!, { [FRONT]: { left: '検索API', right: '登録API' } }],
        [LR_STATES[1]!, {}],
        [LR_STATES[2]!, { [BACK]: { left: '一覧画面', right: '登録画面' } }],
        [LR_STATES[3]!, {}],
        [LR_STATES[4]!, { [FRONT]: { left: '登録画面', right: '検索API' }, [BACK]: { left: '登録画面', right: '検索API' } }],
        [LR_STATES[5]!, { [FRONT]: { left: '検索API', right: '登録API' }, [BACK]: { left: '検索API', right: '登録API' } }],
        [LR_STATES[6]!, { [FRONT]: { left: '一覧画面', right: '登録画面' }, [BACK]: { left: '一覧画面', right: '登録画面' } }],
        [LR_STATES[7]!, {}],
        [ALL_TB_STATES[0]!, { [FRONT]: { right: '検索API' } }],
        [ALL_TB_STATES[1]!, {}],
        [ALL_TB_STATES[2]!, { [BACK]: { left: '一覧画面', right: '登録画面' } }],
        [ALL_TB_STATES[3]!, {}],
    ];
    for (const [state, passages] of PASSAGES) {
        test(`@frames ${state.name}: (t) 元の項目から集約点への線の形は今と同じで、どのノードの文字の矩形にも入らない`, async ({ page }) => {
            const drawn = await draw(page, state);
            const point = pointOf(drawn);
            for (const line of sourceLines(drawn)) {
                const node = nodeOf(drawn, line.source);
                const start: Point = [centerX(node), node.bottom + (drawn.folds.some((fold) => fold.label === line.source) ? FOLD_EXIT : 0)];
                const passage = passages[line.source];
                let expected = downCurve(start, point);
                if (passage) {
                    const right = nodeOf(drawn, passage.right);
                    const x = passage.left === undefined ? right.left - AVOID_MARGIN : (nodeOf(drawn, passage.left).right + right.left) / 2;
                    expected = [...downCurve(start, [x, right.top]), ...straight([x, right.top], [x, right.bottom]), ...downCurve([x, right.bottom], point)];
                }
                expect(farthest(line, expected), `${line.source} → 集約点 の今の形からのずれ`).toBeLessThanOrEqual(TOL);
            }
            expect(nodeHits(drawn, sourceLines(drawn))).toEqual([]);
        });
    }
});

// 描いた線、枠、×N、集約点の座標 (比べるため)
async function shapeOf(page: Page): Promise<Record<string, number[]>> {
    const drawn = await read(page);
    return Object.fromEntries(
        [
            ...drawn.lines.map((line): [string, number[]] => [`線 ${line.kind} ${line.name}`, numbersOf(line.d)]),
            ...drawn.frames.map((frame): [string, number[]] => [`枠 ${frame.label}`, [frame.left, frame.top, frame.right, frame.bottom]]),
            ...drawn.badges.map((badge): [string, number[]] => [`×N ${badge.key} ${badge.anchor}`, [badge.x, badge.y]]),
            ...drawn.points.map((point): [string, number[]] => ['集約点', point]),
        ].map(([name, numbers]) => [name, numbers.map((value) => Math.round(value * 20) / 20)]),
    );
}

// 開閉の丸を押し、線と ×N の形が STILL_MS の間変わらなくなるまで待つ
async function pressFold(page: Page, label: string): Promise<void> {
    const center = await page.evaluate((label) => {
        const view = (window as any).__d.view;
        const { id } = view.nodes.find((node: any) => node.refText === label);
        const rect = document.querySelector(`#a circle.mdag-fold[data-id="${id}"]`)!.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }, label);
    const signature = () =>
        page.evaluate(() => [...document.querySelectorAll('#a path.mdag-edge, #a text.mdag-edge-badge')].map((item) => `${item.getAttribute('d')} ${item.getAttribute('x')} ${item.getAttribute('y')} ${item.textContent}`).join('\n'));
    const before = await signature();
    await page.mouse.click(center.x, center.y);
    await expect.poll(signature, { message: `${label} の丸を押すと図が変わる` }).not.toBe(before);
    await page.evaluate(
        (still) =>
            new Promise<void>((done) => {
                const now = () => [...document.querySelectorAll('#a path.mdag-edge, #a text.mdag-edge-badge')].map((item) => `${item.getAttribute('d')} ${item.getAttribute('x')} ${item.getAttribute('y')}`).join('\n');
                let last = now();
                let since = performance.now();
                const step = (time: number): void => {
                    const next = now();
                    if (next !== last) [last, since] = [next, time];
                    if (time - since >= still) done();
                    else requestAnimationFrame(step);
                };
                requestAnimationFrame(step);
            }),
        STILL_MS,
    );
}

test.describe('開いて閉じて戻したら元と同じ形になる @frames', () => {
    for (const [title, source] of [
        ['t4-source-b', T4_SOURCE_B],
        ['t4-source-c', T4_SOURCE_C],
        ['全体も枠も TB の t4-source', T4_SOURCE_TB],
    ] as const) {
        test(`@frames ${title}: (r) 開閉の丸を押して動き終えた形は動きなしで描いた形と同じで、戻すと元と同じ形になる`, async ({ page }) => {
            const still = new Map<string, Record<string, number[]>>();
            for (const fold of ALL_FOLDS) {
                await render(page, source, { fold, candidates: [FRONT, BACK] });
                still.set(fold.join(), await shapeOf(page));
            }
            await render(page, source, null, true);
            expect(await shapeOf(page), '開いた直後 (フロント だけ閉じた状態)').toEqual(still.get(FRONT));
            await pressFold(page, FRONT);
            expect(await shapeOf(page), 'フロント を開いたあと').toEqual(still.get(''));
            await pressFold(page, FRONT);
            expect(await shapeOf(page), 'フロント を閉じて戻したあと').toEqual(still.get(FRONT));
            await pressFold(page, BACK);
            expect(await shapeOf(page), 'バック も閉じたあと').toEqual(still.get(`${FRONT},${BACK}`));
            await pressFold(page, BACK);
            expect(await shapeOf(page), 'バック を開いて戻したあと').toEqual(still.get(FRONT));
        });
    }
});

test.describe('線がどれも左から右の図の集約は今と同じ @frames', () => {
    for (const state of statesOf('全体も枠も LR の図', T4_SOURCE_LR, ALL_FOLDS)) {
        test(`@frames ${state.name}: (l) 集約点への線は曲線 1 本のままで、×N は design.md 7.6 の 3 の候補の所にある`, async ({ page }) => {
            const drawn = await draw(page, state);
            const counted = expectLrAggregateAsBefore(drawn);
            expect(counted.lines, '集約点への線').toBeGreaterThanOrEqual(2);
            expect(counted.badges, '×N').toBe(state.fold.length);
        });
    }

    test('@frames direction を書かない large-project.md: (l) 集約点への線は曲線 1 本のままで、×N は design.md 7.6 の 3 の候補の所にある', async ({ page }) => {
        await render(page, LARGE_PROJECT, null);
        const drawn = await read(page);
        const counted = expectLrAggregateAsBefore(drawn);
        expect(counted.lines, '集約点への線').toBeGreaterThan(0);
        expect(counted.badges, '集約点への線の ×N').toBeGreaterThan(0);
    });
});

// 文字の大きさを、描いたときの図の倍率に合わせて丸めて答えるブラウザ (webkit) がある。×N の置き場は図の座標で決まり、倍率では変わらない
test.describe('×N の置き場は、描いたときの倍率で変わらない @frames', () => {
    for (const [title, source] of [
        ['t4-source-b', T4_SOURCE_B],
        ['t4-source-c', T4_SOURCE_C],
        ['全体も枠も TB の t4-source', T4_SOURCE_TB],
        ['全体も枠も LR の図', T4_SOURCE_LR],
    ] as const) {
        test(`@frames ${title}: 倍率を変えて描き直しても、元の項目を 2 つとも閉じた ×N の位置が同じ`, async ({ page }) => {
            await render(page, source, { fold: [], candidates: [FRONT, BACK] });
            const shapes: Array<[number, Record<string, number[]>]> = [];
            for (const k of [1, 0.31, 0.47, 0.77, 1.23, 1.9]) {
                await page.evaluate(
                    async ({ k, labels }) => {
                        const settle = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
                        const { view } = (window as any).__d;
                        const ids = labels.map((label) => view.nodes.find((node: any) => node.refText === label).id);
                        view.setFolded([]);
                        view.setTransform({ x: 40, y: 40, k });
                        await settle();
                        view.setFolded(ids);
                        await settle();
                    },
                    { k, labels: [FRONT, BACK] },
                );
                shapes.push([k, await shapeOf(page)]);
            }
            const [[, first]] = shapes as [[number, Record<string, number[]>]];
            expect(Object.keys(first).filter((name) => name.startsWith('×N')), '×N が 2 つ出ている').toHaveLength(2);
            for (const [k, shape] of shapes) expect(shape, `倍率 ${k}`).toEqual(first);
        });
    }
});
