import { fontFaceCss } from "./lib.mjs";

/**
 * HTML for the three scenes of the hero GIF. Every scene is a 960x540 page with a `window.__setT(ms)` function that
 * draws the state of the scene at time `ms`, so the encoder can step through time and take one screenshot per frame.
 * The scenes are illustrations drawn for this repo (generic terminal and browser frames, no product logos); the
 * texts inside them come from the real MCP call and the real admin page.
 */

export const W = 960;
export const H = 540;
export const TICK_MS = 80;

/** Scene timings in milliseconds from the start of each scene. */
export const TL = {
  terminal: { duration: 7900, typeStart: 350, charsPerTick: 3, agent: 0, call: 0, result: 0, final: 0 },
  browser: { duration: 3900, redirect: 1100, loaded: 1900, counted: 2700 },
  admin: { duration: 4800, grow: 300, growEnd: 2100 },
};

const COMMON_CSS = `
*{box-sizing:border-box}
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#0b6b4f;font-family:"Overpass",system-ui,sans-serif;color:#11201a}
#win{position:absolute;left:20px;right:20px;top:16px;bottom:74px;border-radius:10px;overflow:hidden;box-shadow:0 12px 32px rgba(0,0,0,.38)}
#cap{position:absolute;left:0;right:0;bottom:0;height:60px;display:flex;align-items:center;justify-content:center;gap:14px;color:#fff;font-weight:700;font-size:23px;letter-spacing:.01em}
#cap .n{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;background:#fff;color:#0b6b4f;font-size:17px;font-weight:800}
.dots{display:flex;gap:7px}.dots i{width:11px;height:11px;border-radius:50%;display:block}
.mono{font-family:"Overpass Mono",ui-monospace,monospace}
`;

async function shell(title, body, css, script) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>${await fontFaceCss()}${COMMON_CSS}${css}</style></head><body>${body}<script>${script}</script></body></html>`;
}

const esc = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const caption = (n, text) => `<div id="cap"><span class="n">${n}</span><span>${esc(text)}</span></div>`;

// ----- Scene 1: the terminal ----------------------------------------------------------------------------------------

/** JSON with arrays on one line, highlighted for the terminal. `lines` are pre-rendered HTML lines. */
function jsonLines(value, indent = 0) {
  const pad = "  ".repeat(indent);
  const scalar = (v) => {
    if (typeof v === "string") return `<span class="s">"${esc(v)}"</span>`;
    if (v === null) return `<span class="n">null</span>`;
    return `<span class="n">${esc(String(v))}</span>`;
  };
  if (Array.isArray(value)) return [`${pad}[${value.map(scalar).join(", ")}]`];
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    const out = [`${pad}{`];
    entries.forEach(([key, v], i) => {
      const comma = i < entries.length - 1 ? "," : "";
      const head = `${pad}  <span class="k">"${esc(key)}"</span>: `;
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const inner = jsonLines(v, indent + 1);
        out.push(`${head}${inner[0].trimStart()}`, ...inner.slice(1, -1), `${inner[inner.length - 1]}${comma}`);
      } else if (Array.isArray(v)) {
        out.push(`${head}${jsonLines(v)[0]}${comma}`);
      } else {
        out.push(`${head}${scalar(v)}${comma}`);
      }
    });
    out.push(`${pad}}`);
    return out;
  }
  return [`${pad}${scalar(value)}`];
}

/**
 * The terminal. `mcp` is the capture of the real call: the request arguments and the structured result. Fields of the
 * result that do not fit the frame are replaced by one `// … N more fields` line; every value shown is the real one.
 */
