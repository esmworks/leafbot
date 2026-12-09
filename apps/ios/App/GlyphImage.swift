import SwiftUI
import UIKit

// The app's icons as images, so the same icon serves a row, a toolbar button and a menu item: a menu is drawn by
// UIKit, which takes an image and not a SwiftUI shape. The image is a template, coloured by `foregroundStyle` and
// by a menu's own text colour.

/// The size an icon is drawn at beside text of the body's size, a menu item's or a label's.
let glyphSize: CGFloat = 20

@MainActor private var drawn: [String: UIImage] = [:]

extension Glyph {
    /// The icon at `size` points square, its outline drawn with Lucide's stroke as the desktop draws it.
    @MainActor
    func image(_ size: CGFloat = glyphSize) -> Image {
        Image(uiImage: uiImage(size)).renderingMode(.template)
    }

    @MainActor
    func uiImage(_ size: CGFloat) -> UIImage {
        let key = "\(rawValue)@\(size)"
        if let ready = drawn[key] { return ready }
        let format = UIGraphicsImageRendererFormat.preferred()
        let picture = UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format).image { context in
            let c = context.cgContext
            c.scaleBy(x: size / 24, y: size / 24)
            for d in outline { c.addPath(svgPath(d).cgPath) }
            c.setStrokeColor(UIColor.black.cgColor)
            c.setLineWidth(2)
            c.setLineCap(.round)
            c.setLineJoin(.round)
            c.strokePath()
        }.withRenderingMode(.alwaysTemplate)
        drawn[key] = picture
        return picture
    }
}

extension Label where Title == Text, Icon == Image {
    @MainActor
    init(_ title: LocalizedStringKey, glyph: Glyph, size: CGFloat = glyphSize) {
        self.init { Text(title) } icon: { glyph.image(size) }
    }

    @_disfavoredOverload @MainActor
    init<S: StringProtocol>(_ title: S, glyph: Glyph, size: CGFloat = glyphSize) {
        self.init { Text(title) } icon: { glyph.image(size) }
    }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
    @MainActor
    init(_ title: LocalizedStringKey, glyph: Glyph, role: ButtonRole? = nil, action: @escaping () -> Void) {
        self.init(role: role, action: action) { SwiftUI.Label(title, glyph: glyph) }
    }

    @_disfavoredOverload @MainActor
    init<S: StringProtocol>(_ title: S, glyph: Glyph, role: ButtonRole? = nil, action: @escaping () -> Void) {
        self.init(role: role, action: action) { SwiftUI.Label(title, glyph: glyph) }
    }
}

extension Menu where Label == SwiftUI.Label<Text, Image> {
    @_disfavoredOverload @MainActor
    init<S: StringProtocol>(_ title: S, glyph: Glyph, @ViewBuilder content: () -> Content) {
        self.init(content: content) { SwiftUI.Label(title, glyph: glyph) }
    }
}
