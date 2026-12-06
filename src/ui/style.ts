/**
 * The admin UI stylesheet, served at /ui.css (no external origins, no inline <style>).
 * Layout copied from the design mockups (docs/signpost mock): top bar + single content column
 * (max 1120px); tables scroll inside their own box. Colors, typography and components follow
 * the mockups; additions below cover flash messages, error banners, the freshness marker and
 * the period control as links.
 */
export const UI_CSS = `
:root{
  --bg:#f4f7f5; --surface:#ffffff; --ink:#11201a; --muted:#5a6b64; --line:#d9e2dd;
  --sign:#0b6b4f; --sign-ink:#ffffff; --sign-soft:#e3f1ea;
  --amber:#b07a00; --amber-soft:#fbf0d4; --danger:#b3402a; --danger-soft:#f8e3de;
  --bot:#c9d3ce;
  --f-ui:"Overpass",system-ui,-apple-system,"Segoe UI","Noto Sans TC",sans-serif;
  --f-mono:"Overpass Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  color-scheme:dark;--bg:#0d1412;--surface:#141d1a;--ink:#e4ede9;--muted:#93a49d;--line:#25322d;
  --sign:#3fb98b;--sign-ink:#06130e;--sign-soft:#16332a;--amber:#e3b341;--amber-soft:#33290f;--danger:#e07a63;--danger-soft:#3a1d17;--bot:#3a4a44;}}
:root[data-theme="dark"]{
  color-scheme:dark;--bg:#0d1412;--surface:#141d1a;--ink:#e4ede9;--muted:#93a49d;--line:#25322d;
  --sign:#3fb98b;--sign-ink:#06130e;--sign-soft:#16332a;--amber:#e3b341;--amber-soft:#33290f;--danger:#e07a63;--danger-soft:#3a1d17;--bot:#3a4a44;}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--f-ui);font-size:15px;line-height:1.5}
.top{background:var(--sign);color:var(--sign-ink)}
.top .in{max-width:1120px;margin:0 auto;padding-block:10px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));display:flex;align-items:center;gap:24px;flex-wrap:wrap}
.brand{font-weight:800;letter-spacing:.02em;font-size:17px;display:flex;align-items:center;gap:8px}
.brand svg{width:22px;height:22px}
.nav{display:flex;gap:4px}
.nav a{color:inherit;text-decoration:none;padding:6px 12px;border-radius:4px;font-weight:600;opacity:.8}
.nav a[aria-current]{opacity:1;background:rgba(255,255,255,.16)}
.who{margin-left:auto;font-size:13px;opacity:.85;font-family:var(--f-mono);display:flex;align-items:center;gap:12px}
.who .lang{font-family:var(--f-ui);font-weight:600}
.who .lang a{color:inherit}
.who .lang [aria-current]{text-decoration:underline}
main{max-width:1120px;margin:0 auto;padding-block:24px 48px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));display:flex;flex-direction:column;gap:20px}
h1{font-size:26px;margin:0;font-weight:800;text-wrap:balance}
h2{font-size:16px;margin:0;font-weight:700}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.panel{background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:16px}
.mono{font-family:var(--f-mono);font-size:13.5px}
.muted{color:var(--muted)}
.num{font-variant-numeric:tabular-nums}
.btn{font:inherit;font-weight:700;border-radius:4px;padding:7px 14px;border:1px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer}
.btn.primary{background:var(--sign);border-color:var(--sign);color:var(--sign-ink)}
.btn.danger{color:var(--danger);border-color:var(--danger)}
.btn:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--sign);outline-offset:2px}
.pill{display:inline-block;font-size:12px;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap}
.pill.ok{background:var(--sign-soft);color:var(--sign)}
.pill.off{background:var(--amber-soft);color:var(--amber)}
.pill.gone{background:var(--danger-soft);color:var(--danger)}
.pill.tag{background:transparent;border:1px solid var(--line);color:var(--muted);font-weight:600}
label{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:700;color:var(--muted);min-width:0}
input,select{font:inherit;font-size:14px;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:4px;padding:7px 10px;min-width:0}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:14px 16px;display:flex;flex-direction:column;gap:2px}
.tile b{font-size:26px;font-weight:800;font-variant-numeric:tabular-nums}
.tile b.ref{font-size:20px;padding-block:3px}
.tile span{font-size:13px;color:var(--muted)}
.tile .up{color:var(--sign)} .tile .down{color:var(--danger)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;min-width:760px}
th{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);font-weight:700}
td{padding:10px;border-bottom:1px solid var(--line);vertical-align:middle}
tr:last-child td{border-bottom:0}
td.r,th.r{text-align:right}
.trunc{max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
a.lk{color:var(--sign);font-weight:700;text-decoration:none}
a.lk:hover{text-decoration:underline}
a.btn{text-decoration:none}
.who .lang{display:inline-flex;gap:10px}
svg text{fill:var(--muted);font-family:var(--f-mono);font-size:11px}
.legend{display:flex;gap:16px;font-size:13px;color:var(--muted)}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:middle}
.sw-human{background:var(--sign)} .sw-bot{background:var(--bot)}
.chart{width:100%;min-width:600px;height:auto}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
/* Links page: create form */
.create{display:grid;grid-template-columns:1.1fr 1fr 2fr;gap:12px}
.utm{grid-column:1/-1;border:1px solid var(--line);border-radius:6px;padding:12px;display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:0}
.utm legend{font-size:13px;font-weight:700;color:var(--muted);padding:0 6px}
.utm .preset{grid-column:1/-1;display:flex;gap:10px;align-items:end;flex-wrap:wrap}
.utm .preset label{flex:1 1 240px}
.final{font-family:var(--f-mono);font-size:13px;word-break:break-all;color:var(--muted)}
.final mark{background:var(--sign-soft);color:var(--sign);border-radius:3px;padding:0 2px}
.camp{display:flex;flex-direction:column;gap:2px}
.camp small{color:var(--muted);font-family:var(--f-mono);font-size:12px}
@media (max-width:900px){.utm{grid-template-columns:1fr 1fr}}
.create .wide{grid-column:1/-1}
.create .opts{grid-column:1/-1;display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.result{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between;border-top:1px dashed var(--line);padding-top:12px;grid-column:1/-1}
.filters{display:grid;grid-template-columns:2fr repeat(6,1fr);gap:10px}
@media (max-width:900px){.filters{grid-template-columns:1fr 1fr}}
@media (max-width:720px){.create,.filters{grid-template-columns:1fr}}
/* Links page: freshness marker and pagination */
.marker{font-size:12px;color:var(--amber);font-weight:600}
.pagenav{display:flex;justify-content:flex-end;gap:12px}
/* Shared: flash messages and error banners */
.page-head{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:center}
.chart-head{margin-bottom:8px}
.list-head{display:flex;flex-direction:column;gap:12px;padding-bottom:12px}
.list-foot{padding-top:8px}
.flash{padding:10px 14px;border-radius:6px;font-weight:600}
.flash.ok{background:var(--sign-soft);color:var(--sign)}
.flash.err{background:var(--danger-soft);color:var(--danger)}
.errbox{border-left:4px solid var(--danger);background:var(--danger-soft);color:var(--danger);border-radius:0 6px 6px 0;padding:10px 14px;font-size:14px}
.note{color:var(--muted);font-size:13px}
/* Single link page */
.crumb{font-size:13px;color:var(--muted)} .crumb a{color:var(--sign);text-decoration:none;font-weight:700}
.head{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:flex-start}
.short{font-family:var(--f-mono);font-size:22px;font-weight:600;word-break:break-all}
.target{font-family:var(--f-mono);font-size:14px;color:var(--muted);word-break:break-all;margin-top:4px}
.utmgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px 20px;margin:0}
.utmgrid dt{font-family:var(--f-mono);font-size:12px;color:var(--muted)} .utmgrid dd{margin:0;font-family:var(--f-mono);font-size:14px;font-weight:600}
.meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px 24px;margin:0}
.meta div{display:flex;flex-direction:column;gap:2px} .meta dt{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:700} .meta dd{margin:0;font-size:14px}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:4px;overflow:hidden;background:var(--surface)}
.seg a,.seg button{font:inherit;font-size:13px;font-weight:700;border:0;background:transparent;color:var(--muted);padding:6px 12px;cursor:pointer;text-decoration:none}
.seg a[aria-current],.seg button[aria-pressed="true"]{background:var(--sign);color:var(--sign-ink)}
.bd{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
tr.sel td{background:var(--sign-soft)}
.bars{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.bar{display:grid;grid-template-columns:minmax(90px,1fr) 2fr 48px;gap:10px;align-items:center;font-size:13.5px}
.bar .t{height:8px;background:var(--sign-soft);border-radius:4px;overflow:hidden}
.bar .t svg{display:block;width:100%;height:8px}
.bar .t rect{fill:var(--sign)}
.bar .v{text-align:right;font-variant-numeric:tabular-nums;color:var(--muted)}
/* Edit and confirm forms on the link page */
.editform{display:grid;grid-template-columns:2fr 1fr 1fr;gap:12px;margin-top:12px}
.editform .wide{grid-column:1/-1}
.editform .actions{grid-column:1/-1;display:flex;gap:10px;justify-content:flex-end}
@media (max-width:720px){.editform{grid-template-columns:1fr}}
.confirm{border-left:4px solid var(--danger);display:flex;flex-direction:column;gap:8px}
.confirm .actions{display:flex;gap:10px;justify-content:flex-end}
.utm-edit{margin-top:12px}
.utm-edit .fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:12px}
.moves{list-style:none;margin:12px 0 0;padding:0;display:flex;flex-direction:column;gap:4px;font-family:var(--f-mono);font-size:13.5px}
.moves b{color:var(--sign)}
/* Minimal pages (sign-in, forbidden, placeholders) */
.bare{display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
.bare .panel{max-width:420px;display:flex;flex-direction:column;gap:8px;text-align:center}
/* Campaigns page */
.split{display:grid;grid-template-columns:1fr 1.6fr;gap:12px}
.detail-head{margin-top:4px}
.content-head{margin-top:18px}
@media (max-width:860px){.split{grid-template-columns:1fr}}
/* Settings page */
.sec{display:flex;flex-direction:column;gap:12px}
.sech{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}
.src{font-size:12px;font-weight:700;color:var(--muted);font-family:var(--f-mono)}
.form{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;align-items:end}
.form .actions{grid-column:1/-1;display:flex;gap:10px;justify-content:flex-end}
.form .form-error{grid-column:1/-1}
.check{flex-direction:row;align-items:center;gap:8px;color:var(--ink);font-weight:600;font-size:14px}
.kv{display:grid;grid-template-columns:minmax(120px,180px) 1fr auto;gap:10px 16px;align-items:center}
.kv dt{font-size:13px;color:var(--muted);font-weight:700}
.kv dd{margin:0;word-break:break-all}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:var(--sign);vertical-align:middle}
.dot.warn{background:var(--amber)}
.oktext{color:var(--sign)} .errtext{color:var(--danger)}
@media (max-width:640px){.kv{grid-template-columns:1fr}}
.rollupform{display:flex;gap:8px;align-items:center;justify-content:flex-end;flex-wrap:wrap}
.rollupform input{width:84px}
.schema{font-size:12px;margin:0}
`;
