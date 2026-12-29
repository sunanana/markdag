// 書体があとから届いたときの描き直し。枠のラベルの幅は配置に渡しているので、書体が届いて幅が変われば配置し直し、変わらなければ何もしない。
// 頁は偽物で、箱はどれも同じ大きさ
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildModel, parseDocument } from '../src/index';
import { MarkdagView } from '../src/view/view';
import { FakeElement, fragment, openFakeFrames, openFakePage, text, type FakeFrames } from './search-dom';

const SOURCE = ['---', 'markdag:', '    groups:', '        build: { label: 開発, boundary: true }', '---', '# 流れ', '## 実装 %build', '- 画面', '## 公開'].join('\n');

let fonts: EventTarget;
let frames: FakeFrames;
let layouts: number;
let view: MarkdagView;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { document } = openFakePage(() => fragment(text('名前')));
    fonts = new EventTarget();
    Object.assign(document, { fonts });
    vi.stubGlobal('getComputedStyle', () => ({ font: '' }));
    frames = openFakeFrames();
    layouts = 0;
    view = new MarkdagView(new FakeElement('DIV', 'markdag') as unknown as HTMLElement, { onLayout: () => void (layouts += 1) });
    const parsed = parseDocument(SOURCE);
    view.setDocument(parsed, buildModel(parsed.nodes, parsed.frontmatter, SOURCE), false);
    frames.advance(50);
});

afterEach(() => {
    view.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

// 書体が替わって、字の幅が 1 字 12px になる
const widen = (): void => {
    vi.spyOn(FakeElement.prototype, 'getComputedTextLength').mockImplementation(function (this: FakeElement) {
        return this.textContent.length * 12;
    });
};
const arrive = (): void => {
    fonts.dispatchEvent(new Event('loadingdone'));
    frames.advance(50);
};

test('書体が届いて枠のラベルの幅が変わると、1 回だけ配置し直す', () => {
    const before = layouts;
    widen();
    arrive();
    expect(layouts).toBe(before + 1);
    arrive();
    expect(layouts).toBe(before + 1);
});

test('書体が届いても幅が変わらなければ、配置し直さない', () => {
    const before = layouts;
    arrive();
    expect(layouts).toBe(before);
});

test('図を片付けたあとに書体が届いても、何もしない', () => {
    const before = layouts;
    view.destroy();
    widen();
    arrive();
    expect(layouts).toBe(before);
    expect(frames.pending).toBe(0);
});
