import Foundation
import UserNotifications

/// Runs before iOS shows a Leaf Bot notice, also while the app is closed. A notice that came
/// through the account service carries the bot's name and words sealed for this phone (`sealed`):
/// they take the place of the service's plain line. Anything else is shown as it came.
final class NotificationService: UNNotificationServiceExtension {
  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      contentHandler(request.content)
      return
    }
    var info = content.userInfo
    if let sealed = info.removeValue(forKey: "sealed") as? String {
      content.userInfo = info
      if let words = NoticeSeal.open(sealed, keys: NoticeKeys.load()) {
        content.title = words.title
        content.body = words.body
      }
    }
    contentHandler(content)
  }
}

/// The keys the app copied into the app group (mobile/src/lib/noticeKeys.ts).
enum NoticeKeys {
  private struct File: Decodable {
    let version: Int
    let keys: [String]
  }

  static func load() -> [Data] {
    guard
      let group = Bundle.main.object(forInfoDictionaryKey: "LeafBotAppGroup") as? String,
      let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
      let data = try? Data(contentsOf: folder.appendingPathComponent("notice-keys.json")),
      let file = try? JSONDecoder().decode(File.self, from: data),
      file.version == 1
    else { return [] }
    return file.keys.compactMap(NoticeSeal.base64url)
  }
}
