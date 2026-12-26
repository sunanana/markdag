// 配布する CSS が、元のスタイルシートから規則の間と宣言の間のコメントと空白だけを除いたものであることを確かめる。
// 規則と宣言の読み分けは、削る処理とは別の道具 (vite が中で使う CSS の構文木) で行う。同じ考え方で両方を読むと、誤りが見えない
import { readFileSync } from 'node:fs';
import { preprocessCSS, resolveConfig, type CSSOptions } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { compactCss, compactStyle } from '../scripts/style';

type PostcssOptions = Exclude<NonNullable<CSSOptions['postcss']>, string>;

// 文書の順に並べた規則、@ の規則、宣言。depth は入れ子の深さで、同じ規則の中の宣言は同じ深さで規則のすぐあとに続く。
// 文字は前後の空白だけを除く。中の空白をそろえると、削りすぎが見えなくなる
type Entry =
    | { kind: 'rule'; depth: number; selector: string }
    | { kind: 'at'; depth: number; name: string; params: string }
    | { kind: 'decl'; depth: number; prop: string; value: string; important: string };

interface Sheet {
    entries: Entry[];
    comments: number;
}

async function readSheet(css: string): Promise<Sheet> {
    const sheet: Sheet = { entries: [], comments: 0 };
    let visited = false;
    const plugins: PostcssOptions['plugins'] = [
        {
            postcssPlugin: 'collect-entries',
            Once(root) {
                visited = true;
                const depthOf = (node: { parent?: unknown }): number => {
                    let depth = 0;
                    for (let parent = node.parent as { parent?: unknown } | undefined; parent && parent !== root; parent = parent.parent as { parent?: unknown } | undefined) depth += 1;
                    return depth;
                };
                root.walk((node) => {
                    const depth = depthOf(node);
                    // 途中にコメントのある文字は raws に元の形が残る。値の側はコメントを除いた形なので、元の形を優先する
                    if (node.type === 'comment') sheet.comments += 1;
                    else if (node.type === 'rule') sheet.entries.push({ kind: 'rule', depth, selector: (node.raws.selector?.raw ?? node.selector).trim() });
                    else if (node.type === 'atrule') sheet.entries.push({ kind: 'at', depth, name: node.name, params: (node.raws.params?.raw ?? node.params).trim() });
                    else if (node.type === 'decl') {
                        const important = node.important ? (node.raws.important ?? '!important').trim() : '';
                        sheet.entries.push({ kind: 'decl', depth, prop: node.prop, value: (node.raws.value?.raw ?? node.value).trim(), important });
                    }
                });
            },
        },
    ];
    const config = await resolveConfig({ configFile: false, logLevel: 'error', css: { postcss: { plugins } } }, 'build');
    await preprocessCSS(css, 'sheet.css', config);
    if (!visited) throw new Error('構文木を受け取れなかった');
    return sheet;
}

// 規則ごとの、その規則の宣言の列
function declarationsByRule(entries: Entry[]): Array<{ selector: string; declarations: Array<[string, string]> }> {
    const rules: Array<{ selector: string; declarations: Array<[string, string]> }> = [];
    for (const entry of entries) {
        if (entry.kind === 'rule') rules.push({ selector: entry.selector, declarations: [] });
        else if (entry.kind === 'at') rules.push({ selector: `@${entry.name} ${entry.params}`, declarations: [] });
        else rules.at(-1)?.declarations.push([entry.prop, entry.value]);
    }
    return rules;
}

// 同じ規則の中で同じプロパティを重ねて書いた所 (古いブラウザ向けの代替指定)
function fallbacks(entries: Entry[]): string[] {
    return declarationsByRule(entries).flatMap(({ selector, declarations }) => {
        const props = declarations.map(([prop]) => prop);
        return [...new Set(props)].filter((prop) => props.indexOf(prop) !== props.lastIndexOf(prop)).map((prop) => `${selector} / ${prop}`);
    });
}

