// What a file must be to be offered to the server: the same kinds it accepts, checked first so the person
// is told at once. The server decides in the end (it also looks at the bytes).

export const ACCEPTED_EXTENSIONS = [".md", ".markdown", ".txt"] as const;
export const ACCEPT_ATTRIBUTE = ACCEPTED_EXTENSIONS.join(",");
/** Most files taken from one drop or one pick. */
export const MAX_FILES_AT_ONCE = 10;
const BYTES_PER_MB = 1024 * 1024;

/** Why a file cannot be taken, in words for the person; `null` when it can. `maxBytes` null: not known yet. */
export function checkFile(file: { name: string; size: number }, maxBytes: number | null): string | null {
  const name = file.name.toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some(extension => name.endsWith(extension))) return "solo se aceptan archivos .md, .markdown y .txt";
  if (file.size === 0) return "el archivo está vacío";
  if (maxBytes !== null && file.size > maxBytes) return `pesa más de ${Math.ceil(maxBytes / BYTES_PER_MB)} MB`;
  return null;
}
