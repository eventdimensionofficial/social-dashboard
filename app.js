/* Social Manager – dashboard del motore di pubblicazione (GitHub).
   Tutto passa dalle API di GitHub con la chiave di accesso dell'utente, salvata solo nel browser. */
{
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TIPI = {post: 'Post', carosello: 'Carosello', reel: 'Reel', storia: 'Storia', promemoria: 'Storia a mano', business_suite: 'Storia con link (Business Suite)'};
const GIORNI = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
const WORKFLOW = 'pubblica.yml';

const S = {
  token: '', repo: '', pagine: [], slug: '', vista: 'stato',
  acc: null, accSha: null,          // account.yaml della pagina
  cal: null,                        // {testa, dati, voci, sha, path}
  stato: {}, grafiche: [], anteprime: {}, motore: {},
  mostraPassati: false,
};

// ------------------------------------------------------------------ utilità
function avviso(testo, ko = false) {
  const a = $('#avviso');
  a.textContent = testo; a.className = 'avviso' + (ko ? ' ko' : ''); a.hidden = false;
  clearTimeout(avviso.t); avviso.t = setTimeout(() => a.hidden = true, ko ? 7000 : 3500);
}
const oggi = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const adessoStr = () => { const d = new Date(); return `${oggi()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
function etichettaGiorno(data) {
  const [y, m, g] = data.split('-').map(Number); const d = new Date(y, m - 1, g);
  const diff = Math.round((d - new Date(...oggi().split('-').map((x, i) => i === 1 ? x - 1 : +x))) / 864e5);
  const base = `${GIORNI[d.getDay()]} ${g} ${MESI[m - 1]}`;
  return diff === 0 ? `Oggi · ${base}` : diff === 1 ? `Domani · ${base}` : diff === -1 ? `Ieri · ${base}` : base;
}
const b64dec = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, '')), c => c.charCodeAt(0)));
const b64enc = t => { const b = new TextEncoder().encode(t); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); };
const slugify = t => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const casuale = n => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, '0')).join('');
const idDrive = t => (String(t).match(/[-\w]{25,}/) || [''])[0];

// ------------------------------------------------------------------ GitHub
async function gh(path, opt = {}) {
  const r = await fetch(`https://api.github.com/repos/${opt.repo || S.repo}${path}`, {
    ...opt,
    headers: {Authorization: `Bearer ${S.token}`, Accept: opt.accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28', ...(opt.body ? {'Content-Type': 'application/json'} : {})},
  });
  if (r.status === 204) return null;
  if (!r.ok) {
    let msg = `${r.status}`; try { msg = (await r.json()).message || msg; } catch {}
    const e = new Error(msg); e.status = r.status; throw e;
  }
  const t = await r.text();
  return opt.raw ? t : (t ? JSON.parse(t) : null);
}
async function leggiFile(path) {
  try {
    const d = await gh(`/contents/${path}?ref=main&t=${Date.now()}`);
    if (d.content || d.size === 0) return {testo: d.content ? b64dec(d.content) : '', sha: d.sha};
    const testo = await gh(`/contents/${path}?ref=main`, {accept: 'application/vnd.github.raw', raw: true});
    return {testo, sha: d.sha};
  } catch (e) { if (e.status === 404) return {testo: null, sha: null}; throw e; }
}
async function leggiGrande(path) {  // file oltre 1 MB (anteprime)
  try { return await gh(`/contents/${path}?ref=main&t=${Date.now()}`, {accept: 'application/vnd.github.raw', raw: true}); }
  catch (e) { if (e.status === 404) return null; throw e; }
}
async function scriviFile(path, testo, sha, messaggio) {
  const d = await gh(`/contents/${path}`, {method: 'PUT', body: JSON.stringify({message: messaggio, content: b64enc(testo), sha: sha || undefined, branch: 'main'})});
  return d.content.sha;
}
async function salvaSegreto(nome, valore) {
  const k = await gh('/actions/secrets/public-key');
  const pk = Uint8Array.from(atob(k.key), c => c.charCodeAt(0));
  const enc = window.sealBox(new TextEncoder().encode(valore), pk);
  let s = ''; enc.forEach(b => s += String.fromCharCode(b));
  await gh(`/actions/secrets/${nome}`, {method: 'PUT', body: JSON.stringify({encrypted_value: btoa(s), key_id: k.key_id})});
}
async function elencoSegreti() { try { return (await gh('/actions/secrets?per_page=100')).secrets.map(s => s.name); } catch { return []; } }
async function leggiVariabile(n) { try { return (await gh(`/actions/variables/${n}`)).value; } catch (e) { if (e.status === 404) return null; throw e; } }
async function scriviVariabile(n, v) {
  try { await gh(`/actions/variables/${n}`, {method: 'PATCH', body: JSON.stringify({name: n, value: v})}); }
  catch (e) { if (e.status !== 404) throw e; await gh('/actions/variables', {method: 'POST', body: JSON.stringify({name: n, value: v})}); }
}
async function avvia(modalita, extra = {}) {
  await gh(`/actions/workflows/${WORKFLOW}/dispatches`, {method: 'POST', body: JSON.stringify({ref: 'main', inputs: {modalita, pagina: S.slug, ...extra}})});
}

// ------------------------------------------------------------------ dati
async function caricaPagine() {
  const elenco = await gh(`/contents/account?ref=main&t=${Date.now()}`).catch(e => { if (e.status === 404) return []; throw e; });
  S.pagine = [];
  for (const d of elenco.filter(x => x.type === 'dir')) {
    const f = await leggiFile(`account/${d.name}/account.yaml`);
    if (f.testo !== null) S.pagine.push({slug: d.name, dati: jsyaml.load(f.testo) || {}, sha: f.sha});
  }
  const m = await leggiFile('motore.yaml'); S.motore = m.testo ? jsyaml.load(m.testo) || {} : {};
}
const percorsi = p => ({
  calendario: p.dati.calendario || `account/${p.slug}/calendario.yaml`,
  stato: p.dati.stato || `account/${p.slug}/stato.json`,
  config: p.dati.config || `account/${p.slug}/config.yaml`,
});
async function caricaPagina(slug) {
  const p = S.pagine.find(x => x.slug === slug) || S.pagine[0];
  if (!p) return;
  S.slug = p.slug; S.acc = p.dati; S.accSha = p.sha;
  try { localStorage.setItem('sm-pagina', p.slug); } catch {}
  const pp = percorsi(p);
  const [cal, st, gr, an, ve] = await Promise.all([
    leggiFile(pp.calendario), leggiFile(pp.stato), leggiFile(`account/${p.slug}/grafiche.json`), leggiGrande(`account/${p.slug}/anteprime.json`),
    leggiFile(`account/${p.slug}/verifica.json`)]);
  S.verifica = ve.testo ? JSON.parse(ve.testo) : null;
  const tk = await leggiFile(`account/${p.slug}/tiktok.json`);
  S.tiktok = tk.testo ? JSON.parse(tk.testo) : null;
  const testo = cal.testo || 'fuso_orario: Europe/Rome\ncontenuti: []\n';
  const i = testo.search(/^contenuti:/m);
  const testa = (i > 0 ? testo.slice(0, i) : '').split('\n').filter(l => l.startsWith('#') || !l.trim()).join('\n').trim();
  const dati = jsyaml.load(testo) || {};
  S.cal = {testa, dati, voci: (dati.contenuti || []).map(v => ({...v, quando: String(v.quando)})), sha: cal.sha, path: pp.calendario};
  S.stato = st.testo ? JSON.parse(st.testo) : {};
  S.grafiche = gr.testo ? JSON.parse(gr.testo).file || [] : [];
  S.graficheAgg = gr.testo ? JSON.parse(gr.testo).aggiornato : null;
  S.anteprime = an ? JSON.parse(an) : {};
}
async function salvaCalendario(msg) {
  const altri = {...S.cal.dati}; delete altri.contenuti;
  const pulite = S.cal.voci.slice().sort((a, b) => a.quando.localeCompare(b.quando)).map(v => {
    const o = {}; for (const [k, val] of Object.entries(v)) if (val !== '' && val != null && !(Array.isArray(val) && !val.length) && k !== '_nuova') o[k] = val;
    return o;
  });
  const corpo = jsyaml.dump({...altri, contenuti: pulite}, {lineWidth: -1, noRefs: true, quotingType: '"', forceQuotes: false});
  const testo = (S.cal.testa ? S.cal.testa + '\n\n' : '') + corpo;
  try { S.cal.sha = await scriviFile(S.cal.path, testo, S.cal.sha, msg); S.cal.voci = pulite; }
  catch (e) {
    if (e.status === 409 || /does not match/.test(e.message)) throw new Error('Il calendario è stato modificato nel frattempo (dal bot o da un\'altra finestra). Ricarico: rifai la modifica.');
    throw e;
  }
}
const nomeFile = id => (S.grafiche.find(f => f.id === id) || {}).nome || (id.startsWith('repo:') ? id.split('/').pop() : id.slice(0, 10) + '…');
const anteprima = id => S.anteprime[id];
const usati = () => new Set(S.cal.voci.flatMap(v => [].concat(v.file || [])));
function statoVoce(v) {
  const st = S.stato[v.id] || {};
  const pf = v.piattaforme || ['instagram', 'facebook'];
  const res = pf.map(p => ({p, s: st[p]?.stato, e: st[p]?.errore}));
  if (res.every(r => r.s === 'ok')) return {cls: 'st-ok', txt: 'Pubblicato'};
  if (res.some(r => r.s === 'errore' || r.s === 'bloccato')) return {cls: 'st-errore', txt: 'Errore', err: res.filter(r => r.e).map(r => `${r.p}: ${r.e}`).join(' · ')};
  if (res.some(r => r.s === 'ok')) return {cls: 'st-errore', txt: 'In parte'};
  if (v.quando < adessoStr()) return {cls: 'st-errore', txt: 'Non uscito'};
  return {cls: 'st-attesa', txt: 'Programmato'};
}

// ------------------------------------------------------------------ viste
const VISTE = {};

const icona = n => `<svg class="ico"><use href="#i-${n}"/></svg>`;
const badgeStato = st => `<span class="badge ${st.cls === 'st-ok' ? 'ok' : st.cls === 'st-errore' ? 'ko' : ''}" title="${esc(st.err || '')}">${st.txt}</span>`;
function intesta(titolo, sotto = '', azioni = '') {
  return `<div class="intesta"><div><h1>${titolo}</h1>${sotto ? `<div class="sotto">${sotto}</div>` : ''}</div>${azioni ? `<div class="riga-btn" style="margin:0">${azioni}</div>` : ''}</div>`;
}
function sottoPagina() {
  const v = S.verifica;
  if (!v) return '<span class="badge warn">Collegamenti da verificare</span>';
  const quando = new Date(v.quando).toLocaleString('it-IT', {dateStyle: 'short', timeStyle: 'short'});
  return `${v.instagram ? `<span>@${esc(v.instagram)}</span>` : ''}${v.pagina ? `<span>· ${esc(v.pagina)}</span>` : ''}
    <span class="badge ${v.ok ? 'ok' : 'ko'}" title="Verificato il ${esc(quando)}">${v.ok ? 'Collegata' : 'Da sistemare'}</span>
    ${S.tiktok?.collegato ? `<span>· TikTok ${esc(S.tiktok.username ? '@' + S.tiktok.username : S.tiktok.nome || '')}</span>` : ''}
    ${S.acc.attivo === false ? '<span class="badge">Pagina spenta</span>' : ''}`;
}

VISTE.panoramica = async el => {
  const ora = adessoStr(), voci = S.cal.voci.slice().sort((a, b) => a.quando.localeCompare(b.quando));
  const prossimi = voci.filter(v => v.quando >= ora).slice(0, 7);
  const diOggi = voci.filter(v => v.quando.startsWith(oggi()));
  const errori = voci.filter(v => v.quando <= ora && v.quando >= isoMenoGiorni(3) && statoVoce(v).cls === 'st-errore');
  const futuri = voci.filter(v => v.quando >= ora);
  const ultimo = futuri[futuri.length - 1];
  el.innerHTML = `
    ${intesta(esc(S.acc.nome || S.slug), sottoPagina(), `<button class="btn primario" id="pn-nuovo">${icona('plus')}Nuovo contenuto</button>`)}
    <div class="kpi">
      <div class="card"><span>Usciti oggi</span><b>${diOggi.filter(v => statoVoce(v).cls === 'st-ok').length}<small class="mute" style="font-size:15px;font-weight:500"> / ${diOggi.length}</small></b></div>
      <div class="card"><span>In programma</span><b>${futuri.length}</b></div>
      <div class="card"><span>Calendario fino al</span><b>${ultimo ? esc(ultimo.quando.slice(8, 10) + '/' + ultimo.quando.slice(5, 7)) : '—'}</b></div>
      <div class="card"><span>Grafiche</span><b>${S.grafiche.length}</b></div>
    </div>
    ${errori.length ? `<div class="card" style="margin-bottom:20px"><div class="card-testa"><h3>Da controllare</h3><span class="badge ko">${errori.length}</span></div><div class="lista">${errori.slice(0, 8).map(rigaVoce).join('')}</div></div>` : ''}
    <div class="griglia2">
      <div class="card">
        <div class="card-testa"><h3>Prossime uscite</h3><button class="btn fantasma piccolo" id="pn-cal">Apri calendario</button></div>
        <div class="lista">${prossimi.map(rigaVoce).join('') || '<div class="vuoto">Niente in programma. Aggiungi contenuti dal Calendario.</div>'}</div>
      </div>
      <div class="colonna">
        <div class="card">
          <h3>Pubblicazione</h3>
          <div class="interruttore"><div><b>Automatica</b><div class="piccolo-t">Interruttore generale per tutte le pagine</div></div>
            <label class="sw"><input type="checkbox" id="sw-globale" aria-label="Pubblicazione automatica"><span></span></label></div>
          <div class="interruttore"><div><b>Questa pagina</b><div class="piccolo-t">Spenta: niente esce per ${esc(S.acc.nome || S.slug)}</div></div>
            <label class="sw"><input type="checkbox" id="sw-pagina" aria-label="Pagina attiva" ${S.acc.attivo !== false ? 'checked' : ''}><span></span></label></div>
          <div class="riga-btn">
            <button class="btn piccolo" data-run="pubblica">Recupera contenuti in ritardo</button>
            <button class="btn piccolo" data-run="drive">Aggiorna grafiche</button>
          </div>
        </div>
        <div class="card" id="box-verifica"></div>
        <div class="card" id="box-consumo"></div>
        <div class="card"><h3>Ultime esecuzioni</h3><div id="esecuzioni" class="piccolo-t">Carico…</div></div>
      </div>
    </div>`;
  collegaVoci(el);
  $('#pn-nuovo').onclick = () => editor(null);
  $('#pn-cal').onclick = () => vai('calendario');
  boxVerifica($('#box-verifica'));
  boxConsumo($('#box-consumo'));
  leggiVariabile('PUBBLICAZIONE_ATTIVA').then(v => $('#sw-globale').checked = v === 'si').catch(() => {});
  $('#sw-globale').onchange = async e => {
    try { await scriviVariabile('PUBBLICAZIONE_ATTIVA', e.target.checked ? 'si' : 'no'); avviso(e.target.checked ? 'Pubblicazione automatica accesa' : 'Pubblicazione automatica spenta'); }
    catch (x) { e.target.checked = !e.target.checked; avviso('Non riuscito: ' + x.message, true); }
  };
  $('#sw-pagina').onchange = async e => {
    try { await salvaAccount({...S.acc, attivo: e.target.checked}, `${e.target.checked ? 'Attiva' : 'Disattiva'} ${S.slug}`); avviso(e.target.checked ? 'Pagina accesa' : 'Pagina spenta'); }
    catch (x) { e.target.checked = !e.target.checked; avviso('Non riuscito: ' + x.message, true); }
  };
  $$('[data-run]', el).forEach(b => b.onclick = async () => {
    b.disabled = true;
    try { await avvia(b.dataset.run); avviso('Avviato: il risultato compare tra 1-2 minuti in “Ultime esecuzioni”'); setTimeout(esecuzioni, 8000); }
    catch (x) { avviso('Non riuscito: ' + x.message, true); }
    b.disabled = false;
  });
  esecuzioni();
};

// ---- stato dei collegamenti (verifica.json scritta dal motore)
function elencoControlli(v, inCorso) {
  if (!v) return `<p class="piccolo-t">Nessuna verifica ancora fatta per questa pagina.</p>`;
  return `<ul class="controlli">${v.controlli.map(c => `<li class="${c.ok ? 'ok' : 'ko'}"><span class="esito">${c.ok ? '✓' : '!'}</span>
    <div><b>${esc(c.nome)}</b><div>${esc(c.dettaglio)}</div></div></li>`).join('')}</ul>
    <p class="piccolo-t" style="margin:10px 0 0">${inCorso ? '' : 'Ultima verifica: ' + esc(new Date(v.quando).toLocaleString('it-IT', {dateStyle: 'short', timeStyle: 'short'}))}</p>`;
}
function boxVerifica(box) {
  box.innerHTML = `<div class="card-testa"><h3>Collegamenti</h3><button class="btn piccolo" id="vf-avvia">Verifica ora</button></div><div id="vf-corpo">${elencoControlli(S.verifica)}</div>`;
  $('#vf-avvia', box).onclick = async e => {
    e.target.disabled = true;
    const ok = await verificaPagina(S.slug, $('#vf-corpo', box));
    e.target.disabled = false;
    if (ok !== null) { const h = $('.intesta .sotto'); if (h) h.innerHTML = sottoPagina(); }
  };
}
/* Avvia la verifica completa sul motore e aspetta il risultato (fino a ~6 minuti).
   Ritorna true/false, oppure null se il risultato non è arrivato in tempo. */
async function verificaPagina(slug, box) {
  const inizio = new Date(Date.now() - 60e3).toISOString();
  const attesa = msg => box.innerHTML = `<ul class="controlli"><li class="attesa"><span class="esito"><span class="gira"></span></span><div><b>${msg}</b><div>Il motore controlla Meta, Drive, calendario e notifiche. Di solito ci vogliono 1-3 minuti.</div></div></li></ul>`;
  attesa('Verifica avviata…');
  try { await avvia('verifica', {pagina: slug}); } catch (x) { box.innerHTML = `<p class="errore">Non riuscito: ${esc(x.message)}</p>`; return null; }
  for (let i = 0; i < 36; i++) {
    await new Promise(r => setTimeout(r, 10000));
    if (i === 3) attesa('Verifica in corso…');
    const f = await leggiFile(`account/${slug}/verifica.json`).catch(() => ({testo: null}));
    const v = f.testo ? JSON.parse(f.testo) : null;
    if (v && new Date(v.quando) >= new Date(inizio)) {
      if (slug === S.slug) {
        S.verifica = v;
        if (v.page_id && !S.acc.page_id) await salvaAccount({...S.acc, page_id: v.page_id}, `Dashboard: ID Pagina ${slug}`).catch(() => {});
      }
      box.innerHTML = elencoControlli(v);
      return v.ok;
    }
  }
  box.innerHTML = `<p class="nota warn">Il risultato non è ancora arrivato: il motore potrebbe essere occupato con una pubblicazione. Riprova tra qualche minuto con “Verifica ora”.</p>`;
  return null;
}

// ---- consumo minuti GitHub (stato/consumo.json, scritto dal motore ogni 6 ore)
async function boxConsumo(box) {
  const f = await leggiFile('stato/consumo.json').catch(() => ({testo: null}));
  const c = f.testo ? JSON.parse(f.testo) : null;
  const lim = Number(S.motore.minuti_mese || c?.limite || 2000);
  if (!c) { box.innerHTML = '<h3>Consumo GitHub</h3><p class="piccolo-t">Il primo conteggio arriva entro qualche ora.</p>'; return; }
  const pct = Math.min(100, Math.round(c.minuti / lim * 100)), prev = Math.round(c.previsti_fine_mese || 0);
  const cls = c.minuti >= lim * 0.95 ? 'ko' : c.minuti >= lim * 0.8 || prev > lim ? 'warn' : 'ok';
  box.innerHTML = `<div class="card-testa"><h3>Consumo GitHub</h3><span class="badge ${cls}">${pct}%</span></div>
    <p style="margin:0 0 8px"><b>${c.minuti}</b> <span class="mute">minuti su ${lim} questo mese · previsti a fine mese ~${prev}</span></p>
    <div class="barra"><span style="width:${pct}%;${cls === 'ko' ? 'background:var(--ko)' : cls === 'warn' ? 'background:var(--warn)' : ''}"></span></div>
    <p class="piccolo-t" style="margin-top:10px">Se i minuti finiscono il bot si ferma fino al 1° del mese. Ti avvisa su ntfy all'80% e al 95%. Controlla il tuo piano su <a href="https://github.com/settings/billing/summary" target="_blank" rel="noopener">GitHub → Billing</a>.</p>
    <label style="margin-top:6px">Minuti inclusi nel tuo piano<select id="cs-lim">
      ${[[2000, 'Free · 2000'], [3000, 'Pro · 3000'], [50000, 'Team/Enterprise · 50000']].map(([v, t]) => `<option value="${v}" ${v === lim ? 'selected' : ''}>${t}</option>`).join('')}
      ${[2000, 3000, 50000].includes(lim) ? '' : `<option value="${lim}" selected>${lim}</option>`}</select></label>
    <p class="aiuto-campo">Conteggio del ${esc(new Date(c.aggiornato).toLocaleString('it-IT', {dateStyle: 'short', timeStyle: 'short'}))} · ${c.esecuzioni} esecuzioni (stima, GitHub arrotonda ogni lavoro al minuto)</p>`;
  $('#cs-lim', box).onchange = async e => {
    try { await salvaMotore({...S.motore, minuti_mese: Number(e.target.value)}); avviso('Limite salvato'); boxConsumo(box); }
    catch (x) { avviso('Non riuscito: ' + x.message, true); }
  };
}

