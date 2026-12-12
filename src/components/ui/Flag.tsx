// Circular country flags from the circle-flags package (MIT, HatScripts). `?no-inline` keeps each SVG a separate
// same-origin file: an inlined data: URI would break the CSP (img-src 'self').
import cn from 'circle-flags/flags/cn.svg?no-inline'
import eu from 'circle-flags/flags/eu.svg?no-inline'
import jp from 'circle-flags/flags/jp.svg?no-inline'
import kr from 'circle-flags/flags/kr.svg?no-inline'
import us from 'circle-flags/flags/us.svg?no-inline'

const flags = { USD: us, KRW: kr, JPY: jp, EUR: eu, CNY: cn, US: us, KR: kr } as const
export type FlagCode = keyof typeof flags

export function Flag({ code, size = 16 }: { code: string; size?: number }) {
  const src = (flags as Record<string, string>)[code]
  return src ? <img className="flag" src={src} alt="" width={size} height={size} loading="lazy" decoding="async" aria-hidden="true" /> : null
}
