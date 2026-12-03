#!/usr/bin/env bash
# Set a config value on the PRODUCTION droplet and roll it out (blue-green, no downtime).
# Production does NOT read the Emergent preview env / secrets: each app reads /opt/nomadly/shared/<app>/backend.env.
# Usage: scripts/set_prod_env.sh KEY VALUE app-main [app-wl app-voodoo app-proshop]
set -euo pipefail
KEY="$1"; VAL="$2"; shift 2
[ $# -gt 0 ] || { echo "usage: $0 KEY VALUE app-main [more apps]"; exit 1; }
[[ "$KEY" =~ ^[A-Z0-9_]+$ ]] || { echo "bad key"; exit 1; }
SSH="ssh -o ConnectTimeout=15 -i /root/.ssh/nomadly_droplet root@146.190.238.190"
PAT=$(grep -E '^GITHUB_PAT_CLASSIC=' /app/backend/.env | cut -d= -f2- | tr -d '"')
for APP in "$@"; do
  $SSH "set -e; F=/opt/nomadly/shared/$APP/backend.env; cp \$F \$F.bak.\$(date +%s)
    if grep -qE '^$KEY=' \$F; then sed -i -E 's|^$KEY=.*|$KEY=\"$VAL\"|' \$F; else [ -n \"\$(tail -c1 \$F)\" ] && echo >> \$F; echo '$KEY=\"$VAL\"' >> \$F; fi
    echo \"$APP: \$(grep -E '^$KEY=' \$F)\""
  # Redeploy so the app reloads its env (blue-green via the Deploy workflow). NO_DEPLOY=1 skips (a git push will deploy).
  [ -n "${NO_DEPLOY:-}" ] && continue
  curl -s -o /dev/null -w "$APP redeploy dispatch %{http_code}\n" -X POST -H "Authorization: token $PAT" \
    https://api.github.com/repos/servicedyno1/Nomadly-EMAIL-IVR/actions/workflows/deploy.yml/dispatches \
    -d "{\"ref\":\"main\",\"inputs\":{\"app\":\"$APP\"}}"
done
