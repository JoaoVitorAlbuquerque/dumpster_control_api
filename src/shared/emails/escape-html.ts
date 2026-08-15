/**
 * Escapes text that goes into an email template.
 *
 * The templates are raw HTML strings, so any tenant- or user-provided value
 * interpolated into them could otherwise inject markup.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
