/** Filler episodes of a title (core/filler.ts reads them from animefillerlist.com). */

/** What an episode is, when it is not plain manga canon. */
export type FillerKind = 'filler' | 'mixed' | 'anime-canon';

export interface FillerAnswer {
  /** the show page the answer came from (a link for the user) */
  url: string;
  /** the show's name on the site */
  show: string;
  /** episode number → kind; manga-canon episodes are left out */
  kinds: Record<string, FillerKind>;
  /** episodes the site lists in all */
  total: number;
}

/** Words for a kind, as the episode lists show them. */
export const FILLER_WORDS: Record<FillerKind, string> = {
  filler: 'Filler',
  mixed: 'Mixed canon and filler',
  'anime-canon': 'Anime canon'
};
