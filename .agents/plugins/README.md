# Local plugin marketplaces (Codex + Copilot)

This workspace exposes one installable local plugin: `notepad-workspace`.

The plugin is deliberately isolated under `plugins/notepad-workspace/`. Only that directory is installed or cached; private notes, mail, meeting content, and other workspace files remain outside the plugin package.

`plugins/notepad-workspace/plugin.json` uses the shared [Agent Plugins 1.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.0.0.md) manifest schema, so the same package installs in both Codex and GitHub Copilot without any changes. Each platform discovers the marketplace from its own conventional location: Codex from `.agents/plugins/marketplace.json`, Copilot from `.github/plugin/marketplace.json` — both point `source` at the same `plugins/notepad-workspace/` directory.

## Codex

From the workspace root, register the marketplace and install the plugin:

```bash
codex plugin marketplace add "$PWD"
codex plugin list --marketplace notepad-local --available
codex plugin add notepad-workspace@notepad-local
```

Start a new Codex chat after installation so the packaged skills are discovered.

## GitHub Copilot (VS Code / Copilot CLI)

Register the local marketplace, then install the plugin by its `plugin@marketplace` identifier — a direct `copilot plugin install <path>` also works, but is deprecated in favor of marketplace installs:

```bash
copilot plugin marketplace add "$PWD"
copilot plugin marketplace browse notepad-local
copilot plugin install notepad-workspace@notepad-local
copilot plugin list
```

Path-sourced marketplace installs load live from this directory — editing a skill takes effect on `/restart` or in a new Copilot session, with no `copilot plugin update` required. In VS Code, the same plugin is available via **Customize > Agents/Skills** once installed through the CLI (they share the same plugin store).

## Maintaining skills

Add or update skills only under `plugins/notepad-workspace/skills/<skill-name>/`, one level deep (no category subfolders) — Agent Plugins 1.0 only discovers a `SKILL.md` in an immediate subdirectory of `skills/`. Keep each skill anchored by `SKILL.md`. When changing the package, update `plugins/notepad-workspace/plugin.json` **and** `.github/plugin/marketplace.json` (`version` and `plugins[].description` must stay in sync) as needed and bump the version for a release-worthy change.
