const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const app = express();
const PORT = process.env.PORT || 3000;
const SECRET = process.env.JWT_SECRET || 'change-this-secret';
const DB_FILE = path.join(__dirname, 'db.json');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_DOC_TYPES = ['10th Marksheet', '12th Marksheet', 'Transfer Certificate', 'ID Proof'];
const MAX_FILE_BYTES = 1024 * 1024; // strictly less than 1 MB
const ALLOWED_MIME_EXT = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png']
};

// ---------- tiny JSON "database" ----------
function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    const seed = {
      admins: [{ username: 'admin', password: bcrypt.hashSync('admin123', 10) }],
      students: [],
      documents: [],
      registry: [ // serial numbers issued by board/college (demo data)
        { serial: 'CBSE-12-2024-001234', docType: '12th Marksheet', holderName: 'Rahul Sharma', issuer: 'CBSE' },
        { serial: 'CBSE-10-2022-004321', docType: '10th Marksheet', holderName: 'Rahul Sharma', issuer: 'CBSE' }
      ]
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}
const saveDB = (db) => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
const uid = () => crypto.randomBytes(6).toString('hex');

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch { /* ignore cleanup errors */ }
}

function removeStoredFile(storedName) {
  if (!storedName) return;
  safeUnlink(path.join(UPLOAD_DIR, path.basename(storedName)));
}

// Verify file buffer matches actual PDF/JPEG/PNG magic bytes and declared mimetype
function validateUploadedFile(file) {
  if (!file) return { ok: false, error: 'File required' };
  const ext = path.extname(file.originalname || '').toLowerCase();
  const expectedExts = ALLOWED_MIME_EXT[file.mimetype];
  if (!expectedExts || !expectedExts.includes(ext)) {
    return { ok: false, error: 'File extension does not match file type (only PDF, JPG, PNG allowed)' };
  }
  const buf = fs.readFileSync(file.path);
  if (!buf.length) {
    return { ok: false, error: 'Uploaded file is empty (0 bytes)' };
  }
  if (buf.length >= MAX_FILE_BYTES) {
    return { ok: false, error: 'File too large (must be less than 1 MB)' };
  }
  const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
  const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
  const isJpg = buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;

  const magicValid =
    (file.mimetype === 'application/pdf' && isPdf) ||
    (file.mimetype === 'image/png' && isPng) ||
    (file.mimetype === 'image/jpeg' && isJpg);

  if (!magicValid) {
    return { ok: false, error: 'Invalid or corrupted file content (does not match PDF/JPG/PNG format)' };
  }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { ok: true, sha256 };
}

function detectFilenameHint(fileName, docType) {
  const lower = (fileName || '').toLowerCase();
  const hints = [
    { key: '10th Marksheet', re: /\b(10th|ssc|matric|class[\s_-]*10)\b/ },
    { key: '12th Marksheet', re: /\b(12th|hsc|inter|class[\s_-]*12)\b/ },
    { key: 'Transfer Certificate', re: /\b(tc|transfer|leaving)\b/ },
    { key: 'ID Proof', re: /\b(aadhar|aadhaar|pan|passport|voter|id[\s_-]*card|driving)\b/ }
  ];
  const matched = hints.find(h => h.re.test(lower));
  if (matched && matched.key !== docType) {
    return `Filename looks like "${matched.key}" instead of "${docType}"`;
  }
  return null;
}

