// 図が差分を出しているかの状態。なし、出している、薄れている (既読にして、消え終わるのを待つ) の 3 つのどれか。
// 既読は、頼まれたことだけを控えて、いま動いているコードが終わってから (次の microtask で) 始める。描画はどれも同期で終わるので、
// 描いている途中のアプリのコードから頼まれても、描き終えた図だけを相手にする。
// 薄れ終わりはタイマーで決める (CSS の動きの終わりの知らせは、隠れた図や動きを減らす設定では来ないことがある)。
// clearDiff の Promise は、薄れ終わっても、途中でドキュメントが替わっても、図が片付いても、必ず解決する
import type { DocumentDiff, NodeDiff } from '../../diff/diff';
import { runAll } from '../../run-all';
import type { ViewDiff } from './prepare';

interface Ending {
    promise: Promise<void>;
    resolve: () => void;
}
interface Fade extends Ending {
    timer: ReturnType<typeof setTimeout>;
}
// 頼まれて、まだ始めていない既読。fadeMs が 0 なら、薄れさせずに戻す。null は、呼ぶ側が長さを決めていない
interface Request extends Ending {
    fadeMs: number | null;
}

// 状態が変わったときに、図の側がすること
export interface DiffStateHost {
    // 今の図を何ミリ秒かけて薄れさせるか。0 なら、すぐ消す。既読を始めるときに、頼まれた長さ (決めていなければ null) を渡して聞く
    fadeTime: (asked: number | null) => number;
    // 印を fadeMs かけて薄れさせ始める
    fade: (fadeMs: number) => void;
    // 差分を消して、図をなしの形に戻す。状態をなしにしたあとに呼ぶ。faded は、時間をかけて薄れさせたあとか。
    // later に渡した関数 (アプリへの知らせ) は、Promise の解決まで済ませてから、片付けの途中で例外が出ていても呼ぶ
    // (知らせの中でアプリが新しい差分に更新しても、そのあとに片付けが残っていないように)
    end: (faded: boolean, later: (announce: () => void) => void) => void;
}

function newEnding(): Ending {
    let resolve = (): void => undefined;
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
}

// タイマーに渡せる最長のミリ秒 (これを超えると、すぐに鳴る)
const LONGEST_DELAY = 2 ** 31 - 1;

export class DiffState {
    private diff: ViewDiff | null = null;
    // 画面に残っている差分のうち、図に出る変化だけのもの
    private drawnPart: DocumentDiff | null = null;
    // その、ノードごとの変化 (後の番号)
    private nodes: ReadonlyMap<number, NodeDiff> = new Map();
    private request: Request | null = null;
    private fade: Fade | null = null;
    private waiting: (() => void) | null = null;

    constructor(private readonly host: DiffStateHost) {}

    // 出している差分。薄れている間は null
    get shown(): ViewDiff | null {
        return this.fade === null ? this.diff : null;
    }

    // 外に見せる差分。既読を頼まれたあとは、まだ始めていなくても、差分がないのと同じに見せる
    get unread(): ViewDiff | null {
        return this.request === null ? this.shown : null;
    }

    get part(): DocumentDiff | null {
        return this.drawnPart;
    }

    // 既読を頼まれて、まだ始めていないか
    get isRead(): boolean {
        return this.request !== null;
    }

    // 薄れているか、これから既読にするか
    get isFading(): boolean {
        return this.request !== null || this.fade !== null;
    }

    // 図に出る変化を決め直す
    limitTo(part: DocumentDiff | null): void {
        this.drawnPart = part;
        this.nodes = new Map(part?.nodes.map((node) => [node.id, node]));
    }

    nodeOf(id: number): NodeDiff | undefined {
        return this.nodes.get(id);
    }

    // これからドキュメントを替える。頼まれてまだ始めていない既読は、前の差分へのものなので捨てる。
    // このあと、替わるまでの間に頼まれた既読は、新しい差分に効く
    dropRequest(): void {
        const { request } = this;
        this.request = null;
        request?.resolve();
    }

    // ドキュメントが替わった。薄れている途中なら打ち切る
    replace(diff: ViewDiff | null): void {
        this.waiting = null;
        const fade = this.stopFade();
        // 薄れている間に頼まれた既読は、同じ Promise を持って、新しい差分が消えるのを待っている
        if (fade?.promise !== this.request?.promise) fade?.resolve();
        this.hold(diff);
    }

    // 頼まれてまだ始めていない既読は、始めるときに差分がないので、何もせずに解決する
    dispose(): void {
        this.replace(null);
    }

    // 差分を出していなくても控える (これから差分のある図に替わる途中のことがある)。始まるのを待っている間か、薄れている間に
    // 続けて頼まれたら同じ Promise を返し、どれかが 0 なら 0 にする (片付けの途中に頼まれたものは、別の既読になる)
    clear(fadeMs?: number): Promise<void> {
        const length = fadeMs === undefined ? null : Number.isFinite(fadeMs) && fadeMs > 0 ? Math.min(fadeMs, LONGEST_DELAY) : 0;
        if (this.request === null) {
            const { promise, resolve } = this.fade ?? newEnding();
            const request = (this.request = { fadeMs: length, promise, resolve });
            queueMicrotask(() => this.begin(request));
        } else if (length === 0) this.request.fadeMs = 0;
        return this.request.promise;
    }

    // なしに戻ったあとに 1 度だけ呼ぶ。覚えるのは最後の 1 つで、その前にドキュメントが替わるか片付けば呼ばない
    afterClear(run: () => void): void {
        this.waiting = run;
    }

    private hold(diff: ViewDiff | null): void {
        this.diff = diff;
        this.limitTo(diff?.diff ?? null);
    }

    // 頼まれた既読を始める。もう薄れている途中なら、続けるか、そこで終える
    private begin(request: Request): void {
        if (this.request !== request) return;
        this.request = null;
        const { fadeMs, promise, resolve } = request;
        if (this.fade !== null) {
            if (fadeMs === 0) this.finish(resolve);
            return;
        }
        const length = this.diff === null || fadeMs === 0 ? 0 : this.host.fadeTime(fadeMs);
        if (length === 0) return this.finish(resolve);
        this.fade = { timer: setTimeout(() => this.finish(resolve), length), promise, resolve };
        this.host.fade(length);
    }

    // 片付けの途中の例外は、残りを済ませてから、microtask かタイマーの中からそのまま投げて、ページに知らせる
    private finish(resolve: () => void): void {
        const hadDiff = this.diff !== null;
        const isFaded = this.stopFade() !== null;
        this.hold(null);
        let announce: (() => void) | null = null;
        runAll([
            () => {
                if (hadDiff) this.host.end(isFaded, (run) => (announce = run));
            },
            resolve,
            () => announce?.(),
            () => {
                const { waiting } = this;
                this.waiting = null;
                waiting?.();
            },
        ]);
    }

    private stopFade(): Fade | null {
        const { fade } = this;
        if (fade !== null) clearTimeout(fade.timer);
        this.fade = null;
        return fade;
    }
}