export async function terminalPage({ prompt, args, result, tl }) {
  const link = result.link;
  const shown = ["id", "short_url", "target_url", "utm_source", "utm_medium", "utm_campaign", "status"];
  const shownLink = Object.fromEntries(shown.map((key) => [key, link[key]]));
  const hidden = Object.keys(link).length - shown.length;
  const inputLines = jsonLines(args);
  const resultLines = jsonLines({ link: shownLink, created: result.created });
  // Put the elision note after the last shown link field.
  const noteAt = resultLines.findIndex((line) => line.includes('"status"')) + 1;
  resultLines.splice(
    noteAt,
    0,
    `    <span class="c">// … ${hidden} more fields (final_url, version, created_at, …)</span>`,
  );
  // The status line needs a trailing comma now that the note follows it.
  resultLines[noteAt - 1] += ",";
  const compactArgs = `host: "${args.host}", path: "${args.path}", …`;

  const css = `
#win{background:#0d1512}
#bar{height:32px;background:#16211c;display:flex;align-items:center;padding:0 14px;gap:14px;border-bottom:1px solid #22322b}
#bar .dots i{background:#3a4c44}
#bar .title{flex:1;text-align:center;color:#7f958b;font-size:12px;margin-right:46px}
#screen{position:absolute;top:32px;left:0;right:0;bottom:0;overflow:hidden}
#log{position:absolute;left:24px;right:24px;top:18px;font-family:"Overpass Mono",monospace;font-size:13.5px;line-height:1.46;color:#d7e4dd;word-break:break-word}
#log .row{display:block;white-space:pre-wrap}
#log .gap{height:11px}
.dim{color:#7f958b}.acc{color:#3fb98b}.k{color:#8fd3b6}.s{color:#e6cf94}.n{color:#e8a97a}.c{color:#6f877c}
.chev{color:#3fb98b;font-weight:700}
.cursor{display:inline-block;width:8px;height:15px;background:#d7e4dd;vertical-align:-2px}
.block{border-left:2px solid #2c4a3e;padding-left:14px;margin-left:3px;white-space:pre!important}
.tool{color:#3fb98b;font-weight:700}
.ico{display:inline-block;width:12px;height:12px;vertical-align:-1px;margin-right:8px}
.link{color:#3fb98b;text-decoration:underline;text-underline-offset:3px;font-weight:700}
#log .hide{display:none}
`;
  const body = `<div id="win"><div id="bar"><div class="dots"><i></i><i></i><i></i></div><div class="title mono">agent · campaign-links</div></div>
<div id="screen"><div id="log">
<span class="row" id="prompt"><span class="chev">›</span> <span id="typed"></span><span class="cursor" id="cur"></span></span>
<span class="row gap hide" id="g1"></span>
<span class="row hide" id="agent"><svg class="ico" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#3fb98b"/></svg>I'll create that link with Signpost.</span>
<span class="row gap hide" id="g2"></span>
<span class="row hide" id="call"><span class="tool">tool call</span> <span class="dim">signpost ›</span> <b>create_link</b><span class="block row">${inputLines.join("\n")}</span></span>
<span class="row hide" id="mini"><span class="tool">tool call</span> <span class="dim">signpost ›</span> <b>create_link</b> <span class="dim">(${esc(compactArgs)})</span></span>
<span class="row hide" id="res"><span class="row gap"></span><svg class="ico" viewBox="0 0 12 12"><path d="M2 6.5l2.6 2.6L10 3.5" fill="none" stroke="#3fb98b" stroke-width="1.8"/></svg><span class="tool">result</span><span class="block row">${resultLines.join("\n")}</span></span>
<span class="row gap hide" id="g3"></span>
<span class="row hide" id="final"><svg class="ico" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="#3fb98b"/></svg>Done. Your link is live: <span class="link">${esc(link.short_url)}</span></span>
</div></div></div>${caption(1, "Ask an AI agent for a link. It calls Signpost over MCP.")}`;

  const script = `
const TL=${JSON.stringify(tl)},PROMPT=${JSON.stringify(prompt)},TICK=${TICK_MS};
const $=(id)=>document.getElementById(id);
const show=(id,on)=>$(id).classList.toggle("hide",!on);
window.__setT=(t)=>{
  const typed=t<TL.typeStart?0:Math.min(PROMPT.length,(Math.floor((t-TL.typeStart)/TICK)+1)*TL.charsPerTick);
  $("typed").textContent=PROMPT.slice(0,typed);
  const typing=t<TL.enter;
  $("cur").style.display=typing&&(typed<PROMPT.length||Math.floor(t/480)%2===0)?"inline-block":"none";
  show("g1",t>=TL.agent);show("agent",t>=TL.agent);show("g2",t>=TL.agent);
  show("call",t>=TL.call&&t<TL.result);
  show("mini",t>=TL.result);show("res",t>=TL.result);
  show("g3",t>=TL.final);show("final",t>=TL.final);
  const log=$("log"),room=$("screen").clientHeight-36;
  log.style.transform="translateY("+Math.min(0,room-log.scrollHeight)+"px)";
};`;
  return shell("terminal", body, css, script);
}

