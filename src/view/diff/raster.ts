// 図を描く細かさ。動く要素が図の中にあると、WebKit は図の層と、その中の合成の層を、図を縮めて見せていても原寸の細かさで描く。
// 大きな図の全体を見せると、描く面積が画面の何十倍にもなる。そこで、図の倍率を図の層と中身に分けて持つ: 中身を先に縮めて描き、
// 図の層は残りの倍率だけを持つ。2 つを掛けると元の倍率なので、見た目と場所は変わらない。
// ここが決めるのは中身に持たせる倍率だけで、図の層への書き込みは、表示位置を書く側が一緒に行う
export const RASTER = '--mdag-diff-raster';
// 倍率が変わらないまま、この時間 (ms) が過ぎたら描き直す
const SETTLE = 200;

export class RasterScale {
    private current: number | null = null;
    // ズームが止まるのを待っている間の、タイマーと、替えたあとの値
    private pending: { timer: ReturnType<typeof setTimeout>; wanted: number } | null = null;

    // onSettle は、ズームが止まって中身の倍率を替えたときに呼ぶ
    constructor(private readonly onSettle: () => void) {}

    // 中身に持たせる倍率
    get scale(): number {
        return this.current ?? 1;
    }

    // k は図の倍率。ズームの間は描き直さず、止まってから合わせる。原寸より大きくは描かない (ブラウザが拡大に合わせて描き直す)。
    // 半分より小さくなったときは待たない (細かいままだと、見えてくる範囲を描くほうが重い)。
    // 倍率 0 (隠れた図を全体表示にしたとき) では替えない。中身に 0 を持たせると、戻るときに残りの倍率を割り算で出せない
    follow(k: number): void {
        if (k === 0) return;
        const wanted = Math.min(1, k);
        this.stop();
        if (this.current === null || wanted < this.current / 2) this.current = wanted;
        else if (wanted !== this.current) this.pending = { timer: setTimeout(() => this.settle(), SETTLE), wanted };
    }

    // ズームが止まるのを待っているなら、待たずに今の倍率に合わせる
    settle(): void {
        const { pending } = this;
        if (pending === null) return;
        this.stop();
        this.current = pending.wanted;
        this.onSettle();
    }

    remove(): void {
        this.stop();
    }

    private stop(): void {
        if (this.pending !== null) clearTimeout(this.pending.timer);
        this.pending = null;
    }
}
