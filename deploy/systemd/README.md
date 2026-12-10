# systemd deployment (isolated autonomous LXC)

Template units (`@<repo-slug>`) for Track 1 autonomous runs. Onboarding another
target repository only requires adding an entry to `config/host.json` and
enabling the templated timers for its `<repo-slug>`.

## Prerequisites

1. **System packages on the LXC:** `bash`, `git`, `gh`, `jq`, `openssl`, `curl`,
   `node` (≥ 24), `pnpm`, and `paseo`.
2. **Unprivileged users** (no login shell, no sudo):
   - `agent-sync` — owns `/var/lib/agent-orchestrator/triage/<slug>/repo`
     (read-only to `agent-triage`, refreshed by `agent-repo-sync@.timer`).
   - `agent-triage` — runs `agent-triage@.timer` (proposals only; zero code push).
   - `agent-worker` — runs `agent-worker@.timer` (worktree Draft PRs; zero
     deploy/cloud secrets).
3. **Private keys** (`root:root`, `/etc/agent-orchestrator` mode `0700`, files
   mode `0600`, loaded via systemd `LoadCredential=`):
   - `/etc/agent-orchestrator/triage-app.pem`
   - `/etc/agent-orchestrator/worker-app.pem`
   - Never run `gh auth login` as a human user on this host.
4. **Host config:** Copy `config/host.example.json` to
   `/opt/agent-orchestrator/config/host.json` and fill in repo slugs, app IDs,
   installation IDs, bot logins, and Paseo profile IDs (or explicit
   provider/model choices). Each tick mints its scoped 1-hour installation token
   inside systemd (`LoadCredential=`) and injects it into Paseo via
   `--env GH_TOKEN=...`, so private keys stay `root:root` `0600` and the LLM
   agent never reads `.pem` files.
5. **Optional Paseo profile drop-in (`ProtectHome=yes`):** If `host.json` uses
   `paseo.roles.<role>.profile` to resolve models from Paseo's
   `daemon.agentProfiles`, add a host-specific systemd drop-in pointing
   `LoadCredential=paseo-config:` at your Paseo daemon user's `config.json`:
   ```ini
   # /etc/systemd/system/agent-triage@.service.d/paseo-config.conf
   # (and identically for agent-worker@.service.d/paseo-config.conf)
   [Service]
   LoadCredential=paseo-config:/home/<paseo-user>/.paseo/config.json
   ```
6. **Paseo daemon:** Bind only to WireGuard/Tailscale or localhost (never
   `0.0.0.0`) with daemon auth enabled, then register from your primary box:
   ```bash
   paseo --host localhost:6768 host add <lxc-vpn-ip>:6768 --label autonomous
   ```

## Install units

```bash
sudo install -m 0644 deploy/systemd/*.service deploy/systemd/*.timer /etc/systemd/system/
sudo systemctl daemon-reload
```

## Dry-run before enabling timers

```bash
# 1. Verify token minting
sudo -u agent-triage /opt/agent-orchestrator/scripts/gh-app-token \
  --config /opt/agent-orchestrator/config/host.json --repo <slug> --role triage | wc -c

# 2. Verify zero-token queue checks and planned Paseo commands
/opt/agent-orchestrator/scripts/run-triage-tick --repo <slug> --dry-run
/opt/agent-orchestrator/scripts/run-worker-tick --repo <slug> --dry-run
```

`run-worker-tick` then checks Paseo for an already-running worker agent
carrying this repo+issue's labels (`track=autonomous-worker`, `repo=<slug>`,
`issue=<number>`) before spawning one. A fresh running agent makes the tick
skip (exit 0); a running agent with no update for
`guardrails.agent_stale_after_minutes` minutes (default 20) is interrupted
with `paseo stop` and the tick skips, leaving the next tick to retry. If the
lookup itself fails, the tick fails closed instead of risking a duplicate.

## Enable per repository

```bash
# Start with triage only:
sudo systemctl enable --now agent-repo-sync@<slug>.timer
sudo systemctl enable --now agent-triage@<slug>.timer

# Enable autonomous Draft PRs when ready:
sudo systemctl enable --now agent-worker@<slug>.timer
```

## Inspect logs

```bash
systemctl list-timers 'agent-*'
journalctl -u 'agent-triage@<slug>.service' -n 50 --no-pager
journalctl -u 'agent-worker@<slug>.service' -n 50 --no-pager
```
