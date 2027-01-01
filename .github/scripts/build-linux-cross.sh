#!/usr/bin/env bash
set -euxo pipefail

export DEBIAN_FRONTEND=noninteractive
APT_ARCH="${APT_ARCH:?}"
MULTIARCH="${MULTIARCH:?}"
TARGET="${TARGET:?}"
BUILD_ARGS="${BUILD_ARGS:?}"
CONFIG="${CONFIG:-src-tauri/tauri.desktop.conf.json}"

dpkg --add-architecture "$APT_ARCH"
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl git build-essential pkg-config patchelf file xdg-utils rpm libfuse2 python3
if [ "$APT_ARCH" = "armhf" ]; then
  apt-get install -y --no-install-recommends gcc-arm-linux-gnueabihf libc6-dev:armhf
else
  apt-get install -y --no-install-recommends gcc-multilib libc6-dev:i386
fi

python3 - "$APT_ARCH" <<'PY'
import os, re, subprocess, sys

arch = sys.argv[1]
top = [
    "libwebkit2gtk-4.1-dev",
    "libgtk-3-dev",
    "libayatana-appindicator3-dev",
    "librsvg2-dev",
    "libssl-dev",
    "libxdo-dev",
    "libxkbcommon-dev",
    "libxkbcommon-x11-dev",
    "libxcb1-dev",
    "libxcb-randr0-dev",
    "libxcb-shm0-dev",
    "libxcb-shape0-dev",
    "libxcb-xfixes0-dev",
    "libgbm-dev",
    "libdrm-dev",
    "libwayland-dev",
    "libdbus-1-dev",
    "libpipewire-0.3-dev",
    "libspa-0.2-dev",
]
skip = {
    "gobject-introspection",
    "build-essential",
    "pkg-config",
    "python3",
    "python3-minimal",
    "python3-mako",
    "python3-markdown",
    "libclang-dev",
}


def cache_show(name):
    for spec in (f"{name}:{arch}", name):
        out = subprocess.run(["apt-cache", "show", spec], capture_output=True, text=True).stdout
        if out.strip():
            return out
    return ""


def pkg_arch(name):
    out = cache_show(name)
    m = re.search(r"^Architecture:\s*(\S+)", out, re.M)
    return m.group(1) if m else None


def spec_for(name):
    return name if pkg_arch(name) == "all" else f"{name}:{arch}"


def deps(name):
    out = subprocess.run(["apt-cache", "depends", spec_for(name)], capture_output=True, text=True).stdout
    res = []
    for line in out.splitlines():
        m = re.match(r"\s*Depends:\s*(.+)$", line)
        if not m:
            continue
        val = m.group(1).strip()
        if val.startswith("<"):
            continue
        for part in val.split("|"):
            part = part.strip()
            if not part or part.startswith("<"):
                continue
            n = re.split(r"[\s:(]", part)[0]
            if n:
                res.append(n)
    return res


seen = set()
dev = []
runtime = set()
stack = [spec_for(p) for p in top]
while stack:
    spec = stack.pop()
    if spec in seen:
        continue
    seen.add(spec)
    base = spec.split(":")[0]
    if base in skip:
        continue
    if base.endswith("-dev") or base in ("pkg-config", "libtool"):
        dev.append(spec)
        for d in deps(base):
            if d not in skip:
                stack.append(spec_for(d))
    else:
        runtime.add(spec)

os.makedirs("/tmp/debs", exist_ok=True)
if dev:
    subprocess.check_call(["apt-get", "download"] + dev, cwd="/tmp/debs")
    for fn in sorted(os.listdir("/tmp/debs")):
        if fn.endswith(".deb"):
            subprocess.check_call(["dpkg-deb", "-x", os.path.join("/tmp/debs", fn), "/"])
if runtime:
    subprocess.check_call(["apt-get", "install", "-y", "--no-install-recommends"] + sorted(runtime))
PY

curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y --no-install-recommends nodejs

curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable
. "$HOME/.cargo/env"
rustup target add "$TARGET"

export PKG_CONFIG_ALLOW_CROSS=1
export PKG_CONFIG_LIBDIR="/usr/lib/$MULTIARCH/pkgconfig:/usr/share/pkgconfig"
export PKG_CONFIG_PATH=""
if [ "$APT_ARCH" = "armhf" ]; then
  export CARGO_TARGET_ARMV7_UNKNOWN_LINUX_GNUEABIHF_LINKER=arm-linux-gnueabihf-gcc
  export CC_armv7_unknown_linux_gnueabihf=arm-linux-gnueabihf-gcc
  export CXX_armv7_unknown_linux_gnueabihf=arm-linux-gnueabihf-g++
else
  printf '#!/usr/bin/env bash\nexec gcc -m32 "$@"\n' > /tmp/gcc-m32
  printf '#!/usr/bin/env bash\nexec g++ -m32 "$@"\n' > /tmp/g++-m32
  chmod +x /tmp/gcc-m32 /tmp/g++-m32
  export CARGO_TARGET_I686_UNKNOWN_LINUX_GNU_LINKER=/tmp/gcc-m32
  export CC_i686_unknown_linux_gnu=/tmp/gcc-m32
  export CXX_i686_unknown_linux_gnu=/tmp/g++-m32
fi

npm ci
node scripts/fetch-sing-box.mjs --targets "$TARGET"
npm run tauri -- build $BUILD_ARGS --config "$CONFIG" --ci
