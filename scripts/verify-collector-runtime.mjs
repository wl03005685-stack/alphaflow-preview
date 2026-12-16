import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
export async function verifyCollectorRuntime(root=resolve('collector-runtime')){
 const manifest=JSON.parse(await readFile(resolve(root,'release.json'),'utf8'));
 if(!Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>150)throw Error('Invalid runtime manifest');
 const expected=new Set(['release.json']);
 for(const file of manifest.files){
  if(!/^(?:collector|scripts|server|web|docs)\/[A-Za-z0-9._/-]+$/.test(file.path)||file.path.includes('..')||/(?:^|\/)(?:state|node_modules)\//.test(file.path)||/private-key|\.env/.test(file.path)||expected.has(file.path)||!/^[a-f0-9]{64}$/.test(file.sha256))throw Error('Unsafe runtime entry');
  const bytes=await readFile(resolve(root,file.path));if(createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw Error('Runtime hash mismatch: '+file.path);expected.add(file.path);
 }
 const actual=new Set();async function walk(dir){for(const item of await readdir(dir,{withFileTypes:true})){if(item.isSymbolicLink())throw Error('Runtime symlink is not allowed');const name=resolve(dir,item.name);if(item.isDirectory())await walk(name);else if(item.isFile())actual.add(relative(root,name).replaceAll('\\','/'));else throw Error('Invalid runtime entry');}}await walk(root);
 if(actual.size!==expected.size||[...actual].some(name=>!expected.has(name)))throw Error('Unexpected runtime files');
 return {verified:true,files:manifest.files.length,siteVersion:manifest.siteVersion,sourceCommit:manifest.sourceCommit};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)console.log(JSON.stringify(await verifyCollectorRuntime()));
