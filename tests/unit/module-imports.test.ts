import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ModuleGraph, resolveLocalImport, scanImports } from "../../src/host/module-imports.js";

describe("scanImports", () => {
  const scan = (source: string) => scanImports(source).imports.map(({ kind, specifier }) => `${kind} ${specifier}`);

  it.each([
    ['import "./a.js"', "run ./a.js"],
    ["import'./a.js';", "run ./a.js"],
    ['import a from "./a.js"', "names ./a.js"],
    ['import * as a from "./a.js"', "names ./a.js"],
    ['import a, { b, type C } from "./a.js"', "names ./a.js"],
    ['import {\n  b as c, // "x"\n} /* from */ from "./a.js"', "names ./a.js"],
    ['import type from "./a.js"', "names ./a.js"],
    ['import { type as x } from "./a.js"', "names ./a.js"],
    ['import a from "./a.json" with { type: "json" }', "names ./a.json"],
    ['export * from "./a.js"', "reexport ./a.js"],
    ['export * as ns from "./a.js"', "reexport ./a.js"],
    ['export { a, b as default } from "./a.js"', "reexport ./a.js"],
    ['const a = b / c; import "./a.js"; d / e', "run ./a.js"],
    ['const r = /["`{/*]/g; import "./a.js"', "run ./a.js"],
    ['const t = `${`${"}"}`}`; import "./a.js"', "run ./a.js"],
    ['export { a }\nimport "./a.js"', "run ./a.js"],
  ])("finds the import of %j", (source, expected) => {
    expect(scan(source)).toEqual([expected]);
  });

  it.each([
    '// import "./a.js"',
    '/* import "./a.js" **/',
    "const s = 'import \"./a.js\"'",
    'const t = `\nimport "./a.js"\n${1}\nimport "./b.js"`',
    'import type { A } from "./a.js"',
    'import type A from "./a.js"',
    'import { type A, type B as C } from "./a.js"',
    'export type { A } from "./a.js"',
    'export type * from "./a.js"',
    'const a = import("./a.js")',
    "import.meta.url",
    'object.import; "./a.js"',
    'export const from = "./a.js"',
    'declare module "x" { import "./a.js" }',
  ])("finds none in %j", (source) => {
    expect(scan(source)).toEqual([]);
  });

  it("tells whether a file declares an enum", () => {
    expect(scanImports("export const enum A { B }").declaresEnum).toBe(true);
    expect(scanImports('// enum A\nconst a = { enum: 1 }; a.enum; "enum A"').declaresEnum).toBe(false);
  });
});

describe("local imports", () => {
  let root: string;
  const write = async (name: string, text = "") => {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
    return join(root, name);
  };
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "imports-")));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("are found as the compiler finds them", async () => {
    for (const name of ["a.ts", "both.js", "both.ts", "m.mts", "dir/index.ts", "data.json"]) await write(name);
    const resolve = (specifier: string) => resolveLocalImport(join(root, "x.test.ts"), specifier)?.slice(root.length + 1);
    expect(["./a.js", "./a.ts", "./a", "./both.js", "./both.ts", "./m.mjs", "./dir", "./data.json", "./nowhere.js", "package"].map(resolve)).toEqual([
      "a.ts",
      "a.ts",
      "a.ts",
      "both.js",
      "both.js",
      "m.mts",
      "dir/index.ts",
      "data.json",
      undefined,
      undefined,
    ]);
  });

  it("are listed in the order in which they run, also in a circle", async () => {
    const a = await write("a.ts", 'import "./b.js"; import "./c.js";');
    const b = await write("b.ts", 'import "./c.js"; import "./a.js";');
    const c = await write("c.ts");
    expect(new ModuleGraph().inOrder(a).map((module) => module.file)).toEqual([c, b, a]);
  });
});
