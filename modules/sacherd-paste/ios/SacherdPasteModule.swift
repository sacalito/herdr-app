// The text box's own menu (long press -> Paste) for an image on the clipboard.
// React Native's text views (RCTUITextView, RCTUITextField) only offer Paste for text: UIKit hides it when the
// clipboard holds just an image. This adds Paste back in that case, and when it is chosen hands the image to JS
// (event "onPasteImage", PNG as base64) instead of pasting nothing. A paste the person chose from the system menu
// reads the clipboard without the "Allow Paste" question. Text on the clipboard: the views behave as before.
import ExpoModulesCore
import ObjectiveC
import UIKit

public class SacherdPasteModule: Module {
  static weak var current: SacherdPasteModule?

  public func definition() -> ModuleDefinition {
    Name("SacherdPaste")

    Events("onPasteImage")

    OnCreate {
      SacherdPasteModule.current = self
      DispatchQueue.main.async { PasteMenu.install() }
    }
  }

  fileprivate func pasted(_ image: UIImage) {
    guard let png = image.pngData() else { return }
    sendEvent("onPasteImage", [
      "data": png.base64EncodedString(),
      "width": image.size.width * image.scale,
      "height": image.size.height * image.scale,
    ])
  }
}

private enum PasteMenu {
  static var installed = false

  /** only an image: the views' own Paste handles anything with text */
  static func imageOnly() -> Bool {
    let pb = UIPasteboard.general
    return pb.hasImages && !pb.hasStrings && !pb.hasURLs
  }

  static func install() {
    if installed { return }
    installed = true
    for name in ["RCTUITextView", "RCTUITextField"] {
      guard let cls = NSClassFromString(name) else { continue }
      hookCanPerform(cls)
      hookPaste(cls)
    }
  }

  private static func editable(_ obj: AnyObject) -> Bool {
    if let v = obj as? UITextView { return v.isEditable }
    if let f = obj as? UITextField { return f.isEnabled }
    return false
  }

  /** canPerformAction(paste:) = yes when the clipboard holds only an image */
  private static func hookCanPerform(_ cls: AnyClass) {
    let sel = #selector(UIResponder.canPerformAction(_:withSender:))
    guard let method = class_getInstanceMethod(cls, sel) else { return }
    typealias Fn = @convention(c) (AnyObject, Selector, Selector, AnyObject?) -> Bool
    let original = unsafeBitCast(method_getImplementation(method), to: Fn.self)
    let paste = #selector(UIResponderStandardEditActions.paste(_:))
    let block: @convention(block) (AnyObject, Selector, AnyObject?) -> Bool = { obj, action, sender in
      let yes = original(obj, sel, action, sender)
      if !yes && action == paste && editable(obj) && imageOnly() { return true }
      return yes
    }
    let imp = imp_implementationWithBlock(block)
    // added on the class itself when it only inherits the method: UITextView / UITextField stay untouched
    if !class_addMethod(cls, sel, imp, method_getTypeEncoding(method)) { method_setImplementation(method, imp) }
  }

  /** paste: with only an image on the clipboard = hand it to JS */
  private static func hookPaste(_ cls: AnyClass) {
    let sel = #selector(UIResponderStandardEditActions.paste(_:))
    guard let method = class_getInstanceMethod(cls, sel) else { return }
    typealias Fn = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
    let original = unsafeBitCast(method_getImplementation(method), to: Fn.self)
    let block: @convention(block) (AnyObject, AnyObject?) -> Void = { obj, sender in
      if imageOnly(), let image = UIPasteboard.general.image, let module = SacherdPasteModule.current {
        module.pasted(image)
        return
      }
      original(obj, sel, sender)
    }
    let imp = imp_implementationWithBlock(block)
    if !class_addMethod(cls, sel, imp, method_getTypeEncoding(method)) { method_setImplementation(method, imp) }
  }
}
