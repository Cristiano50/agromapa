const test=require('node:test'); const assert=require('node:assert'); const fs=require('node:fs'); const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
test('numeric inputs open a numeric keyboard',()=>{ const all=html.match(/<input[^>]*type="number"[^>]*>/g)||[]; assert.ok(all.length>0); assert.deepStrictEqual(all.filter(x=>!/inputmode=/.test(x)),[]); });
test('foot-and-mouth vaccination is no longer offered',()=>{ assert.ok(!html.includes('Vacina aftosa')); });
test('complete backup and legacy photo import remain available',()=>{ assert.ok(html.includes('AgroCompleteBackup.encode')); assert.ok(html.includes("a.download='agromapa-completo-'+today()+'.json'")); assert.ok(html.includes('photoFiles')); });
test('held deletions are skipped by the persistence diff',()=>{ assert.ok(html.includes('if(HELD.has(key)) continue;')); });
