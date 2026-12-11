#!/usr/bin/env bash
# Richtet die WSL2-Arbeitskopie für die Benchmarks ein (HANDOVER.md, "Client-Hosts").
# Ohne root: Node und .NET landen im Home-Verzeichnis, die Arbeitskopie unter ~/fastfirebird.
#
# Aufruf aus WSL:     bash /mnt/f/Projekte/Flowtech/fastfirebird/bench/setup/wsl.sh
# Aufruf aus Windows: wsl.exe -d Ubuntu -- bash /mnt/f/Projekte/Flowtech/fastfirebird/bench/setup/wsl.sh
#
# Versionen wie auf dem Windows-Host (HANDOVER.md, "Festlegungen").
set -euo pipefail

NODE_VERSION="${NODE_VERSION:-24.22.1}"
DOTNET_SDK="${DOTNET_SDK:-10.0.401}"
SRC_REPO="${SRC_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
WORK="$HOME/fastfirebird"

mkdir -p "$HOME/.local"

# --- Node.js (offizielles Linux-Archiv)
if [ ! -x "$HOME/.local/node/bin/node" ] || [ "$("$HOME/.local/node/bin/node" --version)" != "v$NODE_VERSION" ]; then
  echo "Node $NODE_VERSION installieren"
  tmp="$(mktemp -d)"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" -o "$tmp/node.tar.xz"
  rm -rf "$HOME/.local/node" && mkdir -p "$HOME/.local/node"
  tar -xJf "$tmp/node.tar.xz" -C "$HOME/.local/node" --strip-components=1
  rm -rf "$tmp"
fi

# --- .NET SDK (dotnet-install.sh, ohne root)
if [ ! -x "$HOME/.dotnet/dotnet" ] || ! "$HOME/.dotnet/dotnet" --list-sdks | grep -q "^$DOTNET_SDK "; then
  echo ".NET SDK $DOTNET_SDK installieren"
  curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
  bash /tmp/dotnet-install.sh --version "$DOTNET_SDK" --install-dir "$HOME/.dotnet" --no-path
fi

export PATH="$HOME/.local/node/bin:$HOME/.dotnet:$PATH" DOTNET_ROOT="$HOME/.dotnet" DOTNET_CLI_TELEMETRY_OPTOUT=1

# --- Arbeitskopie im Linux-Dateisystem (nicht unter /mnt: native Module, Dateizugriffe).
#     Gemessen wird der committete Stand des Windows-Repos; Änderungen ohne Commit fehlen hier.
#     Das Windows-Repo gehört aus Sicht von WSL einem anderen Benutzer, daher safe.directory.
git config --global --get-all safe.directory | grep -qxF "$SRC_REPO" || git config --global --add safe.directory "$SRC_REPO"
if [ ! -d "$WORK/.git" ]; then
  echo "Arbeitskopie anlegen: $WORK"
  git clone -q "$SRC_REPO" "$WORK"
fi
# Genau den Commit auschecken, auf dem das Windows-Repo steht (unabhängig vom Branch)
git -C "$WORK" fetch -q "$SRC_REPO" HEAD
git -C "$WORK" checkout -q --detach FETCH_HEAD
echo "Arbeitskopie auf $(git -C "$WORK" rev-parse --short HEAD)"
cd "$WORK"

# --- Abhängigkeiten, nur wenn sich package-lock.json geändert hat. Ohne C++-Compiler kann
#     node-firebird-native-api nicht gebaut werden; dann fehlt nur der Vergleichstreiber
#     node-firebird-driver-native (der Runner trägt ihn als n/a ein).
if command -v g++ >/dev/null && command -v make >/dev/null; then native=1; else native=0; fi
stamp="node_modules/.ffb-install"
want="$(sha256sum package-lock.json | cut -c1-16)-native$native"
if [ "$(cat "$stamp" 2>/dev/null)" != "$want" ]; then
  if [ "$native" = 1 ]; then
    npm ci --no-audit --no-fund
  else
    echo "HINWEIS: g++/make fehlen, node-firebird-driver-native wird in WSL übersprungen."
    echo "         Nachrüsten: sudo apt install -y build-essential, danach dieses Skript erneut."
    npm ci --no-audit --no-fund --ignore-scripts
  fi
  echo "$want" > "$stamp"
fi

# --- Firebird-5-Clientbibliothek für node-firebird-driver-native
node bench/setup/fbclient.ts
# libfbclient aus dem Firebird-5-Paket braucht libtommath vom System (Ubuntu: libtommath1, braucht root)
if ldd .tools/fbclient-linux-x64/plain/lib/libfbclient.so 2>/dev/null | grep -q "not found"; then
  echo "HINWEIS: libfbclient lädt nicht ($(ldd .tools/fbclient-linux-x64/plain/lib/libfbclient.so | grep 'not found' | awk '{print $1}' | tr '\n' ' ')),"
  echo "         node-firebird-driver-native wird in WSL übersprungen. Abhilfe: sudo apt install libtommath1"
fi

# --- .NET-Suite bauen (inkrementell)
dotnet build -c Release bench/dotnet -v quiet -nologo

echo "WSL-Umgebung bereit: node $(node --version), dotnet $(dotnet --version), Arbeitskopie $WORK"
