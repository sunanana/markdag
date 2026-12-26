// 説明書の確かめ (npm run eval) が Markdown から取り出すもの: コード例、表、見出し、表のセルの中の名前。
// 小さな見本の文書で確かめる。本物の説明書は読まない (説明書を書き換えても、この試験の結果は変わらない)
import { describe, expect, it } from 'vitest';
import { DocError, readBlocks, readCell, readHeadings, readTables, splitPairs } from '../scripts/eval/markdown';

const DOC = 'docs/sample.md';

const text = (...lines: string[]): string => lines.join('\n');
const blocks = (...lines: string[]) => readBlocks(DOC, text(...lines));
const tables = (...lines: string[]) => readTables(DOC, text(...lines));

function errorOf(run: () => unknown): unknown {
    try {
        run();
    } catch (error) {
        return error;
    }
    return undefined;
}

describe('readBlocks: 囲み', () => {
    it('ts と js の囲みを、見出し・見出しの中の番号・1 行目の行番号つきで取り出す', () => {
        expect(blocks('# Top', '', '```ts', "import { a } from 'x';", '', 'a();', '```', '', '```js', 'b();', '```', '', '## `next(a)`', '', '```ts', 'c();', '```')).toEqual([
            { doc: DOC, heading: 'Top', index: 1, lang: 'ts', script: null, line: 4, code: "import { a } from 'x';\n\na();" },
            { doc: DOC, heading: 'Top', index: 2, lang: 'js', script: null, line: 10, code: 'b();' },
            { doc: DOC, heading: '`next(a)`', index: 1, lang: 'ts', script: null, line: 16, code: 'c();' },
        ]);
    });

    it('typescript と javascript も読み、ほかの言葉と言葉なしは飛ばして番号に数えない', () => {
        const found = blocks('```typescript', 'a();', '```', '```sh', 'npm i', '```', '```', 'plain', '```', '```css', 'a {}', '```', '```yaml', 'a: 1', '```', '```JavaScript title="b.js"', 'b();', '```');
        expect(found.map(({ heading, index, lang, line, code }) => [heading, index, lang, line, code])).toEqual([
            ['', 1, 'ts', 2, 'a();'],
            ['', 2, 'js', 17, 'b();'],
        ]);
    });

    it('字下げした囲みは、字下げを残したまま取り出す', () => {
        expect(blocks('- item', '', '    ```ts', '    if (a) {', '        b();', '    }', '    ```', '', '```ts', 'c();', '```').map(({ line, code }) => [line, code])).toEqual([
            [4, '    if (a) {\n        b();\n    }'],
            [10, 'c();'],
        ]);
    });

    it('4 つ以上の ` と ~~~ の囲みは、同じ文字の同じ長さ以上の行で閉じる', () => {
        expect(blocks('````ts', 'const a = `', '```', '`;', '````', '~~~js', '```', 'b();', '~~~~', '```ts', 'c();', '```').map(({ lang, code }) => [lang, code])).toEqual([
            ['ts', 'const a = `\n```\n`;'],
            ['js', '```\nb();'],
            ['ts', 'c();'],
        ]);
    });

    it('囲みより 4 つ以上深く字下げした ``` では閉じない', () => {
        expect(blocks('```ts', 'const a = `', '    ```', '`;', '```').map(({ code }) => code)).toEqual(['const a = `\n    ```\n`;']);
    });

    it('行の途中で閉じる ``` は囲みの始まりにしない', () => {
        expect(blocks('```a``` は文の中のコード', '', '```ts', 'a();', '```').map(({ line }) => line)).toEqual([4]);
    });

    it('囲みの中の # は見出しにしない', () => {
        expect(blocks('# Top', '```yaml', '# comment', '```', '```ts', 'a();', '```').map(({ heading }) => heading)).toEqual(['Top']);
    });

    it('同じ見出しが 2 回出たら、番号はそれぞれ 1 から数える', () => {
        expect(blocks('## Same', '```ts', 'a();', '```', '## Same', '```ts', 'b();', '```').map(({ heading, index }) => [heading, index])).toEqual([
            ['Same', 1],
            ['Same', 1],
        ]);
    });

    it('改行が CRLF でも同じ中身になる', () => {
        expect(readBlocks(DOC, '# Top\r\n\r\n```ts\r\na();\r\nb();\r\n```\r\n')).toEqual([{ doc: DOC, heading: 'Top', index: 1, lang: 'ts', script: null, line: 4, code: 'a();\nb();' }]);
    });
});

