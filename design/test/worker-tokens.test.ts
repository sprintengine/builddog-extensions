// The token CSS and the rewrite for shadow roots.
//
// `emitTokensCss` is a second copy of what the bundle's own
// `scripts/build-tokens.mjs` emits. The first test runs the template script
// over the example and checks that the two agree byte for byte, so that a
// change to either one fails here.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { scopeCssToHost, stripActiveContent } from '../extension/src/worker/scope'
import {
  emitTokensCss,
  isColorValue,
  parseTokenDocument,
  resolveAccentColor,
  resolveFontFamilies,
  resolveTokenValue,
} from '../extension/src/worker/tokens-css'
import { editTokens, exampleCopy, type Loose, remove, TEMPLATES_DIR } from './worker-fixtures'

/** Copy the example, change its tokens, and run the template's generator over it. */
function generate(mutate?: (tokens: Loose) => void): { generated: string; document: unknown } {
  const root = exampleCopy()
  try {
    if (mutate) editTokens(root, mutate)
    const result = spawnSync(process.execPath, [join(TEMPLATES_DIR, 'scripts', 'build-tokens.mjs'), root], { encoding: 'utf8' })
    assert.equal(result.status, 0, `the generator failed: ${result.stderr}`)
    return {
      generated: readFileSync(join(root, 'foundations', 'tokens.css'), 'utf8'),
      document: JSON.parse(readFileSync(join(root, 'foundations', 'tokens.tokens.json'), 'utf8')),
    }
  } finally {
    remove(root)
  }
}

test('in the document scope the emitter agrees byte for byte with the bundle generator', () => {
  const plain = generate()
  assert.deepEqual(emitTokensCss(plain.document).problems, [])
  assert.equal(emitTokensCss(plain.document).css, plain.generated)

  const changed = generate((tokens) => {
    tokens.ref.color.green['600'].$value = '#0a0b0c'
    tokens.sem.color.accent.primary.$value = '{ref.color.green.600}'
    tokens.sem.color.accent.primary.$extensions['com.sprintengine'].modes = {
      light: '{ref.color.green.600}',
      dark: '{ref.color.green.500}',
    }
    tokens.sem.font = tokens.sem.font ?? {}
    tokens.sem.font.family = tokens.sem.font.family ?? {}
    tokens.sem.font.family.ui = { $type: 'fontFamily', $value: ['Inter Tight', 'system-ui'] }
  })
  const emitted = emitTokensCss(changed.document)
  assert.deepEqual(emitted.problems, [])
  assert.equal(emitted.css, changed.generated)
  assert.match(emitted.css, /--sem-font-family-ui: "Inter Tight", system-ui;/)
})

test('in the host scope the same properties sit on :host, and dark overrides only what differs', () => {
  const { document } = generate()
  const host = emitTokensCss(document, 'host').css
  const plain = emitTokensCss(document).css
  const declarations = (css: string) => css.split('\n').filter((line) => line.startsWith('  --'))
  assert.deepEqual(declarations(host), declarations(plain))
  const lightStart = host.indexOf('\n:host {\n')
  const darkStart = host.indexOf('\n:host([data-mode="dark"]), [data-mode="dark"] {\n')
  assert.ok(lightStart >= 0 && darkStart > lightStart)
  const darkVars = [...host.slice(darkStart).matchAll(/^ {2}(--[\w-]+):/gm)].map((match) => match[1])
  const lightVars = [...host.slice(lightStart, darkStart).matchAll(/^ {2}(--[\w-]+):/gm)].map((match) => match[1])
  assert.ok(darkVars.length > 0 && darkVars.length < lightVars.length)
})

test('a broken token costs its own property and is named, and an empty document is a problem', () => {
  const { document } = generate()
  const doc = document as Loose
  doc.sem.color.accent.primary.$value = '{ref.color.nope}'
  doc.sem.color.accent.primary.$extensions['com.sprintengine'].modes = { light: '{ref.color.nope}', dark: '{ref.color.nope}' }
  const { css, problems } = emitTokensCss(doc)
  assert.ok(problems.some((problem) => problem.includes('resolves to no token')))
  assert.ok(!css.includes('--sem-color-accent-primary:'))
  assert.match(css, /--sem-color-bg-app:/)
  assert.deepEqual(emitTokensCss({}), { css: '', problems: ['foundations/tokens.tokens.json contains no tokens'] })
})

