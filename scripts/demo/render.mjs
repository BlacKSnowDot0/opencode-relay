// Turns a recording into media/relay-demo.mp4 and media/preview.gif.
// Usage: node render.mjs recording.json <out dir> [seconds...]  (seconds: stills only)
import { chromium } from "playwright-core"
import ffmpeg from "ffmpeg-static"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const [file, out, ...stills] = process.argv.slice(2)
const recording = JSON.parse(readFileSync(file, "utf8"))
const m = recording.marks
const FPS = 30, WORKERS = 4, SCALE = 1.5

// from/to: recording time. at: the cell the camera centres on. hit: text to box, its style and a tag.
const wide = { zoom: 1, at: [42, 13] }, chat = { zoom: 1.28, at: [30, 17] }, dialog = { zoom: 1.32, at: [42, 13.5] }
const shots = [
  { from: m.argue - 500, to: m.again - 100, speed: 1.1, camera: wide, caption: "You said Postgres. It writes MySQL.", hit: ["ON DUPLICATE KEY UPDATE", "bad", "MySQL"] },
  { from: m.again - 100, to: m.open - 500, speed: 1, camera: chat, caption: "Correcting it doesn't help.", hit: ["ON DUPLICATE KEY UPDATE", "bad", "MySQL"] },
  { from: m.open - 200, to: m.list, speed: 1.15, camera: wide, caption: "So fix the message that started it." },
  { from: m.list, to: m.edited, speed: 1.25, camera: dialog, caption: "So fix the message that started it.", hit: ["uses MySQL.", "bad", "", "uses Postgres.", "good", ""] },
  { from: m.edited, to: m.removed, speed: 4, camera: dialog, caption: "Delete the argument." },
  { from: m.removed, to: m.save, speed: 1, camera: dialog, caption: "Delete the argument." },
  { from: m.save, to: m.saved + 2300, speed: 1.1, camera: wide, caption: "Save. It's still the same session.", hit: ["uses Postgres.", "good", ""] },
  { from: m.ask, to: m.answer - 100, speed: 2, camera: wide, caption: "Ask again." },
  { from: m.answer - 100, to: m.end - 900, speed: 1, camera: { zoom: 1.17, at: [30, 17] }, caption: "Now it gets it.", hit: ["ON CONFLICT (email) DO UPDATE", "good", "Postgres"] },
]
let clock = 0
for (const shot of shots) { shot.start = clock; clock += (shot.to - shot.from) / shot.speed; shot.end = clock }
const OUTRO = 3400, total = clock + OUTRO

const require = createRequire(import.meta.url)
const font = (name, path) => `@font-face{font-family:"${name}";font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(require.resolve(path)).toString("base64")})}`
const logo = `<svg viewBox="0 0 112 88"><path d="M0 0h34l33 44-33 44H0l33-44zM44 0h34l33 44-33 44H44l33-44z" fill="#c8ff5a"/></svg>`
const html = `<!doctype html><style>
${readFileSync(require.resolve("@xterm/xterm/css/xterm.css"), "utf8")}
${font("JB", "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2")}
${font("SG", "@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2")}
*{box-sizing:border-box}body{margin:0;width:1200px;height:900px;overflow:hidden;background:#17132b;font-family:SG;color:#f7f7f2}
#caption{position:absolute;left:0;right:0;top:36px;text-align:center;font-size:50px;font-weight:700;letter-spacing:-1.2px;line-height:64px}
#window{position:absolute;left:112px;top:132px;width:976px;border-radius:14px;overflow:hidden;background:#0a0a0a;border:1px solid #3a3260;box-shadow:0 24px 70px #0008}
#bar{height:36px;background:#1f1a38;font:500 15px/36px JB;color:#8f86bd;text-align:center;position:relative}
#fast{position:absolute;right:14px;color:#c8ff5a;font-weight:700}
#view{height:690px;overflow:hidden;position:relative}
#camera{position:absolute;left:0;top:0;transform-origin:0 0;padding:0 8px}
.hit{position:absolute;border-radius:5px;z-index:9}
.bad{background:#ff5d5d33;box-shadow:0 0 0 2px #ff6b6b}.good{background:#c8ff5a26;box-shadow:0 0 0 2px #c8ff5a}
.hit b{position:absolute;left:calc(100% + 12px);top:50%;transform:translateY(-50%);font:700 17px SG;padding:2px 10px;border-radius:99px;color:#17132b}.bad b{background:#ff6b6b}.good b{background:#c8ff5a}
#outro{position:absolute;inset:0;background:#17132b;display:flex;flex-direction:column;align-items:center;justify-content:center}
#outro svg{width:120px;margin-bottom:34px}#outro h1{font-size:84px;letter-spacing:-3px;line-height:92px;margin:0;text-align:center}
#outro p{font-size:30px;color:#a99bff;margin:26px 0 44px}#outro code{font:500 23px JB;background:#0d0b1a;border:1px solid #3a3260;border-radius:12px;padding:20px 28px;color:#c8ff5a}
</style><div id=caption></div><div id=window><div id=bar>acme-api<span id=fast></span></div><div id=view><div id=camera><div id=term></div></div></div></div>
<div id=outro>${logo}<h1>Edit what your<br>AI remembers.</h1><p>Relay for OpenCode</p><code>opencode plugin add github:BlacKSnowDot0/opencode-relay#main</code></div>`