describe('readBlocks: 読めない囲みは、開始の行を持つ例外にする', () => {
    const at = (...lines: string[]): unknown => {
        const error = errorOf(() => blocks(...lines));
        return error instanceof DocError ? error.at : error;
    };

    it('閉じていない囲み', () => {
        expect(at('# Top', '', '```ts', 'a();', '')).toBe('docs/sample.md:3');
        // 閉じる側の ` が足りない
        expect(at('````ts', 'a();', '```')).toBe('docs/sample.md:1');
    });

    it('閉じ忘れて次の囲みが始まる (次のコード例を飲み込んで、検査から外さない)', () => {
        expect(at('text', '```yaml', 'a: 1', '', '```ts', 'a();', '```')).toBe('docs/sample.md:2');
    });

    it('箇条書きの印や > と同じ行で始まる囲み', () => {
        expect(at('- ```ts', '  a();', '  ```')).toBe('docs/sample.md:1');
        expect(at('', '> ```ts', '> a();', '> ```')).toBe('docs/sample.md:2');
        expect(at('1. ~~~js', '   a();', '   ~~~')).toBe('docs/sample.md:1');
        expect(at('- ```a``` は文の中のコード')).toBeUndefined();
    });

    // 例外の文が、どう書き直せばよいかを言う。言うとおりに書き直した文書は読める
    const messageOf = (...lines: string[]): string => String((errorOf(() => blocks(...lines)) as Error).message);

    it('箇条書きの印と同じ行の囲みは、次の行から始めるように言う', () => {
        expect(messageOf('- ```ts', '  a();', '  ```')).toBe('箇条書きの印と同じ行で始まるコードの囲みは読めない。囲みを次の行から始め、箇条書きの中身と同じだけ字下げする');
        expect(blocks('-', '  ```ts', '  a();', '  ```').map(({ code }) => code)).toEqual(['  a();']);
    });

    it('引用の中の囲みは、どの行にも > が付くので、引用の外に出すように言う', () => {
        expect(messageOf('> ```ts', '> a();', '> ```')).toBe('引用 (>) の中のコードの囲みは読めない。囲みを引用の外に出す');
        expect(messageOf('- > ```ts', '  > a();', '  > ```')).toBe('引用 (>) の中のコードの囲みは読めない。囲みを引用の外に出す');
    });

    it('中に言葉つきの囲みがある囲みは、中の行番号と、外側に使う印を言う', () => {
        expect(messageOf('# Top', '```md', 'text', '```ts', 'a();', '```', '```')).toBe(
            'コードの囲みが閉じる前に、4 行目で次の囲みが始まる。閉じ忘れなら、その前に ``` だけの行を足す。囲みを中に書くなら、外側の囲みの印を ```` に長くする',
        );
        expect(blocks('# Top', '````md', 'text', '```ts', 'a();', '```', '````', '```ts', 'b();', '```').map(({ code }) => code)).toEqual(['b();']);
        expect(messageOf('~~~md', '~~~~ts', 'a();', '~~~~', '~~~')).toContain('外側の囲みの印を ~~~~~ に長くする');
        expect(blocks('~~~~~md', '~~~~ts', 'a();', '~~~~', '~~~~~')).toEqual([]);
    });

    it('表と見出しの取り出しも、同じ例外にする', () => {
        const source = text('| a |', '| --- |', '| b |', '', '```ts');
        expect(errorOf(() => readTables(DOC, source))).toMatchObject({ at: 'docs/sample.md:5' });
        expect(errorOf(() => readHeadings(DOC, source))).toMatchObject({ at: 'docs/sample.md:5' });
    });
});

