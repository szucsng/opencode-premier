#!/usr/bin/env bash
# Install the OpenCode panel for Premiere Pro (macOS).
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/com.opencode.premiere"
CSXS_VERSION="${CSXS_VERSION:-12}"

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$SRC/index.html" "$SRC/style.css" "$SRC/js" "$SRC/jsx" "$SRC/CSXS" "$DEST/"

defaults write com.adobe.CSXS."$CSXS_VERSION" PlayerDebugMode 1 2>/dev/null || true

echo "Installed to: $DEST"
echo "PlayerDebugMode enabled for CSXS.$CSXS_VERSION"
echo "Restart Premiere Pro, then open Window > Extensions > OpenCode"
