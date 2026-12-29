// 左から右の図で、枠をまたぐ線が、間にある別の枠の見出しにかからない。
// 前は API → 公開 が、間の 検証 の下線と開閉の丸に重なって走っていた。決まり:
//   線は、どのノードの文字と下線、枠のラベル、開閉の丸にもかからない (枝を閉じて残った丸にも)
//   端はどの図でも同じ: 前へ進む線は下線の右の端から出て、左の端へ題の高さで入る。後ろへ戻って上から下の枠に入る線は、右の端へ入る
//   枝を閉じて開き直すと、初めから描いた形に戻る
// 見出しのすぐ下を渡るか、枠の外を回るかは決めない (曲線のときは見出しの下と決めていた。直角の線は、短く、曲がりと交差の少ない道を選ぶ)。
// 期待は関係で書き、座標は断定しない。先に npm run build
import { expect, test } from '@playwright/test';
import { brokenRules, crossedSides, draw, drawDiagram, entryOf, exitOf, extraCrossings, frameOf, lineOf, nodeOf, openDiagram, readDrawing, segmentsOf } from './ortho-lines';

type FrameDirection = 'LR' | 'TB' | null;
type Team = 'design' | 'build' | 'qa';
type Teams = Partial<Record<Team, FrameDirection>>;

const TEAMS: Record<Team, { label: string; color: string; lines: string[] }> = {
    design: { label: '設計チーム', color: '#3B7DD8', lines: ['## 設計 %design', '### 画面', '### API', ''] },
    build: { label: '開発チーム', color: '#8A5FC2', lines: ['## 実装 %build', '### フロント', ''] },
    qa: { label: '品質保証', color: '#E0A100', lines: ['## 検証 %qa', '### 結合テスト', ''] },
};

interface Shape {
    // null は図全体の direction を書かない
    direction?: 'LR' | null;
    chain?: string[];
    depends?: string;
    join?: string;
    // 枠ごとの向き。書かない枠は、見出しごと図に入れない
    teams?: Teams;
    // 枠のない見出し
    before?: string[];
    after?: string[];
}

const BRANCHED = ['設計 --> 実装', '設計 --> 検証 --> 公開'];
const STRAIGHT = ['設計 --> 検証 --> 公開'];
const ALL_TB: Teams = { design: 'TB', build: 'TB', qa: 'TB' };
const TWO_TB: Teams = { design: 'TB', qa: 'TB' };

function source({ direction = 'LR', chain = BRANCHED, depends, join, teams = ALL_TB, before = [], after = ['公開'] }: Shape): string {
    const used = (Object.keys(TEAMS) as Team[]).filter((team) => teams[team] !== undefined);
    return [
        '---',
        'markdag:',
        ...(direction ? [`    direction: ${direction}`] : []),
        '    relations:',
        '        chain:',
        ...chain.map((line) => `            - ${line}`),
        ...(depends ? ['        depends:', `            - ${depends}`] : []),
        ...(join ? ['        join:', `            - ${join}`] : []),
        '    groups:',
        ...used.flatMap((team) => [
            `        ${team}:`,
            `            label: ${TEAMS[team].label}`,
            `            color: "${TEAMS[team].color}"`,
            '            boundary: true',
            ...(teams[team] ? [`            direction: ${teams[team]}`] : []),
        ]),
        '---',
        '',
        '# 新機能',
        '',
        ...before.flatMap((label) => [`## ${label}`, '']),
        ...used.flatMap((team) => TEAMS[team].lines),
        ...after.flatMap((label) => [`## ${label}`, '']),
    ].join('\n');
}

