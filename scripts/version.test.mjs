import {
  checkTag,
  isVersion,
  readCargoTomlVersion,
  setCargoLockVersion,
  setCargoTomlVersion,
  setJsonVersion,
} from "./version.mjs";

const toml = `[package]
name = "git-r-done"
version = "0.1.0"
edition = "2024"

[dependencies]
serde = { version = "1" }
`;

const lock = `[[package]]
name = "getrandom"
version = "0.1.0"

[[package]]
name = "git-r-done"
version = "0.1.0"
dependencies = [
`;

describe("version script", () => {
  it("accepts semver and rejects anything else", () => {
    expect(isVersion("1.2.3")).toBe(true);
    expect(isVersion("1.2.3-beta.1")).toBe(true);
    expect(isVersion("v1.2.3")).toBe(false);
    expect(isVersion("1.2")).toBe(false);
    expect(isVersion("0.10.0")).toBe(true);
    expect(isVersion("1.2.3-rc.0")).toBe(true);
    expect(isVersion("01.2.3")).toBe(false);
    expect(isVersion("1.2.3-beta..1")).toBe(false);
    expect(isVersion("1.2.3-01")).toBe(false);
    expect(isVersion("1.2.3-")).toBe(false);
  });

  it("sets package.json and both package-lock.json versions", () => {
    const out = JSON.parse(
      setJsonVersion(
        JSON.stringify({ version: "0.1.0", packages: { "": { version: "0.1.0" }, "node_modules/x": { version: "9.9.9" } } }),
        "0.2.0",
      ),
    );
    expect(out.version).toBe("0.2.0");
    expect(out.packages[""].version).toBe("0.2.0");
    expect(out.packages["node_modules/x"].version).toBe("9.9.9");
  });

  it("changes only the [package] version in Cargo.toml", () => {
    const out = setCargoTomlVersion(toml, "0.2.0");
    expect(readCargoTomlVersion(out)).toBe("0.2.0");
    expect(out).toContain('serde = { version = "1" }');
  });

  it("changes only the app's entry in Cargo.lock", () => {
    const out = setCargoLockVersion(lock, "0.2.0");
    expect(out).toContain('name = "getrandom"\nversion = "0.1.0"');
    expect(out).toContain('name = "git-r-done"\nversion = "0.2.0"');
    expect(setCargoLockVersion(lock.replace(/\n/g, "\r\n"), "0.2.0")).toContain('version = "0.2.0"');
  });

  it("reports every file whose version differs from the tag", () => {
    expect(checkTag("v0.2.0", { a: "0.2.0", b: "0.2.0" })).toEqual([]);
    expect(checkTag("v0.2.0", { a: "0.2.0", b: "0.1.0" })).toEqual(["b has 0.1.0, tag v0.2.0 wants 0.2.0"]);
  });
});
