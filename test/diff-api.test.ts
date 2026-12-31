// 差分の計算の JavaScript の API (diffDocuments と visibleDiff) を、公開の入口から呼んで確かめる。
// 見るのは境界の受け渡し: 入力の 2 つの書き方、外のファイルの中身、特別な数と印に似たキーが元の値で返ること、init の前と形の違う入力の誤り、
// 型に書いた欄と実際の戻り値の欄が同じこと。比べ方と数え方そのものは Rust のテストが見る。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as core from '../src/core';
import type {
    ChangeKind,
    ContentPart,
    DiffInput,
    DiffVisibility,
    DocumentDiff,
    KeyedChanges,
    LinkTarget,
    NodeDiff,
    NodeRef,
    Place,
    RelationChange,
    RelationRef,
    RemovedNode,
    TagLinkChange,
    ValueChange,
    VisibleDiff,
} from '../src/core';
import * as markdag from '../src/index';
import { reset } from '../src/wasm';
import { initFromFile } from '../src/wasm/node';

const { diffDocuments, MarkdagError, parseDocument, visibleDiff, WasmNotReadyError } = core;

const example = (name: string): string => readFileSync(new URL(`../crates/markdag-core/tests/fixtures/diff/${name}`, import.meta.url), 'utf8');
const BEFORE = example('before.md');
const AFTER = example('after.md');

// 全部の種類の変化を入れた例
const FULL_BASE: DiffInput = {
    source: `---
title: 前
gone: 1
markdag:
    direction: LR
    types: { $ref: ./types.yaml }
    icons: { own: ./own.svg, gh: 'logos:github', old: 'logos:aws' }
    tags: { keys: { level: { type: level }, state: { type: string, icons: { ok: own } }, former: { type: string } } }
    groups: { ui: { label: UI }, api: { label: API }, was: {} }
    relations: { depends: ['$a --> $b', '$b --> $c', '$c --> $d'] }
---
# R

## A $a

- [ ] 本文の *飾り* を変える
- 詳細 :own: #state:ok #level:1 #x:1
  > 前の行 :own:
- グループ %ui $old
- **区切り**
- 消える
- 動く話
- 残る #z:[a](u "題")

## B <!-- markdag: fold --> $b

- 中身 $m

  続き $x^2$ と ![図](a.png) と :gh:<br>次の行

  | a | b |
  | - | - |
  | 1 | 2 |

  \`\`\`js
  let a = 1;
  same();
  old();
  \`\`\`

- 種類 $k

## C $c

- c
  > *印*

## D $d
`,
    types: { './types.yaml': { level: { type: 'integer', max: 3 } } },
    logos: { './own.svg': '<svg/>' },
};
const FULL_NEXT: DiffInput = {
    source: `---
title: 後
markdag:
    direction: TB
    types: { $ref: ./types.yaml }
    icons: { own: ./own.svg, gh: 'logos:git', fresh: 'logos:aws' }
    tags: { keys: { level: { type: level }, state: { type: string, icons: { ok: own } }, latter: { type: string } } }
    groups: { api: { label: API 2 }, ui: { label: UI }, now: {} }
    relations: { depends: ['$a --> $b', '$a --> $k', '$a --> 無い'], chain: ['$c --> $d'] }
---
# R

## A $a

- [x] 本文の **飾り** を変える
- 詳細 :own: #state:ok #level:2 #y:1
  > 後の行 :own:
- グループ %api $new
- 区切り
- 残る #z:[a](v)

## B $b

- 中身 $m

  続き $x^3$ と ![図](b.png) と :fresh:

  次の行

  | a | b |
  | - | - |
  | 1 | 3 |

  \`\`\`ts
  let a = 2;
  same();
  \`\`\`

- 足した

## C $c

- c
  > **印**
- 動く話

## 種類 $k

## D $d
`,
    types: { './types.yaml': { level: { type: 'integer', max: 5 } } },
    logos: { './own.svg': '<svg id="x"/>' },
};

