import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const audit=fileURLToPath(new URL('../scripts/check-build.mjs',import.meta.url));
test('pilot delivery guard permits manual copy and rejects private artifacts and senders',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'pilot-build-test-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const dist=join(cwd,'dist');
  mkdirSync(join(dist,'assets'),{recursive:true});
  const script=join(dist,'assets','index-12345678.js');
  writeFileSync(join(dist,'index.html'),'<script src="/assets/index-12345678.js"></script>');
  const run=()=>execFileSync(process.execPath,[audit],{cwd,env:{...process.env,BASE_PATH:'/'},stdio:'pipe'});
  writeFileSync(script,"navigator.clipboard.writeText('Copy email')");
  assert.doesNotThrow(run);
  for(const source of ['new Notification("Due")','Notification.requestPermission()',
    'navigator.serviceWorker.register("/sender.js")','location.href="sms:fixture"',
    'location.href="mailto:fixture"','fetch("/functions/v1/send-email")']){
    writeFileSync(script,source);
    assert.throws(run,/possible external delivery/);
  }
  writeFileSync(script,'');
  for(const file of ['outbox.json','development.eml','assets/worker-12345678.js','mail.html']){
    const path=join(dist,file);
    writeFileSync(path,'synthetic');
    assert.throws(run,/Unreviewed pilot artifact/);
    rmSync(path);
  }
});
