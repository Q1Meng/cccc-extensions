using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

// One short, windowless command per action. The tray only presents state and
// sends commands, so closing the icon cannot take down the Web process.
internal static class Desktop
{
    private static readonly string Prefix = SessionKey();

    private static string SessionKey()
    {
        using (var sha = SHA256.Create())
            return @"Local\CCCC.Desktop." + BitConverter.ToString(
                sha.ComputeHash(Encoding.UTF8.GetBytes(Service.Data.ToUpperInvariant())), 0, 12) + ".";
    }

    private static bool Exists(string signal)
    {
        EventWaitHandle handle;
        if (!EventWaitHandle.TryOpenExisting(Prefix + signal, out handle)) return false;
        handle.Dispose();
        return true;
    }

    internal static State Busy()
    {
        if (Exists("Stopping")) return State.Stopping;
        if (Exists("Restarting")) return State.Restarting;
        if (Exists("Starting")) return State.Starting;
        return State.Checking;
    }

    internal static void Run(string action)
    {
        var info = new ProcessStartInfo(Application.ExecutablePath, action);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.WorkingDirectory = Service.Root;
        using (var p = Process.Start(info)) { }
    }

    private static void EnsureTray()
    {
        if (Exists("CloseTray")) return;
        Run("--tray");
        for (int n = 0; n < 80; n++)
        {
            Thread.Sleep(50);
            if (Exists("CloseTray")) return;
        }
        throw new InvalidOperationException("无法启动托盘，请检查程序文件和图标。");
    }

    private static void CloseTray()
    {
        EventWaitHandle handle;
        if (!EventWaitHandle.TryOpenExisting(Prefix + "CloseTray", out handle)) return;
        using (handle) handle.Set();
        for (int n = 0; n < 100; n++)
        {
            Thread.Sleep(50);
            if (!Exists("CloseTray")) return;
        }
        throw new InvalidOperationException("托盘尚未响应关闭请求。");
    }

    private static void Tray()
    {
        bool first;
        using (var mutex = new Mutex(true, Prefix + "Tray", out first))
        {
            if (!first) return;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var quit = new EventWaitHandle(false, EventResetMode.ManualReset, Prefix + "CloseTray"))
            using (var tray = new TrayApplication(quit))
                Application.Run(tray);
        }
    }

    private static void OpenBrowser(bool queued)
    {
        string stamp = Path.Combine(Service.Root, @"logs\last-open");
        if (queued && File.Exists(stamp) && DateTime.UtcNow - File.GetLastWriteTimeUtc(stamp) < TimeSpan.FromSeconds(2))
            return;
        using (var p = Process.Start(new ProcessStartInfo(Service.Url) { UseShellExecute = true })) { }
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(stamp));
            File.WriteAllText(stamp, "");
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static void Change(string action, bool open, bool queued)
    {
        if (action == "--hide") { CloseTray(); return; }
        Service.RequireHome();
        string signal = action == "--stop" ? "Stopping" : action == "--restart" ? "Restarting" : "Starting";
        using (var active = new EventWaitHandle(true, EventResetMode.ManualReset, Prefix + signal))
        {
            if (action == "--stop")
            {
                Service.Stop(null);
                CloseTray();
                return;
            }
            EnsureTray();
            string exe = null;
            if (action == "--restart")
            {
                if (Service.Probe() == State.Conflict)
                    throw new InvalidOperationException("端口 " + Service.Port + " 已被其他服务占用，已取消重启。");
                exe = Service.Release();
                Service.Stop(exe);
            }
            Service.Start(exe);
            Service.Log(action == "--restart" ? "工作台已重启。" : "工作台已就绪。");
            if (open) OpenBrowser(queued);
        }
    }

    internal static void Error(string message, bool quiet)
    {
        Service.Log("未完成：" + message);
        if (!quiet) MessageBox.Show(message + "\n\n日志位置\n" + Service.LogFile, "CCCC · 操作未完成",
            MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        string action = args.Length == 0 ? "--start" : args[0].ToLowerInvariant();
        bool quiet = args.Contains("--quiet") || action == "--check";
        try
        {
            if (action == "--check") return Service.Probe() == State.Online ? 0 : 1;
            if (action == "--tray") { Tray(); return 0; }
            if (action != "--start" && action != "--restart" && action != "--stop" && action != "--hide") return 2;
            using (var mutex = new Mutex(false, Prefix + "Change"))
            {
                bool queued = false;
                try
                {
                    queued = !mutex.WaitOne(0);
                    if (queued && !mutex.WaitOne(160000))
                        throw new TimeoutException("上一次操作仍在进行，请稍后重试。");
                }
                catch (AbandonedMutexException) { }
                try { Change(action, !args.Contains("--no-open"), queued); }
                finally { mutex.ReleaseMutex(); }
            }
            return 0;
        }
        catch (Exception e) { Error(e.Message, quiet); return 1; }
    }
}