describe('diffDocuments', () => {
    it('2 つの入口から同じものが出る', () => {
        expect(markdag.diffDocuments).toBe(core.diffDocuments);
        expect(markdag.visibleDiff).toBe(core.visibleDiff);
    });

    it('原文の文字でも DiffInput でも渡せる', () => {
        const diff = diffDocuments(BEFORE, AFTER);
        expect(diff.summary).toEqual({ added: 1, removed: 1, changed: 3, moved: 0, relationsAdded: 0, relationsRemoved: 0, relationsChanged: 0, frontmatter: 0 });
        expect(diff.nodes.map(({ id, baseId, status, label }) => [id, baseId, status, label])).toEqual([
            [4, 4, 'changed', 'ボタンを作る'],
            [6, 7, 'changed', '確認の処理を作る'],
            [7, null, 'added', '失敗を記録する'],
            [9, 9, 'changed', 'スマホでテストする'],
        ]);
        expect(diffDocuments({ source: BEFORE }, { source: AFTER })).toStrictEqual(diff);
        expect(diffDocuments(BEFORE, { source: AFTER, types: undefined, icons: {}, logos: {} })).toStrictEqual(diff);
    });

    it('同じドキュメントなら、差分は空で、番号の対応だけが入る', () => {
        const diff = diffDocuments(AFTER, AFTER);
        expect(diff.matches).toEqual(parseDocument(AFTER).nodes.map(({ id }) => [id, id]));
        expect({ ...diff, matches: [] }).toEqual({
            nodes: [],
            removed: [],
            relations: { added: [], removed: [], changed: [], unchanged: 0 },
            frontmatter: [],
            definitions: { groups: { added: [], removed: [], changed: [] }, tagKeys: { added: [], removed: [], changed: [] }, iconAliases: { added: [], removed: [], changed: [] }, groupOrder: null },
            external: [],
            diagnostics: { added: [], resolved: [] },
            matches: [],
            summary: { added: 0, removed: 0, changed: 0, moved: 0, relationsAdded: 0, relationsRemoved: 0, relationsChanged: 0, frontmatter: 0 },
            sourceChanged: false,
            limited: false,
        });
    });

    it('外のファイルの中身と SVG の違いが届く', () => {
        const { external, definitions } = diffDocuments(FULL_BASE, FULL_NEXT);
        expect(external).toEqual([
            { kind: 'types', ref: './types.yaml', status: 'changed' },
            { kind: 'logo', ref: './own.svg', status: 'changed' },
        ]);
        expect(definitions.tagKeys.changed.map(({ key }) => key)).toEqual(['level']);
    });

    // 境界では有限でない数や undefined を印にして運ぶので、使う人の手元で元の値に戻ることを確かめる
    it('frontmatter の値は、parseDocument が返すものと同じ値で返る', () => {
        const values = ['.nan', '.inf', '-.inf', '', '1.5', "'1'", '[1, .nan, null, { a: .inf }]', '{ $number: NaN }', '{ $object: [[a, 1]] }', '{ $undefined: true }', '2024-01-02'];
        const page = (value: string): string => `---\nx: ${value}\n---\n# R\n`;
        const valueOf = (value: string): unknown => parseDocument(page(value)).frontmatter.x;
        for (const value of values) {
            const added = diffDocuments('# R\n', page(value)).frontmatter;
            expect(added).toStrictEqual([{ path: ['x'], to: valueOf(value) }]);
            const removed = diffDocuments(page(value), '# R\n').frontmatter;
            expect(removed).toStrictEqual([{ path: ['x'], from: valueOf(value) }]);
            expect(diffDocuments(page(value), `${page(value)}\n`).frontmatter).toEqual([]);
        }
        expect(diffDocuments(page('.inf'), page('.nan')).frontmatter).toStrictEqual([{ path: ['x'], from: Infinity, to: NaN }]);
    });

    it('外のファイルのキーと値が、境界の印に似ていても、そのまま比べる', () => {
        const source = '---\nmarkdag:\n    types: { $ref: $object }\n    tags: { keys: { level: { type: level } } }\n---\n# R\n';
        const typed = (max: number): DiffInput => ({ source, types: { $object: { level: { type: 'number', max } } } });
        const changed = diffDocuments(typed(1), typed(Infinity));
        expect(changed.external).toEqual([{ kind: 'types', ref: '$object', status: 'changed' }]);
        expect(changed.definitions.tagKeys.changed.map(({ key }) => key)).toEqual(['level']);
        expect(diffDocuments(typed(1), typed(1)).external).toEqual([]);
        const logo = (svg: string): DiffInput => ({ source: '---\nmarkdag:\n    icons: { own: ./own.svg }\n---\n# R :own:\n', logos: { './own.svg': svg } });
        expect(diffDocuments(logo('<svg/>'), logo('<svg></svg>')).summary.changed).toBe(1);
    });

    it('形の違う入力は MarkdagError', () => {
        const wrong: unknown[] = [null, undefined, 42, [], {}, { source: 1 }, { source: '', types: 1 }, { source: '', logos: { a: 1 } }];
        for (const input of wrong) {
            for (const run of [() => diffDocuments(input as string, ''), () => diffDocuments('', input as string)]) {
                expect(run, JSON.stringify(input)).toThrow(MarkdagError);
            }
        }
    });
});