// Analyze uploaded document for wrong-document issues
function analyzeDocument({ db, student, docType, serial, fileName, sha256, excludeDocId = null }) {
  const issues = [];
  let severity = 'ok'; // 'ok' | 'warning' | 'wrong'
  const escalate = (lvl) => {
    if (lvl === 'wrong') severity = 'wrong';
    else if (lvl === 'warning' && severity === 'ok') severity = 'warning';
  };

  const cleanSerial = (serial || '').trim();
  const otherDocs = db.documents.filter(d => d.id !== excludeDocId);
  const myOtherDocs = otherDocs.filter(d => d.studentId === student.id);

  // Duplicate file checks for this student
  const sameHashOtherType = myOtherDocs.find(d => d.sha256 === sha256 && d.docType !== docType);
  if (sameHashOtherType) {
    issues.push(`Same file already uploaded under "${sameHashOtherType.docType}"`);
    escalate('wrong');
  }
  const sameHashRejected = myOtherDocs.find(d => d.sha256 === sha256 && d.status === 'Rejected');
  if (sameHashRejected) {
    issues.push('This exact file was previously rejected — upload a corrected document');
    escalate('wrong');
  }

  // Filename heuristic check
  const nameHint = detectFilenameHint(fileName, docType);
  if (nameHint) {
    issues.push(nameHint);
    escalate('warning');
  }

  // Serial & registry checks
  let autoCheck = 'Serial matches registry';
  if (!cleanSerial) {
    autoCheck = 'No serial given';
    issues.push('No serial number provided');
    escalate('warning');
  } else {
    const duplicateSerialOtherStudent = otherDocs.find(
      d => d.serial && d.serial.toLowerCase() === cleanSerial.toLowerCase() && d.studentId !== student.id
    );
    if (duplicateSerialOtherStudent) {
      issues.push('Serial number already used by another applicant');
      escalate('wrong');
    }

    const duplicateSerialSameStudent = myOtherDocs.find(
      d => d.serial && d.serial.toLowerCase() === cleanSerial.toLowerCase() && d.docType !== docType
    );
    if (duplicateSerialSameStudent) {
      issues.push(`Serial number already used for "${duplicateSerialSameStudent.docType}"`);
      escalate('wrong');
    }

    const entry = db.registry.find(r => r.serial.toLowerCase() === cleanSerial.toLowerCase());
    if (!entry) {
      autoCheck = 'Serial NOT found in registry (possible fake)';
      issues.push(autoCheck);
      escalate('warning');
    } else {
      const typeMismatch = entry.docType.trim().toLowerCase() !== docType.trim().toLowerCase();
      const nameMismatch = entry.holderName.trim().toLowerCase() !== student.name.trim().toLowerCase();
      if (typeMismatch) {
        issues.push(`Wrong document type: serial belongs to "${entry.docType}", not "${docType}"`);
        escalate('wrong');
      }
      if (nameMismatch) {
        issues.push(`Name mismatch: registry holder is "${entry.holderName}"`);
        escalate('wrong');
      }
      if (typeMismatch && nameMismatch) {
        autoCheck = `Wrong doc type (${entry.docType}) & name mismatch (${entry.holderName})`;
      } else if (typeMismatch) {
        autoCheck = `Wrong document type: serial is for ${entry.docType}`;
      } else if (nameMismatch) {
        autoCheck = `Serial found but name mismatch (${entry.holderName})`;
      } else if (issues.length) {
        autoCheck = issues[0];
      } else {
        autoCheck = 'Serial & document type match registry';
      }
    }
  }

  if (severity === 'wrong' && (!cleanSerial || autoCheck === 'Serial matches registry')) {
    autoCheck = issues[0] || 'Possible wrong document';
  }

  return { autoCheck, autoFlag: severity, issues };
}

// ---------- middleware ----------
app.use(cors());
app.use(express.json());
app.use('/uploads', (req, res) => res.status(403).end()); // files private
app.use(express.static(path.join(__dirname, '..', 'frontend')));

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, Date.now() + '-' + uid() + path.extname(file.originalname))
  }),
  limits: { fileSize: MAX_FILE_BYTES - 1 },
  fileFilter: (req, file, cb) =>
    ALLOWED_MIME_EXT[file.mimetype] ? cb(null, true) : cb(new Error('Only PDF/JPG/PNG allowed'))
});

const auth = (role) => (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const p = jwt.verify(token, SECRET);
    if (p.role !== role) return res.status(403).json({ error: 'Forbidden' });
    req.user = p;
    next();
  } catch { res.status(401).json({ error: 'Please login again' }); }
};

function computeStatus(docs) {
  if (!docs.length) return 'Received';
  if (docs.some(d => d.status === 'Rejected')) return 'Needs Resubmission';
  if (docs.every(d => d.status === 'Verified')) return 'Verified';
  return 'Pending Review';
}
const publicStudent = (s, db) => {
  const documents = db.documents.filter(d => d.studentId === s.id);
  return { id: s.id, appId: s.appId, name: s.name, email: s.email, phone: s.phone, course: s.course,
           status: computeStatus(documents), documents };
};

