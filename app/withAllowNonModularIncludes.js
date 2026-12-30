const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Adds CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES = YES
 * to all Pod targets in ios/Podfile post_install so react-native-maps
 * (and other Obj-C pods) compile cleanly with useFrameworks: "static".
 */
module.exports = function withAllowNonModularIncludes(config) {
  return withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const podfilePath = path.join(modConfig.modRequest.platformProjectRoot, 'Podfile');
      if (!fs.existsSync(podfilePath)) return modConfig;

      let contents = fs.readFileSync(podfilePath, 'utf8');
      const marker = 'CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES';
      if (contents.includes(marker)) return modConfig;

      const snippet = `
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |build_config|
        build_config.build_settings['CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES'] = 'YES'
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
