// 後始末の手順を順に行う。途中の手順が例外を投げても残りを全部行い、最初の例外を最後に投げる
export function runAll(steps: ReadonlyArray<() => void>): void {
    const errors: unknown[] = [];
    for (const step of steps) {
        try {
            step();
        } catch (error) {
            errors.push(error);
        }
    }
    if (errors.length > 0) throw errors[0];
}

// 図を作る途中で例外が出たときに、作りかけた図を捨てる。呼んだ側に届けるのは作る途中の例外なので、捨てる途中の例外は投げずに console.error に出す
export function discard(destroy: () => void): void {
    try {
        destroy();
    } catch (error) {
        console.error('markdag: 作りかけた図の片付けに失敗しました', error);
    }
}
