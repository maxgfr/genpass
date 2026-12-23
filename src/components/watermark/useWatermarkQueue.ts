import { useCallback, useRef, useState } from 'react'
import { downloadBlob } from '../../lib/download'
import {
  defaultOutputFor,
  mimeFor,
  outputFilename,
  sniffKind,
  type FileKind,
  type OutputFormat,
} from '../../lib/fileKind'
import { decodeHeic } from '../../lib/heic'
import { decodeImage, watermarkImage } from '../../lib/imageWatermark'
import { imageToPdf, watermarkPdf } from '../../lib/pdfWatermark'
import { isBlank, type WatermarkConfig } from '../../lib/watermark'
import { zipStore } from '../../lib/zip'

export interface WatermarkJob {
  id: string
  file: File
  name: string
  size: number
  /** null when the file is of a kind this app cannot open. */
  kind: FileKind | null
  format: OutputFormat
  status: 'queued' | 'processing' | 'done' | 'error'
  output?: { blob: Blob; name: string }
  error?: string
}

/** Beyond this, a browser tab is likely to die rather than produce a file. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024

const UNSUPPORTED = 'Not a supported document — PDF, PNG, JPEG, WebP and HEIC only.'

function messageFor(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return 'This file could not be watermarked.'
}

/** Let React paint and let the previous file's buffers be collected. */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

async function decode(file: File, kind: FileKind): Promise<ImageBitmap> {
  return kind === 'heic' ? decodeHeic(file) : decodeImage(file)
}

async function runJob(job: WatermarkJob, cfg: WatermarkConfig): Promise<{ blob: Blob; name: string }> {
  const bytes = () => job.file.arrayBuffer().then((buffer) => new Uint8Array(buffer))

  if (job.kind === 'pdf') {
    const out = await watermarkPdf(await bytes(), cfg)
    return {
      blob: new Blob([out as BlobPart], { type: mimeFor('pdf') }),
      name: outputFilename(job.name, 'pdf'),
    }
  }

  const bitmap = await decode(job.file, job.kind!)
  try {
    if (job.format === 'pdf') {
      // pdf-lib embeds only PNG and JPEG, so an image-sourced PDF goes through
      // the canvas either way. Watermarking in that same pass is what keeps the
      // PDF identical to what the preview showed.
      const image = await watermarkImage(bitmap, cfg, 'png')
      const out = await imageToPdf(new Uint8Array(await image.arrayBuffer()), 'png')
      return {
        blob: new Blob([out as BlobPart], { type: mimeFor('pdf') }),
        name: outputFilename(job.name, 'pdf'),
      }
    }

    const blob = await watermarkImage(bitmap, cfg, job.format)
    // toBlob quietly falls back to PNG when a browser cannot encode the
    // requested type. Name the file after what actually came back.
    const actual = blob.type === mimeFor(job.format) ? job.format : 'png'
    return { blob, name: outputFilename(job.name, actual) }
  } finally {
    bitmap.close?.()
  }
}

let sequence = 0

