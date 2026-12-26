import Cocoa
import WebKit
// look <base address> <session cookie> <pages.json> <folder>: shows each page in a real window of the WebKit of this Mac, and saves
// two pictures of it: from the window server (what a person sees) and from WebKit's own snapshot. For a throwaway computer.
struct Page: Decodable { let name: String; let hash: String; let css: String; let js: String? }
let args = CommandLine.arguments
let pages = try! JSONDecoder().decode([Page].self, from: Data(contentsOf: URL(fileURLWithPath: args[3])))
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 20, y: 20, width: 1280, height: 800), styleMask: [.titled], backing: .buffered, defer: false)
window.title = "look"; window.level = .floating; window.makeKeyAndOrderFront(nil); app.activate(ignoringOtherApps: true)
let report = """
await new Promise((go) => setTimeout(go, 6000));
const cards = [...document.querySelectorAll('.image-card, .assets-card, [data-testid=direct-take]')].map((el) => {
  const m = el.querySelector('video, img'); if (!m) return { none: el.className };
  const r = m.getBoundingClientRect(), c = document.createElement('canvas'); c.width = 20; c.height = 20; let own = null;
  try { const g = c.getContext('2d'); g.drawImage(m, 0, 0, 20, 20); own = [...g.getImageData(10, 12, 1, 1).data].slice(0, 3); } catch {}
  return { kind: m.tagName, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height * 0.62), w: Math.round(r.width), h: Math.round(r.height), own, ready: m.readyState ?? 4 };
});
const boxes = [...new Set([...document.querySelectorAll('.assets-group-head input, .assets-check input')].map((el) => { const r = el.getBoundingClientRect(); return `${r.width.toFixed(0)}x${r.height.toFixed(0)}`; }))];
return JSON.stringify({ visible: document.visibilityState, lanes: CSS.supports('display', 'grid-lanes'), dark: document.documentElement.dataset.theme || '', boxes, cards });
"""
func save(_ image: NSBitmapImageRep?, _ name: String) { try? image?.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(args[4])/\(name).png")) }
final class Look: NSObject, WKNavigationDelegate {
  var at = 0, web: WKWebView!, asked = false
  func next() {
    guard at < pages.count else { exit(0) }
    let page = pages[at], setup = WKWebViewConfiguration()
    setup.websiteDataStore = .nonPersistent()
    let css = String(data: try! JSONEncoder().encode([page.css]), encoding: .utf8)!
    for source in ["try { for (const k of ['vinci-onboard-v1', 'vinci-shows-guide-v1']) localStorage.setItem(k, 'done') } catch {}", "document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = \(css)[0]; document.head.append(s); })"] {
      setup.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    web?.removeFromSuperview(); web = WKWebView(frame: window.contentView!.bounds, configuration: setup); web.navigationDelegate = self; window.contentView!.addSubview(web); asked = false
    let cookie = HTTPCookie(properties: [.domain: "127.0.0.1", .path: "/", .name: "vinci_studio_session", .value: args[2]])!
    setup.websiteDataStore.httpCookieStore.setCookie(cookie) { self.web.load(URLRequest(url: URL(string: "\(args[1])/#\(page.hash)")!)) }
  }
  func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
    if asked { return }
    asked = true
    let page = pages[at]
    web.callAsyncJavaScript((page.js ?? "") + "\n" + report, arguments: [:], in: nil, in: .page) { result in
      switch result { case .success(let words): print("\(page.name): \(words)"); case .failure(let error): print("\(page.name): \(error)") }
      let shot = Process(); shot.launchPath = "/usr/sbin/screencapture"; shot.arguments = ["-x", "-o", "-l", "\(window.windowNumber)", "\(args[4])/\(page.name)-screen.png"]
      shot.launch(); shot.waitUntilExit()
      web.takeSnapshot(with: nil) { image, _ in
        save(image?.tiffRepresentation.flatMap { NSBitmapImageRep(data: $0) }, "\(page.name)-snapshot"); self.at += 1; self.next()
      }
    }
  }
}
let look = Look(); look.next()
DispatchQueue.main.asyncAfter(deadline: .now() + 150) { print("no answer in 150 s"); exit(1) }
app.run()
