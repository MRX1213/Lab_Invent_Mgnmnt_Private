import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';

const dbPath=process.argv[2];
if(!dbPath) { console.error('Database path required.'); process.exitCode=1; }
else if(!existsSync(dbPath)) console.log('0');
else {
  try {
    const db=new DatabaseSync(dbPath,{readOnly:true});
    try {
      const table=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
      console.log(table?String(db.prepare('SELECT count(*) AS count FROM users').get().count):'0');
    } finally {db.close();}
  } catch(error) { console.error('Could not inspect the local database; no data was changed.'); process.exitCode=1; }
}
