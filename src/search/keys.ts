// 押されたキーを検索の操作に分ける (DOM を使わない)。フォーカスのある所 (入力欄、検索バーのほかの部品、図) ごとに受けるキーが違う。
// 変換中のキーはどれも操作にせず、入力欄に任せる。
export type SearchKey = 'open' | 'next' | 'previous' | 'close';

export interface KeyPress {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    isComposing: boolean;
    keyCode: number;
}

// macOS と iOS か。⌘ と Ctrl のどちらで受けるかを分ける
export function isApplePlatform(platform: string | undefined): boolean {
    return platform !== undefined && /Mac|iPhone|iPad|iPod/.test(platform);
}

// 検索バーの入力欄の中
export function inputKey(event: KeyPress, apple: boolean): SearchKey | null {
    if (isComposing(event)) return null;
    if (isPlain(event)) {
        if (event.key === 'Enter') return event.shiftKey ? 'previous' : 'next';
        if (event.key === 'ArrowDown' && !event.shiftKey) return 'next';
        if (event.key === 'ArrowUp' && !event.shiftKey) return 'previous';
    }
    return barKey(event, apple);
}

// 検索バーの入力欄のほか。ボタンと切り替えの上の Enter と矢印は、その部品に任せる
export function barKey(event: KeyPress, apple: boolean): SearchKey | null {
    if (isComposing(event)) return null;
    if (event.key === 'Escape') return isPlain(event) && !event.shiftKey ? 'close' : null;
    if (event.altKey || !(apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return null;
    // Caps Lock では Shift なしでも大文字が来る
    const key = event.key.toLowerCase();
    if (key === 'f') return event.shiftKey ? null : 'open';
    if (key === 'g') return event.shiftKey ? 'previous' : 'next';
    return null;
}

// 図にフォーカスがあるか、どこにもないとき
export function pageKey(event: KeyPress, apple: boolean): SearchKey | null {
    return barKey(event, apple);
}

// 変換を確定したキーが、確定のあとに keyCode 229 で届くブラウザがある
const isComposing = ({ isComposing: composing, keyCode }: KeyPress): boolean => composing || keyCode === 229;

const isPlain = ({ metaKey, ctrlKey, altKey }: KeyPress): boolean => !metaKey && !ctrlKey && !altKey;
