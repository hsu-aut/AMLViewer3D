// Hosts the AML 3D Viewer plugin in a window of its own and drives it like the editor:
// hands over a document, waits for the page to show it, selects in both directions,
// and writes pictures of the page and a report. Exit code 0 when every check passed.
//
//   dotnet run --project plugin/Aml.Editor.Plugin.Viewer3D.Probe -- <file.aml|.amlx> [output folder]

using System.Text.Json;
using System.Windows;
using System.Windows.Threading;
using Aml.Editor.Plugin.Contracts;
using Aml.Editor.Plugin.Viewer3D;
using Aml.Engine.CAEX;
using Aml.Engine.CAEX.Extensions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

internal static class Program
{
    private static readonly List<string> Report = new();
    private static int _failures;

    /// <summary>Where WebView2 looks for its runtime; a folder that does not exist makes it fail to start.</summary>
    private const string NoRuntime = "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";
    private static string? _runtimeBefore;

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length < 1)
        {
            Console.Error.WriteLine("usage: probe <file.aml|.amlx> [output folder]");
            return 2;
        }
        var file = Path.GetFullPath(args[0]);
        var output = Path.GetFullPath(args.Length > 1 ? args[1] : "probe-output");
        Directory.CreateDirectory(output);

        // Step 0: the first start of WebView2 fails, as on a computer without its runtime.
        _runtimeBefore = Environment.GetEnvironmentVariable(NoRuntime);
        Environment.SetEnvironmentVariable(NoRuntime, Path.Combine(output, "no-webview2-runtime-here"));

        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var plugin = new Viewer3DPlugin();
        var window = new Window { Title = "AML 3D Viewer probe", Width = 1400, Height = 850, Content = plugin };
        window.Show();

        app.Dispatcher.InvokeAsync(async () =>
        {
            try
            {
                await Run(plugin, file, output);
            }
            catch (Exception ex)
            {
                Fail("probe crashed: " + ex);
            }
            finally
            {
                File.WriteAllLines(Path.Combine(output, "report.txt"), Report);
                app.Shutdown(_failures == 0 ? 0 : 1);
            }
        });
        return app.Run();
    }

    private static void Pass(string text) => Line("ok    " + text);

    private static void Fail(string text)
    {
        Line("FAIL  " + text);
        _failures++;
    }

    /// <summary>Written at once, so that a probe that hangs shows how far it got.</summary>
    private static void Line(string text)
    {
        Report.Add(text);
        Console.WriteLine(text);
        Console.Out.Flush();
    }

    private static void Check(bool ok, string text)
    {
        if (ok) Pass(text); else Fail(text);
    }

    private static async Task Run(Viewer3DPlugin plugin, string file, string output)
    {
        // 0. WebView2 cannot start (Main pointed it at a runtime folder that does not exist):
        //    the panel says so and offers to try again; with the runtime back it starts.
        var failed = await Until(() => plugin.Broken != null, TimeSpan.FromSeconds(30));
        Check(failed && plugin.RetryButton.Visibility == Visibility.Visible && plugin.PlaceholderText.Text.Contains("could not start"),
            "when WebView2 cannot start the panel says so and offers to try again");
        CaptureWpf(plugin, Path.Combine(output, "0-no-webview2.png"));
        Environment.SetEnvironmentVariable(NoRuntime, _runtimeBefore);
        await plugin.RestartViewer();

        // 1. The page boots in the plugin's WebView2.
        var ready = await Until(() => plugin.Viewer?.IsReady == true, TimeSpan.FromSeconds(60));
        Check(ready, "the page announced itself (ready)");
        if (!ready) return;

        // The probe is built in the plugin's configuration: F12 opens the developer tools
        // in a Debug build only.
#if DEBUG
        const bool debugBuild = true;
#else
        const bool debugBuild = false;
#endif
        Check(FindWebView(plugin)?.CoreWebView2?.Settings.AreDevToolsEnabled == debugBuild,
            debugBuild ? "the developer tools are on (Debug build)" : "the developer tools are off (Release build)");

        // 2. The editor hands over a document.
        var document = file.EndsWith(".amlx", StringComparison.OrdinalIgnoreCase)
            ? LoadContainer(file)
            : CAEXDocument.LoadFromFile(file);
        plugin.FilePathOverride = file;
        var t0 = DateTime.Now;
        plugin.DocumentLoaded(document);

        var shown = await Until(async () => await Eval(plugin, "window.cell ? 1 : 0") == "1", TimeSpan.FromMinutes(5));
        Check(shown, $"the document is shown ({(DateTime.Now - t0).TotalSeconds:0.0} s)");
        if (!shown)
        {
            Line("      page says: " + await Eval(plugin, "document.getElementById('loading-text')?.textContent"));
            return;
        }
        await Task.Delay(1500);
        var status = Unquote(await Eval(plugin, "document.getElementById('status').textContent"));
        Line("      page status: " + status);
        Check(status.Contains("no problems"), "the page reports no problems");
        Check(Unquote(await Eval(plugin, "document.body.classList.contains('embedded') ? 'yes' : 'no'")) == "yes", "the page hides its own tree inside the editor");
        // The 3D view must fill most of the page. A layout that squeezes it to nothing
        // still passes every other check here (picking works on a zero-width canvas).
        var size = Unquote(await Eval(plugin, "(() => { const c = document.getElementById('view'); return JSON.stringify([c.clientWidth, c.clientHeight, innerWidth, innerHeight]); })()"));
        var dims = JsonSerializer.Deserialize<int[]>(size) ?? new int[4];
        Check(dims[0] > dims[2] / 2 && dims[1] > dims[3] / 2, $"the 3D view fills the page ({dims[0]} x {dims[1]} of {dims[2]} x {dims[3]})");
        await Capture(plugin, Path.Combine(output, "1-shown.png"));

        // 3. A click in 3D selects the element in the editor. (The editor applies it without
        //    reporting it back, so there is no echo to test.)
        SelectionEventArgs? fromPage = null;
        plugin.Selected += (_, e) => fromPage = e;
        // Clicks from the middle of the view outwards until one hits a part (a click on
        // empty space changes nothing inside the editor).
        var at = Unquote(await Eval(plugin, """
            (() => {
              const c = document.getElementById('view'), r = c.getBoundingClientRect();
              const points = [];
              for (let j = 1; j < 24; j++) for (let i = 1; i < 40; i++) points.push([i / 40, j / 24]);
              points.sort((a, b) => Math.hypot(a[0] - 0.5, a[1] - 0.5) - Math.hypot(b[0] - 0.5, b[1] - 0.5));
              for (const [x, y] of points) {
                const at = { clientX: r.left + r.width * x, clientY: r.top + r.height * y, bubbles: true, pointerId: 1 };
                c.dispatchEvent(new PointerEvent('pointerdown', at));
                c.dispatchEvent(new PointerEvent('pointerup', at));
                if (document.querySelector('#details h2')) return `${x.toFixed(2)}, ${y.toFixed(2)}`;
              }
              return 'nowhere';
            })()
            """));
        var picked = await Until(() => fromPage != null, TimeSpan.FromSeconds(10));
        Line("      clicked at " + at);
        var pickedElement = fromPage?.SelectedElement as InternalElementType;
        Check(picked && pickedElement != null, $"a click in 3D selects an element in the editor ({pickedElement?.Name ?? "none"})");
        Check(fromPage is ExtendedSelectionEventArgs { Select: true, Expand: true }, "the editor is asked to select and expand it");
        var shownName = await Shown(plugin);
        Check(pickedElement != null && shownName == pickedElement.Name, $"the page shows the same element ({shownName})");
        await Capture(plugin, Path.Combine(output, "2-picked.png"));

        // A click on empty space leaves the selection alone, here and in the editor.
        var before = fromPage;
        await Click(plugin, 0.01, 0.01);
        await Task.Delay(500);
        Check(ReferenceEquals(before, fromPage) && await Shown(plugin) == shownName, "a click on empty space keeps the selection");

        // 4. A selection in the editor's tree marks the part in 3D, also through an interface.
        var target = document.CAEXFile.InstanceHierarchy.SelectMany(ih => ih.Descendants<InternalElementType>())
            .FirstOrDefault(ie => ie.Name != pickedElement?.Name && ie.ExternalInterface.Any(i => (i.RefBaseClassPath ?? "").EndsWith("COLLADAInterface")));
        if (target != null)
        {
            plugin.ChangeSelectedObject(target.ExternalInterface.First());
            var marked = await Until(async () => await Shown(plugin) == target.Name, TimeSpan.FromSeconds(10));
            Check(marked, $"selecting '{target.Name}' (through one of its interfaces) in the editor marks it in 3D");
            Check(fromPage == before, "a selection from the editor is not sent back to it");
            await Capture(plugin, Path.Combine(output, "3-selected-in-editor.png"));

            // The trees of external libraries report selections too, with objects of other documents.
            var library = CAEXDocument.New_CAEXDocument();
            var foreign = library.CAEXFile.InstanceHierarchy.Append("Library").InternalElement.Append("Somewhere else");
            plugin.ChangeSelectedObject(foreign);
            await Task.Delay(500);
            Check(await Shown(plugin) == target.Name && fromPage == before, "a selection in another document's tree is ignored");
        }

        // 5. The editor's dark theme (MahApps) reaches the page when the view is shown again.
        plugin.Resources["MahApps.Brushes.ThemeBackground"] = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0x25, 0x25, 0x25));
        plugin.Resources["MahApps.Brushes.ThemeForeground"] = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Colors.White);
        plugin.Visibility = Visibility.Collapsed;
        plugin.Visibility = Visibility.Visible;
        var dark = await Until(async () => Unquote(await Eval(plugin, "document.documentElement.dataset.theme ?? ''")) == "dark", TimeSpan.FromSeconds(10));
        Check(dark, "the editor's dark theme reaches the page");
        await Task.Delay(500);
        await Capture(plugin, Path.Combine(output, "4-dark.png"));

        // 6. Reload shows the document again; what the editor selects meanwhile is shown after loading.
        var loads = 0;
        plugin.Viewer!.Loaded += (_, _, _) => loads++;
        var during = document.CAEXFile.InstanceHierarchy.SelectMany(ih => ih.Descendants<InternalElementType>())
            .FirstOrDefault(ie => ie.Name != target?.Name && ie.ExternalInterface.Any(i => (i.RefBaseClassPath ?? "").EndsWith("COLLADAInterface")));
        t0 = DateTime.Now;
        plugin.Attach(document);
        await Task.Delay(200);
        if (during != null) plugin.ChangeSelectedObject(during);
        var again = await Until(() => loads == 1, TimeSpan.FromMinutes(5));
        var single = DateTime.Now - t0;
        Check(again, $"the document can be shown again ({single.TotalSeconds:0.0} s)");
        if (during != null)
            Check(await Until(async () => await Shown(plugin) == during.Name, TimeSpan.FromSeconds(5)), $"'{during.Name}', selected in the editor while loading, is marked after loading");

        // 7. Reload pressed three times in a row: the page finishes one load, not three.
        loads = 0;
        t0 = DateTime.Now;
        for (var i = 0; i < 3; i++)
        {
            plugin.Attach(document);
            await Task.Delay(700);
        }
        var burst = await Until(() => loads >= 1, TimeSpan.FromMinutes(5));
        var took = DateTime.Now - t0;
        await Task.Delay(3000);
        if (single > TimeSpan.FromSeconds(2))
        {
            Check(burst && loads == 1, $"three quick reloads end in one load ({loads} reported, {took.TotalSeconds:0.0} s; one load took {single.TotalSeconds:0.0} s)");
            Check(took < single * 2 + TimeSpan.FromSeconds(3), "and take about as long as one");
        }
        else Line($"      three quick reloads not checked: one load takes only {single.TotalSeconds:0.0} s ({loads} reported)");

        // 7b. Live values: a value named like a joint, changed in the document (as the editor or
        //     AMLOpcUa change it), moves the joint, and its slider names the value.
        var jointInfo = Unquote(await Eval(plugin, "(() => { const free = j => !(window.live?.sources ?? []).some(s => s.joint === j); const ok = j => (j.min === null || j.max === null || j.min < j.max) && free(j); " +
            "const m = window.cell.mechanisms.find(m => m.joints.some(ok)); if (!m) return ''; const j = m.joints.find(ok); " +
            "return JSON.stringify([m.element.id, j.name, j.min, j.max]); })()"));
        if (jointInfo.Length > 0 && JsonSerializer.Deserialize<JsonElement[]>(jointInfo) is { } info
            && document.FindByID(info[0].GetString()!, true, null) is InternalElementType owner)
        {
            var jointName = info[1].GetString()!;
            double? low = info[2].ValueKind == JsonValueKind.Number ? info[2].GetDouble() : null;
            double? high = info[3].ValueKind == JsonValueKind.Number ? info[3].GetDouble() : null;
            var wanted = low is { } l && high is { } h ? Math.Round(l + (h - l) * 0.3, 3) : 10;
            var value = owner.InternalElement.Append(jointName);
            value.Attribute.Append("Value").Value = "0";
            // Its Motion element announces motions (target;durationMs;startMs), checked below.
            var motion = value.InternalElement.Append("Motion");
            motion.Attribute.Append("Value").Value = "";
            loads = 0;
            plugin.Attach(document);
            await Until(() => loads == 1, TimeSpan.FromMinutes(5));
            value.Attribute["Value"]!.Value = wanted.ToString(System.Globalization.CultureInfo.InvariantCulture);
            var name = JsonSerializer.Serialize(jointName);
            var jointNow = $"(() => {{ const j = window.cell.mechanisms.flatMap(m => m.joints).find(j => j.name === {name} && j.mechanism.element.id === {JsonSerializer.Serialize(owner.ID)}); return j ? j.value : null; }})()";
            var moved = await Until(async () => double.TryParse(await Eval(plugin, jointNow), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var v) && Math.Abs(v - wanted) < 1e-6, TimeSpan.FromSeconds(10));
            Check(moved, $"a value named like the joint '{jointName}' of {owner.Name}, changed in the document, moves the joint to {wanted}");
            plugin.ChangeSelectedObject(owner);
            var tagged = await Until(async () => Unquote(await Eval(plugin,
                $"[...document.querySelectorAll('.joint .source')].some(s => s.textContent.includes({name})) ? 'yes' : 'no'")) == "yes", TimeSpan.FromSeconds(5));
            Check(tagged, "its slider names the value it follows");
            Check(Unquote(await Eval(plugin, "document.getElementById('live-status')?.textContent ?? ''")).Contains("follow"), "the status line says that joints follow values");
            // The editor's panel is narrow (about 885 DIP by default, less when the user drags
            // it): the live part is the part that changes, so it stays whole; the counts give way.
            var window = Window.GetWindow(plugin);
            var width = window.Width;
            foreach (var narrow in new[] { 900.0, 700.0 })
            {
                window.Width = narrow;
                await Task.Delay(800);
                var whole = Unquote(await Eval(plugin, "(() => { const f = document.querySelector('footer').getBoundingClientRect(); " +
                    "const l = document.getElementById('live-status'); const r = l.getBoundingClientRect(); " +
                    // The text's own width, not scrollWidth: that is rounded, and a text a fraction of a
                    // pixel too wide for its box already ends in "…" (seen in the editor).
                    "const t = document.createRange(); t.selectNodeContents(l); const w = t.getBoundingClientRect().width; " +
                    "return r.width > 0 && r.right <= f.right + 0.5 && w <= r.width + 0.01 ? 'yes' : 'no'; })()"));
                Check(whole == "yes", $"in a window {narrow} DIP wide the live part of the status line is shown whole");
            }
            window.Width = width;
            await Task.Delay(500);
            await Capture(plugin, Path.Combine(output, "4b-live.png"));
            // 7c. A Motion moves the joint over its duration: halfway after half of it, at the target at the end.
            var goal = low is { } l2 && high is { } h2 ? Math.Round(l2 + (h2 - l2) * 0.7, 3) : 40;
            var start = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            motion.Attribute["Value"]!.Value = FormattableString.Invariant($"{goal};1000;{start}");
            await Task.Delay(500);
            double.TryParse(await Eval(plugin, jointNow), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var mid);
            var share = (mid - wanted) / (goal - wanted);
            Check(share > 0.25 && share < 0.75, FormattableString.Invariant($"a Motion to {goal} over 1 s has the joint {share:P0} of the way after 0.5 s"));
            var arrived = await Until(async () => double.TryParse(await Eval(plugin, jointNow), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var v) && Math.Abs(v - goal) < 0.01, TimeSpan.FromSeconds(3));
            Check(arrived, "and at its target after it");
            // A Motion text the viewer cannot read is named in the live part of the status line.
            motion.Attribute["Value"]!.Value = "90,5;1000";
            var named = await Until(async () => Unquote(await Eval(plugin, "document.getElementById('live-status')?.textContent ?? ''")).Contains("value problem"), TimeSpan.FromSeconds(5));
            Check(named, "a Motion that cannot be read is named in the status line");
            value.Node.Remove();
            loads = 0;
            plugin.Attach(document);
            await Until(() => loads == 1, TimeSpan.FromMinutes(5));
        }
        else Line("      live values not checked: no movable joint");

        // 7d. Free parts: an element with geometry gets a Pose, a Motion below it and a Visible;
        //     the part stands on the Pose, hides, runs its path, and a Pose that does not read is
        //     named. (Template swaps are covered by the unit tests: these files have no spare node.)
        var partInfo = Unquote(await Eval(plugin, "(() => { const e = [...window.cell.elements.values()].find(e => e.instance && !e.mapped && e.el.parent && !window.cell.mechanisms.some(m => m.entry === e)); " +
            "return e ? JSON.stringify([e.el.id, e.group.position.x, e.group.position.y, e.group.position.z]) : ''; })()"));
        if (partInfo.Length > 0 && JsonSerializer.Deserialize<JsonElement[]>(partInfo) is { } pi
            && document.FindByID(pi[0].GetString()!, true, null) is InternalElementType partElement)
        {
            var (px, py, pz) = (pi[1].GetDouble(), pi[2].GetDouble(), pi[3].GetDouble());
            var poseElement = partElement.InternalElement.Append("Pose");
            poseElement.Attribute.Append("Value").Value = "";
            var pathElement = poseElement.InternalElement.Append("Motion");
            pathElement.Attribute.Append("Value").Value = "";
            var visibleElement = partElement.InternalElement.Append("Visible");
            visibleElement.Attribute.Append("Value").Value = "";
            loads = 0;
            plugin.Attach(document);
            await Until(() => loads == 1, TimeSpan.FromMinutes(5));
            var partId = JsonSerializer.Serialize(partElement.ID);
            var partX = $"(() => {{ const g = window.cell.elements.get({partId}).group; return Math.abs(g.position.y - {py.ToString(System.Globalization.CultureInfo.InvariantCulture)}) < 1e-6 && Math.abs(g.position.z - {pz.ToString(System.Globalization.CultureInfo.InvariantCulture)}) < 1e-6 ? g.position.x : null; }})()";
            double PartX(string text) => double.TryParse(text, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var v) ? v : double.NaN;
            poseElement.Attribute["Value"]!.Value = FormattableString.Invariant($"{px + 0.5};{py};{pz};0;0;0");
            var placed = await Until(async () => Math.Abs(PartX(await Eval(plugin, partX)) - (px + 0.5)) < 1e-6, TimeSpan.FromSeconds(10));
            Check(placed, $"a Pose written into the document puts {partElement.Name} 0.5 m further along x");
            Check(Unquote(await Eval(plugin, "document.getElementById('live-status')?.textContent ?? ''")).Contains("part"), "the status line says that parts follow values");
            visibleElement.Attribute["Value"]!.Value = "false";
            var hidden = await Until(async () => Unquote(await Eval(plugin, $"window.cell.elements.get({partId}).group.visible ? 'shown' : 'hidden'")) == "hidden", TimeSpan.FromSeconds(5));
            Check(hidden, "Visible false hides it");
            visibleElement.Attribute["Value"]!.Value = "true";
            var pathStart = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            pathElement.Attribute["Value"]!.Value = FormattableString.Invariant($"{pathStart};1000;{px + 0.5},{py},{pz},0,0,0;{px + 1.5},{py},{pz},0,0,0");
            await Task.Delay(500);
            var partShare = PartX(await Eval(plugin, partX)) - (px + 0.5);
            Check(partShare > 0.25 && partShare < 0.75, FormattableString.Invariant($"a path of 1 m over 1 s has the part {partShare:P0} of the way after 0.5 s"));
            var partArrived = await Until(async () => Math.Abs(PartX(await Eval(plugin, partX)) - (px + 1.5)) < 1e-6, TimeSpan.FromSeconds(3));
            Check(partArrived, "and at its end after it");
            poseElement.Attribute["Value"]!.Value = "1,5;0;0;0;0;0";
            var poseNamed = await Until(async () => Unquote(await Eval(plugin, "document.getElementById('live-status')?.textContent ?? ''")).Contains("value problem"), TimeSpan.FromSeconds(5));
            Check(poseNamed, "a Pose that cannot be read is named in the status line");
            await Capture(plugin, Path.Combine(output, "4d-parts.png"));
            poseElement.Node.Remove();
            visibleElement.Node.Remove();
            loads = 0;
            plugin.Attach(document);
            await Until(() => loads == 1, TimeSpan.FromMinutes(5));
        }
        else Line("      free parts not checked: no element with its own geometry");

        // 8. The page cannot be navigated away from the viewer.
        await Eval(plugin, "location.href = 'https://example.com/'; 1");
        await Task.Delay(1500);
        Check(Unquote(await Eval(plugin, "location.host")) == Aml.Editor.Plugin.Viewer3D.Bridge.ViewerView.ViewerHost && plugin.Viewer.IsReady,
            "a link out of the page is blocked and the viewer stays");

        // 8b. The browser process ends (killed here; a crash or a driver update does the same):
        //     the panel says so with "Try again", which brings the view back with the document.
        var browserProcess = FindWebView(plugin)?.CoreWebView2?.BrowserProcessId;
        if (browserProcess is uint pid)
        {
            System.Diagnostics.Process.GetProcessById((int)pid).Kill();
            var broke = await Until(() => plugin.Broken != null, TimeSpan.FromSeconds(20));
            Check(broke && plugin.RetryButton.Visibility == Visibility.Visible && plugin.Placeholder.Visibility == Visibility.Visible,
                "when the browser process ends the panel says so and offers to try again");
            CaptureWpf(plugin, Path.Combine(output, "4c-browser-ended.png"));
            await plugin.RestartViewer();
            var back = await Until(async () => plugin.Viewer.IsReady && await Eval(plugin, "window.cell ? 1 : 0") == "1", TimeSpan.FromMinutes(5));
            Check(back && plugin.Broken == null && plugin.Browser.Visibility == Visibility.Visible, "\"Try again\" starts the view again and shows the document");
        }
        else Fail("the WebView2 browser process is not known");

        // 9. The editor closes the document: the page empties and the placeholder shows.
        plugin.DocumentUnLoaded();
        var cleared = await Until(async () => await Eval(plugin, "window.cell ? 1 : 0") == "0", TimeSpan.FromSeconds(10));
        Check(cleared && plugin.Placeholder.Visibility == Visibility.Visible && plugin.Browser.Visibility != Visibility.Visible,
            "closing the document empties the page and shows the placeholder");
        // CapturePreview does not return while the view is hidden; the placeholder is WPF anyway.
        CaptureWpf(plugin, Path.Combine(output, "5-closed.png"));
        plugin.DocumentLoaded(document);
        var reopened = await Until(async () => await Eval(plugin, "window.cell ? 1 : 0") == "1", TimeSpan.FromMinutes(2));
        Check(reopened && plugin.Browser.Visibility == Visibility.Visible, "a document opened after that is shown");
        if (!reopened)
            Line($"      ready: {plugin.Viewer.IsReady}, page: {await Eval(plugin, "location.href + ' | ' + document.getElementById('loading-text')?.textContent")}, status: {plugin.StatusLabel.Text}");
    }

    /// <summary>A click at a point of the 3D view, given as a fraction of its width and height.</summary>
    private static Task<string> Click(Viewer3DPlugin plugin, double x, double y) =>
        Eval(plugin, $$"""
            (() => {
              const c = document.getElementById('view'), r = c.getBoundingClientRect();
              const at = { clientX: r.left + r.width * {{x.ToString(System.Globalization.CultureInfo.InvariantCulture)}}, clientY: r.top + r.height * {{y.ToString(System.Globalization.CultureInfo.InvariantCulture)}}, bubbles: true, pointerId: 1 };
              c.dispatchEvent(new PointerEvent('pointerdown', at));
              c.dispatchEvent(new PointerEvent('pointerup', at));
              return 1;
            })()
            """);

    /// <summary>The name of the element the page shows as selected.</summary>
    private static async Task<string> Shown(Viewer3DPlugin plugin) =>
        Unquote(await Eval(plugin, "document.querySelector('#details h2')?.textContent ?? ''"));

    private static CAEXDocument LoadContainer(string path)
    {
        using var container = new Aml.Engine.AmlObjects.AutomationMLContainer(path, FileMode.Open, FileAccess.Read);
        using var stream = container.RootDocumentStream();
        return CAEXDocument.LoadFromStream(stream);
    }

    private static async Task<string> Eval(Viewer3DPlugin plugin, string script) =>
        plugin.Viewer == null ? "null" : await plugin.Viewer.EvaluateAsync(script);

    private static string Unquote(string json) =>
        json.StartsWith('"') ? JsonSerializer.Deserialize<string>(json) ?? "" : json;

    private static async Task<bool> Until(Func<bool> condition, TimeSpan timeout) =>
        await Until(() => Task.FromResult(condition()), timeout);

    private static async Task<bool> Until(Func<Task<bool>> condition, TimeSpan timeout)
    {
        var end = DateTime.Now + timeout;
        while (DateTime.Now < end)
        {
            if (await condition()) return true;
            await Task.Delay(250);
        }
        return false;
    }

    /// <summary>A picture of the page. RenderTargetBitmap does not see WebView2 content; CapturePreview does.</summary>
    private static async Task Capture(Viewer3DPlugin plugin, string path)
    {
        var view = FindWebView(plugin);
        if (view?.CoreWebView2 == null) return;
        await using var file = File.Create(path);
        await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
        Line("      picture: " + path);
    }

    private static void CaptureWpf(FrameworkElement element, string path)
    {
        var bitmap = new System.Windows.Media.Imaging.RenderTargetBitmap((int)element.ActualWidth, (int)element.ActualHeight, 96, 96, System.Windows.Media.PixelFormats.Pbgra32);
        bitmap.Render(element);
        var encoder = new System.Windows.Media.Imaging.PngBitmapEncoder();
        encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(bitmap));
        using var file = File.Create(path);
        encoder.Save(file);
        Line("      picture: " + path);
    }

    private static WebView2? FindWebView(DependencyObject root)
    {
        if (root is WebView2 view) return view;
        foreach (var child in LogicalTreeHelper.GetChildren(root).OfType<DependencyObject>())
            if (FindWebView(child) is { } found) return found;
        return null;
    }
}
