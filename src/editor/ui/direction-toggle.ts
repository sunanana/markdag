// 「向き」のボタン (道具箱の図全体の向き、操作の帯のグループの向き) の見た目。押すたびに左から右と上から下を切り替えるので、
// 名前 (title と aria-label) に今の向きと押したときの向きを書き、絵は今の向きで替える。押したときの書き換えは呼ぶ側が行う
import type { Direction } from '../../core';
import type { IconName } from './icons';

// 向きの呼び方 (ボタンの名前と、書き換えを知らせるスナックバーの文)
export const DIRECTION_NAMES: Readonly<Record<Direction, string>> = { LR: '左から右', TB: '上から下' };

const ICONS: Readonly<Record<Direction, IconName>> = { LR: 'directionLR', TB: 'directionTB' };

// 押したときに書く向き
export function toggledDirection(current: Direction): Direction {
    return current === 'LR' ? 'TB' : 'LR';
}

// 今の向きのボタンの名前 (title と aria-label に同じ文を付ける)
export function directionButtonName(current: Direction): string {
    return `向き: ${DIRECTION_NAMES[current]} (押すと${DIRECTION_NAMES[toggledDirection(current)]})`;
}

export function directionIcon(current: Direction): IconName {
    return ICONS[current];
}
