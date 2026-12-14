"""Builds writings.html + writings/<slug>.html from the .txt sources."""
import html, re, sys, pathlib

SRC = pathlib.Path(__file__).parent
OUT = pathlib.Path(sys.argv[1])
ARTICLES = ["burgos.txt", "marti.txt"]  # cover story first

FONTS = ('<link rel="preconnect" href="https://fonts.googleapis.com/">'
         '<link rel="preconnect" href="https://fonts.gstatic.com/" crossorigin="">'
         '<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,500;0,700;0,900;1,500;1,700'
         '&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400'
         '&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">')

BASE_CSS = """
:root{--bg:#0B0C0E;--surface:#15171B;--surface2:#1B1E23;--border:#262A30;--text:#E9EAEC;--muted:#9BA1AB;
--gold:#CBA24C;--gold-ink:#0B0C0E;--paper:#EDE6D6;
--display:'Playfair Display',Georgia,serif;--serif:'Source Serif 4',Georgia,serif;--sans:'Inter',system-ui,sans-serif}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--text);font-family:var(--sans);line-height:1.55}
.wrap{max-width:880px;margin:0 auto;padding:0 24px}
.mono{font-family:'IBM Plex Mono',monospace}
nav{display:flex;align-items:center;justify-content:space-between;padding:22px 0;border-bottom:1px solid var(--border);gap:16px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:12px}
.logo{width:36px;height:36px;border-radius:9px;background:var(--gold);color:var(--gold-ink);text-decoration:none;display:grid;place-items:center;font-weight:700;font-size:16px}
.brand b{font-weight:600;font-size:15px}
.navlinks{display:flex;gap:22px;flex-wrap:wrap}
.navlinks a{color:var(--muted);text-decoration:none;font-size:14px;transition:color .15s}
.navlinks a:hover{color:var(--text)}.navlinks a.active{color:var(--gold)}
footer{margin:64px 0 50px;padding-top:22px;border-top:1px solid var(--border);color:var(--muted);font-size:13px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}
.kicker{font-family:var(--sans);font-size:11px;font-weight:600;letter-spacing:.18em;text-transform:uppercase;color:var(--gold)}
/* image with typographic fallback when the picture file is missing */
.art{position:relative;overflow:hidden;background:radial-gradient(120% 90% at 20% 10%,#3a2a12 0%,#15171B 55%,#0B0C0E 100%);border:1px solid var(--border)}
.art img{display:block;width:100%;height:100%;object-fit:cover}
.art .ph{display:none;position:absolute;inset:0;place-items:center;text-align:center;padding:24px;
  font-family:var(--display);font-style:italic;color:var(--gold);font-size:clamp(22px,4vw,40px);opacity:.85}
.art.noimg img{display:none}.art.noimg .ph{display:grid}
@media(max-width:640px){nav{flex-direction:column;align-items:flex-start;gap:14px}.navlinks{gap:16px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}
"""

def nav(prefix):
    p = prefix
    return (f'<nav><div class="brand"><a class="logo" href="{p}index.html">JS</a><b>Jonathan Sewe</b></div>'
            f'<div class="navlinks"><a href="{p}index.html">Home</a><a href="{p}resume.html">Resume</a>'
            f'<a href="{p}projects.html">Projects</a><a class="active" href="{p}writings.html">Writings</a>'
            f'</div></nav>')

FOOT = '<footer><span class="mono">JONATHAN SEWE — NYC</span><span class="mono">2026</span></footer>'

def inline(s):
    s = html.escape(s, quote=False)
    s = re.sub(r'(^|[\s(\[—/])"', r'\1“', s).replace('"', '”')
    s = re.sub(r"(^|[\s(\[—])'", r"\1‘", s).replace("'", "’")
    return re.sub(r"\*(.+?)\*", r"<em>\1</em>", s)

def parse(name):
    raw = (SRC / name).read_text(encoding="utf-8")
    head, body = raw.split("\n---\n", 1)
    meta = dict(line.split(": ", 1) for line in head.strip().splitlines())
    blocks = [b.strip() for b in body.strip().split("\n\n") if b.strip()]
    words = len(re.findall(r"\w+", body))
    meta["minutes"] = max(1, round(words / 230))
    return meta, blocks

def img(meta, prefix, cls):
    return (f'<figure class="art {cls}"><img src="{prefix}{meta["image"]}" alt="{html.escape(meta["title"])}, illustration"'
            f' onerror="this.parentElement.classList.add(\'noimg\')"><div class="ph">{html.escape(meta["title"])}</div></figure>')

