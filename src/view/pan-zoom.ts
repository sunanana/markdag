// 図のパンとズーム。ホイール、マウス、指の入力を図の領域で受け取り、表示位置の値を持ち、替わるたびに知らせる。
// 層への書き込み、何を見る人の操作とみなすかの最後の判断、アプリから渡された数値の検査は、受け取る側が行う
import { isSameScale, parentScaleOf, type ParentScale } from './client-space';
import type { ViewTransform } from './view';

interface Point {
    readonly x: number;
    readonly y: number;
}

// マウスか指の、画面の上の場所
interface ClientPoint {
    readonly clientX: number;
    readonly clientY: number;
}

export interface ScaleLimits {
    readonly min: number;
    readonly max: number;
}

export interface PanZoomHandlers {
    // 見る人の入力で始めてよいか。ホイールの 1 回、押下、指が触れたときに聞く
    accepts(event: WheelEvent | MouseEvent | TouchEvent): boolean;
    // 表示位置を置き換えたあと。byInput は、見る人の入力が続いている間か
    moved(transform: Readonly<ViewTransform>, byInput: boolean): void;
}

// 最後のホイールからこの間 (ミリ秒) は、次のホイールを続きとみなす
const WHEEL_REST = 150;
// 指を離してからこの間 (ミリ秒) は、マウスの押下を受けない。指のあとにブラウザが作る押下で、2 重に動かさないため
const FINGER_REST = 500;

// 押してから離すまでにこれより動いたら、クリックとして扱わない (図のドラッグの終わりで選んでしまわないため)
export const CLICK_SLOP = 4;
export const movedFrom = (press: Point | null, event: MouseEvent): boolean =>
    press !== null && Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_SLOP;

// ---- 式。計算の順を変えると、最後の桁が変わる ----

// point の下にある図の点
export const figurePointAt = ({ x, y, k }: Readonly<ViewTransform>, point: Point): Point => ({ x: (point.x - x) / k, y: (point.y - y) / k });

export const clampScale = (k: number, { min, max }: ScaleLimits): number => Math.max(min, Math.min(max, k));

// 倍率 0 の図 (隠れているうちに全体表示にしたときなど) からの移動は、数にならない。負の無限大も、数でない値として知らせる
const settled = (value: number): number => (value === -Infinity ? Number.NaN : value);

// 倍率を k にして、図の点 held を point の下に置いた表示位置。移動が替わらなければ、今の値をそのまま残す
export function placeAt(now: Readonly<ViewTransform>, k: number, point: Point, held: Point): ViewTransform {
    const x = settled(point.x - held.x * k);
    const y = settled(point.y - held.y * k);
    return x === now.x && y === now.y ? { x: now.x, y: now.y, k } : { x, y, k };
}

const beyond = (value: number, edge: number): number => (value > edge ? value : Number.NaN);

// 倍率を替えずに、図の点 held を point の下へ動かした表示位置。倍率 0 の図は見えず、下にある図の点も決まらないので、
// 図の領域の右端か下端を越えた値のほかは、数でない値として知らせる
export function slideTo(now: Readonly<ViewTransform>, point: Point, held: Point, area: Pick<Element, 'clientWidth' | 'clientHeight'>): ViewTransform {
    const next = placeAt(now, now.k, point, held);
    return next.k === 0 ? { x: beyond(next.x, area.clientWidth), y: beyond(next.y, area.clientHeight), k: next.k } : next;
}

// 画面の点を、図の領域の枠線の内側の左上からの、図の要素の中の px に直す
export const areaPoint = (
    { clientX, clientY }: ClientPoint,
    area: { left: number; top: number },
    scale: ParentScale,
    border: { left: number; top: number },
): Point => ({ x: (clientX - area.left) / scale.x - border.left, y: (clientY - area.top) / scale.y - border.top });

// ホイールの量を、倍率に掛ける数に直す。トラックパッドのピンチは ctrl つきの小さな量で届くので、10 倍にする
export function wheelFactor({ deltaY, deltaMode, ctrlKey }: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>): number {
    const unit = deltaMode === 1 ? 0.05 : deltaMode ? 1 : 0.002;
    return 2 ** (-deltaY * unit * (ctrlKey ? 10 : 1));
}

