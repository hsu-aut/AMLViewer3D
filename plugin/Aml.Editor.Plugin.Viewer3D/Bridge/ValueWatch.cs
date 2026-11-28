// The values of the open document as they change: the editor's attribute panel, or another
// plugin that writes into the same document (AMLOpcUa writes the plant's values while its
// live values run), changes an attribute's <Value>. The plugins share no code and no channel;
// they share the document the editor hands both of them. This listens to its XML and reports
// each attribute whose value changed, with the element it belongs to.
//
// Names are compared without their namespace: CAEX 3.0 has one, CAEX 2.15 none.
//
// A server sends many values at once; they are gathered and reported together on the next
// turn of the caller's queue (`later`), the newest value per attribute.

using System.Xml.Linq;
using Aml.Engine.CAEX;

namespace Aml.Editor.Plugin.Viewer3D.Bridge;

/// <summary>An attribute's value now: the ID of its element, its path below the element ("Value", "Limits/High"), the value.</summary>
internal sealed record ValueChange(string ElementId, string AttributePath, string? Value);

internal sealed class ValueWatch : IDisposable
{
    private readonly XDocument? _xml;
    private readonly Action<IReadOnlyList<ValueChange>> _changed;
    private readonly Action<Action> _later;
    private readonly Dictionary<XElement, XElement> _pending = new();
    private bool _queued;
    private bool _disposed;

    /// <param name="changed">Hears each batch, on the caller's queue.</param>
    /// <param name="later">Runs an action after the current changes, such as the dispatcher's BeginInvoke.</param>
    public ValueWatch(CAEXDocument document, Action<IReadOnlyList<ValueChange>> changed, Action<Action> later)
    {
        _changed = changed;
        _later = later;
        _xml = document.CAEXFile?.Node?.Document;
        if (_xml != null) _xml.Changed += OnChanged;
    }

    private static bool Is(XElement? e, string name) => e?.Name.LocalName == name;

    private void OnChanged(object? sender, XObjectChangeEventArgs e)
    {
        if (_disposed) return;
        // A value is the text of an Attribute's <Value>: its text changed, or a text or the <Value> itself was added.
        var node = sender as XObject;
        var element = node as XElement ?? node?.Parent;
        if (element == null) return;
        if (Is(element, "Value")) element = element.Parent;
        else if (node is XElement) return;
        if (!Is(element, "Attribute")) return;
        if (element!.Ancestors().FirstOrDefault(a => Is(a, "InternalElement")) is not { } owner) return;
        _pending[element] = owner;
        if (_queued) return;
        _queued = true;
        _later(Flush);
    }

    private void Flush()
    {
        _queued = false;
        if (_disposed || _pending.Count == 0) return;
        var batch = _pending.Select(p => new ValueChange(
            (string?)p.Value.Attribute("ID") ?? "",
            // The attributes from the element down to this one: an element never lies inside an attribute.
            string.Join("/", p.Key.AncestorsAndSelf().TakeWhile(a => Is(a, "Attribute")).Reverse().Select(a => (string?)a.Attribute("Name") ?? "")),
            p.Key.Elements().FirstOrDefault(v => Is(v, "Value")) is { } v ? v.Value : null)).ToList();
        _pending.Clear();
        _changed(batch);
    }

    public void Dispose()
    {
        _disposed = true;
        if (_xml != null) _xml.Changed -= OnChanged;
    }
}