/** Fills in the derived timings of the terminal scene (once the prompt length is known). */
export function terminalTimeline(promptLength) {
  const base = TL.terminal;
  const typingMs = Math.ceil(promptLength / base.charsPerTick) * TICK_MS;
  const enter = base.typeStart + typingMs + 380;
  return { ...base, enter, agent: enter + 80, call: enter + 700, result: enter + 2250, final: enter + 3250 };
}

// ----- Scene 2: the visitor's browser -------------------------------------------------------------------------------

export async function browserPage({ shortUrl, finalUrl, tl }) {
  const strip = (url) => url.replace(/^https:\/\//, "");
  const css = `
#win{background:#fff}
#top{height:68px;background:#e9efec;border-bottom:1px solid #cdd8d3;padding:9px 14px 0}
#top .dots i{background:#b9c6bf}
#tool{display:flex;align-items:center;gap:12px;margin-top:9px}
.nb{width:26px;height:26px;border-radius:50%;background:#d6e0db}
#addr{flex:1;height:28px;border-radius:14px;background:#fff;border:1px solid #c5d1cb;display:flex;align-items:center;padding:0 14px;gap:9px;font-size:13px;color:#33453e;min-width:0}
#addr svg{width:12px;height:12px;flex:none}
#addr .t{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#chip{font-size:11px;font-weight:800;background:#fbf0d4;color:#8a5f00;border-radius:999px;padding:1px 8px;flex:none}
#prog{position:absolute;left:0;top:67px;height:3px;background:#0b6b4f;width:0}
#page{position:absolute;top:68px;left:0;right:0;bottom:0;background:#fff;overflow:hidden}
.site{padding:0 46px}
.nav{display:flex;align-items:center;justify-content:space-between;padding:20px 0;font-weight:800;font-size:18px}
.nav span{font-weight:600;font-size:14px;color:#5a6b64;margin-left:22px}
.hero{display:flex;align-items:center;gap:40px;background:#fdf1e6;border-radius:14px;padding:40px 44px;margin-top:6px}
.hero h1{font-size:58px;line-height:1;margin:0 0 14px;font-weight:800;letter-spacing:-.01em;color:#3a2410}
.hero p{margin:0 0 24px;font-size:19px;color:#6b4f38}
.hero .btn{display:inline-block;background:#d9531e;color:#fff;font-weight:800;font-size:17px;padding:12px 26px;border-radius:8px}
.cards{display:flex;gap:14px;margin-left:auto}
.card{width:112px;height:150px;border-radius:12px}
#toast{position:absolute;right:18px;bottom:16px;background:#0b6b4f;color:#fff;font-weight:800;font-size:15px;padding:9px 16px;border-radius:999px;box-shadow:0 6px 18px rgba(0,0,0,.25)}
`;
  const lock = `<svg viewBox="0 0 12 12"><rect x="2" y="5.2" width="8" height="5.6" rx="1.2" fill="#5a6b64"/><path d="M4 5.2V4a2 2 0 014 0v1.2" fill="none" stroke="#5a6b64" stroke-width="1.3"/></svg>`;
  const body = `<div id="win"><div id="top"><div class="dots"><i></i><i></i><i></i></div>
<div id="tool"><div class="nb"></div><div class="nb"></div><div id="addr">${lock}<span class="t mono" id="url"></span><span id="chip">302</span></div></div></div>
<div id="prog"></div>
<div id="page"><div class="site" id="site" style="opacity:0"><div class="nav"><div>Example Co.</div><div><span>New</span><span>Sale</span><span>About</span></div></div>
<div class="hero"><div><h1>Spring Sale</h1><p>Fresh picks, up to 30% off.<br>This week only.</p><span class="btn">Shop the sale</span></div>
<div class="cards"><div class="card" style="background:#f3b98b"></div><div class="card" style="background:#9fcfb4;margin-top:26px"></div><div class="card" style="background:#f0d36f"></div></div></div></div>
<div id="toast" style="opacity:0">+1 click counted</div></div></div>${caption(2, "A visitor opens the link and lands on your page.")}`;
  const script = `
const TL=${JSON.stringify(tl)},SHORT=${JSON.stringify(strip(shortUrl))},FINAL=${JSON.stringify(strip(finalUrl))};
const $=(id)=>document.getElementById(id);
const clamp=(v)=>Math.max(0,Math.min(1,v));
window.__setT=(t)=>{
  const redirected=t>=TL.redirect;
  $("url").textContent=redirected?FINAL:SHORT;
  $("chip").style.display=t>=TL.redirect&&t<TL.redirect+700?"inline-block":"none";
  const p=t>=TL.loaded?1:redirected?0.78:clamp(t/TL.redirect)*0.62;
  $("prog").style.width=(t>=TL.loaded+300?0:p*100)+"%";
  $("site").style.opacity=clamp((t-TL.loaded)/250);
  $("toast").style.opacity=clamp((t-TL.counted)/200);
  $("toast").style.transform="translateY("+(1-clamp((t-TL.counted)/200))*10+"px)";
};`;
  return shell("browser", body, css, script);
}

// ----- Scene 3: the admin page --------------------------------------------------------------------------------------

/** The real link page (inlined CSS, fonts) in a browser frame, animated by script: the chart bars grow, the counter counts. */
export async function adminPage({ pageHtml, tl }) {
  const css = `
#win{background:#f4f7f5}
#top{height:36px;background:#e9efec;border-bottom:1px solid #cdd8d3;padding:0 14px;display:flex;align-items:center;gap:14px}
#top .dots i{background:#b9c6bf}
#addr{flex:1;height:24px;border-radius:12px;background:#fff;border:1px solid #c5d1cb;display:flex;align-items:center;padding:0 14px;font-size:12.5px;color:#33453e}
#view{position:absolute;top:36px;left:0;width:${Math.round(W - 40)}px;bottom:0;overflow:hidden}
iframe{border:0;width:1280px;height:${Math.ceil((H - 16 - 74 - 36) / ((W - 40) / 1280))}px;transform-origin:0 0;transform:scale(${((W - 40) / 1280).toFixed(5)});display:block}
`;
  const srcdoc = pageHtml.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const body = `<div id="win"><div id="top"><div class="dots"><i></i><i></i><i></i></div><div id="addr" class="mono">admin.example.com/links/6</div></div>
<div id="view"><iframe id="f" srcdoc="${srcdoc}"></iframe></div></div>${caption(3, "Every click is counted: source, country, device.")}`;
  const script = `
const TL=${JSON.stringify(tl)};
const f=document.getElementById("f");
let doc,bars,tile,final,baseline;
const clamp=(v)=>Math.max(0,Math.min(1,v));
const ease=(v)=>1-Math.pow(1-v,2);
function prep(){
  doc=f.contentDocument;
  // Presentation only: keep the link header, the headline tiles and the chart.
  const main=doc.querySelector("main");
  doc.querySelector(".crumb")?.remove();
  main.querySelectorAll(":scope > section.panel:not(:has(.chart-head)), :scope > section.bd").forEach((el)=>el.remove());
  main.style.paddingTop="16px";main.style.gap="14px";
  doc.querySelector(".head")?.querySelectorAll("form").forEach((e)=>e.remove());
  tile=doc.querySelector(".tiles .tile b");final=tile.textContent;
  const svg=doc.querySelector("section.panel .scroll svg");
  bars=[...svg.querySelectorAll("rect")].filter((r)=>r.getAttribute("fill")?.startsWith("var(--sign)")||r.getAttribute("fill")?.startsWith("var(--bot)"));
  baseline=Math.max(...bars.map((r)=>Number(r.getAttribute("y"))+Number(r.getAttribute("height"))));
  bars.forEach((r)=>{r.style.transformBox="view-box";r.style.transformOrigin="0px "+baseline+"px";});
}
let ready=false;
window.__ready=()=>new Promise((resolve)=>{const go=()=>{prep();ready=true;resolve();};if(f.contentDocument?.readyState==="complete"&&f.contentDocument.querySelector("main"))go();else f.addEventListener("load",go);});
window.__setT=(t)=>{
  if(!ready)return;
  const total=Number(final.replace(/,/g,""));
  const p=ease(clamp((t-TL.grow)/(TL.growEnd-TL.grow)));
  bars.forEach((r,i)=>{const lag=(i/bars.length)*0.35;const q=clamp((p-lag)/(1-lag));r.style.transform="scaleY("+q+")";});
  tile.textContent=Math.round(total*p).toLocaleString("en-US");
};`;
  return shell("admin", body, css, script);
}
