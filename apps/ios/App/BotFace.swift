import SwiftUI

/// The face as it will look, above the ways to give it one: a figure, or a drawn shape and its colour. The desktop's
/// picture and drawn-from-words ways are left out: the server keeps no image for either yet, and there they only say so.
struct FaceCard: View {
    /// The bot's id once it exists, for the colour a bot without one is given.
    let bot: String
    let name: String
    @Binding var avatar: String
    @Binding var color: String
    /// Whether the drawn shapes are shown to pick from, rather than the figures.
    @Binding var shapesShown: Bool

    var body: some View {
        PageSection {
            BotAvatar(id: bot, name: name, avatar: avatar, color: color.isEmpty ? nil : color, size: 96)
                .frame(maxWidth: .infinity)
                .padding(.top, 16)
            Picker(String(localized: "Avatar"), selection: $shapesShown) {
                Text("Avatar").tag(false)
                Text("Shape").tag(true)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(12)
            grid(shapesShown ? faces.map(\.id) : mascots.map(\.id))
            // A figure keeps its own colour, so the colours are offered with the shapes only.
            if shapesShown {
                RowDivider()
                swatches.padding(.vertical, 6)
            }
        }
    }

    /// The face picked now: a retired figure shows as the one that took its place.
    var picked: String? {
        let own = avatar.trimmingCharacters(in: .whitespacesAndNewlines)
        guard own.hasPrefix("object:") else { return nil }
        let id = String(own.dropFirst("object:".count))
        return mascot(id)?.id ?? id
    }

    /// The colour the drawn shapes are shown in.
    var shapeColor: String { color.isEmpty ? botHex(id: bot, color: nil) : color }

    /// Faces to pick from: a figure shows its picture, a drawn shape its outline in the bot's colour.
    func grid(_ ids: [String]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 50, maximum: 64), spacing: 6)], spacing: 6) {
            ForEach(ids, id: \.self) { id in
                let on = picked == id
                Button { choose(id) } label: {
                    Group {
                        if let figure = mascotPicture(id) {
                            Image(uiImage: figure).resizable().scaledToFit()
                        } else if let face = faces.first(where: { $0.id == id }) {
                            FaceView(face: face, color: Color(hex: shapeColor))
                        }
                    }
                    .frame(width: 42, height: 42)
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .background(on ? Palette.accent : .clear, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(on ? Palette.outline : .clear, lineWidth: 2))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Shape: \(id)"))
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
    }

    /// A figure brings its colour, saved with the bot for an app that draws its colour without knowing the figure; a
    /// drawn shape keeps the colour the bot has.
    func choose(_ id: String) {
        avatar = "object:\(id)"
        if let figure = mascot(id) { color = figure.color }
    }

    var swatches: some View {
        let chosen = shapeColor
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 12) {
                ForEach(botColors, id: \.self) { hex in
                    Button { color = hex } label: {
                        Circle().fill(Color(hex: hex)).frame(width: 36, height: 36)
                            .overlay { if hex.lowercased() == chosen.lowercased() { Image(systemName: "checkmark").font(.system(size: 15, weight: .bold)).foregroundStyle(.white) } }
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(verbatim: hex))
                    .accessibilityAddTraits(hex.lowercased() == chosen.lowercased() ? .isSelected : [])
                }
            }
            .padding(.horizontal, 12)
        }
    }
}
