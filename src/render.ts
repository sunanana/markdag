// Markdown の文字列を受け取り、渡された要素の中に図を描く。
// 解析、モデルの組み立て、描画をつなぎ、スタイルシートの差し込みと、数式やコードの色付けに要る外部のスタイルシートの読み込みを受け持つ。
// 原文はここが持ち、タスクの項目のクリックと、いくつかのタスクをまとめて進める口 (toggleTasks) では原文を書き換えて描き直す。
// 解析とモデルの組み立ては Rust (wasm) を呼ぶので、先に init を待つ。
import { createRenderBridge } from './bridge';
import { diffDocuments, type DiffInput, type DocumentDiff, type VisibleDiff } from './diff/diff';
import type { HookEvent, HookModule } from './model/hooks';
import { renderDocument, type Diagnostic, type GraphModel, type ModelOptions } from './model/model';
import { toggleTask, type ParsedDocument } from './parse/document';
import { givesCode, recordRedraw, type RedrawRecord, repeatsRedraw } from './parse/redraw-record';
import { discard } from './run-all';
import { attachSearch } from './search/attach';
import styleSheet from './style.css?inline';
import { diffPortOf } from './view/diff/port';
import { frozenReferences, readDiffInput, readReferences, readSource, viewDiffOf, type References, type ViewDiff } from './view/diff/prepare';
import { hostOf } from './view/host';
import type { IconResolver } from './view/icon-resolver';
import { MarkdagView, type ViewHooks, type ViewOptions } from './view/view';
import { MarkdagError } from './wasm/boundary';

// 図を更新するときに、原文と一緒に渡すもの
export interface UpdateOptions {
    // 前のドキュメント。渡すと、前から変わった所を図に出す。渡さなければ差分のない図になる
    diffFrom?: string | DiffInput;
    // 後のドキュメントが指すファイルの、今の中身。渡したものは前の値と丸ごと差し替え、渡さなければ前の値のまま
    types?: Record<string, unknown>;
    icons?: Record<string, unknown>;
    // 相対パスのロゴの SVG の文字。ここにあるパスは resolveIcon より先に使い、resolveIcon には聞かない
    logos?: Record<string, string>;
}

// 図の上に載せる層が使う更新。options の 'inherit' は、差分を出している間なら最後に渡された前のドキュメントと比べ直す。
// applied が false なのは、beforeUpdate が取りやめたとき (原文が同じ更新では、原文の一致では見分けられない)
/** @internal */
export type DiagramUpdater = (markdown: string, options: UpdateOptions | 'inherit') => { applied: boolean; diagnostics: Diagnostic[] };

export interface RenderOptions extends Partial<ViewOptions>, ModelOptions, Pick<UpdateOptions, 'diffFrom' | 'logos'>, Pick<ViewHooks, 'onFoldChange' | 'onLayout' | 'onTransform'> {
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
    // 初めの描画のあとに、図の上に載せる層へ更新を渡す
    /** @internal */
    exposeUpdater?: (update: DiagramUpdater) => void;
}

