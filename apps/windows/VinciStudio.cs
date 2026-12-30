// Vinci Studio for Windows: a WebView2 window around the bundled daemon and Studio server.
// It starts them the way apps/mac/VinciStudio.swift does: free loopback ports, a bridge token and a
// session for this start only, and a proof from each server before the window loads the Studio.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace VinciStudio
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            string smokeReport = null, smokeHome = null, smokeUpdate = null, newVersion;
            int code;
            for (int i = 0; i + 1 < args.Length; i++)
            {
                if (args[i] == "--smoke-report") smokeReport = Path.GetFullPath(args[i + 1]);
                if (args[i] == "--smoke-home") smokeHome = Path.GetFullPath(args[i + 1]);
                if (args[i] == "--smoke-update") smokeUpdate = args[i + 1];
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (new Mutex(false, "VinciStudio"))  // setup.iss: a setup or an uninstall asks to close the app
            using (var app = new StudioWindow(smokeReport, smokeHome, smokeUpdate))
            {
                // One window for each data folder: two daemons cannot share one.
                using (var only = new Mutex(true, @"Local\VinciStudio-" + StudioWindow.Hash(app.DataHome), out bool first))
                {
                    if (!first)
                    {
                        MessageBox.Show("Vinci Studio is already running. Use its window, or close it first.", "Vinci Studio");
                        return 1;
                    }
                    Application.Run(app);
                    code = app.ExitCode;
                    newVersion = app.NewVersion;
                }
            }
            // Now, because the setup waits for the end of the app: it shows its progress, replaces the
            // files and starts the new version (setup.iss).
            try { if (newVersion != null) Process.Start(newVersion, "/SILENT /NORESTART /RELAUNCH=1"); }
            catch (Win32Exception error)  // for example, a virus scanner holds the file
            {
                MessageBox.Show("The new version could not start its setup: " + error.Message + "\n\nYour app did not change. Open it and try again, or run " + newVersion, "Vinci Studio");
            }
            return code;
        }
    }

    sealed class StudioWindow : Form
    {
        public readonly string DataHome;
        public int ExitCode { get; private set; }
        /// <summary>The setup file of a new version, when the person chose to restart into it.</summary>
        public string NewVersion { get; private set; }

        readonly string smokeReport;
        readonly string smokeUpdate;  // what takes the place of the GitHub releases (scripts/smoke-update.py)
        readonly string root = AppDomain.CurrentDomain.BaseDirectory;
        readonly string local;  // logs and the web view's own data
        readonly string bridgeToken = Secret(), session = Secret(), nonce = Secret();
        readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(9, 9, 11) };
        readonly HttpClient http = new HttpClient(new HttpClientHandler { UseProxy = false, UseCookies = false })
        { Timeout = TimeSpan.FromSeconds(120) };
        readonly ChildJob job = new ChildJob();
        readonly ConcurrentDictionary<Process, string> lastWords = new ConcurrentDictionary<Process, string>();
        readonly NotifyIcon tray = new NotifyIcon { Text = "Vinci Studio" };  // only while a notification waits
        CoreWebView2Notification told;  // the one that it shows
        int daemonPort, studioPort;

        string Studio => "http://127.0.0.1:" + studioPort;

        public StudioWindow(string smokeReport, string smokeHome, string smokeUpdate)
        {
            this.smokeReport = smokeReport;
            this.smokeUpdate = smokeUpdate;
            string chosen = smokeHome ?? Environment.GetEnvironmentVariable("VINCI_HOME");
            DataHome = string.IsNullOrEmpty(chosen)
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".vinci")
                : Path.GetFullPath(chosen);
            local = smokeHome == null
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Vinci")
                : Path.Combine(smokeHome, "app");
            Text = "Vinci Studio";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = Color.FromArgb(9, 9, 11);
            ClientSize = new Size(1280, 800);
            MinimumSize = new Size(480, 480);
            StartPosition = FormStartPosition.CenterScreen;
            Controls.Add(web);
            tray.Icon = Icon;
            tray.BalloonTipClicked += (s, e) => OpenTold();
            tray.Click += (s, e) => OpenTold();
            Activated += (s, e) => { tray.Visible = false; told = null; };
            Load += async (s, e) => await Start();
        }

        /// <summary>Starts both servers, proves that they are ours, and loads the Studio.</summary>
        async Task Start()
        {
            try
            {
                Directory.CreateDirectory(DataHome);
                Directory.CreateDirectory(Path.Combine(local, "Logs"));
                var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(local, "WebView2"));
                await web.EnsureCoreWebView2Async(environment);
                PrepareWebView();
                web.NavigateToString(Page("Starting Vinci…", ""));
                daemonPort = FreePort(4310); // the same at each start: the person's own agents keep this address
                // Also the same: the web view keeps the Library and the settings for one address only
                // (COREPRODUC-940). Not 4311: that is the port of `vinci studio`.
                studioPort = FreePort(4312);
                while (studioPort == daemonPort) studioPort = FreePort();
                if (studioPort != 4312) Log("Port 4312 is in use, so the Library of this start is on port " + studioPort);
                Process studio = StartStudio(), daemon = StartDaemon();
                await WaitUntilOurs(daemon, "The Vinci daemon", DaemonReady);
                await WaitUntilOurs(studio, "The Studio server", StudioReady);
                var cookies = web.CoreWebView2.CookieManager;
                var cookie = cookies.CreateCookie("vinci_studio_session", session, "127.0.0.1", "/");
                cookie.IsHttpOnly = true;
                cookie.SameSite = CoreWebView2CookieSameSiteKind.Strict;
                cookies.AddOrUpdateCookie(cookie);
                web.CoreWebView2.Navigate(Studio + "/");
                if (smokeReport != null) await RunSmoke();
                if (smokeUpdate != null) await PressUpdate();
            }
            catch (WebView2RuntimeNotFoundException)
            {
                Fail("Vinci Studio needs the Microsoft Edge WebView2 Runtime. Windows 11 has it. " +
                     "On Windows 10, the download page opens now: install it, then start Vinci Studio again.");
                if (smokeReport == null) OpenOutside("https://developer.microsoft.com/microsoft-edge/webview2/");
                Close();
            }
            catch (Exception error)
            {
                Fail(error.Message, error);
            }
        }

        void Log(string line)
        {
            try { File.AppendAllText(Path.Combine(local, "Logs", "app.log"), DateTime.Now.ToString("s") + " " + line + Environment.NewLine); }
            catch (IOException) { }  // the app goes on without the line
        }

        void Fail(string message, Exception error = null)
        {
            ExitCode = 1;
            Log(error?.ToString() ?? message);
            if (smokeReport != null)
            {
                File.WriteAllText(smokeReport, new JavaScriptSerializer().Serialize(new { ok = false, error = message }));
                Close();
            }
            else if (web.CoreWebView2 == null) MessageBox.Show(message, "Vinci Studio");
            else web.NavigateToString(Page("Could not start Vinci Studio", message + " Logs: " + Path.Combine(local, "Logs")));
        }

        static string Page(string title, string text) =>
            "<body style='font-family:Segoe UI,sans-serif;background:#09090b;color:#fafafa;padding:2rem'><h1>" +
            WebUtility.HtmlEncode(title) + "</h1><p>" + WebUtility.HtmlEncode(text) + "</p>";

        void PrepareWebView()
        {
            var core = web.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;  // the only secrets here are provider keys
            // Provider sign-in, "Get a key" and docs go to the person's browser. A Studio file opens in
            // a window of the app, because the browser has no session cookie.
            core.NewWindowRequested += (s, e) => e.Handled = !OfStudio(e.Uri) && OpenOutside(e.Uri);
            core.NavigationStarting += (s, e) => e.Cancel = !OfStudio(e.Uri) && OpenOutside(e.Uri);
            core.ProcessFailed += (s, e) =>
            {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) core.Reload();
            };
            core.PermissionRequested += (s, e) =>
            {
                if (e.PermissionKind == CoreWebView2PermissionKind.Notifications && OfStudio(e.Uri)) e.State = CoreWebView2PermissionState.Allow;
            };
            core.NotificationReceived += (s, e) => { e.Handled = true; Tell(e.Notification); };
        }

        /// <summary>Shows a notification of the page (agent-news.tsx) as one of this app: the web view's own
        /// names the browser, and a click on it does not bring the window to the front.</summary>
        void Tell(CoreWebView2Notification one)
        {
            told = one;
            tray.Visible = true;
            tray.ShowBalloonTip(10000, one.Title, one.Body, ToolTipIcon.None);
            one.ReportShown();
        }

        /// <summary>Opens the talk of the notification: its page does that when it hears of the click.</summary>
        void OpenTold()
        {
            told?.ReportClicked();  // first: with the focus, the page closes its notification, and a click on that one is lost
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
        }

        bool OfStudio(string uri) => Uri.TryCreate(uri, UriKind.Absolute, out Uri at)
            && at.Host == "127.0.0.1" && at.Port == studioPort;

        /// <summary>Opens a web page in the person's browser. True when the address is a web page.</summary>
        static bool OpenOutside(string uri)
        {
            if (!Uri.TryCreate(uri, UriKind.Absolute, out Uri at)
                || Array.IndexOf(new[] { "http", "https", "mailto" }, at.Scheme) < 0) return false;
            Process.Start(new ProcessStartInfo(at.AbsoluteUri) { UseShellExecute = true });
            return true;
        }

        Process StartDaemon() => StartChild("daemon", @"runtime\python.exe",
            "-m vinci_daemon.app --host 127.0.0.1 --port " + daemonPort + " --desktop --launch-nonce " + nonce,
            root, new Dictionary<string, string>
            {
                ["VINCI_HOME"] = DataHome,
                // Live providers work when the person connects a key. The smoke run never spends.
                ["VINCI_ALLOW_LIVE_SPEND"] = smokeReport == null ? "1" : "0",
                ["VINCI_BRIDGE_TOKEN"] = bridgeToken,
                // The daemon finds and downloads new versions: vinci_daemon/updates.py.
                ["VINCI_APP_VERSION"] = smokeReport == null ? Application.ProductVersion.Split('+')[0] : "",
                ["VINCI_UPDATE_FEED"] = smokeUpdate ?? "",
                ["VINCI_FFMPEG"] = Path.Combine(root, @"bin\ffmpeg.exe"),
                ["VINCI_FFPROBE"] = Path.Combine(root, @"bin\ffprobe.exe"),
                ["VINCI_SKILLS_ROOT"] = Path.Combine(root, "skills"),
                ["PATH"] = Path.Combine(root, "bin") + ";" + Environment.GetEnvironmentVariable("PATH"),
                ["PYTHONUTF8"] = "1",  // the shows, prompts and FFmpeg's words are UTF-8, not cp1252
                ["PYTHONDONTWRITEBYTECODE"] = "1",
                ["PYTHONNOUSERSITE"] = "1",
            });

        Process StartStudio() => StartChild("studio", @"studio\node.exe", "server.js", Path.Combine(root, "studio"),
            new Dictionary<string, string>
            {
                ["NODE_ENV"] = "production",
                ["PORT"] = studioPort.ToString(),
                ["HOSTNAME"] = "127.0.0.1",
                ["VINCI_DAEMON_URL"] = "http://127.0.0.1:" + daemonPort,
                ["VINCI_BRIDGE_TOKEN"] = bridgeToken,
                ["VINCI_STUDIO_SESSION"] = session,
                ["VINCI_STUDIO_HOST"] = "127.0.0.1:" + studioPort,
                ["VINCI_STUDIO_ORIGIN"] = Studio,
                ["VINCI_LAUNCH_NONCE"] = nonce,
            });

        /// <summary>Starts a bundled program with no window. It ends with the app (ChildJob), and its
        /// output goes to <c>Logs\{name}.log</c>.</summary>
        Process StartChild(string name, string program, string arguments, string folder, Dictionary<string, string> extra)
        {
            var info = new ProcessStartInfo(Path.Combine(root, program), arguments)
            {
                WorkingDirectory = folder,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            // The person's own variables, without the ones that change Vinci, Python or Node, and without
            // keys: a provider is live only when the person connects it in the app.
            foreach (string key in new List<string>(info.EnvironmentVariables.Keys.ToStrings()))
                if (key.StartsWith("VINCI_", StringComparison.OrdinalIgnoreCase)
                    || key.StartsWith("PYTHON", StringComparison.OrdinalIgnoreCase)
                    || key.StartsWith("NODE_", StringComparison.OrdinalIgnoreCase)
                    || Array.Exists(new[] { "_KEY", "_TOKEN", "_SECRET" }, (end) => key.EndsWith(end, StringComparison.OrdinalIgnoreCase))) info.EnvironmentVariables.Remove(key);
            foreach (var pair in extra) info.EnvironmentVariables[pair.Key] = pair.Value;
            var log = TextWriter.Synchronized(new StreamWriter(Path.Combine(local, "Logs", name + ".log"), false) { AutoFlush = true });
            var process = new Process { StartInfo = info };
            process.OutputDataReceived += (s, e) =>
            {
                if (e.Data == null) return;
                log.WriteLine(e.Data);
                string update = "UPDATE " + nonce + " ";  // the daemon: a new version is ready, close the app
                if (IsHandleCreated && e.Data.StartsWith(update, StringComparison.Ordinal))
                    BeginInvoke(new Action(() => { NewVersion = e.Data.Substring(update.Length); Close(); }));
            };
            process.ErrorDataReceived += (s, e) => { if (e.Data != null) { log.WriteLine(e.Data); lastWords[process] = e.Data; } };
            process.Start();
            job.Add(process);
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            return process;
        }

        /// <summary>Waits up to 60 seconds (a first start on a slow disk, with a virus scan) for a server's proof.</summary>
        async Task WaitUntilOurs(Process process, string name, Func<Task<bool>> proof)
        {
            var clock = Stopwatch.StartNew();
            while (clock.Elapsed.TotalSeconds < 60)
            {
                if (process.HasExited)
                {
                    await Task.Delay(200);  // the last words can come after the exit
                    lastWords.TryGetValue(process, out string why);
                    throw new InvalidOperationException(name + " stopped: " + (why ?? "code " + process.ExitCode));
                }
                try { if (await proof()) return; }
                catch (HttpRequestException) { }  // it does not listen yet
                await Task.Delay(50);
            }
            throw new TimeoutException(name + " did not start in 60 seconds.");
        }

        async Task<bool> DaemonReady()
        {
            var body = Json(await http.GetStringAsync("http://127.0.0.1:" + daemonPort + "/healthz"));
            return Equals(body["desktop"], "1") && Equals(body["launch_nonce"], nonce) && Equals(body["status"], "ok");
        }

        async Task<bool> StudioReady()
        {
            var request = new HttpRequestMessage(HttpMethod.Get, Studio + "/api/studio-readiness");
            request.Headers.Add("X-Vinci-Bridge-Token", bridgeToken);
            var answer = await http.SendAsync(request);
            if (!answer.IsSuccessStatusCode) return false;
            using (var mac = new HMACSHA256(Encoding.UTF8.GetBytes(session)))
                return Equals(Json(await answer.Content.ReadAsStringAsync())["proof"], Hex(mac.ComputeHash(Encoding.UTF8.GetBytes(nonce))));
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { tray.Dispose(); job.Dispose(); http.Dispose(); }
            base.Dispose(disposing);
        }

        // MARK: smoke (scripts/windows/smoke-app.sh)

        /// <summary>Uses the app as a person does, at $0, and writes what happened to the report.</summary>
        async Task RunSmoke()
        {
            await StudioLoaded();
            var denied = await http.GetAsync(Studio + "/vinci-api/settings");  // no session cookie
            string raw = await Evaluate(SmokeScript);
            using (var picture = File.Create(Path.ChangeExtension(smokeReport, ".png")))
                await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, picture);
            var report = Json(raw);
            report["other_programs_denied"] = denied.StatusCode == HttpStatusCode.Unauthorized;
            bool ok = true;
            foreach (var value in report.Values) ok &= !Equals(value, false);
            report["ok"] = ok;
            File.WriteAllText(smokeReport, new JavaScriptSerializer().Serialize(report));
            ExitCode = ok ? 0 : 1;
            Close();
        }

        /// <summary>A script that runs while the page changes ends with "Class not registered".</summary>
        Task StudioLoaded()
        {
            var loaded = new TaskCompletionSource<bool>();
            web.CoreWebView2.NavigationCompleted += (s, e) => { if (OfStudio(web.CoreWebView2.Source)) loaded.TrySetResult(true); };
            return loaded.Task;
        }

        /// <summary>Presses each button of app-update.tsx, until the app closes.</summary>
        async Task PressUpdate()
        {
            await StudioLoaded();
            await web.CoreWebView2.ExecuteScriptAsync(
                "setInterval(() => [...document.querySelectorAll(':is(.rail, dialog[open]) .update-step')].pop()?.click(), 500); 0");
        }

        /// <summary>Runs an async script in the page and returns its string (ExecuteScriptAsync cannot wait).</summary>
        async Task<string> Evaluate(string script)
        {
            var parameters = new { expression = script, awaitPromise = true, returnByValue = true };
            string answer = await web.CoreWebView2.CallDevToolsProtocolMethodAsync(
                "Runtime.evaluate", new JavaScriptSerializer().Serialize(parameters));
            var body = Json(answer);
            if (body.ContainsKey("exceptionDetails")) throw new InvalidOperationException("smoke script: " + answer);
            return (string)((Dictionary<string, object>)body["result"])["value"];
        }

        const string SmokeScript = @"(async () => {
          const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
          const report = {};
          const call = async (path, body) => {
            const res = await fetch('/vinci-api' + path, body && { method: 'POST',
              headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            if (!res.ok) report['error ' + path] = res.status + ' ' + (await res.text()).slice(0, 300);
            return res.ok ? res.json() : {};
          };
          // Wait for the home page.
          for (let i = 0; i < 240 && !document.querySelector('.explore .grid button.card'); i++) await sleep(250);
          report.studio_loaded = !!document.querySelector('.explore .grid button.card');
          [...document.querySelectorAll('button')].find((b) => b.textContent === 'Skip for now')?.click();  // the welcome tour
          report.runs_before = (await call('/runs')).runs?.length ?? -1;
          await call('/init', { demo: true });
          const image = await call('/runs', { skill: '@tryvinci/image-generate', inputs: { prompt: 'smoke cube' } });
          report.image = !!image.outputs?.[0];
          const video = await call('/runs', { skill: '@tryvinci/video-generate', inputs: { prompt: 'smoke clip' } });
          report.video = !!video.outputs?.[0];
          const receipt = await call('/receipts/' + video.job_ids?.[0]);
          report.free = receipt.computed_cost === 0;
          await call('/olf/sample', {});
          report.shows = (await call('/olf/shows')).shows?.length === 1;
          report.paid_runs_off = (await call('/doctor')).live_spend === false;
          const player = document.createElement('video');
          player.muted = true;
          player.src = '/vinci-api/assets/' + video.outputs?.[0] + '/file';
          await player.play().catch((error) => { report.video_error = String(error); });
          await sleep(700);
          report.video_plays = player.currentTime > 0 && player.videoWidth > 0;
          return JSON.stringify(report);
        })()";

        // MARK: small helpers

        static Dictionary<string, object> Json(string text) =>
            new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Deserialize<Dictionary<string, object>>(text);

        /// <summary>The port that is asked for when it is free, else any free port.</summary>
        static int FreePort(int wanted = 0)
        {
            var listener = new TcpListener(IPAddress.Loopback, wanted) { ExclusiveAddressUse = true };
            try { listener.Start(); }
            catch (SocketException) when (wanted != 0) { return FreePort(); }
            try { return ((IPEndPoint)listener.LocalEndpoint).Port; }
            finally { listener.Stop(); }
        }

        static string Secret()
        {
            var bytes = new byte[32];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(bytes);
            return Hex(bytes);
        }

        static string Hex(byte[] bytes) => BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();

        public static string Hash(string text)
        {
            using (var sha = SHA256.Create()) return Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(text.ToLowerInvariant())));
        }
    }

    static class Extensions
    {
        public static IEnumerable<string> ToStrings(this System.Collections.ICollection keys)
        {
            foreach (object key in keys) yield return (string)key;
        }
    }

    /// <summary>A Windows job object: when the app ends, also in a crash, Windows ends every process in
    /// it and every process that those started (FFmpeg, an agent). No PID watch is necessary.</summary>
    sealed class ChildJob : IDisposable
    {
        const uint KillOnClose = 0x2000;
        const int ExtendedLimitInformation = 9;
        IntPtr handle = CreateJobObject(IntPtr.Zero, null);

        public ChildJob()
        {
            var limits = new ExtendedLimits();
            limits.Basic.LimitFlags = KillOnClose;
            if (handle == IntPtr.Zero || !SetInformationJobObject(handle, ExtendedLimitInformation, ref limits, Marshal.SizeOf(limits)))
                throw new Win32Exception();
        }

        public void Add(Process process)
        {
            if (!AssignProcessToJobObject(handle, process.Handle)) throw new Win32Exception();
        }

        public void Dispose()
        {
            if (handle != IntPtr.Zero) CloseHandle(handle);
            handle = IntPtr.Zero;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct BasicLimits
        {
            public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct ExtendedLimits
        {
            public BasicLimits Basic;
            public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern IntPtr CreateJobObject(IntPtr security, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")]
        static extern bool CloseHandle(IntPtr handle);
    }
}
