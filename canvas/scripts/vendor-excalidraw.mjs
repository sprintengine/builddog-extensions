#!/usr/bin/env node
// Bundles the editor package into `extension/src/vendor/`, as ES modules that
// the door and the hidden page import by a relative path. A frame has no
// network and no package resolution, so everything that the editor loads at
// run time is put inside the bundle:
//
// - React and every package that the editor imports are bundled in.
// - The scene fonts become `data:` URLs. The editor turns a font URL that
//   starts with `data` into a font face as it is, and a frame may load fonts
//   only from `data:` URLs. The CJK family is left out: it is twelve
//   megabytes, and CJK text falls back to a system face instead.
// - The stylesheet is exported as a string, which the door puts in a <style>.
// - The other languages, the font subsetter (which only the SVG export uses)
//   and the editor's own text-to-diagram dialog are replaced by modules that
//   load nothing, so that the frame does not carry them.
//
// The diagram importer is a second entry, `mermaid.js`, which only the hidden
// page imports.
//
//   npm run vendor

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'extension', 'src', 'vendor')
const EDITOR_DIST = join(ROOT, 'node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod')
const editorVersion = JSON.parse(readFileSync(join(EDITOR_DIST, '..', '..', 'package.json'), 'utf8')).version
const importerVersion = JSON.parse(
  readFileSync(join(ROOT, 'node_modules', '@excalidraw', 'mermaid-to-excalidraw', 'package.json'), 'utf8'),
).version

/** Whether a module is the editor package's own. */
const isEditorFile = (path) => path.startsWith(EDITOR_DIST)

const leaveOut = {
  name: 'leave-out',
  setup(build) {
    // Every language but English, as an empty dictionary that loads nothing.
    build.onLoad({ filter: /\/dist\/prod\/index\.js$/ }, (args) => {
      if (!isEditorFile(args.path)) return undefined
      const code = readFileSync(args.path, 'utf8').replace(
        /import\("\.\/locales\/(?!en-|percentages-)[A-Za-z0-9-]+\.js"\)/gu,
        'Promise.resolve({default:{}})',
      )
      return { contents: code, loader: 'js', resolveDir: dirname(args.path) }
    })
    // The font subsetter, which only an SVG export with embedded fonts runs,
    // and the editor's own text-to-diagram dialog. The hidden page imports the
    // diagram importer itself, from its own bundle.
    build.onResolve({ filter: /^(\.\/subset-(worker|shared)\.chunk\.js|@excalidraw\/mermaid-to-excalidraw)$/ }, (args) =>
      isEditorFile(args.importer) ? { path: args.path, namespace: 'left-out' } : undefined,
    )
    build.onLoad({ filter: /.*/, namespace: 'left-out' }, () => ({
      contents: `const missing = () => { throw new Error('This part of the editor is not in the Canvas extension.') }
export const parseMermaidToExcalidraw = missing
export const WorkerUrl = undefined
export const Commands = {}
export const subsetToBase64 = missing
export const subsetToBinary = missing
export const toBase64 = missing`,
      loader: 'js',
    }))
  },
}

/** Each font file that the editor names, as a `data:` URL, and the CJK family as nothing. */
function inlineFonts(code) {
  return code.replace(/"\.\/fonts\/([A-Za-z]+)\/([A-Za-z0-9_.-]+\.woff2)"/gu, (_whole, family, file) => {
    if (family === 'Xiaolai') return '"local:left-out"'
    const bytes = readFileSync(join(EDITOR_DIST, 'fonts', family, file))
    return JSON.stringify(`data:font/woff2;base64,${bytes.toString('base64')}`)
  })
}

// Only the bundles are replaced: the .d.ts files beside them are written by hand.
mkdirSync(OUT, { recursive: true })
for (const name of ['excalidraw.js', 'mermaid.js']) rmSync(join(OUT, name), { force: true })

const banner = `// Bundled by scripts/vendor-excalidraw.mjs from @excalidraw/excalidraw ${editorVersion} and @excalidraw/mermaid-to-excalidraw ${importerVersion} (MIT). Do not edit.\n`

// Two bundles that share nothing: the importer neither imports the editor
// nor React, and a bundle of its own keeps the door from carrying it.
for (const name of ['excalidraw', 'mermaid']) {
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: [`scripts/vendor/${name}.mjs`],
    outfile: join(OUT, `${name}.js`),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    conditions: ['production'],
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.MODE': '"production"', 'import.meta.env': '{"MODE":"production"}' },
    loader: { '.css': 'text' },
    write: false,
    plugins: [leaveOut],
    logLevel: 'warning',
  })
  for (const file of result.outputFiles) writeFileSync(file.path, banner + inlineFonts(file.text))
}

const sizes = readdirSync(OUT)
  .map((name) => `${name} ${(readFileSync(join(OUT, name)).length / 1024).toFixed(0)} KiB`)
  .join('\n  ')
console.log(`Wrote ${relative(ROOT, OUT)}:\n  ${sizes}`)
