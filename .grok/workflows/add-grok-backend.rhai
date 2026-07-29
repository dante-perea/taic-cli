let meta = #{
    name: "add-grok-backend",
    description: "Inventory Codex backend surface, verify Grok BackendServer parity + dual routing (codex|grok) in taic-cli fork",
    when_to_use: "After changing agent backends, Grok CLI auth, or WORKFLOW agent.backend routing in dante-perea/taic-cli",
    phases: [
        #{ title: "Inventory", detail: "map Codex AppServer capabilities agents must preserve" },
        #{ title: "Verify", detail: "confirm Grok backend + config routing + auth path" },
        #{ title: "Parity", detail: "adversarial check of gaps vs Codex" },
    ],
};

let inventory_schema = #{
    "type": "object",
    "required": ["capabilities", "codex_entrypoints", "config_keys"],
    "properties": #{
        "capabilities": #{ "type": "array", "items": #{ "type": "string" }, "maxItems": 30 },
        "codex_entrypoints": #{ "type": "array", "items": #{ "type": "string" }, "maxItems": 20 },
        "config_keys": #{ "type": "array", "items": #{ "type": "string" }, "maxItems": 20 },
        "notes": #{ "type": "string" },
    },
};

let verify_schema = #{
    "type": "object",
    "required": ["ok", "backend_modules", "routing", "auth", "gaps"],
    "properties": #{
        "ok": #{ "type": "boolean" },
        "backend_modules": #{ "type": "array", "items": #{ "type": "string" } },
        "routing": #{ "type": "string" },
        "auth": #{ "type": "string" },
        "gaps": #{ "type": "array", "items": #{ "type": "string" }, "maxItems": 20 },
        "evidence": #{ "type": "string" },
    },
};

let gap_schema = #{
    "type": "object",
    "required": ["real", "reason", "evidence"],
    "properties": #{
        "real": #{ "type": "boolean" },
        "reason": #{ "type": "string" },
        "evidence": #{ "type": "string" },
    },
};

let root = if args == () { () } else { args.root };
if root == () {
    root = "/home/ubuntu-nvidia/taic/projects/dev/taic-cli";
}

phase("Inventory");
let inv_prompt = "";
inv_prompt += "You are auditing the taic-cli Symphony fork at " + root + ". ";
inv_prompt += "Use list_dir, grep, and read_file only (read-only). Do not invent files. ";
inv_prompt += "Inventory EVERY capability Codex provides to Symphony for unattended ticket work. ";
inv_prompt += "Read at least: elixir/lib/symphony_elixir/codex/app_server.ex, agent_runner.ex, ";
inv_prompt += "codex/dynamic_tool.ex, config/schema.ex, docs/BACKENDS.md if present, agent_backend.ex and backends/*.ex. ";
inv_prompt += "Return capabilities (human list), codex_entrypoints (module.function), config_keys (YAML paths). ";
inv_prompt += "Empty arrays only after tools prove the paths are missing.";

let inv = agent(inv_prompt, #{
    label: "inventory-codex",
    capability_mode: "read-only",
    output_schema: inventory_schema,
});

if inv == () || !inv.success || inv.output == () {
    pause("verification", "Inventory agent failed — re-run after fixing tool access to " + root);
}

phase("Verify");
let ver_prompt = "";
ver_prompt += "Verify Grok BackendServer implementation in " + root + " using read_file/grep. ";
ver_prompt += "Confirm these exist and wire correctly: ";
ver_prompt += "1) SymphonyElixir.AgentBackend behaviour with resolve/1 for codex|grok. ";
ver_prompt += "2) Backends.CodexBackend wrapping Codex.AppServer. ";
ver_prompt += "3) Backends.GrokBackend + Grok.CLI using grok-4.5 reasoning_effort high. ";
ver_prompt += "4) Auth is host subscription OAuth/device (~/.grok/auth.json), not inventing API keys. ";
ver_prompt += "5) config schema agent.backend + grok embed; AgentRunner selects backend. ";
ver_prompt += "6) WORKFLOW.linear.grok.md or docs/BACKENDS.md documents routing. ";
ver_prompt += "Set ok=true only if 1-5 are evidenced by file paths you read. List residual gaps honestly. ";
ver_prompt += "Evidence field must quote paths and symbols.";

let ver = agent(ver_prompt, #{
    label: "verify-grok-backend",
    capability_mode: "read-only",
    output_schema: verify_schema,
});

if ver == () || !ver.success || ver.output == () {
    pause("verification", "Verify agent failed");
}

phase("Parity");
let gaps = [];
if ver.output.gaps != () {
    for g in ver.output.gaps {
        gaps.push(g);
    }
}

let confirmed_gaps = [];
if gaps.len() > 0 {
    let jobs = [];
    let i = 0;
    for g in gaps {
        if i >= 8 { break; }
        let gp = "";
        gp += "Adversarially verify this alleged Grok-vs-Codex parity gap in " + root + ": \"" + g + "\". ";
        gp += "Read the code. real=true only with concrete file evidence that Codex can do it and Grok path cannot. ";
        gp += "Otherwise real=false. Do not invent missing modules.";
        jobs.push(#{
            prompt: gp,
            label: "parity-gap-" + i.to_string(),
            capability_mode: "read-only",
            output_schema: gap_schema,
        });
        i += 1;
    }
    let verdicts = parallel(jobs);
    let j = 0;
    for v in verdicts {
        if v != () && v.success && v.output != () && v.output.real == true
            && v.output.evidence != () && v.output.evidence != "" {
            confirmed_gaps.push(#{
                gap: gaps[j],
                reason: v.output.reason,
                evidence: v.output.evidence,
            });
        }
        j += 1;
    }
}

let summary = "Grok backend verification ok=" + ver.output.ok.to_string()
    + " confirmed_gaps=" + confirmed_gaps.len().to_string();
log(summary);

let report = "";
report += "# Grok BackendServer parity report\n\n";
report += summary + "\n\n";
report += "## Routing\n" + ver.output.routing + "\n\n";
report += "## Auth\n" + ver.output.auth + "\n\n";
report += "## Modules\n";
if ver.output.backend_modules != () {
    for m in ver.output.backend_modules {
        report += "- " + m + "\n";
    }
}
report += "\n## Confirmed parity gaps\n";
if confirmed_gaps.len() == 0 {
    report += "- none confirmed by adversarial panel\n";
} else {
    for c in confirmed_gaps {
        report += "- " + c.gap + " — " + c.reason + " (" + c.evidence + ")\n";
    }
}
report += "\n## Codex inventory notes\n";
if inv != () && inv.success && inv.output != () && inv.output.notes != () {
    report += inv.output.notes + "\n";
}

let path = write_scratch_file("grok-backend-parity.md", report);
complete(#{
    summary: summary,
    ok: ver.output.ok,
    path: path,
    confirmed_gaps: confirmed_gaps,
    auth: ver.output.auth,
    routing: ver.output.routing,
});
