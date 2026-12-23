// The one naming policy for mission and subtask titles. naming-policy.md is the canonical text:
// the agent tools and `aw help` read it here, and install.sh copies it into each provider's
// global instructions, so every path that creates or renames work items gives the same rules.
import fs from "node:fs";

export const NAMING_POLICY_FILE = new URL("./naming-policy.md", import.meta.url);
export const NAMING_POLICY = fs.readFileSync(NAMING_POLICY_FILE, "utf8").trim();
