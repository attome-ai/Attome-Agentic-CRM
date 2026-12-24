/** Arabic and Persian digits as 0 to 9, so a number typed on such a keyboard is read as the one it shows. Pure. */
export function asciiDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code - (code >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

/** A one-time code as the server compares it: its digits in 0 to 9, without the blanks people type between them. Pure. */
export function plainCode(text: string): string {
  return asciiDigits(text).replace(/\s+/g, '');
}
