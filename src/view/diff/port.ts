// 図を更新する側 (render) だけが使う、差分にかかわる図の内側の関数と値。公開の入口からは出さない。
// 図のメソッドにすると公開の型に出るので、図ごとの入れ物から引く
export interface DiffPort {
    // 図が受け取ったドキュメントの数。更新すると決めてから図がまだ受け取っていない間 (途中のフックが動いている間) を見分ける
    readonly documents: number;
    readonly isFading: boolean;
    // 既読を頼まれて、まだ始めていないか。ドキュメントを受け取る途中なら、これから出す差分への既読
    readonly isRead: boolean;
    // 差分が薄れ終わったあとに 1 度だけ呼ぶ。その前に別の描き直しが済むか図が片付いたら呼ばない
    afterClear(run: () => void): void;
    // 相対パスのロゴの SVG の文字。描くときに、resolveIcon の結果より先に見る。描き直しはしない (次の setDocument から使う)
    setLogos(logos: Readonly<Record<string, string>>): void;
}

const ports = new WeakMap<object, DiffPort>();

// 図の側だけが、作られるときに入れる
export function setDiffPort(view: object, port: DiffPort): void {
    ports.set(view, port);
}

export function diffPortOf(view: object): DiffPort | null {
    return ports.get(view) ?? null;
}
