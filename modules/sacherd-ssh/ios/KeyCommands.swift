import ExpoModulesCore
import ObjectiveC
import UIKit

// Mac ("Designed for iPad"), two key commands:
// - Esc while a pop-up is open (armed from JS, setEscapeArmed): tells JS (event onEscape) to close it. Only armed
//   then, so Esc otherwise reaches the terminal as always.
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

/** Gives `cls` our keyCommands getter (`replacement`), keeping its own (or UIResponder's) as the other name. */
private func swapKeyCommands(_ cls: AnyClass, _ replacement: Selector) {
  let original = #selector(getter: UIResponder.keyCommands)
  guard let mine = class_getInstanceMethod(cls, replacement), let theirs = class_getInstanceMethod(cls, original) else { return }
  // the class may only inherit keyCommands from UIResponder: give it its own first, then swap
  if class_addMethod(cls, original, method_getImplementation(mine), method_getTypeEncoding(mine)) {
    class_replaceMethod(cls, replacement, method_getImplementation(theirs), method_getTypeEncoding(theirs))
  } else {
    method_exchangeImplementations(theirs, mine)
  }
}

/// Runs once, on the main queue: only Objective-C runtime calls, no UIKit object is touched here.
private func installShiftReturn() {
  guard !installed else { return }
  installed = true
  swapKeyCommands(UITextView.self, #selector(UITextView.sacherd_keyCommands))
  swapKeyCommands(UIWindow.self, #selector(UIWindow.sacherd_windowKeyCommands))
}

extension UIWindow {
  /// After the swap this name runs the original keyCommands.
  @objc func sacherd_windowKeyCommands() -> [UIKeyCommand]? {
    let base = sacherd_windowKeyCommands() ?? []
    guard sacherdEscapeArmed else { return base }
    let esc = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(sacherd_escape))
    esc.wantsPriorityOverSystemBehavior = true
    return base + [esc]
  }

  @objc func sacherd_escape() {
    NotificationCenter.default.post(name: sacherdEscapeNotification, object: nil)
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
