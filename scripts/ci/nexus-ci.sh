#!/usr/bin/env bash
# SpecShip-lite — build from the curated Nexus registry alone (REQ-LITE-009).
#
# Usage: NEXUS_NPM_REGISTRY=https://nexus.example/repository/npm-group/ scripts/ci/nexus-ci.sh
#
# Writes a project-local .npmrc that points ONLY at Nexus, then runs
# `npm ci`, the type check and the test suite. A package (or version) Nexus
# does not hold fails `npm ci` here, before any code depends on it. Run it on
# a Jenkins agent whose network reaches Nexus and nothing else.
set -euo pipefail

if [[ -z "${NEXUS_NPM_REGISTRY:-}" ]]; then
  echo "nexus-ci: NEXUS_NPM_REGISTRY is not set — refusing to run against the public registry." >&2
  exit 2
fi

cd "$(dirname "$0")/../.."

node_major="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$node_major" != "24" ]]; then
  echo "nexus-ci: Node 24 is required (found $(node -v))." >&2
  exit 2
fi

# Only Nexus: no scoped registry, no fallback, auth from the agent's env.
{
  echo "registry=${NEXUS_NPM_REGISTRY}"
  echo "always-auth=true"
  echo "audit=false"
  echo "fund=false"
  echo "update-notifier=false"
  if [[ -n "${NEXUS_NPM_TOKEN:-}" ]]; then
    host="${NEXUS_NPM_REGISTRY#*://}"
    echo "//${host}:_authToken=\${NEXUS_NPM_TOKEN}"
  fi
} > .npmrc

npm ci --ignore-scripts=false
npx tsc --noEmit
npx vitest run
