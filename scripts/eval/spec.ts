// 説明書のどこを何と比べるかの対応表。データだけを置く。
// 説明書の側に印は足さず、見出しと番号で指す。指す先が無くなったら、確かめる側がずれとして知らせる
import type { ExampleSpec, Given } from './examples';
import type { SizeClaim } from './sizes';
import type { SkippedTable, TableSpec } from './tables';

export const USAGE = 'docs/usage.md';
export const README = 'README.md';
export const DOCS = [USAGE, README];

const REWRITING = 'Rewriting the source';

// コード例が「アプリが用意するもの」として使う名前と、前のコード例から続けて使う import
export const GIVENS = {
    // 図を置く所と、文書の文字
    container: { value: 'HTMLElement' },
    markdown: { value: 'string' },
    markdownText: { value: 'string' },
    source: { value: 'string', mutable: true },
    frontmatterText: { value: 'string' },
    wholeMarkdownText: { value: 'string' },

    // アプリの部品と関数
    searchButton: { value: 'HTMLButtonElement' },
    textField: { value: 'HTMLTextAreaElement' },
    loadFile: { value: '(() => Promise<string>)' },
    saveFile: { value: '((markdown: string) => Promise<void>)' },
    saveFoldState: { value: '((folded: number[]) => void)' },
    showDiagnostics: { value: "((diagnostics: import('markdag').Diagnostic[]) => void)" },
    showTransient: { value: "((diagnostic: import('markdag').Diagnostic) => void)" },
    resolveIcon: { value: "import('markdag').IconResolver" },

    // 前と後のドキュメントと、変わったことを知るもの
    readDocument: { value: "(() => Promise<import('markdag').DiffInput>)" },
    watchDocument: { value: "((onChange: (next: import('markdag').DiffInput) => void) => void)" },
    readButton: { value: 'HTMLButtonElement' },
    earlierSource: { value: 'string' },

    // 文書が指すファイルを読む道具と、読んだもの
    documentDir: { value: 'string' },
    documentUrl: { value: 'string' },
    readTextFile: { value: '((path: string) => Promise<string>)' },
    resolve: { value: "typeof import('node:path').resolve" },
    parseYaml: { value: "typeof import('yaml').parse" },
    types: { value: 'Record<string, unknown>' },
    iconAliases: { value: 'Record<string, unknown>' },
    icons: { value: 'Record<string, string>' },
    hookRefs: { value: 'Record<string, unknown>' },

    // markdag が返したもの
    parsed: { value: "import('markdag').ParsedDocument" },
    model: { value: "import('markdag').GraphModel" },
    diagram: { value: "import('markdag').MarkdagDiagram" },
    view: { value: "import('markdag').MarkdagView" },

    // script のタグで読む版は、既定の入口と同じものをこの名前で出す
    markdag: { value: "typeof import('markdag')" },

    render: { import: "import { render } from 'markdag';" },
    buildModel: { import: "import { buildModel } from 'markdag';" },
    createHookBridge: { import: "import { createHookBridge } from 'markdag';" },
    mountEditor: { import: "import { mountEditor } from 'markdag/editor';" },
    buildStandaloneHtml: { import: "import { buildStandaloneHtml } from 'markdag/standalone';" },
    targets: { import: "import type { EdgeTarget, NodeTarget } from 'markdag/core';" },
} satisfies Record<string, Given>;

