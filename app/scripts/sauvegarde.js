// Sauvegardes de la base MySQL dans Amazon S3 (dossier "sauvegardes/mysql/" du bucket).
// Lance dans le conteneur app (il a deja acces au bucket via le role IAM de la VM) par deploy/backup.sh et deploy/restore.sh.
//   node scripts/sauvegarde.js envoyer            lit une sauvegarde .sql.gz sur l'entree standard et l'envoie
//   node scripts/sauvegarde.js lister             liste les sauvegardes, de la plus recente a la plus ancienne
//   node scripts/sauvegarde.js recuperer [nom]    ecrit une sauvegarde (la plus recente par defaut) sur la sortie standard
const { S3Client, ListObjectsV2Command, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');

const BUCKET = process.env.S3_BUCKET;
const PREFIXE = 'sauvegardes/mysql/';
const base = process.env.DB_NAME || 'clouddocs';
const s3 = new S3Client({
  region: process.env.AWS_REGION || 'eu-west-3',
  ...(process.env.S3_ENDPOINT ? { endpoint: process.env.S3_ENDPOINT, forcePathStyle: true } : {}),
});

async function lister() {
  const liste = [];
  let jeton;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: PREFIXE, ContinuationToken: jeton }));
    for (const o of r.Contents || []) liste.push({ nom: o.Key, taille: o.Size, date: o.LastModified, classe: o.StorageClass });
    jeton = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (jeton);
  return liste.sort((a, b) => b.date - a.date);
}

(async () => {
  if (!BUCKET) throw new Error('Variable S3_BUCKET manquante');
  const action = process.argv[2];
  if (action === 'envoyer') {
    const horodatage = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const nom = `${PREFIXE}${base}-${horodatage}.sql.gz`;
    await new Upload({
      client: s3,
      params: { Bucket: BUCKET, Key: nom, Body: process.stdin, ContentType: 'application/gzip' },
    }).done();
    const { ContentLength: taille } = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: nom }));
    if (taille < 100) {
      await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: nom })); // ne pas garder une sauvegarde vide : elle serait restaurée en premier
      throw new Error(`Sauvegarde anormalement petite (${taille} octets), supprimée : vérifiez mysqldump`);
    }
    console.log(`Sauvegarde envoyée : s3://${BUCKET}/${nom} (${Math.round(taille / 1024)} Ko)`);
  } else if (action === 'lister') {
    const liste = await lister();
    if (!liste.length) return console.log('Aucune sauvegarde.');
    for (const s of liste) console.log(`${s.date.toISOString()}  ${String(Math.round(s.taille / 1024)).padStart(6)} Ko  ${s.classe || ''}  ${s.nom}`);
  } else if (action === 'recuperer') {
    const nom = process.argv[3] || (await lister())[0]?.nom;
    if (!nom) throw new Error('Aucune sauvegarde à récupérer.');
    console.error(`Récupération de s3://${BUCKET}/${nom}`);
    const dl = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: nom }));
    dl.Body.pipe(process.stdout);
  } else {
    console.error('Usage : node scripts/sauvegarde.js envoyer | lister | recuperer [nom]');
    process.exit(2);
  }
})().catch((err) => { console.error('Erreur :', err.message); process.exit(1); });
