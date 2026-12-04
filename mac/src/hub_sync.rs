//! Sac Herd: the host's machine list drives this Mac's own core.
//!
//! `~/.config/sacherd/hub.env` names a host whose herdr-core keeps the machine
//! list the phone app and herdr-web use (`sacherd-hub-core <args>` runs
//! `herdr-core <args>` there over ssh). When the app runs on this computer's own
//! core, every machine of that list is added to it directly, same target and
//! name, once at start and in the background. Settings > Machines does the same
//! when it opens and shows what failed. Nothing is ever written on the host
//! here, and nothing is removed from this computer.

use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

/// The shim: the copy inside the app (`Sac Herd.app/Contents/Resources`, updated
/// with the app), else the one the installer put in `~/.local/bin`.
pub fn shim() -> Option<PathBuf> {
    // Looked for once: Settings asks on every redraw.
    static SHIM: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    SHIM.get_or_init(|| {
        let bundled = std::env::current_exe().ok().and_then(|exe| Some(exe.canonicalize().unwrap_or(exe).parent()?.parent()?.join("Resources/sacherd-hub-core")));
        shim_in(bundled.as_deref(), &crate::mods::home())
    })
    .clone()
}

fn shim_in(bundled: Option<&Path>, home: &Path) -> Option<PathBuf> {
    bundled.map(Path::to_path_buf).into_iter().chain([home.join(".local/bin/sacherd-hub-core")]).find(|p| p.is_file())
}

/// stdout of `command` if it ends well within `limit`; otherwise what went wrong.
fn output(mut command: Command, limit: Duration) -> Result<String, String> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let read = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut text = String::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_string(&mut text);
            }
            text
        })
    };
    let out = read(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = read(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let end = Instant::now() + limit;
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if Instant::now() >= end => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("no answer in time".into());
            }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if status.success() { Ok(out) } else { Err(if err.trim().is_empty() { out } else { err }.trim().to_owned()) }
}

/// `(name, target)` of every lasting machine a `machine ls --json` answer lists.
fn machines(json: &str) -> Result<Vec<(String, String)>, String> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let list = value.get("machines").and_then(|m| m.as_array()).ok_or("no machines in the answer")?;
    Ok(list
        .iter()
        .filter(|m| m["temporary"] != true && m["via"] != true)
        .filter_map(|m| Some((m["name"].as_str()?.to_owned(), m["target"].as_str()?.to_owned())))
        .collect())
}

/// Machines the person removed from this computer on purpose (Settings writes `hub-machines.json`).
fn skipped(notes: Option<&str>) -> Vec<String> {
    let value: serde_json::Value = notes.and_then(|t| serde_json::from_str(t).ok()).unwrap_or_default();
    value["skip_here"].as_array().into_iter().flatten().filter_map(|n| n.as_str().map(str::to_owned)).collect()
}

/// `ssh` asked once to remember a host it has never seen (`accept-new`: a key
/// that changed is still refused). `machine add` takes no ssh options, and
/// nobody is there to answer a prompt.
fn accept_host_key(target: &str, limit: Duration) {
    if target.is_empty() || target.starts_with('-') || target.contains(char::is_whitespace) {
        return;
    }
    let (host, port) = match target.rsplit_once(':') {
        Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => (host, Some(port)),
        _ => (target, None),
    };
    let mut ssh = crate::spawn::command("ssh");
    ssh.args(["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=10"]);
    if let Some(port) = port {
        ssh.args(["-p", port]);
    }
    ssh.args(["--", host, "true"]);
    let _ = output(ssh, limit);
}

