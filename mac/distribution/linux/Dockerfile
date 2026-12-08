# Builder for Sac Herd's Linux packages (scripts/sacherd-deb.sh), amd64 natively and arm64 cross-compiled.
# Ubuntu 24.04 = glibc 2.39: the .deb runs on Ubuntu 24.04+ and Debian 13+. Built by .github/workflows/desktop-release.yml
# on the self-hosted Linux runner (label sacherd-linux); the runner itself needs only Docker.
FROM ubuntu:24.04
ARG RUST=1.95.0
ARG ZIG=0.16.0
ENV DEBIAN_FRONTEND=noninteractive
# arm64 libraries come from ports.ubuntu.com; the main archive stays amd64 only.
RUN dpkg --add-architecture arm64 \
 && sed -i 's/^Types: deb$/Types: deb\nArchitectures: amd64/' /etc/apt/sources.list.d/ubuntu.sources \
 && printf 'Types: deb\nURIs: http://ports.ubuntu.com/ubuntu-ports\nSuites: noble noble-updates noble-security\nComponents: main universe\nArchitectures: arm64\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n' \
      > /etc/apt/sources.list.d/ports.sources \
 && apt-get update -q \
 && apt-get install -y -q --no-install-recommends ca-certificates curl xz-utils git file binutils apt-utils gnupg pkg-config clang libclang-dev gcc g++ \
      libxcb1-dev libxkbcommon-dev libxkbcommon-x11-dev libwayland-dev libvulkan-dev libfontconfig-dev libfreetype-dev \
      gcc-aarch64-linux-gnu g++-aarch64-linux-gnu binutils-aarch64-linux-gnu libc6-dev-arm64-cross \
      libxcb1-dev:arm64 libxkbcommon-dev:arm64 libxkbcommon-x11-dev:arm64 libwayland-dev:arm64 libvulkan-dev:arm64 \
      libfontconfig-dev:arm64 libfreetype-dev:arm64 \
 && rm -rf /var/lib/apt/lists/*
ENV RUSTUP_HOME=/usr/local/rustup PATH=/usr/local/cargo/bin:/opt/zig:$PATH
RUN curl -sSf https://sh.rustup.rs | CARGO_HOME=/usr/local/cargo sh -s -- -y --no-modify-path --profile minimal \
      --default-toolchain $RUST --target aarch64-unknown-linux-gnu \
 && mkdir -p /opt/zig && curl -sSfL https://ziglang.org/download/$ZIG/zig-x86_64-linux-$ZIG.tar.xz | tar -xJ -C /opt/zig --strip-components=1 \
 && rustc --version && zig version
ENV CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
    CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc \
    CXX_aarch64_unknown_linux_gnu=aarch64-linux-gnu-g++ \
    AR_aarch64_unknown_linux_gnu=aarch64-linux-gnu-ar \
    PKG_CONFIG_ALLOW_CROSS=1 \
    PKG_CONFIG_LIBDIR_aarch64_unknown_linux_gnu=/usr/lib/aarch64-linux-gnu/pkgconfig:/usr/share/pkgconfig
