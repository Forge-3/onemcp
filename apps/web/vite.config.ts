import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig, type Plugin } from 'vite';
import { publicOrigin } from './src/lib/public-origin';

/**
 * Absolute URLs in the link-preview meta tags (index.html). Dev and a build with WEB_PUBLIC_URL get the
 * origin now; a plain build keeps the placeholder for the web container to fill at start.
 */
function publicUrl(): Plugin {
  let serve = false;
  return {
    name: 'onemcp-public-url',
    configResolved: (c) => void (serve = c.command === 'serve'),
    transformIndexHtml(html) {
      const origin = publicOrigin(
        process.env.WEB_PUBLIC_URL ?? (serve ? 'http://localhost:3000' : ''),
      );
      return origin === null ? html : html.replaceAll('__ONEMCP_WEB_URL__', origin);
    },
  };
}

export default defineConfig({
  // WEB_BASE serves the console under a path (Cloudflare: /app/ next to the site); the container keeps /.
  base: process.env.WEB_BASE ?? '/',
  plugins: [vue(), tailwindcss(), publicUrl()],
  server: { host: true },
});
