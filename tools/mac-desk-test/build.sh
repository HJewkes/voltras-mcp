#!/bin/bash
# Builds the Mac desk test (VW-1283): two copies of "Voltras Test", build 1 and build 2.
#
#   ./build.sh                    no Apple account needed
#   ./build.sh --sign "<name>"    sign with an identity from: security find-identity -v -p codesigning
#
# It makes files only in the "out" folder beside it. When a step fails it prints one block to send
# back. It has to run on the Mac's own bash, which is version 3.2.

set -u
cd "$(dirname "$0")" || exit 1
here="$(pwd -P)"
out="$here/out"
log="$out/build.log"
identity="-"
step="Reading the options"

# Everything needed to see what went wrong, between two lines that are easy to select.
fail() {
  echo
  echo "===== SEND EVERYTHING BELOW THIS LINE ====="
  echo "Step:  $step"
  echo "Error: $1"
  echo "macOS: $(sw_vers -productVersion 2>&1) on $(uname -m)"
  echo "Tools: $(xcode-select -p 2>&1)"
  echo "Node:  ${node:-not found} ${node_version:-}"
  if [ -n "${log_started:-}" ]; then tail -n 30 "$log"; fi
  echo "===== SEND EVERYTHING ABOVE THIS LINE ====="
  exit 1
}

run() {
  "$@" >>"$log" 2>&1 || fail "$(basename "$1") stopped with code $?"
}

if [ "${1:-}" = "--sign" ] && [ -n "${2:-}" ]; then
  identity="$2"
elif [ $# -gt 0 ]; then
  fail "Use ./build.sh, or ./build.sh --sign \"<name>\"."
fi

step="Checking this computer"
[ "$(uname -s)" = "Darwin" ] || fail "This runs only on a Mac."
# First, because without the tools swiftc is a stand-in that opens an install window.
xcode-select -p >/dev/null 2>&1 ||
  fail "Apple's command line tools are not installed. Run: xcode-select --install"
for tool in swiftc codesign plutil; do
  command -v "$tool" >/dev/null 2>&1 ||
    fail "$tool is missing. Install Apple's command line tools: xcode-select --install"
done
command -v node >/dev/null 2>&1 || fail "Node is not installed, or this Terminal cannot find it."
# The program itself, not a version manager's stand-in: that needs the shell's settings.
node="$(node -p process.execPath)" || fail "Node is there but does not run."
node_version="$("$node" --version)"
"$node" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' ||
  fail "Node 22.13 or later is needed."

step="Making the output folder"
rm -rf "$out" && mkdir -p "$out/tmp" && : >"$log" || fail "The folder $out could not be made."
log_started=1
export TMPDIR="$out/tmp"

step="Building the app"
run swiftc -parse-as-library -swift-version 5 -module-cache-path "$out/tmp/modules" \
  -o "$out/tmp/VoltrasTest" VoltrasTest.swift

for build in 1 2; do
  step="Putting build $build together"
  app="$out/build $build/Voltras Test.app"
  run mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  run cp "$out/tmp/VoltrasTest" "$app/Contents/MacOS/VoltrasTest"
  run cp scan.mjs "$app/Contents/Resources/scan.mjs"
  printf '%s' "$node" >"$app/Contents/Resources/node-path" || fail "node-path could not be saved."
  sed "s/BUILD_NUMBER/$build/" Info.plist >"$app/Contents/Info.plist" ||
    fail "Info.plist could not be saved."
  run plutil -lint "$app/Contents/Info.plist"

  step="Finding the Voltras packages"
  "$node" "$app/Contents/Resources/scan.mjs" --check >>"$log" 2>&1 ||
    fail "The Voltras packages are not installed. In the main folder run: npm ci --ignore-scripts"

  step="Signing build $build"
  run codesign --force --timestamp=none --sign "$identity" "$app"
  run codesign --verify --strict "$app"
done
rm -rf "$out/tmp"

echo "Done. Both copies are in this folder:"
echo "  $out"
echo "Open them from Finder, not from Terminal. To show the folder: open \"$out\""
