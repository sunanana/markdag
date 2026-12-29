// Git に入っている例 (docs/examples と testdata の Markdown) の全部を描き、線の決まりを破る所が 1 つもないことを見る。
// 決まりは e2e/ortho-lines.ts が持つ。線のない例と、決まりを外から変える例 (フックが要るもの) は数えない。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { brokenRules, draw, openDiagram } from './ortho-lines';

const markdownIn = (folder: string): string[] =>
    readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .filter((path) => path.endsWith('.md'))
        .map((path) => join(folder, path))
        .sort();

const FILES = [...markdownIn('docs/examples'), ...markdownIn('testdata')];
// 認める所。箱にできない枠 (warning の出る書き方) が親の端まで広がっていて、分かれ目の線を、枠の外の出口のすぐ先に立てるしかない
const ALLOWED = [/loose-frame-direction-unused.*: 箱にできない枠 → [XYZ] と 箱にできない枠 → [XYZ] が出口から 4 で分かれる$/];
// 何枚ずつ 1 つのテストにまとめるか。1 枚ずつだと、ページを開く時間のほうが長い
const CHUNK = 60;

test('@orthogonal-edges 線の決まりを数える例が 600 枚を超える', () => {
    expect(FILES.length).toBeGreaterThan(600);
});

for (let from = 0; from < FILES.length; from += CHUNK) {
    const files = FILES.slice(from, from + CHUNK);
    test(`@orthogonal-edges 線の決まり: ${from + 1}〜${from + files.length} 枚目`, async ({ page }) => {
        test.setTimeout(120_000);
        await openDiagram(page);
        const broken: string[] = [];
        let lines = 0;
        for (const file of files) {
            try {
                const drawing = await draw(page, readFileSync(file, 'utf8'));
                lines += drawing.lines.length;
                broken.push(...brokenRules(drawing).map((fault) => `${file}: ${fault}`));
            } catch (error) {
                if (!String(error).includes('線がない')) throw new Error(`${file}: ${String(error)}`);
            }
        }
        expect(broken.filter((fault) => !ALLOWED.some((allowed) => allowed.test(fault)))).toEqual([]);
        expect(lines, '描いた線').toBeGreaterThan(0);
    });
}
