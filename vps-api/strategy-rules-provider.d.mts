export function entryDecision(input: { metNow: boolean; metBefore: boolean | null; entryMode: 'new' | 'met' }): boolean
export function exitDecision(input: { move: number; held: number; metNow: boolean; exitOnRelease: boolean; stop: number | null; take: number | null; maxHold: number | null }): 'stop' | 'take' | 'release' | 'hold-days' | null
