#!/usr/bin/env bash
# Shared helpers for agent-orchestrator scripts.

set -euo pipefail

ORCHESTRATOR_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

die() {
  echo "error: $*" >&2
  exit 1
}

require_cmd() {
  local cmd
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || die "required command not found: $cmd"
  done
}

resolve_host_config() {
  local explicit="${1:-}"
  local candidate="${explicit:-${AGENT_ORCHESTRATOR_CONFIG:-${ORCHESTRATOR_ROOT}/config/host.json}}"
  [[ -f "$candidate" ]] || die "host config not found: $candidate"
  printf '%s\n' "$candidate"
}

host_jq() {
  local config="$1"
  local expr="$2"
  shift 2
  jq -er "$expr" "$@" "$config"
}

host_jq_optional() {
  local config="$1"
  local expr="$2"
  local fallback="${3:-}"
  local out
  if out="$(jq -er "($expr) // empty" "$config" 2>/dev/null)"; then
    printf '%s\n' "$out"
  else
    printf '%s\n' "$fallback"
  fi
}

resolve_paseo_config_path() {
  local config="$1"
  local cred_name configured_path default_path

  cred_name="$(host_jq_optional "$config" '.paseo.config_credential_name' 'paseo-config')"
  if [[ -n "${CREDENTIALS_DIRECTORY:-}" && -n "$cred_name" && -r "${CREDENTIALS_DIRECTORY}/${cred_name}" ]]; then
    printf '%s\n' "${CREDENTIALS_DIRECTORY}/${cred_name}"
    return 0
  fi

  configured_path="$(host_jq_optional "$config" '.paseo.config_path' '')"
  if [[ -n "$configured_path" ]]; then
    [[ -r "$configured_path" ]] || die "paseo config not readable: ${configured_path}"
    printf '%s\n' "$configured_path"
    return 0
  fi

  default_path="${PASEO_HOME:-${HOME:-}/.paseo}/config.json"
  if [[ -r "$default_path" ]]; then
    printf '%s\n' "$default_path"
    return 0
  fi

  die "paseo config not found (checked CREDENTIALS_DIRECTORY/${cred_name}, paseo.config_path, and ${default_path})"
}

# Resolve Paseo run settings for a role (triage|worker) as a JSON object:
#   {"provider":"...","model":"...","thinking":"...","mode":"...","wait_timeout":"..."}
# When .paseo.roles.<role>.profile is set, loads provider/model/modeId/thinkingOptionId
# from Paseo's daemon.agentProfiles (or top-level agentProfiles), with any non-empty
# explicit fields in host.json taking precedence.
resolve_paseo_role() {
  local config="$1"
  local role="$2"
  local default_timeout="${3:-10m}"

  local role_json profile_id paseo_cfg profile_json resolved
  role_json="$(jq -ec --arg role "$role" '.paseo.roles[$role] // empty' "$config")" \
    || die "missing .paseo.roles.${role} in ${config}"

  profile_id="$(jq -r '.profile // ""' <<<"$role_json")"
  profile_json='{}'
  if [[ -n "$profile_id" ]]; then
    paseo_cfg="$(resolve_paseo_config_path "$config")"
    profile_json="$(
      jq -ec --arg id "$profile_id" '
        ((.daemon.agentProfiles // .agentProfiles // [])
          | map(select(.id == $id or .name == $id))
          | first) // empty
      ' "$paseo_cfg"
    )" || die "paseo agent profile not found: ${profile_id} (in ${paseo_cfg})"
  fi

  resolved="$(
    jq -nc \
      --argjson role "$role_json" \
      --argjson prof "$profile_json" \
      --arg default_timeout "$default_timeout" '
      def first_non_empty($a; $b):
        if ($a // "") != "" then $a else ($b // "") end;
      {
        provider: first_non_empty($role.provider; $prof.provider),
        model: first_non_empty($role.model; $prof.model),
        thinking: first_non_empty($role.thinking; $prof.thinkingOptionId),
        mode: first_non_empty($role.mode; $prof.modeId),
        wait_timeout: first_non_empty($role.wait_timeout; $default_timeout)
      }
    '
  )"

  [[ -n "$(jq -r '.provider' <<<"$resolved")" ]] \
    || die "missing provider for paseo role '${role}' (set provider or profile in ${config})"

  printf '%s\n' "$resolved"
}

