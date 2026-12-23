// ボタンの右に開く選択肢 (道具箱の詳細表示)。今の値に印 (aria-checked) を付ける。
// ポインタを乗せて開いたものは、ボタンと選択肢から離れて少し待つと閉じ、押して開いたものは開いたままにして、もう 1 度押すと閉じる。
// 選んだら閉じる。位置の大半は見た目の側で、上の辺をボタンにそろえる値だけをここで付ける。
// 選ばれた値を知らせるだけで、操作はしない (選択肢の外の押下と Esc で閉じるかは知らせた側が決める)

// 選択肢 1 つ。data は要素に付ける data-* (受け入れの試験が選択肢を指すのに使う)
export interface FlyoutOption<T> {
    value: T;
    label: string;
    title: string;
    data: Readonly<Record<string, string>>;
}

// ポインタで開いた選択肢が、ボタンと選択肢から離れてから閉じるまでの待ち (ミリ秒)
const FLYOUT_CLOSE_DELAY = 300;

// 選択肢の開き方。hover はポインタを乗せて開いた、pinned は押して開いた
type FlyoutState = 'closed' | 'hover' | 'pinned';

export class Flyout<T> {
    readonly element: HTMLDivElement;
    private readonly items: Array<[T, HTMLButtonElement]> = [];
    private state: FlyoutState = 'closed';
    private closeTimer = 0;
    // 開くボタン
    private opener: HTMLElement | null = null;

    constructor(
        label: string,
        options: readonly FlyoutOption<T>[],
        onChoose: (value: T) => void,
    ) {
        this.element = document.createElement('div');
        this.element.className = 'mdag-editor-flyout';
        this.element.setAttribute('role', 'menu');
        this.element.setAttribute('aria-label', label);
        this.element.hidden = true;
        for (const entry of options) {
            const option = document.createElement('button');
            option.type = 'button';
            option.className = 'mdag-editor-flyout-item';
            for (const [key, value] of Object.entries(entry.data)) option.dataset[key] = value;
            option.title = entry.title;
            option.setAttribute('role', 'menuitemradio');
            option.setAttribute('aria-checked', 'false');
            option.textContent = entry.label;
            option.addEventListener('click', () => {
                this.close();
                onChoose(entry.value);
            });
            this.element.append(option);
            this.items.push([entry.value, option]);
        }
        this.element.addEventListener('pointerenter', () => window.clearTimeout(this.closeTimer));
        this.element.addEventListener('pointerleave', () => this.scheduleClose());
    }

    get open(): boolean {
        return this.state !== 'closed';
    }

    // 今の値に印を付ける
    show(value: T): void {
        for (const [option, button] of this.items) button.setAttribute('aria-checked', String(option === value));
    }

    // 選択肢か、それを開くボタンの中の要素か
    contains(target: EventTarget | null): boolean {
        if (!(target instanceof Node)) return false;
        return this.element.contains(target) || (this.opener?.contains(target) ?? false);
    }

    // 開くボタンにする: ポインタを乗せたら開き (指は除く)、離れたら閉じる予約をする。押したら、押して開いたものなら閉じ、そうでなければ開いたままにする
    attach(button: HTMLElement): void {
        this.opener = button;
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', String(this.open));
        button.addEventListener('pointerenter', (event) => {
            if (event.pointerType === 'touch') return;
            window.clearTimeout(this.closeTimer);
            if (this.state === 'closed') this.openAs('hover');
        });
        button.addEventListener('pointerleave', () => this.scheduleClose());
        button.addEventListener('click', () => {
            if (this.state === 'pinned') this.close();
            else this.openAs('pinned');
        });
    }

    close(): void {
        window.clearTimeout(this.closeTimer);
        if (this.state === 'closed') return;
        this.state = 'closed';
        this.element.hidden = true;
        this.opener?.setAttribute('aria-expanded', 'false');
    }

    // 開くボタンにそろえて開く
    private openAs(state: Exclude<FlyoutState, 'closed'>): void {
        window.clearTimeout(this.closeTimer);
        this.state = state;
        this.element.style.top = `${this.opener?.offsetTop ?? 0}px`;
        this.element.hidden = false;
        this.opener?.setAttribute('aria-expanded', 'true');
    }

    // ポインタで開いた選択肢だけ、少し待ってから閉じる (その間にボタンか選択肢へ戻れば閉じない)
    private scheduleClose(): void {
        if (this.state !== 'hover') return;
        window.clearTimeout(this.closeTimer);
        this.closeTimer = window.setTimeout(() => {
            if (this.state === 'hover') this.close();
        }, FLYOUT_CLOSE_DELAY);
    }
}
