import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compareVersions,
  defaultExec,
  listAgyModels,
  parseAgyModelsOutput,
  probeAgy,
  resolveAgyPath,
} from "../../src/acp/binary";
import { MODELS_EXEC_TIMEOUT_MS } from "../../src/acp/constants";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "agy-bin-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function makeExe(name: string, mode = 0o755): Promise<string> {
  const p = path.join(dir, name);
  await writeFile(p, "#!/bin/sh\necho hi\n");
  await chmod(p, mode);
  return p;
}

describe("compareVersions", () => {
  it("compares", () => {
    expect(compareVersions("1.5.10", "1.5.10")).toBe(0);
    expect(compareVersions("1.5.10", "1.5.9")).toBeGreaterThan(0);
    expect(compareVersions("1.4.99", "1.5.0")).toBeLessThan(0);
    expect(compareVersions("1.5", "1.5.0")).toBe(0);
  });
});

describe("resolveAgyPath", () => {
  it("prefers OPENCODE_AGY_PATH when executable", async () => {
    const p = await makeExe("custom-agy");
    expect(await resolveAgyPath({ OPENCODE_AGY_PATH: p, PATH: "" })).toBe(p);
  });

  it("falls back to PATH when override is not executable", async () => {
    const bad = await makeExe("bad", 0o644);
    const emptyDir = await mkdtemp(path.join(os.tmpdir(), "agy-empty-"));
    try {
      expect(await resolveAgyPath({ OPENCODE_AGY_PATH: bad, PATH: emptyDir })).toBeNull();
      const good = await makeExe("agy");
      expect(await resolveAgyPath({ OPENCODE_AGY_PATH: bad, PATH: dir })).toBe(good);
    } finally {
      await rm(emptyDir, { recursive: true, force: true });
    }
  });

  it("finds agy on PATH, skipping empty entries", async () => {
    const good = await makeExe("agy");
    expect(await resolveAgyPath({ PATH: ["", dir].join(path.delimiter) })).toBe(good);
  });

  it("returns null when nothing found or PATH unset", async () => {
    expect(await resolveAgyPath({ PATH: dir })).toBeNull();
    expect(await resolveAgyPath({})).toBeNull();
  });

  it("uses process.env by default", async () => {
    await resolveAgyPath();
  });

  it("ignores directories named agy on POSIX", async () => {
    await mkdir(path.join(dir, "agy"));
    expect(await resolveAgyPath({ PATH: dir }, "linux")).toBeNull();
    expect(await resolveAgyPath({ OPENCODE_AGY_PATH: path.join(dir, "agy"), PATH: "" }, "linux")).toBeNull();
  });

  it("follows symlinks to executable files", async () => {
    const target = await makeExe("real-agy");
    const link = path.join(dir, "agy");
    await symlink(target, link);
    expect(await resolveAgyPath({ PATH: dir }, "linux")).toBe(link);
  });

  it("finds agy.exe on win32 via PATH with semicolon delimiter and PATHEXT", async () => {
    const exe = await makeExe("agy.exe", 0o644);
    const otherDir = await mkdtemp(path.join(os.tmpdir(), "agy-other-"));
    try {
      const env = { PATH: `${otherDir};${dir}`, PATHEXT: ".EXE;.CMD" };
      expect(await resolveAgyPath(env, "win32")).toBe(exe);
    } finally {
      await rm(otherDir, { recursive: true, force: true });
    }
  });

  it("handles win32 Path casing, quoted PATH entries, and Pathext order/dedup for direct binaries", async () => {
    const com = await makeExe("agy.com", 0o644);
    await makeExe("agy.exe", 0o644);
    await makeExe("agy.bat", 0o644);
    await makeExe("agy.cmd", 0o644);
    expect(
      await resolveAgyPath({ Path: `"${dir}";""`, Pathext: "cmd; com ; .EXE ; .COM ; .BAT ; " }, "win32"),
    ).toBe(com);
    expect(await resolveAgyPath({ PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" }, "win32")).toBe(com);
  });

  it("skips .cmd, .bat, .vbs, and bare agy shims on win32 PATH in favor of agy.exe", async () => {
    const shimDir = await mkdtemp(path.join(os.tmpdir(), "agy-shims-"));
    try {
      for (const name of ["agy", "agy.cmd", "agy.bat", "agy.vbs"]) {
        await writeFile(path.join(shimDir, name), "shim");
      }
      const exe = await makeExe("agy.exe", 0o644);
      const env = {
        PATH: `${shimDir};${dir}`,
        PATHEXT: ".CMD;.BAT;.VBS;.EXE;.COM",
      };
      expect(await resolveAgyPath(env, "win32")).toBe(exe);

      // Also skips shims on PATH and falls back to LOCALAPPDATA when no PATH entry has agy.exe/.com.
      const localAppData = path.join(dir, "localappdata");
      const localBin = path.join(localAppData, "agy", "bin");
      await mkdir(localBin, { recursive: true });
      const fallbackExe = path.join(localBin, "agy.exe");
      await writeFile(fallbackExe, "");
      expect(
        await resolveAgyPath(
          { PATH: shimDir, PATHEXT: ".CMD;.BAT;.VBS;.EXE;.COM", LOCALAPPDATA: localAppData },
          "win32",
        ),
      ).toBe(fallbackExe);

      // Without any .exe/.com anywhere, returns null rather than selecting shims or bare agy.
      expect(await resolveAgyPath({ PATH: shimDir, PATHEXT: ".CMD;.BAT;.VBS;.EXE" }, "win32")).toBeNull();
    } finally {
      await rm(shimDir, { recursive: true, force: true });
    }
  });

  it("falls back to .exe and .com when win32 PATHEXT has no directly spawnable extensions", async () => {
    const com = await makeExe("agy.com", 0o644);
    await makeExe("agy.cmd", 0o644);
    await makeExe("agy.bat", 0o644);
    expect(await resolveAgyPath({ PATH: dir, PATHEXT: ".CMD;.BAT" }, "win32")).toBe(com);

    const exe = await makeExe("agy.exe", 0o644);
    expect(await resolveAgyPath({ PATH: dir, PATHEXT: ".CMD;.BAT" }, "win32")).toBe(exe);
  });

  it("matches original uppercase extension case on win32 when lowercase does not exist", async () => {
    const upperExe = await makeExe("agy.EXE", 0o644);
    expect(await resolveAgyPath({ PATH: dir, PATHEXT: ".EXE;.CMD" }, "win32")).toBe(upperExe);
  });

  it("resolves win32 OPENCODE_AGY_PATH literal or without .exe suffix and skips appending when extension matches", async () => {
    const literal = await makeExe("explicit-agy", 0o644);
    expect(await resolveAgyPath({ OPENCODE_AGY_PATH: literal, PATH: "" }, "win32")).toBe(literal);

    const exe = await makeExe("custom-agy.exe", 0o644);
    await makeExe("custom-agy.cmd", 0o644);
    const base = path.join(dir, "custom-agy");
    expect(await resolveAgyPath({ OPENCODE_AGY_PATH: base, PATH: "", PATHEXT: ".CMD;.EXE" }, "win32")).toBe(exe);

    // When override already ends with a PATHEXT extension and does not exist, fall back cleanly.
    expect(
      await resolveAgyPath(
        { OPENCODE_AGY_PATH: path.join(dir, "missing.EXE"), PATH: "", PATHEXT: ".EXE;.CMD" },
        "win32",
      ),
    ).toBeNull();
  });

  it("falls back to LOCALAPPDATA and USERPROFILE on win32 when absent from PATH", async () => {
    const localAppData = path.join(dir, "localappdata");
    const userProfile = path.join(dir, "userprofile");
    const localBin = path.join(localAppData, "agy", "bin");
    const userBin = path.join(userProfile, ".local", "bin");
    await mkdir(localBin, { recursive: true });
    await mkdir(userBin, { recursive: true });
    const userExe = path.join(userBin, "agy.exe");
    await writeFile(userExe, "");

    expect(await resolveAgyPath({ PATH: "", LOCALAPPDATA: localAppData, USERPROFILE: userProfile }, "win32")).toBe(
      userExe,
    );

    const localExe = path.join(localBin, "agy.exe");
    await writeFile(localExe, "");
    expect(await resolveAgyPath({ PATH: "", LOCALAPPDATA: localAppData, USERPROFILE: userProfile }, "win32")).toBe(
      localExe,
    );
  });

  it("ignores directories named agy or agy.exe on win32", async () => {
    await mkdir(path.join(dir, "agy"));
    await mkdir(path.join(dir, "agy.exe"));
    expect(await resolveAgyPath({ PATH: dir, PATHEXT: ".EXE" }, "win32")).toBeNull();
  });
});

describe("probeAgy", () => {
  it("returns missing without a path", async () => {
    expect(await probeAgy({ PATH: dir })).toEqual({ status: "missing" });
  });

  it("returns too_old", async () => {
    const p = await makeExe("agy");
    const exec = async () => ({ stdout: "agy 1.5.9\n", stderr: "" });
    expect(await probeAgy({ PATH: dir }, exec)).toEqual({ status: "too_old", path: p, version: "1.5.9" });
  });

  it("returns ready", async () => {
    const p = await makeExe("agy");
    const exec = async (file: string, args: string[]) => {
      expect(file).toBe(p);
      expect(args).toEqual(["--version"]);
      return { stdout: "agy 1.5.10", stderr: "" };
    };
    expect(await probeAgy({ PATH: dir }, exec)).toEqual({ status: "ready", path: p, version: "1.5.10" });
  });

  it("returns failed when exec throws an Error", async () => {
    const p = await makeExe("agy");
    const exec = async () => {
      throw new Error("boom");
    };
    expect(await probeAgy({ PATH: dir }, exec)).toEqual({ status: "failed", path: p, error: "boom" });
  });

  it("returns failed when exec throws a non-Error", async () => {
    const p = await makeExe("agy");
    const exec = async () => {
      throw "nope";
    };
    expect(await probeAgy({ PATH: dir }, exec)).toEqual({ status: "failed", path: p, error: "nope" });
  });

  it("returns failed on unparseable version", async () => {
    const p = await makeExe("agy");
    const exec = async () => ({ stdout: "garbage", stderr: "" });
    const r = await probeAgy({ PATH: dir }, exec);
    expect(r).toMatchObject({ status: "failed", path: p });
    expect((r as { error: string }).error).toMatch(/version/i);
  });

  it("uses defaultExec and process env defaults", async () => {
    const p = await makeExe("agy");
    const r = await probeAgy({ OPENCODE_AGY_PATH: p });
    expect(r.status).toBe("failed");
  });
});

describe("defaultExec", () => {
  it("runs a binary without a shell", async () => {
    const p = await makeExe("echoer");
    const r = await defaultExec(p, [], { env: { PATH: "/usr/bin:/bin" } });
    expect(r.stdout).toContain("hi");
  });

  it("works without opts", async () => {
    const p = await makeExe("echoer2");
    const r = await defaultExec(p, []);
    expect(r.stdout).toContain("hi");
  });

  it("respects custom timeoutMs", async () => {
    const p = await makeExe("echoer3");
    const ok = await defaultExec(p, [], { timeoutMs: 5_000 });
    expect(ok.stdout).toContain("hi");

    await expect(
      defaultExec(process.execPath, ["-e", "setTimeout(() => {}, 1000)"], { timeoutMs: 80 }),
    ).rejects.toThrow();
  });
});

const MODELS_STDOUT = [
  "Fetching available models...",
  JSON.stringify({
    event: "command_result",
    command: {
      name: "models",
      data: {
        models: [
          { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" },
          { id: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (Medium)" },
          { id: "gemini-3.8-flash-low", label: "Gemini 3.8 Flash (Low)" },
          { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6 (Thinking)" },
          { id: "claude-opus-4-6-thinking", label: "Claude Opus 4.6 (Thinking)" },
          { id: "gpt-oss-120b-medium", label: "GPT-OSS 120B (Medium)" },
        ],
      },
    },
  }),
  JSON.stringify({ event: "result", result: { status: "SUCCESS" } }),
  "",
].join("\n");

function modelsLine(models: unknown[]): string {
  return `${JSON.stringify({ event: "command_result", command: { name: "models", data: { models } } })}\n`;
}

describe("parseAgyModelsOutput", () => {
  it("parses the command_result line", () => {
    const models = parseAgyModelsOutput(MODELS_STDOUT);
    expect(models).toHaveLength(6);
    expect(models?.[0]).toEqual({ modelId: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" });
  });

  it("returns undefined without a command_result line", () => {
    expect(parseAgyModelsOutput('{"event":"result"}\n')).toBeUndefined();
  });

  it("returns undefined for non-JSON output", () => {
    expect(parseAgyModelsOutput("not json\n{broken")).toBeUndefined();
  });

  it("skips entries without a string id", () => {
    expect(parseAgyModelsOutput(modelsLine([{ id: 1 }, { label: "x" }, null, { id: "a", label: "A" }]))).toEqual([
      { modelId: "a", name: "A" },
    ]);
  });

  it("omits name when label is not a string", () => {
    expect(parseAgyModelsOutput(modelsLine([{ id: "a" }]))).toEqual([{ modelId: "a" }]);
  });

  it("dedupes ids", () => {
    expect(parseAgyModelsOutput(modelsLine([{ id: "a" }, { id: "a" }]))).toEqual([{ modelId: "a" }]);
  });

  it("empty models array returns []", () => {
    expect(parseAgyModelsOutput(modelsLine([]))).toEqual([]);
  });
});

describe("listAgyModels", () => {
  it("runs exec(agyPath, [--output-format, stream-json, models]) with MODELS_EXEC_TIMEOUT_MS", async () => {
    const calls: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv; timeoutMs?: number }> = [];
    const env = { HOME: "/h" };
    const result = await listAgyModels("/bin/agy", env, async (file, args, opts) => {
      calls.push({ file, args, env: opts?.env, timeoutMs: opts?.timeoutMs });
      return { stdout: MODELS_STDOUT, stderr: "" };
    });
    expect(MODELS_EXEC_TIMEOUT_MS).toBe(30_000);
    expect(calls).toEqual([
      {
        file: "/bin/agy",
        args: ["--output-format", "stream-json", "models"],
        env,
        timeoutMs: MODELS_EXEC_TIMEOUT_MS,
      },
    ]);
    expect(result.recognized).toBe(true);
    expect(result.models).toHaveLength(6);
  });

  it("returns recognized false with unrecognized stdout", async () => {
    const result = await listAgyModels("/bin/agy", {}, async () => ({ stdout: "garbage", stderr: "" }));
    expect(result).toEqual({ recognized: false, models: [] });
  });

  it("rejects when exec rejects", async () => {
    await expect(
      listAgyModels("/bin/agy", {}, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });
});
