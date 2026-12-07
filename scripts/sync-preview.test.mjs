import test from 'node:test';
import assert from 'node:assert/strict';
import {syncPreview} from './sync-preview.mjs';

const ok={status:0,stderr:''};
const changed={status:1,stderr:'Error: Source updated during sync. Retry without publishing mixed data.\n    at sync-public-data.mjs:10:101\n'};

test('source data collision restarts UI, data and validation before success',async()=>{
 const calls=[],waits=[],retries=[];let collided=false;
 const result=await syncPreview({run:step=>{calls.push(step);if(step==='sync-public-data.mjs'&&!collided){collided=true;return changed;}return ok;},wait:ms=>waits.push(ms),onRetry:r=>retries.push(r)});
 assert.deepEqual(calls,['sync-public-ui.mjs','sync-public-data.mjs','sync-public-ui.mjs','sync-public-data.mjs','verify-preview-ui.mjs']);
 assert.deepEqual(waits,[10000]);assert.equal(retries[0].nextAttempt,2);assert.equal(result.attempts,2);
});

test('source UI collision also restarts the complete sync',async()=>{
 const calls=[];
 const result=await syncPreview({run:step=>{calls.push(step);return calls.length===1?{status:1,stderr:'Error: Source UI changed during synchronization: /app.js\n'}:ok;},wait:()=>{},onRetry:()=>{}});
 assert.deepEqual(calls,['sync-public-ui.mjs','sync-public-ui.mjs','sync-public-data.mjs','verify-preview-ui.mjs']);assert.equal(result.attempts,2);
});

test('persistent source changes stop after three attempts without final validation',async()=>{
 const calls=[],waits=[];
 await assert.rejects(syncPreview({run:step=>{calls.push(step);return step==='sync-public-data.mjs'?changed:ok;},wait:ms=>waits.push(ms),onRetry:()=>{}}),/attempt 3\/3/);
 assert.equal(calls.length,6);assert.equal(waits.length,2);assert.ok(!calls.includes('verify-preview-ui.mjs'));
});

test('HTTP denial, hash mismatch and malformed data never trigger a full retry',async()=>{
 for(const stderr of ['Error: HTTP 403','Error: Snapshot hash mismatch: /collected-00406A.json','SyntaxError: Unexpected token']){
  const calls=[];
  await assert.rejects(syncPreview({run:step=>{calls.push(step);return step==='sync-public-data.mjs'?{status:1,stderr}:ok;},wait:()=>assert.fail('unexpected retry')}),/No deployment/);
  assert.deepEqual(calls,['sync-public-ui.mjs','sync-public-data.mjs']);
 }
});

test('failed final validation and terminated subprocesses cannot be retried into publication',async()=>{
 for(const failure of [{status:1,stderr:changed.stderr},{status:null,signal:'SIGTERM'},{status:null,error:Error('Unable to start verifier')}]){
  await assert.rejects(syncPreview({run:step=>step==='verify-preview-ui.mjs'?failure:ok,wait:()=>assert.fail('unexpected retry')}));
 }
});

test('stable source performs exactly one complete sync',async()=>{
 const calls=[];const result=await syncPreview({run:step=>{calls.push(step);return ok;},wait:()=>assert.fail('unexpected retry')});
 assert.deepEqual(calls,['sync-public-ui.mjs','sync-public-data.mjs','verify-preview-ui.mjs']);assert.equal(result.attempts,1);
});

test('retry limit cannot exceed the bounded three attempts',async()=>{
 for(const maxAttempts of [0,4,Infinity,1.5])await assert.rejects(syncPreview({maxAttempts,run:()=>assert.fail('unexpected execution')}),/Invalid sync attempt limit/);
});
