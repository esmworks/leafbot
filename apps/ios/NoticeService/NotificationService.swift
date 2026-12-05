import OrbKit
import UserNotifications

/// Opens a notice's sealed words before it is shown. The relay that carried it only had the sealed text and its own
/// plain words ("A new answer"); without this phone's key the notice is shown with those.
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            contentHandler(request.content)
            return
        }
        if let sealed = content.userInfo["sealed"] as? String, let key = SealKeyStore.load(),
           let opened = NoticeSeal.open(sealed, key: key) {
            content.title = opened.title
            content.body = opened.body
        }
        contentHandler(content)
    }
}