const middleOf = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function squaredDistance(a: Point, b: Point): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return dx * dx + dy * dy;
}

// ---- 操作 ----

// 押さえている点と、その下にある図の点
interface Hold {
    // 最後に届いた、画面の上の場所
    at: ClientPoint;
    point: Point;
    held: Point;
}
interface Finger extends Hold {
    readonly id: number;
}

// ホイールの続きの間のこと。最後のホイールからの待ちが切れるとなくなる
interface WheelRun {
    // 最後のホイールのときの、図の領域の寸法
    readonly sizes: readonly number[];
    // 待ちを取りやめる関数
    readonly cancelRest: () => void;
}

// 見る人の入力が続いている間のこと。ホイールの続き、押下、触れている指が、重なっている間は 1 つにまとまる
interface Gesture {
    // 見る人の入力を受けたか。アプリの呼び出しだけなら false。受けたあとは、終わるまで true のまま
    byInput: boolean;
    // 終わっていない入力の数
    inputs: number;
    // 控えの点を出したときの、親が掛けている倍率。まだ点を出していなければ null
    scale: ParentScale | null;
    // ホイールかマウスが押さえている所
    pointer: Hold | null;
    first: Finger | null;
    second: Finger | null;
    // ホイールの続きの間でなければ null
    wheel: WheelRun | null;
}

// 表示位置の置き換えを起こした種類。その種類の控えは、取り直さない
type Cause = 'pointer' | 'finger' | 'app';

function halt(event: Event): void {
    event.preventDefault();
    event.stopImmediatePropagation();
}

// window ごとに 1 つだけの、続いている押下。値は、その押下の受け口を外す関数で、押している間だけ window の側に置く。
// 図ごとに持つと、2 つの図を同時に押したときに同じ window の受け口が 2 組になり、片方が伝搬を止めて、もう片方の押下が終わらなくなる。
// 同じページに別々の配布物の図があることもあるので、このコードの中の変数ではなく、どの配布物からも同じになる名前で置く
const PRESSING = Symbol.for('markdag.pressing');
type PressedWindow = Window & { [PRESSING]?: () => void };

export class PanZoom {
    private now: Readonly<ViewTransform> = { x: 0, y: 0, k: 1 };
    // 次のホイール、指、アプリの呼び出しが加わる操作。ホイールの待ちと押下は、これが替わっても、始めたときの操作を持ち続ける
    private current: Gesture | null = null;
    // 指を離してからの待ちを取りやめる関数。待っていなければ null
    private cancelFingerRest: (() => void) | null = null;
    private readonly listening = new AbortController();
    // 続いているもの (window の受け口と、待ちのタイマー) を外す関数。捨てるときに全部呼ぶ
    private readonly releases = new Set<() => void>();

    constructor(
        private readonly area: HTMLElement,
        private readonly limits: ScaleLimits,
        private readonly handlers: PanZoomHandlers,
    ) {
        const options = { passive: false, signal: this.listening.signal };
        area.addEventListener('wheel', (event) => this.turnWheel(event), options);
        area.addEventListener('mousedown', (event) => this.press(event), options);
        if (!navigator.maxTouchPoints && !('ontouchstart' in area)) return;
        area.addEventListener('touchstart', (event) => this.touch(event), options);
        area.addEventListener('touchmove', (event) => this.moveFingers(event), options);
        for (const type of ['touchend', 'touchcancel'] as const) area.addEventListener(type, (event) => this.liftFingers(event), options);
        // iPhone で、押すたびに図の領域が灰色になるのを消す
        area.style.setProperty('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)');
    }

    get transform(): Readonly<ViewTransform> {
        return this.now;
    }

    // 上限と下限に丸めない
    moveTo({ x, y, k }: Readonly<ViewTransform>): void {
        // 0 を足して、負のゼロを正のゼロにする
        this.replaceByApp({ x: 0 + x, y: 0 + y, k });
    }

    // 今の表示位置のまま、置き換えと知らせをもう 1 度行う
    reapply(): void {
        this.replaceByApp(this.now);
    }

