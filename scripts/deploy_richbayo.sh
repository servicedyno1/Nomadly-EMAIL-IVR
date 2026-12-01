#!/usr/bin/env bash
# Redeploy richbayo.com (portfolio) to the DO droplet: frontend build + API files. Run from the Emergent workspace.
set -euo pipefail
HOST=root@146.190.238.190
KEY=/root/.ssh/nomadly_droplet
SSH="ssh -i $KEY $HOST"
OUT=/tmp/richbayo-build

cd /app/frontend
rm -rf "$OUT"
REACT_APP_BACKEND_URL=https://richbayo.com REACT_APP_PORTFOLIO_DOMAINS=richbayo.com,www.richbayo.com \
  BUILD_PATH="$OUT" GENERATE_SOURCEMAP=false NODE_OPTIONS=--max-old-space-size=4096 yarn build
cd "$OUT"
find . -mindepth 1 -maxdepth 1 ! -name index.html ! -name static ! -name portfolio ! -name asset-manifest.json -exec rm -rf {} +
python3 - <<'EOF'
import re
s = open('index.html').read()
s = re.sub(r'<script[^>]*assets\.emergent\.sh[^>]*></script>', '', s)
s = re.sub(r'<title>[^<]*</title>', '<title>Richbayo — developer for hire</title>', s)
d = 'Solo developer for hire. I design and build payment, telephony and marketplace products that are live and in use.'
s = re.sub(r'<meta name="description"[^>]*/>', f'<meta name="description" content="{d}"/><meta property="og:title" content="Richbayo — developer for hire"/><meta property="og:description" content="{d}"/><meta property="og:url" content="https://richbayo.com/"/><meta property="og:type" content="website"/><link rel="canonical" href="https://richbayo.com/"/>', s)
open('index.html', 'w').write(s)
EOF
tar czf /tmp/richbayo-www.tgz -C "$OUT" .
scp -q -i "$KEY" /tmp/richbayo-www.tgz "$HOST":/opt/richbayo/
scp -q -i "$KEY" /app/backend/clerk_auth.py /app/backend/portfolio.py /app/backend/portfolio_email.py "$HOST":/opt/richbayo/api/
$SSH 'set -e; cd /opt/richbayo; rm -rf www.next; mkdir www.next; tar xzf richbayo-www.tgz -C www.next; rm richbayo-www.tgz;
  rm -rf www.prev; mv www www.prev; mv www.next www; pm2 restart richbayo-api >/dev/null; sleep 3;
  curl -sf 127.0.0.1:5400/api/health >/dev/null && echo "richbayo deployed"'
