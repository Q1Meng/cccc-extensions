using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Json = System.Collections.Generic.Dictionary<string, object>;

internal enum State { Checking, Starting, Restarting, Stopping, Online, Offline, Conflict, Unhealthy }

// Portable Windows tray companion for CCCC.
// Supports CCCC_HOME_DIR, CCCC_HOME, CCCC_PORT, CCCC_NODE_HOME, NODE_HOME.
// Member auto-numbering is handled natively inside CCCC's `member-numbering` plugin.
internal static class Service
{
    internal static readonly string Root = ResolveRepoRoot();
    internal static readonly string Home = ResolveHomeDir();
    internal static readonly string Data = ResolveDataDir();
    internal static readonly string LogFile = Path.Combine(Root, @"logs\cccc-desktop.log");
    private static readonly string Daemon = Path.Combine(Data, "daemon");
    internal static readonly int Port = ResolvePort();
    internal static readonly string Url = "http://127.0.0.1:" + Port + "/";
    private static readonly Encoding Utf8 = new UTF8Encoding(false);

    private static string ResolveRepoRoot()
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
        if (Directory.Exists(Path.Combine(baseDir, "cccc"))) return baseDir;
        string parent2 = Path.GetFullPath(Path.Combine(baseDir, @"..\.."));
        if (Directory.Exists(Path.Combine(parent2, "cccc"))) return parent2;
        return baseDir;
    }

    private static string ResolveHomeDir()
    {
        string env = Environment.GetEnvironmentVariable("CCCC_HOME_DIR");
        if (!String.IsNullOrEmpty(env)) return Path.GetFullPath(env);
        return Path.GetFullPath(Path.Combine(Root, @"..\CCCC"));
    }

    private static string ResolveDataDir()
    {
        string env = Environment.GetEnvironmentVariable("CCCC_HOME");
        if (!String.IsNullOrEmpty(env)) return Path.GetFullPath(env);
        string sibling = Path.Combine(Home, "data");
        if (Directory.Exists(sibling)) return sibling;
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".cccc");
    }

    private static int ResolvePort()
    {
        int p;
        string raw = Environment.GetEnvironmentVariable("CCCC_PORT");
        if (!String.IsNullOrEmpty(raw) && Int32.TryParse(raw, out p) && p > 0 && p <= 65535) return p;
        return 8848;
    }

    internal static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(LogFile));
            if (File.Exists(LogFile) && new FileInfo(LogFile).Length > 1048576)
            {
                File.Copy(LogFile, LogFile + ".1", true);
                File.WriteAllText(LogFile, "", Utf8);
            }
            File.AppendAllText(LogFile, DateTime.Now.ToString("[yyyy-MM-dd HH:mm:ss] ") +
                message.Replace('\n', ' ').Replace('\r', ' ') + Environment.NewLine, Utf8);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static Json Parse(string text)
    {
        var result = new JavaScriptSerializer().DeserializeObject(text) as Json;
        if (result == null) throw new InvalidDataException("CCCC 返回的数据格式无效。");
        return result;
    }

    private static Json ReadJson(string file)
    {
        using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        using (var reader = new StreamReader(stream, Utf8, true))
            return Parse(reader.ReadToEnd());
    }

    internal static void RequireHome()
    {
        Directory.CreateDirectory(Data);
        Directory.CreateDirectory(Daemon);
    }

    internal static string Release()
    {
        string envExe = Environment.GetEnvironmentVariable("CCCC_EXE");
        if (!String.IsNullOrEmpty(envExe) && File.Exists(envExe)) return envExe;
        string folder = Path.Combine(Root, "cccc");
        string selectionPath = Path.Combine(folder, "selection.json");
        if (File.Exists(selectionPath))
        {
            var selection = ReadJson(selectionPath);
            var tag = Convert.ToString(selection["active"]);
            if (!Regex.IsMatch(tag, @"\A[a-zA-Z0-9][a-zA-Z0-9._-]+\z"))
                throw new InvalidDataException("选择的 CCCC 版本名无效。");
            string release = Path.Combine(folder, "releases", tag);
            string exe = Path.Combine(release, "cccc.exe");
            var hash = (string)ReadJson(Path.Combine(release, "release.json"))["sha256"];
            using (var sha = new SHA256CryptoServiceProvider())
            using (var input = File.OpenRead(exe))
            {
                string actual = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "");
                if (!String.Equals(hash, actual, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("CCCC 程序校验失败，请通过版本管理器检查 " + tag + "。");
            }
            return exe;
        }
        string homeExe = Path.Combine(Home, "cccc.exe");
        if (File.Exists(homeExe)) return homeExe;
        throw new FileNotFoundException("未找到已构建的 CCCC 可执行文件，请先运行 scripts/kit.py build 或设置 CCCC_EXE。");
    }

    private static bool Listening()
    {
        return IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Any(ep =>
            ep.Port == Port && (ep.Address.Equals(IPAddress.Loopback) || ep.Address.Equals(IPAddress.Any)));
    }

    private static Json Get(string endpoint)
    {
        var request = (HttpWebRequest)WebRequest.Create(Url + "api/v1/" + endpoint);
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.Timeout = request.ReadWriteTimeout = 1500;
        request.KeepAlive = false;
        request.CachePolicy = new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
        using (var response = (HttpWebResponse)request.GetResponse())
        using (var reader = new StreamReader(response.GetResponseStream(), Utf8))
        {
            if (response.StatusCode != HttpStatusCode.OK || response.ContentLength > 8192) return null;
            var buf = new char[8193];
            int n = reader.ReadBlock(buf, 0, buf.Length);
            if (n == buf.Length) return null;
            var obj = Parse(new string(buf, 0, n));
            return Object.Equals(obj["ok"], true) ? obj["result"] as Json : null;
        }
    }

    private static bool MatchesHome(Json runtime)
    {
        string challenge = Guid.NewGuid().ToString("N");
        var ready = Get("ready?challenge=" + challenge);
        string key = (string)runtime["runtime_proof_key"];
        if (ready == null || String.IsNullOrEmpty(key) || (string)ready["web"] != "ready" ||
            (string)ready["runtime_id"] != (string)runtime["runtime_id"]) return false;
        using (var hmac = new HMACSHA256(Utf8.GetBytes(key)))
        {
            string expected = Convert.ToBase64String(hmac.ComputeHash(Utf8.GetBytes(challenge)))
                .TrimEnd('=').Replace('+', '-').Replace('/', '_');
            return String.Equals((string)ready["proof"], expected, StringComparison.Ordinal);
        }
    }

    internal static State Probe()
    {
        try
        {
            if (!Listening()) return WebHeld() ? State.Unhealthy : State.Offline;
            var file = Path.Combine(Daemon, "web_runtime.json");
            if (!File.Exists(file) || !WebHeld()) return State.Conflict;
            var runtime = ReadJson(file);
            if (Convert.ToInt32(runtime["port"]) != Port || !MatchesHome(runtime)) return State.Conflict;
            var health = Get("health");
            return (health != null && (string)health["status"] == "ok") ? State.Online : State.Unhealthy;
        }
        catch (WebException e)
        {
            if (e.Response != null) e.Response.Dispose();
            return State.Unhealthy;
        }
        catch (Exception) { return State.Unhealthy; }
    }

    private static bool Held(string path)
    {
        try
        {
            using (var file = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete))
            {
                file.Lock(0, 1);
                file.Unlock(0, 1);
                return false;
            }
        }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
        catch (IOException e)
        {
            int code = e.HResult & 0xffff;
            if (code == 32 || code == 33) return true;
            throw;
        }
    }

    private static bool WebHeld() { return Held(Path.Combine(Daemon, "cccc-web.lock")); }

    private static bool InUse()
    {
        if (WebHeld() || Held(Path.Combine(Daemon, "ccccd.lock"))) return true;
        string owners = Path.Combine(Daemon, "session-owners");
        if (Directory.Exists(owners))
            foreach (var dir in Directory.GetDirectories(owners))
                if (Held(Path.Combine(dir, "owner.lock"))) return true;
        return false;
    }

    private static ProcessStartInfo Hidden(string file, string arguments)
    {
        var p = new ProcessStartInfo(file, arguments);
        p.UseShellExecute = false;
        p.CreateNoWindow = true;
        p.WindowStyle = ProcessWindowStyle.Hidden;
        p.WorkingDirectory = Directory.Exists(Home) ? Home : Root;
        p.EnvironmentVariables["CCCC_HOME"] = Data;
        p.RedirectStandardInput = true;
        return p;
    }

    private static string Capture(ProcessStartInfo info, int timeout, string name)
    {
        info.RedirectStandardOutput = info.RedirectStandardError = true;
        info.StandardOutputEncoding = info.StandardErrorEncoding = Utf8;
        using (var p = Process.Start(info))
        {
            p.StandardInput.Close();
            var output = p.StandardOutput.ReadToEndAsync();
            var errors = p.StandardError.ReadToEndAsync();
            if (!p.WaitForExit(timeout))
            {
                try { if (!p.HasExited) p.Kill(); } catch (InvalidOperationException) { }
                throw new TimeoutException(name + "超时，未强制结束后台任务。");
            }
            if (!System.Threading.Tasks.Task.WaitAll(new System.Threading.Tasks.Task[] { output, errors }, 3000))
                throw new TimeoutException(name + "未返回完整结果。");
            if (p.ExitCode != 0)
                throw new InvalidOperationException(name + "失败（退出码 " + p.ExitCode + "），请检查工作台状态后重试。");
            return output.Result.Trim();
        }
    }

    private static string CodexTools()
    {
        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            if (entry.IndexOf(@"\OpenAI.Codex_", StringComparison.OrdinalIgnoreCase) >= 0 &&
                File.Exists(Path.Combine(entry, "codex.exe"))) return entry;
        try
        {
            string shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            string install = Capture(Hidden(shell, "-NoProfile -NonInteractive -Command \"[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-AppxPackage OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation\""), 7000, "定位 Codex");
            if (install.Length > 0) return Path.Combine(install, @"app\resources");
        }
        catch (Exception e) { Log(e.Message); }
        return null;
    }

    private static string NodeDir()
    {
        foreach (string name in new[] { "CCCC_NODE_HOME", "NODE_HOME" })
        {
            string dir = Environment.GetEnvironmentVariable(name);
            if (!String.IsNullOrEmpty(dir) && File.Exists(Path.Combine(dir, "node.exe"))) return dir;
        }
        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            string dir = (entry ?? "").Trim();
            if (dir.Length > 0 && File.Exists(Path.Combine(dir, "node.exe"))) return null;
        }
        foreach (string dir in new[] { Path.Combine(Root, "nodejs"), Path.GetFullPath(Path.Combine(Root, @"..\nodejs")) })
            if (File.Exists(Path.Combine(dir, "node.exe"))) return dir;
        return null;
    }

    internal static void Start(string verifiedExe)
    {
        State state = Probe();
        if (state == State.Online) return;
        if (state == State.Conflict)
            throw new InvalidOperationException("端口 " + Port + " 已被其他服务占用，未打开网页或关闭其他程序。");
        if (state == State.Unhealthy)
            throw new InvalidOperationException("当前工作台没有正常响应，请稍后重试或从托盘选择「重启工作台」。");
        string exe = verifiedExe ?? Release();
        var info = Hidden(exe, "web --host 127.0.0.1 --port " + Port);
        var paths = new[] { Path.GetDirectoryName(exe), Home, NodeDir(), CodexTools(), info.EnvironmentVariables["PATH"] };
        info.EnvironmentVariables["PATH"] = String.Join(";", paths.Where(p => !String.IsNullOrEmpty(p)));
        using (var p = Process.Start(info))
        {
            p.StandardInput.Close();
            Log("启动 " + Path.GetFileName(Path.GetDirectoryName(exe)) + "，Web PID " + p.Id);
            var sw = Stopwatch.StartNew();
            do
            {
                if (p.WaitForExit(200))
                {
                    if (Probe() == State.Online) return;
                    throw new InvalidOperationException("CCCC 启动失败（退出码 " + p.ExitCode + "），请检查端口和工作数据目录。");
                }
                if (Probe() == State.Online) return;
            } while (sw.ElapsedMilliseconds < 40000);
            throw new TimeoutException("等待工作台就绪超时。请稍后双击托盘重试。");
        }
    }

    private static bool EmptyList(Json receipt, string field, bool optional)
    {
        if (!receipt.ContainsKey(field)) return optional;
        var list = receipt[field] as IList;
        return list != null && list.Count == 0;
    }

    internal static bool CompleteReceipt(string text)
    {
        Json reply = Parse(text);
        if (!reply.ContainsKey("receipt")) return false;
        var receipt = reply["receipt"] as Json;
        if (receipt == null || (string)receipt["mode"] != "stop") return false;
        if (reply.ContainsKey("request_id") && !Object.Equals(reply["request_id"], receipt["request_id"])) return false;
        int version = Convert.ToInt32(receipt["v"]);
        return (version == 1 || version == 2)
            && EmptyList(receipt, "retained", false) && EmptyList(receipt, "unconfirmed", false)
            && EmptyList(receipt, "retained_group_terminals", version == 1)
            && EmptyList(receipt, "unconfirmed_group_terminals", version == 1);
    }

    internal static void Stop(string verifiedExe)
    {
        if (!InUse()) { Log("当前数据目录没有正在运行的工作台或成员。"); return; }
        string exe = verifiedExe ?? Release();
        Log("请求 CCCC 正常停止当前工作台及成员。");
        var reply = Capture(Hidden(exe, "daemon stop"), 100000, "停止 CCCC");
        if (!CompleteReceipt(reply))
            throw new InvalidOperationException("CCCC 未确认所有成员和组终端均已退出。请检查任务后重试「全部退出」。");
        var sw = Stopwatch.StartNew();
        while (InUse() && sw.ElapsedMilliseconds < 7000) Thread.Sleep(200);
        if (InUse() || Probe() == State.Online)
            throw new InvalidOperationException("工作台或成员仍在运行，未强制关闭。请稍后重试。");
        Log("已核对退出回执，网页服务、守护进程和成员会话均已释放。");
    }
}