    // 図の要素の中の px の距離で動かす。倍率で割ってから掛け直すのを省くと、最後の桁が変わる
    panBy(dx: number, dy: number): void {
        const { x, y, k } = this.now;
        const across = dx / k;
        const down = dy / k;
        this.replaceByApp(across === 0 && down === 0 ? this.now : { x: settled(x + k * across), y: settled(y + k * down), k });
    }

    // point の下にある図の点を動かさずに、今の倍率に factor を掛ける
    zoomBy(factor: number, point: Point): void {
        const held = figurePointAt(this.now, point);
        this.replaceByApp(placeAt(this.now, clampScale(this.now.k * factor, this.limits), point, held));
    }

    // 入力の途中でも、その場で終える。このあとは、値を読み書きできるだけになり、何も知らせない
    destroy(): void {
        this.listening.abort();
        for (const release of [...this.releases]) release();
        this.current = null;
    }

    // ms ミリ秒あとに run を呼ぶ。戻り値は取りやめる関数
    private after(ms: number, run: () => void): () => void {
        const cancel = (): void => {
            window.clearTimeout(timer);
            this.releases.delete(cancel);
        };
        const timer = window.setTimeout(() => {
            this.releases.delete(cancel);
            run();
        }, ms);
        this.releases.add(cancel);
        return cancel;
    }

    // window に付ける受け口のまとまり。release で全部外れ、released が呼ばれる
    private listenOnWindow(released?: () => void): { options: { capture: true; signal: AbortSignal }; release: () => void } {
        const watch = new AbortController();
        const release = (): void => {
            watch.abort();
            this.releases.delete(release);
            released?.();
        };
        this.releases.add(release);
        return { options: { capture: true, signal: watch.signal }, release };
    }

    // ---- 操作の始まりと終わり ----

    private newGesture(): Gesture {
        return { byInput: false, inputs: 0, scale: null, pointer: null, first: null, second: null, wheel: null };
    }

    private begin(gesture: Gesture): void {
        gesture.inputs += 1;
        if (gesture.inputs === 1) this.current = gesture;
    }

    // 終わる操作が今の操作かは見ない。ホイールの直後に押したときは、ホイールの待ちが切れると、押下の操作も今の操作ではなくなる
    private end(gesture: Gesture): void {
        gesture.inputs -= 1;
        if (gesture.inputs === 0) this.current = null;
    }

    // 表示位置を置き換えて知らせる。置き換えを起こしたのとは別の種類の控えは、新しい表示位置で取り直す
    // (ドラッグの途中にアプリが図を動かしても、続きのドラッグで図が飛ばない)
    private replace(gesture: Gesture, cause: Cause, next: Readonly<ViewTransform>): void {
        const { pointer, first, second } = gesture;
        if (cause !== 'pointer' && pointer) pointer.held = figurePointAt(next, pointer.point);
        if (cause !== 'finger') for (const finger of [first, second]) if (finger) finger.held = figurePointAt(next, finger.point);
        this.now = next;
        if (!this.listening.signal.aborted) this.handlers.moved(next, gesture.byInput);
    }

    // 知らせの中の例外は、そのまま呼び出し元へ届ける。操作の数は戻さない
    private replaceByApp(next: Readonly<ViewTransform>): void {
        const gesture = this.current ?? this.newGesture();
        this.begin(gesture);
        this.replace(gesture, 'app', next);
        this.end(gesture);
    }

    private pointOf(at: ClientPoint, scale: ParentScale): Point {
        const { area } = this;
        return areaPoint(at, area.getBoundingClientRect(), scale, { left: area.clientLeft, top: area.clientTop });
    }

    private holdAt({ clientX, clientY }: ClientPoint, scale: ParentScale): Hold {
        const at = { clientX, clientY };
        const point = this.pointOf(at, scale);
        return { at, point, held: figurePointAt(this.now, point) };
    }

    private moveHold(hold: Hold, { clientX, clientY }: ClientPoint, scale: ParentScale): void {
        hold.at = { clientX, clientY };
        hold.point = this.pointOf(hold.at, scale);
    }

