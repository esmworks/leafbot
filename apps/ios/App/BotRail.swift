import OrbKit
import SwiftUI
import UIKit

/// The bots a chat can switch to without going back to the list: the pinned ones in the person's order, then the
/// others by their latest word, so the few within reach are the ones used most. Archived bots are left out, and the
/// open chat's bot is kept in even when it would not make the cut, so the strip always shows where the person is.
@MainActor func railBots(_ store: ChatStore, keeping current: String?, limit: Int = 6) -> [Bot] {
    let live = store.bots.filter { $0.archived != true }
    let pinned = store.inOrder(live.filter { store.isPinned($0.id) })
    func latest(_ bot: Bot) -> Int64 {
        store.chats(of: bot.id).compactMap { store.latest[$0.id]?.createdAt }.max() ?? 0
    }
    let others: [Bot] = live.filter { !store.isPinned($0.id) }
    let times: [Int64] = others.map(latest)
    let order: [Int] = others.indices.sorted { a, b in times[a] != times[b] ? times[a] > times[b] : a < b }
    let rest: [Bot] = order.map { others[$0] }
    var list = Array((pinned + rest).prefix(limit))
    if let current, !list.isEmpty, !list.contains(where: { $0.id == current }), let bot = live.first(where: { $0.id == current }) {
        list[list.count - 1] = bot
    }
    return list
}

/// A pan that begins only at the right edge of the screen, moving inwards. The left edge is the system's way back;
/// the right one has no gesture of its own, so a pull from it can mean "another bot" without taking anything away.
/// It does not begin for a scroll or a tap that starts near the edge: only a sideways start counts. The system's own
/// edge recogniser is not used, as it reads where a touch began from the screen's hardware and so cannot be tried
/// in the simulator.
struct RightEdgePan: UIGestureRecognizerRepresentable {
    enum Phase { case began, moved, ended, cancelled }
    /// Off, the edge is left to whatever lies under it.
    let active: Bool
    let changed: (Phase, CGPoint) -> Void

    /// How close to the edge a pull must start.
    static let reach: CGFloat = 24

    func makeCoordinator(converter: CoordinateSpaceConverter) -> EdgeStart { EdgeStart() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        pan.maximumNumberOfTouches = 1
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        recognizer.isEnabled = active
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let at = context.converter.localLocation
        switch recognizer.state {
        case .began: changed(.began, at)
        case .changed: changed(.moved, at)
        case .ended: changed(.ended, at)
        case .cancelled, .failed: changed(.cancelled, at)
        default: break
        }
    }

    /// Lets the pan begin only for a sideways pull that starts at the right edge.
    final class EdgeStart: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer, let window = pan.view?.window else { return false }
            let moved = pan.translation(in: window)
            let start = pan.location(in: window).x - moved.x
            return start > window.bounds.width - RightEdgePan.reach && moved.x < 0 && abs(moved.x) > abs(moved.y)
        }
    }
}

/// A strip of bots that comes in from the right edge of a chat. Sliding the finger up or down picks one and
/// letting go opens it; letting go without having slid leaves the strip open to tap, and a tap beside it puts it
/// away. The pick starts on nothing, so a pull from the edge alone never changes the chat.
struct BotRail: ViewModifier {
    let store: ChatStore
    /// The open chat's bot, ringed in the strip.
    let current: String?
    /// Only while a chat at the bottom of the stack is shown: a thread or a chat between two bots has one under it to
    /// go back to, and the list has its bots in view already.
    let enabled: Bool
    let open: (Bot) -> Void

    @State private var bots: [Bot] = []
    @State private var shown = false
    @State private var aim: String?
    @State private var start: CGPoint = .zero
    @State private var size: CGSize = .zero