function isoMenoGiorni(n) { const d = new Date(Date.now() - n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} 00:00`; }
async function esecuzioni() {
  const box = $('#esecuzioni'); if (!box) return;
  try {
    const r = await gh(`/actions/workflows/${WORKFLOW}/runs?per_page=6`);
    box.innerHTML = `<table class="tab">${r.workflow_runs.map(w => {
      const t = new Date(w.created_at);
      const b = w.status !== 'completed' ? '<span class="badge warn">In corso</span>' : w.conclusion === 'success' ? '<span class="badge ok">Ok</span>' : `<span class="badge ko">${esc(w.conclusion === 'failure' ? 'Errore' : w.conclusion)}</span>`;
      return `<tr><td>${t.toLocaleDateString('it-IT', {day: '2-digit', month: '2-digit'})} ${t.toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit'})}</td><td class="mute">${esc(w.event === 'schedule' ? 'Timer' : 'Avvio')}</td><td>${b}</td><td><a href="${esc(w.html_url)}" target="_blank" rel="noopener">Dettagli</a></td></tr>`;
    }).join('')}</table>`;
  } catch (e) { box.textContent = 'Non disponibili: ' + e.message; }
}

function rigaVoce(v) {
  const f = [].concat(v.file || []), st = statoVoce(v), img = f[0] && anteprima(f[0]);
  const passata = v.quando < adessoStr();
  const video = f.length && (f[0].endsWith('.mp4') || (S.grafiche.find(g => g.id === f[0]) || {}).tipo === 'video');
  return `<div class="voce ${passata ? 'passata' : ''}" data-id="${esc(v.id)}">
    <div class="ora">${esc(v.quando.slice(11, 16))}</div>
    ${img ? `<img class="mini" src="${esc(img)}" alt="" loading="lazy">` : `<div class="mini vuota">${video ? 'video' : '—'}</div>`}
    <div><div class="tit">${esc(v.etichetta || nomeFile(f[0] || '') || v.id)}</div>
      <div class="sotto"><span class="tipo t-${esc(v.tipo)}">${esc(TIPI[v.tipo] || v.tipo)}</span>${f.length > 1 ? `<span>${f.length} slide</span>` : ''}
      ${badgeStato(st)}<span>${(v.piattaforme || ['instagram', 'facebook']).map(x => ({instagram: 'IG', facebook: 'FB', tiktok: 'TikTok'})[x] || x).join(' · ')}</span>${v.quando.slice(0, 10) !== oggi() ? `<span>${esc(v.quando.slice(8, 10))}/${esc(v.quando.slice(5, 7))}</span>` : ''}${v.link || v.musica ? '<span title="Promemoria link/musica nella notifica">🔔</span>' : ''}</div></div>
    <div class="azioni">
      <button class="btn piccolo" data-az="modifica">Modifica</button>
      ${st.cls !== 'st-ok' ? '<button class="btn piccolo fantasma" data-az="ora" title="Pubblica subito">Pubblica ora</button>' : ''}
    </div></div>`;
}
function collegaVoci(el) {
  $$('.voce', el).forEach(r => {
    const v = () => S.cal.voci.find(x => x.id === r.dataset.id);
    $('[data-az=modifica]', r)?.addEventListener('click', () => editor(v()));
    $('[data-az=ora]', r)?.addEventListener('click', async e => {
      if (!await conferma(`Pubblicare adesso “${v().etichetta || v().id}”?`, 'Esce subito su ' + (v().piattaforme || ['instagram', 'facebook']).join(' e ') + '.')) return;
      e.target.disabled = true;
      try { await avvia('pubblica', {forza: v().id}); avviso('Avviato: esce entro 1-2 minuti'); } catch (x) { avviso('Non riuscito: ' + x.message, true); }
    });
  });
}

VISTE.calendario = async el => {
  const ora = adessoStr();
  const voci = S.cal.voci.slice().sort((a, b) => a.quando.localeCompare(b.quando)).filter(v => S.mostraPassati || v.quando >= ora.slice(0, 10));
  const gruppi = {}; voci.forEach(v => (gruppi[v.quando.slice(0, 10)] ||= []).push(v));
  const orari = [...new Set(S.cal.voci.filter(v => v.quando >= ora).map(v => v.quando.slice(11, 16)))].sort();
  el.innerHTML = `
    ${intesta('Calendario', `${S.cal.voci.filter(v => v.quando >= ora).length} contenuti in programma`,
      `<button class="btn" id="cal-orari">Cambia un orario in blocco</button><button class="btn" id="cal-riempi">Riempi la settimana</button><button class="btn primario" id="cal-nuovo">${icona('plus')}Nuovo contenuto</button>`)}
    <label class="check" style="margin:0"><input type="checkbox" id="cal-passati" ${S.mostraPassati ? 'checked' : ''}> Mostra anche i giorni passati</label>
    ${Object.entries(gruppi).map(([g, vv]) => `<div class="giorno">${esc(etichettaGiorno(g))}<span>${vv.length} contenuti</span></div><div class="lista">${vv.map(rigaVoce).join('')}</div>`).join('') || '<div class="lista" style="margin-top:20px"><div class="vuoto">Nessun contenuto in programma. Premi “Nuovo contenuto” per iniziare.</div></div>'}`;
  collegaVoci(el);
  $('#cal-nuovo').onclick = () => editor(null);
  $('#cal-riempi').onclick = () => S.grafiche.length ? riempiSettimana() : avviso('Prima aggiorna le grafiche da Drive', true);
  $('#cal-passati').onchange = e => { S.mostraPassati = e.target.checked; mostra(); };
  $('#cal-orari').onclick = () => orari.length ? orariInBlocco(orari) : avviso('Nessun contenuto futuro da spostare', true);
};

// ------------------------------------------------------------------ riempi la settimana
const dataStr = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function orariAbituali(tipo, quanti) {
  const c = {};
  S.cal.voci.filter(v => v.tipo === tipo).forEach(v => { const o = v.quando.slice(11, 16); c[o] = (c[o] || 0) + 1; });
  return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, quanti).map(x => x[0]).sort();
}
function riempiSettimana() {
  const domani = new Date(Date.now() + 864e5);
  const stagione = new Date().getMonth() === 0 || (new Date().getMonth() === 11 && new Date().getDate() === 31);
  const escludi = 'evidenza' + (stagione ? ', capodanno, countdown, natale, il 31, 31 dicembre' : '');
  const righe = [
    ['storia', 'Storie', orariAbituali('storia', 4).join(', ') || '13:00, 15:30, 17:30, 21:00', 'ogni'],
    ['post', 'Post', orariAbituali('post', 1).join(', ') || '19:00', 'ogni'],
    ['reel', 'Reel', orariAbituali('reel', 1).join(', ') || '19:00', 'no'],
  ];
  apri(`<h2>Riempi la settimana</h2>
    <p class="mute">Propongo i contenuti per gli orari liberi usando le grafiche mai usate (o usate da più tempo) e i testi dei post passati. Prima di salvare li controlli uno per uno.</p>
    <div class="due">
      <label>Dal giorno<input type="date" id="rs-dal" value="${dataStr(domani)}"></label>
      <label>Per quanti giorni<input type="number" id="rs-giorni" value="7" min="1" max="31"></label>
    </div>
    ${righe.map(([k, t, o, f]) => `<div class="due" style="align-items:end">
      <label>${t}: orari<input id="rs-o-${k}" value="${esc(o)}" placeholder="es. 13:00, 21:00"></label>
      <label>Quando<select id="rs-f-${k}"><option value="ogni" ${f === 'ogni' ? 'selected' : ''}>Ogni giorno</option><option value="alterni">Giorni alterni</option><option value="weekend">Solo venerdì-domenica</option><option value="no" ${f === 'no' ? 'selected' : ''}>Mai</option></select></label></div>`).join('')}
    <label>Escludi grafiche e testi che contengono (separati da virgola)<input id="rs-escludi" value="${esc(escludi)}" placeholder="es. capodanno, countdown"></label>
    <p class="aiuto-campo">Utile per non riproporre contenuti di eventi già passati.</p>
    <div class="riga-btn"><span class="spazio"></span><button class="btn fantasma" data-chiudi>Annulla</button><button class="btn primario" id="rs-proponi">Proponi</button></div>`);
  $('#rs-proponi').onclick = () => {
    const parole = $('#rs-escludi').value.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    const schema = Object.fromEntries(righe.map(([k]) => [k, {orari: $('#rs-o-' + k).value.split(/[,\s]+/).filter(x => /^\d{1,2}:\d\d$/.test(x)).map(x => x.padStart(5, '0')), freq: $('#rs-f-' + k).value}]));
    const proposte = proponi($('#rs-dal').value, Math.min(31, Math.max(1, +$('#rs-giorni').value || 7)), schema, parole);
    anteprimaRiempi(proposte);
  };
}
function proponi(dal, giorni, schema, parole) {
  const vietato = t => parole.some(p => String(t || '').toLowerCase().includes(p));
  const ultimoUso = {};
  S.cal.voci.forEach(v => [].concat(v.file || []).forEach(f => { if (!ultimoUso[f] || v.quando > ultimoUso[f]) ultimoUso[f] = v.quando; }));
  const occupati = new Set(S.cal.voci.map(v => v.quando));
  const limite14 = dataStr(new Date(new Date(dal).getTime() - 14 * 864e5));
  const adatta = (f, tipo) => {
    const nome = (f.percorso + ' ' + f.nome).toLowerCase();
    if (vietato(nome)) return false;
    if (tipo === 'reel') return f.tipo === 'video';
    if (f.tipo !== 'immagine') return false;
    return tipo === 'storia' ? /stor/.test(nome) : !/stor/.test(nome);
  };
  const ordina = arr => arr.slice().sort((a, b) => (ultimoUso[a.id] || '') .localeCompare(ultimoUso[b.id] || ''));
  const pool = {};
  for (const tipo of ['storia', 'post', 'reel']) {
    let p = S.grafiche.filter(f => adatta(f, tipo) && !(ultimoUso[f.id] && ultimoUso[f.id] >= limite14));
    if (!p.length && tipo === 'storia') p = S.grafiche.filter(f => f.tipo === 'immagine' && !vietato(f.percorso + f.nome));
    pool[tipo] = ordina(p);
  }
  const testi = [];
  S.cal.voci.filter(v => ['post', 'carosello', 'reel'].includes(v.tipo) && v.testo && !vietato(v.testo)).sort((a, b) => a.quando.localeCompare(b.quando))
    .forEach(v => { if (!testi.includes(v.testo)) testi.push(v.testo); });
  let iTesto = 0;
  const usati = new Set(), out = [];
  for (let g = 0; g < giorni; g++) {
    const d = new Date(new Date(dal + 'T12:00:00').getTime() + g * 864e5), giorno = dataStr(d), dow = d.getDay();
    for (const [tipo, {orari, freq}] of Object.entries(schema)) {
      if (freq === 'no' || (freq === 'alterni' && g % 2) || (freq === 'weekend' && ![5, 6, 0].includes(dow))) continue;
      for (const o of orari) {
        const quando = `${giorno} ${o}`;
        if (occupati.has(quando) || quando <= adessoStr()) continue;
        const f = pool[tipo].find(x => !usati.has(x.id));
        if (!f) { out.push({quando, tipo, file: [], mancante: true}); continue; }
        usati.add(f.id);
        const v = {quando, tipo, file: [f.id], piattaforme: ['instagram', 'facebook'], _scegli: true};
        if (tipo !== 'storia') v.testo = testi.length ? testi[(iTesto++) % testi.length] : '';
        out.push(v);
      }
    }
  }
  out.sort((a, b) => a.quando.localeCompare(b.quando));
  out.pool = pool; out.usati = usati;
  return out;
}
function anteprimaRiempi(p) {
  const validi = p.filter(v => !v.mancante), mancanti = p.length - validi.length;
  apri(`<h2>Proposta: ${validi.length} contenuti</h2>
    ${mancanti ? `<p class="nota warn">${mancanti} orari restano vuoti: non ci sono abbastanza grafiche adatte. Caricane altre su Drive o allarga i filtri.</p>` : ''}
    ${!validi.length ? '<p class="mute">Niente da proporre: gli orari sono già occupati o mancano grafiche.</p>' : '<p class="piccolo-t">Togli la spunta a quelli che non vuoi, cambia grafica con ↻ e controlla i testi. Le grafiche di eventi passati vanno escluse.</p>'}
    <div class="lista" id="rs-lista" style="margin-top:12px">${validi.map((v, i) => `<div class="voce" data-i="${i}" style="grid-template-columns:28px 44px minmax(0,1fr) auto;align-items:start">
      <input type="checkbox" checked data-on style="width:18px;height:18px;margin-top:12px;accent-color:var(--acc)">
      <span data-img>${anteprima(v.file[0]) ? `<img class="mini" src="${esc(anteprima(v.file[0]))}" alt="">` : '<div class="mini vuota">' + (v.tipo === 'reel' ? 'video' : '—') + '</div>'}</span>
      <div><div class="tit">${esc(etichettaGiorno(v.quando.slice(0, 10)))} · ${esc(v.quando.slice(11))}</div>
        <div class="sotto"><span class="tipo t-${esc(v.tipo)}">${esc(TIPI[v.tipo])}</span><span data-nome>${esc(nomeFile(v.file[0]))}</span></div>
        ${v.tipo !== 'storia' ? `<textarea data-testo style="min-height:64px;margin-top:8px;font-size:13px" placeholder="Testo del post">${esc(v.testo || '')}</textarea>` : ''}</div>
      <button class="btn piccolo fantasma" data-cambia title="Cambia grafica">↻</button></div>`).join('')}</div>
    <p id="rs-err" class="nota ko" hidden></p>
    <div class="riga-btn"><span class="spazio"></span><button class="btn fantasma" data-chiudi>Annulla</button>${validi.length ? '<button class="btn primario" id="rs-salva">Aggiungi al calendario</button>' : ''}</div>`);
  $$('#rs-lista [data-i]').forEach(r => {
    const v = validi[+r.dataset.i];
    $('[data-cambia]', r).onclick = () => {
      const altra = p.pool[v.tipo].find(x => !p.usati.has(x.id));
      if (!altra) return avviso('Non ci sono altre grafiche adatte', true);
      p.usati.delete(v.file[0]); p.usati.add(altra.id); v.file = [altra.id];
      $('[data-img]', r).innerHTML = anteprima(altra.id) ? `<img class="mini" src="${esc(anteprima(altra.id))}" alt="">` : '<div class="mini vuota">—</div>';
      $('[data-nome]', r).textContent = nomeFile(altra.id);
    };
  });
  $('#rs-salva')?.addEventListener('click', async e => {
    const scelti = [];
    for (const r of $$('#rs-lista [data-i]')) {
      if (!$('[data-on]', r).checked) continue;
      const v = {...validi[+r.dataset.i]}; delete v._scegli;
      if (v.tipo !== 'storia') {
        v.testo = $('[data-testo]', r).value.trim();
        if (!v.testo) { $('#rs-err').textContent = `Manca il testo del ${TIPI[v.tipo].toLowerCase()} di ${etichettaGiorno(v.quando.slice(0, 10))} alle ${v.quando.slice(11)}`; $('#rs-err').hidden = false; return; }
      }
      scelti.push(v);
    }
    if (!scelti.length) return avviso('Nessun contenuto selezionato', true);
    e.target.disabled = true;
    for (const v of scelti) {
      const base = `${v.quando.slice(5, 7)}${v.quando.slice(8, 10)}-${v.tipo}-${slugify(nomeFile(v.file[0]).replace(/\.[a-z0-9]+$/i, '')) || 'contenuto'}`;
      let id = base, n = 2; while (S.cal.voci.some(y => y.id === id)) id = `${base}-${n++}`;
      S.cal.voci.push({id, ...v});
    }
    try { await salvaCalendario(`Dashboard: riempita la settimana (${scelti.length} contenuti)`); chiudi(); avviso(`${scelti.length} contenuti aggiunti al calendario`); mostra(); }
    catch (x) { avviso(x.message, true); await ricarica(); }
  });
}

function orariInBlocco(orari) {
  apri(`<h2>Cambia un orario in blocco</h2>
    <p class="mute">Sposta tutti i contenuti futuri (non ancora pubblicati) da un orario a un altro. Esempio: tutte le storie delle 15:30 alle 16:00.</p>
    <div class="due">
      <label>Orario attuale<select id="ob-da">${orari.map(o => `<option>${o}</option>`).join('')}</select></label>
      <label>Nuovo orario<input id="ob-a" type="time" required></label>
    </div>
    <div class="due">
      <label>Solo questo tipo<select id="ob-tipo"><option value="">Tutti</option>${Object.entries(TIPI).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
      <label>A partire dal<input id="ob-dal" type="date" value="${oggi()}"></label>
    </div>
    <p id="ob-conta" class="piccolo-t"></p>
    <div class="riga-btn"><button class="btn primario" id="ob-ok">Applica</button><button class="btn fantasma" data-chiudi>Annulla</button></div>`);
  const scelti = () => {
    const da = $('#ob-da').value, tipo = $('#ob-tipo').value, dal = $('#ob-dal').value, ora = adessoStr();
    return S.cal.voci.filter(v => v.quando.slice(11, 16) === da && v.quando >= ora && v.quando.slice(0, 10) >= dal && (!tipo || v.tipo === tipo) && statoVoce(v).cls !== 'st-ok');
  };
  const conta = () => $('#ob-conta').textContent = `Contenuti che verranno spostati: ${scelti().length}`;
  ['ob-da', 'ob-tipo', 'ob-dal'].forEach(i => $('#' + i).onchange = conta); conta();
  $('#ob-ok').onclick = async e => {
    const a = $('#ob-a').value; if (!a) return avviso('Scegli il nuovo orario', true);
    const lista = scelti(); if (!lista.length) return avviso('Nessun contenuto da spostare', true);
    e.target.disabled = true;
    lista.forEach(v => v.quando = v.quando.slice(0, 11) + a);
    try { await salvaCalendario(`Dashboard: ${lista.length} contenuti spostati alle ${a}`); chiudi(); avviso(`${lista.length} contenuti spostati alle ${a}`); mostra(); }
    catch (x) { avviso(x.message, true); await ricarica(); }
  };
}

function editor(v, preset) {
  const nuova = !v;
  const base = {id: '', quando: `${oggi()} 19:00`, tipo: 'post', file: [], testo: '', piattaforme: ['instagram', 'facebook']};
  const d = JSON.parse(JSON.stringify(preset ? {...base, ...preset} : v || base));
  d.file = [].concat(d.file || []); d.piattaforme ||= ['instagram', 'facebook'];
  const st = v ? statoVoce(v) : null;
  apri(`<h2>${nuova ? 'Nuovo contenuto' : 'Modifica contenuto'}</h2>
    ${st && st.cls === 'st-ok' ? '<p class="st-ok">Già pubblicato: le modifiche non cambiano quello che è già uscito.</p>' : ''}
    ${st && st.err ? `<p class="errore">${esc(st.err)}</p>` : ''}
    <div class="due">
      <label>Giorno<input id="ed-data" type="date" value="${esc(d.quando.slice(0, 10))}" required></label>
      <label>Ora<input id="ed-ora" type="time" value="${esc(d.quando.slice(11, 16))}" required></label>
    </div>
    <div class="due">
      <label>Tipo<select id="ed-tipo">${Object.entries(TIPI).map(([k, t]) => `<option value="${k}" ${k === d.tipo ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <div><label>Dove</label>
        <label class="check"><input type="checkbox" id="ed-ig" ${d.piattaforme.includes('instagram') ? 'checked' : ''}> Instagram</label>
        <label class="check" style="margin-top:6px"><input type="checkbox" id="ed-fb" ${d.piattaforme.includes('facebook') ? 'checked' : ''}> Facebook</label>
        ${S.tiktok?.collegato || d.piattaforme.includes('tiktok') ? `<label class="check" style="margin-top:6px"><input type="checkbox" id="ed-tt" ${d.piattaforme.includes('tiktok') ? 'checked' : ''}> TikTok <span class="piccolo-t">(solo Reel)</span></label>` : ''}</div>
    </div>
    <label>Grafiche</label><div class="scelti" id="ed-scelti"></div>
    <div class="riga-btn" style="margin-top:8px"><button class="btn piccolo" id="ed-scegli">Scegli dalle grafiche</button></div>
    <label id="ed-l-testo">Testo del post<textarea id="ed-testo">${esc(d.testo || '')}</textarea></label>
    <div class="due">
      <label>Link da aggiungere<input id="ed-link" value="${esc(d.link || '')}" placeholder="https://…"></label>
      <label>Musica<input id="ed-musica" value="${esc(d.musica || '')}" placeholder="es. tendenza, house…"></label>
    </div>
    <p class="aiuto-campo">Storie: Instagram non permette sticker e musica in automatico. Link e musica ti arrivano nella notifica appena la storia esce, e li aggiungi tu con “Modifica” su Instagram entro 15 minuti. Nei reel la musica viene scelta in automatico.</p>
    <label>Nome nel calendario (facoltativo)<input id="ed-etichetta" value="${esc(d.etichetta || '')}" placeholder="es. Offerta Capodanno"></label>
    <p class="aiuto-campo">Post e storie: 1 grafica · Carosello: da 2 a 10 · Reel: 1 video · “Storia a mano”: non esce da sola, ti arriva la grafica su ntfy e la pubblichi tu.</p>
    <p id="ed-err" class="errore" hidden></p>
    <div class="riga-btn">
      <button class="btn primario" id="ed-salva">Salva</button>
      ${!nuova ? '<button class="btn" id="ed-duplica">Duplica</button><button class="btn pericolo" id="ed-elimina">Elimina</button>' : ''}
      <button class="btn fantasma" data-chiudi>Annulla</button>
    </div>`);
  const disegna = () => {
    $('#ed-scelti').innerHTML = d.file.map((f, i) => `<div class="scelto">${anteprima(f) ? `<img src="${esc(anteprima(f))}" alt="">` : `<div class="vuota">${esc(nomeFile(f).slice(0, 18))}</div>`}
      ${i ? `<button class="su" data-su="${i}" title="Sposta prima">‹</button>` : ''}<button data-tolgo="${i}" title="Togli">×</button></div>`).join('') || '<span class="piccolo-t">Nessuna grafica scelta</span>';
    $$('[data-tolgo]').forEach(b => b.onclick = () => { d.file.splice(+b.dataset.tolgo, 1); disegna(); });
    $$('[data-su]').forEach(b => b.onclick = () => { const i = +b.dataset.su; [d.file[i - 1], d.file[i]] = [d.file[i], d.file[i - 1]]; disegna(); });
    $('#ed-l-testo').hidden = ['storia', 'business_suite'].includes($('#ed-tipo').value);
  };
  $('#ed-tipo').onchange = disegna; disegna();
  $('#ed-scegli').onclick = () => { const cur = leggi(); scegliGrafiche(cur.file, scelti => editor(v, {...cur, file: scelti})); };
  const leggi = () => {
    const pf = [$('#ed-ig').checked && 'instagram', $('#ed-fb').checked && 'facebook', $('#ed-tt')?.checked && 'tiktok'].filter(Boolean);
    return {...d, quando: `${$('#ed-data').value} ${$('#ed-ora').value}`, tipo: $('#ed-tipo').value, piattaforme: pf,
      testo: $('#ed-testo').value.trim(), link: $('#ed-link').value.trim(), musica: $('#ed-musica').value.trim(), etichetta: $('#ed-etichetta').value.trim()};
  };
  const valida = x => {
    if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(x.quando)) return 'Giorno e ora sono obbligatori';
    if (!x.piattaforme.length) return 'Scegli almeno una piattaforma';
    if (x.piattaforme.includes('tiktok') && x.tipo !== 'reel') return 'Su TikTok si pubblicano solo video: scegli il tipo Reel';
    if (x.tipo === 'carosello' && (x.file.length < 2 || x.file.length > 10)) return 'Un carosello va da 2 a 10 grafiche';
    if (x.tipo !== 'carosello' && x.file.length !== 1) return 'Questo tipo di contenuto vuole una sola grafica';
    if (x.tipo === 'reel' && (S.grafiche.find(g => g.id === x.file[0]) || {}).tipo === 'immagine') return 'Un reel vuole un video';
    if (['post', 'carosello', 'reel'].includes(x.tipo) && !x.testo) return 'Scrivi il testo del post';
    return '';
  };
  const nuovoId = x => { const base = `${x.quando.slice(5, 7)}${x.quando.slice(8, 10)}-${x.tipo}-${slugify(x.etichetta || nomeFile(x.file[0] || '').replace(/\.[a-z0-9]+$/i, '')) || 'contenuto'}`; let id = base, n = 2; while (S.cal.voci.some(y => y.id === id)) id = `${base}-${n++}`; return id; };
  $('#ed-salva').onclick = async e => {
    const x = leggi(), err = valida(x);
    if (err) { $('#ed-err').textContent = err; $('#ed-err').hidden = false; return; }
    e.target.disabled = true;
    if (nuova || (st && st.cls === 'st-ok' && x.quando !== v.quando)) x.id = nuova ? nuovoId(x) : x.id;
    if (nuova) S.cal.voci.push(x); else Object.assign(v, x);
    try { await salvaCalendario(`Dashboard: ${nuova ? 'nuovo' : 'modifica'} ${x.id}`); chiudi(); avviso('Salvato nel calendario'); mostra(); }
    catch (z) { avviso(z.message, true); await ricarica(); }
  };
  $('#ed-duplica')?.addEventListener('click', async e => {
    const x = leggi(); x.id = nuovoId(x); e.target.disabled = true; S.cal.voci.push(x);
    try { await salvaCalendario(`Dashboard: duplicato ${x.id}`); chiudi(); avviso('Duplicato: ora modifica giorno e ora della copia'); mostra(); editor(S.cal.voci.find(y => y.id === x.id)); }
    catch (z) { avviso(z.message, true); await ricarica(); }
  });
  $('#ed-elimina')?.addEventListener('click', async () => {
    if (!await conferma('Eliminare questo contenuto dal calendario?', 'Se è già uscito resta sui social: viene tolto solo dal calendario.')) return;
    S.cal.voci = S.cal.voci.filter(y => y !== v);
    try { await salvaCalendario(`Dashboard: eliminato ${v.id}`); avviso('Eliminato'); mostra(); }
    catch (z) { avviso(z.message, true); await ricarica(); }
  });
}

function filtroGrafiche(cerca, tipo, uso, cartella) {
  const u = usati(); const q = cerca.trim().toLowerCase();
  return S.grafiche.filter(f => (!q || (f.nome + ' ' + f.percorso).toLowerCase().includes(q)) && (!tipo || f.tipo === tipo)
    && (!uso || (uso === 'usate') === u.has(f.id)) && (!cartella || f.percorso.startsWith(cartella)));
}
function controlliGrafiche() {
  const cartelle = [...new Set(S.grafiche.map(f => f.percorso.split('/')[0] + '/'))].filter(c => c !== '/').sort();
  return `<div class="filtri">
    <label>Cerca<input id="gf-q" placeholder="nome o cartella"></label>
    <label>Cartella<select id="gf-c"><option value="">Tutte</option>${cartelle.map(c => `<option value="${esc(c)}">${esc(c.slice(0, -1))}</option>`).join('')}</select></label>
    <label>Tipo<select id="gf-t"><option value="">Tutti</option><option value="immagine">Immagini</option><option value="video">Video</option></select></label>
    <label>Uso<select id="gf-u"><option value="">Tutte</option><option value="non">Mai usate</option><option value="usate">Già nel calendario</option></select></label></div>`;
}
function cardGrafica(f, sel, u) {
  const a = anteprima(f.id);
  return `<button type="button" class="card-g ${sel ? 'sel' : ''}" data-g="${esc(f.id)}">${a ? `<img src="${esc(a)}" alt="" loading="lazy">` : `<span class="vuota">${f.tipo}</span>`}
    <div><b>${esc(f.nome)}</b><span class="mute">${esc(f.percorso.slice(0, -1) || 'cartella principale')}</span>${u.has(f.id) ? '<br><span class="usata">Nel calendario</span>' : ''}</div></button>`;
}
function scegliGrafiche(iniziali, fatto) {
  const sel = [...iniziali];
  apri(`<h2>Scegli le grafiche</h2><p class="piccolo-t">Tocca per selezionare, in ordine. Per un carosello scegline da 2 a 10.</p>${controlliGrafiche()}
    <div class="griglia" id="gs-griglia"></div><div class="riga-btn"><button class="btn primario" id="gs-ok">Usa le selezionate (<span id="gs-n">0</span>)</button><button class="btn fantasma" id="gs-annulla">Annulla</button></div>`);
  const u = usati();
  const disegna = () => {
    const lista = filtroGrafiche($('#gf-q').value, $('#gf-t').value, $('#gf-u').value === 'non' ? 'non' : $('#gf-u').value, $('#gf-c').value);
    $('#gs-griglia').innerHTML = lista.slice(0, 300).map(f => cardGrafica(f, sel.includes(f.id), u)).join('') || '<p class="mute">Nessuna grafica. Premi “Aggiorna da Drive” nella scheda Grafiche.</p>';
    $('#gs-n').textContent = sel.length;
    $$('[data-g]', $('#gs-griglia')).forEach(b => b.onclick = () => { const i = sel.indexOf(b.dataset.g); i < 0 ? sel.push(b.dataset.g) : sel.splice(i, 1); disegna(); });
  };
  ['gf-q', 'gf-t', 'gf-u', 'gf-c'].forEach(i => $('#' + i).oninput = disegna); disegna();
  const torna = s => { chiudi(); fatto(s); };
  $('#gs-ok').onclick = () => torna(sel); $('#gs-annulla').onclick = () => torna(iniziali);
}

VISTE.grafiche = async el => {
  el.innerHTML = `${intesta('Grafiche', `${S.grafiche.length} file${S.graficheAgg ? ' · aggiornate il ' + esc(new Date(S.graficheAgg).toLocaleString('it-IT', {dateStyle: 'short', timeStyle: 'short'})) : ''}`, '<button class="btn" id="gf-agg">Aggiorna da Drive</button>')}
    <p class="piccolo-t" style="margin-top:-12px">Le grafiche nuove caricate su Drive compaiono da sole entro qualche ora. Tocca una grafica per programmarla.</p>
    ${controlliGrafiche()}<div class="griglia" id="gf-griglia"></div>`;
  const u = usati();
  const disegna = () => {
    const lista = filtroGrafiche($('#gf-q').value, $('#gf-t').value, $('#gf-u').value, $('#gf-c').value);
    $('#gf-griglia').innerHTML = lista.slice(0, 400).map(f => cardGrafica(f, false, u)).join('') || '<p class="mute">Nessuna grafica trovata.</p>';
    $$('[data-g]', $('#gf-griglia')).forEach(b => b.onclick = () => {
      const f = S.grafiche.find(x => x.id === b.dataset.g);
      const tipo = f.tipo === 'video' ? 'reel' : /stor/i.test(f.nome + f.percorso) ? 'storia' : 'post';
      editor(null, {tipo, file: [f.id]});
    });
  };
  ['gf-q', 'gf-t', 'gf-u', 'gf-c'].forEach(i => $('#' + i).oninput = disegna); disegna();
  $('#gf-agg').onclick = async e => { e.target.disabled = true; try { await avvia('drive'); avviso('Avviato: tra 1-3 minuti ricarica la pagina'); } catch (x) { avviso(x.message, true); } };
};

// ------------------------------------------------------------------ chiave Meta (controllo dal browser)
const PERMESSI = ['instagram_basic', 'instagram_content_publish', 'pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'business_management'];
const PERMESSI_EXTRA = ['instagram_manage_insights', 'ads_read'];  // servono solo per leggere i follower dei progetti
/* Interroga direttamente Meta con la chiave incollata: quali Pagine e Instagram vede e con quali permessi.
   Ritorna {pagine:[{id,nome,ig,igId}], mancanti:[...]} oppure {nonVerificabile:true} se il browser non raggiunge Meta. */
async function controllaChiaveMeta(token) {
  const g = async (path, q = '') => {
    const r = await fetch(`https://graph.facebook.com/v25.0/${path}?${q}${q ? '&' : ''}access_token=${encodeURIComponent(token)}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) {
      const er = j.error || {};
      throw new Error(er.code === 190 ? 'Chiave non valida, scaduta o copiata male. Generane una nuova e incollala tutta.' : (er.message || `errore ${r.status}`));
    }
    return j;
  };
  let acc;
  try { acc = await g('me/accounts', 'fields=id,name,instagram_business_account{id,username}&limit=100'); }
  catch (e) { if (e.name === 'TypeError') return {nonVerificabile: true}; throw e; }
  let mancanti = null;
  try {
    const p = await g('me/permissions');
    const dati = new Set((p.data || []).filter(x => x.status === 'granted').map(x => x.permission));
    mancanti = PERMESSI.filter(x => !dati.has(x));
    var extra = PERMESSI_EXTRA.filter(x => !dati.has(x));
  } catch {}
  return {extra, pagine: (acc.data || []).map(p => ({id: p.id, nome: p.name, ig: p.instagram_business_account?.username || '', igId: p.instagram_business_account?.id || ''})), mancanti};
}
const giaGestita = pageId => S.pagine.find(p => p.slug !== S.slug && (String(p.dati.page_id || '') === String(pageId)));
function sceltaPagine(pagine, scelta, nome = 'pg') {
  return `<div class="scelta-pagina">${pagine.map(p => {
    const altra = S.pagine.find(x => String(x.dati.page_id || '') === p.id);
    return `<label><input type="radio" name="${nome}" value="${esc(p.id)}" ${!p.ig ? 'disabled' : ''} ${p.id === scelta ? 'checked' : ''}>
      <span><b>${esc(p.nome)}</b><small>${p.ig ? 'Instagram @' + esc(p.ig) : 'Instagram non collegato a questa Pagina'}${altra ? ' · già usata da ' + esc(altra.dati.nome || altra.slug) : ''}</small></span></label>`;
  }).join('')}</div>`;
}
function esitoChiave(r) {
  if (r.nonVerificabile) return '<p class="nota warn">Non riesco a controllare la chiave da questo browser. Nessun problema: la controlla il motore subito dopo.</p>';
  let h = '';
  if (!r.pagine.length) h += '<p class="nota ko">La chiave è valida ma non vede nessuna Pagina. In Business Suite → Utenti di sistema → Assegna risorse, dai all\'utente di sistema la Pagina e l\'Instagram con controllo completo, poi genera una nuova chiave.</p>';
  else if (!r.pagine.some(p => p.ig)) h += '<p class="nota ko">Nessuna delle Pagine viste ha un Instagram collegato. Collega l\'Instagram alla Pagina (Pagina → Impostazioni → Account collegati) e riprova.</p>';
  if (r.mancanti?.length) h += `<p class="nota ko">Mancano dei permessi: ${r.mancanti.map(x => `<code>${x}</code>`).join(' ')}. Rigenera la chiave spuntandoli tutti.</p>`;
  if (r.extra?.length && !r.mancanti?.length) h += `<p class="nota warn">Facoltativi: ${r.extra.map(x => `<code>${x}</code>`).join(' ')} servono solo per leggere i follower dei profili nei Progetti.</p>`;
  return h;
}

// ------------------------------------------------------------------ accesso con nome utente e password
/* La chiave GitHub viene cifrata (AES-GCM) con una chiave ricavata da nome utente e password (PBKDF2, 600.000 giri)
   e salvata in accesso.json nel repository pubblico della dashboard: senza password è illeggibile. */
const ITER = 600000;
const bytesB64 = b => { let s = ''; new Uint8Array(b).forEach(x => s += String.fromCharCode(x)); return btoa(s); };
const b64Bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function chiaveAccesso(utente, password, sale, iter) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  const u = enc.encode(utente.trim().toLowerCase());
  const s = new Uint8Array(sale.length + u.length); s.set(sale); s.set(u, sale.length);
  return crypto.subtle.deriveKey({name: 'PBKDF2', salt: s, iterations: iter, hash: 'SHA-256'}, base, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
}
async function cifraAccesso(utente, password, dati) {
  const sale = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await chiaveAccesso(utente, password, sale, ITER);
  const ct = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, k, new TextEncoder().encode(JSON.stringify(dati)));
  return {v: 1, iter: ITER, sale: bytesB64(sale), iv: bytesB64(iv), dati: bytesB64(ct)};
}
async function decifraAccesso(a, utente, password) {
  const k = await chiaveAccesso(utente, password, b64Bytes(a.sale), a.iter || ITER);
  try { return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: b64Bytes(a.iv)}, k, b64Bytes(a.dati)))); }
  catch { throw new Error('Nome utente o password sbagliati'); }
}
async function leggiAccesso() {
  try { const r = await fetch(`accesso.json?t=${Date.now()}`, {cache: 'no-store'}); return r.ok ? await r.json() : null; } catch { return null; }
}
const repoDashboard = () => `${S.repo.split('/')[0]}/social-dashboard`;
async function salvaAccesso(utente, password) {
  const a = await cifraAccesso(utente, password, {token: S.token, repo: S.repo});
  const repo = repoDashboard();
  let sha;
  try { sha = (await gh('/contents/accesso.json?ref=main', {repo})).sha; } catch (e) { if (e.status !== 404) throw e; }
  try {
    await gh('/contents/accesso.json', {repo, method: 'PUT', body: JSON.stringify({message: 'Accesso dashboard aggiornato', content: b64enc(JSON.stringify(a) + '\n'), sha, branch: 'main'})});
  } catch (e) {
    if ([403, 404].includes(e.status)) {
      const x = new Error('NO_ACCESSO'); x.repo = repo; throw x;
    }
    throw e;
  }
}
function cardAccesso() {
  return `<div class="card" id="card-accesso">
    <div class="card-testa"><h3>Accesso alla dashboard</h3><span class="badge ${S.accesso ? 'ok' : 'warn'}">${S.accesso ? 'Password impostata' : 'Da impostare'}</span></div>
    <p class="piccolo-t">Vale per tutta la dashboard: da qualsiasi telefono o computer entri con nome utente e password. Scegli una password lunga che usi solo qui (almeno 12 caratteri).</p>
    <label>Nome utente<input id="ac-utente" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
    <label>Nuova password<input id="ac-pw" type="password" autocomplete="new-password"></label>
    <label>Ripeti la password<input id="ac-pw2" type="password" autocomplete="new-password"></label>
    <div id="ac-esito"></div>
    <div class="riga-btn"><button class="btn primario" type="button" id="ac-salva">${S.accesso ? 'Cambia accesso' : 'Imposta accesso'}</button></div>
  </div>`;
}
function collegaAccesso() {
  $('#ac-salva').onclick = async e => {
    const u = $('#ac-utente').value.trim(), p = $('#ac-pw').value, esito = $('#ac-esito');
    const ko = m => esito.innerHTML = `<p class="nota ko">${m}</p>`;
    if (u.length < 3) return ko('Il nome utente deve avere almeno 3 caratteri');
    if (p.length < 12) return ko('La password deve avere almeno 12 caratteri');
    if (p !== $('#ac-pw2').value) return ko('Le due password non coincidono');
    if (p.toLowerCase().includes(u.toLowerCase())) return ko('La password non deve contenere il nome utente');
    e.target.disabled = true; esito.innerHTML = '<p class="piccolo-t"><span class="gira"></span> Cifro e salvo…</p>';
    try {
      await salvaAccesso(u, p);
      S.accesso = true; $('#ac-pw').value = $('#ac-pw2').value = '';
      esito.innerHTML = '<p class="nota ok">Fatto. Tra 1-2 minuti (il tempo che GitHub aggiorni la pagina) potrai entrare con nome utente e password da qualsiasi dispositivo.</p>';
    } catch (x) {
      if (x.message === 'NO_ACCESSO') ko(`La chiave GitHub con cui sei entrato non può scrivere su <b>${esc(x.repo)}</b>. Apri <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener">github.com/settings/personal-access-tokens</a> → <b>dashboard-social</b> → <b>Edit</b> → Repository access → aggiungi <b>social-dashboard</b> → <b>Update</b>. Poi riprova qui.`);
      else ko('Non riuscito: ' + esc(x.message));
    }
    e.target.disabled = false;
  };
}

// ------------------------------------------------------------------ impostazioni
VISTE.impostazioni = async el => {
  const pp = percorsi(S.pagine.find(p => p.slug === S.slug));
  const cfgF = await leggiFile(pp.config); const cfg = cfgF.testo ? jsyaml.load(cfgF.testo) || {} : {};
  const n = cfg.notifiche || {};
  const segreti = await elencoSegreti();
  const tok = S.acc.token_secret || `META_TOKEN_${S.slug.toUpperCase().replace(/-/g, '_')}`;
  const salvato = segreti.includes(tok), google = segreti.includes('GOOGLE_SERVICE_ACCOUNT');
  el.innerHTML = `${intesta('Impostazioni', esc(S.acc.nome || S.slug))}
    <div class="griglia2">
      <form class="card" id="im-form">
        <h3>Pagina</h3>
        <label>Nome<input id="im-nome" value="${esc(S.acc.nome || '')}" required></label>
        <label>Cartella Drive delle grafiche<input id="im-drive" value="${esc(S.acc.drive_cartella || '')}" placeholder="link della cartella o ID"></label>
        <p class="aiuto-campo">Condividila come Visualizzatore con <span class="codice">${esc(S.motore.drive_email || "l'account di servizio Google")}</span></p>
        <label>ID Pagina Facebook<input id="im-page" value="${esc(S.acc.page_id || '')}" placeholder="si compila da solo quando salvi la chiave"></label>
        <h3 style="margin-top:26px">Notifiche sul telefono (app ntfy)</h3>
        <label>Canale<input id="im-ntfy" value="${esc(n.canale || '')}" placeholder="es. ${esc(S.slug)}-${casuale(4)}"></label>
        <label class="check" style="margin-top:12px"><input type="checkbox" id="im-storie" ${n.storie_pubblicate !== false ? 'checked' : ''}> Avvisami appena esce una storia, per aggiungere link o musica</label>
        <div class="riga-btn"><button class="btn primario" type="submit">Salva</button></div>
      </form>
      <div class="colonna">
        ${cardTikTok(segreti)}
        <div class="card">
          <div class="card-testa"><h3>Chiave Meta</h3><span class="badge ${salvato ? 'ok' : 'ko'}">${salvato ? 'Salvata' : 'Mancante'}</span></div>
          <p class="piccolo-t">Viene cifrata nel browser e salvata su GitHub: nessuno può più rileggerla. Per cambiarla incollane una nuova.</p>
          <label>Nuova chiave<input id="im-token" type="password" autocomplete="off" placeholder="EAA…"></label>
          <div id="im-esito"></div>
          <div class="riga-btn"><button class="btn" id="im-salva-token" type="button">Controlla e salva</button></div>
        </div>
        <div class="card">
          <div class="card-testa"><h3>Account Google</h3><span class="badge ${google ? 'ok' : 'ko'}">${google ? 'Salvato' : 'Mancante'}</span></div>
          <p class="piccolo-t">Comune a tutte le pagine: legge le cartelle Drive. Sostituiscilo solo se cambi account di servizio.</p>
          <label>File JSON dell'account di servizio<textarea id="im-google" placeholder="Incolla qui tutto il contenuto del file .json" style="min-height:80px"></textarea></label>
          <div class="riga-btn"><button class="btn" id="im-salva-google" type="button">Sostituisci</button></div>
        </div>
        ${cardAccesso()}
      </div>
    </div>`;
  collegaAccesso();
  collegaTikTok(el);
  $('#im-form').onsubmit = async e => {
    e.preventDefault(); const b = $('button[type=submit]', e.target); b.disabled = true;
    try {
      await salvaAccount({...S.acc, nome: $('#im-nome').value.trim(), drive_cartella: idDrive($('#im-drive').value) || '', page_id: $('#im-page').value.trim()}, `Dashboard: impostazioni ${S.slug}`);
      const nuovo = {...cfg, notifiche: {...n, server: n.server || 'https://ntfy.sh', canale: $('#im-ntfy').value.trim(), storie_pubblicate: $('#im-storie').checked, minuti_modifica: n.minuti_modifica || 15}};
      await scriviFile(pp.config, '# Impostazioni della pagina (modificabili dalla dashboard)\n' + jsyaml.dump(nuovo, {lineWidth: -1}), cfgF.sha, `Dashboard: notifiche ${S.slug}`);
      avviso('Impostazioni salvate'); await ricarica();
    } catch (x) { avviso('Non riuscito: ' + x.message, true); }
    b.disabled = false;
  };
  $('#im-salva-token').onclick = async e => {
    const v = $('#im-token').value.trim(); if (!v) return avviso('Incolla la chiave', true);
    e.target.disabled = true; const esito = $('#im-esito');
    try {
      esito.innerHTML = '<p class="piccolo-t"><span class="gira"></span> Controllo la chiave con Meta…</p>';
      const r = await controllaChiaveMeta(v);
      esito.innerHTML = esitoChiave(r);
      let pageId = S.acc.page_id || '';
      if (!r.nonVerificabile) {
        const valide = r.pagine.filter(p => p.ig);
        if (!valide.length || r.mancanti?.length) { e.target.disabled = false; return; }
        if (!valide.some(p => p.id === pageId)) {
          if (valide.length === 1) pageId = valide[0].id;
          else {
            esito.innerHTML += `<p class="piccolo-t" style="margin-top:12px">La chiave vede più Pagine: scegli quella di ${esc(S.acc.nome || S.slug)}.</p>${sceltaPagine(r.pagine, '', 'im-pg')}`;
            await new Promise(ok => $$('input[name=im-pg]', esito).forEach(i => i.onchange = ok));
            pageId = $('input[name=im-pg]:checked', esito).value;
          }
        }
      }
      await salvaSegreto(tok, v);
      if (!S.acc.token_secret || pageId !== (S.acc.page_id || '')) await salvaAccount({...S.acc, token_secret: tok, page_id: pageId}, `Dashboard: chiave ${S.slug}`);
      $('#im-token').value = '';
      avviso('Chiave salvata');
      esito.innerHTML = '<p class="nota ok">Chiave salvata. Faccio una verifica completa…</p><div id="im-vf"></div>';
      await verificaPagina(S.slug, $('#im-vf'));
    } catch (x) { esito.innerHTML = `<p class="nota ko">${esc(x.message)}</p>`; }
    e.target.disabled = false;
  };
  $('#im-salva-google').onclick = async e => {
    const v = $('#im-google').value.trim(); try { JSON.parse(v); } catch { return avviso('Non è un file JSON valido', true); }
    if (!await conferma('Sostituire l\'account Google?', 'Vale per tutte le pagine. Le cartelle Drive vanno condivise con il nuovo indirizzo.')) return;
    e.target.disabled = true;
    try { await salvaSegreto('GOOGLE_SERVICE_ACCOUNT', v); const em = JSON.parse(v).client_email; if (em) await salvaMotore({...S.motore, drive_email: em}); $('#im-google').value = ''; avviso('Account Google salvato'); }
    catch (x) { avviso('Non riuscito: ' + x.message, true); }
    e.target.disabled = false;
  };
};
async function salvaAccount(dati, msg) {
  const testo = '# Pagina gestita dal motore. Si modifica dalla dashboard (scheda Impostazioni).\n' + jsyaml.dump(dati, {lineWidth: -1});
  S.accSha = await scriviFile(`account/${S.slug}/account.yaml`, testo, S.accSha, msg);
  S.acc = dati; const p = S.pagine.find(x => x.slug === S.slug); p.dati = dati; p.sha = S.accSha;
  riempiSelettore();
}
async function salvaMotore(dati) {
  const f = await leggiFile('motore.yaml');
  await scriviFile('motore.yaml', '# Impostazioni comuni a tutte le pagine\n' + jsyaml.dump(dati, {lineWidth: -1}), f.sha, 'Dashboard: impostazioni motore');
  S.motore = dati;
}
function copiabile(testo) {
  return `<div class="copia"><span class="codice">${esc(testo)}</span><button class="btn piccolo" type="button" data-copia="${esc(testo)}">Copia</button></div>`;
}
function collegaCopia(el) {
  $$('[data-copia]', el).forEach(b => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copia); b.textContent = 'Copiato'; setTimeout(() => b.textContent = 'Copia', 1500); }
    catch { avviso('Copia non riuscita: selezionalo a mano', true); }
  });
}

