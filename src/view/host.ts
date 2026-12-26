// 図を置いた要素 (root) の持ち主と、markdag が書く前の値の控え。
// root は使う側のもので、図を捨てても残る。1 つの root に生きている図は 1 つだけとし、markdag が root に書く class、属性、高さは
// 全部ここを通して書き、戻すのもここだけにする。
// 戻すのは、値と効き方。class と style の文字の書き方 (空白の数や並び) は、ブラウザがそろえた形になる。
// 高さは、持ち主が替わっても戻さずに引き継ぐ (いったん 0 に戻すと、ページが縮んでスクロールの位置が動く)

// 1 つの class か属性の、書く前の値と、最後に書いた値
interface Change<T> {
    before: T;
    last: T;
}

// owner が null なのは、書いたものを戻している途中 (まだ戻していない分は、その間に要素を取った Host が引き継ぐ)
interface Notes {
    owner: Host | null;
    classes: Map<string, Change<boolean>>;
    attributes: Map<string, Change<string | null>>;
    // 高さを付ける前の style.cssText。付けていなければ null
    height: string | null;
}

// 高さのない要素に描くと何も見えないので、そのときに与える高さ
const FALLBACK_HEIGHT = '480px';

const notesOf = new WeakMap<HTMLElement, Notes>();
const hosts = new WeakMap<object, Host>();

// 要素の高さが、ここで付けたもののままか
const hasFallback = ({ style }: HTMLElement): boolean => style.getPropertyValue('height') === FALLBACK_HEIGHT && style.getPropertyPriority('height') === '';

// スタイルの文字を、ブラウザが 1 回読み直した形にする。1 つずつ付けたスタイルとは !important の宣言の順が違うことがあるので、
// 比べるときは両方ともこの形にそろえる
function reread(text: string): string {
    const { style } = document.createElement('div');
    style.cssText = text;
    return style.cssText;
}

export class Host {
    // 作るだけでは要素に触れない。onTaken は、同じ要素をほかの Host が取ったときに 1 回呼ばれる
    constructor(
        private readonly element: HTMLElement,
        private readonly onTaken: () => void,
    ) {}

    // 今の持ち主か。持ち主でない間の書き込みと release は何もしない (片付いた図の操作が、新しい図の目印を変えないように)
    get held(): boolean {
        return this.notes !== null;
    }

    // 持ち主になる。前の持ち主の onTaken の中で、また別の Host が同じ要素を取ることがある。そのときはあとから取ったほうが持ち主のまま
    claim(): void {
        const known = notesOf.get(this.element);
        const notes: Notes = known ?? { owner: this, classes: new Map(), attributes: new Map(), height: null };
        const previous = notes.owner;
        notes.owner = this;
        notesOf.set(this.element, notes);
        if (previous === this) return;
        try {
            previous?.onTaken();
        } catch (error) {
            // 前の図の後始末の誤りで、新しい図が描けなくならないように
            console.error('markdag: 同じ要素の前の図の片付けに失敗しました', error);
        }
        if (this.notes === null || !this.restoreMarks(notes)) return;
        // 使う側が替えた高さは、使う側のものとして残す
        if (!hasFallback(this.element)) notes.height = null;
    }

    setClass(name: string, on: boolean): void {
        const { notes, element } = this;
        if (notes === null) return;
        const before = element.classList.contains(name);
        const change = notes.classes.get(name);
        if (change) change.last = on;
        if (before === on) return;
        if (!change) notes.classes.set(name, { before, last: on });
        // 要素に書くのは控えたあと。書いた所でアプリのコードが動き、ほかの Host がこの要素を取ることがある (class の変化を見張るカスタム要素)
        element.classList.toggle(name, on);
    }

    // null は外す
    setAttribute(name: string, value: string | null): void {
        const { notes, element } = this;
        if (notes === null) return;
        const before = element.getAttribute(name);
        const change = notes.attributes.get(name);
        if (change) change.last = value;
        if (before === value) return;
        if (!change) notes.attributes.set(name, { before, last: value });
        writeAttribute(element, name, value);
    }

