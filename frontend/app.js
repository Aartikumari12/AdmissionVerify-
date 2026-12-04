const $ = (s) => document.querySelector(s);
const app = $('#app');
const API = '/api';
const IS_STATIC_DEMO = location.hostname.endsWith('github.io') && API === '/api';
const MAX_FILE_BYTES = 1024 * 1024; // strictly less than 1 MB
const DOC_TYPES = ['10th Marksheet', '12th Marksheet', 'Transfer Certificate', 'ID Proof'];
const REJECT_PRESETS = [
  'Wrong document type uploaded',
  'Serial number not found / possible fake',
  'Name mismatch on document',
  'Blurry or unreadable scan',
  'Incomplete or tampered document'
];

const store = {
  get t() { return localStorage.getItem('token'); },
  get role() { return localStorage.getItem('role'); },
  set(t, r) { localStorage.setItem('token', t); localStorage.setItem('role', r); },
  clear() { localStorage.removeItem('token'); localStorage.removeItem('role'); }
};

function toast(msg, type = 'info') {
  const d = document.createElement('div');
  d.className = 'msg d-flex align-items-center gap-2';
  const icon = type === 'error' ? 'bi-exclamation-triangle-fill text-danger'
    : type === 'success' ? 'bi-check-circle-fill text-success'
    : 'bi-info-circle-fill text-info';
  d.innerHTML = `<i class="bi ${icon}" aria-hidden="true"></i><span>${esc(msg)}</span>`;
  $('#toast').appendChild(d);
  setTimeout(() => d.remove(), 4000);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function fileDigestHex(file) {
  if (crypto?.subtle && file.arrayBuffer) {
    const buf = await file.arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return `${file.name}:${file.size}:${file.lastModified}`;
}

function loadDemoDB() {
  const key = 'av_demo_db_v1';
  const saved = localStorage.getItem(key);
  if (saved) return JSON.parse(saved);
  const seed = {
    students: [
      { id: 'stu_pending_01', appId: 'ADM20261001', name: 'Rahul Sharma', email: 'rahul.sharma@example.com', phone: '+91 98765 11001', course: 'BCA', password: 'student123' },
      { id: 'stu_pending_02', appId: 'ADM20261002', name: 'Priya Verma', email: 'priya.verma@example.com', phone: '+91 98765 11002', course: 'B.Sc CS', password: 'student123' },
      { id: 'stu_pending_03', appId: 'ADM20261003', name: 'Aman Kumar', email: 'aman.kumar@example.com', phone: '+91 98765 11003', course: 'B.Com', password: 'student123' }
    ],
    documents: [
      { id: 'doc_pending_01', studentId: 'stu_pending_01', docType: '12th Marksheet', serial: 'CBSE-12-2024-001234', fileName: 'rahul_12th_marksheet.pdf', sha256: 'demo_1', status: 'Pending', verdict: 'Pending', note: '', autoCheck: 'Serial & document type match registry', autoFlag: 'ok' },
      { id: 'doc_pending_02', studentId: 'stu_pending_02', docType: '10th Marksheet', serial: 'CBSE-10-2023-008812', fileName: 'priya_10th_marksheet.pdf', sha256: 'demo_2', status: 'Pending', verdict: 'Pending', note: '', autoCheck: 'Serial & document type match registry', autoFlag: 'ok' },
      { id: 'doc_pending_03', studentId: 'stu_pending_03', docType: 'Transfer Certificate', serial: 'TC-2024-004519', fileName: 'aman_transfer_certificate.pdf', sha256: 'demo_3', status: 'Pending', verdict: 'Pending', note: '', autoCheck: 'Serial NOT found in registry (possible fake)', autoFlag: 'warning' }
    ],
    registry: [
      { serial: 'CBSE-12-2024-001234', docType: '12th Marksheet', holderName: 'Rahul Sharma', issuer: 'CBSE' },
      { serial: 'CBSE-10-2022-004321', docType: '10th Marksheet', holderName: 'Rahul Sharma', issuer: 'CBSE' },
      { serial: 'CBSE-10-2023-008812', docType: '10th Marksheet', holderName: 'Priya Verma', issuer: 'CBSE' }
    ]
  };
  localStorage.setItem(key, JSON.stringify(seed));
  return seed;
}

function saveDemoDB(db) {
  localStorage.setItem('av_demo_db_v1', JSON.stringify(db));
}

function demoComputeStatus(docs) {
  if (!docs.length) return 'Received';
  if (docs.some(d => d.status === 'Rejected')) return 'Needs Resubmission';
  if (docs.every(d => d.status === 'Verified')) return 'Verified';
  return 'Pending Review';
}

function demoAnalyze({ db, student, docType, serial, fileName, sha256, excludeDocId = null }) {
  const issues = [];
  let severity = 'ok';
  const escalate = (lvl) => {
    if (lvl === 'wrong') severity = 'wrong';
    else if (lvl === 'warning' && severity === 'ok') severity = 'warning';
  };
  const cleanSerial = (serial || '').trim();
  const otherDocs = db.documents.filter(d => d.id !== excludeDocId);
  const myOther = otherDocs.filter(d => d.studentId === student.id);
  const sameHashOther = myOther.find(d => d.sha256 === sha256 && d.docType !== docType);
  if (sameHashOther) { issues.push(`Same file already uploaded under "${sameHashOther.docType}"`); escalate('wrong'); }
  const sameHashRej = myOther.find(d => d.sha256 === sha256 && d.status === 'Rejected');
  if (sameHashRej) { issues.push('This exact file was previously rejected — upload a corrected document'); escalate('wrong'); }
  let autoCheck = 'Serial matches registry';
  if (!cleanSerial) {
    autoCheck = 'No serial given';
    issues.push('No serial number provided');
    escalate('warning');
  } else {
    const entry = db.registry.find(r => r.serial.toLowerCase() === cleanSerial.toLowerCase());
    if (!entry) {
      autoCheck = 'Serial NOT found in registry (possible fake)';
      issues.push(autoCheck);
      escalate('warning');
    } else {
      const typeMismatch = entry.docType.trim().toLowerCase() !== docType.trim().toLowerCase();
      const nameMismatch = entry.holderName.trim().toLowerCase() !== student.name.trim().toLowerCase();
      if (typeMismatch) { issues.push(`Wrong document type: serial belongs to "${entry.docType}", not "${docType}"`); escalate('wrong'); }
      if (nameMismatch) { issues.push(`Name mismatch: registry holder is "${entry.holderName}"`); escalate('wrong'); }
      autoCheck = typeMismatch && nameMismatch ? `Wrong doc type (${entry.docType}) & name mismatch (${entry.holderName})`
        : typeMismatch ? `Wrong document type: serial is for ${entry.docType}`
        : nameMismatch ? `Serial found but name mismatch (${entry.holderName})`
        : issues.length ? issues[0] : 'Serial & document type match registry';
    }
  }
  if (severity === 'wrong' && (!cleanSerial || autoCheck === 'Serial matches registry')) autoCheck = issues[0] || 'Possible wrong document';
  return { autoCheck, autoFlag: severity, issues };
}

async function demoApi(path, opts = {}) {
  const db = loadDemoDB();
  const method = (opts.method || 'GET').toUpperCase();
  const [pathname, qs] = path.split('?');
  const body = opts.body instanceof FormData ? opts.body : (opts.body || {});
  const demoToken = store.t || '';
  const uid = () => Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);

  if (pathname.startsWith('/verify/')) {
    const serial = decodeURIComponent(pathname.slice('/verify/'.length)).trim();
    const expectedType = new URLSearchParams(qs || '').get('docType') || '';
    const r = db.registry.find(x => x.serial.toLowerCase() === serial.toLowerCase());
    if (!r) return { valid: false, result: 'FAKE / NOT FOUND', message: 'This serial number is not in the registry.' };
    if (expectedType && r.docType.toLowerCase() !== expectedType.toLowerCase()) {
      return { valid: false, wrongDocType: true, result: 'WRONG DOCUMENT TYPE', message: `Serial belongs to "${r.docType}", not "${expectedType}".`, docType: r.docType, holderName: r.holderName, issuer: r.issuer };
    }
    return { valid: true, result: 'REAL', docType: r.docType, holderName: r.holderName, issuer: r.issuer };
  }
  if (pathname.startsWith('/track/')) {
    const q = decodeURIComponent(pathname.slice('/track/'.length)).trim().toLowerCase();
    const s = db.students.find(x => x.appId.toLowerCase() === q || x.email.toLowerCase() === q);
    if (!s) throw new Error('No application found');
    const docs = db.documents.filter(d => d.studentId === s.id);
    return { appId: s.appId, name: s.name, status: demoComputeStatus(docs), documents: docs.map(d => ({ docType: d.docType, status: d.status, note: d.note, autoFlag: d.autoFlag || 'ok' })) };
  }
  if (pathname === '/student/register' && method === 'POST') {
    const { name, email, phone, course, password } = body;
    if (!name || !email || !password || password.length < 6) throw new Error('Name, email and password (min 6) required');
    if (db.students.some(s => s.email.toLowerCase() === email.trim().toLowerCase())) throw new Error('Email already registered');
    const s = { id: uid(), appId: 'ADM' + new Date().getFullYear() + Math.floor(1000 + Math.random() * 9000), name: name.trim(), email: email.trim(), phone: (phone || '').trim(), course: (course || '').trim(), password };
    db.students.push(s);
    saveDemoDB(db);
    return { message: 'Registered', appId: s.appId };
  }
  if (pathname === '/student/login' && method === 'POST') {
    const s = db.students.find(x => x.email.toLowerCase() === (body.email || '').trim().toLowerCase());
    if (!s || s.password !== (body.password || '')) throw new Error('Invalid email or password');
    return { token: 'demo-stu:' + s.id };
  }
  if (pathname === '/student/me') {
    const id = demoToken.replace('demo-stu:', '');
    const s = db.students.find(x => x.id === id);
    if (!s) { store.clear(); renderNav(); throw new Error('Please login again'); }
    const documents = db.documents.filter(d => d.studentId === s.id);
    return { ...s, status: demoComputeStatus(documents), documents };
  }
  if ((pathname === '/student/upload' && method === 'POST') || (pathname.startsWith('/student/documents/') && method === 'PUT')) {
    const id = demoToken.replace('demo-stu:', '');
    const student = db.students.find(x => x.id === id);
    if (!student) throw new Error('Please login again');
    const file = body.get('file');
    const err = validateClientFile(file);
    if (err) throw new Error(err);
    const docType = (body.get('docType') || '').trim();
    const serial = (body.get('serial') || '').trim();
    const sha256 = await fileDigestHex(file);
    const replaceId = method === 'PUT' ? pathname.slice('/student/documents/'.length) : '';
    const existing = replaceId ? db.documents.find(d => d.id === replaceId && d.studentId === student.id) : null;
    if (!replaceId) {
      const dup = db.documents.find(d => d.studentId === student.id && d.docType === docType && d.sha256 === sha256);
      if (dup) throw new Error(dup.status === 'Rejected' ? 'You already uploaded this rejected file. Please upload a corrected document.' : `You have already uploaded this exact file for ${docType}.`);
    } else if (existing?.status === 'Rejected' && existing.sha256 === sha256) {
      throw new Error('This is the exact same rejected file. Please upload a corrected document.');
    }
    const analysis = demoAnalyze({ db, student, docType, serial, fileName: file.name, sha256, excludeDocId: existing?.id || null });
    if (existing) {
      Object.assign(existing, { docType, serial, fileName: file.name, sha256, status: 'Pending', verdict: 'Pending', note: '', ...analysis });
      saveDemoDB(db);
      return { message: 'Document replaced', ...analysis, document: existing };
    }
    const doc = { id: uid(), studentId: student.id, docType, serial, fileName: file.name, sha256, status: 'Pending', verdict: 'Pending', note: '', ...analysis };
    db.documents.push(doc);
    saveDemoDB(db);
    return { message: 'Uploaded', ...analysis, document: doc };
  }
  if (pathname.startsWith('/student/documents/') && method === 'DELETE') {
    const stuId = demoToken.replace('demo-stu:', '');
    const docId = pathname.slice('/student/documents/'.length);
    const idx = db.documents.findIndex(d => d.id === docId && d.studentId === stuId);
    if (idx === -1) throw new Error('Document not found');
    if (db.documents[idx].status === 'Verified') throw new Error('Verified documents cannot be deleted');
    db.documents.splice(idx, 1);
    saveDemoDB(db);
    return { message: 'Document removed' };
  }
  if (pathname === '/admin/login' && method === 'POST') {
    if ((body.username || '').trim() !== 'admin' || (body.password || '') !== 'admin123') throw new Error('Invalid credentials');
    return { token: 'demo-admin' };
  }
  if (demoToken !== 'demo-admin') { store.clear(); renderNav(); throw new Error('Please login again'); }
  if (pathname === '/admin/applications') {
    return db.students.map(s => {
      const documents = db.documents.filter(d => d.studentId === s.id);
      return { ...s, status: demoComputeStatus(documents), documents };
    });
  }
  if (pathname.startsWith('/admin/documents/') && method === 'PATCH') {
    const docId = pathname.slice('/admin/documents/'.length);
    const resolved = body.status || (body.verdict === 'Right' ? 'Verified' : body.verdict === 'Wrong' ? 'Rejected' : 'Pending');
    const cleanNote = (body.note || '').trim();
    if (resolved === 'Rejected' && !cleanNote) throw new Error('Please provide a rejection reason for the student');
    const d = db.documents.find(x => x.id === docId);
    if (!d) throw new Error('Not found');
    d.status = resolved;
    d.verdict = resolved === 'Verified' ? 'Right' : resolved === 'Rejected' ? 'Wrong' : 'Pending';
    d.note = cleanNote;
    saveDemoDB(db);
    return { message: 'Updated', status: d.status, verdict: d.verdict };
  }
  if (pathname === '/admin/registry' && method === 'GET') return db.registry;
  if (pathname === '/admin/registry' && method === 'POST') {
    if (!body.serial || !body.docType || !body.holderName) throw new Error('serial, docType, holderName required');
    if (db.registry.some(r => r.serial.toLowerCase() === body.serial.trim().toLowerCase())) throw new Error('Serial already exists');
    db.registry.push({ serial: body.serial.trim(), docType: body.docType.trim(), holderName: body.holderName.trim(), issuer: (body.issuer || '').trim() });
    saveDemoDB(db);
    return { message: 'Added' };
  }
  throw new Error('Endpoint unavailable in static preview');
}

async function api(path, opts = {}) {
  if (IS_STATIC_DEMO) return demoApi(path, opts);
  const headers = opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' };
  if (store.t) headers.Authorization = 'Bearer ' + store.t;
  const res = await fetch(API + path, {
    cache: 'no-store',
    ...opts,
    headers: { ...headers, ...(opts.headers || {}) },
    body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) { store.clear(); renderNav(); }
    throw new Error(data.error || 'Something went wrong');
  }
  return data;
}

const badge = (s) => {
  const map = {
    Verified: 'bg-success-subtle text-success border border-success-subtle',
    Rejected: 'bg-danger-subtle text-danger border border-danger-subtle',
    'Needs Resubmission': 'bg-danger-subtle text-danger border border-danger-subtle',
    Pending: 'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    'Pending Review': 'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    Received: 'bg-secondary-subtle text-secondary border border-secondary-subtle'
  };
  return `<span class="badge status-badge ${map[s] || 'bg-secondary-subtle text-secondary'}">${esc(s)}</span>`;
};

const flagBadge = (d) => {
  if (d.autoFlag === 'wrong') return `<span class="badge rounded-pill bg-danger ms-1"><i class="bi bi-exclamation-octagon me-1" aria-hidden="true"></i>Wrong Doc</span>`;
  if (d.autoFlag === 'warning') return `<span class="badge rounded-pill bg-warning text-dark ms-1"><i class="bi bi-exclamation-triangle me-1" aria-hidden="true"></i>Check Needed</span>`;
  return `<span class="badge rounded-pill bg-success-subtle text-success border border-success-subtle ms-1"><i class="bi bi-check2 me-1" aria-hidden="true"></i>Auto OK</span>`;
};

function validateClientFile(file) {
  if (!file) return 'Please choose a file.';
  if (!/\.(pdf|jpe?g|png)$/i.test(file.name)) return 'Invalid file type. Only PDF, JPG, and PNG files are allowed.';
  if (file.size === 0) return 'Selected file is empty (0 bytes).';
  if (file.size >= MAX_FILE_BYTES) return 'File is too large (must be less than 1 MB).';
  return null;
}

function renderNav(activePath = '/') {
  document.querySelectorAll('.navbar-nav .nav-link[data-route]').forEach((a) => {
    const isActive = a.dataset.route === activePath;
    a.classList.toggle('active', isActive);
    if (isActive) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });

  const r = $('#navRight');
  if (store.t) {
    const dash = store.role === 'admin' ? '#/admin' : '#/dashboard';
    r.innerHTML = `<a class="btn btn-primary btn-sm px-3" href="${dash}"><i class="bi bi-grid-1x2 me-1" aria-hidden="true"></i>Dashboard</a>
      <button type="button" class="btn btn-outline-light btn-sm px-3" id="lo"><i class="bi bi-box-arrow-right me-1" aria-hidden="true"></i>Logout</button>`;
    $('#lo').onclick = () => { store.clear(); renderNav(activePath); location.hash = '#/'; toast('Logged out'); };
  } else {
    r.innerHTML = `<a class="btn btn-primary btn-sm px-3" href="#/student-login">Student Login</a>
      <a class="btn btn-outline-light btn-sm px-3" href="#/admin-login">Admin Portal</a>`;
  }
}

function wirePasswordToggles(root = document) {
  root.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
    btn.onclick = () => {
      const input = document.getElementById(btn.dataset.togglePw);
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.setAttribute('aria-pressed', String(!showing));
      btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      btn.innerHTML = `<i class="bi ${showing ? 'bi-eye' : 'bi-eye-slash'}" aria-hidden="true"></i>`;
    };
  });
}

