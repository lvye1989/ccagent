// 门当户对 · optional CCAGENT identity issuer. Disabled until a dedicated key and exact audience are set.
import { createHash,createPrivateKey,sign } from 'node:crypto';
import { requireSession } from '@/core/auth';
import { authEnvironment } from '@/core/env';
import { requireSameOrigin,errorResponse } from '@/core/http';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'no-store','Referrer-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",'X-Frame-Options':'DENY'};
function read(request:Request){
  const {searchParams:p}=new URL(request.url);
  const aud=process.env.MDHD_SSO_AUDIENCE,secret=process.env.MDHD_SSO_PRIVATE_KEY;
  const state=p.get('state'),purpose=p.get('purpose');
  if(!secret||!aud||!/^https:\/\/[a-z0-9.-]+$/.test(aud)||p.get('aud')!==aud||!state||!/^[a-zA-Z0-9_-]{43}$/.test(state)||
     !['login','link'].includes(purpose||'')||p.size!==3)return null;
  return {aud,state,purpose,secret};
}
export async function GET(request:Request){
  try{
    const r=read(request);if(!r)return new Response(null,{status:404});
    const session=await requireSession(request.headers);
    const label=session.user.name.replace(/[<>&"']/g,'');
    return new Response(`<!doctype html><meta charset="utf-8"><title>CCAGENT · 授权</title><h1>门当户对 · 秦镇试点</h1>
    <p>当前账号 ${label}</p><p>确认向 ${r.aud} 提供本账号的匿名标识用于${r.purpose==='login'?'登录':'绑定'}？不提供邮箱、密码或模型额度。</p>
    <form method="post"><button>确认并返回门当户对</button></form>`,{headers:{...headers,'Content-Type':'text/html;charset=utf-8'}});
  }catch(e){return errorResponse(e)}
}
export async function POST(request:Request){
  try{
    const r=read(request);if(!r)return new Response(null,{status:404});
    requireSameOrigin(request);
    const session=await requireSession(request.headers);
    const {aud,state,purpose,secret}=r,iss=authEnvironment().origin;
    const sub=createHash('sha256').update(JSON.stringify([iss,session.user.id])).digest('hex');
    const data=Buffer.from(JSON.stringify({iss,aud,state,purpose,sub,exp:Date.now()+60000,until:session.session.expiresAt.getTime()})).toString('base64url');
    const key=createPrivateKey({key:Buffer.from(secret,'base64url'),type:'pkcs8',format:'der'});
    if(key.asymmetricKeyType!=='ed25519')throw Error('Invalid signing configuration');
    const sig=sign(null,Buffer.from(data),key).toString('base64url');
    return new Response(null,{status:303,headers:{...headers,Location:aud+'/#ccagent/'+data+'.'+sig}});
  }catch(e){return errorResponse(e)}
}