internal sealed class TrayApplication : ApplicationContext
{
    private readonly NotifyIcon icon = new NotifyIcon();
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private readonly System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer();
    private readonly EventWaitHandle quit;
    private readonly ToolStripMenuItem title, open, restart, stop, hide;
    private readonly Icon online, offline, busy, issue;
    private State shown = (State)(-1);
    private Task<State> probe;
    private DateTime nextProbe;

    public TrayApplication(EventWaitHandle quit)
    {
        this.quit = quit;
        online = Artwork.Tray("online");
        offline = Artwork.Tray("offline");
        busy = Artwork.Tray("busy");
        issue = Artwork.Tray("issue");
        menu.ShowImageMargin = false;
        menu.Padding = new Padding(3, 5, 3, 5);
        title = Item("CCCC", null);
        title.Enabled = false;
        menu.Items.Add(new ToolStripSeparator());
        open = Item("打开工作台", delegate { Request("--start"); });
        restart = Item("重启工作台…", delegate {
            if (MessageBox.Show("重启会先停止当前成员和组终端，正在执行的任务可能中断。\n\n确定重启工作台吗？",
                "重启 CCCC", MessageBoxButtons.OKCancel, MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2) == DialogResult.OK) Request("--restart");
        });
        Item("查看运行日志", delegate {
            try
            {
                if (!File.Exists(Service.LogFile)) Service.Log("打开运行日志。");
                using (var p = Process.Start(Path.Combine(Environment.SystemDirectory, "notepad.exe"),
                        "\"" + Service.LogFile + "\"")) { }
            }
            catch (Exception e) { Desktop.Error(e.Message, false); }
        });
        menu.Items.Add(new ToolStripSeparator());
        hide = Item("只关闭托盘图标", delegate { Request("--hide"); });
        stop = Item("全部退出 CCCC", delegate { Request("--stop"); });
        stop.ForeColor = Color.FromArgb(185, 37, 45);
        icon.ContextMenuStrip = menu;
        icon.MouseDoubleClick += delegate(object sender, MouseEventArgs e) {
            if (e.Button == MouseButtons.Left && open.Enabled) Request("--start");
        };
        PaintState(Desktop.Busy());
        icon.Visible = true;
        tick.Interval = 300;
        tick.Tick += Refresh;
        tick.Start();
    }

    private ToolStripMenuItem Item(string label, EventHandler click)
    {
        var item = new ToolStripMenuItem(label);
        item.Padding = new Padding(9, 5, 9, 5);
        if (click != null) item.Click += click;
        menu.Items.Add(item);
        return item;
    }

    private void Request(string action)
    {
        if (Desktop.Busy() != State.Checking) return;
        try { Desktop.Run(action); }
        catch (Exception e) { Desktop.Error(e.Message, false); }
    }

    private void Refresh(object sender, EventArgs e)
    {
        if (quit.WaitOne(0)) { ExitThread(); return; }
        var active = Desktop.Busy();
        if (active != State.Checking)
        {
            probe = null;
            nextProbe = DateTime.MinValue;
            PaintState(active);
            return;
        }
        if (probe != null)
        {
            if (!probe.IsCompleted) return;
            PaintState(probe.IsFaulted ? State.Unhealthy : probe.Result);
            probe = null;
            nextProbe = DateTime.UtcNow.AddSeconds(3);
        }
        if (DateTime.UtcNow >= nextProbe) probe = Task.Run((Func<State>)Service.Probe);
    }

    private void PaintState(State state)
    {
        if (state == shown) return;
        shown = state;
        bool pending = state == State.Starting || state == State.Stopping || state == State.Restarting;
        string caption;
        switch (state)
        {
            case State.Starting: caption = "正在启动"; break;
            case State.Restarting: caption = "正在重启"; break;
            case State.Stopping: caption = "正在退出"; break;
            case State.Online: caption = "运行中"; break;
            case State.Offline: caption = "已停止"; break;
            case State.Conflict: caption = "端口 " + Service.Port + " 被占用"; break;
            case State.Unhealthy: caption = "服务未响应"; break;
            default: caption = "正在检查"; break;
        }
        string hint = state == State.Online ? " · 双击打开工作台" :
            state == State.Offline ? " · 双击启动工作台" :
            state == State.Unhealthy ? " · 右键可重启" : "";
        title.Text = "CCCC  ·  " + caption;
        icon.Text = "CCCC " + caption + hint;
        icon.Icon = state == State.Online ? online : state == State.Offline ? offline :
            state == State.Unhealthy || state == State.Conflict ? issue : busy;
        open.Text = state == State.Offline ? "启动并打开工作台" : "打开工作台";
        open.Enabled = !pending && state != State.Conflict;
        restart.Enabled = open.Enabled && state != State.Offline;
        hide.Enabled = stop.Enabled = !pending;
    }

    protected override void ExitThreadCore()
    {
        tick.Stop();
        icon.Visible = false;
        base.ExitThreadCore();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            tick.Dispose();
            icon.Dispose();
            menu.Dispose();
            online.Dispose(); offline.Dispose(); busy.Dispose(); issue.Dispose();
        }
        base.Dispose(disposing);
    }
}
