import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Puts scripts and styles into the page, so that the build is one HTML file that
 * needs no server: it can be opened with a double-click, sent by mail, or put
 * anywhere on the web.
 */
function singleFile(): Plugin {
  return {
    name: 'single-file',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = Object.values(bundle).find((f) => f.type === 'asset' && f.fileName.endsWith('.html'));
      if (page?.type !== 'asset') return this.error('no page to put things into');
      let html = String(page.source);
      const scripts: string[] = [];
      const styles: string[] = [];
      for (const [name, file] of Object.entries(bundle)) {
        if (file === page) continue;
        if (file.type === 'chunk') {
          // Neither of these may appear literally inside a script element.
          scripts.push(file.code.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--'));
        } else if (name.endsWith('.css')) {
          styles.push(String(file.source).trim());
        } else return this.error(`${name} would be left outside the page`);
        delete bundle[name];
      }
      html = html.replace(/\s*<script\b[^>]*\bsrc=[^>]*><\/script>/g, '').replace(/\s*<link\b[^>]*\brel="(?:stylesheet|modulepreload)"[^>]*>/g, '');
      html = html.replace('</head>', () => `<style>${styles.join('\n')}</style>\n</head>`);
      page.source = html.replace('</body>', () => `<script type="module">${scripts.join('\n')}</script>\n</body>`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [singleFile()],
  build: {
    target: 'es2022',
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 4000,
    modulePreload: false,
    reportCompressedSize: false,
  },
  test: {
    include: ['tests/{unit,native}/**/*.test.ts'],
    // Ground truth is computed with plain big integers, which takes its time.
    testTimeout: 60_000,
  },
});
