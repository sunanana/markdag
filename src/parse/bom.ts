// 文書の先頭に続く BOM (U+FEFF)。解析は読み飛ばすので、行を書き換えるときは外して渡し、書き換えたあとに戻す

// 原文を、先頭に続く BOM と、その残りに分ける。BOM がなければ前は空
export function splitBom(source: string): [bom: string, text: string] {
    let length = 0;
    while (source[length] === '\uFEFF') length += 1;
    return [source.slice(0, length), source.slice(length)];
}
