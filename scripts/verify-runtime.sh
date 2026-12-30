#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
api=backend/DealerSync.Api/bin/Debug/net10.0/DealerSync.Api
if [[ ! -f "$api.runtimeconfig.json" || ! -f "$api.deps.json" ]]; then
    echo 'Build DealerSync in Debug from the repository root before checking its runtime.' >&2
    exit 1
fi

probe=$(mktemp -d)
trap 'rm -rf -- "$probe"' EXIT
if ! dotnet build scripts/verify-runtime.cs --output "$probe" --verbosity quiet >/dev/null 2>&1; then
    echo 'The runtime verifier could not build. Check that the SDK selected by global.json is available.' >&2
    exit 1
fi

# Start only the probe, under the API's framework and dependency resolution settings.
if ! dotnet exec --runtimeconfig "$api.runtimeconfig.json" --depsfile "$api.deps.json" \
    "$probe/verify-runtime.dll" 2> "$probe/host-errors"; then
    echo 'DealerSync requires both .NET 10 shared frameworks at 10.0.16 or later. Check the active dotnet host and runtime overrides.' >&2
    exit 1
fi
