// 確認用の WKWebView のアプリ。単体の HTML (file:// の頁) を 1 つのウィンドウで開くだけの macOS のアプリ。
// 受け入れの道具が swiftc でビルドし、出力の置き場 (Git で追跡しない所) に置く。
// 使う側の Tauri のアプリ (macOS では WKWebView で描く) と Safari で、合成の層の描き方が同じかを確かめるためのもの。
// WKWebView の設定は既定のまま (WKWebViewConfiguration() をそのまま使う)。ページの領域は WKWebView の大きさ (--width x --height の CSS px)。
//
// 計測の道具 (safari.ts を MDAG_BROWSER=wkwebview で切り替えた形) は、127.0.0.1 の HTTP で次を頼む。どれも POST で、本文は文字:
//   /ping      動いているか
//   /info      ウィンドウの番号 (screencapture -l に渡す CGWindowID)、外枠 (画面の左上を原点とするポイント)、前面か、読み込みの状態 (JSON)
//   /eval      本文の JavaScript を頁で評価し、最後の式の値を文字で返す (Safari の do JavaScript の代わり)。例外は 500
//   /navigate  本文のファイルのパスを開き、読み込みが終わるまで待つ
//   /bounds    本文が "left,top,right,bottom" なら外枠をそこへ置き、空なら今の外枠を返す
//   /front     ウィンドウをいちばん前にし、アプリを前面にする
//   /quit      終わる
// 起動: open -n <置き場所>/MdagWK.app --args --port 8765 --page <ファイル> --left 1600 --top 80 --width 1600 --height 896
import AppKit
import WebKit

struct Options {
    var port: UInt16 = 8765
    var page: String?
    var left: CGFloat = 1600
    var top: CGFloat = 80
    var width: CGFloat = 1600
    var height: CGFloat = 896
}

func parseOptions() -> Options {
    var options = Options()
    let args = CommandLine.arguments
    var i = 1
    while i < args.count {
        let value = i + 1 < args.count ? args[i + 1] : ""
        switch args[i] {
        case "--port": options.port = UInt16(value) ?? options.port
        case "--page": options.page = value
        case "--left": options.left = CGFloat(Double(value) ?? Double(options.left))
        case "--top": options.top = CGFloat(Double(value) ?? Double(options.top))
        case "--width": options.width = CGFloat(Double(value) ?? Double(options.width))
        case "--height": options.height = CGFloat(Double(value) ?? Double(options.height))
        default:
            i += 1
            continue
        }
        i += 2
    }
    return options
}

// 画面の座標の変換。AppleScript、cliclick、CGWindow は主画面の左上を原点に下向き、AppKit は主画面の左下を原点に上向き
func primaryHeight() -> CGFloat { NSScreen.screens.first?.frame.height ?? 0 }

func topLeftBounds(_ frame: NSRect) -> [Double] {
    let h = primaryHeight()
    return [Double(frame.minX), Double(h - frame.maxY), Double(frame.maxX), Double(h - frame.minY)]
}

func appKitFrame(left: CGFloat, top: CGFloat, right: CGFloat, bottom: CGFloat) -> NSRect {
    NSRect(x: left, y: primaryHeight() - bottom, width: right - left, height: bottom - top)
}

struct Reply {
    var status: Int
    var body: String
    var contentType = "text/plain; charset=utf-8"
}

