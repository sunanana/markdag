// 差分の印のために組み立て直したコードの色付けが、ノードの飾りの控えを使わず、変えないことを確かめる
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderDocument } from '../src/model/model';
import { loadDecorators, resetDecoratorLoads } from '../src/parse/decorators';
import { CODE_STYLE_URL, highlightCode } from '../src/parse/document';

describe('組み立て直したコードの色付け', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        resetDecoratorLoads();
    });

    it('毎回ライブラリを呼び、ノードのコードの控えは使わず、消さない', async () => {
        const highlight = vi.fn((code: string) => ({ value: `<i>${code}</i>` }));
        const hljs = { versionString: '11.11.1', getLanguage: (name: string) => name === 'js', highlight };
        await loadDecorators({ styleUrls: [CODE_STYLE_URL] }, async () => {
            vi.stubGlobal('hljs', hljs);
            return hljs;
        });
        const source = '# R\n\n- 一\n\n  ```js\n  x\n  ```\n';
        renderDocument(source);
        expect(highlight).toHaveBeenCalledTimes(1);
        const [code] = highlight.mock.calls[0] ?? [];
        for (let turn = 0; turn < 3; turn += 1) expect(highlightCode(code ?? '', 'js')).toBe(`<i>${code}</i>`);
        expect(highlight).toHaveBeenCalledTimes(4);
        renderDocument(source);
        expect(highlight).toHaveBeenCalledTimes(4);
        expect(highlightCode('x', 'rb')).toBeNull();
    });
});
