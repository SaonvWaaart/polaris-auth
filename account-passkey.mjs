import {generateRegistrationOptions,verifyRegistrationResponse,generateAuthenticationOptions,verifyAuthenticationResponse} from '@simplewebauthn/server';
import {randomBytes} from 'node:crypto';
const expectedOrigin=new URL(process.env.PUBLIC_ORIGIN || 'http://localhost:8787').origin, rpID=new URL(expectedOrigin).hostname;
const pend=new Map();
const token=()=>randomBytes(32).toString('base64url');
const safe=(x)=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const clock=()=>Date.now();
function challenge(opts,kind,user){
 const now=clock();for(const [key,value] of pend)if(value.until<=now)pend.delete(key);
 if(pend.size>=2048)pend.delete(pend.keys().next().value);
 const ticket=token();
 pend.set(ticket,{challenge:opts.challenge,kind,userId:user?.id,session:user?.session_hash,until:now+180000});
 return {options:opts,ticket};
}
function consume(ticket,kind,user){
 if(!safe(ticket))return null;
 const p=pend.get(ticket);pend.delete(ticket);
 if(!p||p.kind!==kind||p.until<=clock()||(user&&(p.userId!==user.id||p.session!==user.session_hash)))return null;
 return p;
}
let schema;
export async function accountPasskey(request,env,route,dep){
 const {json,fail,body,one,many,run,rate,webUser,recheck,findUser,issue,preLogin}=dep;
 if(request.method!=='POST')fail(405,'请使用 POST');
 if(request.headers.get('Sec-Fetch-Site')==='cross-site')fail(403,'请求来源不正确');
 const action=route.split('/').at(-1);
 if(!['register','register-finish','authenticate','authenticate-finish','list','remove'].includes(action))fail(404,'接口不存在');
 await rate(env,request,'passkey-'+action,action==='list'?45:14,300);
 if(!schema)schema=run(env,`CREATE TABLE IF NOT EXISTS polaris_web_passkeys(
  credential_id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,counter INTEGER NOT NULL,transports TEXT NOT NULL,created_at INTEGER NOT NULL)`).catch(e=>{schema=undefined;throw e});
 await schema;
 const v=await body(request);
 const signing=action.startsWith('authenticate');
 const user=signing?null:await webUser(request,env,true,false,false);
 if(user&&!user.email_verified_at)fail(403,'请先验证账号邮箱');
 if(action==='list'){
  const credentials=await many(env,'SELECT credential_id,created_at FROM polaris_web_passkeys WHERE user_id=? ORDER BY created_at DESC',user.id);
  return json({credentials});
 }
 if(action==='remove'){
  if(!await recheck(env,user,v.password))fail(401,'当前密码不正确');
  await run(env,'DELETE FROM polaris_web_passkeys WHERE user_id=? AND credential_id=?',user.id,String(v.id||''));
  return json({ok:true});
 }
 if(action==='register'){
  if(!await recheck(env,user,v.password))fail(401,'当前密码不正确');
  const rows=await many(env,'SELECT credential_id,transports FROM polaris_web_passkeys WHERE user_id=?',user.id);
  if(rows.length>=8)fail(409,'此账号最多可绑定 8 把通行密钥');
  return json(challenge(await generateRegistrationOptions({rpName:'Polaris',rpID,userName:user.username,userID:new Uint8Array(Buffer.from(String(user.id))),attestationType:'none',excludeCredentials:rows.map(r=>({id:r.credential_id,transports:JSON.parse(r.transports)})),authenticatorSelection:{residentKey:'required',userVerification:'required'}}),'register',user));
 }
 if(action==='authenticate')return json(challenge(await generateAuthenticationOptions({rpID,userVerification:'required'}),'authenticate',null));
 const p=consume(v.ticket,action.replace('-finish',''),user);
 if(!p)fail(401,'请求已过期，请重新试一次');
 const opts={response:v.response,expectedChallenge:p.challenge,expectedOrigin,expectedRPID:rpID,requireUserVerification:true};
 if(action==='register-finish'){
  let out;try{out=await verifyRegistrationResponse(opts)}catch{fail(401,'通行密钥注册未通过验证')}
  const c=out.registrationInfo?.credential;
  if(!out.verified||!c)fail(401,'通行密钥注册未通过验证');
  const result=await run(env,`INSERT OR IGNORE INTO polaris_web_passkeys(credential_id,user_id,public_key,counter,transports,created_at)
    SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM polaris_web_passkeys WHERE user_id=?)<8`,c.id,user.id,Buffer.from(c.publicKey).toString('base64url'),c.counter,JSON.stringify(c.transports||[]),Math.floor(clock()/1000),user.id);
  if(result.meta.changes!==1)fail(409,'此通行密钥已注册或已达上限');
  return json({ok:true});
 }
 const id=v.response?.id;
 if(typeof id!=='string'||id.length>1500)fail(401,'通行密钥未通过验证');
 const c=await one(env,'SELECT * FROM polaris_web_passkeys WHERE credential_id=?',id);
 if(!c)fail(401,'通行密钥未通过验证');
 const account=await findUser(env,c.user_id);
 if(!account?.email_verified_at)fail(401,'通行密钥未通过验证');
 let out;try{out=await verifyAuthenticationResponse({...opts,credential:{id,publicKey:new Uint8Array(Buffer.from(c.public_key,'base64url')),counter:c.counter,transports:JSON.parse(c.transports)}})}catch{fail(401,'通行密钥未通过验证')}
 if(!out.verified)fail(401,'通行密钥未通过验证');
 const result=await run(env,'UPDATE polaris_web_passkeys SET counter=? WHERE credential_id=? AND counter=?',out.authenticationInfo.newCounter,id,c.counter);
 if(result.meta.changes!==1)fail(401,'通行密钥状态已变化，请重试');
 await preLogin(env,account,request);
 return issue(env,account,v.remember!==false);
}
