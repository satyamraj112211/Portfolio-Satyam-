# Satyam Raj — Portfolio

Personal developer portfolio: React 18 + TypeScript + Vite, Tailwind CSS, GSAP/ScrollTrigger,
Framer Motion, Lenis smooth scrolling, a React Three Fiber hero scene, and an "agent build" intro
where a swarm of cursors constructs the page while the camera tours it.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build → dist/
npm run preview    # serve the build locally
```

## The agent build

On a visitor's first load in a tab, the page scans itself, then cursors draw wireframes, type the
text and fill the images section by section while the page scrolls. A pill at the bottom shows live
counts, with speed (1x / 2x / 4x), sound and Skip.

- **It plays once per tab.** To see it again: open a new tab, add `?build` to the URL, press
  Ctrl+K → "Replay the agent build", run `rebuild` in the terminal, or use the link in the footer.
- **It gets out of the way.** Skip, Esc, scrolling, Tab or clicking any link ends it instantly and shows the whole page.
- **It doesn't play** for `prefers-reduced-motion`, low-end devices, links to a section (`/#contact`) or crawlers. Those get the normal loader.
- **New sections work automatically,** because layers are found by scanning the DOM. The hints it
  understands (`data-ab-atomic`, `data-ab-box`, …) are listed at the top of `src/lib/agentBuild.ts`.
  Use `data-ab-atomic` around anything React swaps out while the tour runs.
- **Timing** is set in `src/components/AgentBuild.tsx`: `seconds`, `minAgents` and `maxAgents`.

## Before you publish — 4 things to check

1. **Contact form delivery.** Get a free access key at https://web3forms.com (sign up with
   `shuklasatyam23056@gmail.com`), then create `.env` from `.env.example`:
   `VITE_WEB3FORMS_ACCESS_KEY=your-key`. Without a key the form still validates, then opens the
   visitor's email app with the message prefilled — it never shows a fake "sent" message.
   On Vercel/Netlify, add the same variable in the project's environment settings.
2. **Resume.** `public/satyamraj.pdf` is generated from `src/data/profile.ts`
   (`npm run resume`, needs Playwright). Replace it with your own PDF at the same path if you prefer.
3. **Content & proficiency levels.** Everything lives in `src/data/profile.ts`. Adjust each
   skill's `level` (`Core` / `Strong` / `Working` / `Growing`) to match reality, and add real
   `links` (GitHub, live URLs) to projects when they're public — buttons appear automatically.
4. **Portrait.** `public/satyam-portrait.webp` is a cut-out of a 1092×1440 photo, framed head and
   shoulders. To change it, replace the file at the same path with a roughly square image (at least
   1000 px wide) that has a transparent background.

## Deploy

Any static host works. Vercel: import the repo, framework "Vite", output `dist`.
Netlify: build `npm run build`, publish `dist`.

## Structure

```
src/
  data/profile.ts          all content (single source of truth)
  lib/                     motion prefs, device tier, GSAP + Lenis setup
  lib/agentBuild.ts        agent build engine: DOM scan, agents, wireframes, camera
  components/AgentBuild.tsx  starts the engine; the live control pill
  components/              SplitText, Reveal, Magnetic, TiltCard, Cursor, Loader, Nav, …
  three/HeroScene.tsx      R3F scene (lazy-loaded, paused off-screen)
  demos/CrmDemo.tsx        in-browser CRM demo (lazy-loaded, sample data only)
  components/CommandPalette.tsx  ⌘K / Ctrl+K quick actions
  sections/Terminal.tsx    interactive shell (help, skills, projects, demo, hire…)
  sections/                Hero, Marquee, About, Skills, Projects, Architecture, Workflow, Contact, Footer
```

## Performance & accessibility notes

- No `backdrop-filter` or CSS `blur()` glows; scroll animations use only transform/opacity.
- The 3D hero measures its own frame rate and drops to a lighter mode if it's below 45 fps.

- Three.js (~220 kB gz) loads after first paint in its own chunk and stops rendering when the hero is off-screen.
- Low-memory / few-core / Save-Data devices and touch screens get fewer particles and lower DPR.
- `prefers-reduced-motion`: no agent build, no loader, no WebGL, no pinning or scrubbed animation, native scrolling.
- The agent build only toggles `visibility` and `clip-path` on layers, and moves its overlay with transforms; touch and low-end devices get fewer agents and no trails or rulers.
- Custom cursor only on fine-pointer devices; keyboard focus rings, skip link, ARIA tabs and dialog semantics throughout.
