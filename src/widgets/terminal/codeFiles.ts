// Which files open in the code editor, and the language each one is shown as. The server's list of source files
// (`CODE_EXTENSIONS` and `CODE_NAMES` in `project_files.rs`) is the same one: `codeFiles.test.ts` fails when they differ.

/** The language Monaco shows a file as; `plaintext` has no highlighting. */
export const PLAIN_TEXT = "plaintext";

const BY_EXTENSION: Readonly<Record<string, string>> = {
  cs: "csharp", csx: "csharp",
  razor: "razor", cshtml: "razor",
  csproj: "xml", vbproj: "xml", fsproj: "xml", props: "xml", targets: "xml", slnx: "xml", config: "xml", resx: "xml", xaml: "xml", xml: "xml",
  sln: PLAIN_TEXT,
  rs: "rust",
  toml: "ini", ini: "ini",
  ts: "typescript", tsx: "typescript",
  // JSON has no tokenizer of its own without its language worker, which is not loaded: JavaScript's reads it well.
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", json: "javascript", jsonc: "javascript",
  yml: "yaml", yaml: "yaml",
  html: "html", htm: "html", vue: "html", svelte: "html",
  css: "css", scss: "scss", less: "less",
  sql: "sql",
  sh: "shell", bash: "shell",
  ps1: "powershell", psm1: "powershell",
  bat: "bat", cmd: "bat",
  py: "python",
  go: "go",
  java: "java", gradle: PLAIN_TEXT,
  kt: "kotlin",
  c: "cpp", h: "cpp", cpp: "cpp", hpp: "cpp",
  php: "php",
  rb: "ruby",
  swift: "swift",
  lua: "lua",
  proto: "protobuf",
  graphql: "graphql",
  tf: "hcl",
};

/** Files known by their whole name (lower case), with no extension or only a leading dot. */
const BY_NAME: Readonly<Record<string, string>> = {
  dockerfile: "dockerfile",
  makefile: PLAIN_TEXT,
  license: PLAIN_TEXT,
  ".gitignore": "ini", ".gitattributes": "ini", ".dockerignore": "ini", ".editorconfig": "ini", ".gitmodules": "ini", ".gitleaksignore": "ini",
};

export const CODE_EXTENSIONS: readonly string[] = Object.keys(BY_EXTENSION);
export const CODE_NAMES: readonly string[] = Object.keys(BY_NAME);

/** The language of a source file the editor shows, from its name; `null` for any other file. */
export function codeLanguageOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(BY_NAME, name)) return BY_NAME[name];
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot + 1);
  return Object.prototype.hasOwnProperty.call(BY_EXTENSION, extension) ? BY_EXTENSION[extension] : null;
}
