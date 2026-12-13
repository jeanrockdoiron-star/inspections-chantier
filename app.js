// Inspections chantier — app hors-ligne de relevé de déficiences sur plans.
// Tout reste sur l'appareil (IndexedDB). Aucune donnée n'est envoyée sur Internet.

const APP_VERSION = '1.0.0';

/* ---------- Outils ---------- */
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtDate = (ts) => { if (!ts) return ''; const d = new Date(ts); return d.toLocaleDateString('fr-CA', { year: 'numeric', month: 'long', day: 'numeric' }); };
const fmtISO = (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return fmtDate(new Date(y, m - 1, d).getTime()); };
const safeName = (s) => (s || 'projet').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._ -]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'projet';

const STATUTS = [
  { k: 'ouverte', label: 'Ouverte', color: '#d92d20' },
  { k: 'corrigee', label: 'Corrigée', color: '#f79009' },
  { k: 'verifiee', label: 'Vérifiée', color: '#12b76a' },
];
const statut = (k) => STATUTS.find((s) => s.k === k) || STATUTS[0];
const CATEGORIES = ['Obstruction', 'Dégagement sous les déflecteurs', 'Espacement des gicleurs', 'Supportage', 'Protection parasismique',
  'Tuyauterie / raccords', 'Type de gicleur / température', 'Vannes / signalisation', 'Gicleur endommagé / peint', 'Autre'];
const RESP = [{ k: 'gicleurs', label: 'Entrepreneur gicleurs' }, { k: 'general', label: 'Entrepreneur général' }];
const resp = (k) => RESP.find((r) => r.k === k) || RESP[0];
const CODE_SUGG = ['NFPA 13 (2019), art. ', 'CNB, art. ', 'CNPI, art. ', 'Devis, section '];

/* ---------- Base de données locale ---------- */
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('inspection-chantier', 1);
    r.onupgradeneeded = () => { const d = r.result; for (const s of ['projects', 'sheets', 'pins', 'blobs']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const doneP = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('Transaction annulée')); });
async function put(store, obj) { const d = await db(); const t = d.transaction(store, 'readwrite'); t.objectStore(store).put(obj); return doneP(t); }
async function putMany(store, arr) { const d = await db(); const t = d.transaction(store, 'readwrite'); const s = t.objectStore(store); arr.forEach((o) => s.put(o)); return doneP(t); }
async function get(store, id) { const d = await db(); return reqP(d.transaction(store).objectStore(store).get(id)); }
async function all(store) { const d = await db(); return reqP(d.transaction(store).objectStore(store).getAll()); }
async function del(store, id) { const d = await db(); const t = d.transaction(store, 'readwrite'); t.objectStore(store).delete(id); return doneP(t); }
async function delMany(store, ids) { if (!ids.length) return; const d = await db(); const t = d.transaction(store, 'readwrite'); const s = t.objectStore(store); ids.forEach((i) => s.delete(i)); return doneP(t); }

async function projectData(pid) {
  const [sheets, pins] = await Promise.all([all('sheets'), all('pins')]);
  return {
    sheets: sheets.filter((s) => s.projectId === pid).sort((a, b) => a.order - b.order),
    pins: pins.filter((p) => p.projectId === pid).sort((a, b) => a.num - b.num),
  };
}
async function touch(pid) { const p = await get('projects', pid); if (p) { p.modifiedAt = Date.now(); await put('projects', p); } }
async function askPersist() { try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) { /* rien */ } }

const urlCache = new Map();
async function blobURL(id) {
  if (!id) return '';
  if (urlCache.has(id)) return urlCache.get(id);
  const rec = await get('blobs', id);
  if (!rec) return '';
  const u = URL.createObjectURL(rec.blob);
  urlCache.set(id, u);
  return u;
}
function clearURLs() { for (const u of urlCache.values()) URL.revokeObjectURL(u); urlCache.clear(); }

/* ---------- Interface : messages, fenêtres ---------- */
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms); }
let busyEl;
function busy(msg) { if (!busyEl) { busyEl = h('div', { class: 'busy' }, h('div', {}, h('div', { class: 'spin' }), h('div', { class: 'msg' }))); document.body.append(busyEl); } $('.msg', busyEl).textContent = msg; }
function unbusy() { if (busyEl) { busyEl.remove(); busyEl = null; } }

function modal(build) {
  const panel = h('div', { class: 'panel' });
  const ov = h('div', { class: 'overlay' }, panel);
  const close = () => ov.remove();
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  build(panel, close);
  document.body.append(ov);
  return close;
}
function confirmBox(title, text, okLabel = 'Supprimer') {
  return new Promise((res) => {
    modal((p, close) => {
      p.append(h('h2', {}, title), h('p', {}, text),
        h('div', { class: 'actions' },
          h('button', { class: 'btn', onclick: () => { close(); res(false); } }, 'Annuler'),
          h('button', { class: 'btn primary', onclick: () => { close(); res(true); } }, okLabel)));
    });
  });
}
function field(label, input) { return h('label', { class: 'field' }, h('span', {}, label), input); }
function seg(options, value, onChange, colorOf) {
  const wrap = h('div', { class: 'seg' });
  const paint = () => [...wrap.children].forEach((b) => { const on = b.dataset.k === value; b.classList.toggle('on', on); b.style.background = on ? (colorOf ? colorOf(b.dataset.k) : '#1d2939') : '#fff'; });
  options.forEach((o) => wrap.append(h('button', { type: 'button', 'data-k': o.k, onclick: () => { value = o.k; paint(); onChange(o.k); } }, o.label)));
  paint();
  return wrap;
}
function filePicker(accept, multiple, onFiles, capture) {
  const inp = h('input', { type: 'file', class: 'file-hidden', accept, multiple: multiple || null, capture: capture || null });
  inp.addEventListener('change', () => { const f = [...inp.files]; inp.value = ''; if (f.length) onFiles(f); });
  return inp;
}
function showImage(url) {
  const el = h('div', { class: 'fullimg', onclick: () => el.remove() }, h('img', { src: url }));
  document.body.append(el);
}
async function deliverFile(blob, filename, title) {
  const file = new File([blob], filename, { type: blob.type });
  const url = URL.createObjectURL(blob);
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  modal((p, close) => {
    p.append(h('h2', {}, title), h('p', { class: 'muted' }, filename + ' (' + (blob.size / 1048576).toFixed(1) + ' Mo)'),
      h('div', { class: 'actions' },
        canShare ? h('button', { class: 'btn primary', onclick: async () => { try { await navigator.share({ files: [file], title: filename }); } catch (e) { /* annulé */ } } }, 'Partager / enregistrer') : null,
        h('a', { class: 'btn dark', href: url, download: filename, style: { textAlign: 'center', textDecoration: 'none' } }, 'Télécharger'),
        h('button', { class: 'btn', onclick: () => window.open(url, '_blank') }, 'Ouvrir')),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, 'Fermer')));
  });
}

