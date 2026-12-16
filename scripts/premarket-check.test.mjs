import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {checkWindows,selectPublication,loadArchivedData,assessCheckpoint} from './premarket-check.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const candidate=(id,checkedAt)=>({id,report:{runId:id,publication:{runId:id,status:'verified',verified:true,checkedAt}}});
test('08:00 is the planned check time; early and late execution are recorded honestly',()=>{
 const early=checkWindows('2026-12-16T23:59:00Z')[1];
 assert.equal(early.scheduledAt,'2026-12-17T00:00:00.000Z');assert.equal(early.timing,'early');assert.equal(early.cutoffReached,false);
 assert.equal(assessCheckpoint(null,early).status,'pending');
 const late=checkWindows('2026-12-17T00:07:00Z')[1];assert.equal(late.timing,'late');assert.equal(late.scheduleDelayMs,420000);assert.equal(late.targetAsOf,'2026-12-16');
});
test('midnight and 08:00 each select their own original proof; late data cannot backfill a deadline',()=>{
 const windows=checkWindows('2026-12-17T00:10:00Z');
 const beforeMidnight=candidate('evening','2026-12-16T15:59:00Z'),morning=candidate('morning','2026-12-16T23:50:00Z'),after=candidate('late','2026-12-17T00:01:00Z');
 assert.equal(selectPublication([after,morning,beforeMidnight],windows[0]).id,'evening');
 assert.equal(selectPublication([after,morning,beforeMidnight],windows[1]).id,'morning');
 assert.equal(selectPublication([after],windows[1]),null);
 assert.equal(assessCheckpoint(null,windows[1]).status,'unverified');
});
test('all archive hashes are verified, including non-tracking market and stock data',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'af-premarket-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const blobs=join(root,'state/host-audit/blobs');fs.mkdirSync(blobs,{recursive:true});
 const bodies={'/tracking-data.json':JSON.stringify({snapshots:[]}),'/market-data.json':JSON.stringify({prices:{}})};
 const rows=Object.entries(bodies).map(([path,body])=>({path,sha256:sha(body)}));
 const contentId=sha(JSON.stringify({funds:[],files:rows}));
 bodies['/update-status.json']=JSON.stringify({contentId,funds:[],files:rows});
 for(const body of Object.values(bodies))fs.writeFileSync(join(blobs,sha(body)+'.json'),body);
 const report={runId:'example',publication:{status:'verified',verified:true,runId:'example',contentId,fileCount:3,checkedAt:'2026-12-16T15:00:00Z'}};
 assert.ok(loadArchivedData(root,report,'2026-12-17T00:07:00Z').evidenceVerified);
 fs.writeFileSync(join(blobs,rows.find(r=>r.path==='/market-data.json').sha256+'.json'),'{}');
 assert.throws(()=>loadArchivedData(root,report,'2026-12-17T00:07:00Z'),/hash differs/);
});
test('an after-cutoff or unrelated friends deployment cannot complete the 08:00 result',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'af-deadline-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const blobs=join(root,'state/host-audit/blobs');fs.mkdirSync(blobs,{recursive:true});
 const body=JSON.stringify({snapshots:[]}),rows=[{path:'/tracking-data.json',sha256:sha(body)}],contentId=sha(JSON.stringify({funds:[],files:rows}));
 const status=JSON.stringify({contentId,funds:[],files:rows});for(const b of [body,status])fs.writeFileSync(join(blobs,sha(b)+'.json'),b);
 const c={root,id:1,report:{runId:'example',publication:{status:'verified',verified:true,runId:'example',contentId,fileCount:2,checkedAt:'2026-12-16T23:50:00Z'}}};
 const w=checkWindows('2026-12-17T00:07:00Z')[1];
 const request={status:'requested',publicationRunId:'example'};
 const late=assessCheckpoint(c,w,{conclusion:'success',sourceContentId:contentId,completedAt:'2026-12-17T00:01:00Z',request});
 assert.equal(late.preview.complete,false);assert.ok(late.issues.some(i=>i.code==='PREVIEW_AFTER_CUTOFF'));
 const wrong=assessCheckpoint(c,w,{conclusion:'success',sourceContentId:'b'.repeat(64),completedAt:'2026-12-16T23:59:00Z',request});
 assert.ok(wrong.issues.some(i=>i.code==='PREVIEW_CONTENT_MISMATCH'));
});
