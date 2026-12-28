/**
 * The title-language choice: which of AniList's title variants the
 * app shows as THE title.
 *
 * AniList carries up to three titles per entry (`title { romaji english
 * native }`); most anime have an English title, most manga do not. Before
 * this setting every AniList title appeared romaji-first, whatever the
 * reader's language. The setting is a display preference for AniList-served
 * words only: source rows (the Browse grid, source pages, their own titles)
 * keep the source's names, and unmatched library rows keep the words they
 * were added with — there is no AniList title behind those to translate.
 *
 * Pure and shared: the main process picks titles with it (core/anilist),
 * the settings view sanitises the stored value with it, and the tests use
 * it directly.
 */

export type TitleLanguage = 'romaji' | 'english' | 'native';

/** The three choices, in the order the settings select lists them. */
export const TITLE_LANGUAGES: readonly TitleLanguage[] = [
  'romaji',
  'english',
  'native'
] as const;

/** Labels for the settings select (and anything else that names the choice). */
export const TITLE_LANGUAGE_LABELS: Record<TitleLanguage, string> = {
  romaji: 'Romaji (romanized Japanese)',
  english: 'English',
  native: 'Native language'
};

/** Anything that is not one of the three becomes the default — a hand-edited
 *  settings.json must not leave the app without titles. */
export function sanitizeTitleLanguage(value: unknown): TitleLanguage {
  return value === 'english' || value === 'native' ? value : 'romaji';
}

/** The title variants an AniList entry can carry (all optional). */
export interface TitleVariants {
  romaji?: string | null;
  english?: string | null;
  native?: string | null;
}

/**
 * Per-language preference chains, each ending in the full fallback order
 * romaji → english → native (today's hard-coded behaviour), so a title with
 * gaps still answers with SOMETHING whenever any variant exists.
 */
const CHAINS: Record<TitleLanguage, Array<keyof TitleVariants>> = {
  romaji: ['romaji', 'english', 'native'],
  english: ['english', 'romaji', 'native'],
  native: ['native', 'english', 'romaji']
};

/**
 * The title to show for `variants` under `lang`. '' when the entry carries no
 * title at all (AniList always has romaji in practice; '' keeps callers that
 * treat an empty title as "no answer" working).
 */
export function pickTitle(
  variants: TitleVariants | null | undefined,
  lang: TitleLanguage | string | null | undefined
): string {
  const wanted = sanitizeTitleLanguage(lang);
  for (const key of CHAINS[wanted]) {
    const v = variants?.[key];
    const s = typeof v === 'string' ? v.trim() : '';
    if (s) return s;
  }
  return '';
}