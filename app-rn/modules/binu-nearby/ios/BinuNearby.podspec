Pod::Spec.new do |s|
  s.name           = 'BinuNearby'
  s.version        = '0.1.0'
  s.summary        = 'BINU nearby friend discovery over BLE (iOS)'
  s.description    = <<-DESC
    Advertises the signed-in username and scans for the same service UUID while
    the Find screen is open, so nearby BINU users can send each other friend
    requests. Same signal contract as Android (README).
  DESC
  s.author         = 'BINU Team'
  s.homepage       = 'https://github.com/BINU-project'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CoreBluetooth'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE'         => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end
