import { join } from 'node:path'
import type { SubagentLogTailResult } from '../../shared/protocol'
import { FsBoundaryError, isMissing, readRange } from '../fs-boundary'
import type { SubagentObserver } from './observer'

const MAX_TAIL_BYTES = 64 * 1024

export async function tailSubagentLog(
  observer: Pick<SubagentObserver, 'getRunDir'>, runKey: string, stepIndex: number,
): Promise<SubagentLogTailResult> {
  if (!Number.isSafeInteger(stepIndex) || stepIndex < 0) return { available: false }
  for (let attempt = 0; attempt < 2; attempt++) {
    const run = observer.getRunDir(runKey)
    if (!run) break
    try {
      return await run.boundary.withFile(join(run.path, `output-${stepIndex}.log`), async (file, stats) => {
        const size = Number(stats.size)
        if (!Number.isSafeInteger(size) || size === 0) return { available: false }
        const length = Math.min(MAX_TAIL_BYTES, size)
        const tail = await readRange(file, size - length, length)
        const truncated = size > length
        let start = 0
        // The byte limit can land in the middle of a UTF-8 character.
        if (truncated) while (start < 3 && (tail[start] & 0xc0) === 0x80) start++
        return { available: true, text: tail.toString('utf8', start), truncated }
      })
    } catch (error) {
      if (!(error instanceof FsBoundaryError) && !isMissing(error)) break
      // One bounded retry for replacement or truncation during the read.
    }
  }
  return { available: false }
}
