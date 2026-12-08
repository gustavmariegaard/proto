// Efterbehandling af web-udgaven (kør efter `expo export --platform web`):
// 1) Skrifttyperne hentes samtidig med appens kode (preload) i stedet for bagefter.
// 2) En startskærm med ciircle-ikonet vises med det samme, mens appen starter.
// Brug: node scripts/postexport.mjs <output-mappe>
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2];
if (!out) throw new Error('Angiv output-mappen');
const htmlPath = path.join(out, 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');

// Find stien, appens scripts ligger under (fx /proto/app/), ud fra index.html
const base = (html.match(/src="([^"]*?)_expo\//) || [])[1] ?? '/';

// De skrifttyper, appen faktisk bruger (se src/app/_layout.tsx)
const used = ['SchibstedGrotesk_700Bold', 'BricolageGrotesque_700Bold', 'Figtree_400Regular', 'Figtree_500Medium', 'Figtree_600SemiBold', 'Figtree_700Bold'];
const fonts = [];
(function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (f.name.endsWith('.ttf') && used.some((u) => f.name.startsWith(u + '.'))) fonts.push(path.relative(out, p).split(path.sep).join('/'));
  }
})(path.join(out, 'assets'));
const preload = fonts.map((f) => `<link rel="preload" href="${base}${f}" as="font" type="font/ttf" crossorigin>`).join('');

// Startskærm: bliver stående, til appen melder klar (window.__ciircleReady), og fader så ud. Højst 10 sek.
const splash = `<div id="ciircle-splash" style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;z-index:9999">
<svg width="72" height="72" viewBox="0 0 72 72" fill="none" aria-label="ciircle"><rect width="72" height="72" rx="20" fill="#171717"/><circle cx="27" cy="36" r="12" stroke="#21F1A8" stroke-width="6"/><circle cx="45" cy="36" r="12" stroke="white" stroke-width="6"/></svg></div>
<script>(function(){var done=false;function hide(){if(done)return;done=true;var s=document.getElementById('ciircle-splash');if(!s)return;s.style.transition='opacity .25s ease';s.style.opacity='0';setTimeout(function(){s.remove();},260);}window.__ciircleReady=hide;setTimeout(hide,10000);})();</script>`;

// iPhone læser disse, før appens kode starter (når appen åbnes fra hjemmeskærmen),
// så de skal stå direkte i HTML'en. Uden dem bliver statuslinjen øverst sort.
const appleHead = [
  `<meta name="apple-mobile-web-app-capable" content="yes">`,
  `<meta name="mobile-web-app-capable" content="yes">`,
  `<meta name="apple-mobile-web-app-status-bar-style" content="default">`,
  `<meta name="apple-mobile-web-app-title" content="ciircle">`,
  // Lys som standard. Har man valgt mørk (eller "følg telefonen" i mørk), skifter scriptet herunder
  // farverne, før noget vises (Indstillinger → Udseende, gemt på enheden).
  `<meta name="theme-color" content="#fafaf9">`,
  `<meta name="color-scheme" content="light only">`,
  // Logget ud: telefonens indstilling. Logget ind: ens eget valg (standard: følg telefonen). Statuslinjen på iPhone
  // (appen på hjemmeskærmen) læses ved opstart, så den sættes her: "default" = lys, "black" = sort.
  `<script>(function(){try{var sys=window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches;var s=false;[localStorage,sessionStorage].forEach(function(st){for(var i=0;i<st.length;i++){var k=st.key(i);if(k&&/^sb-.+-auth-token$/.test(k)&&st.getItem(k))s=true;}});var p=localStorage.getItem('ciircle.udseende')||'system';var d=s?(p==='moerk'||(p==='system'&&sys)):sys;if(!d)return;document.documentElement.className+=' ciircle-dark';var m=document.querySelectorAll('meta[name="theme-color"]');for(var j=0;j<m.length;j++)m[j].setAttribute('content','#000000');var c=document.querySelector('meta[name="color-scheme"]');if(c)c.setAttribute('content','dark only');var a=document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');if(a)a.setAttribute('content','black');}catch(e){}})();</script>`,
  `<link rel="manifest" href="${base}manifest.webmanifest">`,
  `<link rel="apple-touch-icon" href="${base}apple-touch-icon.png">`,
  `<style>html,body,#root,*{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}input,textarea,[contenteditable],[contenteditable] *{-webkit-user-select:text;user-select:text;-webkit-touch-callout:default}:root{color-scheme:light only}html,body,#ciircle-splash{background-color:#fafaf9}html.ciircle-dark{color-scheme:dark only}html.ciircle-dark,html.ciircle-dark body,html.ciircle-dark #root,html.ciircle-dark #ciircle-splash{background-color:#000}</style>`,
].join('');
html = html.replace(/<meta name="theme-color"[^>]*>/g, '');
html = html.replace('</head>', `${appleHead}${preload}</head>`);
html = html.replace(/<body([^>]*)>/, `<body$1>${splash}`);
fs.writeFileSync(htmlPath, html);
console.log(`postexport: ${fonts.length} skrifttyper forudindlæses, startskærm tilføjet`);
