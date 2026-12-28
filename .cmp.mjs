import fs from "node:fs";import {execSync as x} from "node:child_process";import ts from "typescript";
const base="origin/feat/breaks-and-branding";
const norm=(t,f)=>{const s=ts.createSourceFile(f,t,99,true,f.endsWith("x")?4:3);const o=[];(function w(n){const c=n.getChildren(s).filter(c=>c.kind<ts.SyntaxKind.FirstJSDocNode||c.kind>ts.SyntaxKind.LastJSDocNode);if(!c.length){const q=n.getText(s);if(q&&q!==",")o.push(q.replace(/filler|off[-_ ]?air/gi,"X"))}else c.forEach(w)})(s);return o};
let n0=0;const h=q=>/ /.test(q)&&/X/.test(q);
for(const o of x(`git ls-tree -r --name-only ${base} packages apps`,{encoding:"utf8"}).trim().split("\n")){if(!/\.tsx?$/.test(o))continue;const n=o.replace(/filler/g,"off-air");
const src=x(`git show ${base}:${o}`,{encoding:"utf8"}),now=fs.readFileSync(n,"utf8");if(src===now)continue;n0++;
const a=norm(src,o),b=norm(now,n);const sa=a.map(q=>h(q)?"S":q),sb=b.map(q=>h(q)?"S":q);
const i=sa.findIndex((q,k)=>q!==sb[k]);if(i>=0||sa.length!==sb.length)console.log(n,sa.slice(i-2,i+6),sb.slice(i-2,i+6));}
console.log("compared",n0);
