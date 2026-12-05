import { Currency } from '../models/currency.model';

// Web fallback app version — shown on the About page for browser visits and
// overridden with the real installed version on native builds (see
// about.ts's Capacitor App.getInfo() call). Bump this together with
// android/app/build.gradle's versionName on every release so the two never
// drift — this is the single place to update on the web side.
export const APP_VERSION = '44.0';

// Every language the app ships with. Labels are the language's own native
// name — shown as-is in pickers, never translated. Adding a language also
// requires: assets/i18n/<code>.json + registerLocaleData in main.ts.
export interface AppLanguage {
  code: string;
  label: string;
  flag: string;
}

export const APP_LANGUAGES: AppLanguage[] = [
  { code: 'en', label: 'English', flag: '🇬🇧' },
  { code: 'my', label: 'မြန်မာ', flag: '🇲🇲' },
  { code: 'th', label: 'ไทย', flag: '🇹🇭' },
  { code: 'km', label: 'ខ្មែរ', flag: '🇰🇭' },
  { code: 'ja', label: '日本語', flag: '🇯🇵' },
];

export const APP_LANGUAGE_CODES = APP_LANGUAGES.map((language) => language.code);

// Currency preselected for brand-new accounts, by chosen language.
export const LANGUAGE_DEFAULT_CURRENCY: Record<string, string> = {
  en: 'USD',
  my: 'MMK',
  th: 'THB',
  km: 'KHR',
  ja: 'JPY',
};

export const AVAILABLE_CURRENCIES: Currency[] = [
  { code: 'USD', symbol: '$', name: 'US Dollar' },
  { code: 'CNY', symbol: '¥', name: 'Chinese Yuan' },
  { code: 'MMK', symbol: 'K', name: 'Myanmar Kyat' },
  { code: 'SGD', symbol: '$', name: 'Singapore Dollar' },
  { code: 'MYR', symbol: 'RM', name: 'Malaysian Ringgit' },
  { code: 'THB', symbol: '฿', name: 'Thai Baht' },
  { code: 'IDR', symbol: 'Rp', name: 'Indonesian Rupiah' },
  { code: 'KHR', symbol: '៛', name: 'Cambodia Riel' },
  { code: 'PHP', symbol: '₱', name: 'Philippine Peso' },
  { code: 'BDT', symbol: '৳', name: 'Bangladeshi Taka' },
  { code: 'VND', symbol: '₫', name: 'Vietnamese Dong' },
  { code: 'LAK', symbol: '₭', name: 'Lao Kip' },
  { code: 'EUR', symbol: '€', name: 'Euro' },
  { code: 'JPY', symbol: '¥', name: 'Japan Yen' },
  { code: 'KRW', symbol: '₩', name: 'South Korean Won' },
  { code: 'AUD', symbol: '$', name: 'Australian Dollar' },
  { code: 'GBP', symbol: '£', name: 'Pound Sterling' },
  { code: 'NZD', symbol: '$', name: 'New Zealand Dollar' },
  { code: 'INR', symbol: '₹', name: 'Indian Rupee' },
  { code: 'AED', symbol: 'د.إ', name: 'United Arab Emirates Dirham' },
  { code: 'CAD', symbol: '$', name: 'Canadian Dollar' },
  { code: 'RUB', symbol: '₽', name: 'Russian Ruble' },
  { code: 'ZAR', symbol: 'R', name: 'South African Rand' },
];

export const CURRENCY_SYMBOLS: { [key: string]: string } = {
  USD: '$',
  CNY: '¥',
  MMK: 'K',
  SGD: '$',
  MYR: 'RM',
  THB: '฿',
  IDR: 'Rp',
  KHR: '៛',
  PHP: '₱',
  BDT: '৳',
  VND: '₫',
  LAK: '₭',
  EUR: '€',
  JPY: '¥',
  KRW: '₩',
  AUD: '$',
  GBP: '£',
  NZD: '$',
  INR: '₹',
  AED: 'د.إ',
  CAD: '$',
  RUB: '₽',
  ZAR: 'R',
};

