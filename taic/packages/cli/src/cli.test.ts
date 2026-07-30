import { describe, expect, it } from "vitest";
import { createProgram, DEFAULT_TAIC_API } from "./main.js";

describe("taic --help", () => {
  it("lists onboard, doctor, status, runs, daemon", () => {
    const program = createProgram();
    const help = program.helpInformation();
    for (const cmd of ["onboard", "doctor", "status", "runs", "daemon"]) {
      expect(help, `help should mention ${cmd}`).toContain(cmd);
    }
  });

  it("describes the binary as taic", () => {
    const program = createProgram();
    expect(program.name()).toBe("taic");
  });
});

describe("DEFAULT_TAIC_API", () => {
  it("defaults to localhost:7421", () => {
    expect(DEFAULT_TAIC_API).toBe("http://127.0.0.1:7421");
  });
});
