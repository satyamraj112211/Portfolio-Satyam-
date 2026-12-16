import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ArrowUp, RotateCcw, Volume2, VolumeX, X } from 'lucide-react'
import { createAgentBuild, willAutoBuild, type AgentBuildEngine, type BuildPhase, type BuildProgress, type BuildResult } from '../lib/agentBuild'
import { useMotionPrefs } from '../lib/motion'
import { scrollToTarget } from '../lib/smoothScroll'
import { REPLAY_BUILD } from '../lib/events'

const SPEEDS = [1, 2, 4]
const DOTS = ['#ffffff', '#5cc8ff', '#7ef0c8', '#ff8fb1', '#ffd479']

type View = { kind: 'hidden' } | { kind: 'running'; phase: BuildPhase } | { kind: 'done'; result: BuildResult }

/** Runs the agent build and owns its control pill: live counters, speed, sound, skip and replay. */
export function AgentBuild() {
  const { reduced, touch, tier, setReady } = useMotionPrefs()
  const [view, setView] = useState<View>(() => (willAutoBuild() ? { kind: 'running', phase: 'scan' } : { kind: 'hidden' }))
  const [speedIndex, setSpeedIndex] = useState(0)
  const [sound, setSound] = useState(false)
  const engine = useRef<AgentBuildEngine | null>(null)
  const soundRef = useRef(false)
  const agentsEl = useRef<HTMLSpanElement>(null)
  const builtEl = useRef<HTMLSpanElement>(null)
  const totalEl = useRef<HTMLSpanElement>(null)
  const barEl = useRef<HTMLSpanElement>(null)

  const onProgress = useCallback((p: BuildProgress) => {
    if (agentsEl.current) agentsEl.current.textContent = String(p.agents)
    if (builtEl.current) builtEl.current.textContent = String(p.built)
    if (totalEl.current) totalEl.current.textContent = String(p.total)
    if (barEl.current) barEl.current.style.transform = `scaleX(${p.total ? p.built / p.total : 0})`
  }, [])

  const launch = useCallback(() => {
    engine.current?.destroy()
    const light = touch || tier === 'low'
    const next = createAgentBuild({
      minAgents: light ? 8 : 18,
      maxAgents: light ? 14 : 30,
      seconds: light ? 26 : 44,
      rich: !light,
      onReady: () => setReady(true),
      onPhase: (phase) => setView({ kind: 'running', phase }),
      onProgress,
      onDone: (result) => setView({ kind: 'done', result }),
    })
    engine.current = next
    setSpeedIndex(0)
    next.start()
    next.setSound(soundRef.current)
  }, [touch, tier, setReady, onProgress])

  const launchRef = useRef(launch)
  launchRef.current = launch

  // A layout effect, so the page is already hidden on the very first paint. Runs on mount
  // only: a pointer-type change (device toolbar, tablet dock) must not restart the build.
  useLayoutEffect(() => {
    if (willAutoBuild()) launchRef.current()
    return () => {
      engine.current?.destroy()
      engine.current = null
    }
  }, [])

  useEffect(() => {
    if (reduced) return
    // One frame later, so a closing palette has released its scroll lock.
    const replay = () => requestAnimationFrame(launch)
    window.addEventListener(REPLAY_BUILD, replay)
    return () => window.removeEventListener(REPLAY_BUILD, replay)
  }, [reduced, launch])

  useEffect(() => {
    if (view.kind !== 'done') return
    const id = window.setTimeout(() => setView({ kind: 'hidden' }), view.result.skipped ? 5000 : 14000)
    return () => clearTimeout(id)
  }, [view])

  const changeSpeed = () => {
    const i = (speedIndex + 1) % SPEEDS.length
    setSpeedIndex(i)
    engine.current?.setSpeed(SPEEDS[i])
  }

  const toggleSound = () => {
    soundRef.current = !soundRef.current
    setSound(soundRef.current)
    engine.current?.setSound(soundRef.current)
  }

  const chip = 'grid h-8 min-w-8 place-items-center rounded-full bg-white/[0.07] px-2 text-[11px] text-mist-300 transition hover:bg-white/[0.14] hover:text-white'
  const running = view.kind === 'running'

  return (
    <>
      <span className="sr-only" role="status">
        {running ? 'The page is being built by an animation. Press Escape to skip it.' : view.kind === 'done' ? 'The page is ready.' : ''}
      </span>
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-[95] flex justify-center px-3 sm:bottom-5">
        <AnimatePresence>
          {view.kind !== 'hidden' && (
            <motion.div
              key="pill"
              data-ab-controls
              role="group"
              aria-label="Agent build controls"
              initial={{ y: 30, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 20, opacity: 0 }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
              className="glass pointer-events-auto flex max-w-full items-center gap-2 rounded-full py-1.5 pl-4 pr-1.5 font-mono text-[11px] text-mist-300 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)] sm:gap-3"
            >
              {running ? (
                <>
                  <span className="hidden -space-x-1 sm:flex" aria-hidden>
                    {DOTS.map((c) => (
                      <span key={c} className="h-2.5 w-2.5 rounded-full ring-2 ring-ink-850" style={{ background: c }} />
                    ))}
                  </span>
                  <span className="whitespace-nowrap" aria-hidden>
                    {view.phase === 'scan' ? (
                      <span className="text-mist-100">Scanning <span ref={totalEl}>0</span> layers…</span>
                    ) : (
                      <>
                        <span ref={agentsEl} className="tabular-nums text-mist-100">0</span> agents
                        <span className="mx-1.5 text-mist-500">·</span>
                        <span ref={builtEl} className="tabular-nums text-mist-100">0</span> / <span ref={totalEl}>0</span> layers
                      </>
                    )}
                  </span>
                  <span className="hidden h-[3px] w-16 overflow-hidden rounded-full bg-white/10 md:block" aria-hidden>
                    <span ref={barEl} className="block h-full w-full origin-left scale-x-0 rounded-full bg-aqua-400" />
                  </span>
                  {view.phase === 'build' && <span className="hidden rounded-full bg-aqua-400/15 px-2.5 py-1 text-aqua-400 sm:block" aria-hidden>Building</span>}
                  <button type="button" onClick={changeSpeed} className={chip} aria-label={`Playback speed ${SPEEDS[speedIndex]}x. Change speed`}>
                    {SPEEDS[speedIndex]}x
                  </button>
                  <button type="button" onClick={toggleSound} className={`${chip} hidden sm:grid`} aria-label={sound ? 'Mute build sounds' : 'Play build sounds'} aria-pressed={sound}>
                    {sound ? <Volume2 size={14} /> : <VolumeX size={14} />}
                  </button>
                  <button type="button" onClick={() => engine.current?.skip()} className="flex h-8 items-center gap-1 rounded-full bg-white px-3 text-[11px] font-medium text-ink-950 transition hover:bg-ember-400">
                    Skip <X size={13} />
                  </button>
                </>
              ) : view.kind === 'done' ? (
                <>
                  <span className="whitespace-nowrap text-mist-100">
                    {view.result.skipped ? 'Build skipped. Site ready.' : `Rebuilt by ${view.result.agents} agents in ${view.result.seconds.toFixed(1)}s`}
                  </span>
                  {!view.result.skipped && (
                    <button type="button" onClick={() => scrollToTarget(0, reduced)} className="flex h-8 items-center gap-1 whitespace-nowrap rounded-full bg-aqua-400 px-3 text-[11px] font-medium text-ink-950 transition hover:bg-white">
                      <ArrowUp size={13} /> <span className="hidden sm:inline">Back to top</span><span className="sm:hidden">Top</span>
                    </button>
                  )}
                  <button type="button" onClick={launch} className={`${chip} gap-1`} aria-label="Replay the agent build">
                    <span className="flex items-center gap-1"><RotateCcw size={13} /> <span className="hidden sm:inline">Replay</span></span>
                  </button>
                  <button type="button" onClick={() => setView({ kind: 'hidden' })} className={chip} aria-label="Dismiss">
                    <X size={14} />
                  </button>
                </>
              ) : null}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  )
}