const GATE = source({ depends: 'API --> 公開' });
const FROM_SCREEN = source({ depends: '画面 --> 公開' });
const ONE_COLUMN = source({ chain: STRAIGHT, depends: 'API --> 公開', teams: TWO_TB });
const TWO_FRAMES = source({ chain: ['要件 --> 設計 --> 実装', '設計 --> 検証 --> 公開'], depends: '要件 --> 公開', before: ['要件'] });
const BACK = source({ depends: '公開 --> API' });
// 枠の外の通り道を通る集約 (枠の中だけ上から下) と、集約点からまっすぐ行き先へ向かう集約 (枠の中も左から右)
const JOIN_OUTSIDE = source({ join: '設計/* --> 公開' });
const JOIN_STRAIGHT = source({ chain: STRAIGHT, join: '設計/* --> 公開', teams: { design: null, qa: 'TB' } });

const JOIN_ONE_FRAME = source({ chain: STRAIGHT, join: '設計/* --> 公開', teams: TWO_TB });
const JOIN_FROM_LR = source({ join: '設計/* --> 公開', teams: { design: null, build: 'TB', qa: 'TB' } });

// 調査 は左から右の範囲 (図全体) にいて、間の枠の下に並ぶ
const survey = (depends: string): string => source({ chain: ['設計 --> 検証', '設計 --> 調査 --> 公開'], depends, teams: TWO_TB, after: ['調査', '公開'] });
const withTeams = (teams: Teams, direction?: Shape['direction']): string => source({ ...(direction === undefined ? {} : { direction }), depends: 'API --> 公開', teams });

const CASES: Array<{ name: string; text: string; fold?: string[] }> = [
    { name: '間の枠 検証 と同じ高さへ向かう API → 公開', text: GATE },
    { name: '同じ図で 検証 の枝を閉じた状態', text: GATE, fold: ['検証'] },
    { name: '同じ枠に兄弟がいる 画面 → 公開', text: FROM_SCREEN },
    { name: '1 列に並ぶ図の API → 公開', text: ONE_COLUMN },
    { name: '1 列に並ぶ図で 検証 の枝を閉じた状態', text: ONE_COLUMN, fold: ['検証'] },
    { name: '間の枠が 2 つある 要件 → 公開', text: TWO_FRAMES },
    { name: '後ろへ戻る 公開 → API', text: BACK },
    { name: '間の枠の下に並ぶ 調査 のそばを通る API → 公開', text: survey('API --> 公開') },
    { name: '間の枠の下に並ぶ 調査 のそばを後ろへ戻る 公開 → API', text: survey('公開 --> API') },
    { name: '間の枠が 2 つある集約の 1 本', text: JOIN_OUTSIDE },
    { name: '間の枠が 1 つの集約の 1 本', text: JOIN_ONE_FRAME },
    { name: '左から右の枠から出る集約の 1 本', text: JOIN_FROM_LR },
    { name: '左から右の枠から出て、間の枠が 1 つの集約の 1 本', text: JOIN_STRAIGHT },
    { name: '間の枠だけが左から右の図', text: withTeams({ design: 'TB', build: 'TB', qa: 'LR' }) },
    { name: '枠がどれも左から右の図', text: withTeams({ design: 'LR', build: 'LR', qa: 'LR' }) },
    { name: '枠に direction を書かない図', text: withTeams({ design: null, build: null, qa: null }) },
    { name: 'direction をどこにも書かない図', text: withTeams({ design: null, build: null, qa: null }, null) },
];