/// Adds to `core` each machine of the host's list it doesn't have (by name or
/// target) and that isn't in `skip`: one try each (two when `accept` first has
/// to learn a new host key). Returns what was tried.
fn follow(shim: &Path, core: impl Fn() -> Command, accept: impl Fn(&str), skip: &[String], limit: Duration) -> Result<Vec<(String, Result<(), String>)>, String> {
    let mut host = Command::new(shim);
    host.args(["machine", "ls", "--json"]);
    let host = machines(&output(host, limit)?)?;
    let mut ls = core();
    ls.args(["machine", "ls", "--json"]);
    let here = machines(&output(ls, limit)?)?;
    let mut tried = Vec::new();
    for (name, target) in host {
        if skip.contains(&name) || here.iter().any(|(n, t)| *n == name || *t == target) {
            continue;
        }
        let add = || {
            let mut add = core();
            add.args(["machine", "add", &target, "--name", &name, "--json"]);
            output(add, limit * 3).map(|_| ())
        };
        let mut result = add();
        if result.as_ref().is_err_and(|e| e.to_lowercase().contains("host key verification failed")) {
            accept(&target);
            result = add();
        }
        tried.push((name, result));
    }
    Ok(tried)
}

/// True when hub.env names a host.
fn names_host(env: Option<&str>) -> bool {
    env.into_iter().flat_map(str::lines).any(|l| l.trim().trim_start_matches("export ").strip_prefix("SACHERD_HUB=").is_some_and(|v| !v.trim().trim_matches(['"', '\'']).is_empty()))
}

