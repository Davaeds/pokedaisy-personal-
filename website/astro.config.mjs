import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';

// `astro dev` only: Firebase's sign-in pages (/__/auth/*, /__/firebase/*) passed on to the project, so a local page signs
// in on its own host like the live site does on pokedaisy.com (src/lib/cloud/client.js's authDomain). Firebase always
// opens that page over https, so the dev server speaks https when node_modules/.dev-cert/ holds a localhost certificate
// (git-ignored; website/README.md's "Cloud pages on the dev server" makes one). DEV_HTTP=1 keeps it plain http (a browser that
// doesn't trust that certificate, looking at ?preview pages: no sign-in there).
const firebaseAuth = { target: 'https://pokedaisy.firebaseapp.com', changeOrigin: true };
const cert = new URL('./node_modules/.dev-cert/', import.meta.url);
const https = !process.env.DEV_HTTP && existsSync(new URL('cert.pem', cert))
  ? { key: readFileSync(new URL('key.pem', cert)), cert: readFileSync(new URL('cert.pem', cert)) }
  : undefined;

export default defineConfig({
  site: 'https://pokedaisy.com',
  vite: {
    server: {
      https,
      proxy: { '/__/auth': firebaseAuth, '/__/firebase': firebaseAuth },
    },
  },
});
