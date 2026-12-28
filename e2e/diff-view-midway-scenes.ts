// 図を描いている途中に図を替えるテストの、場面の一覧。何をしている途中かと、そこで呼ばれるはずの所を並べる
export interface Scene {
    name: string;
    // 外側の操作。give は別のドキュメントを渡す、fold は枝の開閉を替える、read と fade は既読にする、open は吹き出しを開く (hover は重ねて開く)、
    // close は吹き出しを閉じる
    op: 'give' | 'fold' | 'read' | 'fade' | 'open' | 'hover' | 'close';
    // 前もって描いておく原文と、それに出しておく差分の相手 (null なら出さない)
    start: string;
    startBases: Array<string | null>;
    // give で渡す原文と、その差分の相手
    next?: string;
    nextBases?: Array<string | null>;
    folded?: number[];
    popover?: number;
    // open の前に開いておく吹き出し
    from?: number;
    // 中で、吹き出しの開閉と、4 の枝の開閉もする (1 と 2 と popover のノードに詳細があり、4 に子のある図で使う)
    toggles?: boolean;
    edge?: string;
    group?: string;
    hasOverride?: boolean;
    hasOverlay?: boolean;
    fit?: boolean;
    // 呼ばれるはずの所
    places: string[];
    // Chromium だけで呼ばれるはずの所 (フォーカスのある要素を外すときの blur は、ほかのブラウザでは外す途中に来ない)
    chromiumPlaces?: string[];
    // ここでは、ドキュメントを替えない (前からある動きとして別に扱う)
    keeps?: string[];
    // フォーカスを当てておく要素
    focus?: string;
}

const HEAD = '---\nmarkdag: { details: click }\n---\n\n';
const GROUPED = '---\nmarkdag:\n    details: always\n    groups:\n        g: { label: 組, color: "rgb(200, 0, 0)", boundary: true }\n---\n\n';
const noted = (title: string, note: string, rest = '\n## 二\n\n### 三\n'): string => `${HEAD}# ${title}\n\n${note
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')}\n${rest}`;
const marked = (word: string): string => `<x-probe>\n${word}\n</x-probe>`;
const coded = (word: string): string => `<pre><code>同じ <x-probe>行</x-probe>\n${word}\n</code></pre>`;
const PLAIN = '# 前 <x-probe></x-probe>\n\n## 二\n\n### 三\n';
const PLAIN_BASE = '# **前** <x-probe></x-probe>\n\n## 二\n\n- 消える\n';
const NEXT = '# **後** <x-probe></x-probe>\n\n## 二\n\n### 三 <x-probe></x-probe>\n\n## 四\n';
const NEXT_BASE = '# 後 <x-probe></x-probe>\n\n## 二\n\n- 消える\n';
const quoted = (note: string): string =>
    note
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
// 詳細のある 3 つのノードと、詳細のない枝 (4 と 5)。2 と 3 の詳細にカスタム要素、2 の詳細に入力欄がある
const BRANCH = '\n## 四\n\n### 五\n';
const trio = (note: (word: string) => string, word: string, mode = 'click'): string =>
    `${HEAD.replace('click', mode)}# 一\n\n${quoted(`一の${word}`)}\n\n## 二\n\n${quoted(`<input>\n\n${note(`<i>二の${word}</i>`)}`)}\n\n### 三\n\n${quoted(note(`<i>三の${word}</i>`))}\n${BRANCH}`;
