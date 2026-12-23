// 上から下の図で、兄弟の右の外を下りて横から入る線が、矢じりの根元のまん中へ横向きにつながる (2026-12-24、最後の関門 1/9 の答え b)。
// 前は曲がりの大半が矢じりに隠れ、線が矢じりの上の角へ斜めにつながって見えた。決まり:
//   矢じりの根元 (線の端から矢じりの長さだけ戻った所) で、線の向きは矢じりの軸から 10 度以内、軸からのずれは矢じりの幅の 4 分の 1 以内
//   矢じりの先は、行き先の下線の右の端の外にあり、下線に重ならない
//   通り道と行き先の間が矢じりより狭い図 (行き先が列でいちばん長い見出し) は当てない
// 矢じりの長さと幅は描いた marker の属性から読む。期待は関係で書き、座標は断定しない。先に npm run build
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
const ANGLE_MAX = 10;
const TOL = 0.5;

interface Entry {
    // 矢じりの向き (進む向き)
    toward: '左' | '右' | '上' | '下';
    // 根元での、軸との角度 (度) と、軸からのずれ (矢じりの幅に対する割合)
    angle: number;
    offset: number;
    // 矢じりの先から、行き先の右の端までの間と、行き先の下線からの縦のずれ
    clear: number;
    level: number;
    // 線が行き先の列のどれかの文字に入った点の数
    inside: number;
}

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

interface Shape {
    front?: string;
    back?: string;
    children?: string[];
    boundary?: boolean;
    relations?: string[];
}

// 計画の見本 t3-cross-b と同じ形。要件 → 行き先 (開発チームの 2 番目) が、1 番目の右の外を下りる
const crossing = ({ front = 'フロント', back = 'バック', children = [], boundary = true, relations }: Shape = {}): string =>
    md([
        '---',
        'markdag:',
        '    direction: TB',
        '    relations:',
        '        chain:',
        '            - 要件 --> 設計 --> 実装 --> 公開',
        ...(relations ?? ['        depends:', `            - 要件 --> 実装/${back}`]),
        '    groups:',
        `        design: { label: 設計チーム, boundary: ${boundary}, direction: LR }`,
        `        build: { label: 開発チーム, boundary: ${boundary}, direction: LR }`,
        '---',
        '# 新機能',
        '## 要件',
        '## 設計 %design',
        '### 画面',
        '### API',
        '## 実装 %build',
        `### ${front}`,
        ...children.map((label) => `#### ${label}`),
        `### ${back}`,
        '## 公開',
    ]);

// 枠の中の 2 つから、上に長い兄弟がいる見出しへの集約
const joined = (framed: boolean): string =>
    md([
        '---',
        'markdag:',
        '    direction: TB',
        '    groups:',
        ...(framed ? ['        design: { label: 設計チーム, boundary: true, direction: TB }'] : []),
        '        build: { label: 開発チーム, boundary: true, direction: LR }',
        '    relations:',
        '        join:',
        '            - 設計/* --> 実装/統合',
        '---',
        '# 計画',
        `## 設計${framed ? ' %design' : ''}`,
        '### 画面',
        '### 帳票',
        '## 実装 %build',
        '### 表の処理をつくる',
        '### 裏の処理をつくる',
        '### 統合',
    ]);

async function open(page: Page): Promise<void> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない。先に npm run build を実行する');
    await page.setViewportSize({ width: 1400, height: 1100 });
    await page.setContent('<!doctype html><meta charset="utf-8"><style>body{margin:0}#host{width:1400px;height:1100px}</style><div id="host"></div>');
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(() => (globalThis as any).markdag.init());
}

