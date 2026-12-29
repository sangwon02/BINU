Pod::Spec.new do |s|
  s.name           = 'BinuShareIntake'
  s.version        = '0.1.0'
  s.summary        = 'BINU share-sheet photo inbox bridge (iOS)'
  s.description    = <<-DESC
    App side of the BINU share extension (targets/share). Lists and deletes the
    photo batches the extension wrote into the App Group container.
  DESC
  s.author         = 'BINU Team'
  s.homepage       = 'https://github.com/BINU-project'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE'         => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end