async function open(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: SCALE })
  page.on("pageerror", error => { throw error })
  await page.setContent(html)
  await page.addScriptTag({ path: require.resolve("@xterm/xterm") })
  await page.evaluate(async ({ recording, shots, clock }) => {
    await Promise.all([document.fonts.load("500 19px JB"), document.fonts.load("700 19px JB"), document.fonts.load("700 50px SG")])
    const $ = id => document.getElementById(id)
    const term = new Terminal({ cols: recording.cols, rows: recording.rows, fontFamily: "JB", fontSize: 19, lineHeight: 1.0, scrollback: 0, cursorInactiveStyle: "bar", theme: { background: "#0a0a0a", cursor: "#c8ff5a" } })
    term.open($("term"))
    const screen = document.querySelector(".xterm-screen")
    const cell = { w: screen.offsetWidth / recording.cols, h: screen.offsetHeight / recording.rows }
    const width = recording.cols * cell.w + 16, height = recording.rows * cell.h
    const view = { w: $("view").clientWidth, h: $("view").clientHeight }
    const fit = Math.min(view.w / width, view.h / height)
    const ease = x => { x = Math.min(1, Math.max(0, x)); return x < .5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2 }
    const place = ({ zoom, at }) => {
      const s = fit * zoom, clamp = (value, size, room) => size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, value))
      return [s, clamp(view.w / 2 - at[0] * cell.w * s, width * s, view.w), clamp(view.h / 2 - at[1] * cell.h * s, height * s, view.h)]
    }
    let fed = 0
    window.frame = async t => {
      const index = Math.max(0, shots.findIndex(s => t < s.end)), last = t >= clock
      const shot = last ? shots.at(-1) : shots[index], before = shots[shots.indexOf(shot) - 1]
      const at = Math.min(shot.to, shot.from + (t - shot.start) * shot.speed)
      let data = ""
      while (fed < recording.chunks.length && recording.chunks[fed].t <= at) data += recording.chunks[fed++].data
      await new Promise(done => term.write(data, done))
      const k = before ? ease((t - shot.start) / 650) : 1
      const target = place(shot.camera), source = before ? place(before.camera) : target
      const [s, x, y] = target.map((value, i) => source[i] + (value - source[i]) * k)
      $("camera").style.transform = `translate(${x}px,${y}px) scale(${s})`
      const fresh = !before || before.caption !== shot.caption, c = fresh ? ease((t - shot.start) / 320) : 1
      $("caption").textContent = shot.caption
      $("caption").style.opacity = before ? c : 1
      $("caption").style.transform = `translateY(${before ? (1 - c) * 14 : 0}px)`
      $("fast").textContent = shot.speed >= 3 ? "▸▸ " + shot.speed + "×" : ""
      document.querySelectorAll(".hit").forEach(node => node.remove())
      for (let i = 0; i < (shot.hit?.length ?? 0); i += 3) {
        const text = shot.hit[i]
        for (let row = recording.rows - 1; row >= 0; row--) {
          const column = term.buffer.active.getLine(row)?.translateToString().indexOf(text) ?? -1
          if (column < 0) continue
          const node = document.createElement("div")
          node.className = "hit " + shot.hit[i + 1]
          Object.assign(node.style, { left: 8 + column * cell.w - 4 + "px", top: row * cell.h - 1 + "px", width: text.length * cell.w + 8 + "px", height: cell.h + 2 + "px" })
          if (shot.hit[i + 2]) node.append(Object.assign(document.createElement("b"), { textContent: shot.hit[i + 2] }))
          $("camera").append(node)
          break
        }
      }
      const o = ease((t - clock) / 450)
      $("outro").style.opacity = o
      $("outro").style.visibility = o ? "visible" : "hidden"
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    }
  }, { recording, shots, clock })
  return page
}

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox", "--force-color-profile=srgb"] })
mkdirSync(out, { recursive: true })
console.log(`${(total / 1000).toFixed(1)} s`, shots.map(s => (s.start / 1000).toFixed(1)).join(" "))
if (stills.length) {
  const page = await open(browser)
  for (const second of stills) { await page.evaluate(t => frame(t), second * 1000); await page.screenshot({ path: join(out, `still-${second}.png`) }) }
} else {
  const frames = mkdtempSync(join(tmpdir(), "relay-demo-")), count = Math.floor(total / 1000 * FPS)
  try {
    await Promise.all(Array.from({ length: WORKERS }, async (_, worker) => {
      const page = await open(browser)
      for (let i = Math.floor(count * worker / WORKERS); i < Math.floor(count * (worker + 1) / WORKERS); i++) {
        await page.evaluate(t => frame(t), i / FPS * 1000)
        await page.screenshot({ path: join(frames, `${String(i).padStart(5, "0")}.png`) })
      }
    }))
    const input = ["-v", "error", "-y", "-framerate", String(FPS), "-i", join(frames, "%05d.png")]
    execFileSync(ffmpeg, [...input, "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(out, "relay-demo.mp4")])
    execFileSync(ffmpeg, [...input, "-filter_complex", "fps=15,scale=880:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", join(out, "preview.gif")])
  } finally { rmSync(frames, { recursive: true, force: true }) }
}
await browser.close()
