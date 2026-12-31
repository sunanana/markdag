# Writing a markdag document

A markdag document is a Markdown outline of headings and list items plus a YAML frontmatter. The outline is the tree. The frontmatter has one key, `markdag`, that holds lines between nodes (`relations`), groups of nodes (`groups`), tag keys (`tags`), and display options.

markdag is a prototype (0.x). The notation may change until v1. Everything on this page was checked against the current implementation.

Complete documents are in [examples/](examples/). Their node names and comments are in Japanese.

## 1. A working document

This document uses every notation that works today and produces no diagnostics.

```markdown
---
title: Feature release
markdag:
    relations:
        fork:
            - $req --> Design/*
        join:
            - Frontend/Test & Backend/Test --> Verify
        chain:
            - Design --> Build --> Verify --> $release
        depends:
            - Signup API --> Signup form
    groups:
        design:
            label: Design team
            color: "#3B7DD8"
            boundary: true
        qa:
            label: QA
            color: "#E0A100"
            members:
                - Verify/**
    details:
        display: hover
    branches:
        - Requirements
        - Design
        - Build
        - Verify
        - Release
---

# Feature release

## Requirements $req

## Design %design
> Screens and APIs are designed together.

### Screen design
### API design

## Build
### Frontend
- [x] List screen
- [ ] Signup form #owner:alice #priority:high
    > Posts to the signup API. Show input errors right under each field.
- [ ] Test %qa
### Backend
- [x] Search API #owner:bob #"api.version":2
- [ ] Signup API #owner:alice,bob #urgent
- [ ] Test %qa

## Verify
- [ ] Integration test
- [ ] Acceptance test

## **Release** $release
```

## 2. The frontmatter turns the notation on

Groups, tags, `$id`, details and milestones are extracted only when the frontmatter has the key `markdag`. A document whose frontmatter has only `title` (or no frontmatter) is drawn as a plain tree of its headings and list items, and `%group`, `#tag` and `$id` stay in the node as plain text. A `markdag:` key with no value is enough to turn extraction on, and it is not reported as a wrong type. The first-line rule of section 3 (only text and inline Markdown on the first line) also applies only then: without the key, the first line is read as ordinary Markdown, so raw HTML on it is interpreted and a block that starts on it (a heading, a blockquote) is read as a block.

The frontmatter must start on the first line of the file with `---` and end with a line that is only `---`. A byte order mark (U+FEFF) at the start of the file is skipped: the frontmatter and the first line after it are read as usual.

## 3. Notation in the body

Nodes are headings and list items, and the tables, code blocks and images written directly under a heading (see "What becomes a node" below). The first line of a node (the heading text, or the first line of a list item) is its name: `markdag.relations`, `markdag.groups.*.members` and `markdag.branches` refer to it, matched exactly. The first line holds only text and inline Markdown that ends on that line (emphasis, strikethrough, `` `code` ``, links, `$math$`). Raw HTML on the first line is not interpreted: it is shown as the characters written. Blocks (tables, fenced code, HTML blocks, blockquotes, headings) start on the second line or later (see "The first line of a node" in section 6).

| Notation | Where | Meaning |
| --- | --- | --- |
| `%name` | End of the first line of a heading or list item | Puts the node and all its descendants in group `name` |
| `#key:value`, `#key` | End of the first line of a heading or list item | A tag on this node only: a key with a value, several values (`#key:a,b`), a value with spaces (`#key:"a b"`), a link (`#key:[text](URL)`, see "Links in tags" below), a key in quotes (`#"api.version":2`), or no value (`#key`). Shown in the node as written, with quotes only where they are needed, and a link as its text |
| `$name` | End of the first line of a heading or list item | An id for the node, referenced as `$name` |
| `> ...` | A blockquote inside a list item, from its second line on (also after its children), or right under a heading | Details of the node, shown on click or hover instead of inside the node. With `details.display: always` they are shown inside the node, at the position where they are written (content written after the blockquote comes after it) |
| `**...**` | The whole first line is one bold span | Marks the node as a milestone |
| `[ ]`, `[/]`, `[x]`, `[-]` | Start of the text of a list item or a heading (`- [ ] Name`, `1. [/] Name`, `## [/] Name`), on the line of the marker, followed by a space or a tab | A task: `[ ]` open, `[/]` in progress, `[x]` done, `[-]` canceled. `[X]` is the same as `[x]`. Clicking the label moves the task to the next mark in `tasks.cycle` (by default `[ ]` and `[x]` alternate, and `[/]` and `[-]` are changed by editing the text), and so does clicking the details when they are shown inside the node (`details.display: always`). A click on a link, or inside a nested element that has its own control (a raw `<input>`, a button), does not change the task. See `tasks` below |
| `:alias:` | Anywhere in the text of a node or its details, when the frontmatter has `markdag.icons` | A logo defined in `markdag.icons` (see `icons` in section 4), drawn in place of the mark |

Rules:

- `%name`, `#key:value` and `$name` must be separated from the text by a half-width space, and must be at the end of the line. Several marks can follow each other in any order (`Deploy %backend #owner:alice #urgent $deploy`). One `$id` per node.
- Only the first line of a node is scanned, and a mark at its end is read whatever the line looks like (`- <div> $note` has the id `note`). A mark on the second line of a list item stays as text.
- Marks at the end of a setext heading (text underlined with `===` or `---`) or of a heading indented by 1 to 3 spaces are not read, and stay in the name. To put marks on a heading, write it in the usual form: `## Design %g`.
- Group names and tag keys are letters, digits, `_` and `-` in any script (`%開発`, `#担当:山田` work). A tag key with other characters is written in double quotes (below). `$name` is `$` + an ASCII letter + ASCII letters, digits, `_`, `-`. `$日本` is not an id.
- A tag value runs to the next space, except inside quotes and inside `[text](URL)`. `,` separates values (`#owner:alice,bob`). A value in `"…"` may contain spaces and `,` and is one value (`#owner:"山田 太郎"`), and quoted and unquoted values can be listed together (`#owner:alice,"山田 太郎"` has the values `alice` and `山田 太郎`). `#key:` with nothing after the colon stays as text. The same key written twice on one line joins the values.
- A tag key in `"…"` can hold any character: `#"api.version"`, `#"a b"`, `#"123"` (a key made only of digits). Inside the quotes, spaces, `:`, `,`, `%`, `#` and `$` are ordinary characters, and the first `:` after the closing quote starts the value: `#"a:b":c` is the key `a:b` with the value `c`, and `#"api.version":"x y"` quotes both. `#"owner"` and `#owner` are the same key. `#""` is not a tag.
- Inside quotes, in a key or a value, write `\"` for a `"` and `\\` for a `\`: `#note:"say \"hi\""` has the value `say "hi"`, and `#"a\"b"` the key `a"b`. Any other `\` is an ordinary character. Outside quotes `\` is not an escape: `#path:a\b` has the value `a\b`.
- A quote that is not closed (`#"a`, `#key:"a`), or text right after a closing quote (`#"a"b`), is not a tag: the text stays in the name.
- The diagram shows a tag with quotes only where they are needed: `#"owner":"alice"` is shown as `#owner:alice`, and `#path:a\b` as `#path:"a\\b"`.
- A name made only of digits is not a mark: `Issue #123` and `%50` stay as text (`#"123"` is a tag). `C#` is not a tag because there is no space before `#`. Write `\%name` or `\#name` to keep a trailing mark as text.
- A full-width space (U+3000) is not a separator. `Deploy　%backend` keeps the mark as text.
- Details are a blockquote inside a list item, at the indent of its text (anywhere after its first line, also after its children), or a blockquote right under a heading. Blank lines between the heading and the blockquote are allowed. A blockquote under a heading that comes after anything else (a paragraph, a list, a table, a code block, HTML, a thematic break, a heading) is dropped and does not become details. All the blockquotes of a list item are joined in the order they are written, and so are blockquotes in a row under a heading. A line that continues a blockquote without `>` (a lazy continuation line) is part of the details.

    ```markdown
    ## Design
    > Screens and APIs are designed together.
    Agree on the error format first.

    - Screen design
        > Mobile first
    ```

    `Design` has two lines of details, the second one written without `>`. `Screen design` has one.
