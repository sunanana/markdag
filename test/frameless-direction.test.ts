import { describe, expect, it } from 'vitest';
import { buildModel, parseDocument } from '../src/index';
import type { LayoutInput } from '../src/layout/input-types';
import { layoutDocument, type DocumentLayout } from '../src/layout/layout';

// 枠のないグループに書いた direction を、公開の包み (wasm の build_model と layout_document) を通して読む
// (作った図を見る 5/18 の決定 b、関門の直す 3。design.md 4.1 の「枠のないグループの範囲」)。
// U3 の warning が届かないこと、向きが nodeDirections に届くこと、見えない枠が frames に入らない (描く側に届かない) ことを見る。
// 配置の細部は Rust の試験 (crates/markdag-core/tests/frameless_direction.rs) が見る。
// 入力の Markdown は計画の確認用の見本 (tools/samples/build/u3-no-boundary.md) の写し

function u3(boundary: string | undefined): string {
    return [
        '---',
        'title: 枠のないグループに向きを書く',
        'markdag:',
        '    direction: TB',
        '    relations:',
        '        chain:',
        '            - 設計 --> 実装',
        '    groups:',
        '        design:',
        '            label: 設計チーム',
        '            color: "#3B7DD8"',
        ...(boundary === undefined ? [] : [`            boundary: ${boundary}`]),
        '            direction: LR',
        '        build:',
        '            label: 開発チーム',
        '            color: "#8A5FC2"',
        '            boundary: true',
        '            direction: LR',
        '---',
        '',
        '# 新機能',
        '',
        '## 設計 %design',
        '### 画面設計',
        '### API設計',
        '',
        '## 実装 %build',
        '### フロントエンド',
        '### バックエンド',
        '',
    ].join('\n');
}

function lay(source: string): { model: ReturnType<typeof buildModel>; layout: DocumentLayout; id: (label: string) => number } {
    const parsed = parseDocument(source);
    const model = buildModel(parsed.nodes, parsed.frontmatter, source);
    const input: LayoutInput = {
        name: 'frameless-direction',
        nodes: parsed.nodes.map((node) => ({
            id: node.id,
            label: node.refText,
            width: [...node.refText].length * 8 + 16,
            height: 20 + (node.html.match(/\n/g)?.length ?? 0) * 14,
            groups: node.groups,
        })),
        treeEdges: parsed.nodes.flatMap((node) => (node.parent === null ? [] : [{ source: node.parent, target: node.id }])),
        relations: model.relations,
        suppressRootLine: model.suppressRootLine,
        folded: [],
    };
    const layout = layoutDocument(input, model, model.direction === undefined ? {} : { direction: model.direction });
    const id = (label: string): number => {
        const found = parsed.nodes.filter((node) => node.refText === label);
        expect(found, `「${label}」のノードがちょうど 1 つ`).toHaveLength(1);
        return found[0]!.id;
    };
    return { model, layout, id };
}

describe('枠のないグループの direction (直す 3)', () => {
    for (const [name, boundary] of [
        ['boundary を書かない', undefined],
        ['boundary: false (凡例の目で隠した形)', 'false'],
    ] as const) {
        it(`${name}: group-invalid の warning がなく、向きが nodeDirections に届き、見えない枠は frames に入らない`, () => {
            const { model, layout, id } = lay(u3(boundary));
            expect(model.diagnostics.filter((item) => item.code === 'group-invalid')).toEqual([]);
            for (const label of ['設計', '画面設計', 'API設計']) expect(layout.nodeDirections.get(id(label)), label).toBe('LR');
            expect(layout.nodeDirections.get(id('新機能'))).toBe('TB');
            expect(layout.frames.map((frame) => frame.group.id)).toEqual(['build']);
        });
    }
});
