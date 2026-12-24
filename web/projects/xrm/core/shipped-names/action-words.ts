/**
 * An action of the assistant in words: `email.send` is "Send email",
 * `crm/update_record` "Update record". The code itself is for the audit log,
 * not for the person who has to say yes to it.
 */
export function actionWords(id: string): string {
  const parts = id.slice(id.lastIndexOf('/') + 1).split(/[.:]/).filter(Boolean);
  const own = parts.at(-1) ?? '';
  // One word at the end is the verb, and what stands before it what it acts on.
  const words = (/[_-]/.test(own) ? own : [own, ...parts.slice(0, -1)].join(' ')).replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