// ------------------------------------------------------------------ TikTok
const TT_SCOPE = 'user.info.basic,video.upload,video.publish';
const REDIRECT = () => location.origin + location.pathname.replace(/index\.html$/, '');
function cardTikTok(segreti) {
  const app = segreti.includes('TIKTOK_APP') && S.motore.tiktok_client_key;
  const t = S.tiktok;
  const modalita = S.acc.tiktok_modalita === 'diretta' ? 'diretta' : 'bozza';
  if (!app) return `<div class="card" id="card-tt">
    <div class="card-testa"><h3>TikTok</h3><span class="badge">Non collegato</span></div>
    <p class="piccolo-t">Prima collega la tua app di TikTok for Developers (una volta sola, vale per tutte le pagine). I passi sono nella <a href="#" data-vai="guida">Guida</a>, sezione TikTok.</p>
    <label>Indirizzo di reindirizzamento da registrare nell'app TikTok</label>${copiabile(REDIRECT())}
    <label>Client key<input id="tt-ck" autocomplete="off"></label>
    <label>Client secret<input id="tt-cs" type="password" autocomplete="off"></label>
    <div class="riga-btn"><button class="btn primario" type="button" id="tt-app">Salva app TikTok</button></div>
  </div>`;
  return `<div class="card" id="card-tt">
    <div class="card-testa"><h3>TikTok</h3>${t?.collegato ? `<span class="badge ok">${esc(t.username ? '@' + t.username : t.nome || 'Collegato')}</span>` : t?.errore ? '<span class="badge ko">Errore</span>' : '<span class="badge">Profilo da collegare</span>'}</div>
    ${t?.errore && !t.collegato ? `<p class="nota ko">${esc(t.errore)}</p>` : ''}
    <p class="piccolo-t">Nel calendario spunta “TikTok” sui contenuti di tipo Reel.</p>
    <label>Modalità<select id="tt-modo">
      <option value="bozza" ${modalita === 'bozza' ? 'selected' : ''}>Bozza: arriva nella posta di TikTok, la pubblichi tu</option>
      <option value="diretta" ${modalita === 'diretta' ? 'selected' : ''}>Diretta: pubblica da solo (dopo l'approvazione di TikTok)</option></select></label>
    <p class="aiuto-campo">Finché TikTok non approva la tua app, usa Bozza: all'orario scelto il video arriva tra le bozze di TikTok e ti arriva la notifica con il testo da incollare.</p>
    <div class="riga-btn"><button class="btn ${t?.collegato ? '' : 'primario'}" type="button" id="tt-collega">${t?.collegato ? 'Ricollega profilo' : 'Collega profilo TikTok'}</button>
      ${t?.collegato || t?.errore ? '<button class="btn pericolo piccolo" type="button" id="tt-scollega">Scollega TikTok</button>' : ''}
      <button class="btn fantasma piccolo" type="button" id="tt-app-cambia">Cambia app</button></div>
  </div>`;
}
async function scollegaTikTok() {
  if (!await conferma('Scollegare TikTok da questa pagina?', 'Il bot smette di mandare video a quel profilo TikTok e dal calendario viene tolta la spunta TikTok. Il profilo TikTok non viene toccato.')) return;
  try {
    for (const f of ['tiktok.token', 'tiktok.json']) {
      const r = await leggiFile(`account/${S.slug}/${f}`).catch(() => ({sha: null}));
      if (r.sha) await gh(`/contents/account/${S.slug}/${f}`, {method: 'DELETE', body: JSON.stringify({message: `Dashboard: scollega TikTok da ${S.slug}`, sha: r.sha, branch: 'main'})});
    }
    const pp = percorsi(S.pagine.find(x => x.slug === S.slug)), cal = await leggiFile(pp.calendario);
    if (cal.testo && /tiktok/.test(cal.testo)) {
      const d = jsyaml.load(cal.testo) || {}; let n = 0;
      (d.contenuti || []).forEach(v => { if ((v.piattaforme || []).includes('tiktok')) { v.piattaforme = v.piattaforme.filter(x => x !== 'tiktok'); n++; } });
      if (n) await scriviFile(pp.calendario, jsyaml.dump(d, {lineWidth: -1}), cal.sha, `Dashboard: tolto TikTok da ${n} contenuti`);
    }
    if (S.acc.tiktok_modalita) { const {tiktok_modalita, ...resto} = S.acc; await salvaAccount(resto, `Dashboard: scollega TikTok da ${S.slug}`); }
    S.tiktok = null; avviso('TikTok scollegato'); ricarica();
  } catch (x) { avviso('Non riuscito: ' + x.message, true); }
}
function collegaTikTok(el) {
  $$('[data-vai]', el).forEach(a => a.onclick = e => { e.preventDefault(); vai(a.dataset.vai); });
  collegaCopia(el);
  const salvaApp = async e => {
    const ck = $('#tt-ck').value.trim(), cs = $('#tt-cs').value.trim();
    if (!ck || !cs) return avviso('Incolla client key e client secret', true);
    e.target.disabled = true;
    try {
      await salvaSegreto('TIKTOK_APP', JSON.stringify({client_key: ck, client_secret: cs}));
      if (!(await elencoSegreti()).includes('TIKTOK_CHIAVE')) await salvaSegreto('TIKTOK_CHIAVE', casuale(32));
      await salvaMotore({...S.motore, tiktok_client_key: ck});
      avviso('App TikTok salvata'); mostra();
    } catch (x) { avviso('Non riuscito: ' + x.message, true); e.target.disabled = false; }
  };
  $('#tt-app')?.addEventListener('click', salvaApp);
  $('#tt-app-cambia')?.addEventListener('click', async () => {
    if (!await conferma('Cambiare l\'app TikTok?', 'Dovrai poi ricollegare i profili TikTok delle pagine.')) return;
    await salvaMotore({...S.motore, tiktok_client_key: ''}); mostra();
  });
  $('#tt-modo')?.addEventListener('change', async e => {
    try { await salvaAccount({...S.acc, tiktok_modalita: e.target.value}, `Dashboard: TikTok ${e.target.value} per ${S.slug}`); avviso('Modalità TikTok salvata'); }
    catch (x) { avviso('Non riuscito: ' + x.message, true); }
  });
  $('#tt-scollega')?.addEventListener('click', scollegaTikTok);
  $('#tt-collega')?.addEventListener('click', () => {
    const stato = `${casuale(12)}.${S.slug}`;
    try { sessionStorage.setItem('sm-tt-stato', stato); } catch {}
    const q = new URLSearchParams({client_key: S.motore.tiktok_client_key, scope: TT_SCOPE, response_type: 'code', redirect_uri: REDIRECT(), state: stato});
    location.href = `https://www.tiktok.com/v2/auth/authorize/?${q}`;
  });
}
/* Ritorno da TikTok: ?code=…&state=… nell'indirizzo. Il codice dura poco: lo passiamo subito al motore. */
function prendiRitornoTikTok() {
  const q = new URLSearchParams(location.search);
  if (!q.get('state') || !(q.get('code') || q.get('error'))) return;
  try { sessionStorage.setItem('sm-tt-ritorno', JSON.stringify({code: q.get('code'), state: q.get('state'), errore: q.get('error_description') || q.get('error')})); } catch {}
  history.replaceState(null, '', location.pathname + location.hash);
}
async function completaTikTok() {
  let r = null, atteso = null;
  try { r = JSON.parse(sessionStorage.getItem('sm-tt-ritorno') || 'null'); atteso = sessionStorage.getItem('sm-tt-stato'); sessionStorage.removeItem('sm-tt-ritorno'); } catch {}
  if (!r) return;
  if (!atteso || r.state !== atteso) { avviso('Risposta di TikTok non riconosciuta: riprova da Impostazioni → TikTok', true); return; }
  const slug = r.state.split('.').slice(1).join('.');
  if (r.errore || !r.code) { apri(`<h2>TikTok non collegato</h2><p class="nota ko">${esc(r.errore || 'accesso annullato')}</p><div class="riga-btn"><button class="btn" data-chiudi>Chiudi</button></div>`); return; }
  if (S.slug !== slug && S.pagine.some(p => p.slug === slug)) { await caricaPagina(slug); riempiSelettore(); }
  apri(`<h2>Collego TikTok…</h2><ul class="controlli"><li class="attesa"><span class="esito"><span class="gira"></span></span><div><b>Il motore sta collegando il profilo</b><div>Di solito meno di un minuto.</div></div></li></ul>`);
  const inizio = new Date(Date.now() - 60e3);
  try { await avvia('tiktok', {pagina: slug, codice: r.code, redirect: REDIRECT()}); }
  catch (x) { apri(`<h2>TikTok non collegato</h2><p class="nota ko">${esc(x.message)}</p><div class="riga-btn"><button class="btn" data-chiudi>Chiudi</button></div>`); return; }
  for (let i = 0; i < 30; i++) {
    await new Promise(z => setTimeout(z, 6000));
    const f = await leggiFile(`account/${slug}/tiktok.json`).catch(() => ({testo: null}));
    const t = f.testo ? JSON.parse(f.testo) : null;
    if (t && new Date(t.quando) >= inizio) {
      if (slug === S.slug) S.tiktok = t;
      apri(t.collegato
        ? `<h2>TikTok collegato ✓</h2><p class="nota ok">Profilo ${esc(t.username ? '@' + t.username : t.nome || '')} collegato a ${esc((S.pagine.find(p => p.slug === slug) || {}).dati?.nome || slug)}.</p><p class="mute">Ora nel calendario spunta “TikTok” sui Reel.</p><div class="riga-btn"><button class="btn primario" data-chiudi>Ok</button></div>`
        : `<h2>TikTok non collegato</h2><p class="nota ko">${esc(t.errore || 'errore sconosciuto')}</p><p class="mute">Se dice che il codice è scaduto, premi di nuovo “Collega profilo TikTok”: il codice di TikTok dura pochi minuti.</p><div class="riga-btn"><button class="btn" data-chiudi>Chiudi</button></div>`);
      if (S.vista === 'impostazioni') mostra();
      return;
    }
  }
  apri(`<h2>Ancora in corso</h2><p class="nota warn">Il motore è occupato. Controlla tra qualche minuto in Impostazioni → TikTok.</p><div class="riga-btn"><button class="btn" data-chiudi>Chiudi</button></div>`);
}

