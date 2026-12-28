// Own the profile outside Electron. On Windows Chromium can still have handles
// open during the quit event, and a blocked main thread cannot run its watchdog.
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const electron = require('electron')
const profile = fs.mkdtempSync(join(tmpdir(), 'workbench-test-'))
try {
  // These assertions read xterm's DOM cells. Pass Chromium flags before Electron
  // starts, so even hardware-accelerated runners use the same renderer.
  const flags = ['--noerrdialogs', '--disable-gpu', '--disable-webgl', '--disable-backgrounding-occluded-windows']
  const { error, status, signal } = spawnSync(electron, [...flags, join(__dirname, 'recovery.cjs')], {
    env: { ...process.env, WORKBENCH_TEST_PARENT: profile },
    stdio: 'inherit', timeout: 180000, killSignal: 'SIGKILL',
  })
  if (error) throw error
  if (status !== 0) throw Error('Electron recovery tests stopped: ' + (signal || status))
  if (!fs.existsSync(join(profile, 'passed'))) throw Error('Electron exited before completing all recovery assertions')
} finally {
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10 })
}
