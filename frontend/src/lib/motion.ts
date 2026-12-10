import type { Transition } from 'motion/react'

/**
 * House springs. Critically damped (bounce 0) by default: nothing here is
 * thrown or flicked, so nothing should overshoot.
 */
export const SPRING: Transition = { type: 'spring', bounce: 0, duration: 0.5 }
export const SPRING_FAST: Transition = { type: 'spring', bounce: 0, duration: 0.3 }
export const SPRING_SLOW: Transition = { type: 'spring', bounce: 0, duration: 0.8 }

/** Rise into place from slightly below. */
export const RISE = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: SPRING },
}