# Execute `paseo run ...`, echo combined output for journald, and archive the
# finished Paseo workspace (which also archives its agent and cleans up any
# managed worktree) if `paseo run` exited 0. Falls back to `paseo archive <id>`
# when no workspace ID was printed. Failed runs are left unarchived for debugging.
#
# Usage: run_and_archive_paseo <paseo_host> <workspace|worktree> <paseo run ...>
run_and_archive_paseo() {
  local paseo_host="$1"
  local archive_mode="$2"
  shift 2

  local run_output="" rc=0
  run_output="$("$@" 2>&1)" || rc=$?
  [[ -n "$run_output" ]] && printf '%s\n' "$run_output"
  if (( rc != 0 )); then
    return "$rc"
  fi

  local workspace_id agent_id
  workspace_id="$(
    printf '%s\n' "$run_output" \
      | grep -Eo 'wks_[0-9a-zA-Z_-]+' \
      | tail -n 1 || true
  )"
  agent_id="$(
    printf '%s\n' "$run_output" \
      | grep -Eo '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}' \
      | tail -n 1 || true
  )"

  if [[ -n "$workspace_id" ]]; then
    local archive_ws_cmd=(paseo workspace archive)
    [[ -n "$paseo_host" ]] && archive_ws_cmd+=(--host "$paseo_host")
    [[ "$archive_mode" == "worktree" ]] && archive_ws_cmd+=(--force)
    archive_ws_cmd+=("$workspace_id")
    "${archive_ws_cmd[@]}"
  elif [[ -n "$agent_id" ]]; then
    local archive_cmd=(paseo archive)
    [[ -n "$paseo_host" ]] && archive_cmd+=(--host "$paseo_host")
    archive_cmd+=("$agent_id")
    "${archive_cmd[@]}"
  fi
}

# List non-archived agents with status "running" for one (repo slug, issue)
# pair, as a JSON array. Workers spawned by run-worker-tick carry the labels
# track=autonomous-worker / repo=<slug> / issue=<number>, so this is an exact
# lookup; the labels are re-checked in jq so a daemon/client that ignores
# --label filtering cannot cause a false match.
#
# -g --all --background: workers run in managed background worktrees and a
# finished tick archives its workspace, so the plain `paseo ls` defaults can
# hide a still-running worker (and --all then lets us filter archived rows out
# in jq via archivedAt/status rather than trusting the listing mode).
#
# Usage: find_running_worker_agents <paseo_host> <repo_slug> <issue_num>
find_running_worker_agents() {
  local paseo_host="$1" repo_slug="$2" issue_num="$3"
  local cmd=(paseo ls -g --all --background --json
    --label "track=autonomous-worker"
    --label "repo=${repo_slug}"
    --label "issue=${issue_num}")
  [[ -n "$paseo_host" ]] && cmd+=(--host "$paseo_host")
  "${cmd[@]}" | jq -c --arg repo "$repo_slug" --arg issue "$issue_num" '
    if type != "array" then error("unexpected paseo ls output: expected a JSON array") else . end
    | map(select(
        .status == "running"
        and (.archivedAt == null)
        and (.labels.track == "autonomous-worker")
        and (.labels.repo == $repo)
        and ((.labels.issue | tostring) == $issue)
      ))
  '
}

repo_jq() {
  local config="$1"
  local slug="$2"
  local expr="$3"
  shift 3
  jq -er --arg slug "$slug" "(.repos[] | select(.slug == \$slug)) | ($expr)" "$@" "$config"
}

repo_jq_optional() {
  local config="$1"
  local slug="$2"
  local expr="$3"
  local fallback="${4:-}"
  local out
  if out="$(jq -er --arg slug "$slug" "(.repos[] | select(.slug == \$slug)) | ($expr) // empty" "$config" 2>/dev/null)"; then
    printf '%s\n' "$out"
  else
    printf '%s\n' "$fallback"
  fi
}

resolve_app_key_path() {
  local config="$1"
  local slug="$2"
  local role="$3"
  local cred_name key_path

  cred_name="$(repo_jq_optional "$config" "$slug" ".apps.${role}.credential_name" "")"
  if [[ -n "${CREDENTIALS_DIRECTORY:-}" && -n "$cred_name" && -r "${CREDENTIALS_DIRECTORY}/${cred_name}" ]]; then
    printf '%s\n' "${CREDENTIALS_DIRECTORY}/${cred_name}"
    return 0
  fi

  key_path="$(repo_jq "$config" "$slug" ".apps.${role}.key_path")"
  [[ -r "$key_path" ]] || die "app private key not readable for ${slug}/${role}: ${key_path}"
  printf '%s\n' "$key_path"
}

iso_to_epoch() {
  local iso="$1"
  if date -u -d "$iso" +%s >/dev/null 2>&1; then
    date -u -d "$iso" +%s
  else
    node -e 'console.log(Math.floor(Date.parse(process.argv[1]) / 1000))' "$iso"
  fi
}

sha256_stdin() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  else
    openssl dgst -sha256 | awk '{print $NF}'
  fi
}
