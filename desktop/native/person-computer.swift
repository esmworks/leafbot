// Moves the mouse and types on the person's own Mac for a bot they allowed to use it, and reads
// and presses the elements of its windows through the accessibility tree.
//
// The server starts this once and talks to it over stdin/stdout, one JSON object per line each
// way: a request carries an `id` and an `op`, and the answer carries the same `id` with `ok` and
// either the result or an `error`. Key names and screen pictures are handled by the server; this
// only posts the events, so it stays small and needs nothing beyond what macOS ships.
//
// macOS lets a program post input only once the person allowed it under Privacy & Security →
// Accessibility. Without that the events would be dropped silently, so every op that posts one
// checks first and answers `accessibility` instead.

import AppKit
import ApplicationServices
import Foundation

struct Failure: Error {
  let code: String
}

func number(_ v: Any?) throws -> Double {
  if let n = v as? NSNumber { return n.doubleValue }
  throw Failure(code: "badRequest")
}

func point(_ req: [String: Any], _ xKey: String, _ yKey: String) throws -> CGPoint {
  CGPoint(x: try number(req[xKey]), y: try number(req[yKey]))
}

func screenInfo() -> [String: Any] {
  let bounds = CGDisplayBounds(CGMainDisplayID())
  return [
    "accessibility": AXIsProcessTrusted(),
    "screen": CGPreflightScreenCaptureAccess(),
    "width": Double(bounds.width),
    "height": Double(bounds.height),
    "scale": Double(NSScreen.main?.backingScaleFactor ?? 1),
  ]
}

func askAccessibility() {
  _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
}

/// Opens System Settings at one list of Privacy & Security. This older address works on every macOS
/// the app runs on; newer versions send it on to their own page.
func openPane(_ anchor: String) {
  if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") {
    NSWorkspace.shared.open(url)
  }
}

func requireAccess() throws {
  if !AXIsProcessTrusted() { throw Failure(code: "accessibility") }
}

func post(_ event: CGEvent?) throws {
  guard let event else { throw Failure(code: "failed") }
  event.post(tap: .cghidEventTap)
}

func pause(_ ms: UInt32) { usleep(ms * 1000) }

func mouseTypes(_ button: String) -> (CGEventType, CGEventType, CGEventType, CGMouseButton) {
  switch button {
  case "right": return (.rightMouseDown, .rightMouseUp, .rightMouseDragged, .right)
  case "middle": return (.otherMouseDown, .otherMouseUp, .otherMouseDragged, .center)
  default: return (.leftMouseDown, .leftMouseUp, .leftMouseDragged, .left)
  }
}

func move(to p: CGPoint) throws {
  try post(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left))
}

func click(at p: CGPoint, button: String, count: Int) throws {
  let (down, up, _, which) = mouseTypes(button)
  try move(to: p)
  pause(30)
  for n in 1...max(1, min(count, 3)) {
    for type in [down, up] {
      let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: which)
      e?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
      try post(e)
    }
    pause(40)
  }
}

func drag(from a: CGPoint, to b: CGPoint) throws {
  try move(to: a)
  pause(30)
  try post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: a, mouseButton: .left))
  // In steps, so the app under it sees a drag and not a jump.
  let steps = 12
  for i in 1...steps {
    let t = Double(i) / Double(steps)
    let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
    try post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left))
    pause(15)
  }
  try post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: b, mouseButton: .left))
}

func scroll(at p: CGPoint, dx: Int32, dy: Int32) throws {
  try move(to: p)
  pause(30)
  try post(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0))
}

func flags(_ names: [String]) -> CGEventFlags {
  var f: CGEventFlags = []
  for n in names {
    switch n {
    case "command": f.insert(.maskCommand)
    case "control": f.insert(.maskControl)
    case "option": f.insert(.maskAlternate)
    case "shift": f.insert(.maskShift)
    case "fn": f.insert(.maskSecondaryFn)
    default: break
    }
  }
  return f
}

func press(code: CGKeyCode, modifiers: [String]) throws {
  let f = flags(modifiers)
  for down in [true, false] {
    let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
    e?.flags = f
    try post(e)
    pause(12)
  }
}