describe('配布する CSS と元のスタイルシート', () => {
    const source = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
    let before: Sheet;
    let after: Sheet;
    beforeAll(async () => {
        before = await readSheet(source);
        after = await readSheet(compactStyle());
    });

    it('規則、@ の条件、宣言の列が、数も順も重複も文字のまま同じ', () => {
        expect(after.entries).toEqual(before.entries);
    });

    it('比べているものが空ではない (規則が 300 個以上あり、宣言はそれより多い)', () => {
        const rules = before.entries.filter((entry) => entry.kind === 'rule').length;
        expect(rules).toBeGreaterThanOrEqual(300);
        expect(before.entries.filter((entry) => entry.kind === 'decl').length).toBeGreaterThan(rules);
    });

    it('同じ規則の中で同じプロパティを重ねた代替指定が、元と同じだけ残る', () => {
        expect(fallbacks(before.entries).length).toBeGreaterThanOrEqual(1);
        expect(fallbacks(after.entries)).toEqual(fallbacks(before.entries));
        const viewport = declarationsByRule(after.entries).filter(({ selector }) => selector === '.mdag-viewport');
        expect(viewport.flatMap(({ declarations }) => declarations.filter(([prop]) => prop === 'overflow'))).toEqual([
            ['overflow', 'hidden'],
            ['overflow', 'clip'],
        ]);
    });

    it('コメントは残らず、元より小さく、前後に空白がない', () => {
        expect(before.comments).toBeGreaterThan(0);
        expect(after.comments).toBe(0);
        expect(compactStyle().length).toBeLessThan(source.length);
        expect(compactStyle()).toBe(compactStyle().trim());
    });

    it('もう一度削っても変わらない', () => {
        expect(compactCss(compactStyle())).toBe(compactStyle());
    });
});

describe('削るもの', () => {
    it.each([
        ['規則の間と宣言の間のコメントと空白', '/* a */\na {\n  /* b */\n  color: red; /* c */\n  margin: 0;\n  /* d */\n}\n/* e */\nb { top: 0 }\n', 'a{color:red;margin:0}b{top:0}'],
        ['@ の規則の中の、規則の間', '@media print {\n  /* a */\n  b { top: 0; }\n  /* b */\n  c { top: 1px; }\n}\n', '@media print{b{top:0}c{top:1px}}'],
        ['@ の規則が直接持つ宣言の間', '@font-face {\n  font-family: x; /* a */\n  src: local("x");\n}\n', '@font-face{font-family:x;src:local("x")}'],
        ['閉じ波括弧の直前のセミコロンと、空の宣言', 'a { ; color: red;; margin: 0 ; }', 'a{color:red;margin:0}'],
        ['プロパティ名とコロンの間の空白', 'a { color : red; --x :  1px }', 'a{color:red;--x:1px}'],
        ['プロパティ名の末尾の 16 進で逃がした文字の、区切りの空白 (コロンも区切りになる)', 'a { --x\\3a  : red }', 'a{--x\\3a:red}'],
        ['空の CSS 変数の、空白 1 つを越える分', 'a { --x:  \n ; color: red; --y:  }', 'a{--x: ;color:red;--y: }'],
        ['空の CSS 変数の、空白のない形', 'a { --x:; color: red; --y:}', 'a{--x:;color:red;--y:}'],
        ['末尾の改行', 'a{top:0}\n', 'a{top:0}'],
        ['コメントと空白だけの文字', ' /* a */\n', ''],
    ])('%s', (_name, css, expected) => {
        expect(compactCss(css)).toBe(expected);
        expect(compactCss(expected)).toBe(expected);
    });
});

