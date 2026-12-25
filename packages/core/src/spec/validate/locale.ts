/** Checks for `locale`: a language this environment can format in, and translations of words charts really add. */

import { BUILT_IN_WORDS, isSupportedLocale, type BuiltInWord } from '../../format/locale';
import { closestName, suggestNames } from '../suggest';
import { isObject, type Reporter } from './common';

/** Languages looked up by name, for a `locale` such as "German" or "Deutsch". */
const LANGUAGES = 'ar bg bn ca cs da de el en es et fa fi fr he hi hr hu id it ja ko lt lv ms nb nl pl pt ro ru sk sl sr sv ta th tr uk ur vi zh';

/** The tag a mistaken one stands for: `en_US`, or a language by its name. */
function closestTag(text: string): string | undefined {
  const hyphenated = text.trim().replace(/_/g, '-');
  if (isSupportedLocale(hyphenated)) return hyphenated;
  const wanted = text.trim().toLowerCase();
  const nameIn = (tag: string, language: string): string | undefined =>
    new Intl.DisplayNames([language], { type: 'language' }).of(tag)?.toLowerCase();
  return LANGUAGES.split(' ').find((tag) => nameIn(tag, 'en') === wanted || nameIn(tag, tag) === wanted);
}

const placeholders = (text: string): string => (text.match(/\{\w+\}/g) ?? []).sort().join();

export function validateLocale(locale: unknown, err: Reporter, warn: Reporter): void {
  const tag = isObject(locale) ? locale.tag : locale;
  if (typeof tag === 'string' && !isSupportedLocale(tag)) {
    const path = isObject(locale) ? 'locale.tag' : 'locale';
    const best = closestTag(tag);
    warn(path, `"${tag}" is not a language this environment can format in, so numbers and dates stay English. Use a tag such as "de-DE", "fr" or "ja-JP".`,
      best ? { suggestion: { kind: 'enum', candidates: [best] }, fix: [{ op: 'replace', path: `/${path.replace('.', '/')}`, value: best }] } : {});
  }
  if (!isObject(locale) || locale.words === undefined) return;
  if (!isObject(locale.words)) return err('locale.words', '"words" must be an object of translations by English text, such as { "Total": "Gesamt" }.');
  for (const [text, translation] of Object.entries(locale.words)) {
    const path = `locale.words["${text}"]`;
    if (!BUILT_IN_WORDS.includes(text as BuiltInWord)) {
      const best = closestName(text, BUILT_IN_WORDS);
      warn(path, `No chart writes "${text}" by itself, so it is never looked up. Titles and labels of your own go in the spec already translated.`, {
        ...(best ? { suggestion: { kind: 'property', candidates: suggestNames(text, BUILT_IN_WORDS) } } : {}),
        ...(best && !(best in locale.words) ? { fix: [{ op: 'add', path: `/locale/words/${best}`, value: translation }, { op: 'remove', path: `/locale/words/${text.replace(/~/g, '~0').replace(/\//g, '~1')}` }] } : {}),
      });
    } else if (typeof translation !== 'string') err(path, `The translation of "${text}" must be a string.`);
    else if (placeholders(translation) !== placeholders(text)) {
      warn(path, `The translation of "${text}" must keep ${placeholders(text) || 'no placeholders'}, which charts fill in.`);
    }
  }
}
