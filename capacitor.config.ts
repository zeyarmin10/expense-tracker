import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.ethan.expensetracker',
  appName: 'Kyat Wise',
  webDir: 'dist/spendwise/browser', // Angular 17+ output path
  server: {
    androidScheme: 'https',
    cleartext: false
  },
  plugins: {
    StatusBar: {
      style: 'DARK',
      overlaysWebView: true
    },
    CapacitorHttp: {
      enabled: true
    },
    SplashScreen: {
      launchShowDuration: 2000,
      backgroundColor: '#FFFFFF',
      showSpinner: false
    },
    LocalNotifications: {
      // Debt due-date reminders (DebtReminderService).
      smallIcon: 'ic_stat_kyat_wise',
      iconColor: '#0B74FF'
    },
    PushNotifications: {
      presentationOptions: ['alert', 'sound']
    },
    
    GoogleAuth: {
      scopes: ['profile', 'email'],
      serverClientId: '114245767214-70122qvh2g7qor3cc4udhghkk4h2s179.apps.googleusercontent.com',
      forceCodeForRefreshToken: true
    }
  }
};

export default config;