export interface MarkdagDiagram {
    readonly view: MarkdagView;
    // 最後に描いた文書の診断
    readonly diagnostics: Diagnostic[];
    // 今の原文 (タスクのクリックと update で書き換わる。transformSource が差し替える前のもの)。
    // update を beforeUpdate が取りやめたかを、呼んだ側が確かめられる
    readonly source: string;
    // 文書を差し替えて描き直す。今のズームとパンは保つ。options の diffFrom を渡すと、前から変わった所を図に出す。
    // options の形が違うと MarkdagError を投げ、原文も図も変えない
    update(markdown: string, options?: UpdateOptions): Diagnostic[];
    // 差分を既読にする。fadeMs をかけて薄れさせ、差分のない図に戻す。0 ならすぐ。渡さなければ 1500 で、500 を超えるノードを描いている図ではすぐ。戻ったら (途中で更新したか捨てたときも) 解決する
    clearDiff(fadeMs?: number): Promise<void>;
    // 出している差分。出していない間と、薄れている間は null
    getDiff(): DocumentDiff | null;
    // 出している差分のうち、今の開閉と見せ方で図に見えているものと隠れているもの。null は getDiff と同じ
    getVisibleDiff(): VisibleDiff | null;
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

// 比べる相手。next は、後のドキュメントの参照先
interface Comparison {
    base: DiffInput;
    next: References;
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
    const { injectStyle = true, search = true, onChange, onFoldChange, onLayout, onTransform, types, hookRefs, icons, logos, diffFrom, exposeUpdater, hooks, onDiagnostic, onHookError, resolveIcon, ...viewOptions } = options;
    // 参照先のファイルの、今の中身。差分を使わずに render へ渡された types と icons だけは、渡されたもののまま持つ
    // (呼び出し側が書き換えると、次の描き直しに効く)
    let references: References = { types, icons, ...readReferences('render', '', diffFrom === undefined ? { logos } : { types, icons, logos }) };
    // 最後に渡された前のドキュメントと、そのときの後のドキュメントの参照先。どちらも中身まで写してあり、比べる計算と描くことの両方が使う。
    // 使うのは、図が差分を出しているか、これから出す間だけ
    let comparison: Comparison | null = diffFrom === undefined ? null : { base: readDiffInput('render', 'diffFrom', diffFrom), next: references };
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
        update: (next) => redrawEdited(next),
        viewHooks: {
            onToggleTask: (node, cycle) => {
                if (node.task) redrawEdited(toggleTask(source, node.task.line, cycle));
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

    // 前のドキュメントを、今の図と同じくフックで変換してから読む。before は変換したあとの原文
    const readBase = (base: DiffInput): { before: string; document: ReturnType<typeof renderDocument> } => {
        const files = { types: base.types, hookRefs, icons: base.icons };
        const document = renderDocument(base.source, files);
        const before = bridge.transformBase(document.model, base.source);
        return { before, document: before === base.source ? document : renderDocument(before, files) };
    };

    // 最後に比べたときの、相手と、変換したあとの原文と結果。前も後も変わらない描き直し (飾りが届いたときなど) で比べ直さないために控える。
    // フックの出力は図の状態で変わりうるので、変換する前の原文では見分けない
    let compared: { comparison: Comparison; before: string; after: string; diff: DocumentDiff } | null = null;
    const compare = (comparison: Comparison, before: string, after: string): DocumentDiff => {
        if (compared?.comparison === comparison && compared.before === before && compared.after === after) return compared.diff;
        const diff = diffDocuments({ ...comparison.base, source: before }, { ...comparison.next, source: after });
        compared = { comparison, before, after, diff };
        return diff;
    };

    // 原文をフックで変換している途中の更新。中身は、その更新が比べる相手を持つか。
    // 変換の途中でもう 1 度更新されると、比べる原文、描く原文、参照先が 2 つの更新の間でずれるので、差分のかかわる更新はその間は断る
    const converting: boolean[] = [];
    const convert = <T>(compares: boolean, run: () => T): T => {
        converting.push(compares);
        try {
            return run();
        } finally {
            converting.pop();
        }
    };

    // 今の原文を読み、フックで変換し、前のドキュメントがあれば比べる。途中のフックが図を片付けたら null
    const prepare = (): { parsed: ParsedDocument; model: GraphModel; diff: ViewDiff | null } | null => {
        lastRedraw = null;
        draws += 1;
        const compares = comparison;
        // 前のドキュメントを先に読む (読めないほど大きいときに、今の図のフックを替える前にやめられるように)
        const previous = compares === null ? null : convert(true, () => readBase(compares.base));
        // 使うフックは文書の frontmatter が決めるので、まず原文を読んでフックをそろえる (解析と組み立ては 1 回の呼び出し)
        const { types, icons } = compares?.next ?? references;
        const files = { types, hookRefs, icons };
        const text = source;
        let document = renderDocument(text, files);
        const rendered = convert(compares !== null, () => bridge.transform(document.model, text));
        if (view.destroyed) return null;
        // transformSource が原文を差し替えたときだけ、差し替えたほうで読み直す
        if (rendered !== text) document = renderDocument(rendered, files);
        if (compares === null || previous === null) {
            compared = null;
            return { ...document, diff: null };
        }
        return { ...document, diff: viewDiffOf(compare(compares, previous.before, rendered), previous.document, compares.base.logos) };
    };

    const show = ({ parsed, model, diff }: { parsed: ParsedDocument; model: GraphModel; diff: ViewDiff | null }, fit: boolean): void => {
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
        // 残像に前のドキュメントの数式とコードが出るので、前のドキュメントが使う飾りも読む
        const styleUrls = diff === null ? parsed.styleUrls : [...new Set([...parsed.styleUrls, ...diff.base.parsed.styleUrls])];
        loadStyleUrls(styleUrls);
        diagnostics = [...model.diagnostics, ...notes];
        bridge.setLogos(references.logos ?? {});
        bridge.setDocument(parsed, model, fit, diff);
        if (loadDecorators === null || view.destroyed) return;
        // 読めたら今の原文で描き直す (ズームとパンは保つ)。読み終える前に文書が差し替わっていても、描くのは最新の原文。
        // 同じ読み込みを待っていた描き直しが続くときは、1 つ目で済んでいれば重ねない
        void loadDecorators(diff === null ? parsed : { ...parsed, styleUrls })
            .then((loaded) => {
                if (loaded && !view.destroyed && !repeatsRedraw(lastRedraw)) redraw();
            })
            .catch((error: unknown) => console.error('markdag: 飾りのライブラリを読めませんでした', error));
    };

    // 更新すると決めたときに、図が受け取っていたドキュメントの数。増えていなければ、まだ描く途中
    let decidedAt: number | undefined;
    // 相手を渡されない更新が引き継ぐ、前のドキュメント。図が差分を出していなければ (薄れている間と、描く途中で既読を頼まれたときを含む) 引き継がない
    const inherited = (): Comparison | null => {
        const isUnderway = port !== null && port.documents === decidedAt && !port.isRead;
        return isUnderway || view.getDiff() !== null ? comparison : null;
    };

    // 更新の全部がここを通る。isAsked は beforeUpdate に聞くか、options は比べる相手と参照先 ('inherit' は今の図のものを引き継ぐ)。
    // 入力の形の誤り、変換フックの中の差分のかかわる更新、取りやめでは、原文も図も変えない
    const change = (next: string, isAsked: boolean, options: UpdateOptions | 'inherit'): ReturnType<DiagramUpdater> => {
        const given = options === 'inherit' ? {} : readReferences('update', '', options);
        const hasFiles = Object.keys(given).length > 0;
        const from = options === 'inherit' ? undefined : options.diffFrom;
        const base = from === undefined ? null : readDiffInput('update', 'diffFrom', from);
        if (hasFiles || base !== null) readSource('update', 'markdown', next);
        // 相手を引き継ぐ更新は、途中の更新に相手があるときだけ相手を持つので、途中の更新の側で分かる
        if (converting.length > 0 && (base !== null || converting.includes(true))) {
            throw new MarkdagError('update', 'update-in-transform', 'update: 変換フック (transformSource) の中では差分付きで更新できません (途中の更新が差分付きなら、差分のない更新もできません)。フックを出てから更新します');
        }
        if (isAsked && !bridge.beforeUpdate(next)) return { applied: false, diagnostics };
        const files = hasFiles ? { ...references, ...given } : references;
        const compares = options === 'inherit' ? inherited() : base && { base, next: frozenReferences(files) };
        const kept = { source, references, comparison, decidedAt };
        comparison = compares;
        source = next;
        references = files;
        decidedAt = port?.documents;
        let prepared: ReturnType<typeof prepare>;
        try {
            prepared = prepare();
        } catch (error) {
            // 比べる相手か参照先を伴う更新が描く前に失敗したら、次の描き直しが同じ入力で失敗し続けないように戻す
            if ((hasFiles || comparison !== null) && port?.documents === decidedAt) ({ source, references, comparison, decidedAt } = kept);
            throw error;
        }
        if (prepared !== null) show(prepared, false);
        return { applied: true, diagnostics };
    };

    // 図の側の操作で原文を書き換えたときの描き直しと知らせ。描く途中で図が片付いたら知らせない
    const redrawEdited = (next: string): void => {
        change(next, false, 'inherit');
        if (!view.destroyed) onChange?.(source);
    };

    // 飾りを読めたあとの描き直し。呼び出し元の try の外で走るので、誤り (配置の誤りなど) はここで捕まえて console.error に出し、
    // 今の図と診断を残す (捕まえない Promise の拒否にしない)
    const redraw = (): void => {
        // 薄れている途中で描き直すと、印が消える動きが途中で切れるので、消え終わるまで待つ
        if (port?.isFading) return port.afterClear(redraw);
        const previous = diagnostics;
        const started = draws;
        try {
            change(source, false, 'inherit');
            const drawn = view.getDocument();
            // 途中でほかの描画が走っていたら、残った図がこの描き直しのものと言えないので記録しない。差分を出している間は、
            // 前のドキュメントの飾りも描いているので記録しない
            const isAlone = draws === started + 1 && view.getDiff() === null;
            if (!watched && isAlone && drawn !== null && drawn.model.hooks.hooks.length === 0) lastRedraw = recordRedraw(drawn.parsed);
        } catch (error) {
            diagnostics = previous;
            console.error('markdag: 飾りを読んだあとの描き直しに失敗しました。今の図を残します', error);
        }
    };

    const view = new MarkdagView(container, bridge.viewHooks);
    const port = diffPortOf(view);
    // 描き終えるまでに例外が出ると、呼んだ側に図が渡らず、捨てる手段がないので、ここで片付ける
    try {
        bridge.attach(view);
        hostOf(view)?.ensureHeight();
        view.setOptions(viewOptions);
        decidedAt = port?.documents;
        const prepared = prepare();
        if (prepared !== null) show(prepared, true);
        if (search) attachSearch(view);
        exposeUpdater?.((next, how) => change(next, true, how));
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
        update: (next: string, options: UpdateOptions = {}) => change(next, true, options).diagnostics,
        clearDiff: (fadeMs?: number) => view.clearDiff(fadeMs),
        getDiff: () => view.getDiff(),
        getVisibleDiff: () => view.getVisibleDiff(),
        toggleTasks(ids: readonly number[]) {
            const document = view.getDocument();
            if (view.destroyed || !document) return false;
            const wanted = new Set(ids);
            // 文書の順に、タスクのノードだけを拾う
            const nodes = document.parsed.nodes.filter((node) => wanted.has(node.id) && node.task !== null);
            const cycle = document.model.taskCycle;
            return bridge.toggleTasks(nodes, cycle, () => {
                // 記号を差し替えるだけで行はずれないので、どのタスクも描いている文書の行のまま書き換えられる
                let next = source;
                for (const node of nodes) if (node.task) next = toggleTask(next, node.task.line, cycle);
                redrawEdited(next);
            });
        },
        fit: () => view.fit(),
        expandAll: () => view.expandAll(),
        resetFold: () => view.resetFold(),
        destroy: () => bridge.destroy(),
    };
}
