import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { windowsSystemFile } from '../pty/launch'

// Enumerate names only. Opening every root could wake removable media or
// block on an offline network share. Validate accessibility on navigation.
export function windowsDrives(home: string): Promise<string[]> {
  const shell = windowsSystemFile('WindowsPowerShell\\v1.0\\powershell.exe', process.env)
  return new Promise(resolve => {
    execFile(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '[System.IO.Directory]::GetLogicalDrives()'],
      { windowsHide: true, timeout: 3000, maxBuffer: 8192, encoding: 'utf8' }, (error, stdout) => {
        const roots = [win32.parse(home).root, win32.parse(shell).root]
        if (!error) roots.push(...stdout.split(/\r?\n/))
        const drives = roots.map(root => root.trim().toUpperCase()).filter(root => /^[A-Z]:\\$/.test(root))
        resolve([...new Set(drives)].sort())
      })
  })
}