// 前提の要らないコード例は書かない。どの名前を使うかを 1 つずつ書くのは、import や変数の書き忘れを見逃さないため
export const EXAMPLES: Array<ExampleSpec<keyof typeof GIVENS>> = [
    { doc: README, heading: 'Usage', given: ['markdownText'] },
    { doc: USAGE, heading: 'Initialize', given: ['markdownText'] },
    { doc: USAGE, heading: 'Initialize', index: 2, given: [], run: { files: { 'plan.md': 'docs/examples/notation.md' }, notes: 0 } },
    { doc: USAGE, heading: 'Render a document', given: ['markdownText'] },
    { doc: USAGE, heading: 'Render a document', index: 2, given: ['markdag', 'markdownText'] },
    { doc: USAGE, heading: 'Searching a `MarkdagView`', given: ['container', 'searchButton'] },
    { doc: USAGE, heading: 'GUI editing (`markdag/editor`)', given: ['container', 'markdownText', 'saveFile'] },
    {
        doc: USAGE,
        heading: '`mountEditor(container, markdown, options?)`',
        given: ['targets'],
        sameAs: { EditorSelection: "import('markdag/editor').EditorSelection" },
    },
    { doc: USAGE, heading: 'Saving the source', given: ['mountEditor', 'container', 'loadFile', 'textField', 'saveFile', 'showDiagnostics'] },
    { doc: USAGE, heading: 'Parse, model and view separately', given: ['container', 'source'] },
    { doc: USAGE, heading: 'Hooks and rules without `render`', given: ['container', 'markdownText', 'showTransient', 'saveFoldState', 'hookRefs'] },
    { doc: USAGE, heading: 'Tag types from other files', given: ['buildModel', 'parsed', 'source', 'parseYaml', 'readTextFile', 'resolve', 'documentDir'] },
    { doc: USAGE, heading: 'Logo aliases from other files', given: ['buildModel', 'parsed', 'source', 'parseYaml', 'readTextFile', 'resolve', 'documentDir'] },
    { doc: USAGE, heading: 'Comparing two documents', given: [], run: { notes: 0 } },
    { doc: USAGE, heading: 'Drawing the differences', given: ['readDocument', 'watchDocument', 'readButton', 'container'] },
    {
        doc: USAGE,
        heading: 'Differences without `render`',
        given: ['view'],
        // 相対パスのロゴを替えた 2 つ。前のロゴは消えたロゴとして、後のロゴは増えたロゴとして、どちらも絵で出る。
        // 続けて、そのファイルのなくなった版を描く。図が前に受け取った絵は残らず、文字になる
        draw: {
            before: `
                import { init, MarkdagView } from 'markdag/core';
                await init();
                const view = new MarkdagView(document.querySelector('#container'));
                const logo = (path) => '<svg viewBox="0 0 9 9"><path d="' + path + '"/></svg>';
                const plan = (name) => '---\\nmarkdag:\\n    icons: { old: ./old.svg, new: ./new.svg }\\n---\\n# Plan\\n## :' + name + ': App\\n';
            `,
            steps: [
                {
                    run: "const [old, next] = [{ source: plan('old'), logos: { './old.svg': logo('M0 0h1') } }, { source: plan('new'), logos: { './new.svg': logo('M0 0h2') } }]; drawChanges(old, next);",
                    shows: {
                        '#container .mdag-node[data-id="2"][data-diff="changed"]': 1,
                        '#container .mdag-node[data-id="2"] .mdag-diff-del .mdag-icon path[d="M0 0h1"]': 1,
                        '#container .mdag-node[data-id="2"] .mdag-diff-logo path[d="M0 0h2"]': 1,
                    },
                },
                {
                    run: 'drawChanges(next, { source: `${next.source}## More\\n` });',
                    shows: {
                        '#container .mdag-node[data-id="3"][data-diff="added"]': 1,
                        '#container .mdag-node[data-id="2"] .mdag-icon': 1,
                        '#container .mdag-node[data-id="2"] .mdag-icon svg': 0,
                    },
                },
            ],
        },
    },
    { doc: USAGE, heading: REWRITING, given: [], run: { notes: 1 } },
    { doc: USAGE, heading: 'Building an editing layer on the view', given: ['container', 'markdownText'] },
    { doc: USAGE, heading: 'Logos', given: [], sameAs: { IconResolver: "import('markdag').IconResolver" } },
    { doc: USAGE, heading: 'Logos', index: 2, given: ['container', 'markdown', 'documentUrl'] },
    { doc: USAGE, heading: 'Logos without `render`', given: ['createHookBridge', 'source', 'resolveIcon', 'showTransient'] },
    { doc: USAGE, heading: 'Hooks', given: ['render', 'container', 'markdown', 'documentUrl'] },
    { doc: USAGE, heading: 'Hooks', index: 2, given: [], hooks: ['beforeTaskToggle'] },
    { doc: USAGE, heading: 'Hooks', index: 3, given: [], hooks: ['beforeTaskToggle'] },
    { doc: USAGE, heading: 'Standalone HTML', given: ['parsed', 'types', 'diagram'] },
    { doc: USAGE, heading: 'Logos in standalone HTML', given: ['buildStandaloneHtml', 'model', 'resolveIcon', 'parsed', 'iconAliases'] },
    { doc: USAGE, heading: 'Differences in standalone HTML', given: ['buildStandaloneHtml', 'source', 'types', 'iconAliases', 'icons', 'earlierSource'] },
    {
        doc: USAGE,
        heading: 'Diagnostics without rendering',
        given: ['frontmatterText', 'wholeMarkdownText'],
        run: { values: "const frontmatterText = 'markdag:\\n    direction: TB\\n'; const wholeMarkdownText = `---\\n${frontmatterText}---\\n\\n# Plan\\n`;", notes: 0 },
    },
];