    // 入力の点を出すのに使う、親が掛けている倍率。続けて回すホイールのほかは、どの入力も、点を出す前にここを通る。
    // 操作の途中で変わっていたら、その操作の控えを全部、最後に届いた場所と、今の倍率と、今の表示位置で取り直す。
    // 親が動かした分は図に残り、そこから操作が続く (取り直さないと、見る人が動かしていないのに図が跳ぶ)
    private scaleFor(gesture: Gesture): ParentScale {
        const measured = parentScaleOf(this.area);
        if (gesture.scale && isSameScale(gesture.scale, measured)) return gesture.scale;
        gesture.scale = measured;
        for (const hold of [gesture.pointer, gesture.first, gesture.second]) if (hold) Object.assign(hold, this.holdAt(hold.at, measured));
        return measured;
    }

    // ホイールで使う、親が掛けている倍率。続きの間は、図の領域の寸法が前と同じなら測り直さない。
    // 倍率を測るには計算後のスタイルを読むが、WebKit では、直前の書き込みの配置の計算がそこで起き、大きな図のホイールだけが遅くなるため
    private scaleForWheel(gesture: Gesture, sizes: readonly number[]): ParentScale {
        const isSameSize = gesture.wheel?.sizes.every((size, index) => size === sizes[index]) ?? false;
        return isSameSize && gesture.scale ? gesture.scale : this.scaleFor(gesture);
    }

    // 図の領域の、画面の上の寸法と、倍率を掛ける前の寸法 (図を大きくした分だけ親が縮めると、画面の上では変わらない)
    private areaSizes(): number[] {
        const { area } = this;
        const { width, height } = area.getBoundingClientRect();
        return [width, height, area.offsetWidth, area.offsetHeight];
    }

    // ---- ホイール ----

    private turnWheel(event: WheelEvent): void {
        if (!this.handlers.accepts(event)) return;
        const gesture = this.current ?? this.newGesture();
        gesture.byInput = true;
        const k = clampScale(this.now.k * wheelFactor(event), this.limits);
        const { wheel } = gesture;
        // 続きでなければ、上限と下限では受けずに、ページをスクロールさせる
        if (!wheel && k === this.now.k) return;
        const sizes = this.areaSizes();
        const pointer = this.holdAt(event, this.scaleForWheel(gesture, sizes));
        const last = gesture.pointer;
        // 続きの間、カーソルが同じ所にあれば、押さえている図の点を替えない
        if (wheel && last && last.point.x === pointer.point.x && last.point.y === pointer.point.y) pointer.held = last.held;
        gesture.pointer = pointer;
        if (wheel) wheel.cancelRest();
        else this.begin(gesture);
        halt(event);
        const cancelRest = this.after(WHEEL_REST, () => {
            gesture.wheel = null;
            this.end(gesture);
        });
        gesture.wheel = { sizes, cancelRest };
        this.replace(gesture, 'pointer', placeAt(this.now, k, pointer.point, pointer.held));
    }

    // ---- マウス ----

    private press(event: MouseEvent): void {
        if (this.cancelFingerRest || !this.handlers.accepts(event)) return;
        const view = event.view as PressedWindow;
        // view のない合成の押下は、ここで例外になり、操作を始めない (受け口のまとまりも作らない)
        view[PRESSING]?.();
        const { options, release } = this.listenOnWindow(() => delete view[PRESSING]);
        const gesture = this.newGesture();
        const start = { x: event.clientX, y: event.clientY };
        // 押した所から 1 度でも離れたか。元の点に戻っても、動いたままとみなす
        let moved = false;
        view.addEventListener(
            'mousemove',
            (move) => {
                halt(move);
                moved ||= movedFrom(start, move);
                // 途中のホイールが控えを替えるので、動くたびに今の控えを読む
                const { pointer } = gesture;
                if (!pointer) return;
                this.moveHold(pointer, move, this.scaleFor(gesture));
                this.replace(gesture, 'pointer', slideTo(this.now, pointer.point, pointer.held, this.area));
            },
            options,
        );
        view.addEventListener(
            'mouseup',
            (up) => {
                halt(up);
                release();
                if (moved || movedFrom(start, up)) this.stopClick(view);
                this.end(gesture);
            },
            options,
        );
        // 押している間は、文字の選択と、画像とリンクのドラッグを始めさせない
        for (const type of ['dragstart', 'selectstart']) view.addEventListener(type, halt, options);
        view[PRESSING] = release;
        // 既定の動きは止めない。止めると、図を押しても、図の外の入力欄からフォーカスが外れなくなる
        event.stopImmediatePropagation();
        gesture.byInput = true;
        gesture.pointer = this.holdAt(event, this.scaleFor(gesture));
        this.begin(gesture);
    }

