Pod::Spec.new do |s|
  s.name           = 'BinuWidget'
  s.version        = '0.1.0'
  s.summary        = 'BINU home-screen / lock-screen widget bridge · Live Activity (iOS)'
  s.description    = <<-DESC
    App side of the BINU WidgetKit extension (targets/widget). Writes the widget
    snapshot (same JSON contract as Android, README) into the App Group
    UserDefaults, reloads widget timelines, and starts/updates/ends the BINU
    Live Activity for an upcoming schedule.
  DESC
  s.author         = 'BINU Team'
  s.homepage       = 'https://github.com/BINU-project'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'WidgetKit'
  s.weak_frameworks = 'ActivityKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE'         => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end