- Marks belong to the item they are written on, not to the list. `- Design %ui` followed by `- Build` puts `Design` and its descendants in group `ui`, not `Build`. The same goes for `#tag` and `$id`.
- A milestone needs the entire first line in one bold span. `**Release** prep` and `**a** and **b**` are not milestones. Blank lines in the list and lines below the name make no difference.
- An item of a numbered list is never a milestone: `1. **Design**` is drawn as bold text without the mark.
- A group is inherited by all descendants. There is no notation for putting a parent only in a group. A tag is not inherited: it belongs to the node it is written on.
- A group with no entry in `markdag.groups` is shown as a text label (`%name`) without a color. A tag needs no definition; it is shown as written (`#owner:alice`, `#urgent`) below the name, one tag on each line, unless the document changes `markdag.tags.display` or `markdag.tags.direction`.
- Tag values are checked only for keys defined in `markdag.tags.keys` (see `types` and `tags` in section 4). Without a definition, any value is accepted.

Links in tags (`#key:[text](URL)`):

| Written | Shown | Link |
| --- | --- | --- |
| `#tagid:[1281@mbp](ter://tagid/1281)` | `#tagid:1281@mbp` | `1281@mbp` goes to `ter://tagid/1281` |
| `#pr:[PR 12](https://example.com/12)` | `#pr:PR 12` | `PR 12` goes to `https://example.com/12` |
| `#pr:https://example.com/12` | `#pr:https://example.com/12` | The whole URL |
| `#tagid:ter://tagid/1281` | `#tagid:ter://tagid/1281` | The whole URL |
| `#owner:[alice](https://a.b/x),bob` | `#owner:alice,bob` | `alice` goes to `https://a.b/x`. `bob` is text |
| `#tagid:46@sub1`, `#note:todo:fix`, `#at:2026-12-30T17:45` | As written | None |