describe('visibleDiff', () => {
    const everything = (source: string): DiffVisibility => ({ nodes: parseDocument(source).nodes, folded: [], detailsHidden: [], tagsHidden: [] });

    it('parseDocument のノードをそのまま渡して、閉じた枝の中を数える', () => {
        const diff = diffDocuments(BEFORE, AFTER);
        const open = visibleDiff(diff, everything(AFTER));
        expect(open).toEqual({
            nodes: [
                { id: 4, shown: [{ kind: 'task', surface: 'node' }], hidden: [] },
                { id: 6, shown: [{ kind: 'task', surface: 'node' }], hidden: [] },
                { id: 7, shown: [], hidden: [] },
                { id: 9, shown: [{ kind: 'content', surface: 'node' }], hidden: [] },
            ],
            removed: [5],
            movedFrom: [],
            closed: [],
            visible: 5,
            hidden: 0,
            relations: [],
        });
        const closed = visibleDiff(diff, { ...everything(AFTER), folded: [2, 5] });
        expect(closed.closed).toEqual([
            { id: 2, added: 0, changed: 1, moved: 0, removed: 1 },
            { id: 5, added: 1, changed: 1, moved: 0, removed: 0 },
        ]);
        expect([closed.visible, closed.hidden]).toEqual([1, 4]);
    });

    it('子が全部消えて開閉の丸がなくなった枝も、閉じていると渡されれば閉じた枝として数える', () => {
        const after = '# R\n\n## P\n';
        const visible = visibleDiff(diffDocuments('# R\n\n## P\n\n- Gone\n', after), { ...everything(after), folded: [2] });
        expect(visible.closed).toEqual([{ id: 2, added: 0, changed: 0, moved: 0, removed: 1 }]);
        expect([visible.visible, visible.hidden, visible.removed]).toEqual([0, 1, []]);
    });

    it('差分と見えている状態を変えず、差分に特別な値が入っていても数えられる', () => {
        const diff = diffDocuments(FULL_BASE, { ...FULL_NEXT, source: FULL_NEXT.source.replace('title: 後', 'title: .nan\nodd: { $undefined: true }') });
        const state = everything(FULL_NEXT.source);
        const kept = structuredClone([diff, state]);
        const visible = visibleDiff(diff, state);
        const { added, removed, changed, moved } = diff.summary;
        expect(visible.visible + visible.hidden).toBe(added + removed + changed + moved);
        expect([diff, state]).toStrictEqual(kept);
    });

    it('知らない番号は無視し、形の違う入力は MarkdagError', () => {
        const diff = diffDocuments(BEFORE, AFTER);
        const state = everything(AFTER);
        expect(visibleDiff(diff, { ...state, folded: [0, 999], detailsHidden: [500], tagsHidden: [500] })).toEqual(visibleDiff(diff, state));
        for (const wrong of [null, undefined, 1, {}, { ...state, folded: ['a'] }, { ...state, folded: [1.5] }, { ...state, nodes: 1 }, { ...state, nodes: [null] }]) {
            expect(() => visibleDiff(diff, wrong as DiffVisibility), JSON.stringify(wrong)).toThrow(MarkdagError);
        }
        for (const wrong of [null, undefined, 1, {}, { ...diff, nodes: 1 }, { ...diff, nodes: [null] }, { ...diff, removed: undefined }]) {
            expect(() => visibleDiff(wrong as DocumentDiff, state), JSON.stringify(wrong)?.slice(0, 40)).toThrow(MarkdagError);
        }
    });

    // 場所は欄の名前か添字の並び。value が undefined なら、その欄を外す
    const changed = (diff: DocumentDiff, path: ReadonlyArray<string | number>, value: unknown): DocumentDiff => {
        const copy = structuredClone(diff);
        const owner = path.slice(0, -1).reduce<Record<string | number, unknown>>((at, key) => at[key] as Record<string | number, unknown>, copy as unknown as Record<string, unknown>);
        const last = path.at(-1) as string | number;
        if (value === undefined) delete owner[last];
        else owner[last] = value;
        return copy;
    };
    // 動いたノード、消えたノード、足した・消した・種類の変わった線が 1 つずつある差分
    const lines = (relations: string): string => `---\nmarkdag:\n    relations: { ${relations} }\n---\n`;
    const MOVED_BASE = `${lines("depends: ['$a --> $b', '$b --> $c']")}# R\n\n- A $a\n  - D $d\n- B $b\n- C $c\n- 消える\n`;
    const MOVED_NEXT = `${lines("depends: ['$a --> $c'], chain: ['$a --> $b']")}# R\n\n- A $a\n- B $b\n  - D $d\n- C $c\n`;
    const movedDiff = (): DocumentDiff => {
        const diff = diffDocuments(MOVED_BASE, MOVED_NEXT);
        const { added, removed, changed: kinds } = diff.relations;
        expect([diff.nodes[0]?.move?.from.parent?.label, diff.removed.length, added.length, removed.length, kinds.length]).toEqual(['A', 1, 1, 1, 1]);
        return diff;
    };

    it('数えるのに使う欄は、どれを外しても、別の形にしても、invalid-input', () => {
        const diff = movedDiff();
        const state = everything(MOVED_NEXT);
        const side = (path: Array<string | number>) => [path, [...path, 'side'], [...path, 'id']];
        const ends = (status: string) => [['relations', status], ...side(['relations', status, 0, 'source']), ...side(['relations', status, 0, 'target'])];
        const used: Array<Array<string | number>> = [
            ['nodes'],
            ...['id', 'baseId', 'counted', 'status', 'changes'].map((name) => ['nodes', 0, name]),
            ['nodes', 0, 'move', 'from'],
            ...side(['nodes', 0, 'move', 'from', 'parent']),
            ['removed'],
            ...['baseId', 'counted', 'at'].map((name) => ['removed', 0, name]),
            ...side(['removed', 0, 'at', 'parent']),
            ['relations'],
            ...['added', 'removed', 'changed'].flatMap(ends),
        ];
        for (const path of used) {
            // 配列と文字は、どの欄の形とも違う (配列の欄は、中身の形が違う)
            for (const value of [undefined, ['x'], 'x']) {
                expect(() => visibleDiff(changed(diff, path, value), state), `${path.join('.')} = ${JSON.stringify(value)}`).toThrow(expect.objectContaining({ code: 'invalid-input', functionName: 'visible_diff' }));
            }
        }
        for (const path of [['nodes', 0], ['nodes', 0, 'move'], ['removed', 0], ['relations', 'added', 0]]) {
            expect(() => visibleDiff(changed(diff, path, 'x'), state), path.join('.')).toThrow(expect.objectContaining({ code: 'invalid-input' }));
        }
        for (const path of [['nodes', 0], ['removed'], ['removed', 0], ['relations'], ['relations', 'changed', 0]]) {
            expect(() => visibleDiff(changed(diff, path, null), state), path.join('.')).toThrow(expect.objectContaining({ code: 'invalid-input' }));
        }
    });

    it('数えるのに使わない欄は、形が違っても結果に影響しない', () => {
        const diff = movedDiff();
        const state = everything(MOVED_NEXT);
        const expected = visibleDiff(diff, state);
        const used = { nodes: true, removed: true, relations: true };
        for (const name of Object.keys(diff).filter((name) => !(name in used))) {
            for (const value of [undefined, null, 'x']) expect(visibleDiff(changed(diff, [name], value), state), name).toEqual(expected);
        }
        for (const path of [['nodes', 0, 'label'], ['nodes', 0, 'kind'], ['nodes', 0, 'content'], ['nodes', 0, 'move', 'to'], ['nodes', 0, 'move', 'from', 'after'], ['removed', 0, 'label'], ['relations', 'added', 0, 'kind'], ['relations', 'unchanged']]) {
            for (const value of [undefined, 1n, ['x']]) expect(visibleDiff(changed(diff, path, value), state), path.join('.')).toEqual(expected);
        }
    });
});

