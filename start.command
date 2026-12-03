#!/bin/sh
# Runs the app on this Mac. Double-click, then open http://localhost:8080
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js is needed: install it from https://nodejs.org"; read _; exit 1; }
(sleep 1; open http://localhost:8080) &
node serve.js 8080
