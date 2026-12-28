// 差分を出している間、繰り返す動きを見る。動きは CSS が付け、ここは 2 つのことをする:
// 作った時刻によらず同じ位相にそろえること (あとから開いた枝の印も、ほかの印と一緒に明滅する) と、動きを減らす設定の変化を追うこと
const PREFIX = 'mdag-diff-';
// 薄れるときの、1 回だけの動き
const FADING = 'mdag-fading-';
// 差分の動きが変えるもの。どれも箱の大きさには効かない
const SIZELESS = new Set(['opacity', 'filter', 'color', 'background-color', 'outline-color', 'border-left-color', 'text-shadow', '-webkit-text-fill-color', '-webkit-text-stroke-color', 'text-decoration-color']);

export class RepeatingMotion {
    private readonly setting = window.matchMedia('(prefers-reduced-motion: reduce)');

    // areas は、差分の印が入る要素
    constructor(
        private readonly areas: readonly HTMLElement[],
        private readonly onChange: () => void,
    ) {
        for (const area of areas) area.addEventListener('animationstart', align);
        this.setting.addEventListener('change', onChange);
    }

    get isReduced(): boolean {
        return this.setting.matches;
    }

    remove(): void {
        for (const area of this.areas) area.removeEventListener('animationstart', align);
        this.setting.removeEventListener('change', this.onChange);
    }
}

// 始まりをページの時計の 0 にする。始まったばかりなので、見た目は 1 コマしか飛ばない
function align({ animationName, target }: AnimationEvent): void {
    if (!animationName.startsWith(PREFIX) || !(target instanceof Element)) return;
    for (const animation of target.getAnimations({ subtree: true })) {
        if (animation instanceof CSSAnimation && animation.animationName === animationName && animation.playState === 'running') animation.startTime = 0;
    }
}

// 差分の見た目のための動きか。箱の大きさに効かないように作ってあるので、動きの続く箱として特別に測らなくてよい
export function isDiffMotion(animation: Animation): boolean {
    if (animation instanceof CSSAnimation) return animation.animationName.startsWith(PREFIX) || animation.animationName.startsWith(FADING);
    return animation instanceof CSSTransition && SIZELESS.has(animation.transitionProperty);
}

// 薄れる動きの残りを、終わりの見た目まで進める。印を外しても、始まった transition は終わるまで動き続け、その間に測った箱は
// 動きの続く箱として扱われて、大きさが 1〜2px 違ってしまう
export function finishFades(layer: HTMLElement): void {
    for (const animation of layer.getAnimations({ subtree: true })) if (animation instanceof CSSTransition && isDiffMotion(animation)) animation.finish();
}
