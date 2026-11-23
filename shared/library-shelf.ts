/**
 * Bookshelf wording for the library card action.
 *
 * The card's bookshelf button is an icon now, so the words have to live in the
 * accessible name instead of on screen. It lives in shared/ because it is pure
 * string logic with no DOM: the same rules are used by the desktop menu and the
 * phone action sheet, and unit tests cover the truncation (tests/library-shelf.test.ts).
 */

export interface ShelfNameSource {
  id: number;
  name: string;
}

/** How many shelf names the name lists before falling back to `+n`. */
const MAX_LISTED_NAMES = 3;

/**
 * `Bookshelves: none` when the entry is in no shelf, otherwise
 * `Bookshelves: 2 (Drama, Fall 2023)`.
 *
 * The count comes before the names on purpose: a screen reader hears the number
 * first, and the number is the part that decides whether the menu will show a
 * check mark at all. Three names max, then `+n`, because four shelf names in an
 * accessible name is a sentence, not a label.
 */
export function shelfButtonName(bookshelfIds: number[], shelves: ShelfNameSource[]): string {
  if (bookshelfIds.length === 0) return 'Bookshelves: none';
  const names = bookshelfIds
    .slice(0, MAX_LISTED_NAMES)
    .map((id) => shelves.find((b) => b.id === id)?.name ?? '?');
  const rest = bookshelfIds.length - names.length;
  const listed = names.join(', ') + (rest > 0 ? `, +${rest}` : '');
  return `Bookshelves: ${bookshelfIds.length} (${listed})`;
}
