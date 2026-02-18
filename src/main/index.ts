/**
 * Electron 主进程入口
 * @module @main/index
 *
 * 查看器主进程职责：
 * - 窗口管理（创建、最小化、最大化、关闭、全屏）
 * - 文件对话框（打开 .card 文件）
 * - 文件读取（将文件数据传递给渲染进程）
 * - 命令行参数处理（直接打开指定文件）
 * - 无框窗口配置（沉浸式查看体验）
 */
import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import { join } from 'path';
import { readFile } from 'fs/promises';

let mainWindow: BrowserWindow | null = null;
const videoWindows: Set<BrowserWindow> = new Set();

interface OpenVideoPlayerPayload {
  src: string;
  poster?: string;
  title?: string;
}

function createRendererEntryURL(query: Record<string, string>): string {
  if (process.env.NODE_ENV === 'development') {
    const url = new URL('http://localhost:5173');
    for (const [key, value] of Object.entries(query)) {
      if (value) {
        url.searchParams.set(key, value);
      }
    }
    return url.toString();
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value) {
      params.set(key, value);
    }
  }
  return `file://${join(__dirname, '../renderer/index.html')}?${params.toString()}`;
}

async function createVideoPlayerWindow(payload: OpenVideoPlayerPayload): Promise<number> {
  if (!payload.src) {
    throw new Error('Missing video source');
  }

  const videoWindow = new BrowserWindow({
    width: 960,
    height: 640,
    minWidth: 560,
    minHeight: 360,
    title: payload.title ? `${payload.title} - Video Player` : 'Video Player',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
    show: false,
    backgroundColor: '#101216',
  });

  const windowURL = createRendererEntryURL({
    mode: 'video-player',
    src: payload.src,
    poster: payload.poster ?? '',
    title: payload.title ?? '',
  });

  await videoWindow.loadURL(windowURL);

  videoWindow.once('ready-to-show', () => {
    videoWindow.show();
  });

  videoWindow.on('closed', () => {
    videoWindows.delete(videoWindow);
  });

  videoWindows.add(videoWindow);
  return videoWindow.id;
}

/**
 * 创建主窗口
 *
 * 采用无框窗口设计，配合渲染进程的 CSS -webkit-app-region: drag
 * 实现自定义标题栏拖拽区域。窗口控制按钮由系统原生提供（titleBarStyle: 'hidden'）。
 */
function createWindow(): void {
  const isMac = process.platform === 'darwin';

  mainWindow = new BrowserWindow({
    width: 900,
    height: 700,
    minWidth: 360,
    minHeight: 480,
    title: 'Chips Viewer',
    titleBarStyle: 'hidden',
    /* macOS 红绿灯按钮叠加在内容区域上方 */
    trafficLightPosition: isMac ? { x: 12, y: 8 } : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
    show: false,
    backgroundColor: '#eef1f5',
  });

  // 开发模式加载 localhost，生产模式加载打包文件
  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }

  // 窗口准备好后显示
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // 窗口关闭时清理
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/**
 * 设置 IPC 处理器
 */
function setupIPC(): void {
  // 窗口操作
  ipcMain.on('window:minimize', () => mainWindow?.minimize());

  ipcMain.on('window:maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });

  ipcMain.on('window:close', () => mainWindow?.close());

  ipcMain.on('window:fullscreen', () => {
    mainWindow?.setFullScreen(!mainWindow.isFullScreen());
  });

  // 文件打开对话框
  ipcMain.handle('file:open-dialog', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile'],
      filters: [
        { name: 'Chips Card', extensions: ['card'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  // 读取文件
  ipcMain.handle('file:read', async (_event, filePath: string) => {
    try {
      const buffer = await readFile(filePath);
      return buffer;
    } catch (error) {
      console.error('File read failed:', filePath, error);
      throw error;
    }
  });

  // 设置窗口标题
  ipcMain.on('window:set-title', (_event, title: string) => {
    if (mainWindow && title) {
      mainWindow.setTitle(title);
    }
  });

  // 打开独立视频播放器窗口
  ipcMain.handle('video-player:open', async (_event, payload: OpenVideoPlayerPayload) => {
    if (!payload?.src || typeof payload.src !== 'string') {
      throw new Error('Invalid video source');
    }

    const windowId = await createVideoPlayerWindow(payload);
    return { windowId };
  });
}

// 应用启动
app.whenReady().then(() => {
  setupIPC();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// macOS 以外的平台，所有窗口关闭时退出应用
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
