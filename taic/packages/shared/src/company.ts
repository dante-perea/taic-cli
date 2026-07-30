import { parse as parseToml } from "smol-toml";

/** Default concurrent agent slots (N = 5). */
export const DEFAULT_MAX_CONCURRENT = 5;

export type CompanyConfig = {
  slug: string;
  linear: {
    projectSlug: string;
  };
  agent: {
    maxConcurrent: number;
  };
};

type RawCompanyToml = {
  slug?: unknown;
  linear?: {
    project_slug?: unknown;
  };
  agent?: {
    max_concurrent?: unknown;
  };
};

/**
 * Parse company.toml text into a typed CompanyConfig.
 * Defaults agent.maxConcurrent to DEFAULT_MAX_CONCURRENT when omitted.
 */
export function parseCompanyToml(text: string): CompanyConfig {
  const raw = parseToml(text) as RawCompanyToml;

  if (typeof raw.slug !== "string" || raw.slug.length === 0) {
    throw new Error("company.toml: slug is required");
  }

  const projectSlug = raw.linear?.project_slug;
  if (typeof projectSlug !== "string" || projectSlug.length === 0) {
    throw new Error("company.toml: linear.project_slug is required");
  }

  let maxConcurrent = DEFAULT_MAX_CONCURRENT;
  const rawMax = raw.agent?.max_concurrent;
  if (rawMax !== undefined && rawMax !== null) {
    if (typeof rawMax !== "number" || !Number.isFinite(rawMax) || rawMax < 1) {
      throw new Error("company.toml: agent.max_concurrent must be a positive number");
    }
    maxConcurrent = Math.floor(rawMax);
  }

  return {
    slug: raw.slug,
    linear: {
      projectSlug,
    },
    agent: {
      maxConcurrent,
    },
  };
}
