/**
 * Shared, viewport-fixed flash feedback.
 *
 * Settings used to write feedback into a status paragraph near the TOP of
 * the page; scrolled down (e.g. at the Anime data section) the user never
 * saw it. This toast is fixed to the viewport, so feedback is visible no
 * matter where the page is scrolled. Auto-dismisses after ~4 s; errors stay
 * longer (~8 s) so the reason can be read.
 */
let timer: ReturnType<typeof setTimeout> | null = null;

/** An optional button on the toast. */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

export function flashMessage(text: string, isError = false, action?: ToastAction): void {
  let host = document.getElementById('sakuga-toast');
  if (!host) {
    host = document.createElement('div');
    host.id = 'sakuga-toast';
    document.body.appendChild(host);
  }
  host.innerHTML = '';
  const el = document.createElement('p');
  el.className = isError ? 'toast error-text' : 'toast';
  el.setAttribute('role', isError ? 'alert' : 'status');
  el.textContent = text;
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      host!.innerHTML = '';
      if (timer) clearTimeout(timer);
      timer = null;
      action.onClick();
    });
    el.appendChild(btn);
  }
  host.appendChild(el);
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    host!.innerHTML = '';
    timer = null;
  }, isError ? 8000 : action ? 6000 : 4000);
}
