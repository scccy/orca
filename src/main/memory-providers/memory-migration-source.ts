import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { MemoryProviderMigrationSourceFile } from '../../shared/memory-providers/memory-provider-rpc-types'

const MAX_FILES = 200
const MAX_DEPTH = 4
const MAX_FILE_BYTES = 2 * 1024 * 1024

export type NativeMemorySource = {
  files: (MemoryProviderMigrationSourceFile & { text: string })[]
  totalFiles: number
  totalChars: number
  totalBytes: number
  digest: string
}

async function isContained(root: string, path: string): Promise<boolean> {
  const resolved = await realpath(path)
  return resolved === root || resolved.startsWith(`${root}${sep}`)
}

async function readRegularFile(path: string, root: string): Promise<Buffer | null> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_FILE_BYTES) {
      return null
    }
    if (!(await isContained(root, path))) {
      return null
    }
    return await readFile(path)
  } catch {
    return null
  }
}

async function collectMemoryFiles(
  folder: string,
  root: string,
  relativeDir: string,
  depth: number,
  out: { path: string; text: string; bytes: Buffer }[]
): Promise<void> {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) {
    return
  }
  const directory = join(folder, relativeDir)
  let directoryInfo: Awaited<ReturnType<typeof lstat>>
  try {
    directoryInfo = await lstat(directory)
  } catch {
    return
  }
  if (
    directoryInfo.isSymbolicLink() ||
    !directoryInfo.isDirectory() ||
    !(await isContained(root, directory))
  ) {
    throw new Error('Native memory source contains an unsafe directory link')
  }
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) {
      return
    }
    if (entry.name.startsWith('.')) {
      continue
    }
    const relative = `${relativeDir}/${entry.name}`
    if (entry.isSymbolicLink()) {
      throw new Error('Native memory source contains a symlink entry')
    }
    if (entry.isDirectory()) {
      await collectMemoryFiles(folder, root, relative, depth + 1, out)
      continue
    }
    if (!entry.isFile() || !entry.name.endsWith('.md')) {
      continue
    }
    const bytes = await readRegularFile(join(folder, relative), root)
    if (!bytes) {
      continue
    }
    const text = bytes.toString('utf8')
    if (text.trim() === '') {
      continue
    }
    out.push({ path: relative, text, bytes })
  }
}

export async function readNativeMemorySource(folder: string): Promise<NativeMemorySource> {
  const collected: { path: string; text: string; bytes: Buffer }[] = []
  const root = await realpath(folder)
  const memoryLogPath = join(folder, 'MEMORY.md')
  try {
    const memoryLogInfo = await lstat(memoryLogPath)
    if (memoryLogInfo.isSymbolicLink()) {
      throw new Error('Native memory source contains a symlink MEMORY.md')
    }
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      throw error
    }
  }
  const memoryLog = await readRegularFile(memoryLogPath, root)
  if (memoryLog) {
    const text = memoryLog.toString('utf8')
    if (text.trim() !== '') {
      collected.push({ path: 'MEMORY.md', text, bytes: memoryLog })
    }
  }
  const memoryDir = join(folder, 'memory')
  let memoryDirInfo: Awaited<ReturnType<typeof lstat>> | null = null
  try {
    memoryDirInfo = await lstat(memoryDir)
  } catch {
    memoryDirInfo = null
  }
  if (memoryDirInfo?.isSymbolicLink()) {
    throw new Error('Native memory source contains a symlink memory directory')
  }
  if (memoryDirInfo?.isDirectory()) {
    await collectMemoryFiles(folder, root, 'memory', 0, collected)
  }
  collected.sort((left, right) => left.path.localeCompare(right.path))
  const files = collected.map((entry) => ({
    path: entry.path,
    bytes: entry.bytes.byteLength,
    chars: entry.text.length,
    sha256: createHash('sha256').update(entry.bytes).digest('hex'),
    text: entry.text
  }))
  const digest = createHash('sha256')
  for (const file of files) {
    digest.update(`${file.path}\u0000${file.sha256}\n`)
  }
  return {
    files,
    totalFiles: files.length,
    totalChars: files.reduce((sum, file) => sum + file.chars, 0),
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    digest: digest.digest('hex')
  }
}

function deriveTopicFromText(text: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    const match = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)
    if (match?.[1]) {
      return match[1].trim().slice(0, 120)
    }
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^[-*+]\s+/.test(line)) {
      continue
    }
    return line.slice(0, 120)
  }
  return null
}

export function deriveRecallTopic(files: readonly { path: string; text: string }[]): string {
  for (const file of files) {
    const heading = deriveTopicFromText(file.text)
    if (heading) {
      return heading
    }
  }
  for (const file of files) {
    for (const rawLine of file.text.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || /^#{1,6}\s+/.test(line) || /^[-*+]\s+/.test(line)) {
        continue
      }
      return line.slice(0, 120)
    }
  }
  return ''
}

export function deriveRecallExpectedMarkers(
  files: readonly { path: string; text: string }[],
  topic = deriveRecallTopic(files)
): string[] {
  const normalizedTopic = topic.trim().toLowerCase()
  if (!normalizedTopic) {
    return []
  }
  const seen = new Set<string>()
  const markers: string[] = []
  for (const file of files) {
    for (const rawLine of file.text.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) {
        continue
      }
      const text = line.replace(/^[-*+]\s+/, '').trim()
      const marker = text.slice(0, 120)
      if (
        !text ||
        text.length < 8 ||
        marker.toLowerCase() === normalizedTopic ||
        normalizedTopic.includes(marker.toLowerCase())
      ) {
        continue
      }
      if (!seen.has(marker)) {
        seen.add(marker)
        markers.push(marker)
      }
    }
  }
  return markers
}

export function verifyRecallMatchesMarkers(
  items: readonly { content: string }[],
  markers: readonly string[]
): boolean {
  const usable = markers.map((marker) => marker.trim()).filter((marker) => marker.length >= 8)
  if (usable.length === 0) {
    return false
  }
  return items.some((item) => {
    const content = item.content.trim()
    return content.length > 0 && usable.some((marker) => content.includes(marker))
  })
}