    // パンのあとの click は、図にもアプリにも届けない (途中か離した点で、1 度でも CLICK_SLOP を超えて離れたとき)。
    // パンにならない押下 (矩形選択や箱の中) のあとの click は、ここでは止めず、図の側が、離した点と押した所の距離を見て、
    // 枠と線と何もない所を選ばないだけにする。止める範囲も見る点も違うので、1 つにまとめない
    private stopClick(view: Window): void {
        const { options, release } = this.listenOnWindow();
        view.addEventListener('click', halt, options);
        // click は、離したのと同じタスクの中で届く。続きのクリックまで止めないよう、次のタスクで外す
        this.after(0, release);
    }

    // ---- 指 ----

    private touch(event: TouchEvent): void {
        if (!this.handlers.accepts(event)) return;
        const { touches, changedTouches } = event;
        // 触れている指が、どれも今触れたものなら、新しい操作にする
        const gesture = (touches.length === changedTouches.length ? null : this.current) ?? this.newGesture();
        gesture.byInput = true;
        event.stopImmediatePropagation();
        const scale = this.scaleFor(gesture);
        let begins = false;
        for (const touch of Array.from(touches)) {
            const id = touch.identifier;
            if (!gesture.first) {
                gesture.first = { id, ...this.holdAt(touch, scale) };
                begins = true;
            } else if (!gesture.second && gesture.first.id !== id) {
                gesture.second = { id, ...this.holdAt(touch, scale) };
            }
        }
        if (begins) this.begin(gesture);
    }

    private moveFingers(event: TouchEvent): void {
        const gesture = this.current;
        if (!gesture) return;
        gesture.byInput = true;
        halt(event);
        const { first, second } = gesture;
        if (!first) return;
        const scale = this.scaleFor(gesture);
        // 触れている指の一覧からは読まない。2 本が別々の要素に触れていると、イベントは要素ごとに分かれて届き、
        // 一覧には、まだイベントの届いていない指の新しい場所も入っていて、知らせる値が 1 回早く進んでしまう
        for (const touch of Array.from(event.changedTouches)) {
            const finger = [first, second].find((item) => item?.id === touch.identifier);
            if (finger) this.moveHold(finger, touch, scale);
        }
        if (!second) return this.replace(gesture, 'finger', slideTo(this.now, first.point, first.held, this.area));
        const apart = squaredDistance(first.point, second.point);
        const heldApart = squaredDistance(first.held, second.held);
        // 2 本が同じ点にあり、押さえた図の点も同じだと、0 / 0 で数にならない。1 度でも倍率に入れると、続きのホイールでも図が戻らない
        const k = apart === 0 && heldApart === 0 ? this.now.k : clampScale(Math.sqrt(apart / heldApart), this.limits);
        this.replace(gesture, 'finger', placeAt(this.now, k, middleOf(first.point, second.point), middleOf(first.held, second.held)));
    }

    private liftFingers(event: TouchEvent): void {
        const gesture = this.current;
        if (!gesture) return;
        gesture.byInput = true;
        event.stopImmediatePropagation();
        this.cancelFingerRest?.();
        this.cancelFingerRest = this.after(FINGER_REST, () => (this.cancelFingerRest = null));
        const lifted = new Set(Array.from(event.changedTouches, (touch) => touch.identifier));
        const [first = null, second = null] = [gesture.first, gesture.second].filter((finger) => finger !== null && !lifted.has(finger.id));
        gesture.first = first;
        gesture.second = second;
        if (first) first.held = figurePointAt(this.now, first.point);
        else this.end(gesture);
    }
}
