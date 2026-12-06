//! What the person sees of their agents outside the window: the Dock badge,
//! the menu bar item and the system notifications. The rules are here, plain
//! and tested; `notify.rs` and `status_item.rs` only draw them (macOS).

use regex::Regex;
use serde_json::Value;
use std::cell::RefCell;
use std::sync::LazyLock;

/// A click outside the window (a notification, its buttons, the menu bar item).
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// Bring the window up.
    Show,
    /// Bring the window up on that agent.
    Open { address: String },
    /// Approve / Deny on a "needs you" notification, tied to the question it was about.
    Answer { address: String, approve: bool, turn: u64, since: Option<u64> },
}

/// The states the menu bar item lists, in its order, with their headings.
pub const GROUPS: [(&str, &str); 4] = [("blocked", "Needs you"), ("working", "Working"), ("done", "Done"), ("idle", "Idle")];

/// One agent in the menu bar item's menu.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub address: String,
    pub state: String,
    pub label: String,
    /// Focused in the app (in the shown tab of the shown space).
    pub focused: bool,
}

/// The agents mods see (`agents()`), as rows: what it is, then where it is.
pub fn rows(agents: &[Value]) -> Vec<Row> {
    let text = |a: &Value, k: &str| a.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    agents.iter().filter_map(|a| {
        let address = text(a, "address")?;
        let state = text(a, "status")?;
        let name = a.pointer("/program/name").and_then(Value::as_str).map(str::to_owned).filter(|s| !s.is_empty())
            .or_else(|| text(a, "title")).unwrap_or_else(|| "Agent".into());
        let place = [text(a, "space_name"), text(a, "tab_name")].into_iter().flatten().collect::<Vec<_>>().join(" / ");
        let machine = address.split_once('/').map(|(m, _)| m);
        let mut label = name;
        if !place.is_empty() {
            label = format!("{label}  ·  {place}");
        }
        if let Some(m) = machine {
            label = format!("{label}  ({m})");
        }
        Some(Row { focused: a.get("focused").and_then(Value::as_bool).unwrap_or(false), address, state, label })
    }).collect()
}

/// How many agents need the person: the Dock badge and the menu bar count.
pub fn needs(rows: &[Row]) -> usize {
    rows.iter().filter(|r| r.state == "blocked").count()
}

/// The Dock badge: the count, nothing at zero.
pub fn badge(needs: usize) -> Option<String> {
    (needs > 0).then(|| needs.to_string())
}

/// The rows of one state, in the order given.
pub fn group<'a>(rows: &'a [Row], state: &str) -> Vec<&'a Row> {
    rows.iter().filter(|r| r.state == state).collect()
}

/// Whether an agent's notification stays up: only while it is still in the
/// state it told about and the person isn't on it in the front window.
pub fn keeps_notification(kind: &str, row: Option<&Row>, window_active: bool) -> bool {
    row.is_some_and(|r| r.state == kind && !(r.focused && window_active))
}

/// Whether Approve / Deny may still act: the agent is at the same question
/// (same turn, same status time) and still blocked.
pub fn still_asking(record: Option<&Value>, status: Option<&str>, turn: u64, since: Option<u64>) -> bool {
    let Some(record) = record else { return false };
    status == Some("blocked")
        && record.get("turn").and_then(Value::as_u64).unwrap_or(0) == turn
        && crate::hc::agent_since(record) == since
}

static OPTION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:[❯›>▶▸●➤→]\s*)?(\d{1,2})[.)]\s+(.*\S)\s*$").unwrap());
static YES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\W*(yes|allow|approve|accept|proceed|continue|ok)\b").unwrap());
static NO: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\W*(no|deny|reject|cancel|stop)\b").unwrap());
static TELL_INSTEAD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)tell (?:claude|codex|it|the agent|me)\b.*(?:differently|instead)|^no,? and tell\b|^type something\b|^other\b|^chat about this\b").unwrap()
});
const BORDER: &[char] = &[' ', '\t', '│', '┃', '║', '|', '╭', '╮', '╰', '╯', '┌', '┐', '└', '┘', '├', '┤', '─', '━', '═', '╌', '┄', '┈'];

