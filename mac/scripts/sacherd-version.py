#!/usr/bin/env python3
"""Pick and stamp the version of a Sac Herd for Mac release (CI: .github/workflows/desktop-release.yml).

    sacherd-version.py update <live version or "">   the next version: live + 1 patch (or mac/Cargo.toml's, when it
                                                      was raised by hand above the live one)
    sacherd-version.py dmg <live version>             the live version again (a DMG of what is published)

Writes the version into Cargo.toml + Cargo.lock (herdr-app's own entry) and makes sure CHANGELOG.md starts with its
section ("What's new" shows it, and a test checks that the top section is the build's version):
- a "## [Unreleased]" section on top is renamed to the version;
- an existing section for the version is kept;
- otherwise one is written: update = the subjects of the commits under mac/ since the last mac/v* tag,
  dmg = the published changelog.md of that version from the feed (FEED env), else "Improvements.".
Nothing is committed: the repo keeps whatever version it has; tags mac/v<version> record the releases.
Prints the version. Run from mac/.
"""
import datetime, json, re, subprocess, sys, urllib.request

mode, live = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "").strip()


def key(v):
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)", v or "")
    return tuple(int(x) for x in m.groups()) if m else (0, 0, 0)


toml = open("Cargo.toml").read()
base = re.search(r'^\[package\]\nname = "herdr-app"\nversion = "([^"]+)"', toml, re.M).group(1)
if mode == "dmg":
    if not live:
        sys.exit("DMG mode needs the live version (nothing is published yet)")
    version = live
elif not live or key(base) > key(live):
    version = base
else:
    a, b, c = key(live)
    version = f"{a}.{b}.{c + 1}"

toml = re.sub(r'(\[package\]\nname = "herdr-app"\nversion = )"[^"]+"', rf'\1"{version}"', toml, count=1)
open("Cargo.toml", "w").write(toml)
lock = open("Cargo.lock").read()
lock, n = re.subn(r'(name = "herdr-app"\nversion = )"[^"]+"', rf'\1"{version}"', lock, count=1)
if n != 1:
    sys.exit("herdr-app not found in Cargo.lock")
open("Cargo.lock", "w").write(lock)

log = open("CHANGELOG.md").read()
today = datetime.date.today().isoformat()
if re.search(r"^## \[Unreleased\]", log, re.M):
    log = re.sub(r"^## \[Unreleased\].*$", f"## [{version}] - {today}", log, count=1, flags=re.M)
elif not re.search(rf"^## \[{re.escape(version)}\]", log, re.M):
    items = []
    if mode == "dmg":
        try:
            feed = __import__("os").environ.get("FEED", "https://sacherd.sacal.dev/mac")
            text = urllib.request.urlopen(f"{feed}/app/{version}/changelog.md", timeout=20).read().decode()
            items = [l for l in text.splitlines() if not l.startswith("# ")]
        except Exception:
            items = []
        body = "\n".join(items).strip() or "### Changed\n- Improvements."
    else:
        try:
            last = subprocess.run(["git", "describe", "--tags", "--match", "mac/v*", "--abbrev=0"],
                                  capture_output=True, text=True, check=True).stdout.strip()
            rng = [f"{last}..HEAD"]
        except subprocess.CalledProcessError:
            rng = ["-20"]
        subjects = subprocess.run(["git", "log", "--no-merges", "--format=%s", *rng, "--", "."],
                                  capture_output=True, text=True).stdout.splitlines()
        for s in subjects:
            s = re.sub(r"^mac( \d+\.\d+\.\d+)?:\s*", "", s).strip()
            if not s or s.startswith(("mac release ci", "claude.md", "changelog")):
                continue
            items.append(f"- {s[:1].upper()}{s[1:]}")
        body = "### Changed\n" + ("\n".join(items) if items else "- Improvements.")
    first = re.search(r"^## \[", log, re.M)
    at = first.start() if first else len(log)
    log = log[:at] + f"## [{version}] - {today}\n\n{body}\n\n" + log[at:]
open("CHANGELOG.md", "w").write(log)
print(version)