test.describe('@frames @layout-direction 間の別の枠の見出しにかからない線', () => {
    let errors: string[];
    test.beforeEach(async ({ page }) => {
        errors = [];
        page.on('pageerror', (error) => errors.push(String(error)));
        await openDiagram(page);
    });
    test.afterEach(() => {
        expect(errors).toEqual([]);
    });

    for (const { name, text, fold } of CASES) {
        test(`${name}: 線の決まりを破る所がない`, async ({ page }) => {
            expect(brokenRules(await draw(page, text, { fold }))).toEqual([]);
        });

        test(`${name}: 前へ進む線は下線の右の端から出て左の端へ、上から下の枠へ後ろから戻る線は右の端へ、題の高さで入る`, async ({ page }) => {
            const drawing = await draw(page, text, { fold });
            const relations = drawing.lines.filter(({ kind }) => kind === 'chain' || kind === 'depends' || kind === 'aggregate');
            expect(relations.length).toBeGreaterThan(0);
            for (const line of relations) {
                const goesBack = nodeOf(drawing, line.target).left < line.points[0]![0];
                if (line.source !== '集約点' && !goesBack) expect(exitOf(drawing, line), line.name).toBe('右 下線');
                expect(entryOf(drawing, line), line.name).toBe(goesBack ? '右 題' : '左 題');
                expect(line.hasArrow, `${line.name} の矢じり`).toBe(true);
            }
        });
    }

    test('API → 公開 が交わるのは、またぐ枠の中の 検証 → 結合テスト だけ (1 回まで)', async ({ page }) => {
        const drawing = await draw(page, GATE);
        expect(extraCrossings(drawing, lineOf(drawing, 'API → 公開'), { 'tree 検証 → 結合テスト': 1 })).toEqual([]);
    });

    test('画面 → 公開 は、同じ枠の兄弟 API とのすき間の真ん中を下りて、API の下を通る', async ({ page }) => {
        const drawing = await draw(page, FROM_SCREEN);
        const [own, api] = [nodeOf(drawing, '画面'), nodeOf(drawing, 'API')];
        const segments = segmentsOf(lineOf(drawing, '画面 → 公開').points);
        const down = segments.find(({ axis }) => axis === '縦')!;
        expect(Math.abs(down.at - (own.right + api.left) / 2), 'すき間の真ん中からのずれ').toBeLessThanOrEqual(1);
        const under = segments.filter(({ axis, low, high }) => axis === '横' && low < api.right && high > api.left);
        expect(under.length, 'API の横の範囲を渡る').toBeGreaterThan(0);
        for (const { at } of under) expect(at, 'API の下線より下').toBeGreaterThan(api.bottom);
    });

    // 上から下の枠から出る合流は、枠の中で行き先の高さまで寄せる。左から右の枠からは、集約点の高さで出る
    for (const { name, text, isLifted } of [
        { name: '間の枠が 2 つある集約の 1 本', text: JOIN_OUTSIDE, isLifted: true },
        { name: '間の枠が 1 つの集約の 1 本', text: JOIN_ONE_FRAME, isLifted: true },
        { name: '左から右の枠から出る集約の 1 本', text: JOIN_FROM_LR, isLifted: false },
        { name: '左から右の枠から出て、間の枠が 1 つの集約の 1 本', text: JOIN_STRAIGHT, isLifted: false },
    ]) {
        test(`${name}は、元の枠の右の辺を 1 回だけ${isLifted ? '、公開 に入る高さで' : ''}横切る`, async ({ page }) => {
            const drawing = await draw(page, text);
            const line = lineOf(drawing, '集約点 → 公開');
            const crossed = crossedSides(line, frameOf(drawing, '設計チーム'));
            expect(crossed.map(({ side }) => side)).toEqual(['右']);
            if (isLifted) expect(crossed[0]!.at[1], '枠の辺を横切る高さ').toBeCloseTo(line.points.at(-1)![1], 1);
        });
    }

    test('検証 の枝を閉じて開き直すと、初めから描いた形に戻る', async ({ page }) => {
        const pointsOf = async () => Object.fromEntries((await readDrawing(page)).lines.map((line) => [`${line.kind} ${line.name}`, line.points]));
        await drawDiagram(page, GATE);
        const first = await pointsOf();
        await drawDiagram(page, GATE, { fold: ['検証'], animate: true });
        await expect.poll(async () => Object.keys(await pointsOf()), { message: '検証 の先の線が消える' }).not.toContain('tree 検証 → 結合テスト');
        await page.evaluate(() => (window as any).__d.view.setFolded([]));
        await expect.poll(pointsOf, { message: '初めから描いた線の点' }).toEqual(first);
    });
});
