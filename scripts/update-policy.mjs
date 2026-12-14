import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { updatePolicy } from '../src/core/updatePolicy.ts'

const manifest = JSON.parse(readFileSync('latest.json', 'utf8'))
const version = manifest.version.replace(/^v/, '')
if (process.env.RELEASE_TAG !== 'v' + version) throw new Error('更新清单与发布标签不一致')

if (process.argv[2] === '--withdraw') {
  delete manifest.policyPayload
  delete manifest.policySignature
} else {
  const settings = JSON.parse(readFileSync('update-policy.json', 'utf8'))
  const policy = updatePolicy.parse({ ...settings, version })
  const payload = JSON.stringify(policy)
  writeFileSync('policy.json', payload)
  execFileSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'signer', 'sign', 'policy.json'], {
    stdio: 'ignore',
  })
  manifest.policyPayload = payload
  manifest.policySignature = readFileSync('policy.json.sig', 'utf8').trim()
}
writeFileSync('latest.json', JSON.stringify(manifest, null, 2) + '\n')
