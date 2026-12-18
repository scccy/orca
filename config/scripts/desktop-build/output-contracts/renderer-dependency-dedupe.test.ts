import { resolve } from 'node:path'
import { build as viteBuild, type Plugin } from 'vite'
import { describe, expect, it } from 'vitest'
import { electronViteConfig } from '../../../../electron.vite.config'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const VIRTUAL_ENTRY = '\0virtual-renderer-dedupe-entry'

const PACKAGES = [
  'react',
  'react-dom',
  '@dnd-kit/utilities',
  '@tiptap/core',
  '@tiptap/pm',
  '@tiptap/react',
  '@tiptap/starter-kit',
  'prosemirror-state',
  'prosemirror-model',
  'prosemirror-view'
] as const

function packageRoot(id: string, pkg: string): string | null {
  const marker = `/node_modules/${pkg}/`
  const index = id.lastIndexOf(marker)
  return index === -1 ? null : id.slice(0, index + marker.length - 1)
}

describe('renderer dependency dedupe', () => {
  it('bundles one physical copy of React, Tiptap, and ProseMirror', async () => {
    let moduleIds: string[] = []
    const recorder: Plugin = {
      name: 'record-renderer-dedupe-modules',
      buildEnd() {
        moduleIds = [...this.getModuleIds()]
      }
    }
    const result = await viteBuild({
      configFile: false,
      root: REPO_ROOT,
      logLevel: 'silent',
      resolve: electronViteConfig.renderer?.resolve,
      plugins: [
        recorder,
        {
          name: 'virtual-renderer-dedupe-entry',
          resolveId(id) {
            return id === VIRTUAL_ENTRY ? VIRTUAL_ENTRY : null
          },
          load(id) {
            if (id !== VIRTUAL_ENTRY) {
              return null
            }
            return `export { useMemo } from 'react'
export { createRoot } from 'react-dom/client'
export { useCombinedRefs } from '@dnd-kit/utilities'
export { useEditor, EditorContent } from '@tiptap/react'
export { default as StarterKit } from '@tiptap/starter-kit'
export { EditorState } from '@tiptap/pm/state'
export { EditorView } from '@tiptap/pm/view'
export { Editor } from '@tiptap/core'
`
          }
        }
      ],
      build: {
        write: false,
        minify: false,
        target: 'es2022',
        rollupOptions: {
          input: VIRTUAL_ENTRY,
          preserveEntrySignatures: 'strict'
        }
      }
    })

    const rootsByPackage = new Map<string, Set<string>>()
    for (const pkg of PACKAGES) {
      const roots = new Set(
        moduleIds.map((id) => packageRoot(id, pkg)).filter((root): root is string => root !== null)
      )
      rootsByPackage.set(pkg, roots)
    }

    for (const pkg of PACKAGES) {
      const roots = [...(rootsByPackage.get(pkg) ?? [])]
      expect(roots.length, `${pkg} resolved roots: ${roots.join(', ')}`).toBe(1)
    }

    const chunks = (Array.isArray(result) ? result : [result])
      .flatMap((entry) => ('output' in entry ? entry.output : []))
      .filter((item) => item.type === 'chunk')
    const keyedPluginErrors = chunks.reduce(
      (count, chunk) =>
        count + (chunk.code.match(/Adding different instances of a keyed plugin/g)?.length ?? 0),
      0
    )
    expect(keyedPluginErrors).toBe(1)
  })
})
