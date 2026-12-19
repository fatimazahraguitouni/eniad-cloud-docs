// Cartable (ENIAD Cloud Docs) - Plateforme de partage de documents de cours
// Node.js / Express + MySQL (comptes, metadonnees) + Amazon S3 (fichiers)
const express = require('express');
const multer = require('multer');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand, CreateBucketCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const PORT = process.env.PORT || 3000;
const MAX_MB = Number(process.env.MAX_FILE_MB || 20);
const BUCKET = process.env.S3_BUCKET;
// Dossier (prefixe) des documents dans le bucket ; les sauvegardes vont dans "sauvegardes/"
const PREFIXE = (process.env.S3_PREFIX || 'documents').replace(/\/+$/, '');
const ALLOWED_EXT = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.zip', '.png', '.jpg', '.jpeg'];
// Domaine email autorise a l'inscription (ex. ump.ac.ma). Vide = tous les emails.
const EMAIL_DOMAIN = (process.env.ALLOWED_EMAIL_DOMAIN || '').trim().toLowerCase();
// Emails qui recoivent le role admin a l'inscription (separes par des virgules)
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const SESSION_DAYS = 7;
const COOKIE = 'cartable_session';

if (!BUCKET) {
  console.error('Variable S3_BUCKET manquante (voir .env.example)');
  process.exit(1);
}

// ---------- Amazon S3 ----------
// Sur EC2, aucune cle d'acces : le SDK recupere des identifiants temporaires via le role IAM de la VM.
// En local, S3_ENDPOINT pointe vers MinIO (emulateur S3) avec des cles de test.
const s3 = new S3Client({
  region: process.env.AWS_REGION || 'eu-west-3',
  ...(process.env.S3_ENDPOINT ? { endpoint: process.env.S3_ENDPOINT, forcePathStyle: true } : {}),
});

// ---------- MySQL ----------
const dbConfig = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'app',
  password: process.env.DB_PASSWORD || 'app',
  database: process.env.DB_NAME || 'clouddocs',
  // MySQL 8 (caching_sha2_password) sans TLS : le client doit recuperer la cle publique RSA du serveur.
  // Sans risque ici : MySQL n'est joignable que sur le reseau Docker interne de la VM.
  allowPublicKeyRetrieval: true,
  waitForConnections: true,
  connectionLimit: 10,
};
let pool;

