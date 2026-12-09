const { withMainApplication } = require('@expo/config-plugins');

module.exports = function withTabletRestart(config) {
  return withMainApplication(config, (config) => {
    const guard = 'if (com.jakewharton.processphoenix.ProcessPhoenix.isPhoenixProcess(this)) return';
    const contents = config.modResults.contents;
    if (!contents.includes(guard)) {
      const anchor = 'super.onCreate()';
      if (config.modResults.language !== 'kt' || !contents.includes(anchor)) {
        throw new Error('Could not configure the tablet restart process in MainApplication.');
      }
      // The helper process only starts the main Activity. Expo must initialize in the main process.
      config.modResults.contents = contents.replace(anchor, `${anchor}\n    ${guard}`);
    }
    return config;
  });
};
