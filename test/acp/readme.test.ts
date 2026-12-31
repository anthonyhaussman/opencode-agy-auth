import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const readme = readFileSync(path.join(root, "README.md"), "utf8");

describe("README", () => {
  it("readme_discloses_risks", () => {
    for (const needle of [
      "agy plugin uninstall opencode-bridge",
      "~/.gemini/config/plugins",
      "read_file",
      "OpenCode permission rules",
      "same version of this plugin",
      "~/.gemini/antigravity-cli/mcp/opencode-bridge_bridge",
      "GEMINI_API_KEY",
      "1.5.10",
    ]) {
      expect(readme, needle).toContain(needle);
    }
    expect(readme).not.toContain(String.fromCharCode(0x2014));
  });

  it("documents requirements and runtime notes", () => {
    for (const needle of [
      "OpenCode >= 2.4.0",
      "OPENCODE_AGY_PATH",
      "google-agy-acp",
      "170 s",
      "5 minutes",
      "toolTimeout",
      "OPENCODE_AGY_TOOL_TIMEOUT_MS",
    ]) {
      expect(readme, needle).toContain(needle);
    }
  });

  it("no longer documents the v1 runtime", () => {
    expect(readme).not.toMatch(/OpenCode v1|server\(options\)/);
  });

  it("documents cleanup disposer in process lifetime", () => {
    expect(readme).not.toContain("has no disposer");
    expect(readme).toContain("cleanup disposer");
  });

  it("documents installation, provider connection, and model selection", () => {
    for (const needle of [
      "opencode plugin add @anthonyhaussman/opencode-agy-auth",
      "@anthonyhaussman/opencode-agy-auth@latest",
      "opencode plugin list",
      "opencode plugin update",
      "agy --version",
      "opencode auth login google-agy-acp",
      "/connect",
      "Antigravity CLI (ACP)",
      "/models",
      "opencode models",
    ]) {
      expect(readme, needle).toContain(needle);
    }
  });

  it("uses OpenCode v2 plugins config key and CLI pre-release install", () => {
    expect(readme).toContain('"plugins"');
    expect(readme).not.toMatch(/"plugin"\s*:/);
    expect(readme).toContain("opencode plugin add @anthonyhaussman/opencode-agy-auth@alpha");
    expect(readme).not.toContain("npm install @anthonyhaussman/opencode-agy-auth");
  });

  it("documents background service env and CLI model listing", () => {
    expect(readme).toContain("opencode service set env OPENCODE_AGY_PATH");
    expect(readme).toContain("--standalone");
    expect(readme).toMatch(/`opencode models`[^\n]*`google-agy-acp\/<model>`/);
    expect(readme).toContain("opencode run --model");
  });

  it("documents external Google login via agy login instead of agy acp --login", () => {
    expect(readme).toContain("`agy login`");
    expect(readme).not.toContain("agy acp --login");
  });

  it("documents working quota support via opencode-quota >= v6.4.0", () => {
    for (const needle of [
      "@slkiser/opencode-quota",
      "opencode plugin add @slkiser/opencode-quota",
      "https://github.com/slkiser/opencode-quota/releases/tag/v6.4.0",
      "https://github.com/slkiser/opencode-quota/blob/main/docs/readme/providers.md#google-agy-acp",
      "agy usage --json",
    ]) {
      expect(readme, needle).toContain(needle);
    }
    expect(readme).not.toContain("slkiser/opencode-quota/pull/555");
    expect(readme).not.toContain("is proposed in");
  });

  it("documents personal Google login Terms of Service caveat", () => {
    for (const needle of [
      "https://antigravity.google/terms",
      "raw model proxy",
      "one-time appeal",
      "Antigravity access only",
    ]) {
      expect(readme, needle).toContain(needle);
    }
  });
});
