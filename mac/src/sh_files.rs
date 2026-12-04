//! Sac Herd: what the files pane (`mods/sh-files`) needs beyond `exec`: the same calls on this
//! Mac, on a machine, or on the core's own computer when that core is a hub's, with bytes kept
//! exact (uploads, downloads, saving a text file).
//!
//! `where`: `{ on: "machine" }` = that machine through herdr-core; `{ core: true }` = the computer
//! the core runs on (a hub's "This computer"); neither = this Mac, directly.
use herdr_shell::{HostArguments, HostError, HostModule, HostObject, HostValue};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

/// One piece of a transfer: under the core's 8 MiB exec output, base64 included.
pub const PIECE: u64 = 4 * 1024 * 1024;
/// The largest text the pane opens (the editor's own limit, as `readTextFile`).
pub const TEXT_LIMIT: u64 = crate::mod_files::LIMIT;
const LIMIT: Duration = Duration::from_secs(30);
const SLOW: Duration = Duration::from_secs(180);
const MAX: Duration = Duration::from_secs(600);

#[derive(Clone, Debug, PartialEq)]
enum Place {
    Here,
    Core,
    Machine(String),
}

fn place(v: Option<&HostValue>) -> Place {
    match v.and_then(|o| o.get("on")).and_then(HostValue::as_str) {
        Some(m) if !m.is_empty() => Place::Machine(m.to_owned()),
        _ if v.and_then(|o| o.get("core")).and_then(HostValue::as_bool) == Some(true) => Place::Core,
        _ => Place::Here,
    }
}

type Output = (i32, Vec<u8>, Vec<u8>);

/// `hc exec --json [--on m] [-i] -- argv`: the arguments.
fn core_args(machine: Option<&str>, argv: &[String], stdin: bool, limit: Duration) -> Vec<String> {
    let mut args: Vec<String> = vec!["exec".into(), "--json".into()];
    if let Some(m) = machine {
        args.extend(["--on".into(), m.into()]);
    }
    args.extend(["--timeout".into(), limit.as_secs().max(1).to_string()]);
    if stdin {
        args.push("-i".into());
    }
    args.push("--".into());
    args.extend(argv.iter().cloned());
    args
}

/// What `hc exec --json` printed: the program's exit code and exact output.
fn core_reply(stdout: &[u8], stderr: &[u8], what: &str) -> Result<Output, String> {
    use base64::Engine;
    let v: serde_json::Value = serde_json::from_slice(stdout.trim_ascii())
        .or_else(|_| serde_json::from_slice(stderr.trim_ascii()))
        .map_err(|_| {
            let said = String::from_utf8_lossy(stderr);
            if said.trim().is_empty() { "herdr-core did not answer".to_owned() } else { said.trim().to_owned() }
        })?;
    if let Some(e) = v.get("error") {
        return Err(e.get("message").and_then(serde_json::Value::as_str).unwrap_or("hc exec failed").to_owned());
    }
    if v.get("timed_out").and_then(serde_json::Value::as_bool) == Some(true) {
        return Err(format!("{what} took too long and was stopped"));
    }
    if v.get("truncated").and_then(serde_json::Value::as_bool) == Some(true) {
        return Err(format!("{what} printed more than herdr-core passes on"));
    }
    let bytes = |k: &str| base64::engine::general_purpose::STANDARD.decode(v.get(k).and_then(serde_json::Value::as_str).unwrap_or_default()).map_err(|e| e.to_string());
    Ok((v.get("code").and_then(serde_json::Value::as_i64).map_or(-1, |c| c as i32), bytes("stdout")?, bytes("stderr")?))
}

/// Runs a program to its end with exact bytes in and out, stopped at `limit`.
fn spawn(program: &Path, args: &[String], input: Option<Vec<u8>>, limit: Duration) -> Result<Output, String> {
    let mut cmd = crate::spawn::detached_command(program);
    cmd.args(args).current_dir(crate::mods::home());
    let mut child = cmd
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot run {}: {e}", program.display()))?;
    let feed = input.map(|bytes| {
        let mut stdin = child.stdin.take().unwrap();
        std::thread::spawn(move || {
            let _ = stdin.write_all(&bytes);
        })
    });
    let drain = |mut r: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = r.read_to_end(&mut buf);
            buf
        })
    };
    let out = drain(Box::new(child.stdout.take().unwrap()));
    let err = drain(Box::new(child.stderr.take().unwrap()));
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if start.elapsed() > limit => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("no answer after {} s", limit.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(e) => return Err(e.to_string()),
        }
    };
    if let Some(feed) = feed {
        let _ = feed.join();
    }
    Ok((status.code().unwrap_or(-1), out.join().unwrap_or_default(), err.join().unwrap_or_default()))
}

