import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

const { version: extensionVersion } = JSON.parse(
  readFileSync(new URL('../extension/package.json', import.meta.url), 'utf8')
);

export default defineConfig({
  define: {
    __EXTENSION_VERSION__: JSON.stringify(extensionVersion),
  },
  plugins: [tailwindcss(), sveltekit()]
});
