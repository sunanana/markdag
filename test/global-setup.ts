// 試験の前に wasm を cargo で作り直す (Rust の変更が配布物に写っていなくても、試験は今の Rust を読む)。
// 作った .wasm は各試験ファイルの setup (init を待つ側) が読む。
import { compileWasm } from '../scripts/wasm';

export default function setup(): void {
    compileWasm({ quiet: true });
}