/* ---------- Images ---------- */
const canvasBlob = (c, type = 'image/jpeg', q = 0.88) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Image impossible à créer'))), type, q));
function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Image illisible')); i.src = src; });
}
async function blobToImg(blob) { const u = URL.createObjectURL(blob); try { const i = await loadImg(u); return i; } finally { setTimeout(() => URL.revokeObjectURL(u), 1000); } }
function fitSize(w, h, max) { const s = Math.min(1, max / Math.max(w, h)); return [Math.round(w * s), Math.round(h * s)]; }
async function makeThumb(source, w, h) {
  const [tw, th] = fitSize(w, h, 480);
  const c = h2c(tw, th); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, tw, th); x.drawImage(source, 0, 0, tw, th);
  return canvasBlob(c, 'image/jpeg', 0.8);
}
function h2c(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
async function processPhoto(file) {
  const img = await blobToImg(file);
  const [w, h] = fitSize(img.naturalWidth, img.naturalHeight, 1600);
  const c = h2c(w, h); c.getContext('2d').drawImage(img, 0, 0, w, h);
  const blob = await canvasBlob(c, 'image/jpeg', 0.82);
  c.width = 0;
  return { id: uid(), blob, w, h };
}

/* ---------- Import de plans (PDF ou image) ---------- */
let pdfjsLib;
async function loadPdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import('./vendor/pdf.min.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', location.href).href;
  }
  return pdfjsLib;
}
const MAX_SIDE = 4096, MAX_AREA = 16e6;
async function saveSheet(projectId, name, canvas, order) {
  const w = canvas.width, hh = canvas.height;
  const img = await canvasBlob(canvas, 'image/jpeg', 0.9);
  const th = await makeThumb(canvas, w, hh);
  const imgId = uid(), thumbId = uid();
  await putMany('blobs', [{ id: imgId, blob: img, w, h: hh }, { id: thumbId, blob: th }]);
  await put('sheets', { id: uid(), projectId, name, order, imgId, thumbId, w, h: hh, createdAt: Date.now() });
}
async function importPlans(projectId, files) {
  const { sheets } = await projectData(projectId);
  let order = sheets.length ? Math.max(...sheets.map((s) => s.order)) + 1 : 0;
  let count = 0;
  try {
    for (const file of files) {
      const base = file.name.replace(/\.[^.]+$/, '');
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
        busy('Ouverture du PDF…');
        const lib = await loadPdfjs();
        const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false,
          standardFontDataUrl: new URL('./vendor/standard_fonts/', location.href).href }).promise;
        for (let i = 1; i <= pdf.numPages; i++) {
          busy(`Préparation de la page ${i} de ${pdf.numPages}…`);
          const page = await pdf.getPage(i);
          const v1 = page.getViewport({ scale: 1 });
          const scale = Math.min(MAX_SIDE / Math.max(v1.width, v1.height), Math.sqrt(MAX_AREA / (v1.width * v1.height)), 8);
          const vp = page.getViewport({ scale });
          const c = h2c(Math.floor(vp.width), Math.floor(vp.height));
          const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          await saveSheet(projectId, pdf.numPages > 1 ? `${base} p.${i}` : base, c, order++);
          c.width = 0; c.height = 0; page.cleanup(); count++;
        }
        await pdf.destroy();
      } else if (file.type.startsWith('image/')) {
        busy('Préparation de l\'image…');
        const img = await blobToImg(file);
        let [w, hh] = fitSize(img.naturalWidth, img.naturalHeight, MAX_SIDE);
        if (w * hh > MAX_AREA) { const k = Math.sqrt(MAX_AREA / (w * hh)); w = Math.floor(w * k); hh = Math.floor(hh * k); }
        const c = h2c(w, hh); const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hh); ctx.drawImage(img, 0, 0, w, hh);
        await saveSheet(projectId, base, c, order++); c.width = 0; count++;
      } else {
        toast(`« ${file.name} » n'est pas un PDF ni une image.`);
      }
    }
  } catch (e) {
    console.error(e); unbusy(); toast('Erreur à l\'import : ' + (e.message || e), 5000);
  }
  unbusy();
  if (count) { await touch(projectId); askPersist(); toast(count > 1 ? `${count} feuilles ajoutées` : '1 feuille ajoutée'); }
}

/* ---------- Navigation ---------- */
const S = { view: 'projects', projectId: null, sheetId: null, tab: 'sheets', filter: 'tous', focusPin: null };
function go(view, patch = {}, replace = false) {
  Object.assign(S, { focusPin: null }, patch, { view });
  const st = { ...S };
  if (replace) history.replaceState(st, ''); else history.pushState(st, '');
  render();
}
window.addEventListener('popstate', (e) => { if (e.state) { Object.assign(S, e.state, { focusPin: null }); render(); } });
let renderToken = 0;
async function render() {
  const token = ++renderToken;
  document.querySelectorAll('.overlay').forEach((o) => o.remove());
  const app = $('#app');
  const frag = h('div', { style: { display: 'contents' } });
  if (S.view !== 'sheet') viewer = null;
  if (S.view === 'projects') { clearURLs(); await renderProjects(frag); }
  else if (S.view === 'project') await renderProject(frag);
  else if (S.view === 'sheet') await renderSheet(frag);
  if (token !== renderToken) return;
  app.replaceChildren(frag);
  if (S.view === 'sheet' && viewer) viewer.init();
}

/* ---------- Écran : projets ---------- */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; if (S.view === 'projects') render(); });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

async function offlineReady() {
  try {
    if (!('serviceWorker' in navigator) || !('caches' in window)) return false;
    const keys = await caches.keys();
    for (const k of keys) { if (k.startsWith('inspection-') && await (await caches.open(k)).match('vendor/pdf.worker.min.mjs')) return true; }
  } catch (e) { /* rien */ }
  return false;
}

async function renderProjects(root) {
  const [projects, sheets, pins, ready] = await Promise.all([all('projects'), all('sheets'), all('pins'), offlineReady()]);
  projects.sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));
  const fileIn = filePicker('.json,application/json', false, (f) => importProject(f[0]));
  root.append(h('header', { class: 'bar' }, h('h1', {}, 'Inspections chantier')));
  const wrap = h('div', { class: 'wrap' });
  wrap.append(h('div', { class: 'card' },
    ready ? h('div', { class: 'ok' }, '✓ Prête à fonctionner hors-ligne') : h('div', { class: 'warn' }, '… Préparation du mode hors-ligne (garde Internet ouvert une minute)'),
    h('div', { class: 'muted' }, 'Tes plans, épingles et photos restent sur cet appareil. Exporte chaque projet après une inspection.')));
  if (!isStandalone()) {
    wrap.append(h('div', { class: 'card' }, h('h2', {}, 'Installer l\'app'),
      deferredInstall ? h('button', { class: 'btn primary', onclick: async () => { deferredInstall.prompt(); deferredInstall = null; } }, 'Installer sur cet appareil')
        : isIOS() ? h('ol', { class: 'steps' }, h('li', {}, 'Ouvre cette page dans Safari.'), h('li', {}, 'Touche le bouton Partager (carré avec une flèche).'), h('li', {}, 'Choisis « Sur l\'écran d\'accueil », puis « Ajouter ».'))
          : h('ol', { class: 'steps' }, h('li', {}, 'Dans Chrome, ouvre le menu ⋮.'), h('li', {}, 'Choisis « Installer l\'app » ou « Ajouter à l\'écran d\'accueil ».'))));
  }
  wrap.append(h('div', { class: 'row', style: { marginBottom: '12px' } },
    h('button', { class: 'btn primary', onclick: () => editProject(null) }, '+ Nouveau projet'),
    h('label', { class: 'btn' }, 'Importer un projet', fileIn)));
  if (!projects.length) {
    wrap.append(h('div', { class: 'card empty' }, h('p', {}, 'Aucun projet pour l\'instant.'),
      h('button', { class: 'btn dark', onclick: createDemo }, 'Créer le projet démo (plans fictifs)')));
  }
  for (const p of projects) {
    const pp = pins.filter((x) => x.projectId === p.id);
    const ns = sheets.filter((x) => x.projectId === p.id).length;
    const needExport = pp.length && (!p.exportedAt || (p.modifiedAt || 0) > p.exportedAt);
    wrap.append(h('div', { class: 'card proj', onclick: () => go('project', { projectId: p.id, tab: 'sheets', filter: 'tous' }) },
      h('div', { class: 'info' },
        h('div', { class: 'name' }, p.name || 'Sans nom'),
        h('div', { class: 'muted' }, [p.number, p.address].filter(Boolean).join(' · ') || ' '),
        h('div', { class: 'counts' },
          h('span', { class: 'badge', style: { background: '#344054' } }, `${ns} feuille${ns > 1 ? 's' : ''}`),
          ...STATUTS.map((s) => { const n = pp.filter((x) => x.status === s.k).length; return n ? h('span', { class: 'badge', style: { background: s.color } }, `${n} ${s.label.toLowerCase()}${n > 1 ? 's' : ''}`) : null; }),
          needExport ? h('span', { class: 'badge', style: { background: '#b54708' } }, 'À exporter') : null)),
      h('div', { style: { fontSize: '22px', color: '#98a2b3' } }, '›')));
  }
  if (projects.length && !projects.some((p) => p.demo)) wrap.append(h('div', { style: { textAlign: 'center', marginTop: '10px' } }, h('button', { class: 'btn', onclick: createDemo }, 'Ajouter le projet démo')));
  wrap.append(h('p', { class: 'muted', style: { textAlign: 'center', marginTop: '20px' } }, 'Version ' + APP_VERSION));
  root.append(wrap);
}