ARTICLE_CSS = """
.progress{position:fixed;top:0;left:0;height:3px;width:0;background:var(--gold);z-index:10}
.hero{padding:70px 0 34px;text-align:center}
.hero .kicker{display:block;margin-bottom:22px}
.hero h1{font-family:var(--display);font-weight:900;font-size:clamp(40px,7vw,76px);line-height:1;letter-spacing:-.02em;max-width:820px;margin:0 auto}
.hero .dek{font-family:var(--display);font-style:italic;font-weight:500;color:var(--muted);font-size:clamp(19px,2.6vw,25px);line-height:1.35;max-width:640px;margin:24px auto 0}
.byline{margin-top:30px;display:flex;justify-content:center;gap:10px;flex-wrap:wrap;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.byline b{color:var(--text);font-weight:600}.byline i{color:var(--gold);font-style:normal}
.heroart{aspect-ratio:16/9;border-radius:4px;margin:10px 0 0}
.caption{font-family:var(--serif);font-size:13.5px;color:var(--muted);line-height:1.6;max-width:680px;margin:14px auto 0;padding-left:14px;border-left:2px solid var(--gold)}
.caption b{font-family:var(--sans);font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--gold);display:block;margin-bottom:4px}
.body{max-width:660px;margin:56px auto 0;font-family:var(--serif);font-size:19.5px;line-height:1.75;color:#DCDDE0}
.body p{margin:0 0 1.3em}
.body p.lead::first-letter{font-family:var(--display);font-weight:900;float:left;font-size:5.4em;line-height:.82;padding:.06em .1em 0 0;color:var(--gold)}
.body h2{font-family:var(--display);font-weight:700;font-size:28px;line-height:1.2;color:var(--text);margin:2.2em 0 .9em;text-align:center}
.body h2::before{content:"";display:block;width:44px;height:1px;background:var(--gold);margin:0 auto 18px}
.pull{margin:1.6em -40px;padding:28px 0;border-top:1px solid var(--gold);border-bottom:1px solid var(--gold);text-align:center;
  font-family:var(--display);font-style:italic;font-weight:500;font-size:clamp(24px,3.4vw,31px);line-height:1.3;color:var(--text)}
.pull::before{content:"“";display:block;font-size:64px;line-height:.6;color:var(--gold);margin-bottom:8px}
blockquote{margin:1.4em 0;padding:4px 0 4px 26px;border-left:3px solid var(--gold);font-style:italic;color:var(--text)}
.cited{font-size:15px;line-height:1.6;color:var(--muted);padding-left:2em;text-indent:-2em}
.endmark{display:inline-block;width:10px;height:10px;background:var(--gold);margin-left:6px;vertical-align:baseline}
.next{max-width:660px;margin:70px auto 0;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;border-top:1px solid var(--border);padding-top:22px}
.next a{color:var(--muted);text-decoration:none;font-size:14px}.next a:hover{color:var(--gold)}
.next a b{display:block;font-family:var(--display);font-size:20px;color:var(--text);margin-top:4px}
@media(max-width:720px){.pull{margin:1.4em 0}.body{font-size:18px}}
"""

def article_page(meta, blocks, other):
    out, cited, lead_done = [], False, False
    for b in blocks:
        if b.startswith("## "):
            t = b[3:]
            cited = t.lower().startswith("works cited")
            out.append(f"<h2>{inline(t)}</h2>")
        elif b.startswith(">> "):
            out.append(f'<aside class="pull">{inline(b[3:])}</aside>')
        elif b.startswith("> "):
            out.append(f"<blockquote>{inline(b[2:])}</blockquote>")
        elif cited:
            out.append(f'<p class="cited">{inline(b)}</p>')
        else:
            cls = ' class="lead"' if not lead_done else ""
            lead_done = True
            out.append(f"<p{cls}>{inline(b)}</p>")
    # end mark on the last body paragraph before Works Cited
    for i in range(len(out) - 1, -1, -1):
        if out[i].startswith("<p>") or out[i].startswith('<p class="lead">'):
            out[i] = out[i][:-4] + '<span class="endmark" aria-hidden="true"></span></p>'
            break
    body = "\n".join(out)
    t = html.escape(meta["title"])
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{t} — Jonathan Sewe</title><meta name="description" content="{html.escape(meta['dek'])}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta property="og:type" content="article"><meta property="og:site_name" content="Jonathan Sewe">
<meta property="og:title" content="{t} — Jonathan Sewe"><meta property="og:description" content="{html.escape(meta['dek'])}">
<meta property="og:url" content="https://jonathansewe.com/writings/{meta['slug']}.html"><meta property="og:image" content="https://jonathansewe.com/og-image.jpg">
<meta name="twitter:card" content="summary">
{FONTS}<style>{BASE_CSS}{ARTICLE_CSS}</style></head>
<body><div class="progress" id="progress"></div>
<div class="wrap">{nav('../')}
<article>
  <header class="hero">
    <span class="kicker">{html.escape(meta['kicker'])}</span>
    <h1>{t}</h1>
    <p class="dek">{inline(meta['dek'])}</p>
    <div class="byline"><span>By <b>Jonathan Sewe</b></span><i>·</i><span>{meta['date']}</span><i>·</i><span>{meta['minutes']} min read</span></div>
  </header>
  {img(meta, '', 'heroart')}
  <p class="caption"><b>About the image</b>{inline(meta['caption'])}</p>
  <div class="body">
{body}
  <p class="cited" style="margin-top:2em">Written for {html.escape(meta['course'])}, John Jay College.</p>
  </div>
  <div class="next"><a href="../writings.html">← Back to the issue</a>
    <a href="{other['slug']}.html" style="text-align:right">Read next<b>{html.escape(other['title'])}</b></a></div>
