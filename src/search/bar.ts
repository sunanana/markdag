// 検索バー (図の右上に重ねる部品)。入力欄、件数、前へ、次へ、閉じる、切り替え 2 つ、一致の一覧と、読み上げの文を持つ。
// 何を出すかは呼ぶ側が渡し、打った文字、押したキーと行、切り替えを知らせる。検索の状態と図には触れない。
// 変換中 (IME) は文字を知らせず、確定したところで 1 回だけ知らせる。変換中のキーは入力欄に任せる。
// 入力欄のほかを押してもフォーカスを動かさない (打つのを続けられるように。Safari ではボタンを押すと図へ落ちるため)。
// 図にフォーカスがあるときに押されたら、呼ぶ側が入力欄へ移す
import type { HitKey } from './find';
import { barKey, inputKey, type SearchKey } from './keys';
import type { ResultRow, RowMark, RowPiece } from './rows';
import type { SearchSettings } from './session';

export interface BarContent {
    // 探す文字があるか。なければ件数を出さない
    searching: boolean;
    // 今の一致の番号 (1 から)。なければ null
    at: number | null;
    // 行は今の一致が替わっただけなら同じ配列を渡す (中身を比べずに済む)
    rows: readonly ResultRow[];
    current: HitKey | null;
    // 今の一致の行が見える所まで、一覧をスクロールするか。文書か枝の開閉が変わっただけなら false (使う人が送った所を保つ)
    follows: boolean;
    settings: SearchSettings;
}

export interface BarHandlers {
    onText(text: string): void;
    onKey(key: SearchKey): void;
    // 一覧の行を押した
    onPick(key: HitKey): void;
    onSettings(settings: SearchSettings): void;
}

interface Item {
    element: HTMLDivElement;
    // 今描いている中身 (同じなら組み直さない)
    drawn: string;
}

const MARK_LABEL: Record<RowMark, string> = { details: '詳細', tags: 'タグ', group: 'グループ', closed: '閉じた枝' };
// 一覧の高さは図の高さに合わせる (図の要素の中の px)
const LIST_HEIGHT = { share: 0.4, min: 96, max: 260 };
// 一覧の上下の余白 (見た目の規則と同じ)
const LIST_PADDING = 4;
const ICONS = { previous: 'M8 13V3.5M4 7.5l4-4 4 4', next: 'M8 3v9.5M4 8.5l4 4 4-4', close: 'M4 4l8 8M12 4l-8 8' };

// 要素の id を、ページの中で重ならないようにする連番
let barSerial = 0;

function textBlock(tag: 'div' | 'span', className: string, text?: string): HTMLElement {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function iconButton(icon: keyof typeof ICONS, label: string, title: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mdag-search-button';
    button.setAttribute('aria-label', label);
    button.title = title;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[icon]);
    svg.append(path);
    button.append(svg);
    return button;
}

function piecesIn(element: HTMLElement, pieces: readonly RowPiece[]): HTMLElement {
    element.append(
        ...pieces.map(({ text, hit }) => {
            if (!hit) return document.createTextNode(text);
            const mark = document.createElement('mark');
            mark.textContent = text;
            return mark;
        }),
    );
    return element;
}

function rowParts({ title, marks, path, excerpt, detailCount }: ResultRow): HTMLElement[] {
    const head = textBlock('div', 'mdag-search-head');
    head.append(piecesIn(textBlock('span', 'mdag-search-name'), title), ...marks.map((mark) => textBlock('span', 'mdag-search-mark', MARK_LABEL[mark])));
    const parts = [head];
    if (path !== '') parts.push(textBlock('div', 'mdag-search-path', path));
    if (excerpt === null) return parts;
    const quote = textBlock('div', 'mdag-search-quote');
    quote.append(piecesIn(textBlock('div', 'mdag-search-excerpt'), excerpt));
    if (detailCount > 1) quote.append(textBlock('div', 'mdag-search-more', `詳細に ${detailCount} か所`));
    parts.push(quote);
    return parts;
}

export class SearchBar {
    readonly element: HTMLDivElement;
    private readonly input: HTMLInputElement;
    private readonly count: HTMLElement;
    private readonly moves: readonly HTMLButtonElement[];
    private readonly details: HTMLInputElement;
    private readonly folded: HTMLInputElement;
    private readonly list: HTMLDivElement;
    private readonly status: HTMLElement;
    private readonly serial = (barSerial += 1);
    private readonly items = new Map<HitKey, Item>();
    private itemSerial = 0;
    private rows: readonly ResultRow[] = [];
    private current: HitKey | null = null;
    private statusText = '';
    private composing = false;
    // 変換を確定したのと同じ処理の中か。確定の Enter が、変換中の印のない普通の Enter として続けて届いても受けない
    private committing = false;

