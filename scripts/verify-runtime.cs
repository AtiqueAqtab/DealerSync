using System;
using System.IO;
using System.Linq;

var minimum = new Version(10, 0, 16);
// The .NET host supplies the deps files for the frameworks it resolved in this process.
var depsFiles = (AppContext.GetData("APP_CONTEXT_DEPS_FILES") as string ?? "").Split(';');
var passed = true;
foreach (var framework in new[] { "Microsoft.NETCore.App", "Microsoft.AspNetCore.App" })
{
    var matches = depsFiles.Where(path =>
    {
        var directory = Path.GetDirectoryName(path);
        return Path.GetFileName(path) == framework + ".deps.json" &&
            Path.GetFileName(Path.GetDirectoryName(directory)) == framework;
    }).ToArray();
    var selected = matches.Length == 1 ? Path.GetFileName(Path.GetDirectoryName(matches[0])) : null;

    if (selected is null || !Version.TryParse(selected, out var version) ||
        version.Major != minimum.Major || version.Minor != minimum.Minor ||
        version.Build < minimum.Build || version.Revision != -1)
    {
        Console.WriteLine($"{framework} must resolve to a stable {minimum} or later .NET 10 patch.");
        passed = false;
        continue;
    }

    Console.WriteLine($"{framework} selected {version}.");
}

return passed ? 0 : 1;