// ------------------------------------------------------------------ nuova pagina (procedura guidata)
VISTE.nuova = async el => {
  const W = {chiave: null, pageId: '', canale: `pagina-${casuale(5)}`};
  const email = S.motore.drive_email || "l'account di servizio Google";
  el.innerHTML = `<div class="procedura">
    ${intesta('Nuova pagina social', 'Stesse funzioni di ' + esc((S.pagine[0] || {}).dati?.nome || 'Riviera Xperience') + ': post, caroselli, reel, storie e notifiche, dal suo calendario e dalla sua cartella Drive.')}
    <p class="nota">Prima di iniziare servono un Instagram professionale collegato a una Pagina Facebook e una chiave Meta. Se non li hai ancora, segui la <a href="#" id="nv-guida">Guida</a> (passi 1-3).</p>
    <form id="nv-form">
      <div class="passo" id="p1"><span class="num">1</span><div>
        <h3>Nome</h3><p>Come la vuoi chiamare nella dashboard.</p>
        <label>Nome della pagina<input id="nv-nome" required placeholder="es. Event Dimension" autocomplete="off"></label>
        <p class="aiuto-campo">Nome tecnico: <span class="codice" id="nv-slug-v">—</span></p>
      </div></div>
      <div class="passo" id="p2"><span class="num">2</span><div>
        <h3>Chiave Meta</h3><p>La chiave dell'utente di sistema in Business Suite, con la Pagina e l'Instagram assegnati. La controllo subito con Meta.</p>
        <label>Chiave<input id="nv-token" type="password" autocomplete="off" placeholder="EAA…" required></label>
        <div class="riga-btn" style="margin-top:10px"><button class="btn" type="button" id="nv-controlla">Controlla chiave</button></div>
        <div id="nv-esito"></div>
      </div></div>
      <div class="passo" id="p3"><span class="num">3</span><div>
        <h3>Cartella Drive</h3><p>La cartella con le grafiche della pagina (anche con sottocartelle). Condividila come <b>Visualizzatore</b> con questo indirizzo:</p>
        ${copiabile(email)}
        <label>Link della cartella<input id="nv-drive" required placeholder="https://drive.google.com/drive/folders/…"></label>
      </div></div>
      <div class="passo" id="p4"><span class="num">4</span><div>
        <h3>Notifiche sul telefono</h3><p>Nell'app <b>ntfy</b> premi + e iscriviti a questo canale: ti avvisa quando esce una storia (per aggiungere link o musica) e se qualcosa va storto.</p>
        ${copiabile(W.canale)}
      </div></div>
      <div class="passo" id="p5"><span class="num">5</span><div>
        <h3>Crea e verifica</h3><p>Salvo la chiave cifrata, creo calendario e impostazioni e il motore controlla tutto: Meta, Drive, notifiche. Ti arriverà anche una notifica di prova.</p>
        <label class="check"><input type="checkbox" id="nv-attiva" checked> Accendi la pubblicazione della pagina se i controlli sono tutti ok</label>
        <p id="nv-err" class="nota ko" hidden></p>
        <div class="riga-btn"><button class="btn primario" type="submit" id="nv-crea">Crea pagina</button></div>
      </div></div>
    </form>
    <div id="nv-avanzamento" hidden></div></div>`;
  collegaCopia(el);
  $('#nv-guida').onclick = e => { e.preventDefault(); vai('guida'); };
  const slug = () => slugify($('#nv-nome').value);
  $('#nv-nome').oninput = () => { $('#nv-slug-v').textContent = slug() || '—'; $('#p1').classList.toggle('fatto', !!slug()); };
  $('#nv-token').oninput = () => { W.chiave = null; W.pageId = ''; $('#nv-esito').innerHTML = ''; $('#p2').classList.remove('fatto'); };
  $('#nv-drive').oninput = e => $('#p3').classList.toggle('fatto', !!idDrive(e.target.value));
  const controlla = async () => {
    const t = $('#nv-token').value.trim(); if (!t) { avviso('Incolla la chiave', true); return false; }
    const b = $('#nv-controlla'); b.disabled = true;
    $('#nv-esito').innerHTML = '<p class="piccolo-t" style="margin-top:12px"><span class="gira"></span> Controllo con Meta…</p>';
    try {
      const r = await controllaChiaveMeta(t); W.chiave = r;
      let h = esitoChiave(r);
      if (!r.nonVerificabile) {
        const valide = r.pagine.filter(p => p.ig && !S.pagine.some(x => String(x.dati.page_id || '') === p.id));
        if (valide.length === 1 && !W.pageId) W.pageId = valide[0].id;
        if (r.pagine.length) h += `<p class="piccolo-t" style="margin:14px 0 0">${r.pagine.length > 1 ? 'La chiave vede più Pagine: scegli quella da collegare.' : 'Pagina trovata:'}</p>${sceltaPagine(r.pagine, W.pageId, 'nv-pg')}`;
      }
      $('#nv-esito').innerHTML = h;
      $$('input[name=nv-pg]').forEach(i => i.onchange = () => { W.pageId = i.value; aggiornaP2(); });
      aggiornaP2();
      return true;
    } catch (x) { $('#nv-esito').innerHTML = `<p class="nota ko">${esc(x.message)}</p>`; return false; }
    finally { b.disabled = false; }
  };
  const chiaveOk = () => W.chiave && (W.chiave.nonVerificabile || (W.pageId && !W.chiave.mancanti?.length));
  const aggiornaP2 = () => $('#p2').classList.toggle('fatto', !!chiaveOk());
  $('#nv-controlla').onclick = controlla;
  $('#nv-form').onsubmit = async e => {
    e.preventDefault();
    const err = m => { $('#nv-err').textContent = m; $('#nv-err').hidden = false; };
    $('#nv-err').hidden = true;
    const s = slug(), nome = $('#nv-nome').value.trim(), drive = idDrive($('#nv-drive').value), token = $('#nv-token').value.trim();
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(s)) return err('Scegli un nome di almeno 2 lettere o numeri');
    if (S.pagine.some(p => p.slug === s)) return err('Esiste già una pagina con questo nome: scegline un altro');
    if (!W.chiave && !await controlla()) return err('Controlla la chiave Meta al passo 2');
    if (!chiaveOk()) return err(W.chiave.pagine?.some(p => p.ig) && !W.pageId ? 'Scegli la Pagina da collegare al passo 2' : 'Sistema la chiave Meta al passo 2 prima di continuare');
    const doppia = W.pageId && S.pagine.find(p => String(p.dati.page_id || '') === W.pageId);
    if (doppia) return err(`Questa Pagina è già gestita da “${doppia.dati.nome || doppia.slug}”`);
    if (!drive) return err('Incolla il link della cartella Drive al passo 3');
    const attiva = $('#nv-attiva').checked;
    $('#nv-form').hidden = true;
    const av = $('#nv-avanzamento'); av.hidden = false;
    const passi = [['chiave', 'Salvo la chiave cifrata'], ['file', 'Creo calendario e impostazioni'], ['verifica', 'Verifica sul motore']];
    av.innerHTML = `<div class="card"><h3>Creo “${esc(nome)}”</h3><ul class="controlli" id="nv-passi">${passi.map(([k, t]) => `<li class="attesa" data-p="${k}"><span class="esito">·</span><div><b>${t}</b><div></div></div></li>`).join('')}</ul><div id="nv-vf"></div><div id="nv-fine"></div></div>`;
    const segna = (k, stato, testo = '') => { const li = $(`[data-p=${k}]`, av); li.className = stato; $('.esito', li).innerHTML = stato === 'ok' ? '✓' : stato === 'ko' ? '!' : '<span class="gira"></span>'; $(':scope > div > div', li).textContent = testo; };
    const tok = `META_TOKEN_${s.toUpperCase().replace(/-/g, '_')}`;
    try {
      segna('chiave', 'attesa'); await salvaSegreto(tok, token); segna('chiave', 'ok', tok);
      segna('file', 'attesa');
      const acc = {nome, attivo: false, token_secret: tok, page_id: W.pageId || '', drive_cartella: drive};
      const intest = '# Pagina gestita dal motore. Si modifica dalla dashboard (scheda Impostazioni).\n';
      await scriviFile(`account/${s}/config.yaml`, '# Impostazioni della pagina (modificabili dalla dashboard)\n' + jsyaml.dump({notifiche: {server: 'https://ntfy.sh', canale: W.canale, storie_pubblicate: true, minuti_modifica: 15}}, {lineWidth: -1}), null, `Dashboard: notifiche ${s}`);
      await scriviFile(`account/${s}/calendario.yaml`, `# Calendario di ${nome}: si gestisce dalla dashboard (scheda Calendario)\n\nfuso_orario: Europe/Rome\ncontenuti: []\n`, null, `Dashboard: calendario ${s}`);
      await scriviFile(`account/${s}/stato.json`, '{}\n', null, `Dashboard: storico ${s}`);
      await scriviFile(`account/${s}/account.yaml`, intest + jsyaml.dump(acc, {lineWidth: -1}), null, `Dashboard: nuova pagina ${s}`);
      segna('file', 'ok', `account/${s}/`);
      await caricaPagine(); riempiSelettore(); await caricaPagina(s); riempiSelettore();
      segna('verifica', 'attesa', 'Di solito 1-3 minuti. Puoi restare su questa schermata.');
      const ok = await verificaPagina(s, $('#nv-vf'));
      if (ok) {
        segna('verifica', 'ok', 'Tutto collegato');
        if (attiva) await salvaAccount({...S.acc, attivo: true}, `Attiva ${s}`);
        $('#nv-fine').innerHTML = `<p class="nota ok">“${esc(nome)}” è pronta${attiva ? ' e accesa' : ''}. Ora aggiungi i contenuti dal Calendario: usciranno da soli agli orari scelti.</p>
          <div class="riga-btn"><button class="btn primario" id="nv-cal">Vai al calendario</button><button class="btn" id="nv-pan">Panoramica</button></div>`;
      } else {
        segna('verifica', 'ko', ok === null ? 'Risultato non ancora arrivato' : 'Alcuni controlli non sono passati');
        $('#nv-fine').innerHTML = `<p class="nota warn">La pagina è stata creata ma resta <b>spenta</b> finché i controlli non sono ok. Sistema quello che è segnato sopra (di solito: cartella Drive non condivisa o chiave senza la Pagina), poi premi “Verifica ora” nella Panoramica.</p>
          <div class="riga-btn"><button class="btn primario" id="nv-pan">Panoramica</button><button class="btn" id="nv-imp">Impostazioni</button></div>`;
      }
      $('#nv-cal')?.addEventListener('click', () => vai('calendario'));
      $('#nv-pan')?.addEventListener('click', () => vai('panoramica'));
      $('#nv-imp')?.addEventListener('click', () => vai('impostazioni'));
    } catch (x) {
      const li = $('#nv-passi .attesa'); if (li) segna(li.dataset.p, 'ko', x.message);
      $('#nv-fine').innerHTML = `<p class="nota ko">Non riuscito: ${esc(x.message)}</p><div class="riga-btn"><button class="btn" id="nv-riprova">Torna al modulo</button></div>`;
      $('#nv-riprova').onclick = () => { av.hidden = true; $('#nv-form').hidden = false; };
    }
  };
};

// ------------------------------------------------------------------ video per l'editing
const PEZZO = 12 * 1024 * 1024;   // i file vanno su GitHub a pezzi da 12 MB
const STATI_VIDEO = {caricamento: ['warn', 'Caricamento'], in_attesa: ['warn', 'In coda'], fatto: ['ok', 'Su Drive'], errore: ['ko', 'Errore']};
const codiceGoogle = segreto => `// Ponte "Video Claude": carica i video nella cartella "Video Claude" del tuo Google Drive.
// Lo usa la tua dashboard Social Manager. Non condividere questo codice: contiene una chiave segreta.
const SEGRETO = '${segreto}';
const CARTELLA = 'Video Claude';

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.segreto !== SEGRETO) return risposta({errore: 'non autorizzato'});
    const cartella = trovaCartella();
    if (d.azione === 'prova') {
      return risposta({ok: true, cartella: cartella.getId(), url: cartella.getUrl(), utente: Session.getEffectiveUser().getEmail()});
    }
    if (d.azione === 'sessione') {
      const h = {Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': d.tipo || 'video/mp4'};
      if (d.dimensione) h['X-Upload-Content-Length'] = String(d.dimensione);
      const r = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink', {
        method: 'post', contentType: 'application/json; charset=UTF-8', headers: h, muteHttpExceptions: true,
        payload: JSON.stringify({name: d.nome || 'video.mp4', parents: [cartella.getId()], description: d.descrizione || ''})});
      if (r.getResponseCode() !== 200) return risposta({errore: r.getContentText().slice(0, 300)});
      const t = r.getAllHeaders();
      return risposta({ok: true, url: t['Location'] || t['location']});
    }
    return risposta({errore: 'azione sconosciuta'});
  } catch (err) {
    return risposta({errore: String(err)});
  }
}

function doGet() { return risposta({ok: true, servizio: 'Video Claude'}); }

function trovaCartella() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('cartella');
  if (id) { try { const c = DriveApp.getFolderById(id); if (!c.isTrashed()) return c; } catch (e) {} }
  const it = DriveApp.getFoldersByName(CARTELLA);
  const c = it.hasNext() ? it.next() : DriveApp.createFolder(CARTELLA);
  p.setProperty('cartella', c.getId());
  return c;
}

function risposta(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// Premi "Esegui" su questa funzione la prima volta, per dare i permessi.
function autorizza() { Logger.log('Cartella: ' + trovaCartella().getUrl()); UrlFetchApp.fetch('https://www.google.com'); }
`;
const idVideo = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${casuale(2)}`; };
const pesoLeggibile = b => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
async function avviaVideo(modalita = 'elabora') {
  await gh('/actions/workflows/video.yml/dispatches', {method: 'POST', body: JSON.stringify({ref: 'main', inputs: {modalita}})});
}
async function leggiCoda() {
  const el = await gh(`/contents/video/coda?ref=main&t=${Date.now()}`).catch(e => { if (e.status === 404) return []; throw e; });
  const file = el.filter(x => x.name.endsWith('.json')).sort((a, b) => b.name.localeCompare(a.name)).slice(0, 40);
  return (await Promise.all(file.map(async f => { const r = await leggiFile(`video/coda/${f.name}`); return r.testo ? {...JSON.parse(r.testo), _sha: r.sha} : null; }))).filter(Boolean);
}
const aBase64 = blob => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => ko(r.error); r.readAsDataURL(blob); });
async function nelRamoInbox(id, parti) {
  for (let t = 0; ; t++) {
    let testa = null;
    try { testa = (await gh('/git/ref/heads/video-inbox')).object.sha; } catch (e) { if (e.status !== 404) throw e; }
    const base = testa ? (await gh(`/git/commits/${testa}`)).tree.sha : undefined;
    const albero = await gh('/git/trees', {method: 'POST', body: JSON.stringify({base_tree: base, tree: parti.map((s, i) => ({path: `in/${id}/${String(i).padStart(4, '0')}`, mode: '100644', type: 'blob', sha: s}))})});
    const c = await gh('/git/commits', {method: 'POST', body: JSON.stringify({message: `Video ${id}`, tree: albero.sha, parents: testa ? [testa] : []})});
    try {
      if (testa) await gh('/git/refs/heads/video-inbox', {method: 'PATCH', body: JSON.stringify({sha: c.sha})});
      else await gh('/git/refs', {method: 'POST', body: JSON.stringify({ref: 'refs/heads/video-inbox', sha: c.sha})});
      return;
    } catch (e) { if (t >= 4) throw e; await new Promise(r => setTimeout(r, 1500)); }
  }
}
async function caricaVideo(files, nota, formato, avanzamento) {
  const id = idVideo(), path = `video/coda/${id}.json`;
  const totale = files.reduce((a, f) => a + f.size, 0);
  let voce = {id, tipo: 'file', formato, nome: files[0].name, dimensione: totale, nota, stato: 'caricamento', creato: new Date().toISOString(),
    allegati: files.map(f => ({nome: f.name, dimensione: f.size, parti: []}))};
  const sha = await scriviFile(path, JSON.stringify(voce, null, 1) + '\n', null, `Video: carico ${files[0].name}`);
  const tutte = []; let fatto = 0;
  for (const [k, file] of files.entries()) {
    const n = Math.ceil(file.size / PEZZO);
    for (let i = 0; i < n; i++) {
      const dati = await aBase64(file.slice(i * PEZZO, (i + 1) * PEZZO));
      let r;
      for (let t = 0; ; t++) { try { r = await gh('/git/blobs', {method: 'POST', body: JSON.stringify({content: dati, encoding: 'base64'})}); break; } catch (e) { if (t >= 2) throw e; await new Promise(z => setTimeout(z, 2000)); } }
      voce.allegati[k].parti.push(r.sha); tutte.push(r.sha);
      fatto += Math.min(PEZZO, file.size - i * PEZZO); avanzamento(fatto / totale);
    }
  }
  await nelRamoInbox(id, tutte);
  voce = {...voce, stato: 'in_attesa'};
  await scriviFile(path, JSON.stringify(voce, null, 1) + '\n', sha, `Video: ${files[0].name} pronto`);
}
async function salvaVoceVideo(v, msg) {
  const {_sha, ...dati} = v;
  return scriviFile(`video/coda/${v.id}.json`, JSON.stringify(dati, null, 1) + '\n', _sha, msg);
}
const FORMATI_V = {reel: 'Video verticale (Reel / TikTok)', post: 'Post statico', carosello: 'Carosello', storia: 'Storia'};
function richiestaEditing(v) {
  const files = v.files?.length ? v.files : (v.drive_link ? [{nome: v.nome_drive || v.nome, link_pubblico: v.link_pubblico, tipo: /\.(mp4|mov)$/i.test(v.nome_drive || v.nome || '') ? 'video' : 'immagine'}] : []);
  const note = v.nota ? `\nNote: ${v.nota}` : '';
  const conLink = files.filter(f => f.link_pubblico);
  const formato = v.formato || (files.some(f => f.tipo === 'video') ? 'reel' : files.length > 1 ? 'carosello' : 'post');
  const elenco = conLink.map((f, i) => `${conLink.length > 1 ? `${i + 1}) ` : ''}${f.nome}: ${f.link_pubblico}`).join('\n');
  const importa = conLink.length
    ? `1. Importa in Canva ${conLink.length > 1 ? 'questi file' : 'questo file'} dai link pubblici (upload-asset-from-url):\n${elenco}`
    : `1. Prendi da Google Drive, cartella "Video Claude", ${files.length > 1 ? 'i file' : 'il file'} ${files.map(f => `"${f.nome}"`).join(', ')}.`;
  const cosa = {
    reel: `2. Crea un video verticale 9:16 (1080×1920) con il video come base.\n3. Aggiungi sopra le scritte, le emoji e lo stile che usiamo di solito.`,
    post: `2. Crea un post Instagram statico 4:5 (1080×1350), senza video: parti dalla grafica importata e modificala o abbelliscila nel nostro stile (testi, colori, logo).\n3. È un contenuto di un partner con cui lavoriamo: puoi usarlo e modificarlo liberamente.`,
    carosello: `2. Crea un carosello Instagram 4:5 (1080×1350), una pagina per ogni immagine, nello stesso ordine, modificando o abbellendo le grafiche con uno stile coerente su tutte le pagine.\n3. Sono contenuti di un partner con cui lavoriamo: puoi usarli e modificarli liberamente.`,
    storia: files.some(f => f.tipo === 'video')
      ? `2. Crea una storia video 9:16 (1080×1920) con il video come base, con scritte ed emoji nel nostro stile.`
      : `2. Crea una storia statica 9:16 (1080×1920) nel nostro stile, lasciando libera la zona in alto e in basso per gli sticker.`,
  }[formato];
  return `Fammi ${({reel: 'questo video', post: 'questo post', carosello: 'questo carosello', storia: 'questa storia'})[formato]} in Canva, come al solito.