/// Types text as characters, whatever the keyboard layout: a line break presses Return.
func type(_ text: String) throws {
  let lines = text.components(separatedBy: "\n")
  for (i, line) in lines.enumerated() {
    var units = Array(line.utf16)
    while !units.isEmpty {
      // A key event carries a few characters at most; longer text goes in pieces.
      let piece = Array(units.prefix(16))
      units.removeFirst(piece.count)
      for down in [true, false] {
        let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
        piece.withUnsafeBufferPointer { e?.keyboardSetUnicodeString(stringLength: piece.count, unicodeString: $0.baseAddress) }
        try post(e)
      }
      pause(8)
    }
    if i < lines.count - 1 { try press(code: 36, modifiers: []) }
  }
}

// MARK: Elements
//
// A bot that lists a window's elements presses and fills them by id, so a button is pressed without
// the person's pointer moving and without a guess from a picture. An id belongs to one snapshot:
// `elements` numbers its answer anew each time and forgets the last, so an id from an older listing
// is refused as stale and the bot lists again.

let elementsMax = 300
let textsMax = 60
let textChars = 200
let walkNodesMax = 4000
let walkDepthMax = 14
let walkSeconds = 3.0

var generation = 0
var snapshot: [String: AXUIElement] = [:]

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? (v as AnyObject?) : nil
}

func stringAttr(_ el: AXUIElement, _ name: String) -> String {
  if let s = attr(el, name) as? String { return s }
  if let n = attr(el, name) as? NSNumber { return n.stringValue }
  return ""
}

func clip(_ s: String) -> String {
  let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
  return t.count > textChars ? String(t.prefix(textChars)) : t
}

func actions(_ el: AXUIElement) -> [String] {
  var names: CFArray?
  guard AXUIElementCopyActionNames(el, &names) == .success, let list = names as? [String] else { return [] }
  return list
}

func isSecure(_ el: AXUIElement) -> Bool {
  stringAttr(el, kAXSubroleAttribute) == "AXSecureTextField" || stringAttr(el, kAXRoleAttribute) == "AXSecureTextField"
}

func isSettable(_ el: AXUIElement, _ name: String) -> Bool {
  var settable = DarwinBoolean(false)
  return AXUIElementIsAttributeSettable(el, name as CFString, &settable) == .success && settable.boolValue
}

let editableRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]

func isEditable(_ el: AXUIElement, role: String) -> Bool {
  editableRoles.contains(role) && !isSecure(el) && isSettable(el, kAXValueAttribute)
}

func pressAction(_ el: AXUIElement) -> String? {
  let names = actions(el)
  return ["AXPress", "AXConfirm", "AXPick"].first { names.contains($0) }
}

func frame(_ el: AXUIElement) -> CGRect? {
  var p = CGPoint.zero
  var s = CGSize.zero
  guard let pv = attr(el, kAXPositionAttribute), CFGetTypeID(pv) == AXValueGetTypeID(),
    AXValueGetValue(pv as! AXValue, .cgPoint, &p),
    let sv = attr(el, kAXSizeAttribute), CFGetTypeID(sv) == AXValueGetTypeID(),
    AXValueGetValue(sv as! AXValue, .cgSize, &s)
  else { return nil }
  return CGRect(origin: p, size: s)
}

/// What names an element: its title, else its description, else its placeholder.
func labelOf(_ el: AXUIElement) -> String {
  for name in [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute as String] {
    let s = clip(stringAttr(el, name))
    if !s.isEmpty { return s }
  }
  if let titled = attr(el, kAXTitleUIElementAttribute), CFGetTypeID(titled) == AXUIElementGetTypeID() {
    let s = clip(stringAttr(titled as! AXUIElement, kAXValueAttribute))
    if !s.isEmpty { return s }
  }
  return ""
}

// Containers and decoration that say nothing alone; their children are walked all the same.
let quietRoles: Set<String> = [
  "AXGroup", "AXSplitGroup", "AXScrollArea", "AXUnknown", "AXLayoutArea", "AXLayoutItem", "AXSplitter",
  "AXScrollBar", "AXOutline", "AXTable", "AXList", "AXBrowser", "AXToolbar", "AXTabGroup", "AXMatte",
  "AXGrowArea", "AXRuler", "AXColumn", "AXCell", "AXWebArea", "AXSheet", "AXDrawer", "AXValueIndicator",
  "AXWindow", "AXImage",
]

struct Found {
  let el: AXUIElement
  let role: String
  let label: String
  let value: String
  let rect: CGRect
  let enabled: Bool
  let action: String?
}

