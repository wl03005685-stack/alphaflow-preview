import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyCollectorRuntime} from './verify-collector-runtime.mjs';
test('versioned cloud runtime verifies exact files and rejects modified code or credential additions',async()=>{
 const root=await mkdtemp(join(tmpdir(),'af-runtime-'));try{
  await cp(new URL('../collector-runtime/',import.meta.url),root,{recursive:true});
  const result=await verifyCollectorRuntime(root);assert.equal(result.verified,true);assert.equal(result.siteVersion,96);
  await writeFile(join(root,'collector/run.mjs'),'modified');await assert.rejects(verifyCollectorRuntime(root),/hash mismatch/);
  await cp(new URL('../collector-runtime/collector/run.mjs',import.meta.url),join(root,'collector/run.mjs'));
  await writeFile(join(root,'private-key.json'),'not a real key');await assert.rejects(verifyCollectorRuntime(root),/Unexpected runtime files/);
 }finally{await rm(root,{recursive:true,force:true});}
});
