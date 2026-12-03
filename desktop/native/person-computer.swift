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
//
// The same helper writes down what the person does when they show a bot a task (`watch_start`,
// `watch_read`, `watch_stop`). That listens through an event tap that only reads, which macOS
// allows under Privacy & Security → Input Monitoring, and answers `inputMonitoring` without it.

import AppKit
import ApplicationServices
import Carbon.HIToolbox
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
    "input": CGPreflightListenEventAccess(),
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

/// Puts the pointer at `p` for a step that presses or turns something there, refused when that is
/// Leaf Bot. Asked again once the pointer is there, since the strip at the top lets clicks through
/// until the pointer comes over it.
func pointAt(_ p: CGPoint) throws {
  try keepOffLeafBot(p)
  try move(to: p)
  pause(120)
  try keepOffLeafBot(p)
}

func click(at p: CGPoint, button: String, count: Int) throws {
  let (down, up, _, which) = mouseTypes(button)
  try pointAt(p)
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
  try keepOffLeafBot(b)
  try pointAt(a)
  try post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: a, mouseButton: .left))
  // In steps, so the app under it sees a drag and not a jump.
  let steps = 12
  for i in 1...steps {
    let t = Double(i) / Double(steps)
    let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
    try post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left))
    pause(15)
  }
  // Something of Leaf Bot came up under the end on the way: let go where it started instead.
  if leafBotAt(b) {
    try post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: a, mouseButton: .left))
    try post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: a, mouseButton: .left))
    throw Failure(code: "ownWindow")
  }
  try post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: b, mouseButton: .left))
}

