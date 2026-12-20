// Claude 收工前的快速检查（Claude Code 的 SessionStart / Stop 钩子调用），通用版。
//   start：记下会话开始时的提交和工作区里已有的改动，这些不算这次会话的。
//   stop：找出这次会话改过的文件，包括已经提交的、删掉的，按 .claude/checks.json 检查。
// 没通过就退出码 2，把原因交还给 Claude 继续修；同一状态连续拦 3 次后放行并提醒负责人，避免死循环。
// 全量检查仍由推送前的 git 钩子和 CI 跑，这里只做快速检查。
//
// .claude/checks.json 的写法：
// {
//   "checks": [
//     { "name": "格式", "command": ["npx", "prettier", "--check", "--ignore-unknown"], "appendFiles": true },
//     { "name": "类型", "files": "\\.(ts|vue)$", "command": ["npx", "tsc", "--noEmit"] }
//   ]
// }
//   files：正则，改动里（含删掉的文件）有匹配的才跑这一项；不写表示任何改动都跑
//   appendFiles：true 时把匹配的、还存在的文件路径接在命令后面；只删了文件时这一项跳过，
//                由不接文件的检查（比如类型检查）去发现删除带来的问题
//   command：第一个元素是 .js / .cjs / .mjs 文件时用当前 node 运行
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const MAX_BLOCKS = 3
const OUTPUT_TAIL = 4000
const DELETED = 'deleted'
const NO_COLOR_ENV = { NO_COLOR: '1', FORCE_COLOR: '0', CARGO_TERM_COLOR: 'never', PY_COLORS: '0' }

const mode = process.argv[2]
const input = readInput()
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()
const session = String(input.session_id || 'unknown').replace(/[^\w-]/g, '_')

try {
  if (mode === 'start') start()
  else if (mode === 'stop') stop()
} catch (error) {
  // 钩子自己出错时不拦 Claude，只提醒负责人
  say({ systemMessage: `收工检查钩子出错，这次没有检查：${error.message}` })
}

function start() {
  const file = stateFile('baseline')
  if (fs.existsSync(file)) return // 恢复会话或压缩上下文时保留最初的基线
  write(file, { head: head(), files: dirtyFiles() })
}

function stop() {
  const baselineFile = stateFile('baseline')
  if (!fs.existsSync(baselineFile)) {
    // 钩子是会话中途才装上的，分不清哪些是这次改的，先记基线，下次再查
    write(baselineFile, { head: head(), files: dirtyFiles() })
    return
  }
  const changed = changedSince(read(baselineFile))
  const files = Object.keys(changed).sort()
  if (files.length === 0) return

  const fingerprint = hash(files.map((file) => `${file}:${changed[file]}`).join('\n'))
  const stateName = stateFile('stop')
  const state = fs.existsSync(stateName) ? read(stateName) : {}
  if (state.passed === fingerprint) return

  const existing = files.filter((file) => changed[file] !== DELETED)
  const deleted = files.filter((file) => changed[file] === DELETED)
  const failures = runChecks(existing, deleted)
  if (failures.length === 0) {
    write(stateName, { passed: fingerprint })
    return
  }

  const blocks = state.failed === fingerprint ? (state.blocks || 0) + 1 : 1
  write(stateName, { failed: fingerprint, blocks })
  if (blocks >= MAX_BLOCKS) {
    say({ systemMessage: `收工检查连续 ${blocks} 次没通过，Claude 已停下，请看它的说明。` })
    return
  }
  process.stderr.write(
    [
      '收工前检查没通过（只查了这次会话改过的文件，包括已提交和删掉的）：',
      ...failures,
      '请修好再结束。如果失败和这次改动无关，停下向负责人说明原因，不要绕过检查。',
    ].join('\n\n'),
  )
  process.exit(2)
}

// 这次会话改过的文件 → 现在的内容指纹（删掉的记为 deleted）。
// 比较对象：会话开始时就有改动的文件，比当时的指纹；其他文件，比会话开始时那次提交里的内容。
function changedSince(baseline) {
  const base = baseline.files ? baseline : { files: baseline } // 旧基线没有 head，不能当作空仓库
  const now = head()
  const candidates = new Set([...Object.keys(base.files), ...Object.keys(dirtyFiles())])
  if (now && base.head !== undefined && base.head !== now) {
    // 从无提交到首次提交时没有可比较的父提交，直接列出当前提交的文件。
    const committed = base.head === null
      ? git(['ls-tree', '-r', '--name-only', '-z', now])
      : git(['diff', '--name-only', '--no-renames', '-z', base.head, now], undefined, true)
    for (const file of committed.split('\0')) {
      if (file) candidates.add(file)
    }
  }
  const paths = [...candidates]
  const current = contentNow(paths)
  const atStart = blobsAt(base.head, paths)
  const changed = {}
  for (const file of paths) {
    const before = file in base.files ? base.files[file] : atStart[file] || DELETED
    if (current[file] !== before) changed[file] = current[file]
  }
  return changed
}

