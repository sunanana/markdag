// 道具箱 (図の領域の左に縦に並ぶボタン)。アイコンの下に名前を出し、今の道具のボタンを押された印にする (合流先を選ぶ途中はどれも押された印にしない)。
// 戻ると進むは、戻せるもの / やり直せるものがなければ押せなくする。
// 「詳細表示」のボタンの右に詳細の見せ方の選択肢 (常に表示、ホバー時に表示、隠す) を開き (開き方は選択肢の部品)、今の見せ方に印 (aria-checked) を付ける。
// 「向き」のボタンは選択肢を開かず、押すたびに図全体の向きを切り替える (名前と絵は今の向きで替える。切り替えの書き換えは知らせた側)。
// 押されたボタンと選ばれた見せ方を知らせるだけで、道具の切り替えや操作はしない (押したあとのフォーカスの戻し先と、
// 選択肢の外の押下と Esc で閉じるかは知らせた側が決める)
import type { Direction, DisplayMode } from '../../core';
import type { EditorTool, ToolState } from '../tools';
import { directionButtonName, directionIcon } from './direction-toggle';
import { Flyout, type FlyoutOption } from './flyout';
import { createIcon, type IconName } from './icons';

export type ToolboxItem = 'hand' | 'select' | 'join' | 'group' | 'tag-add' | 'tag-select' | 'details' | 'direction' | 'undo' | 'redo' | 'fit';

interface ToolboxButton {
    item: ToolboxItem;
    label: string;
    icon: IconName;
    title: string;
}

// 並びの順。separator は区切り
const LAYOUT: ReadonlyArray<ToolboxButton | 'separator'> = [
    { item: 'select', label: '選択', icon: 'select', title: '選ぶ・動かす (V)。中ボタンか Space を押しながらのドラッグで画面を動かせる' },
    { item: 'hand', label: '手のひら', icon: 'pan', title: '手のひら: 画面を動かす (H)。選択でも Space を押しながらドラッグで動かせる' },
    { item: 'join', label: '合流', icon: 'join', title: '選んだノードを合流させる。何もないところからドラッグして、2 つ以上を囲んで選んでから' },
    { item: 'group', label: 'グループ', icon: 'group', title: '選んだノードをグループにまとめる (⌘G / Ctrl+G)。何もないところからドラッグして囲んで選んでから' },
    { item: 'tag-add', label: 'タグ追加', icon: 'tag', title: '選んだノードにタグを付ける。キーと値を入れる' },
    { item: 'tag-select', label: 'タグ選択', icon: 'tags', title: '選んだノードに、使っているタグから選んで付ける' },
    { item: 'details', label: '詳細表示', icon: 'details', title: '詳細の見せ方を選ぶ' },
    { item: 'direction', label: '向き', icon: directionIcon('LR'), title: directionButtonName('LR') },
    'separator',
    { item: 'undo', label: '戻る', icon: 'undo', title: '元に戻す (⌘Z / Ctrl+Z)' },
    { item: 'redo', label: '進む', icon: 'redo', title: 'やり直す (⌘⇧Z / Ctrl+Shift+Z)' },
    { item: 'fit', label: 'ズームリセット', icon: 'fit', title: '全体が収まる倍率に戻す' },
];

// 押された印を持つボタン (道具そのもの)。ほかのボタンは押すたびに 1 度働く
const TOOL_ITEMS: readonly ToolboxItem[] = ['select', 'hand'] satisfies readonly EditorTool[];

// 詳細の見せ方の選択肢の並び (隠すは、詳細の印を押したときだけ出す)
const DETAILS_OPTIONS: ReadonlyArray<FlyoutOption<DisplayMode>> = [
    { value: 'always', label: '常に表示', title: 'ノードの中に詳細を開いて出す', data: { details: 'always' } },
    { value: 'hover', label: 'ホバー時に表示', title: 'ノードにポインタを乗せると吹き出しで出す', data: { details: 'hover' } },
    { value: 'click', label: '隠す', title: '詳細の印 (i) を押したときだけ吹き出しで出す', data: { details: 'click' } },
];

export class Toolbox {
    readonly element: HTMLDivElement;
    private readonly buttons = new Map<ToolboxItem, HTMLButtonElement>();
    private readonly details: Flyout<DisplayMode>;

    constructor(onPress: (item: ToolboxItem) => void, onDetailsMode: (mode: DisplayMode) => void) {
        this.details = new Flyout('詳細の見せ方', DETAILS_OPTIONS, onDetailsMode);
        this.element = document.createElement('div');
        this.element.className = 'mdag-editor-toolbox';
        this.element.setAttribute('role', 'toolbar');
        this.element.setAttribute('aria-orientation', 'vertical');
        this.element.setAttribute('aria-label', '道具');
        for (const entry of LAYOUT) {
            if (entry === 'separator') {
                const separator = document.createElement('div');
                separator.className = 'mdag-editor-toolbox-sep';
                separator.setAttribute('role', 'separator');
                this.element.append(separator);
                continue;
            }
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'mdag-editor-tool';
            button.dataset.tool = entry.item;
            button.title = entry.title;
            if (entry.item === 'direction') button.setAttribute('aria-label', entry.title);
            if (TOOL_ITEMS.includes(entry.item)) button.setAttribute('aria-pressed', 'false');
            const label = document.createElement('span');
            label.textContent = entry.label;
            button.append(createIcon(entry.icon), label);
            if (entry.item === 'details') this.details.attach(button);
            button.addEventListener('click', () => onPress(entry.item));
            this.element.append(button);
            this.buttons.set(entry.item, button);
        }
        this.element.append(this.details.element);
    }

    // 今の道具のボタンを押された印にする
    showTool(tool: ToolState): void {
        for (const item of TOOL_ITEMS) this.buttons.get(item)?.setAttribute('aria-pressed', String(item === tool));
    }

    showHistory(canUndo: boolean, canRedo: boolean): void {
        const undo = this.buttons.get('undo');
        const redo = this.buttons.get('redo');
        if (undo) undo.disabled = !canUndo;
        if (redo) redo.disabled = !canRedo;
    }

    // 詳細の見せ方の選択肢のうち、今の見せ方に印を付ける
    showDetailsMode(mode: DisplayMode): void {
        this.details.show(mode);
    }

    // 「向き」のボタンの名前と絵を、今の図全体の向き (書いていなければ左から右) に合わせる
    showDirection(direction: Direction): void {
        const button = this.buttons.get('direction');
        if (!button) return;
        const name = directionButtonName(direction);
        button.title = name;
        button.setAttribute('aria-label', name);
        button.querySelector('svg')?.replaceWith(createIcon(directionIcon(direction)));
    }

    get flyoutOpen(): boolean {
        return this.details.open;
    }

    // 選択肢か、それを開くボタンの中の要素か
    flyoutContains(target: EventTarget | null): boolean {
        return this.details.contains(target);
    }

    closeFlyout(): void {
        this.details.close();
    }
}
