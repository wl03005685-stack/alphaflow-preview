import {mkdirSync,writeFileSync,readFileSync,existsSync,chmodSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),state=resolve(root,'state');
mkdirSync(state,{recursive:true,mode:0o700});chmodSync(state,0o700);
const privateFile=resolve(state,'private-key.json'),publicFile=resolve(state,'public-key.json');
if(!existsSync(privateFile)){
 const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 writeFileSync(privateFile,JSON.stringify(await crypto.subtle.exportKey('jwk',pair.privateKey)),{mode:0o600,flag:'wx'});
 writeFileSync(publicFile,JSON.stringify(await crypto.subtle.exportKey('jwk',pair.publicKey)),{mode:0o644,flag:'wx'});
}else{
 // Recover a missing public export without ever printing private key material.
 const {d,...pub}=JSON.parse(readFileSync(privateFile,'utf8'));pub.key_ops=['verify'];
 if(!existsSync(publicFile))writeFileSync(publicFile,JSON.stringify(pub),{mode:0o644,flag:'wx'});
}
chmodSync(privateFile,0o600);
const pub=JSON.parse(readFileSync(publicFile,'utf8'));if(pub.d||pub.crv!=='P-256')throw Error('Invalid public key');
const storedPrivate=JSON.parse(readFileSync(privateFile,'utf8'));if(pub.x!==storedPrivate.x||pub.y!==storedPrivate.y)throw Error('Public and private keys do not match');
console.log('ALPHAFLOW_HOST_ROOT='+root);
console.log('ALPHAFLOW_PUBLIC_KEY='+Buffer.from(JSON.stringify(pub)).toString('base64url'));
console.log('Private key stays on this machine. No timer is enabled yet.');