    constructor(
        private readonly handlers: BarHandlers,
        apple: boolean,
    ) {
        this.element = document.createElement('div');
        this.element.className = 'mdag-search';
        this.element.setAttribute('role', 'search');
        this.element.setAttribute('aria-label', '図の中を検索');

        this.list = document.createElement('div');
        this.list.className = 'mdag-search-list';
        this.list.id = `mdag-search-${this.serial}-list`;
        this.list.setAttribute('role', 'listbox');
        this.list.setAttribute('aria-label', '一致の一覧');
        // スクロールする要素に Tab で止まるブラウザがある。行へは入力欄の矢印で移る
        this.list.tabIndex = -1;

        this.input = document.createElement('input');
        // type="search" にすると、Safari が消すボタンと Esc で消す動きを足す
        this.input.type = 'text';
        this.input.className = 'mdag-search-input';
        this.input.autocomplete = 'off';
        this.input.spellcheck = false;
        this.input.enterKeyHint = 'search';
        this.input.setAttribute('aria-label', '検索する文字');
        this.input.setAttribute('aria-controls', this.list.id);

        this.count = textBlock('span', 'mdag-search-count');
        this.count.setAttribute('aria-hidden', 'true');
        const previous = iconButton('previous', '前の一致へ', '前の一致へ (Shift+Enter)');
        const next = iconButton('next', '次の一致へ', '次の一致へ (Enter)');
        const close = iconButton('close', '検索を閉じる', '閉じる (Esc)');
        this.moves = [previous, next];
        previous.addEventListener('click', () => handlers.onKey('previous'));
        next.addEventListener('click', () => handlers.onKey('next'));
        close.addEventListener('click', () => handlers.onKey('close'));
        const row = textBlock('div', 'mdag-search-row');
        row.append(this.input, this.count, previous, next, close);

        const options = textBlock('div', 'mdag-search-options');
        const option = (label: string): HTMLInputElement => {
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.addEventListener('change', () => handlers.onSettings({ details: this.details.checked, folded: this.folded.checked }));
            const holder = document.createElement('label');
            holder.append(box, label);
            // 文字の所を押すとチェックボックスへフォーカスを移すブラウザがあるので、label に任せずに切り替える
            holder.addEventListener('click', (event) => {
                if (event.target === box) return;
                event.preventDefault();
                box.click();
            });
            options.append(holder);
            return box;
        };
        this.details = option('詳細も探す');
        this.folded = option('畳まれているノードも探す');

        this.status = textBlock('span', 'mdag-search-status');
        this.status.setAttribute('role', 'status');
        this.element.append(row, options, this.list, this.status);

        this.listenText();
        this.listenKeys(apple);
        this.element.addEventListener('mousedown', (event) => {
            if (event.target !== this.input) event.preventDefault();
        });
        this.list.addEventListener('click', (event) => {
            const key = this.keyAt(event.target);
            if (key !== null) handlers.onPick(key);
        });
    }

    // その要素のある、一覧の行の一致。行の中でなければ null
    keyAt(target: EventTarget | null): HitKey | null {
        const item = target instanceof Element ? target.closest<HTMLElement>('.mdag-search-item') : null;
        return item !== null && this.list.contains(item) ? (item.dataset.key ?? null) : null;
    }

    // 覚えていた文字を入力欄に入れる。入力欄の値を書くのはここだけ (変換の途中に描き直しても、打っている文字を消さない)
    fill(text: string): void {
        this.input.value = text;
    }

    // 入力欄にフォーカスを置き、文字を全部選ぶ
    focus(): void {
        this.takeFocus();
        this.input.select();
    }

    // 入力欄にフォーカスを置くだけ。続けて打つ文字で、入れてある文字を消さない
    takeFocus(): void {
        this.input.focus({ preventScroll: true });
    }

    // figureHeight は図の領域の高さ (図の要素の中の px)
    render({ searching, at, rows, current, follows, settings }: BarContent, figureHeight: number): void {
        const count = rows.length;
        this.element.toggleAttribute('data-empty', searching && count === 0);
        this.count.textContent = !searching ? '' : count === 0 || at === null ? `${count} 件` : `${at} / ${count}`;
        for (const button of this.moves) button.setAttribute('aria-disabled', String(count === 0));
        this.details.checked = settings.details;
        this.folded.checked = settings.folded;
        this.list.style.maxHeight = `${Math.min(LIST_HEIGHT.max, Math.max(LIST_HEIGHT.min, figureHeight * LIST_HEIGHT.share))}px`;
        this.renderList(rows, current, follows);
        const name = at === null ? '' : (rows[at - 1]?.title.map(({ text }) => text).join('') ?? '');
        this.statusText = !searching ? '' : at === null ? `${count} 件` : `${count} 件中 ${at} 件目 ${name}`;
        this.announce();
    }

