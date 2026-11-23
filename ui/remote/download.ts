/**
 * Browser file download from text content.
 *
 * The remote bridge turns 'download' channel results ({filename, mime,
 * content} — see core/remote/policy.ts) into real browser downloads by
 * calling this. DOM-only; the bridge itself stays DOM-free (it receives a
 * callback).
 */
export function downloadFile(
  filename: string,
  mime: string,
  content: string
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
