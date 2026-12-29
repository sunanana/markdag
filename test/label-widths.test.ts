// 枠のラベルの幅の控え (LabelWidths): 測り直す所と、測り直さない所
import { expect, test, vi } from 'vitest';
import { LabelWidths } from '../src/view/measured';

test('同じ文字のラベルは測り直さず、変わったラベルだけを測る', () => {
    const widths = new LabelWidths();
    const measure = vi.fn((group: number) => group * 10);
    expect(widths.widthsOf([[1, '設計'], [2, '開発']], measure)).toEqual(new Map([[1, 10], [2, 20]]));
    measure.mockClear();
    expect(widths.widthsOf([[1, '設計'], [2, '公開']], measure)).toEqual(new Map([[1, 10], [2, 20]]));
    expect(measure.mock.calls).toEqual([[2]]);
});

test('隠れている間に 0 と測ったラベルは、見えてから測り直す', () => {
    const widths = new LabelWidths();
    widths.widthsOf([[1, '開発']], () => 0);
    expect(widths.settle(() => 0)).toBe(false);
    expect(widths.widthsOf([[1, '開発']], () => 60)).toEqual(new Map([[1, 60]]));
});
