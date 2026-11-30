// Keeps the app version in step across package.json and the Rust crate.
// package.json is the source of truth; tauri.conf.json reads it from there.
//
//   node scripts/version.mjs bump 0.2.0    set the version everywhere
//   node scripts/version.mjs check v0.2.0  exit 1 unless the tag matches
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Strict semver (no leading zeros, no empty prerelease parts), so Cargo accepts it.
const NUM = "(?:0|[1-9]\\d*)";
const PRE_ID = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const SEMVER = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-${PRE_ID}(?:\\.${PRE_ID})*)?$`);
const CRATE = "git-r-done";

export function isVersion(v) {
  return SEMVER.test(v);
}

export function setJsonVersion(text, version) {
  const data = JSON.parse(text);
  data.version = version;
  // package-lock.json repeats the root version under packages[""].
  if (data.packages?.[""]) data.packages[""].version = version;
  return JSON.stringify(data, null, 2) + "\n";
}

export function readCargoTomlVersion(text) {
  const pkg = text.match(/\[package\][\s\S]*?(?=\n\[|$)/);
  const m = pkg?.[0].match(/^version\s*=\s*"([^"]+)"/m);
  if (!m) throw new Error("No version in Cargo.toml [package]");
  return m[1];
}

export function setCargoTomlVersion(text, version) {
  readCargoTomlVersion(text); // throws if missing
  return text.replace(/(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m, `$1${version}$2`);
}

export function setCargoLockVersion(text, version) {
  const re = new RegExp(`(name = "${CRATE}"\\r?\\nversion = ")[^"]+(")`);
  if (!re.test(text)) throw new Error(`No ${CRATE} entry in Cargo.lock`);
  return text.replace(re, `$1${version}$2`);
}

// Returns a list of problems; empty means the tag matches every version.
export function checkTag(tag, versions) {
  const want = tag.replace(/^v/, "");
  return Object.entries(versions)
    .filter(([, v]) => v !== want)
    .map(([file, v]) => `${file} has ${v}, tag ${tag} wants ${want}`);
}

function main([cmd, arg]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const path = (p) => join(root, p);
  const read = (p) => readFileSync(path(p), "utf8");
  const write = (p, t) => writeFileSync(path(p), t);

  if (cmd === "bump" && arg && isVersion(arg)) {
    write("package.json", setJsonVersion(read("package.json"), arg));
    write("package-lock.json", setJsonVersion(read("package-lock.json"), arg));
    write("src-tauri/Cargo.toml", setCargoTomlVersion(read("src-tauri/Cargo.toml"), arg));
    write("src-tauri/Cargo.lock", setCargoLockVersion(read("src-tauri/Cargo.lock"), arg));
    console.log(`Version set to ${arg}. Commit, then tag v${arg} and push the tag.`);
    return 0;
  }
  if (cmd === "check" && arg) {
    const problems = checkTag(arg, {
      "package.json": JSON.parse(read("package.json")).version,
      "src-tauri/Cargo.toml": readCargoTomlVersion(read("src-tauri/Cargo.toml")),
    });
    problems.forEach((p) => console.error(p));
    if (problems.length === 0) console.log(`${arg} matches the app version.`);
    return problems.length === 0 ? 0 : 1;
  }
  console.error("Usage: node scripts/version.mjs bump <x.y.z> | check <tag>");
  return 2;
}

const self = fileURLToPath(import.meta.url).toLowerCase();
if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === self) {
  process.exit(main(process.argv.slice(2)));
}