describe('触らないもの', () => {
    it.each([
        ['二重引用符の文字列の中の空白、セミコロン、波括弧、コメントの形', 'a { content: "  ;}/* x */{  "; top: 0 }', 'a{content:"  ;}/* x */{  ";top:0}'],
        ['引用符の文字列の中の、逃がした引用符', "a { content: '\\'}  ;'; top: 0 }", "a{content:'\\'}  ;';top:0}"],
        ['セレクタの中の空白と、カンマの後ろの空白', 'a :is(b,  c) ,  d > e { top: 0 }', 'a :is(b,  c) ,  d > e{top:0}'],
        ['属性のセレクタの文字列', 'a[title="{ ; }"] { top: 0 }', 'a[title="{ ; }"]{top:0}'],
        ['逃がした文字と、逃がした末尾の空白', '.a\\{b\\  { top: 0 }', '.a\\{b\\ {top:0}'],
        ['@ の条件の中の空白', '@supports  (top:  0)  and (left: 0) { a { top: 0 } }', '@supports  (top:  0)  and (left: 0){a{top:0}}'],
        ['値の中の空白と改行', 'a { font: 1px/2\n    serif;  margin: 0  auto }', 'a{font:1px/2\n    serif;margin:0  auto}'],
        ['CSS 変数の値の中の空白とカンマ', 'a { --x: 0 0  1px , 2px; color: color-mix(in srgb,  red 50%, var(--y,  blue)) }', 'a{--x:0 0  1px , 2px;color:color-mix(in srgb,  red 50%, var(--y,  blue))}'],
        ['括弧の中のセミコロンとコロン', 'a { background: url(data:image/png;base64,AA==); top: 0 }', 'a{background:url(data:image/png;base64,AA==);top:0}'],
        ['important の書き方', 'a { top: 0 !important; left: 0! important }', 'a{top:0 !important;left:0! important}'],
        ['プロパティ名の末尾の、逃がした空白', 'a { --x\\ : red; color: blue }', 'a{--x\\ :red;color:blue}'],
        ['プロパティ名の末尾の、逃がした空白のあとの空白', 'a { --x\\   : red; color: blue }', 'a{--x\\ :red;color:blue}'],
        ['プロパティ名の中の、逃がしたコロン', 'a { --x\\:y : red; color: blue }', 'a{--x\\:y:red;color:blue}'],
        ['プロパティ名の中の、16 進で逃がした文字と、それを区切る空白', 'a { --x\\3a y : red; color: blue }', 'a{--x\\3a y:red;color:blue}'],
        ['引用符で囲んだ url() の中のコメントの形', 'a { background: url("https://example.com/*.png"); top: 0 }', 'a{background:url("https://example.com/*.png");top:0}'],
        ['重ねて書いた宣言と、同じ規則の繰り返しと、空の規則', 'a { top: 0; top: 0 } a { top: 0 } b { }', 'a{top:0;top:0}a{top:0}b{}'],
    ])('%s', (_name, css, expected) => {
        expect(compactCss(css)).toBe(expected);
        expect(compactCss(expected)).toBe(expected);
    });
});

it('逃がした空白で終わるプロパティ名は、1 回でも 2 回でも、コロンと次の宣言が残る', () => {
    const once = compactCss('a { --x\\ : red; color: blue }');
    expect(once).toBe('a{--x\\ :red;color:blue}');
    expect(compactCss(once)).toBe(once);
});

