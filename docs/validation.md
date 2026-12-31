# Validating a markdag document

Check every document with the `check` command, run from the root of this repository. It runs in Node: it loads the built library (`dist/markdag.js` and `dist/markdag.wasm`), parses the document, builds the model and prints the diagnostics. No browser is needed.

Setup, once:

```sh
npm install
npm run build
```

`npm run build` also compiles the Rust crates, so it needs a Rust toolchain with the `wasm32-unknown-unknown` target. Run it again whenever the code under `src/` or `crates/` changes.

```sh
npm run check -- path/to/document.md
```

The exit code is 1 when there is at least one `error`, 0 otherwise, and 2 when the file or the build is missing. A document with no problems prints `no diagnostics`.

The check covers YAML syntax, unknown keys, wrong types and values, the shape of relation expressions, reference resolution, cycles and duplicates, a `direction` that has no effect, the values of the tags in the body when `markdag.tags.keys` is defined, and body notation that is not drawn as written (`nesting-too-deep`, `html-heading-ignored`, `block-on-first-line`, `mark-not-applied`). Files referenced by `markdag.types.$ref` are read relative to the document. It does not lay out or draw the diagram, since that needs a browser, so an error raised while drawing is not caught here.

Modules referenced by `markdag.hooks.$ref` are **not** loaded unless you pass `--hooks`, since checking a document would otherwise run the code it points at. Without the flag, each of them is reported as `hooks-unresolved` with severity `info` (the check does not load hooks); with the flag, a module that cannot be loaded is a `warning`.

```sh
npm run check -- --hooks path/to/document.md
```

The modules are imported in Node. A module written in TypeScript is transpiled with Vite's transformer before it is loaded; it is not type-checked, and type-only imports are dropped. When a module cannot be read, transpiled or imported, the reason is printed on stderr and the library reports `hooks-unresolved`.

To check a document from your own Node code, call `await init()`, then `parseDocument` and `buildModel` (see [usage.md](usage.md)). `checkFrontmatter` checks only the shape of the frontmatter. It cannot resolve references: `Desing --> Build` passes it, because resolving a name needs the node tree.

## The `markdag` command

The same check is also available as a native command, built from the Rust crate `crates/markdag-cli`. It calls the Rust core directly, without Node or WebAssembly, and prints the same lines as `npm run check` without `--hooks`. Build it from the root of this repository:

```sh
npm install
npm run build:cli
```

`npm run build:cli` runs `npm run build` and then `cargo build -p markdag-cli --release`. The order matters: the binary embeds `dist/markdag.core.iife.js` and `dist/style.css` for the `html` command, and `cargo build` stops with a message asking for `npm run build` when they are missing. The binary is `target/release/markdag`.

```sh
target/release/markdag check path/to/document.md
```

