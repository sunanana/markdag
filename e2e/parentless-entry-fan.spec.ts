// 親を含まない枠 (兄弟だけを囲み、外と違う向きを書いた枠) のメンバーへ、外の親から線が入る形。決まり:
//   線は 1 本のまま枠の辺を 1 か所で横切り、枠の内側に立てた 1 本の分かれ目の線から、メンバーへ分かれる
//   枠の辺から分かれ目の線まで 20px。分かれ目の線からメンバーまでは、枠の中が左から右なら 12px、上から下なら 20px
//   見えない枠 (boundary を書かず direction だけ書いたグループ) も同じ幅の場所を取る (左から右 32px、上から下 40px)
//   メンバーが 1 つの枠は、親を含まない枠の線にならない。ふつうの端に入り、場所も取らない
// 前は、メンバーごとの線を 2.4px ずつずらして枠の辺を横切らせていた。1 本にまとめたので、並べる間隔、順番、線どうしの交わりは
// なくなった。配置の側の確かめは crates/markdag-core/tests/parentless_entry_fan.rs。先に npm run build
import { expect, test } from '@playwright/test';
import { brokenRules, crossedSides, draw, entryOf, exitOf, frameOf, LINE_RULES, lineOf, nodeOf, openDiagram, segmentsOf, type Direction, type Drawing, type Line, type NodeBox, type Side } from './ortho-lines';

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 兄弟の枠が並び、片方の中の枠だけ上から下の図
const U4 = md([
    '---',
    'title: 親を含まない枠 (同じ親の下の兄弟だけ)',
    'markdag:',
    '    direction: LR',
    '    groups:',
    '        app:',
    '            label: アプリ担当',
    '            color: "#3B7DD8"',
    '            boundary: true',
    '            direction: TB',
    '---',
    '',
    '# 新機能',
    '',
    '## 実装',
    '### 一覧画面 %app',
    '### 登録画面 %app',
    '### 検索API',
    '### 登録API',
]);

