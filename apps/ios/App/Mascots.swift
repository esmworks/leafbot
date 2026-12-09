import UIKit

/// The clay figures a bot can be: the desktop's own pictures, kept once under `assets/mascots` and copied into the app
/// as they are. A bot's avatar names one as `object:<id>`, as it names a drawn face. Each comes with its colour a little
/// deepened, which its bot takes for what is coloured after it, dark enough for white words. In the order the picker
/// shows them, the desktop's.
let mascots: [(id: String, color: String)] = [
    ("mascot-bell", "#d5b752"),
    ("mascot-drop", "#28bce3"),
    ("mascot-bolt-tie", "#447eb5"),
    ("mascot-bowtie", "#ea832d"),
    ("mascot-ball", "#e7b82a"),
    ("mascot-camera", "#da2798"),
    ("mascot-clipboard", "#d08858"),
    ("mascot-ring", "#d92423"),
    ("mascot-daisy", "#d07a92"),
    ("mascot-forest", "#419663"),
    ("mascot-green-gear", "#9cc63e"),
    ("mascot-headphones", "#e64a42"),
    ("mascot-jacket", "#a88f68"),
    ("mascot-lilac", "#9a6eb9"),
    ("mascot-mint", "#6eb993"),
    ("mascot-monocle", "#cb6a3c"),
    ("mascot-moon", "#6eb9a9"),
    ("mascot-note", "#764691"),
    ("mascot-peach", "#da954e"),
    ("mascot-pink", "#cf7a8c"),
    ("mascot-plane", "#e19047"),
    ("mascot-planet", "#2971c8"),
    ("mascot-compass", "#e25646"),
    ("mascot-red-glasses", "#d72523"),
    ("mascot-snow", "#6e9cb9"),
    ("mascot-sunglasses", "#6db9b7"),
    ("mascot-wrench", "#9b623b"),
    ("mascot-yellow-tie", "#e3b72e"),
]

/// Figures that were offered for a while and are no longer: a bot that has one is drawn as the nearest that is left.
private let retired: [String: String] = [
    "mascot-yellow": "mascot-yellow-tie",
    "mascot-bolt": "mascot-bolt-tie",
    "mascot-peach-sprout": "mascot-peach",
    "mascot-teal": "mascot-moon",
    "mascot-blue": "mascot-drop",
    "mascot-bulb": "mascot-ball",
    "mascot-red-gear": "mascot-ring",
]

/// The figure `id` stands for, after a retired one is turned into the one that took its place; none when it is not one.
func mascot(_ id: String) -> (id: String, color: String)? {
    let now = retired[id] ?? id
    return mascots.first { $0.id == now }
}

/// A figure's picture, read from the app once and kept: a list draws the same few many times.
@MainActor func mascotPicture(_ id: String) -> UIImage? {
    guard let figure = mascot(id) else { return nil }
    if let kept = pictures[figure.id] { return kept }
    guard let path = Bundle.main.path(forResource: figure.id, ofType: "png", inDirectory: "mascots"),
          let picture = UIImage(contentsOfFile: path) else { return nil }
    pictures[figure.id] = picture
    return picture
}

@MainActor private var pictures: [String: UIImage] = [:]
