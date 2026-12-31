// 行き先のない矢印キーへの反応の出し方。いつ出し、いつやめるかをここが決める: 図が動いている途中なら終わるまで待ち、
// 図が変わるか、ほかの操作が始まったらやめる。見せ方は 2 つで、どちらも同じ出し方に従う。
// - 選んだノードと、それに付いている部品を、押した向きへ画面の 6px 動かして戻す。動きは、部品の位置に足し算で重ねる。部品が持つ位置
//   (transform と translate) は読みも書きもしないので、やめればその場で元の位置に戻り、何度出してもずれない
// - 動きを減らす設定の人には、何も動かさず、選択の枠の押した側の辺を光らせて消す
export type PushToward = 'left' | 'right' | 'up' | 'down';

export interface Push {
    // 選んだノード
    id: number;
    toward: PushToward;
    // 重ね置きの層にある、ノードと一緒に動く部品
    overlays: readonly HTMLElement[];
}

// 出した反応
export interface Reaction {
    // 部品の位置を動かしている動き
    motions: readonly Animation[];
    // 反応を消す。終わったあとに呼んでもよい
    end(): void;
}

const STEPS: Record<PushToward, readonly [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
// 動く距離 (画面の px)、全体の長さ、そのうち行きの長さ (ms)
const DISTANCE = 6;
const DURATION = 240;
const OUTWARD = 84;

// 選択の枠の線の真ん中の、箱の辺からの距離 (図の px)。選んだ箱の outline の離れ 3 と太さ 2 に合わせる
const FRAME_LINE = 4;
// 光る辺の太さ (図の px)、全体の長さ、明るくなりきる時刻、暗くなり始める時刻 (ms)
const LIGHT_WIDTH = 3;
const LIGHT_DURATION = 420;
const LIGHT_FULL = 80;
const LIGHT_FADE = 200;

// scale は、部品に掛かる図の倍率
export function pushParts(parts: ReadonlyArray<{ part: Element; scale: number }>, toward: PushToward): Reaction {
    const motions = parts.map(({ part, scale }) => pushAnimation(part, toward, scale));
    return {
        motions,
        end: () => {
            for (const motion of motions) motion.cancel();
        },
    };
}

function pushAnimation(part: Element, toward: PushToward, scale: number): Animation {
    const [x, y] = STEPS[toward].map((step) => (step * DISTANCE) / scale);
    return part.animate(
        [
            { translate: '0px 0px', easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' },
            { translate: `${x}px ${y}px`, offset: OUTWARD / DURATION, easing: 'cubic-bezier(0.4, 0, 0.3, 1)' },
            { translate: '0px 0px' },
        ],
        { duration: DURATION, composite: 'add' },
    );
}

// node はノードの要素、width と height はその箱の大きさ (図の px)。光る辺は、箱の大きさに入らないように箱の外 (ノードの要素の直下) に置く。
// ノードの要素の中なので、選択の枠と一緒に図の倍率で拡大縮小する
export function lightEdge(node: HTMLElement, { width, height }: { width: number; height: number }, toward: PushToward): Reaction {
    const [x, y] = STEPS[toward];
    const frame = { width: width + FRAME_LINE * 2, height: height + FRAME_LINE * 2 };
    const lit = { width: x === 0 ? frame.width : LIGHT_WIDTH, height: y === 0 ? frame.height : LIGHT_WIDTH };
    const left = (width + x * frame.width - lit.width) / 2;
    const top = (height + y * frame.height - lit.height) / 2;
    const light = document.createElement('div');
    light.className = 'mdag-edge-light';
    light.setAttribute('aria-hidden', 'true');
    Object.assign(light.style, { left: `${left}px`, top: `${top}px`, width: `${lit.width}px`, height: `${lit.height}px` });
    node.append(light);
    const fade = light.animate(
        [
            { opacity: 0, easing: 'ease-out' },
            { opacity: 1, offset: LIGHT_FULL / LIGHT_DURATION },
            { opacity: 1, offset: LIGHT_FADE / LIGHT_DURATION, easing: 'ease-in' },
            { opacity: 0 },
        ],
        { duration: LIGHT_DURATION },
    );
    fade.addEventListener('finish', () => light.remove());
    return { motions: [], end: () => light.remove() };
}

export class PushBack {
    // 出した反応か、図の動きが終わるのを待っている反応
    private current: { shown: Reaction } | { waiting: Push } | null = null;

    // show は、反応を見せる (見せるノードがなければ null)
    constructor(private readonly show: (push: Push) => Reaction | null) {}

    // 反応を出す。途中のものがあれば、初めから出し直す
    start(push: Push, isFigureMoving: boolean): void {
        this.cancel();
        if (isFigureMoving) this.current = { waiting: push };
        else this.reveal(push);
    }

    // 図の動きが終わった
    settled(): void {
        if (this.current !== null && 'waiting' in this.current) this.reveal(this.current.waiting);
    }

    // 途中の反応も、待っている反応もやめる
    cancel(): void {
        const { shown } = this;
        this.current = null;
        shown?.end();
    }

    // 元の位置からずれている途中の部品
    movingParts(): Element[] {
        return this.moving().flatMap(({ effect }) => (effect instanceof KeyframeEffect && effect.target !== null ? [effect.target] : []));
    }

    private reveal(push: Push): void {
        const shown = this.show(push);
        this.current = shown && { shown };
    }

    private get shown(): Reaction | null {
        return this.current !== null && 'shown' in this.current ? this.current.shown : null;
    }

    private moving(): Animation[] {
        return (this.shown?.motions ?? []).filter((animation) => animation.playState === 'running');
    }

    // 部品の元の位置を読む間だけ動きを外し、続きから動かす。
    // やめずに続けるのは、重ねた要素の大きさの知らせが、重ねた次のコマに必ず 1 回来るため (選んだ直後に出した反応が、見える前に消えてしまう)
    aside<T>(read: () => T): T {
        const { shown } = this;
        // まだ始まっていない動きは、部品をずらしていない。外すと初めから待ち直すので、続けて読まれるといつまでも始まらない
        const moving = this.moving().flatMap((animation) => (animation.startTime === null ? [] : [{ animation, startTime: animation.startTime }]));
        if (moving.length === 0) return read();
        for (const { animation } of moving) animation.cancel();
        try {
            return read();
        } finally {
            // 読む途中のアプリのコードが、反応をやめさせたか、出し直していれば、続けない
            if (this.shown === shown) {
                for (const { animation, startTime } of moving) animation.startTime = startTime;
            }
        }
    }
}