test('resolution follows aliases, refuses loops and anything that is not a colour', () => {
  const document = {
    ref: {
      a: { $type: 'color', $value: '{ref.b}' },
      b: { $type: 'color', $value: '#abcdef' },
      loop: { $type: 'color', $value: '{ref.loop2}' },
      loop2: { $type: 'color', $value: '{ref.loop}' },
    },
    sem: {
      color: { accent: { primary: { $type: 'color', $value: 'javascript:alert(1)' } } },
      font: { family: { ui: { $type: 'fontFamily', $value: ['Inter', 'SF Pro Text', 'sans-serif'] } } },
    },
  }
  assert.equal(resolveTokenValue(document, 'ref.a', 'light'), '#abcdef')
  assert.equal(resolveTokenValue(document, 'ref.loop', 'light'), null)
  assert.equal(resolveAccentColor(document, 'light'), null)
  assert.equal(isColorValue('rgba(47, 106, 74, 0.10)'), true)
  assert.equal(isColorValue('red; background: url(x)'), false)
  assert.deepEqual(resolveFontFamilies(document), { ui: 'Inter, "SF Pro Text", sans-serif', mono: null })
  assert.equal(parseTokenDocument('[]'), null)
  assert.equal(parseTokenDocument('{ not json'), null)
})

test(':root, html and body become :host, wherever they sit in a rule', () => {
  const cases: Array<[string, string]> = [
    [':root{--a:1}', ':host{--a:1}'],
    ['body{margin:0}', ':host{margin:0}'],
    ['html, body { margin: 0 }', ':host, :host { margin: 0 }'],
    ['html body .x{color:red}', ':host .x{color:red}'],
    [':root[data-mode="dark"]{--a:2}', ':host([data-mode="dark"]){--a:2}'],
    ['body.dark:hover > .x{}', ':host(.dark:hover) > .x{}'],
    ['body::before{content:"body"}', ':host::before{content:"body"}'],
    ['@media (min-width: 10px){body{margin:1px}.tbody{x:y}}', '@media (min-width: 10px){:host{margin:1px}.tbody{x:y}}'],
    ['.nobody, .body-text, #body{}', '.nobody, .body-text, #body{}'],
    ['/* body */ @import url(x.css); a{b:c}', '  a{b:c}'],
  ]
  for (const [input, expected] of cases) assert.equal(scopeCssToHost(input), expected, input)
})

test('a height in viewport units on the host is dropped, and kept everywhere else', () => {
  const cases: Array<[string, string]> = [
    ['body{min-height:100vh;display:grid}', ':host{display:grid}'],
    [':root { height: 100dvh; margin: 0 }', ':host { margin: 0 }'],
    ['html, body{min-height:calc(100vh - 2rem)}', ':host, :host{}'],
    ['@media (min-width: 1px){body{min-height:100svh}}', '@media (min-width: 1px){:host{}}'],
    ['body .page{min-height:100vh}', ':host .page{min-height:100vh}'],
    ['body{min-height:100%;width:100vw}', ':host{min-height:100%;width:100vw}'],
  ]
  for (const [input, expected] of cases) assert.equal(scopeCssToHost(input), expected, input)
})

test('markup loses scripts, handlers and outbound links, and keeps fragments and data URLs', () => {
  const html = stripActiveContent(
    '<div onclick="x()" onmouseover=y()><script src="a.js"></script><a href="javascript:alert(1)">a</a>' +
      '<a href="https://example.com">b</a><use href="#icon"/><img src="data:image/png;base64,AA"><link rel="stylesheet" href="x.css"></div>',
  )
  assert.equal(html, '<div><a href="">a</a><a href="">b</a><use href="#icon"/><img src="data:image/png;base64,AA"></div>')
})
