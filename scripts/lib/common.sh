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