describe('readBlocks: html の script', () => {
    it('src の無い script の中身を js のコード例にする', () => {
        expect(blocks('# Top', '```html', '<div id="diagram"></div>', '<script src="a.js"></script>', '<script>', '    markdag.init();', '    b();', '</script>', '```')).toEqual([
            { doc: DOC, heading: 'Top', index: 1, lang: 'js', script: 'classic', line: 6, code: '    markdag.init();\n    b();' },
        ]);
    });

    it('1 行に書いた script と、2 つ目の script も読む', () => {
        const found = blocks('```html', '<script>a();</script>', "<script type='module'>", 'b();', '</script>', '```', '```js', 'c();', '```');
        expect(found.map(({ index, line, code }) => [index, line, code])).toEqual([
            [1, 2, 'a();'],
            [2, 4, 'b();'],
            [3, 8, 'c();'],
        ]);
    });

    it('普通の script と type="module" の script を分けて持つ', () => {
        const found = blocks('```html', '<script>a();</script>', '<script type="module">b();</script>', '<script type=" Module ">c();</script>', '<script type="text/javascript">d();</script>', '```');
        expect(found.map(({ code, script }) => [code, script])).toEqual([
            ['a();', 'classic'],
            ['b();', 'module'],
            ['c();', 'module'],
            ['d();', 'classic'],
        ]);
    });

    it('type が JavaScript でないものと、注釈の中のものは除く', () => {
        const found = blocks(
            '```html',
            '<script type="application/json">{ "a": 1 }</script>',
            '<script type="importmap">{}</script>',
            '<!-- <script>old();</script> -->',
            '<script type="text/javascript">a();</script>',
            '<script type="">b();</script>',
            '<script data-note="a > b" defer>c();</script>',
            '```',
        );
        expect(found.map(({ code }) => code)).toEqual(['a();', 'b();', 'c();']);
    });

    it('script の無い html と、中身の無い script は飛ばす', () => {
        expect(blocks('```html', '<link rel="preload" href="a.wasm">', '```', '```html', '<script></script>', '<script>', '</script>', '```')).toEqual([]);
    });

    it('閉じていない script は、囲みの終わりまでを中身にする', () => {
        expect(blocks('```html', '<script>', 'a();', '```').map(({ line, code }) => [line, code])).toEqual([[3, 'a();']]);
    });
});

describe('readTables', () => {
    it('見出しの行とセルを、行番号つきで取り出す', () => {
        expect(tables('# Top', '', '| Member | Meaning |', '| --- | :-: |', '| `a` | one |', '|`b`|two|', '', 'text')).toEqual([
            {
                doc: DOC,
                heading: 'Top',
                header: ['Member', 'Meaning'],
                line: 3,
                rows: [
                    { line: 5, cells: ['`a`', 'one'] },
                    { line: 6, cells: ['`b`', 'two'] },
                ],
            },
        ]);
    });

    it('\\| は区切りにせず | に戻す。\\\\ のあとの | は区切り', () => {
        expect(tables('| a | b |', '| --- | --- |', "| `'x' \\| 'y'` | 1 |", '| x\\\\| 2 |')[0]?.rows.map(({ cells }) => cells)).toEqual([
            ["`'x' | 'y'`", '1'],
            ['x\\\\', '2'],
        ]);
    });

    it('空のセルを残し、足りないセルは空で埋め、余ったセルは捨てる (GitHub の表示と同じ)', () => {
        expect(tables('| a | b | c |', '| --- | --- | --- |', '| 1 | | |', '| 1 |', '| 1 | 2 | 3 | 4 |')[0]?.rows.map(({ cells }) => cells)).toEqual([
            ['1', '', ''],
            ['1', '', ''],
            ['1', '2', '3'],
        ]);
    });

    it('囲みの中の表に見える行は読まない', () => {
        expect(tables('```', '| a | b |', '| --- | --- |', '| 1 | 2 |', '```')).toEqual([]);
    });

    it('区切りの行が無いもの、列の数が違うもの、間の空いたものは表にしない', () => {
        expect(tables('| a | b |', '| 1 | 2 |')).toEqual([]);
        expect(tables('| a | b |', '| --- |')).toEqual([]);
        expect(tables('| a | b |', '', '| --- | --- |')).toEqual([]);
        expect(tables('text', '---')).toEqual([]);
    });

    it('字下げした表、行の無い表、続けて並ぶ表を読む', () => {
        const found = tables('- item', '', '    | a |', '    | --- |', '    | 1 |', '', '## Next', '| b |', '| --- |', '', '| c |', '| --- |', '| 2 |', '## Last');
        expect(found.map(({ heading, header, line, rows }) => [heading, header, line, rows.map((row) => row.line)])).toEqual([
            ['', ['a'], 3, [5]],
            ['Next', ['b'], 8, []],
            ['Next', ['c'], 11, [13]],
        ]);
    });
});

describe('readHeadings', () => {
    it('囲みの外の見出しを、# を除いた文字と行番号で並べる', () => {
        expect(readHeadings(DOC, text('# Top', '', '```sh', '# comment', '```', '## `render(a, b?)`', '### Closed ##', '#not-a-heading', '## `render(a, b?)`'))).toEqual([
            { line: 1, text: 'Top' },
            { line: 6, text: '`render(a, b?)`' },
            { line: 7, text: 'Closed' },
            { line: 9, text: '`render(a, b?)`' },
        ]);
    });
});