// 上から下の枠の中に、左から右の枠を入れた図
const U7_NESTED = md([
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

const MEMBERS = ['一覧画面', '登録画面', '編集画面', '詳細画面', '設定画面'];

// u4 の変形: 実装 の子のうち先頭の count 個を枠 app で囲む (crates/markdag-core/tests/parentless_entry_fan.rs の siblings と同じ)
const siblings = (whole: 'LR' | 'TB', app: 'LR' | 'TB', count: number): string =>
    md([
        '---',
        `title: 親を含まない枠のメンバー ${count}`,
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
        ...MEMBERS.slice(0, count).map((name) => `### ${name} %app`),
        '### 検索API',
        '### 登録API',
    ]);

// siblings の boundary を書かない形。lead なら箱の外の兄弟 検索API を箱の前 (入口の側) に置く
const hiddenSiblings = (whole: 'LR' | 'TB', app: 'LR' | 'TB', count: number, lead: boolean): string =>
    md([
        '---',
        `title: 枠を描かない親を含まないまとまりのメンバー ${count}`,
        'markdag:',
        `    direction: ${whole}`,
        '    groups:',
        '        app:',
        '            label: アプリ担当',
        '            color: "#3B7DD8"',
        `            direction: ${app}`,
        '---',
        '',
        '# 新機能',
        '',
        '## 実装',
        ...(lead ? ['### 検索API'] : []),
        ...MEMBERS.slice(0, count).map((name) => `### ${name} %app`),
        ...(lead ? ['### 登録API'] : ['### 検索API', '### 登録API']),
    ]);

interface FanCase {
    name: string;
    source: string;
    parent: string;
    // 枠の中の向き
    inner: Direction;
    members: string[];
    // 描く枠のラベル。見えない枠では書かない
    frame?: string;
    // 枠より入口の側に置いた兄弟
    lead?: string;
}

const drawnCase = (inner: Direction, count: number): FanCase => {
    const whole = inner === 'TB' ? 'LR' : 'TB';
    return { name: `${whole} の図の ${inner} の枠 (メンバー ${count})`, source: siblings(whole, inner, count), parent: '実装', inner, members: MEMBERS.slice(0, count), frame: 'アプリ担当' };
};
const hiddenCase = (inner: Direction, count: number, hasLead: boolean): FanCase => {
    const whole = inner === 'TB' ? 'LR' : 'TB';
    return {
        name: `${whole} の図の見えない ${inner} の枠 (メンバー ${count}${hasLead ? '、入口の側に 検索API' : ''})`,
        source: hiddenSiblings(whole, inner, count, hasLead),
        parent: '実装',
        inner,
        members: MEMBERS.slice(0, count),
        lead: hasLead ? '検索API' : undefined,
    };
};

const NESTED: FanCase = { name: 'q/u7-nested-frame', source: U7_NESTED, parent: '設計', inner: 'LR', members: ['画面設計', '画面遷移'], frame: '画面チーム' };
const DRAWN_CASES: FanCase[] = [
    { name: 'q/u4-siblings-frame', source: U4, parent: '実装', inner: 'TB', members: ['一覧画面', '登録画面'], frame: 'アプリ担当' },
    ...(['TB', 'LR'] as const).flatMap((inner) => [3, 5].map((count) => drawnCase(inner, count))),
];
const HIDDEN_CASES: FanCase[] = (['TB', 'LR'] as const).flatMap((inner) => [false, true].flatMap((hasLead) => [2, 5].map((count) => hiddenCase(inner, count, hasLead))));

const { frameEdge, child, frameChildTb } = LINE_RULES.split;
const childGap = (inner: Direction): number => (inner === 'TB' ? frameChildTb : child);

const memberLines = (drawing: Drawing, { parent, members }: FanCase): Line[] => members.map((member) => lineOf(drawing, `${parent} → ${member}`));

// メンバーへ入る線分の始まり (分かれ目の線の上) の、枠の中の向きに沿った座標
function splitOf(line: Line, inner: Direction): number {
    const last = segmentsOf(line.points).at(-1)!;
    expect(last.axis, `${line.name} の、メンバーへ入る線分`).toBe(inner === 'TB' ? '縦' : '横');
    return last.from[inner === 'TB' ? 1 : 0];
}
const nearSide = (box: Omit<NodeBox, 'id' | 'parent' | 'label'>, inner: Direction): number => (inner === 'TB' ? box.top : box.left);

// 全員の線が、同じ 1 本の分かれ目の線から、決まった長さでメンバーの決まった所へ入る
function expectOneSplit(drawing: Drawing, item: FanCase): number {
    const lines = memberLines(drawing, item);
    const splits = lines.map((line) => splitOf(line, item.inner));
    for (const [index, line] of lines.entries()) {
        expect(exitOf(drawing, line), line.name).toBe(item.inner === 'TB' ? '右 下線' : '下 中央');
        expect(entryOf(drawing, line), line.name).toBe(item.inner === 'TB' ? '上 中央' : '左 下線');
        expect(splits[index], `${line.name} の分かれ目の線`).toBeCloseTo(splits[0]!, 1);
        expect(nearSide(nodeOf(drawing, line.target), item.inner) - splits[index]!, `分かれ目の線から ${line.target} まで`).toBeCloseTo(childGap(item.inner), 1);
    }
    return splits[0]!;
}

test.describe('親を含まない枠へ入る線は、枠の辺を 1 か所で横切って、枠の内側で分かれる @frames', () => {
    test.beforeEach(async ({ page }) => openDiagram(page));

    for (const item of [...DRAWN_CASES, NESTED]) {
        test(`@frames ${item.name}: 枠の辺を全員が同じ 1 か所で横切る`, async ({ page }) => {
            const drawing = await draw(page, item.source);
            const side: Side = item.inner === 'TB' ? '左' : '上';
            const crossed = memberLines(drawing, item).map((line) => crossedSides(line, frameOf(drawing, item.frame!)));
            expect(crossed[0]!.map((place) => place.side)).toEqual([side]);
            for (const places of crossed) expect(places).toEqual(crossed[0]);
        });

        test(`@frames ${item.name}: 分かれ目の線は 1 本で、枠の辺から 20px、メンバーまで ${childGap(item.inner)}px`, async ({ page }) => {
            const drawing = await draw(page, item.source);
            const split = expectOneSplit(drawing, item);
            expect(split - nearSide(frameOf(drawing, item.frame!), item.inner), '枠の辺から分かれ目の線まで').toBeCloseTo(frameEdge, 1);
        });
    }

    // 入れ子の枠の図は、集約点への線に決まりを破る所があり、e2e/edge-frame-side.spec.ts が見る
    for (const item of [...DRAWN_CASES, ...HIDDEN_CASES]) {
        test(`@frames ${item.name}: 線の決まりを破る所がない`, async ({ page }) => {
            expect(brokenRules(await draw(page, item.source))).toEqual([]);
        });
    }
});

test.describe('見えない枠へ入る線も、描く枠と同じ形で分かれる @frames', () => {
    test.beforeEach(async ({ page }) => openDiagram(page));

    for (const item of HIDDEN_CASES) {
        test(`@frames ${item.name}: 分かれ目の線は 1 本で、メンバーまで ${childGap(item.inner)}px${item.lead ? '。入口の側に帯の幅の場所がある' : ''}`, async ({ page }) => {
            const drawing = await draw(page, item.source);
            expect(drawing.frames, '前提: 枠を描かない').toEqual([]);
            expectOneSplit(drawing, item);
            if (!item.lead) return;
            const lead = nodeOf(drawing, item.lead);
            const members = item.members.map((member) => nearSide(nodeOf(drawing, member), item.inner));
            const room = Math.min(...members) - (item.inner === 'TB' ? lead.bottom : lead.right);
            expect(room, `${item.lead} とメンバーの間`).toBeGreaterThanOrEqual(frameEdge + childGap(item.inner));
        });
    }
});

test.describe('守り: メンバーが 1 つの枠へは、ふつうの端に入る @frames', () => {
    test.beforeEach(async ({ page }) => openDiagram(page));

    for (const { whole, inner, entry } of [
        { whole: 'LR', inner: 'TB', entry: '左 下線' },
        { whole: 'TB', inner: 'LR', entry: '上 中央' },
    ] as const) {
        test(`@frames ${whole} の図の ${inner} の枠 (メンバー 1): 実装 → 一覧画面 は ${entry} に入り、枠は入口の側に帯の幅を取らない`, async ({ page }) => {
            const drawing = await draw(page, siblings(whole, inner, 1));
            const line = lineOf(drawing, '実装 → 一覧画面');
            const [frame, member] = [frameOf(drawing, 'アプリ担当'), nodeOf(drawing, '一覧画面')];
            expect(entryOf(drawing, line)).toBe(entry);
            expect(crossedSides(line, frame).map(({ side }) => side)).toEqual([whole === 'LR' ? '左' : '上']);
            const padding = whole === 'LR' ? member.left - frame.left : member.top - frame.top;
            expect(padding, '枠の辺からメンバーまで').toBeLessThan(frameEdge);
            expect(brokenRules(drawing)).toEqual([]);
        });
    }
});
