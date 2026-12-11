export const PREVIOUS_DEFAULT_DICTIONARY = `кайтен, кайтэн => Kaiten
мерж реквест, мердж реквест, мерж реквеста, мердж реквеста, мерши квеста => Merge Request`;
export const LAST_DEFAULT_DICTIONARY = `кайтен, кайтэн, кейтен, кайтене, кайтэне => Kaiten
мерж реквест, мердж реквест, мерж реквеста, мердж реквеста, мерши квеста, медши квеста, мёрдж реквест, мёрж реквест => Merge Request
гитлаб, гит лаб => GitLab`;
export const DEFAULT_DICTIONARY = `кайтен, кайтэн, кейтен, кайтене, кайтэне => Kaiten
мерж реквест, мердж реквест, мерж реквеста, мердж реквеста, мерши квеста, медши квеста, мёрдж реквест, мёрж реквест, мерси квест, мерж-реквест, мердж-реквест, мёрдж-реквест, мёрж-реквест => Merge Request
пул реквест, пулл реквест, пул-реквест, пулл-реквест, пул реквеста, пулл реквеста, пул-реквеста, пулл-реквеста => Pull Request
коммит, комит => commit
коммиты, комиты => commits
гитлаб, гит лаб => GitLab
гитхаб, гит хаб => GitHub`;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseDictionary(text) {
  if (text.length > 10_000) throw new Error('Словарь должен быть не длиннее 10 000 символов.');
  const replacements = new Map();
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('=>');
    if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
      throw new Error(`Строка ${index + 1}: используйте формат «вариант, другой вариант => Термин».`);
    }
    for (const variant of parts[0].split(',')) {
      const key = variant.trim().toLocaleLowerCase('ru');
      if (!key) throw new Error(`Строка ${index + 1}: пустой вариант слова.`);
      if (replacements.has(key)) throw new Error(`Строка ${index + 1}: вариант «${variant.trim()}» повторяется.`);
      replacements.set(key, parts[1].trim());
    }
  }
  if (replacements.size > 200) throw new Error('Допустимо не больше 200 вариантов слов.');
  if (!replacements.size) return (text) => text;
  const variants = [...replacements.keys()].sort((a, b) => b.length - a.length).map(escape);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${variants.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  // Один проход: результат одной замены не становится входом для следующей.
  return (text) => text.replace(pattern, (match) => replacements.get(match.toLocaleLowerCase('ru')));
}