// ---------- student ----------
app.post('/api/student/register', (req, res) => {
  const { name, email, phone, course, password } = req.body;
  if (!name || !email || !password || password.length < 6) return res.status(400).json({ error: 'Name, email and password (min 6) required' });
  const db = loadDB();
  if (db.students.some(s => s.email.toLowerCase() === email.trim().toLowerCase())) return res.status(409).json({ error: 'Email already registered' });
  const student = {
    id: uid(), appId: 'ADM' + new Date().getFullYear() + Math.floor(1000 + Math.random() * 9000),
    name: name.trim(), email: email.trim(), phone: (phone || '').trim(), course: (course || '').trim(),
    password: bcrypt.hashSync(password, 10), createdAt: new Date().toISOString()
  };
  db.students.push(student);
  saveDB(db);
  res.json({ message: 'Registered', appId: student.appId });
});

app.post('/api/student/login', (req, res) => {
  const db = loadDB();
  const s = db.students.find(x => x.email.toLowerCase() === (req.body.email || '').trim().toLowerCase());
  if (!s || !bcrypt.compareSync(req.body.password || '', s.password)) return res.status(401).json({ error: 'Invalid email or password' });
  res.json({ token: jwt.sign({ role: 'student', id: s.id }, SECRET, { expiresIn: '8h' }) });
});

app.get('/api/student/me', auth('student'), (req, res) => {
  const db = loadDB();
  const s = db.students.find(x => x.id === req.user.id);
  if (!s) return res.status(401).json({ error: 'Student account not found, please login again' });
  res.json(publicStudent(s, db));
});

app.post('/api/student/upload', auth('student'), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'File required' });

  const fileCheck = validateUploadedFile(req.file);
  if (!fileCheck.ok) {
    safeUnlink(req.file.path);
    return res.status(400).json({ error: fileCheck.error });
  }

  const docType = (req.body.docType || '').trim();
  const serial = (req.body.serial || '').trim();
  const replaceDocId = (req.body.replaceDocId || '').trim();

  if (!ALLOWED_DOC_TYPES.includes(docType)) {
    safeUnlink(req.file.path);
    return res.status(400).json({ error: 'Invalid document type selected' });
  }

  const db = loadDB();
  const student = db.students.find(x => x.id === req.user.id);
  if (!student) {
    safeUnlink(req.file.path);
    return res.status(401).json({ error: 'Student account not found, please login again' });
  }

  let existingDoc = null;
  if (replaceDocId) {
    existingDoc = db.documents.find(d => d.id === replaceDocId && d.studentId === student.id);
    if (!existingDoc) {
      safeUnlink(req.file.path);
      return res.status(404).json({ error: 'Document to replace was not found' });
    }
    if (existingDoc.status === 'Verified') {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: 'Verified documents cannot be replaced' });
    }
  } else {
    const duplicateExact = db.documents.find(
      d => d.studentId === student.id && d.docType === docType && d.sha256 === fileCheck.sha256
    );
    if (duplicateExact) {
      safeUnlink(req.file.path);
      const msg = duplicateExact.status === 'Rejected'
        ? 'You already uploaded this rejected file. Please upload a corrected document.'
        : 'You have already uploaded this exact file for ' + docType + '.';
      return res.status(409).json({ error: msg });
    }
  }

  const analysis = analyzeDocument({
    db,
    student,
    docType,
    serial,
    fileName: req.file.originalname,
    sha256: fileCheck.sha256,
    excludeDocId: existingDoc ? existingDoc.id : null
  });

  if (existingDoc) {
    removeStoredFile(existingDoc.storedName);
    Object.assign(existingDoc, {
      docType,
      serial,
      fileName: req.file.originalname,
      storedName: req.file.filename,
      sha256: fileCheck.sha256,
      status: 'Pending',
      verdict: 'Pending',
      note: '',
      autoCheck: analysis.autoCheck,
      autoFlag: analysis.autoFlag,
      issues: analysis.issues,
      uploadedAt: new Date().toISOString()
    });
    saveDB(db);
    return res.json({ message: 'Document replaced', ...analysis, document: existingDoc });
  }

  const doc = {
    id: uid(),
    studentId: student.id,
    docType,
    serial,
    fileName: req.file.originalname,
    storedName: req.file.filename,
    sha256: fileCheck.sha256,
    status: 'Pending',
    verdict: 'Pending',
    note: '',
    autoCheck: analysis.autoCheck,
    autoFlag: analysis.autoFlag,
    issues: analysis.issues,
    uploadedAt: new Date().toISOString()
  };
  db.documents.push(doc);
  saveDB(db);
  res.json({ message: 'Uploaded', ...analysis, document: doc });
});