func frontApp(_ name: String?) throws -> NSRunningApplication {
  let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
  if let name {
    let wanted = name.lowercased()
    if let app = apps.first(where: { ($0.localizedName ?? "").lowercased() == wanted || ($0.bundleIdentifier ?? "").lowercased() == wanted }) { return app }
    throw Failure(code: "noWindow")
  }
  guard let app = NSWorkspace.shared.frontmostApplication else { throw Failure(code: "noWindow") }
  return app
}

func listElements(_ appName: String?) throws -> [String: Any] {
  let app = try frontApp(appName)
  let root = AXUIElementCreateApplication(app.processIdentifier)
  let window = (attr(root, kAXFocusedWindowAttribute) ?? attr(root, kAXMainWindowAttribute) ?? (attr(root, kAXWindowsAttribute) as? [AnyObject])?.first)
    .flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
  guard let window else { throw Failure(code: "noWindow") }

  var found: [Found] = []
  var texts: [(CGFloat, CGFloat, String)] = []
  var queue: [(AXUIElement, Int)] = [(window, 0)]
  var visited = 0
  var cutShort = false
  let deadline = Date().addingTimeInterval(walkSeconds)

  // The menu bar: its top-level items only, never their submenus, which would fill the list.
  if let bar = attr(root, kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID() {
    for item in (attr(bar as! AXUIElement, kAXChildrenAttribute) as? [AXUIElement]) ?? [] {
      guard let rect = frame(item), rect.width > 0 else { continue }
      let label = labelOf(item)
      if label.isEmpty { continue }
      found.append(Found(el: item, role: "MenuBarItem", label: label, value: "", rect: rect, enabled: true, action: pressAction(item) == nil ? nil : "press"))
    }
  }

  var next = 0
  while next < queue.count {
    if visited >= walkNodesMax || Date() > deadline { cutShort = true; break }
    let (el, depth) = queue[next]
    next += 1
    visited += 1
    let role = stringAttr(el, kAXRoleAttribute)
    let rect = frame(el)
    if role == "AXStaticText" {
      let t = clip(stringAttr(el, kAXValueAttribute).isEmpty ? stringAttr(el, kAXTitleAttribute) : stringAttr(el, kAXValueAttribute))
      if !t.isEmpty { texts.append((rect?.minY ?? 0, rect?.minX ?? 0, t)) }
    } else if let rect, rect.width > 0, rect.height > 0, role != "AXMenuBar" {
      let secure = isSecure(el)
      let editable = isEditable(el, role: role)
      let press = pressAction(el) != nil
      let label = labelOf(el)
      let value = secure ? "" : clip(stringAttr(el, kAXValueAttribute))
      let quiet = quietRoles.contains(role) && !press && !editable
      if !quiet && (press || editable || !label.isEmpty || !value.isEmpty) {
        let enabled = (attr(el, kAXEnabledAttribute) as? NSNumber)?.boolValue ?? true
        found.append(Found(el: el, role: String(role.dropFirst(2)), label: label, value: value, rect: rect, enabled: enabled, action: editable ? "edit" : (press ? "press" : nil)))
      }
    }
    if depth < walkDepthMax, role != "AXMenuBar" {
      for child in (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? [] { queue.append((child, depth + 1)) }
    }
  }

  // The ones that can be pressed or filled come first, each group in reading order.
  func reading(_ a: Found, _ b: Found) -> Bool {
    a.rect.minY != b.rect.minY ? a.rect.minY < b.rect.minY : a.rect.minX < b.rect.minX
  }
  let doable = found.filter { $0.action != nil && $0.enabled }.sorted(by: reading)
  let rest = found.filter { !($0.action != nil && $0.enabled) }.sorted(by: reading)
  let all = doable + rest
  if all.count > elementsMax { cutShort = true }
  let chosen = all.prefix(elementsMax)

  generation += 1
  snapshot = [:]
  var out: [[String: Any]] = []
  for (i, f) in chosen.enumerated() {
    let id = "\(generation).\(i + 1)"
    snapshot[id] = f.el
    var item: [String: Any] = [
      "id": id, "role": f.role, "label": f.label, "value": f.value,
      "x": Double(f.rect.minX), "y": Double(f.rect.minY), "width": Double(f.rect.width), "height": Double(f.rect.height),
      "enabled": f.enabled,
    ]
    item["action"] = f.action ?? NSNull()
    out.append(item)
  }
  var seen = Set<String>()
  let shownTexts = texts.sorted { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 < $1.1 }.map { $0.2 }.filter { seen.insert($0).inserted }.prefix(textsMax)
  return [
    "app": app.localizedName ?? "",
    "window": clip(stringAttr(window, kAXTitleAttribute)),
    "elements": out,
    "texts": Array(shownTexts),
    "truncated": cutShort,
  ]
}

/// The element an id stands for, or a stale error when the id is from an older listing or the
/// element has gone since.
func resolve(_ req: [String: Any]) throws -> AXUIElement {
  guard let id = req["element"] as? String else { throw Failure(code: "badRequest") }
  guard let el = snapshot[id], id.hasPrefix("\(generation).") else { throw Failure(code: "stale") }
  var role: CFTypeRef?
  if AXUIElementCopyAttributeValue(el, kAXRoleAttribute as CFString, &role) == .invalidUIElement { throw Failure(code: "stale") }
  return el
}

func pressElement(_ el: AXUIElement) throws {
  guard let action = pressAction(el) else { throw Failure(code: "noAction") }
  if let enabled = attr(el, kAXEnabledAttribute) as? NSNumber, !enabled.boolValue { throw Failure(code: "disabled") }
  if AXUIElementPerformAction(el, action as CFString) != .success { throw Failure(code: "failed") }
}

/// Puts text into a field through its value, so the pointer and the keys stay the person's. A
/// password field is refused: passwords are the person's own to type.
func fillElement(_ el: AXUIElement, _ text: String) throws {
  if isSecure(el) { throw Failure(code: "secure") }
  guard isSettable(el, kAXValueAttribute) else { throw Failure(code: "notEditable") }
  _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
  if AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, text as CFString) != .success { throw Failure(code: "failed") }
}

func handle(_ req: [String: Any]) throws -> [String: Any] {
  switch req["op"] as? String {
  case "status":
    return screenInfo()
  case "request":
    // macOS shows its own question for each permission only until it was answered once. With a
    // `pane`, that permission alone is asked for, which also puts the app in its list, and System
    // Settings opens where it is turned on: the way left after a no.
    switch req["pane"] as? String {
    case "accessibility":
      askAccessibility()
      openPane("Privacy_Accessibility")
    case "screen":
      _ = CGRequestScreenCaptureAccess()
      openPane("Privacy_ScreenCapture")
    case nil:
      askAccessibility()
      _ = CGRequestScreenCaptureAccess()
    default:
      throw Failure(code: "badRequest")
    }
    return screenInfo()
  case "move":
    try requireAccess()
    try move(to: try point(req, "x", "y"))
  case "click":
    try requireAccess()
    try click(at: try point(req, "x", "y"), button: req["button"] as? String ?? "left", count: Int(try number(req["count"] ?? 1)))
  case "drag":
    try requireAccess()
    try drag(from: try point(req, "fromX", "fromY"), to: try point(req, "toX", "toY"))
  case "scroll":
    try requireAccess()
    try scroll(at: try point(req, "x", "y"), dx: Int32(try number(req["dx"] ?? 0)), dy: Int32(try number(req["dy"] ?? 0)))
  case "type":
    try requireAccess()
    guard let text = req["text"] as? String else { throw Failure(code: "badRequest") }
    try type(text)
  case "key":
    try requireAccess()
    let code = CGKeyCode(try number(req["code"]))
    try press(code: code, modifiers: req["modifiers"] as? [String] ?? [])
  case "elements":
    try requireAccess()
    return try listElements(req["app"] as? String)
  case "press":
    try requireAccess()
    try pressElement(try resolve(req))
  case "set_text":
    try requireAccess()
    guard let text = req["text"] as? String else { throw Failure(code: "badRequest") }
    try fillElement(try resolve(req), text)
  default:
    throw Failure(code: "badRequest")
  }
  return [:]
}

func answer(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj), let line = String(data: data, encoding: .utf8) else { return }
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

// A window that does not answer must not hold the helper for long.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1.0)

while let line = readLine() {
  guard let data = line.data(using: .utf8),
    let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  else { continue }
  let id = req["id"] ?? NSNull()
  do {
    var out = try handle(req)
    out["id"] = id
    out["ok"] = true
    answer(out)
  } catch let f as Failure {
    answer(["id": id, "ok": false, "error": f.code])
  } catch {
    answer(["id": id, "ok": false, "error": "failed"])
  }
}
