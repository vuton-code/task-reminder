import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
function* walk(dir) {
 for(const entry of readdirSync(dir,{withFileTypes:true})) {
   const path=join(dir,entry.name);
   if(entry.isDirectory()) yield* walk(path);
   else if(entry.isFile()) yield path;
   else throw new Error('Unexpected link or special file in pilot build');
 }
}
for(const path of walk('dist')) {
 // Pages publishes the entire directory, including any accidentally copied development files.
 const file=relative('dist',path).split(sep).join('/');
 if(file==='fonts/Inter.ttf' && readFileSync(path).equals(readFileSync('public/fonts/Inter.ttf')))continue;
 if(/outbox|dispatch|mailer|worker/i.test(file) || file!=='index.html' && !/^assets\/[\w-]+-[\w-]{8}\.(js|css)$/.test(file))
   throw new Error('Unreviewed pilot artifact. Only the pilot entry, compiled scripts/styles and reviewed font may ship.');
 const text=readFileSync(path,'utf8');
 if(/(?:mailto:|sms:|sendgrid|twilio|outbox|pushManager|sendBeacon\s*\(|web\.push|send_?(?:email|mail|sms|push)\s*\(|showNotification\s*\(|Notification\.requestPermission|new Notification\s*\(|serviceWorker\.register\s*\(|\/functions\/v1\/(?:send|dispatch|notify))/i.test(text))
   throw new Error('Review possible external delivery in pilot build');
 if(/sb_secret_[A-Za-z0-9_-]+|-----BEGIN (?:RSA |EC )?PRIVATE KEY|ghp_[A-Za-z0-9]{20,}/.test(text)) throw new Error('Secret pattern in build');
}
const html=readFileSync('dist/index.html','utf8');
const base=process.env.BASE_PATH ?? '/';
if(!html.includes(`src="${base}assets/`)) throw new Error('Incorrect build base path');
console.log('Static build path, artifact allowlist, delivery indicators and secret-pattern checks passed.');
