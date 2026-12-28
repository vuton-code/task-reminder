import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const schema = '202612270001_due_reminders.sql';
const migrations = new URL('../../supabase/migrations/', import.meta.url);
const files = readdirSync(migrations).filter(file => file.endsWith('.sql')).sort();
if (files.length !== 9 || files.at(-1) !== schema) throw Error('Review the release schema');

const {BASE_PATH: base, VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key} = process.env;
if (base !== '/task-reminder/' || !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) ||
    !/^sb_publishable_[a-zA-Z0-9_-]{20,}$/.test(key) || /fixture|example/i.test(key)) {
  throw Error('Check the Pages path and public pilot configuration');
}
const hash = value => createHash('sha256').update(value).digest('hex');
const config = hash(JSON.stringify([base, url, key]));
const sql = hash(readFileSync(new URL(schema, migrations), 'utf8').replaceAll('\r\n', '\n'));
if (process.argv[2] === 'review') {
  console.log({schema, sql, config});
} else {
  if (process.env.REVIEWED_SCHEMA !== schema || process.env.REVIEWED_SQL !== sql ||
      process.env.REVIEWED_CONFIG !== config) throw Error('Release evidence mismatch');
  const paths = readdirSync('dist', {recursive:true, withFileTypes:true})
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
  const build = hash(paths.map(path => hash(readFileSync(path)) + '  ' + path.replaceAll('\\', '/')).join('\n'));
  console.log(['### Pilot Pages release', 'Commit: ' + process.env.GITHUB_SHA,
    'Schema: ' + schema, 'SQL SHA-256: ' + sql, 'Public configuration SHA-256: ' + config,
    'Static build SHA-256: ' + build, 'Base: ' + base].join('\n\n'));
}