// Replace a wrong or rejected document directly by ID
app.put('/api/student/documents/:id', auth('student'), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Replacement file required' });

  const fileCheck = validateUploadedFile(req.file);
  if (!fileCheck.ok) {
    safeUnlink(req.file.path);
    return res.status(400).json({ error: fileCheck.error });
  }

  const db = loadDB();
  const student = db.students.find(x => x.id === req.user.id);
  if (!student) {
    safeUnlink(req.file.path);
    return res.status(401).json({ error: 'Student account not found, please login again' });
  }

  const doc = db.documents.find(d => d.id === req.params.id && d.studentId === student.id);
  if (!doc) {
    safeUnlink(req.file.path);
    return res.status(404).json({ error: 'Document not found' });
  }
  if (doc.status === 'Verified') {
    safeUnlink(req.file.path);
    return res.status(400).json({ error: 'Verified documents cannot be replaced' });
  }
  if (doc.status === 'Rejected' && doc.sha256 === fileCheck.sha256) {
    safeUnlink(req.file.path);
    return res.status(400).json({ error: 'This is the exact same rejected file. Please upload a corrected document.' });
  }

  const docType = (req.body.docType || doc.docType || '').trim();
  const serial = req.body.serial !== undefined ? req.body.serial.trim() : doc.serial;
  if (!ALLOWED_DOC_TYPES.includes(docType)) {
    safeUnlink(req.file.path);
    return res.status(400).json({ error: 'Invalid document type selected' });
  }

  const analysis = analyzeDocument({
    db,
    student,
    docType,
    serial,
    fileName: req.file.originalname,
    sha256: fileCheck.sha256,
    excludeDocId: doc.id
  });

  removeStoredFile(doc.storedName);
  Object.assign(doc, {
    docType,
    serial,
    fileName: req.file.originalname,
    storedName: req.file.filename,
    sha256: fileCheck.sha256,
    status: 'Pending',
    verdict: 'Pending',
    note: '',
    autoCheck: analysis.autoCheck,
    autoFlag: analysis.autoFlag,
    issues: analysis.issues,
    uploadedAt: new Date().toISOString()
  });
  saveDB(db);
  res.json({ message: 'Document replaced', ...analysis, document: doc });
});

// Allow student to remove a wrongly uploaded (Pending/Rejected) document
app.delete('/api/student/documents/:id', auth('student'), (req, res) => {
  const db = loadDB();
  const idx = db.documents.findIndex(d => d.id === req.params.id && d.studentId === req.user.id);
  if (idx === -1) return res.status(404).json({ error: 'Document not found' });
  const doc = db.documents[idx];
  if (doc.status === 'Verified') return res.status(400).json({ error: 'Verified documents cannot be deleted' });
  removeStoredFile(doc.storedName);
  db.documents.splice(idx, 1);
  saveDB(db);
  res.json({ message: 'Document removed' });
});

// ---------- public ----------
app.get('/api/track/:q', (req, res) => {
  const db = loadDB();
  const q = req.params.q.trim().toLowerCase();
  const s = db.students.find(x => x.appId.toLowerCase() === q || x.email.toLowerCase() === q);
  if (!s) return res.status(404).json({ error: 'No application found' });
  const p = publicStudent(s, db);
  res.json({ appId: p.appId, name: p.name, status: p.status,
             documents: p.documents.map(d => ({ docType: d.docType, status: d.status, note: d.note, autoFlag: d.autoFlag || 'ok' })) });
});