// 背景のスレッドから主スレッドの仕事を頼み、終わるまで待つ。timeout を過ぎたら nil
func onMain<T>(timeout: TimeInterval, _ work: @escaping (@escaping (T) -> Void) -> Void) -> T? {
    let semaphore = DispatchSemaphore(value: 0)
    let lock = NSLock()
    var result: T?
    DispatchQueue.main.async {
        work { value in
            lock.lock()
            if result == nil { result = value }
            lock.unlock()
            semaphore.signal()
        }
    }
    if semaphore.wait(timeout: .now() + timeout) == .timedOut { return nil }
    lock.lock()
    defer { lock.unlock() }
    return result
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    let options: Options
    var window: NSWindow!
    var webView: WKWebView!
    // 読み込みの終わりを待っている navigate の頼み。読み込みが終わるか失敗したら呼ぶ
    var loadWaiter: ((String?) -> Void)?
    var currentNavigation: WKNavigation?
    var loading = false
    var lastLoadError: String?
    var webContentTerminations = 0
    // ウィンドウを作ってから受け始める (受けた頼みはウィンドウと WKWebView を使うため)
    var server: Server?

    init(options: Options) {
        self.options = options
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let content = NSRect(x: 0, y: 0, width: options.width, height: options.height)
        window = NSWindow(contentRect: content, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "markdag WKWebView 確認用"
        window.isReleasedWhenClosed = false
        webView = WKWebView(frame: content, configuration: WKWebViewConfiguration())
        webView.navigationDelegate = self
        webView.autoresizingMask = [.width, .height]
        window.contentView = webView
        let outer = window.frame
        window.setFrame(appKitFrame(left: options.left, top: options.top, right: options.left + outer.width, bottom: options.top + outer.height), display: true)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if let page = options.page { startLoad(page) }
        server = Server(port: options.port) { [unowned self] path, body in self.handle(path: path, body: body) }
        server?.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func startLoad(_ path: String) {
        let url = URL(fileURLWithPath: path)
        loading = true
        lastLoadError = nil
        currentNavigation = webView.loadFileURL(url, allowingReadAccessTo: URL(fileURLWithPath: "/"))
    }

    func finishLoad(_ navigation: WKNavigation?, error: String?) {
        guard navigation === currentNavigation else { return }
        loading = false
        lastLoadError = error
        let waiter = loadWaiter
        loadWaiter = nil
        waiter?(error)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finishLoad(navigation, error: nil) }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finishLoad(navigation, error: error.localizedDescription) }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finishLoad(navigation, error: error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webContentTerminations += 1
    }

    func info() -> [String: Any] {
        let front = NSApp.orderedWindows.first { $0.isVisible }
        return [
            "windowId": window.windowNumber,
            "pid": Int(ProcessInfo.processInfo.processIdentifier),
            "visible": window.isVisible,
            "miniaturized": window.isMiniaturized,
            "key": window.isKeyWindow,
            "appActive": NSApp.isActive,
            "frontWindowId": front?.windowNumber ?? -1,
            "bounds": topLeftBounds(window.frame),
            "contentSize": [Double(webView.frame.width), Double(webView.frame.height)],
            "backingScaleFactor": Double(window.backingScaleFactor),
            "screen": window.screen?.localizedName ?? "",
            "url": webView.url?.absoluteString ?? "",
            "loading": loading,
            "lastLoadError": lastLoadError ?? NSNull(),
            "webContentTerminations": webContentTerminations,
            "webKitVersion": Bundle(for: WKWebView.self).infoDictionary?["CFBundleVersion"] as? String ?? "",
        ]
    }

    // 背景のスレッドで受けた頼みを処理する
    func handle(path: String, body: String) -> Reply {
        switch path {
        case "/ping":
            return Reply(status: 200, body: "ok")
        case "/info":
            guard let value = onMain(timeout: 10, { (done: @escaping ([String: Any]) -> Void) in done(self.info()) }) else { return Reply(status: 504, body: "timeout") }
            return json(value)
        case "/eval":
            guard let value = onMain(timeout: 150, { (done: @escaping (Reply) -> Void) in self.evaluate(body, done) }) else { return Reply(status: 504, body: "JavaScript の評価が 150 秒で終わりませんでした") }
            return value
        case "/navigate":
            guard let error = onMain(timeout: 90, { (done: @escaping (String?) -> Void) in
                self.loadWaiter?("次の読み込みに置き換わりました")
                self.loadWaiter = { error in done(error) }
                self.startLoad(body)
            }) else { return Reply(status: 504, body: "読み込みが 90 秒で終わりませんでした") }
            return error.map { Reply(status: 500, body: $0) } ?? Reply(status: 200, body: "ok")
        case "/bounds":
            let parts = body.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
            guard let value = onMain(timeout: 10, { (done: @escaping ([Double]) -> Void) in
                if parts.count == 4 {
                    self.window.setFrame(appKitFrame(left: CGFloat(parts[0]), top: CGFloat(parts[1]), right: CGFloat(parts[2]), bottom: CGFloat(parts[3])), display: true)
                }
                done(topLeftBounds(self.window.frame))
            }) else { return Reply(status: 504, body: "timeout") }
            return Reply(status: 200, body: value.map { String(Int($0.rounded())) }.joined(separator: ","))
        case "/front":
            guard onMain(timeout: 10, { (done: @escaping (Bool) -> Void) in
                if self.window.isMiniaturized { self.window.deminiaturize(nil) }
                self.window.makeKeyAndOrderFront(nil)
                NSApp.activate(ignoringOtherApps: true)
                done(true)
            }) != nil else { return Reply(status: 504, body: "timeout") }
            return Reply(status: 200, body: "ok")
        case "/quit":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { NSApp.terminate(nil) }
            return Reply(status: 200, body: "ok")
        default:
            return Reply(status: 404, body: "unknown path \(path)")
        }
    }

    // 最後の式の値を文字にする。文字はそのまま、数と真偽は JavaScript の書き方、undefined と null は空 (Safari の missing value と同じ扱い)
    func evaluate(_ code: String, _ done: @escaping (Reply) -> Void) {
        webView.evaluateJavaScript(code) { value, error in
            if let error = error as NSError? {
                if error.domain == WKErrorDomain && error.code == WKError.Code.javaScriptResultTypeIsUnsupported.rawValue {
                    done(Reply(status: 200, body: ""))
                    return
                }
                let message = error.userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
                done(Reply(status: 500, body: "JavaScript の例外: \(message)"))
                return
            }
            switch value {
            case let text as String:
                done(Reply(status: 200, body: text))
            case let number as NSNumber:
                if CFGetTypeID(number) == CFBooleanGetTypeID() {
                    done(Reply(status: 200, body: number.boolValue ? "true" : "false"))
                } else {
                    done(Reply(status: 200, body: number.stringValue))
                }
            case nil, is NSNull:
                done(Reply(status: 200, body: ""))
            default:
                done(Reply(status: 200, body: String(describing: value!)))
            }
        }
    }

    func json(_ value: Any) -> Reply {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return Reply(status: 500, body: "JSON にできません") }
        return Reply(status: 200, body: String(decoding: data, as: UTF8.self), contentType: "application/json")
    }
}

