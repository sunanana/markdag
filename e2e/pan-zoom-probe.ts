// パンとズームの入力のテストの共通の部品。
// 図を決まった場所に置き、図の知らせ (onTransform、クリック、選択) と、window に届いた入力のイベントを、起きた順に 1 本の記録に並べる。
// イベントは「種類」で書き、window の bubble まで届かなければ「 止」、既定の動きを止めていれば「 既定止」を続ける
// (例: 'wheel 止 既定止')。記録の受け口は図より先に付くので、図が window で止めたイベントも残る。
// 既定では押下、移動、離す、クリック、ホイール、指だけを記録し、ほかの種類は openPanZoom の also で足す。
// 時間に頼る動き (ホイールの続き、指のあとの押下、離したあとの click) は、ページの時計を止めて、テストが進める
import { expect, type Page } from '@playwright/test';
import type { MarkdagView, RenderOptions, ViewTransform } from '../src/core';
import type { EditorOptions, MarkdagEditor } from '../src/editor';
import { openLab, type LabWindow } from './teardown-probe';

export interface Point {
    x: number;
    y: number;
}

// 表示位置の知らせ: 図の名前、x、y、倍率、byUser
export type Moved = [string, number, number, number, boolean];
export type Note = string | Moved;

export interface FigureSpec {
    // 図の名前 (記録に出る)。既定は a
    name?: string;
    edit?: boolean;
    // JSON で渡せるものだけ
    options?: RenderOptions & EditorOptions;
    // 図を置く要素の親の CSS
    parent?: Record<string, string>;
    // 描いたあとに置く表示位置。null なら置かない (全体表示のまま)
    transform?: ViewTransform | null;
}

// 押す所の名前。文字は箱の中の文字、余白は箱の中の文字の外側 (グループの名前の札の上)
export type Spot = '何もない所' | '線' | '枠' | '文字' | '余白' | 'リンク' | '絵';

export interface PanZoomLab {
    views: Record<string, MarkdagView>;
    editors: Record<string, MarkdagEditor>;
    // 図のドキュメントを差し替える。diffFrom を渡すと、そのバージョンからの差分を出す
    updates: Record<string, (source: string, diffFrom?: string) => void>;
    // 知らせを受けたときに、図の名前を渡して呼ぶ (例外を投げる、図を捨てるなどに使う)
    onMoved: ((name: string) => void) | null;
    // 図を置く要素を作って描く。同じ名前の図があれば、捨ててから描く
    draw(spec: FigureSpec): void;
    destroy(name: string): void;
    // 記録を取り出して空にする
    take(): Note[];
    // 記録に、その種類のイベントが何回あるか (取り出さない)
    count(type: string): number;
    spot(name: string, spot: Spot): Point;
    // 図の領域に、合成のイベントを届ける。戻り値は、既定の動きが止められなかったか
    fire(name: string, event: Event): boolean;
    // 指のイベント。touches は触れている指の全部、changed は変わった指 ([番号, x, y])
    touch(name: string, type: string, touches: Finger[], changed: Finger[]): boolean;
    touchEvent(target: Element, type: string, touches: Finger[], changed: Finger[]): TouchEvent;
    area(name: string): HTMLElement;
}

export type Finger = [id: number, x: number, y: number];

export interface PanZoomWindow extends LabWindow {
    pz: PanZoomLab;
    // 待っているタイマーの数 (watchTimers を先に呼んだとき)
    pendingTimers(): number;
}

// 図の大きさと置き場。2 つ目は 1 つ目の下。右の列に、外の入力欄、文字、iframe を置く
export const FIGURE = { width: 900, height: 400 };
export const OUTSIDE = {
    field: { x: 1000, y: 20 },
    text: { x: 940, y: 70 },
    frame: { x: 1050, y: 250 },
};

const IMAGE = 'https://example.test/picture.svg';
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><rect width="60" height="30" fill="teal"/></svg>';
// 枠 g は A の枝。線は A2 --> B1
export const SOURCE = `---
markdag:
    groups:
        g:
            label: 枠の名前
            boundary: true
    relations:
        depends:
            - A2 --> B1
---

# 計画

## A %g
- A1
- A2

## B
- B1
- [リンクの文字](#there)
- ![絵](${IMAGE})
`;