function runChecks(existing, deleted) {
  const configFile = process.env.CLAUDE_CHECKS_CONFIG || path.join(root, '.claude', 'checks.json')
  if (!fs.existsSync(configFile)) throw new Error(`找不到检查配置 ${configFile}`)
  const { checks = [] } = read(configFile)

  const failures = []
  for (const check of checks) {
    const pattern = check.files ? new RegExp(check.files) : null
    const matches = (file) => !pattern || pattern.test(file)
    if (![...existing, ...deleted].some(matches)) continue
    let args = check.command
    if (check.appendFiles) {
      const targets = existing.filter(matches)
      if (targets.length === 0) continue
      args = [...args, ...targets]
    }
    const result = run(args)
    if (result.status !== 0) {
      const output = `${result.stdout || ''}${result.stderr || ''}${result.error ? result.error.message : ''}`.trim()
      failures.push(`【${check.name}】\n${output.slice(-OUTPUT_TAIL)}`)
    }
  }
  return failures
}

function run([bin, ...args]) {
  const options = {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...NO_COLOR_ENV },
  }
  if (/\.(c|m)?js$/.test(bin)) return spawnSync(process.execPath, [path.resolve(root, bin), ...args], options)
  // Windows 上 npx、npm 这类是 .cmd 文件，只能经命令行解释器运行。
  // 参数逐个加引号；命令名不加，加了 npx.cmd 会找错自己的位置
  if (process.platform === 'win32') {
    const quote = (part) => `"${String(part).replace(/"/g, '""')}"`
    const line = [/\s/.test(bin) ? quote(bin) : bin, ...args.map(quote)].join(' ')
    return spawnSync(line, { ...options, shell: true })
  }
  return spawnSync(bin, args, options)
}

// 工作区里有改动的文件（含未跟踪）→ 内容指纹；删掉的记为 deleted
function dirtyFiles() {
  // 与提交差异保持一致：改名按删除旧路径、新增新路径处理。
  const entries = git(['status', '--porcelain=v1', '--no-renames', '-z', '--untracked-files=all']).split('\0')
  return contentNow(entries.filter(Boolean).map((entry) => entry.slice(3)))
}

// 文件现在的内容指纹，和 git 里存的指纹可以直接比较；不存在的记为 deleted
function contentNow(paths) {
  const result = {}
  const present = []
  for (const file of paths) {
    const full = path.join(root, file)
    if (fs.existsSync(full) && fs.statSync(full).isFile()) present.push(file)
    else result[file] = DELETED
  }
  if (present.length > 0) {
    const hashes = git(['hash-object', '--stdin-paths'], present.join('\n')).trim().split('\n')
    present.forEach((file, index) => (result[file] = hashes[index]))
  }
  return result
}

// 某次提交里这些文件的内容指纹；那次提交里没有的文件不出现在结果里
function blobsAt(commit, paths) {
  const result = {}
  if (!commit || paths.length === 0) return result
  const listing = git(['ls-tree', '-z', commit, '--', ...paths], undefined, true)
  for (const line of listing.split('\0')) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line)
    if (match) result[match[2]] = match[1]
  }
  return result
}

function head() {
  const result = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null // 还没有任何提交时为 null
}

function git(args, stdin, tolerant = false) {
  const result = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: root,
    input: stdin,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) {
    if (tolerant) return '' // 比如会话开始时的提交已经不存在（被改写），就只看工作区
    throw new Error(`git ${args[0]} 失败：${result.stderr}`)
  }
  return result.stdout
}

function stateFile(kind) {
  const gitDir = path.resolve(root, git(['rev-parse', '--git-dir']).trim())
  return path.join(gitDir, 'claude-hooks', `${kind}-${session}.json`)
}

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data))
}

function hash(text) {
  return createHash('sha1').update(text).digest('hex')
}

function say(message) {
  process.stdout.write(JSON.stringify(message))
}

function readInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
  } catch {
    return {}
  }
}
