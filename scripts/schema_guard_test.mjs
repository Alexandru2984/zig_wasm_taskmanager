// Compatibility refusals must happen before lock, deployment or image changes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {main} from './portable.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'taskmanager-schema-guard-'));
let passed=0;
try{
    for(const schema of ['015','016','017','018','019']){
        const dir=path.join(root,schema);fs.mkdirSync(dir,{mode:0o700});
        const state=JSON.stringify({format:1,schema});
        for(const file of ['state.json','compose.yaml','bootstrap.yaml','bootstrap.env'])fs.writeFileSync(path.join(dir,file),file==='state.json'?state:'fixture',{mode:0o600});
        const before=fs.readdirSync(dir).sort();
        for(const action of ['start','upgrade','rollback']){
            await assert.rejects(main([action,dir,...(action==='upgrade'?['sha256:'+'0'.repeat(64)]:[])]),/schema requires a dedicated upgrade review/);
            assert.deepEqual(fs.readdirSync(dir).sort(),before);
            assert.equal(fs.readFileSync(path.join(dir,'state.json'),'utf8'),state);
            passed++;
        }
    }
    console.log(`Schema compatibility suite: ${passed} refusal checks passed without mutation`);
}finally{fs.rmSync(root,{recursive:true});}
