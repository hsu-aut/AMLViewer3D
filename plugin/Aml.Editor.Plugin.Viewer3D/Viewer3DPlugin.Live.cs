// Live values: the view follows the values of the open document as they change (ValueWatch).
// The values come from wherever the document is changed: the editor's attribute panel, or
// another plugin writing into the same document, such as AMLOpcUa while its live values run.

using System.Windows.Threading;
using Aml.Editor.Plugin.Viewer3D.Bridge;
using Aml.Editor.Plugin.Viewer3D.Diagnostics;
using Aml.Engine.CAEX;

namespace Aml.Editor.Plugin.Viewer3D;

public partial class Viewer3DPlugin
{
    private ValueWatch? _values;
    private CAEXDocument? _valuesOf;
    private bool _valuesSeen;

    /// <summary>The document the page was last sent and is showing or loading; values of no other are sent.</summary>
    private CAEXDocument? _shownDocument;

    /// <summary>Follows the values of <paramref name="document"/>; null stops.</summary>
    private void FollowValues(CAEXDocument? document)
    {
        if (ReferenceEquals(document, _valuesOf)) return;
        _values?.Dispose();
        _values = null;
        _valuesOf = document;
        _valuesSeen = false;
        if (document == null) return;
        PluginLog.Debug($"Following the values of document #{System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(document)}.");
        _values = new ValueWatch(document, OnValuesChanged, a => Dispatcher.BeginInvoke(DispatcherPriority.Background, a));
    }

    private void OnValuesChanged(IReadOnlyList<ValueChange> changes)
    {
        if (!_valuesSeen)
        {
            _valuesSeen = true;
            var first = changes[0];
            PluginLog.Info($"Values change in the open document ({changes.Count} at once, e.g. {first.AttributePath} of {first.ElementId} = {first.Value}); the view follows them.");
        }
        PluginLog.Debug($"{changes.Count} value(s) changed.");
        // A document the page does not show (not saved yet, its file not found) gets no values.
        if (ReferenceEquals(_shownDocument, _valuesOf)) _viewer.SendValues(changes);
    }
}