export function useWatermarkQueue(cfg: WatermarkConfig) {
  const [jobs, setJobs] = useState<WatermarkJob[]>([])
  const [running, setRunning] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  /** The queue as it is now, ahead of the next render: a run reads it between files. */
  const jobsRef = useRef<WatermarkJob[]>([])
  const cfgRef = useRef(cfg)
  cfgRef.current = cfg

  const change = useCallback((next: (current: WatermarkJob[]) => WatermarkJob[]) => {
    jobsRef.current = next(jobsRef.current)
    setJobs(jobsRef.current)
  }, [])

  const patch = useCallback(
    (id: string, changes: Partial<WatermarkJob>) =>
      change((current) => current.map((job) => (job.id === id ? { ...job, ...changes } : job))),
    [change],
  )

  const addFiles = useCallback(async (files: File[]) => {
    const added: WatermarkJob[] = []
    for (const file of files) {
      const kind = file.size > MAX_FILE_BYTES ? null : await sniffKind(file)
      added.push({
        id: `wm-${++sequence}`,
        file,
        name: file.name,
        size: file.size,
        kind,
        format: kind ? defaultOutputFor(kind) : 'png',
        status: kind ? 'queued' : 'error',
        error: kind
          ? undefined
          : file.size > MAX_FILE_BYTES
            ? `Larger than the ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB limit.`
            : UNSUPPORTED,
      })
    }
    change((current) => [...current, ...added])

    const usable = added.filter((job) => job.kind).length
    const rejected = added.length - usable
    setAnnouncement(
      `${usable} ${usable === 1 ? 'document' : 'documents'} added` +
        (rejected > 0 ? `, ${rejected} not supported` : '') +
        '.',
    )
  }, [change])

  const remove = useCallback((id: string) => {
    change((current) => current.filter((job) => job.id !== id))
  }, [change])

  const clear = useCallback(() => {
    change(() => [])
    setAnnouncement('')
  }, [change])

  const setFormat = useCallback(
    (id: string, format: OutputFormat) => {
      // The existing output was written in the old format, so it is stale.
      patch(id, { format, status: 'queued', output: undefined, error: undefined })
    },
    [patch],
  )

  /**
   * Re-queue finished work when the watermark itself changes: a Download
   * button that hands out a file the preview no longer matches is a lie.
   */
  const invalidate = useCallback(() => {
    change((current) =>
      current.map((job) =>
        job.status === 'done' ? { ...job, status: 'queued', output: undefined } : job,
      ),
    )
  }, [change])

  const run = useCallback(async () => {
    const pending = jobsRef.current.filter((job) => job.status === 'queued' && job.kind)
    if (!pending.length || running) return

    setRunning(true)
    // Strictly sequential: a 12 MP photo is ~100 MB of live buffers while it is
    // being processed, and running a batch in parallel multiplies that by the
    // batch size for no gain — encode and decode are already off-thread.
    for (const [index, { id }] of pending.entries()) {
      // As it is now: the watermark or the format may have changed, or the file
      // been removed, since the button was pressed.
      const job = jobsRef.current.find((candidate) => candidate.id === id)
      if (!job) continue
      const cfg = cfgRef.current
      if (isBlank(cfg)) break // cleared meanwhile: the rest stays in the queue
      patch(job.id, { status: 'processing', error: undefined })
      setAnnouncement(`Watermarking ${index + 1} of ${pending.length}.`)
      try {
        const output = await runJob(job, cfg)
        // Changed while this file was being written: it goes back to the queue.
        if (cfgRef.current === cfg) patch(job.id, { status: 'done', output })
        else patch(job.id, { status: 'queued' })
      } catch (err) {
        patch(job.id, { status: 'error', error: messageFor(err) })
      }
      await yieldToBrowser()
    }
    setRunning(false)
    // Counted at the end: a change made on the way sends finished files back to the queue.
    const count = (status: WatermarkJob['status']) =>
      pending.filter(({ id }) => jobsRef.current.some((job) => job.id === id && job.status === status)).length
    const [done, failed, queued] = [count('done'), count('error'), count('queued')]
    setAnnouncement(
      `${done} of ${pending.length} watermarked` +
        (failed > 0 ? `, ${failed} failed` : '') +
        (queued > 0 ? `, ${queued} still to do` : '') +
        '.',
    )
  }, [patch, running])

  const download = useCallback((id: string) => {
    const job = jobsRef.current.find((candidate) => candidate.id === id)
    if (job?.output) downloadBlob(job.output.blob, job.output.name)
  }, [])

  const downloadAll = useCallback(async () => {
    const finished = jobsRef.current.filter((job) => job.output)
    if (!finished.length) return
    const files = await Promise.all(
      finished.map(async (job) => ({
        name: job.output!.name,
        data: new Uint8Array(await job.output!.blob.arrayBuffer()),
      })),
    )
    downloadBlob(zipStore(files), 'genpass-watermarked.zip')
  }, [])

  const finished = jobs.filter((job) => job.status === 'done').length
  const pending = jobs.filter((job) => job.status === 'queued' && job.kind).length

  return {
    jobs,
    running,
    announcement,
    finished,
    pending,
    addFiles,
    remove,
    clear,
    setFormat,
    invalidate,
    run,
    download,
    downloadAll,
  }
}
