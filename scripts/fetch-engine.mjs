// Downloads the pinned llama.cpp build into engine/, checking its SHA-256.
// Developer-only: the app itself never downloads anything.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BUILD = 'b13740'
// Digests come from the GitHub release API for this tag.
const ASSETS = {
  'win32-x64': ['bin-win-vulkan-x64.zip', 'd092ef454cd7447211322e6ef3a2f800b49d33318fed3531eb74aa1cbc8b4913'],
  'win32-arm64': ['bin-win-vulkan-arm64.zip', '5199c1523ad88401c70502ead759bdf2cadb379f285912b8cf84db340b821813'],
  'darwin-arm64': ['bin-macos-arm64.tar.gz', 'b9a711ba5a61b39251e8126efa81b603de62bcd204e4906b0e30be09cf0965b2'],
  'linux-x64': ['bin-ubuntu-vulkan-x64.tar.gz', '8fcd525d31f54f3ce8b686b6f2eb41a590e96902484d721d8f86f6f0fa712a13'],
  'linux-arm64': ['bin-ubuntu-vulkan-arm64.tar.gz', '134a633c6d45bd1697b8688e33b4109ecfebd8bbf1892bb79e52ef0e65bff011'],
}

const target = `${process.platform}-${process.arch}`
const asset = ASSETS[target]
if (!asset) throw new Error(`No pinned llama.cpp build for ${target}`)
const [suffix, sha256] = asset
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'engine')
const stamp = join(out, 'BUILD')
const want = `${BUILD} ${target}`

if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === want) {
  console.log(`Engine ${want} already present.`)
  process.exit(0)
}

const name = `llama-${BUILD}-${suffix}`
const base = `https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}/${name}`
console.log(`Downloading ${name} ...`)
const res = await fetch(base)
if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`)
const data = Buffer.from(await res.arrayBuffer())
const got = createHash('sha256').update(data).digest('hex')
if (got !== sha256) throw new Error(`Checksum mismatch for ${name}: ${got}`)

const tmp = mkdtempSync(join(tmpdir(), 'lazyai-engine-'))
try {
  const archive = join(tmp, name)
  const unpacked = join(tmp, 'x')
  mkdirSync(unpacked)
  writeFileSync(archive, data)
  // Windows' own tar reads zip files; Git Bash's does not, so name it explicitly.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
  execFileSync(tar, ['-xf', archive, '-C', unpacked])

  // Mac and Linux archives hold a single top-level folder.
  let root = unpacked
  const entries = readdirSync(root, { withFileTypes: true })
  if (entries.length === 1 && entries[0].isDirectory()) root = join(root, entries[0].name)

  // Ship only the server and the libraries it loads, not the other tools.
  // The Mac server is linked against the RPC library and won't start without it.
  const keep = (f) =>
    /^llama-server(\.exe)?$/.test(f) ||
    /^LICENSE/.test(f) ||
    (/\.(dll|so|dylib|metal)(\.|$)/.test(f) && (!/-impl\./.test(f) || /llama-server-impl\./.test(f)) && (process.platform === 'darwin' || !/ggml-rpc/.test(f)))
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  for (const f of readdirSync(root).filter(keep)) {
    cpSync(join(root, f), join(out, f), { verbatimSymlinks: true })
  }
  const licence = await fetch(`https://raw.githubusercontent.com/ggml-org/llama.cpp/${BUILD}/LICENSE`)
  if (!licence.ok) throw new Error(`Licence download failed: HTTP ${licence.status}`)
  writeFileSync(join(out, 'LICENSE-llama.cpp.txt'), await licence.text())
  writeFileSync(stamp, want + '\n')
  console.log(`Engine ${want} ready in engine/`)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
