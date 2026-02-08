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
