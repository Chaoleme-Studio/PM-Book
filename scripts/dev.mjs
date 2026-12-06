#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import ts from 'typescript';
import { createServer } from 'vite';
import { prepareDesktopRuntime } from './desktop-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let httpServer;
let watch;
let electron;
let restarting = false;
let stopping = false;

function send(message) {
  if (!electron?.connected) return false;
  try {
    electron.send(message, (error) => {
      if (error && !stopping) {
        restarting = false;
        console.error('无法通知开发应用：', error.message);
      }
    });
    return true;
  } catch (error) {
    if (!stopping) console.error('无法通知开发应用：', error instanceof Error ? error.message : error);
    return false;
  }
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  watch?.close();
  if (electron && electron.exitCode === null && electron.signalCode === null) {
    const current = electron;
    const exited = new Promise((resolve) => current.once('exit', resolve));
    if (!send({ type: 'pmbook-dev-exit' })) current.kill();
    let timeout;
    await Promise.race([exited, new Promise((resolve) => { timeout = setTimeout(resolve, 5000); })]);
    clearTimeout(timeout);
    if (current.exitCode === null && current.signalCode === null) current.kill();
  }
  await server?.close();
  if (httpServer?.listening) {
    await new Promise((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve()));
  }
  process.exitCode = code;
}

function startElectron(executable, url) {
  if (stopping) return;
  restarting = false;
  console.log('\n[PM Book] 启动桌面应用（前端支持热更新）。');
  const current = spawn(executable, [root], {
    cwd: root,
    env: { ...process.env, PMBOOK_DEV_MODE: '1', PMBOOK_DEV_SERVER_URL: url },
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });
  electron = current;
  current.on('message', (message) => {
    if (message?.type === 'pmbook-dev-restart-cancelled') {
      restarting = false;
      console.error('[PM Book] 本次重启已取消；请检查保存错误，修复后再次保存 Electron 代码。');
    }
  });
  current.once('error', (error) => {
    console.error('[PM Book] 桌面应用启动失败：', error.message);
    void stop(1);
  });
  current.once('exit', (code, signal) => {
    if (electron === current) electron = undefined;
    if (stopping) return;
    if (restarting) startElectron(executable, url);
    else void stop(code ?? (signal ? 1 : 0));
  });
}

function restartElectron(executable, url) {
  if (stopping || restarting) return;
  if (!electron) {
    startElectron(executable, url);
    return;
  }
  restarting = true;
  console.log('\n[PM Book] Electron 代码已更新，等待当前数据保存后重启。');
  if (!send({ type: 'pmbook-dev-restart' })) {
    restarting = false;
    console.error('[PM Book] 无法连接开发应用，未自动重启。');
  }
}

function watchElectron(executable, url) {
  const configPath = path.join(root, 'tsconfig.electron.json');
  const formatHost = { getCurrentDirectory: () => root, getCanonicalFileName: (name) => name, getNewLine: () => '\n' };
  const report = (diagnostic) => process.stderr.write(ts.formatDiagnosticsWithColorAndContext([diagnostic], formatHost));
  const status = (diagnostic) => console.log(`[Electron] ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
  const host = ts.createWatchCompilerHost(
    configPath,
    { noEmitOnError: true, preserveWatchOutput: true },
    ts.sys,
    ts.createEmitAndSemanticDiagnosticsBuilderProgram,
    report,
    status,
  );
  const afterProgramCreate = host.afterProgramCreate;
  host.afterProgramCreate = (program) => {
    afterProgramCreate?.(program);
    const diagnostics = ts.getPreEmitDiagnostics(program.getProgram());
    if (!diagnostics.some((item) => item.category === ts.DiagnosticCategory.Error)) {
      restartElectron(executable, url);
    }
  };
  return ts.createWatchProgram(host);
}

process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

try {
  if (!fs.existsSync(path.join(root, 'public', 'branding', 'app.png')) && fs.existsSync(path.join(root, 'icon.jpg'))) {
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'generate-icons.mjs')], { cwd: root, stdio: 'inherit' });
    if (result.status !== 0) throw result.error || new Error('生成应用图标失败。');
  }
  const executable = prepareDesktopRuntime(root);
  httpServer = createHttpServer();
  server = await createServer({
    root,
    clearScreen: false,
    server: {
      host: '127.0.0.1',
      middlewareMode: { server: httpServer },
      ws: { server: httpServer },
    },
  });
  httpServer.on('request', server.middlewares);
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => {
      httpServer.off('error', reject);
      resolve();
    });
  });
  if (stopping) {
    await server.close();
    if (httpServer.listening) await new Promise((resolve) => httpServer.close(resolve));
    process.exitCode = 0;
  } else {
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('无法获取 Vite 开发服务器地址。');
    const url = `http://127.0.0.1:${address.port}/`;
    console.log(`[PM Book] 前端开发服务器：${url}`);
    watch = watchElectron(executable, url);
  }
} catch (error) {
  console.error('[PM Book] 无法启动开发环境：', error instanceof Error ? error.message : error);
  await stop(1);
}
