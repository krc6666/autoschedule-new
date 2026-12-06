import {
  SETTINGS_HELP_ARTICLES,
  type SettingsHelpArticle,
} from "./settings-help-content";

export function helpSearchTerms(query: string): string[] {
  return [
    ...new Set(
      query
        .normalize("NFKC")
        .toLocaleLowerCase()
        .trim()
        .split(/\s+/)
        .filter(Boolean)
    ),
  ];
}

export function searchSettingsHelp(
  query: string,
  category: string
): readonly SettingsHelpArticle[] {
  const terms = helpSearchTerms(query);
  return SETTINGS_HELP_ARTICLES.filter((article) => {
    if (category && article.category !== category) return false;
    const text = [
      article.title,
      article.location,
      article.purpose,
      article.effect,
      article.example,
      article.caution,
      ...article.keywords,
    ]
      .join(" ")
      .normalize("NFKC")
      .toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
