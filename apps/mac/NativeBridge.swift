import AppKit
import Photos
import UserNotifications
import WebKit

/// Handles `window.webkit.messageHandlers.vinciNative` from Studio.
final class VinciNativeBridge: NSObject, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
  /// Opens a talk of the Studio: the person clicked its notification.
  var onOpen: (String) -> Void = { _ in }

  func userContentController(
    _ userContentController: WKUserContentController,
    didReceive message: WKScriptMessage
  ) {
    guard message.name == "vinciNative",
          let body = message.body as? [String: Any],
          let action = body["action"] as? String else { return }
    switch action {
    case "revealInFinder":
      let path = body["path"] as? String ?? ""
      revealInFinder(path: path)
    case "askNotify":  // macOS asks the person one time
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, error in
        NSLog("vinci notifications: allowed \(granted) \(error?.localizedDescription ?? "")")
      }
    case "notify":
      notify(body)
    case "clearNotify":
      clearNotifications()
    case "importToPhotos":
      let path = body["path"] as? String ?? ""
      let album = body["album"] as? String ?? "Vinci"
      importToPhotos(path: path, albumName: album)
    default:
      break
    }
  }

  /// Shows a notification: `title`, `body`, `id` (a new one of the same talk takes its place) and
  /// `open`, the address of the talk. The page sends it only while the person is elsewhere (agent-news.tsx).
  private func notify(_ body: [String: Any]) {
    guard let title = body["title"] as? String, let id = body["id"] as? String else { return }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body["body"] as? String ?? ""
    content.sound = .default
    content.userInfo = ["open": body["open"] as? String ?? ""]
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) { error in
      if let error { NSLog("vinci notifications: not shown: \(error.localizedDescription)") }
    }
  }

  func clearNotifications() { UNUserNotificationCenter.current().removeAllDeliveredNotifications() }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    let open = response.notification.request.content.userInfo["open"] as? String ?? ""
    DispatchQueue.main.async { self.onOpen(open) }
    done()
  }

  func revealInFinder(path: String) {
    guard !path.isEmpty else { return }
    let url = URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
    guard FileManager.default.fileExists(atPath: url.path) else { return }
    NSWorkspace.shared.activateFileViewerSelecting([url])
  }

  func importToPhotos(path: String, albumName: String) {
    guard !path.isEmpty else { return }
    let url = URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
    guard FileManager.default.fileExists(atPath: url.path) else { return }
    let ext = url.pathExtension.lowercased()
    let isVideo = ext == "mp4" || ext == "mov" || ext == "m4v"
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
      guard status == .authorized || status == .limited else { return }
      PHPhotoLibrary.shared().performChanges({
        let placeholder: PHObjectPlaceholder?
        if isVideo {
          placeholder = PHAssetCreationRequest.creationRequestForAssetFromVideo(atFileURL: url)?
            .placeholderForCreatedAsset
        } else {
          placeholder = PHAssetCreationRequest.creationRequestForAssetFromImage(atFileURL: url)?
            .placeholderForCreatedAsset
        }
        guard let placeholder else { return }
        let title = albumName.trimmingCharacters(in: .whitespacesAndNewlines)
        let albumTitle = title.isEmpty ? "Vinci" : title
        let fetch = PHAssetCollection.fetchAssetCollections(
          with: .album,
          subtype: .albumRegular,
          options: {
            let opts = PHFetchOptions()
            opts.predicate = NSPredicate(format: "title = %@", albumTitle)
            return opts
          }()
        )
        if let collection = fetch.firstObject {
          let change = PHAssetCollectionChangeRequest(for: collection)
          change?.addAssets([placeholder] as NSArray)
        } else {
          let create = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: albumTitle)
          create.addAssets([placeholder] as NSArray)
        }
      })
    }
  }
}