// 待っているタイマーを数える。ページのスクリプトより先に差し替える (ページの時計を止めるときは使えない)
export async function watchTimers(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const pending = new Set<number>();
        const { setTimeout: start, clearTimeout: cancel } = window;
        const counted = (run: TimerHandler, ms?: number, ...rest: unknown[]): number => {
            const id = Number(start.call(window, () => {
                pending.delete(id);
                if (typeof run === 'function') run(...rest);
            }, ms));
            pending.add(id);
            return id;
        };
        window.setTimeout = counted as typeof window.setTimeout;
        window.clearTimeout = (id) => {
            pending.delete(Number(id));
            cancel.call(window, id);
        };
        (window as unknown as PanZoomWindow).pendingTimers = () => pending.size;
    });
}

export async function openPanZoom(page: Page, figures: FigureSpec[] = [{}], { clock = true, also = [] }: { clock?: boolean; also?: string[] } = {}): Promise<void> {
    await page.route(IMAGE, (route) => route.fulfill({ contentType: 'image/svg+xml', body: PICTURE }));
    await openLab(page);
    await page.evaluate(
        ({ SOURCE, FIGURE, also }) => {
            const target = window as unknown as PanZoomWindow;
            const { lab } = target;
            document.body.replaceChildren();
            document.body.style.height = '3000px';
            document.body.insertAdjacentHTML(
                'beforeend',
                `<input id="field" style="position: absolute; left: 920px; top: 10px; width: 200px; height: 20px">
                <p id="text" style="position: absolute; left: 920px; top: 50px; width: 300px; margin: 0; font: 16px/40px sans-serif">図の外の文字 図の外の文字 図の外の文字</p>
                <iframe id="frame" style="position: absolute; left: 950px; top: 150px; width: 200px; height: 200px; border: 0" srcdoc="<body style='background: #eee'></body>"></iframe>`,
            );

            type Seen = { type: string; event: Event; reached: boolean };
            let record: Array<Note | Seen> = [];
            const TYPES = ['wheel', 'mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'touchstart', 'touchmove', 'touchend', 'touchcancel', ...also];
            for (const type of TYPES) {
                window.addEventListener(type, (event) => void record.push({ type, event, reached: false }), { capture: true, passive: true });
                window.addEventListener(
                    type,
                    (event) => {
                        for (const seen of record) if (typeof seen === 'object' && 'event' in seen && seen.event === event) seen.reached = true;
                    },
                    { passive: true },
                );
            }
            // 小数の誤差を除き、負のゼロを 0 にそろえる (桁までの比べは、このテストの役目ではない)
            const round = (value: number): number => Math.round(value * 1e6) / 1e6 + 0;

            const figureOf = (name: string): HTMLElement => {
                const figure = document.getElementById(name);
                if (!figure) throw new Error(`図がない: ${name}`);
                return figure;
            };
            const boxOf = (name: string, text: string): HTMLElement => {
                const box = [...figureOf(name).querySelectorAll<HTMLElement>('.mdag-box')].find((item) => item.textContent?.trim() === text);
                if (!box) throw new Error(`箱がない: ${text}`);
                return box;
            };
            const pz: PanZoomLab = {
                views: {},
                editors: {},
                updates: {},
                onMoved: null,
                draw: ({ name = 'a', edit = false, options = {}, parent = {}, transform = { x: 0, y: 0, k: 1 } }) => {
                    if (document.getElementById(name)) pz.destroy(name);
                    document.getElementById(`${name}-parent`)?.remove();
                    const holder = document.createElement('div');
                    holder.id = `${name}-parent`;
                    Object.assign(holder.style, { position: 'absolute', left: '0', top: name === 'b' ? '400px' : '0', ...parent });
                    const figure = document.createElement('div');
                    figure.id = name;
                    Object.assign(figure.style, { width: `${FIGURE.width}px`, height: `${FIGURE.height}px` });
                    holder.append(figure);
                    document.body.append(holder);
                    const onTransform = ({ x, y, k }: ViewTransform, byUser: boolean): void => {
                        record.push([name, round(x), round(y), round(k), byUser]);
                        pz.onMoved?.(name);
                    };
                    const given = { animate: false, onTransform, ...options };
                    if (edit) {
                        const editor = lab.editor.mountEditor(figure, SOURCE, {
                            mode: 'edit',
                            onSelectionChange: (selection) => void record.push(`${name} 選択 ${selection.kind}`),
                            ...given,
                        });
                        pz.editors[name] = editor;
                        pz.views[name] = editor.view;
                        pz.updates[name] = (source, diffFrom) => void editor.setSource(source, diffFrom === undefined ? {} : { diffFrom });
                    } else {
                        const diagram = lab.core.render(figure, SOURCE, given);
                        pz.views[name] = diagram.view;
                        pz.updates[name] = (source, diffFrom) => void diagram.update(source, diffFrom === undefined ? {} : { diffFrom });
                    }
                    const view = pz.views[name]!;
                    view.addHooks({
                        onCanvasClick: () => void record.push(`${name} 何もない所のクリック`),
                        onEdgeClick: () => void record.push(`${name} 線のクリック`),
                        onFrameClick: (id) => void record.push(`${name} 枠のクリック ${id}`),
                        onSelectEdge: (edge) => void record.push(`${name} 線の選択 ${edge ? 'あり' : 'なし'}`),
                        onSelectGroup: (id) => void record.push(`${name} 枠の選択 ${id ?? 'なし'}`),
                    });
                    if (transform) view.setTransform(transform);
                },
                destroy: (name) => (pz.editors[name] ?? pz.views[name]!).destroy(),
                take: () => {
                    const taken = record.map((item) =>
                        typeof item === 'object' && 'event' in item ? `${item.type}${item.reached ? '' : ' 止'}${item.event.defaultPrevented ? ' 既定止' : ''}` : item,
                    );
                    record = [];
                    return taken;
                },
                count: (type) => record.filter((item) => typeof item === 'object' && 'event' in item && item.type === type).length,
                spot: (name, spot) => {
                    const figure = figureOf(name);
                    const area = figure.getBoundingClientRect();
                    const hits = (x: number, y: number, wanted: (element: Element) => boolean): boolean => {
                        const element = document.elementFromPoint(x, y);
                        return element !== null && figure.contains(element) && wanted(element);
                    };
                    // 押す点のまわりと、押下のぶれで離す点 (右へ 4px、斜めに 3px)。離した点に別の要素があると、WebKit は click を出さない
                    const around = [[0, 0], [-2, 0], [0, -2], [0, 2], [4, 0], [3, 3]];
                    // 範囲の中の整数の点のうち、まわりの点も同じ相手に当たる、いちばん真ん中に近い点
                    const search = (rect: DOMRect, wanted: (element: Element) => boolean): Point => {
                        const center = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
                        const points: Point[] = [];
                        for (let x = Math.ceil(rect.left); x <= rect.right; x += 1) for (let y = Math.ceil(rect.top); y <= rect.bottom; y += 1) points.push({ x, y });
                        points.sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y));
                        const found = points.find(({ x, y }) => around.every(([dx = 0, dy = 0]) => hits(x + dx, y + dy, wanted)));
                        if (!found) throw new Error(`押す所がない: ${spot}`);
                        return found;
                    };
                    const inside = (selector: string) => (element: Element) => element.closest(selector) !== null;
                    if (spot === '何もない所') {
                        const point = { x: Math.round(area.left + area.width * 0.93), y: Math.round(area.top + area.height * 0.9) };
                        if (!hits(point.x, point.y, (element) => element.closest('.mdag-box, .mdag-edge-hit, .mdag-frame, .mdag-fold') === null)) throw new Error('何もない所に何かある');
                        return point;
                    }
                    if (spot === '線') return search(figure.querySelector('.mdag-edge-hit')!.getBoundingClientRect(), inside('.mdag-edge-hit'));
                    if (spot === '枠') return search(figure.querySelector('.mdag-frame-label')!.getBoundingClientRect(), inside('.mdag-frame-label'));
                    if (spot === 'リンク') return search(boxOf(name, 'リンクの文字').querySelector('a')!.getBoundingClientRect(), inside('a'));
                    if (spot === '絵') return search(figure.querySelector('.mdag-box img')!.getBoundingClientRect(), inside('img'));
                    if (spot === '文字') return search(boxOf(name, '計画').querySelector('.mdag-content')!.getBoundingClientRect(), inside('.mdag-content'));
                    return search(figure.querySelector('.mdag-box .mdag-labels')!.getBoundingClientRect(), inside('.mdag-box .mdag-labels'));
                },
                area: (name) => figureOf(name).querySelector<HTMLElement>('.mdag-viewport')!,
                fire: (name, event) => pz.area(name).dispatchEvent(event),
                touch: (name, type, touches, changed) => {
                    const area = pz.area(name);
                    return area.dispatchEvent(pz.touchEvent(area, type, touches, changed));
                },
                touchEvent: (element, type, touches, changed) => {
                    // WebKit は Touch も指の一覧も new では作れず、document に作る関数がある
                    const old = document as unknown as { createTouch: (view: Window, target: Element, id: number, pageX: number, pageY: number, screenX: number, screenY: number) => Touch; createTouchList: (...touches: Touch[]) => Touch[] };
                    const made = (() => {
                        try {
                            return new Touch({ identifier: 0, target: element }) !== null;
                        } catch {
                            return false;
                        }
                    })();
                    const touch = ([identifier, clientX, clientY]: Finger): Touch =>
                        made ? new Touch({ identifier, target: element, clientX, clientY }) : old.createTouch(window, element, identifier, clientX + scrollX, clientY + scrollY, clientX, clientY);
                    const list = (fingers: Finger[]): Touch[] => (made ? fingers.map(touch) : old.createTouchList(...fingers.map(touch)));
                    return new TouchEvent(type, { bubbles: true, cancelable: true, touches: list(touches), targetTouches: list(touches), changedTouches: list(changed) });
                },
            };
            target.pz = pz;
        },
        { SOURCE, FIGURE, also },
    );
    for (const figure of figures) await page.evaluate((figure) => (window as unknown as PanZoomWindow).pz.draw(figure), figure);
    await page.evaluate(async () => {
        await document.fonts.ready;
        for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
        await new Promise((done) => setTimeout(done, 100));
    });
    if (clock) {
        await page.clock.install();
        await page.clock.pauseAt(Date.now() + 60_000);
    }
    await take(page);
}

