import { gsap } from './gsap'
import { jumpScroll } from './smoothScroll'
import { detectTier, prefersReducedMotion } from './device'

/**
 * The "agent build": a swarm of cursors appears to construct the finished page, layer by
 * layer, while the camera tours it. Everything is real DOM that is already laid out; a layer
 * is only hidden with `visibility`, which never touches the opacity/transform that Framer
 * Motion and GSAP animate, so the sections need no knowledge of this file.
 *
 * A section only needs a hint when the scan can't work it out:
 *   data-ab-atomic  build this subtree as one layer (use where React swaps children mid-tour)
 *   data-ab-box     always give this element its own layer
 *   data-ab-decor   background art: fades in without an agent
 *   data-ab-kind    force a layer kind ("text" wipes an SVG word like typing)
 *   data-ab-name    filename shown on the placeholder's tag
 */

const SEEN_KEY = 'agent-build-seen'
const BOTS = /bot|crawl|spider|slurp|lighthouse|headless/i
const COLORS = ['#ffffff', '#5cc8ff', '#7ef0c8', '#ff8fb1', '#b9a8ff', '#ffd479', '#ff9447']
const SCROLL_KEYS = new Set([' ', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End'])
const SCAN_SECONDS = 1.7
const MAX_REAL_SECONDS = 150
const CONTROLS = '[data-ab-controls]'
const INTERACTIVE = 'a, button, input, textarea, select, [data-cursor-label]'
const CURSOR_SVG =
  '<svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">' +
  '<path class="t-arrow" d="M2 1.5V15l3.9-3.4 2.7 5.5 2.5-1.1-2.7-5.4 5-.4z"/>' +
  '<path class="t-cross" d="M9 2v14M2 9h14"/>' +
  '<path class="t-ibeam" d="M6 2.5h1.5c.9 0 1.5.6 1.5 1.5v10c0 .9.6 1.5 1.5 1.5H12M12 2.5h-1.5c-.9 0-1.5.6-1.5 1.5M6 15.5h1.5c.9 0 1.5-.6 1.5-1.5"/>' +
  '</svg>'

let autoCache: boolean | null = null

/** Plays once per tab session. Never for reduced motion, slow devices, deep links or crawlers. */
export function willAutoBuild() {
  if (autoCache !== null) return autoCache
  autoCache = decideAuto()
  return autoCache
}

function decideAuto() {
  if (prefersReducedMotion()) return false
  if (new URLSearchParams(location.search).has('build')) return true
  if (detectTier() === 'low' || BOTS.test(navigator.userAgent)) return false
  if (location.hash && location.hash !== '#top') return false
  try {
    return !sessionStorage.getItem(SEEN_KEY)
  } catch {
    return true
  }
}

function markSeen() {
  try {
    sessionStorage.setItem(SEEN_KEY, '1')
  } catch {
    /* Storage can be blocked; the effect then simply plays again next load. */
  }
}

export type BuildPhase = 'scan' | 'build'
export type BuildProgress = { phase: BuildPhase; agents: number; built: number; total: number }
export type BuildResult = { skipped: boolean; agents: number; seconds: number }

type Options = {
  minAgents: number
  maxAgents: number
  /** Length of a full tour at 1x, in seconds. */
  seconds: number
  /** Motion trails and rulers; off on phones. */
  rich: boolean
  onReady: () => void
  onPhase: (phase: BuildPhase) => void
  onProgress: (p: BuildProgress) => void
  onDone: (r: BuildResult) => void
}

type Kind = 'text' | 'box' | 'media' | 'icon' | 'decor'
type Layer = { el: Element; kind: Kind; done: boolean; claimed: boolean; section: Element | null; name: string | null }
type Line = { top: number; bottom: number; left: number; right: number }
type Tool = 'arrow' | 'cross' | 'ibeam'

type Agent = {
  node: HTMLElement
  trail: HTMLElement[]
  trailX: number[]
  trailY: number[]
  trailOn: boolean
  x: number
  y: number
  tx: number
  ty: number
  tool: Tool
  job: Job | null
  wanderAt: number
}

type Frame = {
  root: HTMLElement
  dim: HTMLElement
  tag: HTMLElement
  el: Element | null
  /** Build-clock time after which a fading frame goes back to the pool. */
  fadeUntil: number
  w: number
  h: number
  label: string
}

type Job = {
  layer: Layer
  agent: Agent
  frame: Frame
  phase: 'travel' | 'work'
  t: number
  duration: number
  lines: Line[]
  span: number
  lastClip: string
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
const damp = (k: number, dt: number) => 1 - Math.exp(-k * dt)

function colorAlpha(c: string) {
  if (!c || c === 'transparent') return 0
  const m = c.match(/rgba?\(([^)]+)\)/)
  if (!m) return 1
  const parts = m[1].split(/[\s,/]+/).filter(Boolean)
  return parts.length > 3 ? parseFloat(parts[3]) : 1
}

function isBoxy(cs: CSSStyleDeclaration) {
  if (cs.backgroundImage !== 'none' || colorAlpha(cs.backgroundColor) > 0.01 || cs.boxShadow !== 'none') return true
  return (
    (parseFloat(cs.borderTopWidth) > 0 && colorAlpha(cs.borderTopColor) > 0.01) ||
    (parseFloat(cs.borderRightWidth) > 0 && colorAlpha(cs.borderRightColor) > 0.01) ||
    (parseFloat(cs.borderBottomWidth) > 0 && colorAlpha(cs.borderBottomColor) > 0.01) ||
    (parseFloat(cs.borderLeftWidth) > 0 && colorAlpha(cs.borderLeftColor) > 0.01)
  )
}

const hasOwnText = (el: Element) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())

/** A paragraph of styled spans (split headings, per-word scrubbing) is one thing to type, not forty. */
function isInlineRun(el: Element) {
  if (!el.children.length || !el.textContent?.trim()) return false
  return [...el.children].every((c) => {
    const cs = getComputedStyle(c)
    const inline = cs.display.startsWith('inline') && cs.position !== 'absolute'
    return inline && (!isBoxy(cs) || c.classList.contains('split-inner') || cs.backgroundClip === 'text')
  })
}

function scanLayers(roots: Element[]) {
  const layers: Layer[] = []
  const add = (el: Element, kind: Kind) => {
    el.setAttribute('data-ab', 'off')
    layers.push({
      el,
      kind: ((el as HTMLElement).dataset?.abKind as Kind) ?? kind,
      done: false,
      claimed: false,
      section: el.closest('section, footer, header'),
      name: el.getAttribute('data-ab-name'),
    })
  }

  const walk = (el: Element) => {
    const tag = el.tagName
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'BR' || el.classList.contains('sr-only')) return
    const cs = getComputedStyle(el)
    if (cs.display === 'none') return
    if (el.hasAttribute('data-ab-decor')) return add(el, 'decor')
    if (el.getAttribute('aria-hidden') === 'true' && cs.pointerEvents === 'none' && cs.position === 'absolute') {
      if (tag !== 'svg') return add(el, 'decor')
    }

    const r = el.getBoundingClientRect()
    if (el.hasAttribute('data-ab-atomic')) return add(el, hasOwnText(el) || isInlineRun(el) ? 'text' : 'box')
    if (tag === 'IMG' || tag === 'CANVAS' || tag === 'VIDEO') return add(el, 'media')
    if (tag === 'svg') return add(el, r.width < 40 && r.height < 40 ? 'icon' : 'media')
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return add(el, 'box')
    if (tag === 'PRE') return add(el, 'text')

    const boxy = isBoxy(cs)
    if (boxy && (r.width < 5 || r.height < 5)) return add(el, 'icon')
    // Buttons, chips and table-row-sized cards read better built as a single piece.
    if (boxy && r.height > 0 && r.height <= 72 && r.width <= 520) return add(el, 'box')
    if (hasOwnText(el) || isInlineRun(el)) return add(el, boxy ? 'box' : 'text')
    if (boxy || el.hasAttribute('data-ab-box')) add(el, 'box')
    for (const child of el.children) walk(child)
  }
  roots.forEach(walk)
  return layers
}

