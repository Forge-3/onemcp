#!/bin/sh
# nginx image entrypoint hook: write /config.js from env so one web image serves every environment.
set -eu
json_str() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
case "${ONEMCP_DEMO:-false}" in true | 1) demo=true ;; *) demo=false ;; esac
cat > /usr/share/nginx/html/config.js <<JS
window.__ONEMCP_CONFIG__ = {
  apiUrl: "$(json_str "${ONEMCP_API_URL:-}")",
  gatewayUrl: "$(json_str "${ONEMCP_GATEWAY_URL:-}")",
  demo: ${demo}
};
JS
