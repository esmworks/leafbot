# The helper that moves the mouse, types, takes the screen's picture, reads and presses the elements
# of windows (UI Automation) and writes down what the person does to show a bot a task, for a bot
# the person allowed to use this Windows computer. Leaf Bot starts it with Windows PowerShell, which every Windows 10 and
# 11 has, so it needs no build of its own. It reads one JSON request per line and writes one JSON
# answer per line, as the macOS helper does. Key codes arrive as Windows virtual-key codes: the app
# turns the bot's key names into them before they reach this.
#
# Coordinates are the main screen's pixels: the process says it is aware of the display's scaling,
# so the screen's size, the picture and the pointer all count the same pixels.

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

# C# 5, which Windows PowerShell 5.1 compiles: no string interpolation or expression bodies.
$source = @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class LeafComputer {
  [StructLayout(LayoutKind.Sequential)]
  struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  struct INPUT { public uint type; public INPUTUNION u; }
  [StructLayout(LayoutKind.Sequential)]
  struct POINT { public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)]
  struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT pt; }

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO info);
  [DllImport("user32.dll")] static extern bool DrawIcon(IntPtr hdc, int x, int y, IntPtr icon);

  const uint INPUT_MOUSE = 0;
  const uint INPUT_KEYBOARD = 1;
  const uint KEYEVENTF_EXTENDEDKEY = 0x1;
  const uint KEYEVENTF_KEYUP = 0x2;
  const uint KEYEVENTF_UNICODE = 0x4;
  const uint MOUSEEVENTF_LEFTDOWN = 0x2;
  const uint MOUSEEVENTF_LEFTUP = 0x4;
  const uint MOUSEEVENTF_RIGHTDOWN = 0x8;
  const uint MOUSEEVENTF_RIGHTUP = 0x10;
  const uint MOUSEEVENTF_MIDDLEDOWN = 0x20;
  const uint MOUSEEVENTF_MIDDLEUP = 0x40;
  const uint MOUSEEVENTF_WHEEL = 0x800;
  const uint MOUSEEVENTF_HWHEEL = 0x1000;
  const int WHEEL_DELTA = 120;

  // Keys Windows tells apart from their twins on the number pad by the extended flag.
  static readonly ushort[] Extended = { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C };

  public static void Init() { SetProcessDPIAware(); }
  public static int Width() { return GetSystemMetrics(0); }
  public static int Height() { return GetSystemMetrics(1); }

  // SendInput puts nothing through when the window in front runs as administrator, or on the
  // sign-in and UAC screens; it says so by sending fewer events than it was given.
  static void Send(INPUT[] inputs) {
    uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    if (sent != inputs.Length) throw new InvalidOperationException("blocked");
  }

  static INPUT Mouse(uint flags, int data) {
    INPUT i = new INPUT();
    i.type = INPUT_MOUSE;
    i.u.mi.dwFlags = flags;
    i.u.mi.mouseData = unchecked((uint)data);
    return i;
  }

  static INPUT Key(ushort vk, ushort scan, uint flags) {
    INPUT i = new INPUT();
    i.type = INPUT_KEYBOARD;
    i.u.ki.wVk = vk;
    i.u.ki.wScan = scan;
    if (Array.IndexOf(Extended, vk) >= 0) flags |= KEYEVENTF_EXTENDEDKEY;
    i.u.ki.dwFlags = flags;
    return i;
  }

  static void Buttons(string button, out uint down, out uint up) {
    if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
    else if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
    else { down = MOUSEEVENTF_LEFTDOWN; up = MOUSEEVENTF_LEFTUP; }
  }

  public static void Move(int x, int y) { SetCursorPos(x, y); }

  public static void Click(int x, int y, string button, int count) {
    uint down, up;
    Buttons(button, out down, out up);
    SetCursorPos(x, y);
    Thread.Sleep(30);
    for (int n = 0; n < count; n++) {
      Send(new INPUT[] { Mouse(down, 0), Mouse(up, 0) });
      Thread.Sleep(40);
    }
  }

  public static void Drag(int fromX, int fromY, int toX, int toY) {
    SetCursorPos(fromX, fromY);
    Thread.Sleep(30);
    Send(new INPUT[] { Mouse(MOUSEEVENTF_LEFTDOWN, 0) });
    // In steps, so the app under the pointer sees it move rather than jump.
    for (int s = 1; s <= 20; s++) {
      SetCursorPos(fromX + (toX - fromX) * s / 20, fromY + (toY - fromY) * s / 20);
      Thread.Sleep(10);
    }
    Send(new INPUT[] { Mouse(MOUSEEVENTF_LEFTUP, 0) });
  }

  // dy > 0 scrolls up and dx > 0 left, as the bot's tools count them.
  public static void Scroll(int x, int y, int dx, int dy) {
    SetCursorPos(x, y);
    Thread.Sleep(30);
    if (dy != 0) Send(new INPUT[] { Mouse(MOUSEEVENTF_WHEEL, dy * WHEEL_DELTA) });
    if (dx != 0) Send(new INPUT[] { Mouse(MOUSEEVENTF_HWHEEL, -dx * WHEEL_DELTA) });
  }

  public static void Press(int vk, int[] modifiers) {
    int n = modifiers.Length;
    INPUT[] inputs = new INPUT[n * 2 + 2];
    for (int i = 0; i < n; i++) inputs[i] = Key((ushort)modifiers[i], 0, 0);
    inputs[n] = Key((ushort)vk, 0, 0);
    inputs[n + 1] = Key((ushort)vk, 0, KEYEVENTF_KEYUP);
    for (int i = 0; i < n; i++) inputs[n + 2 + i] = Key((ushort)modifiers[n - 1 - i], 0, KEYEVENTF_KEYUP);
    Send(inputs);
  }

  // Types text as characters, whatever the keyboard layout: a line break presses Enter.
  public static void Type(string text) {
    string[] lines = text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
    for (int l = 0; l < lines.Length; l++) {
      string line = lines[l];
      for (int c = 0; c < line.Length; c++) {
        ushort unit = line[c];
        Send(new INPUT[] { Key(0, unit, KEYEVENTF_UNICODE), Key(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP) });
        if (c % 16 == 15) Thread.Sleep(8);
      }
      if (l < lines.Length - 1) Press(0x0D, new int[0]);
    }
  }

  // The main screen, with the pointer drawn in, scaled to the size asked and encoded as JPEG.
  public static string Shot(int width, int height, long quality) {
    int w = Width();
    int h = Height();
    using (Bitmap full = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
      using (Graphics g = Graphics.FromImage(full)) {
        g.CopyFromScreen(0, 0, 0, 0, new Size(w, h));
        CURSORINFO info = new CURSORINFO();
        info.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
        if (GetCursorInfo(ref info) && info.flags == 1) {
          IntPtr hdc = g.GetHdc();
          try { DrawIcon(hdc, info.pt.x, info.pt.y, info.hCursor); } finally { g.ReleaseHdc(hdc); }
        }
      }
      using (Bitmap small = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
        using (Graphics s = Graphics.FromImage(small)) {
          s.InterpolationMode = InterpolationMode.HighQualityBicubic;
          s.DrawImage(full, 0, 0, width, height);
        }
        ImageCodecInfo jpeg = null;
        foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders()) {
          if (codec.MimeType == "image/jpeg") jpeg = codec;
        }
        EncoderParameters options = new EncoderParameters(1);
        options.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        using (MemoryStream m = new MemoryStream()) {
          small.Save(m, jpeg, options);
          return Convert.ToBase64String(m.ToArray());
        }
      }
    }
  }
}
'@

Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing
[LeafComputer]::Init()