</article>
{FOOT}</div>
<script>
const bar=document.getElementById('progress');
addEventListener('scroll',()=>{{const h=document.documentElement;bar.style.width=(h.scrollTop/(h.scrollHeight-h.clientHeight)*100)+'%'}},{{passive:true}});
</script></body></html>"""

COVER_CSS = """
.masthead{text-align:center;padding:56px 0 18px;border-bottom:3px double var(--gold)}
.masthead .issue{display:flex;justify-content:space-between;font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin-bottom:18px}
.masthead h1{font-family:var(--display);font-weight:900;font-size:clamp(56px,13vw,128px);line-height:.9;letter-spacing:-.03em}
.masthead p{font-family:var(--display);font-style:italic;color:var(--muted);font-size:18px;margin-top:14px}
.cover{display:grid;grid-template-columns:1.15fr 1fr;gap:34px;align-items:center;padding:44px 0;border-bottom:1px solid var(--border);text-decoration:none;color:inherit}
.cover .art{aspect-ratio:4/5;border-radius:3px;transition:transform .4s}
.cover:hover .art{transform:scale(1.015)}
.cover h2{font-family:var(--display);font-weight:900;font-size:clamp(34px,5vw,54px);line-height:1;margin:14px 0 16px;letter-spacing:-.01em}
.cover:hover h2{color:var(--gold)}
.cover .dek{font-family:var(--display);font-style:italic;color:var(--muted);font-size:20px;line-height:1.35}
.cover .meta,.feat .meta{margin-top:20px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.label{font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:var(--muted);margin:40px 0 18px;display:flex;align-items:center;gap:14px}
.label::after{content:"";flex:1;height:1px;background:var(--border)}
.feat{display:grid;grid-template-columns:220px 1fr;gap:26px;align-items:center;text-decoration:none;color:inherit;padding-bottom:30px}
.feat .art{aspect-ratio:1;border-radius:3px}.feat .art .ph{font-size:22px}
.feat h3{font-family:var(--display);font-weight:700;font-size:clamp(26px,3.6vw,36px);line-height:1.05;margin:10px 0 10px}
.feat:hover h3{color:var(--gold)}
.feat .dek{font-family:var(--serif);color:var(--muted);font-size:17px}
.editor{margin-top:30px;padding:26px 28px;background:var(--surface);border:1px solid var(--border);border-radius:4px;font-family:var(--serif);font-size:17px;color:#cfd1d5;line-height:1.7}
.editor b{font-family:var(--sans);font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--gold);display:block;margin-bottom:8px}
.lisec .note{font-family:var(--serif);color:var(--muted);font-size:16px;margin:-4px 0 18px}
.lisec .note a,.li-empty a{color:var(--gold)}
.liposts{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:22px;align-items:start}
.lipost iframe{display:block;width:100%;border:0;border-radius:8px;background:#fff}
.li-empty{font-family:var(--serif);color:var(--muted);font-size:17px;padding:22px 24px;border:1px dashed var(--border);border-radius:4px}
@media(max-width:720px){.cover,.feat{grid-template-columns:1fr}.cover .art{aspect-ratio:4/3}.feat .art{aspect-ratio:16/9}}
"""

LINKEDIN = """<section class="lisec" id="linkedin">
<div class="label">On LinkedIn</div>
<p class="note">Shorter posts, shown with LinkedIn's own embed. <a href="https://linkedin.com/in/jonathan-sewe" rel="noopener">Follow on LinkedIn</a></p>
<div class="liposts" id="li-posts"></div>
<p class="li-empty" id="li-empty" hidden>New posts will show here. Meanwhile, they are on <a href="https://linkedin.com/in/jonathan-sewe" rel="noopener">LinkedIn</a>.</p>
</section>
<script>
/* Reads linkedin-posts.txt: one post per line, newest first. A line may be a post link or LinkedIn's embed code. */
(function(){
  var list=document.getElementById('li-posts'),empty=document.getElementById('li-empty');
  var kinds={share:'share',activity:'activity',ugcpost:'ugcPost'};
  function show(t){
    var n=0,seen={};
    t.split('\\n').forEach(function(raw){
      var line=raw.trim(); if(!line||line.charAt(0)==='#'||n>=12) return;
      var m=line.match(/urn(?::|%3A)li(?::|%3A)(share|activity|ugcPost)(?::|%3A)(\\d{10,25})/i)||line.match(/(activity|share|ugcPost)-(\\d{10,25})/i);
      if(!m) return;
      var urn='urn:li:'+kinds[m[1].toLowerCase()]+':'+m[2]; if(seen[urn]) return; seen[urn]=1;
      var h=line.match(/height="(\\d{3,4})"/), f=document.createElement('iframe');
      f.src='https://www.linkedin.com/embed/feed/update/'+urn;
      f.height=h?Math.min(+h[1],1600):620; f.title='LinkedIn post by Jonathan Sewe'; f.loading='lazy';
      f.setAttribute('allowfullscreen','');
      var d=document.createElement('div'); d.className='lipost'; d.appendChild(f); list.appendChild(d); n++;
    });
    if(!n) empty.hidden=false;
  }
  fetch('linkedin-posts.txt',{cache:'no-cache'}).then(function(r){return r.ok?r.text():'';}).then(show,function(){empty.hidden=false;});
})();
</script>"""

def cover_page(arts):
    (m1, _), *rest = arts
    feats = "\n".join(f"""<a class="feat" href="writings/{m['slug']}.html">{img(m, 'writings/', '')}
      <div><span class="kicker">{html.escape(m['kicker'])}</span><h3>{html.escape(m['title'])}</h3>
      <p class="dek">{inline(m['dek'])}</p><div class="meta">By Jonathan Sewe · {m['date']} · {m['minutes']} min read</div></div></a>"""
                      for m, _ in rest)
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Writings — Jonathan Sewe</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><meta name="description" content="Essays by Jonathan Sewe.">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Jonathan Sewe">
<meta property="og:title" content="Writings — Jonathan Sewe">
<meta property="og:description" content="Essays by Jonathan Sewe.">
<meta property="og:url" content="https://jonathansewe.com/writings.html">
<meta property="og:image" content="https://jonathansewe.com/og-image.jpg">
<meta property="og:image:width" content="600">
<meta property="og:image:height" content="600">
<meta property="og:image:alt" content="Portrait of Jonathan Sewe">
<meta name="twitter:card" content="summary">
{FONTS}<style>{BASE_CSS}{COVER_CSS}</style></head>
<body><div class="wrap">{nav('')}
<header class="masthead">
  <div class="issue"><span>Issue No. 01</span><span>Fall 2026</span><span>New York</span></div>
  <h1>Writings</h1>
  <p>Essays on literature, power, and the people who refuse to be what they were made into.</p>
</header>
<a class="cover" href="writings/{m1['slug']}.html">{img(m1, 'writings/', '')}
  <div><span class="kicker">Cover story · {html.escape(m1['kicker'])}</span><h2>{html.escape(m1['title'])}</h2>
  <p class="dek">{inline(m1['dek'])}</p><div class="meta">By Jonathan Sewe · {m1['date']} · {m1['minutes']} min read</div></div></a>
<div class="label">Also in this issue</div>
{feats}
<div class="editor"><b>From the writer</b>These essays began in LIT 265, Urban Literature, with Professor Richard Perez at John Jay College. Each one opens with an image I directed with AI, then reads the text slowly, with the Bible, philosophy, and history beside it.</div>
{LINKEDIN}
{FOOT}</div></body></html>"""

arts = [parse(n) for n in ARTICLES]
(OUT / "writings").mkdir(exist_ok=True)
for i, (m, b) in enumerate(arts):
    other = arts[(i + 1) % len(arts)][0]
    (OUT / "writings" / f"{m['slug']}.html").write_text(article_page(m, b, other), encoding="utf-8")
(OUT / "writings.html").write_text(cover_page(arts), encoding="utf-8")
print("built", [m["slug"] for m, _ in arts], [m["minutes"] for m, _ in arts])