function measureLines(el: Element, box: DOMRect) {
  const range = document.createRange()
  range.selectNodeContents(el)
  const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1).sort((a, b) => a.top - b.top)
  const lines: Line[] = []
  for (const r of rects) {
    const last = lines[lines.length - 1]
    const top = r.top - box.top
    const bottom = r.bottom - box.top
    if (last && top < last.bottom - Math.min(bottom - top, last.bottom - last.top) * 0.5) {
      last.left = Math.min(last.left, r.left - box.left)
      last.right = Math.max(last.right, r.right - box.left)
      last.bottom = Math.max(last.bottom, bottom)
    } else {
      lines.push({ top, bottom, left: r.left - box.left, right: r.right - box.left })
    }
  }
  return lines.length ? lines : [{ top: 0, bottom: box.height, left: 0, right: box.width }]
}

export function createAgentBuild(opts: Options) {
  const html = document.documentElement
  const roots = [...document.querySelectorAll('header, main, footer')].filter((el) => !el.parentElement?.closest('header, main, footer'))

  let phase: BuildPhase | 'done' = 'scan'
  let destroyed = false
  let layers: Layer[] = []
  let waiting: Layer[] = []
  let scanned = false
  let scanT = 0
  let built = 0
  let speed = 1
  let clock = 0 // build time, scaled by speed
  let realSeconds = 0
  let startedBuild = 0
  let reportT = 0
  let scheduleT = 0
  let cam = 0
  let setY = 0 // where the camera last put the page, to tell its scrolling from the visitor's
  let vel = 0
  let inView = 0
  let blocked = false
  let atEndT = 0
  let graceUntil = 0
  let pace = 1
  let section: Element | null = null
  let rulerUntil = 0
  let rulersOn = false
  let lead: Element | null = null
  const guide = { l: 0, r: 0, t: 0, b: 0 }
  let audio: AudioContext | null = null
  let soundOn = false
  let lastTick = 0

  const jobs: Job[] = []
  const agents: Agent[] = []
  const frames: Frame[] = []

  const overlay = document.createElement('div')
  overlay.className = 'ab-overlay'
  overlay.setAttribute('aria-hidden', 'true')
  overlay.innerHTML =
    '<div class="ab-mono">S</div>' +
    '<div class="ab-guide ab-guide-v"></div><div class="ab-guide ab-guide-d"></div><div class="ab-guide ab-guide-h"></div>' +
    '<div class="ab-ruler ab-ruler-x"><i class="ab-band"></i></div><div class="ab-ruler ab-ruler-y"><i class="ab-band"></i></div>'
  const guideV = overlay.querySelector<HTMLElement>('.ab-guide-v')!
  const guideD = overlay.querySelector<HTMLElement>('.ab-guide-d')!
  const guideH = overlay.querySelector<HTMLElement>('.ab-guide-h')!
  const bandX = overlay.querySelector<HTMLElement>('.ab-ruler-x .ab-band')!
  const bandY = overlay.querySelector<HTMLElement>('.ab-ruler-y .ab-band')!
  const rulerLabels = () => {
    const x = overlay.querySelector('.ab-ruler-x')!
    const y = overlay.querySelector('.ab-ruler-y')!
    for (let i = 100; i < window.innerWidth; i += 100) {
      const s = document.createElement('span')
      s.textContent = String(i)
      s.style.left = `${i + 3}px`
      x.append(s)
    }
    for (let i = 100; i < window.innerHeight; i += 100) {
      const s = document.createElement('span')
      s.textContent = String(i)
      s.style.top = `${i + 3}px`
      y.append(s)
    }
  }

  const spawnAgent = (i: number) => {
    const color = COLORS[i % COLORS.length]
    const make = (cls: string) => {
      const n = document.createElement('div')
      n.className = cls
      n.style.setProperty('--c', color)
      n.dataset.tool = 'arrow'
      n.innerHTML = CURSOR_SVG
      overlay.append(n)
      return n
    }
    const cx = window.innerWidth / 2
    const cy = window.innerHeight / 2
    const side = i % 2 ? 1 : -1
    const x = cx + side * (70 + Math.random() * 36)
    const y = cy + (Math.random() - 0.5) * 70
    const trail = opts.rich ? [make('ab-agent ab-trail'), make('ab-agent ab-trail')] : []
    const agent: Agent = {
      node: make('ab-agent'),
      trail,
      trailX: [x, x],
      trailY: [y, y],
      trailOn: false,
      x,
      y,
      tx: x,
      ty: y,
      tool: 'arrow',
      job: null,
      wanderAt: 0,
    }
    agents.push(agent)
  }

  const setTool = (a: Agent, tool: Tool) => {
    if (a.tool === tool) return
    a.tool = tool
    a.node.dataset.tool = tool
    a.trail.forEach((t) => (t.dataset.tool = tool))
  }

  const acquireFrame = (layer: Layer) => {
    let f = frames.find((x) => !x.el)
    if (!f) {
      const root = document.createElement('div')
      root.className = 'ab-frame'
      root.innerHTML = '<i class="ab-fill"></i><b class="ab-h tl"></b><b class="ab-h tr"></b><b class="ab-h bl"></b><b class="ab-h br"></b><span class="ab-tag"></span><span class="ab-dim"></span>'
      overlay.append(root)
      f = { root, dim: root.querySelector('.ab-dim')!, tag: root.querySelector('.ab-tag')!, el: null, fadeUntil: 0, w: -1, h: -1, label: '' }
      frames.push(f)
    }
    f.el = layer.el
    f.fadeUntil = 0
    f.w = f.h = -1
    f.label = ''
    f.root.dataset.kind = layer.kind
    f.root.classList.remove('is-fading', 'is-filled')
    f.root.classList.add('is-on')
    f.tag.textContent = layer.name ?? ''
    f.tag.style.display = layer.name ? '' : 'none'
    return f
  }

  const placeFrame = (f: Frame, x: number, y: number, w: number, h: number) => {
    f.root.style.transform = `translate3d(${x}px,${y}px,0)`
    const rw = Math.round(w)
    const rh = Math.round(h)
    if (rw !== f.w || rh !== f.h) {
      f.w = rw
      f.h = rh
      f.root.style.width = `${rw}px`
      f.root.style.height = `${rh}px`
      f.root.classList.toggle('is-small', rh < 26 || rw < 60)
      const label = `${rw} × ${rh}`
      if (label !== f.label) f.dim.textContent = f.label = label
    }
  }

  const beep = (freq: number, gain: number, length = 0.04) => {
    if (!soundOn || !audio) return
    const osc = audio.createOscillator()
    const g = audio.createGain()
    osc.frequency.value = freq
    osc.type = 'triangle'
    g.gain.setValueAtTime(gain, audio.currentTime)
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + length)
    osc.connect(g).connect(audio.destination)
    osc.start()
    osc.stop(audio.currentTime + length)
  }

  const commit = (layer: Layer) => {
    if (layer.done) return
    layer.done = true
    built++
    layer.el.setAttribute('data-ab', 'on')
  }

  const startJob = (layer: Layer, agent: Agent, r: DOMRect) => {
    layer.claimed = true
    const area = clamp((r.width * r.height) / (window.innerWidth * window.innerHeight), 0, 1)
    const chars = layer.kind === 'text' ? (layer.el.textContent?.length ?? 8) : 0
    const duration =
      layer.kind === 'text' ? clamp(0.24 + chars * 0.014, 0.3, 1.5) * pace
      : layer.kind === 'media' ? (0.55 + area * 1.1) * pace
      : layer.kind === 'icon' ? 0.16
      : (0.32 + area * 0.9) * pace
    const job: Job = { layer, agent, frame: acquireFrame(layer), phase: 'travel', t: 0, duration, lines: [], span: 0, lastClip: '' }
    job.frame.root.classList.remove('is-on')
    agent.job = job
    setTool(agent, layer.kind === 'text' ? 'ibeam' : layer.kind === 'icon' ? 'arrow' : 'cross')
    jobs.push(job)
    if (layer.kind !== 'icon' && r.width * r.height > 2400) lead = layer.el
    if (layer.section !== section) {
      section = layer.section
      rulerUntil = clock + 3.2
    }
  }

  const reveal = (job: Job) => {
    const el = job.layer.el
    commit(job.layer)
    if (job.layer.kind === 'text') {
      ;(el as HTMLElement).style.clipPath = ''
    } else {
      el.animate([{ opacity: 0, offset: 0 }], { duration: (job.layer.kind === 'media' ? 520 : 260) / speed, easing: 'ease-out' })
    }
    beep(job.layer.kind === 'media' ? 520 : 880 + Math.random() * 300, 0.012)
    const f = job.frame
    f.root.classList.add('is-fading')
    f.fadeUntil = realSeconds + 0.28
    job.agent.job = null
    job.agent.wanderAt = 0
  }

  const updateJob = (job: Job, dt: number) => {
    const { layer, agent, frame } = job
    const r = layer.el.getBoundingClientRect()
    job.t += dt

    if (job.phase === 'travel') {
      const near = Math.hypot(agent.x - agent.tx, agent.y - agent.ty) < 14
      agent.tx = r.left + (layer.kind === 'icon' ? r.width / 2 : 0)
      agent.ty = r.top + (layer.kind === 'icon' ? r.height / 2 : 0)
      if (!near && job.t < 0.5) return true
      job.phase = 'work'
      job.t = 0
      frame.root.classList.add('is-on')
      if (layer.kind === 'text') {
        job.lines = measureLines(layer.el, r)
        job.span = job.lines.reduce((sum, l) => sum + Math.max(1, l.right - l.left), 0)
        layer.el.setAttribute('data-ab', 'on')
        ;(layer.el as HTMLElement).style.clipPath = 'polygon(0 0, 0 0, 0 0)'
      }
    }

    const p = clamp(job.t / job.duration, 0, 1)
    if (layer.kind === 'text') {
      placeFrame(frame, r.left, r.top, r.width, r.height)
      let left = p * job.span
      let line = job.lines[0]
      let i = 0
      for (; i < job.lines.length; i++) {
        line = job.lines[i]
        const w = Math.max(1, line.right - line.left)
        if (left <= w || i === job.lines.length - 1) break
        left -= w
      }
      const caret = line.left + Math.min(left, line.right - line.left)
      const pad = 26
      const bottom = job.lines[i + 1]?.top ?? r.height + pad
      const top = i === 0 ? -pad : line.top
      const W = r.width + pad
      const clip = `polygon(${-pad}px ${-pad}px, ${W}px ${-pad}px, ${W}px ${top}px, ${caret}px ${top}px, ${caret}px ${bottom}px, ${-pad}px ${bottom}px)`
      if (clip !== job.lastClip) {
        ;(layer.el as HTMLElement).style.clipPath = clip
        job.lastClip = clip
      }
      agent.tx = r.left + caret
      agent.ty = r.top + (line.top + line.bottom) / 2
    } else {
      const e = easeOut(p)
      placeFrame(frame, r.left, r.top, Math.max(2, r.width * e), Math.max(2, r.height * e))
      agent.tx = r.left + r.width * e
      agent.ty = r.top + r.height * e
    }

    if (p >= 1) {
      reveal(job)
      return false
    }
    return true
  }

  const updateFrames = () => {
    for (const f of frames) {
      if (!f.el || !f.fadeUntil) continue
      if (realSeconds > f.fadeUntil) {
        f.el = null
        f.fadeUntil = 0
        f.root.classList.remove('is-on', 'is-fading')
      } else {
        const r = f.el.getBoundingClientRect()
        f.root.style.transform = `translate3d(${r.left}px,${r.top}px,0)`
      }
    }
  }

  /** Hand free agents the layers currently on screen, and work out whether the camera may move. */
  const schedule = () => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const free = agents.filter((a) => !a.job)
    const candidates: { layer: Layer; r: DOMRect }[] = []
    inView = 0
    blocked = false
    let examined = 0
    for (const layer of waiting) {
      if (layer.done || layer.claimed) continue
      const r = layer.el.getBoundingClientRect()
      if (++examined > 260) break
      if (r.width < 1 || r.height < 1 || r.bottom < -80 || r.right < -80) {
        commit(layer)
        continue
      }
      if (r.top > vh * 2.2 && examined > 40) break
      if (r.top < vh * 0.86 && r.bottom > 0 && r.left < vw && r.right > 0) {
        if (layer.kind === 'decor') {
          commit(layer)
          layer.el.animate([{ opacity: 0, offset: 0 }], { duration: 900 / speed, easing: 'ease-out' })
          continue
        }
        inView++
        if (r.bottom < vh * 0.2) blocked = true
        candidates.push({ layer, r })
      }
    }
    for (const job of jobs) {
      const r = job.layer.el.getBoundingClientRect()
      if (r.bottom < vh * 0.14 && r.bottom > -40) blocked = true
    }
    waiting = waiting.filter((l) => !l.done && !l.claimed)

    for (const { layer, r } of candidates) {
      if (!free.length) break
      let best = 0
      let bestD = Infinity
      for (let i = 0; i < free.length; i++) {
        const d = Math.hypot(free[i].x - r.left, free[i].y - r.top)
        if (d < bestD) {
          bestD = d
          best = i
        }
      }
      const [agent] = free.splice(best, 1)
      startJob(layer, agent, r)
    }
  }

  const moveCamera = (dt: number) => {
    const max = Math.max(0, html.scrollHeight - window.innerHeight)
    const buildTime = clock - startedBuild
    const remaining = Math.max(1.5, opts.seconds - buildTime)
    const base = clamp((max - cam) / remaining, 60, 1500)
    // Hold while most of the view is still being built; drift once it's nearly done, then cruise.
    const busy = inView + jobs.length
    const want = buildTime < 2.4 || blocked || busy > 14 ? 0 : busy > 0 ? base * 0.7 : base
    vel += (want - vel) * damp(3.5, dt)
    cam = Math.min(max, cam + vel * dt)
    if (Math.abs(window.scrollY - cam) > 0.4) {
      jumpScroll(cam)
      setY = window.scrollY
    }
    if (cam >= max - 1) {
      atEndT += dt
      if (atEndT > 1.2 && !jobs.length) waiting.forEach(commit)
    }
  }

  const moveAgents = (dt: number) => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i]
      if (phase === 'scan') {
        const side = i % 2 ? 1 : -1
        a.tx += Math.sin(clock * 2.3 + i) * 0.45
        a.ty += Math.cos(clock * 1.9 + i * 1.7) * 0.45
        a.tx += (vw / 2 + side * 88 - a.tx) * 0.012
      } else if (!a.job && clock > a.wanderAt) {
        a.wanderAt = clock + 0.9 + Math.random() * 1.6
        setTool(a, Math.random() < 0.25 ? 'cross' : 'arrow')
        a.tx = vw * (0.08 + Math.random() * 0.84)
        a.ty = vh * (0.1 + Math.random() * 0.72)
      }
      a.x += (a.tx - a.x) * damp(a.job ? 15 : 3.2, dt)
      a.y += (a.ty - a.y) * damp(a.job ? 15 : 3.2, dt)
      a.node.style.transform = `translate3d(${a.x}px,${a.y}px,0)`
      if (a.trail.length) {
        a.trailX[0] += (a.x - a.trailX[0]) * damp(30, dt)
        a.trailY[0] += (a.y - a.trailY[0]) * damp(30, dt)
        a.trailX[1] += (a.trailX[0] - a.trailX[1]) * damp(30, dt)
        a.trailY[1] += (a.trailY[0] - a.trailY[1]) * damp(30, dt)
        const on = Math.hypot(a.x - a.trailX[1], a.y - a.trailY[1]) > 7
        if (on !== a.trailOn) {
          a.trailOn = on
          a.trail.forEach((t) => t.classList.toggle('is-on', on))
        }
        if (on) {
          a.trail[0].style.transform = `translate3d(${a.trailX[0]}px,${a.trailY[0]}px,0)`
          a.trail[1].style.transform = `translate3d(${a.trailX[1]}px,${a.trailY[1]}px,0)`
        }
      }
    }
  }

  const updateGuides = (dt: number) => {
    if (!opts.rich) return
    const on = clock < rulerUntil && !!lead
    if (on !== rulersOn) {
      rulersOn = on
      overlay.classList.toggle('show-rulers', on)
    }
    if (!on || !lead) return
    const r = lead.getBoundingClientRect()
    const k = damp(9, dt)
    guide.l += (r.left - guide.l) * k
    guide.r += (r.right - guide.r) * k
    guide.t += (r.top - guide.t) * k
    guide.b += (r.bottom - guide.b) * k
    guideV.style.transform = `translate3d(${guide.l}px,0,0)`
    guideD.style.transform = `translate3d(${guide.r}px,0,0)`
    guideH.style.transform = `translate3d(0,${guide.b}px,0)`
    bandX.style.transform = `translate3d(${guide.l}px,0,0) scaleX(${Math.max(0, guide.r - guide.l) / 100})`
    bandY.style.transform = `translate3d(0,${guide.t}px,0) scaleY(${Math.max(0, guide.b - guide.t) / 100})`
  }

  const report = () => {
    const shownTotal = phase === 'scan' ? Math.round(layers.length * clamp(scanT / (SCAN_SECONDS * 0.8), 0, 1)) : layers.length
    opts.onProgress({ phase: phase === 'done' ? 'build' : phase, agents: agents.length, built, total: shownTotal })
  }

  const beginBuild = () => {
    phase = 'build'
    startedBuild = clock
    overlay.classList.add('is-building')
    const rate = layers.length / (opts.seconds * 0.8)
    pace = clamp(((opts.minAgents + opts.maxAgents) / 2 / Math.max(rate, 1)) * 0.4, 0.45, 1.1)
    opts.onPhase('build')
    beep(330, 0.03, 0.2)
  }

  const finish = (skipped: boolean) => {
    if (phase === 'done' || destroyed) return
    phase = 'done'
    const seconds = realSeconds
    teardown()
    // Skipping before the fonts settled must still release the hero's entrance animations.
    opts.onReady()
    roots.forEach((el) => {
      if (skipped) el.animate([{ opacity: 0, offset: 0 }], { duration: 380, easing: 'ease-out' })
    })
    overlay.classList.add('is-leaving')
    window.setTimeout(() => overlay.remove(), 520)
    markSeen()
    if (!skipped) beep(660, 0.04, 0.3)
    opts.onDone({ skipped, agents: agents.length, seconds })
  }

  const tick = (time: number, deltaMs: number) => {
    if (time === lastTick) return
    lastTick = time
    try {
      const real = Math.min(deltaMs, 50) / 1000
      realSeconds += real
      const dt = real * speed
      clock += dt
      if (phase === 'scan') {
        if (scanned) {
          scanT += dt
          if (scanT >= SCAN_SECONDS) beginBuild()
        }
      } else if (phase === 'build') {
        // A position we didn't set means the visitor grabbed the scrollbar. A resize re-measures pins, so re-sync instead.
        if (clock < graceUntil) cam = setY = window.scrollY
        else if (Math.abs(window.scrollY - setY) > 90) return finish(true)
        scheduleT -= dt
        if (scheduleT <= 0) {
          scheduleT = 0.07
          schedule()
          const target = clamp(built / Math.max(layers.length, 1), 0, 1) * (opts.maxAgents - opts.minAgents) + opts.minAgents
          while (agents.length < Math.round(target)) spawnAgent(agents.length)
        }
        for (let i = jobs.length - 1; i >= 0; i--) {
          if (!updateJob(jobs[i], dt)) jobs.splice(i, 1)
        }
        updateFrames()
        if (clock >= graceUntil) moveCamera(dt)
        updateGuides(dt)
        if ((built >= layers.length && !jobs.length && cam >= Math.max(0, html.scrollHeight - window.innerHeight) - 1) || realSeconds > MAX_REAL_SECONDS) {
          return finish(false)
        }
      }
      moveAgents(dt)
      reportT -= real
      if (reportT <= 0) {
        reportT = 0.1
        report()
      }
    } catch (err) {
      // A decorative intro must never be able to leave the page blank.
      console.error('Agent build stopped', err)
      finish(true)
    }
  }

  const skip = () => finish(true)
  const inControls = (t: EventTarget | null) => t instanceof Element && !!t.closest(CONTROLS)
  const onWheel = (e: Event) => !inControls(e.target) && skip()
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) return skip()
    if (SCROLL_KEYS.has(e.key) && !inControls(e.target)) skip()
  }
  const onPointer = (e: Event) => {
    if (!inControls(e.target) && e.target instanceof Element && e.target.closest(INTERACTIVE)) skip()
  }
  const onFocus = (e: Event) => {
    if (!inControls(e.target) && e.target !== document.body) skip()
  }
  const onResize = () => {
    graceUntil = clock + 0.6
  }

  const listen = (on: boolean) => {
    const method = on ? 'addEventListener' : 'removeEventListener'
    window[method]('wheel', onWheel, { passive: true } as AddEventListenerOptions)
    window[method]('touchmove', onWheel, { passive: true } as AddEventListenerOptions)
    window[method]('keydown', onKey as EventListener)
    window[method]('pointerdown', onPointer, { passive: true } as AddEventListenerOptions)
    window[method]('focusin', onFocus)
    window[method]('resize', onResize)
  }

  /** Puts the page back exactly as React rendered it. */
  const teardown = () => {
    gsap.ticker.remove(tick)
    listen(false)
    for (const job of jobs) (job.layer.el as HTMLElement).style.clipPath = ''
    document.querySelectorAll('[data-ab]').forEach((el) => el.removeAttribute('data-ab'))
    html.classList.remove('ab-building')
    if ('scrollRestoration' in history) history.scrollRestoration = 'auto'
  }

  return {
    start() {
      if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
      html.classList.add('ab-building')
      document.body.append(overlay)
      if (opts.rich) rulerLabels()
      for (let i = 0; i < opts.minAgents; i++) spawnAgent(i)
      jumpScroll(0)
      gsap.ticker.add(tick)
      listen(true)
      opts.onPhase('scan')
      const fonts = Promise.race([document.fonts?.ready, new Promise((r) => setTimeout(r, 1500))])
      fonts.then(() => {
        if (destroyed || phase !== 'scan') return
        opts.onReady()
        layers = scanLayers(roots)
        waiting = layers.slice()
        scanned = true
      })
    },
    skip,
    setSpeed(next: number) {
      speed = next
    },
    setSound(on: boolean) {
      soundOn = on
      if (on) {
        audio ??= new AudioContext()
        void audio.resume()
        beep(880, 0.03)
      }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      teardown()
      overlay.remove()
      void audio?.close()
    },
  }
}

export type AgentBuildEngine = ReturnType<typeof createAgentBuild>
