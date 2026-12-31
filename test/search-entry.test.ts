// 図の中の検索の、公開する名前と型の形を確かめる: 2 つの入口が同じものを出すこと、編集の層とつなぐ内側の口が公開の型に出ないこと、
// 検索を切るオプションが 3 つの使い方 (render、mountEditor、単体 HTML) にあり、ほかの公開の型にメンバーが増えていないこと。
// 型のテスト (expectTypeOf) は実行では何もしない。型の検査は tsc (npm run typecheck) が行う
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as core from '../src/core';
import type { DiagramSearch, MarkdagDiagram, MarkdagView, RenderOptions, StandaloneViewOptions } from '../src/core';
import type { EditorOptions } from '../src/editor';
import * as entry from '../src/index';
import type { DiagramSearch as EntrySearch } from '../src/index';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const INTERNAL_NAMES = ['SearchHost', 'SearchKeep', 'SearchLink', 'connectSearchHost', 'tagValueText'];

describe('検索の公開の API', () => {
    it('2 つの入口が同じ attachSearch を出し、違いは core だけが出す編集の層との口だけ', () => {
        expect(entry.attachSearch).toBe(core.attachSearch);
        const names = Object.keys(entry);
        expect(Object.keys(core).filter((name) => !names.includes(name)).sort()).toEqual(['connectSearchHost', 'tagValueText']);
        expect(names.filter((name) => !(name in core))).toEqual([]);
    });

    it('型: attachSearch は図だけを受け、返す検索は isOpen、open、close、destroy だけを持つ', () => {
        expectTypeOf(core.attachSearch).toEqualTypeOf<(view: MarkdagView) => DiagramSearch>();
        expectTypeOf<DiagramSearch>().toEqualTypeOf<{ readonly isOpen: boolean; open(): void; close(): void; destroy(): void }>();
        expectTypeOf<EntrySearch>().toEqualTypeOf<DiagramSearch>();
        expect(core.attachSearch.length).toBe(1);
    });

    it('型: 検索を切る search は、render、mountEditor、単体 HTML のオプションにあり、省ける。描いた図には何も足さない', () => {
        expectTypeOf<RenderOptions['search']>().toEqualTypeOf<boolean | undefined>();
        expectTypeOf<EditorOptions['search']>().toEqualTypeOf<boolean | undefined>();
        expectTypeOf<StandaloneViewOptions['search']>().toEqualTypeOf<boolean | undefined>();
        expectTypeOf<Record<never, never>>().toExtend<StandaloneViewOptions>();
        expectTypeOf<keyof MarkdagDiagram>().toEqualTypeOf<'view' | 'diagnostics' | 'source' | 'update' | 'clearDiff' | 'getDiff' | 'getVisibleDiff' | 'toggleTasks' | 'fit' | 'expandAll' | 'resetFold' | 'destroy'>();
    });

    // ビルドした型は古いことがあるので、今のソースから書き出して見る
    it('書き出す型に attachSearch と DiagramSearch があり、編集の層との口の名前はどのファイルにも出ない', () => {
        const out = mkdtempSync(join(tmpdir(), 'markdag-search-types-'));
        try {
            const built = spawnSync(process.execPath, [join(ROOT, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', out], { cwd: ROOT, encoding: 'utf8' });
            expect(built.status, built.stdout).toBe(0);
            const files = readdirSync(out, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.d.ts'));
            const texts = new Map(files.map((name) => [name, readFileSync(join(out, name), 'utf8')]));
            for (const name of ['core.d.ts', 'index.d.ts']) expect(texts.get(name), name).toMatch(/attachSearch[\s\S]*DiagramSearch/);
            expect([...texts].filter(([, text]) => INTERNAL_NAMES.some((word) => text.includes(word))).map(([name]) => name)).toEqual([]);
        } finally {
            rmSync(out, { recursive: true, force: true });
        }
    });
});
