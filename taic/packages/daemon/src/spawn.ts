/**
 * High-level grok spawn path: ensure herdr session → start --kind grok.
 * Secret isolation is enforced inside HerdrClient (stripChildEnv).
 */
import type {
  HerdrClient,
  StartGrokAgentResult,
} from "./herdr.js";

export type SpawnGrokAgentOpts = {
  client: HerdrClient;
  /** herdr session name (e.g. taic-<slug>). */
  session: string;
  paneId: string;
  name: string;
  /** Worktree / working directory for the agent. */
  cwd: string;
  prompt: string;
  timeoutMs?: number;
};

/**
 * Ensure session, then start a grok agent in the given pane with prompt.
 * Child env never receives LINEAR_API_KEY / vault keys (HerdrClient denylist).
 */
export async function spawnGrokAgent(
  opts: SpawnGrokAgentOpts,
): Promise<StartGrokAgentResult> {
  const { client, session, paneId, name, cwd, prompt, timeoutMs } = opts;
  await client.ensureSession(session);
  return client.startGrokAgent({
    paneId,
    name,
    cwd,
    prompt,
    timeoutMs,
  });
}