/// Runs `argv` in `place`, feeding it `input`.
fn run(place: &Place, argv: &[String], input: Option<Vec<u8>>, limit: Duration) -> Result<Output, String> {
    let program = argv.first().ok_or("nothing to run")?;
    match place {
        Place::Here => spawn(Path::new(program), &argv[1..], input, limit),
        Place::Core | Place::Machine(_) => {
            let machine = match place {
                Place::Machine(m) => Some(m.as_str()),
                _ => None,
            };
            let args = core_args(machine, argv, input.is_some(), limit);
            let (_, out, err) = spawn(&crate::core_bin::path(), &args, input, limit + Duration::from_secs(10))?;
            core_reply(&out, &err, program)
        }
    }
}

fn sh(place: &Place, script: &str, args: &[&str], input: Option<Vec<u8>>, limit: Duration) -> Result<Output, String> {
    let mut argv: Vec<String> = vec!["sh".into(), "-c".into(), script.into(), "sh-files".into()];
    argv.extend(args.iter().map(|a| (*a).to_owned()));
    run(place, &argv, input, limit)
}

fn failed(what: &str, (code, _, err): &Output) -> String {
    let said = String::from_utf8_lossy(err);
    if said.trim().is_empty() { format!("{what}: exit {code}") } else { said.trim().to_owned() }
}

/// What a path holds, for the viewer.
#[derive(Debug, PartialEq)]
enum Text {
    Missing,
    Folder,
    /// Over `TEXT_LIMIT`.
    Large(u64),
    /// A NUL byte, or not UTF-8: saving it as text would change it.
    Binary(u64),
    Text(String),
}

fn classify(bytes: Vec<u8>) -> Text {
    let size = bytes.len() as u64;
    if bytes.contains(&0) {
        return Text::Binary(size);
    }
    String::from_utf8(bytes).map_or(Text::Binary(size), Text::Text)
}

/// `d`, `m`, or the size on a line of its own followed by the bytes when they fit.
const READ: &str = r#"if [ -d "$1" ]; then echo d; elif [ ! -e "$1" ]; then echo m; else s=$(wc -c < "$1") || exit 1; s=$(echo $s); echo "$s"; if [ "$s" -le "$2" ]; then cat < "$1" || exit 1; fi; fi"#;

fn parse_read(out: &[u8]) -> Result<Text, String> {
    let end = out.iter().position(|b| *b == b'\n').ok_or("unexpected answer while reading the file")?;
    match &out[..end] {
        b"d" => Ok(Text::Folder),
        b"m" => Ok(Text::Missing),
        head => {
            let size: u64 = std::str::from_utf8(head).ok().and_then(|s| s.trim().parse().ok()).ok_or("unexpected answer while reading the file")?;
            if size > TEXT_LIMIT {
                return Ok(Text::Large(size));
            }
            Ok(classify(out[end + 1..].to_vec()))
        }
    }
}

fn read(place: &Place, path: &str) -> Result<Text, String> {
    if *place == Place::Here {
        let meta = match std::fs::metadata(path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Text::Missing),
            Err(e) => return Err(e.to_string()),
        };
        if meta.is_dir() {
            return Ok(Text::Folder);
        }
        if !meta.is_file() {
            return Err("Not a regular file".into());
        }
        if meta.len() > TEXT_LIMIT {
            return Ok(Text::Large(meta.len()));
        }
        return std::fs::read(path).map(classify).map_err(|e| e.to_string());
    }
    let r = sh(place, READ, &[path, &TEXT_LIMIT.to_string()], None, LIMIT)?;
    if r.0 != 0 {
        return Err(failed("cannot read the file", &r));
    }
    parse_read(&r.1)
}

