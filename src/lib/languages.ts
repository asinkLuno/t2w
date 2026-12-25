/** Curated target languages: the ones a Chinese speaker most often needs, as the
 * full English name the translation prompt requires and the Chinese name the UI shows.
 *
 * Translation is a prompt fill-in ("Translate the following text into ___"), so any
 * language name works — the picker also accepts free-form input beyond this list.
 */
export const LANGUAGES = [
  ["English", "英语"],
  ["Chinese", "中文"],
  ["Traditional Chinese", "繁体中文"],
  ["Cantonese", "粤语"],
  ["Japanese", "日语"],
  ["Korean", "韩语"],
  ["Thai", "泰语"],
  ["Vietnamese", "越南语"],
  ["Indonesian", "印尼语"],
  ["Malay", "马来语"],
  ["French", "法语"],
  ["German", "德语"],
  ["Spanish", "西班牙语"],
  ["Portuguese", "葡萄牙语"],
  ["Italian", "意大利语"],
  ["Russian", "俄语"],
  ["Arabic", "阿拉伯语"],
  ["Hindi", "印地语"],
] as const;

/** Any language name is a valid target: curated ones get a Chinese label, custom ones show as typed. */
export type Language = string;

export const languageLabel = (lang: Language) =>
  LANGUAGES.find(([name]) => name === lang)?.[1] ?? lang;