// serial-number based real / fake / wrong-type check
app.get('/api/verify/:serial', (req, res) => {
  const db = loadDB();
  const r = db.registry.find(x => x.serial.toLowerCase() === req.params.serial.trim().toLowerCase());
  if (!r) return res.json({ valid: false, result: 'FAKE / NOT FOUND', message: 'This serial number is not in the registry.' });
  const expectedType = (req.query.docType || '').trim();
  if (expectedType && r.docType.toLowerCase() !== expectedType.toLowerCase()) {
    return res.json({
      valid: false,
      wrongDocType: true,
      result: 'WRONG DOCUMENT TYPE',
      message: `Serial belongs to "${r.docType}", not "${expectedType}".`,
      docType: r.docType,
      holderName: r.holderName,
      issuer: r.issuer
    });
  }
  res.json({ valid: true, result: 'REAL', docType: r.docType, holderName: r.holderName, issuer: r.issuer });
});

// ---------- admin ----------
app.post('/api/admin/login', (req, res) => {
  const db = loadDB();
  const username = (req.body.username || '').trim();
  const a = db.admins.find(x => x.username === username);
  if (!a || !bcrypt.compareSync(req.body.password || '', a.password)) return res.status(401).json({ error: 'Invalid credentials' });
  res.json({ token: jwt.sign({ role: 'admin', u: a.username }, SECRET, { expiresIn: '8h' }) });
});

app.get('/api/admin/applications', auth('admin'), (req, res) => {
  const db = loadDB();
  res.json(db.students.map(s => publicStudent(s, db)));
});

app.get('/api/admin/file/:docId', auth('admin'), (req, res) => {
  const d = loadDB().documents.find(x => x.id === req.params.docId);
  if (!d) return res.status(404).json({ error: 'Document not found' });
  const filePath = path.join(UPLOAD_DIR, path.basename(d.storedName));
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Uploaded file is missing on server' });
  res.sendFile(filePath);
});

app.patch('/api/admin/documents/:id', auth('admin'), (req, res) => {
  const { status, verdict, note } = req.body;
  const resolvedStatus = status || (verdict === 'Right' ? 'Verified' : verdict === 'Wrong' ? 'Rejected' : verdict === 'Pending' ? 'Pending' : '');
  if (!['Verified', 'Rejected', 'Pending'].includes(resolvedStatus)) return res.status(400).json({ error: 'Bad status' });
  const cleanNote = (note || '').trim();
  if (resolvedStatus === 'Rejected' && !cleanNote) {
    return res.status(400).json({ error: 'Please provide a rejection reason for the student' });
  }
  const db = loadDB();
  const d = db.documents.find(x => x.id === req.params.id);
  if (!d) return res.status(404).json({ error: 'Not found' });
  d.status = resolvedStatus;
  d.verdict = resolvedStatus === 'Verified' ? 'Right' : resolvedStatus === 'Rejected' ? 'Wrong' : 'Pending';
  d.note = cleanNote;
  saveDB(db);
  res.json({ message: 'Updated', status: d.status, verdict: d.verdict });
});

app.get('/api/admin/registry', auth('admin'), (req, res) => res.json(loadDB().registry));
app.post('/api/admin/registry', auth('admin'), (req, res) => {
  const { serial, docType, holderName, issuer } = req.body;
  if (!serial || !docType || !holderName) return res.status(400).json({ error: 'serial, docType, holderName required' });
  const db = loadDB();
  if (db.registry.some(r => r.serial.toLowerCase() === serial.trim().toLowerCase())) return res.status(409).json({ error: 'Serial already exists' });
  db.registry.push({ serial: serial.trim(), docType: docType.trim(), holderName: holderName.trim(), issuer: (issuer || '').trim() });
  saveDB(db);
  res.json({ message: 'Added' });
});

app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'File too large (must be less than 1 MB)' });
  }
  res.status(400).json({ error: err.message || 'Request error' });
});
app.listen(PORT, '0.0.0.0', () => {
  console.log(`AdmissionVerify running → http://localhost:${PORT}`);
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        console.log(`Mobile / LAN (${name}) → http://${net.address}:${PORT}`);
      }
    }
  }
});