const RENDER = '`render(container, markdown, options?)`';
const MOUNT_EDITOR = '`mountEditor(container, markdown, options?)`';
const OPTION_COLUMNS = ['Option', 'Type', 'Default', 'Meaning'];

// 変化の種類ごとの、NodeDiff の欄の名前。種類と欄の名前は揃っていないので、ここで組にする
const CHANGE_FIELDS = "{ 'node-kind': 'nodeKind'; content: 'content'; format: 'format'; details: 'details'; task: 'task'; tag: 'tags'; 'tag-link': 'tags'; group: 'groups'; icon: 'icons'; milestone: 'milestone'; 'ref-id': 'refId'; fold: 'fold' }";

// 1 列目の名前を公開の型と比べる表。使い方の文書の表は、ここか下の「照合しない表」のどちらかに必ず入れる
export const TABLES: TableSpec[] = [
    { heading: RENDER, header: ['Member', 'Meaning'], label: 'MarkdagDiagram', names: "keyof import('markdag').MarkdagDiagram" },
    { heading: RENDER, header: OPTION_COLUMNS, label: 'RenderOptions', names: "keyof import('markdag').RenderOptions" },
    { heading: 'Searching a `MarkdagView`', header: ['Member', 'Meaning'], label: 'DiagramSearch', names: "keyof import('markdag').DiagramSearch" },
    { heading: MOUNT_EDITOR, header: OPTION_COLUMNS, label: 'EditorOptions', names: "keyof import('markdag/editor').EditorOptions" },
    { heading: MOUNT_EDITOR, header: ['Member', 'Meaning'], label: 'MarkdagEditor', names: "keyof import('markdag/editor').MarkdagEditor" },
    { heading: 'Modes', header: ['Mode setting', 'What the diagram offers'], label: 'EditorModeSetting', names: "import('markdag').EditorModeSetting" },
    {
        heading: REWRITING,
        header: ['`kind`', 'Fields', 'What it writes'],
        label: 'EditOp の kind',
        names: "import('markdag').EditOp['kind']",
        fields: { column: 'Fields', of: (name) => `Exclude<keyof Extract<import('markdag').EditOp, { kind: '${name}' }>, 'kind'>` },
    },
    {
        heading: REWRITING,
        header: ['`status`', 'Fields', 'Meaning'],
        label: 'EditOutcome の status',
        names: "import('markdag').EditOutcome['status']",
        fields: { column: 'Fields', of: (name) => `Exclude<keyof Extract<import('markdag').EditOutcome, { status: '${name}' }>, 'status'>` },
    },
    { heading: REWRITING, header: ['`code`', 'Meaning'], label: 'EditReasonCode', names: "import('markdag').EditReasonCode" },
    { heading: REWRITING, header: ['`code`', '`count`', 'Meaning'], label: 'EditNoteCode', names: "import('markdag').EditNoteCode" },
    { heading: REWRITING, header: ['Field', 'Meaning'], label: 'InspectNodeResult', names: "keyof import('markdag').InspectNodeResult" },
    { heading: 'The input', header: ['Field', 'Meaning'], label: 'DiffInput', names: "keyof import('markdag').DiffInput" },
    { heading: '`DocumentDiff`', header: ['Field', 'Meaning'], label: 'DocumentDiff', names: "keyof import('markdag').DocumentDiff" },
    {
        heading: '`DocumentDiff`',
        header: ['`changes[].kind`', 'Field', 'Meaning'],
        label: 'ChangeKind',
        names: "import('markdag').ChangeKind",
        fields: { column: 'Field', of: (name) => `Extract<keyof import('markdag').NodeDiff, (${CHANGE_FIELDS})['${name}']>` },
    },
    { heading: 'What is in sight', header: ['Field of `DiffVisibility`', 'Meaning'], label: 'DiffVisibility', names: "keyof import('markdag').DiffVisibility" },
    { heading: 'What is in sight', header: ['Field of `VisibleDiff`', 'Meaning'], label: 'VisibleDiff', names: "keyof import('markdag').VisibleDiff" },
    { heading: 'Drawing the differences', header: ['Option', 'Type', 'Meaning'], label: 'UpdateOptions', names: "keyof import('markdag').UpdateOptions" },
    { heading: 'Driving the view', header: ['Method', 'Meaning'], label: 'MarkdagView', names: "keyof import('markdag').MarkdagView" },
    { heading: 'View callbacks', header: ['Hook', 'When'], label: 'ViewHooks', names: "keyof import('markdag').ViewHooks" },
    { heading: 'The layout snapshot', header: ['Field of `PlacedEdge`', 'Meaning'], label: 'PlacedEdge', names: "keyof import('markdag').PlacedEdge" },
    { heading: 'Building an editing layer on the view', header: ['Option (`setOptions`)', 'Type', 'Default', 'Meaning'], label: 'ViewOptions', names: "keyof import('markdag').ViewOptions" },
    {
        heading: 'Reserved names',
        header: ['Hook', 'When', 'Extra fields on the context'],
        label: 'HookEvent',
        names: "import('markdag').HookEvent",
        // どのフックの文脈にもある欄は、別の表に並べてある
        fields: { column: 'Extra fields on the context', of: (name) => `Exclude<keyof import('markdag').HookContexts['${name}'], keyof import('markdag').HookContext>` },
    },
    { heading: 'The context', header: ['Field', 'Meaning'], label: 'HookContext の共通の欄', names: "keyof import('markdag').HookContext" },
    { heading: 'Standalone HTML', header: ['Option', 'Meaning'], label: 'StandaloneOptions', names: "keyof import('markdag/standalone').StandaloneOptions" },
];

