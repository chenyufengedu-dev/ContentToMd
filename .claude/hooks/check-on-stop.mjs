// Claude 收工前的快速检查（Claude Code 的 SessionStart / Stop 钩子调用）。
//   start：记下会话开始时工作区里已有的改动，这些不算这次会话的。
//   stop：只查这次会话新改的文件：格式、代码规范、类型、相关测试；有 Rust 改动再查 Rust 格式和编译。
// 没通过就退出码 2，把原因交还给 Claude 继续修；同一状态连续拦 3 次后放行并提醒作者，避免死循环。
// 全量检查（npm run check）仍由推送前的 git 钩子跑，这里只做《交接》里说的「小改动只跑相关检查」。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const MAX_BLOCKS = 3
const OUTPUT_TAIL = 4000

const mode = process.argv[2]
const input = readInput()
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()
const session = String(input.session_id || 'unknown').replace(/[^\w-]/g, '_')

try {
  if (mode === 'start') start()
  else if (mode === 'stop') stop()
} catch (error) {
  // 钩子自己出错时不拦 Claude，只提醒作者
  say({ systemMessage: `收工检查钩子出错，这次没有检查：${error.message}` })
}

function start() {
  const file = stateFile('baseline')
  if (fs.existsSync(file)) return // 恢复会话或压缩上下文时保留最初的基线
  write(file, snapshot())
}

function stop() {
  const baselineFile = stateFile('baseline')
  if (!fs.existsSync(baselineFile)) {
    // 钩子是会话中途才装上的，分不清哪些是这次改的，先记基线，下次再查
    write(baselineFile, snapshot())
    return
  }
  const baseline = read(baselineFile)
  const current = snapshot()
  const changed = Object.keys(current)
    .filter((file) => current[file] !== baseline[file] && current[file] !== 'deleted')
    .sort()
  if (changed.length === 0) return

  const fingerprint = hash(changed.map((file) => `${file}:${current[file]}`).join('\n'))
  const stateName = stateFile('stop')
  const state = fs.existsSync(stateName) ? read(stateName) : {}
  if (state.passed === fingerprint) return

  const failures = runChecks(changed)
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
      '收工前检查没通过（只查了这次会话改过的文件）：',
      ...failures,
      '请修好再结束。如果失败和这次改动无关，停下向作者说明原因，不要绕过检查。',
    ].join('\n\n'),
  )
  process.exit(2)
}

function runChecks(changed) {
  const front = changed.filter((file) => /\.(ts|vue|js|mjs)$/.test(file))
  const rust = changed.filter((file) => file.endsWith('.rs'))
  const checks = [
    ['格式', node('prettier/bin/prettier.cjs'), ['--check', '--ignore-unknown', '--no-error-on-unmatched-pattern', ...changed]],
  ]
  if (front.length > 0) {
    checks.push(['代码规范', node('eslint/bin/eslint.js'), ['--no-warn-ignored', ...front]])
    checks.push(['类型', node('vue-tsc/bin/vue-tsc.js'), ['--noEmit']])
    checks.push(['相关测试', node('vitest/vitest.mjs'), ['related', '--run', '--passWithNoTests', ...front]])
  }
  if (rust.length > 0) {
    const manifest = ['--manifest-path', 'src-tauri/Cargo.toml']
    checks.push(['Rust 格式', ['cargo'], ['fmt', ...manifest, '--check']])
    checks.push(['Rust 编译', ['cargo'], ['check', ...manifest, '--quiet']])
  }

  const failures = []
  for (const [name, command, args] of checks) {
    const [bin, ...pre] = command
    const result = spawnSync(bin, [...pre, ...args], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', CARGO_TERM_COLOR: 'never' },
    })
    if (result.status !== 0) {
      const output = `${result.stdout || ''}${result.stderr || ''}${result.error ? result.error.message : ''}`.trim()
      failures.push(`【${name}】\n${output.slice(-OUTPUT_TAIL)}`)
    }
  }
  return failures
}

// 工作区里每个改动文件（含未跟踪）的内容指纹；删掉的文件记为 deleted
function snapshot() {
  const status = git(['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const entries = status.split('\0')
  const files = {}
  const present = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (!entry) continue
    const code = entry.slice(0, 2)
    const file = entry.slice(3)
    if (code[0] === 'R' || code[0] === 'C') i++ // 重命名后面跟着原路径
    if (code.includes('D')) files[file] = 'deleted'
    else present.push(file)
  }
  if (present.length > 0) {
    const hashes = git(['hash-object', '--stdin-paths'], present.join('\n')).trim().split('\n')
    present.forEach((file, index) => (files[file] = hashes[index]))
  }
  return files
}

function git(args, stdin) {
  const result = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: root,
    input: stdin,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error(`git ${args[0]} 失败：${result.stderr}`)
  return result.stdout
}

function node(script) {
  return [process.execPath, path.join(root, 'node_modules', script)]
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
