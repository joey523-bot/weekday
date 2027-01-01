import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {APP_VERSION} from '../scripts/config.js';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');

test('one release includes image studio, earnings, leave and synchronized asset versions',()=>{
  const html = read('index.html'), sw = read('sw.js'), app = read('scripts/app.js');
  assert.equal(html.match(/name="application-version" content="([^"]+)"/)?.[1], APP_VERSION);
  assert.equal(sw.match(/const APP_VERSION = "([^"]+)"/)?.[1], APP_VERSION);
  assert.match(app,/\bsetupClockout\(root,/);
  assert.match(app,/\bsetupImageStudio\(root\)/);
  assert.match(read('scripts/views/clockout.js'),/\bsetupEarnings\(/);
  assert.match(read('scripts/views/clockout.js'),/\bsetupLeave\(/);
  const assets = JSON.parse(sw.match(/const STATIC_ASSETS = (\[[^;]+\]);/)[1]);
  for (const path of ['./scripts/app.js', './styles/main.css']) {
    assert.ok(html.includes(path + '?v=' + APP_VERSION));
    assert.ok(assets.includes(path + '?v=' + APP_VERSION));
  }
  for (const path of ['styles/image-studio.css','scripts/views/image-studio.js','scripts/utils/image-studio.js',
    'scripts/services/image-edit.js','scripts/services/portrait-model.js','scripts/services/portrait-worker.js','scripts/utils/stamp-repair.js','scripts/utils/subtitle-repair.js','scripts/utils/caption-reader.js','scripts/utils/local-repair.js','styles/earnings.css','scripts/views/earnings.js','scripts/views/leave.js','scripts/utils/work-plan.js']) {
    assert.ok(assets.includes('./'+path), 'Missing offline asset '+path);
    assert.ok(read(path).length>0);
    if (path.endsWith('.css')) assert.ok(read('styles/main.css').includes(path.slice(7)));
  }
});