function editProject(p) {
  const isNew = !p;
  p = p || { id: uid(), name: '', number: '', address: '', gc: '', sprinkler: '', inspector: '', createdAt: Date.now() };
  const f = {};
  modal((panel, close) => {
    const inp = (k, label, ph) => field(label, (f[k] = h('input', { value: p[k] || '', placeholder: ph || '' })));
    panel.append(h('h2', {}, isNew ? 'Nouveau projet' : 'Infos du projet'),
      inp('name', 'Nom du projet', 'ex. École secondaire – Phase 2'),
      inp('number', 'N° de projet'), inp('address', 'Adresse'),
      inp('sprinkler', 'Entrepreneur gicleurs'), inp('gc', 'Entrepreneur général'),
      inp('inspector', 'Inspecteur (affiché sur le rapport)', 'ex. initiales ou titre'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: close }, 'Annuler'),
        h('button', { class: 'btn primary', onclick: async () => {
          for (const k in f) p[k] = f[k].value.trim();
          if (!p.name) { toast('Donne un nom au projet.'); return; }
          p.modifiedAt = Date.now(); await put('projects', p); askPersist(); close();
          if (isNew) go('project', { projectId: p.id, tab: 'sheets', filter: 'tous' }); else render();
        } }, 'Enregistrer')));
    setTimeout(() => f.name.focus(), 50);
  });
}

async function deleteProject(pid) {
  const p = await get('projects', pid);
  if (!(await confirmBox('Supprimer le projet?', `« ${p.name} » sera effacé de cet appareil avec ses plans, épingles et photos. Exporte-le avant si tu veux le garder.`))) return;
  const { sheets, pins } = await projectData(pid);
  await delMany('blobs', [...sheets.flatMap((s) => [s.imgId, s.thumbId]), ...pins.flatMap((x) => x.photoIds || [])]);
  await delMany('sheets', sheets.map((s) => s.id)); await delMany('pins', pins.map((x) => x.id)); await del('projects', pid);
  toast('Projet supprimé'); go('projects', {}, true);
}

/* ---------- Écran : un projet ---------- */
async function renderProject(root) {
  const p = await get('projects', S.projectId);
  if (!p) { S.view = 'projects'; return renderProjects(root); }
  const { sheets, pins } = await projectData(p.id);
  root.append(h('header', { class: 'bar' },
    h('button', { class: 'ib', 'aria-label': 'Retour', onclick: () => go('projects') }, '‹'),
    h('h1', {}, p.name),
    h('button', { class: 'ib', 'aria-label': 'Menu', onclick: () => projectMenu(p) }, '⋯')));
  const tabs = [['sheets', `Plans (${sheets.length})`], ['defs', `Déficiences (${pins.length})`], ['report', 'Rapport']];
  root.append(h('nav', { class: 'tabs' }, tabs.map(([k, l]) => h('button', { class: S.tab === k ? 'on' : '', onclick: () => go('project', { tab: k }, true) }, l))));
  const wrap = h('div', { class: 'wrap' });
  root.append(wrap);

  if (S.tab === 'sheets') {
    const inp = filePicker('application/pdf,.pdf,image/*', true, async (files) => { await importPlans(p.id, files); render(); });
    wrap.append(h('div', { class: 'row', style: { marginBottom: '12px' } }, h('label', { class: 'btn primary' }, '+ Importer un PDF ou une image', inp)));
    if (!sheets.length) wrap.append(h('div', { class: 'card empty' }, 'Importe le PDF des plans. Chaque page devient une feuille.'));
    const grid = h('div', { class: 'grid' });
    for (const s of sheets) {
      const sp = pins.filter((x) => x.sheetId === s.id);
      const open = sp.filter((x) => x.status === 'ouverte').length;
      const th = h('div', { class: 'thumb', onclick: () => go('sheet', { sheetId: s.id }) });
      blobURL(s.thumbId).then((u) => (th.style.backgroundImage = `url("${u}")`));
      grid.append(h('div', { class: 'sheet' }, th, h('div', { class: 'n', title: s.name }, s.name), h('div', { class: 'meta' },
        sp.length ? h('span', { class: 'badge', style: { background: open ? '#d92d20' : '#12b76a' } }, open ? `${open}/${sp.length}` : `${sp.length}`) : null,
        h('button', { 'aria-label': 'Renommer', onclick: () => renameSheet(s) }, '✎'),
        h('button', { 'aria-label': 'Supprimer', onclick: () => deleteSheet(s, sp) }, '🗑'))));
    }
    wrap.append(grid);
  } else if (S.tab === 'defs') {
    const filters = [['tous', 'Toutes'], ...STATUTS.map((s) => [s.k, s.label + 's'])];
    wrap.append(h('div', { class: 'chips' }, filters.map(([k, l]) => {
      const n = k === 'tous' ? pins.length : pins.filter((x) => x.status === k).length;
      return h('button', { class: 'chip' + (S.filter === k ? ' on' : ''), onclick: () => go('project', { filter: k }, true) }, `${l} (${n})`);
    })));
    const list = pins.filter((x) => S.filter === 'tous' || x.status === S.filter);
    if (!list.length) wrap.append(h('div', { class: 'card empty' }, pins.length ? 'Aucune déficience avec ce statut.' : 'Ouvre une feuille et touche « + Déficience » pour en ajouter.'));
    for (const x of list) {
      const sh = sheets.find((s) => s.id === x.sheetId);
      const img = (x.photoIds || []).length ? h('img', { alt: '' }) : null;
      if (img) blobURL(x.photoIds[0]).then((u) => (img.src = u));
      wrap.append(h('div', { class: 'def', onclick: () => go('sheet', { sheetId: x.sheetId, focusPin: x.id }) },
        h('div', { class: 'num', style: { background: statut(x.status).color } }, x.num),
        h('div', { class: 'txt' }, h('div', { class: 't1' }, x.category || 'Sans catégorie'),
          h('div', { class: 't2' }, `${sh ? sh.name : '?'} · ${resp(x.responsible).label}`),
          h('div', { class: 't2' }, x.description || '')), img));
    }
  } else {
    renderReportTab(wrap, p, sheets, pins);
  }
}

function projectMenu(p) {
  modal((panel, close) => {
    panel.append(h('h2', {}, p.name),
      h('button', { class: 'btn block', style: { marginBottom: '8px' }, onclick: () => { close(); editProject(p); } }, 'Infos du projet'),
      h('button', { class: 'btn block dark', style: { marginBottom: '8px' }, onclick: () => { close(); exportProject(p.id); } }, 'Exporter le projet (fichier de sauvegarde)'),
      h('button', { class: 'btn block danger', style: { marginBottom: '8px' }, onclick: () => { close(); deleteProject(p.id); } }, 'Supprimer de cet appareil'),
      h('button', { class: 'btn block', onclick: close }, 'Fermer'));
  });
}
function renameSheet(s) {
  modal((panel, close) => {
    const i = h('input', { value: s.name });
    panel.append(h('h2', {}, 'Nom de la feuille'), field('ex. FP-201 – Niveau 2', i),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, 'Annuler'),
        h('button', { class: 'btn primary', onclick: async () => { s.name = i.value.trim() || s.name; await put('sheets', s); await touch(s.projectId); close(); render(); } }, 'Enregistrer')));
    setTimeout(() => { i.focus(); i.select(); }, 50);
  });
}
async function deleteSheet(s, sp) {
  if (!(await confirmBox('Supprimer la feuille?', `« ${s.name} »${sp.length ? ` et ses ${sp.length} déficience(s)` : ''} seront effacées de cet appareil.`))) return;
  await delMany('blobs', [s.imgId, s.thumbId, ...sp.flatMap((x) => x.photoIds || [])]);
  await delMany('pins', sp.map((x) => x.id)); await del('sheets', s.id); await touch(s.projectId); render();
}