// 127.0.0.1 だけで受ける小さな HTTP/1.1 の受け口。頼みは 1 つずつ順に処理し、返したら接続を閉じる
final class Server {
    let port: UInt16
    let handler: (String, String) -> Reply

    init(port: UInt16, handler: @escaping (String, String) -> Reply) {
        self.port = port
        self.handler = handler
    }

    func start() {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { fatalError("socket に失敗しました") }
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let bound = withUnsafePointer(to: &addr) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        guard bound == 0, listen(fd, 16) == 0 else { fatalError("127.0.0.1:\(port) で受けられません (errno \(errno))") }
        let thread = Thread {
            while true {
                let client = accept(fd, nil, nil)
                if client < 0 { continue }
                self.serve(client)
            }
        }
        thread.start()
    }

    private func serve(_ client: Int32) {
        defer { close(client) }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 65536)
        let separator = Data("\r\n\r\n".utf8)
        var headerEnd: Range<Data.Index>?
        while headerEnd == nil {
            let n = read(client, &buffer, buffer.count)
            if n <= 0 { return }
            data.append(buffer, count: n)
            headerEnd = data.range(of: separator)
        }
        guard let end = headerEnd else { return }
        let head = String(decoding: data[data.startIndex..<end.lowerBound], as: UTF8.self)
        let lines = head.components(separatedBy: "\r\n")
        let requestLine = lines.first?.split(separator: " ") ?? []
        let path = requestLine.count > 1 ? String(requestLine[1]) : "/"
        var length = 0
        for line in lines.dropFirst() {
            let pair = line.split(separator: ":", maxSplits: 1)
            if pair.count == 2 && pair[0].trimmingCharacters(in: .whitespaces).lowercased() == "content-length" {
                length = Int(pair[1].trimmingCharacters(in: .whitespaces)) ?? 0
            }
        }
        var body = Data(data[end.upperBound...])
        while body.count < length {
            let n = read(client, &buffer, buffer.count)
            if n <= 0 { break }
            body.append(buffer, count: n)
        }
        let reply = handler(path, String(decoding: body, as: UTF8.self))
        let payload = Data(reply.body.utf8)
        var response = Data("HTTP/1.1 \(reply.status) \(reply.status == 200 ? "OK" : "Error")\r\nContent-Type: \(reply.contentType)\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n".utf8)
        response.append(payload)
        response.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            var sent = 0
            while sent < raw.count {
                let n = write(client, base + sent, raw.count - sent)
                if n <= 0 { return }
                sent += n
            }
        }
    }
}

signal(SIGPIPE, SIG_IGN)
let options = parseOptions()
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate(options: options)
app.delegate = delegate
app.run()
