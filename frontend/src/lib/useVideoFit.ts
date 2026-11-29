import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from 'react'

/** Maximum aspect-ratio mismatch allowed before switching from `object-cover` to `object-contain`. */
const MAX_CROP_MISMATCH = 1.35

export function shouldContainVideo(srcW: number, srcH: number, boxW: number, boxH: number): boolean {
  if (srcW <= 0 || srcH <= 0 || boxW <= 0 || boxH <= 0) return false
  const srcAspect = srcW / srcH
  const boxAspect = boxW / boxH
  const mismatch = Math.max(srcAspect / boxAspect, boxAspect / srcAspect)
  return mismatch > MAX_CROP_MISMATCH
}

/**
 * Measures the rendered video's natural dimensions against its container box and switches to
 * `object-contain` whenever orientation or aspect ratio differs enough to cause excessive face cropping.
 */
export function useVideoFit(forceContain = false) {
  const [boxEl, setBoxEl] = useState<HTMLDivElement | null>(null)
  const srcSize = useRef<{ w: number; h: number }>({ w: 0, h: 0 })
  const [contain, setContain] = useState(forceContain)

  const recompute = useCallback(
    (el: HTMLDivElement | null) => {
      if (forceContain || !el) return
      const next = shouldContainVideo(srcSize.current.w, srcSize.current.h, el.clientWidth, el.clientHeight)
      setContain((prev) => (prev === next ? prev : next))
    },
    [forceContain],
  )

  useEffect(() => {
    if (!boxEl || forceContain) return
    const ro = new ResizeObserver(() => recompute(boxEl))
    ro.observe(boxEl)
    return () => ro.disconnect()
  }, [boxEl, forceContain, recompute])

  const handleVideoMetrics = useCallback(
    (e: SyntheticEvent<HTMLVideoElement>) => {
      const v = e.currentTarget
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        srcSize.current = { w: v.videoWidth, h: v.videoHeight }
        recompute(boxEl)
      }
    },
    [boxEl, recompute],
  )

  return [setBoxEl, forceContain || contain, handleVideoMetrics] as const
}