/* ---------- Visionneuse de plan ---------- */
let viewer = null;
async function renderSheet(root) {
  const sheet = await get('sheets', S.sheetId);
  if (!sheet) { S.view = 'project'; return renderProject(root); }
  const { sheets, pins } = await projectData(sheet.projectId);
  const src = await blobURL(sheet.imgId);

  const vp = h('div', { class: 'viewport' });
  const plan = h('div', { class: 'plan', style: { width: sheet.w + 'px', height: sheet.h + 'px' } }, h('img', { src, alt: sheet.name, draggable: 'false' }));
  const pinLayer = h('div', { style: { position: 'absolute', inset: '0' } });
  plan.append(pinLayer); vp.append(plan);
  const hint = h('div', { class: 'hint', hidden: true });
  vp.append(hint);
  const addBtn = h('button', { class: 'btn primary', style: { flex: '1' } }, '+ Déficience');
  const el = h('div', { class: 'viewer' },
    h('header', { class: 'bar' },
      h('button', { class: 'ib', 'aria-label': 'Retour', onclick: () => go('project', { projectId: sheet.projectId, tab: 'sheets' }) }, '‹'),
      h('select', { onchange: (e) => go('sheet', { sheetId: e.target.value }, true) }, sheets.map((s) => h('option', { value: s.id, selected: s.id === sheet.id || null }, s.name))),
      h('span', { style: { flex: '1' } })),
    vp,
    h('div', { class: 'tools' }, addBtn,
      h('button', { class: 'btn zoom', 'aria-label': 'Dézoomer', onclick: () => V.zoomBy(1 / 1.6) }, '−'),
      h('button', { class: 'btn zoom', 'aria-label': 'Zoomer', onclick: () => V.zoomBy(1.6) }, '+'),
      h('button', { class: 'btn zoom', 'aria-label': 'Plan entier', onclick: () => V.fit() }, '⤢')));
  root.append(el);

  const V = viewer = {
    s: 1, tx: 0, ty: 0, minS: 0.05, maxS: 3, mode: null, movingPin: null, sheet, pins: pins.filter((p) => p.sheetId === sheet.id), allPins: pins,
    apply() { plan.style.transform = `translate(${V.tx}px,${V.ty}px) scale(${V.s})`; plan.style.setProperty('--inv', 1 / V.s); },
    fit() {
      const r = vp.getBoundingClientRect();
      const s = Math.min(r.width / sheet.w, r.height / sheet.h) * 0.96;
      V.minS = s * 0.5; V.s = s; V.tx = (r.width - sheet.w * s) / 2; V.ty = (r.height - sheet.h * s) / 2; V.apply();
    },
    zoomAt(cx, cy, ns) {
      ns = clamp(ns, V.minS, V.maxS);
      const lx = (cx - V.tx) / V.s, ly = (cy - V.ty) / V.s;
      V.s = ns; V.tx = cx - lx * ns; V.ty = cy - ly * ns; V.apply();
    },
    zoomBy(f) { const r = vp.getBoundingClientRect(); V.zoomAt(r.width / 2, r.height / 2, V.s * f); },
    centerOn(p, s) { const r = vp.getBoundingClientRect(); V.s = clamp(s, V.minS, V.maxS); V.tx = r.width / 2 - p.x * sheet.w * V.s; V.ty = r.height / 2 - p.y * sheet.h * V.s; V.apply(); },
    drawPins() {
      pinLayer.replaceChildren(...V.pins.map((p) => h('button', {
        class: 'pin' + (S.focusPin === p.id ? ' focus' : ''), 'data-id': p.id, 'aria-label': 'Déficience ' + p.num,
        style: { left: p.x * 100 + '%', top: p.y * 100 + '%', background: statut(p.status).color } }, p.num)));
    },
    setMode(m, pin) {
      V.mode = m; V.movingPin = pin || null;
      el.classList.toggle('adding', !!m);
      addBtn.textContent = m === 'add' ? 'Annuler' : '+ Déficience';
      addBtn.className = m ? 'btn dark' : 'btn primary';
      hint.hidden = !m;
      hint.textContent = m === 'add' ? 'Touche le plan à l\'endroit de la déficience' : m === 'move' ? `Touche le nouvel endroit pour la n° ${pin.num}` : '';
    },
    init() {
      V.fit(); V.drawPins();
      if (S.focusPin) { const p = V.pins.find((x) => x.id === S.focusPin); if (p) { V.centerOn(p, Math.max(V.s * 4, 0.6)); openPinEditor(p); } }
    },
  };
  addBtn.onclick = () => V.setMode(V.mode ? null : 'add');

  // Gestes : déplacer (1 doigt), zoomer (2 doigts), toucher (ajouter / ouvrir)
  const pts = new Map(); let g = null;
  const rel = (e) => { const r = vp.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  vp.addEventListener('pointerdown', (e) => {
    if (e.target === hint) return;
    try { vp.setPointerCapture(e.pointerId); } catch (_) { /* rien */ }
    pts.set(e.pointerId, rel(e));
    if (pts.size === 1) { const p = rel(e); g = { type: 'pan', sx: p.x, sy: p.y, tx0: V.tx, ty0: V.ty, t: Date.now(), moved: false, target: e.target }; }
    else if (pts.size === 2) { const [a, b] = [...pts.values()]; g = { type: 'pinch', d0: dist(a, b) || 1, s0: V.s, m0: mid(a, b), tx0: V.tx, ty0: V.ty, moved: true }; }
  });
  vp.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !g) return;
    pts.set(e.pointerId, rel(e));
    if (g.type === 'pan' && pts.size === 1) {
      const p = rel(e); const dx = p.x - g.sx, dy = p.y - g.sy;
      if (Math.abs(dx) + Math.abs(dy) > 8) g.moved = true;
      if (g.moved) { V.tx = g.tx0 + dx; V.ty = g.ty0 + dy; V.apply(); }
    } else if (g.type === 'pinch' && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const ns = clamp(g.s0 * dist(a, b) / g.d0, V.minS, V.maxS); const m = mid(a, b);
      const lx = (g.m0.x - g.tx0) / g.s0, ly = (g.m0.y - g.ty0) / g.s0;
      V.s = ns; V.tx = m.x - lx * ns; V.ty = m.y - ly * ns; V.apply();
    }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    const p = rel(e);
    pts.delete(e.pointerId);
    if (g && g.type === 'pan' && !g.moved && pts.size === 0 && e.type === 'pointerup' && Date.now() - g.t < 700) handleTap(p, g.target);
    if (pts.size === 1) { const [q] = [...pts.values()]; g = { type: 'pan', sx: q.x, sy: q.y, tx0: V.tx, ty0: V.ty, t: 0, moved: true }; }
    else if (pts.size === 0) g = null;
  };
  vp.addEventListener('pointerup', up); vp.addEventListener('pointercancel', up);
  vp.addEventListener('wheel', (e) => { e.preventDefault(); const p = rel(e); V.zoomAt(p.x, p.y, V.s * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  vp.addEventListener('gesturestart', (e) => e.preventDefault());

  async function handleTap(p, target) {
    const lx = (p.x - V.tx) / V.s / sheet.w, ly = (p.y - V.ty) / V.s / sheet.h;
    const inside = lx >= 0 && lx <= 1 && ly >= 0 && ly <= 1;
    const pinEl = target && target.closest ? target.closest('.pin') : null;
    if (V.mode === 'move') {
      if (!inside) return toast('Touche à l\'intérieur du plan.');
      const pin = V.movingPin; pin.x = lx; pin.y = ly; pin.modifiedAt = Date.now();
      await put('pins', pin); await touch(pin.projectId); V.setMode(null); V.drawPins(); toast(`N° ${pin.num} déplacée`);
      return;
    }
    if (V.mode === 'add') {
      if (!inside) return toast('Touche à l\'intérieur du plan.');
      V.setMode(null);
      openPinEditor(null, { x: lx, y: ly });
      return;
    }
    if (pinEl) { const pin = V.pins.find((x) => x.id === pinEl.dataset.id); if (pin) openPinEditor(pin); }
  }
}

/* ---------- Fiche d'une déficience ---------- */
async function openPinEditor(pin, pos) {
  const V = viewer; if (!V) return;
  const isNew = !pin;
  if (isNew) {
    const num = V.allPins.length ? Math.max(...V.allPins.map((p) => p.num)) + 1 : 1;
    pin = { id: uid(), projectId: V.sheet.projectId, sheetId: V.sheet.id, num, x: pos.x, y: pos.y, status: 'ouverte',
      category: '', responsible: 'gicleurs', code: '', description: '', photoIds: [], createdAt: Date.now() };
  }
  const d = { ...pin };
  const photos = [];
  for (const id of pin.photoIds || []) photos.push({ id, url: await blobURL(id), isNew: false });
  const removed = [];
  modal((panel, close) => {
    const title = h('h2', {}, h('span', { class: 'badge', style: { background: statut(d.status).color, fontSize: '16px', padding: '4px 12px' } }, 'N° ' + d.num), isNew ? 'Nouvelle déficience' : 'Déficience');
    const catSel = h('select', {}, h('option', { value: '' }, '— Choisir —'), CATEGORIES.map((c) => h('option', { value: c, selected: d.category === c || null }, c)));
    if (d.category && !CATEGORIES.includes(d.category)) catSel.append(h('option', { value: d.category, selected: true }, d.category));
    const dl = h('datalist', { id: 'codes' }, CODE_SUGG.map((c) => h('option', { value: c })));
    const code = h('input', { value: d.code, list: 'codes', placeholder: 'ex. NFPA 13 (2019), art. …' });
    const desc = h('textarea', { placeholder: 'Ce qui ne va pas, où exactement, quoi corriger' }, d.description || '');
    const grid = h('div', { class: 'photos' });
    const phLabel = h('span', {});
    const drawPhotos = () => (phLabel.textContent = `Photos (${photos.length})`, grid.replaceChildren(...photos.map((ph, i) => h('div', { class: 'ph' },
      h('img', { src: ph.url, alt: '', onclick: () => showImage(ph.url) }),
      h('button', { 'aria-label': 'Retirer la photo', onclick: () => { removed.push(ph); photos.splice(i, 1); drawPhotos(); } }, '×')))));
    drawPhotos();
    const addPhotos = async (files) => {
      busy('Préparation des photos…');
      try { for (const f of files) { const r = await processPhoto(f); photos.push({ id: r.id, rec: r, url: URL.createObjectURL(r.blob), isNew: true }); } }
      catch (e) { toast('Photo illisible : ' + (e.message || e)); }
      unbusy(); drawPhotos();
    };
    const cam = filePicker('image/*', false, addPhotos, 'environment');
    const gal = filePicker('image/*', true, addPhotos);
    const save = async () => {
      d.category = catSel.value; d.code = code.value.trim(); d.description = desc.value.trim();
      const newRecs = photos.filter((p) => p.isNew).map((p) => p.rec);
      if (newRecs.length) await putMany('blobs', newRecs);
      await delMany('blobs', removed.filter((p) => !p.isNew).map((p) => p.id));
      d.photoIds = photos.map((p) => p.id); d.modifiedAt = Date.now();
      await put('pins', d); await touch(d.projectId); askPersist();
      Object.assign(pin, d);
      if (isNew) { V.pins.push(pin); V.allPins.push(pin); }
      S.focusPin = null; V.drawPins(); close(); toast(`N° ${d.num} enregistrée`);
    };
    panel.append(...[title,
      field('Statut', seg(STATUTS, d.status, (k) => { d.status = k; $('.badge', title).style.background = statut(k).color; }, (k) => statut(k).color)),
      field('Catégorie', catSel),
      field('Responsable', seg(RESP.map((r) => ({ k: r.k, label: r.label.replace('Entrepreneur ', 'Entr. ') })), d.responsible, (k) => (d.responsible = k))),
      field('Article de code', code), dl,
      field('Description', desc),
      h('div', { class: 'field' }, phLabel, grid,
        h('div', { class: 'row' }, h('label', { class: 'btn dark' }, '📷 Prendre une photo', cam), h('label', { class: 'btn' }, '🖼 Galerie', gal))),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => { photos.filter((p) => p.isNew).forEach((p) => URL.revokeObjectURL(p.url)); close(); } }, 'Annuler'),
        h('button', { class: 'btn primary', onclick: save }, 'Enregistrer')),
      isNew ? null : h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => { close(); V.setMode('move', pin); } }, 'Déplacer l\'épingle'),
        h('button', { class: 'btn danger', onclick: async () => {
          if (!(await confirmBox(`Supprimer la n° ${pin.num}?`, 'La déficience et ses photos seront effacées.'))) return;
          await delMany('blobs', pin.photoIds || []); await del('pins', pin.id); await touch(pin.projectId);
          V.pins = V.pins.filter((x) => x.id !== pin.id); V.allPins = V.allPins.filter((x) => x.id !== pin.id); V.drawPins(); close(); toast('Déficience supprimée');
        } }, 'Supprimer'))].filter(Boolean));
  });
}

