// Serialize official price requests and stop a source after an access/rate response.
export function pacedOfficialFetch(fetcher,{intervalMs=500,wait=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let tail=Promise.resolve();const blocked=new Map();
 return (url,options)=>{
  const task=tail.then(async()=>{
   const host=new URL(url).hostname;
   if(blocked.has(host)){const error=Error('Official source paused after HTTP '+blocked.get(host));error.deferred=true;throw error;}
   await wait(intervalMs);
   const response=await fetcher(url,options);
   if([403,428,429].includes(response.status))blocked.set(host,response.status);
   return response;
  });
  tail=task.catch(()=>{});return task;
 };
}
