import { isTauri } from '@tauri-apps/api/core'
import { readAudioInput, SAFE_DECODE_BYTES } from '../core/audio'
import { m4aAudioSeconds } from '../core/m4aDuration'
import type { SourceType } from '../core/note'
import { isMac, isWindows } from './platform'
import { readMovieAudio } from './tauri'
const isM4a = (f: File) => f.name.toLowerCase().endsWith('.m4a')
export function audioInput(
  f: File | null,
  type: SourceType,
  cancel: AbortSignal,
  duration?: number | null,
  onRead?: (task: ReturnType<typeof readMovieAudio>) => void,
) {
  // 重开的原视频没有测时长，和长视频一样优先使用系统解码，避免一次性解码进内存。
  const macLong = duration != null ? duration >= 5 * 60 : duration === undefined || (f?.size ?? 0) >= SAFE_DECODE_BYTES
  const longVideo =
    type === '视频' && ((isMac && macLong) || (isWindows && (duration === undefined || (duration ?? 0) >= 2 * 60)))
  const recording = type === '音频' && !!f && isM4a(f)
  const systemFirst = longVideo || (isMac && type === '音频' && (recording || macLong))
  return {
    readFile: () => (f ? readAudioInput(f, cancel) : Promise.reject(new Error('缺少原文件。'))),
    systemAudio:
      isTauri() && f && (systemFirst || (isMac && f.name.toLowerCase().endsWith('.mov')))
        ? {
            preferred: systemFirst,
            read: () => {
              const task = readMovieAudio(f, cancel)
              onRead?.(task)
              return task
            },
          }
        : undefined,
    audioSeconds: recording ? m4aAudioSeconds(f) : undefined,
  }
}
