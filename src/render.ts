// Markdown の文字列を受け取り、渡された要素の中に図を描く。
// 解析、モデルの組み立て、描画をつなぎ、スタイルシートの差し込みと、数式やコードの色付けに要る外部のスタイルシートの読み込みを受け持つ。
// 原文はここが持ち、タスクの項目のクリックと、いくつかのタスクをまとめて進める口 (toggleTasks) では原文を書き換えて描き直す。
// 解析とモデルの組み立ては Rust (wasm) を呼ぶので、先に init を待つ。
import { createRenderBridge } from './bridge';
import type { HookEvent, HookModule } from './model/hooks';
import { renderDocument, type Diagnostic, type ModelOptions } from './model/model';
import { toggleTask, type ParsedDocument } from './parse/document';
import { givesCode, recordRedraw, type RedrawRecord, repeatsRedraw } from './parse/redraw-record';
import { discard } from './run-all';
import { attachSearch } from './search/attach';
import styleSheet from './style.css?inline';
import { hostOf } from './view/host';
import type { IconResolver } from './view/icon-resolver';
import { MarkdagView, type ViewHooks, type ViewOptions } from './view/view';

export interface RenderOptions extends Partial<ViewOptions>, ModelOptions, Pick<ViewHooks, 'onFoldChange' | 'onLayout' | 'onTransform'> {
    // 図のスタイルシートを、ページの head に差し込むか。自分でスタイルシートを読み込むページでは false にする
    injectStyle?: boolean;
    // 図の中の検索 (⌘F、macOS 以外は Ctrl+F) を使うか。既定は true。false では ⌘F をブラウザの検索に任せる
    search?: boolean;
    // タスクの項目のクリックなどで、原文が書き換わったときに呼ぶ
    onChange?: (markdown: string) => void;
    // 呼び出し側のコードが直接渡すフック。文書の宣言 (markdag.hooks) とは関係なく動き、宣言したフックのあとに呼ばれる
    hooks?: HookModule | HookModule[];
    // ロゴの SVG を引く関数 (ref は文書に書いたとおりの set:name か相対パス)。同期で返せば最初の描画から入り、
    // Promise なら解決後にそのロゴを使う所だけ描き直す。null、reject、throw は引けなかった (文字のまま)。同じ ref は 1 度だけ問い合わせる。
    // 省くとロゴを引かない (文字のまま)。既定の resolver は持たない
    resolveIcon?: IconResolver;
    // フックの実行中に出た診断 (操作の取りやめ、フックの失敗、ロゴの解決の失敗)。描いた時点の診断は update の戻り値と diagnostics が持つ
    onDiagnostic?: (diagnostic: Diagnostic) => void;
    onHookError?: (error: unknown, info: { event: HookEvent; ref: string }) => void;
}

export interface MarkdagDiagram {
    readonly view: MarkdagView;
    // 最後に描いた文書の診断
    readonly diagnostics: Diagnostic[];
    // 今の原文 (タスクのクリックと update で書き換わる。transformSource が差し替える前のもの)。
    // update を beforeUpdate が取りやめたかを、呼んだ側が確かめられる
    readonly source: string;
    // 文書を差し替えて描き直す。今のズームとパンは保つ
    update(markdown: string): Diagnostic[];
    // ids (図のノードの id) のタスクを、印のクリックと同じ確かめ (クリックで進む順、transformSource の行、markdag.rules と
    // beforeTaskToggle) で relations の上流から順に見て (上流と下流の関係のないもの同士は文書の順。2 つ目からは前のタスクを
    // 進めた状態で確かめる)、全部通れば原文を 1 回で書き換えて描き直す (onChange は 1 回、onTaskToggle はタスクごと)。原文の並びは変えない。
    // タスクでないノードと文書にない id は飛ばす。断られたらそこで確かめをやめて何も変えず (知らせは断られた 1 件の理由だけで、
    // 印のクリックと同じく onDiagnostic に出る) false。
    // 進めたときも取りやめたときも、印のクリックと同じく view.addHooks で足した onToggleTask をタスクごとに確かめの順で呼ぶ
    // (進めたときは描き直したあと)。beforeUpdate は通らない (印のクリックと同じ)
    toggleTasks(ids: readonly number[]): boolean;
    fit(): void;
    expandAll(): void;
    resetFold(): void;
    destroy(): void;
}