async function connectWithRetry(retries = 30, delayMs = 3000) {
  for (let i = 1; i <= retries; i++) {
    try {
      pool = mysql.createPool(dbConfig);
      await pool.query('SELECT 1');
      console.log('Connexion MySQL OK');
      return;
    } catch (err) {
      console.log(`MySQL pas encore pret (${i}/${retries}) : ${err.code || err.message}`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error('Impossible de se connecter a MySQL');
}

// ---------- Sessions (cookie httpOnly + jeton aleatoire stocke hache en base) ----------
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function lireCookie(req, nom) {
  const c = (req.headers.cookie || '').split(';').map((x) => x.trim()).find((x) => x.startsWith(nom + '='));
  return c ? decodeURIComponent(c.slice(nom.length + 1)) : null;
}

function poserCookie(req, res, valeur, maxAgeS) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(valeur)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeS}${secure}`);
}

async function ouvrirSession(req, res, userId) {
  const jeton = crypto.randomBytes(32).toString('hex');
  await pool.query('INSERT INTO sessions (jeton, utilisateur_id, expire_le) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? DAY))', [sha256(jeton), userId, SESSION_DAYS]);
  poserCookie(req, res, jeton, SESSION_DAYS * 86400);
}

// Charge l'utilisateur connecte (ou null) a chaque requete
async function chargerUtilisateur(req, res, next) {
  req.user = null;
  const jeton = lireCookie(req, COOKIE);
  if (jeton && pool) {
    try {
      const [[u]] = await pool.query(
        'SELECT u.id, u.nom, u.email, u.role FROM sessions s JOIN utilisateurs u ON u.id = s.utilisateur_id WHERE s.jeton = ? AND s.expire_le > NOW()',
        [sha256(jeton)]
      );
      req.user = u || null;
    } catch (_) {}
  }
  next();
}

function exigerConnexion(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Connectez-vous pour continuer.' });
  next();
}

// Protection contre les essais de mots de passe : 10 echecs -> blocage 15 min par adresse IP
const echecs = new Map();
const ipDe = (req) => (req.headers['x-real-ip'] || req.socket.remoteAddress || '').toString();
function estBloque(ip) {
  const e = echecs.get(ip);
  return e && e.n >= 10 && Date.now() < e.jusqua;
}
function noterEchec(ip) {
  const e = echecs.get(ip) || { n: 0, jusqua: 0 };
  e.n += 1;
  e.jusqua = Date.now() + 15 * 60 * 1000;
  echecs.set(ip, e);
}

// ---------- Upload (en memoire puis envoi vers S3) ----------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_EXT.includes(ext)) return cb(null, true);
    cb(new Error(`Ce type de fichier n'est pas accepté (${ext || 'sans extension'}).`));
  },
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(chargerUtilisateur);

// ---------- Etat de l'infrastructure (public, utile pour la demo) ----------
app.get('/api/health', async (req, res) => {
  const out = { status: 'ok', hostname: process.env.SERVER_NAME || os.hostname(), platform: `${os.type()} ${os.release()}`, uptime_s: Math.round(process.uptime()) };
  try { await pool.query('SELECT 1'); out.database = 'up'; } catch (_) { out.database = 'down'; }
  try { await s3.send(new HeadBucketCommand({ Bucket: BUCKET })); out.s3_storage = 'up'; out.bucket = BUCKET; out.dossier = PREFIXE + '/'; } catch (_) { out.s3_storage = 'down'; }
  res.json(out);
});

// ---------- Comptes ----------
app.get('/api/config', (req, res) => res.json({ domaine_email: EMAIL_DOMAIN || null }));

app.get('/api/me', (req, res) => res.json({ user: req.user }));

app.post('/api/auth/inscription', async (req, res) => {
  const nom = String(req.body?.nom || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const motDePasse = String(req.body?.mot_de_passe || '');
  if (nom.length < 2) return res.status(400).json({ error: 'Indiquez votre nom complet.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Cette adresse email n\'est pas valide.' });
  if (EMAIL_DOMAIN && !email.endsWith('@' + EMAIL_DOMAIN) && !email.endsWith('.' + EMAIL_DOMAIN)) {
    return res.status(400).json({ error: `Utilisez votre adresse de l'école (…@${EMAIL_DOMAIN}).` });
  }
  if (motDePasse.length < 8) return res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' });
  try {
    const hash = await bcrypt.hash(motDePasse, 10);
    const role = ADMIN_EMAILS.includes(email) ? 'admin' : 'etudiant';
    const [r] = await pool.query('INSERT INTO utilisateurs (nom, email, mot_de_passe, role) VALUES (?, ?, ?, ?)', [nom, email, hash, role]);
    await ouvrirSession(req, res, r.insertId);
    res.status(201).json({ user: { id: r.insertId, nom, email, role } });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Un compte existe déjà avec cet email. Connectez-vous.' });
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/connexion', async (req, res) => {
  const ip = ipDe(req);
  if (estBloque(ip)) return res.status(429).json({ error: 'Trop d\'essais. Réessayez dans 15 minutes.' });
  const email = String(req.body?.email || '').trim().toLowerCase();
  const motDePasse = String(req.body?.mot_de_passe || '');
  try {
    const [[u]] = await pool.query('SELECT * FROM utilisateurs WHERE email = ?', [email]);
    const ok = u && (await bcrypt.compare(motDePasse, u.mot_de_passe));
    if (!ok) {
      noterEchec(ip);
      return res.status(401).json({ error: 'Email ou mot de passe incorrect.' });
    }
    echecs.delete(ip);
    await ouvrirSession(req, res, u.id);
    res.json({ user: { id: u.id, nom: u.nom, email: u.email, role: u.role } });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/auth/deconnexion', async (req, res) => {
  const jeton = lireCookie(req, COOKIE);
  if (jeton) await pool.query('DELETE FROM sessions WHERE jeton = ?', [sha256(jeton)]).catch(() => {});
  poserCookie(req, res, '', 0);
  res.status(204).end();
});

// ---------- Documents (connexion obligatoire) ----------
const peutSupprimer = (user, doc) => user.role === 'admin' || user.id === doc.utilisateur_id;

app.get('/api/modules', exigerConnexion, async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT module, COUNT(*) AS n FROM documents GROUP BY module ORDER BY module');
    const [[mine]] = await pool.query('SELECT COUNT(*) AS n FROM documents WHERE utilisateur_id = ?', [req.user.id]);
    res.json({ modules: rows, mes_documents: mine.n });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/documents', exigerConnexion, async (req, res) => {
  const { q, module, mine } = req.query;
  const where = [];
  const params = [];
  if (q) { where.push('(d.titre LIKE ? OR d.description LIKE ? OR u.nom LIKE ? OR d.nom_fichier LIKE ?)'); params.push(...Array(4).fill(`%${q}%`)); }
  if (module) { where.push('d.module = ?'); params.push(module); }
  if (mine === '1') { where.push('d.utilisateur_id = ?'); params.push(req.user.id); }
  const sql = `SELECT d.id, d.titre, d.module, d.description, d.nom_fichier, d.type_mime, d.taille, d.telechargements, d.cree_le,
                      d.utilisateur_id, u.nom AS auteur
               FROM documents d JOIN utilisateurs u ON u.id = d.utilisateur_id
               ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.cree_le DESC, d.id DESC`;
  try {
    const [rows] = await pool.query(sql, params);
    res.json(rows.map((d) => ({ ...d, peut_supprimer: peutSupprimer(req.user, d) })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/documents', exigerConnexion, (req, res) => {
  upload.single('fichier')(req, res, async (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `Le fichier dépasse ${MAX_MB} Mo.` : err.message;
      return res.status(400).json({ error: msg });
    }
    const { titre, module, description } = req.body || {};
    if (!req.file) return res.status(400).json({ error: 'Choisissez le fichier à déposer.' });
    if (!titre || !titre.trim()) return res.status(400).json({ error: 'Donnez un titre au document.' });
    if (!module || !module.trim()) return res.status(400).json({ error: 'Indiquez le module du document.' });

    // Cle unique dans le bucket : documents/<module>/<uuid>-<nom-nettoye>
    const original = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const safe = original.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeModule = module.trim().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9_-]/g, '_') || 'divers';
    const cleS3 = `${PREFIXE}/${safeModule}/${crypto.randomUUID()}-${safe}`;

    try {
      await s3.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: cleS3,
        Body: req.file.buffer,
        ContentType: req.file.mimetype || 'application/octet-stream',
        Metadata: { module: safeModule, utilisateur: String(req.user.id) },
      }));
      const [r] = await pool.query(
        'INSERT INTO documents (titre, module, description, utilisateur_id, nom_fichier, cle_s3, type_mime, taille) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [titre.trim(), module.trim(), (description || '').trim() || null, req.user.id, original, cleS3, req.file.mimetype, req.file.size]
      );
      res.status(201).json({ id: r.insertId, titre: titre.trim(), module: module.trim(), nom_fichier: original, taille: req.file.size });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Le dépôt dans Amazon S3 a échoué : ' + e.message });
    }
  });
});

