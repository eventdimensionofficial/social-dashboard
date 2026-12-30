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
  token: '', repo: '', pagine: [], slug: '', vista: 'panoramica',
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
  const r = await fetch(`https://api.github.com/repos/${S.repo}${path}`, {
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
  const [cal, st, gr, an] = await Promise.all([
    leggiFile(pp.calendario), leggiFile(pp.stato), leggiFile(`account/${p.slug}/grafiche.json`), leggiGrande(`account/${p.slug}/anteprime.json`)]);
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
  if (res.every(r => r.s === 'ok')) return {cls: 'st-ok', txt: '✓ pubblicato'};
  if (res.some(r => r.s === 'errore' || r.s === 'bloccato')) return {cls: 'st-errore', txt: '✕ errore', err: res.filter(r => r.e).map(r => `${r.p}: ${r.e}`).join(' · ')};
  if (res.some(r => r.s === 'ok')) return {cls: 'st-errore', txt: '◐ in parte'};
  if (v.quando < adessoStr()) return {cls: 'st-errore', txt: 'non uscito'};
  return {cls: 'st-attesa', txt: 'programmato'};
}

// ------------------------------------------------------------------ viste
const VISTE = {};

VISTE.panoramica = async el => {
  const ora = adessoStr(), voci = S.cal.voci.slice().sort((a, b) => a.quando.localeCompare(b.quando));
  const prossimi = voci.filter(v => v.quando >= ora).slice(0, 6);
  const diOggi = voci.filter(v => v.quando.startsWith(oggi()));
  const errori = voci.filter(v => v.quando <= ora && v.quando >= isoMenoGiorni(3) && statoVoce(v).cls === 'st-errore');
  const futuri = voci.filter(v => v.quando >= ora);
  el.innerHTML = `
    <h1>${esc(S.acc.nome || S.slug)}</h1>
    <div class="numeri">
      <div class="numero"><b>${diOggi.filter(v => statoVoce(v).cls === 'st-ok').length}/${diOggi.length}</b><span>usciti oggi</span></div>
      <div class="numero"><b>${futuri.length}</b><span>in programma</span></div>
      <div class="numero"><b>${futuri.length ? esc(futuri[futuri.length - 1].quando.slice(8, 10) + '/' + futuri[futuri.length - 1].quando.slice(5, 7)) : '—'}</b><span>calendario coperto fino al</span></div>
      <div class="numero"><b>${S.grafiche.length}</b><span>grafiche disponibili</span></div>
    </div>
    <div class="eroe">
      <div class="pannello">
        <h3>Prossime uscite</h3>
        <div id="pr-elenco">${prossimi.map(rigaVoce).join('') || '<p class="mute">Niente in programma. Aggiungi contenuti dal Calendario.</p>'}</div>
      </div>
      <div class="pannello">
        <h3>Controlli</h3>
        <div class="interruttore"><div><b>Pubblicazione automatica</b><div class="piccolo-t">Interruttore generale, vale per tutte le pagine</div></div>
          <label class="sw"><input type="checkbox" id="sw-globale"><span></span></label></div>
        <div class="interruttore"><div><b>Questa pagina attiva</b><div class="piccolo-t">Spenta = il timer non pubblica per ${esc(S.acc.nome || S.slug)}</div></div>
          <label class="sw"><input type="checkbox" id="sw-pagina" ${S.acc.attivo !== false ? 'checked' : ''}><span></span></label></div>
        <div class="riga-btn">
          <button class="btn piccolo" data-run="check">Controlla collegamenti</button>
          <button class="btn piccolo" data-run="pubblica">Pubblica ora i contenuti in ritardo</button>
          <button class="btn piccolo" data-run="drive">Aggiorna grafiche da Drive</button>
        </div>
        <h3 style="margin-top:22px">Ultime esecuzioni</h3>
        <div id="esecuzioni" class="piccolo-t">Carico…</div>
      </div>
    </div>
    ${errori.length ? `<div class="pannello" style="margin-top:16px"><h3 class="errore">Da controllare</h3>${errori.slice(0, 8).map(rigaVoce).join('')}</div>` : ''}`;
  collegaVoci(el);
  leggiVariabile('PUBBLICAZIONE_ATTIVA').then(v => $('#sw-globale').checked = v === 'si').catch(() => {});
  $('#sw-globale').onchange = async e => {
    try { await scriviVariabile('PUBBLICAZIONE_ATTIVA', e.target.checked ? 'si' : 'no'); avviso(e.target.checked ? 'Pubblicazione automatica accesa' : 'Pubblicazione automatica spenta'); }
    catch (x) { e.target.checked = !e.target.checked; avviso('Non riuscito: ' + x.message, true); }
  };
  $('#sw-pagina').onchange = async e => {
    try { await salvaAccount({...S.acc, attivo: e.target.checked}, `${e.target.checked ? 'Attiva' : 'Disattiva'} ${S.slug}`); avviso('Salvato'); }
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
function isoMenoGiorni(n) { const d = new Date(Date.now() - n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} 00:00`; }
async function esecuzioni() {
  const box = $('#esecuzioni'); if (!box) return;
  try {
    const r = await gh(`/actions/workflows/${WORKFLOW}/runs?per_page=8`);
    box.innerHTML = `<table class="tab">${r.workflow_runs.map(w => {
      const t = new Date(w.created_at); const esito = w.status !== 'completed' ? '⏳ in corso' : w.conclusion === 'success' ? '✓ ok' : '✕ ' + w.conclusion;
      return `<tr><td>${t.toLocaleDateString('it-IT', {day: '2-digit', month: '2-digit'})} ${t.toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit'})}</td><td>${esc(w.event === 'schedule' ? 'timer' : 'avvio')}</td><td class="${w.conclusion === 'success' ? 'st-ok' : w.status === 'completed' ? 'st-errore' : ''}">${esito}</td><td><a href="${esc(w.html_url)}" target="_blank" rel="noopener">dettagli</a></td></tr>`;
    }).join('')}</table>`;
  } catch (e) { box.textContent = 'Non disponibili: ' + e.message; }
}

function rigaVoce(v) {
  const f = [].concat(v.file || []), st = statoVoce(v), img = f[0] && anteprima(f[0]);
  const passata = v.quando < adessoStr();
  return `<div class="voce ${passata ? 'passata' : ''}" data-id="${esc(v.id)}">
    <div class="ora">${esc(v.quando.slice(11, 16))}</div>
    ${img ? `<img class="mini" src="${esc(img)}" alt="" loading="lazy">` : `<div class="mini vuota">${f.length ? (f[0].endsWith('.mp4') || (S.grafiche.find(g => g.id === f[0]) || {}).tipo === 'video' ? 'video' : '—') : '—'}</div>`}
    <div><div class="tit">${esc(v.etichetta || nomeFile(f[0] || '') || v.id)}</div>
      <div class="sotto"><span class="pill t-${esc(v.tipo)}">${esc(TIPI[v.tipo] || v.tipo)}</span>${f.length > 1 ? `<span>${f.length} slide</span>` : ''}
      <span class="${st.cls}" title="${esc(st.err || '')}">${st.txt}</span>${v.quando.slice(0, 10) !== oggi() ? `<span>${esc(v.quando.slice(8, 10))}/${esc(v.quando.slice(5, 7))}</span>` : ''}</div></div>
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
    <h1>Calendario</h1>
    <div class="riga-btn" style="margin-top:0">
      <button class="btn primario" id="cal-nuovo">+ Nuovo contenuto</button>
      <button class="btn" id="cal-orari">Cambia un orario in blocco</button>
      <label class="check" style="margin:0 0 0 auto"><input type="checkbox" id="cal-passati" ${S.mostraPassati ? 'checked' : ''}> Mostra passati</label>
    </div>
    ${Object.entries(gruppi).map(([g, vv]) => `<div class="giorno">${esc(etichettaGiorno(g))} · ${vv.length} contenuti</div>${vv.map(rigaVoce).join('')}`).join('') || '<p class="mute" style="margin-top:20px">Nessun contenuto in programma.</p>'}`;
  collegaVoci(el);
  $('#cal-nuovo').onclick = () => editor(null);
  $('#cal-passati').onchange = e => { S.mostraPassati = e.target.checked; mostra(); };
  $('#cal-orari').onclick = () => orariInBlocco(orari);
};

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
        <label class="check" style="margin-top:6px"><input type="checkbox" id="ed-fb" ${d.piattaforme.includes('facebook') ? 'checked' : ''}> Facebook</label></div>
    </div>
    <label>Grafiche</label><div class="scelti" id="ed-scelti"></div>
    <div class="riga-btn" style="margin-top:8px"><button class="btn piccolo" id="ed-scegli">Scegli dalle grafiche</button></div>
    <label id="ed-l-testo">Testo del post<textarea id="ed-testo">${esc(d.testo || '')}</textarea></label>
    <div class="due">
      <label>Link (storie con sticker)<input id="ed-link" value="${esc(d.link || '')}" placeholder="https://…"></label>
      <label>Musica<input id="ed-musica" value="${esc(d.musica || '')}" placeholder="es. tendenza, house…"></label>
    </div>
    <label>Nome nel calendario (facoltativo)<input id="ed-etichetta" value="${esc(d.etichetta || '')}" placeholder="es. Offerta Capodanno"></label>
    <p class="piccolo-t">Post e storie: 1 grafica · Carosello: da 2 a 10 · Reel: 1 video · “Storia a mano”: arriva come notifica su ntfy e la pubblichi tu con sticker e musica.</p>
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
    const pf = [$('#ed-ig').checked && 'instagram', $('#ed-fb').checked && 'facebook'].filter(Boolean);
    return {...d, quando: `${$('#ed-data').value} ${$('#ed-ora').value}`, tipo: $('#ed-tipo').value, piattaforme: pf,
      testo: $('#ed-testo').value.trim(), link: $('#ed-link').value.trim(), musica: $('#ed-musica').value.trim(), etichetta: $('#ed-etichetta').value.trim()};
  };
  const valida = x => {
    if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(x.quando)) return 'Giorno e ora sono obbligatori';
    if (!x.piattaforme.length) return 'Scegli almeno Instagram o Facebook';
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
    <div>${esc(f.nome)}<br><span class="mute">${esc(f.percorso.slice(0, -1) || 'cartella principale')}</span>${u.has(f.id) ? '<br><span class="usata">nel calendario</span>' : ''}</div></button>`;
}
function scegliGrafiche(iniziali, fatto) {
  const sel = [...iniziali];
  apri(`<h2>Scegli le grafiche</h2><p class="piccolo-t">Tocca per selezionare, in ordine. Per un carosello scegline da 2 a 10.</p>${controlliGrafiche()}
    <div class="griglia" id="gs-griglia"></div><div class="riga-btn"><button class="btn primario" id="gs-ok">Usa le selezionate (<span id="gs-n">0</span>)</button><button class="btn fantasma" id="gs-annulla">Annulla</button></div>`);
  const u = usati();
  const disegna = () => {
    const lista = filtroGrafiche($('#gf-q').value, $('#gf-t').value, $('#gf-u').value === 'non' ? 'non' : $('#gf-u').value, $('#gf-c').value);
    $('#gs-griglia').innerHTML = lista.slice(0, 300).map(f => cardGrafica(f, sel.includes(f.id), u)).join('') || '<p class="mute">Nessuna grafica. Aggiornale da Drive nella Panoramica.</p>';
    $('#gs-n').textContent = sel.length;
    $$('[data-g]', $('#gs-griglia')).forEach(b => b.onclick = () => { const i = sel.indexOf(b.dataset.g); i < 0 ? sel.push(b.dataset.g) : sel.splice(i, 1); disegna(); });
  };
  ['gf-q', 'gf-t', 'gf-u', 'gf-c'].forEach(i => $('#' + i).oninput = disegna); disegna();
  const torna = s => { chiudi(); fatto(s); };
  $('#gs-ok').onclick = () => torna(sel); $('#gs-annulla').onclick = () => torna(iniziali);
}

VISTE.grafiche = async el => {
  el.innerHTML = `<h1>Grafiche</h1>
    <p class="mute">${S.grafiche.length} file dalla cartella Drive${S.acc.grafiche_repo ? ' e dal repository' : ''}. ${S.graficheAgg ? 'Elenco aggiornato il ' + new Date(S.graficheAgg).toLocaleString('it-IT', {dateStyle: 'short', timeStyle: 'short'}) + '.' : ''} Le nuove grafiche caricate su Drive compaiono da sole entro qualche ora, o subito con “Aggiorna da Drive”.</p>
    <div class="riga-btn" style="margin:0 0 10px"><button class="btn" id="gf-agg">Aggiorna da Drive</button></div>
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

VISTE.impostazioni = async el => {
  const pp = percorsi(S.pagine.find(p => p.slug === S.slug));
  const cfgF = await leggiFile(pp.config); const cfg = cfgF.testo ? jsyaml.load(cfgF.testo) || {} : {};
  const n = cfg.notifiche || {};
  const segreti = await elencoSegreti();
  const tok = S.acc.token_secret || `META_TOKEN_${S.slug.toUpperCase().replace(/-/g, '_')}`;
  el.innerHTML = `<h1>Impostazioni · ${esc(S.acc.nome || S.slug)}</h1>
    <div class="eroe">
      <form class="pannello" id="im-form">
        <h3>Pagina</h3>
        <label>Nome<input id="im-nome" value="${esc(S.acc.nome || '')}" required></label>
        <label>Cartella Drive delle grafiche (link o ID)<input id="im-drive" value="${esc(S.acc.drive_cartella || '')}"></label>
        <p class="piccolo-t">La cartella va condivisa come Visualizzatore con <span class="codice">${esc(S.motore.drive_email || "l'account di servizio Google")}</span></p>
        <label>ID Pagina Facebook (facoltativo)<input id="im-page" value="${esc(S.acc.page_id || '')}" placeholder="serve solo se il token vede più Pagine"></label>
        <h3 style="margin-top:22px">Notifiche (app ntfy)</h3>
        <label>Canale ntfy<input id="im-ntfy" value="${esc(n.canale || '')}" placeholder="es. ${esc(S.slug)}-${casuale(4)}"></label>
        <label class="check"><input type="checkbox" id="im-storie" ${n.storie_pubblicate !== false ? 'checked' : ''}> Avvisami appena esce una storia (per aggiungere musica o link)</label>
        <div class="riga-btn"><button class="btn primario" type="submit">Salva impostazioni</button></div>
      </form>
      <div class="pannello">
        <h3>Chiavi</h3>
        <p class="piccolo-t">Le chiavi vengono cifrate nel browser e salvate su GitHub: nessuno, nemmeno tu, può più rileggerle. Per cambiarle basta salvarne una nuova.</p>
        <label>Token Meta di questa pagina <span class="${segreti.includes(tok) ? 'st-ok' : 'st-errore'}">${segreti.includes(tok) ? '✓ salvato' : '✕ mancante'}</span>
          <input id="im-token" type="password" autocomplete="off" placeholder="EAA… (lascia vuoto per non cambiarlo)"></label>
        <div class="riga-btn"><button class="btn" id="im-salva-token" type="button">Salva token Meta</button></div>
        <label style="margin-top:20px">Account di servizio Google (comune a tutte le pagine) <span class="${segreti.includes('GOOGLE_SERVICE_ACCOUNT') ? 'st-ok' : 'st-errore'}">${segreti.includes('GOOGLE_SERVICE_ACCOUNT') ? '✓ salvato' : '✕ mancante'}</span>
          <textarea id="im-google" placeholder="Incolla qui tutto il file JSON solo se devi sostituirlo" style="min-height:80px"></textarea></label>
        <div class="riga-btn"><button class="btn" id="im-salva-google" type="button">Salva account Google</button></div>
        <p class="piccolo-t" style="margin-top:16px">Nome del secret per il token: <span class="codice">${esc(tok)}</span></p>
      </div>
    </div>`;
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
    const v = $('#im-token').value.trim(); if (!v) return avviso('Incolla il token', true);
    e.target.disabled = true;
    try { await salvaSegreto(tok, v); if (!S.acc.token_secret) await salvaAccount({...S.acc, token_secret: tok}, `Dashboard: token ${S.slug}`); $('#im-token').value = ''; avviso('Token salvato. Ora prova “Controlla collegamenti” nella Panoramica.'); mostra(); }
    catch (x) { avviso('Non riuscito: ' + x.message, true); }
    e.target.disabled = false;
  };
  $('#im-salva-google').onclick = async e => {
    const v = $('#im-google').value.trim(); try { JSON.parse(v); } catch { return avviso('Non è un file JSON valido', true); }
    if (!await conferma('Sostituire l\'account di servizio Google?', 'Vale per tutte le pagine. Le cartelle Drive vanno condivise con il nuovo indirizzo.')) return;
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
}
async function salvaMotore(dati) {
  const f = await leggiFile('motore.yaml');
  await scriviFile('motore.yaml', '# Impostazioni comuni a tutte le pagine\n' + jsyaml.dump(dati, {lineWidth: -1}), f.sha, 'Dashboard: impostazioni motore');
  S.motore = dati;
}

VISTE.nuova = async el => {
  const canale = `nuova-${casuale(5)}`;
  el.innerHTML = `<h1>Nuova pagina social</h1>
    <p class="mute">Aggiunge una pagina con la stessa pubblicazione automatica di ${esc((S.pagine[0] || {}).dati?.nome || 'Riviera Xperience')}. Prima prepara Instagram, Pagina Facebook e token: i passaggi sono nella <a href="#" id="nv-guida">Guida</a>.</p>
    <form class="pannello" id="nv-form" style="max-width:720px">
      <label>Nome della pagina<input id="nv-nome" required placeholder="es. Event Dimension"></label>
      <label>Nome tecnico (si crea da solo)<input id="nv-slug" required></label>
      <label>Cartella Drive delle grafiche (link o ID)<input id="nv-drive" placeholder="https://drive.google.com/drive/folders/…"></label>
      <p class="piccolo-t">Condividi la cartella come Visualizzatore con <span class="codice">${esc(S.motore.drive_email || "l'account di servizio Google")}</span></p>
      <label>Token Meta della pagina (utente di sistema)<input id="nv-token" type="password" autocomplete="off" placeholder="EAA…"></label>
      <label>ID Pagina Facebook (facoltativo)<input id="nv-page"></label>
      <label>Canale ntfy per le notifiche<input id="nv-ntfy" value="${canale}"></label>
      <label class="check"><input type="checkbox" id="nv-attiva"> Attiva subito la pubblicazione automatica</label>
      <p id="nv-err" class="errore" hidden></p>
      <div class="riga-btn"><button class="btn primario" type="submit">Crea pagina</button></div>
    </form>`;
  $('#nv-guida').onclick = e => { e.preventDefault(); vai('guida'); };
  $('#nv-nome').oninput = e => { $('#nv-slug').value = slugify(e.target.value); $('#nv-ntfy').value = `${slugify(e.target.value).slice(0, 20) || 'nuova'}-${canale.split('-').pop()}`; };
  $('#nv-form').onsubmit = async e => {
    e.preventDefault(); const b = $('button[type=submit]', e.target);
    const slug = $('#nv-slug').value.trim(), nome = $('#nv-nome').value.trim();
    const err = m => { $('#nv-err').textContent = m; $('#nv-err').hidden = false; };
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) return err('Nome tecnico: solo lettere minuscole, numeri e trattini');
    if (S.pagine.some(p => p.slug === slug)) return err('Esiste già una pagina con questo nome tecnico');
    b.disabled = true;
    try {
      const tok = `META_TOKEN_${slug.toUpperCase().replace(/-/g, '_')}`;
      const acc = {nome, attivo: $('#nv-attiva').checked, token_secret: tok, page_id: $('#nv-page').value.trim(), drive_cartella: idDrive($('#nv-drive').value)};
      if ($('#nv-token').value.trim()) await salvaSegreto(tok, $('#nv-token').value.trim());
      await scriviFile(`account/${slug}/account.yaml`, '# Pagina gestita dal motore. Si modifica dalla dashboard (scheda Impostazioni).\n' + jsyaml.dump(acc, {lineWidth: -1}), null, `Dashboard: nuova pagina ${slug}`);
      await scriviFile(`account/${slug}/config.yaml`, '# Impostazioni della pagina (modificabili dalla dashboard)\n' + jsyaml.dump({notifiche: {server: 'https://ntfy.sh', canale: $('#nv-ntfy').value.trim(), storie_pubblicate: true, minuti_modifica: 15}}, {lineWidth: -1}), null, `Dashboard: notifiche ${slug}`);
      await scriviFile(`account/${slug}/calendario.yaml`, `# Calendario di ${nome}: si gestisce dalla dashboard (scheda Calendario)\n\nfuso_orario: Europe/Rome\ncontenuti: []\n`, null, `Dashboard: calendario ${slug}`);
      await scriviFile(`account/${slug}/stato.json`, '{}\n', null, `Dashboard: storico ${slug}`);
      await caricaPagine(); riempiSelettore(); await caricaPagina(slug); $('#sel-pagina').value = slug;
      if (acc.drive_cartella) await avvia('drive', {pagina: slug}).catch(() => {});
      if ($('#nv-token').value.trim()) setTimeout(() => avvia('check', {pagina: slug}).catch(() => {}), 4000);
      apri(`<h2>Pagina “${esc(nome)}” creata ✓</h2><ol class="passi">
        <li>Condividi la cartella Drive come <b>Visualizzatore</b> con <span class="codice">${esc(S.motore.drive_email || "l'account di servizio Google")}</span>.</li>
        <li>Sul telefono, in ntfy, iscriviti al canale <span class="codice">${esc($('#nv-ntfy').value.trim())}</span>.</li>
        <li>Tra 2-3 minuti guarda “Ultime esecuzioni” nella Panoramica: il controllo deve mostrare la Pagina e l'Instagram giusti.</li>
        <li>Aggiungi i contenuti dal <b>Calendario</b>, poi accendi la pagina nella Panoramica.</li></ol>
        <div class="riga-btn"><button class="btn primario" data-chiudi>Vai alla Panoramica</button></div>`);
      vai('panoramica');
    } catch (x) { err('Non riuscito: ' + x.message); }
    b.disabled = false;
  };
};

VISTE.guida = async el => {
  const email = S.motore.drive_email || "l'indirizzo dell'account di servizio Google";
  el.innerHTML = `<div class="guida"><h1>Guida</h1>
  <p>Come funziona: ogni 30 minuti (dalle 8 alle 23) <b>cron-job.org</b> avvia il motore su GitHub, che per ogni pagina attiva guarda il calendario e pubblica quello che è in orario. Questa dashboard modifica calendario, impostazioni e chiavi.</p>
  <h3>Aggiungere una nuova pagina social</h3>
  <ol class="passi">
    <li><b>Instagram professionale.</b> Crea il profilo e passalo ad account professionale → <b>Business</b> (non Creator: solo così le API pubblicano le storie).</li>
    <li><b>Pagina Facebook.</b> Creala e collegala all'Instagram: Pagina → Impostazioni → Account collegati → Instagram. Controlla in Meta Business Suite che si vedano entrambi.</li>
    <li><b>Token Meta.</b> Su <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noopener">business.facebook.com/settings/system-users</a>: puoi riusare l'utente di sistema esistente o crearne uno nuovo. Assegnagli con controllo completo la nuova <b>Pagina</b>, il nuovo <b>Instagram</b> e l'app <b>Publisher</b>.
      Poi <b>Genera nuovo token</b>, scadenza <b>Mai</b>, con i permessi <code>instagram_basic</code>, <code>instagram_content_publish</code>, <code>pages_show_list</code>, <code>pages_read_engagement</code>, <code>pages_manage_posts</code>, <code>business_management</code>. Copialo.
      <br><span class="piccolo-t">Se il token vede più Pagine, nella dashboard va indicato l'ID della Pagina.</span></li>
    <li><b>Cartella Drive.</b> Crea una cartella con le grafiche (anche con sottocartelle) e condividila come <b>Visualizzatore</b> con <span class="codice">${esc(email)}</span>, togliendo “Invia notifica”.</li>
    <li><b>ntfy.</b> Nell'app ntfy iscriviti al canale che la dashboard propone per la pagina (server ntfy.sh).</li>
    <li><b>Crea la pagina.</b> Scheda <b>+ Nuova pagina</b>: nome, link della cartella Drive, token, canale ntfy. La dashboard crea tutto, salva il token cifrato e lancia il primo controllo.</li>
    <li><b>Calendario.</b> Nella scheda Calendario aggiungi i contenuti scegliendo le grafiche con l'anteprima. Quando sei pronto, accendi la pagina nella Panoramica.</li>
  </ol>
  <p>Non serve toccare GitHub né cron-job.org: il timer esistente lavora già per tutte le pagine.</p>
  <h3>Uso di tutti i giorni</h3>
  <ul>
    <li><b>Calendario:</b> aggiungi, modifica, duplica o elimina contenuti. “Cambia un orario in blocco” sposta per esempio tutte le storie delle 15:30 alle 16:00.</li>
    <li><b>Grafiche:</b> le nuove grafiche caricate su Drive compaiono da sole entro qualche ora (o subito con “Aggiorna da Drive”). Tocca una grafica per programmarla.</li>
    <li><b>Storie con link o musica:</b> appena una storia esce arriva la notifica su ntfy. Per le storie che vuoi pubblicare tu con sticker, usa il tipo “Storia a mano”: arriva la notifica con la grafica pronta.</li>
    <li><b>Pubblica ora:</b> su ogni contenuto non ancora uscito c'è il pulsante per mandarlo subito.</li>
    <li><b>Spegnere tutto:</b> interruttore “Pubblicazione automatica” nella Panoramica. Spegnere una sola pagina: interruttore “Questa pagina attiva”.</li>
  </ul>
  <h3>Regole di Instagram da ricordare</h3>
  <ul><li>Carosello: da 2 a 10 grafiche · Reel: un video · Storie: niente sticker via API.</li><li>Massimo 100 pubblicazioni Instagram ogni 24 ore per profilo.</li></ul>
  <h3>Chiavi e sicurezza</h3>
  <ul><li>La chiave di accesso GitHub di questa dashboard resta solo nel browser del dispositivo. Su un dispositivo non tuo, togli “Ricorda”.</li>
  <li>Token Meta e account Google sono salvati cifrati nei Secrets di GitHub: la dashboard può sostituirli, nessuno può rileggerli.</li></ul></div>`;
};

// ------------------------------------------------------------------ navigazione
function apri(html) { $('#modale-corpo').innerHTML = html; const m = $('#modale'); if (!m.open) m.showModal(); $$('[data-chiudi]', m).forEach(b => b.onclick = chiudi); }
function chiudi() { $('#modale').close(); }
function conferma(titolo, testo) {
  return new Promise(ok => {
    apri(`<h2>${esc(titolo)}</h2><p class="mute">${esc(testo || '')}</p><div class="riga-btn"><button class="btn primario" id="cf-si">Sì</button><button class="btn fantasma" id="cf-no">Annulla</button></div>`);
    $('#cf-si').onclick = () => { chiudi(); ok(true); }; $('#cf-no').onclick = () => { chiudi(); ok(false); };
  });
}
async function mostra() {
  const el = $('#vista');
  $$('#schede button').forEach(b => b.classList.toggle('attiva', b.dataset.v === S.vista));
  if (!S.pagine.length && !['nuova', 'guida'].includes(S.vista)) { el.innerHTML = '<h1>Nessuna pagina</h1><p>Crea la prima dalla scheda “+ Nuova pagina”.</p>'; return; }
  try { await VISTE[S.vista](el); } catch (e) { el.innerHTML = `<p class="errore">Errore: ${esc(e.message)}</p>`; }
}
function vai(v) { S.vista = v; location.hash = v; mostra(); }
async function ricarica() { await caricaPagine(); await caricaPagina(S.slug); riempiSelettore(); mostra(); }
function riempiSelettore() {
  $('#sel-pagina').innerHTML = S.pagine.map(p => `<option value="${esc(p.slug)}" ${p.slug === S.slug ? 'selected' : ''}>${esc(p.dati.nome || p.slug)}${p.dati.attivo === false ? ' (spenta)' : ''}</option>`).join('');
}

async function entra() {
  $('#login').hidden = true; $('#app').hidden = false;
  $('#vista').innerHTML = '<p class="mute">Carico…</p>';
  await caricaPagine();
  let pref = null; try { pref = localStorage.getItem('sm-pagina'); } catch {}
  await caricaPagina(S.pagine.some(p => p.slug === pref) ? pref : S.pagine[0]?.slug);
  riempiSelettore();
  const h = location.hash.slice(1); if (VISTE[h]) S.vista = h;
  mostra();
}

$('#login-form').onsubmit = async e => {
  e.preventDefault();
  S.token = $('#lg-token').value.trim(); S.repo = $('#lg-repo').value.trim();
  const errore = $('#lg-errore'); errore.hidden = true;
  try {
    await gh('');
    if ($('#lg-ricorda').checked) try { localStorage.setItem('sm-accesso', JSON.stringify({token: S.token, repo: S.repo})); } catch {}
    await entra();
  } catch (x) {
    errore.textContent = x.status === 401 ? 'Chiave non valida o scaduta' : x.status === 404 ? 'Repository non trovato o chiave senza accesso al repository' : 'Errore: ' + x.message;
    errore.hidden = false;
  }
};
$('#btn-esci').onclick = () => { try { localStorage.removeItem('sm-accesso'); } catch {} location.reload(); };
$('#sel-pagina').onchange = async e => { $('#vista').innerHTML = '<p class="mute">Carico…</p>'; await caricaPagina(e.target.value); mostra(); };
$$('#schede button').forEach(b => b.onclick = () => vai(b.dataset.v));
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (VISTE[h] && h !== S.vista) { S.vista = h; mostra(); } });

(async () => {
  let salvato = null; try { salvato = JSON.parse(localStorage.getItem('sm-accesso') || 'null'); } catch {}
  if (salvato?.token) {
    S.token = salvato.token; S.repo = salvato.repo;
    try { await gh(''); await entra(); return; } catch {}
  }
  $('#login').hidden = false;
})();
}