The exit code is 0 when there is no `error` (warnings and infos are allowed), 1 when there is at least one `error`, and 2 when the file cannot be read or the arguments are wrong. The output is the same as described in [Reading the output](#reading-the-output), and a document with no problems prints `no diagnostics`.

Files referenced by `markdag.types.$ref` are read relative to the document, not to the working directory. Modules referenced by `markdag.hooks.$ref` are never loaded (there is no `--hooks` flag), so each of them is reported as `hooks-unresolved` with severity `info`.

Files referenced by `markdag.icons.$ref` are read relative to the document too, by both `npm run check` and `markdag check`. Neither command resolves the logos themselves (`set:name` or SVG files), so a missing logo file is not reported.

Three more commands use the same parsing. `markdag diff` is described in [Comparing two documents](#comparing-two-documents); the other two are:

- `markdag parse <file> --json` prints the result as one line of JSON, `{ "parsed": ..., "model": ... }`. `parsed` has the shape returned by `parseDocument`. `model` is the data returned by `buildModel`, except that `groupsOf` and `tagsOf` are arrays of `[nodeId, value]` pairs (a `Map` in JavaScript) and `hooks` is `{ declared, options, rules }` without functions. The diagnostics are in `model.diagnostics`. The exit code is 0, or 2 when the file cannot be read.
- `markdag html <file> -o out.html` writes the same standalone page as `buildStandaloneHtml` (see [usage.md](usage.md#standalone-html)). Without `-o`, the page goes to stdout. JavaScript modules in `markdag.hooks.$ref` are read relative to the document and embedded as source, and they run in the browser that opens the page. Modules written in TypeScript (`.ts`, `.tsx`, `.mts`, `.cts`) and files that cannot be read are not embedded: a note is printed on stderr, and the page reports them as `hooks-unresolved`. The exit code is 2 when the document cannot be read or the page cannot be written.

## Comparing two documents

`markdag diff <base> <next>` compares an earlier and a later version of a document and prints what changed in the diagram and its settings. With this `before.md`:

````markdown
---
markdag:
    relations:
        depends:
            - Design --> Build
---
# Release

## Design

- [ ] Draw the screens
- [ ] Pick the colors

## Build

- [ ] Login form #owner:alice
- [ ] Test on a phone
````

and this `after.md`:

````markdown
---
markdag:
    relations:
        depends:
            - Design --> Build
            - Draw the screens --> Login form
---
# Release

## Design

- [x] Draw the screens

## Build

- [/] Login form #owner:bob
- [ ] Error messages
- [ ] Test on a phone and a tablet
````

the command prints:

```sh
target/release/markdag diff before.md after.md
```

```
追加 1 / 削除 1 / 変更 3 / 移動 0 / 線 +1 -0 / frontmatter 1
表示中の差分 5 件 / 隠れている差分 0 件
変更 #3 Draw the screens (12 行目)
    タスク: todo → done
変更 #5 (旧 #6) Login form (16 行目)
    タスク: todo → doing
    タグ: #owner:{+bob+}[-alice-]
追加 #6 Error messages (17 行目)
変更 #7 Test on a phone and a tablet (18 行目)
    名前: Test on a phone{+ and a tablet+}
削除 (旧 #4) Pick the colors (前の 12 行目)
線 + 「Draw the screens」 → 「Login form」 (depends)
frontmatter markdag.relations.depends[1]: なし → "Draw the screens --> Login form"
```

The labels are in Japanese:

- The first line has the counts: 追加 (added), 削除 (removed), 変更 (changed) and 移動 (moved) nodes, 線 (relation lines, only the added and removed ones) and the frontmatter values that differ. The second line says how many of the changed nodes are in sight in the first view of the later document (表示中), and how many are not (隠れている): nodes in a folded branch, and nodes whose only changes are in details or tags that are not shown, or are never drawn (such as `$id` and the fold mark). `閉じた枝の中` lines count, out of the hidden ones, those in folded branches.
- `#5 (旧 #6)` is the node's number in the later document, and its number in the earlier one when that is different. `16 行目` is the line in the later source; `前の 12 行目` is the line in the earlier source, for a removed node.
- The indented lines say what changed: 名前 (name), 中身 (the lines below the name), 詳細 (details), タスク (task state), タグ (tags), タグのリンク (links in tags whose target or title differs, with the URL before and after), グループ (groups), 場所 (the place, for a moved node) and so on. Text that moved from the name to the lines below it, or back, is in both 名前 and 中身. 中身 can say that only line or paragraph breaks differ (改行や段落の切れ目だけが違う); when something else in it changed too, the breaks are not mentioned. In a place, `先頭` is the start and `「a」の後ろ` is right after `a`. When both places read the same, `(2 番目のリスト)` is added: the second of the lists directly under the same parent. `{+...+}` is text that was added, `[-...-]` text that was removed. A line that starts with `-` or `+` is the whole line as it was before or as it is now: a line of the details, a table row whose text moved to another column, a table row without text (空の行), or a code block without lines (空のコードブロック). `…` on a line of its own stands for unchanged lines between two changed ones. In a table row, ` | ` separates the cells, and a `|` inside a cell is written `\|`. 飾り and 詳細の飾り show the HTML before and after when the text is the same and only the decoration or the target of a link differs.
- `線 +` and `線 -` are relation lines that were added and removed. `線の種類` is a line between the same two nodes whose kind changed (`線の種類 「a」 → 「b」: depends → chain`); it is not in the counts of the first line, which can read `線 +0 -0` above it. When other nodes of the same document have the same name as an end of the line, that end is written with the names above it, as many as it takes to tell them apart, and its number: `線 + 「Today / Check」(#3) → 「Release」 (depends)`. Removed lines use the names and numbers of the earlier document (`(旧 #3)`), the others those of the later one. `frontmatter` is one value by its path (`なし` = "none"; `.nan`, `.inf` and `-.inf` are written as in YAML, while `--json` has `null` for them), and `診断 +` and `診断 -` are diagnostics that appeared and that were resolved.
- `差分はありません` means that nothing changed. When the source text differs without a difference in the diagram or its settings (blank lines, or the same items split into other lists, for example), the same line says so in parentheses.
- A last line that starts with `大きいので` means that the documents were too large to compare everything finely: a node that was moved or changed can appear as removed and added.

Nodes are paired by `$id` first, then by name, then by how similar their text is, so a renamed or moved node is one entry. A node whose new name is not similar to the earlier one (`Login` renamed to `Authentication`, for example), or that was changed a lot while it moved, can be two entries, 削除 and 追加, also in a small document. To be sure that a node is paired, give it the same `$id` in both versions. The files in `markdag.types.$ref` and `markdag.icons.$ref`, and the SVG files of logos written as relative paths, are read relative to each document. A change in their contents is reported too; an SVG file that cannot be read is noted on stderr and not compared.

One of the two can be `-` for the standard input, for example to compare with the committed version. Its relative paths are then read from the directory of the other document:

```sh
git show HEAD:docs/plan.md | target/release/markdag diff - docs/plan.md
```

`--json` prints one line of JSON instead, `{ "diff": ..., "visible": ... }`: `diff` is what `diffDocuments` returns, and `visible` is what `visibleDiff` returns for the first view of the later document (see [usage.md](usage.md#comparing-two-documents)).

`--html <file>` writes the diagram of the later document with the differences drawn on it, as one HTML file that opens on its own, and prints nothing on stdout:

```sh
target/release/markdag diff before.md after.md --html changes.html
```

What the page shows is described in [usage.md](usage.md#drawing-the-differences). It is the page of `markdag html` for the later document: hooks and logos are embedded in the same way, with the same notes on stderr, and the logos given as relative paths are embedded for both documents. The two documents are compared as written, before any `transformSource` hook. `--html` cannot be used together with `--json`.

`diff` is not a check. The exit code is 0 whether or not there are differences, also when a document has errors, and 2 when a document cannot be read, the HTML file cannot be written or the arguments are wrong.

## Reading the output

One diagnostic per line, followed by an indented hint when there is one.

```
<severity> <code> <line>:<column> <message>
    <hint>
```

```
warning option-unknown 10:5 markdag のキー「detail」は使えません (relations, groups, edgeHighlight, groupHighlight ほか)
    もしかして「details」
error ref-ambiguous 6:11 「Test --> Release」: 「Test」に一致するノードが 2 個あります (Test、Test)
    親のノードを付けて「親/子」と書くか、指したいノードの行末に $id を付けると 1 つに絞れます
```

- `severity` is `error`, `warning` or `info`. An error means that part of the frontmatter was skipped. The diagram is still drawn from the rest.
- `line:column` is the position in the source file, 1-based, counted in characters. Positions are given for the frontmatter, for the tags in the body (`#key:value` at the end of a node line), and for the body notation that is not drawn.
- The message and the hint are in Japanese. The hint says how to fix the problem, and often names the closest valid key or node (`もしかして「details」` = "did you mean `details`"). Fix the document from the hint rather than from the code alone.
- `info not-extracted` means the frontmatter has no `markdag` key, so groups, tags, `$id`, details and milestones were not extracted. It also appears after a `yaml-syntax` error, because a frontmatter that fails to parse is ignored as a whole.
- Aim for no diagnostics. `ref-prefix` is a `warning`: the reference is only the start of a node's name, so nothing was drawn for it. Write the full name from the hint.

## Diagnostic codes

| Code | Severity | Layer | Meaning |
| --- | --- | --- | --- |
| `yaml-syntax` | error | YAML | The frontmatter is not valid YAML, or its collections nest deeper than 100 levels (入れ子が深すぎます). All of it is ignored. Only the first syntax error is reported |
| `option-unknown` | warning | Shape and type | Unknown key under `markdag`, or a top-level key that looks like a typo of a known key |
| `option-misplaced` | warning | Shape and type | A key written at the wrong level: `relations`, `groups`, `branches` or `initialExpandLevel` outside `markdag` (the top-level `relations` and `groups` are the form used up to 0.2.0), or `fork` directly under `markdag`. It is ignored |
| `option-invalid` | warning | Shape and type | Wrong type or value under `markdag` (for example `initialExpandLevel: "2"`, which is not an integer). Also a `markdag.branches` item that is not a single node or repeats a node, a `markdag.rules.taskToggle.readonlyGroups` name that is on no node, and a `markdag.tasks.cycle` with fewer than two marks. Also a `markdag.direction` other than `LR` and `TB` (`tb`, `BT`); it is ignored, and the diagram goes from left to right. Also a `markdag.icons.color` or an alias's `color` other than `mono` and `original` (for `markdag.icons.color: simple-icons:github`, the hint says that `color` cannot be an alias). An alias with such a `color` is not defined, so a `:alias:` that uses it is `icon-unknown` (inside a `markdag.icons.$ref` file the same `color` is `icon-invalid`) |
| `relation-unknown-key` | warning | Shape and type | A key under `markdag.relations` other than `fork`, `join`, `chain`, `depends` |
| `relation-not-string` | error | Shape and type | A relation expression that YAML did not read as a string (usually `: ` inside it) |
| `relation-syntax` | error | Shape and type | No ` --> ` with spaces around it, an empty term, `(X)` combined with `/*`, or a term that opens a `"` and does not close it |
| `group-invalid` | warning | Shape and type | Wrong type or value under `markdag.groups` (unquoted color, `boundary: yes`, a `direction` other than `LR` and `TB`), or `(X)` in `members`. A group with such a `direction` takes the direction from outside |
| `type-invalid` | warning | Shape and type, Types | Wrong type or value under `markdag.types` or `markdag.tags.keys`; a constraint that does not fit the base type; `enum` without `values`; a `pattern` that is not a valid regular expression |
| `type-unknown` | warning | Types | `type` names neither a built-in type nor an entry of `markdag.types` |
| `type-cycle` | warning | Types | A type whose `type` chain comes back to itself |
| `type-reserved` | warning | Types | An entry of `markdag.types` with the name of a built-in type. It is ignored |
| `types-unresolved` | warning | Types | A file in `markdag.types.$ref` could not be read (or was not passed to `buildModel`). Keys that refer to a named type are not checked |
| `tag-type` | `lint` | Tags | A tag value does not fit the type of its key (wrong form, out of range, not one of `values`, an unknown or duplicated `$id` for `nodeId`) |
| `tag-missing-value` | `lint` | Tags | `#key` with no value on a key whose type is not `boolean` |
| `tag-multiple` | `lint` | Tags | Several values on a key without `multiple: true` |
| `tag-unique` | `lint` | Tags | The same value on several nodes for a key with `unique: true`. Reported on each of them |
| `tag-unknown-key` | `lint` | Tags | A key that is not in `markdag.tags.keys`, when `unknownKey: deny` |
| `hooks-unresolved` | info / warning | Hooks | A module in `markdag.hooks.$ref` was not passed to `render`, so its hooks do not run. `info` when the application does not load hooks at all (no `hookRefs`; `npm run check` without `--hooks`), `warning` when it does and this module was missing or unreadable |
| `hook-unknown-export` | warning | Hooks | A hook module exports a function under a name that is not reserved, or a `default` export. It is not called |
| `hook-invalid-export` | warning | Hooks | A reserved name is exported as something other than a function |
| `hook-failed` | warning | Hooks | A hook threw or returned a value of the wrong kind, or hooks nested deeper than four levels. Raised while the reader works, so it arrives through `onDiagnostic`. For `decorateNode`, once per draw: the failing hook is skipped for the remaining nodes |
| `hook-rejected` | info | Hooks | A `before*` hook, or a rule in `markdag.rules`, cancelled an operation. Also through `onDiagnostic` |
| `icon-invalid` | warning | Shape and type, Icons | An alias in `markdag.icons` whose name is not ASCII lowercase (`GitHub`) or is reserved (`$ref` and `color` inside a `markdag.icons.$ref` file), or whose value is not a `set:name`, a relative path ending in `.svg`, one emoji or `{ ref, color }` (a `.png`, a URL, an absolute path, a bare word, two emoji, an object without `ref`). The alias is not defined. An empty value (`""`, `{ ref: "" }`) is reported once. Also a `markdag.tags.keys.<key>.icons` or `icon` that is not an alias name (a `set:name`, the shorthand `icons: values`), and a `markdag.groups.<name>.icon` that is an SVG path or an emoji written directly (an alias whose value is an emoji is fine); these are not used. On an `enum` key, a left side of `icons` that is not in `values` is reported and kept |
| `icon-unknown` | warning | Icons | A `:alias:` in the body, or an alias in `markdag.tags.keys.<key>.icons`, `icon` or `markdag.groups.<name>.icon`, that is not in `markdag.icons`. The mark stays as the text written. The hint gives the closest alias, or says to write `\:alias:` to keep the text. Nothing is reported while a file in `markdag.icons.$ref` is unresolved |
| `icons-unresolved` | warning | Icons | A file in `markdag.icons.$ref` could not be read (or was not passed as `icons` to `buildModel` or `render`). Its aliases are not defined |
| `icon-unresolved` | warning | Icons | The application's `resolveIcon` failed for a logo: it returned `null` (or something that is not a string), returned a string that cannot be read as an SVG, threw or rejected. The logo stays as the text `:alias:`. Reported once per `ref`, and the message says which failure it was. Raised while drawing, so it arrives only through `onDiagnostic`, without a position. Without `resolveIcon` it is never reported. A standalone page reports a `ref` that is not in its embedded `icons` the same way, in its diagnostics. `check` does not resolve logos, so it never reports this |
| `ref-not-found` | error (warning in `groups` and `branches`) | References | No node has exactly this name, and no name starts with it. The hint gives the closest name, or explains that the text is inside a node without a name (a list item whose first line is empty with a block below it, or a table or code block directly under a heading) |
| `ref-ambiguous` | error (warning in `groups` and `branches`) | References | Two or more nodes match the reference, or the same `$id` is on several nodes |
| `ref-prefix` | warning | References | No node has exactly this name, but one or more names start with it. The reference is not resolved (no line, membership or branch start is added); the hint lists those nodes |
| `selector-empty` | error | References | `X/*` where `X` has no children |
| `self-loop` | error | Graph | A line from a node to itself |
| `cycle` | error | Graph | The line would close a cycle. It is not added |
| `duplicate-edge` | warning | Graph | The same line already exists, as a tree line or an earlier relation |
| `shape-mismatch` | warning | Graph | The expression does not have the shape its key expects (see `relations` in the writing guide) |
| `direction-unused` | warning | Graph | A `direction` that has no effect on the layout. The message says which of the three cases it is: the group shares only some of its members with another group, so it cannot be laid out as one block; another group has the same members and its own `direction`, and is the inner of the two; or, for `markdag.direction`, a group with another direction contains the root. When the group is drawn as several blocks and only some of them are affected, the message says so (一部のまとまりでは使われません): keep the `direction`, since the other blocks use it. A `direction` in a group without `boundary: true` has an effect, and is not reported |
| `not-extracted` | info | Body | The frontmatter has no `markdag` key, so tags and `$id` are not extracted. The document is drawn as a tree of its headings and list items, with the marks left in the node text |
| `html-heading-ignored` | info | Body | A raw HTML block at the level of headings and list items contains a heading (`<h2>` and so on). The block is not drawn; write the heading as Markdown (`## Heading`) |
| `block-on-first-line` | warning | Body | The first line of a list item starts a block (a table row, a fence, an HTML block, a blockquote, a heading, a thematic break, or text 5 or more spaces after the marker, which Markdown reads as code). The first line is shown as the text written, and the lines below are read on their own. Write the block from the second line on, under a label on the first line or an empty first line. A nested list marker (`- 1. Design`) is not reported: it is read as an item in an item |
| `mark-not-applied` | warning | Body | Marks (`%name`, `#key`, `$id`) or a fold comment on the line of a list item that is not drawn: an item that holds only a nested list (`- %ui`, with the list from the next line), or an item without text that is the only child. They have no effect, and are not passed on to the nested items. Reported once for each line, at the marks. Write them at the end of the line of an item or a heading that is drawn (see "What becomes a node" in the [writing guide](writing-guide.md)) |
| `nesting-too-deep` | error | Body | Markdown nested deeper than 500 levels (lists, blockquotes, emphasis and other inline containers). The part below that depth is not drawn. Points at the first node that is too deep. List markers written side by side on one line do not reach this: from the 100th marker of a line on, they are read as text |
| `not-supported` | warning | Graph | `(X)` is not supported yet and is treated as `X` |

The reference errors are reported as warnings when they come from `markdag.groups.*.members` or `markdag.branches` instead of `markdag.relations`.

The `Tags` rows take their severity from `markdag.tags.lint` (`warning` by default, or `error`). An `error` there only changes the severity and the exit code: the tag stays as written and the diagram is drawn.

Errors in the input of the layout (a node size or a spacing that is NaN, infinite, or 1e300 or more in absolute value) are not diagnostics: the layout throws `MarkdagError` with `code` `layout-error` (see [usage.md](usage.md)). `check` does not lay out, so it does not report them.