// ---- 型と実際の欄 ----
// 欄の名前を型から書き出し (足りない名前も余分な名前も型の検査が落とす)、実際に返った欄と突き合わせる

type FieldsOf<T> = Record<keyof T, true>;
type PartOf<K extends ContentPart['kind']> = Extract<ContentPart, { kind: K }>;

const names = (fields: object): string[] => Object.keys(fields).sort();
// いくつもの値に出てきた欄を合わせたもの
const found = (values: readonly object[]): string[] => [...new Set(values.flatMap((value) => Object.keys(value)))].sort();
const present = <T>(values: ReadonlyArray<T | null | undefined>): T[] => values.filter((value) => value !== null && value !== undefined) as T[];

describe('型に書いた欄と、実際に返る欄が同じ', () => {
    const diffOf = (): DocumentDiff => diffDocuments(FULL_BASE, FULL_NEXT);
    const DIFF: FieldsOf<DocumentDiff> = { nodes: true, removed: true, relations: true, frontmatter: true, definitions: true, external: true, diagnostics: true, matches: true, summary: true, sourceChanged: true, limited: true };
    const NODE: FieldsOf<NodeDiff> = { id: true, baseId: true, line: true, label: true, kind: true, counted: true, status: true, match: true, changes: true, nodeKind: true, content: true, format: true, details: true, tags: true, task: true, milestone: true, groups: true, refId: true, icons: true, fold: true, move: true };
    const TAG: FieldsOf<NonNullable<NodeDiff['tags']>[number]> = { key: true, status: true, added: true, removed: true, links: true };
    const TAG_LINK: FieldsOf<TagLinkChange> = { value: true, from: true, to: true };
    const TARGET: FieldsOf<LinkTarget> = { href: true, title: true };
    const REMOVED: FieldsOf<RemovedNode> = { baseId: true, line: true, label: true, kind: true, counted: true, at: true };
    const PLACE: FieldsOf<Place> = { parent: true, after: true };
    const REF: FieldsOf<NodeRef> = { side: true, id: true, label: true };
    const LINE: FieldsOf<RelationRef> = { index: true, kind: true, source: true, target: true };
    const LINE_CHANGE: FieldsOf<RelationChange> = { index: true, source: true, target: true, from: true, to: true };
    const VALUE: FieldsOf<ValueChange> = { path: true, from: true, to: true };
    const KEYED: FieldsOf<KeyedChanges> = { added: true, removed: true, changed: true };
    const KINDS: Record<ChangeKind, true> = { 'node-kind': true, content: true, format: true, details: true, tag: true, 'tag-link': true, task: true, milestone: true, group: true, 'ref-id': true, icon: true, fold: true };
    const PARTS: { [K in ContentPart['kind']]: FieldsOf<PartOf<K>> } = {
        text: { kind: true, op: true, text: true },
        break: { kind: true, op: true },
        open: { kind: true, op: true, of: true },
        close: { kind: true, op: true, of: true },
        math: { kind: true, op: true, tex: true, block: true },
        image: { kind: true, op: true, src: true, alt: true },
        icon: { kind: true, op: true, alias: true },
        code: { kind: true, op: true, baseLanguage: true, language: true, lines: true },
    };
    const VISIBLE: FieldsOf<VisibleDiff> = { nodes: true, removed: true, movedFrom: true, closed: true, visible: true, hidden: true, relations: true };

    it('全部の種類の変化が例に入っている', () => {
        const diff = diffOf();
        expect([...new Set(diff.nodes.flatMap(({ changes }) => changes.map(({ kind }) => kind)))].sort()).toEqual(names(KINDS));
        expect([...new Set(diff.nodes.map(({ status }) => status))].sort()).toEqual(['added', 'changed', 'moved']);
        expect(Math.min(diff.relations.added.length, diff.relations.removed.length, diff.relations.changed.length, diff.relations.unchanged)).toBeGreaterThan(0);
        expect(Math.min(diff.diagnostics.added.length, diff.external.length, diff.removed.length)).toBeGreaterThan(0);
        for (const keyed of [diff.definitions.groups, diff.definitions.tagKeys, diff.definitions.iconAliases]) {
            expect(Math.min(keyed.added.length, keyed.removed.length, keyed.changed.length)).toBeGreaterThan(0);
        }
    });

    it('ドキュメントの単位の欄', () => {
        const diff = diffOf();
        const { relations, definitions } = diff;
        expect(names(diff)).toEqual(names(DIFF));
        expect(found([...relations.added, ...relations.removed])).toEqual(names(LINE));
        expect(found(relations.changed)).toEqual(names(LINE_CHANGE));
        expect(found(diff.frontmatter)).toEqual(names(VALUE));
        expect(names(definitions)).toEqual(['groupOrder', 'groups', 'iconAliases', 'tagKeys']);
        expect(found([definitions.groups, definitions.tagKeys, definitions.iconAliases])).toEqual(names(KEYED));
        expect(found(definitions.groups.changed)).toEqual(['from', 'key', 'to']);
        expect(definitions.groupOrder).toEqual({ from: ['ui', 'api'], to: ['api', 'ui'] });
        expect(found(diff.external)).toEqual(['kind', 'ref', 'status']);
    });

    it('ノードの欄', () => {
        const diff = diffOf();
        const places = [...diff.removed.map(({ at }) => at), ...present(diff.nodes.map(({ move }) => move)).flatMap(({ from, to }) => [from, to])];
        expect(found(diff.nodes)).toEqual(names(NODE));
        expect(found(diff.removed)).toEqual(names(REMOVED));
        expect(found(places)).toEqual(names(PLACE));
        expect(found(present(places.flatMap(({ parent, after }) => [parent, after])))).toEqual(names(REF));
        const one = <K extends keyof NodeDiff>(name: K): string[] => found(present(diff.nodes.map((node) => node[name])) as object[]);
        for (const name of ['nodeKind', 'format', 'task', 'milestone', 'refId', 'fold'] as const) expect(one(name), name).toEqual(['from', 'to']);
        expect(one('details')).toEqual(['content', 'format', 'lines']);
        expect(one('groups')).toEqual(['effective', 'own']);
        expect(one('move')).toEqual(['from', 'kind', 'to']);
        const tags = present(diff.nodes.map((node) => node.tags)).flat();
        const links = tags.flatMap((tag) => tag.links ?? []);
        expect(found(tags)).toEqual(names(TAG));
        expect(found(links)).toEqual(names(TAG_LINK));
        expect(found(present(links.flatMap(({ from, to }) => [from, to])))).toEqual(names(TARGET));
        expect(found(present(diff.nodes.map(({ icons }) => icons)).flat())).toEqual(['added', 'redefined', 'removed', 'surface']);
        // タスクでない側と $id のない側は null、マイルストーンは真偽
        expect(diff.nodes.find(({ task }) => task)?.task).toEqual({ from: 'todo', to: 'done' });
        expect(diff.nodes.find(({ milestone }) => milestone)?.milestone).toEqual({ from: true, to: false });
        expect(diff.nodes.find(({ fold }) => fold)?.fold).toEqual({ from: 1, to: 0 });
    });

    it('中身の欄', () => {
        const parts = present(diffOf().nodes.map(({ content }) => content)).flatMap((content) => content.parts);
        for (const kind of Object.keys(PARTS) as Array<ContentPart['kind']>) {
            expect(found(parts.filter((part) => part.kind === kind)), kind).toEqual(names(PARTS[kind]));
        }
        const lines = parts.flatMap((part) => (part.kind === 'code' ? part.lines : []));
        expect(new Set(lines.map(({ op }) => op))).toEqual(new Set(['equal', 'delete', 'change']));
        for (const line of lines) expect(names(line)).toEqual(line.op === 'change' ? ['op', 'parts'] : ['op', 'text']);
    });

    it('見えている差分の欄', () => {
        const nodes = parseDocument(FULL_NEXT.source).nodes;
        const visible = visibleDiff(diffOf(), { nodes, folded: [2], detailsHidden: [], tagsHidden: [] });
        expect(names(visible)).toEqual(names(VISIBLE));
        expect(found(visible.nodes)).toEqual(['hidden', 'id', 'shown']);
        expect(found(visible.closed)).toEqual(['added', 'changed', 'id', 'moved', 'removed']);
        expect(found(visible.relations)).toEqual(['index', 'source', 'status', 'target']);
        expect(found(visible.relations.map(({ source }) => source))).toEqual(['id', 'side']);
    });
});

// wasm を外すので最後に置き、読み直してから終える
describe('init の前', () => {
    it('WasmNotReadyError を投げる', async () => {
        const diff = diffDocuments(BEFORE, AFTER);
        reset();
        try {
            expect(() => diffDocuments('', '')).toThrow(WasmNotReadyError);
            expect(() => visibleDiff(diff, { nodes: [], folded: [], detailsHidden: [], tagsHidden: [] })).toThrow(WasmNotReadyError);
        } finally {
            await initFromFile(fileURLToPath(new URL('../target/wasm32-unknown-unknown/release/markdag_wasm.wasm', import.meta.url)));
        }
    });
});
