import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import type { Locale } from './api/types';

export const LOCALES: { code: Locale; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'ja', label: '日本語' },
  { code: 'hi', label: 'हिन्दी' },
];
const STORE = 'sp.locale';

export const storedLocale = (): Locale | null => {
  const v = localStorage.getItem(STORE);
  return v === 'en' || v === 'ja' || v === 'hi' ? v : null;
};

// en is bundled (fallback); ja/hi (and their local font subsets, no CDN) are separate chunks loaded on demand
const loaders: Record<Exclude<Locale, 'en'>, () => Promise<{ default: Record<string, unknown> }>> = {
  ja: async () => { await import('@fontsource/noto-sans-jp/japanese-400.css'); return import('./locales/ja.json'); },
  hi: async () => { await Promise.all([import('@fontsource/noto-sans-devanagari/devanagari-400.css'), import('@fontsource/noto-sans-devanagari/devanagari-700.css')]); return import('./locales/hi.json'); },
};

export async function setLocale(l: Locale) {
  localStorage.setItem(STORE, l);
  if (l !== 'en' && !i18n.hasResourceBundle(l, 'translation')) i18n.addResourceBundle(l, 'translation', (await loaders[l]()).default);
  await i18n.changeLanguage(l);
}

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
}).then(() => { const l = storedLocale(); if (l) return setLocale(l); });
i18n.on('languageChanged', (l) => { document.documentElement.lang = l; });
document.documentElement.lang = 'en';

export default i18n;
