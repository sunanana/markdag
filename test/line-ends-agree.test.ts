// 線の端の場所の決まり (題の高さ、上の辺からの空き、開閉の丸の下げ幅) は、配置の側と描く側の両方が数を持つ。
// 片方だけが変わると、引いている途中の線と、離したあとの線がずれ、線が丸から外れる。配置が返した道筋の端と、描く側が置く場所を比べる。
// 頁は偽物で字の矩形がないので、題の場所は手で決める。
// 端の場所のほかにも両方が持つ数があるので、ソースに書いた値も突き合わせる
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildModel, parseDocument } from '../src/index';
import type * as Measured from '../src/view/measured';
import { MarkdagView, type LayoutSnapshot } from '../src/view/view';
import { FakeElement, fragment, openFakeFrames, openFakePage, text } from './search-dom';

const given = vi.hoisted(() => ({ titles: new Map<number, { middle: number; right: number; open: boolean }>() }));
vi.mock('../src/view/measured', async (original) => ({ ...(await original<typeof Measured>()), measureTitles: () => new Map(given.titles) }));

let views: MarkdagView[];
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    openFakePage(() => fragment(text('名前')));
    vi.stubGlobal('getComputedStyle', () => ({ font: '' }));
    views = [];
});
afterEach(() => {
    for (const view of views) view.destroy();
    given.titles.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// 1 計画、2 設計、3 画面、4 実装、5 契約 (ツリーの線と矢印の両方が入る)、6 公開 (最上位なので、矢印が入るとツリーの線は消える)。
// 高さの差が小さい矢印は、行き先の高さのほうを合わせてまっすぐにするので、先に並ぶ実装のぶん、設計から離れた公開への矢印を見る
const source = (direction: 'LR' | 'TB'): string =>
    ['---', 'markdag:', `    direction: ${direction}`, '    relations:', '        depends:', '            - 設計 --> 実装', '            - 設計 --> 契約', '            - 設計 --> 公開', '---', '# 計画', '## 設計', '- 画面', '## 実装', '- 契約', '## 公開', '- 告知', '- 監視', '- 移行', '- 試験'].join('\n');
const DESIGN = 2;
const TARGETS = [['ツリーの線の入らないノード', 6], ['ツリーの線も入るノード', 5]] as const;
const TITLES = [['測っていない題', null], ['題だけのノード', { middle: 13, right: 40, open: false }], ['詳細を開いたノード', { middle: 13, right: 3, open: true }]] as const;

function draw(direction: 'LR' | 'TB', id: number, title: (typeof TITLES)[number][1]) {
    if (title) given.titles.set(id, title);
    const frames = openFakeFrames();
    const root = new FakeElement('DIV', 'markdag');
    const snapshots: LayoutSnapshot[] = [];
    const view = new MarkdagView(root as unknown as HTMLElement, { onLayout: (snapshot) => void snapshots.push(snapshot) });
    views.push(view);
    view.setOptions({ animate: false });
    const parsed = parseDocument(source(direction));
    view.setDocument(parsed, buildModel(parsed.nodes, parsed.frontmatter, source(direction)), false);
    frames.advance(50);
    const pointsOf = (from: number, to: number) => snapshots.at(-1)?.edges.find(({ edge }) => edge.source === from && edge.target === to)?.points ?? [];
    return { view, root, pointsOf };
}

for (const direction of ['LR', 'TB'] as const) {
    describe(`${direction}: 引いている途中の線を重ねると、離したあとの矢印と同じ点に入る`, () => {
        for (const [who, id] of TARGETS) {
            test.each(TITLES)(`${who}: %s`, (_, title) => {
                const { view, pointsOf } = draw(direction, id, title);
                const { x, y, k } = view.getTransform();
                const draft = view.linkDraft([DESIGN], { node: id });
                const end = pointsOf(DESIGN, id).at(-1);
                expect(end).toBeDefined();
                expect(((draft?.end.x ?? Number.NaN) - x) / k).toBeCloseTo(end?.[0] ?? Number.NaN, 6);
                expect(((draft?.end.y ?? Number.NaN) - y) / k).toBeCloseTo(end?.[1] ?? Number.NaN, 6);
            });
        }
    });

    test.each(TITLES)(`${direction}: 子への線は、開閉の丸の${direction === 'LR' ? '中心' : '下の端'} から始まる (%s)`, (_, title) => {
        const { root, pointsOf } = draw(direction, DESIGN, title);
        const fold = root.querySelectorAll('.mdag-fold').find(({ dataset }) => dataset.id === String(DESIGN));
        const start = pointsOf(DESIGN, 3)[0];
        expect(start).toBeDefined();
        expect(Number(fold?.getAttribute('cx'))).toBeCloseTo(start?.[0] ?? Number.NaN, 6);
        const below = direction === 'TB' ? Number(fold?.getAttribute('r')) : 0;
        expect(Number(fold?.getAttribute('cy')) + below).toBeCloseTo(start?.[1] ?? Number.NaN, 6);
    });
}

describe('配置の側と描く側の両方に書いた数が同じ', () => {
    const sourceOf = (path: string): string => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
    const rust = ['routing/numbers.rs', 'ranges.rs', 'frames.rs'].map((name) => sourceOf(`crates/markdag-core/src/layout/${name}`)).join('\n');
    const numberIn = (source: string, pattern: string): number => Number(new RegExp(pattern).exec(source)?.[1]);
    const ofRust = (name: string): number => numberIn(rust, `const ${name}: f64 = ([\\d.]+);`);
    const ofScript = (path: string, name: string): number => numberIn(sourceOf(path), `const ${name} = ([\\d.]+);`);

    test.each([
        ['題の 1 行目の真ん中', 'TITLE_MIDDLE', 'src/view/view.ts', 'TITLE_MIDDLE'],
        ['題の高さから矢印を上げる量', 'OPEN_ARROW_LIFT', 'src/view/view.ts', 'OPEN_ARROW_LIFT'],
        ['矢じりの先と相手の間', 'ARROW_ABOVE', 'src/view/view.ts', 'ARROW_GAP'],
        ['矢じりの先と相手の間 (途中の線)', 'ARROW_ABOVE', 'src/view/edges/draft.ts', 'ARROW_GAP'],
        ['開閉の丸の半径', 'FOLD_RADIUS', 'src/view/view.ts', 'FOLD_RADIUS'],
        ['開閉の丸を下げる割合', 'FOLD_HANG', 'src/view/view.ts', 'FOLD_HANG'],
        ['枠のラベルの左端', 'LABEL_INSET', 'src/view/view.ts', 'FRAME_LABEL_INSET'],
        ['枠のラベルの高さ', 'LABEL_HEIGHT', 'src/view/frames.ts', 'LABEL_HEIGHT'],
        ['縦の図で 2 本を分ける幅', 'PORT_SHIFT', 'src/view/edges/draft.ts', 'BELOW_ASIDE'],
        ['ノードの端から残す幅', 'PORT_EDGE', 'src/view/edges/draft.ts', 'EDGE_KEPT'],
        ['兄弟の下で曲がる所', 'GAP_DROP', 'src/view/edges/draft.ts', 'GAP_DROP'],
        ['矢じりをノードの中へ入れる長さ', 'INTO_NODE', 'src/view/edges/draft.ts', 'INTO_NODE'],
        ['出口からのまっすぐ', 'EXIT_RUN', 'src/view/edges/polyline.ts', 'LEAVE_STRAIGHT'],
    ])('%s', (_, rustName, path, scriptName) => {
        expect(ofRust(rustName)).toBeGreaterThan(0);
        expect(ofScript(path, scriptName)).toBe(ofRust(rustName));
    });

    test('矢じりの手前のまっすぐと、ノードのまわりの空き', () => {
        const runs = /const ARROW_RUNS: \[f64; 2\] = \[([\d.]+), ([\d.]+)\];/.exec(rust);
        expect(['ENTER_STRAIGHT', 'ENTER_STRAIGHT_MIN'].map((name) => ofScript('src/view/edges/polyline.ts', name))).toEqual(runs?.slice(1).map(Number));
        const clear = /const CLEAR = \{ side: (\d+), above: (\d+), below: (\d+) \};/.exec(sourceOf('src/view/edges/draft.ts'));
        expect(clear?.slice(1).map(Number)).toEqual(['NODE_SIDE', 'NODE_ABOVE', 'NODE_BELOW'].map(ofRust));
    });
});
