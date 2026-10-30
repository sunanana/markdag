// 単体 HTML の試験で、配布物のランタイムとスタイルシートの代わりに既定として埋める固定の文字列。
// 今のビルドの配布物を埋めると、配布物を変えるたびに期待値のハッシュと長さが変わり、ほかの期待値が変わらないことを確かめられなくなるので、変わらない文字列にする。
// 入れる並びは 2 種類:
//   かつて埋めていた配布物の写しが実際に持っていた並び: `-->`、置換の特殊な並び ($& $1 $` $$)、タブ、日本語と記号 (… × → ◆)、U+0085、BOM、C0 の制御文字 (U+0002 U+0018 U+001F)。
//   埋めるときの逃がしの枝を全部通る並び:
//     ランタイム: `</script` の大文字と小文字の混ざり (小文字の `<\/script` に逃がす。末尾にも置く)、`<script` は `<!--` より前だけ (断らない境目)、
//     `</style` (script の中では逃がさない)、閉じタグになりかけの並び (`</scrip` のすぐあとが多バイトの字、`</ſcript`、短い `</scr`)。
//     スタイルシート: `</style` の大文字と小文字の混ざり (逃がす)、`<!--` のあとの `<script` (style では断らない)、`</script` (逃がさない)、
//     なりかけの並び (`</styl` のすぐあとが多バイトの字)。
//   両方: U+2028 / U+2029 (素材の JSON では逃がすが、ランタイムとスタイルシートでは逃がさない)、CRLF と CR だけの改行、サロゲートの対、置換の特殊な並びの $'。
// 起動の script を見分ける並び (`<script>` と改行) は入れない
import type { StandaloneRuntime } from '../../../src/standalone/page';

const script = [
    '/* 試験用のランタイムの代わり。図は描かない */',
    'var markdag = (function () {',
    '\tvar open = "<script>", OPEN = "<SCRIPT type=\'module\'>";',
    '\tvar comment = "<!-- 注釈 -->", end = "-->";',
    '\tvar close = "</script>", CLOSE = "</SCRIPT>", mixed = "</ScRiPt >", tabbed = "</script\t", broken = "</script',
    '";',
    '\tvar styleClose = "</style>", STYLE_CLOSE = "</STYLE>";',
    '\tvar near = "</scripţ", longS = "</ſcript>", short = "</scr";',
    '\tvar dollars = "$& $1 $` $\' $$";',
    '\tvar text = "日本語の文字 … × → ◆ \u{1f600}";',
    '\tvar controls = "\u0085﻿\u0002\u0018\u001f";',
    '\tvar separators = "a b c";\r',
    '\treturn { mountStandalone: function () {} };\r\t/* CR だけの改行の次の行 */',
    '})();',
    '// </Script',
].join('\n');

const style = [
    '/* 試験用のスタイルシートの代わり。日本語のコメント … × → ◆ */',
    '.markdag { --stand-in-close: "</style>"; color: #333; }',
    '.a::before { content: "</STYLE >"; }',
    '.a::after { content: "</StYlE\t"; }',
    '.b::before { content: "<!-- <script> --> </script> </SCRIPT>"; }',
    '.b::after { content: "</stylé </styl"; }',
    '.c::before { content: "$& $1 $` $\' $$"; }',
    '.c::after { content: "a b c \u0085﻿\u0002\u0018\u001f \u{1f600}"; }\r',
    '.d { color: red; }\r.e { color: blue; }',
    '',
].join('\n');

export const STAND_IN_DIST: StandaloneRuntime = { script, style };
