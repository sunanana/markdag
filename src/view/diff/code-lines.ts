// 差分のあるコードのブロックを、行の単位で描き直す。消えた行を元の場所に置き、変わった行は後の行を出して、行の中の違いだけに印を付ける。
// 色は、後のコードは今描いてあるものを行で分けて使い、前のコードは同じ色付けの関数をかけて付ける。
// 元のブロックには触らず、新しい要素を返す
import type { LineDiff } from '../../diff/diff';
import { highlightCode } from '../../parse/document';
import { baseLines, type CodePart } from './content-align';
import { DELETED, deletedSpan, FRAMED, GONE, INSERTED, insertBefore, wrapText } from './dom-marks';
import { staticContent } from './static-content';

// 差分の計算と同じ読み方で、描いてあるコードを行に分けた文字
export function drawnLines(block: Element): string[] {
    return linesIn(block).map((line) => line.textContent ?? '');
}

// block は、今描いてあるコードのブロック (pre)
export function redrawnCode(block: Element, part: CodePart): HTMLElement {
    const code = codeIn(block);
    const drawn = block.cloneNode(false) as HTMLElement;
    const holder = code === null ? drawn : (code.cloneNode(false) as HTMLElement);
    if (code !== null) drawn.append(holder);
    holder.append(...lineElements(part, linesIn(block)));
    if (part.op === 'change' && part.baseLanguage !== part.language) {
        drawn.classList.add(FRAMED);
        const note = document.createElement('span');
        note.className = 'mdag-diff-note';
        note.dataset.diffOnly = '';
        note.textContent = `${part.baseLanguage ?? 'なし'} → ${part.language ?? 'なし'}`;
        drawn.prepend(note);
    }
    return drawn;
}

// 丸ごと消えたコード
export function goneCode(part: CodePart): HTMLElement {
    const block = document.createElement('pre');
    block.className = GONE;
    const code = document.createElement('code');
    if (part.baseLanguage !== null) code.className = `language-${part.baseLanguage}`;
    code.append(...lineElements(part, []));
    block.append(code);
    return block;
}

function lineElements(part: CodePart, nextLines: DocumentFragment[]): HTMLElement[] {
    const before = coloredLines(baseLines(part), part.baseLanguage);
    const after = [...nextLines];
    return part.lines.map((line) => {
        const element = document.createElement('span');
        element.className = 'mdag-diff-row';
        const gone = line.op === 'insert' ? null : (before.shift() ?? null);
        const kept = line.op === 'delete' ? null : (after.shift() ?? null);
        if (line.op === 'delete') {
            element.classList.add(DELETED);
            element.setAttribute('role', 'deletion');
            element.dataset.diffOnly = '';
        } else if (line.op === 'insert') {
            element.classList.add(INSERTED);
            element.setAttribute('role', 'insertion');
        }
        element.append(kept ?? gone ?? '');
        if (line.op === 'change') markLine(element, line.parts);
        element.append('\n');
        return element;
    });
}

// 前のコードの行。色を付けられなければ文字だけ
function coloredLines(lines: string[], language: string | null): DocumentFragment[] {
    const colored = language === null ? null : highlightCode(`${lines.join('\n')}\n`, language);
    if (colored !== null) {
        const found = linesIn(staticContent(colored));
        if (found.length === lines.length && found.every((line, index) => line.textContent === lines[index])) return found;
    }
    return lines.map((line) => {
        const fragment = document.createDocumentFragment();
        fragment.append(line);
        return fragment;
    });
}

// 塊の中身を全部持つ code (書いた HTML の pre には、ないことがある)
function codeIn(block: Element): Element | null {
    const only = block.children.length === 1 ? block.firstElementChild : null;
    return only?.localName === 'code' && only.textContent === block.textContent ? only : null;
}

// 中身を行ごとに分けたコピー。行をまたぐ要素は、行の終わりで閉じて、次の行の頭で開き直す。最後の改行は行に数えない
function linesIn(root: Element | DocumentFragment): DocumentFragment[] {
    const lines: DocumentFragment[] = [document.createDocumentFragment()];
    // 今の行で開いてある、外から内への要素のコピー
    let copies: Element[] = [];
    let isLineStart = true;
    const breakLine = (): void => {
        lines.push(document.createDocumentFragment());
        copies = [];
        isLineStart = true;
    };
    const walk = (parent: Node, open: Element[]): void => {
        for (const child of parent.childNodes) {
            if (child instanceof Text) {
                child.data.split('\n').forEach((text, index) => {
                    if (index > 0) breakLine();
                    if (text === '') return;
                    copies.length = Math.min(copies.length, open.length);
                    for (let depth = copies.length; depth < open.length; depth += 1) {
                        const copy = (open[depth] as Element).cloneNode(false) as Element;
                        (copies.at(-1) ?? (lines.at(-1) as DocumentFragment)).append(copy);
                        copies.push(copy);
                    }
                    (copies.at(-1) ?? (lines.at(-1) as DocumentFragment)).append(text);
                    isLineStart = false;
                });
            } else if (child instanceof Element && child.localName === 'br') breakLine();
            else if (child instanceof Element) {
                // 前の兄弟のコピーを閉じる
                copies.length = Math.min(copies.length, open.length);
                walk(child, [...open, child]);
                copies.length = Math.min(copies.length, open.length);
            }
        }
    };
    const code = root instanceof Element ? codeIn(root) : null;
    walk(code ?? root, []);
    if (isLineStart) lines.pop();
    return lines;
}

// 後の行の、違いのある所に印を付ける。位置がずれないよう、後ろから付ける
function markLine(line: HTMLElement, parts: readonly LineDiff[]): void {
    let at = 0;
    const steps = parts.map((part) => {
        const from = at;
        if (part.op !== 'delete') at += part.text.length;
        return { part, from, to: at };
    });
    for (const { part, from, to } of steps.reverse()) {
        if (part.op === 'equal') continue;
        const texts = textsOf(line);
        if (part.op === 'insert') {
            for (const { node, start } of texts.reverse()) {
                const [first, last] = [Math.max(from, start), Math.min(to, start + node.length)];
                if (first < last) wrapText(node, first - start, last - start);
            }
            continue;
        }
        const found = texts.find(({ node, start }) => from < start + node.length) ?? null;
        const gone = deletedSpan(part.text);
        if (found === null) insertBefore(line, gone, null);
        else {
            const { node, start } = found;
            const next: Text = from > start ? node.splitText(from - start) : node;
            const target: Node = next.parentElement?.classList.contains(INSERTED) ? next.parentElement : next;
            insertBefore(target.parentNode as Node, gone, target);
        }
    }
}

// 消えた文字を除いた、文字のノードと始まりの位置
function textsOf(line: HTMLElement): Array<{ node: Text; start: number }> {
    const texts: Array<{ node: Text; start: number }> = [];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let start = 0;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (node.parentElement?.closest(`.${DELETED}`)) continue;
        texts.push({ node, start });
        start += node.length;
    }
    return texts;
}