let activePreviewUrl = null;
const previewDialog = $('#docPreviewDialog');
if (previewDialog) {
  previewDialog.addEventListener('close', () => {
    if (activePreviewUrl) {
      URL.revokeObjectURL(activePreviewUrl);
      activePreviewUrl = null;
    }
    $('#previewBody').innerHTML = '';
  });
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = previewDialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    previewDialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    previewDialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) previewDialog.close(); });
  }
}

async function openPreviewModal(docId, docMeta) {
  try {
    if (IS_STATIC_DEMO) {
      $('#previewTitle').textContent = `${docMeta.docType} — ${docMeta.fileName}`;
      $('#previewMeta').textContent = `Applicant: ${docMeta.studentName} | Serial: ${docMeta.serial || 'Not provided'}`;
      $('#previewNewTab').classList.add('d-none');
      $('#previewBody').innerHTML = `<div class="surface-card p-4 text-start w-100" style="max-inline-size:540px">
        <div class="small text-uppercase fw-bold text-primary mb-1">AdmissionVerify Static Preview</div>
        <h2 class="h5 fw-bold mb-3">${esc(docMeta.docType)}</h2>
        <div class="small text-secondary mb-1">Applicant: <b class="text-dark">${esc(docMeta.studentName)}</b></div>
        <div class="small text-secondary mb-1">File Name: <b class="text-dark">${esc(docMeta.fileName)}</b></div>
        <div class="small text-secondary mb-3">Serial: <b class="mono text-dark">${esc(docMeta.serial || 'Not provided')}</b></div>
        <div class="alert alert-info small mb-0">Live binary PDF/Image streaming requires the Node.js backend server; GitHub Pages runs in interactive demo mode.</div>
      </div>`;
      previewDialog.showModal();
      return;
    }
    $('#previewNewTab').classList.remove('d-none');
    const res = await fetch(API + '/admin/file/' + docId, {
      headers: { Authorization: 'Bearer ' + store.t }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return toast(err.error || 'Cannot open file', 'error');
    }
    const blob = await res.blob();
    if (activePreviewUrl) URL.revokeObjectURL(activePreviewUrl);
    activePreviewUrl = URL.createObjectURL(blob);

    $('#previewTitle').textContent = `${docMeta.docType} — ${docMeta.fileName}`;
    $('#previewMeta').textContent = `Applicant: ${docMeta.studentName} | Serial: ${docMeta.serial || 'Not provided'}`;
    $('#previewNewTab').href = activePreviewUrl;

    const body = $('#previewBody');
    if (blob.type === 'application/pdf') {
      body.innerHTML = `<iframe src="${activePreviewUrl}" title="Document PDF Preview"></iframe>`;
    } else if (blob.type.startsWith('image/')) {
      body.innerHTML = `<img src="${activePreviewUrl}" alt="Uploaded document preview">`;
    } else {
      body.innerHTML = `<div class="text-center p-4"><p class="mb-2">Preview not available for this format.</p><a class="btn btn-primary" href="${activePreviewUrl}" target="_blank" rel="noopener">Open in New Tab</a></div>`;
    }
    previewDialog.showModal();
  } catch {
    toast('Failed to load document preview', 'error');
  }
}

// ---------- views ----------
const views = {
  '/': () => `
    <section class="hero-panel mb-4 mb-lg-5">
      <div class="row align-items-center g-4 position-relative" style="z-index:1">
        <div class="col-lg-7">
          <span class="hero-eyebrow mb-3"><i class="bi bi-patch-check-fill" aria-hidden="true"></i> Academic Admissions Portal · 2026–27</span>
          <h1 class="display-6 fw-bold mb-3">Digital Admission Document Verification &amp; Management</h1>
          <p class="lead text-white-50 mb-4">Paperless, tamper-resistant document submission with automated serial-registry checks, wrong-document prevention, and instant provisional admission slips.</p>
          <div class="d-flex flex-wrap gap-2">
            <a href="#/student-register" class="btn btn-light btn-lg px-4"><i class="bi bi-person-plus me-2" aria-hidden="true"></i>Start Application</a>
            <a href="#/upload" class="btn btn-primary btn-lg px-4 border border-light-subtle"><i class="bi bi-cloud-arrow-up me-2" aria-hidden="true"></i>Upload Document</a>
            <a href="#/verify" class="btn btn-outline-light btn-lg px-4"><i class="bi bi-qr-code-scan me-2" aria-hidden="true"></i>Verify Serial</a>
            <a href="#/track" class="btn btn-outline-light btn-lg px-4"><i class="bi bi-search me-2" aria-hidden="true"></i>Track Status</a>
          </div>
        </div>
        <div class="col-lg-5">
          <div class="hero-quick-card">
            <h2 class="h6 fw-bold text-white mb-2"><i class="bi bi-lightning-charge-fill text-warning me-1" aria-hidden="true"></i>Quick Certificate Check</h2>
            <p class="small text-white-50 mb-3">Verify any board or college serial number against the official registry.</p>
            <form id="heroVerifyForm" class="d-grid gap-2">
              <label for="heroSerial" class="visually-hidden">Certificate Serial Number</label>
              <input id="heroSerial" class="form-control mono" placeholder="e.g. CBSE-12-2024-001234" autocomplete="off" spellcheck="false" required>
              <button type="submit" class="btn btn-primary">Verify Immediately</button>
            </form>
            <div id="heroVerifyOut" class="mt-2"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="row g-3 mb-5">
      <div class="col-md-4"><div class="kpi-card d-flex align-items-center gap-3"><div class="icon-box"><i class="bi bi-file-earmark-check"></i></div><div><div class="kpi-value">10,000+</div><div class="text-secondary small">Documents Verified</div></div></div></div>
      <div class="col-md-4"><div class="kpi-card d-flex align-items-center gap-3"><div class="icon-box text-success bg-success-subtle"><i class="bi bi-shield-lock"></i></div><div><div class="kpi-value">99.8%</div><div class="text-secondary small">Mismatch Detection</div></div></div></div>
      <div class="col-md-4"><div class="kpi-card d-flex align-items-center gap-3"><div class="icon-box text-indigo bg-primary-subtle"><i class="bi bi-clock-history"></i></div><div><div class="kpi-value">&lt; 24 Hrs</div><div class="text-secondary small">Average Review Turnaround</div></div></div></div>
    </section>

    <section class="mb-4">
      <div class="d-flex justify-content-between align-items-end mb-3">
        <div>
          <h2 class="h4 fw-bold mb-1">Built for Zero-Friction Admissions</h2>
          <p class="text-secondary mb-0">Automated checks catch errors before admin review even begins.</p>
        </div>
        <a href="#/features" class="btn btn-sm btn-outline-primary">Explore All Features</a>
      </div>
      <div class="row g-3">
        <div class="col-md-4"><div class="surface-card card-hover p-4 h-100"><div class="icon-box mb-3"><i class="bi bi-file-earmark-medical"></i></div><h3 class="h6 fw-bold">Wrong-Document Guard</h3><p class="text-secondary small mb-0">Automatically validates real PDF/JPG/PNG headers, catches mismatched document types, and prevents duplicate file uploads.</p></div></div>
        <div class="col-md-4"><div class="surface-card card-hover p-4 h-100"><div class="icon-box mb-3"><i class="bi bi-arrow-repeat"></i></div><h3 class="h6 fw-bold">1-Click Re-upload Recovery</h3><p class="text-secondary small mb-0">Students can immediately replace or remove flagged and rejected files without getting stuck in resubmission.</p></div></div>
        <div class="col-md-4"><div class="surface-card card-hover p-4 h-100"><div class="icon-box mb-3"><i class="bi bi-printer"></i></div><h3 class="h6 fw-bold">Instant Admission Slip</h3><p class="text-secondary small mb-0">Once all uploaded documents are verified by an officer, a print-ready Provisional Admission Slip unlocks automatically.</p></div></div>
      </div>
    </section>`,

  '/features': () => {
    const f = [
      ['bi-person-badge', 'Student Registration', 'Generates a unique Application ID (e.g. ADM2026xxxx) with secure bcrypt password hashing.'],
      ['bi-cloud-arrow-up', 'Validated File Upload', 'Supports PDF, JPG, and PNG under 1 MB with server-side magic-byte integrity verification.'],
      ['bi-shield-exclamation', 'Wrong-Document Guard', 'Detects wrong document types, holder-name mismatches, duplicate files, and re-submitted rejected files.'],
      ['bi-patch-check', 'Serial-No Verification', 'Cross-checks certificate serial numbers against the board/college registry in real time.'],
      ['bi-layout-text-sidebar', 'Admin Review Console', 'Inline document preview modal, status filters, and quick wrong-document rejection presets.'],
      ['bi-fingerprint', 'Tamper-Resistant Security', 'JWT role-based authentication, private non-public uploads folder, and SHA-256 checksums.']
    ];
    return `<div class="mb-4"><h1 class="h2 fw-bold mb-1">Platform Capabilities</h1><p class="text-secondary">Everything needed for secure digital college admission verification.</p></div>
      <div class="row g-3">${f.map(x => `<div class="col-md-6 col-lg-4"><div class="surface-card card-hover p-4 h-100"><div class="icon-box mb-3"><i class="bi ${x[0]}" aria-hidden="true"></i></div><h2 class="h6 fw-bold">${x[1]}</h2><p class="text-secondary small mb-0">${x[2]}</p></div></div>`).join('')}</div>`;
  },

  '/how': () => {
    const steps = [
      ['1. Register Online', 'Create your student profile and receive your unique Application ID.'],
      ['2. Upload Documents', 'Select each document type, enter its serial number, and upload a clean PDF, JPG, or PNG scan.'],
      ['3. Automated Pre-Check', 'The system verifies file integrity, detects duplicate or mismatched files, and checks the serial registry.'],
      ['4. Officer Review & Slip', 'Admissions staff preview documents, verify or request replacements, and unlock your Provisional Admission Slip.']
    ];
    return `<div class="mb-4"><h1 class="h2 fw-bold mb-1">How Verification Works</h1><p class="text-secondary">Four simple stages from application to provisional admission.</p></div>
      <div class="row g-3">${steps.map(s => `<div class="col-md-6"><div class="surface-card p-4 h-100"><h2 class="h5 fw-bold text-primary mb-2">${s[0]}</h2><p class="text-secondary mb-0">${s[1]}</p></div></div>`).join('')}</div>`;
  },

  '/contact': () => `
    <div class="row g-4">
      <div class="col-lg-7">
        <div class="surface-card p-4 p-lg-5 h-100">
          <h1 class="h3 fw-bold mb-2">Admission Verification Cell</h1>
          <p class="text-secondary mb-4">Need assistance with document resubmission, serial verification, or portal access? Reach out to our verification desk.</p>
          <div class="d-grid gap-3">
            <div class="d-flex align-items-start gap-3"><div class="icon-box"><i class="bi bi-geo-alt"></i></div><div><div class="fw-semibold">Campus Office</div><div class="text-secondary small">Academic Block A, Ground Floor, Admissions Wing</div></div></div>
            <div class="d-flex align-items-start gap-3"><div class="icon-box"><i class="bi bi-envelope"></i></div><div><div class="fw-semibold">Email Support</div><div class="text-secondary small">admissions@college.edu</div></div></div>
            <div class="d-flex align-items-start gap-3"><div class="icon-box"><i class="bi bi-telephone"></i></div><div><div class="fw-semibold">Helpline (Mon–Sat, 9 AM – 5 PM)</div><div class="text-secondary small">+91 (080) 2345-6789</div></div></div>
          </div>
        </div>
      </div>
      <div class="col-lg-5">
        <div class="surface-card p-4 h-100">
          <h2 class="h5 fw-bold mb-3">Quick Links</h2>
          <div class="d-grid gap-2">
            <a href="#/verify" class="btn btn-outline-primary text-start"><i class="bi bi-qr-code-scan me-2"></i>Verify a Certificate Serial</a>
            <a href="#/track" class="btn btn-outline-primary text-start"><i class="bi bi-search me-2"></i>Track Your Application</a>
            <a href="#/student-login" class="btn btn-primary text-start"><i class="bi bi-box-arrow-in-right me-2"></i>Student Portal Login</a>
          </div>
        </div>
      </div>
    </div>`,

  '/verify': () => `
    <div class="surface-card p-4 p-lg-5 mx-auto" style="max-inline-size:780px">
      <div class="mb-4">
        <h1 class="h3 fw-bold mb-1">Verify Document by Serial Number</h1>
        <p class="text-secondary mb-0">Check authenticity and confirm whether a serial belongs to the expected document type.</p>
      </div>
      <search>
        <form id="vf" class="row g-3 mb-3">
          <div class="col-md-5">
            <label for="serial" class="form-label">Serial Number <span class="text-danger">*</span></label>
            <input class="form-control mono" id="serial" placeholder="e.g. CBSE-12-2024-001234" autocomplete="off" spellcheck="false" required>
          </div>
          <div class="col-md-4">
            <label for="vDocType" class="form-label">Expected Document Type</label>
            <select class="form-select" id="vDocType">
              <option value="">Any Document Type</option>
              ${DOC_TYPES.map(t => `<option>${t}</option>`).join('')}
            </select>
          </div>
          <div class="col-md-3 d-flex align-items-end">
            <button type="submit" class="btn btn-primary w-100"><i class="bi bi-search me-1" aria-hidden="true"></i>Check</button>
          </div>
        </form>
      </search>
      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <span class="small text-secondary">Try sample:</span>
        <button type="button" class="btn btn-sm btn-outline-secondary mono" data-sample-serial="CBSE-12-2024-001234">CBSE-12-2024-001234</button>
        <button type="button" class="btn btn-sm btn-outline-secondary mono" data-sample-serial="CBSE-10-2022-004321">CBSE-10-2022-004321</button>
        <button type="button" class="btn btn-sm btn-outline-secondary mono" data-sample-serial="FAKE-9999-0000">FAKE-9999-0000</button>
      </div>
      <div id="out" aria-live="polite"></div>
    </div>`,

  '/track': () => `
    <div class="surface-card p-4 p-lg-5 mx-auto" style="max-inline-size:780px">
      <div class="mb-4">
        <h1 class="h3 fw-bold mb-1">Track Admission Status</h1>
        <p class="text-secondary mb-0">Enter your Application ID or registered email address to view live verification progress.</p>
      </div>
      <search>
        <form id="tf" class="row g-3 mb-4">
          <div class="col-md-9">
            <label for="q" class="form-label">Application ID or Email <span class="text-danger">*</span></label>
            <input class="form-control" id="q" placeholder="e.g. ADM20261234 or student@email.com" autocomplete="off" spellcheck="false" required>
          </div>
          <div class="col-md-3 d-flex align-items-end">
            <button type="submit" class="btn btn-primary w-100"><i class="bi bi-arrow-right-circle me-1" aria-hidden="true"></i>Track</button>
          </div>
        </form>
      </search>
      <div id="out" aria-live="polite"></div>
    </div>`,

  '/student-register': () => `
    <div class="auth-card auth-card--wide">
      <div class="mb-4">
        <h1 class="h3 fw-bold mb-1">Student Registration</h1>
        <p class="text-secondary small mb-0">Create your applicant account to upload and verify admission documents.</p>
      </div>
      <form id="rf" class="row g-3">
        <div class="col-12">
          <label for="regName" class="form-label">Full Name <span class="text-danger">*</span></label>
          <input id="regName" class="form-control" name="name" autocomplete="name" placeholder="As printed on marksheets (e.g. Rahul Sharma)" required>
        </div>
        <div class="col-md-6">
          <label for="regEmail" class="form-label">Email Address <span class="text-danger">*</span></label>
          <input id="regEmail" class="form-control" type="email" name="email" autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false" placeholder="student@example.com" required>
        </div>
        <div class="col-md-6">
          <label for="regPhone" class="form-label">Phone Number</label>
          <input id="regPhone" class="form-control" type="tel" name="phone" autocomplete="tel" inputmode="tel" placeholder="+91 98765 43210">
        </div>
        <div class="col-md-6">
          <label for="regCourse" class="form-label">Course Applied For</label>
          <input id="regCourse" class="form-control" name="course" placeholder="e.g. BCA / B.Sc CS">
        </div>
        <div class="col-md-6">
          <label for="regPass" class="form-label">Password <span class="text-danger">*</span></label>
          <div class="input-group">
            <input id="regPass" class="form-control" type="password" name="password" autocomplete="new-password" minlength="6" aria-describedby="regPassHelp" required>
            <button type="button" class="btn btn-outline-secondary" data-toggle-pw="regPass" aria-pressed="false" aria-label="Show password"><i class="bi bi-eye" aria-hidden="true"></i></button>
          </div>
          <div id="regPassHelp" class="form-text">Minimum 6 characters.</div>
        </div>
        <div class="col-12 pt-2">
          <button type="submit" class="btn btn-primary w-100">Create Student Account</button>
        </div>
      </form>
      <p class="text-center text-secondary small mt-3 mb-0">Already registered? <a href="#/student-login">Sign in here</a></p>
    </div>`,

  '/student-login': () => loginForm('Student Portal Login', 'Sign in to upload, check, or replace your admission documents.', 'sl', 'email', 'Email Address', 'email', 'email', 'current-password', 'New applicant? <a href="#/student-register">Register here</a>'),
  '/admin-login': () => loginForm('Admin Verification Portal', 'Authorized admission officers only.', 'al', 'username', 'Admin Username', 'text', 'username', 'current-password', 'Demo credentials: <span class="mono">admin</span> / <span class="mono">admin123</span>'),

  '/dashboard': () => `<div id="dash"><div class="surface-card p-5 text-center text-secondary">Loading your application dashboard…</div></div>`,
  '/upload': () => `<div class="surface-card p-5 text-center text-secondary">Opening document upload…</div>`,
  '/admin': () => `<div id="adm"><div class="surface-card p-5 text-center text-secondary">Loading admin verification console…</div></div>`
};

function loginForm(title, subtitle, id, field, label, type, autoField, autoPass, footerHtml) {
  const inputId = `${id}-${field}`;
  const passId = `${id}-password`;
  return `
    <div class="auth-card">
      <div class="mb-4">
        <h1 class="h3 fw-bold mb-1">${title}</h1>
        <p class="text-secondary small mb-0">${subtitle}</p>
      </div>
      <form id="${id}" class="row g-3">
        <div class="col-12">
          <label for="${inputId}" class="form-label">${label} <span class="text-danger">*</span></label>
          <input id="${inputId}" class="form-control" type="${type}" name="${field}" autocomplete="${autoField}" autocorrect="off" autocapitalize="none" spellcheck="false" required>
        </div>
        <div class="col-12">
          <label for="${passId}" class="form-label">Password <span class="text-danger">*</span></label>
          <div class="input-group">
            <input id="${passId}" class="form-control" type="password" name="password" autocomplete="${autoPass}" required>
            <button type="button" class="btn btn-outline-secondary" data-toggle-pw="${passId}" aria-pressed="false" aria-label="Show password"><i class="bi bi-eye" aria-hidden="true"></i></button>
          </div>
        </div>
        <div class="col-12 pt-2">
          <button type="submit" class="btn btn-primary w-100">Sign In</button>
        </div>
      </form>
      <p class="text-center text-secondary small mt-3 mb-0">${footerHtml}</p>
    </div>`;
}

let adminFilter = 'all';
let adminSearch = '';

function renderVerifyResult(r) {
  if (r.valid) {
    return `<div class="alert alert-success border-success-subtle mb-0">
      <div class="d-flex align-items-center gap-2 fw-bold mb-1"><i class="bi bi-patch-check-fill" aria-hidden="true"></i> VERIFIED — AUTHENTIC RECORD</div>
      <div class="small">Document: <b>${esc(r.docType)}</b> · Holder: <b>${esc(r.holderName)}</b> · Issuer: <b>${esc(r.issuer || 'Board/College')}</b></div>
    </div>`;
  }
  if (r.wrongDocType) {
    return `<div class="alert alert-warning border-warning-subtle mb-0">
      <div class="d-flex align-items-center gap-2 fw-bold mb-1"><i class="bi bi-exclamation-triangle-fill" aria-hidden="true"></i> ${esc(r.result)}</div>
      <div class="small">${esc(r.message)}<br>Registered Holder: <b>${esc(r.holderName)}</b> (${esc(r.issuer || 'Board/College')})</div>
    </div>`;
  }
  return `<div class="alert alert-danger border-danger-subtle mb-0">
    <div class="d-flex align-items-center gap-2 fw-bold mb-1"><i class="bi bi-x-octagon-fill" aria-hidden="true"></i> ${esc(r.result)}</div>
    <div class="small">${esc(r.message)}</div>
  </div>`;
}

// ---------- behaviours ----------
const after = {
  '/': () => {
    const f = $('#heroVerifyForm');
    if (!f) return;
    f.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/verify/' + encodeURIComponent($('#heroSerial').value.trim()));
        $('#heroVerifyOut').innerHTML = renderVerifyResult(r);
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  },

  '/verify': () => {
    document.querySelectorAll('[data-sample-serial]').forEach(btn => {
      btn.onclick = () => {
        $('#serial').value = btn.dataset.sampleSerial;
        $('#vf').requestSubmit();
      };
    });
    $('#vf').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const dt = $('#vDocType').value;
        const qs = dt ? '?docType=' + encodeURIComponent(dt) : '';
        const r = await api('/verify/' + encodeURIComponent($('#serial').value.trim()) + qs);
        $('#out').innerHTML = renderVerifyResult(r);
      } catch (err) { toast(err.message, 'error'); }
    };
  },

  '/track': () => $('#tf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/track/' + encodeURIComponent($('#q').value.trim()));
      const steps = ['Received', 'Pending Review', 'Verified'];
      const idx = steps.indexOf(r.status);
      const bad = r.status === 'Needs Resubmission';
      $('#out').innerHTML = `<div class="surface-card p-4">
        <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
          <div><h2 class="h5 fw-bold mb-0">${esc(r.name)}</h2><span class="mono text-secondary small">${esc(r.appId)}</span></div>
          ${badge(r.status)}
        </div>
        <ul class="timeline mb-3">${steps.map((s, i) => {
          const cls = bad && i === 1 ? 'bad' : i <= idx ? 'done' : '';
          const ico = cls === 'bad' ? 'bi-exclamation-triangle-fill' : cls === 'done' ? 'bi-check-circle-fill' : 'bi-circle';
          return `<li class="${cls}"><i class="bi ${ico}" aria-hidden="true"></i><span>${s}</span></li>`;
        }).join('')}</ul>
        ${bad ? '<div class="alert alert-danger small"><i class="bi bi-exclamation-octagon me-1" aria-hidden="true"></i>Action required — sign in to your Student Dashboard to replace rejected documents.</div>' : ''}
        <ul class="list-group">${r.documents.map(d => `<li class="list-group-item d-flex justify-content-between align-items-center gap-2">
          <div><div class="fw-semibold">${esc(d.docType)}</div>${d.note ? `<small class="text-danger">Note: ${esc(d.note)}</small>` : ''}</div>
          ${badge(d.status)}
        </li>`).join('') || '<li class="list-group-item text-secondary">No documents uploaded yet</li>'}</ul>
      </div>`;
    } catch (err) { $('#out').innerHTML = `<div class="alert alert-danger mb-0">${esc(err.message)}</div>`; }
  },

  '/student-register': () => {
    wirePasswordToggles(app);
    $('#rf').onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const r = await api('/student/register', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
        app.innerHTML = `<div class="auth-card text-center">
          <div class="icon-box mx-auto mb-3 text-success bg-success-subtle"><i class="bi bi-check-lg fs-4"></i></div>
          <h1 class="h4 fw-bold mb-2">Registration Successful</h1>
          <p class="text-secondary small">Save your Application ID for tracking your admission status:</p>
          <div class="p-3 bg-light border rounded-3 mono fw-bold fs-5 mb-3">${esc(r.appId)}</div>
          <a href="#/student-login" class="btn btn-primary w-100">Continue to Student Login</a>
        </div>`;
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    };
  },

  '/student-login': () => {
    wirePasswordToggles(app);
    $('#sl').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/student/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
        store.set(r.token, 'student');
        renderNav('/dashboard');
        location.hash = '#/dashboard';
      } catch (err) { toast(err.message, 'error'); }
    };
  },

  '/admin-login': () => {
    wirePasswordToggles(app);
    $('#al').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/admin/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
        store.set(r.token, 'admin');
        renderNav('/admin');
        location.hash = '#/admin';
      } catch (err) { toast(err.message, 'error'); }
    };
  },

  '/upload': () => {
    if (store.t && store.role === 'student') {
      location.hash = '#/dashboard';
      return;
    }
    toast('Please sign in as a student to upload documents');
    location.hash = '#/student-login';
  },

  '/dashboard': async () => {
    if (store.role !== 'student') return (location.hash = '#/student-login');
    try {
      const s = await api('/student/me');
      const docs = s.documents || [];
      const verifiedCount = docs.filter(d => d.status === 'Verified').length;
      const pendingCount = docs.filter(d => d.status === 'Pending').length;
      const needsFix = docs.filter(d => d.status === 'Rejected' || d.autoFlag === 'wrong');
      let replacingId = null;

      $('#dash').innerHTML = `
        <div class="surface-card p-4 mb-4">
          <div class="d-flex justify-content-between align-items-start flex-wrap gap-3">
            <div>
              <div class="text-secondary small fw-semibold text-uppercase">Applicant Dashboard</div>
              <h1 class="h3 fw-bold mb-1">Welcome, ${esc(s.name)}</h1>
              <div class="d-flex flex-wrap align-items-center gap-2 text-secondary small">
                <span>Application ID: <b class="mono text-dark">${esc(s.appId)}</b></span>
                <button type="button" id="copyAppId" class="btn btn-sm btn-outline-secondary py-0 px-2"><i class="bi bi-clipboard me-1" aria-hidden="true"></i>Copy</button>
                <span>· Course: <b class="text-dark">${esc(s.course || 'Not specified')}</b></span>
              </div>
            </div>
            <div>${badge(s.status)}</div>
          </div>
          <div class="row g-3 mt-2">
            <div class="col-6 col-md-3"><div class="kpi-card"><div class="text-secondary small">Uploaded</div><div class="kpi-value">${docs.length}</div></div></div>
            <div class="col-6 col-md-3"><div class="kpi-card"><div class="text-secondary small">Verified</div><div class="kpi-value text-success">${verifiedCount}</div></div></div>
            <div class="col-6 col-md-3"><div class="kpi-card"><div class="text-secondary small">Pending</div><div class="kpi-value text-warning-emphasis">${pendingCount}</div></div></div>
            <div class="col-6 col-md-3"><div class="kpi-card"><div class="text-secondary small">Action Needed</div><div class="kpi-value text-danger">${needsFix.length}</div></div></div>
          </div>
        </div>

        ${needsFix.length ? `<div class="alert alert-danger border-danger-subtle mb-4">
          <div class="fw-bold mb-1"><i class="bi bi-exclamation-triangle-fill me-1" aria-hidden="true"></i>Action Required (${needsFix.length} document${needsFix.length > 1 ? 's' : ''} need correction)</div>
          <ul class="mb-0 small">${needsFix.map(d => `<li><b>${esc(d.docType)}</b> (${esc(d.fileName)}): ${esc(d.note || d.autoCheck)} — click <b>Re-upload</b> or <b>Remove</b> below.</li>`).join('')}</ul>
        </div>` : ''}

        <div class="surface-card p-4 mb-4">
          <div class="d-flex justify-content-between align-items-center mb-3">
            <h2 class="h5 fw-bold mb-0" id="ufTitle">Upload Document</h2>
            <button type="button" id="cancelReplace" class="btn btn-sm btn-outline-secondary d-none">Cancel Replace</button>
          </div>
          <div id="ufAlert"></div>
          <form id="uf" class="row g-3" novalidate>
            <div class="col-md-6">
              <label for="ufDocType" class="form-label">Document Type <span class="text-danger">*</span></label>
              <select class="form-select" name="docType" id="ufDocType">${DOC_TYPES.map(t => `<option>${t}</option>`).join('')}</select>
            </div>
            <div class="col-md-6">
              <label for="ufSerial" class="form-label">Certificate / Serial Number</label>
              <input class="form-control mono" name="serial" id="ufSerial" placeholder="e.g. CBSE-12-2024-001234" autocomplete="off" spellcheck="false">
            </div>
            <div class="col-12">
              <div id="dropzone" class="dropzone w-100">
                <input class="dropzone-input" type="file" name="file" id="ufFile" accept=".pdf,.jpg,.jpeg,.png">
                <i class="bi bi-file-earmark-arrow-up fs-3 text-primary d-block mb-1" aria-hidden="true"></i>
                <span class="fw-semibold d-block" id="dropzoneLabel">Choose or drag &amp; drop a PDF, JPG, or PNG file (less than 1 MB)</span>
                <small class="text-secondary d-block mb-2">Automatic checks verify file format, size (&lt; 1 MB), duplicate uploads, and registry serial details.</small>
                <button type="button" id="chooseFileBtn" class="btn btn-outline-primary btn-sm px-3">
                  <i class="bi bi-folder2-open me-1" aria-hidden="true"></i>Choose File
                </button>
              </div>
            </div>
            <div class="col-12 d-flex justify-content-end">
              <button type="submit" class="btn btn-primary px-4" id="ufBtn"><i class="bi bi-cloud-arrow-up me-1" aria-hidden="true"></i>Upload Document</button>
            </div>
          </form>
        </div>

        <div class="surface-card p-4 mb-4">
          <h2 class="h5 fw-bold mb-3">My Documents</h2>
          <div class="table-responsive">
            <table class="table align-middle mb-0 mobile-cards-table">
              <thead><tr><th>Document</th><th>Serial</th><th>Auto-check</th><th>Status</th><th>Officer Note</th><th class="text-end">Actions</th></tr></thead>
              <tbody>${docs.map(d => `<tr class="${d.status === 'Rejected' || d.autoFlag === 'wrong' ? 'table-danger' : ''}">
                <td data-label="Document"><div class="fw-semibold">${esc(d.docType)}</div><small class="text-secondary">${esc(d.fileName)}</small></td>
                <td data-label="Serial"><span class="mono small">${esc(d.serial) || '—'}</span></td>
                <td data-label="Auto-check">${flagBadge(d)}<div class="small mt-1 ${d.autoFlag === 'wrong' ? 'text-danger fw-semibold' : 'text-secondary'}">${esc(d.autoCheck)}</div></td>
                <td data-label="Status">${badge(d.status)}</td>
                <td data-label="Officer Note"><small class="text-danger">${esc(d.note) || '—'}</small></td>
                <td class="text-end text-nowrap mobile-actions">${d.status !== 'Verified'
                  ? `<button type="button" class="btn btn-sm ${d.status === 'Rejected' || d.autoFlag === 'wrong' ? 'btn-warning' : 'btn-outline-primary'}" data-replace="${d.id}">${d.status === 'Rejected' || d.autoFlag === 'wrong' ? 'Re-upload' : 'Replace'}</button>
                     <button type="button" class="btn btn-sm btn-outline-danger ms-1" data-del="${d.id}" aria-label="Remove ${esc(d.docType)}">Remove</button>`
                  : '<span class="badge bg-light text-secondary border">Verified &amp; Locked</span>'}</td>
              </tr>`).join('') || '<tr><td colspan="6" class="text-center text-secondary py-4">No documents uploaded yet. Upload your certificates above.</td></tr>'}</tbody>
            </table>
          </div>
        </div>

        ${s.status === 'Verified' ? `<div class="slip">
          <div class="slip-header d-flex justify-content-between align-items-center flex-wrap gap-2">
            <div>
              <div class="small text-uppercase fw-bold text-primary">Provisional Admission Verification Slip</div>
              <h2 class="h4 fw-bold mb-0">AdmissionVerify Official Confirmation</h2>
            </div>
            <span class="badge bg-success fs-6 px-3 py-2"><i class="bi bi-patch-check-fill me-1" aria-hidden="true"></i>VERIFIED</span>
          </div>
          <div class="row g-3 mb-3">
            <div class="col-md-6"><small class="text-secondary d-block">Student Name</small><b>${esc(s.name)}</b></div>
            <div class="col-md-6"><small class="text-secondary d-block">Application ID</small><b class="mono">${esc(s.appId)}</b></div>
            <div class="col-md-6"><small class="text-secondary d-block">Program / Course</small><b>${esc(s.course || '—')}</b></div>
            <div class="col-md-6"><small class="text-secondary d-block">Verification Date</small><b>${new Date().toLocaleDateString()}</b></div>
          </div>
          <div class="small text-secondary mb-3">Verified Documents: ${docs.map(d => esc(d.docType)).join(', ')}</div>
          <button type="button" id="printSlipBtn" class="btn btn-primary no-print"><i class="bi bi-printer me-1" aria-hidden="true"></i>Print Provisional Slip</button>
        </div>` : ''}`;

      const copyBtn = $('#copyAppId');
      if (copyBtn) {
        copyBtn.onclick = async () => {
          try { await navigator.clipboard.writeText(s.appId); toast('Application ID copied', 'success'); }
          catch { toast(s.appId); }
        };
      }
      const printBtn = $('#printSlipBtn');
      if (printBtn) printBtn.onclick = () => window.print();

      const fileInput = $('#ufFile');
      const dropzone = $('#dropzone');
      const chooseFileBtn = $('#chooseFileBtn');
      const updateFileLabel = (file) => {
        $('#dropzoneLabel').textContent = file
          ? `Selected: ${file.name} (${formatBytes(file.size)})`
          : 'Choose or drag & drop a PDF, JPG, or PNG file (less than 1 MB)';
        if (file) {
          const clientErr = validateClientFile(file);
          if (clientErr) {
            $('#ufAlert').innerHTML = `<div class="alert alert-danger py-2 mb-3 small">${esc(clientErr)}</div>`;
            toast(clientErr, 'error');
          } else if (!replacingId) {
            $('#ufAlert').innerHTML = '';
          }
        }
      };
      chooseFileBtn.onclick = (e) => {
        e.stopPropagation();
        fileInput.click();
      };
      dropzone.onclick = (e) => {
        if (!e.target.closest('button')) fileInput.click();
      };
      fileInput.onchange = () => updateFileLabel(fileInput.files[0]);
      ['dragenter', 'dragover'].forEach(ev => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('is-dragover'); }));
      ['dragleave', 'drop'].forEach(ev => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('is-dragover'); }));
      dropzone.addEventListener('drop', (e) => {
        if (e.dataTransfer.files?.length) {
          fileInput.files = e.dataTransfer.files;
          updateFileLabel(fileInput.files[0]);
        }
      });

      $('#cancelReplace').onclick = () => {
        replacingId = null;
        $('#ufTitle').textContent = 'Upload Document';
        $('#ufBtn').innerHTML = '<i class="bi bi-cloud-arrow-up me-1" aria-hidden="true"></i>Upload Document';
        $('#cancelReplace').classList.add('d-none');
        $('#ufAlert').innerHTML = '';
        $('#uf').reset();
        updateFileLabel(null);
      };

      document.querySelectorAll('[data-replace]').forEach(btn => {
        btn.onclick = () => {
          const doc = docs.find(d => d.id === btn.dataset.replace);
          if (!doc) return;
          replacingId = doc.id;
          $('#ufTitle').textContent = 'Re-upload / Replace Document';
          $('#ufBtn').innerHTML = '<i class="bi bi-arrow-repeat me-1" aria-hidden="true"></i>Replace Document';
          $('#cancelReplace').classList.remove('d-none');
          $('#ufDocType').value = doc.docType;
          $('#ufSerial').value = doc.serial || '';
          $('#ufAlert').innerHTML = `<div class="alert alert-warning py-2 mb-3 small">Replacing <b>${esc(doc.docType)}</b> (${esc(doc.fileName)}). Select the corrected file below.</div>`;
          $('#uf').scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
      });

      document.querySelectorAll('[data-del]').forEach(btn => {
        btn.onclick = async () => {
          if (!confirm('Remove this uploaded document?')) return;
          try {
            await api('/student/documents/' + btn.dataset.del, { method: 'DELETE' });
            toast('Document removed', 'success');
            route();
          } catch (err) { toast(err.message, 'error'); }
        };
      });

      $('#uf').onsubmit = async (e) => {
        e.preventDefault();
        const file = fileInput.files[0];
        const clientErr = validateClientFile(file);
        if (clientErr) {
          $('#ufAlert').innerHTML = `<div class="alert alert-danger py-2 mb-3 small">${esc(clientErr)}</div>`;
          return toast(clientErr, 'error');
        }
        const submitBtn = $('#ufBtn');
        submitBtn.disabled = true;
        try {
          const fd = new FormData(e.target);
          const r = replacingId
            ? await api('/student/documents/' + replacingId, { method: 'PUT', body: fd })
            : await api('/student/upload', { method: 'POST', body: fd });
          if (r.autoFlag === 'wrong') {
            toast('Warning: possible wrong document — ' + r.autoCheck, 'error');
          } else {
            toast((replacingId ? 'Replaced' : 'Uploaded') + ' — ' + r.autoCheck, 'success');
          }
          route();
        } catch (err) {
          $('#ufAlert').innerHTML = `<div class="alert alert-danger py-2 mb-3 small">${esc(err.message)}</div>`;
          toast(err.message, 'error');
          submitBtn.disabled = false;
        }
      };
    } catch (err) { toast(err.message, 'error'); location.hash = '#/student-login'; }
  },

  '/admin': async () => {
    if (store.role !== 'admin') return (location.hash = '#/admin-login');
    try {
      const [apps, reg] = await Promise.all([api('/admin/applications'), api('/admin/registry')]);
      const hasWrong = (a) => a.documents.some(d => d.autoFlag === 'wrong' || d.status === 'Rejected');
      const totalWrong = apps.filter(hasWrong).length;
      const totalPending = apps.filter(a => a.status === 'Pending Review').length;
      const totalVerified = apps.filter(a => a.status === 'Verified').length;

      $('#adm').innerHTML = `
        <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-4">
          <div>
            <div class="text-secondary small fw-semibold text-uppercase">Officer Console</div>
            <h1 class="h3 fw-bold mb-0">Admin Verification Dashboard</h1>
          </div>
        </div>

        <div class="row g-3 mb-4">
          <div class="col-6 col-md-3"><div class="kpi-card"><div class="text-secondary small">Applications</div><div class="kpi-value">${apps.length}</div></div></div>
          <div class="col-6 col-md-3"><div class="kpi-card"><div class="text-secondary small">Pending Review</div><div class="kpi-value text-warning-emphasis">${totalPending}</div></div></div>
          <div class="col-6 col-md-3"><div class="kpi-card"><div class="text-secondary small">Wrong / Flagged</div><div class="kpi-value text-danger">${totalWrong}</div></div></div>
          <div class="col-6 col-md-3"><div class="kpi-card"><div class="text-secondary small">Verified</div><div class="kpi-value text-success">${totalVerified}</div></div></div>
        </div>

        <div class="surface-card p-3 p-md-4 mb-4">
          <div class="row g-2 align-items-center mb-3">
            <div class="col-lg-5">
              <search>
                <label for="adminSearchInput" class="visually-hidden">Search applicants</label>
                <input id="adminSearchInput" type="search" class="form-control" placeholder="Search by student name, App ID, email, or course..." value="${esc(adminSearch)}">
              </search>
            </div>
            <div class="col-lg-7 d-flex justify-content-lg-end flex-wrap gap-1">
              ${[['all', 'All'], ['flagged', 'Wrong / Flagged'], ['pending', 'Pending Review'], ['rejected', 'Needs Resubmission'], ['verified', 'Verified']].map(([k, lbl]) =>
                `<button type="button" class="btn btn-sm ${adminFilter === k ? 'btn-primary' : 'btn-outline-secondary'}" data-filter="${k}">${lbl}</button>`
              ).join('')}
            </div>
          </div>

          <div id="adminAppsList" class="d-grid gap-3"></div>
        </div>

        <div class="surface-card p-4">
          <h2 class="h5 fw-bold mb-3">Serial Number Registry (${reg.length})</h2>
          <form id="rg" class="row g-2 mb-3">
            <div class="col-md-3">
              <label for="rgSerial" class="form-label">Serial Number</label>
              <input id="rgSerial" class="form-control mono" name="serial" placeholder="CBSE-12-2024-..." required>
            </div>
            <div class="col-md-3">
              <label for="rgDocType" class="form-label">Document Type</label>
              <select id="rgDocType" class="form-select" name="docType">${DOC_TYPES.map(t => `<option>${t}</option>`).join('')}</select>
            </div>
            <div class="col-md-3">
              <label for="rgHolder" class="form-label">Holder Name</label>
              <input id="rgHolder" class="form-control" name="holderName" placeholder="Full Name" required>
            </div>
            <div class="col-md-2">
              <label for="rgIssuer" class="form-label">Issuer</label>
              <input id="rgIssuer" class="form-control" name="issuer" placeholder="CBSE / Board">
            </div>
            <div class="col-md-1 d-flex align-items-end">
              <button type="submit" class="btn btn-primary w-100">Add</button>
            </div>
          </form>
          <div class="table-responsive">
            <table class="table table-sm align-middle mb-0 mobile-cards-table">
              <thead><tr><th>Serial</th><th>Document Type</th><th>Holder Name</th><th>Issuer</th></tr></thead>
              <tbody>${reg.map(r => `<tr><td data-label="Serial" class="mono fw-semibold">${esc(r.serial)}</td><td data-label="Document Type">${esc(r.docType)}</td><td data-label="Holder Name">${esc(r.holderName)}</td><td data-label="Issuer">${esc(r.issuer || '—')}</td></tr>`).join('')}</tbody>
            </table>
          </div>
        </div>`;

      const renderAdminApps = () => {
        const q = adminSearch.trim().toLowerCase();
        const filtered = apps.filter(a => {
          const matchesFilter =
            adminFilter === 'flagged' ? hasWrong(a) :
            adminFilter === 'pending' ? a.status === 'Pending Review' :
            adminFilter === 'rejected' ? a.status === 'Needs Resubmission' :
            adminFilter === 'verified' ? a.status === 'Verified' : true;
          const matchesQuery = !q || [a.name, a.appId, a.email, a.course].some(v => (v || '').toLowerCase().includes(q));
          return matchesFilter && matchesQuery;
        });

        $('#adminAppsList').innerHTML = filtered.map(a => `<div class="border rounded-4 p-3 ${hasWrong(a) ? 'border-danger-subtle bg-danger-subtle bg-opacity-10' : 'bg-white'}">
          <div class="d-flex justify-content-between align-items-start flex-wrap gap-2 mb-2">
            <div>
              <span class="fw-bold">${esc(a.name)}</span>
              <span class="mono text-secondary small ms-2">${esc(a.appId)}</span>
              <div class="small text-secondary">${esc(a.email)} ${a.phone ? '· ' + esc(a.phone) : ''} ${a.course ? '· ' + esc(a.course) : ''}</div>
            </div>
            ${badge(a.status)}
          </div>
          <div class="table-responsive"><table class="table table-sm mb-0 align-middle mobile-cards-table"><tbody>${a.documents.map(d => `<tr class="${d.autoFlag === 'wrong' ? 'table-danger' : ''}">
            <td data-label="Document">
              <b>${esc(d.docType)}</b> <small class="text-secondary">(${esc(d.fileName)})</small> ${flagBadge(d)}<br>
              <small class="text-secondary">Serial: <span class="mono">${esc(d.serial) || '—'}</span> | ${esc(d.autoCheck)}</small>
              ${d.note ? `<br><small class="text-danger fw-semibold">Rejection note: ${esc(d.note)}</small>` : ''}
            </td>
            <td data-label="Status">${badge(d.status)}</td>
            <td class="text-end text-nowrap mobile-actions">
              <div class="d-inline-flex align-items-center flex-wrap gap-1 justify-content-end">
                <button type="button" class="btn btn-sm btn-outline-secondary" data-view="${d.id}" data-vmeta="${esc(JSON.stringify({ docType: d.docType, fileName: d.fileName, studentName: a.name, serial: d.serial }))}"><i class="bi bi-eye me-1" aria-hidden="true"></i>Preview</button>
                <label for="verdict-${d.id}" class="visually-hidden">Select Right or Wrong for ${esc(d.docType)}</label>
                <select id="verdict-${d.id}" class="form-select form-select-sm w-auto ${d.status === 'Verified' ? 'border-success text-success fw-semibold' : d.status === 'Rejected' ? 'border-danger text-danger fw-semibold' : ''}" data-verdict-select="${d.id}" data-prev="${esc(d.status)}">
                  <option value="Pending" ${d.status === 'Pending' ? 'selected' : ''}>Select Right / Wrong</option>
                  <option value="Verified" ${d.status === 'Verified' ? 'selected' : ''}>Right (Verified)</option>
                  <option value="Rejected" ${d.status === 'Rejected' ? 'selected' : ''}>Wrong (Rejected)</option>
                </select>
              </div>
            </td>
          </tr>
          <tr id="rej-row-${d.id}" class="d-none"><td colspan="3" class="bg-light rounded">
            <div class="p-2">
              <div class="small fw-semibold mb-1">Document marked Wrong — select a reason or type a note:</div>
              <div class="d-flex flex-wrap gap-1 mb-2">${REJECT_PRESETS.map(p => `<button type="button" class="btn btn-sm btn-outline-danger" data-preset="${d.id}" data-msg="${esc(p)}">${esc(p)}</button>`).join('')}</div>
              <div class="d-flex flex-column flex-sm-row gap-2">
                <label for="rej-note-${d.id}" class="visually-hidden">Rejection reason</label>
                <input class="form-control form-control-sm" id="rej-note-${d.id}" placeholder="Reason why document is wrong" value="${esc(d.note || (d.autoFlag === 'wrong' ? d.autoCheck : ''))}">
                <div class="d-flex gap-2">
                  <button type="button" class="btn btn-sm btn-danger flex-fill" data-confirm-reject="${d.id}">Confirm Wrong</button>
                  <button type="button" class="btn btn-sm btn-outline-secondary flex-fill" data-cancel-reject="${d.id}">Cancel</button>
                </div>
              </div>
            </div>
          </td></tr>`).join('') || '<tr><td class="text-secondary small">No documents uploaded yet — student must upload a document before it can be verified.</td></tr>'}</tbody></table></div>
        </div>`).join('') || '<div class="alert alert-info mb-0">No matching applications found.</div>';

        document.querySelectorAll('[data-verdict-select]').forEach(sel => sel.onchange = async () => {
          const id = sel.dataset.verdictSelect;
          const next = sel.value;
          const rejRow = $('#rej-row-' + id);
          if (next === 'Rejected') {
            rejRow.classList.remove('d-none');
            const noteInput = $('#rej-note-' + id);
            if (noteInput) noteInput.focus();
            return;
          }
          rejRow.classList.add('d-none');
          try {
            await api('/admin/documents/' + id, {
              method: 'PATCH',
              body: { status: next, verdict: next === 'Verified' ? 'Right' : 'Pending', note: '' }
            });
            toast(next === 'Verified' ? 'Document marked Right (Verified)' : 'Document set to Pending', 'success');
            route();
          } catch (err) {
            sel.value = sel.dataset.prev || 'Pending';
            toast(err.message, 'error');
          }
        });
        document.querySelectorAll('[data-cancel-reject]').forEach(b => b.onclick = () => {
          const id = b.dataset.cancelReject;
          $('#rej-row-' + id).classList.add('d-none');
          const sel = $('#verdict-' + id);
          if (sel) sel.value = sel.dataset.prev || 'Pending';
        });
        document.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
          $('#rej-note-' + b.dataset.preset).value = b.dataset.msg;
        });
        document.querySelectorAll('[data-confirm-reject]').forEach(b => b.onclick = async () => {
          const id = b.dataset.confirmReject;
          const note = ($('#rej-note-' + id).value || '').trim();
          if (!note) return toast('Please choose or enter a reason why document is wrong', 'error');
          try {
            await api('/admin/documents/' + id, { method: 'PATCH', body: { status: 'Rejected', verdict: 'Wrong', note } });
            toast('Document marked Wrong (Rejected)', 'success');
            route();
          } catch (err) { toast(err.message, 'error'); }
        });
        document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => {
          const meta = JSON.parse(b.dataset.vmeta || '{}');
          openPreviewModal(b.dataset.view, meta);
        });
      };

      renderAdminApps();
      $('#adminSearchInput').oninput = (e) => { adminSearch = e.target.value; renderAdminApps(); };
      document.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => {
        adminFilter = b.dataset.filter;
        document.querySelectorAll('[data-filter]').forEach(btn => {
          const active = btn.dataset.filter === adminFilter;
          btn.classList.toggle('btn-primary', active);
          btn.classList.toggle('btn-outline-secondary', !active);
        });
        renderAdminApps();
      });

      $('#rg').onsubmit = async (e) => {
        e.preventDefault();
        try { await api('/admin/registry', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Serial added to registry', 'success'); route(); }
        catch (err) { toast(err.message, 'error'); }
      };
    } catch (err) { toast(err.message, 'error'); location.hash = '#/admin-login'; }
  }
};

function route() {
  const path = location.hash.replace('#', '') || '/';
  const view = views[path] || views['/'];
  app.innerHTML = view();
  renderNav(views[path] ? path : '/');
  (after[path] || (() => {}))();
  const navCollapse = $('#nav');
  if (navCollapse?.classList.contains('show') && window.bootstrap?.Collapse) {
    bootstrap.Collapse.getOrCreateInstance(navCollapse).hide();
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
route();