/* ---------- Export / import d'un projet ---------- */
const blobToDataURL = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
async function exportProject(pid) {
  busy('Préparation de l\'export…');
  try {
    const p = await get('projects', pid);
    const { sheets, pins } = await projectData(pid);
    const ids = [...sheets.flatMap((s) => [s.imgId, s.thumbId]), ...pins.flatMap((x) => x.photoIds || [])];
    const blobs = {};
    for (const id of ids) { const r = await get('blobs', id); if (r) blobs[id] = { data: await blobToDataURL(r.blob), w: r.w, h: r.h }; }
    p.exportedAt = Date.now();
    const out = { format: 'inspection-chantier', version: 1, appVersion: APP_VERSION, exportedAt: p.exportedAt, project: p, sheets, pins, blobs };
    const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
    await put('projects', p);
    unbusy();
    await deliverFile(blob, `${safeName(p.number || p.name)}_${today()}.inspection.json`, 'Projet exporté');
  } catch (e) { unbusy(); toast('Erreur à l\'export : ' + (e.message || e), 5000); }
}
async function importProject(file) {
  busy('Lecture du fichier…');
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== 'inspection-chantier') throw new Error('ce n\'est pas un fichier d\'inspection');
    const existing = await get('projects', data.project.id);
    unbusy();
    if (existing && !(await confirmBox('Projet déjà sur l\'appareil', `« ${existing.name} » existe déjà ici. Le remplacer par la version du fichier?`, 'Remplacer'))) return;
    busy('Import en cours…');
    if (existing) {
      const { sheets, pins } = await projectData(existing.id);
      await delMany('blobs', [...sheets.flatMap((s) => [s.imgId, s.thumbId]), ...pins.flatMap((x) => x.photoIds || [])]);
      await delMany('sheets', sheets.map((s) => s.id)); await delMany('pins', pins.map((x) => x.id));
    }
    const recs = [];
    for (const [id, b] of Object.entries(data.blobs || {})) { const blob = await (await fetch(b.data)).blob(); recs.push({ id, blob, w: b.w, h: b.h }); }
    await putMany('blobs', recs); await putMany('sheets', data.sheets || []); await putMany('pins', data.pins || []);
    data.project.exportedAt = data.exportedAt; data.project.modifiedAt = data.exportedAt;
    await put('projects', data.project);
    unbusy(); askPersist(); toast('Projet importé'); render();
  } catch (e) { unbusy(); toast('Import impossible : ' + (e.message || e), 5000); }
}