func scroll(at p: CGPoint, dx: Int32, dy: Int32) throws {
  try pointAt(p)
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
  if ownPids.isEmpty { ownPids = ancestorPids() }
  if isOwn(app.processIdentifier) { throw Failure(code: "ownWindow") }
  let root = AXUIElementCreateApplication(app.processIdentifier)
  let window = (attr(root, kAXFocusedWindowAttribute) ?? attr(root, kAXMainWindowAttribute) ?? (attr(root, kAXWindowsAttribute) as? [AnyObject])?.first)
    .flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
  guard let window else { throw Failure(code: "noWindow") }
  // A browser showing Leaf Bot's page: its elements are as much Leaf Bot's as its own windows'.
  if isLeafBotTitle(stringAttr(window, kAXTitleAttribute)) { throw Failure(code: "ownWindow") }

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
    if role == "AXWebArea",
      isLeafBotAddress(attr(el, kAXURLAttribute)) || isLeafBotTitle(stringAttr(el, kAXTitleAttribute))
    {
      throw Failure(code: "ownWindow")
    }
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
  if isOwn(elementPid(el)) || showsLeafBot(el) { throw Failure(code: "ownWindow") }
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

// MARK: Watching
//
// Teaching a task by showing it: while the person works, each click, drag, scroll, typed text and
// key press is written down with what it was done to (a button's words, a field's label) and the
// app and window it happened in, so the steps can be read back as a skill. The tap only reads.
//
// What is typed while a password field has the focus is never kept: not the characters, not their
// count. macOS itself turns secure event input on while a password field is focused, and then does
// not hand the keys to a tap at all; the check of the focused element is a second one on top of it.
// Events of Leaf Bot's own windows, and events this helper posted itself, are left out.

let watchStepsMax = 200
let watchTextMax = 500
let watchMaxSeconds = 14.0 * 60
let watchQuietSeconds = 90.0
/// A pause this long ends the text being typed: the next keys are a new step.
let typingPause = 3.0
/// The longest a lookup in another app may hold up the person's input.
let lookupSeconds = 0.25

/// Where a step happened and what it was done to.
struct Place {
  var app = ""
  var window = ""
  var role = "Element"
  var label = ""
  var pid: pid_t = 0
}

final class Box<T> {
  let lock = NSLock()
  var value: T?
}

let lookupQueue = DispatchQueue(label: "leafbot.lookup")

/// Runs `work` where a hung app cannot stall the tap: the answer comes back within `seconds` or is nil.
func bounded<T>(_ seconds: Double, _ work: @escaping () -> T?) -> T? {
  let box = Box<T>()
  let done = DispatchSemaphore(value: 0)
  lookupQueue.async {
    let v = work()
    box.lock.lock()
    box.value = v
    box.lock.unlock()
    done.signal()
  }
  if done.wait(timeout: .now() + seconds) == .timedOut { return nil }
  box.lock.lock()
  defer { box.lock.unlock() }
  return box.value
}

func parentPid(_ pid: pid_t) -> pid_t? {
  var info = kinfo_proc()
  var size = MemoryLayout<kinfo_proc>.stride
  var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
  guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
  return info.kp_eproc.e_ppid
}

/// The processes this helper runs under: the server, and the desktop app that started it.
func ancestorPids() -> Set<pid_t> {
  var pids = Set<pid_t>()
  var pid = getppid()
  while pid > 1, !pids.contains(pid) {
    pids.insert(pid)
    guard let up = parentPid(pid) else { break }
    pid = up
  }
  return pids
}

var ownPids = Set<pid_t>()

func isOwn(_ pid: pid_t) -> Bool {
  if pid == getpid() || ownPids.contains(pid) { return true }
  // A desktop app of this project that did not start this helper, a development copy for one.
  return (NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "").hasPrefix("com.esmworks.leafbot")
}

/// The process that has the keyboard: the owner of the focused element (a search such as Spotlight
/// has it without becoming the front app), else the focused app; 0 when macOS says neither. Never
/// the front app instead: while Spotlight is open that is the app behind it, and an approved Return
/// would be sent there.
func keyboardOwner() -> pid_t {
  let system = AXUIElementCreateSystemWide()
  for name in [kAXFocusedUIElementAttribute, kAXFocusedApplicationAttribute] {
    if let el = attr(system, name), CFGetTypeID(el) == AXUIElementGetTypeID() {
      let pid = elementPid(el as! AXUIElement)
      if pid > 0 { return pid }
    }
  }
  return 0
}

/// Before a key or text the person said yes to on a card: the keyboard goes back to `pid`, which had
/// it when they were asked, since answering the card gave it to Leaf Bot. Refused when that was Leaf
/// Bot itself, or when it cannot come back (an app that quit, or a search such as Spotlight, which
/// closed when it lost the keyboard): the key would land somewhere the person did not see it aimed.
func giveKeyboardBack(to pid: pid_t) throws {
  if ownPids.isEmpty { ownPids = ancestorPids() }
  if isOwn(pid) { throw Failure(code: "focusLost") }
  if keyboardOwner() == pid { return }
  guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated, app.activationPolicy == .regular
  else { throw Failure(code: "focusLost") }
  // The newer cooperative activation is turned down for a helper in the background; this one, though
  // marked old, still brings the app forward (tried on macOS 27).
  _ = app.activate(options: [.activateIgnoringOtherApps])
  let until = Date().addingTimeInterval(1.0)
  while Date() < until {
    RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    if keyboardOwner() == pid { return }
  }
  throw Failure(code: "focusLost")
}

func keyboardTarget(_ req: [String: Any]) throws {
  guard let v = req["focus"], !(v is NSNull) else { return }
  try giveKeyboardBack(to: pid_t(try number(v)))
}

// MARK: Leaf Bot's own windows
//
// A bot never touches Leaf Bot itself: its chat speaks for the person, and its cards, in its window
// and in the strip at the top, say yes to bots, that bot's own next step among them. So a click,
// drag or scroll that would reach one of its windows or its menu, a key or text while it has the
// keyboard, and the elements of its windows are refused with `ownWindow`.

/// Answers from the accessibility tree about the point under a click may take a busy app a moment.
let hitSeconds = 1.0

/// The windows at `p` in the window server's list, front to back, each with its owner and whether it
/// is kept out of screen pictures. Leaf Bot's pointer overlay is the one window of Leaf Bot that is:
/// it lets clicks through and sits right where the bot points, which is how it is told apart.
func windowsAt(_ p: CGPoint) -> [(pid: pid_t, hidden: Bool)] {
  guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
  else { return [] }
  var out: [(pid: pid_t, hidden: Bool)] = []
  for w in list {
    guard let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
      let b = w[kCGWindowBounds as String], CFGetTypeID(b as CFTypeRef) == CFDictionaryGetTypeID(),
      let rect = CGRect(dictionaryRepresentation: b as! CFDictionary), rect.contains(p)
    else { continue }
    if let alpha = (w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue, alpha <= 0 { continue }
    let hidden = (w[kCGWindowSharingState as String] as? NSNumber)?.uint32Value == CGWindowSharingType.none.rawValue
    out.append((pid, hidden))
  }
  return out
}

func isOverlay(_ w: (pid: pid_t, hidden: Bool)) -> Bool { w.hidden && isOwn(w.pid) }

/// Whether a click at `p` would reach Leaf Bot. The accessibility tree is asked first: it goes by the
/// window that takes the click, so it passes over the strip at the top where that lets clicks
/// through. When it names something else, that stands. When it names Leaf Bot, that stands too,
/// unless the topmost window there is the pointer overlay, which the tree may have named instead of
/// what is under it: then the first window under the overlay decides. When the tree cannot say, the
/// topmost window other than the overlay decides. Another app's window that shows Leaf Bot's page
/// (`showsLeafBot`) counts as Leaf Bot.
func leafBotAt(_ p: CGPoint) -> Bool {
  if ownPids.isEmpty { ownPids = ancestorPids() }
  let hit = bounded(hitSeconds) { () -> (el: AXUIElement, pid: pid_t)? in
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &found) == .success, let found
    else { return nil }
    let pid = elementPid(found)
    return pid > 0 ? (found, pid) : nil
  }
  if let hit, !isOwn(hit.pid) { return showsLeafBot(hit.el) || leafBotTitleAt(p) }
  let windows = windowsAt(p)
  if hit != nil, let top = windows.first, !isOverlay(top) { return true }
  guard let under = windows.first(where: { !isOverlay($0) }) else { return false }
  return isOwn(under.pid) || leafBotTitleAt(p)
}

func keepOffLeafBot(_ p: CGPoint) throws {
  if leafBotAt(p) { throw Failure(code: "ownWindow") }
}

/// Refused while Leaf Bot has the keyboard, in its own windows or in a browser showing its page.
/// When macOS does not say who has it, Leaf Bot in front counts as having it: a refusal there costs
/// a click, a key sent into it could answer a card.
func keyboardOffLeafBot() throws {
  if keyboardOnLeafBot() { throw Failure(code: "ownWindow") }
}

func keyboardOnLeafBot() -> Bool {
  if ownPids.isEmpty { ownPids = ancestorPids() }
  var pid = keyboardOwner()
  if pid == 0 { pid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0 }
  if pid > 0 && isOwn(pid) { return true }
  let system = AXUIElementCreateSystemWide()
  if let el = attr(system, kAXFocusedUIElementAttribute), CFGetTypeID(el) == AXUIElementGetTypeID(),
    showsLeafBot(el as! AXUIElement)
  {
    return true
  }
  return pid > 0 && isLeafBotTitle(windowTitleOf(AXUIElementCreateApplication(pid), pid: pid))
}

// MARK: Leaf Bot's page in a browser
//
// A browser can show Leaf Bot's page too, at this computer's own address or on the account's site,
// and its cards say yes to bots there just as in Leaf Bot's own windows. A browser is not one of
// Leaf Bot's processes, so the page is told by what the browser says of it: the title the page sets
// (`Leaf Bot`, with the count of unread conversations before it, and in a window's title perhaps the
// browser's name after it) or its address on the account's site. A page of anyone else's that takes
// the same title only keeps bots off itself.

let leafBotTitle = try! NSRegularExpression(pattern: "^(?:\\(\\d+\\) )?Leaf Bot(?: [-\u{2013}\u{2014}|] .*)?$")
let leafBotSites: Set<String> = ["www.leafbot.app", "leafbot.app"]

func isLeafBotTitle(_ s: String) -> Bool {
  let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
  return leafBotTitle.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil
}

/// The account's page of the person's servers, which shows their bots and cards.
func isLeafBotAddress(_ v: AnyObject?) -> Bool {
  let url = (v as? URL) ?? (v as? String).flatMap { URL(string: $0) }
  guard let url, let host = url.host?.lowercased(), leafBotSites.contains(host) else { return false }
  return url.path.lowercased().hasPrefix("/bots")
}

/// Whether `el` lies in a page or a window that shows Leaf Bot: the elements above it, up to its
/// window, are asked for a page's address and title. When the browser does not answer in time, its
/// window's title decides.
func showsLeafBot(_ el: AXUIElement) -> Bool {
  let walked = bounded(hitSeconds) { () -> Bool? in
    var at: AXUIElement? = el
    for _ in 0..<100 {
      guard let cur = at else { break }
      let role = stringAttr(cur, kAXRoleAttribute)
      if role == "AXWebArea",
        isLeafBotAddress(attr(cur, kAXURLAttribute)) || isLeafBotTitle(stringAttr(cur, kAXTitleAttribute))
      {
        return true
      }
      if role == "AXWindow" { return isLeafBotTitle(stringAttr(cur, kAXTitleAttribute)) }
      at = attr(cur, kAXParentAttribute).flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
    }
    return nil
  }
  if let walked { return walked }
  return isLeafBotTitle(windowTitleOf(el, pid: elementPid(el)))
}

/// Whether the topmost window at `p` other than the pointer overlay is titled as Leaf Bot's page,
/// from the window server's list: an answer that needs nothing of a browser that may be busy.
func leafBotTitleAt(_ p: CGPoint) -> Bool {
  guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
  else { return false }
  for w in list {
    guard let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
      let b = w[kCGWindowBounds as String], CFGetTypeID(b as CFTypeRef) == CFDictionaryGetTypeID(),
      let rect = CGRect(dictionaryRepresentation: b as! CFDictionary), rect.contains(p)
    else { continue }
    if let alpha = (w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue, alpha <= 0 { continue }
    let hidden = (w[kCGWindowSharingState as String] as? NSNumber)?.uint32Value == CGWindowSharingType.none.rawValue
    if isOverlay((pid: pid, hidden: hidden)) { continue }
    return isLeafBotTitle(w[kCGWindowName as String] as? String ?? "")
  }
  return false
}

func appName(_ pid: pid_t) -> String {
  clip(NSRunningApplication(processIdentifier: pid)?.localizedName ?? "")
}

func elementPid(_ el: AXUIElement) -> pid_t {
  var pid: pid_t = 0
  _ = AXUIElementGetPid(el, &pid)
  return pid
}

func windowTitleOf(_ el: AXUIElement, pid: pid_t) -> String {
  if stringAttr(el, kAXRoleAttribute) == "AXWindow" { return clip(stringAttr(el, kAXTitleAttribute)) }
  if let w = attr(el, kAXWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() {
    return clip(stringAttr(w as! AXUIElement, kAXTitleAttribute))
  }
  let app = AXUIElementCreateApplication(pid)
  if let w = attr(app, kAXFocusedWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() {
    return clip(stringAttr(w as! AXUIElement, kAXTitleAttribute))
  }
  return ""
}

let wrapperRoles: Set<String> = ["AXStaticText", "AXImage", "AXGroup", "AXUnknown", "AXCell", "AXRow", "AXLayoutArea", "AXScrollArea"]

/// What an element is, as a person would name it: its own words, or those of the nearest thing
/// around it that has some (the button an icon or a caption belongs to). A field is named by its
/// label only, never by what is in it.
func describeElement(_ start: AXUIElement) -> (role: String, label: String) {
  var el = start
  let first = stringAttr(el, kAXRoleAttribute)
  if editableRoles.contains(first) || isSecure(el) {
    return (String(first.dropFirst(2)), isSecure(el) ? "" : labelOf(el))
  }
  for _ in 0..<5 {
    let role = stringAttr(el, kAXRoleAttribute)
    var label = labelOf(el)
    if label.isEmpty && role == "AXStaticText" { label = clip(stringAttr(el, kAXValueAttribute)) }
    if !label.isEmpty || (!wrapperRoles.contains(role) && !role.isEmpty) {
      return (String(role.dropFirst(2)), label)
    }
    guard let parent = attr(el, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
    el = parent as! AXUIElement
  }
  return (String(first.dropFirst(2)), "")
}

func placeOf(_ el: AXUIElement) -> Place {
  let pid = elementPid(el)
  let (role, label) = describeElement(el)
  return Place(app: appName(pid), window: windowTitleOf(el, pid: pid), role: role.isEmpty ? "Element" : role, label: label, pid: pid)
}

func frontPlace() -> Place {
  guard let app = NSWorkspace.shared.frontmostApplication else { return Place() }
  return Place(app: appName(app.processIdentifier), window: "", role: "Element", label: "", pid: app.processIdentifier)
}

/// The element under a point, named; the front app when the system cannot say.
func placeAt(_ p: CGPoint) -> Place {
  bounded(lookupSeconds) { () -> Place? in
    var found: AXUIElement?
    if AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &found) == .success, let found {
      return placeOf(found)
    }
    return nil
  } ?? frontPlace()
}

/// The element with the keyboard focus, named, and whether it is a password field.
func focusPlace() -> (place: Place, secure: Bool) {
  bounded(lookupSeconds) { () -> (place: Place, secure: Bool)? in
    guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
    var focused = attr(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute)
    if focused == nil { focused = attr(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedUIElementAttribute) }
    guard let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
    let el = focused as! AXUIElement
    return (placeOf(el), isSecure(el))
  } ?? (frontPlace(), false)
}

func placeDict(_ p: Place) -> [String: Any] {
  ["app": p.app, "window": p.window, "role": p.role, "label": p.label]
}

/// Text being typed, not yet a step.
struct Typing {
  var place: Place
  var secure: Bool
  var text = ""
  var lastAt = Date()
}

final class Recorder {
  private let lock = NSLock()
  private var steps: [[String: Any]] = []
  private var typing: Typing?
  private var recording = false
  private var full = false
  private var startedAt = Date()
  private var touchedAt = Date()
  private var tap: CFMachPort?
  private var loop: CFRunLoop?
  private var watchdog: DispatchSourceTimer?
  // The mouse button going down names the element; its release decides click or drag.
  private var down: (place: Place, at: CGPoint, dragged: Bool, own: Bool)?
  // A burst of keys keeps the focus it started with: asking the focused app on every key would
  // slow typing, and a key that moves the focus ends the burst anyway.
  private var focus: (place: Place, secure: Bool)?

  func start() throws -> [String: Any] {
    stopCapture()
    lock.lock()
    steps = []
    typing = nil
    full = false
    down = nil
    focus = nil
    startedAt = Date()
    touchedAt = Date()
    lock.unlock()
    ownPids = ancestorPids()

    let types: [CGEventType] = [.leftMouseDown, .leftMouseUp, .leftMouseDragged, .rightMouseDown, .otherMouseDown, .scrollWheel, .keyDown]
    let mask: CGEventMask = types.reduce(0) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
    let ready = DispatchSemaphore(value: 0)
    let thread = Thread { [self] in
      guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: watchCallback, userInfo: nil) else {
        ready.signal()
        return
      }
      let source = CFMachPortCreateRunLoopSource(nil, tap, 0)
      let run = CFRunLoopGetCurrent()
      CFRunLoopAddSource(run, source, .commonModes)
      CGEvent.tapEnable(tap: tap, enable: true)
      lock.lock()
      self.tap = tap
      loop = run
      recording = true
      lock.unlock()
      ready.signal()
      CFRunLoopRun()
      CFRunLoopRemoveSource(run, source, .commonModes)
      CFMachPortInvalidate(tap)
    }
    thread.name = "leafbot.watch"
    thread.start()
    _ = ready.wait(timeout: .now() + 2)
    lock.lock()
    let made = recording
    lock.unlock()
    if !made { throw Failure(code: "inputMonitoring") }

    // The recording ends by itself when its time is up or when nobody has looked at it for a while,
    // so a page that was closed does not leave the computer being recorded.
    let timer = DispatchSource.makeTimerSource(queue: .global())
    timer.schedule(deadline: .now() + 5, repeating: 5)
    timer.setEventHandler { [self] in
      lock.lock()
      let tooLong = Date().timeIntervalSince(startedAt) > watchMaxSeconds
      let quiet = Date().timeIntervalSince(touchedAt) > watchQuietSeconds
      if recording && tooLong { full = true }
      let over = recording && (tooLong || quiet)
      lock.unlock()
      if over { stopCapture() }
    }
    timer.resume()
    lock.lock()
    watchdog = timer
    lock.unlock()
    return ["recording": true]
  }

  /// Ends the listening; what was written down stays until `stop` hands it over.
  func stopCapture() {
    lock.lock()
    let run = loop
    let timer = watchdog
    loop = nil
    tap = nil
    watchdog = nil
    recording = false
    lock.unlock()
    timer?.cancel()
    if let run { CFRunLoopStop(run) }
  }

  func reenable() {
    lock.lock()
    let t = tap
    lock.unlock()
    if let t { CGEvent.tapEnable(tap: t, enable: true) }
  }

  private func snapshot(final: Bool) -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    let paused = typing.map { Date().timeIntervalSince($0.lastAt) > typingPause } ?? false
    if final || paused { flushTyping() }
    var out = steps
    if let t = typing { out.append(typingStep(t)) }
    return ["steps": out, "recording": recording, "full": full]
  }

  /// What has been written down so far, while it goes on.
  func read() -> [String: Any] {
    lock.lock()
    touchedAt = Date()
    lock.unlock()
    return snapshot(final: false)
  }

  /// Ends the recording and hands over its steps; nothing is kept.
  func stop() -> [String: Any] {
    stopCapture()
    let out = snapshot(final: true)
    lock.lock()
    steps = []
    typing = nil
    lock.unlock()
    return out
  }

  // The rest runs on the tap's thread; the lock is held wherever the steps are touched.

  private func typingStep(_ t: Typing) -> [String: Any] {
    var d = placeDict(t.place)
    d["kind"] = "type"
    d["secret"] = t.secure
    d["text"] = t.secure ? "" : t.text
    return d
  }

  /// Caller holds the lock.
  private func flushTyping() {
    guard let t = typing else { return }
    typing = nil
    // A text deleted again with Backspace leaves no step; a password leaves one that says so.
    if t.secure || !t.text.isEmpty { add(typingStep(t)) }
  }

  /// Caller holds the lock.
  private func add(_ step: [String: Any]) {
    if steps.count >= watchStepsMax {
      full = true
      return
    }
    steps.append(step)
    if steps.count >= watchStepsMax {
      full = true
      DispatchQueue.global().async { [self] in stopCapture() }
    }
  }

  func handle(_ type: CGEventType, _ event: CGEvent) {
    // What this helper posts for a bot is not the person's.
    if event.getIntegerValueField(.eventSourceUnixProcessID) == Int64(getpid()) { return }
    switch type {
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
      mouseDown(type, event)
    case .leftMouseDragged:
      lock.lock()
      if var d = down, !d.dragged {
        let p = event.location
        if hypot(p.x - d.at.x, p.y - d.at.y) > 6 {
          d.dragged = true
          down = d
        }
      }
      lock.unlock()
    case .leftMouseUp:
      lock.lock()
      let d = down
      down = nil
      if let d, !d.own, d.dragged {
        flushTyping()
        var step = placeDict(d.place)
        step["kind"] = "drag"
        add(step)
      }
      lock.unlock()
    case .scrollWheel:
      scroll(event)
    case .keyDown:
      key(event)
    default:
      break
    }
  }

  private func mouseDown(_ type: CGEventType, _ event: CGEvent) {
    let at = event.location
    let place = placeAt(at)
    let own = isOwn(place.pid)
    lock.lock()
    defer { lock.unlock() }
    focus = nil
    if type == .leftMouseDown { down = (place, at, false, own) }
    if own { return }
    flushTyping()
    if type == .leftMouseDown {
      let state = Int(event.getIntegerValueField(.mouseEventClickState))
      // The second and third click of a double or triple click make the first one's count grow.
      if state >= 2, let last = steps.last, last["kind"] as? String == "click", last["button"] as? String == "left" {
        steps[steps.count - 1]["count"] = min(state, 3)
        return
      }
    }
    var step = placeDict(place)
    step["kind"] = "click"
    step["button"] = type == .rightMouseDown ? "right" : (type == .otherMouseDown ? "middle" : "left")
    step["count"] = 1
    add(step)
  }

  private func scroll(_ event: CGEvent) {
    // The glide a trackpad goes on with after the fingers left is not another scroll.
    if event.getIntegerValueField(.scrollWheelEventMomentumPhase) != 0 { return }
    let dy = event.getIntegerValueField(.scrollWheelEventDeltaAxis1)
    let dx = event.getIntegerValueField(.scrollWheelEventDeltaAxis2)
    let direction: String
    if dy != 0 && abs(dy) >= abs(dx) { direction = dy > 0 ? "up" : "down" }
    else if dx != 0 { direction = dx > 0 ? "left" : "right" }
    else { return }
    lock.lock()
    // A run of scrolls the same way is one step, however long.
    let same = typing == nil && (steps.last?["kind"] as? String == "scroll") && (steps.last?["direction"] as? String == direction)
    lock.unlock()
    if same { return }
    let place = placeAt(event.location)
    if isOwn(place.pid) { return }
    lock.lock()
    flushTyping()
    var step = placeDict(place)
    step["kind"] = "scroll"
    step["direction"] = direction
    add(step)
    lock.unlock()
  }

  /// Keys that are never text: they end what is being typed and are steps of their own.
  private static let namedKeys: Set<Int64> = [36, 76, 48, 53, 117, 115, 119, 116, 121, 123, 124, 125, 126, 122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111]

  private func key(_ event: CGEvent) {
    if let app = NSWorkspace.shared.frontmostApplication, isOwn(app.processIdentifier) { return }
    let code = event.getIntegerValueField(.keyboardEventKeycode)
    let flags = event.flags
    var modifiers: [String] = []
    if flags.contains(.maskCommand) { modifiers.append("command") }
    if flags.contains(.maskControl) { modifiers.append("control") }
    if flags.contains(.maskAlternate) { modifiers.append("option") }
    if flags.contains(.maskShift) { modifiers.append("shift") }

    var units = [UniChar](repeating: 0, count: 8)
    var length = 0
    event.keyboardGetUnicodeString(maxStringLength: 8, actualStringLength: &length, unicodeString: &units)
    let character = String(utf16CodeUnits: units, count: min(length, 8))
    let isText = !Recorder.namedKeys.contains(code) && code != 51 && !flags.contains(.maskCommand) && !flags.contains(.maskControl)
      && !character.isEmpty && character.unicodeScalars.allSatisfy { $0.value >= 0x20 && $0.value != 0x7f && !(0xF700...0xF8FF).contains($0.value) }
    let secureInput = IsSecureEventInputEnabled()
    let now = Date()

    // Backspace edits the text being typed; with none, or in a password, it is a key press.
    if code == 51 {
      lock.lock()
      defer { lock.unlock() }
      if var t = typing, !t.secure, !t.text.isEmpty {
        t.text.removeLast()
        t.lastAt = now
        typing = t
        return
      }
    }

    // The focused field is looked up when a burst of keys starts, with no lock held: the app asked
    // may be slow.
    lock.lock()
    var at = focus
    let fresh = typing.map { now.timeIntervalSince($0.lastAt) <= typingPause } ?? false
    lock.unlock()
    if at == nil || !fresh || !isText {
      at = focusPlace()
    }
    let focused = at!
    lock.lock()
    defer { lock.unlock() }
    focus = isText ? focused : nil
    if !isText {
      flushTyping()
      var step = placeDict(focused.place)
      step["kind"] = "key"
      step["code"] = Int(code)
      step["modifiers"] = modifiers
      add(step)
      return
    }
    let secure = focused.secure || secureInput
    if let t = typing, !fresh || t.secure != secure || t.place.label != focused.place.label || t.place.role != focused.place.role {
      flushTyping()
    }
    if typing == nil { typing = Typing(place: focused.place, secure: secure) }
    typing!.lastAt = now
    // Once a password's keys have started a text, none of it is kept.
    if secure { typing!.secure = true; typing!.text = "" }
    else if !typing!.secure && typing!.text.count < watchTextMax { typing!.text += character }
  }
}

let recorder = Recorder()

let watchCallback: CGEventTapCallBack = { _, type, event, _ in
  if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
    recorder.reenable()
  } else {
    recorder.handle(type, event)
  }
  return Unmanaged.passUnretained(event)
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
    case "input":
      _ = CGRequestListenEventAccess()
      openPane("Privacy_ListenEvent")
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
  case "focus":
    try requireAccess()
    if ownPids.isEmpty { ownPids = ancestorPids() }
    let pid = keyboardOwner()
    return ["pid": Int(pid), "own": (pid > 0 && isOwn(pid)) || keyboardOnLeafBot()]
  case "type":
    try requireAccess()
    guard let text = req["text"] as? String else { throw Failure(code: "badRequest") }
    try keyboardTarget(req)
    try keyboardOffLeafBot()
    try type(text)
  case "key":
    try requireAccess()
    try keyboardTarget(req)
    try keyboardOffLeafBot()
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
  case "watch_start":
    try requireAccess()
    return try recorder.start()
  case "watch_read":
    try requireAccess()
    return recorder.read()
  case "watch_stop":
    return recorder.stop()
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
