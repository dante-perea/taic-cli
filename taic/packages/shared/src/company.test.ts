import { describe, it, expect } from "vitest";
import { parseCompanyToml, DEFAULT_MAX_CONCURRENT } from "./company.js";

describe("parseCompanyToml", () => {
  it("defaults max_concurrent to 5", () => {
    const cfg = parseCompanyToml(`
slug = "demo"
[linear]
project_slug = "symphony-smoke-01425fdc049b"
[agent]
max_concurrent = 5
`);
    expect(cfg.agent.maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
    expect(cfg.slug).toBe("demo");
    expect(cfg.linear.projectSlug).toBe("symphony-smoke-01425fdc049b");
  });
});