const STALE: &str = "The file changed on disk since you opened it. Your edits are still here.";

/// Saves `text` over the file only if it still holds `expected`. Its mode, owner and links stay.
fn save(place: &Place, path: &str, text: &str, expected: &str) -> Result<(), String> {
    if text.len() as u64 > TEXT_LIMIT {
        return Err("Text file exceeds 1 MiB".into());
    }
    if *place == Place::Here {
        return crate::mod_files::write(Path::new(path), text, Some(expected)).map_err(|e| if e.contains("changed") { STALE.to_owned() } else { e });
    }
    match read(place, path)? {
        Text::Text(now) if now == expected => {}
        Text::Missing => return Err("The file is gone. Your edits are still here.".into()),
        _ => return Err(STALE.into()),
    }
    // Whole on that machine first: a connection lost mid-way leaves the file as it was.
    let script = r#"t=$(mktemp) || exit 1; cat > "$t" && cat "$t" > "$1"; s=$?; rm -f "$t"; exit $s"#;
    let r = sh(place, script, &[path], Some(text.as_bytes().to_vec()), SLOW)?;
    if r.0 != 0 {
        return Err(failed("cannot save the file", &r));
    }
    Ok(())
}

/// Piece `index` of a file there, appended to `dest` on this Mac (piece 0 starts it). The bytes moved.
fn fetch(place: &Place, path: &str, dest: &str, index: u64) -> Result<u64, String> {
    let argv: Vec<String> = vec!["dd".into(), format!("if={path}"), format!("bs={PIECE}"), format!("skip={index}"), "count=1".into()];
    let r = run(place, &argv, None, SLOW)?;
    if r.0 != 0 {
        return Err(failed("cannot read the file", &r));
    }
    let mut options = std::fs::OpenOptions::new();
    if index == 0 { options.write(true).create(true).truncate(true) } else { options.append(true) };
    options.open(dest).and_then(|mut f| f.write_all(&r.1)).map_err(|e| format!("{dest}: {e}"))?;
    Ok(r.1.len() as u64)
}

fn piece(src: &str, index: u64) -> Result<Vec<u8>, String> {
    let mut file = std::fs::File::open(src).map_err(|e| format!("{src}: {e}"))?;
    file.seek(SeekFrom::Start(index * PIECE)).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(PIECE).read_to_end(&mut bytes).map_err(|e| format!("{src}: {e}"))?;
    Ok(bytes)
}

/// Piece `index` of a file on this Mac, written to `path` there (piece 0 replaces it, the rest
/// are appended). The bytes moved: fewer than `PIECE` means that was the last one.
fn send(place: &Place, src: &str, path: &str, index: u64) -> Result<u64, String> {
    let bytes = piece(src, index)?;
    let sent = bytes.len() as u64;
    if sent == 0 && index > 0 {
        return Ok(0);
    }
    let script = r#"if [ "$2" = 0 ]; then cat > "$1"; else cat >> "$1"; fi"#;
    let r = sh(place, script, &[path, &index.to_string()], Some(bytes), SLOW)?;
    if r.0 != 0 {
        return Err(failed("cannot write the file", &r));
    }
    Ok(sent)
}

fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static, done: impl FnOnce(T) -> HostValue + Send + 'static) -> impl std::future::Future<Output = Result<HostValue, HostError>> + Send {
    let (tx, rx) = async_channel::bounded(1);
    std::thread::spawn(move || {
        let _ = tx.send_blocking(work());
    });
    async move { rx.recv().await.map_err(|_| HostError::new("the file call was lost"))?.map(done).map_err(HostError::new) }
}

fn limit(options: Option<&HostValue>) -> Duration {
    match options.and_then(|o| o.get("timeout")).and_then(HostValue::as_number) {
        Some(ms) if ms.is_finite() && ms > 0.0 => Duration::from_secs_f64(ms / 1000.0).min(MAX),
        _ => LIMIT,
    }
}

fn index(a: &HostArguments, at: usize) -> Result<u64, HostError> {
    let n = a.number(at)?;
    if n.is_finite() && n >= 0.0 && n.fract() == 0.0 { Ok(n as u64) } else { Err(HostError::new("the piece must be a whole number from 0")) }
}

