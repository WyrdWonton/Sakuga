export interface View {
  title: string;
  /**
   * params are the decoded path segments from the hash route
   * (e.g. ["sourceId", "animeId"] for the detail page). Views that
   * don't take params may ignore this argument.
   */
  render(root: HTMLElement, params?: string[]): HTMLElement | void;
  destroy?: () => void;
}
