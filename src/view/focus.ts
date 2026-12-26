// フォーカスのある要素、document に届いた操作の相手、画面のある位置の要素を、図の要素 root から見た形で答える。
// Shadow DOM の中の図では、document から見えるのは外側の要素 (host) だけなので、図の中の要素かどうかをそのままでは見分けられない。
// 図が普通のページにあるときの答えは、document.activeElement、event.target、document.elementFromPoint のまま。
// 図は描いたあとに Shadow DOM の中へ移されることがあるので、root のいる所は呼ばれるたびに調べる

// ページのどこにもフォーカスがないか
export function isFocusNowhere(): boolean {
    return document.activeElement === null || document.activeElement === document.body;
}

// root と同じツリーの中の、フォーカスのある要素。フォーカスがそのツリーの外にあるか、どこにもなければ null
export function focusedIn(root: Element): Element | null {
    const shadow = shadowOf(root);
    return shadow === null ? document.activeElement : shadow.activeElement;
}

// 操作の相手の、root と同じツリーから見た要素。ノードの中の部品が自分の Shadow DOM を持てば、その外側の要素。
// closed の Shadow DOM の中は document の受け口からは分からないので、外側の要素を返す
export function targetIn(root: Element, event: Event): EventTarget | null {
    return innerTarget(root, event) ?? event.target;
}

// キーの相手。closed の Shadow DOM の中でも、フォーカスのある要素から分かる
export function keyTargetIn(root: Element, event: KeyboardEvent): EventTarget | null {
    return innerTarget(root, event) ?? shadowOf(root)?.activeElement ?? event.target;
}

// 画面の位置 (clientX、clientY) にあるいちばん上の、root と同じツリーの要素。何もないか、外側のツリーの要素に隠れていれば null。
// Shadow DOM の elementFromPoint は、外側から重なっている要素を見ずに答えるブラウザがあるので、document から 1 段ずつ中へたどる
export function elementAt(root: Element, x: number, y: number): Element | null {
    const shadow = shadowOf(root);
    if (shadow === null) return document.elementFromPoint(x, y);
    return elementAt(shadow.host, x, y) === shadow.host ? shadow.elementFromPoint(x, y) : null;
}

function innerTarget(root: Element, event: Event): EventTarget | undefined {
    const shadow = shadowOf(root);
    return shadow === null ? undefined : event.composedPath().find((item) => item instanceof Node && item.getRootNode() === shadow);
}

function shadowOf(root: Element): ShadowRoot | null {
    const tree = typeof root.getRootNode === 'function' ? root.getRootNode() : null;
    return typeof ShadowRoot === 'function' && tree instanceof ShadowRoot ? tree : null;
}
