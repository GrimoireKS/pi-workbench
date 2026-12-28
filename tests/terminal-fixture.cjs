// Deterministic TUI stand-in. Real PTY, stdin, kernel PID, resize and stdout.
const fs = require('node:fs')
const id = process.env.PI_WORKBENCH_PTY_ID
const send = text => process.stdout.write(text)
const save = (key, value) => fs.writeFileSync(id + '.' + key, String(value))
fs.appendFileSync('starts', id + ' ' + process.pid + '\n')
fs.writeFileSync(process.env.PI_WORKBENCH_SIGNAL_FILE, JSON.stringify({
  ptyId: id, version: 1, seq: 1, event: 'agent_start', sessionId: id,
  cwd: process.cwd(), sessionFile: null, turnStatus: 'running',
}))
process.stdin.setRawMode(true)
process.stdin.on('data', bytes => {
  fs.appendFileSync(id + '.input', bytes)
  send('ECHO-' + bytes + '\r\n')
})
process.stdout.on('resize', () => save('width', process.stdout.columns))
send('\x1b[32mPID-' + process.pid + '\x1b[0m\r\n')
if (process.env.TEST_INPUT === '1') send('sample.ts:2:3\r\n')
let n = 0
setInterval(() => {
  save('heartbeat', ++n)
  if (fs.existsSync(id + '.flood')) {
    fs.unlinkSync(id + '.flood')
    process.stdout.write(('line-' + 'x'.repeat(72) + '\r\n').repeat(20000) + 'FLOOD-DONE\r\n', () => save('drained', 1))
  }
  if (fs.existsSync(id + '.end')) process.stdout.write('FINAL-MARKER\r\n', () => process.exit(7))
}, 100)
