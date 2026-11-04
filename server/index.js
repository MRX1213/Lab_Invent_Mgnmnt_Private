import {createApp} from './app.js';
import path from 'node:path';

const portText=process.env.PORT??'8080';
if(!/^\d+$/.test(portText)||Number(portText)>65535) {
  console.error('PORT must be an integer from 0 to 65535');process.exitCode=1;
} else {
  let app;
  try {
    app=createApp({dbPath:path.resolve(process.env.DB_PATH||'data/inventory.db'),adminEmail:process.env.ADMIN_EMAIL,adminPassword:process.env.ADMIN_PASSWORD,secureCookies:process.env.SECURE_COOKIES==='true',allowedOrigins:process.env.ALLOWED_ORIGINS?.split(',').map(x=>x.trim()).filter(Boolean)});
    const host=process.env.HOST||'127.0.0.1';
    app.server.on('error',async()=>{console.error('Unable to start HTTP listener');await app.close();process.exitCode=1;});
    app.server.listen(Number(portText),host,()=>{const addr=app.server.address();console.log(`Lab inventory listening at http://${host.includes(':')?`[${host}]`:host}:${addr.port}`);});
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{await app.close();process.exitCode=0;});
  }catch(error){console.error(error.message.startsWith('ADMIN_')||error.message.startsWith('Password must')?error.message:'Unable to initialize inventory server');process.exitCode=1;}
}