export const SKIPPED_TABLES: SkippedTable[] = [
    { heading: 'Install', header: ['Import', 'What it is'], why: '入口の一覧。公開の型ではない (コード例の import は、入口の名前ごと検査している)' },
    { heading: 'Build from source', header: ['File', 'What it is'], why: '配布物のファイルの一覧。公開の型ではない' },
    { heading: 'Serving the files', header: ['Entry', 'Files requested', 'Embedded'], why: '入口ごとに取りに行くファイル。公開の型ではない' },
    { heading: 'CSS variables', header: ['Variable', 'Default', '`dark`', 'Used for'], why: 'CSS 変数。公開の型ではない' },
    { heading: 'Searching in the diagram', header: ['Key', 'What it does'], why: '検索のキー。公開の型ではない' },
    { heading: 'Markup of the search', header: ['Element or attribute', 'Meaning'], why: '検索の部品のマークアップ。公開の型ではない' },
    { heading: 'Keys and focus', header: ['Enter with a modifier', 'macOS', 'Windows, Linux and the rest'], why: '修飾キーつきの Enter。公開の型ではない' },
    { heading: 'Markup of the editing layer', header: ['Element or attribute', 'Meaning'], why: '編集の部品のマークアップ。公開の型ではない' },
    { heading: 'Drawing the differences', header: ['Change', 'What the diagram shows'], why: '差分の見え方。公開の型ではない' },
    { heading: 'Markup of the differences', header: ['Element or attribute', 'Meaning'], why: '差分の部品のマークアップ。公開の型ではない' },
    { heading: 'Markers', header: ['Marker', 'When'], why: '図に付く印のセレクタ。公開の型ではない' },
];

const WASM = 'markdag.wasm';
const CORE_RUNTIME = 'markdag.core.iife.js';
const EXPORTED = 'export:docs/examples/notation.md';

// 大きさを書いた文と、数字の順に並べた比べる相手。説明書の大きさの数字は、全部がどれかの文に入っていること
export const SIZES: SizeClaim[] = [
    { doc: USAGE, text: 'The embedded copy adds about {} to the development bundle', of: [{ file: 'chunks/wasm-embedded.js', as: 'raw' }] },
    { doc: USAGE, text: 'so it stays about {} in production too', of: [{ file: 'standalone.js', as: 'raw' }] },
    {
        doc: USAGE,
        text: 'it is about {}, {} with gzip and {} with brotli',
        of: [
            { file: WASM, as: 'raw' },
            { file: WASM, as: 'gzip' },
            { file: WASM, as: 'brotli' },
        ],
    },
    {
        doc: USAGE,
        text: 'the core runtime is about {} ({} gzipped)',
        of: [
            { file: CORE_RUNTIME, as: 'raw' },
            { file: CORE_RUNTIME, as: 'gzip' },
        ],
    },
    { doc: USAGE, text: 'the stylesheet {}', of: [{ file: 'style.css', as: 'raw' }] },
    {
        doc: USAGE,
        text: '`docs/examples/notation.md` exports to {} ({} gzipped)',
        of: [
            { file: EXPORTED, as: 'raw' },
            { file: EXPORTED, as: 'gzip' },
        ],
    },
];
