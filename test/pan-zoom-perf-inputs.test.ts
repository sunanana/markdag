// 受け入れの例 pan-zoom-perf の入力 (計画の記録にあり、Git で追跡しない docs/ignore の下に置く) が無い作業ツリーで、
// 入力を読む所が飛ばさずに落ち、その失敗の文に、どの入力が無いか、入力の置き場、追跡しない理由が出ることを確かめる。
// docs/ignore の無い作業ツリーは、ファイルの有無を答える関数を差し替えて作る (docs/ignore の下のパスだけ「無い」と答える)
import type { PathLike } from 'node:fs';
import { relative, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { baselineHtml, baselineHtmlWithData, INPUTS, REPO_ROOT, requireInputs, sceneTransform, type InputKey } from './acceptance/pan-zoom-perf-examples';

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    const ignored = `${sep}docs${sep}ignore${sep}`;
    return { ...actual, existsSync: (path: PathLike) => !String(path).includes(ignored) && actual.existsSync(path) };
});

const KEYS = Object.keys(INPUTS) as InputKey[];
const PLACE = 'docs/ignore/feature/pan-zoom-perf/records/';

// 投げた誤りの文 (投げなければ空)
function messageOf(run: () => unknown): string {
    try {
        run();
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    return '';
}

// 入力の置き場と、追跡しない理由と、飛ばさずに落ちることが書いてあるか
function expectExplained(message: string): void {
    expect(message, '入力の置き場').toContain(PLACE);
    expect(message, '置き場を Git で追跡しないこと').toContain('docs/ignore の下は Git で追跡しない');
    expect(message, '追跡するパスに写さない理由').toContain('別のプロジェクトの計画書の写し');
    expect(message, '写さないのはユーザーが決めたこと').toContain('追跡するパスには写さないとユーザーが決めている');
    expect(message, '飛ばさずに落ちること').toContain('飛ばさずに落ちる');
}

describe('受け入れの入力 (docs/ignore の下) が無い作業ツリー', () => {
    it('入力はどれも docs/ignore の計画の記録の下にあり、この作業ツリーでは無いと答える', () => {
        for (const key of KEYS) expect(relative(REPO_ROOT, INPUTS[key].path).split(sep).join('/'), key).toMatch(new RegExp(`^${PLACE}`));
    });

    it.each(KEYS)('%s が無いと、飛ばさずに落ち、無い入力のパスと中身、入力の置き場、追跡しない理由を出す', (key) => {
        const message = messageOf(() => requireInputs(key));
        expect(message).not.toBe('');
        expect(message, 'リポジトリの root からのパス').toContain(relative(REPO_ROOT, INPUTS[key].path).split(sep).join('/'));
        expect(message, '入力の中身').toContain(INPUTS[key].what);
        expect(message, '探した作業ツリー').toContain(REPO_ROOT);
        expectExplained(message);
    });

    it('いくつか求めて無いときは、求めたものを全部並べ、求めていないものは並べない', () => {
        const asked: InputKey[] = ['baselinePage', 'framesDocument'];
        const message = messageOf(() => requireInputs(...asked));
        for (const key of KEYS) {
            const path = relative(REPO_ROOT, INPUTS[key].path).split(sep).join('/');
            if (asked.includes(key)) expect(message, key).toContain(path);
            else expect(message, key).not.toContain(path);
        }
        expectExplained(message);
    });

    it('入力を読む道具 (0.13.0 の頁、素材を替えた 0.13.0 の頁、場面の表示位置) も、同じ文で落ちる', () => {
        for (const run of [() => baselineHtml(), () => baselineHtmlWithData(''), () => sceneTransform('sceneConditions', 'static-fit')]) {
            expectExplained(messageOf(run));
        }
    });
});