const STYLE_MARK = 'data-markdag-style';
const ASSET_MARK = 'data-markdag-asset';

function injectStyleSheet(): void {
    if (document.head.querySelector(`style[${STYLE_MARK}]`)) return;
    const style = document.createElement('style');
    style.setAttribute(STYLE_MARK, '');
    style.textContent = styleSheet;
    document.head.append(style);
}

// 数式とコードの色付けのスタイルシートは、文書が使っているときだけ外部から読み込む
function loadStyleUrls(urls: string[]): void {
    for (const url of urls) {
        if (document.head.querySelector(`link[${ASSET_MARK}="${CSS.escape(url)}"]`)) continue;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = url;
        link.setAttribute(ASSET_MARK, url);
        document.head.append(link);
    }
}

// 診断を、人にも AI にも渡せる文字にする。1 件 1 行で、位置 (行:桁) を付け、直し方の手がかりは次の行に字下げして添える
export function formatDiagnostics(diagnostics: Diagnostic[]): string {
    return diagnostics
        .map((item) => {
            const place = item.at ? `${item.at.line}:${item.at.column} ` : '';
            return `${item.severity} ${item.code} ${place}${item.message}${item.hint ? `\n    ${item.hint}` : ''}`;
        })
        .join('\n');
}

// 描いたあとに、文書が使うのにページにない飾りのライブラリ (KaTeX、highlight.js) を読む関数。読めて描き直すべきなら true で解決する。
// 既定の入口だけが渡す。CDN から読む部品はその入口のファイルだけに入れ、markdag/core と単体 HTML のランタイムの成果物には入れない
// (zu は markdag/core の成果物に CDN の読み込みの経路がないことを確かめている)
export type DecoratorLoader = (parsed: ParsedDocument) => Promise<boolean>;

// markdag/core の入口の render。数式とコードの飾りは、ページにある KaTeX と highlight.js だけを使う (外部から JS を読まない)
export function render(container: HTMLElement, markdown: string, options: RenderOptions = {}): MarkdagDiagram {
    return renderWith(container, markdown, options, null);
}

