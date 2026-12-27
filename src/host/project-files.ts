import { existsSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { escapeControlChars } from "./sanitize.js";

const MAX_LINKS = 40;

export function isInside(file: string, dirs: string[]): boolean {
  return dirs.some((dir) => {
    const relative = path.relative(dir, file);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  });
}

export function findUp(startDir: string, matches: (dir: string) => boolean): string | undefined {
  for (let dir = startDir; ; dir = path.dirname(dir)) {
    if (matches(dir)) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

export function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function isWorkspaceRoot(dir: string): boolean {
  return existsSync(path.join(dir, "pnpm-workspace.yaml")) || readJson(path.join(dir, "package.json"))?.workspaces !== undefined;
}

function realHome(): string {
  try {
    return realpathSync(homedir());
  } catch {
    return homedir();
  }
}

// The folders whose files belong to the project around startDir: the one that frida-test is installed in, or without a local
// install (e.g. a global one) the package and the workspace that it is part of.
export function findProjectRoots(startDir: string): string[] | undefined {
  const dir = realpathSync(startDir);
  const home = realHome();
  // A package.json that lies in the home folder by accident doesn't make everything below it one project.
  const isTooWide = (root: string) => root !== dir && isInside(home, [root]);
  const repository = findUp(dir, (parent) => existsSync(path.join(parent, ".git")));
  // A cloned repository is not part of a package or workspace that happens to be around it.
  const belongs = (root: string | undefined): root is string =>
    root !== undefined && !isTooWide(root) && (repository === undefined || isInside(root, [repository]));

  const installation = findUp(dir, (parent) => existsSync(path.join(parent, "node_modules", "frida-test", "package.json")));
  if (belongs(installation)) return [installation];

  const project = [findUp(dir, (parent) => existsSync(path.join(parent, "package.json"))), repository].find(belongs);
  if (project === undefined) return undefined;
  const workspace = findUp(project, isWorkspaceRoot);
  return belongs(workspace) && workspace !== project ? [project, workspace] : [project];
}

export interface FollowedPath {
  target: string;
  links: string[];
}

// Unlike realpath, this also follows a link to a file that doesn't exist: writing to such a link creates its target.
export function followLinks(file: string): FollowedPath {
  const absolute = path.isAbsolute(file) ? file : `${process.cwd()}${path.sep}${file}`;
  const segments = (text: string) => text.split(path.sep === "\\" ? /[\\/]/ : "/");
  const links: string[] = [];
  let current = path.parse(absolute).root;
  let rest = segments(absolute.slice(current.length));
  while (rest.length > 0) {
    const [name, ...others] = rest;
    rest = others;
    // A ".." after a link leads out of the target of the link, so it can't be resolved in the text before.
    const next = path.join(current, name);
    let link: string | undefined;
    if (name !== "" && name !== "." && name !== "..") {
      try {
        link = readlinkSync(next);
      } catch {}
    }
    if (link === undefined) {
      current = next;
      continue;
    }
    links.push(next);
    if (links.length > MAX_LINKS) throw new Error(`Too many symbolic links in "${escapeControlChars(file)}"`);
    const { root } = path.parse(link);
    if (path.isAbsolute(link)) current = root;
    rest = [...segments(path.isAbsolute(link) ? link.slice(root.length) : link), ...rest];
  }
  return { target: current, links };
}

// A repository must not be able to make frida-test overwrite a file of the user, wherever the user tells it to write.
export function refuseLinkOutOfProject(file: string): void {
  const roots = findProjectRoots(process.cwd()) ?? [realpathSync(process.cwd())];
  const { target, links } = followLinks(file);
  const link = links.find((location) => isInside(location, roots));
  if (link === undefined || isInside(target, roots)) return;
  throw new Error(
    `Can't write to "${escapeControlChars(file)}": the symbolic link "${escapeControlChars(link)}" leads out of the project, to ` +
      `"${escapeControlChars(target)}". Remove the link, or name the target itself.`,
  );
}