    private renderList(rows: readonly ResultRow[], current: HitKey | null, follows: boolean): void {
        const replaced = rows !== this.rows;
        if (!replaced && current === this.current && !follows) return;
        if (replaced) this.syncRows(rows);
        for (const key of new Set([this.current, current])) {
            if (key !== null) this.items.get(key)?.element.setAttribute('aria-selected', String(key === current));
        }
        this.rows = rows;
        this.current = current;
        const selected = current === null ? undefined : this.items.get(current)?.element;
        if (!selected) {
            this.input.removeAttribute('aria-activedescendant');
            return;
        }
        this.input.setAttribute('aria-activedescendant', selected.id);
        if (follows) this.reveal(selected);
    }

    // 鍵の同じ行は要素を残し、中身の変わった行だけを書き換える。残る行を DOM の中で動かさない
    // (押している途中に文書が変わっても、離したときの click がその行に届くように)
    private syncRows(rows: readonly ResultRow[]): void {
        const wanted = new Set(rows.map(({ key }) => key));
        for (const [key, { element }] of this.items) {
            if (wanted.has(key)) continue;
            element.remove();
            this.items.delete(key);
        }
        let place = this.list.firstChild;
        for (const row of rows) {
            const item = this.items.get(row.key) ?? this.createItem(row.key);
            if (item.element === place) place = place.nextSibling;
            else this.list.insertBefore(item.element, place);
            const drawn = JSON.stringify(row);
            if (item.drawn === drawn) continue;
            item.drawn = drawn;
            item.element.replaceChildren(...rowParts(row));
        }
    }

    private createItem(key: HitKey): Item {
        const element = document.createElement('div');
        this.itemSerial += 1;
        // 鍵にはグループの id が入り、どんな文字もあり得るので、要素の id には使わない
        element.id = `mdag-search-${this.serial}-${this.itemSerial}`;
        element.className = 'mdag-search-item';
        element.dataset.key = key;
        element.setAttribute('role', 'option');
        element.setAttribute('aria-selected', 'false');
        const item: Item = { element, drawn: '' };
        this.items.set(key, item);
        return item;
    }

    // 行が一覧の中で見える所まで、一覧だけをスクロールする
    private reveal({ offsetTop, offsetHeight }: HTMLElement): void {
        const { scrollTop, clientHeight } = this.list;
        const top = offsetTop - LIST_PADDING;
        const bottom = offsetTop + offsetHeight + LIST_PADDING;
        if (top < scrollTop) this.list.scrollTop = top;
        else if (bottom > scrollTop + clientHeight) this.list.scrollTop = bottom - clientHeight;
    }

    // 読み上げの文は変わったときだけ書く。変換中は、打っている文字の読み上げに割り込まない
    private announce(): void {
        if (!this.composing && this.status.textContent !== this.statusText) this.status.textContent = this.statusText;
    }

    private listenText(): void {
        // ブラウザの取り消しは頁に 1 つしかなく、ほかの欄で打った分を戻し切ると、ここに打った文字を戻してフォーカスまで奪うことがある。
        // ほかへ移ったら取り消しの記録を捨てる。type を変えると、値を残したまま捨てられる
        this.input.addEventListener('blur', ({ relatedTarget }) => {
            // ウィンドウを切り替えただけなら、戻って続きを打てるよう残す
            if (this.input.matches(':focus') || (relatedTarget instanceof Node && this.element.contains(relatedTarget))) return;
            this.input.type = 'search';
            this.input.type = 'text';
        });
        this.input.addEventListener('compositionstart', () => (this.composing = true));
        // 確定のあとに input が続くブラウザと続かないブラウザがある。同じ文字を 2 回知らせても、呼ぶ側では何も起きない
        this.input.addEventListener('compositionend', () => {
            this.composing = false;
            this.committing = true;
            window.setTimeout(() => (this.committing = false), 0);
            this.handlers.onText(this.input.value);
            this.announce();
        });
        this.input.addEventListener('input', (event) => {
            if (!this.composing && !(event as InputEvent).isComposing) this.handlers.onText(this.input.value);
        });
    }

    private listenKeys(apple: boolean): void {
        this.element.addEventListener('keydown', (event) => {
            const key = event.target === this.input ? inputKey(event, apple) : barKey(event, apple);
            if (key === null || this.composing) return;
            event.preventDefault();
            // 検索を閉じるだけにし、図とアプリの Esc を動かさない
            if (key === 'close') event.stopPropagation();
            if (!(this.committing && event.key === 'Enter')) this.handlers.onKey(key);
        });
    }
}
