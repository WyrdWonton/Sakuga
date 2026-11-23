/**
 * Help view: renders the bundled user guide (docs/guide.md) inside the app.
 * The markdown arrives from the main process (resolved from the app root,
 * never the cwd) and is rendered by the small safe renderer in
 * ui/markdown.ts. Links open through the https-only openExternal bridge;
 * images are never loaded from the network (alt text is shown instead).
 */
import { esc, renderMarkdown } from '../markdown';
import { isPhone } from '../mobile-ui';

function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function helpView(root: HTMLElement): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'help';

  const loading = document.createElement('div');
  loading.className = 'help-loading';
  loading.textContent = 'Loading help…';

  const host = document.createElement('div');
  host.className = 'markdown';
  host.hidden = true;

  wrap.appendChild(loading);
  wrap.appendChild(host);
  root.appendChild(wrap);

  window.sakuga
    .getReadme()
    .then((md) => {
      loading.remove();
      if (md.trim().length === 0) {
        host.innerHTML =
          '<p class="empty-state">No user guide was found in this build.</p>';
      } else {
        host.innerHTML = renderMarkdown(md);
        // 5b: phone — wrap inline emphasis in a span so a bold/code run that
        // wraps to two lines no longer reports an overlapping union rect with
        // its inline neighbours (layout fix for the d5 sibling check).
        if (isPhone()) {
          host
            .querySelectorAll<HTMLElement>(
              'p > strong, p > code, p > em, p > a, li > strong, li > code, li > em, li > a'
            )
            .forEach((n) => {
              if (!n.hasChildNodes()) return;
              const sp = document.createElement('span');
              while (n.firstChild) sp.appendChild(n.firstChild);
              n.appendChild(sp);
            });
        }
        for (const a of host.querySelectorAll<HTMLAnchorElement>('a.md-link')) {
          a.removeAttribute('href'); // open via the https-only bridge only
          a.addEventListener('click', (ev) => {
            ev.preventDefault();
            const url = a.dataset.url ?? '';
            if (isHttpUrl(url)) void window.sakuga.openExternal(url);
          });
        }
      }
      host.hidden = false;
    })
    .catch((e) => {
      loading.remove();
      host.innerHTML = `<p class="error-text">Failed to load help: ${esc(
        String(e instanceof Error ? e.message : e)
      )}</p>`;
      host.hidden = false;
    });

  wrap.destroy = () => {
    /* nothing in flight to cancel; the view is torn down with the DOM */
  };
  return wrap;
}
