/** Languages Hy-MT2 translates between: the full English name its prompt requires and the Chinese name the UI shows.
 *
 * Ordered by number of speakers, most first. Traditional Chinese sits beside Chinese — same language, different script.
 */
export const LANGUAGES = [
  ["English", "英语"],
  ["Chinese", "中文"],
  ["Traditional Chinese", "繁体中文"],
  ["Hindi", "印地语"],
  ["Spanish", "西班牙语"],
  ["Arabic", "阿拉伯语"],
  ["French", "法语"],
  ["Bengali", "孟加拉语"],
  ["Portuguese", "葡萄牙语"],
  ["Russian", "俄语"],
  ["Urdu", "乌尔都语"],
  ["Indonesian", "印尼语"],
  ["German", "德语"],
  ["Persian", "波斯语"],
  ["Japanese", "日语"],
  ["Marathi", "马拉地语"],
  ["Telugu", "泰卢固语"],
  ["Turkish", "土耳其语"],
  ["Cantonese", "粤语"],
  ["Vietnamese", "越南语"],
  ["Filipino", "菲律宾语"],
  ["Korean", "韩语"],
  ["Tamil", "泰米尔语"],
  ["Malay", "马来语"],
  ["Italian", "意大利语"],
  ["Thai", "泰语"],
  ["Gujarati", "古吉拉特语"],
  ["Polish", "波兰语"],
  ["Ukrainian", "乌克兰语"],
  ["Burmese", "缅甸语"],
  ["Dutch", "荷兰语"],
  ["Khmer", "高棉语"],
  ["Kazakh", "哈萨克语"],
  ["Czech", "捷克语"],
  ["Uyghur", "维吾尔语"],
  ["Hebrew", "希伯来语"],
  ["Tibetan", "藏语"],
  ["Mongolian", "蒙古语"],
] as const;

export type Language = (typeof LANGUAGES)[number][0];

export const languageName = (lang: Language) =>
  LANGUAGES.find(([name]) => name === lang)![1];