/// The numbered menu a blocked agent shows (Claude Code, Codex): the last run
/// 1..n of numbered lines on its screen, as (number, label). The same reading
/// as the phone's (`src/core/prompt.ts`), without the question.
pub fn options(screen: &str) -> Vec<(u32, String)> {
    let found: Vec<(usize, u32, String)> = screen.lines().enumerate().filter_map(|(i, l)| {
        let c = OPTION.captures(l.trim_matches(BORDER))?;
        Some((i, c[1].parse().ok()?, c[2].to_owned()))
    }).collect();
    let mut end = found.len();
    while end > 0 {
        let mut run = vec![&found[end - 1]];
        for o in found[..end - 1].iter().rev() {
            if run[0].1 == 1 {
                break;
            }
            if o.1 == run[0].1 - 1 && run[0].0 - o.0 <= 8 {
                run.insert(0, o);
            } else if o.1 >= run[0].1 {
                break;
            }
        }
        if run[0].1 == 1 && run.len() >= 2 {
            return run.into_iter().map(|(_, n, label)| (*n, clean_label(label))).collect();
        }
        end -= 1;
    }
    Vec::new()
}

/// Without the hints the programs add: a second column, a checkbox, "(esc)".
fn clean_label(label: &str) -> String {
    static COLUMN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s{3,}").unwrap());
    static MARK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\[[ xX✓✔]\]|[☐☑☒◯◉○●])\s*").unwrap());
    static HINT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\s+\((?:esc|[a-z])\)$").unwrap());
    let first = COLUMN.split(label).next().unwrap_or_default();
    HINT.replace(&MARK.replace(first, ""), "").trim().to_owned()
}

/// The keys a notification's button sends for that screen. Approve: the first
/// option that reads like yes, else None (the agent opens instead; never a
/// guess). Deny: the option that reads like no and doesn't ask for text, else Esc.
pub fn answer_keys(screen: &str, approve: bool) -> Option<Vec<String>> {
    let options = options(screen);
    // Options past 9 are picked with arrows from the highlighted one: left to the person.
    let key = |pick: &dyn Fn(&str) -> bool| options.iter().find(|(n, label)| *n <= 9 && pick(label)).map(|(n, _)| vec![n.to_string()]);
    if approve {
        return key(&|l| YES.is_match(l));
    }
    if options.is_empty() {
        return None;
    }
    Some(key(&|l| NO.is_match(l) && !TELL_INSTEAD.is_match(l)).unwrap_or_else(|| vec!["esc".into()]))
}

thread_local! {
    /// What the outside surfaces last showed: (rows, window active, menu bar on).
    static SHOWN: RefCell<Option<(Vec<Row>, bool, bool)>> = const { RefCell::new(None) };
}

