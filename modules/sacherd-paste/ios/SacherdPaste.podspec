Pod::Spec.new do |s|
  s.name           = 'SacherdPaste'
  s.version        = '0.1.0'
  s.summary        = 'Paste an image from the text box menu (Sac Herd)'
  s.description    = 'Adds Paste to the text box menu when the clipboard holds an image, and hands the image to JS.'
  s.author         = 'Sac Herd'
  s.license        = 'Apache-2.0'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '17.0' }
  s.swift_version  = '5.0'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end