describe('readCell', () => {
    const namesIn = (cell: string): string[] => readCell(cell).names;
    const strayIn = (cell: string): string => readCell(cell).stray;

    it('コードの文字の、( より前を名前にする', () => {
        expect(namesIn('`source`')).toEqual(['source']);
        expect(namesIn('`undo()` / `redo()`')).toEqual(['undo', 'redo']);
        expect(namesIn('`nodeRects(ids?, { settled? })`')).toEqual(['nodeRects']);
        expect(namesIn('`theme`, `animate`, `search`')).toEqual(['theme', 'animate', 'search']);
    });

    it('丸括弧の中のコードは名前にしない', () => {
        expect(namesIn('`next` (`true` when it is the last (`a`) one), `line`')).toEqual(['next', 'line']);
        expect(namesIn('`layout` (`totalNodes`, `visibleNodes`)')).toEqual(['layout']);
    });

    it('リンクの中のコードは名前にし、リンク先の括弧に影響されない', () => {
        expect(namesIn('[`view`](#driving-the-view), `state`')).toEqual(['view', 'state']);
    });

    it('コードの無いセルと空のセルは 0 個', () => {
        expect(namesIn('none')).toEqual([]);
        expect(namesIn('')).toEqual([]);
    });

    it('` を 2 つ重ねたコードも 1 つと読む', () => {
        expect(namesIn('`` a`b `` and `c`')).toEqual(['a`b', 'c']);
    });

    it('1 組の ` の中は名前 1 つ。引数の丸括弧が閉じたあとに文字が残るものは、詰め込みとして返す', () => {
        const crowdedIn = (cell: string): string[] => readCell(cell).crowded;
        for (const code of ['fit() / fitToScreen()', 'a / b', 'a, b', 'a b', 'fit()x', 'fit(a']) expect(crowdedIn(`\`ok\`, \`${code}\``)).toEqual([code]);
        // 初めの名前は読むので、抜けとしては重ねて出ない
        expect(namesIn('`fit() / fitToScreen()`')).toEqual(['fit']);
        for (const code of ['nodeRects(ids?, { settled? })', 'on(event, (a, b) => void)', 'fit ()', 'fit( )', 'style-src']) expect(crowdedIn(`\`${code}\``)).toEqual([]);
        expect(namesIn('`on(event, (a, b) => void)`, `fit ()`')).toEqual(['on', 'fit']);
        // 補足の中のコードは名前ではない
        expect(crowdedIn('`a` (`b / c`)')).toEqual([]);
    });

    it('コード・丸括弧の中の補足・区切りだけのセルには、余りが無い', () => {
        for (const cell of ['', '`a`', '`a`, `b`', '`a()` / `b()`', '`a` (`null` when (or if) empty), `b`', '[`view`](#driving-the-view), `state`']) expect(strayIn(cell)).toBe('');
    });

    it('ほかの文字は余りにする (裸の名前だけ、混ざったもの、文)', () => {
        expect(strayIn('parent')).toBe('parent');
        expect(strayIn('`parent`, `label`, extra')).toBe('extra');
        expect(strayIn('`fit()` / bogus()')).toBe('bogus');
        expect(strayIn('none, `a`')).toBe('none');
        expect(strayIn('`` a`b `` and `c`')).toBe('and');
        expect(strayIn('[view](#driving-the-view)')).toBe('[view]');
    });

    it('閉じていない丸括弧と、余った閉じ括弧も余りにする (後ろの名前を補足として読み飛ばさない)', () => {
        expect(strayIn('`a` (note, `b`')).toBe('(');
        expect(strayIn('`a`) , `b`')).toBe(')');
    });
});

describe('splitPairs', () => {
    it('丸括弧とコードの外にある / だけで分ける', () => {
        expect(splitPairs('`edge` / `group`')).toEqual(['`edge`', '`group`']);
        expect(splitPairs('`edge` (set / cleared) / `group` (a (b / c) / d)')).toEqual(['`edge` (set / cleared)', '`group` (a (b / c) / d)']);
        expect(splitPairs('`a / b` / none/`c`')).toEqual(['`a / b`', 'none', '`c`']);
        expect(splitPairs('`a`, `b`')).toEqual(['`a`, `b`']);
        expect(splitPairs('')).toEqual(['']);
    });
});