${importa}
${cosa}${note}
4. Quando hai finito dammi il link del design Canva, così lo controllo ed esporto ${formato === 'reel' || (formato === 'storia' && files.some(f => f.tipo === 'video')) ? "l'MP4" : 'le immagini'}.`;
}

VISTE.video = async el => {
  const [ponteF, segreti] = await Promise.all([leggiFile('video/ponte.json'), elencoSegreti()]);
  const ponte = ponteF.testo ? JSON.parse(ponteF.testo) : null;
  const collegato = segreti.includes('VIDEO_PONTE');
  el.innerHTML = `${intesta('Video', collegato ? `<span class="badge ok">Google Drive collegato</span>${ponte?.account ? `<span>${esc(ponte.account)}</span>` : ''}` : '<span class="badge warn">Google Drive da collegare</span>',
      `${ponte?.cartella_url ? `<a class="btn" href="${esc(ponte.cartella_url)}" target="_blank" rel="noopener">Apri cartella Drive</a>` : ''}<button class="btn" id="vd-collega">${collegato ? 'Impostazioni' : 'Collega Google Drive'}</button>`)}
    <p class="piccolo-t" style="margin-top:-12px">I video finiscono nella cartella <b>Video Claude</b> del tuo Google Drive. Poi premi “Copia per Canva” e incolla la richiesta nella tua chat per l'editing: Claude importa video o grafiche in Canva e li rifà come reel, post, carosello o storia.</p>
    ${collegato ? '' : '<p class="nota warn">Prima di tutto collega Google Drive (una volta sola, 3 minuti): premi “Collega Google Drive”.</p>'}
    <div id="vd-avviso"></div>
    <div class="griglia2 pari">
      <div class="card">
        <h3>Carica video, foto o audio</h3>
        <p class="piccolo-t">MP4, MOV, JPG, PNG, MP3… dal telefono o dal computer. Per un carosello scegli più foto insieme.</p>
        <label>File<input type="file" id="vd-file" accept="video/*,image/*,audio/*,.mp4,.mov,.jpg,.jpeg,.png,.webp,.heic,.mp3,.m4a,.wav" multiple></label>
        <label>Cosa vuoi ottenere<select id="vd-formato-f">${Object.entries(FORMATI_V).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
        <label>Note per l'editing (facoltative)<input id="vd-nota-f" placeholder="es. video per i pacchetti Monegros, scritte ironiche"></label>
        <div id="vd-prog"></div>
        <div class="riga-btn"><button class="btn primario" id="vd-carica">Carica</button></div>
      </div>
      <div class="card">
        <h3>Scarica da link</h3>
        <p class="piccolo-t">Reel, post (anche caroselli), storie, TikTok video e foto, YouTube Shorts: incolla il link e finisce su Drive.</p>
        <label>Link<input id="vd-link" inputmode="url" placeholder="https://www.instagram.com/p/…  oppure  https://www.tiktok.com/@…/video/…"></label>
        <label>Cosa vuoi ottenere<select id="vd-formato-l">${Object.entries(FORMATI_V).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
        <label>Note per l'editing (facoltative)<input id="vd-nota-l" placeholder="es. usalo come base, togli la scritta originale"></label>
        <div class="riga-btn"><button class="btn primario" id="vd-scarica">Salva e scarica</button></div>
        <p class="aiuto-campo">Le storie di Instagram e molti post si scaricano solo con i cookie di Instagram (Impostazioni in alto). Usa contenuti tuoi o dei partner con cui lavori.</p>
      </div>
    </div>
    <div class="card" style="margin-top:20px">
      <div class="card-testa"><h3>Coda</h3><button class="btn fantasma piccolo" id="vd-aggiorna">Aggiorna</button></div>
      <div class="lista" id="vd-coda"><div class="vuoto">Carico…</div></div>
    </div>`;
  $('#vd-collega').onclick = () => collegaDrive(collegato);
  const disegna = async () => {
    const box = $('#vd-coda'); if (!box) return;
    let coda; try { coda = await leggiCoda(); } catch (e) { box.innerHTML = `<div class="vuoto errore">${esc(e.message)}</div>`; return; }
    S.codaVideo = coda;
    const av = $('#vd-avviso');
    if (av) av.innerHTML = coda.some(v => v.stato === 'fatto' && v.avviso && !v.link_pubblico)
      ? `<p class="nota warn">Per mandare i video a Canva serve un passaggio una volta sola: nel tuo Google Drive condividi la cartella <b>Video Claude</b> come <b>Editor</b> con <span class="codice">${esc(S.motore.drive_email || "l'account del bot")}</span>. I prossimi video avranno il link per Canva.</p>` : '';
    box.innerHTML = coda.map(v => {
      const [cls, txt] = STATI_VIDEO[v.stato] || ['', v.stato];
      const quando = new Date(v.creato).toLocaleString('it-IT', {day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'});
      return `<div class="voce voce-video" data-v="${esc(v.id)}">
        <div class="mini vuota">${v.formato ? ({reel: 'video', post: 'post', carosello: 'caros.', storia: 'storia'})[v.formato] : v.tipo === 'link' ? 'link' : 'file'}</div>
        <div><div class="tit">${esc(v.nome_drive || v.nome || v.url)}</div>
          <div class="sotto"><span class="badge ${cls}">${txt}</span>${v.files?.length > 1 ? `<span>${v.files.length} file</span>` : ''}<span>${esc(quando)}</span>${v.dimensione ? `<span>${pesoLeggibile(v.dimensione)}</span>` : ''}${v.nota ? `<span title="${esc(v.nota)}">📝 ${esc(v.nota.slice(0, 40))}${v.nota.length > 40 ? '…' : ''}</span>` : ''}</div>
          ${v.errore && v.stato === 'errore' ? `<div class="piccolo-t errore" style="margin-top:4px">${esc(v.errore)}</div>` : ''}</div>
        <div class="azioni">
          ${v.drive_link ? `<a class="btn piccolo" href="${esc(v.drive_link)}" target="_blank" rel="noopener">Apri</a><button class="btn piccolo ${v.link_pubblico ? 'primario' : ''}" data-a="copia" title="${v.link_pubblico ? 'Richiesta per Canva con i link dei file' : 'Manca il link per Canva'}">Copia per Canva</button>` : ''}
          ${v.stato === 'errore' && (v.tipo === 'link' || v.parti?.length) ? '<button class="btn piccolo" data-a="riprova">Riprova</button>' : ''}
          <button class="btn piccolo fantasma" data-a="elimina" title="Toglie dalla coda (il file su Drive resta)">✕</button>
        </div></div>`;
    }).join('') || '<div class="vuoto">Nessun video ancora. Carica un file o incolla un link.</div>';
    $$('[data-v]', box).forEach(r => {
      const v = coda.find(x => x.id === r.dataset.v);
      $('[data-a=copia]', r)?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(richiestaEditing(v)); avviso('Richiesta copiata: incollala nella chat per l\'editing con Canva'); } catch { apri(`<h2>Richiesta per Claude</h2><p class="codice" style="display:block;padding:12px">${esc(richiestaEditing(v))}</p><div class="riga-btn"><button class="btn" data-chiudi>Chiudi</button></div>`); } });
      $('[data-a=riprova]', r)?.addEventListener('click', async e => {
        e.target.disabled = true;
        try { await salvaVoceVideo({...v, stato: 'in_attesa', errore: null}, `Video: riprova ${v.id}`); await avviaVideo(); avviso('Riprovo: pronto tra 1-3 minuti'); disegna(); }
        catch (x) { avviso('Non riuscito: ' + x.message, true); e.target.disabled = false; }
      });
      $('[data-a=elimina]', r)?.addEventListener('click', async () => {
        if (!await conferma('Togliere dalla coda?', 'Il file già su Google Drive resta dov\'è.')) return;
        try { await gh(`/contents/video/coda/${v.id}.json`, {method: 'DELETE', body: JSON.stringify({message: `Video: tolto ${v.id}`, sha: v._sha, branch: 'main'})}); disegna(); }
        catch (x) { avviso('Non riuscito: ' + x.message, true); }
      });
    });
  };
  $('#vd-aggiorna').onclick = disegna;
  $('#vd-link').oninput = e => { const u = e.target.value; const f = /\/stories\//.test(u) ? 'storia' : /instagram\.com\/p\/|\/photo\//.test(u) ? 'post' : /reel|video|shorts|youtu/.test(u) ? 'reel' : null; if (f) $('#vd-formato-l').value = f; };
  $('#vd-file').onchange = e => { const fs = [...e.target.files]; if (!fs.length) return; $('#vd-formato-f').value = fs.some(f => f.type.startsWith('video')) ? 'reel' : fs.length > 1 ? 'carosello' : 'post'; };
  $('#vd-scarica').onclick = async e => {
    const url = $('#vd-link').value.trim();
    if (!/^https?:\/\/\S+\.\S+/.test(url)) return avviso('Incolla un link valido', true);
    if (!collegato) return collegaDrive(false);
    e.target.disabled = true;
    try {
      const id = idVideo();
      await scriviFile(`video/coda/${id}.json`, JSON.stringify({id, tipo: 'link', url, formato: $('#vd-formato-l').value, nota: $('#vd-nota-l').value.trim(), stato: 'in_attesa', creato: new Date().toISOString()}, null, 1) + '\n', null, `Video: scarica ${url}`);
      await avviaVideo();
      $('#vd-link').value = ''; $('#vd-nota-l').value = '';
      avviso('Salvato: tra 1-3 minuti il video è su Drive'); disegna();
    } catch (x) { avviso('Non riuscito: ' + x.message, true); }
    e.target.disabled = false;
  };
  $('#vd-carica').onclick = async e => {
    const files = [...$('#vd-file').files];
    if (!files.length) return avviso('Scegli almeno un file', true);
    if (!collegato) return collegaDrive(false);
    if (files.some(f => !f.size)) return avviso('Uno dei file è vuoto', true);
    e.target.disabled = true; const prog = $('#vd-prog'); const nota = $('#vd-nota-f').value.trim(), formato = $('#vd-formato-f').value;
    try {
      // carosello: tutte le foto in un'unica richiesta; altrimenti una richiesta per file
      const gruppi = formato === 'carosello' ? [files] : files.map(f => [f]);
      for (const [i, g] of gruppi.entries()) {
        const peso = g.reduce((a, f) => a + f.size, 0);
        const riga = pct => prog.innerHTML = `<p class="piccolo-t" style="margin:12px 0 6px">${gruppi.length > 1 ? `${i + 1}/${gruppi.length} · ` : ''}${esc(g.length > 1 ? `${g.length} foto` : g[0].name)} · ${pesoLeggibile(peso)} · ${Math.round(pct * 100)}%</p><div class="barra"><span style="width:${Math.round(pct * 100)}%"></span></div>`;
        riga(0); await caricaVideo(g, nota, formato, riga);
      }
      await avviaVideo();
      prog.innerHTML = '<p class="nota ok">Caricato. Tra 1-3 minuti è nella cartella Video Claude su Drive.</p>';
      $('#vd-file').value = ''; $('#vd-nota-f').value = ''; disegna();
    } catch (x) { prog.innerHTML = `<p class="nota ko">Non riuscito: ${esc(x.message)}. Riprova: se la connessione è lenta, meglio dal Wi-Fi.</p>`; }
    e.target.disabled = false;
  };
  disegna();
  clearInterval(S.timerVideo);
  S.timerVideo = setInterval(() => { if (S.vista !== 'video' || !$('#vd-coda')) return clearInterval(S.timerVideo); if (S.codaVideo?.some(v => ['in_attesa', 'caricamento'].includes(v.stato))) disegna(); }, 15000);
};

function collegaDrive(gia) {
  const segreto = casuale(24);
  apri(`<h2>Collega Google Drive</h2>
    <p class="mute">Una volta sola. Crei un piccolo script sul tuo account Google che lascia al bot caricare i video nella cartella <b>Video Claude</b> del tuo Drive. Meglio farlo dal computer.</p>
    <ol class="passi">
      <li><b>Apri</b> <a href="https://script.google.com/create" target="_blank" rel="noopener">script.google.com/create</a> con il tuo account Google. In alto rinomina il progetto in <b>Video Claude</b>.</li>
      <li><b>Incolla il codice.</b> Cancella tutto quello che c'è nell'editor, poi incolla questo e salva (icona del dischetto):
        <div class="riga-btn" style="margin-top:8px"><button class="btn piccolo" type="button" id="cd-copia">Copia il codice</button></div>
        <textarea readonly id="cd-codice" style="margin-top:8px;min-height:90px;font-family:ui-monospace,monospace;font-size:11px">${esc(codiceGoogle(segreto))}</textarea></li>
      <li><b>Dai i permessi.</b> In alto scegli la funzione <code>autorizza</code> e premi <b>Esegui</b> → Rivedi autorizzazioni → il tuo account → <b>Avanzate</b> → <b>Vai a Video Claude (non sicura)</b> → <b>Consenti</b>. È il tuo script, quindi è normale che Google lo chiami “non verificato”.</li>
      <li><b>Pubblica.</b> In alto a destra <b>Esegui il deployment</b> → Nuovo deployment → ingranaggio → <b>App web</b>. Esegui come: <b>Me</b> · Chi ha accesso: <b>Chiunque</b> → Esegui il deployment → copia l'<b>URL dell'app web</b> (finisce con <code>/exec</code>).</li>
      <li><b>Incolla qui l'URL</b> e premi Collega: controllo subito che funzioni.
        <label>URL dell'app web<input id="cd-url" placeholder="https://script.google.com/macros/s/…/exec"></label></li>
    </ol>
    <div id="cd-esito"></div>
    <div class="riga-btn"><span class="spazio"></span><button class="btn fantasma" data-chiudi>Chiudi</button><button class="btn primario" id="cd-ok">Collega</button></div>
    ${gia ? `<hr style="border:0;border-top:1px solid var(--bordo);margin:24px 0 8px"><h3>Link per Canva</h3>
      <p class="piccolo-t">Canva importa i video solo da un link pubblico. Per crearlo da solo, il bot deve poter gestire la cartella: nel tuo Drive apri <b>Video Claude</b> → Condividi → aggiungi questo indirizzo come <b>Editor</b> (togli “Invia notifica”). Chi non ha il link non vede niente.</p>
      ${copiabile(S.motore.drive_email || '')}
      <hr style="border:0;border-top:1px solid var(--bordo);margin:24px 0 8px"><h3>Cookie di Instagram (facoltativo)</h3>
      <p class="piccolo-t">Se Instagram chiede l'accesso per scaricare un reel, incolla qui il contenuto di un file cookies.txt esportato dal browser con il tuo Instagram aperto (estensione “Get cookies.txt LOCALLY”). Meglio un profilo secondario. Viene salvato cifrato.</p>
      <textarea id="cd-cookie" placeholder="# Netscape HTTP Cookie File …" style="min-height:70px"></textarea>
      <div class="riga-btn"><button class="btn" id="cd-cookie-ok">Salva cookie</button></div>` : ''}`);
  collegaCopia($('#modale-corpo'));
  $('#cd-copia').onclick = async () => { try { await navigator.clipboard.writeText(codiceGoogle(segreto)); avviso('Codice copiato'); } catch { $('#cd-codice').select(); avviso('Selezionato: copialo a mano', true); } };
  $('#cd-cookie-ok')?.addEventListener('click', async e => {
    const v = $('#cd-cookie').value.trim(); if (!v.includes('instagram')) return avviso('Non sembrano cookie di Instagram', true);
    e.target.disabled = true;
    try { await salvaSegreto('INSTAGRAM_COOKIES', v); $('#cd-cookie').value = ''; avviso('Cookie salvati'); } catch (x) { avviso(x.message, true); }
    e.target.disabled = false;
  });
  $('#cd-ok').onclick = async e => {
    const url = $('#cd-url').value.trim(), esito = $('#cd-esito');
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { esito.innerHTML = '<p class="nota ko">L\'URL deve essere quello dell\'app web e finire con /exec.</p>'; return; }
    e.target.disabled = true; esito.innerHTML = '<p class="piccolo-t"><span class="gira"></span> Provo il collegamento…</p>';
    let prova = null;
    try {
      const r = await fetch(url, {method: 'POST', body: JSON.stringify({segreto, azione: 'prova'})});
      prova = await r.json();
    } catch { prova = null; }
    if (prova?.errore) { esito.innerHTML = `<p class="nota ko">Lo script risponde ma: ${esc(prova.errore)}. Controlla di aver incollato il codice nuovo e ripubblicato (Gestisci deployment → modifica → Nuova versione).</p>`; e.target.disabled = false; return; }
    try {
      await salvaSegreto('VIDEO_PONTE', JSON.stringify({url, segreto}));
      if (prova?.ok) {
        const f = await leggiFile('video/ponte.json');
        await scriviFile('video/ponte.json', JSON.stringify({quando: new Date().toISOString(), cartella_id: prova.cartella, cartella_url: prova.url, account: prova.utente}, null, 1) + '\n', f.sha, 'Video: Google Drive collegato');
        esito.innerHTML = `<p class="nota ok">Collegato a ${esc(prova.utente || 'Google Drive')}. La cartella <a href="${esc(prova.url)}" target="_blank" rel="noopener">Video Claude</a> è pronta.</p>`;
      } else {
        await avviaVideo('prova');
        esito.innerHTML = '<p class="nota warn">Salvato. Da questo browser non riesco a provarlo, lo controlla il motore: tra 1-2 minuti ricarica la scheda Video.</p>';
      }
      setTimeout(() => { chiudi(); mostra(); }, prova?.ok ? 2500 : 4000);
    } catch (x) { esito.innerHTML = `<p class="nota ko">Non riuscito: ${esc(x.message)}</p>`; e.target.disabled = false; }
  };
}

// ------------------------------------------------------------------ progetti
const SEMAFORO = {verde: ['ok', 'Tutto ok'], giallo: ['warn', 'Da controllare'], rosso: ['ko', 'Problema']};
const intestaProgetto = '# Progetto gestito dalla dashboard (scheda Progetti)\n';
async function leggiProgetti() {
  const el = await gh(`/contents/progetti?ref=main&t=${Date.now()}`).catch(e => { if (e.status === 404) return []; throw e; });
  const dirs = el.filter(x => x.type === 'dir');
  return (await Promise.all(dirs.map(async d => {
    const [p, st] = await Promise.all([leggiFile(`progetti/${d.name}/progetto.yaml`), leggiFile(`progetti/${d.name}/stato.json`)]);
    if (!p.testo) return null;
    return {slug: d.name, dati: jsyaml.load(p.testo) || {}, sha: p.sha, stato: st.testo ? JSON.parse(st.testo) : null};
  }))).filter(Boolean).sort((a, b) => (a.dati.nome || a.slug).localeCompare(b.dati.nome || b.slug));
}
/* ------------------------------------------------------------ costi e rinnovi */
const FREQ = {mensile: ['Mensile', 1], trimestrale: ['Ogni 3 mesi', 3], semestrale: ['Ogni 6 mesi', 6], annuale: ['Annuale', 12], biennale: ['Ogni 2 anni', 24], una_tantum: ['Una tantum', 0]};
const CATEGORIE = {hosting: '🖥️ Hosting', dominio: '🌐 Dominio', email: '📧 Email', software: '🧩 App e software', pubblicita: '📣 Pubblicità', servizi: '🤝 Servizi', altro: '📦 Altro'};
const numImporto = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isNaN(n) ? 0 : n; };
function prossimoRinnovo(data, mesi) {
  if (!data) return null;
  const oggiD = new Date(); oggiD.setHours(0, 0, 0, 0);
  let d = new Date(data + 'T00:00:00'); if (isNaN(d)) return null;
  const giorno = d.getDate();
  while (mesi && d < oggiD) { const n = new Date(d.getFullYear(), d.getMonth() + mesi, 1); n.setDate(Math.min(giorno, new Date(n.getFullYear(), n.getMonth() + 1, 0).getDate())); d = n; }
  if (d < oggiD) return null;
  return {data: d, giorni: Math.round((d - oggiD) / 864e5)};
}
function calcolaCosti(d) {
  let anno = 0, mese = 0; const rinnovi = [];
  (d.costi || []).forEach((c, i) => {
    const imp = numImporto(c.importo), m = (FREQ[c.frequenza || 'annuale'] || FREQ.annuale)[1];
    if (m) { anno += imp * 12 / m; mese += imp / m; }
    const r = c.attivo === false ? null : prossimoRinnovo(c.rinnovo, m);
    if (r) rinnovi.push({...r, nome: c.nome, importo: imp, automatico: !!c.automatico, i});
  });
  rinnovi.sort((a, b) => a.data - b.data);
  return {anno, mese, rinnovi};
}
function cardCosti(pr) {
  const d = pr.dati, cc = calcolaCosti(d), voci = d.costi || [];
  const quando = r => r.giorni === 0 ? 'oggi' : r.giorni === 1 ? 'domani' : `tra ${r.giorni} g`;
  return `<div class="card"><div class="card-testa"><h3>Costi e rinnovi</h3><button class="btn piccolo" id="pj-costo-nuovo">${icona('plus')}Spesa</button></div>
    ${voci.length ? `<div class="sa-num costi-tot"><div><b>${euro(cc.anno)}</b><span>all'anno</span></div><div><b>${euro(cc.mese)}</b><span>al mese</span></div></div>
      ${cc.rinnovi.length ? `<p class="piccolo-t" style="margin:14px 0 6px">Prossimi rinnovi</p>${cc.rinnovi.slice(0, 3).map(r => `<div class="mail2"><b class="${r.giorni <= 7 ? 'rosso-t' : ''}">${esc(quando(r))}</b><span>${esc(r.nome)}${r.automatico ? ' · automatico' : ''}</span><time>${euro(r.importo)}</time></div>`).join('')}` : ''}
      <p class="piccolo-t" style="margin:14px 0 6px">Tutte le spese</p>
      <div class="lista-costi">${voci.map((c, i) => { const f = FREQ[c.frequenza || 'annuale'] || FREQ.annuale; const r = prossimoRinnovo(c.rinnovo, f[1]);
        return `<button class="riga-costo ${c.attivo === false ? 'spenta' : ''}" data-costo="${i}"><span class="rc-nome"><b>${esc(c.nome)}</b><small>${esc(CATEGORIE[c.categoria] || CATEGORIE.altro)}${r ? ' · rinnovo ' + r.data.toLocaleDateString('it-IT', {day: 'numeric', month: 'short', year: 'numeric'}) : ''}${c.attivo === false ? ' · disattivata' : ''}</small></span><span class="rc-imp"><b>${euro(numImporto(c.importo))}</b><small>${esc(f[0].toLowerCase())}</small></span></button>`; }).join('')}</div>`
    : '<p class="piccolo-t">Segna hosting, dominio, email e abbonamenti: vedi quanto costa il progetto all\'anno e ti avviso 7 giorni e 1 giorno prima di ogni rinnovo.</p>'}
  </div>`;
}
function modificaCosto(pr, i) {
  const d = pr.dati, nuovo = i == null, c = nuovo ? {frequenza: 'annuale', categoria: 'hosting', automatico: true} : d.costi[i];
  apri(`<h2>${nuovo ? 'Nuova spesa' : 'Modifica spesa'}</h2>
    <label>Nome<input id="co-nome" value="${esc(c.nome || '')}" placeholder="es. Hosting SiteGround"></label>
    <div class="due"><label>Categoria<select id="co-cat">${Object.entries(CATEGORIE).map(([k, t]) => `<option value="${k}" ${c.categoria === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Importo (€)<input id="co-imp" inputmode="decimal" value="${esc(c.importo ?? '')}" placeholder="es. 119,88"></label></div>
    <div class="due"><label>Ogni quanto<select id="co-freq">${Object.entries(FREQ).map(([k, [t]]) => `<option value="${k}" ${(c.frequenza || 'annuale') === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Prossimo rinnovo<input id="co-data" type="date" value="${esc(c.rinnovo || '')}"></label></div>
    <label class="check"><input type="checkbox" id="co-auto" ${c.automatico ? 'checked' : ''}> Si rinnova da solo (addebito automatico)</label>
    <label class="check"><input type="checkbox" id="co-att" ${c.attivo === false ? '' : 'checked'}> Spesa attiva</label>
    <label>Note<input id="co-note" value="${esc(c.note || '')}" placeholder="facoltative"></label>
    <div class="riga-btn">${nuovo ? '' : '<button class="btn pericolo piccolo" id="co-del">Elimina</button>'}<span class="spazio"></span><button class="btn" data-chiudi>Annulla</button><button class="btn primario" id="co-ok">Salva</button></div>`);
  $('#co-ok').onclick = async () => {
    const nome = $('#co-nome').value.trim(); if (!nome) return avviso('Scrivi il nome della spesa', true);
    const imp = numImporto($('#co-imp').value);
    const v = {nome, categoria: $('#co-cat').value, importo: imp, frequenza: $('#co-freq').value, rinnovo: $('#co-data').value || undefined,
      automatico: $('#co-auto').checked || undefined, attivo: $('#co-att').checked ? undefined : false, note: $('#co-note').value.trim() || undefined};
    Object.keys(v).forEach(k => v[k] === undefined && delete v[k]);
    d.costi = d.costi || []; nuovo ? d.costi.push(v) : d.costi[i] = v;
    try { await salvaProgetto(pr, `Progetto ${pr.slug}: costi`); chiudi(); avviso('Spesa salvata'); mostra(); } catch (x) { avviso(x.message, true); }
  };
  if ($('#co-del')) $('#co-del').onclick = async () => { d.costi.splice(i, 1); try { await salvaProgetto(pr, `Progetto ${pr.slug}: costi`); chiudi(); mostra(); } catch (x) { avviso(x.message, true); } };
}

async function salvaProgetto(pr, msg) {
  pr.sha = await scriviFile(`progetti/${pr.slug}/progetto.yaml`, intestaProgetto + jsyaml.dump(pr.dati, {lineWidth: -1}), pr.sha, msg);
}
const avanzamento = d => { const t = d.traguardi || []; return t.length ? Math.round(t.filter(x => x.fatto).length / t.length * 100) : null; };
const quandoBreve = s => s ? new Date(s).toLocaleString('it-IT', {day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'}) : '';
const euro = n => (n || 0).toLocaleString('it-IT', {style: 'currency', currency: 'EUR'});

VISTE.progetti = async el => {
  el.innerHTML = `${intesta('Progetti', 'Stato, avanzamento e numeri di tutti i tuoi progetti', `<button class="btn primario" id="pj-nuovo">${icona('plus')}Nuovo progetto</button>`)}<div id="pj-salta"></div><div id="pj-elenco"><p class="mute">Carico…</p></div>`;
  $('#pj-nuovo').onclick = nuovoProgetto;
  const lista = S.progetti = await leggiProgetti();
  if (lista.length) {
    $('#pj-salta').innerHTML = `<div class="salta"><div class="selettore"><select id="pj-sel" aria-label="Vai a un progetto"><option value="">Tutti i progetti (${lista.length}) · scegli…</option>${lista.map(pr => `<option value="${esc(pr.slug)}">${esc(pr.dati.nome || pr.slug)}${pr.dati.dominio ? ' · ' + esc(pr.dati.dominio) : ''}</option>`).join('')}</select></div></div>`;
    $('#pj-sel').onchange = e => { if (e.target.value) { S.progetto = e.target.value; vai('progetto'); } };
  }
  $('#pj-elenco').innerHTML = lista.length ? `<div class="griglia-pj">${lista.map(pr => {
    const st = pr.stato || {}, c = st.controlli || {}, av = avanzamento(pr.dati);
    const [cls, txt] = SEMAFORO[st.semaforo] || ['', 'In attesa del primo controllo'];
    const prossima = (c.scadenze?.elenco || []).find(x => x.giorni >= 0);
    return `<button class="card card-pj" data-pj="${esc(pr.slug)}">
      <div class="card-testa"><h3>${esc(pr.dati.nome || pr.slug)}</h3><span class="badge ${cls}">${txt}</span></div>
      <p class="piccolo-t" style="margin:-6px 0 12px">${esc(pr.dati.dominio || pr.dati.sito || 'nessun dominio')}${pr.dati.fase ? ' · ' + esc(pr.dati.fase) : ''}</p>
      ${av !== null ? `<div class="riga-av"><span>Avanzamento</span><b>${av}%</b></div><div class="barra"><span style="width:${av}%"></span></div>` : ''}
      <div class="chips">
        ${c.sito ? `<span class="chip ${c.sito.ok ? '' : 'ko'}">${c.sito.ok ? 'Online' : 'Offline'}${st.uptime_30 != null ? ' · ' + st.uptime_30 + '%' : ''}</span>` : ''}
        ${c.email?.non_lette != null ? `<span class="chip">📧 ${c.email.non_lette} da leggere</span>` : ''}
        ${(pr.dati.costi || []).length ? `<span class="chip">💳 ${euro(calcolaCosti(pr.dati).anno)}/anno</span>` : ''}
        ${(c.social?.account || []).filter(a => a.follower != null).map(a => `<span class="chip">👥 ${fmtNum(a.follower)}${a.variazione_7 ? ` (${a.variazione_7 > 0 ? '+' : ''}${fmtNum(a.variazione_7)})` : ''}</span>`).join('')}
        ${prossima ? `<span class="chip ${prossima.giorni <= 7 ? 'ko' : ''}">⏰ ${esc(prossima.nome)} ${prossima.giorni}g</span>` : ''}
        ${(pr.dati.cose_da_fare || []).filter(x => !x.fatto).length ? `<span class="chip">☑︎ ${(pr.dati.cose_da_fare || []).filter(x => !x.fatto).length} da fare</span>` : ''}
      </div></button>`;
  }).join('')}</div>` : `<div class="card"><div class="vuoto">Nessun progetto. Premi “Nuovo progetto” e inserisci nome e dominio: il resto si aggiunge dopo.</div></div>`;
  $$('[data-pj]', el).forEach(b => b.onclick = () => { S.progetto = b.dataset.pj; vai('progetto'); });
};

function nuovoProgetto() {
  apri(`<h2>Nuovo progetto</h2><p class="mute">Bastano nome e dominio: email e il resto li aggiungi dopo da “Impostazioni”.</p>
    <label>Nome<input id="np-nome" placeholder="es. Ticket Dimension"></label>
    <label>Dominio<input id="np-dom" placeholder="es. ticketdimension.it" autocapitalize="none"></label>
    <p class="aiuto-campo">Senza https:// e senza www.</p>
    <p id="np-err" class="nota ko" hidden></p>
    <div class="riga-btn"><span class="spazio"></span><button class="btn fantasma" data-chiudi>Annulla</button><button class="btn primario" id="np-ok">Crea</button></div>`);
  $('#np-ok').onclick = async e => {
    const nome = $('#np-nome').value.trim(), slug = slugify(nome);
    const dom = $('#np-dom').value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const err = m => { $('#np-err').textContent = m; $('#np-err').hidden = false; };
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) return err('Scegli un nome di almeno 2 lettere');
    if ((S.progetti || []).some(p => p.slug === slug)) return err('Esiste già un progetto con questo nome');
    if (dom && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(dom)) return err('Dominio non valido (es. ticketdimension.it)');
    e.target.disabled = true;
    try {
      const pr = {slug, sha: null, dati: {nome, dominio: dom, sito: dom ? `https://${dom}` : '', fase: 'In corso', traguardi: [], cose_da_fare: [], scadenze: [], link: dom ? [{nome: 'Sito', url: `https://${dom}`}] : [], note: ''}};
      await salvaProgetto(pr, `Dashboard: nuovo progetto ${slug}`);
      pr.stato = null; (S.progetti ||= []).push(pr);
      await avvia('progetti', {pagina: slug}).catch(() => {});
      chiudi(); S.progetto = slug; avviso('Progetto creato: primo controllo in corso'); vai('progetto');
    } catch (x) { err('Non riuscito: ' + x.message); e.target.disabled = false; }
  };
}

function grafUptime(st) {
  const s = st?.storico_sito || {}; const giorni = Object.keys(s).sort().slice(-30);
  if (!giorni.length) return '';
  return `<div class="uptime">${giorni.map(g => { const [ok, tot] = s[g]; const p = tot ? ok / tot : 1; return `<span title="${g}: ${Math.round(p * 100)}%" style="background:${p >= 0.999 ? 'var(--ok)' : p >= 0.95 ? 'var(--warn)' : 'var(--ko)'}"></span>`; }).join('')}</div>
    <p class="piccolo-t" style="margin-top:6px">Ultimi ${giorni.length} giorni · online ${st.uptime_30 ?? '—'}%</p>`;
}
function elencoModificabile(pr, campo, titolo, opz = {}) {
  const voci = pr.dati[campo] || [];
  return `<div class="card" data-elenco="${campo}">
    <div class="card-testa"><h3>${titolo}</h3>${opz.pct != null ? `<span class="badge ok nodot">${opz.pct}%</span>` : ''}</div>
    ${opz.pct != null ? `<div class="barra" style="margin-bottom:12px"><span style="width:${opz.pct}%"></span></div>` : ''}
    <div class="checklist">${voci.map((v, i) => `<div class="ck ${v.fatto ? 'fatto' : ''}" data-i="${i}">
      ${opz.data || opz.url ? '' : `<input type="checkbox" ${v.fatto ? 'checked' : ''} data-t>`}
      <span>${esc(v.testo || v.nome || '')}${opz.data && v.data ? ` <span class="piccolo-t">· ${esc(new Date(v.data + 'T12:00').toLocaleDateString('it-IT'))}</span>` : ''}${v.url ? ` <a href="${esc(v.url)}" target="_blank" rel="noopener" class="piccolo-t">apri ↗</a>` : ''}</span>
      <button class="btn piccolo fantasma" data-x title="Elimina">✕</button></div>`).join('') || '<p class="piccolo-t">Ancora niente.</p>'}</div>
    <div class="aggiungi">${opz.url ? '<input data-n placeholder="Nome (es. Webmail)"><input data-u placeholder="https://…">' : opz.data ? '<input data-n placeholder="Cosa scade (es. Hosting Aruba)"><input data-d type="date">' : `<input data-n placeholder="${opz.segnaposto || 'Aggiungi…'}">`}<button class="btn piccolo" data-add>Aggiungi</button></div>
  </div>`;
}
function collegaElenchi(el, pr) {
  $$('[data-elenco]', el).forEach(box => {
    const campo = box.dataset.elenco;
    const salva = async msg => { try { await salvaProgetto(pr, msg); mostra(); } catch (x) { avviso('Non riuscito: ' + x.message, true); } };
    $$('[data-i]', box).forEach(r => {
      const i = +r.dataset.i;
      $('[data-t]', r)?.addEventListener('change', e => { pr.dati[campo][i].fatto = e.target.checked; salva(`Progetto ${pr.slug}: ${campo}`); });
      $('[data-x]', r).onclick = () => { pr.dati[campo].splice(i, 1); salva(`Progetto ${pr.slug}: tolto da ${campo}`); };
    });
    $('[data-add]', box).onclick = () => {
      const n = $('[data-n]', box).value.trim(); if (!n) return avviso('Scrivi qualcosa', true);
      const v = campo === 'link' ? {nome: n, url: $('[data-u]', box).value.trim()} : campo === 'scadenze' ? {nome: n, data: $('[data-d]', box).value} : {testo: n, fatto: false};
      if (campo === 'scadenze' && !v.data) return avviso('Scegli la data', true);
      if (campo === 'link' && !/^https?:\/\//.test(v.url)) return avviso('Il link deve iniziare con https://', true);
      (pr.dati[campo] ||= []).push(v); salva(`Progetto ${pr.slug}: aggiunto a ${campo}`);
    };
  });
}

const GRUPPO_SITO = ['sito', 'https', 'dominio', 'dns', 'velocita', 'link'];
const GRUPPO_POSTA = ['posta', 'liste_nere'];
function righeControlli(c, chiavi) {
  const voci = chiavi.filter(k => c[k]);
  if (!voci.length) return '<p class="piccolo-t">Nessun controllo ancora. Premi “Controlla ora”.</p>';
  return `<ul class="controlli">${voci.map(k => { const x = c[k]; const stato = x.errore ? 'attesa' : x.ok ? 'ok' : 'ko';
    return `<li class="${stato}"><span class="esito">${stato === 'ok' ? '✓' : stato === 'ko' ? '!' : '?'}</span><div><b>${esc(x.titolo || k)}</b><div>${esc(x.dettaglio || '')}</div></div></li>`; }).join('')}</ul>`;
}
function dataMail(s) {
  const d = new Date(s); if (isNaN(d)) return '';
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit'}) : d.toLocaleDateString('it-IT', {day: '2-digit', month: 'short'});
}

VISTE.progetto = async el => {
  if (!S.progetti) S.progetti = await leggiProgetti();
  const pr = S.progetti.find(p => p.slug === S.progetto);
  if (!pr) return vai('progetti');
  const d = pr.dati, st = pr.stato || {}, c = st.controlli || {};
  const [cls, txt] = SEMAFORO[st.semaforo] || ['', 'In attesa del primo controllo'];
  const av = avanzamento(d);
  const em = c.email?.caselle || [];
  const daRisp = em.reduce((a, x) => a + (x.da_rispondere || 0), 0);
  el.innerHTML = `
    <div class="barra-sez"><a href="#" id="pj-indietro" class="indietro">← Progetti</a>${S.progetti.length > 1 ? `<div class="selettore"><select id="pj-cambia" aria-label="Cambia progetto">${S.progetti.map(p => `<option value="${esc(p.slug)}" ${p.slug === pr.slug ? 'selected' : ''}>${esc(p.dati.nome || p.slug)}</option>`).join('')}</select></div>` : ''}</div>
    ${intesta(esc(d.nome || pr.slug), `<span class="badge ${cls}">${txt}</span>${d.fase ? `<span class="badge nodot">${esc(d.fase)}</span>` : ''}${d.dominio ? `<a href="${esc(d.sito || 'https://' + d.dominio)}" target="_blank" rel="noopener">${esc(d.dominio)} ↗</a>` : ''}${st.aggiornato ? `<span>· controllato ${esc(quandoBreve(st.aggiornato))}</span>` : ''}`,
      `<button class="btn" id="pj-imp">${icona('set')}Impostazioni</button><button class="btn primario" id="pj-ora">Controlla ora</button>`)}
    <div id="pj-attesa"></div>
    <div class="kpi">
      <div class="card"><span>Sito</span><b style="color:${c.sito ? (c.sito.ok ? 'var(--ok)' : 'var(--ko)') : 'inherit'}">${c.sito ? (c.sito.ok ? 'Online' : 'Offline') : '—'}</b><span id="pj-disp" class="piccolo-t" style="display:block;margin-top:6px">${d.sito || d.dominio ? 'Controllo dal tuo dispositivo…' : ''}</span></div>
      <div class="card"><span>Email da leggere</span><b>${c.email?.non_lette ?? '—'}</b></div>
      <div class="card"><span>Senza risposta (7 giorni)</span><b>${em.length ? daRisp : '—'}</b></div>
      <div class="card"><span>Avanzamento</span><b>${av ?? '—'}${av != null ? '%' : ''}</b></div>
    </div>
    <div class="griglia2">
      <div class="colonna">
        ${d.pannello_url && d.pannello_chiave ? '<div class="card" id="pj-pannello"><h3>Dati del sito</h3><p class="piccolo-t"><span class="gira"></span> Leggo i dati dal sito…</p></div>' : ''}
        <div class="card"><div class="card-testa"><h3>Stato del sito</h3>${st.uptime_30 != null ? `<span class="piccolo-t">online ${st.uptime_30}% (30 giorni)</span>` : ''}</div>${grafUptime(st)}${righeControlli(c, GRUPPO_SITO)}</div>
        ${em.length ? em.map(x => `<div class="card">
          <div class="card-testa"><h3>📧 ${esc(x.nome)} <span class="piccolo-t" style="font-weight:400">${esc(x.utente || '')}</span></h3>${x.webmail ? `<a class="btn piccolo" href="${esc(x.webmail)}" target="_blank" rel="noopener">Apri webmail</a>` : ''}</div>
          ${x.ok ? `<div class="chips" style="margin:0 0 10px"><span class="chip">${x.non_lette} da leggere</span><span class="chip ${x.da_rispondere ? 'ko' : ''}">${x.da_rispondere} senza risposta</span></div>
            <div class="mails">${(x.ultime || []).map(m => `<div class="mail2"><b>${esc((m.da || '').replace(/<.*>/, '').replace(/"/g, '').trim() || m.da)}</b><span>${esc(m.oggetto)}</span><time>${esc(dataMail(m.data))}</time></div>`).join('') || '<p class="piccolo-t">Nessuna email da leggere 🎉</p>'}</div>`
          : `<p class="nota ko">${esc(x.dettaglio)}</p>`}</div>`).join('')
        : `<div class="card"><h3>Email</h3><p class="piccolo-t">Nessuna casella collegata. Aggiungila da Impostazioni → Email.</p></div>`}
        ${cardSocial(pr)}
        <div class="card"><h3>Posta del dominio</h3>${righeControlli(c, GRUPPO_POSTA)}</div>
        ${c.link?.rotti?.length ? `<div class="card"><h3>Link rotti</h3>${c.link.rotti.map(l => `<div class="mail"><span style="overflow-wrap:anywhere">${esc(l.link)}</span><b>${l.codice || 'errore'}</b></div>`).join('')}</div>` : ''}
      </div>
      <div class="colonna">
        ${elencoModificabile(pr, 'traguardi', 'Avanzamento', {pct: av ?? 0, segnaposto: 'Nuovo traguardo (es. Sito online)'})}
        ${elencoModificabile(pr, 'cose_da_fare', 'Cose da fare', {segnaposto: 'Cosa c\'è da fare'})}
        ${cardCosti(pr)}
        ${elencoModificabile(pr, 'scadenze', 'Scadenze', {data: true})}
        ${elencoModificabile(pr, 'link', 'Link rapidi', {url: true})}
        <div class="card"><h3>Note</h3><textarea id="pj-note" placeholder="Appunti sul progetto">${esc(d.note || '')}</textarea><div class="riga-btn" style="margin-top:10px"><button class="btn piccolo" id="pj-note-ok">Salva note</button></div></div>
      </div>
    </div>`;
  $('#pj-indietro').onclick = e => { e.preventDefault(); vai('progetti'); };
  if ($('#pj-cambia')) $('#pj-cambia').onchange = e => { S.progetto = e.target.value; mostra(); };
  if (d.sito || d.dominio) provaDalDispositivo(d.sito || `https://${d.dominio}`).then(r => { const x = $('#pj-disp'); if (x) x.innerHTML = r; });
  $('#pj-imp').onclick = () => impostazioniProgetto(pr);
  $('#pj-costo-nuovo').onclick = () => modificaCosto(pr);
  $$('[data-costo]').forEach(b => b.onclick = () => modificaCosto(pr, +b.dataset.costo));
  $('#pj-ora').onclick = e => controllaProgetto(pr, e.currentTarget);
  if (d.pannello_url && d.pannello_chiave) pannelloSito(d, $('#pj-pannello'));
  $('#pj-note-ok').onclick = async () => { d.note = $('#pj-note').value; try { await salvaProgetto(pr, `Progetto ${pr.slug}: note`); avviso('Note salvate'); } catch (x) { avviso(x.message, true); } };
  $$('[data-pg]', el).forEach(i => i.onchange = async () => {
    d.pagine_social = $$('[data-pg]', el).filter(x => x.checked).map(x => x.dataset.pg);
    try { await salvaProgetto(pr, `Progetto ${pr.slug}: pagine social`); prossimiSocial(pr, $('#pj-prossimi')); } catch (x) { avviso(x.message, true); }
  });
  prossimiSocial(pr, $('#pj-prossimi'));
  collegaElenchi(el, pr);
};

/* Un valore può essere un numero o un oggetto tipo {oggi: 2, "7_giorni": 9}: il primo diventa il numero grande, gli altri la riga sotto. */
function valoreNumero(v) {
  if (v == null) return ['—', ''];
  if (typeof v !== 'object') return [String(v), ''];
  const nomi = {oggi: 'oggi', today: 'oggi', '7_giorni': '7 giorni', '7giorni': '7 giorni', settimana: '7 giorni', ultimi_7_giorni: '7 giorni', week: '7 giorni', mese: '30 giorni', '30_giorni': '30 giorni', totale: 'totale', total: 'totale'};
  const voci = Object.entries(v).filter(([, x]) => x != null && typeof x !== 'object');
  if (!voci.length) return ['—', ''];
  const i = Math.max(0, voci.findIndex(([k]) => /oggi|today/i.test(k)));
  const [, primo] = voci[i];
  const resto = voci.filter((_, j) => j !== i).map(([k, x]) => `${nomi[k] || k.replace(/_/g, ' ')}: ${x}`).join(' · ');
  return [String(primo), (voci.length > 1 ? `${nomi[voci[i][0]] || voci[i][0]} · ` : '') + resto];
}

/* Pannello dati del sito: lo legge il browser (il dispositivo dell'utente) dalla pagina /api/dashboard/stato del sito. */
async function pannelloSito(d, box) {
  const tempo = s => { const t = new Date(s); return isNaN(t) ? '' : t.toLocaleString('it-IT', {day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'}); };
  const fa = s => { const ore = (Date.now() - new Date(s)) / 36e5; return isNaN(ore) ? '' : ore < 1 ? 'meno di un\'ora fa' : ore < 48 ? `${Math.round(ore)} ore fa` : `${Math.round(ore / 24)} giorni fa`; };
  let j;
  try {
    const r = await fetch(d.pannello_url, {headers: {Authorization: `Bearer ${d.pannello_chiave}`, Accept: 'application/json'}, cache: 'no-store'});
    if (r.status === 401 || r.status === 403) throw new Error('chiave non accettata dal sito: controlla la chiave nelle impostazioni del progetto (scheda Sito)');
    if (r.status === 404) throw new Error('pagina di dati non trovata: controlla l\'indirizzo nelle impostazioni del progetto');
    if (!r.ok) throw new Error(`il sito ha risposto con errore ${r.status}`);
    j = await r.json();
  } catch (e) {
    box.innerHTML = `<h3>Dati del sito</h3><p class="nota ko">${esc(e.name === 'TypeError' ? 'Il sito non risponde o non permette la lettura dalla dashboard (CORS). Controlla che la pagina di dati sia pubblicata.' : e.message)}</p>`;
    return;
  }
  const sal = j.salute || {}, err = j.errori || {}, app = j.app || {};
  const pill = (ok, testo) => `<span class="chip ${ok === false ? 'ko' : ''}">${ok === false ? '✕' : '✓'} ${testo}</span>`;
  const spazio = sal.spazio_libero_gb != null ? `${sal.spazio_libero_gb} GB liberi${sal.spazio_totale_gb ? ` su ${sal.spazio_totale_gb}` : ''}` : null;
  box.innerHTML = `<div class="card-testa"><h3>Dati del sito</h3><span class="piccolo-t">${esc([app.laravel && 'Laravel ' + app.laravel, app.php && 'PHP ' + app.php].filter(Boolean).join(' · '))}</span></div>
    ${(j.numeri || []).length ? `<div class="numeri-sito">${j.numeri.map(n => { const [grande, piccolo] = valoreNumero(n.valore); return `<div><span>${esc(n.etichetta || n.chiave)}</span><b>${esc(grande)}</b>${piccolo ? `<small>${esc(piccolo)}</small>` : ''}</div>`; }).join('')}</div>` : ''}
    <div class="chips" style="margin:14px 0 4px">
      ${sal.database != null ? pill(sal.database, 'Database') : ''}${sal.cache != null ? pill(sal.cache, 'Cache') : ''}
      ${sal.coda ? pill(!sal.coda.fallite, `Coda: ${sal.coda.in_attesa ?? 0} in attesa${sal.coda.fallite ? `, ${sal.coda.fallite} fallite` : ''}`) : ''}
      ${spazio ? pill(sal.spazio_totale_gb ? sal.spazio_libero_gb / sal.spazio_totale_gb > 0.1 : true, spazio) : ''}
      ${pill(!(err.ultime_24h > 0), `${err.ultime_24h || 0} errori nelle ultime 24 ore`)}
      ${j.sicurezza ? pill(!(j.sicurezza.vulnerabilita || []).length, (j.sicurezza.vulnerabilita || []).length ? `${j.sicurezza.vulnerabilita.length} vulnerabilità` : 'Codice sicuro') : ''}
      ${j.backup ? pill(j.backup.ultimo ? (Date.now() - new Date(j.backup.ultimo)) / 36e5 < 36 : false, j.backup.ultimo ? `Backup ${fa(j.backup.ultimo)}` : 'Nessun backup trovato') : ''}
    </div>
    ${j.sicurezza ? (() => { const vv = j.sicurezza.vulnerabilita || []; return `<p class="piccolo-t" style="margin:14px 0 4px">Sicurezza del codice ${j.sicurezza.controllato ? '· controllato ' + esc(fa(j.sicurezza.controllato)) : ''}</p>
      ${vv.length ? vv.map(x => `<div class="mail2"><b style="color:${/crit|high/i.test(x.gravita || '') ? 'var(--ko)' : 'var(--warn)'}">${esc(x.gravita || 'da aggiornare')}</b><span title="${esc(x.titolo || '')}">${esc(x.pacchetto)} ${esc(x.versione || '')} · ${esc(x.titolo || '')}</span><time>${x.link ? `<a href="${esc(x.link)}" target="_blank" rel="noopener">dettagli</a>` : esc(x.cve || '')}</time></div>`).join('')
        : '<div class="chips" style="margin:0"><span class="chip">✓ Nessuna vulnerabilità nota nei pacchetti</span></div>'}`; })() : ''}
    ${(err.ultimi || []).length ? `<p class="piccolo-t" style="margin:14px 0 4px">Ultimi errori</p>${err.ultimi.map(e => `<div class="mail2"><b>${esc(e.livello || 'errore')}</b><span title="${esc(e.messaggio)}">${esc(e.messaggio)}</span><time>${esc(tempo(e.quando))}</time></div>`).join('')}` : ''}
    ${(j.ultime_attivita || []).length ? `<p class="piccolo-t" style="margin:14px 0 4px">Ultime attività</p>${j.ultime_attivita.slice(0, 8).map(a => `<div class="mail2" style="grid-template-columns:minmax(0,1fr) auto"><span style="color:var(--ink)">${esc(a.testo)}</span><time>${esc(tempo(a.quando))}</time></div>`).join('')}` : ''}
    <p class="piccolo-t" style="margin-top:12px">${j.deploy?.quando || app.ultima_modifica ? `Ultimo aggiornamento del sito: ${esc(tempo(j.deploy?.quando || app.ultima_modifica))}${j.deploy?.messaggio ? ` · “${esc(j.deploy.messaggio.slice(0, 80))}”` : ''}${j.deploy?.commit ? ` (${esc(j.deploy.commit)})` : ''} · ` : ''}letto adesso dal tuo dispositivo</p>`;
}

/* Prova il sito dal dispositivo di chi guarda (non bloccato dagli anti-bot): richiesta "no-cors" + icona del sito. */
async function provaDalDispositivo(url) {
  const base = url.replace(/\/+$/, ''), t0 = performance.now();
  const conTimeout = (p, ms) => Promise.race([p, new Promise((_, ko) => setTimeout(() => ko(new Error('timeout')), ms))]);
  let raggiungibile = false, icona = false;
  try { await conTimeout(fetch(base + '/?verifica=' + Date.now(), {mode: 'no-cors', cache: 'no-store'}), 12000); raggiungibile = true; } catch {}
  const ms = Math.round(performance.now() - t0);
  try {
    await conTimeout(new Promise((ok, ko) => { const i = new Image(); i.onload = ok; i.onerror = ko; i.src = base + '/favicon.ico?v=' + Date.now(); }), 10000);
    icona = true;
  } catch {}
  if (raggiungibile && icona) return `<span style="color:var(--ok)">✓ Online dal tuo dispositivo</span> · ${ms} ms`;
  if (raggiungibile) return `<span style="color:var(--warn)">Raggiungibile dal tuo dispositivo</span> · ${ms} ms`;
  return '<span style="color:var(--ko)">✕ Non raggiungibile dal tuo dispositivo</span>';
}

async function controllaProgetto(pr, b) {
  b.disabled = true; const box = $('#pj-attesa');
  box.innerHTML = '<p class="nota"><span class="gira"></span> Controllo in corso: di solito 1-2 minuti.</p>';
  const inizio = new Date(Date.now() - 60e3);
  try { await avvia('progetti', {pagina: pr.slug}); } catch (x) { box.innerHTML = `<p class="nota ko">${esc(x.message)}</p>`; b.disabled = false; return; }
  for (let i = 0; i < 30; i++) {
    await new Promise(z => setTimeout(z, 8000));
    const f = await leggiFile(`progetti/${pr.slug}/stato.json`).catch(() => ({testo: null}));
    const st = f.testo ? JSON.parse(f.testo) : null;
    if (st && new Date(st.aggiornato) >= inizio) { pr.stato = st; avviso('Controllo completato'); if (S.vista === 'progetto') mostra(); return; }
  }
  box.innerHTML = '<p class="nota warn">Il motore è occupato: il risultato arriverà a breve, ricarica tra qualche minuto.</p>'; b.disabled = false;
}

const RETI = {instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', altro: 'Altro'};
const socialRighe = v => v.length ? v.map((x, i) => `<div class="due social-riga" data-s="${i}">
  <label>Social<select data-k="rete">${Object.entries(RETI).map(([k, t]) => `<option value="${k}" ${(x.rete || 'instagram') === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
  <label>Nome utente<input data-k="utente" value="${esc(x.utente || '')}" autocapitalize="none" placeholder="es. eventdimension_experience"></label>
  <label>Link (facoltativo)<input data-k="link" value="${esc(x.link || '')}" autocapitalize="none" placeholder="https://…"></label>
  <button class="btn piccolo fantasma" type="button" data-rimuovi-s>Rimuovi</button></div>`).join('') : '<p class="piccolo-t">Nessun profilo. Premi “Aggiungi profilo”.</p>';
function linkProfilo(x) {
  if (x.link) return x.link;
  const u = (x.utente || '').replace(/^@/, '');
  return !u ? '' : x.rete === 'tiktok' ? `https://www.tiktok.com/@${u}` : x.rete === 'facebook' ? `https://www.facebook.com/${u}` : x.rete === 'instagram' ? `https://www.instagram.com/${u}/` : '';
}
function leggiCsv(t) {
  const righe = []; let r = [], c = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { r.push(c); c = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; r.push(c); righe.push(r); r = []; c = ''; }
    else c += ch;
  }
  if (c || r.length) { r.push(c); righe.push(r); }
  const [testa, ...resto] = righe; if (!testa) return [];
  return resto.filter(x => x.length > 1).map(x => Object.fromEntries(testa.map((k, i) => [k.trim(), x[i] ?? ''])));
}
const fmtNum = n => n == null ? '—' : Number(n).toLocaleString('it-IT');
function sparkFollower(storico) {
  const g = Object.keys(storico || {}).sort(), v = g.map(k => storico[k]).filter(x => x != null);
  if (v.length < 2) return '';
  const W = 120, H = 34, mn = Math.min(...v), mx = Math.max(...v), r = Math.max(1, mx - mn);
  const pts = v.map((x, i) => `${(i / (v.length - 1) * W).toFixed(1)},${(H - 3 - (x - mn) / r * (H - 6)).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="andamento follower: da ${fmtNum(v[0])} a ${fmtNum(v[v.length - 1])}"><polyline points="${pts}"/></svg>`;
}
async function prossimiSocial(pr, box) {
  const d = pr.dati, ora = adessoStr(), voci = [];
  const errori = [];
  if (d.calendario_social?.repo) {
    try {
      const testo = await gh(`/contents/${d.calendario_social.file || 'calendar.csv'}?ref=main`, {repo: d.calendario_social.repo, accept: 'application/vnd.github.raw', raw: true});
      leggiCsv(testo).forEach(r => {
        const quando = (r.datetime || r.quando || '').trim(), stato = (r.status || r.stato || '').trim().toLowerCase();
        const tipo = (r.type || r.tipo || '').trim().toLowerCase();
        voci.push({quando, tipo: tipo === 'story' ? 'storia' : tipo === 'reminder' ? 'promemoria' : tipo, stato, fonte: d.calendario_social.repo.split('/').pop(), testo: (r.caption || '').split('\n')[0].slice(0, 80)});
      });
    } catch (e) { errori.push(e.status === 404 ? `Non riesco a leggere ${d.calendario_social.repo}: controlla il nome o dai alla chiave GitHub l'accesso a quel repository.` : `Calendario: ${e.message}`); }
  }
  for (const slug of d.pagine_social || []) {
    const p = S.pagine.find(x => x.slug === slug); if (!p) continue;
    try {
      const cal = await leggiFile(percorsi(p).calendario);
      ((jsyaml.load(cal.testo || '') || {}).contenuti || []).forEach(v => voci.push({quando: String(v.quando), tipo: v.tipo, stato: '', fonte: p.dati.nome || slug, testo: v.etichetta || ''}));
    } catch {}
  }
  if (!voci.length && !errori.length) { box.innerHTML = '<p class="piccolo-t">Collega un calendario (Impostazioni → Social) o una pagina della dashboard per vedere i prossimi contenuti.</p>'; return; }
  const futuri = voci.filter(v => v.quando >= ora && !['skipped', 'error'].includes(v.stato)).sort((a, b) => a.quando.localeCompare(b.quando));
  const oggiV = voci.filter(v => v.quando.startsWith(oggi()) && v.quando <= ora);
  const usciti = oggiV.filter(v => ['published', 'queued', 'sent'].includes(v.stato)).length;
  const sbagliati = voci.filter(v => v.quando >= isoMenoGiorni(3) && v.quando <= ora && ['error', 'skipped'].includes(v.stato)).length;
  const settimana = futuri.filter(v => v.quando <= isoMenoGiorni(-7)).length;
  box.innerHTML = `${errori.map(m => `<p class="nota ko">${esc(m)}</p>`).join('')}
    <div class="chips" style="margin:0 0 10px"><span class="chip">📅 ${settimana} nei prossimi 7 giorni</span>${d.calendario_social?.repo && oggiV.length ? `<span class="chip">oggi ${usciti}/${oggiV.length} usciti</span>` : ''}${sbagliati ? `<span class="chip ko">${sbagliati} non usciti (3 giorni)</span>` : ''}</div>
    ${futuri.slice(0, 6).map(v => `<div class="mail2"><b style="color:${({post: '#4f7cff', carousel: '#8b5cf6', carosello: '#8b5cf6', reel: '#e5488a', storia: '#f07b2e', promemoria: '#14a39a'})[v.tipo] || 'var(--ink)'}">${esc(v.tipo || 'post')}</b><span title="${esc(v.testo)}">${esc(v.fonte)}${v.testo ? ' · ' + esc(v.testo) : ''}</span><time>${esc(new Date(v.quando.replace(' ', 'T')).toLocaleString('it-IT', {weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'}))}</time></div>`).join('') || '<p class="piccolo-t">Niente in programma.</p>'}`;
}
function cardSocial(pr) {
  const d = pr.dati, cs = pr.stato?.controlli?.social, acc = cs?.account || [];
  const altri = (d.social || []).filter(x => x.rete !== 'instagram' || !acc.some(a => a.utente === x.utente));
  return `<div class="card"><div class="card-testa"><h3>Social</h3>${cs?.quando ? `<span class="piccolo-t">aggiornato ${esc(quandoBreve(cs.quando))}</span>` : ''}</div>
    ${acc.map(a => `<div class="social-acc">
      <div class="sa-testa"><a href="https://www.instagram.com/${esc(a.utente)}/" target="_blank" rel="noopener" class="pf ig on"><i></i>@${esc(a.utente)}</a>${a.errore ? `<span class="chip ko">${esc(a.errore)}</span>` : ''}</div>
      <div class="sa-num"><div><b>${fmtNum(a.follower)}</b><span>follower${a.variazione_7 != null ? `<br><em class="${a.variazione_7 >= 0 ? 'su' : 'giu'}">${a.variazione_7 >= 0 ? '+' : ''}${fmtNum(a.variazione_7)} in 7 giorni</em>` : ''}</span></div>
        <div><b>${fmtNum(a.post)}</b><span>post</span></div>${sparkFollower(a.storico)}</div>
      ${(a.ultimi || []).length ? `<div class="sa-post">${a.ultimi.slice(0, 4).map(m => `<a href="${esc(m.link || '#')}" target="_blank" rel="noopener"><span>${esc(new Date(m.quando).toLocaleDateString('it-IT', {day: 'numeric', month: 'short'}))}</span><b>♥ ${fmtNum(m.like)}</b><span>💬 ${fmtNum(m.commenti)}</span></a>`).join('')}</div>` : ''}
    </div>`).join('')}
    ${cs && !cs.ok && !acc.length ? `<p class="nota ko">${esc(cs.dettaglio)}</p>` : ''}
    ${(d.social || []).length && !cs ? '<p class="piccolo-t">I numeri arrivano al prossimo controllo (premi “Controlla ora”).</p>' : ''}
    ${altri.length ? `<div class="piatt" style="margin-top:${acc.length ? 14 : 0}px">${altri.map(x => { const l = linkProfilo(x); return `<a class="pf ${x.rete === 'facebook' ? 'fb' : x.rete === 'tiktok' ? 'tt' : 'ig'} on" ${l ? `href="${esc(l)}" target="_blank" rel="noopener"` : ''}><i></i>${esc(RETI[x.rete] || x.rete)}${x.utente ? ' @' + esc(x.utente) : ''}</a>`; }).join('')}</div>` : ''}
    ${!(d.social || []).length ? '<p class="piccolo-t">Aggiungi i profili del progetto da Impostazioni → Social.</p>' : ''}
    <p class="piccolo-t" style="margin:16px 0 6px">Prossimi contenuti</p><div id="pj-prossimi"><p class="piccolo-t"><span class="gira"></span> Carico…</p></div>
    <p class="piccolo-t" style="margin:16px 0 6px">Pagine della dashboard collegate</p>
    <div class="chips" style="margin:0">${S.pagine.map(p => `<label class="chip sel-chip"><input type="checkbox" data-pg="${esc(p.slug)}" ${(d.pagine_social || []).includes(p.slug) ? 'checked' : ''}> ${esc(p.dati.nome || p.slug)}</label>`).join('') || '<span class="piccolo-t">Nessuna pagina</span>'}</div>
  </div>`;
}
function impostazioniProgetto(pr) {
  const d = pr.dati;
  const caselle = (d.email || []).map(x => ({...x}));
  const rigaCasella = (x, i) => `<div class="casella-ed" data-c="${i}">
    <div class="card-testa" style="margin-bottom:4px"><b>${esc(x.nome || x.utente || 'Nuova casella')}</b><button class="btn piccolo fantasma" data-rimuovi type="button">Rimuovi</button></div>
    <div class="due"><label>Nome<input data-k="nome" value="${esc(x.nome || '')}" placeholder="es. Info"></label>
    <label>Tipo<select data-k="tipo"><option value="imap" ${x.tipo !== 'gmail' ? 'selected' : ''}>Webmail del dominio</option><option value="gmail" ${x.tipo === 'gmail' ? 'selected' : ''}>Gmail</option></select></label></div>
    <div class="due"><label>Indirizzo email<input data-k="utente" value="${esc(x.utente || '')}" autocapitalize="none" placeholder="info@dominio.it"></label>
    <label>Server in entrata (IMAP)<input data-k="server" value="${esc(x.server || '')}" placeholder="es. mail.dominio.it"></label></div>
    <div class="due"><label>Password<input data-k="password" type="password" autocomplete="off" placeholder="${x.segreto ? 'salvata · lascia vuoto per non cambiarla' : x.tipo === 'gmail' ? 'password per le app' : 'password della casella'}"></label>
    <label>Link webmail<input data-k="webmail" value="${esc(x.webmail || '')}" placeholder="https://… (facoltativo)"></label></div></div>`;
  apri(`<h2>Impostazioni progetto</h2><p class="mute" style="margin-top:-2px">${esc(d.nome)}</p>
    <div class="tabs" role="tablist">
      <button class="attiva" data-tab="gen">Generale</button><button data-tab="sito">Sito</button><button data-tab="mail">Email</button><button data-tab="social">Social</button><button data-tab="avvisi">Avvisi</button>
    </div>
    <div data-pan="gen">
      <div class="due"><label>Nome<input id="ip-nome" value="${esc(d.nome || '')}"></label><label>Fase<input id="ip-fase" value="${esc(d.fase || '')}" placeholder="es. Sviluppo, Lancio, Attivo"></label></div>
      <div class="due"><label>Dominio<input id="ip-dom" value="${esc(d.dominio || '')}" autocapitalize="none" placeholder="dominio.it"></label><label>Indirizzo del sito<input id="ip-sito" value="${esc(d.sito || '')}" placeholder="https://…"></label></div>
    </div>
    <div data-pan="sito" hidden>
      <label class="check" style="margin-top:14px"><input type="checkbox" id="ip-bot" ${d.blocco_bot ? 'checked' : ''}> Il sito blocca i controlli automatici (es. SiteGround Anti-Bot)</label>
      <p class="aiuto-campo">Attivalo se il controllo dà errore 520 ma il sito per te funziona: lo stato vero lo verifica il tuo dispositivo quando apri il progetto.</p>
      <label>Pagine importanti (una per riga: percorso | scritta che deve esserci)<textarea id="ip-pagine" style="min-height:70px" placeholder="/biglietti | Acquista&#10;/contatti | Scrivici">${esc((d.pagine_importanti || []).map(x => `${x.url} | ${x.testo || ''}`).join('\n'))}</textarea></label>
      <p class="aiuto-campo">Con l'anti-bot attivo queste pagine non si possono controllare.</p>
      <div class="due"><label>Scadenza dominio (se non si trova da sola)<input id="ip-scad" type="date" value="${esc(d.scadenza_dominio || '')}"></label><label>Selettore DKIM (facoltativo)<input id="ip-dkim" value="${esc(d.dkim_selettore || '')}" placeholder="es. default"></label></div>
      <h3 style="margin-top:22px">Pannello dati del sito</h3>
      <p class="piccolo-t">Se il sito ha la pagina di dati per la dashboard (es. Laravel /api/dashboard/stato), inserisci indirizzo e chiave: i dati li legge il tuo dispositivo, quindi l'anti-bot non dà problemi.</p>
      <label>Indirizzo della pagina di dati<input id="ip-pan-url" value="${esc(d.pannello_url || '')}" placeholder="${esc((d.sito || 'https://' + (d.dominio || 'dominio.it')).replace(/\/+$/, ''))}/api/dashboard/stato"></label>
      <label>Chiave<input id="ip-pan-key" type="password" autocomplete="off" placeholder="${d.pannello_chiave ? 'salvata · lascia vuoto per non cambiarla' : 'DASHBOARD_TOKEN del sito'}"></label>
      <label>Chiave PageSpeed (vale per tutti i progetti)<input id="ip-ps" type="password" autocomplete="off" placeholder="salvata · lascia vuoto per non cambiarla"></label>
    </div>
    <div data-pan="mail" hidden>
      <p class="piccolo-t" style="margin-top:14px">Il motore legge solo mittente e oggetto delle email da leggere, senza segnarle come lette. Le password vengono cifrate. Per Gmail serve una <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener">password per le app</a>.</p>
      <div id="ip-caselle">${caselle.map(rigaCasella).join('')}</div>
      <div class="riga-btn" style="margin-top:12px"><button class="btn piccolo" type="button" id="ip-add-casella">${icona('plus')}Aggiungi casella</button></div>
    </div>
    <div data-pan="social" hidden>
      <p class="piccolo-t" style="margin-top:14px">Profili del progetto. Per Instagram (account business o creator) il motore legge follower e ultimi post ogni 6 ore come dati pubblici: non servono chiavi. Facebook e TikTok per ora compaiono come link.</p>
      <div id="ip-social">${socialRighe(d.social || [])}</div>
      <div class="riga-btn" style="margin-top:10px"><button class="btn piccolo" type="button" id="ip-add-social">${icona('plus')}Aggiungi profilo</button></div>
      <h3 style="margin-top:22px">Calendario dei contenuti</h3>
      <p class="piccolo-t">Se i post del progetto partono da un altro repository GitHub (es. il calendario CSV di Event Dimension), indicalo qui: la dashboard mostra i prossimi contenuti.</p>
      <div class="due"><label>Repository<input id="ip-cal-repo" value="${esc(d.calendario_social?.repo || '')}" autocapitalize="none" placeholder="utente/nome-repository"></label><label>File<input id="ip-cal-file" value="${esc(d.calendario_social?.file || '')}" autocapitalize="none" placeholder="calendar.csv"></label></div>
      <p class="aiuto-campo">La chiave GitHub con cui entri deve poter leggere quel repository (Contents: Read).</p>
    </div>
    <div data-pan="avvisi" hidden>
      <div class="interruttore" style="margin-top:14px"><div><b>Sito giù / di nuovo online</b><div class="piccolo-t">Notifica appena il sito ha un problema e quando torna a posto</div></div><label class="sw"><input type="checkbox" id="ip-av-sito" ${d.avvisi_sito !== false ? 'checked' : ''}><span></span></label></div>
      <div class="interruttore"><div><b>Nuove email</b><div class="piccolo-t">Una notifica per ogni email nuova (massimo 5 per controllo)</div></div><label class="sw"><input type="checkbox" id="ip-av-mail" ${d.avvisi_email !== false ? 'checked' : ''}><span></span></label></div>
      <p class="piccolo-t" style="margin-top:12px">Certificato, dominio, DNS, liste nere, scadenze e rinnovi delle spese (7 giorni e 1 giorno prima) avvisano sempre. Il lunedì mattina arriva il riepilogo di tutti i progetti.</p>
      <label>Canale ntfy (vuoto = quello di Riviera Xperience)<input id="ip-ntfy" value="${esc(d.ntfy || '')}"></label>
    </div>
    <p id="ip-err" class="nota ko" hidden></p>
    <div class="riga-btn"><button class="btn pericolo piccolo" type="button" id="ip-elimina">Elimina progetto</button><span class="spazio"></span><button class="btn fantasma" data-chiudi>Annulla</button><button class="btn primario" id="ip-salva">Salva</button></div>`);
  $$('.tabs button').forEach(b => b.onclick = () => {
    $$('.tabs button').forEach(x => x.classList.toggle('attiva', x === b));
    $$('[data-pan]').forEach(p => p.hidden = p.dataset.pan !== b.dataset.tab);
  });
  const leggiCaselle = () => $$('#ip-caselle [data-c]').map(box => Object.fromEntries($$('[data-k]', box).map(i => [i.dataset.k, i.value.trim()])));
  const sincronizza = () => leggiCaselle().forEach((v, j) => { const {password, ...resto} = v; Object.assign(caselle[j], resto, password ? {password} : {}); });
  const ridisegna = () => { $('#ip-caselle').innerHTML = caselle.map(rigaCasella).join(''); collegaRimuovi(); };
  const collegaRimuovi = () => $$('#ip-caselle [data-rimuovi]').forEach((b, i) => b.onclick = () => { sincronizza(); caselle.splice(i, 1); ridisegna(); });
  collegaRimuovi();
  const leggiSocial = () => $$('#ip-social [data-s]').map(r => Object.fromEntries($$('[data-k]', r).map(i => [i.dataset.k, i.value.trim()]))).filter(x => x.utente || x.link);
  const collegaSocial = () => $$('#ip-social [data-rimuovi-s]').forEach((b, i) => b.onclick = () => { const v = leggiSocial(); v.splice(i, 1); $('#ip-social').innerHTML = socialRighe(v); collegaSocial(); });
  collegaSocial();
  $('#ip-add-social').onclick = () => { const v = $$('#ip-social [data-s]').map(r => Object.fromEntries($$('[data-k]', r).map(i => [i.dataset.k, i.value.trim()]))); v.push({rete: 'instagram'}); $('#ip-social').innerHTML = socialRighe(v); collegaSocial(); };
  $('#ip-add-casella').onclick = () => { sincronizza(); caselle.push({tipo: 'imap'}); ridisegna(); };
  $('#ip-elimina').onclick = async () => {
    if (!await conferma(`Eliminare “${d.nome}”?`, 'Si tolgono impostazioni e storico del progetto dalla dashboard. Il sito e le email non vengono toccati.')) return;
    try {
      for (const f of ['progetto.yaml', 'stato.json']) {
        const r = await leggiFile(`progetti/${pr.slug}/${f}`);
        if (r.sha) await gh(`/contents/progetti/${pr.slug}/${f}`, {method: 'DELETE', body: JSON.stringify({message: `Dashboard: elimina progetto ${pr.slug}`, sha: r.sha, branch: 'main'})});
      }
      S.progetti = null; avviso('Progetto eliminato'); vai('progetti');
    } catch (x) { avviso('Non riuscito: ' + x.message, true); }
  };
  $('#ip-salva').onclick = async e => {
    const err = m => { $('#ip-err').textContent = m; $('#ip-err').hidden = false; };
    sincronizza();
    for (const c of caselle) if (c.utente && !/^\S+@\S+\.\S+$/.test(c.utente)) return err(`Indirizzo email non valido: ${c.utente}`);
    e.target.disabled = true;
    try {
      const SL = pr.slug.toUpperCase().replace(/-/g, '_');
      const em = [];
      for (const c of caselle) {
        if (!c.utente) continue;
        const segretoNome = c.segreto || `EMAIL_${SL}_${casuale(4).toUpperCase()}`;
        if (c.password) await salvaSegreto(segretoNome, c.password);
        else if (!c.segreto) throw new Error(`Manca la password di ${c.utente} (scheda Email)`);
        em.push({nome: c.nome || c.utente, tipo: c.tipo, utente: c.utente, server: c.server || (c.tipo === 'gmail' ? 'imap.gmail.com' : ''), porta: 993, segreto: segretoNome, webmail: c.webmail || (c.tipo === 'gmail' ? 'https://mail.google.com' : '')});
      }
      const ps = $('#ip-ps').value.trim();
      if (ps) await salvaSegreto('PAGESPEED_KEY', ps);
      Object.assign(d, {
        nome: $('#ip-nome').value.trim() || d.nome, fase: $('#ip-fase').value.trim(),
        dominio: $('#ip-dom').value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, ''),
        sito: $('#ip-sito').value.trim(),
        pagine_importanti: $('#ip-pagine').value.split('\n').map(r => r.split('|').map(x => x.trim())).filter(r => r[0]).map(([url, testo]) => ({url, testo: testo || ''})),
        scadenza_dominio: $('#ip-scad').value || undefined, dkim_selettore: $('#ip-dkim').value.trim() || undefined,
        blocco_bot: $('#ip-bot').checked || undefined, email: em, ntfy: $('#ip-ntfy').value.trim() || undefined,
        pannello_url: $('#ip-pan-url').value.trim() || ($('#ip-pan-key').value.trim() ? `${(($('#ip-sito').value.trim()) || 'https://' + d.dominio).replace(/\/+$/, '')}/api/dashboard/stato` : d.pannello_url),
        pannello_chiave: $('#ip-pan-key').value.trim() || d.pannello_chiave,
        social: leggiSocial().map(x => ({rete: x.rete, utente: x.utente.replace(/^@/, '').replace(/^https?:\/\/(www\.)?(instagram|tiktok|facebook)\.com\/@?/i, '').replace(/\/.*$/, '') || undefined, link: x.link || undefined})),
        calendario_social: $('#ip-cal-repo').value.trim() ? {repo: $('#ip-cal-repo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, ''), file: $('#ip-cal-file').value.trim() || 'calendar.csv'} : undefined,
        avvisi_sito: $('#ip-av-sito').checked ? undefined : false, avvisi_email: $('#ip-av-mail').checked ? undefined : false,
      });
      ['search_console', 'analytics_property', 'stripe_segreto'].forEach(k => delete d[k]);
      Object.keys(d).forEach(k => d[k] === undefined && delete d[k]);
      await salvaProgetto(pr, `Dashboard: impostazioni progetto ${pr.slug}`);
      chiudi(); avviso('Salvato: controllo il progetto…'); mostra();
      controllaProgetto(pr, $('#pj-ora'));
    } catch (x) { err('Non riuscito: ' + x.message); e.target.disabled = false; }
  };
}

// ------------------------------------------------------------------ guida
VISTE.guida = async el => {
  const email = S.motore.drive_email || "l'indirizzo dell'account di servizio Google";
  el.innerHTML = `<div class="guida">
  ${intesta('Guida', 'Tutto si fa da qui: non serve aprire GitHub né cron-job.org.')}
  <h2>Come funziona</h2>
  <p>Ogni 30 minuti, dalle 8 alle 23, il motore controlla il calendario di ogni pagina accesa e pubblica quello che è in orario su Instagram e Facebook. Le grafiche arrivano dalla cartella Drive della pagina. Questa dashboard modifica calendario, impostazioni e chiavi: ogni pagina ha i suoi, separati dalle altre.</p>

  <h2>Aggiungere una nuova pagina social</h2>
  <p>Circa 15 minuti, una volta sola. I passi 1-3 si fanno su Instagram e Meta, il resto qui.</p>
  <ol class="passi">
    <li><b>Instagram professionale.</b> Nell'app: Impostazioni → Tipo di account e strumenti → Passa a un account professionale (<b>Creator</b> o <b>Business</b>, come Riviera Xperience).</li>
    <li><b>Pagina Facebook collegata.</b> Crea la Pagina e collegala all'Instagram: Pagina → Impostazioni → Account collegati → Instagram. Poi apri <a href="https://business.facebook.com/settings/pages" target="_blank" rel="noopener">Business Suite → Impostazioni → Pagine</a> e controlla che la Pagina sia lì (se manca: Aggiungi → Aggiungi una Pagina). Fai lo stesso in <a href="https://business.facebook.com/settings/instagram-account-v2s" target="_blank" rel="noopener">Account Instagram</a>.</li>
    <li><b>Chiave Meta.</b> Apri <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noopener">Business Suite → Utenti di sistema</a> e scegli l'utente esistente (<b>rivierabot</b>), non serve crearne un altro.
      <ul>
        <li><b>Assegna risorse</b> → la nuova <b>Pagina</b> e il nuovo <b>Instagram</b>, con <b>controllo completo</b>.</li>
        <li><b>Genera nuovo token</b> → app <b>Riviera Xperience Publisher</b> → scadenza <b>Mai</b> → spunta <code>instagram_basic</code> <code>instagram_content_publish</code> <code>pages_show_list</code> <code>pages_read_engagement</code> <code>pages_manage_posts</code> <code>business_management</code> <code>instagram_manage_insights</code> <code>ads_read</code> → copia la chiave.</li>
        <li>Generare una chiave nuova non disattiva quella di Riviera Xperience: continua a funzionare.</li>
      </ul></li>
    <li><b>Cartella Drive.</b> Crea una cartella con le grafiche della pagina (puoi usare sottocartelle, es. Post, Storie, Reel). Condividi → aggiungi <span class="codice">${esc(email)}</span> come <b>Visualizzatore</b> → togli “Invia notifica” → Condividi. Copia il link della cartella.</li>
    <li><b>Crea la pagina qui.</b> Apri <a href="#" data-vai="nuova">Nuova pagina</a>: inserisci il nome, incolla la chiave e premi “Controlla chiave” (vedi subito Pagina e Instagram trovati), incolla il link Drive, iscriviti al canale ntfy mostrato, poi “Crea pagina”.</li>
    <li><b>Verifica automatica.</b> Il motore controlla Meta, Drive, calendario e notifiche, e ti manda una notifica di prova. Se è tutto ok la pagina si accende da sola. Se qualcosa non va, la schermata dice cosa sistemare.</li>
    <li><b>Contenuti.</b> Scegli la pagina dal menu in alto e aggiungi i contenuti dal <b>Calendario</b> o toccando una grafica in <b>Grafiche</b>. Escono da soli agli orari scelti.</li>
  </ol>

  <h2>Uso di tutti i giorni</h2>
  <ul>
    <li><b>Cambiare pagina:</b> menu in alto a sinistra (sul telefono in alto).</li>
    <li><b>Calendario:</b> aggiungi, modifica, duplica o elimina. “Cambia un orario in blocco” sposta ad esempio tutte le storie delle 15:30 alle 16:00.</li>
    <li><b>Grafiche:</b> quelle nuove su Drive compaiono da sole entro qualche ora, o subito con “Aggiorna da Drive”.</li>
    <li><b>Storie con link o musica:</b> scrivili nel contenuto. Quando la storia esce ti arriva la notifica con link e canzone: su Instagram apri la storia → Modifica → aggiungi lo sticker, entro 15 minuti.</li>
    <li><b>Pubblica ora:</b> su ogni contenuto non ancora uscito.</li>
    <li><b>Spegnere:</b> nella Panoramica, “Automatica” ferma tutte le pagine, “Questa pagina” solo quella scelta.</li>
    <li><b>Collegamenti:</b> “Verifica ora” nella Panoramica ricontrolla tutto in qualsiasi momento.</li>
  </ul>

  <h2>TikTok</h2>
  <p>TikTok si collega a una pagina che hai già (es. Riviera Xperience) e pubblica i <b>Reel</b> del calendario su cui spunti “TikTok”. Due modalità:</p>
  <ul><li><b>Bozza</b> (funziona subito): all'orario scelto il video arriva nelle bozze di TikTok e ti arriva la notifica ntfy con il testo da incollare. Apri TikTok, aggiungi la musica se vuoi e pubblichi.</li>
  <li><b>Diretta</b>: pubblica da solo, come Instagram. TikTok la permette solo dopo aver approvato la tua app (revisione di qualche giorno o settimana). Prima dell'approvazione funziona solo con profili privati.</li></ul>
  <ol class="passi">
    <li><b>Account sviluppatore.</b> Apri <a href="https://developers.tiktok.com" target="_blank" rel="noopener">developers.tiktok.com</a> → <b>Log in</b> con il tuo TikTok → accetta i termini per sviluppatori.</li>
    <li><b>Crea l'app.</b> <b>Manage apps</b> → <b>Connect an app</b> (sviluppatore individuale). Compila:
      <ul><li>Nome: <code>Social Manager</code>, icona (anche il logo), categoria e una breve descrizione (“Strumento privato per programmare i miei video”).</li>
      <li>Terms of Service URL: ${copiabile(location.origin + location.pathname.replace(/index\.html$/, '') + 'termini.html')}</li>
      <li>Privacy Policy URL: ${copiabile(location.origin + location.pathname.replace(/index\.html$/, '') + 'privacy.html')}</li>
      <li>Platforms: <b>Web</b>, con l'indirizzo della dashboard come sito.</li></ul></li>
    <li><b>Aggiungi i prodotti.</b> <b>Add products</b> → <b>Login Kit</b>: come Redirect URI (Web) incolla ${copiabile(location.origin + location.pathname.replace(/index\.html$/, ''))}
      Poi <b>Content Posting API</b> e attiva <b>Direct Post</b>. Negli <b>Scopes</b> devono esserci <code>user.info.basic</code>, <code>video.upload</code> e <code>video.publish</code>.</li>
    <li><b>Sandbox per usarla subito.</b> In alto passa a <b>Sandbox</b> → crea la sandbox (stesse impostazioni) → <b>Target users</b> → aggiungi il tuo account TikTok. Copia <b>Client key</b> e <b>Client secret</b> della sandbox.</li>
    <li><b>Incolla le chiavi qui.</b> <a href="#" data-vai="impostazioni">Impostazioni</a> → riquadro <b>TikTok</b> → incolla client key e client secret → <b>Salva app TikTok</b>.</li>
    <li><b>Collega il profilo.</b> Sempre lì premi <b>Collega profilo TikTok</b> → accedi a TikTok → <b>Autorizza</b>. Torni nella dashboard e in meno di un minuto vedi il profilo collegato.</li>
    <li><b>Programma.</b> Nel calendario crea o modifica un <b>Reel</b> e spunta <b>TikTok</b> (anche insieme a Instagram e Facebook). Lascia la modalità <b>Bozza</b>.</li>
    <li><b>Pubblicazione diretta (più avanti).</b> Nella pagina dell'app su TikTok for Developers premi <b>Submit for review</b>, con un breve video che mostra la dashboard mentre programma un video. Quando TikTok approva, usa le chiavi di produzione: “Cambia app” nel riquadro TikTok, poi ricollega il profilo e scegli <b>Diretta</b>.</li>
  </ol>

  <h2>Progetti</h2>
  <p>Nella scheda <a href="#" data-vai="progetti">Progetti</a> tieni sotto controllo i tuoi progetti (Event Dimension, Ticket Dimension…). Crei il progetto con nome e dominio, poi da <b>Impostazioni</b> aggiungi quello che serve:</p>
  <ul>
    <li><b>Subito, senza password</b>: sito online (ogni 30 minuti), pagine importanti con la scritta che deve esserci, certificato HTTPS, scadenza del dominio, DNS, configurazione della posta (SPF, DMARC, MX) e liste nere anti-spam (ogni giorno), velocità (ogni giorno), link rotti (ogni settimana).</li>
    <li><b>Email</b> (Impostazioni → scheda Email): per ogni casella vedi le email da leggere con mittente e oggetto, e quelle senza risposta. Server e porta li trovi nel pannello del hosting (es. SiteGround → Email → Account → Configurazione posta). Per Gmail serve una password per le app.</li>
    <li><b>Avvisi</b> (scheda Avvisi): scegli se ricevere su ntfy le notifiche delle nuove email e del sito giù.</li>
    <li><b>Organizzazione</b>: fase, traguardi (calcolano l'avanzamento in %), cose da fare, scadenze con promemoria, link rapidi, pagine social collegate e note.</li>
  </ul>
  <p>Gli avvisi su ntfy arrivano solo quando cambia qualcosa: sito giù o di nuovo su, nuova email, certificato o dominio in scadenza, DNS cambiati, link rotti, liste nere, scadenze vicine. Il lunedì mattina arriva il riepilogo di tutti i progetti. I controlli girano dalle 8 alle 23, insieme ai giri del bot.</p>

  <h2>Video per l'editing</h2>
  <ol class="passi">
    <li><b>Collega Google Drive</b> (una volta sola): scheda <a href="#" data-vai="video">Video</a> → “Collega Google Drive” e segui i 5 passi. Nel tuo Drive compare la cartella <b>Video Claude</b>.</li>
    <li><b>Carica</b> video, foto o audio dal telefono o dal computer, oppure <b>incolla un link</b>: reel, post e caroselli di Instagram, storie, TikTok (video e foto), Shorts. Scegli <b>cosa vuoi ottenere</b> (video, post statico, carosello o storia) e scrivi nelle note come lo vuoi.</li>
    <li>Dopo 1-3 minuti il file è su Drive (stato <b>Su Drive</b>). Le note finiscono anche nella descrizione del file.</li>
    <li><b>Una volta sola</b>: condividi la cartella <b>Video Claude</b> come <b>Editor</b> con <span class="codice">${esc(S.motore.drive_email || "l'account del bot")}</span>. Così ogni video ha un link che Canva può importare.</li>
    <li>Premi <b>Copia per Canva</b> e incolla la richiesta nella tua chat di Claude per l'editing, con Canva collegato: importa il video in Canva, aggiunge scritte ed emoji secondo le note e ti dà il link del design.</li>
  </ol>
  <p class="piccolo-t">Le storie di Instagram e spesso anche post e reel si scaricano solo con l'accesso: aggiungi i cookie in Video → Impostazioni. TikTok di solito funziona sempre.</p>

  <h2>Accesso</h2>
  <ul><li>Si entra con nome utente e password, scelti in <b>Impostazioni → Accesso alla dashboard</b>.</li>
  <li>La chiave GitHub dura un anno: quando scade, entra con una chiave nuova (“Entra con la chiave GitHub”) e reimposta la password.</li></ul>

  <h2>Regole di Instagram</h2>
  <ul><li>Carosello da 2 a 10 grafiche, reel con un video.</li><li>Le storie escono senza sticker: link e musica si aggiungono a mano dopo.</li><li>Massimo 100 pubblicazioni ogni 24 ore per profilo.</li></ul>

  <h2>Sicurezza</h2>
  <ul><li>Nome utente e password non sono salvati da nessuna parte: servono a sbloccare la chiave GitHub cifrata. Su un dispositivo non tuo togli “Ricorda”.</li>
  <li>Chiavi Meta e account Google vengono cifrati nel browser prima di essere salvati: nessuno può rileggerli, si possono solo sostituire.</li>
  <li>Il canale ntfy è come una password: chi conosce il nome legge le notifiche.</li></ul></div>`;
  $$('[data-vai]', el).forEach(a => a.onclick = e => { e.preventDefault(); vai(a.dataset.vai); });
  collegaCopia(el);
};

// ------------------------------------------------------------------ navigazione
function apri(html) { $('#modale-corpo').innerHTML = html; const m = $('#modale'); if (!m.open) m.showModal(); $$('[data-chiudi]', m).forEach(b => b.onclick = chiudi); }
function chiudi() { $('#modale').close(); }
function conferma(titolo, testo) {
  return new Promise(ok => {
    apri(`<h2>${esc(titolo)}</h2><p class="mute">${esc(testo || '')}</p><div class="riga-btn"><span class="spazio"></span><button class="btn fantasma" id="cf-no">Annulla</button><button class="btn primario" id="cf-si">Conferma</button></div>`);
    $('#cf-si').onclick = () => { chiudi(); ok(true); }; $('#cf-no').onclick = () => { chiudi(); ok(false); };
  });
}
const VISTE_PAGINA = [['panoramica', 'home', 'Panoramica'], ['calendario', 'cal', 'Calendario'], ['grafiche', 'img', 'Grafiche'], ['impostazioni', 'set', 'Impostazioni']];
const opzioniPagine = () => S.pagine.map(p => `<option value="${esc(p.slug)}" ${p.slug === S.slug ? 'selected' : ''}>${esc(p.dati.nome || p.slug)}${p.dati.attivo === false ? ' (spenta)' : ''}</option>`).join('');
/* Barra in cima alle schede di una pagina social: torna all'elenco, cambia pagina, sottoschede. */
function barraPagina() {
  return `<div class="barra-sez">
    <a href="#pagine" class="indietro" data-vai="pagine">← Pagine social</a>
    ${S.pagine.length > 1 ? `<div class="selettore"><select id="bp-pagina" aria-label="Cambia pagina">${opzioniPagine()}</select></div>` : ''}
    <nav class="sottoschede">${VISTE_PAGINA.map(([v, ic, t]) => `<button data-sv="${v}" class="${S.vista === v ? 'attiva' : ''}">${icona(ic)}${t}</button>`).join('')}</nav>
  </div>`;
}
async function mostra() {
  const el = $('#vista');
  const diPagina = VISTE_PAGINA.some(x => x[0] === S.vista);
  const sez = diPagina ? 'pagine' : S.vista === 'progetto' ? 'progetti' : S.vista;
  $$('#schede button').forEach(b => b.classList.toggle('attiva', b.dataset.v === sez));
  if (!S.pagine.length && diPagina) { S.vista = 'pagine'; }
  try {
    if (diPagina) {
      el.innerHTML = `${barraPagina()}<div id="corpo-pagina"></div>`;
      $$('[data-sv]', el).forEach(b => b.onclick = () => vai(b.dataset.sv));
      $('[data-vai]', el).onclick = e => { e.preventDefault(); vai('pagine'); };
      const sel = $('#bp-pagina', el);
      if (sel) sel.onchange = async () => { $('#corpo-pagina').innerHTML = '<p class="mute">Carico…</p>'; await caricaPagina(sel.value); mostra(); };
      await VISTE[S.vista]($('#corpo-pagina'));
    } else await VISTE[S.vista](el);
  } catch (e) { el.innerHTML = `<p class="nota ko">Errore: ${esc(e.message)}</p>`; }
  window.scrollTo(0, 0);
}
function vai(v) { S.vista = v; location.hash = v; mostra(); }
async function ricarica() { await caricaPagine(); await caricaPagina(S.slug); mostra(); }
function riempiSelettore() {}
async function apriPagina(slug, vista = 'panoramica') {
  $('#vista').innerHTML = '<p class="mute">Carico…</p>';
  if (slug !== S.slug) await caricaPagina(slug);
  vai(vista);
}

/* ------------------------------------------------------------ Stato (monitor) */
const fmtMs = v => v == null ? '—' : v >= 1000 ? (v / 1000).toFixed(1).replace('.', ',') + ' s' : Math.round(v) + ' ms';
const oraBreve = t => new Date(t).toLocaleString('it-IT', {weekday: 'short', hour: '2-digit', minute: '2-digit'});
async function infoPagine() {
  const ora = adessoStr();
  return Promise.all(S.pagine.map(async p => {
    const pp = percorsi(p), no = () => ({testo: null});
    const [ve, tk, cal, st] = await Promise.all([leggiFile(`account/${p.slug}/verifica.json`).catch(no), leggiFile(`account/${p.slug}/tiktok.json`).catch(no), leggiFile(pp.calendario).catch(no), leggiFile(pp.stato).catch(no)]);
    const js = t => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
    let voci = []; try { voci = ((jsyaml.load(cal.testo || '') || {}).contenuti || []).map(v => ({...v, quando: String(v.quando)})); } catch {}
    const stato = js(st.testo) || {};
    const esito = v => { const r = (v.piattaforme || ['instagram', 'facebook']).map(x => stato[v.id]?.[x]?.stato); return r.every(x => x === 'ok') ? 'ok' : r.some(x => x === 'ok' || x === 'errore' || x === 'bloccato') || v.quando < ora ? 'ko' : 'attesa'; };
    const futuri = voci.filter(v => v.quando >= ora).sort((a, b) => a.quando.localeCompare(b.quando));
    const oggiV = voci.filter(v => v.quando.startsWith(oggi()) && v.quando <= ora && v.tipo !== 'promemoria' && v.tipo !== 'business_suite');
    const recenti = voci.filter(v => v.quando <= ora && v.quando >= isoMenoGiorni(3) && v.tipo !== 'promemoria' && v.tipo !== 'business_suite');
    return {p, v: js(ve.testo), t: js(tk.testo), futuri, oggiOk: oggiV.filter(v => esito(v) === 'ok').length, oggiTot: oggiV.length, errori: recenti.filter(v => esito(v) === 'ko')};
  }));
}
function graficoTempi(punti, box) {
  const dati = punti.filter(x => x.ms != null);
  if (dati.length < 2) { box.innerHTML = '<div class="vuoto">Il grafico si riempie con i prossimi controlli (uno ogni 30 minuti).</div>'; return; }
  const W = Math.max(300, Math.round(box.clientWidth || 640)), H = W < 500 ? 170 : 200, sx = 44, dx = 8, su = 10, gi = 22;
  const max = Math.max(...dati.map(x => x.ms)) * 1.15, t0 = Date.parse(dati[0].t), t1 = Date.parse(dati[dati.length - 1].t);
  const X = t => sx + (Date.parse(t) - t0) / Math.max(1, t1 - t0) * (W - sx - dx), Y = v => su + (1 - v / max) * (H - su - gi);
  const linea = dati.map((x, i) => `${i ? 'L' : 'M'}${X(x.t).toFixed(1)},${Y(x.ms).toFixed(1)}`).join('');
  const passo = max > 3000 ? 1000 : max > 1200 ? 500 : max > 500 ? 200 : 100;
  const righe = []; for (let v = passo; v < max; v += passo) righe.push(v);
  const media = dati.reduce((a, x) => a + x.ms, 0) / dati.length;
  box.innerHTML = `<div class="grafico"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Tempo di risposta, media ${fmtMs(media)}">
    ${righe.map(v => `<line x1="${sx}" x2="${W - dx}" y1="${Y(v)}" y2="${Y(v)}" class="gr-griglia"/><text x="${sx - 6}" y="${Y(v) + 4}" class="gr-asse" text-anchor="end">${fmtMs(v)}</text>`).join('')}
    <line x1="${sx}" x2="${W - dx}" y1="${H - gi}" y2="${H - gi}" class="gr-base"/>
    <path d="${linea}L${X(dati[dati.length - 1].t)},${H - gi}L${X(dati[0].t)},${H - gi}Z" class="gr-area"/>
    <path d="${linea}" class="gr-linea"/>
    ${punti.filter(x => !x.ok).map(x => `<rect x="${X(x.t) - 2}" y="${su}" width="4" height="${H - su - gi}" class="gr-ko" rx="2"/>`).join('')}
    <text x="${sx}" y="${H - 5}" class="gr-asse">${esc(oraBreve(dati[0].t))}</text><text x="${W - dx}" y="${H - 5}" class="gr-asse" text-anchor="end">${esc(oraBreve(dati[dati.length - 1].t))}</text>
    <line class="gr-croce" y1="${su}" y2="${H - gi}" x1="0" x2="0" style="display:none"/><circle class="gr-punto" r="4.5" style="display:none"/>
  </svg><div class="gr-tip" hidden></div></div>`;
  const svg = $('svg', box), tip = $('.gr-tip', box), croce = $('.gr-croce', box), pt = $('.gr-punto', box);
  const muovi = e => {
    const r = svg.getBoundingClientRect(), x = ((e.touches ? e.touches[0].clientX : e.clientX) - r.left) / r.width * W;
    let m = dati[0]; for (const d of dati) if (Math.abs(X(d.t) - x) < Math.abs(X(m.t) - x)) m = d;
    croce.setAttribute('x1', X(m.t)); croce.setAttribute('x2', X(m.t)); croce.style.display = '';
    pt.setAttribute('cx', X(m.t)); pt.setAttribute('cy', Y(m.ms)); pt.style.display = '';
    tip.hidden = false; tip.innerHTML = `<b>${fmtMs(m.ms)}</b><span>${esc(oraBreve(m.t))}${m.ok ? '' : ' · errore'}</span>`;
    const px = X(m.t) / W * r.width; tip.style.left = Math.min(Math.max(px, 50), r.width - 50) + 'px';
  };
  const esci = () => { tip.hidden = true; croce.style.display = pt.style.display = 'none'; };
  svg.addEventListener('pointermove', muovi); svg.addEventListener('touchmove', muovi, {passive: true}); svg.addEventListener('pointerleave', esci);
}
const colorePct = (ok, tot) => !tot ? 'nd' : ok === tot ? 'ok' : ok / tot >= .95 ? 'warn' : 'ko';
function barreGiorni(st) {
  const s = st?.storico_sito || {}, out = [];
  for (let i = 29; i >= 0; i--) {
    const d = isoMenoGiorni(i).slice(0, 10), v = s[d], c = colorePct(v?.[0], v?.[1]);
    out.push(`<span class="hb ${c}" title="${new Date(d).toLocaleDateString('it-IT', {day: 'numeric', month: 'short'})}: ${v ? Math.round(v[0] / v[1] * 1000) / 10 + '% online' : 'nessun dato'}"></span>`);
  }
  return `<div class="hb-riga">${out.join('')}</div><div class="hb-leg"><span>30 giorni fa</span><span>oggi</span></div>`;
}
function battiti(st) {
  const p = (st?.storico_ms || []).slice(-48);
  if (!p.length) return '';
  return `<div class="hb-riga fine">${Array.from({length: 48 - p.length}, () => '<span class="hb nd"></span>').join('')}${p.map(x => `<span class="hb ${x.ok ? 'ok' : 'ko'}" title="${esc(oraBreve(x.t))}: ${x.ok ? 'online' : 'non raggiungibile'}${x.ms != null ? ' · ' + fmtMs(x.ms) : ''}"></span>`).join('')}</div><div class="hb-leg"><span>ultimi ${p.length} controlli</span><span>adesso</span></div>`;
}
VISTE.stato = async el => {
  el.innerHTML = `${intesta('Stato', 'Siti e pagine social in un colpo d’occhio', `<button class="btn" id="mo-agg">Aggiorna</button>`)}<div id="mo-corpo"><p class="mute">Carico…</p></div>`;
  $('#mo-agg').onclick = () => mostra();
  const [pj, pg] = await Promise.all([leggiProgetti(), S.pagine.length ? infoPagine() : []]);
  S.progetti = pj;
  const conSito = pj.filter(x => x.stato?.controlli?.sito);
  const giu = conSito.filter(x => !x.stato.controlli.sito.ok);
  const problemi = [];
  pj.forEach(x => Object.entries(x.stato?.controlli || {}).forEach(([k, c]) => { if (c && c.ok === false && k !== 'sito') problemi.push({dove: x.dati.nome || x.slug, cosa: c.titolo || k, det: c.dettaglio || '', pj: x.slug}); }));
  pg.forEach(x => { if (x.v && x.v.ok === false) problemi.push({dove: x.p.dati.nome, cosa: 'Collegamenti', det: (x.v.controlli || []).filter(c => !c.ok).map(c => c.nome).join(', '), pg: x.p.slug}); if (x.errori.length) problemi.push({dove: x.p.dati.nome, cosa: `${x.errori.length} contenuti non usciti`, det: 'ultimi 3 giorni', pg: x.p.slug}); });
  const livello = giu.length ? 'ko' : problemi.length ? 'warn' : 'ok';
  const titolo = giu.length ? `${giu.map(x => x.dati.nome).join(', ')} offline` : problemi.length ? `Tutto online · ${problemi.length} ${problemi.length === 1 ? 'cosa' : 'cose'} da controllare` : 'Tutto funziona';
  const ultimo = pj.map(x => x.stato?.aggiornato).filter(Boolean).sort().pop();
  const up = conSito.map(x => x.stato.uptime_30).filter(v => v != null);
  const tutti = pj.flatMap(x => (x.stato?.storico_ms || []).filter(p => p.ms != null && Date.parse(p.t) > Date.now() - 864e5).map(p => p.ms));
  const email = pj.reduce((a, x) => a + (x.stato?.controlli?.email?.non_lette || 0), 0);
  const attive = pg.filter(x => x.p.dati.attivo !== false).length;
  const costiTot = {anno: 0, rinnovi: []};
  pj.forEach(x => { const cc = calcolaCosti(x.dati); costiTot.anno += cc.anno; cc.rinnovi.forEach(r => costiTot.rinnovi.push({...r, pj: x})); });
  costiTot.rinnovi.sort((a, b) => a.data - b.data);
  const giorniA = (c, re) => { const m = (c?.dettaglio || '').match(re); return m ? +m[1] : null; };
  $('#mo-corpo').innerHTML = `
    <div class="card banner-stato ${livello}"><span class="pulsa ${livello}"></span><div><b>${esc(titolo)}</b><span>${ultimo ? `Ultimo controllo ${esc(quandoBreve(ultimo))} · si ripete ogni 30 minuti` : 'In attesa del primo controllo'}</span></div></div>
    <div class="kpi">
      <div class="card"><span>Siti online</span><b>${conSito.length - giu.length}<small> / ${conSito.length}</small></b></div>
      <div class="card"><span>Online 30 giorni</span><b>${up.length ? (up.reduce((a, b) => a + b, 0) / up.length).toFixed(2).replace('.', ',') + '%' : '—'}</b></div>
      <div class="card"><span>Pagine social attive</span><b>${attive}<small> / ${pg.length}</small></b></div>
      <div class="card"><span>Email da leggere</span><b>${email}</b></div>
      ${costiTot.anno ? `<div class="card"><span>Costi all'anno</span><b>${euro(costiTot.anno)}</b></div>` : ''}
    </div>
    <div class="griglia2">
      <div class="colonna">
        <div class="card"><div class="card-testa"><h3>Siti</h3><span class="piccolo-t">${tutti.length ? 'risposta media 24 h: ' + fmtMs(tutti.reduce((a, b) => a + b, 0) / tutti.length) : ''}</span></div>
          ${pj.length ? pj.map(x => {
            const c = x.stato?.controlli || {}, on = c.sito ? c.sito.ok : null, cl = on == null ? 'nd' : on ? 'ok' : 'ko';
            const hs = giorniA(c.https, /tra (\d+) giorni/), dm = giorniA(c.dominio, /tra (\d+) giorni/);
            return `<div class="monitor" data-mpj="${esc(x.slug)}">
              <div class="mon-testa"><span class="pallino ${cl}"></span><div class="mon-nome"><b>${esc(x.dati.nome || x.slug)}</b><span>${esc(x.dati.dominio || '')}</span></div>
                <span class="badge ${cl === 'nd' ? '' : cl}">${on == null ? 'In attesa' : on ? 'Online' : 'Offline'}</span><b class="mon-pct">${x.stato?.uptime_30 != null ? String(x.stato.uptime_30).replace('.', ',') + '%' : ''}</b></div>
              ${barreGiorni(x.stato)}${battiti(x.stato)}
              <div class="chips">${c.sito?.bloccato ? '<span class="chip">🛡️ anti-bot attivo</span>' : c.sito?.ms ? `<span class="chip">⚡ ${fmtMs(c.sito.ms)}</span>` : ''}
                ${hs != null ? `<span class="chip ${hs < 15 ? 'ko' : ''}">🔒 HTTPS ${hs} g</span>` : ''}${dm != null ? `<span class="chip ${dm < 30 ? 'ko' : ''}">🌐 dominio ${dm} g</span>` : ''}
                ${c.velocita?.punteggio != null ? `<span class="chip">🚀 ${c.velocita.punteggio}/100</span>` : ''}${c.email?.non_lette ? `<span class="chip">📧 ${c.email.non_lette}</span>` : ''}
                ${x.dati.blocco_bot && (x.dati.sito || x.dati.dominio) ? `<span class="chip" data-disp="${esc(x.dati.sito || 'https://' + x.dati.dominio)}">📱 provo dal telefono…</span>` : ''}</div>
            </div>`;
          }).join('') : '<div class="vuoto">Nessun progetto. Aggiungilo da Progetti.</div>'}
        </div>
        <div class="card"><div class="card-testa"><h3>Tempo di risposta</h3>${pj.length > 1 ? `<div class="selettore piccolo"><select id="mo-sel">${pj.map(x => `<option value="${esc(x.slug)}">${esc(x.dati.nome || x.slug)}</option>`).join('')}</select></div>` : ''}</div><div id="mo-graf"></div></div>
      </div>
      <div class="colonna">
        <div class="card"><div class="card-testa"><h3>Da controllare</h3><span class="badge ${problemi.length ? 'warn' : 'ok'}">${problemi.length || 'Niente'}</span></div>
          ${problemi.length ? `<ul class="controlli">${problemi.map(x => `<li class="ko" data-vai-pj="${esc(x.pj || '')}" data-vai-pg="${esc(x.pg || '')}"><span class="esito">!</span><div><b>${esc(x.dove)} · ${esc(x.cosa)}</b><div>${esc(x.det)}</div></div></li>`).join('')}</ul>` : '<div class="vuoto">Nessun problema aperto 👌</div>'}
        </div>
        ${costiTot.rinnovi.length ? `<div class="card"><div class="card-testa"><h3>Prossimi rinnovi</h3><span class="piccolo-t">${euro(costiTot.anno)} all'anno</span></div>
          ${costiTot.rinnovi.slice(0, 5).map(r => `<div class="mail2" data-vai-pj="${esc(r.pj.slug)}" style="cursor:pointer"><b class="${r.giorni <= 7 ? 'rosso-t' : ''}">${r.giorni === 0 ? 'oggi' : r.giorni === 1 ? 'domani' : 'tra ' + r.giorni + ' g'}</b><span>${esc(r.pj.dati.nome || r.pj.slug)} · ${esc(r.nome)}</span><time>${euro(r.importo)}</time></div>`).join('')}</div>` : ''}
        <div class="card"><div class="card-testa"><h3>Pagine social</h3></div>
          ${pg.length ? pg.map(x => {
            const d = x.p.dati, cl = d.attivo === false ? 'nd' : x.errori.length || x.v?.ok === false ? 'warn' : 'ok';
            const pr = x.futuri[0];
            return `<div class="monitor cliccabile" data-mpg="${esc(x.p.slug)}"><div class="mon-testa"><span class="pallino ${cl}"></span><div class="mon-nome"><b>${esc(d.nome || x.p.slug)}</b><span>${d.attivo === false ? 'spenta' : pr ? 'prossimo ' + esc(new Date(pr.quando.replace(' ', 'T')).toLocaleString('it-IT', {weekday: 'short', hour: '2-digit', minute: '2-digit'})) : 'niente in programma'}</span></div>
              <b class="mon-pct">${x.oggiTot ? `${x.oggiOk}/${x.oggiTot}` : ''}</b></div>
              <div class="piatt"><span class="pf ig ${x.v?.instagram || d.page_id ? 'on' : ''}"><i></i>Instagram</span><span class="pf fb ${d.page_id ? 'on' : ''}"><i></i>Facebook</span><span class="pf tt ${x.t?.collegato ? 'on' : ''}"><i></i>TikTok</span>
              ${x.oggiTot ? `<span class="chip">oggi usciti ${x.oggiOk} su ${x.oggiTot}</span>` : ''}${x.errori.length ? `<span class="chip ko">${x.errori.length} non usciti</span>` : ''}</div></div>`;
          }).join('') : '<div class="vuoto">Nessuna pagina social.</div>'}
        </div>
      </div>
    </div>`;
  const graf = slug => graficoTempi((pj.find(x => x.slug === slug)?.stato?.storico_ms) || [], $('#mo-graf'));
  const conDati = pj.find(x => (x.stato?.storico_ms || []).some(p => p.ms != null)) || pj[0];
  if (conDati) { if ($('#mo-sel')) { $('#mo-sel').value = conDati.slug; $('#mo-sel').onchange = e => graf(e.target.value); } graf(conDati.slug); }
  else $('#mo-graf').innerHTML = '<div class="vuoto">Nessun sito da misurare.</div>';
  const scelto = pj.find(x => x.slug === ($('#mo-sel')?.value || conDati?.slug));
  if (scelto?.dati.blocco_bot) $('#mo-graf').insertAdjacentHTML('beforeend', '<p class="piccolo-t" style="margin:10px 0 0">Questo sito ha la protezione anti-bot: il motore vede se è online, ma il tempo di risposta vero lo misura solo il tuo dispositivo (chip 📱).</p>');
  $$('[data-disp]', el).forEach(ch => provaDalDispositivo(ch.dataset.disp).then(r => { ch.innerHTML = '📱 ' + r.replace(/<[^>]+>/g, '').replace('dal tuo dispositivo', 'dal telefono'); }));
  $$('[data-mpj]', el).forEach(b => b.onclick = e => { if (e.target.closest('[data-disp]')) return; S.progetto = b.dataset.mpj; vai('progetto'); });
  $$('[data-mpg]', el).forEach(b => b.onclick = () => apriPagina(b.dataset.mpg));
  $$('[data-vai-pj],[data-vai-pg]', el).forEach(b => b.onclick = () => { if (b.dataset.vaiPj) { S.progetto = b.dataset.vaiPj; vai('progetto'); } else if (b.dataset.vaiPg) apriPagina(b.dataset.vaiPg); });
};

VISTE.pagine = async el => {
  el.innerHTML = `${intesta('Pagine social', 'Instagram, Facebook e TikTok di ogni pagina: scegli quella da gestire', `<button class="btn primario" id="pg-nuova">${icona('plus')}Nuova pagina</button>`)}
    ${S.pagine.length > 1 ? `<div class="salta"><div class="selettore"><select id="pg-salta" aria-label="Vai a una pagina"><option value="">Vai a una pagina…</option>${S.pagine.map(p => `<option value="${esc(p.slug)}">${esc(p.dati.nome || p.slug)}</option>`).join('')}</select></div></div>` : ''}
    <div id="pg-elenco"><p class="mute">Carico…</p></div>`;
  $('#pg-nuova').onclick = () => vai('nuova');
  if ($('#pg-salta')) $('#pg-salta').onchange = e => e.target.value && apriPagina(e.target.value);
  if (!S.pagine.length) { $('#pg-elenco').innerHTML = `<div class="card"><div class="vuoto">Nessuna pagina collegata. Premi “Nuova pagina” e segui i passi.</div></div>`; return; }
  const ora = adessoStr();
  const info = await Promise.all(S.pagine.map(async p => {
    const pp = percorsi(p);
    const [ve, tk, cal] = await Promise.all([leggiFile(`account/${p.slug}/verifica.json`), leggiFile(`account/${p.slug}/tiktok.json`), leggiFile(pp.calendario)].map(x => x.catch(() => ({testo: null}))));
    let voci = []; try { voci = (jsyaml.load(cal.testo || '') || {}).contenuti || []; } catch {}
    const futuri = voci.map(v => ({...v, quando: String(v.quando)})).filter(v => v.quando >= ora).sort((a, b) => a.quando.localeCompare(b.quando));
    let v = null, t = null; try { v = ve.testo ? JSON.parse(ve.testo) : null; } catch {} try { t = tk.testo ? JSON.parse(tk.testo) : null; } catch {}
    return {p, v, t, futuri};
  }));
  $('#pg-elenco').innerHTML = `<div class="griglia-pj">${info.map(({p, v, t, futuri}) => {
    const d = p.dati, acceso = d.attivo !== false, meta = v ? v.controlli?.[0]?.ok !== false : !!d.page_id;
    const [cls, txt] = !acceso ? ['', 'Spenta'] : v && v.ok === false ? ['warn', 'Da controllare'] : ['ok', 'Attiva'];
    const pr = futuri[0];
    const quando = pr ? new Date(pr.quando.replace(' ', 'T')).toLocaleString('it-IT', {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}) : '';
    return `<div class="card card-pj" data-pg="${esc(p.slug)}" role="button" tabindex="0">
      <div class="card-testa"><h3>${esc(d.nome || p.slug)}</h3><span class="badge ${cls}">${txt}</span></div>
      <div class="piatt">
        <span class="pf ig ${meta && (v?.instagram || d.page_id) ? 'on' : ''}"><i></i>Instagram${v?.instagram ? ' @' + esc(v.instagram) : ''}</span>
        <span class="pf fb ${meta && d.page_id ? 'on' : ''}"><i></i>Facebook</span>
        <span class="pf tt ${t?.collegato ? 'on' : ''}"><i></i>TikTok${t?.collegato && t.username ? ' @' + esc(t.username) : t?.collegato ? '' : ' · da collegare'}</span>
      </div>
      <div class="chips"><span class="chip">📅 ${futuri.length} programmati</span>${futuri.filter(x => x.quando.startsWith(oggi())).length ? `<span class="chip">Oggi ${futuri.filter(x => x.quando.startsWith(oggi())).length}</span>` : ''}</div>
      <div class="prossimo">${pr ? `Prossimo: <b>${esc((pr.tipo ? pr.tipo[0].toUpperCase() + pr.tipo.slice(1) : "Contenuto") + (pr.etichetta ? " · " + pr.etichetta : ""))}</b> · ${esc(quando)}` : 'Nessun contenuto programmato'}</div>
      <div class="riga-btn" style="margin-top:12px">${VISTE_PAGINA.map(([vv, ic, tt]) => `<button class="btn piccolo" data-pg-v="${vv}">${icona(ic)}${tt}</button>`).join('')}</div>
    </div>`;
  }).join('')}</div>`;
  $$('[data-pg]', el).forEach(c => {
    c.onclick = e => { const b = e.target.closest('[data-pg-v]'); apriPagina(c.dataset.pg, b ? b.dataset.pgV : 'panoramica'); };
    c.onkeydown = e => { if (e.key === 'Enter') apriPagina(c.dataset.pg); };
  });
};

/* Tema chiaro / scuro */
function temaAttuale() {
  const t = document.documentElement.dataset.tema;
  return t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'scuro' : 'chiaro');
}
function aggiornaTema() {
  const scuro = temaAttuale() === 'scuro';
  $$('.btn-tema').forEach(b => { $('use', b).setAttribute('href', scuro ? '#i-sun' : '#i-moon'); const sp = $('span', b); if (sp) sp.textContent = scuro ? 'Tema chiaro' : 'Tema scuro'; b.title = scuro ? 'Passa al tema chiaro' : 'Passa al tema scuro'; });
  const m = $('#meta-tema'); if (m) m.content = scuro ? '#0e1015' : '#f6f7f9';
}
function cambiaTema() {
  const nuovo = temaAttuale() === 'scuro' ? 'chiaro' : 'scuro';
  document.documentElement.dataset.tema = nuovo;
  try { localStorage.setItem('sm-tema', nuovo); } catch {}
  aggiornaTema();
}
$$('.btn-tema').forEach(b => b.onclick = cambiaTema);
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', aggiornaTema);
aggiornaTema();

async function entra() {
  $('#login').hidden = true; $('#app').hidden = false;
  $('#vista').innerHTML = '<p class="mute">Carico…</p>';
  await caricaPagine();
  let pref = null; try { pref = localStorage.getItem('sm-pagina'); } catch {}
  await caricaPagina(S.pagine.some(p => p.slug === pref) ? pref : S.pagine[0]?.slug);
  const h = location.hash.slice(1); if (VISTE[h]) S.vista = h;
  mostra();
  completaTikTok();
}

let modoChiave = false;
function mostraModoChiave(si) {
  modoChiave = si; $('#lg-chiave').hidden = !si; $('#lg-pw').hidden = si;
  $('#lg-token').required = si; $('#lg-utente').required = $('#lg-password').required = !si;
  if (si) $('#lg-aiuto').open = true;
}
$('#lg-usa-chiave').onclick = () => { mostraModoChiave(true); $('#lg-token').focus(); };
$('#login-form').onsubmit = async e => {
  e.preventDefault();
  const errore = $('#lg-errore'), b = $('button[type=submit]', e.target); errore.hidden = true; b.disabled = true;
  try {
    if (modoChiave) { S.token = $('#lg-token').value.trim(); S.repo = $('#lg-repo').value.trim(); }
    else {
      if (!S.datiAccesso) throw new Error('Nome utente e password non sono ancora impostati: entra con la chiave GitHub');
      b.textContent = 'Controllo…';
      const d = await decifraAccesso(S.datiAccesso, $('#lg-utente').value, $('#lg-password').value);
      S.token = d.token; S.repo = d.repo;
    }
    try { await gh(''); }
    catch (x) {
      if (x.status === 401 && !modoChiave) throw new Error('La chiave GitHub salvata è scaduta: entra con una chiave nuova (sotto) e reimposta la password in Impostazioni');
      throw x;
    }
    if ($('#lg-ricorda').checked) try { localStorage.setItem('sm-accesso', JSON.stringify({token: S.token, repo: S.repo})); } catch {}
    $('#lg-password').value = '';
    await entra();
  } catch (x) {
    errore.textContent = x.status === 401 ? 'Chiave non valida o scaduta' : x.status === 404 ? 'Repository non trovato, oppure la chiave non ha accesso a questo repository' : x.message;
    errore.hidden = false;
  }
  b.disabled = false; b.textContent = 'Entra';
};
const esci = () => { try { localStorage.removeItem('sm-accesso'); } catch {} location.hash = ''; location.reload(); };
$('#btn-esci').onclick = esci;
function menuAltro() {
  const scuro = temaAttuale() === 'scuro';
  apri(`<h2>Altro</h2><div class="nav" style="margin-top:10px">
    <button data-m="nuova">${icona('plus')}Nuova pagina</button><button data-m="guida">${icona('book')}Guida</button>
    <button data-m="tema">${icona(scuro ? 'sun' : 'moon')}${scuro ? 'Tema chiaro' : 'Tema scuro'}</button><button data-m="esci">${icona('out')}Esci</button></div>
    <div class="riga-btn"><span class="spazio"></span><button class="btn" data-chiudi>Chiudi</button></div>`);
  $$('[data-m]').forEach(b => b.onclick = () => { chiudi(); const m = b.dataset.m; m === 'esci' ? esci() : m === 'tema' ? cambiaTema() : vai(m); });
}
$$('#schede button').forEach(b => b.onclick = () => b.dataset.v === 'altro' ? menuAltro() : vai(b.dataset.v));
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (VISTE[h] && h !== S.vista) { S.vista = h; mostra(); } });

prendiRitornoTikTok();
(async () => {
  let salvato = null; try { salvato = JSON.parse(localStorage.getItem('sm-accesso') || 'null'); } catch {}
  const datiAccesso = leggiAccesso();
  if (salvato?.token) {
    S.token = salvato.token; S.repo = salvato.repo;
    try { await gh(''); S.accesso = !!(await datiAccesso); await entra(); return; } catch {}
  }
  S.datiAccesso = await datiAccesso; S.accesso = !!S.datiAccesso;
  if (!S.datiAccesso) {
    mostraModoChiave(true);
    $('#lg-nota').textContent = 'Primo accesso: entra con la chiave GitHub, poi in Impostazioni scegli nome utente e password.';
    $('#lg-nota').hidden = false;
  } else mostraModoChiave(false);
  $('#login').hidden = false;
  (S.datiAccesso ? $('#lg-utente') : $('#lg-token')).focus();
})();
}
