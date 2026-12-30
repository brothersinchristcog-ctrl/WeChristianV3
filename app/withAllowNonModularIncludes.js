const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Fixes react-native-maps (1.20.1) + Firebase useFrameworks: "static" Xcode build errors:
 * - Allows non-modular includes inside framework modules on all Pod targets
 * - Suppresses -Werror=non-modular-include-in-framework-module
 * - Keeps CLANG_ENABLE_MODULES = 'YES' so GoogleMaps @import statements compile
 * - Sets DEFINES_MODULE = 'NO' only on react-native-maps targets
 */
module.exports = function withAllowNonModularIncludes(config) {
  return withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const podfilePath = path.join(modConfig.modRequest.platformProjectRoot, 'Podfile');
      if (!fs.existsSync(podfilePath)) return modConfig;

      let contents = fs.readFileSync(podfilePath, 'utf8');
      const marker = 'WCM_RN_MAPS_FIX_V2';
      if (contents.includes(marker)) return modConfig;

      const snippet = `
    # WCM_RN_MAPS_FIX_V2
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |build_config|
        build_config.build_settings['CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES'] = 'YES'
        if target.name.include?('react-native-maps') || target.name.include?('react-native-google-maps')
          build_config.build_settings['DEFINES_MODULE'] = 'NO'
          build_config.build_settings['CLANG_ENABLE_MODULES'] = 'YES'
          build_config.build_settings['GCC_TREAT_WARNINGS_AS_ERRORS'] = 'NO'
        end
      end
    end
`;

      if (contents.includes('post_install do |installer|')) {
        contents = contents.replace(
          /post_install do \|installer\|/,
          `post_install do |installer|${snippet}`
        );
      } else {
        contents += `\npost_install do |installer|${snippet}end\n`;
      }

      fs.writeFileSync(podfilePath, contents, 'utf8');
      return modConfig;
    },
  ]);
};