- `[text](URL)` is read the way a link in a name is: parentheses in the URL, `\` escapes, a URL in `<…>` and a title (`[PR 12](https://example.com/12 "Merged")`) work. Spaces and `,` inside it do not end the value. Decoration in the text (`**`, `` ` ``) is shown as the characters written.
- The value of the tag is the text: `#pr:[PR 12](https://example.com/12)` has the value `PR 12`. Types, `unique` and logos under `markdag.tags.keys` go by it, and so do the search and hooks. They do not see the URL.
- A value without brackets is a link when all of it is a URL: `scheme://…` with any scheme (`https`, `ter`), or `mailto:…`. Put a URL that contains `,` in quotes: `#pr:"https://a.b/c,d"`. Without them the `,` ends the value and the link.
- These are not links, and are read like any other value:
    - `[text](URL)` in quotes. `#note:"[a](https://a.b)"` has the value `[a](https://a.b)`.
    - A URL that a link in a name cannot have either, such as `javascript:` and `file:`.
    - A link that is not closed (`[a](https://a.b`), without text (`[](https://a.b)`) or without a URL (`[a]()`), and one with more text right after it (`[a](https://a.b)c`).
    - Text with a `:` but no `://` (`todo:fix`), and a sentence with a URL in it (`"see https://a.b"`).
- A value that is not a link ends at the first space. With a space inside, `#pr:[PR 12](javascript:x)` is therefore not a tag, and stays in the name.
- A tag needs no setting to have links. A bare URL in a name or in details is not a link; write `[text](URL)` there.
- Up to 0.17, a link in a tag was shown as the characters written, and with a space in it (`#pr:[PR 12](https://example.com/12)`) it was a part of the name.

Logo marks (`:alias:`):

```markdown
## :github: Push
- [ ] :terraform: Define the VPC and subnets
    > Watch 5xx and latency on the :grafana: dashboard
```

- `:alias:` is read only in a document whose frontmatter has `markdag.icons`. Without it, `:github:` stays as text and nothing is reported.
- It is a mark when the character before the first `:` is not an ASCII letter or digit (the start of the line, a space, punctuation and kana all work: `詳細は:grafana:で見る`, `通知は、:slack: Slack に`), the alias is an ASCII lowercase letter followed by lowercase letters, digits, `_` and `-`, and the character after the closing `:` is not an ASCII letter or digit. `a:github:b`, `10:30:00`, `` `:github:` `` in inline code and a `:` inside a URL (`https://example.com/:github:/x`) stay as text.
- Write `\:alias:` to keep it as text, anywhere in the line.
- The mark is not part of the node's name. `## :github: Push` is referenced as `Push`, and the spaces around a mark are joined into one (`前 :github: 後` is named `前 後`). `**:rocket: Release**` is still a milestone.
- An alias that is not in `markdag.icons` is reported as `icon-unknown` (warning) and shown as the text written. It is still left out of the name.

### What becomes a node

- What is written under a heading becomes its children, in the order it is written. List items, several lists, tables, code blocks, images and deeper headings can be mixed:

    ```markdown
    ## Build
    - Frontend
    - Backend

    1. Freeze the API
    2. Merge

    | Service | Owner |
    |---|---|
    | API | Bob |

    ### Release notes
    - Draft
    ```

    `Build` has six children: `Frontend`, `Backend`, `1. Freeze the API`, `2. Merge`, the table and `Release notes`. `Draft` is under `Release notes`: what follows a deeper heading belongs to that heading.
- A list is not a node. Its items are connected to the heading or the item that the list is under, also when there are several lists.
- Several list markers can be on one line. In `- 1. Design`, the outer item holds nothing but a list, so it is not drawn: `1. Design` takes its place. It is the same when the outer marker (`-`) has a line of its own and the nested list starts on the next line. An outer item that has content of its own (a paragraph, a table, details, at the indent of its text) is drawn, as a node without a name, with the inner items as its children.
- In `- 1. Design %ui`, the mark belongs to `1. Design`. Marks and the fold comment on the line of an outer item that is not drawn (`- %ui`, with the nested list from the next line) have no effect, and are reported as `mark-not-applied` (warning). Write them on an item or a heading that has a name.
- A heading without text is not drawn when something is under it: its children are connected to the heading above. A heading with only marks (`## %ui`) is drawn, without a name, and its marks take effect: everything under it is in group `ui`.
- An item without text and children, or a heading without text, marks and children, is a node without a name when it has siblings, and is not drawn when it is the only child (marks on such an item are reported as `mark-not-applied`).
- In a document without headings, the list items, tables, code blocks and images at the top level are all under the root.

Not drawn:

- In a document with headings, everything before the first heading (lists, tables, code blocks and images too).
- Paragraphs, thematic breaks and raw HTML blocks directly under a heading or at the top level. An image in a paragraph of its own is drawn. Inside a list item, all of these are shown as the content of the item.
- Blockquotes directly under a heading or at the top level, except the details right under a heading. In a document without the `markdag` key, a blockquote right under a heading is not drawn either.

## 4. Frontmatter

The shape of the frontmatter is defined by one JSON Schema, `src/model/frontmatter.schema.json` (`dist/frontmatter.schema.json` after a build). Read it for the full list of keys, types and allowed values.

Everything markdag reads is under the `markdag` key. Only `title` stays at the top level (it is the text of the root node). `relations` or `groups` written at the top level (the form used up to 0.2.0) are reported as `option-misplaced` and ignored.

### relations

```yaml
markdag:
    relations:
        fork:
            - A --> B/*
        join:
            - B/* --> C
        chain:
            - C --> D --> E
        depends:
            - X --> Y
```

- The four keys are the kinds of lines. `chain`: nodes connected in sequence. `join`: several nodes converge on one. `fork`: one node fans out to several. `depends`: any other "should be finished first" dependency.
- The arrow always points from the side that finishes first to the side that starts later. `Signup API --> Signup form` reads "the signup form depends on the signup API".
- `-->` and `&` are operators only when they have half-width spaces or tabs on both sides. `A-->B` and `A&B` are not parsed. This lets names such as `R&D` be written as they are.
- A term in double quotes is one name: `-->`, `&` and `/` inside it are not operators or separators, and a leading `$` or `(` is part of the name (`"R & D" --> "A --> B"`). Write `\"` for a `"` and `\\` for a `\` inside the quotes. `/*` and `/**` go after the closing quote (`"A --> B"/*`), and a path can quote one segment (`Parent/"CI/CD"`). A `"` that does not start a term (`say "hi" --> B`) is an ordinary character. In YAML, a line that starts with `"` must be wrapped in single quotes as a whole: `- '"名前 <!-- メモ -->" --> 確認'` (a `'` inside is written `''`).
- `A & B --> C & D` makes four lines (every left term to every right term). `A --> B --> C` makes `A --> B` and `B --> C`.
- The expected shapes are: `join` = two or more nodes `-->` one node; `fork` = one node `-->` two or more nodes; `chain` = every term is one node. A different shape still draws, with a `shape-mismatch` warning.
- When one `join` line brings two or more visible nodes to the same target, their lines meet at a small dot first, and one line with the arrow goes from the dot to the target (`B/* --> C`). Targets that have exactly the same sources share one dot: a single line leaves it and branches to each target. The dot is inside the frame that contains all the sources and not the target, or before the target when there is no such frame. With `Design/* --> Build`, `Build` is placed after the children of `Design`, in line with `Design`. When a heading above the target is the target of a `join` too (`Design/* --> Build` and `Design/* --> Build/Integration`), only that heading moves: `Integration` stays with the children of `Build`. When the sources are closed into one node, the line is drawn without a dot. There is no dot either when the target is in a frame that comes before the sources.
- Relations are processed in the order they are written. A line that would close a cycle is skipped with a `cycle` error, and the rest of the expression is still drawn.

### Selectors (how a term points at nodes)

| Form | Points at |
| --- | --- |
| `Name` | The node whose first line is `Name` |
| `"Name"` | The node whose first line is `Name`, with `/`, `$`, `(`, `-->` and `&` read as part of the name |
| `Parent/Name` | `Name` that has `Parent` among its ancestors (not only the direct parent) |
| `$id` | The node that has `$id` at the end of its first line |
| `Name/*` | All leaves under `Name`, not `Name` itself |
| `Name/**` | `Name` and all its descendants |

- The text to match is the first line of the node without decoration, tags, `$id` and the task checkbox. `## **Release** $release` is matched by `Release`.
- Only an exact match counts. A reference that is only the start of a node's name (`Rel` for `Release`) points at nothing: the line, the group membership or the branch start is not added, and a `warning` diagnostic `ref-prefix` lists every node it may have meant (`もしかして「Release」、「Relax」`).
- When the text of a list item starts on the line below its marker (`-`, then `  Design`), that line is the name to match (`Design`). A list item with no text to take a name from (an empty item, or an empty first line followed by a block such as a table) cannot be matched by text: see "The first line of a node" in section 6.
- If the same text appears on several nodes, the reference is an error (`ref-ambiguous`). Write `Parent/Name`, or put a `$id` on the node. Prefer `$id` for nodes that many relations point at, and in documents that will grow: adding a node later can make a text reference ambiguous.
- Matching is case-sensitive. Runs of half-width spaces are treated as one.
- `/` in a selector is the path separator. For a node named `CI/CD` write `CI\/CD` or `"CI/CD"`. For a node whose name starts with `$` write `\$100 budget`. For a node whose name starts with `(` write `\(draft)`. A name with raw HTML usually contains `/` (`</b>`), so quote it: `"<b>重要</b> 作業"`.
- `Name/*` on a node without children is an error (`selector-empty`).

### groups

```yaml
markdag:
    groups:
        backend:
            label: Backend team
            color: "#D64545"
            boundary: true
            members:
                - API/**
```

- The key is the group name, used in the body as `%backend`.
- `label` is the name shown in the legend, on the frame and in the text label of a group without a color. `color` is a CSS color. `boundary: true` draws a frame around the members.
- A frame surrounds only its members. Membership is inherited by descendants, so the members of a frame are whole subtrees. Nodes that are not members are placed outside the frame and its label, and two frames with no member in common do not overlap. A frame whose members are all members of another frame is drawn inside it. Two groups with the same members give two nested frames; the group written first in `groups` is the outer one.
- A relation from a member to a top-level node outside the group places that node to the right of the frame (and of any frame around it), outside it. When that node starts another framed group, the whole frame of that group is placed to the right. Where the diagram runs top to bottom, read "below" for "to the right" (see [direction](#direction)). When the node also has a relation back into the same frame (`A/x --> N --> A/y`), placing it on the right would make a loop, so it is placed on a row below the frame instead, and the frame gets wider. In a diagram with `direction: TB` or a `join` dot, the node can stay after the frame, and the line back then runs against the flow.
- Members that are not connected get one frame each. Members are connected when one is the parent of the other, when a `chain` connects them as top-level headings (`A --> B --> C` with all three in the group is one frame; with a heading outside the group between them they are separate frames), or when they are next to each other under the same parent in the diagram (a relation can move a top-level node under another node; see section 6). Use `chain` for this, not `depends`: `depends` puts such headings in one frame only in some diagrams. A node that is not a member between two members (`## Design %a`, `## Review`, `## Build %a`) splits the group into two frames, and a group on two branches (`%sec` in two sections, or `A/*` and `B/*` in `members`) gets a frame in each branch with the same label. Only visible members count: visible members next to each other share a frame, and a visible member with no other visible member next to it (also when the node is closed) gets a frame of its own with the same label. A group with no visible member gets no frame.
- Two frames that share some members, where neither frame contains the other, may cross. The frame with fewer members (with the same number, the group written first in `groups`) is laid out as one rectangle, and the other frame is drawn slightly to the right so that the two frames read as crossing. In this case a node that is not a member can remain inside the other frame: the layout is repeated a few times to reduce this, but it is not always removed.
- The frame of a group with a `color` is as wide as its members. A `label` longer than the members can extend past the right edge of the frame.
- `members` adds nodes by selector instead of by the `%name` mark. Membership given by `members` is inherited by descendants, the same as a mark. `(X)` cannot be used in `members`.
- A group name made only of digits cannot be used as a mark (`%2024` is not a mark). Put such a group in `members`.
- `icon` is a logo shown before the label of the frame (`boundary: true`) and next to the color chip in the legend. It is not shown on the member nodes. Write an alias of `markdag.icons` (`icon: aws`) or a `set:name` directly (`icon: simple-icons:figma`). An SVG path or an emoji cannot be written here directly (`icon: 🔥` is `icon-invalid`); define an alias for it instead. An alias whose value is an emoji (`fire: 🔥`, then `icon: fire`) shows the emoji before the label of the frame and next to the color chip in the legend. The emoji keeps its own colors (`color` does not apply to it). An alias that is not in `markdag.icons` is `icon-unknown`, also in a document without `markdag.icons`, but not while a file in `markdag.icons.$ref` is unresolved.
- `direction` lays out the members of the group left to right or top to bottom. See [direction](#direction).

### direction

`markdag.direction` sets the direction of the whole diagram, and `markdag.groups.<name>.direction` the direction inside one group. Three short documents show the common combinations: [direction-tb.md](examples/direction-tb.md) (the whole diagram from top to bottom, no groups), [direction-lr-in-tb.md](examples/direction-lr-in-tb.md) (from top to bottom, with the groups from left to right, connected by a `chain`) and [direction-tb-in-lr.md](examples/direction-tb-in-lr.md) (from left to right, with the groups from top to bottom, connected by `join`).

```yaml
markdag:
    direction: TB
    groups:
        design:
            label: Design team
            boundary: true
            direction: LR
        build:
            label: Build team
            boundary: true
    relations:
        chain:
            - Design --> Build --> Release
```

- `LR` is left to right: children are to the right of their parent, and siblings are stacked. `TB` is top to bottom: children are below their parent, and siblings are side by side. Write the values in capital letters. Any other value (`tb`, `BT`, `RL`) is ignored with a warning: `option-invalid` for the diagram, `group-invalid` for a group.
- Without `markdag.direction` the diagram is `LR`. Without `direction` a group takes the direction around it: that of the closest group around it that has one, otherwise that of the diagram. In the example above `Build` and its children run top to bottom.
- The members of a group with its own direction are laid out first and placed in the diagram as one block. A line between two nodes follows the direction of the innermost group that contains both: with `LR` the target is to the right, with `TB` it is below. In the example `Design`, `Build` and `Release` are placed from top to bottom, and the children of `Design` are to the right of `Design`.
- `direction` also works in a group without `boundary: true`. No frame or label is drawn, and only the placement of the members changes.
- `direction` also works in a group that holds some siblings but not their parent. The siblings are laid out in that direction inside the group. The line from the parent then crosses the side of the group once and branches inside it, also when the direction is the one around the group; without `direction`, it branches before the group and crosses the side once for each sibling.
- A chain can be folded into rows or columns: connect the headings with one `chain`, put each run of headings in a group with `boundary: true`, and give the groups the direction the diagram does not have. With `direction: TB` for the diagram and `direction: LR` for the groups, each group is a row, and the rows start at the same left edge.

    ```yaml
    markdag:
        direction: TB
        groups:
            prepare: { label: Prepare, boundary: true, direction: LR }
            publish: { label: Publish, boundary: true, direction: LR }
        relations:
            chain:
                - Branch --> Implement --> Review --> Build --> Smoke test --> Release
    ```

    ```markdown
    ## Branch %prepare
    ## Implement %prepare
    ## Review %prepare
    ## Build %publish
    ## Smoke test %publish
    ## Release %publish
    ```

- A `direction` that has no effect is reported as `direction-unused` (warning). There are three cases. (1) The group shares only some of its members with another group, so it cannot be laid out as one block. (2) Another group has the same members and its own direction, and it is the inner of the two (the one written later in `groups`, or the one without a frame): the inner group decides. (3) `markdag.direction` in a document where a group with another direction contains the root.

### types

```yaml
markdag:
    types:
        $ref: ./types.yaml
        ticket:
            type: string
            pattern: "^[A-Z]+-\\d+$"
        priority:
            type: enum
            values: [high, medium, low]
        level:
            type: integer
            min: 1
            max: 5
```

- A named type is a base type (`type`) plus constraints. `tags.keys` refers to it by name. `type` is one of the built-in types below, or the name of another entry in `types`: a derived type adds constraints to its base and cannot loosen them. Omitting `type` means `string`.
- Built-in types and how a value is written in the body:

| Type | Value | Constraints |
| --- | --- | --- |
| `string` | any text | `pattern` (a JavaScript regular expression), `minLength`, `maxLength` |
| `number` | `3`, `-1.5` | `min`, `max` (numbers) |
| `integer` | `3`, `-1` | `min`, `max` (numbers) |
| `boolean` | `true`, `false`. `#key` with no value means `true` | none |
| `enum` | one of `values` | `values` (required) |
| `date` | `2026-10-01` | `min`, `max` (written the same way) |
| `datetime` | `2026-10-01T09:30`. Seconds and a zone (`Z`, `+09:00`) are optional. With a space instead of `T`, quote it: `#start:"2026-10-01 09:30"` | `min`, `max` |
| `time` | `09:30`. Seconds are optional | `min`, `max` |
| `duration` | `30m`, `2h`, `3d`, `1w` | `min`, `max` |
| `nodeId` | `$name`: the node that has `$name` at the end of its first line. It must exist, and only once | none |

- `type` can be a list (`type: [level, enum]`): a value passes when it fits any of them. Constraints written next to a list apply to the entries they fit.
- When the same constraint is written on the base and on the derived type, both apply: `min` takes the larger, `max` the smaller, and every `pattern` must match. `values` on a derived type replaces the base's list.
- `description` is free text for editors, shown next to the key in completion.
- `$ref` loads types from another YAML file: one path or a list, relative to the document. markdag itself does not read files. The application reads them and passes the parsed YAML to `buildModel` (see [usage.md](usage.md)); `npm run check` reads them itself. Later files override earlier ones, and the document's own `types` override all of them. A file that could not be read is reported as `types-unresolved`, and keys that refer to a named type are then not checked.
- A built-in type name cannot be redefined (`type-reserved`). An unknown name is `type-unknown`, a type that refers to itself is `type-cycle`, and a constraint that does not fit the base type (`pattern` on a number, `values` on a string, a numeric `min` on a date) is `type-invalid`.

### tags

```yaml
markdag:
    tags:
        display: always
        direction: TB
        lint: warning
        unknownKey: allow
        keys:
            owner:
                type: string
                multiple: true
            priority:
                type: priority
            estimate:
                type: number
                min: 0
            ticket:
                type: ticket
                unique: true
            blockedBy:
                type: nodeId
```

- Tags (`#key:value`, `#key` in the body) work without any definition. `tags` holds display options and, under `keys`, the definitions of the keys to check.
- `display` decides how every tag is shown; there is no per-key setting. `always` (the default) writes them in the node, and they count towards its size. `hover` and `click` put them in the same popover as the details, after the details text, and give the node the same `i` button: the popover opens when the pointer is over the node (`hover`) or when the button is clicked (`click`). A node with tags gets the button even when it has no details. `never` hides them. With `details.display: always` there is no popover, so the tags are written in the node as with `always`.
- `direction` is how the tags of a node are lined up. `TB` (the default) puts them right below the name (below the last line of its paragraph when that has several), one tag on each line, above the details, tables, code blocks and other content of the node. `LR` puts them on one line to the right of the name. The text labels of groups without a color (`%name`) and the `i` button are to the right of the name with both. In the popover (`hover` and `click`), the tags are lined up the same way. This is not `markdag.direction`, which is for the nodes: each of the two can be `LR` or `TB` whatever the other is.
- A key under `keys` is read as a string: `123:` and `"123":` both define the key `123`, which the body writes as `#"123"` (`#123` is not a tag). A key with characters other than letters, digits, `_` and `-` is quoted in the body: `api.version:` here, `#"api.version":2` there.
- `keys.<key>` defines one key. It takes the same fields as a `types` entry (`type`, the constraints, `description`), written inline or referring to a named type, plus how the key is used: `multiple: true` allows several values (`#owner:alice,bob`; without it a second value is `tag-multiple`), and `unique: true` forbids the same value on two nodes (`tag-unique`, reported on every node that has the value, with the lines of the others).
- A value that does not fit the type is `tag-type`. `#key` with no value on a key that is not `boolean` is `tag-missing-value`. These are reported with the position of the tag in the body.
- `lint` is the severity of those reports: `warning` (default) or `error`. With `error`, `npm run check` exits with 1. The tag still stays as written and the diagram is still drawn; unlike an error in `relations`, nothing is dropped.
- `unknownKey` says what to do with a key that is not in `keys`: `allow` (default: the tag is free, as without any definition) or `deny` (`tag-unknown-key`, at the `lint` severity).
- Tags are data on the node: they are not inherited, they do not draw frames or colors, and they are not in the legend. Applications read them from `GraphModel.tagsOf` and the definitions from `GraphModel.tagKeys` (see [usage.md](usage.md)).
- A key can show logos from `markdag.icons` (see `icons` below):

    ```yaml
    markdag:
        tags:
            keys:
                tool:
                    type: string
                    multiple: true
                    icons:
                        grafana: grafana
                        sentry: sentry
                oncall:
                    type: boolean
                    icon: pagerduty
    ```

- `keys.<key>.icons` maps a value of the key to an alias (`value: alias`). `#tool:grafana,sentry` shows the Grafana and Sentry logos in the order of the values, followed by the tag as written. A value that is not in the map has no logo. On an `enum` key, a value that is not in `values` is reported as `icon-invalid` and the entry is kept.
- `keys.<key>.icon` is a logo for the key itself, for a `boolean` key written without a value (`#oncall`). Use it for the logo of a service. When a key has both, the key's logo comes first, then the logos of the values.
- The right side of `icons` and the value of `icon` are alias names. A `set:name` there is `icon-invalid`: define it as an alias in `markdag.icons` first. An alias that is not in `markdag.icons` is `icon-unknown`, also in a document without `markdag.icons`, but not while a file in `markdag.icons.$ref` is unresolved. There is no shorthand that uses the value as the alias (`icons: values` is `icon-invalid`).
- With `tags.display: hover` or `click`, the logos are shown with the tags in the popover.

### rules

```yaml
markdag:
    rules:
        taskToggle:
            requireUpstreamDone: true
            readonlyGroups:
                - 確定済み
        fold:
            keepMilestonesOpen: true
```

- `rules` are built-in rules for what the reader may do. They need no JavaScript, so they work in any application that renders the document.
- `taskToggle.requireUpstreamDone`: a task cannot be checked (`[x]`) while a task it waits for is still open. "Waits for" follows the lines from `relations`, starting at the node and at each of its ancestors, as far as they go. Lines are usually drawn between headings, and this is what makes a list item under a heading wait for what the heading waits for. An upstream `[/]` counts as open, an upstream `[-]` as finished. Only the move to `[x]` is checked: unchecking, and moving to `[/]`, is never blocked.
- `taskToggle.readonlyGroups`: tasks on nodes in these groups cannot be toggled at all. Write the names without `%`. A name that is on no node in the document is reported as `option-invalid`.
- `fold.keepMilestonesOpen`: the fold circle does not close a milestone (`## **Release**`). Methods such as `setFolded` still do.
- A blocked action is reported as `hook-rejected` (severity `info`) with the reason, which the application receives through `onDiagnostic`; the diagram itself does not change.
- `rules` run before the hooks in `hooks`, so a hook can only add to them, not undo them.

### tasks

```yaml
markdag:
    tasks:
        cycle: [' ', '/', 'x']
        dim:
            states: ['x', '-']
            details: hover
            tags: keep
```

- `cycle` is the order a click moves a task through, left to right, and from the last mark back to the first. The marks are the characters written between the brackets: `' '` (open), `'/'` (in progress), `'x'` (done), `'-'` (canceled). Quote them: YAML reads a bare space or `-` differently. Default: `[' ', 'x']`. A task whose mark is not in `cycle` does not change on click, and the click is reported as `hook-rejected` (severity `info`); change it by editing the text. Fewer than two marks is reported as `option-invalid` and the default order is used; an unknown or repeated mark is reported and skipped.
- `dim` lists the states whose nodes are drawn faded, the way nodes outside a highlighted line or group are. Write the marks (`dim: ['x', '-']`), or a mapping with `states` and how details and tags behave on those nodes:
    - `details`: `keep` (default: as `details.display` says), `hover` (not inside the node; a popover when the pointer is over it), `click` (a popover from the `i` button), `never` (not shown at all, no button).
    - `tags`: `keep` (default: as `tags.display` says), `hover` and `click` (in the popover), `never`. When `tags.display` is `never`, they stay hidden.
    - Pointing at a faded node shows it at full strength while the pointer is there. The popover is never faded. A faded node stays faded while a line or a group is highlighted.
    - Everything markdag draws in a faded node fades, emoji and logos included. Text that a `decorateNode` hook colors through its own class keeps that color: the hook's stylesheet fades it (see [usage.md](usage.md)).
- `[/]` and `[-]` are recognized whether or not `tasks` is written. `[/]` is drawn as a half-filled box, `[-]` as a box with a bar and the label struck through.

### hooks

```yaml
markdag:
    hooks:
        $ref: ./task-guard.hooks.js
        options:
            transitive: true
```

- `hooks` declares JavaScript that runs on a few operations: before a task is checked, after the fold state changed, and so on. It is for documents that need a rule the notation cannot express, such as "this task cannot be checked while the task it depends on is open".
- The document only names the module. markdag never reads or imports it: the application that renders the document resolves the path, imports it and hands the result to markdag. A document alone therefore cannot make any code run, and a `$ref` nobody loaded is reported as `hooks-unresolved` (`info` in an application that does not load hooks, `warning` when the application tried and the module was missing).
- `npm run check` loads them only when you pass `--hooks`, because checking a document would otherwise run the code it points at.
- `options` is free-form and is passed to the hooks as `ctx.options`. markdag does not check its contents.
- Write the module in JavaScript unless you know that the application which loads hooks transpiles TypeScript. markdag never transpiles: a `.ts` module works only where the loader (a bundler, or `npm run check -- --hooks`) turns it into JavaScript first, and a `.ts` that nobody transpiles is reported as `hooks-unresolved`.
- The module exports functions under reserved names (`beforeTaskToggle`, `onFoldChange`, `decorateNode`, ...). See [usage.md](usage.md) for the list, what each one receives, how a `before*` hook cancels an operation, and what `transformSource` and `decorateNode` return. `docs/examples/hooks.md` is a working example.
- When `rules` already covers what you need, use `rules` instead: it needs no code and therefore no decision from the application about whether to run it.

### icons

```yaml
markdag:
    icons:
        $ref: ./team-icons.yaml
        color: mono
        github: simple-icons:github
        k8s: simple-icons:kubernetes
        logo: ./images/our-logo.svg
        rocket: 🚀
        vm:
            ref: ./azure/vm.svg
            color: original
```

- Every key other than `$ref` and `color` is an alias. It is used in the body as `:alias:` (see section 3), in `tags.keys.<key>.icons` and `icon`, and in `groups.<name>.icon`. An alias name is an ASCII lowercase letter followed by lowercase letters, digits, `_` and `-`. `GitHub` is `icon-invalid`. `$ref` and `color` are reserved and cannot be aliases.
- The value of an alias is one of:
    - `set:name`: an icon name in the style of [Iconify](https://iconify.design/), in lowercase (`simple-icons:github`, `logos:aws-lambda`).
    - The path of an SVG file relative to the document, with the `.svg` extension (`./images/our-logo.svg`, `../logos/x.svg`).
    - One emoji (one visible character; a flag or a sequence joined with ZWJ counts as one). It is shown as the character, and is never resolved.
    - `{ ref, color }`: one of the above under `ref`, and a `color` for this alias only, which overrides the document's `color`. A `color` other than `mono` and `original` is `option-invalid` (`icon-invalid` inside a `$ref` file), and the alias is not defined.
- Other values are `icon-invalid` and the alias is not defined: other images (`./shot.png`; only SVG is supported), a URL, an absolute path, a path without `.svg`, a bare word (`github` does not refer to another alias), two emoji, an object without `ref`. An empty value (`""`, `{ ref: "" }`) is reported once, as `icon-invalid`. A `:alias:` in the body that uses such an alias then also reports `icon-unknown`.
- `color` is how logos are painted: `mono` (default) paints each logo in one color, also a multi-colored one: the text color in the body, the muted color in tags and in the legend, the group's color on a frame (gray for a group without a color). `original` keeps the logo's own colors. Any other value is `option-invalid` and `mono` is used; `color: simple-icons:github` is reported with a hint that `color` cannot be an alias.
- `$ref` loads aliases from other YAML files (`alias: value` on each line): one path or a list, relative to the document. Later files override earlier ones, and the document's own aliases override all of them. `color` and `$ref` inside such a file are reserved: they are reported as `icon-invalid` and skipped, so a file cannot set the document's color. A relative path inside the file is relative to the document, not to the file. As with `types.$ref`, markdag does not read the files: the application reads them and passes them as `icons` to `buildModel` or `render` (see [usage.md](usage.md)). `markdag check` and `npm run check` read them themselves; the MCP server's `check_markdag` and `parse_markdag` do not, and take their contents in the `icons` argument. A file that was not passed is `icons-unresolved`, and while it is missing, `:alias:` marks in the body are not reported as `icon-unknown`.
- markdag does not read the logos either. The document only names them. The application passes `resolveIcon` to `render` (or `createHookBridge`), which returns the SVG for a `set:name` or a path. A logo that is not resolved stays as the text `:alias:`. When `resolveIcon` fails for it (returns `null`, returns something that is not an SVG, throws or rejects), it is reported as `icon-unresolved` (warning, no position) through `onDiagnostic`; without `resolveIcon` nothing is resolved and nothing is reported. A standalone page (`buildStandaloneHtml`) embeds the resolved SVGs it is given, and a logo missing from them is reported the same way when the page opens. `markdag html` embeds only the SVG files given as relative paths: `set:name` logos stay as text there. `check` does not resolve logos.

### Display options

The other keys under `markdag`:

| Key | Values | Default |
| --- | --- | --- |
| `direction` | `LR` (left to right), `TB` (top to bottom) (see [direction](#direction) above) | `LR` |
| `details.display` | `always` (open inside the node), `hover` (a popover when the pointer is over the node), `click` (a popover from the `i` button) | `hover` |
| `legend.position` | `top-right`, `top-left`, `bottom-right`, `bottom-left` (the corner of the diagram area where the legend is placed) | `top-right` |
| `legend.display` | `false`, or a list of `groups` and `branches` | both |
| `tags.display` | `always` (in the node), `hover` and `click` (in the details popover), `never` (see `tags` above) | `always` |
| `tags.direction` | `TB` (below the name, one tag on each line), `LR` (to the right of the name, on one line) (see `tags` above) | `TB` |
| `branches` | List of nodes (one node each; no `/*`, `/**`, `(X)`) | none |
| `edgeHighlight` | boolean | `true` |
| `groupHighlight` | boolean | `true` |
| `initialExpandLevel` | Integer. Nodes with children at this depth or deeper start closed (the root is depth 1, so `3` shows three levels). `-1` opens everything | `-1` |
| `tasks.cycle` | List of marks (`' '`, `'/'`, `'x'`, `'-'`) in the order a click moves through them (see `tasks` above) | `[' ', 'x']` |
| `tasks.dim` | List of marks to fade, or `states` with `details` and `tags` (see `tasks` above) | none |
| `icons.color` | `mono` (one color), `original` (the logo's own colors) (see `icons` above) | `mono` |
| `editor.mode` | `view` (view only), `edit` (GUI editing only), `switch` (the reader switches between viewing and GUI editing) | `view` |
| `editor.default` | `view` or `edit`: the mode shown first when `editor.mode` is `switch`. Ignored for other modes | `view` |
| `editor.segment.display` | boolean. Whether the view / GUI editing switch is shown in the diagram area. With `false`, the application switches the mode. Used only when `editor.mode` is `switch` | `true` |
| `editor.segment.position` | `top-right`, `top-left`, `bottom-right`, `bottom-left`, `top-center`, `bottom-center` (where the switch is placed; in the same corner as the legend they stack). Used only when `editor.mode` is `switch` | `top-left` |

- `details`, `legend`, `tags`, `tasks` and `editor` are mappings, and so is `editor.segment`. Writing a value directly under them (`details: hover`, a list under `legend`, `editor: edit`) is reported as `option-invalid` and ignored.
- `editor` is read only by applications that include GUI editing (`markdag/editor`). A plain diagram (`render`) ignores it and stays view only. The application can override the mode.

    ```yaml
    markdag:
        legend:
            position: bottom-left
            display:
                - groups
    ```

- `branches` names the nodes where a color starts. Colors are assigned in the order written. Descendants take the color of the nearest branch start above them. A relation line takes the color of the branch of its source node.
- When `branches` is present, a node under no branch start is drawn in gray, and so are the lines that start from it.
- Without `branches`, each node takes the next color of the palette in document order. The tree lines of one parent are drawn as one line in the color of the parent up to the point where they branch, and from there each takes the color of its child node; when nothing branches off, the whole line has the color of the child. A relation line takes the color of its source node.
- `initialExpandLevel` sets only the first view: a reader can still open and close branches. Like every option, it works only in a document that has the `markdag` key.
- A comment in the body can also close a node in the first view. `<!-- markdag: fold -->` closes the node it is written on, and `<!-- markdag: foldAll -->` closes it and every node with children under it. A node without children is not closed. A node starts closed when either `initialExpandLevel` or a comment closes it.

    ```markdown
    ## Design <!-- markdag: fold -->
    - Screens
        - List
    - API

    ## Build <!-- markdag: foldAll -->
    - Frontend
        - List screen
    - Backend
    ```

    `Design`, `Build` and `Frontend` start closed. Opening `Design` shows `Screens` open.
- Write the comment at the end of the node's first line, after the text and before the marks (`## Build <!-- markdag: foldAll --> %backend $build`): marks written before it stay in the name as text. The comment is not shown and is not part of the name (`## Design <!-- markdag: fold -->` is named `Design`).
- Like `initialExpandLevel`, the comments set only the first view. Unlike it, they are read in a document without the `markdag` key too.

## 5. YAML pitfalls

| Wrong | What YAML does | Right |
| --- | --- | --- |
| `color: #3B7DD8` | A space followed by `#` starts a comment. The value becomes null | `color: "#3B7DD8"` |
| `- Launch #urgent --> Review` | Same. The value becomes `Launch` | Refer to the node by its text without the marks: `- Launch --> Review` (`%name`, `#tag` and `$id` are not part of the text a relation matches) |
| `- Phase 1: design --> build` | `: ` makes the item a mapping, not a string | `- "Phase 1: design --> build"` |
| `boundary: yes` | `yes` is a string in YAML 1.2, not a boolean | `boundary: true` |
| `- @mention --> B`, `` - `cmd` --> B `` | `@` and `` ` `` cannot start a plain value. The whole frontmatter fails to parse | `- "@mention --> B"` |
| `- *A --> B`, `- &A --> B`, `- [A] --> B`, `- {A} --> B`, `- !A --> B`, `- >A --> B`, `- \|A --> B`, `- %A --> B` | The first character is a YAML indicator | Quote the whole line |
| `- A　-->　B` (full-width spaces) | Not a YAML problem, but `-->` is not recognized as an operator (`relation-syntax`) | Half-width spaces around `-->` and `&` |
| `members: [API, Spec/*]` with names containing `,` `[` `]` `{` `}` | Flow syntax splits on these characters | Use the block form, one `- item` per line |
| `- "A --> B" --> C` | YAML reads `"A --> B"` as a quoted string and fails on the text after it | Wrap the whole line in single quotes: `- '"A --> B" --> C'` |

When the frontmatter fails to parse as YAML, all of it is ignored, including everything under `markdag`. The document is read as if it had no frontmatter (the `---` lines and the YAML are read as part of the body) and drawn as a plain tree of its headings and list items, without extracting groups, tags or `$id` (see section 2).

## 6. Graph pitfalls

- Keep a `join` target outside the set it collects. With `## Build` containing `### Build done`, the selector `Build/*` includes `Build done` itself, so `Build/* --> Build done` reports `self-loop` for `Build done --> Build done`. Put the target outside: a separate `## Build done`. The same happens with `X/** --> Y` when `Y` is under `X`.
- A relation from a node to one of its ancestors is a cycle, because the tree already has lines from parent to child. `X/* --> X` is the common case.
- A top-level node (a direct child of the root) that is the target of any relation loses its line from the root. This is intended: the node is positioned after its predecessors instead.
- A relation that duplicates a tree line or an earlier relation is skipped with a `duplicate-edge` warning.
- The first line of a node. The name of a node is its first line: the heading text, or the first line of a list item, without inline decoration (`## **Release**` is `Release`). When the text of an item starts on the line below its marker (`-`, then `  Design`), the name is that line. The name of an item in an ordered list includes its number: `1. Design` is referenced as `1. Design`, not as `Design`. The number is the one the diagram shows, counted from the first number of the list (`1. a`, `1. b` are named `1. a` and `2. b`). Blank lines between the items do not change the names. Raw HTML on the first line is shown as the characters written and is part of the name as written (`- 名前 <!-- メモ -->` is named `名前 <!-- メモ -->`, `- a<br>b` is `a<br>b`). A first line that looks like the start of a block (a table row `| … |`, a fence ```` ``` ````, an HTML block `<div>`, a blockquote `>`, a heading `- # a`, a thematic break `- ***`, or 5 or more spaces after the marker, which Markdown reads as code) is also shown as text, reports `block-on-first-line` (warning), and the lines below it are read on their own. That line is then the name, so renaming the node in the diagram replaces it. Only in a document without the `markdag` key, where the line starts a block, does renaming keep the block and write the name above it. A mark at the end of the first line (`$id`, `%name`, `#key`) is always read. Write blocks from the second line on, under a label or under an empty first line. The label is the whole name: it is not joined with the text of the block. A list item has no name when there is no text to take it from: the first line is empty and a block follows, or the first line is only an image or a logo (in an ordered list, an item with only an image or a logo is named by its number alone, `1.`). It cannot be referenced by text, but it is still included in `X/*` and `X/**`, and a `$id` on the first line names it. A table or code block directly under a heading is a node without a name too. When a reference fails and its text is inside such a node, the `ref-not-found` hint says so.

```markdown
- Summary table $sum
  | Item | Count |
  |---|---|
  | a | 1 |
- $note
  <div class="note">Read this first</div>
- <b>Important</b> task $important
```

  `Summary table` (or `$sum`) references the first node, `$note` the second (its first line is empty), and `"<b>Important</b> task"` (quoted because of the `/`) or `$important` the third, which shows `<b>Important</b> task` as text. `Item` and `Read this first` do not reference anything.

## 7. Not supported

- The directions bottom to top (`BT`) and right to left (`RL`). `direction` takes only `LR` and `TB`.
- `(X)` (treat the branch of X as one unit and draw a frame around it). It is parsed, reports a `not-supported` warning, and behaves as `X`.
- A dedicated warning for full-width spaces. In a relation, the expression fails with `relation-syntax`. At the end of a node line, the group mark, tag or `$id` silently stays as text.
- Filtering the diagram by tags. Tags are extracted and shown, and applications can read them, but the view has no filter yet.
- Raw HTML headings. A raw HTML block placed where headings and list items are (`<h2>Design</h2>` on its own) is not drawn, and a heading inside it reports `html-heading-ignored` (info). Write the heading in Markdown (`## Design`). A Markdown heading or list inside a raw HTML wrapper (`<section>`, `<blockquote>`, with blank lines around the Markdown) is a node like any other. Up to 0.7, the raw HTML heading became a node and the wrapped Markdown was dropped. Raw HTML from the second line of a list item on is still shown as the item's content (on the first line it is shown as text; see section 6).
- Nesting deeper than 500 levels (lists, blockquotes, emphasis). The deeper part is not drawn and `nesting-too-deep` is reported. In the frontmatter, YAML nested deeper than 100 levels is reported as `yaml-syntax` and the whole frontmatter is ignored.
- YAML 1.1 tags such as `!!timestamp`, `!!binary` and `!!set`. The value is read as the plain string or collection written after the tag.
- Only the first YAML syntax error is reported. Fix it and check again to see the next one.
- Logos from image files other than SVG (PNG and so on) and from URLs. Such an alias value is `icon-invalid`. Convert the image to SVG and put it next to the document, or use a `set:name`.
- Choosing how a tag with a logo is shown. It is always the logos followed by the tag as written.

## 8. Guidelines for a readable diagram

- Use `chain` for the backbone of the process, `join` where several results meet at a milestone, `fork` where one decision starts several things at once, and `depends` for the remaining cross dependencies. `depends` lines are the ones that cross other lines most, so keep them few.
- Leave out `direction` at first: left to right suits most outlines, because each sibling takes only one line of height. Use `TB` when the diagram gets too wide for the place where it is shown, which happens with a long `chain`. Siblings are side by side in `TB`, so a parent with many children or with long texts makes the diagram wide again. Keep such a group `LR` inside a `TB` diagram.
- Combine the two directions to keep a long process on one screen. Nine headings of one to two words in one `chain` measure about 1460 x 20 px left to right, 140 x 500 px top to bottom, and 570 x 250 px as three `LR` groups of three headings in a `TB` diagram.
- Set `tags.display` to `hover` or `click` in a document with many tags: the tags then move into the details popover, the nodes stay small, and the layout stays close to the one without tags.
- Leave out `tags.direction` at first. Below the name, each tag adds one line of small text to the height of the node, and only a tag longer than the name makes it wider. Use `LR` when the diagram gets too high, which happens with many siblings that have a short name and one or two short tags.
- Write a long URL in a tag as `[text](URL)`: the tag then takes the width of the text. A URL written as it is is shown in full.
- In a large document set `markdag.initialExpandLevel` (3 works well). Closed nodes merge the lines of their descendants into one line with a count badge, so the first view stays readable. [examples/large-project.md](examples/large-project.md) uses this.
- Choose 6 to 10 branch starts. The palette has 10 colors and repeats after that. Using the top-level phases as branch starts makes the color of a line tell which phase it comes from.
- Put `boundary: true` only on the large groups. `examples/large-project.md` defines 33 groups and draws a frame for 9 of them.
- Give a group a `color` when it should read as a unit. Without a color it is only a text label beside each node.
- Use `%name` marks for membership that follows the structure of the outline, and `members` for membership that cuts across it.
- In a checklist that is mostly done, set `tasks.dim` to `states: ['x', '-']` with `details: hover`: finished and canceled items shrink to one line and fade, and the open ones stand out. Mark what is being worked on with `[/]`, and set `tasks.cycle` to `[' ', '/', 'x']` when readers should be able to do that from the diagram.
- Use groups for what should be visible as a unit (a team, a phase) and tags for attributes of single nodes (`#owner:alice`, `#priority:high`, `#urgent`). A tag on a heading says nothing about the items under it.
- Use a logo to complement a sentence, not to replace it. The sentence must make sense on its own; the logo adds which product it is about. Use only logos that readers recognize at a glance (GitHub, Docker, Kubernetes, Terraform, AWS, PostgreSQL, Grafana, Figma, Slack). If some readers may not recognize a logo, write the product name in the sentence.
- Put one logo per item, at the start of the sentence: `- [ ] :terraform: Define the VPC and subnets`.
- Do not use generic icons (a pencil, a beaker, a server) for the kind of work, and do not turn people or priorities into icons. Text says these better, and such icons read as noise. Use `tags.keys.<key>.icon` on a `boolean` key for the logo of a service (`#oncall` with the PagerDuty logo), not for a warning sign.
- When a unit with a boundary matters (a runtime environment such as GitHub, AWS or Cloudflare, a platform such as iOS or Android), make it a group with `boundary: true` and an `icon`. The logo appears on the frame and in the legend, which reads better than the same logo repeated on every item.
- Keep `icons.color` at `mono`. `original` mixes with the colors of the lines; use it only in a document where the colors of the logos carry meaning. For a set whose terms forbid modifying the icons (such as the official Azure icons), give each of its aliases `color: original` (`vm: { ref: ./azure/vm.svg, color: original }`). markdag does not decide this from the set.
- Keep the kinds of logos in one diagram to about 10.

## 9. Check the document

Validate every document you write. See [validation.md](validation.md). Each diagnostic has a position and a hint that says how to fix it.
