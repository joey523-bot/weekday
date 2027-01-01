// Run from the repository root on a committed candidate, immediately before push.
// This command does not fetch, change branches, publish or access account data.
import {execFileSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import assert from 'node:assert/strict';

const git=(...args)=>execFileSync('git',args,{
  encoding:'utf8',timeout:45000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}
}).trim();
const node=(...args)=>execFileSync(process.execPath,args,{stdio:'inherit'});
const candidate=git('rev-parse','HEAD');
function checkMain(){
  assert.equal(git('branch','--show-current'),'main','Release from main only');
  assert.equal(git('rev-parse','HEAD'),candidate,'Commit changed during tests');
  assert.equal(git('status','--porcelain'),'','Working directory has uncommitted changes');
  const remote=git('ls-remote','--exit-code','origin','refs/heads/main').split(/\s+/)[0];
  assert.match(remote,/^[\da-f]{40}$/);
  git('merge-base','--is-ancestor',remote,candidate);
  console.log('Verified origin/main',remote,'is included in',candidate);
}
checkMain();
node('--test',...readdirSync('tests').filter(name=>name.endsWith('.test.mjs')).sort().map(name=>'tests/'+name));
for (const name of ['income','image-studio','clockout','update-stability']) node('tests/'+name+'-browser.mjs');
checkMain();
console.log('Release checks passed for',candidate);
