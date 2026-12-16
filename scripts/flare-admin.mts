// 门当户对 · 管理员在本机输入，不记录密钥或原始响应。
import { getPlatformAccountClient } from '../src/platform/account.ts';
try {
  const c=await getPlatformAccountClient();
  await c.synchronizeVerifiedSession();
  let input='';
  if(process.argv.includes('--replace')){
    for await(const bytes of process.stdin) input+=bytes;
    input=input.trim();
    if(!input)throw Error('missing');
  }
  const state=await c.qinzhenFlareRoute(input||undefined);
  console.log(JSON.stringify(state));
} catch(e:any){
  console.error('Flare check failed',/^[A-Z0-9_]+$/.test(e?.code)?e.code:'CHECK_ADMIN_OR_NETWORK');
  process.exitCode=1;
}
