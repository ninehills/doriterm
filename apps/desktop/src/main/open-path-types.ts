/**
 * The document types "Open in default app" hands to the OS (#3411): lowercase, dot-prefixed extensions of files whose
 * default app shows them rather than runs them. Every other type is shown in its folder. A genuine document type
 * missing here is fixed by adding it; its failure mode is a reveal, never a launch.
 */
export const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set(
  [
    // Plain text and data
    [".txt", ".text", ".md", ".markdown", ".mdx", ".rst", ".adoc", ".asciidoc", ".org", ".tex", ".bib", ".log"],
    [".csv", ".tsv", ".json", ".jsonc", ".json5", ".jsonl", ".ndjson", ".geojson", ".yaml", ".yml", ".toml"],
    [".ini", ".cfg", ".conf", ".properties", ".env", ".xml", ".xsd", ".xsl", ".plist", ".strings", ".po", ".pot"],
    [".srt", ".vtt", ".ass", ".diff", ".patch", ".lock", ".sum"],
    // Compiled-language source, markup and styles
    [".ts", ".tsx", ".mts", ".cts", ".jsx", ".mjs", ".cjs", ".css", ".scss", ".sass", ".less", ".html", ".htm"],
    [".xhtml", ".vue", ".svelte", ".astro", ".go", ".rs", ".c", ".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"],
    [".m", ".mm", ".swift", ".kt", ".java", ".scala", ".clj", ".cljs", ".edn", ".cs", ".vb", ".fs", ".dart", ".zig"],
    [".nim", ".erl", ".hrl", ".hs", ".ml", ".mli", ".elm", ".sql", ".graphql", ".gql", ".proto", ".thrift", ".tf"],
    [".tfvars", ".hcl", ".nix", ".cmake", ".mk", ".bzl", ".bazel", ".sol", ".asm", ".s", ".wat", ".cu", ".glsl"],
    [".hlsl", ".wgsl", ".metal", ".ipynb", ".gradle", ".rmd", ".qmd"],
    // Documents
    [".pdf", ".rtf", ".doc", ".docx", ".dot", ".dotx", ".xls", ".xlsx", ".xlt", ".xltx", ".ppt", ".pptx", ".potx"],
    [".pps", ".ppsx", ".odt", ".ods", ".odp", ".odg", ".pages", ".numbers", ".key", ".epub", ".eml", ".msg", ".ics"],
    [".vcf"],
    // Images
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".heic", ".heif", ".avif", ".ico", ".icns"],
    [".svg", ".psd", ".ai", ".eps", ".raw", ".dng", ".cr2", ".cr3", ".nef", ".arw", ".orf", ".rw2", ".xcf"],
    [".sketch", ".fig"],
    // Audio and video
    [".mp3", ".wav", ".flac", ".aac", ".m4a", ".ogg", ".oga", ".opus", ".aiff", ".aif", ".mid", ".midi", ".mp4"],
    [".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".mpg", ".mpeg", ".3gp"],
    // Archives and fonts
    [".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".zst", ".7z", ".rar", ".cab", ".ttf", ".otf", ".woff", ".woff2"],
  ].flat(),
);

/**
 * Sources of interpreted languages: macOS and Linux open them in an editor, while the common Windows interpreter
 * installers register the interpreter as their open handler, so on Windows they are shown in their folder.
 */
export const POSIX_DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set(
  [[".lua", ".tcl", ".php", ".r", ".jl", ".exs", ".kts", ".groovy", ".fsx", ".csx"]].flat(),
);

const POSIX_DOCUMENTS: ReadonlySet<string> = new Set([...DOCUMENT_EXTENSIONS, ...POSIX_DOCUMENT_EXTENSIONS]);

/** The types opened on `platform`; Windows and any platform not named here get the strict set. */
export const documentExtensions = (platform: NodeJS.Platform): ReadonlySet<string> =>
  platform === "darwin" || platform === "linux" ? POSIX_DOCUMENTS : DOCUMENT_EXTENSIONS;