/* ---------- Rapport PDF ---------- */
let jspdfP;
function loadJsPDF() {
  if (!jspdfP) jspdfP = new Promise((res, rej) => { const s = h('script', { src: 'vendor/jspdf.umd.min.js' }); s.onload = () => res(window.jspdf); s.onerror = () => { jspdfP = null; rej(new Error('jsPDF introuvable')); }; document.head.append(s); });
  return jspdfP;
}
function renderReportTab(wrap, p, sheets, pins) {
  const date = h('input', { type: 'date', value: today() });
  const incl = h('select', {},
    h('option', { value: 'nonverif' }, 'Ouvertes et corrigées (pas encore vérifiées)'),
    h('option', { value: 'ouvertes' }, 'Ouvertes seulement'),
    h('option', { value: 'toutes' }, 'Toutes'));
  const notes = h('textarea', { placeholder: 'Facultatif — remarques générales sur la visite' });
  const count = h('div', { class: 'muted' });
  const sel = () => pins.filter((x) => incl.value === 'toutes' || (incl.value === 'ouvertes' ? x.status === 'ouverte' : x.status !== 'verifiee'));
  const upd = () => { const n = sel().length; count.textContent = `${n} déficience${n > 1 ? 's' : ''} dans le rapport.`; };
  incl.onchange = upd; upd();
  wrap.append(h('div', { class: 'card' },
    h('h2', {}, 'Rapport de déficiences (PDF)'),
    h('p', { class: 'muted' }, 'Page de présentation, chaque plan avec ses épingles numérotées, puis une fiche par déficience avec photo et zoom sur le plan.'),
    field('Date de la visite', date), field('Déficiences à inclure', incl), field('Remarques générales', notes), count,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: async () => {
      const list = sel();
      if (!list.length) return toast('Aucune déficience à mettre dans le rapport.');
      busy('Création du rapport…');
      try {
        const blob = await buildReport(p, sheets, list, { date: date.value, notes: notes.value.trim(), include: incl.value });
        unbusy();
        await deliverFile(blob, `Rapport-deficiences_${safeName(p.number || p.name)}_${date.value || today()}.pdf`, 'Rapport prêt');
      } catch (e) { console.error(e); unbusy(); toast('Erreur dans le rapport : ' + (e.message || e), 6000); }
    } }, 'Générer le rapport PDF'))));
}

// Texte compatible avec les polices de base du PDF
const pdfTxt = (s) => String(s || '').replace(/[\u2018\u2019\u02BC]/g, '\'').replace(/[\u201C\u201D\u00AB\u00BB]/g, '"').replace(/[\u2013\u2014]/g, '-')
  .replace(/\u2026/g, '...').replace(/\u0153/g, 'oe').replace(/\u0152/g, 'OE').replace(/[\u00A0\u202F]/g, ' ').replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF]/g, '');
const hexRGB = (hx) => [1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16));

async function buildReport(p, sheets, list, opt) {
  const { jsPDF } = await loadJsPDF();
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait', compress: true });
  const M = 40;
  const T = (txt, x, y, o) => doc.text(pdfTxt(txt), x, y, o);
  const navy = [29, 41, 57];
  const sheetById = Object.fromEntries(sheets.map((s) => [s.id, s]));
  const respLbl = (k) => resp(k).label;

  // Page 1 : présentation
  let W = doc.internal.pageSize.getWidth();
  doc.setFillColor(...navy); doc.rect(0, 0, W, 90, 'F');
  doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(20); T('Rapport de déficiences', M, 45);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(12); T('Inspection de chantier - Protection incendie', M, 68);
  doc.setTextColor(16, 24, 40);
  let y = 125;
  const rows = [['Projet', p.name], ['N° de projet', p.number], ['Adresse', p.address], ['Date de la visite', fmtISO(opt.date)],
    ['Inspecteur', p.inspector], ['Entrepreneur gicleurs', p.sprinkler], ['Entrepreneur général', p.gc]].filter((r) => r[1]);
  doc.setFontSize(11);
  for (const [k, v] of rows) {
    doc.setFont('helvetica', 'bold'); T(k, M, y); doc.setFont('helvetica', 'normal');
    const lines = doc.splitTextToSize(pdfTxt(v), W - M - 190); doc.text(lines, M + 150, y); y += 18 * lines.length;
  }
  y += 14; doc.setDrawColor(208, 213, 221); doc.line(M, y, W - M, y); y += 26;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(14); T('Sommaire', M, y); y += 22;
  doc.setFontSize(11); doc.setFont('helvetica', 'normal');
  T(`${list.length} déficience${list.length > 1 ? 's' : ''} dans ce rapport (${opt.include === 'toutes' ? 'toutes' : opt.include === 'ouvertes' ? 'ouvertes seulement' : 'non encore vérifiées'}).`, M, y); y += 22;
  for (const s of STATUTS) {
    const n = list.filter((x) => x.status === s.k).length; if (!n) continue;
    doc.setFillColor(...hexRGB(s.color)); doc.circle(M + 6, y - 4, 6, 'F'); T(`${s.label} : ${n}`, M + 20, y); y += 18;
  }
  y += 6;
  for (const r of RESP) { const n = list.filter((x) => x.responsible === r.k).length; if (n) { T(`${r.label} : ${n}`, M, y); y += 18; } }
  if (opt.notes) {
    y += 14; doc.setFont('helvetica', 'bold'); doc.setFontSize(14); T('Remarques générales', M, y); y += 20;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(11);
    const lines = doc.splitTextToSize(pdfTxt(opt.notes), W - 2 * M); doc.text(lines, M, y); y += lines.length * 15;
  }
  y += 18; doc.setTextColor(102, 112, 133); doc.setFontSize(10);
  T('Les numéros des fiches correspondent aux épingles sur les plans qui suivent.', M, y);
  doc.setTextColor(16, 24, 40);

  const legend = (x, y0) => { doc.setFontSize(8); let xx = x; for (const s of STATUTS) { doc.setFillColor(...hexRGB(s.color)); doc.circle(xx + 4, y0 - 3, 4, 'F'); doc.setTextColor(16, 24, 40); T(s.label, xx + 11, y0); xx += 60; } };
  const pinDot = (x, yy, r, p) => {
    doc.setFillColor(...hexRGB(statut(p.status).color)); doc.setDrawColor(255); doc.setLineWidth(r * 0.18); doc.circle(x, yy, r, 'FD');
    doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(r * (String(p.num).length > 2 ? 0.95 : 1.15));
    doc.text(String(p.num), x, yy + r * 0.38, { align: 'center' }); doc.setTextColor(16, 24, 40); doc.setFont('helvetica', 'normal');
  };

  // Plans avec épingles
  const sheetImgs = {};
  for (const sh of sheets) {
    const sp = list.filter((x) => x.sheetId === sh.id); if (!sp.length) continue;
    const rec = await get('blobs', sh.imgId); if (!rec) continue;
    const landscape = sh.w >= sh.h;
    doc.addPage('letter', landscape ? 'landscape' : 'portrait');
    W = doc.internal.pageSize.getWidth(); const H = doc.internal.pageSize.getHeight();
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); T(`Plan : ${sh.name}`, M, M);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(102, 112, 133);
    T(`${sp.length} déficience${sp.length > 1 ? 's' : ''} sur cette feuille`, W - M, M, { align: 'right' }); doc.setTextColor(16, 24, 40);
    const bw = W - 2 * M, bh = H - 2 * M - 40;
    const k = Math.min(bw / sh.w, bh / sh.h); const iw = sh.w * k, ih = sh.h * k; const ix = M + (bw - iw) / 2, iy = M + 12 + (bh - ih) / 2;
    const bytes = new Uint8Array(await rec.blob.arrayBuffer());
    doc.addImage(bytes, 'JPEG', ix, iy, iw, ih, 'sheet-' + sh.id, 'NONE');
    doc.setDrawColor(152, 162, 179); doc.setLineWidth(0.5); doc.rect(ix, iy, iw, ih);
    for (const p of sp) pinDot(ix + p.x * iw, iy + p.y * ih, 9, p);
    legend(M, H - M + 8);
    sheetImgs[sh.id] = rec.blob;
  }

  // Fiches
  const cache = { id: null, img: null };
  const getSheetImg = async (id) => { if (cache.id !== id) { cache.img = await blobToImg(sheetImgs[id] || (await get('blobs', sheetById[id].imgId)).blob); cache.id = id; } return cache.img; };
  const box = 252, boxH = 189, gap = 28;
  for (const p of list) {
    doc.addPage('letter', 'portrait');
    W = doc.internal.pageSize.getWidth(); const H = doc.internal.pageSize.getHeight();
    const st = statut(p.status); const sh = sheetById[p.sheetId];
    const header = (suite) => {
      doc.setFillColor(...hexRGB(st.color)); doc.circle(M + 14, M + 4, 14, 'F');
      doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(String(p.num).length > 2 ? 10 : 13); doc.text(String(p.num), M + 14, M + 8.5, { align: 'center' });
      doc.setTextColor(16, 24, 40); doc.setFontSize(16); T(`Déficience n° ${p.num}${suite ? ' (suite)' : ''}`, M + 38, M + 10);
      doc.setFontSize(10); const tw = doc.getTextWidth(pdfTxt(st.label)) + 18;
      doc.setFillColor(...hexRGB(st.color)); doc.roundedRect(W - M - tw, M - 7, tw, 20, 6, 6, 'F');
      doc.setTextColor(255); T(st.label, W - M - tw / 2, M + 6.5, { align: 'center' }); doc.setTextColor(16, 24, 40); doc.setFont('helvetica', 'normal');
    };
    header(false);
    let yy = M + 44;
    const info = [['Feuille', sh ? sh.name : ''], ['Catégorie', p.category || '-'], ['Responsable', respLbl(p.responsible)],
      ['Article de code', p.code || '-'], ['Constatée le', fmtDate(p.createdAt)]];
    doc.setFontSize(10.5);
    for (const [k, v] of info) {
      doc.setFont('helvetica', 'bold'); T(k, M, yy); doc.setFont('helvetica', 'normal');
      const lines = doc.splitTextToSize(pdfTxt(v), W - 2 * M - 120); doc.text(lines, M + 120, yy); yy += 15 * lines.length + 2;
    }
    yy += 8; doc.setFont('helvetica', 'bold'); T('Description', M, yy); doc.setFont('helvetica', 'normal'); yy += 15;
    const dl = doc.splitTextToSize(pdfTxt(p.description || '-'), W - 2 * M); doc.text(dl, M, yy); yy += dl.length * 14 + 14;

    // Images : extrait du plan + photos
    const items = [];
    if (sh) {
      const img = await getSheetImg(sh.id);
      const cw = Math.min(sh.w, Math.max(sh.w, sh.h) * 0.2), ch = Math.min(sh.h, cw * 0.75);
      const cx = clamp(p.x * sh.w - cw / 2, 0, sh.w - cw), cy = clamp(p.y * sh.h - ch / 2, 0, sh.h - ch);
      const c = h2c(800, Math.round(800 * ch / cw)); const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, cx, cy, cw, ch, 0, 0, c.width, c.height);
      const px = (p.x * sh.w - cx) / cw * c.width, py = (p.y * sh.h - cy) / ch * c.height;
      x.lineWidth = 6; x.strokeStyle = st.color; x.beginPath(); x.arc(px, py, 62, 0, Math.PI * 2); x.stroke();
      x.fillStyle = st.color; x.beginPath(); x.arc(px, py, 26, 0, Math.PI * 2); x.fill(); x.lineWidth = 4; x.strokeStyle = '#fff'; x.stroke();
      x.fillStyle = '#fff'; x.font = 'bold 26px Helvetica, Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(p.num), px, py + 1);
      const b = await canvasBlob(c, 'image/jpeg', 0.85); c.width = 0;
      items.push({ label: 'Emplacement sur le plan', bytes: new Uint8Array(await b.arrayBuffer()), w: 800, h: Math.round(800 * ch / cw) });
    }
    for (const [i, id] of (p.photoIds || []).entries()) {
      const r = await get('blobs', id); if (!r) continue;
      let w = r.w, hh = r.h; if (!w || !hh) { const im = await blobToImg(r.blob); w = im.naturalWidth; hh = im.naturalHeight; }
      items.push({ label: `Photo ${i + 1}`, bytes: new Uint8Array(await r.blob.arrayBuffer()), w, h: hh, alias: 'ph-' + id });
    }
    let col = 0;
    for (const it of items) {
      if (col === 0 && yy + boxH + 16 > H - M - 10) { doc.addPage('letter', 'portrait'); header(true); yy = M + 44; }
      const x0 = M + col * (box + gap);
      doc.setFontSize(9); doc.setTextColor(102, 112, 133); T(it.label, x0, yy); doc.setTextColor(16, 24, 40);
      const k = Math.min(box / it.w, boxH / it.h); const iw = it.w * k, ih = it.h * k;
      doc.addImage(it.bytes, 'JPEG', x0 + (box - iw) / 2, yy + 6 + (boxH - ih) / 2, iw, ih, it.alias, 'NONE');
      doc.setDrawColor(208, 213, 221); doc.setLineWidth(0.5); doc.rect(x0, yy + 6, box, boxH);
      col++; if (col === 2) { col = 0; yy += boxH + 30; }
    }
  }

  // Pieds de page
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); const pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight();
    doc.setFontSize(8); doc.setTextColor(102, 112, 133); doc.setFont('helvetica', 'normal');
    T(`${p.name}${p.number ? ' (' + p.number + ')' : ''} - Visite du ${fmtISO(opt.date)}`, M, ph - 18);
    T(`Page ${i} de ${n}`, pw - M, ph - 18, { align: 'right' });
  }
  return doc.output('blob');
}