// render の本体。loadDecorators を渡すと (既定の入口)、描いたあとに飾りのライブラリを読み、読めたら描き直す (A-194 (2))。null なら読まない
export function renderWith(container: HTMLElement, markdown: string, options: RenderOptions, loadDecorators: DecoratorLoader | null): MarkdagDiagram {
    const { injectStyle = true, search = true, onChange, onFoldChange, onLayout, onTransform, types, hookRefs, icons, hooks, onDiagnostic, onHookError, resolveIcon, ...viewOptions } = options;
    if (injectStyle) injectStyleSheet();

    // 文書に書かれたままの原文。タスクの切り替えと update が書き換えるのはこちら
    let source = markdown;
    let diagnostics: Diagnostic[] = [];
    // フックと規則の配線は橋渡しに任せ、ここは本文の持ち主として書き換えと描き直しを受け持つ
    const bridge = createRenderBridge({
        source: () => source,
        diagnostics: () => diagnostics,
        hooks,
        resolveIcon,
        onDiagnostic,
        onHookError,
        update: (next) => {
            source = next;
            redrawEdited();
        },
        viewHooks: {
            onToggleTask: (node, cycle) => {
                if (!node.task) return;
                source = toggleTask(source, node.task.line, cycle);
                redrawEdited();
            },
            onFoldChange,
            onTransform,
            onLayout,
        },
    });

    // 描き直しの回数が呼び出し側のコードから見えうるなら、飾りを読めたあとの描き直しを 1 回も省かない
    const watched = givesCode(hooks, hookRefs, [onChange, onFoldChange, onLayout, onTransform, onDiagnostic, onHookError, resolveIcon, ...Object.values(viewOptions)]);
    // 飾りを読めたあとの描き直しで、最後に成功したものの記録。どの入口からの描画でも、始めるときに消す
    let lastRedraw: RedrawRecord | null = null;
    // 始めた描画の数
    let draws = 0;
    const draw = (fit: boolean): Diagnostic[] => {
        lastRedraw = null;
        draws += 1;
        // 使うフックは文書の frontmatter が決めるので、まず原文を読んでフックをそろえる (解析と組み立ては 1 回の呼び出し)
        let { parsed, model } = renderDocument(source, { types, hookRefs, icons });
        // transformSource が原文を差し替えたときだけ、差し替えたほうで読み直す
        const rendered = bridge.transform(model, source);
        if (view.destroyed) return diagnostics;
        if (rendered !== source) ({ parsed, model } = renderDocument(rendered, { types, hookRefs, icons }));
        // frontmatter に markdag のキーがない文書は markdag の記法を読まずに描くので、タグや $id は文字のまま残る。
        // 書き手が気づけるよう、診断として知らせる
        const notes: Diagnostic[] = parsed.extracted
            ? []
            : [
                  {
                      severity: 'info',
                      code: 'not-extracted',
                      message: 'frontmatter に markdag のキーがないので、タグや $id の抽出は行っていません',
                      at: null,
                      hint: null,
                  },
              ];
        loadStyleUrls(parsed.styleUrls);
        diagnostics = [...model.diagnostics, ...notes];
        bridge.setDocument(parsed, model, fit);
        if (loadDecorators !== null && !view.destroyed) {
            // 読めたら今の原文で描き直す (ズームとパンは保つ)。読み終える前に文書が差し替わっていても、描くのは最新の原文。
            // 同じ読み込みを待っていた描き直しが続くときは、1 つ目で済んでいれば重ねない
            void loadDecorators(parsed)
                .then((loaded) => {
                    if (loaded && !view.destroyed && !repeatsRedraw(lastRedraw)) redraw();
                })
                .catch((error: unknown) => console.error('markdag: 飾りのライブラリを読めませんでした', error));
        }
        return diagnostics;
    };

    // 原文を書き換えたあとの描き直しと知らせ。描く途中で図が片付いたら知らせない
    const redrawEdited = (): void => {
        draw(false);
        if (!view.destroyed) onChange?.(source);
    };

    // 飾りを読めたあとの描き直し。呼び出し元の try の外で走るので、誤り (配置の誤りなど) はここで捕まえて console.error に出し、
    // 今の図と診断を残す (捕まえない Promise の拒否にしない)
    const redraw = (): void => {
        const previous = diagnostics;
        const started = draws;
        try {
            draw(false);
            const drawn = view.getDocument();
            // 途中でほかの描画が走っていたら、残った図がこの描き直しのものと言えないので記録しない
            if (!watched && draws === started + 1 && drawn !== null && drawn.model.hooks.hooks.length === 0) lastRedraw = recordRedraw(drawn.parsed);
        } catch (error) {
            diagnostics = previous;
            console.error('markdag: 飾りを読んだあとの描き直しに失敗しました。今の図を残します', error);
        }
    };

    const view = new MarkdagView(container, bridge.viewHooks);
    // 描き終えるまでに例外が出ると、呼んだ側に図が渡らず、捨てる手段がないので、ここで片付ける
    try {
        bridge.attach(view);
        hostOf(view)?.ensureHeight();
        view.setOptions(viewOptions);
        draw(true);
        if (search) attachSearch(view);
    } catch (error) {
        discard(() => view.destroy());
        throw error;
    }

    return {
        view,
        get diagnostics() {
            return diagnostics;
        },
        get source() {
            return source;
        },
        update(next: string) {
            if (!bridge.beforeUpdate(next)) return diagnostics;
            source = next;
            return draw(false);
        },
        toggleTasks(ids: readonly number[]) {
            const document = view.getDocument();
            if (view.destroyed || !document) return false;
            const wanted = new Set(ids);
            // 文書の順に、タスクのノードだけを拾う
            const nodes = document.parsed.nodes.filter((node) => wanted.has(node.id) && node.task !== null);
            const cycle = document.model.taskCycle;
            return bridge.toggleTasks(nodes, cycle, () => {
                // 記号を差し替えるだけで行はずれないので、どのタスクも描いている文書の行のまま書き換えられる
                for (const node of nodes) if (node.task) source = toggleTask(source, node.task.line, cycle);
                redrawEdited();
            });
        },
        fit: () => view.fit(),
        expandAll: () => view.expandAll(),
        resetFold: () => view.resetFold(),
        destroy: () => bridge.destroy(),
    };
}
