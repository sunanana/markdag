// タグの並ぶ向きの設定 (frontmatter の markdag.tags.direction) が、モデルの tagDirection になるまで。図の見た目は e2e が見る。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as core from '../src/core';
import { emptyModel, renderDocument } from '../src/model/model';
import { callJson } from '../src/wasm/boundary';

const document = (settings: string): string => `---\nmarkdag:\n${settings}---\n# R\n- a #k:v\n`;
const modelOf = (source: string): core.GraphModel => renderDocument(source).model;
const schemaAt = (path: string): string => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

describe('markdag.tags.direction', () => {
    it('型はいつも TB か LR', () => {
        expectTypeOf<core.GraphModel['tagDirection']>().toEqualTypeOf<'TB' | 'LR'>();
    });

    it('書いていなければ TB', () => {
        for (const source of ['# R\n- a #k:v\n', document(''), document('    tags:\n'), document('    tags:\n        display: hover\n'), document('    direction: LR\n')]) {
            expect(modelOf(source).tagDirection, source).toBe('TB');
        }
        expect(emptyModel().tagDirection).toBe('TB');
        expect(core.buildModel([], {}).tagDirection).toBe('TB');
    });

    it('書いた向きになり、図の向きとは別に決まる', () => {
        for (const direction of ['TB', 'LR'] as const) {
            const model = modelOf(document(`    tags:\n        direction: ${direction}\n`));
            expect(model.tagDirection).toBe(direction);
            expect(model.direction).toBeUndefined();
            expect(model.diagnostics).toEqual([]);
            expect(core.buildModel([], { markdag: { tags: { direction } } }).tagDirection).toBe(direction);
        }
        const both = modelOf(document('    direction: TB\n    tags:\n        direction: LR\n'));
        expect([both.direction, both.tagDirection]).toEqual(['TB', 'LR']);
    });

    it('誤った値は、使える値を知らせて TB にする', () => {
        for (const [written, shown] of [
            ['RL', '"RL"'],
            ['lr', '"lr"'],
            ['LRR', '"LRR"'],
            ['1', '1'],
        ]) {
            const model = modelOf(document(`    tags:\n        direction: ${written}\n`));
            expect(model.tagDirection, written).toBe('TB');
            expect(model.diagnostics, written).toEqual([
                {
                    severity: 'warning',
                    code: 'option-invalid',
                    message: expect.stringContaining(`(${shown})`),
                    hint: expect.any(String),
                    at: { line: 4, column: 20, length: written?.length },
                },
            ]);
            expect(model.diagnostics[0]?.message).toContain('markdag.tags.direction');
        }
    });

    it('tags の知らないキーの案内に direction が入る', () => {
        const [issue] = modelOf(document('    tags:\n        directon: LR\n')).diagnostics;
        expect(issue).toMatchObject({ code: 'option-unknown', message: 'markdag.tags のキー「directon」は使えません (display, direction, lint, unknownKey, keys)', hint: 'もしかして「direction」' });
    });

    it('markdag の外に書いた direction の案内は、図の向きのまま', () => {
        const [issue] = modelOf('---\ndirection: LR\nmarkdag:\n---\n# R\n').diagnostics;
        expect(issue).toMatchObject({ code: 'option-misplaced', message: '「direction」は frontmatter の markdag の下に書いてください。この位置では無視します' });
        const [near] = modelOf('---\ndirecion: LR\nmarkdag:\n---\n# R\n').diagnostics;
        expect(near).toMatchObject({ code: 'option-unknown', hint: 'もしかして「direction」(markdag の下に書きます)' });
    });

    it('境界の JSON には、書いてあるときだけ出る', () => {
        const raw = (frontmatter: object): object => callJson<object>('build_model', { nodes: [], frontmatter, source: null, types: null, hooks: null, icons: null });
        expect(raw({ markdag: {} })).not.toHaveProperty('tagDirection');
        expect(raw({ markdag: { tags: { direction: 'x' } } })).not.toHaveProperty('tagDirection');
        expect(raw({ markdag: { tags: { direction: 'TB' } } })).toHaveProperty('tagDirection', 'TB');
    });

    it('JSON Schema の 2 つのファイルは同じ内容', () => {
        expect(schemaAt('../src/model/frontmatter.schema.json')).toBe(schemaAt('../crates/markdag-core/src/model/frontmatter.schema.json'));
    });
});
