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
await new Promise((go) => setTimeout(go, 1500));
const items = document.querySelector('.assets-card') ? (await (await fetch('/vinci-api/library?limit=60')).json()).items || [] : [];
for (const v of document.querySelectorAll('.image-card video, .assets-card video')) {
  const item = items.find((one) => one.id === v.closest('[data-asset]')?.dataset.asset);
  if (item) v.src = `/vinci-api/assets/${item.asset_id}/file`; else if (!v.src.includes('#')) { v.src += '#t=0.001'; v.load(); }
}
await new Promise((go) => setTimeout(go, 4500));
const round = (r) => `${Math.round(r.x)},${Math.round(r.y)}`;
return document.visibilityState + ' | lanes ' + CSS.supports('display', 'grid-lanes') + ' | ' + [...document.querySelectorAll('.image-card, .assets-card')].map((el) => { const v = el.querySelector('video'); return `${round(el.getBoundingClientRect())} ${v ? 'video ' + v.readyState : 'picture'}`; }).join('; ');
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