// 行き先 label へ矢じりで入る線 (kind で始まる鍵) の、矢じりの根元での測り
async function entryOf(page: Page, source: string, kind: 'depends' | 'aggregate', label: string): Promise<Entry> {
    return page.evaluate(
        async ({ source, kind, label }) => {
            const host = document.querySelector('#host') as HTMLElement & { drawn?: { destroy: () => void } };
            host.drawn?.destroy();
            const drawn = (globalThis as any).markdag.render(host, source, { animate: false });
            host.drawn = drawn;
            await document.fonts.ready;
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            const { view } = drawn;
            const id = view.nodes.find((node: { refText: string }) => node.refText === label).id as number;
            const rects = view.targets as Map<number, { x: number; y: number; width: number; height: number }>;
            const target = rects.get(id)!;
            const path = [...host.querySelectorAll<SVGPathElement>('path[marker-end]')].find((line) => line.dataset.key?.startsWith(`${kind}:`) && line.dataset.key.endsWith(`>${id}`))!;
            const marker = host.querySelector(`#${CSS.escape(path.getAttribute('marker-end')!.slice(5, -1))}`)!;
            const number = (name: string): number => Number(marker.getAttribute(name));
            const width = number('markerWidth');
            const unit = width / Number(marker.getAttribute('viewBox')!.split(' ')[2]);
            const back = number('refX') * unit;
            const total = path.getTotalLength();
            const at = (length: number): [number, number] => {
                const { x, y } = path.getPointAtLength(Math.max(0, length));
                return [x, y];
            };
            const [end, before] = [at(total), at(total - 0.05)];
            const size = Math.hypot(end[0] - before[0], end[1] - before[1]);
            const axis = [(end[0] - before[0]) / size, (end[1] - before[1]) / size] as const;
            let length = total;
            while (length > 0 && (end[0] - at(length)[0]) * axis[0] + (end[1] - at(length)[1]) * axis[1] < back) length -= 0.1;
            const [base, behind] = [at(length), at(length - 0.2)];
            const cos = ((base[0] - behind[0]) * axis[0] + (base[1] - behind[1]) * axis[1]) / Math.hypot(base[0] - behind[0], base[1] - behind[1]);
            const tip = end[0] + axis[0] * (width - back);
            const boxes = [...rects.values()];
            let inside = 0;
            for (let step = 0; step <= total; step += 0.5) {
                const [x, y] = at(step);
                if (boxes.some((box) => box.x + 0.5 < x && x < box.x + box.width - 0.5 && box.y + 0.5 < y && y < box.y + box.height - 0.5)) inside += 1;
            }
            return {
                toward: Math.abs(axis[0]) > Math.abs(axis[1]) ? (axis[0] > 0 ? '右' : '左') : axis[1] > 0 ? '下' : '上',
                angle: (Math.acos(Math.min(1, cos)) * 180) / Math.PI,
                offset: Math.abs((base[0] - end[0]) * axis[1] - (base[1] - end[1]) * axis[0]) / width,
                clear: tip - (target.x + target.width),
                level: end[1] - (target.y + target.height),
                inside,
            } as const;
        },
        { source, kind, label },
    );
}

const CASES: Array<{ name: string; source: string; kind: 'depends' | 'aggregate'; target: string }> = [
    { name: '枠の中の、短い見出し バック への線', source: crossing(), kind: 'depends', target: 'バック' },
    { name: '上の見出しがもっと長い図の線', source: crossing({ front: 'フロントの画面' }), kind: 'depends', target: 'バック' },
    { name: '上の見出しに子がいる図の線', source: crossing({ children: ['一覧', '詳細'] }), kind: 'depends', target: 'バック' },
    { name: '枠を描かない図の線', source: crossing({ boundary: false }), kind: 'depends', target: 'バック' },
    { name: '枠の外の通り道を渡ってくる集約の 1 本', source: joined(true), kind: 'aggregate', target: '統合' },
    { name: '枠のない集約の 1 本', source: joined(false), kind: 'aggregate', target: '統合' },
];

test.describe('横から入る線が、矢じりの根元のまん中につながる @frames @layout-direction', () => {
    test.beforeEach(async ({ page }) => open(page));

    for (const { name, source, kind, target } of CASES) {
        test(`${name}は、横向きになってから根元のまん中へ入る`, async ({ page }) => {
            const entry = await entryOf(page, source, kind, target);
            expect(entry.toward, '左向きの矢じりで入る').toBe('左');
            expect(entry.angle, '根元での、矢じりの軸との角度').toBeLessThanOrEqual(ANGLE_MAX);
            expect(entry.offset, '根元のまん中からのずれ (矢じりの幅に対する割合)').toBeLessThanOrEqual(0.25);
            expect(entry.clear, '矢じりの先は下線の右の端の外').toBeGreaterThanOrEqual(0);
            expect(Math.abs(entry.level), '下線の高さで入る').toBeLessThanOrEqual(TOL);
            expect(entry.inside, '文字を通る点').toBe(0);
        });
    }
});
