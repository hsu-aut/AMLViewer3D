// Tests for step 4 and step 5 of RECIPE.md (xUnit): the gate and the edition
// line of a plugin. Fill in the places marked "<- fill in", then run them and
// see them FAIL before you write the gate (RECIPE step 4a).

using System.Windows;
using System.Xml.Linq;
using Aml.Engine.CAEX;
using Aml.Editor.Plugin.Viewer3D;
using Xunit;

namespace Aml.Editor.Plugin.Viewer3D.Tests;

// The engine keeps a static table of documents that is not thread-safe: tests that build documents run one after the other.
[Collection("Engine")]
public class EditionGateTests
{
    // <- fill in: the plugin class (RECIPE step 1 A).
    private static Viewer3DPlugin NewPlugin() => new Viewer3DPlugin();

    // <- fill in: how a test hands the plugin a document (usually DocumentLoaded).
    private static void Open(Viewer3DPlugin plugin, CAEXDocument doc) => plugin.DocumentLoaded(doc);

    // <- fill in: one command that is on only while a document is attached
    //    (a button's IsEnabled, or the plugin's own condition for it).
    private static bool DocumentCommandOn(Viewer3DPlugin plugin) => plugin.Document != null;

    private static CAEXDocument Caex3(string standard)
    {
        var doc = CAEXDocument.New_CAEXDocument(CAEXDocument.CAEXSchema.CAEX3_0);
        var file = doc.CAEXFile.Node;
        foreach (var old in file.Elements().Where(e => e.Name.LocalName == "SuperiorStandardVersion").ToList()) old.Remove();
        file.AddFirst(new XElement(file.Name.Namespace + "SuperiorStandardVersion", standard));
        return doc;
    }

    /// <summary>Runs <paramref name="body"/> on an STA thread, as WPF controls need. Rethrows its failure.</summary>
    private static void OnSta(Action body)
    {
        Exception? failure = null;
        var thread = new Thread(() =>
        {
            try { body(); }
            catch (Exception ex) { failure = ex; }
            finally { System.Windows.Threading.Dispatcher.CurrentDispatcher.InvokeShutdown(); }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (failure != null) throw new Exception("Failed on the STA thread", failure);
    }

    [Fact]
    public void An_Edition_2_document_is_named_and_worked_with()
    {
        string text = ""; bool band = false, on = false;
        OnSta(() =>
        {
            var plugin = NewPlugin();
            Open(plugin, Caex3("AutomationML 2.10"));
            text = plugin.EditionText.Text;
            band = plugin.EditionBand.Visibility == Visibility.Visible;
            on = DocumentCommandOn(plugin);
        });

        Assert.Equal("AutomationML Edition 2 (AutomationML 2.10)", text);
        Assert.True(band);
        Assert.True(on);
    }

    [Fact]
    public void A_document_of_another_edition_is_left_alone_and_the_plugin_says_why()
    {
        string text = ""; bool band = false, on = true;
        OnSta(() =>
        {
            var plugin = NewPlugin();
            Open(plugin, Caex3("AutomationML 3.0"));
            text = plugin.EditionText.Text;
            band = plugin.EditionBand.Visibility == Visibility.Visible;
            on = DocumentCommandOn(plugin);
        });

        Assert.True(band);
        Assert.Contains("AutomationML 3.0", text);
        Assert.Contains("Edition 2", text);
        Assert.False(on);
    }

    [Fact]
    public void An_Edition_2_document_after_one_of_another_edition_is_worked_with_again()
    {
        string text = ""; bool on = false;
        OnSta(() =>
        {
            var plugin = NewPlugin();
            Open(plugin, Caex3("AutomationML 3.0"));
            Open(plugin, Caex3("AutomationML 2.1"));
            text = plugin.EditionText.Text;
            on = DocumentCommandOn(plugin);
        });

        Assert.Equal("AutomationML Edition 2 (AutomationML 2.1)", text);
        Assert.True(on);
    }

    [Fact]
    public void An_Edition_1_document_is_named_as_such()
    {
        string text = "";
        OnSta(() =>
        {
            var plugin = NewPlugin();
            Open(plugin, CAEXDocument.New_CAEXDocument(CAEXDocument.CAEXSchema.CAEX2_15));
            text = plugin.EditionText.Text;
        });

        Assert.Equal("AutomationML Edition 1 (CAEX 2.15)", text);
    }

    [Fact]
    public void Without_a_document_no_edition_is_shown()
    {
        bool band = true;
        OnSta(() =>
        {
            var plugin = NewPlugin();
            Open(plugin, Caex3("AutomationML 2.10"));
            plugin.DocumentUnLoaded();
            band = plugin.EditionBand.Visibility == Visibility.Visible;
        });

        Assert.False(band);
    }

    [Fact]
    public void A_document_of_another_edition_after_an_Edition_2_one_empties_the_view_and_says_why()
    {
        bool placeholder = false, on = true; string text = "";
        OnSta(() =>
        {
            var plugin = NewPlugin();
            Open(plugin, Caex3("AutomationML 2.10"));
            Open(plugin, Caex3("AutomationML 3.0"));
            placeholder = plugin.Placeholder.Visibility == Visibility.Visible;
            text = plugin.PlaceholderText.Text;
            on = DocumentCommandOn(plugin);
        });

        Assert.False(on);
        Assert.True(placeholder);
        Assert.Contains("AutomationML 3.0", text);
        Assert.Contains("Edition 2", text);
    }

    [Fact]
    public void An_Edition_1_document_is_still_worked_with()
    {
        bool on = false;
        OnSta(() =>
        {
            var plugin = NewPlugin();
            Open(plugin, CAEXDocument.New_CAEXDocument(CAEXDocument.CAEXSchema.CAEX2_15));
            on = DocumentCommandOn(plugin);
        });

        Assert.True(on);
    }
}