export const take = (page: Page): Promise<Note[]> => page.evaluate(() => (window as unknown as PanZoomWindow).pz.take());
export const spotOf = (page: Page, spot: Spot, name = 'a'): Promise<Point> => page.evaluate(([name, spot]) => (window as unknown as PanZoomWindow).pz.spot(name, spot), [name, spot] as const);
// 止めたページの時計を進める
export const pass = (page: Page, ms = 10): Promise<void> => page.clock.runFor(ms);

// 合成のホイールを図に届ける。戻り値は、既定の動きが止められなかったか
export function roll(page: Page, at: Point, init: { deltaY: number; deltaX?: number; deltaMode?: number; ctrlKey?: boolean }, name = 'a'): Promise<boolean> {
    return page.evaluate(
        ([name, at, init]) => (window as unknown as PanZoomWindow).pz.fire(name, new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: at.x, clientY: at.y, ...init })),
        [name, at, init] as const,
    );
}

// アプリの呼び出し
export const panBy = (page: Page, dx: number, dy: number, name = 'a'): Promise<void> => page.evaluate(([name, dx, dy]) => (window as unknown as PanZoomWindow).pz.views[name]!.panBy(dx, dy), [name, dx, dy] as const);
export const zoomBy = (page: Page, factor: number, at: Point, name = 'a'): Promise<void> => page.evaluate(([name, factor, at]) => (window as unknown as PanZoomWindow).pz.views[name]!.zoomBy(factor, at), [name, factor, at] as const);
export const setTransform = (page: Page, transform: ViewTransform, name = 'a'): Promise<void> => page.evaluate(([name, transform]) => (window as unknown as PanZoomWindow).pz.views[name]!.setTransform(transform), [name, transform] as const);
export const getTransform = (page: Page, name = 'a'): Promise<ViewTransform> => page.evaluate((name) => (window as unknown as PanZoomWindow).pz.views[name]!.getTransform(), name);

// 本物のホイールを回し、ページに届くまで待つ
export async function wheel(page: Page, deltaY: number): Promise<void> {
    await page.mouse.wheel(0, deltaY);
    await expect.poll(() => page.evaluate(() => (window as unknown as PanZoomWindow).pz.count('wheel'))).toBe(1);
}
