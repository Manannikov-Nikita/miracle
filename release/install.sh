#!/bin/sh
set -eu
VERSION='__VERSION__'
REPOSITORY='__REPOSITORY__'
# curl | sh still has terminal output. Avoid escape sequences and moving
# progress meters if either stream is captured by a script or a log.
accent='' error='' reset='' meter=--silent
if [ -t 1 ] && [ -t 2 ] && [ -z "${CI:-}" ] && [ "${TERM:-}" != dumb ] && [ -z "${NO_COLOR+x}" ]; then
 accent=$(printf '\033[38;2;161;201;185m')
 error=$(printf '\033[31;1m')
 reset=$(printf '\033[0m')
 meter=--progress-bar
fi
step() { printf '  %s%s/4%s  %s\n' "$accent" "$1" "$reset" "$2" >&2; }
fail() { printf '%sMiracle installation failed%s  %s\n' "$error" "$reset" "$*" >&2; exit 1; }
case "$VERSION" in
 *-beta.*) [ "$#" -eq 1 ] && [ "$1" = "--beta" ] || fail 'Beta installation requires exactly one --beta flag.';;
 *) [ "$#" -eq 0 ] || fail 'This stable installer takes no flags. Use the versioned beta installer with --beta.';;
esac
case "$(uname -s)" in
 Darwin) os=darwin; platform=macOS; default_root="$HOME/Library/Application Support/Miracle";;
 Linux) os=linux; platform=Linux; default_root="${XDG_DATA_HOME:-$HOME/.local/share}/miracle"; ldd --version 2>&1 | head -1 | grep -qiE 'glibc|GNU libc|GNU C Library' || fail 'Miracle requires GNU/Linux with glibc. musl/Alpine is unsupported.';;
 *) fail 'Unsupported operating system. On Windows, run this installer inside WSL2.';;
esac
case "$(uname -m)" in arm64|aarch64) arch=arm64;; x86_64|amd64) arch=x64;; *) fail 'Supported architectures: arm64 and x64.';; esac
[ "$os-$arch" != "darwin-x64" ] || fail 'Miracle for macOS requires Apple Silicon (arm64).'
root=${MIRACLE_INSTALL_ROOT:-$default_root}
bin=${MIRACLE_BIN_DIR:-$HOME/.local/bin}
asset="miracle-$VERSION-$os-$arch.tar.gz"
temporary=$(mktemp -d "${TMPDIR:-/tmp}/miracle-install.XXXXXXXX") || fail 'Could not create a temporary directory. Check TMPDIR and available space.'
trap 'rm -rf "$temporary"' EXIT HUP INT TERM
download() {
 name=$1
 destination=$2
 if ! status=$(curl "$meter" --show-error --fail --location --retry 3 --proto '=https' --proto-redir '=https' --write-out '%{http_code}' -o "$destination" "$base/$name"); then
  case "$status" in
   403|429)
    printf 'Release download failed for %s (HTTP %s).\n' "$name" "$status" >&2
    fail "Check network or proxy access to GitHub release assets and retry later. For offline installation, download install.sh, $asset and $asset.sha256 from https://github.com/$REPOSITORY/releases/tag/v$VERSION and run the installer with MIRACLE_ARCHIVE set to the downloaded archive path.";;
   *) fail "Release download failed for $name. Check the connection and retry.";;
  esac
 fi
}
if [ -n "${MIRACLE_ARCHIVE:-}" ]; then
 step 1 "Reading local archive for Miracle $VERSION · $platform $arch"
 cp "$MIRACLE_ARCHIVE" "$temporary/$asset" || fail 'Could not read manual archive.'
 cp "${MIRACLE_CHECKSUM_FILE:-$MIRACLE_ARCHIVE.sha256}" "$temporary/checksum" || fail 'Manual archive requires its .sha256 file.'
else
 base="https://github.com/$REPOSITORY/releases/download/v$VERSION"
 step 1 "Downloading Miracle $VERSION · $platform $arch"
 download "$asset" "$temporary/$asset"
 meter=--silent
 download "$asset.sha256" "$temporary/checksum"
fi
step 2 'Verifying SHA-256'
expected=$(awk 'NR==1 {print $1}' "$temporary/checksum")
case "$expected" in *[!a-fA-F0-9]*|'') fail 'Invalid release checksum.';; esac
[ "${#expected}" -eq 64 ] || fail 'Invalid release checksum.'
if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$temporary/$asset" | awk '{print $1}'); else actual=$(shasum -a 256 "$temporary/$asset" | awk '{print $1}'); fi
[ "$expected" = "$actual" ] || fail 'Release checksum mismatch; existing installation is unchanged.'
step 3 'Checking and extracting the archive'
# Reject traversal and link entries before extraction. Release payloads contain regular files/directories only.
tar -tzf "$temporary/$asset" > "$temporary/entries" || fail 'Release archive is invalid.'
awk -v top="miracle-$VERSION-$os-$arch" 'BEGIN{bad=0} /^\// || /(^|\/)\.\.($|\/)/ {bad=1} {if ($0!=top && index($0,top "/")!=1) bad=1} END{exit bad}' "$temporary/entries" || fail 'Unsafe release archive paths.'
tar -tvzf "$temporary/$asset" | awk 'substr($0,1,1)!="-" && substr($0,1,1)!="d" {bad=1} END{exit bad}' || fail 'Release archive contains unsupported links.'
tar -xzf "$temporary/$asset" -C "$temporary" || fail 'Release extraction failed; existing installation is unchanged.'
payload="$temporary/miracle-$VERSION-$os-$arch"
step 4 'Validating the app and installing the launcher'
"$payload/runtime/bin/node" "$payload/install.mjs" "$payload" "$root" "$bin" "$@"
