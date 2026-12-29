// 詳細を開いたノードの、題の高さに引く線を確かめる。
// 期待は要件から導く: 出る線は、題の右端から 14px あけて始め、題の右端からノードの右端までを、下線と同じ色と太さで引く。箱の下には引かない。
// 何も出ないノードでは引かない。縦の図で下から線が出るノードは、箱の下の下線のまま。
// 頁は偽物で字の矩形がないので、題の場所は手で決める
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildModel, parseDocument } from '../src/index';
import type { Rect } from '../src/layout/layout';
import type * as Measured from '../src/view/measured';
import { MarkdagView } from '../src/view/view';
import { cornersIn } from './edge-parts-common';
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

// 1 計画、2 設計 (子と矢印が出る)、3 画面、4 実装 (何も出ない)、5 公開 (矢印だけが出る)
const source = (direction: 'LR' | 'TB'): string => ['---', 'markdag:', `    direction: ${direction}`, '    relations:', '        depends:', '            - 設計 --> 実装', '            - 公開 --> 実装', '---', '# 計画', '## 設計', '- 画面', '## 実装', '## 公開'].join('\n');
const TITLE = { middle: 8, right: 3, open: true };

function draw(direction: 'LR' | 'TB', opened: readonly number[]) {
    given.titles.clear();
    for (const id of opened) given.titles.set(id, TITLE);
    const frames = openFakeFrames();
    const root = new FakeElement('DIV', 'markdag');
    let rects = new Map<number, Rect>();
    const view = new MarkdagView(root as unknown as HTMLElement, { onLayout: (snapshot) => void (rects = snapshot.rects) });
    views.push(view);
    view.setOptions({ animate: false });
    const parsed = parseDocument(source(direction));
    view.setDocument(parsed, buildModel(parsed.nodes, parsed.frontmatter, source(direction)), false);
    frames.advance(50);
    const linesOf = (id: number) =>
        root.querySelectorAll('.mdag-underline').filter(({ dataset }) => dataset.id === String(id)).map((line) => ({
            ends: ['x1', 'x2', 'y1', 'y2'].map((name) => Number(line.getAttribute(name))),
            color: line.style.stroke,
            width: line.style.strokeWidth,
        }));
    const startOf = (key: string) => cornersIn(root.querySelectorAll('.mdag-edge').find(({ dataset }) => dataset.key === key)?.getAttribute('d') ?? '')[0];
    return { linesOf, startOf, rectOf: (id: number) => rects.get(id) as Rect };
}

describe('横の図の、詳細を開いたノード', () => {
    test.each([[2, 'tree:2>3'], [2, 'depends:2>4'], [5, 'depends:5>4']] as const)('%i 番から %s が出る: 題の右端の 14px 先から右端まで、題の高さに、下線と同じ色と太さの線を引き、出る線がそこから始まる', (id, key) => {
        const plain = draw('LR', []).linesOf(id);
        const { linesOf, startOf, rectOf } = draw('LR', [id]);
        const [line, ...more] = linesOf(id);
        const rect = rectOf(id);
        expect(more).toEqual([]);
        expect([line?.color, line?.width]).toEqual([plain[0]?.color, plain[0]?.width]);
        expect(line?.color).toBeTruthy();
        const [left, right, top, bottom] = line?.ends as [number, number, number, number];
        expect([right, top, bottom]).toEqual([rect.x + rect.width, rect.y + TITLE.middle, rect.y + TITLE.middle]);
        // ノードの箱は、矩形の左から 8px 入った所に始まる
        expect(left).toBe(rect.x + 8 + TITLE.right + 14);
        const start = startOf(key) ?? [];
        expect(start[0]).toBeCloseTo(right, 1);
        expect(start[1]).toBeCloseTo(top, 1);
    });

    test('何も出ないノードでは、題の高さにも箱の下にも引かない', () => {
        expect(draw('LR', []).linesOf(4)).toHaveLength(1);
        expect(draw('LR', [4]).linesOf(4)).toEqual([]);
    });
});

test('縦の図で、下から線が出るノードは、詳細を開いても箱の下の下線のまま', () => {
    expect(draw('TB', [2]).linesOf(2)).toEqual(draw('TB', []).linesOf(2));
});