/// Adds the pane's calls to the `herdr` module (declared at the end of herdr.d.ts).
pub fn add(module: HostModule) -> HostModule {
    module
        .async_function("fileRun", |a| {
            let argv: Vec<String> = a.value(0)?.as_array().map(|l| l.iter().filter_map(|s| s.as_str().map(str::to_owned)).collect()).unwrap_or_default();
            let (place, limit) = (place(a.get(1)), limit(a.get(1)));
            Ok(off_thread(
                move || run(&place, &argv, None, limit),
                |(code, out, err)| HostObject::new().field("code", code as f64).field("stdout", String::from_utf8_lossy(&out).into_owned()).field("stderr", String::from_utf8_lossy(&err).into_owned()).into(),
            ))
        })
        .async_function("fileText", |a| {
            let (path, place) = (a.string(0)?.to_owned(), place(a.get(1)));
            Ok(off_thread(
                move || read(&place, &path),
                |text| {
                    let state = |name: &str, size: u64| HostObject::new().field("state", name.to_owned()).field("size", size as f64);
                    match text {
                        Text::Missing => state("missing", 0),
                        Text::Folder => state("folder", 0),
                        Text::Large(size) => state("large", size),
                        Text::Binary(size) => state("binary", size),
                        Text::Text(text) => state("text", text.len() as u64).field("text", text),
                    }
                    .into()
                },
            ))
        })
        .async_function("fileSave", |a| {
            let (path, text, expected, place) = (a.string(0)?.to_owned(), a.string(1)?.to_owned(), a.string(2)?.to_owned(), place(a.get(3)));
            Ok(off_thread(move || save(&place, &path, &text, &expected), |()| HostValue::Null))
        })
        .async_function("fileFetch", |a| {
            let (path, dest, index, place) = (a.string(0)?.to_owned(), a.string(1)?.to_owned(), index(a, 2)?, place(a.get(3)));
            Ok(off_thread(move || fetch(&place, &path, &dest, index), |n| HostValue::Number(n as f64)))
        })
        .async_function("fileSend", |a| {
            let (src, path, index, place) = (a.string(0)?.to_owned(), a.string(1)?.to_owned(), index(a, 2)?, place(a.get(3)));
            Ok(off_thread(move || send(&place, &src, &path, index), |n| HostValue::Number(n as f64)))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(on: Option<&str>, core: bool) -> HostValue {
        let mut o = HostObject::new().field("core", HostValue::Bool(core));
        if let Some(on) = on {
            o = o.field("on", on.to_owned());
        }
        o.into()
    }

    #[test]
    fn a_machine_wins_over_the_core_and_nothing_means_this_mac() {
        assert_eq!(place(None), Place::Here);
        assert_eq!(place(Some(&options(None, false))), Place::Here);
        assert_eq!(place(Some(&options(None, true))), Place::Core);
        assert_eq!(place(Some(&options(Some("vps"), true))), Place::Machine("vps".into()));
        assert_eq!(place(Some(&options(Some(""), false))), Place::Here);
    }

    #[test]
    fn core_calls_name_the_machine_and_pass_stdin_only_when_fed() {
        let argv = vec!["dd".to_owned(), "if=/a b".to_owned()];
        assert_eq!(core_args(Some("vps"), &argv, false, Duration::from_secs(30)), ["exec", "--json", "--on", "vps", "--timeout", "30", "--", "dd", "if=/a b"]);
        assert_eq!(core_args(None, &argv, true, Duration::from_millis(200)), ["exec", "--json", "--timeout", "1", "-i", "--", "dd", "if=/a b"]);
    }

    #[test]
    fn core_replies_keep_exact_bytes_and_surface_failures() {
        // stdout = 61 00 ff 62: not UTF-8, kept as is.
        let ok = br#"{"code":3,"stdout":"YQD/Yg==","stderr":"b29wcw==","timed_out":false,"truncated":false}"#;
        assert_eq!(core_reply(ok, b"", "dd").unwrap(), (3, vec![0x61, 0, 0xff, 0x62], b"oops".to_vec()));
        assert_eq!(core_reply(br#"{"error":{"kind":"offline","message":"vps is not connected"}}"#, b"", "dd").unwrap_err(), "vps is not connected");
        assert!(core_reply(br#"{"code":-1,"stdout":"","stderr":"","timed_out":true}"#, b"", "zip").unwrap_err().contains("zip took too long"));
        assert!(core_reply(br#"{"code":0,"stdout":"","stderr":"","truncated":true}"#, b"", "cat").unwrap_err().contains("more than"));
        assert_eq!(core_reply(b"", b"ssh: connect to host hub: timed out\n", "dd").unwrap_err(), "ssh: connect to host hub: timed out");
        assert_eq!(core_reply(b"", b"", "dd").unwrap_err(), "herdr-core did not answer");
    }

    #[test]
    fn read_answers_tell_text_from_binary_large_missing_and_folders() {
        assert_eq!(parse_read(b"d\n").unwrap(), Text::Folder);
        assert_eq!(parse_read(b"m\n").unwrap(), Text::Missing);
        assert_eq!(parse_read(b"0\n").unwrap(), Text::Text(String::new()));
        assert_eq!(parse_read("7\nma\u{f1}ana\n".as_bytes()).unwrap(), Text::Text("ma\u{f1}ana\n".into()));
        assert_eq!(parse_read(b"3\na\0b").unwrap(), Text::Binary(3));
        assert_eq!(parse_read(b"2\n\xff\xfe").unwrap(), Text::Binary(2));
        assert_eq!(parse_read(format!("{}\n", TEXT_LIMIT + 1).as_bytes()).unwrap(), Text::Large(TEXT_LIMIT + 1));
        assert!(parse_read(b"").is_err());
        assert!(parse_read(b"what\n").is_err());
    }

    struct Scratch(std::path::PathBuf);
    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("sacherd-sh-files-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn this_mac_reads_saves_and_refuses_a_stale_save() {
        let dir = Scratch::new("save");
        let path = dir.path().join("note.txt");
        let p = path.to_str().unwrap();
        assert_eq!(read(&Place::Here, p).unwrap(), Text::Missing);
        assert_eq!(read(&Place::Here, dir.path().to_str().unwrap()).unwrap(), Text::Folder);
        std::fs::write(&path, "one\n").unwrap();
        assert_eq!(read(&Place::Here, p).unwrap(), Text::Text("one\n".into()));
        save(&Place::Here, p, "two\n", "one\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two\n");
        assert_eq!(save(&Place::Here, p, "three\n", "one\n").unwrap_err(), STALE);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two\n");
        std::fs::write(&path, b"a\0b").unwrap();
        assert_eq!(read(&Place::Here, p).unwrap(), Text::Binary(3));
    }

    #[cfg(unix)]
    #[test]
    fn the_read_script_and_exact_bytes_work_through_a_real_shell() {
        let dir = Scratch::new("shell");
        let path = dir.path().join("bytes.bin");
        let p = path.to_str().unwrap();
        let limit = TEXT_LIMIT.to_string();
        let read_here = |p: &str| parse_read(&sh(&Place::Here, READ, &[p, &limit], None, LIMIT).unwrap().1).unwrap();
        assert_eq!(read_here(p), Text::Missing);
        assert_eq!(read_here(dir.path().to_str().unwrap()), Text::Folder);
        // Written through stdin, as an upload's piece is: every byte value survives.
        let bytes: Vec<u8> = (0..=255u8).cycle().take(70_000).collect();
        let r = sh(&Place::Here, r#"cat > "$1""#, &[p], Some(bytes.clone()), LIMIT).unwrap();
        assert_eq!(r.0, 0);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert_eq!(read_here(p), Text::Binary(70_000));
        std::fs::write(&path, "hola\n").unwrap();
        assert_eq!(read_here(p), Text::Text("hola\n".into()));
        // A local piece: what `send` feeds, and `dd` as `fetch` asks for it.
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(piece(p, 0).unwrap(), bytes);
        assert!(piece(p, 1).unwrap().is_empty());
        let copy = dir.path().join("copy.bin");
        assert_eq!(fetch(&Place::Here, p, copy.to_str().unwrap(), 0).unwrap(), 70_000);
        assert_eq!(fetch(&Place::Here, p, copy.to_str().unwrap(), 1).unwrap(), 0);
        assert_eq!(std::fs::read(&copy).unwrap(), bytes);
    }
}