// どれも 2 行目に誤りを置く。文の行の番号が、数えた行と合っていることを見る
describe('削らずに、行の番号をつけて失敗するもの', () => {
    it.each([
        ['セレクタの途中のコメント (前後をつなぐ形)', '.a/**/.b { top: 0 }'],
        ['セレクタの途中のコメント (前後を離す形)', 'a/**/b { top: 0 }'],
        ['セレクタの途中の、空白に挟まれたコメント', 'a /* x */ b { top: 0 }'],
        ['@ の条件の途中のコメント', '@media (min-width:/**/1px) { a { top: 0 } }'],
        ['プロパティ名の途中のコメント', 'a { to/**/p: 0 }'],
        ['値の途中のコメント', 'a { margin: 1px/**/2px }'],
        ['閉じていないコメント', 'a { top: 0 } /* x'],
        ['閉じていない文字列', 'a { content: "x }'],
        ['改行で切れた文字列', 'a { content: "x\n"; top: 0 }'],
        ['閉じていない丸括弧', 'a { top: calc(1px }'],
        ['閉じていない角括弧', 'a[b { top: 0 }'],
        ['組にならない括弧', 'a { top: calc(1px] }'],
        ['閉じていない波括弧', 'a { top: 0'],
        ['閉じていない @ の規則の波括弧', '@media print { a { top: 0 }'],
        ['余分な閉じ波括弧', 'a { top: 0 } }'],
        ['コロンのない宣言', 'a { color }'],
        ['プロパティ名のない宣言', 'a { : red }'],
        ['値のない宣言', 'a { color: ; top: 0 }'],
        ['値のない宣言 (-- で始まらない名前)', 'a { -x: ; top: 0 }'],
        ['プロパティ名の中の、逃がしていない空白', 'a { --x y: 0 }'],
        ['プロパティ名の中の、改行の前の逆斜線', 'a { --x\\\n: 0 }'],
        ['セレクタのない規則', '{ top: 0 }'],
        ['波括弧の続かないセレクタ', 'a, b'],
        ['波括弧のない @ の規則 (@import)', '@import "x.css";'],
        ['波括弧のない @ の規則 (@charset)', '@charset "utf-8";'],
        ['宣言のあとに入れ子にした規則', 'a { top: 0; b { top: 0 } }'],
        ['宣言の前に入れ子にした規則', 'a { b { top: 0 } top: 0 }'],
        ['& で始まる入れ子の規則', 'a { &:hover { top: 0 } }'],
        ['規則の中の @ の規則', 'a { @media print { top: 0 } }'],
    ])('%s', (_name, css) => {
        expect(() => compactCss(`x { top: 0 }\n${css}`)).toThrow(/(?<!\d)2 行目/);
    });
});

describe('誤りの行の番号は、CSS の改行の種類によらない', () => {
    it.each([
        ['LF', '\n', 2],
        ['CRLF (1 回と数える)', '\r\n', 2],
        ['CR だけ', '\r', 2],
        ['FF', '\f', 2],
        ['CR だけの 2 回', '\r\r', 3],
        ['混ざったもの (CR、CRLF、FF、LF)', '\r\r\n\f\n', 5],
    ])('%s', (_name, lineBreak, line) => {
        expect(() => compactCss(`a{}${lineBreak}.b/**/.c{color:red}`)).toThrow(new RegExp(`^CSS の ${line} 行目: `));
    });

    it('文字列の中で逃がした CRLF も 1 回と数える', () => {
        expect(() => compactCss('a{content:"x\\\r\ny"}\r\n.b/**/.c{color:red}')).toThrow(/^CSS の 3 行目: /);
    });
});

describe('コメントの形で止めるときの文', () => {
    it.each([
        ['引用符のない url()', 'a { background: url(https://example.com/*.png) }'],
        ['大文字と、前の空白', 'a { background: URL( https://example.com/*.png) }'],
    ])('%s は、値の一部かもしれないことと、引用符で囲めば通ることを書く', (_name, css) => {
        expect(() => compactCss(css)).toThrow(/^CSS の 1 行目: .*url\(\).*値の一部.*引用符で囲/);
    });

    it.each([
        ['引用符で囲んだ url() の後ろ', 'a { background: url("x.png" /* y */) }'],
        ['url で終わる別の名前の関数', 'a { background: my-url(/* y */ 1px) }'],
        ['url() の外', 'a { background: url(x.png) /* y */ red }'],
    ])('%s は、コメントがあると書く', (_name, css) => {
        expect(() => compactCss(css)).toThrow(/^CSS の 1 行目: .*途中にコメントがある/);
    });
});
