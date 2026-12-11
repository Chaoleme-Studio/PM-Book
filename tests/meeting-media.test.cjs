const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('meeting media remains removed after reload without deleting the original file', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-media-'));
  const root = path.resolve(__dirname, '..');
  const mediaPath = path.join(tempDir, 'meeting.m4a');
  fs.writeFileSync(mediaPath, 'sample media');
  const { createServer } = await import('vite');
  const server = await createServer({
    root,
    configFile: false,
    cacheDir: path.join(tempDir, 'vite-cache'),
    server: { middlewareMode: true },
    resolve: { alias: { '@': path.join(root, 'src'), '@core': path.join(root, 'packages/core/src') } },
    logLevel: 'silent',
  });
  const saved = new Map();
  try {
    const { createPinia, setActivePinia } = await server.ssrLoadModule('pinia');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    global.window = {};
    global.document = { documentElement: { setAttribute() {} } };
    global.localStorage = {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    };
    setActivePinia(createPinia());
    const store = usePmBookStore();
    await store.hydrate(false);
    const meeting = store.createMeeting({ projectId: 'P-001', title: '测试会议' });
    assert.deepEqual(meeting.mediaFiles, []);
    assert.equal('audioFile' in meeting, false);
    assert.ok(createSeedWorkspace().meetings.every((item) => Array.isArray(item.mediaFiles)));

    store.addMeetingMediaFile(meeting.id, { name: 'meeting.m4a', kind: 'audio', path: mediaPath });
    store.addMeetingMediaFile(meeting.id, { name: 'notes.docx', kind: 'doc', path: '/tmp/notes.docx' });
    const mediaId = meeting.mediaFiles[0].id;
    await store.flushPendingPersistence();
    await store.hydrate(false);
    let reloaded = store.meetings.find((item) => item.id === meeting.id);
    assert.equal(reloaded.mediaFiles[0].path, mediaPath);
    store.removeMeetingMediaFile(reloaded.id, mediaId);
    await store.flushPendingPersistence();
    await store.hydrate(false);
    reloaded = store.meetings.find((item) => item.id === meeting.id);
    assert.deepEqual(reloaded.mediaFiles.map((item) => item.name), ['notes.docx']);
    assert.equal('audioFile' in reloaded, false);
    assert.ok(fs.existsSync(mediaPath), 'removing a reference must not delete the original file');

    const cliPath = path.join(root, 'scripts', 'pmbook-cli.mjs');
    const cliResult = JSON.parse(execFileSync(process.execPath, [
      cliPath, 'meetings', 'create', '--title', 'CLI 会议', '--data', path.join(tempDir, 'cli.db'), '--json',
    ], { encoding: 'utf8' }));
    assert.deepEqual(cliResult.meeting.mediaFiles, []);
    assert.equal('audioFile' in cliResult.meeting, false);
  } finally {
    await server.close();
    delete global.window;
    delete global.document;
    delete global.localStorage;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
