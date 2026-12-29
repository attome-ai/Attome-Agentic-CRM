/** Names one after another without an "and", with the comma of the reader's language: "A, B, C". Pure. */
export function inRow(names: readonly string[], lang: { current(): string }): string {
  return names.join(lang.current() === 'ar' ? '، ' : ', ');
}
