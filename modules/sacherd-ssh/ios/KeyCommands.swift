import ExpoModulesCore
import ObjectiveC
import UIKit

// Mac ("Designed for iPad"), three key commands:
// - Esc while a pop-up is open (armed from JS, setEscapeArmed): tells JS (event onEscape) to close it. Only armed
//   then, so Esc otherwise reaches the terminal as always.
// - Cmd+T while armed (setNewTabArmed, the desktop tab strip): tells JS (event onNewTab) to open a new terminal
//   tab, wherever the focus is (chat box, terminal, nothing).
// - Shift+Return in a text view, below.
//
// The chat box sends on Return (submitBehavior "submit", src/ui/chat/Composer.tsx),
// and React Native cannot tell Shift+Return from Return. This adds a Shift+Return key command to every
// text view that inserts a new line without going through shouldChangeText (where React Native would take
// the "\n" as a submit), then tells React Native the text changed. Phones and iPads are left alone.

public class SacherdKeys: ExpoAppDelegateSubscriber {
  public func subscriberDidRegister() {
    guard ProcessInfo.processInfo.isiOSAppOnMac else { return }
    DispatchQueue.main.async { installShiftReturn() }
  }
}

nonisolated(unsafe) private var installed = false
/** set by the module (setEscapeArmed) while a pop-up is open */
nonisolated(unsafe) var sacherdEscapeArmed = false
let sacherdEscapeNotification = Notification.Name("SacherdEscape")
/** set by the module (setNewTabArmed) while the desktop tab strip is up */
nonisolated(unsafe) var sacherdNewTabArmed = false
let sacherdNewTabNotification = Notification.Name("SacherdNewTab")

/** Gives `cls` our keyCommands getter (`replacement`), keeping its own (or UIResponder's) as the other name. */
private func swapKeyCommands(_ cls: AnyClass, _ replacement: Selector) {
  swapMethod(cls, #selector(getter: UIResponder.keyCommands), replacement)
}

/**
 * On `cls` only: `original` runs our `replacement` implementation, and `replacement` runs what `original` ran
 * (its own, or the inherited one). class_replaceMethod adds or replaces on that class alone, so a method
 * inherited by several classes (UIResponder's) is never changed for the others.
 */
private func swapMethod(_ cls: AnyClass, _ original: Selector, _ replacement: Selector) {
  guard let mine = class_getInstanceMethod(cls, replacement), let theirs = class_getInstanceMethod(cls, original) else { return }
  let ours = method_getImplementation(mine), old = method_getImplementation(theirs)
  class_replaceMethod(cls, original, ours, method_getTypeEncoding(theirs))
  class_replaceMethod(cls, replacement, old, method_getTypeEncoding(mine))
}

/// Runs once, on the main queue: only Objective-C runtime calls, no UIKit object is touched here.
private func installShiftReturn() {
  guard !installed else { return }
  installed = true
  swapKeyCommands(UITextView.self, #selector(UITextView.sacherd_keyCommands))
  swapKeyCommands(UIWindow.self, #selector(UIWindow.sacherd_windowKeyCommands))
  // The shortcuts bar (the iPad's bar over a hardware keyboard) drew a dark strip across the bottom of the Mac
  // window, over Settings, whenever the terminal (a WKWebView: its WKContentView takes the keys) or a text box had
  // the focus (2026-12-03). An empty input assistant item = no bar.
  let assistant = #selector(getter: UIResponder.inputAssistantItem)
  let empty = #selector(UIResponder.sacherd_inputAssistantItem)
  if let content = NSClassFromString("WKContentView") { swapMethod(content, assistant, empty) }
  swapMethod(UITextView.self, assistant, empty)
  swapMethod(UITextField.self, assistant, empty)
}

extension UIResponder {
  /// After the swap this name runs the original inputAssistantItem.
  @objc func sacherd_inputAssistantItem() -> UITextInputAssistantItem {
    let item = sacherd_inputAssistantItem()
    item.leadingBarButtonGroups = []
    item.trailingBarButtonGroups = []
    return item
  }
}

extension UIWindow {
  /// After the swap this name runs the original keyCommands.
  @objc func sacherd_windowKeyCommands() -> [UIKeyCommand]? {
    var commands = sacherd_windowKeyCommands() ?? []
    if sacherdEscapeArmed {
      let esc = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(sacherd_escape))
      esc.wantsPriorityOverSystemBehavior = true
      commands.append(esc)
    }
    if sacherdNewTabArmed {
      let tab = UIKeyCommand(title: "New Tab", action: #selector(sacherd_newTab), input: "t", modifierFlags: .command)
      tab.wantsPriorityOverSystemBehavior = true
      commands.append(tab)
    }
    return commands
  }

  @objc func sacherd_escape() {
    NotificationCenter.default.post(name: sacherdEscapeNotification, object: nil)
  }

  @objc func sacherd_newTab() {
    NotificationCenter.default.post(name: sacherdNewTabNotification, object: nil)
  }
}

extension UITextView {
  /// After the swap this name runs the original keyCommands.
  @objc func sacherd_keyCommands() -> [UIKeyCommand]? {
    let base = sacherd_keyCommands() ?? []
    guard isEditable else { return base }
    let newLine = UIKeyCommand(input: "\r", modifierFlags: .shift, action: #selector(sacherd_insertNewLine))
    newLine.wantsPriorityOverSystemBehavior = true
    return base + [newLine]
  }

  @objc func sacherd_insertNewLine() {
    guard isEditable else { return }
    let range = selectedRange
    let text = NSAttributedString(string: "\n", attributes: typingAttributes)
    textStorage.replaceCharacters(in: range, with: text)
    selectedRange = NSRange(location: range.location + 1, length: 0)
    // what a typed character would have told React Native (onChange) and the placeholder
    delegate?.textViewDidChange?(self)
    NotificationCenter.default.post(name: UITextView.textDidChangeNotification, object: self)
    scrollRangeToVisible(selectedRange)
  }
}