// Telechargement : URL pre-signee S3 temporaire (lecture seule, 10 min). Le bucket reste prive.
// En local (emulateur MinIO), DOWNLOAD_MODE=proxy fait passer le fichier par le serveur.
app.get('/api/documents/:id/download', exigerConnexion, async (req, res) => {
  try {
    const [[doc]] = await pool.query('SELECT * FROM documents WHERE id = ?', [req.params.id]);
    if (!doc) return res.status(404).json({ error: 'Ce document n\'existe plus.' });
    await pool.query('UPDATE documents SET telechargements = telechargements + 1 WHERE id = ?', [doc.id]);
    const disposition = `attachment; filename*=UTF-8''${encodeURIComponent(doc.nom_fichier)}`;
    if (process.env.DOWNLOAD_MODE === 'proxy') {
      const dl = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: doc.cle_s3 }));
      res.setHeader('Content-Type', doc.type_mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', disposition);
      return dl.Body.pipe(res);
    }
    const url = await getSignedUrl(
      s3,
      new GetObjectCommand({ Bucket: BUCKET, Key: doc.cle_s3, ResponseContentDisposition: disposition }),
      { expiresIn: 10 * 60 }
    );
    res.redirect(302, url);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Suppression : seulement l'auteur du document ou un administrateur
app.delete('/api/documents/:id', exigerConnexion, async (req, res) => {
  try {
    const [[doc]] = await pool.query('SELECT id, cle_s3, utilisateur_id FROM documents WHERE id = ?', [req.params.id]);
    if (!doc) return res.status(404).json({ error: 'Ce document n\'existe plus.' });
    if (!peutSupprimer(req.user, doc)) return res.status(403).json({ error: 'Seul l\'auteur du document peut le supprimer.' });
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: doc.cle_s3 }));
    await pool.query('DELETE FROM documents WHERE id = ?', [doc.id]);
    res.status(204).end();
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Nettoyage des sessions expirees toutes les heures
setInterval(() => pool && pool.query('DELETE FROM sessions WHERE expire_le < NOW()').catch(() => {}), 3600 * 1000);

(async () => {
  try {
    await connectWithRetry();
    if (process.env.S3_ENDPOINT) {
      // En local (emulateur S3) : cree le bucket de test s'il n'existe pas encore
      await s3.send(new HeadBucketCommand({ Bucket: BUCKET })).catch(() => s3.send(new CreateBucketCommand({ Bucket: BUCKET })));
    }
    await s3.send(new HeadBucketCommand({ Bucket: BUCKET })); // sur AWS, le bucket est cree par deploy/create-storage.sh
    console.log(`Bucket S3 "${BUCKET}" accessible (dossier ${PREFIXE}/)`);
    app.listen(PORT, () => console.log(`Cartable demarre sur le port ${PORT}`));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();
