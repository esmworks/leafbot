# The helper that moves the mouse, types, takes the screen's picture and reads and presses the elements
# of windows (UI Automation) for a bot the person allowed to use this Windows computer. Leaf Bot starts it with Windows PowerShell, which every Windows 10 and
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
