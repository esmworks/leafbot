/* eslint-disable @typescript-eslint/no-require-imports -- each catalog is loaded the first time it is asked for, see below */
import type { Catalog, Locale } from '@leafbot/shared/i18n';
import type { MessageKey as WebKey } from '@leafbot/app/src/i18n/tr';
import { lazyCatalogs } from '@/lib/lazyCatalogs';
import { de } from './de';
import { en } from './en';
import { tr, type OwnKey } from './tr';

/** Every key the phone app shows: the web app's, so both say the same thing, and its own. */
export type MessageKey = WebKey | OwnKey;

type Entries = Partial<Catalog<MessageKey>>;
/** A web catalog module: one export, named for its language. */
type Web<L extends string> = Record<L, Entries>;

/**
 * The web catalogs hold 3 MB of text in all, and the app speaks one language at a time, so each is
 * read only when the translator first asks for it: the phone's language, then English for what it lacks.
 */
const loaders: Partial<Record<Locale, () => Entries>> = {
  tr: () => ({
    ...(require('@leafbot/app/src/i18n/tr') as Web<'tr'>).tr,
    ...tr,
  }),
  en: () => ({
    ...(require('@leafbot/app/src/i18n/en') as Web<'en'>).en,
    ...en,
  }),
  de: () => ({
    ...(require('@leafbot/app/src/i18n/de') as Web<'de'>).de,
    ...de,
  }),
  es: () => (require('@leafbot/app/src/i18n/es') as Web<'es'>).es,
  fr: () => (require('@leafbot/app/src/i18n/fr') as Web<'fr'>).fr,
  hi: () => (require('@leafbot/app/src/i18n/hi') as Web<'hi'>).hi,
  id: () => (require('@leafbot/app/src/i18n/id') as Web<'id'>).id,
  it: () => (require('@leafbot/app/src/i18n/it') as Web<'it'>).it,
  pl: () => (require('@leafbot/app/src/i18n/pl') as Web<'pl'>).pl,
  pt: () => (require('@leafbot/app/src/i18n/pt') as Web<'pt'>).pt,
  ru: () => (require('@leafbot/app/src/i18n/ru') as Web<'ru'>).ru,
  uk: () => (require('@leafbot/app/src/i18n/uk') as Web<'uk'>).uk,
  vi: () => (require('@leafbot/app/src/i18n/vi') as Web<'vi'>).vi,
  zh: () => (require('@leafbot/app/src/i18n/zh') as Web<'zh'>).zh,
};

/**
 * Arabic is left out on purpose: React Native mirrors a layout only when it starts in right-to-left
 * mode, which needs the app to reload, so Arabic text would sit in a left-to-right layout here.
 * The phone app shows English for Arabic until that is built.
 */
/** English and Turkish are whole; other languages fall back to English for what they lack. */
export const catalogs = lazyCatalogs(loaders);
