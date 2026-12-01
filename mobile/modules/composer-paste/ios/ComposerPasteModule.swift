import ExpoModulesCore
import ObjectiveC
import UIKit
import UniformTypeIdentifiers

/// React Native's multiline text box pastes text only: with a picture on the clipboard it offers no
/// Paste at all. The text box marked with `nativeID` `chat-composer` is taught to take pictures:
/// it offers Paste for them and hands each pasted picture to JavaScript as a file, which the
/// composer attaches like a chosen photo. Every other text box keeps React Native's behaviour.
public class ComposerPasteModule: Module {
  static weak var current: ComposerPasteModule?

  public func definition() -> ModuleDefinition {
    Name("ComposerPaste")
    Events("onPasteImages")

    OnCreate {
      ComposerPasteModule.current = self
      DispatchQueue.main.async { ComposerPasteModule.install() }
    }
  }

  static let composerId = "chat-composer"
  /// Kept as they are; any other picture (HEIC, TIFF, a drawn image) goes up as JPEG.
  static let keptTypes: [UTType] = [.png, .jpeg, .gif, .webP]
  private static var installed = false

  static func install() {
    guard !installed, let cls = NSClassFromString("RCTUITextView") else { return }
    installed = true

    let canSelector = #selector(UIResponder.canPerformAction(_:withSender:))
    replace(cls, canSelector) { original in
      typealias Fn = @convention(c) (AnyObject, Selector, Selector, AnyObject?) -> Bool
      let call = unsafeBitCast(original, to: Fn.self)
      let block: @convention(block) (AnyObject, Selector, AnyObject?) -> Bool = { view, action, sender in
        if action == #selector(UIResponderStandardEditActions.paste(_:)), takesImages(view),
          UIPasteboard.general.hasImages
        {
          return true
        }
        return call(view, canSelector, action, sender)
      }
      return imp_implementationWithBlock(block)
    }

    let pasteSelector = #selector(UIResponderStandardEditActions.paste(_:))
    replace(cls, pasteSelector) { original in
      typealias Fn = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
      let call = unsafeBitCast(original, to: Fn.self)
      let block: @convention(block) (AnyObject, AnyObject?) -> Void = { view, sender in
        let board = UIPasteboard.general
        guard takesImages(view), board.hasImages else { return call(view, pasteSelector, sender) }
        // Read now, while the paste the person asked for is under way: a later read would ask
        // them for permission to see the clipboard.
        let items = board.items
        let hasText = board.hasStrings
        DispatchQueue.global(qos: .userInitiated).async {
          let files = items.compactMap(save)
          guard !files.isEmpty else { return }
          ComposerPasteModule.current?.sendEvent("onPasteImages", ["files": files])
        }
        // Text copied along with the picture (from a note, say) still goes into the box.
        if hasText { call(view, pasteSelector, sender) }
      }
      return imp_implementationWithBlock(block)
    }
  }

  /// Puts `make`'s implementation in place of the class's own, or adds it when the class only
  /// inherits the method, so its superclass (UITextView) stays as it is.
  private static func replace(_ cls: AnyClass, _ selector: Selector, make: (IMP) -> IMP) {
    guard let method = class_getInstanceMethod(cls, selector) else { return }
    let replacement = make(method_getImplementation(method))
    if !class_addMethod(cls, selector, replacement, method_getTypeEncoding(method)) {
      method_setImplementation(method, replacement)
    }
  }

  /// Whether the text box is the chat composer: its React Native view carries the `nativeID`.
  private static func takesImages(_ view: AnyObject) -> Bool {
    guard let host = (view as? UIView)?.superview, host.responds(to: NSSelectorFromString("nativeId")) else {
      return false
    }
    return host.value(forKey: "nativeId") as? String == composerId
  }

  /// Writes one clipboard item's picture to a file the composer can upload.
  private static func save(_ item: [String: Any]) -> [String: Any]? {
    guard let (data, type) = picture(item) else { return nil }
    let ext = type.preferredFilenameExtension ?? "jpg"
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("pasted-\(UUID().uuidString).\(ext)")
    do {
      try data.write(to: url)
    } catch {
      return nil
    }
    return ["uri": url.absoluteString, "mimeType": type.preferredMIMEType ?? "image/jpeg", "size": data.count]
  }

  private static func picture(_ item: [String: Any]) -> (Data, UTType)? {
    for type in keptTypes {
      if let data = item[type.identifier] as? Data { return (data, type) }
    }
    for (key, value) in item {
      guard let type = UTType(key), type.conforms(to: .image) else { continue }
      let image = (value as? UIImage) ?? (value as? Data).flatMap { UIImage(data: $0) }
      if let data = image?.jpegData(compressionQuality: 0.9) { return (data, .jpeg) }
    }
    return nil
  }
}