/* ---------- Projet démo (plans et photos fictifs) ---------- */
function drawDemoPlan(level) {
  const W = 3300, H = 2200; const c = h2c(W, H); const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  x.strokeStyle = '#000'; x.lineWidth = 3; x.strokeRect(40, 40, W - 80, H - 80);
  // Cartouche
  x.strokeRect(W - 760, H - 330, 720, 290); x.font = 'bold 44px Arial'; x.fillStyle = '#000';
  x.fillText('PLAN FICTIF - DÉMONSTRATION', W - 740, H - 260);
  x.font = '36px Arial'; x.fillText(`FP-${level}01 - Gicleurs - Niveau ${level}`, W - 740, H - 200);
  x.fillText('Bâtiment exemple inc.', W - 740, H - 145); x.fillText('Échelle : aucune', W - 740, H - 90);
  // Murs
  const L = 200, T0 = 200, R = 2500, B = 1700;
  x.lineWidth = 16; x.strokeStyle = '#111'; x.strokeRect(L, T0, R - L, B - T0);
  x.lineWidth = 8;
  const corY1 = 800, corY2 = 1000;
  x.beginPath(); x.moveTo(L, corY1); x.lineTo(R, corY1); x.moveTo(L, corY2); x.lineTo(R, corY2);
  for (const vx of [800, 1400, 2000]) { x.moveTo(vx, T0); x.lineTo(vx, corY1); x.moveTo(vx, corY2); x.lineTo(vx, B); }
  x.stroke();
  // Portes (ouvertures)
  x.strokeStyle = '#fff'; x.lineWidth = 12;
  for (const dx of [500, 1100, 1700, 2250]) { x.beginPath(); x.moveTo(dx - 45, corY1); x.lineTo(dx + 45, corY1); x.moveTo(dx - 45, corY2); x.lineTo(dx + 45, corY2); x.stroke(); }
  // Noms des locaux
  x.fillStyle = '#333'; x.font = 'bold 40px Arial'; x.textAlign = 'center';
  const names = level === 2 ? ['BUREAU 201', 'BUREAU 202', 'SALLE DE RÉUNION 203', 'ENTREPÔT 204', 'BUREAU 205', 'CUISINETTE 206', 'SALLE MÉCANIQUE 207', 'TOILETTES 208']
    : ['CLASSE 301', 'CLASSE 302', 'LABO 303', 'RANGEMENT 304', 'CLASSE 305', 'CLASSE 306', 'SALLE ÉLECTRIQUE 307', 'TOILETTES 308'];
  const cols = [L, 800, 1400, 2000, R];
  names.forEach((n, i) => { const ci = i % 4, top = i < 4; x.fillText(n, (cols[ci] + cols[ci + 1]) / 2, top ? 300 : 1640); });
  x.fillText('CORRIDOR', 1350, 915);
  // Tuyauterie et gicleurs
  x.strokeStyle = '#c00'; x.lineWidth = 10; x.beginPath(); x.moveTo(R + 150, 900); x.lineTo(L + 60, 900); x.stroke();
  x.fillStyle = '#c00'; x.font = 'bold 34px Arial'; x.fillText('Ø 4" PRINCIPALE', 1350, 875); x.textAlign = 'left';
  x.lineWidth = 5;
  const heads = [];
  for (let ci = 0; ci < 4; ci++) {
    for (const [y1, y2] of [[T0, corY1], [corY2, B]]) {
      const xs = [cols[ci] + 150, cols[ci] + 450]; const ys = [y1 + 170, y1 + 430];
      for (const hx of xs) { x.beginPath(); x.moveTo(hx, 900); x.lineTo(hx, y1 < 900 ? ys[0] : ys[1] + 0); x.stroke(); }
      for (const hx of xs) for (const hy of (y1 < 900 ? ys : [y1 + 170, y1 + 430])) heads.push([hx, hy]);
    }
  }
  for (const [hx, hy] of heads) {
    x.fillStyle = '#fff'; x.strokeStyle = '#c00'; x.lineWidth = 5; x.beginPath(); x.arc(hx, hy, 22, 0, Math.PI * 2); x.fill(); x.stroke();
    x.beginPath(); x.moveTo(hx - 15, hy - 15); x.lineTo(hx + 15, hy + 15); x.moveTo(hx + 15, hy - 15); x.lineTo(hx - 15, hy + 15); x.stroke();
  }
  // Colonne montante
  x.fillStyle = '#c00'; x.beginPath(); x.arc(R + 150, 900, 40, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#000'; x.font = '32px Arial'; x.fillText('COLONNE MONTANTE', R + 60, 830);
  // Légende
  x.font = 'bold 34px Arial'; x.fillText('LÉGENDE', R + 100, 300); x.font = '30px Arial';
  x.strokeStyle = '#c00'; x.lineWidth = 5; x.beginPath(); x.arc(R + 130, 370, 22, 0, Math.PI * 2); x.stroke(); x.fillText('Gicleur pendant 155°F', R + 170, 380);
  x.beginPath(); x.moveTo(R + 100, 450); x.lineTo(R + 160, 450); x.stroke(); x.fillText('Tuyauterie', R + 170, 460);
  return c;
}
async function drawDemoPhoto(kind) {
  const W = 1200, H = 900; const c = h2c(W, H); const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#d9d9d6'); g.addColorStop(1, '#8a8f94'); x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.strokeStyle = 'rgba(0,0,0,.15)'; x.lineWidth = 3; for (let i = 0; i < W; i += 150) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, 260); x.stroke(); }
  x.fillStyle = '#b0b4b8'; x.fillRect(0, 0, W, 260);
  if (kind === 'conduit') { x.fillStyle = '#c9ced3'; x.fillRect(0, 300, W, 180); x.strokeStyle = '#7b8288'; x.lineWidth = 6; x.strokeRect(-5, 300, W + 10, 180); }
  if (kind === 'boites') { x.fillStyle = '#b5895a'; for (let i = 0; i < 5; i++) x.fillRect(120 + i * 200, 380 - (i % 2) * 60, 180, 520); }
  if (kind === 'tuyau') { x.strokeStyle = '#a33'; x.lineWidth = 30; x.beginPath(); x.moveTo(0, 330); x.quadraticCurveTo(600, 420, W, 330); x.stroke(); }
  if (kind === 'vanne') { x.fillStyle = '#a33'; x.fillRect(560, 260, 80, 640); x.fillStyle = '#d22'; x.beginPath(); x.arc(600, 520, 90, 0, Math.PI * 2); x.fill(); }
  // Gicleur
  x.fillStyle = '#c0a060'; x.fillRect(585, 230, 30, 70); x.beginPath(); x.arc(600, 305, 28, 0, Math.PI * 2); x.fill();
  x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(0, H - 90, W, 90); x.fillStyle = '#fff'; x.font = 'bold 44px Arial'; x.textAlign = 'center';
  x.fillText('PHOTO FICTIVE - DÉMO', W / 2, H - 32);
  const blob = await canvasBlob(c, 'image/jpeg', 0.82); return { id: uid(), blob, w: W, h: H };
}
async function createDemo() {
  busy('Création du projet démo…');
  try {
    const pid = uid(); const now = Date.now();
    const p = { id: pid, demo: true, name: 'DÉMO - Édifice à bureaux fictif', number: 'DEMO-001', address: '123, rue Exemple, Québec', sprinkler: 'Gicleurs Exemple inc.', gc: 'Construction Exemple inc.', inspector: 'Technicien en protection incendie', createdAt: now, modifiedAt: now };
    await put('projects', p);
    const sIds = [];
    for (const lvl of [2, 3]) { const c = drawDemoPlan(lvl); await saveSheet(pid, `FP-${lvl}01 - Niveau ${lvl}`, c, lvl); c.width = 0; }
    const sh = (await projectData(pid)).sheets; sIds.push(...sh.map((s) => s.id));
    const defs = [
      [0, 0.29, 0.20, 'ouverte', 'Obstruction', 'gicleurs', 'NFPA 13 (2019), ch. 10 - obstructions', 'Conduit de ventilation de 600 mm installé sous le gicleur, le jet est obstrué. Ajouter un gicleur sous le conduit ou déplacer la tête.', 'conduit'],
      [0, 0.68, 0.23, 'ouverte', 'Dégagement sous les déflecteurs', 'general', 'NFPA 13 (2019), ch. 9 - dégagement', 'Boîtes empilées jusqu\'au plafond dans l\'entrepôt 204. Dégagement insuffisant sous les déflecteurs.', 'boites'],
      [0, 0.12, 0.40, 'corrigee', 'Supportage', 'gicleurs', 'NFPA 13 (2019), ch. 17 - supports', 'Branche de 1" sans support sur plus de 4 m près du corridor. Support ajouté, à vérifier à la prochaine visite.', 'tuyau'],
      [0, 0.80, 0.41, 'verifiee', 'Vannes / signalisation', 'gicleurs', 'Devis, section 21 13 13', 'Plaque d\'identification manquante sur la vanne de contrôle d\'étage. Plaque installée et vérifiée.', 'vanne'],
      [1, 0.41, 0.42, 'ouverte', 'Espacement des gicleurs', 'gicleurs', 'NFPA 13 (2019), ch. 10 - espacement', 'Distance entre deux gicleurs plus grande que le maximum permis dans le corridor. Ajouter une tête.', null],
    ];
    const pins = []; const blobs = [];
    for (const [i, [si, x0, y0, st, cat, rs, code, desc, ph]] of defs.entries()) {
      const photoIds = [];
      if (ph) { const r = await drawDemoPhoto(ph); blobs.push(r); photoIds.push(r.id); }
      pins.push({ id: uid(), projectId: pid, sheetId: sIds[si], num: i + 1, x: x0, y: y0, status: st, category: cat, responsible: rs, code, description: desc, photoIds, createdAt: now - (5 - i) * 86400000 });
    }
    await putMany('blobs', blobs); await putMany('pins', pins);
    unbusy(); askPersist(); toast('Projet démo créé'); render();
  } catch (e) { console.error(e); unbusy(); toast('Erreur : ' + (e.message || e), 5000); }
}

/* ---------- Démarrage ---------- */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw && nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) toast('Nouvelle version prête. Ferme et rouvre l\'app pour l\'utiliser.', 6000);
        if (nw.state === 'activated' && S.view === 'projects') render();
      });
    });
  }).catch((e) => console.warn('SW', e));
  navigator.serviceWorker.ready.then(() => setTimeout(() => { if (S.view === 'projects') render(); }, 1500));
}
history.replaceState({ ...S }, '');
render();
window.__app = { all, get, buildReport, projectData, exportProject };
