using System.Collections.Concurrent;
using Microsoft.Extensions.Logging;

namespace DealerSync.Tests.Logging;

public sealed class LogCapture : ILoggerProvider, ISupportExternalScope
{
    private IExternalScopeProvider _scopes = new LoggerExternalScopeProvider();
    public ConcurrentQueue<Entry> Entries { get; } = new();
    public void SetScopeProvider(IExternalScopeProvider scopeProvider) => _scopes = scopeProvider;
    public ILogger CreateLogger(string categoryName) => new CaptureLogger(this, categoryName);
    public void Dispose() { }

    public sealed record Entry(string Category, LogLevel Level, EventId Event, string Message,
        Dictionary<string, object?> Fields, object[] Scopes, Exception? Exception);

    private sealed class CaptureLogger(LogCapture capture, string category) : ILogger
    {
        public bool IsEnabled(LogLevel logLevel) => true;
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => capture._scopes.Push(state);
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            var fields = state is IEnumerable<KeyValuePair<string, object?>> pairs
                ? pairs.ToDictionary(pair => pair.Key, pair => pair.Value) : new Dictionary<string, object?>();
            var scopes = new List<object>();
            capture._scopes.ForEachScope((scope, list) => list.Add(
                scope is IEnumerable<KeyValuePair<string, object?>> values
                    ? values.ToDictionary(pair => pair.Key, pair => pair.Value) : scope?.ToString() ?? ""), scopes);
            capture.Entries.Enqueue(new Entry(category, level, id, formatter(state, exception), fields, scopes.ToArray(), exception));
        }
    }
}
