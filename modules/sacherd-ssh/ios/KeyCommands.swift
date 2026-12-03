import ExpoModulesCore
import ObjectiveC
import UIKit

// Mac ("Designed for iPad"): the chat box sends on Return (submitBehavior "submit", src/ui/chat/Composer.tsx),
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

/// Runs once, on the main queue: only Objective-C runtime calls, no UIKit object is touched here.
private func installShiftReturn() {
  guard !installed else { return }
  installed = true
  let cls: AnyClass = UITextView.self
  let original = #selector(getter: UIResponder.keyCommands)
  let replacement = #selector(UITextView.sacherd_keyCommands)
  guard let mine = class_getInstanceMethod(cls, replacement), let theirs = class_getInstanceMethod(cls, original) else { return }
  // UITextView may only inherit keyCommands from UIResponder: give it its own first, then swap
  if class_addMethod(cls, original, method_getImplementation(mine), method_getTypeEncoding(mine)) {
    class_replaceMethod(cls, replacement, method_getImplementation(theirs), method_getTypeEncoding(theirs))
  } else {
    method_exchangeImplementations(theirs, mine)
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
