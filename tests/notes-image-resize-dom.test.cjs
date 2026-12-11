const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
const { stageNoteMedia, commitStagedNoteMedia, cleanupStagedNoteMedia, resolveNoteMedia, copyNoteMedia, relocateNoteMedia } = require('../build/dist-electron/noteMedia.js');
const { saveDraftFile, clearDraftFile } = require('../build/dist-electron/pmbookHome.js');

test('notes view safely sanitizes pasted images, resizes via presets/drag, previews in lightbox, and pastes clipboard screenshots', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-notes-img-dom-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = [
    'window',
    'document',
    'Document',
    'DOMParser',
    'ShadowRoot',
    'Node',
    'Element',
    'HTMLElement',
    'HTMLImageElement',
    'SVGElement',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'File',
    'FileReader',
    'localStorage',
    'getComputedStyle',
  ];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === 'window' ? browser : browser[key],
    });
  }

  let server;
  let app;
  let store;
  let db;
  try {
    const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({
      configFile: path.resolve('vite.config.ts'),
      cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: 'custom',
      logLevel: 'silent',
    });

    const loadComponent = async (file) => {
      const source = fs.readFileSync(path.resolve(file), 'utf8');
      const descriptor = parse(source).descriptor;
      const scopeId = `data-v-${Buffer.from(file).toString('hex').slice(0, 8)}`;
      const hasScoped = descriptor.styles.some((s) => s.scoped);
      const bindings = compileScript(descriptor, { id: scopeId }).bindings;
      const compiled = compileTemplate({
        source: descriptor.template.content,
        filename: file,
        id: scopeId,
        compilerOptions: { mode: 'function', bindingMetadata: bindings },
      });
      assert.deepEqual(compiled.errors, []);
      for (const styleBlock of descriptor.styles) {
        const compiledStyle = compileStyle({
          source: styleBlock.content,
          filename: file,
          id: scopeId,
          scoped: Boolean(styleBlock.scoped),
        });
        assert.deepEqual(compiledStyle.errors, []);
        const styleEl = browser.document.createElement('style');
        styleEl.textContent = compiledStyle.code;
        browser.document.head.append(styleEl);
      }
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function(
        'Vue',
        ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
      )(vue);
      if (hasScoped) component.__scopeId = scopeId;
      return component;
    };

    await loadComponent('src/features/reports/NoteAssociations.vue');
    const NotesView = await loadComponent('src/views/NotesView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');

    const data = createSeedWorkspace();
    data.workspaceUid = 'notes-image-tests';
    data.notes = [
      {
        id: 'NOTE-1',
        title: '图片测试笔记一',
        projectId: '',
        tags: [],
        pinned: true,
        contentHtml: '',
        updatedAt: '2028-02-25 10:00',
      },
      {
        id: 'NOTE-2',
        title: '图片测试笔记二',
        projectId: 'P-001',
        tags: [],
        pinned: false,
        contentHtml: '<p>第二篇笔记正文</p>',
        updatedAt: '2028-02-25 09:00',
      },
    ];
    const home = path.join(dir, 'home');
    const projectRoot = path.join(dir, 'project');
    fs.mkdirSync(home); fs.mkdirSync(projectRoot);
    data.projects.find((project) => project.id === 'P-001').rootPath = projectRoot;
    const dbPath = path.join(dir, 'workspace.db');
    db = openDatabase(dbPath); writeWorkspaceToDb(db, data);
    const savedMedia = [];
    const cleanupCalls = [];
    let rejectMediaClear = false;
    let pauseStage = false;
    let stagePaused = false;
    let releaseStage;
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => ({ ok: true, ...saveWorkspaceSafe(db, workspace, options) }),
      stageNoteMedia: async (request) => {
        if (pauseStage) {
          pauseStage = false;
          stagePaused = true;
          await new Promise((resolve) => { releaseStage = resolve; });
        }
        return stageNoteMedia(db, home, request);
      },
      commitStagedNoteMedia: async (request) => {
        const result = commitStagedNoteMedia(db, home, request);
        savedMedia.push({ request, ...result });
        return result;
      },
      copyNoteMedia: async (request) => copyNoteMedia(db, home, request),
      relocateNoteMedia: async (request) => relocateNoteMedia(db, home, request),
      saveDraftFile: async (key, payload, timestamp) => saveDraftFile(key, payload, home, timestamp),
      clearDraftFile: async (key, timestamp, expected) => {
        if (rejectMediaClear && key.includes('note-media-pending:')) return { ok: true, skippedStale: true };
        return clearDraftFile(key, home, timestamp, expected);
      },
      cleanupStagedNoteMedia: async (request) => {
        const result = cleanupStagedNoteMedia(db, home, request);
        cleanupCalls.push({ request, result });
        return result;
      },
    };
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    store.selectedNoteId = 'NOTE-1';

    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(NotesView);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();
    await vue.nextTick();

    const canvas = () => target.querySelector('.note-rich-canvas');
    const dispatchPaste = (clipboardData) => {
      const ev = new browser.Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', { value: clipboardData });
      canvas().dispatchEvent(ev);
    };
    const waitForPaste = async (isFinished, message) => {
      const deadline = Date.now() + 5000;
      while (!isFinished() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        await vue.nextTick();
      }
      assert.ok(isFinished(), message);
    };

    // 1. Pasting raw HTML with unsafe inline style & onload strips them and applies default bounded display
    dispatchPaste({
      items: [],
      files: [],
      getData: (type) =>
        type === 'text/html'
          ? '<img src="data:image/png;base64,iVBORw0KGgo=" style="width:9999px" onload="evil()">'
          : '',
    });
    await waitForPaste(() => Boolean(canvas()?.querySelector('img')), '粘贴 HTML 图片应完成落盘并插入画布');
    await waitForPaste(() => cleanupCalls.length === 1, '保存成功后应清理本次图片暂存');

    let img = canvas().querySelector('img');
    assert.ok(img, '粘贴 HTML 图片应插入到画布');
    assert.equal(img.getAttribute('onload'), null, '应剥离 onload 事件属性');
    assert.equal(img.getAttribute('style'), null, '应剥离不安全的内联 style');
    assert.equal(img.getAttribute('data-img-width'), null, '默认未调整尺寸不应带 data-img-width');
    assert.equal(img.getAttribute('width'), null, '默认未调整尺寸不应带像素 width');
    const defaultStyle = browser.getComputedStyle(img);
    assert.match(defaultStyle.maxHeight, /360px/, '默认图片应受 360px 最大高度约束');
    assert.doesNotMatch(store.notes[0].contentHtml, /onload|9999px|style=/i);

    // 2. Clicking image opens toolbar; clicking 60% sets data-img-width="60%" and persists across note switching
    img.click();
    await vue.nextTick();
    assert.equal(img.getAttribute('data-img-selected'), 'true', '选中图片应添加瞬态高亮属性');
    assert.doesNotMatch(store.notes[0].contentHtml, /data-img-selected/, '瞬态选中态不得写入持久化 HTML');

    const toolbar = target.querySelector('.note-img-toolbar');
    assert.ok(toolbar, '点击图片应弹出尺寸与预览工具栏');
    const preset60Btn = [...toolbar.querySelectorAll('button')].find((b) => b.textContent.includes('60%'));
    assert.ok(preset60Btn, '工具栏应包含 60% 预设按钮');
    preset60Btn.click();
    await vue.nextTick();

    assert.equal(img.getAttribute('data-img-width'), '60%');
    assert.equal(img.getAttribute('width'), null, '百分比预设不应保留像素 width 属性');
    assert.match(store.notes[0].contentHtml, /data-img-width="60%"/);
    assert.doesNotMatch(store.notes[0].contentHtml, /data-img-selected/);

    // Switch to Note 2 and back to Note 1
    const noteItems = [...target.querySelectorAll('.note-list-item')];
    const note2Item = noteItems.find((el) => el.textContent.includes('图片测试笔记二'));
    const note1Item = noteItems.find((el) => el.textContent.includes('图片测试笔记一'));
    assert.ok(note2Item && note1Item);

    note2Item.click();
    await vue.nextTick();
    await vue.nextTick();
    assert.equal(target.querySelector('.note-img-toolbar'), null, '切换笔记应清除图片选中工具栏');
    assert.match(canvas().innerHTML, /第二篇笔记正文/);

    note1Item.click();
    await vue.nextTick();
    await vue.nextTick();
    img = canvas().querySelector('img');
    assert.ok(img);
    assert.equal(img.getAttribute('data-img-width'), '60%', '切回笔记后 60% 尺寸应持久保留');

    // 3. Drag-resizing persists pixel width (420px & width="420") across saves
    img.click();
    await vue.nextTick();
    const dragHandle = target.querySelector('.note-img-drag-handle');
    assert.ok(dragHandle, '工具栏应包含拖拽调宽手柄');
    // In Happy-DOM unlaid-out rect.width === 0, fallback startWidth = 360 -> +60px = 420px
    dragHandle.dispatchEvent(new browser.MouseEvent('mousedown', { bubbles: true, clientX: 100 }));
    browser.window.dispatchEvent(new browser.MouseEvent('mousemove', { bubbles: true, clientX: 160 }));
    await vue.nextTick();
    assert.equal(img.getAttribute('data-img-width'), '420px');
    assert.equal(img.getAttribute('width'), '420');
    browser.window.dispatchEvent(new browser.MouseEvent('mouseup', { bubbles: true, clientX: 160 }));
    await vue.nextTick();

    assert.match(store.notes[0].contentHtml, /data-img-width="420px"/);
    assert.match(store.notes[0].contentHtml, /width="420"/);

    // Switch away and back to confirm 420px survives reload via sanitizeRichHtml
    note2Item.click();
    await vue.nextTick();
    await vue.nextTick();
    note1Item.click();
    await vue.nextTick();
    await vue.nextTick();
    img = canvas().querySelector('img');
    assert.equal(img.getAttribute('data-img-width'), '420px');
    assert.equal(img.getAttribute('width'), '420');

    // Lightbox open via button & close via Escape
    img.click();
    await vue.nextTick();
    const zoomBtn = [...target.querySelectorAll('.note-img-toolbar button')].find((b) =>
      b.textContent.includes('放大查看')
    );
    assert.ok(zoomBtn);
    zoomBtn.click();
    await vue.nextTick();
    assert.ok(target.querySelector('.note-lightbox-backdrop'), '点击放大查看应打开灯箱预览');
    browser.window.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vue.nextTick();
    assert.equal(target.querySelector('.note-lightbox-backdrop'), null, '按 Esc 应关闭灯箱预览');

    // Clicking outside canvas clears selection
    browser.document.body.dispatchEvent(new browser.MouseEvent('mousedown', { bubbles: true }));
    await vue.nextTick();
    assert.equal(target.querySelector('.note-img-toolbar'), null, '点击画布外部应收起图片工具栏');

    // 4. A clipboard image is stored as an indexed asset rather than Base64.
    const pngFile = new browser.File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'shot.png', {
      type: 'image/png',
    });
    dispatchPaste({
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
      files: [pngFile],
      getData: () => '',
    });
    await waitForPaste(() => canvas().querySelectorAll('img').length === 2, '粘贴剪贴板 PNG 图片文件应插入新图片');
    await waitForPaste(() => cleanupCalls.length === 2, '第二次粘贴应清理对应暂存');

    const imgsAfterPaste = [...canvas().querySelectorAll('img')];
    assert.equal(imgsAfterPaste.length, 2, '粘贴剪贴板 PNG 图片文件应插入新图片');
    assert.match(imgsAfterPaste[1].getAttribute('src') ?? '', /^pmbook-media:\/\/asset\//);
    assert.match(store.notes[0].contentHtml, /alt="shot.png"/);
    assert.doesNotMatch(store.notes[0].contentHtml, /data:image/);

    // A project-bound note stores its image under the project's media directory.
    note2Item.click();
    await vue.nextTick();
    await vue.nextTick();
    dispatchPaste({
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
      files: [pngFile],
      getData: () => '',
    });
    await waitForPaste(() => Boolean(savedMedia.find((entry) => entry.request.ownerId === 'NOTE-2') && canvas().querySelector('img')), '图片应完成本地保存并插入当前笔记');
    await waitForPaste(() => cleanupCalls.length === 3, '项目笔记图片应清理对应暂存');
    const note2Img = canvas().querySelector('img');
    assert.ok(note2Img, '关联项目目录时应插入保存后的本地图片');
    assert.match(note2Img.getAttribute('src') ?? '', /^pmbook-media:\/\/asset\//);
    assert.match(store.notes[1].contentHtml, /pmbook-media:\/\/asset\//);
    const storedPath = resolveNoteMedia(db, home, new URL(note2Img.getAttribute('src')));
    assert.ok(storedPath.startsWith(fs.realpathSync(projectRoot) + path.sep));
    assert.match(storedPath, /媒体资料/);
    assert.deepEqual(fs.readFileSync(storedPath), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    // Rich clipboard data can contain an embedded image and separate files.
    // Identical bytes are inserted once; independent images remain distinct.
    const duplicate = new browser.File([new Uint8Array([1, 2, 3])], 'duplicate.png', { type: 'image/png' });
    const independent = new browser.File([new Uint8Array([4, 5, 6])], 'independent.png', { type: 'image/png' });
    dispatchPaste({
      items: [duplicate, independent].map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
      files: [duplicate, independent],
      getData: (type) => type === 'text/html' ? '<p>混合图文</p><img src="data:image/png;base64,AQID">' : '',
    });
    await waitForPaste(() => canvas()?.querySelectorAll('img').length === 3 && canvas()?.textContent.includes('混合图文'),
      '混合图文应保留文字和两张不同图片');
    await waitForPaste(() => cleanupCalls.length === 4, '混合内容应清理本次所有暂存');
    assert.equal(cleanupCalls.at(-1).request.stageIds.length, 3, '重复内容产生的暂存也要清理');
    assert.equal(cleanupCalls.at(-1).result.removed, 3);
    assert.equal(await store.flushPendingPersistence(), true);
    const mixedHtml = readWorkspaceFromDb(db).notes.find((note) => note.id === 'NOTE-2').contentHtml;
    assert.doesNotMatch(mixedHtml, /data:image/);
    const paths = [...canvas().querySelectorAll('img')].map((element) => resolveNoteMedia(db, home, new URL(element.getAttribute('src'))));
    assert.deepEqual(paths.slice(1).map((file) => fs.readFileSync(file)), [Buffer.from([1, 2, 3]), Buffer.from([4, 5, 6])]);

    // A remote image and an identical clipboard file produce one persisted asset.
    const originalFetch = globalThis.fetch;
    const beforeRemoteAssets = savedMedia.length;
    try {
      globalThis.fetch = async () => new Response(new Uint8Array([7, 8, 9]), {
        status: 200, headers: { 'content-type': 'image/png' },
      });
      const sameRemote = new browser.File([new Uint8Array([7, 8, 9])], 'same.png', { type: 'image/png' });
      dispatchPaste({
        items: [{ kind: 'file', type: sameRemote.type, getAsFile: () => sameRemote }],
        files: [sameRemote],
        getData: (type) => type === 'text/html' ? '<p>远程图片</p><img src="https://example.org/image.png">' : '',
      });
      await waitForPaste(() => cleanupCalls.length === 5, '远程图片应落盘并清理暂存');
      assert.equal(savedMedia.length - beforeRemoteAssets, 1, '同字节图片只产生一个附件');
      assert.equal(cleanupCalls.at(-1).result.removed, 2, '重复图片的两个暂存副本均应清理');
    } finally { globalThis.fetch = originalFetch; }

    // Pasting into another note while staging is busy must not fail silently.
    pauseStage = true;
    dispatchPaste({ items: [{ kind: 'file', type: pngFile.type, getAsFile: () => pngFile }], files: [pngFile], getData: () => '' });
    await waitForPaste(() => stagePaused, '第一张图片应进入暂存');
    note1Item.click(); await vue.nextTick(); await vue.nextTick();
    dispatchPaste({ items: [{ kind: 'file', type: pngFile.type, getAsFile: () => pngFile }], files: [pngFile], getData: () => '' });
    assert.ok(store.toasts.some((toast) => toast.message.includes('正在保存，请完成后重新粘贴')));
    releaseStage();
    await waitForPaste(() => savedMedia.length === beforeRemoteAssets + 2, '第一张图片应继续完成保存');
    note2Item.click(); await vue.nextTick(); await vue.nextTick();
    await waitForPaste(() => [...target.querySelectorAll('button')].some((button) => button.textContent.includes('插入内容')),
      '切换后原笔记应保留待插入内容');
    [...target.querySelectorAll('button')].find((button) => button.textContent.includes('插入内容')).click();
    await waitForPaste(() => cleanupCalls.length === 6, '原笔记成功插入后应清理暂存');

    // A skipped tombstone must leave this paste's stage file available for recovery.
    rejectMediaClear = true;
    const savedBeforeFailure = savedMedia.length;
    dispatchPaste({ items: [{ kind: 'file', type: pngFile.type, getAsFile: () => pngFile }], files: [pngFile], getData: () => '' });
    await waitForPaste(() => savedMedia.length === savedBeforeFailure + 1 && canvas().querySelectorAll('img').length >= 6,
      '清除草稿被拒时图片正文仍应保存');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(cleanupCalls.length, 6, '草稿清除未获确认不得清理暂存');
    const scope = require('node:crypto').createHash('sha256').update('notes-image-tests').digest('hex').slice(0, 24);
    assert.ok(fs.readdirSync(path.join(home, 'drafts', 'media-staging', scope)).length > 0);
  } finally {
    try {
      app?.unmount();
    } catch {
      /* preserve original assertion */
    }
    if (store) await store.flushPendingPersistence();
    store?.$dispose();
    if (server) await server.close();
    db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
