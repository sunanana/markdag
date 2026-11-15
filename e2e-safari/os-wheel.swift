// 本物の OS のスクロールの入力 (トラックパッドの 2 本指のスクロールと同じ連続のホイール) を、画面の点に送る小さなツール (cliclick はホイールを送れない)。
// 使い方: os-wheel <x> <y> <1 回の縦の量 (px)> <回数> <間隔 ms>。最初の回を始まり、最後の回を終わりの段階にし、間は続きの段階で送る。
// 送る前にマウスをその点へ動かす。HIDIdleTime は 0 に戻る (cliclick と同じ)。受け入れの道具が swiftc でビルドし、出力の置き場に置く。
import CoreGraphics
import Foundation

let args = CommandLine.arguments
guard args.count == 6, let x = Double(args[1]), let y = Double(args[2]), let dy = Int32(args[3]), let count = Int(args[4]), let interval = UInt32(args[5]) else {
    FileHandle.standardError.write("使い方: os-wheel <x> <y> <dy> <回数> <間隔 ms>\n".data(using: .utf8)!)
    exit(2)
}
let point = CGPoint(x: x, y: y)
let source = CGEventSource(stateID: .hidSystemState)
CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
usleep(60_000)
for i in 0..<count {
    guard let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: dy, wheel2: 0, wheel3: 0) else { continue }
    event.location = point
    // kCGScrollPhaseBegan = 1、Changed = 2、Ended = 4
    let phase: Int64 = i == 0 ? 1 : (i == count - 1 ? 4 : 2)
    event.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
    event.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
    event.post(tap: .cghidEventTap)
    usleep(interval * 1000)
}
