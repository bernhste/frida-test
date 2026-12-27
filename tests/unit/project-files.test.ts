import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

let home = "/nowhere";
jest.mock("node:os", () => ({ ...(jest.requireActual("node:os") as object), homedir: () => home }));

const { findProjectRoots, followLinks, isInside, refuseLinkOutOfProject } =
  require("../../src/host/project-files.js") as typeof import("../../src/host/project-files.js");

let root: string;
const originalCwd = process.cwd();
const write = async (name: string, text = "{}") => {
  await mkdir(path.dirname(path.join(root, name)), { recursive: true });
  await writeFile(path.join(root, name), text);
};
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "project-")));
  home = root;
});
afterEach(async () => {
  process.chdir(originalCwd);
  await rm(root, { recursive: true, force: true });
});

it("knows what is inside a folder", () => {
  expect(["/a", "/a/b", "/a/..b"].every((file) => isInside(file, ["/x", "/a"]))).toBe(true);
  expect(["/", "/ab", "/a/../b"].some((file) => isInside(path.normalize(file), ["/a"]))).toBe(false);
});

describe("findProjectRoots", () => {
  const roots = (dir: string) => findProjectRoots(path.join(root, dir))?.map((found) => path.relative(root, found));

  it.each([
    ["package.json", '{"workspaces":["packages/*"]}'],
    ["pnpm-workspace.yaml", "packages: []"],
  ])("finds the package and the workspace with a %s around it", async (name, text) => {
    await write(`ws/${name}`, text);
    await write("ws/packages/a/package.json");
    await write("ws/packages/a/tests/a.test.ts");
    expect(roots("ws/packages/a/tests")).toEqual(["ws/packages/a", "ws"]);
  });

  it("finds only the nearest folder that frida-test is installed in, also from a package below it", async () => {
    await write("ws/package.json", '{"workspaces":["*"]}');
    await write("ws/node_modules/frida-test/package.json");
    await write("ws/app/node_modules/frida-test/package.json");
    await write("ws/app/testing/package.json");
    await write("ws/other/package.json");
    expect(roots("ws/app/testing")).toEqual(["ws/app"]);
    expect(roots("ws/other")).toEqual(["ws"]);
  });

  it("ignores a frida-test installed around the repository or in the home folder", async () => {
    await write("node_modules/frida-test/package.json");
    await write("a/package.json");
    expect(roots("a")).toEqual(["a"]);
    await write("ws/node_modules/frida-test/package.json");
    await write("ws/clone/.git/HEAD");
    await write("ws/clone/package.json");
    expect(roots("ws/clone")).toEqual(["ws/clone"]);
  });

  it("doesn't look around the repository", async () => {
    await write("ws/package.json", '{"workspaces":["*"]}');
    await write("ws/clone/.git/HEAD");
    await write("ws/clone/tests/a.test.ts");
    expect(roots("ws/clone/tests")).toEqual(["ws/clone"]);
    await write("ws/clone/package.json");
    expect(roots("ws/clone/tests")).toEqual(["ws/clone"]);
  });

  it("doesn't take the home folder for the project because of a file in it", async () => {
    await write("package.json", '{"workspaces":["*"]}');
    await write("download/a.test.ts");
    expect(roots("download")).toBeUndefined();
    expect(roots("")).toEqual([""]);
  });
});

describe("symbolic links", () => {
  beforeEach(async () => {
    await write("project/package.json");
    await write("project/out/real.json");
    await write("outside/target.json");
    process.chdir(path.join(root, "project"));
  });

  it("are followed to a target that doesn't exist, and '..' starts from the target of a link", async () => {
    await symlink("../outside/new.json", "dangling.json");
    await symlink("../outside", "dir");
    expect(followLinks("dangling.json")).toEqual({ target: path.join(root, "outside/new.json"), links: [path.join(root, "project/dangling.json")] });
    expect(followLinks("dir/../x.json").target).toBe(path.join(root, "x.json"));
    await symlink("loop", "loop");
    expect(() => followLinks("loop")).toThrow(/Too many symbolic links/);
  });

  it("that lead out of the project are refused as output, with every way to name them", async () => {
    await symlink("../outside/target.json", "file.json");
    await symlink("../outside/new.json", "dangling.json");
    await symlink(path.join(root, "outside"), "dir");
    await symlink("dir", "chain");
    for (const file of ["file.json", "dangling.json", "dir/x.json", "chain/new/x.json", "dir/../x.json", path.join(root, "project/file.json")]) {
      expect(() => refuseLinkOutOfProject(file)).toThrow(/leads out of the project/);
    }
  });

  it("are accepted inside the project and outside of it", async () => {
    await symlink("out", "inside");
    await symlink(path.join(root, "outside"), path.join(root, "elsewhere"));
    for (const file of ["inside/x.json", "out/real.json", "new/x.json", "../elsewhere/x.json", "../outside/x.json", "/dev/stdout"]) {
      expect(() => refuseLinkOutOfProject(file)).not.toThrow();
    }
  });
});
