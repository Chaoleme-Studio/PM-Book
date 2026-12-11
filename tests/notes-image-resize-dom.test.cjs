const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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

    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());

    store.notes = [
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
    await vue.nextTick();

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

    // 4. Pasting a clipboard image/png file inserts an <img> and persists it (fallback dataUrl + desktop savePastedImage)
    const pngFile = new browser.File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'shot.png', {
      type: 'image/png',
    });
    dispatchPaste({
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
      files: [pngFile],
      getData: () => '',
    });
    await waitForPaste(() => canvas().querySelectorAll('img').length === 2, '粘贴剪贴板 PNG 图片文件应插入新图片');

    const imgsAfterPaste = [...canvas().querySelectorAll('img')];
    assert.equal(imgsAfterPaste.length, 2, '粘贴剪贴板 PNG 图片文件应插入新图片');
    assert.match(imgsAfterPaste[1].getAttribute('src') ?? '', /^data:image\/png;base64,/);
    assert.match(store.notes[0].contentHtml, /alt="粘贴图片"/);

    // Also verify project rootPath + window.desktop.savePastedImage saves via pmbook-media://
    const project = store.getProject('P-001');
    project.rootPath = '/tmp/pmbook-test-proj';
    let savedArgs = null;
    browser.window.desktop = {
      savePastedImage: async (rootPath, relDir, dataUrl, suggestedName) => {
        savedArgs = { rootPath, relDir, dataUrl, suggestedName };
        return {
          absolutePath: '/tmp/pmbook-test-proj/04 工作记录/自由笔记插图/shot.png',
          name: 'shot.png',
        };
      },
    };
    note2Item.click();
    await vue.nextTick();
    await vue.nextTick();
    dispatchPaste({
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
      files: [pngFile],
      getData: () => '',
    });
    await waitForPaste(() => Boolean(savedArgs && canvas().querySelector('img')), '图片应完成本地保存并插入当前笔记');

    assert.deepEqual(
      { rootPath: savedArgs?.rootPath, relDir: savedArgs?.relDir, suggestedName: savedArgs?.suggestedName },
      {
        rootPath: '/tmp/pmbook-test-proj',
        relDir: '04 工作记录/自由笔记插图',
        suggestedName: 'shot.png',
      }
    );
    const note2Img = canvas().querySelector('img');
    assert.ok(note2Img, '关联项目目录时应插入保存后的本地图片');
    assert.match(note2Img.getAttribute('src') ?? '', /^pmbook-media:\/\/local\?path=/);
    assert.match(store.notes[1].contentHtml, /pmbook-media:\/\/local\?path=/);
  } finally {
    try {
      app?.unmount();
    } catch {
      /* preserve original assertion */
    }
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
