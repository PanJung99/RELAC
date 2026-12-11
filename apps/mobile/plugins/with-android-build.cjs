const { withAppBuildGradle } = require('expo/config-plugins');

module.exports = function withAndroidBuild(config) {
  return withAppBuildGradle(config, config => {
    if (!config.modResults.contents.includes('-DCMAKE_OBJECT_PATH_MAX=240')) {
      config.modResults.contents = config.modResults.contents.replace('defaultConfig {', `defaultConfig {
        externalNativeBuild {
            cmake {
                arguments "-DCMAKE_OBJECT_PATH_MAX=240"
            }
        }`);
    }
    return config;
  });
};