/// Once, at start, in the background. Does nothing when the app's core is the
/// host's own (hub mode), in WSL, or without a host.
pub fn start() {
    if crate::core_bin::hub().is_some() || crate::wsl::active().is_some() {
        return;
    }
    let Some(shim) = shim() else { return };
    let home = crate::mods::home();
    let env = std::env::var_os("SACHERD_HUB_ENV").map(PathBuf::from).unwrap_or_else(|| home.join(".config/sacherd/hub.env"));
    if !names_host(std::fs::read_to_string(env).ok().as_deref()) {
        return;
    }
    let skip = skipped(std::fs::read_to_string(crate::mods::app_dir().join("hub-machines.json")).ok().as_deref());
    std::thread::spawn(move || match follow(&shim, crate::core_bin::command, |target| accept_host_key(target, Duration::from_secs(20)), &skip, Duration::from_secs(20)) {
        Ok(tried) => {
            for (name, result) in tried {
                match result {
                    Ok(()) => tracing::info!("host machine `{name}` added to this computer"),
                    Err(e) => tracing::warn!("host machine `{name}` is not reachable from this computer: {e}"),
                }
            }
        }
        Err(e) => tracing::warn!("couldn't follow the host's machine list: {e}"),
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_keep_lasting_ssh_machines_and_skips_are_read() {
        let json = r#"{"machines":[{"name":"a","target":"user@host-a","temporary":false,"via":false},{"name":"t","target":"x","temporary":true},{"name":"v","target":"cmd","via":true},{"target":"nameless"}]}"#;
        assert_eq!(machines(json).unwrap(), [("a".to_owned(), "user@host-a".to_owned())]);
        assert!(machines("{}").is_err() && machines("not json").is_err());
        assert_eq!(skipped(Some(r#"{"from_host":["a"],"skip_here":["b",3,"c"]}"#)), ["b", "c"]);
        assert!(skipped(None).is_empty() && skipped(Some("broken")).is_empty());
        assert!(names_host(Some("SACHERD_HUB=user@host\n")) && names_host(Some("export SACHERD_HUB='box'\n")));
        assert!(!names_host(None) && !names_host(Some("SACHERD_HUB=\nSACHERD_HUB_KEY=~/.ssh/key\n")));
    }

    #[cfg(unix)]
    #[test]
    fn the_host_list_is_added_here_once_and_never_written_on_the_host() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("sacherd-hub-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("app/Contents/Resources")).unwrap();
        std::fs::create_dir_all(root.join("home/.local/bin")).unwrap();
        let script = |name: &str, body: &str| {
            let p = root.join(name);
            std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            p
        };
        // The host lists four machines; anything but `machine ls` asked of it is recorded.
        let host = script("shim", &format!(
            r#"echo "$*" >> {0}/host.log
[ "$*" = "machine ls --json" ] || exit 9
echo '{{"machines":[{{"name":"one","target":"user@one"}},{{"name":"two","target":"user@two"}},{{"name":"renamed","target":"user@three"}},{{"name":"gone","target":"user@gone"}},{{"name":"lost","target":"user@lost"}},{{"name":"fresh","target":"user@fresh:2222"}}]}}'"#,
            root.display()
        ));
        // This computer has `one`, and `three` under its own name; `lost` can't be reached.
        let core = script("core", &format!(
            r#"echo "$*" >> {0}/core.log
case "$*" in
  "machine ls --json") echo '{{"machines":[{{"name":"one","target":"user@one"}},{{"name":"three","target":"user@three"}},{{"name":"mine","target":"user@mine"}}]}}' ;;
  "machine add user@fresh:2222 "*) [ -f {0}/accepted ] || {{ echo '{{"error":{{"kind":"unreachable","message":"cannot reach user@fresh:2222: Host key verification failed."}}}}'; exit 1; }}; echo '{{"ok":true}}' ;;
  "machine add user@lost "*) echo '{{"error":{{"kind":"auth_failed","message":"Permission denied (publickey)"}}}}'; exit 1 ;;
  "machine add "*) echo '{{"ok":true}}' ;;
  *) exit 9 ;;
esac"#,
            root.display()
        ));
        // A new host key: asked of ssh once (here: a file), then the add is tried again.
        let accepted = std::cell::RefCell::new(Vec::new());
        let accept = |target: &str| {
            accepted.borrow_mut().push(target.to_owned());
            std::fs::write(root.join("accepted"), "").unwrap();
        };
        let tried = follow(&host, || Command::new(&core), accept, &["gone".to_owned()], Duration::from_secs(10)).unwrap();
        assert_eq!(*accepted.borrow(), ["user@fresh:2222"]);
        assert_eq!(tried.len(), 3, "{tried:?}");
        assert_eq!(tried[2], ("fresh".to_owned(), Ok(())));
        assert_eq!(tried[0], ("two".to_owned(), Ok(())));
        assert_eq!(tried[1].0, "lost");
        assert!(tried[1].1.as_ref().unwrap_err().contains("Permission denied"), "{tried:?}");
        assert_eq!(std::fs::read_to_string(root.join("host.log")).unwrap(), "machine ls --json\n", "the host's list is only read");
        assert_eq!(
            std::fs::read_to_string(root.join("core.log")).unwrap(),
            "machine ls --json\nmachine add user@two --name two --json\nmachine add user@lost --name lost --json\nmachine add user@fresh:2222 --name fresh --json\nmachine add user@fresh:2222 --name fresh --json\n"
        );
        // A host that doesn't answer in time, or answers nonsense, changes nothing here.
        let slow = script("slow", "sleep 5");
        std::fs::remove_file(root.join("core.log")).unwrap();
        assert_eq!(follow(&slow, || Command::new(&core), |_| (), &[], Duration::from_millis(200)).unwrap_err(), "no answer in time");
        assert!(follow(&script("down", "echo 'ssh: connect to host: timed out' >&2; exit 255"), || Command::new(&core), |_| (), &[], Duration::from_secs(10)).unwrap_err().contains("timed out"));
        assert!(!root.join("core.log").exists());

        // The shim: the app's own copy first, then the installer's.
        let bundled = root.join("app/Contents/Resources/sacherd-hub-core");
        let installed = root.join("home/.local/bin/sacherd-hub-core");
        assert_eq!(shim_in(Some(&bundled), &root.join("home")), None);
        std::fs::write(&installed, "#!/bin/sh\n").unwrap();
        assert_eq!(shim_in(Some(&bundled), &root.join("home")), Some(installed.clone()));
        std::fs::write(&bundled, "#!/bin/sh\n").unwrap();
        assert_eq!(shim_in(Some(&bundled), &root.join("home")), Some(bundled));
        assert_eq!(shim_in(None, &root.join("home")), Some(installed));
        std::fs::remove_dir_all(root).unwrap();
    }
}
