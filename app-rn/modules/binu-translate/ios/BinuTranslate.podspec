Pod::Spec.new do |s|
  s.name           = 'BinuTranslate'
  s.version        = '0.1.0'
  s.summary        = 'BINU on-device Korean/English chat translation (iOS)'
  s.description    = <<-DESC
    Translates chat text on the device with Apple's Translation framework (iOS 18+).
    Text never leaves the device; the OS manages the language packs.
  DESC
  s.author         = 'BINU Team'
  s.homepage       = 'https://github.com/BINU-project'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # Translation 은 iOS 17.4+ 에만 있다. 앱의 최소 버전이 더 낮으므로 약하게 링크해야 옛 iOS 에서 실행 즉시 죽지 않는다.
  s.weak_frameworks = 'Translation'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE'         => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end
