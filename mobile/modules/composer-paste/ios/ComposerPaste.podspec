Pod::Spec.new do |s|
  s.name           = 'ComposerPaste'
  s.version        = '1.0.0'
  s.summary        = 'Lets the chat composer take pasted images'
  s.description    = 'Lets the chat composer take pasted images as attachments'
  s.license        = 'PolyForm-Noncommercial-1.0.0'
  s.author         = 'Leaf Bot'
  s.homepage       = 'https://github.com/esmworks/leafbot'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/esmworks/leafbot.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
