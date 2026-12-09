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

# Execute `paseo run ...`, echo its output for journald, and archive the
# finished agent session if `paseo run` succeeded and printed an agent UUID.
# Failed runs are intentionally left unarchived for operator inspection.
run_and_archive_paseo() {
  local paseo_host="$1"
  shift

  local run_output agent_id
  run_output="$("$@")"
  [[ -n "$run_output" ]] && printf '%s\n' "$run_output"

  agent_id="$(
    printf '%s\n' "$run_output" \
      | grep -Eo '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}' \
      | tail -n 1 || true
  )"
  if [[ -n "$agent_id" ]]; then
    local archive_cmd=(paseo archive)
    [[ -n "$paseo_host" ]] && archive_cmd+=(--host "$paseo_host")
    archive_cmd+=("$agent_id")
    "${archive_cmd[@]}"
  fi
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