export const BURMESE_MONTH_ABBREVIATIONS = {
  Jan: 'ဇန်',
  Feb: 'ဖေ',
  Mar: 'မတ်',
  Apr: 'ဧ',
  May: 'မေ',
  Jun: 'ဇွန်',
  Jul: 'ဇူ',
  Aug: 'ဩ',
  Sep: 'စက်',
  Oct: 'အောက်',
  Nov: 'နို',
  Dec: 'ဒီ',
};

export const BURMESE_MONTH_FULL_NAMES = {
  January: 'ဇန်နဝါရီ',
  February: 'ဖေဖော်ဝါရီ',
  March: 'မတ်',
  April: 'ဧပြီ',
  May: 'မေ',
  June: 'ဇွန်',
  July: 'ဇူလိုင်',
  August: 'ဩဂုတ်',
  September: 'စက်တင်ဘာ',
  October: 'အောက်တိုဘာ',
  November: 'နိုဝင်ဘာ',
  December: 'ဒီဇင်ဘာ',
};

export const BURMESE_DAY_NAMES = [
  'တနင်္ဂနွေနေ့',   // 0 Sunday
  'တနင်္လာနေ့',     // 1 Monday
  'အင်္ဂါနေ့',      // 2 Tuesday
  'ဗုဒ္ဓဟူးနေ့',    // 3 Wednesday
  'ကြာသပတေးနေ့',   // 4 Thursday
  'သောကြာနေ့',     // 5 Friday
  'စနေနေ့',        // 6 Saturday
];

export const MMK_CURRENCY_CODE = 'MMK';
export const BURMESE_LOCALE_CODE = 'my';

export const THAI_CURRENCY_SYMBOL = 'ဘတ်';
export const THB_CURRENCY_CODE = 'THB';

// Currencies whose per-unit value is so low that everyday amounts already
// start in the thousands (a meal can cost several thousand MMK/VND/KHR) —
// abbreviating right at 1,000 the way "K" does for currencies like USD
// would flatten away the precision that actually matters day-to-day, so
// the "K" tier is skipped for these.
export const HIGH_DENOMINATION_CURRENCIES = new Set([
  MMK_CURRENCY_CODE,
  'VND',
  'IDR',
  'KHR',
  'LAK',
]);

// The amount field's quick-add buttons, per currency. A step should be a
// note people actually hand over for everyday spending there, so the buttons
// follow each currency's own banknotes rather than one exchange rate: in
// Myanmar a meal is now several thousand kyat and $1 is over 5,000 kyat, so
// +1,000 is too small to help, while +10 suits dollars and euros.
export const AMOUNT_STEPS_DEFAULT = [5, 10, 50, 100];
export const AMOUNT_STEPS: Record<string, number[]> = {
  [MMK_CURRENCY_CODE]: [5000, 10000, 50000, 100000],
  VND: [20000, 50000, 100000, 500000],
  IDR: [5000, 10000, 50000, 100000],
  KHR: [5000, 10000, 50000, 100000],
  LAK: [10000, 20000, 50000, 100000],
  KRW: [5000, 10000, 50000, 100000],
  JPY: [500, 1000, 5000, 10000],
  [THB_CURRENCY_CODE]: [50, 100, 500, 1000],
  PHP: [50, 100, 500, 1000],
  INR: [50, 100, 500, 1000],
  BDT: [50, 100, 500, 1000],
  RUB: [50, 100, 500, 1000],
  ZAR: [20, 50, 100, 200],
};

// Currencies conventionally written without decimal places.
export const ZERO_DECIMAL_CURRENCIES = new Set([
  MMK_CURRENCY_CODE,
  THB_CURRENCY_CODE,
  'VND',
  'IDR',
  'KHR',
  'LAK',
  'JPY',
  'KRW',
]);
