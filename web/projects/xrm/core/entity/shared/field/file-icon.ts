const ICONS: Record<string, string> = {
  pdf: 'la-file-pdf', doc: 'la-file-word', docx: 'la-file-word', xls: 'la-file-excel', xlsx: 'la-file-excel', csv: 'la-file-csv',
  ppt: 'la-file-powerpoint', pptx: 'la-file-powerpoint', zip: 'la-file-archive',
  jpg: 'la-file-image', jpeg: 'la-file-image', png: 'la-file-image', gif: 'la-file-image', webp: 'la-file-image', svg: 'la-file-image',
  mp3: 'la-file-audio', wav: 'la-file-audio', ogg: 'la-file-audio', m4a: 'la-file-audio', webm: 'la-file-audio', mp4: 'la-file-video',
};

/** The icon of a file, by its name's ending. Pure. */
export function fileIcon(name: string): string {
  return `las ${ICONS[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'la-file-alt'}`;
}
