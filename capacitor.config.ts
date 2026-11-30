import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.jinsimlabs.molddoctor',
  appName: 'Mold-Doctor',
  webDir: 'out',
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_notify',
    },
  },
};

export default config;