# The elements of a window, for a bot to press or fill by id instead of by a point in a picture. An id
# belongs to one snapshot: each listing numbers its answer anew and forgets the last, so an id from an
# older listing is refused as stale. Frames are screen pixels, as the pointer's are. C# 5 again.
$uiaSource = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class LeafUia {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

  const int ElementsMax = 300;
  const int TextsMax = 60;
  const int TextChars = 200;
  const int NodesMax = 4000;
  const int DepthMax = 14;
  const int WalkMs = 3000;

  static int generation = 0;
  static Dictionary<string, AutomationElement> snapshot = new Dictionary<string, AutomationElement>();

  class Found {
    public AutomationElement El; public string Role; public string Label; public string Value;
    public System.Windows.Rect Rect; public bool Enabled; public string Action;
  }

  static string Clip(string s) {
    if (s == null) return "";
    s = s.Trim();
    return s.Length > TextChars ? s.Substring(0, TextChars) : s;
  }

  static string Json(string s) {
    StringBuilder b = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '"') b.Append("\\\"");
      else if (c == '\\') b.Append("\\\\");
      else if (c < 0x20) b.Append("\\u" + ((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }

  static string Num(double d) { return Math.Round(d).ToString(System.Globalization.CultureInfo.InvariantCulture); }

  static bool Has(AutomationElement el, AutomationPattern pattern) {
    object p;
    return el.TryGetCurrentPattern(pattern, out p);
  }

  static bool IsPassword(AutomationElement el) {
    try { return el.Current.IsPassword; } catch (Exception) { return false; }
  }

  static bool CanEdit(AutomationElement el) {
    if (IsPassword(el)) return false;
    object p;
    if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return false;
    return !((ValuePattern)p).Current.IsReadOnly;
  }

  static bool CanPress(AutomationElement el) {
    return Has(el, InvokePattern.Pattern) || Has(el, TogglePattern.Pattern) ||
      Has(el, SelectionItemPattern.Pattern) || Has(el, ExpandCollapsePattern.Pattern);
  }

  static string ValueOf(AutomationElement el) {
    if (IsPassword(el)) return "";
    object p;
    if (el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return Clip(((ValuePattern)p).Current.Value);
    return "";
  }

  static string RoleOf(AutomationElement el) {
    string n = el.Current.ControlType.ProgrammaticName;
    int dot = n.LastIndexOf('.');
    return dot >= 0 ? n.Substring(dot + 1) : n;
  }

  static AutomationElement WindowOf(string app) {
    if (app == null) {
      IntPtr h = GetForegroundWindow();
      if (h == IntPtr.Zero) throw new InvalidOperationException("noWindow");
      return AutomationElement.FromHandle(h);
    }
    string wanted = app.ToLowerInvariant();
    AutomationElementCollection windows = AutomationElement.RootElement.FindAll(
      TreeScope.Children, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Window));
    foreach (AutomationElement w in windows) {
      string name = (w.Current.Name ?? "").ToLowerInvariant();
      string process = "";
      try { process = Process.GetProcessById(w.Current.ProcessId).ProcessName.ToLowerInvariant(); } catch (Exception) { }
      if (process == wanted || name == wanted || (name.Length > 0 && name.Contains(wanted))) return w;
    }
    throw new InvalidOperationException("noWindow");
  }

  static bool Quiet(string role) {
    return role == "Pane" || role == "Group" || role == "Window" || role == "Custom" || role == "Image" ||
      role == "ScrollBar" || role == "Header" || role == "TitleBar" || role == "Table" || role == "List" ||
      role == "Tree" || role == "Tab" || role == "ToolBar" || role == "Separator" || role == "Thumb" ||
      role == "Text" || role == "MenuBar" || role == "StatusBar" || role == "Document";
  }

  public static string Elements(string app) {
    AutomationElement window = WindowOf(app);
    List<Found> found = new List<Found>();
    List<KeyValuePair<System.Windows.Rect, string>> texts = new List<KeyValuePair<System.Windows.Rect, string>>();
    TreeWalker walker = TreeWalker.ControlViewWalker;
    List<KeyValuePair<AutomationElement, int>> queue = new List<KeyValuePair<AutomationElement, int>>();
    queue.Add(new KeyValuePair<AutomationElement, int>(window, 0));
    DateTime deadline = DateTime.UtcNow.AddMilliseconds(WalkMs);
    bool cut = false;
    int next = 0;
    while (next < queue.Count) {
      if (next >= NodesMax || DateTime.UtcNow > deadline) { cut = true; break; }
      AutomationElement el = queue[next].Key;
      int depth = queue[next].Value;
      next++;
      string role;
      System.Windows.Rect rect;
      try {
        role = RoleOf(el);
        rect = el.Current.BoundingRectangle;
        if (el.Current.IsOffscreen) continue;
      } catch (Exception) { continue; }
      bool descend = role != "MenuItem" || depth == 0;
      try {
        if (role == "Text") {
          string t = Clip(el.Current.Name);
          if (t.Length > 0) texts.Add(new KeyValuePair<System.Windows.Rect, string>(rect, t));
        } else if (depth > 0 && !rect.IsEmpty && rect.Width > 0 && rect.Height > 0) {
          bool edit = CanEdit(el);
          bool press = !edit && CanPress(el);
          string label = Clip(el.Current.Name);
          string value = ValueOf(el);
          bool quiet = Quiet(role) && !edit && !press;
          if (!quiet && (edit || press || label.Length > 0 || value.Length > 0)) {
            Found f = new Found();
            f.El = el; f.Role = role; f.Label = label; f.Value = value; f.Rect = rect;
            f.Enabled = el.Current.IsEnabled;
            f.Action = edit ? "edit" : (press ? "press" : null);
            found.Add(f);
          }
        }
      } catch (Exception) { }
      // A menu bar's items are listed but not opened up: their submenus would fill the list.
      if (role == "MenuBar") {
        AutomationElement item = walker.GetFirstChild(el);
        while (item != null) {
          try {
            System.Windows.Rect r = item.Current.BoundingRectangle;
            string label = Clip(item.Current.Name);
            if (label.Length > 0 && !r.IsEmpty && r.Width > 0) {
              Found f = new Found();
              f.El = item; f.Role = "MenuBarItem"; f.Label = label; f.Value = ""; f.Rect = r;
              f.Enabled = item.Current.IsEnabled; f.Action = CanPress(item) ? "press" : null;
              found.Add(f);
            }
          } catch (Exception) { }
          item = walker.GetNextSibling(item);
        }
        continue;
      }
      if (descend && depth < DepthMax) {
        AutomationElement child = walker.GetFirstChild(el);
        while (child != null) {
          queue.Add(new KeyValuePair<AutomationElement, int>(child, depth + 1));
          child = walker.GetNextSibling(child);
          if (queue.Count > NodesMax * 2) { cut = true; break; }
        }
      }
    }

    // The ones that can be pressed or filled come first, each group in reading order.
    Comparison<Found> reading = delegate(Found left, Found right) {
      int order = left.Rect.Y.CompareTo(right.Rect.Y);
      return order != 0 ? order : left.Rect.X.CompareTo(right.Rect.X);
    };
    List<Found> doable = found.FindAll(delegate(Found f) { return f.Action != null && f.Enabled; });
    List<Found> rest = found.FindAll(delegate(Found f) { return !(f.Action != null && f.Enabled); });
    doable.Sort(reading);
    rest.Sort(reading);
    doable.AddRange(rest);
    if (doable.Count > ElementsMax) { cut = true; doable.RemoveRange(ElementsMax, doable.Count - ElementsMax); }

    generation++;
    snapshot = new Dictionary<string, AutomationElement>();
    StringBuilder b = new StringBuilder("{\"app\":");
    string appName = "";
    try { appName = Process.GetProcessById(window.Current.ProcessId).ProcessName; } catch (Exception) { }
    b.Append(Json(appName)).Append(",\"window\":").Append(Json(Clip(window.Current.Name))).Append(",\"elements\":[");
    for (int i = 0; i < doable.Count; i++) {
      Found f = doable[i];
      string id = generation + "." + (i + 1);
      snapshot[id] = f.El;
      if (i > 0) b.Append(',');
      b.Append("{\"id\":").Append(Json(id)).Append(",\"role\":").Append(Json(f.Role))
        .Append(",\"label\":").Append(Json(f.Label)).Append(",\"value\":").Append(Json(f.Value))
        .Append(",\"x\":").Append(Num(f.Rect.X)).Append(",\"y\":").Append(Num(f.Rect.Y))
        .Append(",\"width\":").Append(Num(f.Rect.Width)).Append(",\"height\":").Append(Num(f.Rect.Height))
        .Append(",\"enabled\":").Append(f.Enabled ? "true" : "false")
        .Append(",\"action\":").Append(f.Action == null ? "null" : Json(f.Action)).Append('}');
    }
    b.Append("],\"texts\":[");
    texts.Sort(delegate(KeyValuePair<System.Windows.Rect, string> left, KeyValuePair<System.Windows.Rect, string> right) {
      int order = left.Key.Y.CompareTo(right.Key.Y);
      return order != 0 ? order : left.Key.X.CompareTo(right.Key.X);
    });
    HashSet<string> seen = new HashSet<string>();
    int shown = 0;
    foreach (KeyValuePair<System.Windows.Rect, string> t in texts) {
      if (shown >= TextsMax) break;
      if (!seen.Add(t.Value)) continue;
      if (shown > 0) b.Append(',');
      b.Append(Json(t.Value));
      shown++;
    }
    b.Append("],\"truncated\":").Append(cut ? "true" : "false").Append('}');
    return b.ToString();
  }

  static AutomationElement Resolve(string id) {
    AutomationElement el;
    if (id == null || !id.StartsWith(generation + ".") || !snapshot.TryGetValue(id, out el))
      throw new InvalidOperationException("stale");
    try { int pid = el.Current.ProcessId; } catch (Exception) { throw new InvalidOperationException("stale"); }
    return el;
  }

  // Presses with the element's own action; the person's pointer stays where it is. An action that
  // opens a modal dialog does not return until it closes, so it is given a few seconds and left.
  public static void Press(string id) {
    AutomationElement el = Resolve(id);
    if (!el.Current.IsEnabled) throw new InvalidOperationException("disabled");
    object p;
    Action act = null;
    if (el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { InvokePattern ip = (InvokePattern)p; act = delegate() { ip.Invoke(); }; }
    else if (el.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { TogglePattern tp = (TogglePattern)p; act = delegate() { tp.Toggle(); }; }
    else if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { SelectionItemPattern sp = (SelectionItemPattern)p; act = delegate() { sp.Select(); }; }
    else if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) {
      ExpandCollapsePattern ep = (ExpandCollapsePattern)p;
      act = delegate() { if (ep.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ep.Expand(); else ep.Collapse(); };
    }
    if (act == null) throw new InvalidOperationException("noAction");
    Exception failure = null;
    Thread t = new Thread(delegate() { try { act(); } catch (Exception e) { failure = e; } });
    t.IsBackground = true;
    t.Start();
    t.Join(3000);
    if (failure != null) throw new InvalidOperationException("failed");
  }

  // Puts text into a field through its value, so the pointer and the keys stay the person's. A
  // password field is refused: passwords are the person's own to type.
  public static void SetText(string id, string text) {
    AutomationElement el = Resolve(id);
    if (IsPassword(el)) throw new InvalidOperationException("secure");
    object p;
    if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out p) || ((ValuePattern)p).Current.IsReadOnly)
      throw new InvalidOperationException("notEditable");
    try { el.SetFocus(); } catch (Exception) { }
    ((ValuePattern)p).SetValue(text);
  }
}
'@

Add-Type -TypeDefinition $uiaSource -ReferencedAssemblies System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase

# Writes down what the person does when they show a bot a task: clicks, drags, scrolls, typed text
# and key presses, each with what it was done to (UI Automation) and the app and window. It listens
# through low-level mouse and keyboard hooks, which need a message loop of their own, so they live on
# a thread that does nothing else; the hook procedures only queue what they see, and a second thread
# names the elements, because a call into another app from inside a hook would hold up the person's
# input. What is typed while a password field has the focus is never kept, and a field whose focus
# cannot be read counts as one: Windows has no secure input to lean on. Events Windows marks as
# injected (a bot's own, ours included) and events in Leaf Bot's own windows are left out. C# 5 again.
$watchSource = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class LeafWatch {
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT { public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize; public int flags; public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture; public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret; public int l; public int t; public int r; public int b; }

  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG msg);
  [DllImport("user32.dll")] static extern bool PostThreadMessage(uint thread, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern short GetKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll")] static extern int ToUnicodeEx(uint vk, uint scan, byte[] state, [Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder buf, int len, uint flags, IntPtr layout);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr hwnd, int index);

  const int WH_KEYBOARD_LL = 13;
  const int WH_MOUSE_LL = 14;
  const int WM_KEYDOWN = 0x100;
  const int WM_SYSKEYDOWN = 0x104;
  const int WM_LBUTTONDOWN = 0x201;
  const int WM_LBUTTONUP = 0x202;
  const int WM_RBUTTONDOWN = 0x204;
  const int WM_MBUTTONDOWN = 0x207;
  const int WM_MOUSEMOVE = 0x200;
  const int WM_MOUSEWHEEL = 0x20A;
  const int WM_MOUSEHWHEEL = 0x20E;
  const uint WM_QUIT = 0x12;
  const int ES_PASSWORD = 0x20;
  const int GWL_STYLE = -16;

  const int StepsMax = 200;
  const int TextMax = 500;
  const int TextChars = 200;
  static readonly TimeSpan MaxTime = TimeSpan.FromMinutes(14);
  static readonly TimeSpan QuietTime = TimeSpan.FromSeconds(90);
  static readonly TimeSpan TypingPause = TimeSpan.FromSeconds(3);

  // What a hook procedure saw: kept small, resolved by the worker.
  class Raw {
    public int Kind;       // 1 left down, 2 right down, 3 middle down, 4 left up, 5 left drag, 6 wheel, 7 hwheel, 8 key
    public int X, Y, Delta;
    public uint Vk;
    public string Ch = "";
    public bool Ctrl, Alt, Shift, Win;
    public bool PwdHint;   // the focused window is a classic password edit
  }

  class Step {
    public string Kind = "", Button = "", Direction = "", Text = "", App = "", Window = "", Role = "Element", Label = "";
    public int Count = 1;
    public uint Vk;
    public bool Secret;
    public string[] Mods = new string[0];
  }

  class Typing { public Step Step; public DateTime LastAt; public bool Secret; public string Role, Label; }

  static readonly object gate = new object();
  static readonly Queue<Raw> queue = new Queue<Raw>();
  static readonly List<Step> steps = new List<Step>();
  static Typing typing;
  static bool recording, full, stopWorker;
  static DateTime startedAt, touchedAt;
  static uint hookThreadId;
  static IntPtr mouseHook = IntPtr.Zero, keyHook = IntPtr.Zero;
  static HookProc mouseProc, keyProc;   // kept in fields: a collected delegate would crash the hook
  static Thread hookThread, worker;
  static Timer watchdog;
  static volatile bool leftDown;   // the hook's own view of the left button
  static bool downActive, dragged, downOwn;   // the worker's, under the gate
  static POINT downAt;
  static Step downStep;
  static HashSet<int> own = new HashSet<int>();
  static bool haveFocus; static bool focusSecret; static string focusRole = "", focusLabel = "";

  static string Clip(string s) {
    if (s == null) return "";
    s = s.Trim();
    return s.Length > TextChars ? s.Substring(0, TextChars) : s;
  }

  static string Json(string s) {
    StringBuilder b = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '"') b.Append("\\\"");
      else if (c == '\\') b.Append("\\\\");
      else if (c < 0x20) b.Append("\\u" + ((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }

  public static void Start(int[] ancestors) {
    Stop();
    lock (gate) {
      steps.Clear(); queue.Clear(); typing = null; full = false; stopWorker = false;
      leftDown = false; downActive = false; dragged = false; haveFocus = false;
      startedAt = DateTime.UtcNow; touchedAt = startedAt;
      own = new HashSet<int>(ancestors);
    }
    ManualResetEvent ready = new ManualResetEvent(false);
    hookThread = new Thread(delegate() {
      hookThreadId = GetCurrentThreadId();
      mouseProc = MouseHook;
      keyProc = KeyHook;
      IntPtr module = GetModuleHandle(Process.GetCurrentProcess().MainModule.ModuleName);
      mouseHook = SetWindowsHookEx(WH_MOUSE_LL, mouseProc, module, 0);
      keyHook = SetWindowsHookEx(WH_KEYBOARD_LL, keyProc, module, 0);
      bool ok = mouseHook != IntPtr.Zero && keyHook != IntPtr.Zero;
      lock (gate) { recording = ok; }
      ready.Set();
      if (ok) {
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
      }
      if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
      if (keyHook != IntPtr.Zero) UnhookWindowsHookEx(keyHook);
      mouseHook = IntPtr.Zero; keyHook = IntPtr.Zero;
    });
    hookThread.IsBackground = true;
    hookThread.Start();
    ready.WaitOne(3000);
    bool made;
    lock (gate) { made = recording; }
    if (!made) throw new InvalidOperationException("failed");
    worker = new Thread(Work);
    worker.IsBackground = true;
    worker.Start();
    // Ends by itself when its time is up or nobody has looked at it for a while, so a page that
    // was closed does not leave the computer being recorded.
    watchdog = new Timer(delegate(object state) {
      bool over;
      lock (gate) {
        DateTime now = DateTime.UtcNow;
        bool tooLong = now - startedAt > MaxTime;
        if (recording && tooLong) full = true;
        over = recording && (tooLong || now - touchedAt > QuietTime);
      }
      if (over) StopCapture();
    }, null, 5000, 5000);
  }

  static void StopCapture() {
    Timer w;
    lock (gate) {
      recording = false;
      stopWorker = true;
      w = watchdog;
      watchdog = null;
      Monitor.PulseAll(gate);
    }
    if (w != null) w.Dispose();
    if (hookThreadId != 0) PostThreadMessage(hookThreadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
    hookThreadId = 0;
  }

  static string Answer(bool final) {
    lock (gate) {
      if (final || (typing != null && DateTime.UtcNow - typing.LastAt > TypingPause)) FlushTyping();
      StringBuilder b = new StringBuilder("{\"steps\":[");
      bool first = true;
      foreach (Step s in steps) { if (!first) b.Append(','); first = false; b.Append(Render(s)); }
      if (typing != null) { if (!first) b.Append(','); b.Append(Render(typing.Step)); }
      b.Append("],\"recording\":").Append(recording ? "true" : "false").Append(",\"full\":").Append(full ? "true" : "false").Append('}');
      return b.ToString();
    }
  }

  public static string Read() {
    lock (gate) { touchedAt = DateTime.UtcNow; }
    return Answer(false);
  }

  // Ends the recording and hands over its steps; nothing is kept.
  public static string Stop() {
    StopCapture();
    // Lets the worker name what the hooks queued last.
    Thread w = worker;
    if (w != null) w.Join(500);
    string answer = Answer(true);
    lock (gate) { steps.Clear(); typing = null; queue.Clear(); }
    return answer;
  }

  static string Render(Step s) {
    StringBuilder b = new StringBuilder("{\"kind\":");
    b.Append(Json(s.Kind));
    b.Append(",\"app\":").Append(Json(s.App)).Append(",\"window\":").Append(Json(s.Window));
    b.Append(",\"role\":").Append(Json(s.Role)).Append(",\"label\":").Append(Json(s.Label));
    if (s.Kind == "click") b.Append(",\"button\":").Append(Json(s.Button)).Append(",\"count\":").Append(s.Count);
    if (s.Kind == "scroll") b.Append(",\"direction\":").Append(Json(s.Direction));
    if (s.Kind == "type") b.Append(",\"secret\":").Append(s.Secret ? "true" : "false").Append(",\"text\":").Append(Json(s.Secret ? "" : s.Text));
    if (s.Kind == "key") {
      b.Append(",\"vk\":").Append(s.Vk).Append(",\"modifiers\":[");
      for (int i = 0; i < s.Mods.Length; i++) { if (i > 0) b.Append(','); b.Append(Json(s.Mods[i])); }
      b.Append(']');
    }
    return b.Append('}').ToString();
  }

  // Caller holds the gate.
  static void Add(Step s) {
    if (steps.Count >= StepsMax) { full = true; return; }
    steps.Add(s);
    if (steps.Count >= StepsMax) {
      full = true;
      ThreadPool.QueueUserWorkItem(delegate(object o) { StopCapture(); });
    }
  }

  // Caller holds the gate.
  static void FlushTyping() {
    if (typing == null) return;
    Typing t = typing;
    typing = null;
    // A text deleted again with Backspace leaves no step; a password leaves one that says so.
    if (t.Secret || t.Step.Text.Length > 0) Add(t.Step);
  }

  // The hook procedures: quick, and nothing here calls another app.
  static void Enqueue(Raw r) {
    lock (gate) {
      if (!recording || queue.Count > 2000) return;
      queue.Enqueue(r);
      Monitor.Pulse(gate);
    }
  }

  static IntPtr MouseHook(int code, IntPtr wParam, IntPtr lParam) {
    if (code >= 0) {
      try {
        MSLLHOOKSTRUCT m = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        if ((m.flags & 1) == 0) {
          int msg = wParam.ToInt32();
          Raw r = new Raw();
          r.X = m.pt.x; r.Y = m.pt.y;
          if (msg == WM_LBUTTONDOWN) { r.Kind = 1; leftDown = true; }
          else if (msg == WM_RBUTTONDOWN) r.Kind = 2;
          else if (msg == WM_MBUTTONDOWN) r.Kind = 3;
          else if (msg == WM_LBUTTONUP) { r.Kind = 4; leftDown = false; }
          else if (msg == WM_MOUSEMOVE && leftDown) r.Kind = 5;
          else if (msg == WM_MOUSEWHEEL) { r.Kind = 6; r.Delta = (short)(m.mouseData >> 16); }
          else if (msg == WM_MOUSEHWHEEL) { r.Kind = 7; r.Delta = (short)(m.mouseData >> 16); }
          if (r.Kind != 0) Enqueue(r);
        }
      } catch (Exception) { }
    }
    return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
  }

  static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  static IntPtr KeyHook(int code, IntPtr wParam, IntPtr lParam) {
    if (code >= 0) {
      try {
        int msg = wParam.ToInt32();
        KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
        bool modifierKey = k.vkCode == 0x10 || k.vkCode == 0x11 || k.vkCode == 0x12 || (k.vkCode >= 0xA0 && k.vkCode <= 0xA5) || k.vkCode == 0x5B || k.vkCode == 0x5C;
        if ((msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) && (k.flags & 0x10) == 0 && !modifierKey) {
          Raw r = new Raw();
          r.Kind = 8; r.Vk = k.vkCode;
          r.Ctrl = Down(0x11); r.Alt = Down(0x12); r.Shift = Down(0x10); r.Win = Down(0x5B) || Down(0x5C);
          // The characters this key makes: asked without changing the keyboard's own state, so a
          // half-typed accent of the person's is left as it is.
          byte[] state = new byte[256];
          if (r.Shift) state[0x10] = 0x80;
          if (r.Ctrl) state[0x11] = 0x80;
          if (r.Alt) state[0x12] = 0x80;
          if ((GetKeyState(0x14) & 1) != 0) state[0x14] = 1;
          StringBuilder text = new StringBuilder(8);
          int n = ToUnicodeEx(k.vkCode, k.scanCode, state, text, text.Capacity, 4, GetKeyboardLayout(0));
          if (n > 0) r.Ch = text.ToString(0, n);
          // A classic password edit says so in its style, which a hook can read at once.
          GUITHREADINFO info = new GUITHREADINFO();
          info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
          if (GetGUIThreadInfo(0, ref info) && info.hwndFocus != IntPtr.Zero)
            r.PwdHint = (GetWindowLong(info.hwndFocus, GWL_STYLE) & ES_PASSWORD) != 0;
          Enqueue(r);
        }
      } catch (Exception) { }
    }
    return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
  }

  // What names things happens here, off the hooks.
  static void Work() {
    while (true) {
      Raw r;
      lock (gate) {
        while (queue.Count == 0 && !stopWorker) Monitor.Wait(gate, 1000);
        if (queue.Count == 0) return;
        r = queue.Dequeue();
      }
      try { Handle(r); } catch (Exception) { }
    }
  }

  static bool IsOwn(int pid) {
    if (pid == Process.GetCurrentProcess().Id || own.Contains(pid)) return true;
    try { return Process.GetProcessById(pid).ProcessName.StartsWith("Leaf Bot", StringComparison.OrdinalIgnoreCase); } catch (Exception) { return false; }
  }

  static int PidOf(IntPtr hwnd) {
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    return (int)pid;
  }

  static string AppOf(int pid) {
    try { return Clip(Process.GetProcessById(pid).ProcessName); } catch (Exception) { return ""; }
  }

  static string TitleOf(IntPtr hwnd) {
    IntPtr top = hwnd == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hwnd, 2);
    if (top == IntPtr.Zero) return "";
    StringBuilder b = new StringBuilder(256);
    GetWindowText(top, b, b.Capacity);
    return Clip(b.ToString());
  }

  static string RoleOf(AutomationElement el) {
    string n = el.Current.ControlType.ProgrammaticName;
    int dot = n.LastIndexOf('.');
    return dot >= 0 ? n.Substring(dot + 1) : n;
  }

  static bool Wrapper(string role) {
    return role == "Text" || role == "Image" || role == "Pane" || role == "Group" || role == "Custom" || role == "ListItem" || role == "DataItem";
  }

  static bool IsPassword(AutomationElement el) {
    try { return el.Current.IsPassword; } catch (Exception) { return true; }
  }

  // What an element is, as a person would name it: its own words, or those of the nearest thing
  // around it that has some. A field is named by its label only, never by what is in it.
  static void Describe(AutomationElement start, out string role, out string label, out bool secure) {
    role = "Element"; label = ""; secure = false;
    AutomationElement el = start;
    secure = IsPassword(el);
    string first = RoleOf(el);
    if (first == "Edit" || first == "Document" || secure) { role = first; label = secure ? "" : Clip(el.Current.Name); return; }
    TreeWalker walker = TreeWalker.ControlViewWalker;
    for (int i = 0; i < 5 && el != null; i++) {
      string r = RoleOf(el);
      string name = Clip(el.Current.Name);
      if (name.Length > 0 || !Wrapper(r)) { role = r; label = name; return; }
      el = walker.GetParent(el);
    }
    role = first;
  }

  static void Place(Step s, int pid, IntPtr hwnd) {
    s.App = AppOf(pid);
    s.Window = TitleOf(hwnd);
  }

  static void Handle(Raw r) {
    if (r.Kind == 8) { HandleKey(r); return; }
    POINT p = new POINT(); p.x = r.X; p.y = r.Y;
    if (r.Kind == 5) {
      lock (gate) {
        if (downActive && !dragged && downStep != null && Math.Abs(r.X - downAt.x) + Math.Abs(r.Y - downAt.y) > 8) dragged = true;
      }
      return;
    }
    if (r.Kind == 4) {
      lock (gate) {
        if (dragged && !downOwn && downStep != null) { FlushTyping(); downStep.Kind = "drag"; Add(downStep); }
        downActive = false; dragged = false; downStep = null;
      }
      return;
    }
    IntPtr hwnd = WindowFromPoint(p);
    int pid = PidOf(hwnd);
    bool mine = IsOwn(pid);
    if (r.Kind == 6 || r.Kind == 7) {
      if (mine) return;
      string dir = r.Kind == 6 ? (r.Delta > 0 ? "up" : "down") : (r.Delta > 0 ? "right" : "left");
      lock (gate) {
        Step last = steps.Count > 0 ? steps[steps.Count - 1] : null;
        if (typing == null && last != null && last.Kind == "scroll" && last.Direction == dir) return;
      }
      Step sc = new Step(); sc.Kind = "scroll"; sc.Direction = dir; Place(sc, pid, hwnd);
      lock (gate) { FlushTyping(); haveFocus = false; Add(sc); }
      return;
    }
    // A button going down names the element under it.
    Step st = new Step();
    st.Kind = "click";
    st.Button = r.Kind == 2 ? "right" : (r.Kind == 3 ? "middle" : "left");
    Place(st, pid, hwnd);
    try {
      bool secure;
      AutomationElement el = AutomationElement.FromPoint(new System.Windows.Point(r.X, r.Y));
      if (el != null) Describe(el, out st.Role, out st.Label, out secure);
    } catch (Exception) { }
    bool again = r.Kind == 1 && SecondClick();
    lock (gate) {
      haveFocus = false;
      if (r.Kind == 1) { downActive = true; dragged = false; downOwn = mine; downAt = p; downStep = mine ? null : st; }
      if (mine) return;
      FlushTyping();
      // The second click in a double click makes the first one's count grow.
      Step last = steps.Count > 0 ? steps[steps.Count - 1] : null;
      if (r.Kind == 1 && last != null && last.Kind == "click" && last.Button == "left" && last.Count < 3
          && last.App == st.App && last.Label == st.Label && last.Role == st.Role && again) {
        last.Count++;
        // The step the release may turn into a drag must not be the one already counted.
        downStep = null;
        return;
      }
      Add(st);
    }
  }

  static DateTime lastClickAt = DateTime.MinValue;
  [DllImport("user32.dll")] static extern uint GetDoubleClickTime();
  static bool SecondClick() {
    DateTime now = DateTime.UtcNow;
    bool close = (now - lastClickAt).TotalMilliseconds <= GetDoubleClickTime();
    lastClickAt = now;
    return close;
  }

  static bool NamedKey(uint vk) {
    return vk == 0x0D || vk == 0x09 || vk == 0x1B || (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || (vk >= 0x70 && vk <= 0x7B);
  }

  static void HandleKey(Raw r) {
    IntPtr fg = GetForegroundWindow();
    int pid = PidOf(fg);
    if (IsOwn(pid)) return;
    DateTime now = DateTime.UtcNow;
    bool altGr = r.Ctrl && r.Alt;
    bool text = r.Ch.Length > 0 && !NamedKey(r.Vk) && r.Vk != 0x08 && !r.Win && ((!r.Ctrl && !r.Alt) || altGr);
    // A character made with Ctrl or a control character is a shortcut, not text.
    if (text) foreach (char c in r.Ch) { if (c < 0x20 || c == 0x7f) text = false; }

    // Backspace edits the text being typed; with none, or in a password, it is a key press.
    if (r.Vk == 0x08) {
      lock (gate) {
        if (typing != null && !typing.Secret && typing.Step.Text.Length > 0) {
          typing.Step.Text = typing.Step.Text.Substring(0, typing.Step.Text.Length - 1);
          typing.LastAt = now;
          return;
        }
      }
    }

    // The focused field is looked up when a burst of keys starts: asking on every key would lag,
    // and a key or a click that moves the focus ends the burst.
    bool fresh;
    lock (gate) { fresh = typing != null && now - typing.LastAt <= TypingPause && haveFocus; }
    string role = focusRole, label = focusLabel;
    bool secure = focusSecret;
    if (!fresh || !text) {
      role = "Element"; label = ""; secure = false;
      bool read = false;
      try {
        AutomationElement el = AutomationElement.FocusedElement;
        if (el != null) { Describe(el, out role, out label, out secure); read = true; }
      } catch (Exception) { }
      // A focus that cannot be read counts as a password field: there is no second check here.
      if (!read) secure = true;
      lock (gate) { haveFocus = text; focusRole = role; focusLabel = label; focusSecret = secure; }
    }
    secure = secure || r.PwdHint;
    Step step = new Step();
    Place(step, pid, fg);
    step.Role = role; step.Label = label;
    lock (gate) {
      if (!text) {
        FlushTyping();
        haveFocus = false;
        step.Kind = "key"; step.Vk = r.Vk;
        List<string> mods = new List<string>();
        if (r.Win) mods.Add("command");
        if (r.Ctrl) mods.Add("control");
        if (r.Alt) mods.Add("option");
        if (r.Shift) mods.Add("shift");
        step.Mods = mods.ToArray();
        Add(step);
        return;
      }
      if (typing != null && (now - typing.LastAt > TypingPause || typing.Secret != secure || typing.Label != label || typing.Role != role)) FlushTyping();
      if (typing == null) {
        step.Kind = "type"; step.Secret = secure;
        typing = new Typing(); typing.Step = step; typing.Secret = secure; typing.Role = role; typing.Label = label;
      }
      typing.LastAt = now;
      // Once a password's keys have started a text, none of it is kept.
      if (secure) { typing.Secret = true; typing.Step.Secret = true; typing.Step.Text = ""; }
      else if (!typing.Secret && typing.Step.Text.Length < TextMax) typing.Step.Text += r.Ch;
    }
  }
}
'@

Add-Type -TypeDefinition $watchSource -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase

# The processes this one runs under (the server, the desktop app): their windows are Leaf Bot's own.
function Get-Ancestors {
  $found = New-Object System.Collections.Generic.List[int]
  $current = $PID
  for ($i = 0; $i -lt 12; $i++) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$current" -ErrorAction SilentlyContinue
    if ($null -eq $p) { break }
    $parent = [int]$p.ParentProcessId
    if ($parent -le 0 -or $found.Contains($parent)) { break }
    $found.Add($parent)
    $current = $parent
  }
  , $found.ToArray()
}

function Send-Answer($answer) {
  [Console]::Out.WriteLine(($answer | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

function Get-Status {
  # Windows asks for no permission to see the screen or to send input.
  @{ accessibility = $true; screen = $true; width = [LeafComputer]::Width(); height = [LeafComputer]::Height(); os = 'windows' }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $out = @{}
    $body = $null
    switch ([string]$req.op) {
      'status' { $out = Get-Status }
      'request' { $out = Get-Status }
      'move' { [LeafComputer]::Move([int]$req.x, [int]$req.y) }
      'click' {
        $count = 1
        if ($null -ne $req.count) { $count = [int]$req.count }
        [LeafComputer]::Click([int]$req.x, [int]$req.y, [string]$req.button, $count)
      }
      'drag' { [LeafComputer]::Drag([int]$req.fromX, [int]$req.fromY, [int]$req.toX, [int]$req.toY) }
      'scroll' { [LeafComputer]::Scroll([int]$req.x, [int]$req.y, [int]$req.dx, [int]$req.dy) }
      'type' {
        if ($req.text -isnot [string]) { throw 'badRequest' }
        [LeafComputer]::Type([string]$req.text)
      }
      'key' {
        $modifiers = [int[]]@()
        if ($null -ne $req.modifiers) { $modifiers = [int[]]@($req.modifiers) }
        [LeafComputer]::Press([int]$req.vk, $modifiers)
      }
      'elements' {
        $app = $null
        if ($req.app -is [string]) { $app = [string]$req.app }
        $body = [LeafUia]::Elements($app)
      }
      'press' { [LeafUia]::Press([string]$req.element) }
      'set_text' {
        if ($req.text -isnot [string]) { throw 'badRequest' }
        [LeafUia]::SetText([string]$req.element, [string]$req.text)
      }
      'watch_start' {
        [LeafWatch]::Start([int[]](Get-Ancestors))
        $out = @{ recording = $true }
      }
      'watch_read' { $body = [LeafWatch]::Read() }
      'watch_stop' { $body = [LeafWatch]::Stop() }
      'shot' { $out = @{ data = [LeafComputer]::Shot([int]$req.width, [int]$req.height, [long]$req.quality) } }
      default { throw 'badRequest' }
    }
    if ($null -ne $body) {
      # The listing is built as JSON by the helper's own code, whose depth ConvertTo-Json would cut.
      $head = '{"id":' + ($id | ConvertTo-Json -Compress) + ',"ok":true,'
      [Console]::Out.WriteLine($head + $body.Substring(1))
      [Console]::Out.Flush()
      continue
    }
    $out.id = $id
    $out.ok = $true
    Send-Answer $out
  } catch {
    # A method's own error arrives wrapped by PowerShell; the innermost one says what happened.
    $e = $_.Exception
    while ($null -ne $e.InnerException) { $e = $e.InnerException }
    $code = 'failed'
    $known = @('blocked', 'badRequest', 'stale', 'noAction', 'notEditable', 'secure', 'noWindow', 'disabled')
    if ($known -contains $e.Message) { $code = $e.Message }
    Send-Answer @{ id = $id; ok = $false; error = $code }
  }
}