    static let row: CGFloat = 68
    static let width: CGFloat = 76
    static let pad: CGFloat = 10
    /// How far the finger slides up or down before it starts picking.
    static let slide: CGFloat = 12

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
            // Always there and faded rather than added and removed: a view on its way out keeps taking touches until
            // its fade ends, so a tap on back right after closing the strip only closed it again.
            .overlay {
                Color.black.opacity(shown ? 0.18 : 0)
                    .ignoresSafeArea()
                    .onTapGesture { close() }
                    .allowsHitTesting(shown)
            }
            .overlay(alignment: .trailing) {
                // The strip too stays in place and slides off the edge, taking touches only while open: removed, it
                // would take them for as long as it slid out.
                if enabled {
                    ZStack(alignment: .trailing) {
                        handle
                            .opacity(shown ? 0 : 1)
                            .allowsHitTesting(!shown)
                            .accessibilityHidden(shown)
                        strip
                            .offset(x: shown ? 0 : Self.width + 32)
                            .allowsHitTesting(shown)
                            .accessibilityHidden(!shown)
                    }
                }
            }
            .gesture(RightEdgePan(active: enabled, changed: track))
            .sensoryFeedback(.selection, trigger: aim) { _, new in new != nil }
            .onChange(of: enabled) { if !enabled { close() } }
    }

    /// A thin mark on the edge that tells the strip is there; tapping it opens the strip too.
    var handle: some View {
        Button(action: show) {
            Capsule()
                .fill(Palette.mutedText.opacity(0.4))
                .frame(width: 4, height: 36)
                .padding(.trailing, 3)
                .frame(width: 18, height: 72, alignment: .trailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Switch bot"))
    }

    var strip: some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 24, bottomLeadingRadius: 24)
        return VStack(spacing: 0) {
            ForEach(bots, id: \.id) { bot in
                Button { pick(bot) } label: {
                    RailItem(bot: bot, here: bot.id == current, aimed: bot.id == aim)
                        .frame(width: Self.width, height: Self.row)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.vertical, Self.pad)
        .background(Palette.card, in: shape)
        .overlay(shape.stroke(Palette.border, lineWidth: 1))
        .shadow(color: .black.opacity(0.18), radius: 16, x: -2)
    }

    /// The top of the strip in the chat's space; the strip sits in the middle of the chat's height.
    var top: CGFloat { (size.height - CGFloat(bots.count) * Self.row - 2 * Self.pad) / 2 }

    /// The bot whose row is under the finger, while the finger is near the strip.
    func bot(at point: CGPoint) -> Bot? {
        guard point.x > size.width - Self.width * 2 else { return nil }
        let index = Int(((point.y - top - Self.pad) / Self.row).rounded(.down))
        return bots.indices.contains(index) ? bots[index] : nil
    }

    func track(_ phase: RightEdgePan.Phase, _ at: CGPoint) {
        guard enabled else { return }
        switch phase {
        case .began:
            start = at
            show()
        case .moved:
            // A pull straight in only opens the strip; picking starts once the finger slides along it.
            if aim != nil || abs(at.y - start.y) > Self.slide { aim = bot(at: at)?.id }
        case .ended:
            if let aim, let bot = bots.first(where: { $0.id == aim }) {
                pick(bot)
            } else if size.width - at.x < 24 {
                // Barely pulled in: taken for a touch of the edge.
                close()
            } else {
                aim = nil
            }
        case .cancelled:
            close()
        }
    }

    func show() {
        bots = railBots(store, keeping: current)
        aim = nil
        guard !bots.isEmpty else { return }
        withMotion(.snappy) { shown = true }
    }

    func close() {
        aim = nil
        withMotion(.snappy) { shown = false }
    }

    func pick(_ bot: Bot) {
        close()
        if bot.id != current { open(bot) }
    }
}

/// One bot in the strip: its face and its name, the open chat's ringed, the one under the finger raised.
private struct RailItem: View {
    let bot: Bot
    let here: Bool
    let aimed: Bool

    var body: some View {
        VStack(spacing: 4) {
            BotAvatar(id: bot.id, name: bot.name, avatar: bot.avatar, color: bot.color, size: 38)
                .padding(3)
                .overlay(Circle().stroke(here ? Palette.foreground : .clear, lineWidth: 2))
            Text(bot.name)
                .font(.system(size: 11, weight: here || aimed ? .semibold : .regular))
                .foregroundStyle(here || aimed ? Palette.foreground : Palette.mutedText)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .padding(.horizontal, 4)
        }
        .scaleEffect(aimed ? 1.14 : 1)
        .animation(motion(.snappy(duration: 0.18)), value: aimed)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: bot.name))
        .accessibilityAddTraits(here ? .isSelected : [])
    }
}

extension View {
    func botRail(store: ChatStore, current: String?, enabled: Bool, open: @escaping (Bot) -> Void) -> some View {
        modifier(BotRail(store: store, current: current, enabled: enabled, open: open))
    }
}
