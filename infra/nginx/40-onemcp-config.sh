#!/bin/sh
# nginx image entrypoint hook: write /config.js from env so one web image serves every environment.
set -eu
html="${ONEMCP_WEB_ROOT:-/usr/share/nginx/html}"
json_str() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
case "${ONEMCP_DEMO:-false}" in true | 1) demo=true ;; *) demo=false ;; esac
cat > "$html/config.js" <<JS
window.__ONEMCP_CONFIG__ = {
  apiUrl: "$(json_str "${ONEMCP_API_URL:-}")",
  gatewayUrl: "$(json_str "${ONEMCP_GATEWAY_URL:-}")",
  demo: ${demo}
};
JS

# Link-preview meta tags need the absolute public origin (OMCP-1414). The pristine index.html is kept
# aside on first start, so a restart with another ONEMCP_WEB_URL renders again. Only a plain http(s)
# origin is spliced into the HTML (same rule as apps/web/src/lib/public-origin.ts); anything else
# leaves relative URLs, which most crawlers still resolve.
tpl="${ONEMCP_INDEX_TEMPLATE:-/etc/nginx/onemcp-index.html}"
[ -f "$tpl" ] || cp "$html/index.html" "$tpl"
origin=$(printf '%s' "${ONEMCP_WEB_URL:-}" | sed 's#/*$##')
if ! printf '%s' "$origin" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'; then
  [ -n "$origin" ] && echo "40-onemcp-config: ignoring invalid ONEMCP_WEB_URL" >&2
  origin=""
fi
sed "s#__ONEMCP_WEB_URL__#${origin}#g" "$tpl" > "$html/index.html"
