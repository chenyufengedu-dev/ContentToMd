import { computed, ref, onBeforeUnmount, onMounted, nextTick, shallowRef, watch, type Ref, type ComputedRef } from 'vue'
import { FRAME_LINKS, verifiedFrameLinks } from '../../core/frameLinks'
import { previewVideoFrames } from '../../core/videoFrames'
import {
  formatDuration,
  rangeLabel,
  cueTime,
  decodeTo16kMono,
  waveformEnvelope,
  waveformOutline,
} from '../../core/audio'
import { currentRow, transcriptRows } from '../../core/transcript'
import { resolveAttachment } from '../../core/library'
import { notesRoot } from '../../core/config'
import { readVideoAttachment } from '../../shell/tauri'
import { isWindows } from '../../shell/platform'
import { useVideoLayout } from '../../components/videoLayout'
import { toast } from '../../components/useToast'
import type { Organization } from '../../core/noteRecovery'
import type { Job } from '../../core/pipeline'
import type { ConfirmProps } from './types'

export function videoToast(text: string, error = false) {
  toast(text, { kind: error ? 'error' : 'ok' })
}

/** 每次编辑只保留一套播放状态。播放、时间戳和截图共用原文件的时间坐标。 */
export function useNotePlayer(
  props: Readonly<ConfirmProps>,
  organization: Ref<Organization | undefined>,
  contrastText: ComputedRef<string>,
  mediaRange: ComputedRef<Job['mediaRange']>,
  savedTiming: Ref<Job['timing']>,
  clearLink: () => void,
) {
  const savedVideo = ref(props.edit?.meta.video)
  const savedAudio = ref(props.edit?.meta.audio)
  const savedMedia = computed(() => (props.job.type === '音频' ? savedAudio.value : savedVideo.value))
  const localFile = computed(() =>
    !props.edit && props.job.mode === '本地收藏' ? (props.audioFile ?? props.videoFile) : undefined,
  )
  const isMedia = computed(() => props.job.type === '视频' || props.job.type === '音频')
  const retainedPath = computed(() => {
    const e = props.edit
    if (!e || !isMedia.value || e.mediaSize === null || e.mediaSize === 0) return ''
    const rel = savedMedia.value
    if (props.job.type === '音频' && !/\.(?:mp3|wav|m4a)$/i.test(rel ?? '')) return ''
    const path = rel ? resolveAttachment(e.path, rel) : ''
    return path.startsWith('附件/') && !path.split(/[\\/]/).includes('..') ? path : ''
  })
  const mediaResult = computed(() => (props.edit ? organization.value : props.job))
  const mediaPreview = computed(
    () =>
      !!contrastText.value &&
      (props.edit
        ? !!retainedPath.value && !!(organization.value || savedTiming.value?.length)
        : !!(props.videoFile || props.audioFile)),
  )
  const comparing = ref(!props.edit && mediaPreview.value)
  const frameTimes = computed(() => mediaResult.value?.frameTimes)
  const frameLinks = computed(() =>
    props.job.type === '视频' && (props.videoFile || (organization.value && retainedPath.value))
      ? verifiedFrameLinks(FRAME_LINKS.parse(mediaResult.value?.frameLinks), frameTimes.value ?? [])
      : [],
  )
  const hasAssociations = computed(() => frameLinks.value.length > 0)
  const keepPlayer = computed(() => mediaPreview.value || hasAssociations.value)
  const videoWithoutText = props.job.type === '视频' && props.job.mode === '视觉收藏' && props.job.transcript === ''
  const videoPanel = ref(
    !mediaPreview.value && (videoWithoutText || props.job.frameTimes !== undefined) && !!props.videoFile && !props.edit,
  )
  const videoPlayer = ref<HTMLVideoElement>()
  const audioPlayer = ref<HTMLAudioElement>()
  const playerEl = computed(() => audioPlayer.value ?? videoPlayer.value)
  const recordingUrl = ref(props.audioFile ? URL.createObjectURL(props.audioFile) : '')
  const showRecording = computed(
    () =>
      (!mediaPreview.value || (props.edit && !organization.value && !comparing.value)) &&
      props.job.type === '音频' &&
      !!(localFile.value || retainedPath.value),
  )
  const audioUrl = computed(() => (mediaPreview.value ? recordingUrl.value : ''))
  const speed = ref(1)
  const RATES = [0.75, 1, 1.25, 1.5, 2]
  const playbackFailed = ref(false)
  const videoUrl = ref(props.videoFile ? URL.createObjectURL(props.videoFile) : '')
  const videoLoadError = ref(false)
  const expandedVideo = ref<HTMLDialogElement>()
  const videoExpanded = ref(false)
  function closeExpandedVideo() {
    if (expandedVideo.value?.open) return
    stopVideoMotion()
    videoExpanded.value = false
  }
  async function dismissVideo(event: Event) {
    if (isWindows) {
      event.preventDefault()
      // WebView2 的 close 事件晚于弹窗隐藏，先把播放器移回侧栏，避免中间尺寸为零。
      stopVideoMotion()
      videoExpanded.value = false
      await nextTick()
    }
    expandedVideo.value?.close()
  }
  const muted = ref(false)
  const volume = ref(1)
  async function expandVideo() {
    if (isWindows) {
      videoExpanded.value = true
      await nextTick()
    }
    expandedVideo.value?.showModal()
    if (!isWindows) videoExpanded.value = true
  }
  function changeVolume(event: Event) {
    if (!(event.target instanceof HTMLInputElement)) return
    volume.value = event.target.valueAsNumber
    if (playerEl.value) playerEl.value.volume = volume.value
    if (volume.value > 0) muted.value = false
  }
  const playTime = ref(0)
  const playDuration = ref(0)
  // 选段时末尾不足一秒也能选中。总时长沿用新增页的刻度，跳转仍按原始秒数。
  const clockDuration = computed(() => (mediaRange.value ? Math.ceil(playDuration.value) : playDuration.value))
  const rows = computed(() =>
    mediaPreview.value
      ? transcriptRows(
          contrastText.value,
          mediaResult.value ? mediaResult.value.timing : savedTiming.value,
          playbackFailed.value ? 0 : playDuration.value,
        )
      : [],
  )
  const timed = computed(() => rows.value.flatMap((r, index) => (r.cue ? [{ ...r, index }] : [])))
  // 起声前留一点余量，点句首后立即标出目标句。
  const REPLAY_LEAD = 0.06
  const current = computed(() => timed.value[currentRow(timed.value, playTime.value + REPLAY_LEAD)]?.index)
  const playbackPercent = computed(() => (playDuration.value ? (100 * playTime.value) / playDuration.value : 0) + '%')
  const playerWave = computed(() => {
    const wave = props.job.waveform
    // 旧稿沿用原有高度，按中线对称绘制，不重新读取录音。
    return waveformOutline(Array.isArray(wave) ? wave.flatMap((peak) => [peak, peak, peak]) : wave?.envelope)
  })
  const marks = computed(() =>
    (frameTimes.value ?? []).filter((t) => Number.isFinite(t) && t >= 0 && t <= playDuration.value),
  )
  const videoAspect = ref(16 / 9)
  const { referencesOpen, leaving, toggleReferences, stop: stopVideoMotion } = useVideoLayout(videoPlayer, videoAspect)
  if (mediaPreview.value && frameTimes.value?.length) referencesOpen.value = true
  const showFrames = computed(() => videoPanel.value || videoExpanded.value)
  const selectedFrame = ref<number>()
  const previews = ref<Record<number, string>>({})
  const showPreviews = computed(() => referencesOpen.value || selectedFrame.value !== undefined)
  watch([showPreviews, showFrames, videoUrl, marks], async ([open, panel, url, times], previous, onCleanup) => {
    if (url !== previous[2]) previews.value = {}

    if (!open || !panel || !url || !times.length || typeof OffscreenCanvas === 'undefined') return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const missing = times.filter((time) => !previews.value[time])
      if (!missing.length) return
      await previewVideoFrames(url, missing, controller.signal, (time, data) => {
        previews.value[time] = data
      })
    } catch {
      // 缩略图不可用时仍可按时间定位原视频。
    }
  })
  const previousMark = computed(() => marks.value.filter((t) => t < playTime.value - 0.05).at(-1))
  const nextMark = computed(() => marks.value.find((t) => t > playTime.value + 0.05))
  function jumpToMark(time?: number) {
    const player = videoPlayer.value
    if (!player || time === undefined) return
    player.pause()
    player.currentTime = time
    playTime.value = time
    if (videoExpanded.value && referencesOpen.value) {
      nextTick(() =>
        expandedVideo.value
          ?.querySelector('.reference-frame[aria-current=true]')
          ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
      )
    }
  }

  function loadMetadata() {
    const player = playerEl.value
    if (!player) return
    playDuration.value = Number.isFinite(player.duration) ? player.duration : 0
    const start = mediaRange.value?.start ?? 0
    if ((start || organization.value || savedTiming.value?.length) && start < playDuration.value)
      player.currentTime = start
    playTime.value = player.currentTime
    playbackFailed.value = false
    if (player instanceof HTMLVideoElement && player.videoHeight > 0)
      videoAspect.value = player.videoWidth / player.videoHeight
  }
  const playing = ref(false)
  // 旧录音移除后仍可能收到迟到的暂停或报错，不能改变新播放器的状态。
  function currentAudio(handle: (audio: HTMLAudioElement) => void) {
    return (event: Event) => {
      const audio = audioPlayer.value
      if (audio && event.currentTarget === audio) handle(audio)
    }
  }
  const stopped = currentAudio(() => (playing.value = false))
  const audioEvents = {
    loadedmetadata: currentAudio(loadMetadata),
    timeupdate: currentAudio((audio) => (playTime.value = audio.currentTime)),
    play: currentAudio(() => (playing.value = true)),
    pause: stopped,
    ended: stopped,
    error: currentAudio(() => (playbackFailed.value = true)),
  }
  function frameLabel(caption: string) {
    return caption.replace(/^0(?=\d:\d{2}$)/, '')
  }
  function seekFrame(caption: string) {
    const parts = caption.match(/^(\d+):(\d{2})$/)
    if (parts && videoPlayer.value) {
      videoPlayer.value.currentTime = Number(parts[1]) * 60 + Number(parts[2])
      playTime.value = videoPlayer.value.currentTime
    }
  }
  function seekFromSlider(event: Event) {
    if (event.target instanceof HTMLInputElement && playerEl.value) {
      playerEl.value.currentTime = event.target.valueAsNumber
      playTime.value = playerEl.value.currentTime
      clearLink()
    }
  }
  function play(player: HTMLMediaElement) {
    void player.play().catch((error) => {
      if (!disposed && player === playerEl.value && error?.name !== 'AbortError') {
        if (savedAudio.value) playbackFailed.value = true
        else videoToast(`无法播放${props.job.type}。`, true)
      }
    })
  }
  function replay(time: number) {
    const player = playerEl.value
    if (!player || time >= playDuration.value || playbackFailed.value) return
    clearLink()
    player.currentTime = Math.max(0, time - REPLAY_LEAD)
    playTime.value = player.currentTime
    play(player)
  }
  function togglePlayback() {
    const player = playerEl.value
    if (!player) return
    if (player.paused) play(player)
    else player.pause()
  }
  let disposed = false
  const videoLoading = new AbortController()
  let videoRead: Promise<Blob> | undefined

  function releaseVideoPlayer() {
    const player = videoPlayer.value
    if (!isWindows || !player) return
    player.removeAttribute('src')
    player.load()
    playing.value = false
  }
  async function loadSavedVideo() {
    const edit = props.edit
    if (edit && savedVideo.value && !videoUrl.value && !videoLoadError.value) {
      try {
        const path = resolveAttachment(edit.path, savedVideo.value)
        videoRead ??= readVideoAttachment(notesRoot(props.config), path, videoLoading.signal)
        const blob = await videoRead
        if (!disposed && !videoUrl.value) videoUrl.value = URL.createObjectURL(blob)
      } catch {
        if (!disposed) videoLoadError.value = true
      } finally {
        videoRead = undefined
      }
    }
  }
  async function readFrame(video: HTMLVideoElement, player: HTMLVideoElement, referenceTime?: number) {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('未找到画布')
    const sourceTime = video.currentTime
    const deadline = Date.now() + 3000
    while (true) {
      if (disposed || videoPlayer.value !== player) return
      if (Math.abs(video.currentTime - (referenceTime ?? sourceTime)) > 0.05) {
        videoToast('视频位置已改变，请重新添加。', true)
        return
      }
      if (!video.seeking && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        context.drawImage(video, 0, 0)
        // WebKit 可能在 seeked 之后才交出解码画面。只看透明度，黑场也是有效画面。
        if (
          [0.5, 0.25, 0.75].some(
            (p) => context.getImageData(Math.floor(canvas.width * p), Math.floor(canvas.height * p), 1, 1).data[3],
          )
        )
          break
      }
      if (Date.now() >= deadline) {
        videoToast('视频还没定位完成，请重试。', true)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('未生成画面')
    if (!disposed && videoPlayer.value === player) {
      const file = new File([blob], '画面.png', { type: 'image/png' })
      return {
        file,
        caption: cueTime(sourceTime),
        sourceTime: referenceTime ?? marks.value.find((time) => Math.abs(time - sourceTime) < 0.01) ?? sourceTime,
        width: canvas.width,
        height: canvas.height,
      }
    }
  }
  let recordingRead: Promise<Blob> | undefined
  const loadingAudio = ref(false)
  let playbackRequest = 0
  function readRecording() {
    return (recordingRead ??= readVideoAttachment(
      notesRoot(props.config),
      retainedPath.value,
      videoLoading.signal,
    ).catch((error) => {
      recordingRead = undefined
      throw error
    }))
  }
  async function toggleRecording() {
    const player = audioPlayer.value
    if (!player || !showRecording.value || loadingAudio.value || !props.active) return
    if (!recordingUrl.value) {
      const request = ++playbackRequest
      loadingAudio.value = true
      try {
        const blob = await readRecording()
        if (disposed || request !== playbackRequest || player !== audioPlayer.value || !props.active) return
        recordingUrl.value = URL.createObjectURL(blob)
        recordingRead = undefined
        // 仅让模板设置一次地址。重复写 src 会打断刚开始的播放。
        await nextTick()
        if (disposed || request !== playbackRequest || player !== audioPlayer.value || !props.active) return
      } catch {
        if (!disposed && request === playbackRequest) playbackFailed.value = true
        return
      } finally {
        loadingAudio.value = false
      }
    }
    togglePlayback()
  }
  const mediaName = computed(() => localFile.value?.name ?? retainedPath.value.split('/').at(-1))
  const preview = shallowRef<{ poster?: string; wave?: ReturnType<typeof waveformOutline>; seconds?: number }>({})
  const mediaInfo = computed(() => ({
    name: mediaName.value,
    size: localFile.value?.size ?? props.edit?.mediaSize,
    video: props.job.type === '视频',
    seconds: props.job.duration ?? preview.value.seconds,
    ...preview.value,
  }))
  // 预览只在本地生成。打开笔记时不为缩略图整段载入大附件，也不重新转写。
  onMounted(async () => {
    const file = localFile.value
    const { size, video } = mediaInfo.value
    if (!size || !mediaName.value || (!file && (!props.edit?.appNote || size > 30 * 1024 ** 2))) return
    if (!video && (size > 10 * 1024 ** 2 || (props.job.duration ?? 0) > 600)) return
    const signal = videoLoading.signal
    try {
      const blob =
        file ??
        (await (video ? readVideoAttachment(notesRoot(props.config), retainedPath.value, signal) : readRecording()))
      signal.throwIfAborted()
      if (video) {
        const url = URL.createObjectURL(blob)
        try {
          const time = props.job.mediaRange?.start ?? 0.1
          await previewVideoFrames(url, [time], signal, (_, poster) => {
            preview.value = { poster }
          })
        } finally {
          URL.revokeObjectURL(url)
        }
      } else {
        const { samples, duration } = await decodeTo16kMono(await blob.arrayBuffer(), signal)
        const wave = waveformOutline(await waveformEnvelope(samples, signal, 1200), 600)
        if (!signal.aborted) preview.value = { wave, seconds: duration }
      }
    } catch {
      // 解不开时保留文件名、大小和原文件，不阻止整理或保存。
    }
  })
  const duration = computed(() => {
    if (mediaRange.value) return rangeLabel(mediaRange.value)
    const seconds = props.job.duration ?? 0
    return seconds >= 0.5 ? formatDuration(seconds) : ''
  })
  const showPlayer = computed(() => videoPanel.value || (mediaPreview.value && comparing.value))
  // 右侧转写稿和正文录音可能在同一帧交接。趁旧元素还在时暂停，不依赖异步的 pause 事件。
  watch(
    () => props.active && (showRecording.value ? 'recording' : showPlayer.value && 'preview'),
    (_, previous) => {
      if (!previous) return
      playbackRequest++
      const player = playerEl.value
      if (player && !player.paused) player.pause()
      playing.value = false
    },
  )

  const mediaSignal = videoLoading.signal
  function preparePlayback(result?: Organization, file?: File) {
    if (!keepPlayer.value) return
    playbackRequest++
    playbackFailed.value = false
    playDuration.value = playTime.value = 0
    if (props.job.type === '视频') {
      if (file && !videoUrl.value) videoUrl.value = URL.createObjectURL(file)
      if (!videoUrl.value) void loadSavedVideo()
      // 同一视频已经加载完成时，切换对照不会再次触发 loadedmetadata。
      else if (videoPlayer.value?.duration) loadMetadata()
    } else if (!recordingUrl.value) {
      if (file) recordingUrl.value = URL.createObjectURL(file)
      else
        void readRecording()
          .then((blob) => {
            recordingRead = undefined
            if (!disposed && organization.value === result && !recordingUrl.value)
              recordingUrl.value = URL.createObjectURL(blob)
          })
          .catch(() => {
            if (!disposed && organization.value === result) playbackFailed.value = true
          })
    } else if (audioPlayer.value?.duration) loadMetadata()
  }
  onBeforeUnmount(() => {
    disposed = true
    videoLoading.abort()
    releaseVideoPlayer()
    if (audioPlayer.value && !audioPlayer.value.paused) audioPlayer.value.pause()
    if (recordingUrl.value) URL.revokeObjectURL(recordingUrl.value)
    if (videoUrl.value) URL.revokeObjectURL(videoUrl.value)
  })

  return {
    savedVideo,
    savedAudio,
    savedMedia,
    isMedia,
    retainedPath,
    localFile,
    mediaName,
    mediaInfo,
    mediaPreview,
    duration,
    frameTimes,
    frameLinks,
    hasAssociations,
    keepPlayer,
    videoWithoutText,
    videoPanel,
    comparing,
    showPlayer,
    showRecording,
    videoPlayer,
    audioPlayer,
    audioEvents,
    playerEl,
    audioUrl,
    recordingUrl,
    videoUrl,
    videoLoadError,
    playbackFailed,
    loadingAudio,
    speed,
    RATES,
    muted,
    volume,
    changeVolume,
    playTime,
    playDuration,
    clockDuration,
    playing,
    playbackPercent,
    playerWave,
    rows,
    timed,
    current,
    replay,
    togglePlayback,
    toggleRecording,
    loadMetadata,
    seekFromSlider,
    expandedVideo,
    videoExpanded,
    closeExpandedVideo,
    dismissVideo,
    expandVideo,
    videoAspect,
    referencesOpen,
    leaving,
    toggleReferences,
    showFrames,
    selectedFrame,
    previews,
    marks,
    previousMark,
    nextMark,
    jumpToMark,
    frameLabel,
    seekFrame,
    releaseVideoPlayer,
    loadSavedVideo,
    readFrame,
    preparePlayback,
    mediaSignal,
  }
}
