require 'json'

# spm_dependency comes from React Native's pod helpers; load them when this spec is read on its own.
unless defined?(spm_dependency)
  rn_path = File.dirname(`node --print "require.resolve('react-native/package.json')"`)
  require File.join(rn_path, "scripts/react_native_pods")
end

Pod::Spec.new do |s|
  s.name           = 'SacherdSsh'
  s.version        = '0.1.0'
  s.summary        = 'SSH for Sac Herd (Citadel / SwiftNIO SSH)'
  s.description    = 'Exec channel over SSH, plain TCP or inside a Cloudflare Access WebSocket.'
  s.author         = 'Sac Herd'
  s.license        = 'Apache-2.0'
  s.homepage       = 'https://docs.expo.dev/modules/'
  # Citadel needs iOS 17
  s.platforms      = { :ios => '17.0' }
  s.swift_version  = '5.0'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift}"

  # Swift packages, linked into this pod by React Native's SPM support.
  spm_dependency(s,
    url: 'https://github.com/orlandos-nl/Citadel.git',
    requirement: { kind: 'upToNextMinorVersion', minimumVersion: '0.12.1' },
    products: ['Citadel'])
  spm_dependency(s,
    url: 'https://github.com/apple/swift-nio.git',
    requirement: { kind: 'upToNextMajorVersion', minimumVersion: '2.81.0' },
    products: ['NIOCore', 'NIOPosix'])
  spm_dependency(s,
    url: 'https://github.com/Wellz26/swift-nio-ssh.git',
    requirement: { kind: 'upToNextMinorVersion', minimumVersion: '0.3.4' },
    products: ['NIOSSH'])
  spm_dependency(s,
    url: 'https://github.com/apple/swift-crypto.git',
    requirement: { kind: 'upToNextMajorVersion', minimumVersion: '3.12.3' },
    products: ['Crypto'])
end