/// Brings the badge, the menu bar item and the posted notifications in line
/// with the agents just published. Runs on the UI thread, on every publish.
pub fn sync(agents: &[Value], window_active: bool) {
    crate::notify::init();
    let rows = rows(agents);
    let menu_bar = crate::settings::get().menu_bar;
    let now = Some((rows, window_active, menu_bar));
    if SHOWN.with_borrow(|shown| *shown == now) {
        return;
    }
    let Some((rows, ..)) = &now else { return };
    let needs = needs(rows);
    crate::badge::set(badge(needs).as_deref());
    crate::status_item::show(menu_bar.then_some(rows.as_slice()), needs);
    for (address, kind) in crate::notify::posted() {
        if !keeps_notification(&kind, rows.iter().find(|r| r.address == address), window_active) {
            crate::notify::remove(&address);
        }
    }
    SHOWN.set(now);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn agent(address: &str, status: &str, focused: bool) -> Value {
        json!({ "address": address, "status": status, "focused": focused, "space_name": "site", "tab_name": "2",
            "title": "✳ fix the build", "program": { "name": "Claude Code" } })
    }

    #[test]
    fn only_blocked_agents_count_and_zero_clears_the_badge() {
        let all = rows(&[agent("t1", "blocked", false), agent("vps/t2", "blocked", true), agent("t3", "working", false), agent("t4", "done", false), agent("t5", "idle", false)]);
        assert_eq!(needs(&all), 2);
        assert_eq!(badge(2).as_deref(), Some("2"));
        assert_eq!(badge(0), None);
        assert_eq!(needs(&rows(&[agent("t3", "working", false), agent("t4", "done", false)])), 0);
    }

    #[test]
    fn rows_name_the_program_the_place_and_the_machine() {
        let all = rows(&[agent("t1", "blocked", false), agent("vps/t2", "idle", false), json!({ "address": "t9", "status": "done", "title": "" }), json!({ "address": "t8" })]);
        assert_eq!(all[0].label, "Claude Code  ·  site / 2");
        assert_eq!(all[1].label, "Claude Code  ·  site / 2  (vps)");
        assert_eq!(all[2].label, "Agent");
        assert_eq!(all.len(), 3, "a terminal that is no agent has no row");
        let states: Vec<usize> = GROUPS.iter().map(|(state, _)| group(&all, state).len()).collect();
        assert_eq!(states, [1, 0, 1, 1]);
    }

    #[test]
    fn a_notification_goes_when_the_agent_moves_on_or_is_focused_in_front() {
        let all = rows(&[agent("t1", "blocked", false), agent("t2", "blocked", true), agent("t3", "idle", false)]);
        let row = |a: &str| all.iter().find(|r| r.address == a);
        assert!(keeps_notification("blocked", row("t1"), true));
        assert!(!keeps_notification("done", row("t1"), true), "another state");
        assert!(!keeps_notification("blocked", row("t2"), true), "focused in the front window");
        assert!(keeps_notification("blocked", row("t2"), false), "focused, but the window is behind or hidden");
        assert!(!keeps_notification("done", row("t3"), false), "seen: done became idle");
        assert!(!keeps_notification("blocked", row("gone"), false));
    }

    #[test]
    fn buttons_act_only_on_the_same_question() {
        let record = json!({ "turn": 7, "status_ms": 1000 });
        assert!(still_asking(Some(&record), Some("blocked"), 7, Some(1000)));
        assert!(!still_asking(Some(&record), Some("working"), 7, Some(1000)));
        assert!(!still_asking(Some(&record), Some("blocked"), 6, Some(1000)), "an older turn");
        assert!(!still_asking(Some(&record), Some("blocked"), 7, Some(900)), "blocked again since");
        assert!(!still_asking(None, Some("blocked"), 7, Some(1000)));
    }

    const CLAUDE: &str = "│ Bash command                                   │\n│   rm -rf build                                 │\n│ Do you want to proceed?                        │\n│ ❯ 1. Yes                                       │\n│   2. Yes, and don't ask again for rm commands  │\n│   3. No, and tell Claude what to do differently (esc) │\n╰────────────────────────────────────────────────╯";

    #[test]
    fn the_menu_is_the_last_numbered_run() {
        let screen = format!("1. an old list\n2. in the transcript\n\n{CLAUDE}");
        assert_eq!(options(&screen), [(1, "Yes".to_owned()), (2, "Yes, and don't ask again for rm commands".to_owned()), (3, "No, and tell Claude what to do differently".to_owned())]);
        assert!(options("no menu here\n3. a lone number").is_empty());
    }

    #[test]
    fn approve_picks_only_a_yes_and_deny_never_the_text_option() {
        assert_eq!(answer_keys(CLAUDE, true), Some(vec!["1".to_owned()]));
        // "No, and tell Claude…" wants text typed after it: Esc declines instead.
        assert_eq!(answer_keys(CLAUDE, false), Some(vec!["esc".to_owned()]));
        let plain = "Allow this?\n  1. Allow once\n  2. No\n  3. Cancel";
        assert_eq!(answer_keys(plain, true), Some(vec!["1".to_owned()]));
        assert_eq!(answer_keys(plain, false), Some(vec!["2".to_owned()]));
        let pick = "Which one?\n❯ 1. Postgres\n  2. SQLite";
        assert_eq!(answer_keys(pick, true), None, "no yes-like option: open the agent");
        assert_eq!(answer_keys(pick, false), Some(vec!["esc".to_owned()]));
        assert_eq!(answer_keys("just text, no menu", true), None);
        assert_eq!(answer_keys("just text, no menu", false), None);
    }
}
