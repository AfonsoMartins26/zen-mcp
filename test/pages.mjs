/** Fixture pages. `other` is the same server under another origin. The harness adds the doctype. */
export const pages = other => ({
  "/": `<title>Início</title><h1>Loja de fruta</h1>
<nav><a href="/article">Artigo</a> <a id="blank" href="/article?token=abc123&x=1" target="_blank">Abrir noutra tab</a></nav>
<form id="f" onsubmit="event.preventDefault(); log('submit')">
<label>Nome <input id="name" name="name"></label>
<label for="mail">Email</label><input id="mail" type="email" placeholder="tu@exemplo.pt">
<label>Palavra-passe <input id="pw" type="password" value="hunter2"></label>
<label>País <select id="country"><option value="pt">Portugal</option><option value="es">Espanha</option><option value="fr">França</option></select></label>
<label><input type="checkbox" id="terms"> Aceito os termos</label>
<label>Data <input type="date" id="date"></label>
<label>Volume <input type="range" id="vol" min="0" max="10"></label>
<textarea id="notes" aria-label="Notas"></textarea>
<div id="rich" contenteditable="true" role="textbox" aria-label="Editor" style="border:1px solid;min-height:30px"></div>
<button id="buy" type="button">Adicionar manga ao carrinho</button>
<button id="send">Enviar</button>
</form>
<input type="search" aria-label="Pesquisar produtos" id="q">
<div id="menu" style="width:120px;height:30px;background:#ddd">Passa aqui</div>
<div id="host"></div>
<div id="box" style="width:300px;height:80px;overflow:auto;border:1px solid"><div style="height:900px;background:linear-gradient(red,blue)">caixa</div></div>
<div style="height:2500px"></div><button id="far">Botão do fundo</button>
<script>
window.events=[]; window.log=(t,e)=>events.push({t,trusted:e?.isTrusted,detail:e?.detail,key:e?.key,meta:e?.metaKey,button:e?.button});
for (const t of ['click','dblclick','contextmenu','keydown']) addEventListener(t,e=>log(t+':'+(e.composedPath()[0].id||e.composedPath()[0].localName||'doc'),e),true);
document.getElementById('menu').onmouseenter=e=>log('hover',e);
const s=document.getElementById('host').attachShadow({mode:'closed'}); s.innerHTML='<button id="sh">Botão na sombra</button>'; s.getElementById('sh').onclick=e=>log('shadow',e);
console.log('olá consola', {a:1}); console.warn('aviso de teste'); setTimeout(()=>{ throw new Error('rebentou de propósito') }, 0);
</script>`,
  "/article": `<title>Artigo</title><nav>menu menu</nav><article><h1>Sobre mangas</h1><p>${"As mangas são frutos tropicais. ".repeat(40)}</p></article><footer>rodapé</footer>`,
  "/csp": {
    headers: { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" },
    html: `<title>CSP</title><p id="p">rígida</p>`,
  },
  "/frames": `<title>Molduras</title><h1>Fora</h1><div style="height:60px"></div>
<iframe id="same" title="mesma origem" src="/inner?same" width="400" height="160" style="border:5px solid;padding:7px"></iframe>
<iframe id="cross" title="outra origem" src="${other}/inner?cross" width="400" height="160" style="border:5px solid;padding:7px"></iframe>`,
  "/inner": `<title>dentro</title><body style="margin:20px"><button id="b" onclick="this.textContent='clicado '+event.isTrusted">Botão de dentro</button><br><br><input id="i" aria-label="Campo de dentro"><div style="height:600px"></div>`,
  "/dialogs": `<title>Diálogos</title><button id="a" onclick="alert('atenção!'); r.textContent='alert ok'">Alerta</button>
<button id="c" onclick="r.textContent='confirm '+confirm('apagar tudo?')">Confirmar</button>
<button id="p" onclick="r.textContent='prompt '+prompt('nome?')">Perguntar</button><p id="r">nada</p>`,
  "/unload": `<title>Por guardar</title><input id="t"><script>addEventListener('beforeunload',e=>e.preventDefault())</script>`,
  "/labels": `<title>Etiquetas</title><label>País <select><option>Portugal</option><option>Espanha</option></select></label>
<label>Morada <textarea>Rua velha</textarea></label>
<label>Cidade <input list="cities"><datalist id="cities"><option>Braga</option></datalist></label>`,
  "/files": `<title>Ficheiros</title><label>Anexo <input type="file" id="one"></label><input type="file" id="many" multiple hidden aria-label="Vários">
<button id="hidden">Escolher ficheiro</button><div id="drop" style="width:300px;height:80px;background:#eee">Larga aqui</div><pre id="out"></pre>
<script>
const show=async(w,fs)=>{ const o=[]; for(const f of fs) o.push(f.name+'|'+f.type+'|'+f.size+'|'+(f.type.startsWith('text')?await f.text():'')); document.getElementById('out').textContent=w+': '+o.join(' ; ') };
one.onchange=()=>show('one',one.files); many.onchange=()=>show('many',many.files);
document.getElementById('hidden').onclick=()=>{ const i=document.createElement('input'); i.type='file'; i.onchange=()=>show('detached',i.files); i.click(); window.keep=i };
drop.ondragover=e=>e.preventDefault(); drop.ondrop=e=>{ e.preventDefault(); show('drop',e.dataTransfer.files) };
</script>`,
  "/drag": `<title>Arrastar</title><style>div{width:90px;height:60px;position:absolute;top:80px}</style>
<div id="src" draggable="true" style="left:20px;background:orange">arrasta</div><div id="dst" style="left:300px;background:#ccc">aqui</div>
<div id="knob" style="left:20px;top:220px;background:teal">botão</div><p id="txt" style="position:absolute;top:320px;left:20px;font:16px monospace">seleciona este texto todo</p><p id="r">-</p>
<script>
src.ondragstart=e=>e.dataTransfer.setData('text/plain','fruta'); dst.ondragover=e=>e.preventDefault();
dst.ondrop=e=>{ e.preventDefault(); r.textContent='largado '+e.dataTransfer.getData('text/plain') };
let d=null; knob.onmousedown=e=>{ d=e.clientX-knob.offsetLeft; e.preventDefault() }; onmousemove=e=>{ if(d!==null) knob.style.left=(e.clientX-d)+'px' }; onmouseup=()=>{ d=null };
</script>`,
  "/net": `<title>Rede</title><script>fetch('/api/data?access_token=segredo123&page=2').then(()=>fetch('/api/missing')).then(()=>document.title='Rede pronta')</script>`,
  // Five megabytes that take their time, and that can be picked up halfway.
  "/slow.bin": (req, res) => {
    const size = 5_000_000;
    let at = Number(/bytes=(\d+)-/.exec(req.headers.range || "")?.[1] || 0);
    res.writeHead(at ? 206 : 200, {
      "content-type": "application/octet-stream", etag: '"v1"', "accept-ranges": "bytes", "content-length": size - at,
      ...(at ? { "content-range": `bytes ${at}-${size - 1}/${size}` } : {}),
    });
    const timer = setInterval(() => {
      if (at >= size) {
        res.end();
        return;
      }
      const n = Math.min(20000, size - at);
      at += n;
      res.write(Buffer.alloc(n, 7));
    }, 100);
    res.on("close", () => clearInterval(timer));
  },
  "/api/data": (req, res) => res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'),
  // Twenty seconds of a tone too faint to hear, which still counts as sound.
  "/sound": `<title>Som</title><button id="b">Tocar</button><script>
const rate = 8000, n = rate * 20, v = new DataView(new ArrayBuffer(44 + n * 2)), s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
s(0,'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8,'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36,'data'); v.setUint32(40, n * 2, true);
for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 3) * 60, true);
const a = new Audio(URL.createObjectURL(new Blob([v], { type: 'audio/wav' }))); document.body.append(a); b.onclick = () => a.play();
</script>`,
  "/old": (req, res) => res.writeHead(302, { location: "/article" }).end(),
  "/wheel": `<title>Mapa</title><div id="m" style="width:400px;height:300px;background:#cde"></div><div style="height:3000px"></div><script>window.w=0;m.addEventListener('wheel',e=>{e.preventDefault();w+=e.deltaY},{passive:false})</script>`,
});
