# Using the markdag library

markdag takes a Markdown string and draws the diagram inside an element you give it, with one call: `render(element, markdown)`. It does not return an SVG string. The diagram is built from absolutely positioned HTML (the nodes) and SVG layers (lines, frames, fold circles), because nodes can contain arbitrary HTML such as video, iframes and CSS animations.

markdag is a prototype (0.x). The API may change until v1. Parsing, building the model and the layout run in a WebAssembly module (`markdag.wasm`, compiled from Rust); the view is TypeScript. Load the module once with `await init()` before the first call that parses or draws (see [Initialize](#initialize)). Parsing and building the model need no DOM and run in Node; drawing needs a browser.

## Install

```sh
npm install markdag
```

| Import | What it is |
| --- | --- |
| `markdag` | The default entry. `render` loads KaTeX and highlight.js from a CDN when a document needs them |
| `markdag/core` | The same API. Never loads scripts from outside the page (see [`markdag` and `markdag/core`](#markdag-and-markdagcore)) |
| `markdag/editor` | `mountEditor`: the diagram with a GUI editing layer that rewrites the Markdown (see [GUI editing](#gui-editing-markdageditor)). Built on `markdag/core`, with no `init` of its own |
| `markdag/standalone` | `buildStandaloneHtml`: writes a diagram as one HTML file that opens on its own (see [Standalone HTML](#standalone-html)) |
| `markdag/style.css` | The stylesheet, for pages that set `injectStyle: false` |
| `markdag/frontmatter.schema.json` | JSON Schema of the frontmatter |

## Build from source

```sh
npm install
npm run build
```

The build compiles the Rust crates first, so it needs a Rust toolchain with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`). To rebuild only `dist/markdag.wasm`, run `npm run build:wasm`. Do not call `cargo build` for it yourself: the script passes the flags that replace the paths of your machine in the file, and the build fails if a path under `/Users/` or under your home directory is left. If you put `CARGO_HOME` or `RUSTUP_HOME` elsewhere, their paths are replaced too, but the build does not check them. To add compiler flags of your own, set the `RUSTFLAGS` environment variable; `rustflags` in a cargo configuration file is not used.

| File | What it is |
| --- | --- |
| `dist/markdag.js` | ES module of the default entry |
| `dist/core.js` | ES module of the `markdag/core` entry |
| `dist/editor.js`, `dist/editor.dev.js` | ES module of the `markdag/editor` entry, and its development entry (a plain re-export). It has no `init`: it shares the WebAssembly module with `dist/markdag.js` and `dist/core.js` through `dist/chunks/`. There is no IIFE file for it |
| `dist/chunks/` | Code shared by the two ES modules, and `wasm-embedded.js` (`markdag.wasm` as base64, read only by the development entries) |
| `dist/markdag.wasm` | The WebAssembly module. The ES modules load it from next to themselves |
| `dist/markdag.dev.js`, `dist/core.dev.js`, `dist/standalone.dev.js` | Development entries: re-export the matching ES module, but `init()` without a source uses the embedded copy in `dist/chunks/wasm-embedded.js`. Selected by the `development` export condition |
| `dist/markdag.iife.js` | Everything in one file for a `<script>` tag, with `markdag.wasm` embedded (base64). Defines the global `markdag` (default entry only) |
| `dist/markdag.core.iife.js` | The `markdag/core` entry in one file, with `markdag.wasm` embedded. Also defines the global `markdag`. This is the runtime a standalone HTML page carries |
| `dist/standalone.js` | ES module of the `markdag/standalone` entry, with the core runtime and the stylesheet baked in as strings |
| `dist/style.css` | The stylesheet |
| `dist/frontmatter.schema.json` | JSON Schema of the frontmatter |
| `dist/types/` | Type declarations |

## Initialize

Each entry exports `init(source?)`. It loads `markdag.wasm` and resolves when the module is ready. Await it once before the first call that parses, builds a model, lays out or draws:

```ts
import { init, render } from 'markdag';

await init();
const diagram = render(document.getElementById('diagram')!, markdownText);
```

- `source` is optional. Without it, the ES module entries load `markdag.wasm` from next to the entry file (`new URL('./markdag.wasm', import.meta.url)`), and the development entries and the IIFE files use an embedded copy. Pass a URL (string or `URL`), a `Response`, the bytes (`BufferSource`) or a compiled `WebAssembly.Module` to load it from somewhere else.
- Calling `init` again after it resolved does nothing, and calls made while it is loading wait for the same load. If loading fails, the promise rejects and the next `init` tries again.
- Called before `init` resolved, the functions that need the module throw `WasmNotReadyError`: `parseDocument`, `buildModel`, `checkFrontmatter`, `render`, `toggleTask`, `nextTaskMark`, `replaceLeadingMark`, `suggestTagKeys`, `suggestTagValues`, `buildStandaloneHtml`, `editSource`, `inspectNode`, `diffDocuments`, `visibleDiff`, `mountEditor` (from `markdag/editor`), and `MarkdagView.setDocument` (the layout). These work without it: `createHookBridge`, `formatTag`, `formatDiagnostics`, `taskMarkOf`, `taskStateOf`, `isTaskMark` and the constants. `isReady()` tells whether the module is loaded.
- `markdag/standalone` is bundled separately and does not share the module with the other entries: import and await its own `init` before `buildStandaloneHtml`.
- `markdag/editor` has no `init`. Await `init` from `markdag/core` (or `markdag`) before `mountEditor`: the three entries come from one build and share the loaded module.
- Errors: `WasmNotReadyError` (called before `init`), `WasmTrapError` (the module aborted inside a call; `functionName` and `panicMessage` say where. The module is re-created, so the next call works), and `MarkdagError` (a call rejected its input; `code` is `invalid-input`, `layout-error`, `standalone-error`, `output` or, for an update that a `transformSource` hook may not make, `update-in-transform` (see [Drawing the differences](#drawing-the-differences)); `functionName` names the call). All three are exported from every entry.

In Node, `await init()` reads `markdag.wasm` from the installed package as a file. `parseDocument`, `buildModel` and `checkFrontmatter` then run without a DOM:

```ts
import { readFile } from 'node:fs/promises';
import { buildModel, formatDiagnostics, init, parseDocument } from 'markdag';

await init();
const source = await readFile('plan.md', 'utf8');
const parsed = parseDocument(source);
const model = buildModel(parsed.nodes, parsed.frontmatter, source);
console.log(formatDiagnostics(model.diagnostics));
```

With a bundler, `await init()` needs no configuration. `package.json` picks the entry by the `development` export condition:

- Development (Vite's dev server, webpack with `mode: 'development'`, or Node with `--conditions=development`): the entries `dist/*.dev.js`, where `init()` decodes the embedded copy of `markdag.wasm`. Nothing depends on where the dev server puts the entry (Vite's dependency pre-bundling moves it), so no `optimizeDeps` setting is needed and no `.wasm` file is requested. The embedded copy adds about 7.7 MB to the development bundle.
- Production and everything else without the `development` condition (Vite's `vite build`, webpack with `mode: 'production'`, plain Node): the entries write the location as `new URL('./markdag.wasm', import.meta.url)`, which bundlers recognize as an asset. The build copies `markdag.wasm` into the output as a separate file (Vite: `assets/markdag-<hash>.wasm`, webpack: `<hash>.wasm`), rewrites the URL, and does not include the embedded copy.

Verified with Vite 8.3 (dev server, `vite build` and `vite preview`) and webpack 5.111 (both modes). webpack's `mode: 'development'` still emits `markdag.wasm` as an asset, because the development entry imports the production entry, but the page does not request it. `markdag/standalone` always carries the core runtime with its own embedded copy (it is what the exported page runs), so it stays about 8.2 MB in production too.

To load `markdag.wasm` from somewhere else, pass its URL to `init`. The file is exported as `markdag/markdag.wasm`: in Vite, `import wasmUrl from 'markdag/markdag.wasm?url'`; in webpack, `new URL('markdag/markdag.wasm', import.meta.url)`.

## Serving the files

The files of this package that a page requests depend on the entry. The table is for `init()` without an argument. Given a URL, `init` requests that file instead, also in the development entries and the IIFE files, which then do not use their embedded copy.

| Entry | Files requested | Embedded |
| --- | --- | --- |
| `markdag`, `markdag/core` | `markdag.js` or `core.js`, the shared code in `chunks/`, `markdag.wasm` | The stylesheet |
| `markdag/editor`, with `init` from `markdag/core` or `markdag` | `editor.js`, `core.js`, and the files of the entry that `init` comes from | The stylesheet |
| `markdag/standalone` | `standalone.js`, `markdag.wasm` | The core runtime and the stylesheet, for the exported page |
| Development entries with `init` (`markdag.dev.js`, `core.dev.js`, `standalone.dev.js`) | The file itself, `chunks/wasm-embedded.js`, and the files of the entry above without `markdag.wasm` | `markdag.wasm`, in `chunks/wasm-embedded.js`, and what the entry above embeds |
| Development entry of `markdag/editor` (`editor.dev.js`) | The file itself, `editor.js`, `core.js`, the shared code in `chunks/`, and the files of the development entry that `init` comes from, which is the one that requests `chunks/wasm-embedded.js` | The stylesheet |
| `markdag.iife.js`, `markdag.core.iife.js` | Only the file itself | `markdag.wasm` and the stylesheet |
| Exported standalone HTML | Only the file itself | The core runtime with `markdag.wasm`, the stylesheet and the document |

In a production build (Vite's `vite build`, webpack with `mode: 'production'`), the bundler merges the JavaScript of the ES module entries into its own files and keeps `markdag.wasm` as a separate one. The stylesheet in all of these, and in `dist/style.css`, has no comments and no whitespace between rules and declarations. Its rules and values are the same as in `src/style.css` of the repository.

**Compression.** Serve `markdag.wasm` compressed: it is about 5.8 MB, 2.08 MB with gzip and 1.40 MB with brotli. With the matching `Content-Encoding` header the browser decompresses it, and the call to `init` stays the same. Choose the encoding from the `Accept-Encoding` header of the request: Safari does not list `br` over plain HTTP.

**Content type.** Serve `markdag.wasm` as `Content-Type: application/wasm`, with nothing after it. With another type, no type, or a parameter (`application/wasm; charset=utf-8`), the promise of `init` rejects with a `TypeError` about the MIME type, and `init` does not try another way to load the file. If you cannot change the server, pass the bytes, which are not checked for a type:

```ts
import { init } from 'markdag';

const response = await fetch('/assets/markdag.wasm');
await init(await response.arrayBuffer());
```

**Preloading.** `init` requests `markdag.wasm` only after the JavaScript has loaded. A preload in the `<head>` starts the download with the page:

```html
<link rel="preload" href="/assets/markdag.wasm" as="fetch" type="application/wasm" crossorigin>
```

- Give `href` the same URL that `init` requests, query included, and add `crossorigin` on the same origin too. Otherwise the file may be downloaded twice.
- Safari does not hand the preloaded file to `init` directly, so it may download the file twice even when the link is written this way.
- When Vite adds a hash to the file name, write the path in `node_modules` in `index.html`. `vite build` replaces it with the name that `init` requests:

    ```html
    <link rel="preload" href="/node_modules/markdag/dist/markdag.wasm" as="fetch" type="application/wasm" crossorigin>
    ```

    With Vite's dev server, the page downloads the preloaded file as well, although the development entries do not use it.
- When `init` is called without an argument, the development entries and the IIFE files request no `markdag.wasm`, and neither does an exported page, so there is nothing to preload.

## Render a document

With a bundler:

```ts
import { init, render } from 'markdag';

await init();
const diagram = render(document.getElementById('diagram')!, markdownText);
console.log(diagram.diagnostics);
```

With a script tag (the IIFE file embeds `markdag.wasm`, so `init()` takes no argument and makes no request):

```html
<div id="diagram" style="height: 600px"></div>
<script src="dist/markdag.iife.js"></script>
<script>
    markdag.init().then(() => {
        const diagram = markdag.render(document.getElementById('diagram'), markdownText);
    });
</script>
```

- Give the container a height. The diagram fills the container and pans and zooms inside it. A container with no height is given `480px`, until the diagram is destroyed.
- `render` adds the class `markdag` to the container and replaces its content. If the container already holds a diagram, that diagram is destroyed first: see [One diagram per container](#one-diagram-per-container).
- The stylesheet is added to `<head>` once, automatically. Pass `injectStyle: false` and load `markdag/style.css` yourself if the page forbids inline styles.
- When the document uses math or code highlighting, the KaTeX and highlight.js stylesheets are loaded from a CDN. If the page has no `window.katex` or `window.hljs`, `render` from `markdag` also loads the missing script from jsDelivr once per page and redraws the diagram when it arrives (if it cannot be loaded, math stays as TeX source and code stays uncolored). `render` from `markdag/core` never loads scripts: it uses KaTeX and highlight.js only when the page already has them. The loaded scripts are pinned to exact versions (`katex@0.16.18/dist/katex.min.js` and `@highlightjs/cdn-assets@11.11.1/highlight.min.js`) and carry Subresource Integrity (`integrity` with a sha384 hash and `crossorigin="anonymous"`), so if the CDN serves different bytes the browser refuses to run the script and the diagram stays as it is when the script cannot be loaded. Changing either version requires replacing its hash, computed from the new file (`curl -s <URL> | openssl dgst -sha384 -binary | openssl base64 -A`). The stylesheets are not covered by SRI.
- The HTML in the Markdown is inserted into the page as it is, without sanitizing (`<script>` tags do not run, but event handler attributes do). Render only Markdown you trust.

## `render(container, markdown, options?)`

Returns a `MarkdagDiagram`:

| Member | Meaning |
| --- | --- |
| `diagnostics` | Diagnostics of the last rendered document (see [validation.md](validation.md)) |
| `update(markdown, options?)` | Render a new version of the document, keeping zoom, pan and fold state where the tree shape is unchanged. `options` passes the files that changed with it, and the earlier version to show the differences from (see [Drawing the differences](#drawing-the-differences)). Returns the diagnostics |
| `clearDiff(fadeMs?)` | Let the differences fade out and go back to the plain diagram, in 1500 ms unless you pass a time. Without a time, a diagram that draws more than 500 nodes does not fade. Returns a `Promise` that resolves when the plain diagram is there; its nodes may still be moving into the room that was left (see [Drawing the differences](#drawing-the-differences)) |
| `getDiff()` / `getVisibleDiff()` | The differences that are shown (`DocumentDiff`), and which of them are in sight (`VisibleDiff`), or `null` |
| `source` | The current source text: the last text given to `update`, or the text a task click, `toggleTasks` or a hook's `ctx.api.update` wrote. It is the text before `transformSource`. When a `beforeUpdate` hook cancelled `update`, it is still the previous text, so the caller can tell |
| `toggleTasks(ids)` | Advance the task mark of several nodes in one rewrite, as a click on each mark would (`markdag/editor` uses it for Space). `ids` are node ids of the drawn document (`view.getDocument().parsed`); ids that are not in it or are not tasks are skipped, and duplicates count once. Each task is checked as a click checks it: the state is in `markdag.tasks.cycle`, a `transformSource` hook did not move the line, then `markdag.rules` and `beforeTaskToggle` (with `byUser` `true`). The tasks are checked upstream first: a task comes after the tasks among `ids` that are upstream of it, the same upstream that `taskToggle.requireUpstreamDone` checks (the lines from `markdag.relations`, starting at the task and at each of its ancestors, as far as they go, also through tasks that are not in `ids`). Tasks with no such link between them keep document order; where both orders cannot hold, the next task is the first in document order with no unchecked upstream task among `ids`, and when a cycle of relations leaves none, the rest follow in document order. The order of `ids` does not matter, and the lines of the source stay in their order. From the second task on, the hooks see the document with the earlier tasks already advanced, so a task selected together with its upstream task can advance. When all pass, the source is rewritten and drawn once, `onChange` is called once, then `onTaskToggle` for each task, and it returns `true`. Checking stops at the first task refused: the tasks after it are not checked (their `beforeTaskToggle` is not called), only that refusal is reported, as a click would report it (`hook-rejected` through `onDiagnostic`), nothing changes, and it returns `false`. Advanced or not, the `onToggleTask` callbacks added with `view.addHooks` are then called once for each task, in the order checked, as for a click (see [View callbacks](#view-callbacks)). It also returns `false` when no id is a task. `beforeUpdate` does not run, as for a click |
| `fit()` | Fit the whole diagram in the container |
| `expandAll()` / `resetFold()` | Open every node / go back to the initial fold state |
| `destroy()` | Remove the diagram and its listeners, and put the container back as it was, empty. See [One diagram per container](#one-diagram-per-container) |
| `view` | The underlying `MarkdagView` (see [Driving the view](#driving-the-view)) |

An application that builds an object of the `MarkdagDiagram` type itself (without `render`) has to add `toggleTasks`. `createHookBridge` does not offer it.

Options:

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `theme` | `'light' \| 'dark'` | `'light'` | Background and the colors that depend on it |
| `details` | `'auto' \| 'always' \| 'hover' \| 'click'` | `'auto'` | How node details are shown. `auto` follows `markdag.details.display` in the document |
| `legend` | `boolean` | `true` | Show the legend. Which items appear and the corner where it is placed follow `markdag.legend.display` and `markdag.legend.position` in the document |
| `animate` | `boolean` | `true` | Animate fold and relayout. The answer of the editor to an arrow key with nowhere to go does not follow it (see [Moving the selection with the arrow keys](#moving-the-selection-with-the-arrow-keys)) |
| `interaction` | `'view' \| 'edit'` | `'view'` | How presses and clicks on the diagram are taken. `edit` is for an application that puts its own editing layer on the diagram. See [Building an editing layer on the view](#building-an-editing-layer-on-the-view) |
| `dragToPan` | `'primary' \| 'middle' \| 'both'` | `'primary'` | The mouse button that pans by dragging empty space. See [Building an editing layer on the view](#building-an-editing-layer-on-the-view) |
| `injectStyle` | `boolean` | `true` | Add the stylesheet to `<head>` |
| `search` | `boolean` | `true` | Let the reader search the diagram with ⌘F / Ctrl+F. `false` leaves the key to the browser, or to a search of your own. See [Searching in the diagram](#searching-in-the-diagram) |
| `types` | `Record<string, unknown>` | none | The files referenced by `markdag.types.$ref`, keyed by the path exactly as written in the document, each parsed from YAML (`null` when it could not be read). markdag does not read files; see [Tag types from other files](#tag-types-from-other-files) |
| `icons` | `Record<string, unknown>` | none | The files referenced by `markdag.icons.$ref`, in the same shape as `types`. See [Logo aliases from other files](#logo-aliases-from-other-files) |
| `logos` | `Record<string, string>` | none | The SVG text of the logos written as relative paths, keyed by the path as written. The diagram takes these paths from here and does not ask `resolveIcon` for them |
| `diffFrom` | `string \| DiffInput` | none | An earlier version of the document: the diagram shows what changed since. See [Drawing the differences](#drawing-the-differences) |
| `resolveIcon` | `IconResolver` | none | Returns the SVG of a logo the document names. Without it, logos stay as text. See [Logos](#logos) |
| `onChange` | `(markdown: string) => void` | none | Called when the reader clicks a task (`- [ ]` or `## [ ]`) or `toggleTasks` advances tasks, and the source text changes |
| `onFoldChange` | `(folded: number[], byUser: boolean) => void` | none | Called when the fold state changes (see [View callbacks](#view-callbacks)) |
| `onTransform` | `(transform: { x, y, k }, byUser: boolean) => void` | none | Called when pan or zoom changes (see [View callbacks](#view-callbacks)) |
| `onLayout` | `(snapshot: LayoutSnapshot) => void` | none | Called when a layout pass finished (see [View callbacks](#view-callbacks)) |
| `hookRefs` | `Record<string, unknown>` | none | The modules referenced by `markdag.hooks.$ref`, keyed by the path exactly as written in the document. markdag does not import anything; see [Hooks](#hooks) |
| `hooks` | `HookModule \| HookModule[]` | none | Hooks the application passes itself. They run after the ones the document declared |
| `onDiagnostic` | `(diagnostic: Diagnostic) => void` | none | A diagnostic raised while a hook ran (`hook-rejected`, `hook-failed`). Diagnostics of the document itself are in `diagnostics` |
| `onHookError` | `(error: unknown, info: { event, ref }) => void` | none | A hook threw. The hook is skipped and the rest keep running |

### One diagram per container

A container holds one live diagram, whichever way it was drawn: `render`, `mountEditor`, `mountStandalone` or `new MarkdagView`.

- Drawing into a container that already holds a diagram destroys the earlier one first, as its `destroy()` would: its `onDestroy` [hooks](#hooks) run and its listeners are removed. You do not have to call `destroy()` before drawing again. An earlier diagram of `mountEditor` is cleaned up the same way, with its editing layer.
- Once a diagram is destroyed, by `destroy()` or by another diagram drawn in its container, it calls none of your callbacks and hooks again. Its `update` returns the last diagnostics and does not change `source`, its `toggleTasks` returns `false`, and its other methods do not touch the container or an element passed to `attachOverlay`. Calling its `destroy()` does nothing, so a diagram drawn there later stays.
- `destroy()` empties the container and puts back the classes, the `data-*` attributes and the height that markdag set on it. A value your application changed after markdag set it is left as it is. The values come back, not their spelling: the `class` and `style` attributes may have other spacing or another order than you wrote, and an empty one is removed. A container without a height of its own collapses again. When another diagram takes the container over, the `480px` stays, so the page does not jump. What the container held before the first diagram does not come back.
- When `render`, `mountEditor` or `mountStandalone` throws while it draws (for example `MarkdagError` from the layout, or an error thrown by your `onLayout`), it destroys the unfinished diagram in the same way and then throws the error. If the hooks were already loaded, their `onDestroy` runs.
- Your callbacks and hooks may destroy the diagram, or draw another one in its container, while an operation is in progress. The rest of that operation is then skipped, with its remaining callbacks and hooks (such as `onDocument`, `onChange` and `onFoldChange`). When it happens in a `before*` callback or hook, the operation is cancelled, as with `false`: `update` keeps the source and returns the last diagnostics.

### CSS variables

Colors, fonts and the node width are CSS custom properties that the stylesheet sets on the container (the element with the class `markdag`). The `dark` theme adds the class `markdag-dark` to the container, which sets the values in the `dark` column.

| Variable | Default | `dark` | Used for |
| --- | --- | --- | --- |
| `--markdag-bg` | `#ffffff` | `#27272a` | Background of the diagram and of the details popover |
| `--markdag-panel` | `#ffffff` | `#232428` | Background of the legend and of the panels of the editing layer |
| `--markdag-border` | `#d5dbe3` | `#3a3c42` | Borders of the legend and the popover, and the bar beside details |
| `--markdag-text` | `#1f2933` | `#e6e8eb` | Text of the legend and the editing layer. Node text uses `--markdag-text-color` |
| `--markdag-muted` | `#5b6875` | `#9aa4b2` | Group labels and tags of a node |
| `--markdag-accent` | `#3b7dd8` | `#6fa3ee` | The milestone mark, the `i` button, the selection outline and the light on its edge |
| `--markdag-edge-tree` | `#9aa0a6` | same | Nodes under no branch start when the document has `markdag.branches`, and their lines |
| `--markdag-edge-excluded` | `#d64545` | `#ff7b7b` | A line that would make a cycle once closed branches are merged: it is drawn, but not used to place nodes |
| `--markdag-max-width` | `9999px` | same | Width of the element each node is placed in |
| `--markdag-font` | `300 16px/20px sans-serif` | same | Font of the node text |
| `--markdag-text-color` | `#333` | `#eee` | Node text, and the default color of table borders and task boxes in nodes |
| `--markdag-a-color` | `#0097e6` | same | Links in nodes |
| `--markdag-a-hover-color` | `#00a8ff` | same | A link in a node under the pointer |
| `--markdag-code-bg` | `#f0f0f0` | `#1a1b26` | Background of inline code and code blocks in nodes |
| `--markdag-code-color` | `#555` | `#ddd` | Text of inline code and code blocks in nodes |
| `--markdag-highlight-bg` | `#ffeaa7` | same | Background of highlighted text (`==text==`) in nodes |
| `--markdag-table-border` | `1px solid currentColor` | same | Borders of tables in nodes |
| `--markdag-search-bg` | `#ffd54a` | `#8a6700` | Background of the text that matches the search, and of the match count on a folded branch |
| `--markdag-search-text` | `#1f2933` | `#ffffff` | Text on that background |
| `--markdag-search-current-bg` | `#ff9f1a` | same | Background of the matching text in the current match, and the outline of its node or frame |
| `--markdag-search-current-text` | `#1f2933` | same | Text on that background |
| `--markdag-diff-added` | `#2da44e` | `#3fb950` | [Differences](#drawing-the-differences): outlines, lines and labels of what was added |
| `--markdag-diff-removed` | `#cf222e` | `#ff7b72` | Differences: removed text, and the outlines and lines of what is gone |
| `--markdag-diff-changed` | `#9a6700` | `#d29922` | Differences: the labels at the end of a node |
| `--markdag-diff-moved` | `#8250df` | `#a987f5` | Differences: the earlier place of a moved node, and the line and the copy to the place it has now |
| `--markdag-diff-ins-bg` | `#d2efd9` | `#22452d` | Differences: background of added text |
| `--markdag-diff-del-bg` | `#ffe9e8` | `#4a2a2d` | Differences: background of removed text |
| `--markdag-diff-veil` | `--markdag-text-color` at 60% | same | Differences: the blurred text of a changed node |
| `--markdag-diff-blur` | `1px` | same | Differences: how much the rest is blurred, in diagram units. `0px` for no blur |
| `--markdag-diff-fade` | `0.55` | same | Differences: opacity of the rest. `1` for no fade |

Override a variable on the container itself. The stylesheet sets them with the selector `.markdag`: a rule with the same selector takes effect only when it is loaded after the stylesheet (`render` adds it at the end of `<head>` on its first call; with `injectStyle: false`, it is where you load `markdag/style.css`), and a more specific selector, such as `.app .markdag`, takes effect wherever it is. The `dark` values are set with `.markdag.markdag-dark`, so override them with a selector more specific than that, such as `.app .markdag.markdag-dark`. A value set on an ancestor of the container has no effect, because the container sets every variable itself.

```css
.app .markdag { --markdag-a-color: #d0367a; --markdag-max-width: 360px; }
.app .markdag.markdag-dark { --markdag-bg: #101418; }
```

The size, padding and font size of the details mark (`.mdag-note-mark`) and of the search controls (`.mdag-search-input`, `.mdag-search-button`, `.mdag-search-inside`, `.mdag-search-options input`) are set with two classes, so that page rules for `button` and `input` do not change them. To change them, use a selector with more classes: `.app .markdag .mdag-note-mark { width: 20px; height: 20px; }`.

In forced colors mode (Windows contrast themes), the stylesheet sets the color variables to system colors, over your own values, and marks states with outlines and borders instead of backgrounds and shadows. Group colors and line colors stay as the document gives them.

## `markdag` and `markdag/core`

The two entries export the same names and parse the same way. The difference is what `render` does when a document uses math or code highlighting and the page has no `window.katex` or `window.hljs`: `render` from `markdag` loads the missing script from jsDelivr (see [Render a document](#render-a-document)), and `render` from `markdag/core` does not, so math stays as TeX source and code stays uncolored unless the page loaded KaTeX or highlight.js itself. Use `markdag/core` when the page must not load scripts from outside.

## Searching in the diagram

A diagram drawn by `render` or `mountEditor`, and a page made by `markdag/standalone`, can be searched: ⌘F (Ctrl+F outside macOS and iOS) opens a search bar at the top right of the diagram. Searching never changes the source, and `onChange` is not called. The labels of the search bar are in Japanese.

Pass `search: false` to turn it off. Do so when your application has its own search on ⌘F: otherwise both can open.

**What is searched**

- Node names, details, tags, the labels of group frames (`boundary: true`), and the group name shown as `%` + label to the right of a node in a group without a `color`. The label is searched, not the name written in the source. The legend is not searched, so a group with a `color` and no frame is not found.
- The text as it is shown. The URL of a link is not searched, in a name, in details or in a tag (`#pr:[PR 12](https://example.com/12)` is found by `#pr:PR 12`, not by `example.com`). Bold text and links do not split it, but a match does not run across paragraphs, list items, table cells or lines of a code block. Math, logos and HTML comments are not searched, nor is raw HTML inside an element with `hidden` or in a closed `<details>` (its `<summary>` is). The readings of `<ruby>` are searched apart from the text they annotate.
- Upper and lower case, and full-width and half-width forms, are the same. Hiragana and katakana are not. White space around the search text is dropped; white space inside it has to match.
- Details and tags the document never shows (`never` in `markdag.tags.display`, or in the `details` and `tags` of `markdag.tasks.dim`) are not searched.
- Two checkboxes narrow the search, both on at first: 「詳細も探す」 (details too) and 「畳まれているノードも探す」 (nodes in folded branches too). The checkboxes and the search text are remembered while the diagram exists.

**What the reader sees**

- Each keystroke searches and goes to a match: the current one while it still matches, or else the first match that is fully on the screen, or else the first in document order. The bar shows the position and the count (`2 / 10`), and lists the matches. The count is of nodes and groups, not of occurrences.
- Matching text is colored, and the other nodes and the lines fade. When nothing matches, nothing fades and the diagram does not move.
- The diagram moves only when the match is off the screen or behind the search bar. The move takes 0.25 seconds; with `animate: false`, or when the reader's system asks for reduced motion, it is immediate. When the matching text would be smaller than 11 CSS pixels (measured inside the container, before any scaling by its ancestors), the diagram is also zoomed in until it is 16 pixels, or to scale 1 if that comes first.
- A match in the details popover opens the popover, and going on closes it. A `beforeDetailsShow` hook that returns `false` keeps it closed.
- A folded branch with matches shows how many it holds. Going to one of them opens the branch, and going on to a match elsewhere folds it again. Closing the search keeps open only the branches around the current match. Branches the reader opens or folds during the search stay as the reader left them.

**Keys**

| Key | What it does |
| --- | --- |
| ⌘F / Ctrl+F | Open the search bar. When it is open, go back to its field and select the text |
| Enter or ↓, Shift+Enter or ↑ (in the field) | Next match, previous match. After the last match comes the first |
| ⌘G / Ctrl+G, with Shift | Next match, previous match, while the search bar is open |
| Esc | Close the search bar. The next Esc is the diagram's own |

- The diagram takes ⌘F only when focus is inside its container, or when nothing has focus and the pointer was last over the container. Elsewhere on the page ⌘F is the browser's, and two diagrams on one page do not take each other's keys. This also holds inside a shadow root, open or closed; load `markdag/style.css` into the shadow root yourself.
- While an IME is composing, nothing is searched. The Enter that commits the text does not go to the next match.
- In the GUI editor, the keys typed in the search bar are not commands. ⌘G with focus in the diagram still makes a group. ⌘F commits an open name or details input first. Closing the search selects the current match, the node or the group whose frame label matched, unless the reader selected something else meanwhile. So Enter then renames it.

**Callbacks**

`onFoldChange` reports the branches the search opens and folds with `byUser` `false`. When closing the search leaves the fold state different from what your application last heard as the reader's, it is reported once more with `byUser` `true`. So an application that stores the fold state can store it on `byUser` `true` alone; what `getFolded()` returns while the search bar is open includes the branches opened for the moment. `onTransform` gets `byUser` `false`: on each frame of a move, and once when the move also opens or folds a branch.

### Searching a `MarkdagView`

A `MarkdagView` you create yourself has no search until you attach one:

```ts
import { attachSearch, init, MarkdagView } from 'markdag/core';

await init();
const view = new MarkdagView(container);
const search = attachSearch(view); // ⌘F works from here on

searchButton.addEventListener('click', () => search.open());
```

`attachSearch(view)` is exported from `markdag` and `markdag/core`, and returns a `DiagramSearch`. Calling it again for the same view returns the same object, also for the view of `render` and `mountEditor`, so a button of your own can open their search with `attachSearch(diagram.view).open()`. (With `search: false`, this call attaches one.)

| Member | Meaning |
| --- | --- |
| `isOpen` | Whether the search bar is open |
| `open()` | As ⌘F: open the search bar and focus its field |
| `close()` | As Esc |
| `destroy()` | Close the search and remove it from the diagram. ⌘F goes back to the browser. `view.destroy()` does this too |

### Markup of the search

| Element or attribute | Meaning |
| --- | --- |
| `.mdag-search` | The search bar, a child of the container. `data-empty` when nothing matches |
| `.mdag-search-item` | A row of the list, with `aria-selected="true"` on the current match |
| `.mdag-search-inside` | The count on a folded branch: a button that goes to the first match inside. `data-count-only` while the diagram is so small that only the number is shown |
| `.mdag-node[data-search-current]`, `.mdag-frame[data-search-current]` | The node or the group frame of the current match |
| `.mdag-node[data-search-details]` | A node whose match is in the popover: its `i` button takes the search color |
| `::highlight(mdag-search)`, `::highlight(mdag-search-current)` | The matching text, colored with the CSS Custom Highlight API. In a browser without it the text is not colored; the rest works the same |

## GUI editing (`markdag/editor`)

`mountEditor` draws a document with `render` from `markdag/core` and puts an editing layer on top: a toolbox, a bar of operations over the selection, name, details and tag inputs, a legend panel for line colors and groups, hints, notices, undo and redo, keys and drags. Each operation rewrites the Markdown with [`editSource`](#rewriting-the-source) and redraws. While it is mounted the editor holds the source text, and it reports every change it makes through `onChange`.

```ts
import { init } from 'markdag/core';
import { mountEditor } from 'markdag/editor';

await init(); // markdag/editor has no init of its own
const editor = mountEditor(container, markdownText, {
    mode: 'switch',
    onChange: (markdown) => saveFile(markdown),
    onModeChange: (mode, byUser) => console.log(mode, byUser),
    onSelectionChange: (selection) => console.log(selection.kind),
});
```

- Give the container a height, as for `render`. The stylesheet is added the same way; with `injectStyle: false`, load `markdag/style.css`, which also holds the rules of the editing layer.
- Math and code highlighting work as with `render` from `markdag/core`: KaTeX and highlight.js are used only when the page already has them. Nothing is loaded from outside.
- The document's hooks and `markdag.rules` run as with `render` (pass `hookRefs` and `hooks`). An editing operation, `setSource`, undo and redo go through `beforeUpdate`; when a hook cancels, the source stays as it was (an operation shows a notice that says so).
- The labels, hints and notices of the editing layer are in Japanese, and so are `EditReason.message` and `EditNote.message`. The notice after an edit ends with the `message` of each note.
- `markdag/editor` exports `mountEditor` and the types `EditorOptions`, `MarkdagEditor`, `EditorSelection`, `EditorMode` and `EditorModeOption`.

### `mountEditor(container, markdown, options?)`

Options:

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `mode` | `'document' \| 'view' \| 'edit' \| 'switch'` | `'document'` | Which modes the diagram offers. `document` follows `markdag.editor.mode` in the document; the other values override it (see [Modes](#modes)) |
| `onChange` | `(markdown: string) => void` | none | The source changed through the diagram: an editing operation, undo or redo, a task click, Space on selected tasks, or a hook's `ctx.api.update`. Not called for `setSource` |
| `onModeChange` | `(mode: EditorMode, byUser: boolean) => void` | none | The mode changed between `view` and `edit`. `byUser` is `true` only for a click on the segment (the view / edit switch in the diagram). Not called on mount |
| `onSelectionChange` | `(selection: EditorSelection) => void` | none | The selection changed, including the selection the editor picks after a rewrite or a redraw, and the clearing when the mode switches to `view`. Not called on mount |
| `theme`, `animate`, `injectStyle`, `search`, `types`, `icons`, `logos`, `diffFrom`, `resolveIcon`, `hookRefs`, `hooks`, `onDiagnostic`, `onHookError`, `onFoldChange`, `onTransform`, `onLayout` | | | As in the [`render` options](#rendercontainer-markdown-options). `onFoldChange`, `onTransform` and `onLayout` are not called after `destroy` |

`legend` and `details` are not options. The editor does not draw the view's legend; it shows its own legend panel (line colors and groups) in the corner `markdag.legend.position` names: in `view` mode with the items `markdag.legend.display` asks for, in `edit` mode with both sections, opened and closed from its heading. In `edit` mode the details are shown as chosen in the toolbox (on hover at first), in `view` mode as the document says. Neither changes the source.

Returns a `MarkdagEditor`:

| Member | Meaning |
| --- | --- |
| `view` | The `MarkdagView` (see [Driving the view](#driving-the-view)). The application can read it (`getFolded`, `getTransform`) and add its own callbacks with `view.addHooks` |
| `diagnostics` | Diagnostics of the last drawn document, as `render` reports them |
| `getSource()` | The current source text |
| `setSource(markdown, options?)` | Replace the source (the application's own text field changed). Redraws like `update`, with the same `options` (see [Drawing the differences](#drawing-the-differences)), keeping zoom, pan and fold state, and pushes the previous text onto the undo history. Does not call `onChange`. An open name or details input is closed without saving (undo and redo do the same). The same text as now does nothing, unless one of the `options` is given: then the diagram is redrawn, and nothing is added to the history. When a `beforeUpdate` hook cancels, the source stays as it was. Returns the diagnostics |
| `getMode()` | `'view'` or `'edit'` |
| `setMode(mode)` | Switch the mode and return `true`, only when the mode setting is `switch` (also with `segment.display: false`). Otherwise does nothing and returns `false`. Calls `onModeChange` with `byUser` `false` when the mode changed |
| `getSelection()` | A copy of the selection. `{ kind: 'none' }` in `view` mode |
| `undo()` / `redo()` | Step through the history, in either mode. Calls `onChange` when the source changed. `false` when there is nothing to undo or redo, or a `beforeUpdate` hook cancelled. Up to 200 steps are kept |
| `clearDiff(fadeMs?)`, `getDiff()`, `getVisibleDiff()` | As for the diagram of `render`. After an edit, undo or redo, the diagram still shows the differences from the same earlier version |
| `setTheme(theme)` | `'light'` or `'dark'` |
| `fit()` | Fit the whole diagram. In `edit` mode it uses the area to the right of the toolbox and of a segment in a left corner; in `view` mode the whole container |
| `destroy()` | See [Destroying the editor](#destroying-the-editor) |

The selection:

```ts
type EditorSelection =
    | { kind: 'none' }
    | { kind: 'nodes'; nodes: NodeTarget[] } // in the order selected; the last one is the most recent
    | { kind: 'edge'; edge: EdgeTarget }
    | { kind: 'group'; id: string }
    | { kind: 'groups'; ids: string[] }; // two or more groups, in the order selected
```

It is `EditSelection` from `markdag/core` (see [Rewriting the source](#rewriting-the-source)) plus `groups`. When the reader selects the line that leaves a `join` dot, or the dot, `edge` also has `aggregate`, the key of that line (see `selectEdge` in [Driving the view](#driving-the-view)); `kind`, `source` and `target` are then those of the first line gathered at the dot. A node is `{ id, refText }` of the drawn document. After a redraw a node stays selected only when the same id still has the same `refText`, and a line or a group only while the document still has it. Undo and redo bring back the selection stored with that step. A selected node that becomes hidden in a folded branch (the reader folds an ancestor, or a redraw puts the fold state back to the document's initial state) is dropped from the selection, and stays unselected when the branch is opened again; a group is dropped when all its nodes are hidden, a line when one of its ends is. An open name or details input on such a node is committed first, as a press outside it would.

### Saving the source

Save what `onChange` delivers, and send the application's own edits with `setSource`:

```ts
const editor = mountEditor(container, await loadFile(), {
    mode: 'switch',
    onChange: (markdown) => {
        textField.value = markdown;
        void saveFile(markdown);
    },
});

let pending = 0;
textField.addEventListener('input', () => {
    window.clearTimeout(pending);
    pending = window.setTimeout(flush, 200);
});
// An operation on the diagram applies to the text the editor holds: hand over the pending text first
document.addEventListener(
    'pointerdown',
    (event) => {
        if (pending !== 0 && event.target instanceof Node && container.contains(event.target)) flush();
    },
    { capture: true },
);

function flush(): void {
    window.clearTimeout(pending);
    pending = 0;
    showDiagnostics(editor.setSource(textField.value));
}
```

- `onChange` is not called for `setSource`, so a text field that forwards its changes does not get them back.
- `setSource` goes onto the undo history, so undo in the diagram also reverts a change made in the text field.
- An operation applies to the source the editor holds. An application that forwards its text field after a delay hands over the pending text before the reader operates the diagram, as above; otherwise the operation applies to the older text, and `onChange` delivers a text without the pending input.

### Modes

A diagram is in one of two modes: `view` (reading: the diagram behaves as with `render`) or `edit` (GUI editing). The mode setting decides which ones are offered:

| Mode setting | What the diagram offers |
| --- | --- |
| `view` | Reading only. No segment |
| `edit` | GUI editing only. No segment |
| `switch` | Both. Starts in `markdag.editor.default`, and shows the segment in the place `markdag.editor.segment.position` names when `markdag.editor.segment.display` is `true` |

- The setting comes from `markdag.editor.mode` in the document (see [Display options](writing-guide.md#display-options) in the writing guide). A document without `markdag.editor` is `view`: with the default `mode: 'document'` it opens read-only, with no segment.
- The `mode` option overrides the document's `mode` only; `default` and `segment` always come from the document. `mode: 'switch'` on a document without `markdag.editor` starts in `view`, with the segment at the top left.
- To change the override after mounting, `destroy` the editor and call `mountEditor` again. The undo history, the selection and the view position are not carried over.
- When a redraw finds that the document's `markdag.editor` changed (after an operation, `setSource`, undo or redo), the mode goes back to the start mode of the new setting (`onModeChange` with `byUser` `false`), and the segment follows. Other changes keep the mode the reader or `setMode` chose.
- Switching to `view` commits an open name or details input, clears the selection, and sets the tool back to Select.
- `GraphModel.editor` (`EditorSettings`: `mode`, `default`, `segment: { display, position }`) is the parsed `markdag.editor`, with the defaults filled in: `view`, `view`, `true`, `top-left`. `render` does not use it.

### Keys and focus

- Keys work as commands in `edit` mode only, and only when focus is inside the container, or when nothing has focus and the pointer was last over the container. Keys typed in another field of the page are left alone, and two editors on one page do not take each other's keys.
- In `view` mode, under the same conditions, Delete and Backspace (alone or with Shift) do nothing: the editor prevents their default action (in some browsers, going back a page) outside text fields, as it does in `edit` mode when nothing is selected. A diagram drawn with `render` does not do this.
- The keys: Enter (rename; in a node's name input, commit only), Shift+Enter (add a sibling below), Tab (add a child), Shift+Tab (rename the parent), Delete / Backspace (delete), J (join into a new node), D (details), T (tags), X (make the selected nodes tasks, or clear their task marks when all of them are tasks; see [Making nodes tasks](#making-nodes-tasks)), H / V (hand / select tool), arrow keys (move the selection on the screen, see [below](#moving-the-selection-with-the-arrow-keys)), Esc (clear the selection), ⌘Z / Ctrl+Z (undo), ⌘⇧Z / Ctrl+Shift+Z and ⌘Y / Ctrl+Y (redo), ⌘G / Ctrl+G (group), Space (press and release to advance the task mark of the selected nodes, one undo step for all; nothing changes when one of them is refused; hold to pan). Enter with a modifier depends on the platform (below).
- ⌘F / Ctrl+F opens the search bar in both modes. See [Searching in the diagram](#searching-in-the-diagram) for its keys, and for what happens to the selection and to an open input.
- When the container has no `tabindex`, the editor sets `tabindex="-1"` so that the container can take focus, and removes it on `destroy` unless your application changed it. A press on the diagram moves focus to the container.

Enter with a modifier works with one node selected and in a node's name input. What each modifier does depends on the platform, which the editor reads from `navigator.platform` once, when it is mounted (macOS and iOS, or the rest):

| Enter with a modifier | macOS | Windows, Linux and the rest |
| --- | --- | --- |
| Add a sibling below (as Shift+Enter) | ⌘Enter | Ctrl+Enter |
| Add a sibling above | Shift+⌘Enter | Shift+Ctrl+Enter |
| Move to the next sibling and rename it | Ctrl+Enter | Alt+Enter |
| Move to the previous sibling and rename it | Shift+Ctrl+Enter | Shift+Alt+Enter |
| Nothing | ⌥Enter | The Windows key + Enter |

- Enter with two or more of ⌘, Ctrl, ⌥ / Alt and the Windows key (Shift is not counted) does nothing either. Keys other than Enter treat ⌘ and Ctrl alike on every platform, and are not commands while Alt is held.
- Adding opens the name input of the new node. Moving (Shift+Tab and the move keys) selects the node and opens its name input. It follows the order the nodes are written in and does not wrap around (the arrow keys follow the screen). Where there is nothing to move to (Shift+Tab on the root, the next sibling of the last one, the previous sibling of the first one), nothing happens. A node that cannot be renamed (a table, a code block, an image) is selected, and a notice says why.
- These keys act on one selected node. With a group selected, Enter opens the group's name input and the other Enter keys do nothing. When the selection is not one node (two or more nodes, a group, a line, or while picking the node to join into), Tab and Shift+Tab do nothing and focus stays in the diagram; with two or more nodes selected, Enter with or without a modifier does nothing either. In both cases the browser's default action is prevented. With nothing selected, Tab and Shift+Tab move focus as usual.
- While a button inside the container has focus (the toolbox, the bar, the legend panel, a details mark in a node), the keys are the button's, whatever is selected: Enter and Space press it, Tab and Shift+Tab move focus as usual, and Enter with a modifier does nothing.
- In a node's name input, Enter commits the name and keeps the node selected. Shift+Enter, Tab, Shift+Tab and the keys in the table commit it first, then add or move. When the name cannot be committed (an empty name) or there is nothing to move to, the input stays open. Esc cancels; for a node that was just added, the source and the selection go back to before it was added. In a group's name input, only Enter commits: Shift+Enter, Enter with a modifier, Tab and Shift+Tab do nothing. Keys typed while an IME is composing are left to the input.
- In the details input, Enter and Shift+Enter break the line, and only ⌘Enter on macOS (Ctrl+Enter on the other platforms) saves; Enter with another modifier does nothing. Esc closes it without saving.
- Space advances the marks when it is released with nothing else in between: a pointer press or a drag, another key, or Shift (pressed before or after Space) leaves the marks as they are, and so does picking the node to join into. The selected nodes that are tasks advance together through [`toggleTasks`](#rendercontainer-markdown-options), with the checks of a click on each mark, upstream first (the order of selection and of the source does not matter), in one rewrite: one `onChange` and one undo step. When one of them is refused, checking stops there and none changes; only the reason of that first refusal arrives through `onDiagnostic`. The `onToggleTask` callbacks the application added with `view.addHooks` are called for each selected task, as for a click. Selected nodes that are not tasks are skipped. In a text field and on a button, Space is the element's.

### Moving the selection with the arrow keys

An arrow key moves the selection to the node that looks nearest in the direction of the key. It does not matter whether that node is the parent, a child, a sibling or a node of another branch.

- A key does not pass over a node that is in between, and it does not go around: at the end of a row or a column there is nothing to move to.
- Distances are taken in the diagram, where the nodes stand when the motion of the layout has ended. Zoom and pan do not change where a key goes. Nodes off the screen count, and the diagram moves to show the selected node.
- Lines count as well, both the lines of the tree and the relations. The key that runs with the lines (→ from left to right, ↓ from top to bottom) prefers the nodes the lines of the selected node go to, and the opposite key the nodes its lines come from. Such a node is found also when it is far to the side, unless another one is clearly nearer. The lines that leave a node run in the direction its children are laid out in, and the lines that enter it in the direction around the node; between the top nodes of a group with a `direction` of its own, they run in the direction of the group.
- After a move along a line, the opposite key goes back to the node the selection came from, also when another node in the same column (← and →) or the same row (↑ and ↓) is nearer. Several moves are taken back one by one. Selecting in another way, by a click for example, forgets the way back.
- A folded branch stays folded. The nodes inside are left out, and a line into the branch counts as a line to the folded node.
- With two or more nodes selected, the key moves from the node selected last and leaves one node selected. With nothing selected, it selects the node nearest to the pointer, or the root when the pointer is outside the window.
- When there is nothing to move to, the selection stays, and the node moves 6 screen pixels toward the key and back in 0.24 seconds, with its underline, fold mark and handles. When the reader asks for reduced motion (`prefers-reduced-motion`), nothing moves: the edge of the selection outline on that side lights up for 0.42 seconds instead. This answer does not follow the `animate` option, comes once while a key is held down, and calls no callback of the application.
- While the arrow keys move the selection, the bar over it is taken out of the diagram so that it does not cover the next node. It comes back when the pointer moves, when a node is pressed, or when anything other than an arrow key selects another node.

### Making nodes tasks

The bar's `task` button, X and the check to the left of a selected node add a task mark to nodes or remove it, with the [`toggleTaskMark`](#rewriting-the-source) operation. Space only advances the mark of nodes that are tasks already.

- The `task` button is on the bar of one node (the root included) and on the bar of two or more nodes, after `tag-select` and before `delete`; not on the bar of a group. It acts on the selected nodes that can be tasks (`canToggleTask` of `inspectNode`): when one of them is not a task, it makes those nodes tasks (`[ ]`, always open) and leaves the tasks as they are; when all of them are tasks, it removes their marks, whatever the state. Its label and icon say which one a press does (`data-task`: `add` or `remove`), and the button keeps its width when the label changes.
- Selected nodes that cannot be tasks are skipped, and the notice counts them. When there is no node to rewrite, the button looks disabled (`aria-disabled="true"`) but still takes a press: like X, it rewrites nothing and shows the reason in a notice.
- Right after a press of the `task` button, the bar keeps its place on the screen although the node box grows or shrinks by the mark, so the button stays under the pointer and a second press turns the change back. The next time the bar is placed (another selection, another button of the bar), it is centered on the selection again. X and the check do not keep the bar's place.
- X without a modifier (Caps Lock does not matter) does what the button does. With ⌘, Ctrl, Alt or Shift it is not a command (⌘X and Ctrl+X stay the browser's). During a drag (a drag selection, dragging a node to move it, drawing a line) and while picking the node to join into, X does nothing and the drag or the picking goes on. In an input it is typed as text. With no node selected (nothing, a group or a line), it rewrites nothing and shows a notice on how to select nodes.
- The check (`.mdag-editor-task-check`) appears to the left of the selected node when exactly one node is selected and it can be made a task (`canToggleTask`, not a task yet, not in a read-only group), under the same conditions as the handles: in `edit` mode, with the Select tool (not while picking the node to join into), while no input or panel is open. A press makes that node a task and keeps the selection. Nothing appears on a task: marks are removed with the button or X.
- Nodes in the groups of `markdag.rules.taskToggle.readonlyGroups` are neither made tasks nor cleared. With two or more nodes selected, they are skipped and the rest are rewritten; whether the rest are made tasks or cleared is decided without them. When nothing else is left, nothing is rewritten and a notice names the group. `requireUpstreamDone` and the `beforeTaskToggle` hook do not apply, and `onToggleTask` is not called: this is an editing operation, which goes through `beforeUpdate` and calls `onChange` once, as one undo step.
- The selection stays as it was (skipped nodes included), and the diagram does not move.

### Editing tags

- T and the `tag-add` button open the panel that adds a tag to the selected nodes and lists the tags they have. With the Select tool, a click on a tag, in a node or in the popover, opens the same panel with that tag in its fields (the first value, when the tag has several).
- A value that is a [link](writing-guide.md#3-notation-in-the-body) goes to its URL when it is clicked, as in `view` mode. The click does not select the node, start a drag or open the panel. To edit such a tag, click its key (`#pr:`), or press T and choose its row in the panel.
- The value field shows a link as it is written (`[PR 12](https://example.com/12)`), so the text and the URL can both be changed. Without the brackets, the value is text again. To enter text that looks like a link, put it in quotes: `"[a](b)"`.
- A row of the panel is one value. Changing it, or removing it with ×, leaves the other values of the tag and their links as they are: `#owner:alice,bob` with `bob` removed becomes `#owner:alice`. A tag whose last value is removed is removed.

### Moving nodes by dragging

In `edit` mode, with the Select tool, dragging a node onto another node makes it the last child of that node, with everything under it. The editor calls [`moveNode`](#rewriting-the-source), as one undo step. The root cannot be dragged. (Dragging the dot at the lower right of the selected node draws a line instead.)

- A box with the name of the node follows the pointer. Over another node it also says what releasing there does: which node becomes the parent, which lines of `markdag.relations` are removed because they collide with the new place, and which stages of a `chain` are joined. Three or more lines are given as a number.
- The lines that would be removed are drawn as blinking red dots, the look of a removed relation in [the differences](#drawing-the-differences). They do not blink when the reader asks for reduced motion.
- When the move would be refused, the box shows only the name. Releasing shows the reason in a notice, and nothing changes.
- After the move, a notice names the lines that were removed, joined, added, or left in the source without being drawn.
- Zooming, panning, folding other branches and scrolling the page do not end the drag: the box and the marks follow what is now under the pointer. Esc, a window that loses focus, a change to `view` mode, a redraw of the document (`setSource`, for example) and folding a branch that hides the dragged node end it, and nothing is written. The same holds for drawing a line.

### Changing the direction

The toolbox's `direction` button turns the whole diagram, and the `group-direction` button on the bar of a group turns that group. Each press switches between left to right (`LR`) and top to bottom (`TB`); there is no key for it. What a direction does to the layout is in the [writing guide](writing-guide.md#direction).

- The icon shows the direction in effect, and the button's name (`title` and `aria-label`) says that direction and the one a press switches to. For a group without a `direction` of its own, the direction in effect is the one it takes from outside.
- A press writes the other direction to `markdag.direction` or to the group's `direction`, with the [`setDirection` or `setGroupDirection`](#rewriting-the-source) operation, as one undo step. The buttons always write a value; to go back to no `direction` line, undo, or remove the line from the source.
- When the direction of the whole diagram changes in `edit` mode, by the button, undo or redo, the editor fits the diagram again, because its width and height change places. `setSource` does not. The selection stays as it was.
- Turning a group keeps the zoom and pan, and the group stays selected. A group without a frame (no `boundary: true`) can be turned too: select it from the legend panel.

### Destroying the editor

`destroy()` closes an open name or details input without saving it, removes the editing layer's elements, its listeners on `document`, `window` and the container, the callbacks it added to the view, the elements it put on the overlay layer, `data-editor-mode`, `data-editor-tool` and the `tabindex` it added (unless your application changed it), stops calling the application's callbacks, and then destroys the diagram, which puts the container back (see [One diagram per container](#one-diagram-per-container)). Calling it again does nothing. Drawing another diagram or editor in the same container does the same to the earlier editor.

- After that, `getSource()` and `diagnostics` return the last source text and diagnostics. `setSource`, `setMode`, `undo`, `redo`, `setTheme` and `fit` do nothing (`setMode`, `undo` and `redo` return `false`).
- When an application callback (such as `onSelectionChange`) destroys the editor in the middle of an operation, the rest of the operation stops and `onChange` is not called; `getSource()` returns the rewritten text.

### Markup of the editing layer

The editor adds these to the container, for stylesheets and tests. Their rules are in the last section of `markdag/style.css`. Selected nodes and the drop target of a drag carry the view's markers `data-selected` and `data-drop-target` (see [Markers](#markers)).

| Element or attribute | Meaning |
| --- | --- |
| `.markdag[data-editor-mode="view"\|"edit"]` | The current mode |
| `.markdag[data-editor-tool="select"\|"hand"\|"join-target"]` | The current tool in `edit` mode (`join-target`: picking the node to join into). Not set in `view` mode |
| `.mdag-editor` | The layer: the last child of the container, the same size. Only its parts take presses |
| `.mdag-editor-corner[data-corner]` | The holders in the corners and edge centers (`top-left`, `top-center`, `top-right`, `bottom-left`, `bottom-center`, `bottom-right`) for the segment, the legend panel, the hint and the notices |
| `.mdag-editor-segment` | The view / edit switch. Its buttons carry `data-mode` and `aria-pressed` |
| `.mdag-editor-toolbox` | The toolbox on the left edge. Buttons are `.mdag-editor-tool[data-tool]`, with `aria-pressed` on the current tool (`data-tool`: `select`, `hand`, `join`, `group`, `tag-add`, `tag-select`, `details`, `direction`, `undo`, `redo`, `fit`) |
| `.mdag-editor-bar[data-for="node"\|"nodes"\|"group"]` | The bar of operations over the selection. Not in the DOM while the arrow keys move the selection (see [Moving the selection with the arrow keys](#moving-the-selection-with-the-arrow-keys)). Buttons are `.mdag-editor-bar-button[data-command]` (`rename`, `child`, `sibling`, `details`, `tag-add`, `tag-select`, `task`, `delete`, `join-new`, `join-existing`, `group`, `rename-group`, `group-direction`, `ungroup`). The `task` button carries `data-task` (`add` or `remove`, what a press does) and, when there is nothing to rewrite, `aria-disabled="true"` instead of `disabled`, so that a press shows the reason |
| `.mdag-editor-legend` | The legend panel, with `data-open` while open. Group rows are `.mdag-editor-legend-row[data-group]`, with `data-selected` on the selected groups |
| `.mdag-editor-name-input[data-for="node"\|"group"]`, `.mdag-editor-details-editor`, `.mdag-editor-tag-panel[data-panel="add"\|"select"]`, `.mdag-editor-color-picker` | The inputs and panels |
| `.mdag-editor-handle[data-handle="child"\|"sibling"\|"link"\|"join"]` | The handles of the selection: `+` for a child and for a sibling, the dot that draws a line, and the dot that joins a multiple selection. The `+` for a child is on the right of the node and the one for a sibling below it; where the children of the node go down (`TB`), the child is below and the sibling on the right |
| `.mdag-editor-task-check` | The check to the left of the one selected node when it can be made a task. A press makes it a task (see [Making nodes tasks](#making-nodes-tasks)) |
| `.mdag-editor-selection-bounds`, `.mdag-editor-marquee` | The outline around a multiple selection, and the rectangle of a drag selection |
| `.mdag-edge-light` | The light on one edge of the selection outline, in the element of the selected node (`.mdag-node`). In the DOM only while it is lit: an arrow key had nowhere to go, and the reader asks for reduced motion |
| `.mdag-editor-ghost` | The box that follows the pointer while a node is dragged. Its rows carry `data-row`: `node` (the name), `parent`, `removed` and `joined` (see [Moving nodes by dragging](#moving-nodes-by-dragging)). In a diagram too low for all the rows, `node` and `parent` are one row, `parent` |
| `.mdag-editor-hint`, `.mdag-editor-snackbar[data-kind="info"\|"error"]` | The hint for the current tool, and the notices |

Colors: the editing layer uses the public color variables `--markdag-bg`, `--markdag-panel`, `--markdag-border`, `--markdag-text`, `--markdag-muted` and `--markdag-accent` (the selection outline and the light on its edge, the pressed tool, the handles, the task check). Override them as for the diagram (see [CSS variables](#css-variables)); the `dark` theme (`.markdag-dark`) switches them. The `--mdag-editor-*` variables in the stylesheet are internal to the editing layer and not part of the API.

## Parse, model and view separately

`render` keeps the source text itself. An application that owns the source text (an editor) can connect the three steps on its own:

```ts
import { buildModel, init, MarkdagView, parseDocument, toggleTask } from 'markdag';

await init();
const view = new MarkdagView(container, {
    onToggleTask: (node, cycle) => {
        if (!node.task) return;
        source = toggleTask(source, node.task.line, cycle);
        draw(false);
    },
});

function draw(fit: boolean) {
    const parsed = parseDocument(source);
    const model = buildModel(parsed.nodes, parsed.frontmatter, source); // 4th argument: { types } for markdag.types.$ref
    view.setDocument(parsed, model, fit);
    return model.diagnostics;
}
draw(true);
```

- `MarkdagView` does not add the stylesheet. Load `markdag/style.css` on the page.
- `MarkdagView` has no search of its own. Add it with `attachSearch(view)` (see [Searching a `MarkdagView`](#searching-a-markdagview)).
- `setDocument(parsed, model, fit)`: with `fit` false, zoom and pan are kept, and the reader's fold state is kept when the tree shape and the document's initial fold state are unchanged. With `fit` true, the fold state goes back to the document's initial state and the diagram is fitted.
- `toggleTask(source, line, cycle?)` moves the mark on that line to the next one in `cycle` (default `[' ', 'x']`; pass `GraphModel.taskCycle` to follow the document's `markdag.tasks.cycle`) and keeps line endings. A line outside the source, or a mark that is not in `cycle`, returns the source unchanged. `nextTaskMark(mark, cycle)`, `taskStateOf(mark)` and `taskMarkOf(state)` are exported for applications that write their own toggling.
- A task is a list item or a heading whose text starts with `[ ]`, `[/]`, `[x]` (`[X]`) or `[-]` on the line of its marker, followed by a space or a tab. The marker can be a bullet, a number or several markers (`- 1. [/] Name`). A mark in indented code (5 or more spaces after the marker) or on the line below the marker is text. `node.task` is `{ line, state, checked }`: `line` is that source line, `state` is `todo`, `doing`, `done` or `canceled`, and `checked` is `state === 'done'`.
- Node elements carry `data-task` with the state, `data-task-fixed` when the state is not in the cycle (no pointer cursor, and a click is reported as `hook-rejected`), and `data-dimmed` when the state is in `markdag.tasks.dim`. The label of a task (everything but the details) is wrapped in `span.mdag-task-label`; the stylesheet strikes it through for `canceled`. The stylesheet fades a `data-dimmed` node by mixing its colors with `--markdag-bg` rather than with `opacity`, so that a line passing under the node does not show through the text; emoji in the text are wrapped in `span.mdag-emoji` and faded on their own. A color that an application sets through a `decorateNode` class is not faded: fade it in the application's stylesheet, for example `.mdag-node.my-class[data-dimmed]:not(:hover) .mdag-content { color: ... }`. `GraphModel.taskCycle` and `GraphModel.taskDim` hold the parsed `markdag.tasks`.
- `ParsedDocument.taskIcons` holds the SVG of each task state (the type allows `null` for documents parsed by versions up to 0.7). `replaceLeadingMark(html, state, icons)` swaps the mark at the start of a node's `html` for another state, for applications that move a task without parsing the source again.
- `OutlineNode.html` keeps the details blockquotes (inside a list item, or right under a heading) where they are written, marked with the class `mdag-details`. The stylesheet hides them unless the details mode is `always`. `OutlineNode.details` is the same content joined into one string, used for the popover. `refText` does not include the details. It is the first line of the node, the name that references match exactly, and it is an empty string for a node without a name (see section 6 of the [writing guide](writing-guide.md)). For an item in an ordered list it includes the number (`1. Plan`). In a document with the `markdag` key, raw HTML on the first line is kept in `refText` as written (`名前 <!-- メモ -->`), and `html` shows it as text.
- `onToggleTask` fires for a click on the task's label, and on its details when they are shown inside the node (`details.display: always`). It does not fire for a click on a link, or inside a nested element that contains its own control (a raw `<input>`, a button, a `<select>`): there, a click on the text toggles that element's single checkbox or radio button instead. In a diagram drawn by `render`, the callbacks added with `view.addHooks` also receive it from `toggleTasks`, once for each task (see [View callbacks](#view-callbacks)).
- A checkbox written as raw HTML (`<input type="checkbox">`) keeps its state only in the page, not in the source. `setDocument` carries the state over while the tree shape and that node's content (apart from the task mark) are unchanged.
- Each `OutlineNode` has `id` (document order, root is 1), `lines` (`{ start, end }`, 0-based source lines, `end` exclusive, or `null`) and `task`. Node elements carry the same range as `data-lines="start,end"`, next to `data-id`.
- `OutlineNode.groups` is the node's own `%name` marks and `OutlineNode.tags` its `#key:value` tags (`{ key, values, at, links? }`; `values` is empty for `#key`, `at` is the position of the tag in the source: `line` and `column` 1-based, `length` in characters, and `links` is described below). `key` and `values` are read without the quotes and escapes: `#"api.version":"say \"hi\""` has the key `api.version` and the value `say "hi"`. `GraphModel.groupsOf` adds the inherited groups and the `members` of the frontmatter. `GraphModel.tagsOf` lists each node's own tags in the order written; tags are not inherited. `GraphModel.tagDisplay` is `markdag.tags.display` (`always`, `hover`, `click` or `never`; `always` by default), and the view applies it with the `data-tags` attribute on the container and, as the effective mode of each node, on the node element next to `data-details` (the node's values differ from the container's when `markdag.tasks.dim` overrides them, and the stylesheet keys on the node). With `hover` and `click` the tags are rendered in the details popover, as a `p.mdag-popover-tags` after the details.
- `NodeTag.links` lists the values that are links, in the order of `values`, and is missing when there are none. A `TagLink` is `{ index, href, title?, written? }`: `values[index]` is the text (`PR 12`), `href` the URL in the form the `href` of a link in a name has, and `title` the title. `written` is the `[text](URL)` as written, and is missing for a value that is a bare URL. `#pr:[PR 12](https://example.com/12)` has `values` `['PR 12']` and `links` `[{ index: 0, href: 'https://example.com/12', written: '[PR 12](https://example.com/12)' }]`. The tags that hooks receive have only `key` and `values`.
- `GraphModel.tagDirection` is `markdag.tags.direction`: `'TB'` (tags below the name) or `'LR'` (to its right). It is `'TB'` when the document does not write it. With `'TB'` the container has `data-tag-direction="TB"`, and each node with tags is laid out as follows:
    - `.mdag-tags` comes below the name. It stays a child of `.mdag-box`, next to `.mdag-content`, not inside it. The one exception is there only while differences are drawn: the row of a node that lost its last tag (`.mdag-gone-tags`, see [Markup of the differences](#markup-of-the-differences)).
    - What follows the first paragraph of the node, the one with the name (details, tables, code blocks, more paragraphs), is taken out of `.mdag-content` and put in a second element, `div.mdag-content.mdag-after`, right after `.mdag-tags`. `.mdag-content` then matches both: use `.mdag-content:not(.mdag-after)` for the name. There is no `.mdag-after` when nothing follows it, and in a node without a name the first `.mdag-content` is empty.
    - With `'LR'`, and in nodes without tags, all of it is in one `.mdag-content`.
- `GraphModel.direction` is `markdag.direction` (of the nodes, not of the tags), and `GroupDef.direction` (in `GraphModel.groups`) the `direction` of a group: `'LR'` or `'TB'`. The property is missing when the document does not write it, or writes another value (reported in `diagnostics`). A missing `GraphModel.direction` means left to right; a group without one takes the direction from outside.
- `GraphModel.tagKeys` is the resolved definition of each key in `markdag.tags.keys` (`{ key, alternatives, multiple, unique, description }`; each alternative is a built-in `primitive` plus the constraints stacked from the named types). The values of the tags are checked against it in `buildModel`; the results are in `diagnostics`, positioned at the tag in the body.
- `suggestTagKeys(model.tagKeys, prefix)` and `suggestTagValues(model.tagKeys, key, prefix)` give completion candidates for an editor: the defined keys with their `description`, and for a key the `values` of an `enum` or `true` / `false` for a `boolean`. `formatTag(tag)` writes a tag back in the body notation, with quotes only where they are needed: a key that has characters other than letters, digits, `_` and `-`, or only ASCII digits, and a value that is empty or has white space, `,`, `"` or `\`, are put in `"…"`, with `"` and `\` inside written as `\"` and `\\` (`{ key: 'api.version', values: ['say "hi"'] }` is `#"api.version":"say \"hi\""`). A value whose entry in `links` has `written` is written as that `[text](URL)`; `links` can be left out. A text value that could be read as a link (`[a](b)`) is put in quotes. The diagram shows tags the same way, except that a `[text](URL)` is shown as its text, without quotes, and `[a](b)` without quotes. The model layer (`buildModel`, `checkFrontmatter`, these helpers) does not touch the DOM and runs in Node.

### Hooks and rules without `render`

`render` wires the [hooks](#hooks) and `markdag.rules` into the view through `createHookBridge`. An application that connects the three steps itself uses the same bridge: it turns the view's callbacks into hook calls, keeps the read-only document the hooks see, and reports what a hook cancelled through `onDiagnostic`.

```ts
import { buildModel, createHookBridge, MarkdagView, parseDocument, toggleTask } from 'markdag';

let source = markdownText;
const bridge = createHookBridge({
    source: () => source,
    onDiagnostic: (diagnostic) => showTransient(diagnostic), // hook-rejected, hook-failed
    update: (next) => {
        // ctx.api.update: the application owns the text, so it replaces it and redraws
        source = next;
        draw(false);
    },
    viewHooks: {
        // The application's own callbacks. onToggleTask is called only after beforeTaskToggle allowed the toggle
        onToggleTask: (node, cycle) => {
            if (!node.task) return;
            source = toggleTask(source, node.task.line, cycle);
            draw(false);
        },
        onFoldChange: (folded, byUser) => saveFoldState(folded),
    },
});
const view = new MarkdagView(container, bridge.viewHooks);
bridge.attach(view);

function draw(fit: boolean) {
    let parsed = parseDocument(source);
    let model = buildModel(parsed.nodes, parsed.frontmatter, source, { hookRefs });
    // Only needed when transformSource hooks are in use: parse the rewritten text instead
    const rendered = bridge.transform(model, source);
    if (rendered !== source) {
        parsed = parseDocument(rendered);
        model = buildModel(parsed.nodes, parsed.frontmatter, rendered, { hookRefs });
    }
    bridge.setDocument(parsed, model, fit); // calls view.setDocument, then onDocument
    return model.diagnostics;
}
draw(true);
```

- `bridge.viewHooks` is a complete `ViewHooks`: pass it to the constructor as it is. The `viewHooks` option holds the application's own callbacks; the bridge calls them first and then the hooks, and a `before*` callback of the application that returns `false` cancels before any hook runs.
- `bridge.setDocument(parsed, model, fit)` replaces `view.setDocument`. It swaps in the hooks the document declares (and the `markdag.rules`), rebuilds the document the hooks see, calls `view.setDocument` and then `onDocument`. Calling `view.setDocument` directly still draws, but the hooks and rules keep working on the previous document and `onDocument` is not reported, so always go through the bridge. A fourth argument shows the differences from an earlier version (see [Differences without `render`](#differences-without-render)).
- `bridge.beforeUpdate(next)` runs the `beforeUpdate` hooks; call it before replacing the source from outside (an editor). `bridge.destroy()` reports `onDestroy` and destroys the view. `onDestroy` is reported once, also when the view is destroyed first, by `view.destroy()` or by another diagram drawn in its container.
- A bridge serves one view and ends with it. After that, `bridge.setDocument` does nothing, `bridge.beforeUpdate` returns `false` and `bridge.transform` returns the text it was given. To draw again, create a new bridge together with the new `MarkdagView`.
- `hookRefs` is optional. Without it, `markdag.rules` still work and a declared `markdag.hooks.$ref` is reported as `hooks-unresolved` with severity `info`: the application simply does not load hooks. With `hookRefs`, a path that is missing or `null` is a `warning`.
- `bridge.transform(model, source)` is only needed for `transformSource`; skip it when the application does not support that hook.

### Tag types from other files

`markdag.types.$ref` names YAML files whose content is merged into `markdag.types`. markdag never reads a file: the application resolves each path (relative to the document), reads and parses it, and passes the result as the `types` option, keyed by the path exactly as written:

```ts
const model = buildModel(parsed.nodes, parsed.frontmatter, source, {
    types: { './types.yaml': parseYaml(await readTextFile(resolve(documentDir, './types.yaml'))) },
});
```

`render` takes the same `types` option. A path that is missing from the object, or whose value is `null`, is reported as `types-unresolved`, and keys that refer to a named type are not checked. When `$ref` is a list, later files override earlier ones, and the document's own entries override all of them. Pass the same object to every call that checks the document (rendering and validation), so both report the same diagnostics.
- CRLF documents are parsed the same as LF documents.

### Logo aliases from other files

`markdag.icons.$ref` names YAML files of logo aliases (see `icons` in the [writing guide](writing-guide.md)). They are passed the same way as `markdag.types.$ref`: the application reads and parses each file (relative to the document) and passes the result as the `icons` option of `buildModel` or `render`, keyed by the path exactly as written:

```ts
const model = buildModel(parsed.nodes, parsed.frontmatter, source, {
    icons: { './team-icons.yaml': parseYaml(await readTextFile(resolve(documentDir, './team-icons.yaml'))) },
});
```

- A path that is missing from the object, or whose value is `null`, is reported as `icons-unresolved`. While it is missing, `:alias:` marks in the body are not reported as `icon-unknown`.
- The result is `GraphModel.icons` (`IconTable`): `color` (`mono` or `original`) and `aliases`, a `Map` from the alias name to an `IconDef` (`{ kind, ref, color? }`; `kind` is `set`, `path` or `emoji`). It holds the names only; the SVG is supplied by `resolveIcon` (see [Logos](#logos)).
- A relative path inside such a file is relative to the document, not to the file, so `IconDef.ref` can be resolved against the document in every case.

### Limits on the input

- Markdown nested deeper than 500 levels (lists, blockquotes, and inline containers such as emphasis and links) is cut at that depth: the deeper part is not drawn, and `buildModel` reports `nesting-too-deep` (error) when it is given the source. On one line, list markers written side by side (`- - - a`) are read up to the 99th; from the 100th on they are text, a task mark after them included.
- A frontmatter whose YAML collections nest deeper than 100 levels (counting the values that aliases expand to) is not read, and is reported as `yaml-syntax` with the message 入れ子が深すぎます (上限 100 段).
- The layout rejects numbers it cannot place: a node width or height, or a spacing, that is NaN, infinite, or 1e300 or more in absolute value makes the layout throw `MarkdagError` with `code` `layout-error`. The sizes measured from the DOM do not reach this; it guards against broken input. The depth of the tree itself is not limited.

## Rewriting the source

`editSource(source, op)` and `inspectNode(source, node)`, exported from `markdag` and `markdag/core`, are the rewriting functions `markdag/editor` uses. They take the source text and return text and facts; they do not touch the DOM and run in Node after `init`.

```ts
import { editSource, init, inspectNode, parseDocument, type NodeTarget } from 'markdag/core';

await init();
let source = '# Release\n\n- Design\n    - Screens\n- Build\n';
const design = parseDocument(source).nodes.find((node) => node.refText === 'Design');
if (design) {
    const target: NodeTarget = { id: design.id, refText: design.refText };
    if (inspectNode(source, target)?.canAddChild) {
        const outcome = editSource(source, { kind: 'addChild', parent: target, label: 'API' });
        if (outcome.status === 'edited') source = outcome.source; // '# Release\n\n- Design\n    - Screens\n    - API\n- Build\n'
        else if (outcome.status === 'refused') console.warn(outcome.reason.code, outcome.reason.message);
    }
}
```

- A node is named by `NodeTarget`, `{ id, refText }` of a node in the parsed document the application draws (`view.getDocument().parsed`). The source is parsed again; when it has no node with that `id`, or that node's `refText` differs (the source changed since the last draw, or a `transformSource` hook moved lines or names), `editSource` refuses with `stale-node` and `inspectNode` returns `null`. Ids change with a rewrite: take them from the new parse or from `select`.
- Lines are rewritten as whole lines (lines are `source.split('\n')`, as in `toggleTask`). Lines the operation does not touch keep every character, including `\r`. In a CRLF document (the first line break is `\r\n`) new lines end with `\r\n`. A lone `\r` (one not followed by `\n`) is first replaced with that line break (`\n` in a document without one), and the lines it was on are part of the rewrite.
- The rewritten text is parsed again and compared with the intended tree. When other nodes would change (their number, order, parents or names), the operation is refused with `structure-changed` and nothing is written.
- An operation that needs the notation (marks at the end of the first line, details, frontmatter entries) adds `markdag:` to the frontmatter, and the frontmatter itself when there is none (notes `markdag-added`, `frontmatter-added`).
- A BOM at the start of the document stays there after every operation. The rest is read and rewritten as it would be without the BOM.
- Several list markers can start on one line (`- 1. Design`). The node is the innermost item, and the operations write to that item: renaming it gives `- 1. Name`, a sibling after it becomes `2. Name` in the same inner list, and when it is deleted, the outer marker stays with what is left (`- 1. Design` followed by `  2. Build` becomes `- 1. Build`). An outer item with nothing left in it is removed.
- Where the way the source is written keeps an operation from writing, that part is rewritten first. The rewrite is part of the returned text when the operation writes, without a note:
    - When the text of an item starts on the line below its marker, `renameNode` and `toggleTaskMark` write the two lines as one (`-` and `  Plan` become `- [ ] Plan`). Clearing the mark does not restore the lines as they were. With link reference definitions between the marker and the text, renaming rewrites only the text, and adding a mark moves the definitions below the text.
    - In a document with the `markdag` key, HTML on the first line is shown as text. When `toggleTaskMark` brings the text of an item up from the line below its marker, HTML in it is handled in one of three ways:
        - Tags with a Markdown form are written in that form: `Plan <em>A</em>` becomes `- [ ] Plan *A*`. These are `<em>`, `<i>`, `<strong>`, `<b>`, `<del>`, `<s>` and `<code>` without attributes, links with only `href` and `title`, and images with only `src`, `alt` and `title` (`<a href="/x">A</a>` becomes `[A](/x)`). A text that is all bold is written as two bold parts (`<b>Task</b>` becomes `- [ ] **Ta**__sk__`), so that the mark does not make it a milestone.
        - Before other HTML, the text is split, and the HTML stays on the line below: `Plan <u>A</u>` becomes `- [ ] Plan` and `  <u>A</u>`. The name is then the part above (`Plan`), and references to the node are rewritten with it.
        - When the text starts with such HTML (`<u>A</u> b`), or is one bold letter (`<b>T</b>`), the mark cannot be added (`canToggleTask` is `false`).
    - Deleting or moving a node leaves the lines around it reading as they did. Two paragraphs, or a list item and a paragraph, that the node kept apart stay apart: a blank line is written between them, or an HTML comment (`<!-- -->`) where a blank line is not enough. What is left of an item goes to the line of its marker, or to the line below the marker when it would be read as something else there (`- 1. Plan` above a paragraph with HTML becomes `-` and `  B <b>used</b>`, because HTML on the first line is read as text).
    - Link reference definitions (`[r]: /url`) follow what uses them. When a node to delete holds one that a node left uses, the lines of that definition stay at the place of the deleted node; a definition inside the deleted node that nothing else uses is deleted with it. A definition on the line of an outer item that is not drawn (`- [r]: /url` with `- A` below it) is not part of A, so it stays when A is deleted, used or not. When a move would change which of two definitions with one label applies, the one in effect stays at its place.
    - In a document with only a `title` (no heading and no list item), `addChild`, `addSibling` and `addSiblingBefore` first write a heading with the name of the title (`# Plan`) below the frontmatter, then the node under it (`## Name`). The `title` stays. HTML in the title is written as the Markdown that looks the same: links, images, bold, italic, strikethrough, inline code and line breaks (`title: <a href="/x">Plan</a>` gives `# [Plan](/x)`, and `A<br>B` a setext heading of two lines). Only the tags and attributes that Markdown cannot write are dropped, and the rest stays (`<kbd>A</kbd>` gives `# A`, and `<a href="/x" target="_blank">A</a> <u>B</u>` gives `# [A](/x) B`). Bold and other decorations are dropped where Markdown would not read them, and where they would make the name a milestone (`<b>A</b>` gives `# A`). When the only node is a heading or a list item with nothing on its line (`#` or `-`), the title is written on that line instead (its second line on the line below). Characters of the title that would be read as Markdown get a `\` (`title: "**Plan**"` gives `# \*\*Plan\*\*`), and when the name in the source reads differently from the title, references to it are rewritten.
    - Frontmatter in flow style (`{ }`, `[ ]`) on the way to the entry to write is rewritten in block style (keys and `-` items, one per line), with the same values.
    - A `|` or `>` value of a relation kind (`depends`, `chain`, `join`, `fork`) is rewritten as a `-` list, one item per non-empty line. A value that already reads as one expression, with every term pointing at a node, stays one item (in a `>` value, `X & Y` with `--> P` on the next line becomes `- X & Y --> P`). If that one item would read differently from the original lines, because of a quote or an arrow in a node's name, the edit is refused (`block-scalar`).
    - A group definition that is not a mapping (`dev: Development`, or a `-` list) is replaced with a mapping when `renameGroup`, `setGroupColor`, `setGroupBoundary` or `setGroupDirection` writes to it. The old value, which was not read, is dropped.
    - Marks at the end of a setext heading (text underlined with `===` or `---`) or of an ATX heading indented by 1 to 3 spaces are not read. An operation that writes a mark on such a heading (a tag, a group, a `$n` reference) first rewrites it as an ATX heading of the same level without the indent (`## Name`). Link reference definitions right above the text of a setext heading stay on their lines.
    - `[ ]` with nothing after it is text, not a task mark. An operation that writes a mark after it keeps it as text with a `\` (`- [ ]` becomes `- \[ ] #tag`).
- References in `markdag.relations`, `markdag.branches` and `markdag.groups.*.members` follow the nodes. Renaming a node rewrites the references that pointed to it. A rewrite that would make a reference point elsewhere or nowhere (the numbers of an ordered list shift, a name becomes a duplicate, a parent in `parent/name` changes) rewrites it (`refs-rewritten`). When neither the name nor `parent/name` points to one node, the node gets `$n<number>` at the end of its first line and is referenced by it (`id-added`).
- `deleteNodes` removes from `markdag.relations` the terms that pointed to the deleted nodes and everything under them, and the items left with nothing on one side (a `relations-removed` note per item it changed).
- `moveNode` removes from `markdag.relations` the lines that collide with the new place of the node (one `relations-removed` note for the move, with the lines in `lines`):
    - A line collides when it leaves the node, or a node under it, and leads back to `parent` through relations and tree lines (it would close a cycle), or when it goes from `parent` to the node (the new tree line takes its place). Other lines stay, also those inside the moved branch and those that were not drawn before the move. Without a colliding line, `markdag.relations` changes only where a reference has to follow a node.
    - In a `chain`, a stage that holds only the node (or nodes under it) is taken out, and the stages on its two sides are joined: with `A --> B --> C --> D`, moving `B` under `C` writes `A --> C --> D`. At an end of the chain the stage is only removed: moving `D` under `C` writes `A --> B --> C`. The two sides are joined only when that line is not there yet (as a line of another expression or as a tree line) and does not close a cycle; otherwise they stay apart: with `A --> P` in `depends` and `A --> X --> P` in `chain`, moving `X` under `P` leaves only `A --> P`.
    - When only some of the lines of an expression go, it is split, and the rest keep the kind they fit: with `A --> B & X --> C --> D` in `chain`, moving `B` under `C` writes `A --> B & X` and `C --> D` in `chain`, and `X --> C` in `depends`. A `join` or `fork` left with one name on each side moves to the end of `depends`, and a kind left without items is removed, as with `deleteNodes`. When what is left is one range (`Q/*`), the item keeps its kind, also when the range holds only one node.
    - A range (`Parent/*`, `Parent/**`) that also covers other nodes is not written out as names. Its item stays, and its lines that collide are no longer drawn (`relations-undrawn`; `buildModel` reports them). A node that moves into a range gets the lines of that range (`relations-added`); one that moves out of it loses them, without a note.
    - When a colliding line is in a part that cannot be rewritten (`flow-style` or `block-scalar`), the move is refused and nothing is written.
- In an ordered list, `addChild`, `addSibling`, `addSiblingBefore`, `deleteNodes`, `moveNode` (the list the node leaves and the list it goes into) and `joinIntoNew` renumber the items of the list in the source, so that the numbers written match the numbers the diagram shows. Adding at the end of a list numbered in sequence writes the next number and leaves the other items as they are; a list numbered out of sequence is rewritten as a whole, also when the item is added at its end (adding to `1. 5. 6.` gives `1. 2. 3. 4.`), except a list written with one number (below). The list keeps the number it started with, also when its first item is deleted or moved out (`3. a / 4. b / 5. c` without `a` becomes `3. b / 4. c`). Several items deleted from one list are renumbered once. A list whose items are all written with one number (`1. 1. 1.`, leaving the counting to the renderer) keeps that number on every item after any operation, the added item included. The delimiter (`.` or `)`) is kept. Indents are left as they are, except when a number gains a digit (`9.` becomes `10.`) and the item's children and details are no longer indented enough to stay inside it: they are indented further, all by the same amount. A number that loses a digit leaves the indents as they are. When the renumbered text would be read as a different tree, or its numbers would still not match the diagram (rare forms, such as unusual indents of nested lists), the operation is applied without renumbering, with no note.
- A name is written as text: markdag adds `\` where the name would otherwise be read as a mark, a list marker, a task mark or the closing `#` of a heading. It reads the whole line, with the list marker or heading marks before the name and the marks after it: a name that would form a task mark or a thematic break with them gets a `\` at its start (renaming `- Design %ui` to `[x]` writes `- \[x] %ui`, and renaming an item to `--` writes `- \--`). `inspectNode(...).label` gives the name without those `\`, so passing it back to `renameNode` changes nothing.
- One call is one operation. An operation on several nodes is refused as a whole when one of them cannot be rewritten (the `message` names it), except the nodes that the table below says an operation skips.
- `editSource` and `inspectNode` do not read `markdag.rules` and do not run hooks: `toggleTaskMark` also rewrites nodes in a group of `taskToggle.readonlyGroups`, as the other operations do. The rules are applied where the reader acts: by the view for a task click and `toggleTasks` (see [Hooks](#hooks)), and by `markdag/editor`, which leaves such nodes out of `toggleTaskMark` (see [Making nodes tasks](#making-nodes-tasks)).
- `editSource` throws `MarkdagError` (`code` `invalid-input`) only when `op` cannot be read (an unknown `kind`, a field of the wrong type), and `WasmNotReadyError` before `init`.

The operations (`EditOp`, by `kind`):

| `kind` | Fields | What it writes |
| --- | --- | --- |
| `addChild` | `parent`, `label` | A new last child of `parent`, in the form of its last child (heading level, list indent and marker, the next number, a `[ ]` task mark). Without children: a heading one level deeper (a `- ` item under a level 6 heading) or a nested `- ` item. When the last child is a table, a code block or an image: an item of a new list after it, with a marker of the same kind as the last item under `parent` (`-`, `*`, or a number from 1) and no task mark, or the same as without children when `parent` has no items. An ordered list numbered out of sequence is renumbered as a whole (see above) |
| `addSibling` | `node`, `label` | A node after `node`, in the same form. In an ordered list, the items after it are renumbered (a list numbered out of sequence is renumbered as a whole; see above). For the root, a child. Refused for a table, code block or image (`block-node`) |
| `addSiblingBefore` | `node`, `label` | A node before `node`'s first line, in the same form (heading level, list indent and marker, a `[ ]` task mark). In an ordered list, the new item takes `node`'s number and the items from `node` on are renumbered (a list numbered out of sequence is renumbered as a whole; see above). For the root, a child, as `addSibling`. Refused for the same nodes as `addSibling` |
| `renameNode` | `node`, `label` | The text of the first line, keeping the list marker, the task mark and the marks at the end. Line breaks in `label` become spaces. An item that starts with a heading (`- # A`) becomes `- New`; it stays a heading (`- # New`) when the line below would otherwise be read as part of the name. In a document without the `markdag` key, an item that starts with a fenced code block, a table, an HTML block or indented code keeps that block, and the name is written above it (`- ```js` becomes `- New` with ` ```js ` on the line below). With the key, such a first line is read as text, so it is the name and is replaced (`- ```js` becomes `- New`, and the lines below stay as they are). A `$$` formula of two lines or more is kept below the name with or without the key. When `label` is an opening line of the same kind (` ```ts `, a table row with the same number of cells, `<section>`), it replaces the opening line instead. A task without a name (`- [ ] #tag`) keeps its mark (`- [ ] New #tag`). An empty `label` is refused (`empty-name`). For a root without a line of its own (its name is the frontmatter `title`; for example the root of a document that is only a list), the `title`: its value is replaced, or `title` is added at the end of the frontmatter when there is none, and the frontmatter is created when there is none (`frontmatter-added`). The `markdag` key is not added. A name that YAML would read as another value (`yes`, `null`, a number such as `42`) is written in quotes. A date such as `2026-10-06` is written without quotes, as in the other values markdag writes to the frontmatter: markdag reads it as text, and a YAML 1.1 reader may read it as a date |
| `deleteNodes` | `nodes` | Removes the lines of the nodes, with everything under them. In an ordered list, the items left are renumbered (see above). Refused when the root is among them |
| `moveNode` | `node`, `parent` | Moves the node with everything under it to the end of `parent`'s children, rewritten in the form there (a heading under a list item becomes a list item). A list item that becomes a heading keeps its details as the heading's details. A list item with other content below its first line (paragraphs, a table, a code block; in a document without the `markdag` key also a blockquote) cannot become a heading: it stays a list item and goes before the first subheading of `parent`, or to the end when there is none (see `heading-details` for the root). So does, in a document with the `markdag` key, an item with HTML in a text that starts on the line below its marker, unless all of that HTML can be written as Markdown (see above). In a document with the `markdag` key, a heading written on two or more lines (underlined with `===` or `---`) with HTML below its first line becomes a list item when it goes under a heading of level 2 or deeper: a heading of level 3 or deeper is one line, and HTML on the first line is read as text there. A heading with only marks (`## %ui`) that becomes a list item is not drawn there: its children take its place, and `buildModel` reports `mark-not-applied`. It stays as a node without a name, and its marks apply, when it has content of its own (a table, a code block, an image), or when it has no children and the list it goes into has other items. In an ordered list, the items left behind are renumbered, and so is the list it goes into when that list is numbered out of sequence (see above). Lines in `markdag.relations` that collide with the new place are removed (see above) |
| `setDetails` | `node`, `text` | The details of a list item (its blockquotes, also those after its children) or a heading (the `> ` lines right under it). New details are written right after the first paragraph, before the children. The current details, lazy continuation lines (lines inside the blockquote without `>`) included, are replaced as a whole, at the place of the first blockquote, each line of `text` written with `> `. A `text` equal to the current details changes nothing, unless they have a lazy continuation line: then they are written again with `> ` on every line. An empty `text` removes them. In a document without the `markdag` key, the blockquote right under a heading is not drawn, but it is the details that `text` replaces. A `text` equal to it always leaves it as written, and an empty `text` removes it without adding `markdag:` |
| `setTag` | `nodes`, `key`, `value`, `replaceKey`, `replace`, `input` | `#key:value` (`#key` when `value` is `null`) at the end of the first line, in place of a tag with the same key, with quotes where needed (`#"api.version":"x y"`). `replaceKey` (not `null`) also removes the tag with that key, for changing the key of a tag. `replace` and `input` are optional: change one value and leave the others, and read `value` as typed text, which can be a link (see [Tag values in operations](#tag-values-in-operations)) |
| `removeTag` | `nodes`, `key`, `tag` | Removes the tag with that key. With the optional `tag`, removes only that value (see [Tag values in operations](#tag-values-in-operations)). A heading that held only this mark is no longer drawn when something is under it, and its first child is selected instead |
| `toggleTag` | `nodes`, `key`, `value`, `exact`, `written` | Removes the value when every node has it (the whole tag when no value is left); otherwise adds it. A node with another value for the key gets this one added (`,`) when the key is not defined in `markdag.tags.keys` or has `multiple: true`, and replaced otherwise. The optional `exact` and `written` are for passing a tag of the diagram as it is (see [Tag values in operations](#tag-values-in-operations)) |
| `toggleTaskMark` | `nodes` | Adds or removes task marks on the nodes that can be tasks (`canToggleTask`). When one of them is not a task, `[ ] ` (always open) after the marks at the start of the first line (indent, list marker or number, the `#` of a heading) of each one that is not, and the tasks keep their state (`# Plan` becomes `# [ ] Plan`, `2. Plan` becomes `2. [ ] Plan`). When all of them are tasks, removes every mark (`[ ]`, `[/]`, `[x]`, `[X]`, `[-]`) with the space after it. A setext heading gets the mark at the start of its text line, and the underline stays. The marks at the start of the line and at its end stay, and ids do not change. Names (`refText`) do not change either, and references are not rewritten, except when the text is split before HTML: `-` and `  A <u>2</u>` become `- [ ] A` and `  <u>2</u>`, the name changes from `A 2` to `A`, and `A 2 --> Other` in `depends` becomes `A --> Other` (see above). When the text after a removed mark would be read as something else (a number, `#`, `>`, a thematic break, a task mark), it gets a `\`, as a name does (`- [ ] 1. Plan` becomes `- 1\. Plan`, `- [x] # Note` becomes `- \# Note`); marking it again keeps the `\`. A task without a name (`- [ ] `, named `[ ]`) becomes `- \[ ]`, an item named `[ ]`; the lines below it stay. Skipped: a root without a line, a table, code block or image, an item without a name, an item that does not start with text (5 columns or more of spaces or tabs after the marker, which Markdown reads as indented code; or a heading, blockquote, HTML block, fence, table, thematic break or lone link reference definition after it), and a setext heading task whose text would be read as an HTML block without the mark (the heading would be lost). An item that does not start with text is skipped also in a document with the `markdag` key, where the diagram reads its first line as text, because Markdown would read the item differently with the mark (`-     Plan` written as `-     [ ] Plan` puts the mark inside indented code). `- <div>Plan</div>` therefore takes no mark, but `- [ ] <div>Plan</div>` loses its mark, without a `\`. When the HTML block would then take in the lines right below it (details or children, in a document without the `markdag` key), a blank line is added between them, and the item is skipped when that is not enough (`- [ ] <script>` without its end tag). An ATX heading takes and loses the mark before HTML in any document. When nothing is left, it is refused with the reason of those nodes (`no-source-line`, `block-node`, `empty-name` or `marker-line`). `select` is the given nodes, the skipped ones included |
| `addToGroup` | `group`, `nodes` | `%group` at the end of the first line. Skips the root, nodes already in the group, and descendants of other given nodes |
| `addRelation` | `from`, `to` | `from --> to` in `markdag.relations.depends` |
| `joinInto` | `sources`, `target` | `a & b --> target` in `markdag.relations.join` (`depends` when one source is left). Sources that `target` already reaches, and sources that already have a line to `target`, are left out |
| `joinIntoNew` | `sources`, `label` | A new top-level node after the top-level branch that holds the last source in document order, and the join into it. When the node goes into an ordered list, the list is renumbered as `addSibling` renumbers it (see above). Needs two sources or more |
| `groupNodes` | `nodes` | A new group in `markdag.groups` and its `%` mark on the nodes (with the same skips as `addToGroup`) |
| `defineGroup` | none | A new group with no members |
| `renameGroup` | `group`, `label` | The group's `label` |
| `setGroupColor` | `group`, `color` | The group's `color` (a CSS color) |
| `setGroupBoundary` | `group`, `boundary` | The group's `boundary` |
| `setGroupDirection` | `group`, `direction` | The group's `direction` (`'LR'` or `'TB'`). A value that markdag does not read (`tb`) is replaced. `null` removes the line, so that the group takes the direction from outside. When `direction` was the only key of the definition, `null` removes the definition too if a node has the group's `%` mark, and leaves `{}` if none has |
| `setDirection` | `direction` | The direction of the whole diagram, `markdag.direction` (`'LR'` or `'TB'`). A value that markdag does not read is replaced. `null` removes the line: the diagram goes from left to right again. When `direction` was the only key under `markdag`, `null` removes `markdag` too, and the marks in the body (`%`, `#`, `$`) are then no longer read. `select` is `{ kind: 'none' }`: keep the selection you have |
| `ungroup` | `group` | Removes the group's definition and its `%` marks. The nodes stay, except a heading that held only this mark and has something under it: it is no longer drawn |

The result (`EditOutcome`, by `status`):

| `status` | Fields | Meaning |
| --- | --- | --- |
| `edited` | `source`, `select`, `rename`, `notes`, `tag` | `source` is the whole rewritten text. `select` (`EditSelection`) is what to select next, with ids of the rewritten text: `{ kind: 'nodes', nodes }`, `{ kind: 'edge', edge }` (`EdgeTarget`: `{ kind, source, target }`, `kind` is `tree` or the relation kind; its optional `aggregate` is set only in the selection of the editor), `{ kind: 'group', id }` or `{ kind: 'none' }`. `rename` is the node (`{ kind: 'node', node }`) or group (`{ kind: 'group', id }`) whose name input should open next (after adding one), or `null`. `notes` (`EditNote[]`) says what else changed. `tag` (`TagRef`) is there only for a `setTag` with `replace` or `input` (see [Tag values in operations](#tag-values-in-operations)) |
| `unchanged` | `reason` | There is nothing to change. `reason` is `null` or says why (`same-name`, `already-child`, `nothing-to-change`) |
| `refused` | `reason` | The operation cannot be applied. Nothing is written |

`reason` is an `EditReason`: `code`, `message` (one sentence for the reader) and `path` (the frontmatter path it is about, such as `markdag.relations.depends`, or `null`).

| `code` | Meaning |
| --- | --- |
| `stale-node` | The node is not in the source (see above) |
| `no-source-line` | The node has no line of its own to write to: a root without a line (`inspectNode` kind `root`). `renameNode` on such a root is not refused: it writes the `title` |
| `block-node` | A table, code block or image node. It can be deleted, and moved under a heading |
| `marker-line` | The first line cannot carry marks, and rewriting it as an ATX heading would change the name: a setext heading whose text spans two lines or more. Other setext headings and indented ATX headings are rewritten (see above). For `toggleTaskMark`: an item that does not start with text, or a task that cannot lose its mark before HTML (see the table) |
| `root` | The root cannot be deleted or moved, nor grouped on its own |
| `heading-details` | `moveNode` would put a list item that cannot become a heading (see the table) directly under a root without a line that has headings. A list item there would be read as part of the heading above it, or not be drawn before the first one |
| `empty-name` | `renameNode` with an empty name, or `toggleTaskMark` on items without a name only (a mark would be read as the name). No node can have an empty name |
| `move-into-self` | The new parent is the node itself or under it |
| `structure-changed` | Parsing the rewritten text gives a different tree than intended |
| `same-node` | A line from a node to itself |
| `edge-exists` | The line is already there |
| `cycle` | The line would close a cycle (the end already reaches the start through tree lines and relations) |
| `ambiguous-reference` | The node cannot be referenced: it has a `$id` that another node also has, and its name does not point to it alone |
| `too-few-sources` | `joinIntoNew` with fewer than two sources |
| `all-sources-skipped` | Every source of a join was left out |
| `tag-key-invalid` | The tag key is empty after the spaces around it and one leading `#` are removed. Any other key is written, in quotes when needed |
| `tag-not-found` | `setTag` with `replace`: one of the nodes does not have that value. No node is changed |
| `group-unknown` | There is no group with that id |
| `group-label-empty` | `renameGroup` with an empty label |
| `color-invalid` | `setGroupColor` with a value that is not a CSS color |
| `flow-style` | The frontmatter part to write is in flow style (`{ }` or `[ ]`) that cannot be rewritten in block style: it has a comment, an anchor, an alias, a tag (`!`), an explicit key (`?`), a single pair in a list (`[a: b]`), a list in a list, a value that spans lines, or text after the closing bracket |
| `block-scalar` | The value of a relation kind to write to spans lines and does not start with `\|` or `>`: a plain or quoted value continued on the next line, or one that starts on the line after the key. Also a `\|` or `>` value that reads as one expression but would read differently on one line |
| `frontmatter-invalid` | The frontmatter is not valid YAML |
| `frontmatter-not-map` | The top of the frontmatter is not a mapping, or the entry to write to is neither a mapping nor a `-` list and is not one of the forms rewritten above (for example `markdag.groups` written as a list, or a group definition that is an alias) |
| `same-name` | (`unchanged`) The new name is the current one |
| `already-child` | (`unchanged`) The node is already a child of that parent |
| `nothing-to-change` | (`unchanged`) The operation would write nothing new |

`notes` (`EditNote`: `code`, `count`, `message`):

| `code` | `count` | Meaning |
| --- | --- | --- |
| `refs-rewritten` | References rewritten | References in the frontmatter that the rewrite would break were rewritten to point to the same nodes |
| `id-added` | Ids added | `$n<number>` was added to the first line of nodes that a name cannot point to alone |
| `relations-removed` | 1, or the lines removed (`moveNode`) | An item of `markdag.relations` was changed or removed because a deleted node was in it: one note per item, and `message` shows it before and after. For `moveNode`, one note for the whole move: lines that collide with the new parent were removed, and `lines` (`{ removed, joined }`, each a list of `EditLine`: `kind`, `source`, `target`) lists them and the lines that join the two sides of a stage taken out of a chain. The nodes carry the ids from before the rewrite. `count` is 0 when lines were only joined |
| `relations-undrawn` | Lines not drawn | `moveNode` left lines in `markdag.relations` that the diagram no longer draws |
| `relations-added` | Lines added | `moveNode` made lines appear that were not written before, for example because the node moved into a range such as `Parent/*` |
| `sources-cycle` | Sources left out | A join left out sources that the target reaches (the line would close a cycle) |
| `sources-existing` | Sources left out | A join left out sources that already have a line to the target |
| `markdag-added` | Nodes read differently | `markdag:` was added to the frontmatter. `count` is the number of nodes whose name now reads differently, because the `%`, `#` and `$` at the end of their first line became marks |
| `frontmatter-added` | 1 | The document had no frontmatter; one was created at the top |

`inspectNode(source, node)` returns what the editing layer needs before an operation (`InspectNodeResult`), or `null` when the source does not have that node:

| Field | Meaning |
| --- | --- |
| `id` | The node id |
| `kind` | `heading`, `item` (a list item), `root` (a root without a line of its own: its `lines` is `null`) or `block` (a table, a code block or an image) |
| `label` | The initial value of a name input: the text of the first line without the list marker, the task mark, the marks at the end and the `\` markdag would add. Markdown stays as written. In a document without the `markdag` key, the marks at the end are part of it. For a root without a line of its own, the value of `title` as YAML reads it, on one line (line breaks become spaces), with HTML tags and character references as written (`title: <b>Plan</b>` gives `<b>Plan</b>`, where the diagram shows Plan), so editing it keeps them, and passing it back to `renameNode` changes nothing (`same-name`). When `title` is missing or is not a string, the name the diagram shows. Empty for a node that cannot be renamed, for a task that has only marks after its task mark (`- [ ] #tag`), and for an item that holds only link reference definitions (`- [r]: /url`): `renameNode` writes its name on the line below them. When a setext heading follows the definitions (`- [r]: /url`, `  Plan`, `  ---`), its text is the name: `renameNode` replaces it and removes the underline |
| `details` | The details text, or `null`: the lines of the details joined with `\n`, each without its indent and the `>` and one space after it (a lazy continuation line without its indent). For a heading, the blockquote right under it, also in a document without the `markdag` key, where it is not drawn |
| `task` | The node is a task |
| `canRename`, `canDelete`, `canMove`, `canHaveDetails`, `canAddChild`, `canAddSibling` | Whether those operations can apply to the node |
| `canMark` | The first line can carry `%`, `#` and `$` marks (tags, groups, `$n`), also after rewriting a setext or indented heading as an ATX heading |
| `canToggleTask` | `toggleTaskMark` can write the node: a mark can be added when the node is not a task, or removed when it is. `false` for an item without a name, an item that does not start with text (with or without the `markdag` key), an item whose text starts, on the line below its marker, with HTML that has no Markdown form (in a document with the `markdag` key; see above), a task whose text starts an HTML block when the mark cannot be removed without changing how the diagram reads it (see `toggleTaskMark`), and the kinds `root` and `block`. `markdag.rules` is not read (see above) |

The types are exported from both entries: `Direction` (`'LR' | 'TB'`), `NodeTarget`, `EdgeTarget`, `TagRef`, `EditOp`, `EditOutcome`, `EditSelection`, `EditRename`, `EditLine`, `EditNote`, `EditNoteCode`, `EditReason`, `EditReasonCode` and `InspectNodeResult`.

### Tag values in operations

A `value` of `setTag` and `toggleTag` is the text of the value, not notation: markdag adds the quotes. `[PR 12](https://example.com/12)` is therefore written as text (`#pr:"[PR 12](https://example.com/12)"`), and a text that is a whole URL reads as a link as usual. To write, change and remove links, and to work on one value of several, pass the optional fields. Without them the operations do what the table above says.

A `TagRef`, `{ key, value, written? }`, names one value of a tag. Take `key` and `value` from the parsed `NodeTag` as they are (`value` is `null` for a tag without values), and `written` from its `TagLink` when it has one. All three have to match.

```ts
import { editSource, init, parseDocument, type EditOp } from 'markdag/core';

await init();
let source = '---\nmarkdag: {}\n---\n# Release\n\n- Review #pr:[PR 12](https://example.com/12),draft\n';

function edit(op: EditOp): void {
    const outcome = editSource(source, op);
    if (outcome.status === 'edited') source = outcome.source;
}

const node = parseDocument(source).nodes[1];
if (node) {
    const nodes = [{ id: node.id, refText: node.refText }];
    const value = '[PR 13](https://example.com/13)';
    edit({ kind: 'setTag', nodes, key: 'pr', value, replaceKey: null, replace: { key: 'pr', value: 'draft' }, input: true });
    // - Review #pr:[PR 12](https://example.com/12),[PR 13](https://example.com/13)
    edit({ kind: 'removeTag', nodes, key: 'pr', tag: { key: 'pr', value: 'PR 12', written: '[PR 12](https://example.com/12)' } });
    // - Review #pr:[PR 13](https://example.com/13)
}
```

- `input: true` (`setTag`) reads `value` as text typed into a field. When all of it is `[text](URL)`, it is a link. `"[a](b)"` in quotes is the text `[a](b)`. Anything else is text, as without `input`.
- `replace` (`setTag`) changes that value in place and leaves the other values of the tag. `replaceKey` is then not used. With another `key`, the value moves to the tag of that key, which is added when the node does not have it. When that tag has a value already, the one that moves is added (`,`) or replaces it, as with `toggleTag`. When the new value is on the node already, the old one is only removed: `alice` changed to `bob` turns `#owner:alice,bob` into `#owner:bob`. With `value` `null` or an empty text, the value is removed, and a tag that has only this value stays as `#key`. Emptying an empty text changes nothing while the key has other values on the node (`#k:"",a`; to remove that one, use `removeTag` with `tag`). When it is the only value, `#k:""` becomes `#k`. When one of `nodes` does not have the value, the operation is refused with `tag-not-found`. When one of `nodes` is a table, code block or image node, it is refused with `block-node` instead, also when that value is missing.
- `tag` (`removeTag`) removes that value and leaves the others. The tag goes with its last value. A `#key` without a value on the same line goes too, but only when no value of that key is left on the line. A `TagRef` whose `value` is `null` stands only for a tag that has no value at all: a node with `#k #k:a` has the value `a`, and is not changed by it. With `written` next to the `null`, it stands for no tag. `replace` reads it the same way. `key` is then not used. The lines of nodes without the value are not changed, and those nodes stay selected.
- `exact: true` (`toggleTag`) takes `key` and `value` as they are. Without it, white space around them and a `#` before the key are removed first, so a value such as `" a "` is not found.
- `written` (`toggleTag`) is the `[text](URL)` to write when the value is added. It is ignored when its text is not `value`. Whether a node has the value, and which one is removed, goes by the text only.
- `tag` of the result is the value the nodes have after a `setTag` with `replace` or `input`, as a `TagRef`. When `value` was empty, `tag` is there only if at least one of the nodes is left with `#key` and no value of that key. Its `value` is then `null`, though other nodes can still have other values. Otherwise it is missing: the operation only removed values, or the nodes still have a value of that key elsewhere on the line (`#k #k:b`).

## Comparing two documents

`diffDocuments(base, next)` and `visibleDiff(diff, visibility)`, exported from `markdag` and `markdag/core`, tell what changed between two versions of a document. `base` is the earlier version and `next` the later one. Nodes are paired first, so a node that was renamed or moved is reported as such, and not as one node removed and another added. A node that only got another number, because of a line added above it, is not reported. A node whose new name is not similar to the earlier one (`Login` renamed to `Authentication`, for example), or that was changed a lot while it moved, can be reported as removed and added, also in a small document. To be sure that a node is paired, give it the same `$id` in both versions. In a large document, a node that was moved or changed can also be reported as removed and added (see `limited` below). The functions return data only: they do not draw, do not touch the DOM, and run in Node after `init`. To show the differences in the diagram, see [Drawing the differences](#drawing-the-differences).

```ts
import { diffDocuments, init, parseDocument, visibleDiff } from 'markdag/core';

await init();
const before = '# Release\n\n## Design\n\n- [ ] Draw the screens\n- [ ] Pick the colors\n\n## Build\n\n- [ ] Test on a phone\n';
const after = '# Release\n\n## Design\n\n- [x] Draw the screens\n\n## Build\n\n- [ ] Error messages\n- [ ] Test on a phone and a tablet\n';

const diff = diffDocuments(before, after);
console.log(diff.summary);
// { added: 1, removed: 1, changed: 2, moved: 0, relationsAdded: 0, relationsRemoved: 0, relationsChanged: 0, frontmatter: 0 }

for (const node of diff.nodes) {
    console.log(node.status, node.id, node.baseId, node.label, node.changes.map(({ kind }) => kind));
}
// changed 3 3 Draw the screens [ 'task' ]
// added 5 null Error messages []
// changed 6 6 Test on a phone and a tablet [ 'content' ]

for (const node of diff.removed) console.log('removed', node.baseId, node.label);
// removed 4 Pick the colors

console.log(diff.nodes[2]?.content?.parts.filter(({ kind }) => kind === 'text'));
// [
//   { kind: 'text', op: 'equal', text: 'Test on a phone' },
//   { kind: 'text', op: 'insert', text: ' and a tablet' }
// ]

// What is in sight while "Build" (node 4) is folded
const { nodes } = parseDocument(after);
const visible = visibleDiff(diff, { nodes, folded: [4], detailsHidden: [], tagsHidden: [] });
console.log(visible.visible, visible.hidden, visible.closed);
// 2 2 [ { id: 4, added: 1, changed: 1, moved: 0, removed: 0 } ]
```

### The input

Each side is the source text, or a `DiffInput` when the document points to other files. markdag never reads a file, so pass their contents for each side, keyed by the path exactly as written in the document:

| Field | Meaning |
| --- | --- |
| `source` | The source text |
| `types` | The files of `markdag.types.$ref`, as in [Tag types from other files](#tag-types-from-other-files) |
| `icons` | The files of `markdag.icons.$ref`, as in [Logo aliases from other files](#logo-aliases-from-other-files) |
| `logos` | The SVG text of the logos written as relative paths (`{ './logo.svg': '<svg ...' }`). A logo is compared only when both sides pass it, and other keys (`set:name`) are not used |

**Keep the earlier version yourself.** markdag does not remember what it drew before. When a document is updated several times before the reader looks at it, the version drawn last is not the one to compare with: keep the whole `DiffInput` (the source and the contents of its files) of the version the reader last saw, and pass it as `base`. `diff` holds the ids and the first lines of removed nodes, not their contents. An application that shows them itself gets those from `parseDocument` and `buildModel` on the source of `base`, looked up by `baseId`.

Comparing does not fail. A document whose frontmatter cannot be read is compared as markdag reads it, and the change shows up in `diagnostics`. Only an input of the wrong shape throws `MarkdagError` (`code` `invalid-input`), and a call before `init` throws `WasmNotReadyError`.

### `DocumentDiff`

| Field | Meaning |
| --- | --- |
| `nodes` | The nodes that were added, moved or changed (`NodeDiff`), in the order of the later document. Unchanged nodes are not listed |
| `removed` | The nodes that are gone (`RemovedNode`), in the order of the earlier document. When a branch is removed, every node in it is listed |
| `relations` | `{ added, removed, changed, unchanged }`. `index` is the position in `GraphModel.relations`: of the later model for `added` and `changed` (only the kind changed), of the earlier model for `removed`. `unchanged` is a count |
| `frontmatter` | The values that differ, each with its `path` (`['markdag', 'relations', 'depends', 1]`). Without `from` the value was added, without `to` it was removed |
| `definitions` | The groups, tag keys and logo aliases that differ after the `$ref` files are merged. `groupOrder` is set when the groups that are in both documents are defined in another order (which frame is the outer one can change) |
| `external` | The files whose contents differ, or that only one side uses: `{ kind: 'types' \| 'icons' \| 'logo', ref, status }` |
| `diagnostics` | `added` and `resolved` diagnostics. One that only moved to another line is in neither |
| `matches` | `[baseId, id]` of every paired node, in the order of the later document |
| `summary` | The counts. `added`, `removed`, `changed` and `moved` count nodes; a root without a name is left out when it is added or removed (`counted` is `false`) |
| `sourceChanged` | The source text differs, also when nothing in the diagram does |
| `limited` | The documents were too large to compare everything finely, so a node that was moved or changed can be reported as removed and added. 1,000 nodes with all names different stay below the limit |

A `NodeDiff` has `id` (in the later document), `baseId` (in the earlier one, `null` when added), `line` (1-based, in the later source), `label` (the first line), `kind`, `status` and `changes`. A node that was both moved and changed has the status `moved`. Each entry of `changes` is `{ kind, surface }`, where `surface` is the place that shows the change: `node`, `details`, `tags`, or `none` when the diagram does not show it. The data of each change is in a field that is present only when there is one:

| `changes[].kind` | Field | Meaning |
| --- | --- | --- |
| `content` | `content` | The text that differs, as `parts` in one sequence. The parts that are `equal` or `insert` make up the later text, those that are `equal` or `delete` the earlier one. `open` and `close` parts mark paragraphs, list items, table rows and cells; code blocks are compared by line |
| `format` | `format` | The text is the same and only the decoration differs (`*a*` and `**a**`): the HTML before and after |
| `details` | `details` | `lines` compares the source lines, `content` the drawn text. `format` is there when the drawn text is the same and only the decoration or the target of a link differs: the HTML of the details before and after |
| `task` | `task` | `from` and `to`, each a task state or `null` (not a task) |
| `tag` | `tags` | One entry for each key, with the values added and removed. A value is its text, without the URL. `links` is there when a value that is in both versions has another link: a list of `{ value, from, to }`, where `from` and `to` are `{ href, title? }`, or `null` on the side where the value is not a link |
| `tag-link` | `tags` | No value was added or removed, and only the links of values differ. Each entry has them in `links`, as for `tag`. The diagram has no mark for it |
| `group` | `groups` | `own` is the membership written for the node (`%name`, `members`), `effective` also has the groups inherited from its parents |
| `icon` | `icons` | Logo aliases added, removed, or `redefined` (the alias or its SVG changed), one entry for each `surface` |
| `node-kind` / `milestone` / `ref-id` / `fold` | `nodeKind` / `milestone` / `refId` / `fold` | `from` and `to`. `fold` is the mark for the first view: 0 for none, 1 for the node, 2 for the whole branch |

`move` is set when `status` is `moved`: `kind` is `reparent` (another parent) or `reorder` (another place under the same parent), and `from` and `to` are places in the later diagram. `RemovedNode.at` is such a place too, so an application can draw a removed node where it was. A `Place` is `{ parent, after }`: the parent (`null` at the top level of the diagram), and the sibling just before it (`null` when it comes first among its siblings). When not `null`, each is `{ side, id, label }`; `side` is `base` when that node is itself gone, or is meant at its earlier place.

### What is in sight

`visibleDiff(diff, visibility)` splits the changes into those the diagram shows now and those it does not: changes in folded branches, changes in details or tags that are not shown, and changes that are never drawn (`surface` is `none`, such as `$id` and the fold mark). Call it again each time the fold state changes; it does not compare the documents again. `visibility` (`DiffVisibility`) describes the diagram of the later document:

| Field of `DiffVisibility` | Meaning |
| --- | --- |
| `nodes` | The nodes with their parents: `parsed.nodes` as it is |
| `folded` | The folded nodes: `view.getFolded()`, or the first argument of `onFoldChange` |
| `detailsHidden` | The nodes that do not show their details in the box: those whose element has a `data-details` other than `always` |
| `tagsHidden` | The nodes that do not show their tags in the box: those whose element has `data-tags="never"`, or `data-tags="hover"` or `"click"` with a `data-details` other than `always` (tags are drawn in the box next to details that are always shown) |

Ids that are not in the document are ignored. The result (`VisibleDiff`):

| Field of `VisibleDiff` | Meaning |
| --- | --- |
| `visible`, `hidden` | The number of nodes with a change in sight, and of those out of sight. Together they are `added + removed + changed + moved` of `summary` |
| `closed` | For each folded branch, the counts of what is hidden in it, on the outermost folded node. Hidden changes outside folded branches are only in `hidden` |
| `nodes` | The nodes in sight that have a change, with the changes that are `shown` and those that are `hidden` (a change in details that are not shown, for example) |
| `removed`, `movedFrom` | The removed nodes, and the moved nodes, whose earlier place is in sight (ids in the earlier document) |
| `relations` | The changed lines in sight. `index` points into `diff.relations[status]`. An end inside a folded branch is replaced by the node that stands for the branch, as the diagram does; a line whose two ends become the same node is left out |

The types are exported from both entries: `DiffInput`, `DocumentDiff`, `NodeDiff`, `NodeKind`, `RemovedNode`, `NodeSide`, `NodeRef`, `Place`, `SetChange`, `ChangeKind`, `ChangeRef`, `ContentDiff`, `ContentPart`, `CodeLine`, `LineDiff`, `Op`, `RelationRef`, `RelationChange`, `ValueChange`, `KeyedChanges`, `TagLinkChange`, `LinkTarget`, `DiffVisibility` and `VisibleDiff`.

From the command line, `markdag diff` prints the same comparison (see [validation.md](validation.md#comparing-two-documents)).

### Drawing the differences

`render`, `update` and the editor's `setSource` take the earlier version as `diffFrom`. The diagram of the later version then shows what changed: what stayed the same is blurred and faded, what was added is green, what is gone stays in its place in red, and a moved node leaves a mark at its earlier place. `clearDiff()` marks the differences as read: they fade out, and the plain diagram is left.

A viewer that follows a document and compares it with the version the reader last marked as read:

```ts
import { init, render } from 'markdag/core';

await init();
let latest = await readDocument(); // { source, types, icons, logos }: the text and the contents of the files it points to
let seen = latest;
const { source, ...files } = latest;
const diagram = render(container, source, files);

// The document changed. Several changes may come before the reader looks: they are all compared with `seen`
watchDocument((next) => {
    latest = next;
    const { source, ...files } = next;
    diagram.update(source, { ...files, diffFrom: seen });
});

// The reader has seen the differences
readButton.addEventListener('click', () => {
    seen = { ...latest, source: diagram.source };
    void diagram.clearDiff();
});
```

The options of `update` and `setSource` (`UpdateOptions`). `render` and `mountEditor` take the same names among their own options:

| Option | Type | Meaning |
| --- | --- | --- |
| `diffFrom` | `string \| DiffInput` | The earlier version, as in [The input](#the-input). Without it, the diagram is drawn without differences, also when it showed some before |
| `types`, `icons` | `Record<string, unknown>` | The contents now of the files the document points to, in the same shape as the [`render` options](#rendercontainer-markdown-options). What you pass replaces the earlier object as a whole (`{}` for no files); what you leave out stays as it was |
| `logos` | `Record<string, string>` | The SVG text of the logos written as relative paths, keyed by the path as written. The diagram takes these paths from here and does not ask `resolveIcon` for them, so this is how to show an SVG file that changed. Replaced and kept like `types`. Other keys (`set:name`) are not used, and a string that is not an SVG leaves the logo as text without a diagnostic |

- Differences are shown only while the application asks for them with `diffFrom`. While they are shown, the diagram goes on comparing with the same earlier version when the source is rewritten in the diagram: a click on a task, `toggleTasks`, `ctx.api.update` of a hook, and an edit, undo or redo in `markdag/editor`. What the reader changes is then shown as a difference too. When such a rewrite comes while the differences fade out, the plain diagram is drawn at once.
- `diffFrom`, `types`, `icons` or `logos` of the wrong shape throw `MarkdagError` (`code` `invalid-input`). Then, and when a `beforeUpdate` hook cancels the update, nothing changes: the source, the diagram and its differences stay.
- `transformSource` hooks rewrite both versions before they are compared, so that a rewrite is not reported as a difference. For the earlier version these are the hooks its own frontmatter declares, taken from the same `hookRefs`, and the `hooks` of the application. There, the methods of `ctx.api` that change the diagram do nothing, `ctx.api.update` throws `MarkdagError` (`code` `update-in-transform`) as it does for the later version (see the next item), and a hook that throws is skipped without a diagnostic. `ctx.doc`, `ctx.api.getFolded()` and `ctx.api.getTransform()` are the same for both versions, those of the diagram drawn last; the text to rewrite is `ctx.source`.
- While a `transformSource` hook runs, an update that involves differences is refused: any update when the one in progress has an earlier version to compare with, and an update that brings or keeps one. It throws `MarkdagError` (`code` `update-in-transform`) before `beforeUpdate` is asked and changes nothing, and a hook that lets the error through is skipped like any hook that throws. Make the update after the hook has returned.
- `clearDiff(fadeMs)` takes 1500 ms by default; with `0` there is no fade. It starts when the code that called it has finished (in a microtask), so a call from a hook or a callback does not interrupt a draw. Right after the call the diagram still looks as before; when the promise resolves, the marks and the nodes that are gone are no longer there.
- Await the promise before you call `fit()`, which goes by the places where the nodes will end up. Elements read right after the promise can still be on their way: after a fade, with `animate` on, the nodes move into the room of what is gone. For their final places use what `onLayout` reports, or `view.nodeRects(undefined, { settled: true })`, instead of `getBoundingClientRect()`.
- `clearDiff` keeps zoom, pan and the fold state, and the node elements are not built again. Its promise also resolves when another update or `destroy()` ended the fade early, and it never rejects. Another call while the fade waits to start or is running returns the same promise and does not change the time, except that `0` ends the fade. When the reader asks for reduced motion, or when nothing the diagram draws has changed, there is no fade. A call while an update is being drawn (from `onDetailsHide`, for example) marks the differences of that update as read.
- In a very large diagram the fade can keep the page busy for seconds, so without `fadeMs` there is no fade when the diagram draws more than 500 nodes. Nodes in folded branches do not count, and the nodes that are gone but still drawn do. They are counted when the fade would start. A time you pass is used whatever the size.
- `getDiff()` returns the `DocumentDiff` that is shown, and `getVisibleDiff()` the `VisibleDiff` for the current fold state, details and tags, so you do not have to put a `DiffVisibility` together. Both are `null` when no differences are shown, and from the call of `clearDiff()` on. When the two versions differ in nothing the diagram draws, the diagram looks as without `diffFrom`, and `getDiff()` still returns the result (its `frontmatter` and `diagnostics`, for example).

What the reader sees, until the differences are marked as read:

| Change | What the diagram shows |
| --- | --- |
| None | The node, the line or the group frame is blurred and faded, and so is the unchanged text of a changed node |
| A node was added | A green outline, a green background that pulses, and flowing green dashes on the line into it |
| A node was removed | The earlier node stays where it was, struck through, with a red dotted outline. The layout makes room for it |
| A node was moved | `↪` and its name at its earlier place, with a purple dotted outline, and a dashed purple line to the place it has now, with a copy of the node traveling along it |
| Text, in the name, the details or a code block | The added text on green, and before it the removed text in red, struck through. Code is shown by line. Math and images that were added have a green outline. When only the paragraph breaks differ, the outline is around the whole text |
| Only the decoration of the text, or the target of a link (in a tag too) | The text, or the tag, is not blurred. It has no mark |
| Task state | A green outline around the new mark, which swells. When the node is no longer a task, the earlier mark is put back, struck through |
| Milestone, tag, logo | A new `◆` swells, a new value of a tag is on green, a new logo is not blurred. The earlier one is put back, struck through |
| Group | A green outline around the color band of a group the node joined, and a dotted band for a group it left. The frame of a new group is not blurred |
| A relation line | An added line has flowing green dashes, a removed one is a red dotted line. A line whose kind changed is not blurred |
| `$id`, the fold mark, or a heading that became a list item | A short label at the end of the node: `$id a → b`, `折りたたみ なし → あり`, `見出し → 項目` |
| Only in details or tags that are not shown in the node | A dashed label at the end of the node, `詳細` or `タグ` (not when only the target of a link in a tag differs). The popover shows the text with the same marks. When all the details or all the tags of the node are gone, the popover still opens until the differences are marked as read, with the earlier ones struck through. With `details.display: click` the node has the round mark to press for that long. A popover that would show nothing else closes when the differences are gone |
| Inside a folded branch | The counts at the end of the folded node: `▸ +1 ~2 ↪1 −1` (added, changed, moved, removed) |

The colors, the blur and the fade are [CSS variables](#css-variables). The motion repeats until the differences are marked as read. It follows the reader's `prefers-reduced-motion`, not the `animate` option: with reduced motion nothing moves, added text is underlined, and there is no traveling copy. A blur that would be less than half a pixel on the screen is not drawn on lines and frames. In Safari the lines, the frames and the fold circles lose their blur when the fade starts, and the rest fades as elsewhere.

#### Differences and the other features

- **Folding, `details`, tags**: the labels and counts follow what is shown now. Opening a folded branch shows the marks inside it.
- **Highlighting a line or a group, and searching**: while a line or a group is highlighted, or the search has text, nothing is blurred for the differences and the diagram shows the highlight as usual. The marks stay. Removed text and the nodes that are gone are not searched, cannot be selected as text and are not copied.
- **`fit()` and `contentBounds()`** include the nodes that are gone. `onLayout`, `nodeRects` and the other callbacks and methods report only the nodes of the later document.
- **`decorateNode`** is called as often as without differences, and never for a node that is gone. `beforeDetailsShow`, `onDetailsShow` and `onDetailsHide` are also called for a popover that shows only the earlier details or tags.
- **`markdag/editor`**: editing works as usual. Selected nodes are not blurred. While a dragged node is over a node where releasing it would remove lines, nothing is blurred and those lines are red dots. The nodes that are gone cannot be selected, dropped on or connected.
- **Math and code**: a node that is gone is drawn like the others, with the KaTeX and highlight.js of the page (in a standalone page, as they were when the page was built). A formula removed from the text of a node is shown as TeX source. The removed lines of a changed code block have colors only when the page has highlight.js, also in a standalone page. The KaTeX and highlight.js stylesheets, and with `render` from `markdag` the scripts, are loaded for the earlier version too, also when the later one has no math or code.
- **Raw HTML** of a node that is gone, and of the traveling copy, is reduced to text, lists, tables, images and SVG, so that a script, a video or a form of the earlier version does not come back to life.
- **Logos** of the earlier version: a `set:name` is asked of `resolveIcon`. A relative path is drawn from `diffFrom.logos` only, since `resolveIcon` would return the file as it is now; without it, the logo is the text as written.

#### Differences without `render`

An application that connects the steps itself passes a `ViewDiff` as the fourth argument of `bridge.setDocument`, or of `view.setDocument` without a bridge:

```ts
import { buildModel, parseDocument, prepareViewDiff, type DiffInput } from 'markdag/core';

let paths: string[] = [];

function drawChanges(base: DiffInput, next: DiffInput) {
    const parsed = parseDocument(next.source);
    const model = buildModel(parsed.nodes, parsed.frontmatter, next.source, { types: next.types, icons: next.icons });
    // The logos of the later version. Those of the earlier one are in the ViewDiff
    const logos = next.logos ?? {};
    // The view keeps an SVG until it gets another one: take back those of the files that are gone
    for (const path of paths) if (!Object.hasOwn(logos, path)) view.setIconSvg(path, null);
    for (const [path, svg] of Object.entries(logos)) view.setIconSvg(path, svg);
    paths = Object.keys(logos);
    view.setDocument(parsed, model, false, prepareViewDiff(base, next));
}
```

- `prepareViewDiff(base, next)` compares the two versions and returns `{ diff, base }`: the `DocumentDiff`, and the earlier document as `{ parsed, model, logos }`, from which the nodes that are gone are drawn. It does not touch the DOM. An input of the wrong shape throws as in `diffDocuments`.
- `next.logos` is only compared: the view draws the logos of the later version from `view.setIconSvg`, as without differences. Pass them before `setDocument`, so that they are in the first draw. The view keeps the SVG of a path until it gets another one; pass `null` for a file that is gone.
- Both texts have to be the ones that are drawn. When `transformSource` hooks are in use, pass what `bridge.transform(model, source)` returned for the later version and what `bridge.transformBase(model, source)` returns for the earlier one. The `model` of `transformBase` is the one built from the earlier source, with the same `hookRefs`. In `transform`, `ctx.api.update` of a hook reaches the `update` you passed to `createHookBridge`. In `transformBase` it never does, so that a text made from the earlier version cannot replace yours: it throws `MarkdagError` (`code` `update-in-transform`), and a hook that lets the error through is skipped (without an `update` option it does nothing). To treat both versions alike, throw in your `update` while you prepare a comparison, as `render` does.
- `setDocument` without a fourth argument, or with `null`, draws the plain diagram. Nothing is carried over to the next call: to keep the differences on a redraw, compare again and pass the result, as long as `view.getDiff()` is not `null`.
- `view.clearDiff()`, `view.getDiff()` and `view.getVisibleDiff()` are the methods described above.

#### Markup of the differences

All of it is removed when the differences are gone.

| Element or attribute | Meaning |
| --- | --- |
| `.markdag[data-diff]` | On the container while differences are drawn, also while they fade out. Not set when nothing the diagram draws has changed |
| `.markdag[data-diff-fading]` | Added while they fade out |
| `.markdag[data-diff-yield]` | Added while the blur is off for a highlight, the search, or the lines that a dragged node would remove |
| `[data-diff-only]` | On every element that is there only for the differences: the nodes that are gone, removed text, lines, copies. Skip these when you read the text of the diagram. The attribute only counts inside `.markdag[data-diff]`, since the HTML of a document can contain it too |
| `.mdag-node[data-diff="added"\|"moved"\|"changed"]` | The `status` of a node of the later document. Not set when nothing drawn of the node has changed: only a group it inherits anyway was written or removed on it, or only a logo that is shown as text in both versions. It is added or removed, in the next frame, when `setIconSvg` changes that. `data-diff-plain` is added on a new root without a name (the root of a document with several nodes at the top level and no `title`), which gets no outline |
| `.mdag-diff-ghost[data-diff="removed"\|"moved"]` | A node that is gone, or the earlier place of a moved one, in the layer `.mdag-diff-ghosts`. The layer is `inert`, and the element is an `.mdag-node` without `data-id`: select the nodes of the document with `.mdag-node[data-id]` |
| `.mdag-diff-ins`, `.mdag-diff-del` | Added and removed text, with the roles `insertion` and `deletion` |
| `.mdag-diff-new`, `.mdag-diff-gone` | An added part that is outlined (a task mark, a color band, math, an image), and a removed part put back as a whole (a color band, a list item, a table row, the details) |
| `.mdag-gone-tags` | With the tags below the name (`tagDirection` `'TB'`), the row of a node whose last tag was removed, when something follows the name (details, a table, more paragraphs). It is inside `.mdag-content`, right after the name, and holds the `.mdag-tags` with the removed tags. When nothing follows the name, that `.mdag-tags` is a child of `.mdag-box`, as in the other nodes |
| `.mdag-diff-whole` | A name or details outlined as a whole |
| `.mdag-diff-kept` | A part that is left as it is and not blurred: text whose formatting or link target changed, and the content of `.mdag-diff-whole` |
| `.mdag-diff-chip[data-diff-chip]` | The labels at the end of a node, with the kind `details`, `tags`, `node-kind`, `ref-id`, `fold` or `closed` (the counts of a folded branch) |
| `.mdag-diff-line[data-diff][data-line]` | The lines drawn for the differences. `data-line` is `flow` (into an added or moved node, and an added relation line), `relation` (a removed relation line), `ghost` (into a node that is gone) or `move` |
| `.mdag-edge[data-diff="added"\|"changed"]` | A line of the diagram that is new, or that stands for a relation that changed. The other lines have no `data-diff` |
| `.mdag-diff-copy`, `.mdag-diff-glow` | The copy that travels from the earlier place, and the light around the node when it arrives |

The types `UpdateOptions` and `ViewDiff` are exported from both entries. The same differences can be written to a page that opens on its own, with [`diffFrom` of `buildStandaloneHtml`](#standalone-html) or [`markdag diff --html`](validation.md#comparing-two-documents).

## Driving the view

Methods of `MarkdagView` (also reachable as `diagram.view`):

| Method | Meaning |
| --- | --- |
| `setDocument(parsed, model, fit?, diff?)` | Draw a document, given the results of `parseDocument` and `buildModel`. `diff` (from `prepareViewDiff`) shows the differences from an earlier version, see [Differences without `render`](#differences-without-render). `fit` is `true` by default; what it does to zoom, pan and the fold state is described in [Parse, model and view separately](#parse-model-and-view-separately). It is for a view you create yourself: a diagram drawn by `render` takes a new document with `diagram.update(markdown)`, and an application that uses `createHookBridge` calls `bridge.setDocument` |
| `clearDiff(fadeMs?)`, `getDiff()`, `getVisibleDiff()` | Mark the differences as read, and read those that are shown. See [Drawing the differences](#drawing-the-differences) |
| `getTransform()` | The current `{ x, y, k }`. A diagram point `(px, py)` is drawn at `(x + px * k, y + py * k)` from the top-left of the container |
| `setTransform({ x, y, k })` | Replace the transform. Not clamped to the zoom limits. Non-finite values are ignored |
| `panBy(dx, dy)` | Move the diagram by CSS pixels of the container. Under an ancestor scaled with `transform` or `zoom`, these are the pixels before that scaling. The reader's drag, wheel and pinch follow the pointer under a scaled ancestor, but not under a rotated or skewed one: there the diagram moves by a different distance than the pointer, and on a node that shows its details inside, the short line after the end of the title can be missing |
| `zoomBy(factor, { x, y })` | Multiply the scale. The diagram point under `{ x, y }` (container coordinates) stays in place. Clamped to the zoom limits (0.05 to 8) |
| `fit(inset?)` | Fit the whole diagram. `inset` (`{ left, top, right, bottom }`, CSS pixels of the container as in `panBy`, a missing side is 0) leaves that much of the container's edges out; when nothing is left, the whole container is used |
| `focusNode(id, k)` | Open the ancestors of the node, then put it near the top-left at scale `k` |
| `revealNode(id)` | Open the ancestors of the node. Does not move the transform |
| `getFolded()` | Ids of the folded nodes, ascending |
| `setFolded(ids)` | Replace the fold state. Ids that are not in the document, and ids of nodes without children, are dropped |
| `expandAll()` / `resetFold()` | Open every node / go back to the document's initial fold state (`markdag.initialExpandLevel`) |
| `contentBounds()` | The rectangle the content occupies, in diagram coordinates: the same range `fit()` uses. It includes group frames and the label row above each frame, but not the part of a frame label that is wider than its frame: a label longer than the frame runs past the frame's right edge, and `fit()` can cut that part off. A label that was moved to the right, because a line enters its frame from above through the label row, is included in full. `null` when nothing is drawn. During an animation it answers with the final layout |
| `setOptions(options)` | Change view options (`theme`, `details`, `legend`, `animate`, and `interaction` and `dragToPan`, see [Building an editing layer on the view](#building-an-editing-layer-on-the-view)) |
| `setIconSvg(ref, svg)` | Store the SVG of a logo (`null`: it could not be resolved, the logo stays as text) and redraw only the places that use `ref`. See [Logos](#logos) |
| `selectEdge(key)` | Highlight a line as a click on it does (`null` clears). `key` is `kind:source>target`, for example `tree:1>2` or `depends:2>4`: `kind` is `tree` or the relation kind, `source` and `target` are node ids, as in `PlacedEdge.edge` (for a tree line, `source` is the parent). The single line that leaves a `join` dot has a key of its own, which starts with `aggregate:`: take it from `aggregate` of `onCanvasPointerDown` or of the editor's selection. It highlights all the lines gathered at the dot, and the callbacks get the first of them. Calls `beforeSelectEdge` and `onSelectEdge` with `byUser` `false` |
| `selectGroup(id)` | Highlight a group as a click on its frame does (`null` clears). Calls `beforeSelectGroup` and `onSelectGroup` with `byUser` `false` |
| `selectGroups(ids)` | Highlight several groups together: the members of any of them, their lines and the nodes at the other end stay, the rest fades. The first id is the one `selectGroup` reports, and the callbacks are called only when it changes. `[]` is `selectGroup(null)` |
| `setSelection(ids)` | Put `data-selected` on these nodes and remove it from the others. Ids not in the document are dropped; a node inside a folded branch gets it when its element is built. A new document clears it |
| `setDropTarget(id)` | Put `data-drop-target` on one node (`null` removes it). Not set on a node inside a folded branch |
| `nodeRects(ids?, { settled? })` | A `Map` from id to the `Rect` of each visible node box, in container coordinates (as for `zoomBy`). During an animation, where the box is drawn now; with `settled: true`, where it will end up. Without `ids`, every visible node |
| `ensureVisible(id, margin?)` | Open the ancestors of the node (`onFoldChange` with `byUser` `false`), then pan the shortest distance that puts it inside the container with `margin` to spare (CSS pixels of the container as in `panBy`, default 24). Does not zoom, and does not move when the node is already inside |
| `attachOverlay(element, anchor)` | Put `element` on the overlay layer and keep it at `anchor` while the diagram redraws, pans, zooms and resizes. Returns a function that detaches it. See [Overlays](#overlays) |
| `addHooks(listeners)` | Add callbacks that run after the constructor's (`ViewListeners`: the members of `ViewHooks` except `decorateNode`). Returns a function that removes them; `destroy` removes them all. See [View callbacks](#view-callbacks) |
| `refreshDecorations()` | Call `decorateNode` (the [view callback](#view-callbacks) and the [hooks](#hooks)) again for the nodes that have been drawn. The diagram is laid out again only if a node changed its size. Use it when what `decorateNode` returns changed without a new document |
| `getDocument()` | `{ parsed, model }` last given to `setDocument` (for `render`, the document after `transformSource`), or `null` |
| `branchColors()` | `{ id, label, color }` for each branch start in `markdag.branches`: the line color the legend shows, whether or not the legend is shown. `label` is the node's `refText`, or `#id` |
| `groupLogo(id)` | A new element with the logo of the group's `icon`, as in the legend: the SVG or the emoji, the text as written when the logo cannot be resolved, or an empty placeholder while its SVG is pending. `null` for a group without `icon` and for an unknown id. When the SVG arrives, `onIconSvg` is called; call `groupLogo` again to get it |
| `destroy()` | Remove the diagram and its listeners, and put the container back as it was, empty. See [One diagram per container](#one-diagram-per-container) |

### Zooming at small scales

While the scale is changed by zooming (wheel, pinch or `zoomBy`) and the details text (13px) would be drawn 8 screen pixels high or less (a scale of about 0.31 when `devicePixelRatio` is 2, about 0.62 when it is 1), the diagram element gets `data-lod` and each node box shows gray row-like bands instead of its contents (text, tags, logos, task and details marks), and node numbers are hidden. This keeps each zoom frame light on documents with much text. Boxes keep their size, background, shadow and color bands, and lines and frames are drawn as usual. The text comes back 200 ms after the scale stops changing; while the bands are shown they stay until the text would be more than 9 pixels high, so zooming back and forth near that scale does not flicker. One-step moves (`setTransform`, `fit`, `focusNode`) do not switch to the bands. This is always on, also with `interaction: 'edit'`; focus inside a box stays where it is. The bands are a `data:` image, so a Content Security Policy must allow `img-src data:`.

### View callbacks

These are passed to the `MarkdagView` constructor, or added later with `view.addHooks`. `render` forwards `onFoldChange`, `onTransform` and `onLayout` from its options, and calls the [hooks](#hooks) the document declared with the same events.

| Hook | When |
| --- | --- |
| `onToggleTask(node, cycle)` | The reader clicked a task. The view does not change the state: rewrite the source (`toggleTask(source, node.task.line, cycle)`) and call `setDocument`. `cycle` is the document's `markdag.tasks.cycle`. In a diagram drawn by `render` or `mountEditor`, markdag rewrites the source itself, and a callback added with `view.addHooks` is only told: it must not rewrite the source (the task would advance twice). It is called after the source was rewritten and the diagram redrawn, and also when a check refused the toggle and nothing changed. `toggleTasks` (Space in `markdag/editor`) calls it too, once for each task, in the order the tasks were checked |
| `onNodeClick(node, asTaskToggle)` | The reader clicked the node text, outside a link or a nested control |
| `beforeFold(node, folded)` | The reader clicked a fold circle. Return `false` to keep the branch as it is. Not called for `setFolded`, `expandAll`, `resetFold`, `revealNode` and `focusNode` |
| `beforeSelectEdge(edge, byUser)` / `onSelectEdge` | A line is about to be highlighted, or the highlight cleared (`edge` is `null`). `false` keeps the current selection |
| `beforeSelectGroup(id, byUser)` / `onSelectGroup` | The same for a group frame (`id` is `null` when clearing). A line and a group are never highlighted together: selecting one clears the other, and the cleared one is reported with `null` too |
| `beforeDetailsShow(node, pinned, byUser)` / `onDetailsShow` | The details popover is about to open. `false` keeps it closed |
| `onDetailsHide(node, pinned)` | The popover closed, including when a redraw closed it |
| `decorateNode(node)` | A node's element is being built, or `refreshDecorations()` was called. Return `{ className, title, badge }` (`HookDecoration`) to add to the node, as in the hook of the same name (see [Reserved names](#reserved-names)), or `null`. It is taken only from the constructor, not by `view.addHooks`; in a diagram drawn by `render`, use the hook |
| `onFoldChange(folded, byUser)` | The fold state changed. `byUser` is `true` for a click on a fold circle, `false` for `setFolded`, `revealNode`, `focusNode`, `expandAll` and `resetFold` (for the search, see [Searching in the diagram](#searching-in-the-diagram)). Not called when `setDocument` resets the fold state, and not called when `setFolded` is given the current state |
| `onTransform(transform, byUser)` | Pan or zoom changed. `byUser` is `true` for drag, wheel and pinch, `false` for `setTransform`, `panBy`, `zoomBy`, `fit` and `focusNode` |
| `onLayout(snapshot)` | A layout pass finished (see [The layout snapshot](#the-layout-snapshot)). Also called from `setDocument` and after images load, so it does not tell you that the reader folded a branch. While other images in the visible nodes are still loading, arrived images that change the size of their node wait to be laid out together: until 150 ms pass without another such image, and for 500 ms at most. The wait ends at once when the last image arrives, or when something needs the new layout (`fit`, `focusNode`, `ensureVisible`, folding, the search) |
| `onNodePointerDown(node, event)` | `pointerdown` on a node box, with any button, before the node's own handlers. Not on a link in a tag. `event.preventDefault()` here stops text selection and the other default actions |
| `onNodeDoubleClick(node, place, event)` | Double click on the node text (`place` `label`), on details shown inside the node (`details`) or in the popover (`popover`). Not on tags. The diagram does not zoom |
| `onTagClick(node, key, place, event)` | Click on one tag, in the node (`node`) or in the popover (`popover`). Only with `interaction: 'edit'`, where each tag is its own element. Not on the link of a value: the click only goes to the URL. A double click calls it twice |
| `onEdgeClick(edge, event)` | Click on a line (its hit band). For a `join` dot and the line that leaves it, `edge` is the first of the lines gathered there. Where several lines are drawn as one, the line on top is taken |
| `onFrameClick(id, event, frame)` / `onFrameDoubleClick(id, event, frame)` | Click / double click on a group frame or its label. `frame` is the index of that frame among the group's frames, in drawing order, from 0 |
| `onCanvasPointerDown(event, target)` | `pointerdown` anywhere but a node box and a fold circle, also when it starts a pan. `target` is `{ kind: 'blank' }`, `{ kind: 'frame', id }` or `{ kind: 'edge', edge }`. For a `join` dot and the line that leaves it, `{ kind: 'edge', edge, aggregate }`: `aggregate` is the key for `selectEdge`, and `edge` the first of the lines gathered there |
| `onCanvasClick(event)` | Click on empty space |
| `onIconSvg(ref)` | `setIconSvg` changed the SVG of a logo, after the diagram redrew the places that use it |

- The callbacks from `onNodePointerDown` down are called only when passed, with either `interaction` (except `onTagClick`, as above). A press that moved more than 4 pixels before release is not a click (`onTagClick`, `onEdgeClick`, `onFrameClick`, `onCanvasClick`).
- Lines and frames take clicks only where they can be clicked: with `interaction: 'view'`, a document with `edgeHighlight: false` has no hit bands on its lines and one with `groupHighlight: false` has no clickable frames, so `onEdgeClick` and `onFrameClick` are not called and a press inside such a frame is `blank`.
- The diagram clears the highlight of a line itself when the line is no longer drawn, because a branch was folded or opened, or because a new document has no such line or another tree shape. It then calls `onSelectEdge` once with `null` and `byUser` `false`, before the `onLayout` and `onFoldChange` of the same operation. `beforeSelectEdge` is not called, since the line cannot be kept. An error thrown by a callback during this report is logged with `console.error`, and the operation goes on. The highlight of a group is cleared and reported in the same way through `onSelectGroup`, but only for a new document: folding does not clear it, and it shows again when the branch is opened.
- When a callback changes the fold state in the middle of another change (for example `setFolded` inside `onLayout`), `onFoldChange` reports only the later change.
- `onFrameClick`, `onFrameDoubleClick` and the highlight of a group go by the frame that was pressed, also when the diagram moved or was redrawn before the release (during a fold animation, for example). A branch inside the frame may fold or open meanwhile. When the frame is gone by the release, or the document was replaced, nothing is called.
- `addHooks` adds callbacks after the constructor's, in the order added. For a `before*` callback, the first `false` cancels and the ones after it are not called.
- `createHookBridge` passes these callbacks from its `viewHooks` option to the view as they are; they are not hook events. `render` has no options for them: add them with `diagram.view.addHooks(...)`.

Several diagrams can live on one page. SVG marker ids are prefixed per instance, so each diagram's arrowheads keep their own colors. Esc closes the details popover and clears the line and group highlight (with `interaction: 'edit'`, it only closes the popover); a diagram takes Esc only when focus is inside its container, or when nothing has focus and the pointer was last over the container, so Esc typed elsewhere on the page or meant for another diagram leaves it alone. While the search bar is open, Esc closes only the search bar.

#### The layout snapshot

`onLayout` receives a `LayoutSnapshot`: the counts `totalNodes`, `visibleNodes` and `excludedEdges`, the time `layoutMs`, and the result in diagram coordinates. `rects` is a `Map` from the id of each visible node to its `Rect`, and `edges` lists the lines between visible nodes (`PlacedEdge[]`):

| Field of `PlacedEdge` | Meaning |
| --- | --- |
| `edge` | What the line connects: `kind` (`tree` or the relation kind), `source` and `target` (node ids) |
| `source`, `target` | The two ends of the drawn line, as `[x, y]`: the first and the last of `points`. Left to right, a line leaves from the right end of the source's underline; a tree line ends at the left end of the target's underline, and a line with an arrowhead ends on the left side of the target, at the middle of the first line of its text. Top to bottom, a line leaves from the middle of the source's underline (the bottom of its fold circle when it has one) and ends at the middle of the target's top edge (4 px above it for a line with an arrowhead) |
| `direction` | `'LR'` or `'TB'`: the direction of the line, which is that of the innermost group that holds both ends. Missing means `'LR'` |
| `points` | The points where the drawn line turns, both ends included, before the corners are rounded. Two points next to each other have the same x or the same y. The points of a line gathered at a `join` dot run from the source, through the dot, to the target. Missing on a line that is not drawn |
| `aggregate` | Set on the lines gathered at a `join` dot. Lines with the same number have the same target and meet at the same dot. When several `join` targets have exactly the same sources, their lines share one dot, and the number still tells the targets apart |

- For the lines gathered at a dot, `direction` is that of the part before the dot. The part after it can have the other direction.
- In a diagram with a `TB` group or `direction: TB`, a line that goes back against its direction, or around the siblings of one of its ends, can use other sides of the nodes.
- Left to right, on a node that shows its details inside (`details.display: always`), every line leaves and enters at the middle of the first line of its text, not at the underline.
- Lines from the same source are drawn over each other up to the point where they part, so several `points` can start with the same stretch. The corners on the screen are rounded with a radius of up to 6. While a branch opens or closes, the lines on the screen follow the moving nodes; the snapshot has the places where they come to rest.

### Building an editing layer on the view

The options, callbacks, methods and markers added for `markdag/editor` (`interaction`, `dragToPan`, the press and click callbacks above, `addHooks`, `setSelection`, `attachOverlay` and the rest) let an application put its own layer over a diagram. A diagram that uses none of them looks and behaves as before: the defaults are `interaction: 'view'` and `dragToPan: 'primary'`, the markers below are not set, and callbacks that are not passed are not called.

| Option (`setOptions`) | Type | Default | Meaning |
| --- | --- | --- | --- |
| `interaction` | `'view' \| 'edit'` | `'view'` | `edit` leaves the meaning of clicks to the layer above. Lines and frames can be clicked whatever `edgeHighlight` and `groupHighlight` say. Clicks on lines, frames and empty space, and Esc, do not change the line and group highlight (only `selectEdge`, `selectGroup` and `selectGroups` do), and Esc only closes the popover. A task changes state only from a click on the state icon at its start, not on its text. A primary-button press on a node box does not pan. Every tag is an element of its own (`.mdag-tag[data-tag-key]`) |
| `dragToPan` | `'primary' \| 'middle' \| 'both'` | `'primary'` | The mouse button that pans by dragging empty space. The wheel, ctrl + wheel and touch drags work with every value. With `middle` and `both`, the browser's middle-click autoscroll is prevented. Changing only `dragToPan` does not lay out again |
| `theme`, `details`, `legend`, `animate` | | | As in the [`render` options](#rendercontainer-markdown-options). `setOptions` changes them in a diagram that is already drawn |

A minimal layer on a diagram drawn by `render`: select a node by pressing it and show a label above it.

```ts
import { init, render } from 'markdag/core';

await init();
const { view } = render(container, markdownText);
view.setOptions({ interaction: 'edit', dragToPan: 'middle' });

const label = document.createElement('div');
label.textContent = 'selected';
let detach: (() => void) | null = null;

const removeHooks = view.addHooks({
    onNodePointerDown: (node, event) => {
        if (event.button !== 0) return;
        view.setSelection([node.id]);
        detach?.();
        detach = view.attachOverlay(label, { target: { node: node.id }, place: ['top', 'bottom'], gap: 12 });
    },
    onCanvasClick: () => {
        view.setSelection([]);
        detach?.();
        detach = null;
    },
});
// Later: removeHooks(), detach?.() and view.setOptions({ interaction: 'view', dragToPan: 'primary' }) go back to the plain diagram
```

#### Overlays

`attachOverlay(element, anchor)` puts `element` in `.mdag-overlays`, a layer over the diagram area that is created on the first call. Presses go through the layer except on its children. `anchor` is `{ target, place, gap?, within? }`:

- `target`: `{ node: id }` (the node box), `{ nodes: ids }` (the rectangle around the visible ones), or `{ group: id, frame? }` (the group's frame, or the rectangle around its visible members when the group has no frame; `frame` picks one of several frames in drawing order, and the first is used when it is missing or gone).
- `place`: `top`, `bottom`, `left`, `right` (outside that side, centered, `gap` away: CSS pixels of the container as in `panBy`, default 8), `top-right` (the element's center on the top-right corner), `label` (over the node text or the frame label, scaled with the zoom: give the element's size in diagram units) or `cover` (over the whole rectangle, not scaled). An array tries each in turn and takes the first that fits in the container (the first when none fits). `{ nodes }` treats `label` as `cover`, and a group without a frame treats it as `top`.
- `within`: a function that returns `{ left, right }` (container coordinates, as for `zoomBy`), called at each placement. `top` and `bottom` are then shifted sideways into that span (an element wider than the span is aligned to its right end), and chosen by whether they fit vertically. Returning `null` leaves the element unshifted.
- While the target is not visible (inside a folded branch, or gone), `element.hidden` is `true`. The returned function detaches the element and restores the `style` values the view wrote. `destroy` detaches everything.

#### Markers

| Marker | When |
| --- | --- |
| `.mdag-node[data-selected]` | `setSelection`. The stylesheet draws an outline around the box in `--markdag-accent`; the text is not restyled |
| `.mdag-node[data-drop-target]` | `setDropTarget`. A dashed outline |
| `.mdag-tag[data-tag-key="<key>"]` | One element per tag in the node's `.mdag-tags` and the popover's `.mdag-popover-tags`. With `interaction: 'edit'`, for every tag. With `view`, only in a diagram with `markdag.tags.direction` `TB`, and there only in a node that has a link or a logo in its tags; the tags of the other nodes are one text, separated by a line break (`TB`) or a space (`LR`). The link of a value is an `<a href>` around the value in all of these cases, also where there is no `.mdag-tag` |
| `.mdag-popover[data-id="<id>"]` | The node whose details popover is open, with any `interaction` |
| `.markdag[data-interaction="edit"]` | `interaction: 'edit'` (not set for `view`) |
| `.markdag[data-drag-to-pan="middle"\|"both"]` | `dragToPan` other than `primary` |
| `.mdag-overlays` | After the first `attachOverlay` |

The types are exported from `markdag` and `markdag/core`: `ViewInteraction`, `DragToPan`, `ViewListeners`, `ViewDocument`, `BranchColor`, `CanvasTarget`, `NodeRectsOptions`, `OverlayAnchor`, `OverlayTarget`, `OverlayPlacement`, `OverlaySpan`, `FitInset`, and the line types `PlacedEdge`, `VisibleEdge` and `RelationKind`.

## Logos

A document names logos in `markdag.icons` (see `icons` in the [writing guide](writing-guide.md)): a `set:name` in the style of Iconify, or the path of an SVG file relative to the document. markdag has no default resolver: it never fetches an icon set and never reads a file. The application supplies the SVG through `resolveIcon`, an option of `render` and of `createHookBridge`:

```ts
type IconResolver = (ref: string) => string | null | Promise<string | null>;
```

- `ref` is the value written in the document (`simple-icons:github`, `./images/our-logo.svg`), after aliases are resolved. Emoji aliases are drawn as characters and never passed.
- A string returned synchronously is in the diagram from the first draw.
- A `Promise` is drawn as the text `:alias:` first. When it resolves, only the places that use that logo are redrawn (node text, details, tags, group frames, legend).
- `null` (returned or resolved), anything that is not a string, or a string that cannot be read as an SVG means the logo is not available: it stays as the text written. Return `null` for a known miss such as a 404: it is still reported as `icon-unresolved` like the other failures below, but the message does not show it as an error.
- A resolver that throws or rejects leaves the logo as text too. The other logos carry on, also when the thrown value cannot be turned into text (the message then says so instead of quoting it).
- Each of these failures is reported once per `ref` as `icon-unresolved` (severity `warning`, no position) through `onDiagnostic`. The message says which kind of failure it was (`null`, not an SVG, or the error). It is not added to `diagnostics` or the return value of `update`. Without `resolveIcon`, no logo is resolved and `icon-unresolved` is never reported.
- Each `ref` is asked once per diagram: several places that use it, `update`, and a redraw after a task click do not ask again, including for a `ref` that failed. Only refs that a new version of the document adds are asked. To show an SVG file that changed, pass its text as `logos` to `update` (see [Drawing the differences](#drawing-the-differences)).

A resolver that takes `set:name` from the Iconify API and reads a relative path from where the document lives:

```ts
import { init, render, type IconResolver } from 'markdag';

const resolveIcon: IconResolver = async (ref) => {
    const url = ref.includes(':')
        ? `https://api.iconify.design/${ref.replace(':', '/')}.svg`
        : new URL(ref, documentUrl);
    const response = await fetch(url);
    return response.ok ? response.text() : null;
};

await init();
render(container, markdown, { resolveIcon, onDiagnostic: (diagnostic) => console.info(diagnostic) });
```

### What markdag does with the SVG

- The SVG is sanitized before it is inserted, whatever it comes from. Only an allowlist of SVG elements and attributes is written back; everything else is dropped (`<script>`, `on*` attributes, `<foreignObject>`, HTML elements, comments), and so is anything that would load from outside: `href` and `xlink:href` are kept only when they start with `#`, `url(...)` only when it points to `#...`, and values with character references or `\` are dropped. A string that cannot be read as an SVG document (one `<svg>` root and nothing after it) stays as text; when it came from `resolveIcon`, it is reported as `icon-unresolved`.
- The SVG is inserted inline, not as an `<img>`, so `currentColor` works. With `color: mono` (the default), the stylesheet paints the logo in the current text color, overriding the `fill` and `stroke` attributes of a multi-colored logo: the text color in the body, the muted color in tags and the legend, and the group's color on a frame. `color` in a `style` attribute is not overridden. With `color: original` the logo keeps its own colors.
- The stored SVG is kept when the document changes (`update`, `setDocument`), so the same `ref` is not resolved again.
- Each place that shows a logo gets its own copy of the SVG, with its `id` attributes renamed and the references to them (`url(#id)`, `href="#id"`) updated inside the copy. The same SVG can appear in many places (body, tags, frames, legend) with gradients and clip paths intact.

### Logos without `render`

An application that connects the steps itself (see [Hooks and rules without `render`](#hooks-and-rules-without-render)) passes the same `resolveIcon` to `createHookBridge`. `bridge.setDocument` asks for the refs the document uses and hands the results to the view; `icon-unresolved` goes to the bridge's `onDiagnostic`:

```ts
const bridge = createHookBridge({ source: () => source, resolveIcon, onDiagnostic: showTransient });
```

A `MarkdagView` used without the bridge does not resolve anything. Call `view.setIconSvg(ref, svg)` with each SVG; it is sanitized the same way, and only the places that use `ref` are redrawn. `null` marks the logo as unavailable (text). The refs a document can use are the `ref` of each non-emoji entry in `model.icons.aliases`, plus a `set:name` written directly as `GroupDef.icon`.

## Hooks

A document can declare callbacks for a few operations, and the application supplies the code. markdag never reads or imports a file: `markdag.hooks.$ref` only names the module, and the application resolves the path, imports it and passes the result as `hookRefs`, keyed by the path exactly as written.

```yaml
---
markdag:
    hooks:
        $ref: ./task-guard.hooks.js
        # Free-form settings, read as ctx.options inside the hooks. markdag does not check them
        options:
            transitive: true
---
```

```ts
const module = await import(new URL('./task-guard.hooks.js', documentUrl).href);
render(container, markdown, { hookRefs: { './task-guard.hooks.js': { ...module } } });
```

Some of what hooks are used for needs no code at all: `markdag.rules` (see the [writing guide](writing-guide.md)) is a small set of built-in rules that run through the same machinery, before the hooks the document declares. Prefer them when they fit, because a document carrying rules works everywhere, including where the application does not load hooks.

A hook is ordinary page code: it can touch the DOM and the network, and it is not sandboxed. Load hooks only for documents you trust. A `$ref` that is missing from `hookRefs` is reported as `hooks-unresolved` and nothing runs, so a document cannot make code run on its own. The severity says whose problem it is: `info` when the application passed no `hookRefs` at all (it does not load hooks), `warning` when it did and this module was missing or could not be read. The application can also pass its own hooks with the `hooks` option, with no declaration in the document; they run after the declared ones, so the application has the last word.

A hook module exports functions under reserved names. A function exported under any other name is reported as `hook-unknown-export` with the closest reserved name as a hint, and `default` exports are not picked up.

```js
/** @type {import('markdag').HookModule['beforeTaskToggle']} */
export function beforeTaskToggle(ctx) {
    if (!ctx.next) return;
    const blockers = ctx.doc.upstream(ctx.node.id).filter((node) => node.task !== null && !node.task.checked);
    if (blockers.length === 0) return;
    ctx.reject(`finish first: ${blockers.map((node) => node.text).join(', ')}`);
    return false;
}
```

`docs/examples/hooks.md` and `docs/examples/task-guard.hooks.js` are a working pair.

The types are exported, so a module can be written in TypeScript: `HookContext<'beforeTaskToggle'>` is the context of one hook, and `HookModule`, `HookNode`, `HookDocument`, `HookApi`, `HookDecoration`, `HookEdge` and `HookGroup` cover the rest.

```ts
import type { HookContext } from 'markdag';

export function beforeTaskToggle(ctx: HookContext<'beforeTaskToggle'>): boolean | void {
    if (ctx.next && ctx.node.tags.every((tag) => tag.key !== 'estimate')) {
        ctx.reject('add #estimate first');
        return false;
    }
}
```

markdag itself never transpiles anything, so a `.ts` module runs only where the code that loads it turns TypeScript into JavaScript: an application bundler, or `npm run check -- --hooks`, which uses Vite's transformer (no type checking; type-only imports are dropped). An application that loads hook files at run time has to bring its own transpiler, or accept `.js` only. Keep a hook module self-contained: `check` loads the file on its own, so a value import of another file cannot be resolved there.

### Reserved names

`before*` runs before the operation and cancels it by returning `false`. Anything else it returns (including `undefined`) lets the operation happen. `on*` runs after; its return value is ignored.

| Hook | When | Extra fields on the context |
| --- | --- | --- |
| `beforeUpdate` | Before `diagram.update(markdown)` replaces the source | `next`, `previous` |
| `beforeTaskToggle` | Before a click on a task rewrites the source, and for each task `toggleTasks` checks (Space in `markdag/editor`), until one is refused. When the document is replaced during the check (by `api.update`, for example), the toggle is cancelled | `node`, `nextState` (the state after the click: `todo`, `doing`, `done` or `canceled`), `next` (`true` when that is `done`), `line` |
| `beforeFold` | Before a click on a fold circle opens or closes a branch. Fold changes made by a method (`setFolded`, `expandAll`, `revealNode`, `focusNode`) do not go through it | `node`, `folded` (the state after the click) |
| `beforeSelectEdge` | Before a line is highlighted, or the highlight is cleared | `edge` (`null` when clearing) |
| `beforeSelectGroup` | Before a group is highlighted, or the highlight is cleared | `group` (`null` when clearing) |
| `beforeDetailsShow` | Before the details popover opens | `node`, `pinned` |
| `onDocument` | After a document was parsed, built and set on the view. Also after every redraw | |
| `onNodeClick` | A click on the node text that was not on a link or on a nested control. When the document is replaced here (by `api.update`, for example), the click does not toggle a task | `node`, `asTaskToggle` |
| `onTaskToggle` | After the source was rewritten and the diagram redrawn | `node`, `nextState`, `next`, `line` |
| `onFoldChange` | After the fold state changed | `folded` (the ids that are now folded) |
| `onSelectEdge` / `onSelectGroup` | After the highlight changed, also when the diagram cleared it because the line or the group is gone | `edge` / `group` (`null` when cleared) |
| `onDetailsShow` / `onDetailsHide` | After the details popover opened or closed | `node`, `pinned` |
| `onTransform` | After pan or zoom changed | `transform` |
| `onLayout` | After a layout pass finished | `layout` (`totalNodes`, `visibleNodes`, `layoutMs`, `excludedEdges`) |
| `onDestroy` | Once, before the diagram is removed: by `diagram.destroy()` or `diagram.view.destroy()`, by another diagram drawn in the same container, or by an error while the diagram was first drawn (see [One diagram per container](#one-diagram-per-container)) | |
| `transformSource` | Before the source is parsed. Return a string to parse and draw that instead | `source` (the text so far) |
| `decorateNode` | While a node's element is built. Return `{ className, title, badge }` to add to it | `node` |

`edge` is `{ kind, from, to, proxied }`: `kind` is `tree` for a tree line and the relation kind otherwise, `from` and `to` are the nodes the line is drawn between, and `proxied` says that a folded branch replaced one of them with the node that stands in for it. `group` is `{ id, label, color, members }`, where `members` are the ids of the nodes in the group, inherited ones included.

`transformSource` and `decorateNode` return a value instead of a verdict. Modules run in order: each `transformSource` receives what the previous one returned, and the decorations are merged (`className` values are appended to each other, `title` and `badge` come from the last hook that returned one). A hook that returns nothing (`undefined` or `null`) changes nothing. Because `decorateNode` runs once per node, a hook that throws or returns something else is reported once per draw and skipped for the remaining nodes of that draw; the next draw tries it again.

The text a `transformSource` hook returns is what gets parsed and drawn; the source the application owns is untouched, and `update` and `onChange` keep working on it. Node lines then refer to the rewritten text, so a click on a task is refused (with a `hook-rejected` diagnostic) when the rewrite moved that line. Adding at the end keeps every existing task clickable.

`decorateNode` runs when a node's element is built, which happens on every document change. Call `ctx.api.refreshDecorations()` when something outside the document changed and the decorations need to be computed again. The `badge` text is rendered as a `span.mdag-badge` inside the node, to the right of the name (after the tags when `markdag.tags.direction` is `LR`), and `className` lands on the `.mdag-node` element so a stylesheet can pick it up.

Hooks are synchronous. A `before*` hook has to answer while the operation waits, so returning a promise does not delay anything; to ask for a confirmation, cancel the operation and call `ctx.api.update(...)` once the answer is in.

### The context

Every hook takes one object, so new fields can be added without breaking existing hooks.

| Field | Meaning |
| --- | --- |
| `event` | The name of the hook, for a function used for several events |
| `byUser` | `true` when a reader's action started it, `false` for a method call |
| `byHook` | `true` when another hook started it through `ctx.api` |
| `options` | `markdag.hooks.options` from the document |
| `reject(message)` | Records why a `before*` hook is cancelling. It ends up in the `hook-rejected` diagnostic |
| `doc` | The document (below) |
| `api` | What a hook can do to the diagram (below) |

`ctx.doc` is a read-only view of the document: `source`, `frontmatter`, `diagnostics`, `node(id)`, `nodes()`, and `upstream(id, options?)` / `downstream(id, options?)`, which follow the lines added by `markdag.relations`. Pass `{ tree: true }` to include the tree parent and children as well, and `{ transitive: true }` to follow the lines as far as they go.

A node is a copy, not the internal one: `id`, `refId`, `text` (the reference text, empty for a node without a name), `depth`, `parent`, `children`, `groups` (inherited ones included), `tags`, `task` (`{ checked, state, line }` or `null`), `milestone`, `lines`, and `folded` / `visible`, which are read at the moment you look at them. The node HTML is not exposed.

`ctx.api` has `focusNode(id, scale?)`, `revealNode(id)`, `setFolded(ids)`, `getFolded()`, `fit()`, `getTransform()`, `setTransform(transform)` and `update(markdown)`. `setFolded` and the rest do not go through `beforeFold`, so a hook that blocks folding can still fold the diagram itself. A change started this way does not run the `before*` hooks again, and the `on*` hooks it triggers get `byHook: true`. Nesting deeper than four levels is dropped with a `hook-failed` diagnostic. Inside `transformSource`, `update` throws when differences are involved (see [Drawing the differences](#drawing-the-differences)).

Modules run in the order they are declared, the application's own hooks last. A `before*` hook that returns `false` ends the round: the hooks after it are not called. A hook that throws is skipped, with a `hook-failed` diagnostic and a call to `onHookError`; the other hooks and the diagram carry on. These diagnostics arrive through `onDiagnostic` because they happen while the reader works, not when the document is rendered; the ones about the declaration itself (`hooks-unresolved`, `hook-unknown-export`, `hook-invalid-export`) are part of `diagnostics`.

## Standalone HTML

`markdag/standalone` turns a diagram into one HTML file that opens on its own (from `file://`, as an attachment, on a static host), with folding, pan, zoom, the legend, the task marks, the details popover and the search still working. The core runtime (`dist/markdag.core.iife.js`, with `markdag.wasm` embedded) and the stylesheet are baked into the module at build time, so the caller's bundler needs no special handling, and the page loads nothing from outside: whatever should be visible has to be inside what you pass.

```ts
import { buildStandaloneHtml, init } from 'markdag/standalone';

await init(); // this entry has its own init, separate from the one in markdag
const html = buildStandaloneHtml({
    title: 'Release plan',
    parsed, // the parseDocument result, with image URLs already rewritten to data: URIs
    types, // the same object you pass to buildModel or render
    view: { theme: 'dark' },
    state: { folded: diagram.view.getFolded() },
    css: ['.markdag.markdag-dark { --markdag-bg: #101418; }'],
});
```

`buildStandaloneHtml` builds a string and does not touch the DOM, so it runs in Node as well, and so does `parseDocument`, which produces `parsed` (after the `init` of its own entry). Options:

| Option | Meaning |
| --- | --- |
| `parsed` | A `ParsedDocument`. Rewrite the image URLs in `nodes[].html` (and `details`) before passing it: the page cannot reach relative paths |
| `source` | The Markdown text. With `parsed`, it only positions diagnostics. Without `parsed`, the page parses it when opened. Required with `diffFrom` |
| `diffFrom` | An earlier version (`string` or `DiffInput`): the page shows what changed since. See [Differences in standalone HTML](#differences-in-standalone-html) |
| `types` | The resolved `markdag.types.$ref` files, keyed by the path as written. Plain objects, embedded as JSON |
| `hookScripts` | The source text of the modules named by `markdag.hooks.$ref`, keyed by the path as written. They are loaded as modules when the page opens (through a blob URL), so each has to be self-contained JavaScript. Omit it and no hooks are loaded (`markdag.rules` still work). Hooks run unsandboxed in the reader's browser: include them only for trusted documents |
| `iconAliases` | The resolved `markdag.icons.$ref` files, keyed by the path as written. The same object you pass as `icons` to `buildModel` or `render` |
| `icons` | The resolved logos: `ref` (`set:name` or relative path, as written) to SVG string. See [Logos in standalone HTML](#logos-in-standalone-html) |
| `view` | `theme`, `details`, `legend`, `animate`, `search`, as in the `render` options |
| `state` | `folded`: the ids from `view.getFolded()`, applied over the document's initial fold state. `transform`: `{ x, y, k }`; when omitted the page fits the whole diagram, which is the sensible default because the transform depends on the container size |
| `tasks` | `readonly` (default): a click on a task changes nothing. `scratch`: a click moves the task along `markdag.tasks.cycle` inside the page only, by swapping the state and the mark on the parsed document (`ParsedDocument.taskIcons`); `markdag.rules` and the hooks still decide first. Nothing is saved: reopening the file shows the exported state |
| `title` | The page title. `markdag` by default |
| `lang` | The `lang` attribute of `<html>`. None by default |
| `containerClass` | Extra classes on the container, next to `markdag`, so that a stylesheet can target `.markdag.my-app` |
| `css` | Stylesheets added after markdag's own: color variables, `@font-face` with data: URIs, the CSS of math or code highlighting |
| `head` | HTML added at the end of `<head>`, as it is |
| `runtime` | `script` and `style` replace the baked-in runtime and stylesheet |

What the page does:

- The container fills the viewport (`body` has no margin, the container is `100vh`). Colors come from the stylesheet and `css`.
- Tasks are read-only by default, because there is nowhere to save a rewritten source: a click changes nothing and the cursor stays default. With `tasks: 'scratch'` a click moves the mark inside the page. The container carries the mode as `data-tasks`.
- `styleUrls` of the parsed document are ignored: the page links no external stylesheet. Put what the document needs (KaTeX, Prism) into `css`.
- When the page opens, it awaits `markdag.init()` (the embedded module) and then draws. If that fails, the reason is shown in the container and logged with `console.error`.
- Diagnostics go to the developer console (`console.warn`), and the diagram handle is `window.markdagStandalone`.
- Size: the core runtime is about 8.1 MB (3.0 MB gzipped), almost all of it the embedded `markdag.wasm` in base64, and the stylesheet 70 KB, plus the embedded data. `docs/examples/notation.md` exports to 8.2 MB (3.0 MB gzipped).

The page calls `mountStandalone(container, data)`, exported from `markdag` and `markdag/core`. `data` is the same object minus the page options (the `StandaloneData` type), with the compared result `diff` instead of `diffFrom`. It resolves to `{ view, diagnostics, destroy }`; `destroy()` works as for [`render`](#one-diagram-per-container). It does not call `init`: await `init` first. Like `MarkdagView`, it does not add the stylesheet: the exported page embeds it, and an application that calls `mountStandalone` itself (to preview exactly what the exported page will show) loads `markdag/style.css`. Given only `source`, both entries parse it.

The types are exported: `StandaloneOptions`, `StandaloneData`, `StandaloneState`, `StandaloneViewOptions`, `StandaloneRuntime` from `markdag/standalone`, and `StandaloneData`, `StandaloneDiagram` from the two entries.

### Logos in standalone HTML

The page has no `resolveIcon` and does not go to the network. Resolve the logos before exporting and pass them as `icons`, a plain table from `ref` to SVG; pass the `markdag.icons.$ref` files as `iconAliases`:

```ts
const refs = new Set<string>();
for (const def of model.icons.aliases.values()) if (def.kind !== 'emoji') refs.add(def.ref);
for (const group of model.groups) if (group.icon?.includes(':')) refs.add(group.icon);

const icons: Record<string, string> = {};
for (const ref of refs) {
    const svg = await Promise.resolve(resolveIcon(ref)).catch(() => null);
    if (svg !== null) icons[ref] = svg;
}
const html = buildStandaloneHtml({ parsed, iconAliases, icons });
```

- `buildStandaloneHtml` sanitizes each SVG before embedding it (see [What markdag does with the SVG](#what-markdag-does-with-the-svg)) and leaves out strings that are not an SVG. The page sanitizes again when it inserts them.
- When the page opens, `icons` becomes a synchronous resolver, so the logos are there from the first draw. A `ref` that is not in the table stays as text and is reported as `icon-unresolved` (warning, no position) in the page's diagnostics, which are logged with `console.warn` and are in `window.markdagStandalone.diagnostics`. `mountStandalone` does the same with `data.icons` and `data.iconAliases`, and adds these diagnostics to the `diagnostics` it returns. Without `icons`, the page resolves nothing and reports nothing.
- Without `icons` and `iconAliases`, the embedded data has no extra fields: the page is the same as one exported without logos.
- The CLI's `markdag html` reads `markdag.icons.$ref` itself and embeds only the logos given as relative `.svg` paths that the document uses, read relative to the document. `set:name` logos stay as text in its output (reported as `icon-unresolved` when the page opens, if at least one SVG file was embedded). A file it cannot read is reported on stderr, and the exit code stays 0. It embeds the file as read; the page sanitizes it when it opens.

### Differences in standalone HTML

With `diffFrom`, the two versions are compared when the page is built, and the page opens with the differences drawn as in [Drawing the differences](#drawing-the-differences):

```ts
const html = buildStandaloneHtml({ source, types, iconAliases, icons, diffFrom: { source: earlierSource, types, icons: iconAliases, logos: icons } });
```

- `source` is required, because the text is what is compared. When you pass `parsed` too, only the image URLs may differ from what `parseDocument(source)` returns; any other change (an attribute added to the links, for example) throws `MarkdagError` (`code` `invalid-input`) that names the node. Outside a browser, where the HTML is compared as text, an `html` or `details` that contains `<![CDATA[` has to keep its image URLs as well. Without `parsed`, the document is parsed when the page is built.
- In `diffFrom`, `icons` are the `markdag.icons.$ref` files and `logos` the SVG text by relative path, as in [The input](#the-input). The `set:name` logos of nodes that are gone are looked up in the `icons` option, so resolve those of the earlier document too. The images of the earlier version keep the URLs written in it.
- Both versions are compared as written: `transformSource` hooks are not applied to them, nor to the later version when the page opens.
- The page has no button that marks the differences as read. After the page has drawn, a script of yours in `head` can call `window.markdagStandalone.view.clearDiff()`. With `tasks: 'scratch'`, a click on a task keeps the differences as they were when the page was built.
- `mountStandalone` takes the result as `data.diff`: `{ result, base }`, with the `DocumentDiff` and the earlier `{ parsed, types, iconAliases, icons }`. It needs `data.parsed`.
- From the command line, `markdag diff <base> <next> --html <file>` writes the same page (see [validation.md](validation.md#comparing-two-documents)).

## Diagnostics without rendering

```ts
import { checkFrontmatter, formatDiagnostics, init } from 'markdag';
import { parse } from 'yaml';

await init();
const diagnostics = checkFrontmatter(parse(frontmatterText) ?? {}, wholeMarkdownText);
console.log(formatDiagnostics(diagnostics));
```

`checkFrontmatter` checks the shape of the frontmatter only: unknown keys, wrong types and values, the form of relation expressions. Resolving references and detecting cycles needs the node tree: use `parseDocument` + `buildModel` (see the Node example in [Initialize](#initialize)), which need no DOM either. `npm run check` does that from the command line; see [validation.md](validation.md).

`formatDiagnostics` turns diagnostics into text, one per line with the position and an indented hint.
