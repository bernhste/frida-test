import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export interface StaticImport {
  specifier: string;
  // An import of names doesn't run the module when the compiler drops it because the names are only types or unused.
  kind: "run" | "names" | "reexport";
}

export interface ModuleImports {
  imports: StaticImport[];
  declaresEnum: boolean;
}

interface Token {
  type: "word" | "string" | "punctuation" | "other";
  text: string;
  depth: number;
}

const SPACE_OR_COMMENT = /(?:\s+|\/\/[^\n\r\u2028\u2029]*|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)+/y;
const WORD = /[\p{ID_Continue}$\u200c\u200d]+/uy;
const STRING = /"[^"\\\n]*(?:\\[^][^"\\\n]*)*"|'[^'\\\n]*(?:\\[^][^'\\\n]*)*'/y;
const TEMPLATE_PART = /[^`\\$]*(?:(?:\\[^]|\$(?!\{))[^`\\$]*)*(?:`|\$\{)/y;
const REGEX = /\/(?![*/])[^/\\[\n]*(?:(?:\\.|\[[^\]\\\n]*(?:\\.[^\]\\\n]*)*\])[^/\\[\n]*)*\/[\p{ID_Continue}]*/uy;
const WORDS_BEFORE_REGEX = new Set("await case delete do else in instanceof new of return throw typeof void yield".split(" "));

function matchAt(pattern: RegExp, source: string, index: number): string | undefined {
  pattern.lastIndex = index;
  return pattern.exec(source)?.[0];
}

function canStartRegex(previous: Token | undefined): boolean {
  if (previous === undefined) return true;
  if (previous.type === "word") return WORDS_BEFORE_REGEX.has(previous.text);
  return previous.type === "punctuation" && previous.text !== ")" && previous.text !== "]";
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const brackets: string[] = [];
  let index = 0;
  const take = (type: Token["type"], text: string) => {
    tokens.push({ type, text, depth: brackets.length });
    index += text.length;
  };
  const takeTemplatePart = (start: string) => {
    const part = matchAt(TEMPLATE_PART, source, index + 1);
    take("other", start + (part ?? ""));
    if (part?.endsWith("${")) brackets.push("${");
  };

  while (index < source.length) {
    index += matchAt(SPACE_OR_COMMENT, source, index)?.length ?? 0;
    if (index >= source.length) break;
    const char = source[index];
    const word = matchAt(WORD, source, index);
    const string = matchAt(STRING, source, index);
    const regex = char === "/" && canStartRegex(tokens.at(-1)) ? matchAt(REGEX, source, index) : undefined;
    if (word !== undefined) take("word", word);
    else if (string !== undefined) take("string", string);
    else if (regex !== undefined) take("other", regex);
    else if (char === "`") takeTemplatePart(char);
    else if ("([{".includes(char)) {
      take("punctuation", char);
      brackets.push(char);
    } else if (")]}".includes(char)) {
      if (brackets.pop() === "${") takeTemplatePart(char);
      else take("punctuation", char);
    } else take("punctuation", char);
  }
  return tokens;
}

// `{ type A, type B as C }`; "type" alone and `type as x` are names.
function namesOnlyTypes(words: Token[]): boolean {
  const names: string[][] = [[]];
  for (const { text } of words) {
    if (text === ",") names.push([]);
    else names.at(-1)!.push(text);
  }
  const filled = names.filter((name) => name.length > 0);
  return filled.length > 0 && filled.every(([first, second]) => first === "type" && second !== undefined && second !== "as");
}

function parseImport(tokens: Token[], start: number): StaticImport | undefined {
  const isExport = tokens[start].text === "export";
  const first = tokens[start + 1];
  if (first === undefined) return undefined;
  if (!isExport && first.type === "string") return { specifier: first.text.slice(1, -1), kind: "run" };
  if (isExport ? !/^(?:\*|\{|type)$/.test(first.text) : first.type !== "word" && first.text !== "{" && first.text !== "*") return undefined;

  const second = tokens[start + 2];
  if (first.text === "type" && (second?.text === "{" || second?.text === "*" || (second?.type === "word" && second.text !== "from")))
    return undefined;

  // Only names, commas, stars and braces can stand in front of `from "module"`.
  let end = start + 1;
  while (tokens[end] !== undefined && !(tokens[end].text === "from" && tokens[end + 1]?.type === "string")) {
    const { type, text } = tokens[end];
    if (type === "other" || (type === "punctuation" && !"{},*".includes(text)) || tokens[end - 1].text === "}") return undefined;
    end += 1;
  }
  if (tokens[end] === undefined) return undefined;
  if (first.text === "{" && namesOnlyTypes(tokens.slice(start + 2, end - 1))) return undefined;
  return { specifier: tokens[end + 1].text.slice(1, -1), kind: isExport ? "reexport" : "names" };
}

export function scanImports(source: string): ModuleImports {
  const tokens = tokenize(source);
  const imports: StaticImport[] = [];
  let declaresEnum = false;
  tokens.forEach((token, i) => {
    if (token.type !== "word" || tokens[i - 1]?.text === ".") return;
    if (token.text === "enum" && tokens[i + 1]?.type === "word") declaresEnum = true;
    if (token.depth > 0 || (token.text !== "import" && token.text !== "export")) return;
    const found = parseImport(tokens, i);
    if (found !== undefined) imports.push(found);
  });
  return { imports, declaresEnum };
}

function isFile(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

const TRIED_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".css", ".json"];
const SOURCES_OF: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".jsx": [".ts", ".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };
const OUTPUT_OF: Record<string, string> = { ".ts": ".js", ".tsx": ".js", ".mts": ".mjs", ".cts": ".cjs" };

// Finds the same file as the compiler, in the same order: TypeScript turns "./a.ts" into "./a.js", which finds a.js before a.ts.
export function resolveLocalImport(importer: string, specifier: string): string | undefined {
  if (!/^\.\.?(?:\/|$)/.test(specifier) && !path.isAbsolute(specifier)) return undefined;
  const target = path.resolve(path.dirname(importer), specifier);
  const extension = path.extname(target);
  const base = target.slice(0, target.length - extension.length);
  const asOutput = importer.endsWith(".ts") && OUTPUT_OF[extension] !== undefined ? [base + OUTPUT_OF[extension]] : [];
  const candidates = [
    ...asOutput,
    target,
    ...TRIED_EXTENSIONS.map((ext) => target + ext),
    ...(SOURCES_OF[extension] ?? []).map((ext) => base + ext),
    ...TRIED_EXTENSIONS.map((ext) => path.join(target, `index${ext}`)),
  ];
  const found = candidates.find(isFile);
  return found === undefined ? undefined : realpathSync(found);
}

export interface LocalModule extends ModuleImports {
  file: string;
  targets: { import: StaticImport; file: string | undefined }[];
}

export class ModuleGraph {
  private readonly modules = new Map<string, LocalModule>();

  get(file: string): LocalModule {
    let module = this.modules.get(file);
    if (module === undefined) {
      const scanned = /\.[cm]?[jt]sx?$/.test(file) ? scanImports(readFileSync(file, "utf8")) : { imports: [], declaresEnum: false };
      module = { ...scanned, file, targets: scanned.imports.map((item) => ({ import: item, file: resolveLocalImport(file, item.specifier) })) };
      this.modules.set(file, module);
    }
    return module;
  }

  // The files below and the file itself, in the order in which they run.
  inOrder(file: string, follows: (target: string, item: StaticImport) => boolean = () => true, seen = new Set<string>()): LocalModule[] {
    if (seen.has(file)) return [];
    seen.add(file);
    const module = this.get(file);
    const below = module.targets.flatMap((target) =>
      target.file !== undefined && follows(target.file, target.import) ? this.inOrder(target.file, follows, seen) : [],
    );
    return [...below, module];
  }
}
