// cliclick で本物の OS のマウスのドラッグを送る部品 (dd: 押す / dm: 押したまま動かす / du: 離す)。
// 点はページの CSS px で受け、ウィンドウの左上の位置と、目印で測ったページの領域のずれから、画面の座標 (ポイント) に直して送る。
// ページの中の合成のイベントでは起きない止まり (押下と離したときのカーソルの切り替えなど) を測るのに使う。
import { execFileSync } from 'node:child_process';
import type { PageCapture } from './capture';
import { CLICLICK, cliclickPoint } from './env';
import { windowBounds } from './safari';

export interface Point {
    x: number;
    y: number;
}

// ページの CSS px から画面のポイントへの写し方。画面の点 = ウィンドウの左上 + ページのずれ + ページの点
export interface ScreenMap {
    windowLeft: number;
    windowTop: number;
    pageOffsetX: number;
    pageOffsetY: number;
}

export function screenMapOf(windowId: number, capture: Pick<PageCapture, 'pageOffsetPt'>): ScreenMap {
    const bounds = windowBounds(windowId);
    return { windowLeft: bounds.left, windowTop: bounds.top, pageOffsetX: capture.pageOffsetPt.x, pageOffsetY: capture.pageOffsetPt.y };
}

export function toScreen(map: ScreenMap, point: Point): Point {
    return { x: Math.round(map.windowLeft + map.pageOffsetX + point.x), y: Math.round(map.windowTop + map.pageOffsetY + point.y) };
}

export interface DragPlan {
    from: Point;
    to: Point;
    // 押してから離すまでの dm の回数
    steps: number;
    holdAfterPressMs?: number;
    // 離す前に待つ ms。頁の 1 フレームが重いと、Safari はまとめて待たせていた mousemove を mouseup の前に捨てることがあり、図が最後の点まで動かない
    holdBeforeReleaseMs?: number;
}

export interface SentDrag {
    plan: DragPlan;
    screenFrom: Point;
    screenTo: Point;
    commands: string[];
    startedAt: string;
    durationMs: number;
}

export function dragCommands(map: ScreenMap, plan: DragPlan): string[] {
    const from = toScreen(map, plan.from);
    const to = toScreen(map, plan.to);
    const commands = [`dd:${cliclickPoint(from)}`];
    if (plan.holdAfterPressMs) commands.push(`w:${plan.holdAfterPressMs}`);
    for (let step = 1; step <= plan.steps; step += 1) {
        const t = step / plan.steps;
        commands.push(`dm:${cliclickPoint({ x: Math.round(from.x + (to.x - from.x) * t), y: Math.round(from.y + (to.y - from.y) * t) })}`);
    }
    if (plan.holdBeforeReleaseMs) commands.push(`w:${plan.holdBeforeReleaseMs}`);
    commands.push(`du:${cliclickPoint(to)}`);
    return commands;
}

// cliclick は 1 つの入力ごとに 20ms 待つ (-w の最小。実際には 1 入力 100ms ほどかかる)
export function sendDrag(map: ScreenMap, plan: DragPlan): SentDrag {
    const commands = dragCommands(map, plan);
    const startedAt = new Date();
    execFileSync(CLICLICK, ['-w', '20', ...commands]);
    return { plan, screenFrom: toScreen(map, plan.from), screenTo: toScreen(map, plan.to), commands, startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime() };
}

// 送るのにかかる時間の見込み (ms)。cliclick は -w 20 でも 1 入力に 100ms ほどかかる + 起動
export function estimateDragMs(plan: DragPlan): number {
    return 200 + (plan.steps + 2) * 110 + (plan.holdAfterPressMs ?? 0) + (plan.holdBeforeReleaseMs ?? 0);
}