// 2 の詳細だけがないもの
const withoutSecond = (source: string): string => source.replace(/(## 二\n)\n[^#]*(?=### 三)/, '$1\n');
const LOST = '---\nmarkdag:\n    tags: { display: click }\n---\n\n# 題\n\n## 二\n';

export const SCENES: Scene[] = [
    {
        name: '差し替え',
        op: 'give',
        start: PLAIN,
        startBases: [null, PLAIN_BASE],
        next: NEXT,
        nextBases: [null, NEXT_BASE],
        edge: 'tree:1>2',
        fit: true,
        places: [
            ...['constructor', 'attribute detached', 'connected node', 'disconnected node', 'decorateNode', 'onLayout', 'onTransform', 'onSelectEdge'],
            ...['host data-diff', 'host data-edge-selected'],
        ],
    },
    {
        name: '見せ方の違うドキュメントへの差し替え',
        op: 'give',
        start: PLAIN,
        startBases: [null],
        next: LOST,
        nextBases: [null, LOST.replace('# 題', '# 題 #owner:a')],
        places: ['host data-tags', 'decorateNode', 'onLayout'],
    },
    {
        name: '吹き出しを開いたままの差し替え',
        op: 'give',
        start: noted('題', marked('<i>前</i>')),
        startBases: [null, noted('題', marked('<b>前</b>'))],
        next: noted('題', marked('<i>後</i>')),
        nextBases: [null, noted('題', marked('<b>後</b>'))],
        popover: 1,
        places: ['constructor', 'connected node', 'connected popover', 'disconnected popover', 'onDetailsHide', 'beforeDetailsShow', 'onDetailsShow'],
    },
    {
        name: 'コードの差分のある吹き出しを開いたままの差し替え',
        op: 'give',
        start: noted('題', coded('前')),
        startBases: [null, noted('題', coded('古い'))],
        next: noted('題', coded('後')),
        nextBases: [null, noted('題', coded('前'))],
        popover: 1,
        places: ['constructor', 'connected node', 'connected popover', 'onDetailsHide', 'onDetailsShow'],
    },
    {
        name: '配置の関数のある図の差し替え',
        op: 'give',
        start: PLAIN,
        startBases: [null, PLAIN_BASE],
        next: NEXT,
        nextBases: [null, NEXT_BASE],
        hasOverride: true,
        places: ['layoutOverride', 'onLayout'],
    },
    {
        name: 'グループを選んだままの差し替え',
        op: 'give',
        start: `${GROUPED}# 題\n\n## 二 %g\n`,
        startBases: [null, `${GROUPED}# 題\n\n## 二\n`],
        next: `${GROUPED}# 題\n\n## 二\n\n### 三\n`,
        nextBases: [null, `${GROUPED}# 題\n\n## 二 %g\n`],
        group: 'g',
        places: ['onSelectGroup', 'onLayout'],
    },
    {
        name: '要素を重ねた図の差し替え',
        op: 'give',
        start: PLAIN,
        startBases: [null],
        next: NEXT,
        nextBases: [null, NEXT_BASE],
        hasOverlay: true,
        fit: true,
        places: ['overlay style', 'overlay within'],
    },
    {
        name: '入力欄にフォーカスのある図の差し替え',
        op: 'give',
        start: '# 前 <input>\n\n## 二 <x-probe></x-probe>\n',
        startBases: [null, '# **前** <input>\n\n## 二 <x-probe></x-probe>\n'],
        next: NEXT,
        nextBases: [null, NEXT_BASE],
        focus: '.mdag-nodes input',
        places: ['disconnected node'],
        chromiumPlaces: ['blur node'],
    },
    {
        name: 'フォーカスのある吹き出しを開いたままの差し替え',
        op: 'give',
        start: noted('題', '<input>\n前'),
        startBases: [null, noted('題', '<input>\n**前**')],
        next: noted('題', '<input>\n後'),
        nextBases: [null, noted('題', '<input>\n**後**')],
        popover: 1,
        focus: '.mdag-popover input',
        places: ['onDetailsHide', 'onDetailsShow'],
        chromiumPlaces: ['blur popover'],
    },
    {
        name: '枝を閉じる',
        op: 'fold',
        start: `${HEAD}# 題\n\n## 二\n\n### 三\n\n> ${marked('<i>後</i>').replaceAll('\n', '\n> ')}\n`,
        startBases: [null, `${HEAD}# 題\n\n## 二\n\n### 三\n\n> ${marked('<b>後</b>').replaceAll('\n', '\n> ')}\n`],
        folded: [2],
        popover: 3,
        edge: 'tree:2>3',
        places: ['onDetailsHide', 'onSelectEdge', 'onLayout', 'onFoldChange', 'host data-edge-selected'],
    },
    {
        name: '閉じていた枝を開く',
        op: 'fold',
        start: PLAIN.replace('### 三', '### **三** <x-probe></x-probe>').replace('## 二\n', '## 二 <!-- markdag: fold -->\n'),
        startBases: [null, PLAIN.replace('### 三', '### 三 <x-probe></x-probe>')],
        folded: [],
        places: ['constructor', 'attribute detached', 'connected node', 'decorateNode', 'onLayout', 'onFoldChange'],
    },
    ...(['read', 'fade'] as const).flatMap((op): Scene[] => {
        const fading = op === 'fade' ? ['host data-diff-fading'] : [];
        const title = op === 'read' ? 'すぐ既読にする' : '時間をかけて既読にする';
        return [
            { name: title, op, start: NEXT, startBases: [NEXT_BASE], edge: 'tree:1>2', places: ['attribute node', 'host data-diff', 'onLayout', ...fading] },
            { name: `${title} (配置の関数のある図)`, op, start: NEXT, startBases: [NEXT_BASE], hasOverride: true, places: ['layoutOverride', 'onLayout', ...fading] },
            { name: `${title} (コードの差分と吹き出し)`, op, start: noted('題', coded('後')), startBases: [noted('題', coded('前'))], popover: 1, places: ['connected node', 'connected popover', 'host data-diff', ...fading] },
            {
                name: `${title} (コードの差分の中にフォーカスがある)`,
                op,
                start: noted('題', coded('後').replace('<x-probe>', '<x-probe tabindex="0">')).replace('click', 'always'),
                startBases: [noted('題', coded('前').replace('<x-probe>', '<x-probe tabindex="0">')).replace('click', 'always')],
                focus: '.mdag-nodes x-probe',
                places: ['connected node', 'host data-diff', ...fading],
                chromiumPlaces: ['blur node'],
            },
            { name: `${title} (消えたタグだけの吹き出し)`, op, start: LOST, startBases: [LOST.replace('# 題', '# 題 #owner:a')], popover: 1, places: ['onDetailsHide', 'host data-diff', ...fading] },
        ];
    }),
    ...[marked, coded].map(
        (note, index): Scene => ({
            name: `吹き出しを開く (${index === 0 ? '詳細' : 'コードの差分'})`,
            op: 'open',
            start: noted('題', note('<i>後</i>')),
            startBases: [null, noted('題', note('<b>前</b>'))],
            popover: 1,
            places: ['constructor', 'connected popover', 'onDetailsShow'],
            keeps: ['beforeDetailsShow'],
        }),
    ),
    ...([['詳細', marked], ['コードの差分', coded]] as const).flatMap(([title, note]): Scene[] => {
        const scene = { toggles: true, keeps: ['beforeDetailsShow'], startBases: [null, trio(note, '前')], popover: 3, from: 2, focus: '.mdag-popover input', chromiumPlaces: ['blur popover'] };
        const places = ['constructor', 'connected popover', 'disconnected popover', 'onDetailsShow'];
        return [
            { ...scene, name: `開いている吹き出しから、別のノードの吹き出しへ (${title})`, op: 'open', start: trio(note, '後'), places },
            { ...scene, name: `固定せずに開く吹き出し (${title})`, op: 'hover', start: trio(note, '後', 'hover'), startBases: [null, trio(note, '前', 'hover')], from: undefined, focus: undefined, chromiumPlaces: [], places: ['constructor', 'connected popover', 'onDetailsShow'] },
            {
                ...scene,
                name: `詳細のある 3 つのノードの差し替え (${title})`,
                op: 'give',
                start: trio(note, '前の図'),
                next: trio(note, '後'),
                nextBases: scene.startBases,
                popover: 2,
                from: undefined,
                places: [...places, 'onDetailsHide'],
            },
            {
                ...scene,
                name: `詳細のあるノードから、詳細のないノードへの差し替え (${title})`,
                op: 'give',
                start: trio(note, '前の図'),
                next: `${HEAD}# 一\n\n## 二\n\n### 三\n${BRANCH}`,
                nextBases: scene.startBases,
                popover: 2,
                from: undefined,
                places: ['onDetailsHide', 'decorateNode', 'onLayout'],
                chromiumPlaces: [],
                keeps: [],
            },
            {
                ...scene,
                name: `開いていたノードの詳細だけがなくなる差し替え (${title})`,
                op: 'give',
                start: trio(note, '前の図'),
                next: withoutSecond(trio(note, '後')),
                nextBases: scene.startBases,
                popover: 2,
                from: undefined,
                places: ['onDetailsHide', 'decorateNode', 'onLayout'],
                chromiumPlaces: [],
                keeps: [],
            },
            { ...scene, name: `吹き出しを閉じる (${title})`, op: 'close', start: trio(note, '後'), popover: 2, from: undefined, places: ['onDetailsHide'], chromiumPlaces: [] },
        ];
    }),
];
