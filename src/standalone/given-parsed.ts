// 書き出しに渡された解析の結果 (parsed) が、原文を解析した結果と同じかを見る。違ってよいのは画像の URL だけ。
// 差分は原文どうしを比べて作るので、描くドキュメントがそれと違うと、別のノードに印が付いたり、比べた線と描く線がずれたりする。
import { decorateParsed, type OutlineNode, type ParsedDocument, type RawParsedDocument } from '../parse/document';
import { isRecord } from '../model/util';
import { callJson } from '../wasm/boundary';

// ページが読む形にした parsed。ページが読むのは JSON の文字にして埋めたものなので、抜けた要素や undefined のように、文字にすると
// 変わる値も見分けられるよう、文字にしてから読み戻す。渡されたものは 1 度だけこの形にし、照合するのも埋めるのもそれにする
// (読むたびに値の替わる getter や toJSON があると、照合した値とは別の値がページに入る)
export const embedded = (parsed: ParsedDocument): ParsedDocument => JSON.parse(JSON.stringify(parsed) ?? 'null') as ParsedDocument;

// 違う所の呼び名。同じなら null。page は、渡された parsed をページが読む形 (embedded) にしたもの
export function changedPart(page: ParsedDocument, source: string): string | null {
    const raw = callJson<RawParsedDocument>('parse_document', { source });
    const expected = embedded(decorateParsed(raw));
    if (!isRecord(page)) return '全体';
    // キーの順の違いも見る (グループの定義の順は、枠の内と外を決める)
    if (JSON.stringify(page.frontmatter) !== JSON.stringify(expected.frontmatter)) return 'frontmatter';
    for (const key of ['extracted', 'styleUrls', 'taskIcons'] as const) if (!isSame(page[key], expected[key])) return key;
    const nodes: readonly unknown[] = Array.isArray(page.nodes) ? page.nodes : [];
    if (nodes.length !== expected.nodes.length) return `ノードの数 (${nodes.length} と ${expected.nodes.length})`;
    for (const [index, node] of expected.nodes.entries()) {
        const found = nodes[index];
        const key = isRecord(found) ? changedField(found, node, raw.nodes[index] as OutlineNode) : '中身';
        if (key !== null) return `ノード ${node.id}「${node.refText}」の ${key}`;
    }
    return null;
}

// 数式とコードの飾りは、ライブラリが届く前に解析した結果には付いていない。どちらの形でも同じ中身とみなす
function changedField(given: Partial<Record<keyof OutlineNode, unknown>>, decorated: OutlineNode, plain: OutlineNode): string | null {
    for (const key of Object.keys(decorated) as Array<keyof OutlineNode>) {
        const isHtml = key === 'html' || key === 'details';
        if (isHtml ? !isSameHtml(given[key], decorated[key]) && !isSameHtml(given[key], plain[key]) : !isSame(given[key], decorated[key])) return key;
    }
    return null;
}

function isSame(a: unknown, b: unknown): boolean {
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => isSame(item, b[index]));
    if (!isRecord(a) || !isRecord(b)) return a === b;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && isSame(a[key], b[key]));
}

const isSameHtml = (a: unknown, b: string | null): boolean => a === b || (typeof a === 'string' && typeof b === 'string' && withoutImageUrls(a) === withoutImageUrls(b));

// 画像の URL を外した HTML。DOM のある所では、書き換えるときに要素にしてから文字に戻したもの (引用符や閉じ方の書き方が変わる) も、
// 同じ形にそろう。template の中の画像は読み込まれず、スクリプトも動かない。
// どちらでも、画像の要素にならない字 (コメント、文字として読む要素の中、属性の値) は、そのまま残して比べる。
// CDATA は SVG と数式の中でだけ文字になる。DOM がなければ中かどうかを読み分けられないので、URL を外さない (URL も同じであることを求める)
function withoutImageUrls(html: string): string {
    if (typeof document === 'undefined') {
        if (html.includes('<![CDATA[')) return html;
        return html.replace(MARKUP, (markup) => (IMAGE_START.test(markup) ? markup.replace(ATTRIBUTE, (attribute, name: string) => (name.toLowerCase() === 'src' ? '' : attribute)) : markup));
    }
    const template = document.createElement('template');
    template.innerHTML = html;
    for (const image of template.content.querySelectorAll('img')) image.removeAttribute('src');
    return template.innerHTML;
}

// 頭から順に読む、HTML のひとまとまり: コメント、中を文字として読む要素 (閉じタグまで)、ほかのタグ 1 つ
const REST_OF_TAG = String.raw`(?=[\s/>])(?:[^>=]|=\s*"[^"]*"|=\s*'[^']*'|=(?!\s*["']))*>`;
const MARKUP = new RegExp(
    [
        '<!--(?:-?>|[^]*?(?:--!?>|$))',
        '<[!?][^>]*>',
        `<(textarea|title|style|script|xmp|iframe|noembed|noframes|noscript)${REST_OF_TAG}[^]*?(?:</\\1(?=[\\s/>])|$)`,
        `<plaintext${REST_OF_TAG}[^]*`,
        `</?[a-z][^\\s/>]*${REST_OF_TAG}`,
    ].join('|'),
    'gi',
);
const IMAGE_START = /^<img(?=[\s/>])/i;
const ATTRIBUTE = /\s+([^\s=>"'/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?/g;
