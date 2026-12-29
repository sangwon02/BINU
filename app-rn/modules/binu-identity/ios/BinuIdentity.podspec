Pod::Spec.new do |s|
  s.name           = 'BinuIdentity'
  s.version        = '0.1.0'
  s.summary        = 'BINU identity keypair provider · iOS Keychain (Ed25519 · PROTOCOL_SPEC § 3.2)'
  s.description    = <<-DESC
    Custom Expo Module that stores the BINU identity_priv (Ed25519 seed 32B) in
    the iOS Keychain with kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly (and
    kSecAttrSynchronizable=false) so it never syncs to iCloud nor migrates via
    encrypted device backup, and performs
    Ed25519 sign / Curve25519 DH inside the module via Apple CryptoKit.
    Software Ed25519 is used because the Secure Enclave only supports P-256;
    see README `Secure Enclave trade-off` for the spec rationale.
    Requires iOS 15.1+ (CryptoKit Curve25519 requires iOS 13+).
  DESC
  s.author         = 'BINU Team'
  s.homepage       = 'https://github.com/BINU-project'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '15.1', :tvos => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility flags for Expo Module targets.
  s.pod_target_xcconfig = {
    'DEFINES_MODULE'         => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end