    // 要素に高さがなければ、図が見える高さを付ける
    ensureHeight(): void {
        const { notes, element } = this;
        if (notes === null || element.clientHeight > 0) return;
        // class と同じく、要素に書く前に控える。書いた所でアプリが別の高さに替えたら、使う側の高さとして残る
        notes.height ??= element.style.cssText;
        element.style.setProperty('height', FALLBACK_HEIGHT);
    }

    // 書いたものを全部戻し、持ち主をやめる
    release(): void {
        const { notes, element } = this;
        if (notes === null) return;
        notes.owner = null;
        if (!this.restoreMarks(notes)) return;
        notesOf.delete(element);
        if (notes.height === null || !hasFallback(element)) return;
        // class と同じく、別の要素で組み立てて 1 回で書く
        const { style } = document.createElement('div');
        style.cssText = notes.height;
        const before = style.getPropertyValue('height');
        const priority = style.getPropertyPriority('height');
        style.setProperty('height', FALLBACK_HEIGHT);
        // 書く前のスタイルに高さを足しただけなら、丸ごと戻す。高さだけを戻すと、同じ寸法を決める block-size などとの順が入れ替わる
        if (reread(style.cssText) === reread(element.style.cssText)) style.cssText = notes.height;
        else {
            style.cssText = element.style.cssText;
            style.setProperty('height', before, priority);
        }
        // 属性の文字ではなくスタイルとして書く。属性のスタイルを禁じたページでは、文字を書いても効かない。空になるなら属性ごと外す
        if (style.cssText === '') writeAttribute(element, 'style', null);
        else element.style.cssText = style.cssText;
    }

    private get notes(): Notes | null {
        const notes = notesOf.get(this.element);
        return notes?.owner === this ? notes : null;
    }

    // class と属性を戻す。戻すのは、今の値が markdag の最後に書いたもののままのときだけ (使う側があとから書き換えた値は残す)。
    // 書いた所でほかの Host が要素を取ったら、残りはその Host が戻しているので、そこでやめて false を返す
    private restoreMarks(notes: Notes): boolean {
        const { element } = this;
        const { owner } = notes;
        const kept = (): boolean => notesOf.get(element) === notes && notes.owner === owner;
        if (notes.classes.size > 0) {
            // 別の要素で組み立てて、class は 1 回で書く
            const wanted = document.createElement('div');
            writeAttribute(wanted, 'class', element.getAttribute('class'));
            for (const [name, { before, last }] of notes.classes) if (wanted.classList.contains(name) === last) wanted.classList.toggle(name, before);
            notes.classes.clear();
            // 空の属性は残さない
            writeAttribute(element, 'class', wanted.getAttribute('class') || null);
            if (!kept()) return false;
        }
        for (const [name, { before, last }] of [...notes.attributes]) {
            notes.attributes.delete(name);
            if (element.getAttribute(name) === last) writeAttribute(element, name, before);
            if (!kept()) return false;
        }
        return true;
    }
}

// 値が同じなら書かない (null は外す)。style を外すときも、先に今の文字を読むここを通す
// (読まずに removeAttribute だけを呼ぶと、スタイルとして書いた直後の要素に空の style が残るブラウザがある)
function writeAttribute(element: HTMLElement, name: string, value: string | null): void {
    if (element.getAttribute(name) === value) return;
    if (value === null) element.removeAttribute(name);
    else element.setAttribute(name, value);
}

// 図から持ち主を引けるようにする。図のメソッドにすると公開の型に出るので、図ごとの入れ物に置く。入れるのは、作られるときの図だけ
export function setHost(view: object, host: Host): void {
    hosts.set(view, host);
}

export function hostOf(view: object): Host | null {
    return hosts.get(view) ?? null;
}
