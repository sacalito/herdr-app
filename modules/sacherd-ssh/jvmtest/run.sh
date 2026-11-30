#!/usr/bin/env bash
# Starts an unprivileged sshd on 127.0.0.1:<free port> with throwaway keys, runs the JVM checks, stops it.
# Needs: JDK 21, gradle (or GRADLE=path), ssh-keygen, /usr/sbin/sshd. Nothing outside a temp dir is touched.
set -euo pipefail
cd "$(dirname "$0")"
T=$(mktemp -d); trap 'kill $(cat "$T/sshd.pid" 2>/dev/null) 2>/dev/null || true; rm -rf "$T"' EXIT
chmod 700 "$T"
ssh-keygen -q -t ed25519 -N "" -C test -f "$T/user"
ssh-keygen -q -t ed25519 -N "test-pass" -C enc -f "$T/enc"
ssh-keygen -q -t ecdsa -b 256 -N "" -C ecdsa -f "$T/ecdsa"
ssh-keygen -q -t rsa -b 3072 -N "" -C rsa -f "$T/rsa"
ssh-keygen -q -t ed25519 -N "" -f "$T/hostkey"
cat "$T/user.pub" "$T/enc.pub" "$T/ecdsa.pub" "$T/rsa.pub" > "$T/authorized_keys"; chmod 600 "$T/authorized_keys"
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
cat > "$T/sshd_config" <<CFG
Port $PORT
ListenAddress 127.0.0.1
HostKey $T/hostkey
AuthorizedKeysFile $T/authorized_keys
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
StrictModes no
PidFile $T/sshd.pid
CFG
SSHD=$(command -v sshd || echo /usr/sbin/sshd)
"$SSHD" -f "$T/sshd_config" -E "$T/sshd.log"
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$T/sshd.pid" ] && break; sleep 0.3; done
FP=$(ssh-keygen -lf "$T/hostkey.pub" | awk '{print $2}')
${GRADLE:-gradle} -q --no-daemon installDist
build/install/sacherd-ssh-jvmtest/bin/sacherd-ssh-jvmtest "$PORT" "$FP" "$T" "$(id -un)"
