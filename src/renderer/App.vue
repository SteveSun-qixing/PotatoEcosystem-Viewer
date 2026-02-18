<script setup lang="ts">
/**
 * Chips Viewer 根组件
 *
 * 桌面卡片查看器：
 * - 灰色桌面背景 + 居中卡片容器（参考 CardtoHTML 插件视觉设计）
 * - 响应式设计：窄窗口全屏卡片 / 宽窗口显示桌面背景
 * - 卡片容器采用竖屏比例，适配手机端内容布局
 * - 无菜单栏、无底部状态栏，沉浸式查看体验
 * - 集成薯片组件库 Button，加载态与空态采用宿主样式渲染
 */
import { onMounted, onUnmounted, watch, ref, nextTick, computed } from 'vue';
import { useViewerStore } from './store';
import { getCardService } from './services';
import { Button } from '@chips/components';
import { VideoPlayer, type VideoSource } from '@chips/foundation-video-player';

const store = useViewerStore();
const cardService = getCardService();
const contentRef = ref<HTMLElement | null>(null);
const detachedVideoContainerRef = ref<HTMLElement | null>(null);
const detachedVideoPlayer = ref<VideoPlayer | null>(null);
const detachedVideoError = ref('');

/** 拖拽悬停状态 */
const isDragOver = ref(false);

const pageSearchParams = new URLSearchParams(window.location.search);
const isVideoPlayerWindow = pageSearchParams.get('mode') === 'video-player';
const detachedVideoTitle = pageSearchParams.get('title') || 'Video Player';
const detachedVideoSourceURL = pageSearchParams.get('src') || '';
const detachedVideoPoster = pageSearchParams.get('poster') || '';

// ========== 主题管理 ==========

function applyTheme(mode: string): void {
  if (mode === 'system') {
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  } else {
    document.documentElement.dataset.theme = mode;
  }
}

watch(() => store.theme, applyTheme, { immediate: true });

// ========== 缩放样式 ==========

const cardContainerStyle = computed(() => {
  if (store.zoom === 100) return {};
  return {
    transform: `scale(${store.zoom / 100})`,
    transformOrigin: 'top center',
  };
});

// ========== 独立视频播放器窗口 ==========

function isAllowedVideoURL(url: string): boolean {
  return /^(https?:|file:|blob:|data:|\/)/i.test(url);
}

async function openDetachedVideoPlayerWindow(payload: {
  src: string;
  poster?: string;
  title?: string;
}): Promise<void> {
  if (!payload.src || !isAllowedVideoURL(payload.src)) {
    return;
  }

  try {
    await window.electronAPI?.videoPlayer.open(payload);
  } catch (error) {
    console.error('[Viewer] Open detached video player failed:', error);
  }
}

async function initializeDetachedVideoWindow(): Promise<void> {
  if (!isVideoPlayerWindow) {
    return;
  }

  if (!detachedVideoSourceURL || !isAllowedVideoURL(detachedVideoSourceURL)) {
    detachedVideoError.value = 'Invalid video source';
    return;
  }

  if (!detachedVideoContainerRef.value) {
    detachedVideoError.value = 'Video container unavailable';
    return;
  }

  try {
    const source: VideoSource = {
      url: detachedVideoSourceURL,
      poster: detachedVideoPoster || undefined,
    };

    const player = new VideoPlayer({
      container: detachedVideoContainerRef.value,
      source,
      controls: true,
      autoplay: true,
      engine: 'dplayer',
      allowNativeFallback: true,
      hotkey: true,
      playbackRates: [0.5, 0.75, 1, 1.25, 1.5, 2],
      themeColor: '#4f7cff',
      events: {
        onError: error => {
          detachedVideoError.value = error.message;
        },
      },
    });

    detachedVideoPlayer.value = player;
    await player.ready();
    window.electronAPI?.window.setTitle(`${detachedVideoTitle} - Chips Video Player`);
  } catch (error) {
    detachedVideoError.value = (error as Error).message;
  }
}

// ========== 文件操作 ==========

/** 打开文件对话框 */
async function handleOpenFile(): Promise<void> {
  try {
    const filePath = await window.electronAPI?.file.openDialog();
    if (filePath) {
      await openCardFile(filePath);
    }
  } catch (err) {
    console.error('[Viewer] Open file failed:', err);
    store.setError((err as Error).message);
  }
}

/** 打开卡片文件 */
async function openCardFile(filePath: string): Promise<void> {
  console.log('[Viewer] Opening card:', filePath);

  store.startLoading(filePath);

  // 更新窗口标题
  const fileName = filePath.split(/[/\\]/).pop() ?? filePath;
  window.electronAPI?.window.setTitle(`${fileName} - Chips Viewer`);

  try {
    // 1. 读取文件数据
    const fileData = await window.electronAPI.file.read(filePath);
    console.log(
      '[Viewer] File read, size:',
      fileData.byteLength ?? (fileData as unknown as Uint8Array).length
    );

    // 2. 解析卡片
    const parser = cardService['_parser'];
    const uint8Data =
      fileData instanceof ArrayBuffer
        ? new Uint8Array(fileData)
        : new Uint8Array(fileData as unknown as ArrayBuffer);

    const parseResult = await parser.parse({ type: 'data', data: uint8Data });

    if (!parseResult.success || !parseResult.data) {
      console.error('[Viewer] Parse failed:', parseResult.error);
      store.setError(parseResult.error ?? 'Card parse failed');
      return;
    }

    const cardData = parseResult.data;
    console.log(
      '[Viewer] Parsed card:',
      cardData.metadata.name,
      '- base cards:',
      cardData.baseCards.length
    );
    for (const bc of cardData.baseCards) {
      console.log('[Viewer]   Base card:', bc.id, bc.type, JSON.stringify(bc.config).slice(0, 100));
    }

    // 3. 先切换到 ready 状态，让容器变为可见
    store.setReady(cardData.metadata);

    // 4. 等待 DOM 更新，确保容器已经可见
    await nextTick();

    // 5. 现在渲染到可见的容器中
    if (!contentRef.value) {
      console.error('[Viewer] Content container not found');
      store.setError('Content container not available');
      return;
    }

    console.log('[Viewer] Rendering into container, visible:', contentRef.value.offsetWidth > 0);
    const mountResult = await cardService.renderParsedCard(cardData, contentRef.value, {
      isolationMode: 'iframe',
      cardGap: 0,
      containerPadding: 0,
    });

    if (!mountResult.success) {
      console.error('[Viewer] Mount failed:', mountResult.error);
      store.setError(mountResult.error ?? 'Card render failed');
      return;
    }

    console.log(
      '[Viewer] Card rendered successfully, mounted cards:',
      mountResult.mountedCards?.length
    );
    if (mountResult.warnings?.length) {
      console.warn('[Viewer] Warnings:', mountResult.warnings);
    }

    // 卡片渲染完成后，重新设置 iframe 滚轮转发
    setupIframeWheelObserver();
  } catch (err) {
    console.error('[Viewer] Error:', err);
    store.setError((err as Error).message);
  }
}

/** 关闭当前卡片 */
function handleCloseCard(): void {
  cardService.destroyCurrentCard();
  store.closeCard();
  window.electronAPI?.window.setTitle('Chips Viewer');
}

// ========== 文件拖放 ==========

function handleDragOver(e: DragEvent): void {
  e.preventDefault();
  e.stopPropagation();
  isDragOver.value = true;
}

function handleDragLeave(e: DragEvent): void {
  e.preventDefault();
  e.stopPropagation();
  isDragOver.value = false;
}

async function handleDrop(e: DragEvent): Promise<void> {
  e.preventDefault();
  e.stopPropagation();
  isDragOver.value = false;

  const files = e.dataTransfer?.files;
  if (!files || files.length === 0) return;

  const file = files[0];

  // 尝试获取真实路径（Electron 环境）
  const filePath = window.electronAPI?.file.getPathForFile(file);
  if (filePath) {
    await openCardFile(filePath);
    return;
  }

  // Web 回退：直接读取文件数据
  if (contentRef.value) {
    store.startLoading(file.name);
    try {
      const data = await file.arrayBuffer();
      const parser = cardService['_parser'];
      const parseResult = await parser.parse({
        type: 'data',
        data: new Uint8Array(data),
      });

      if (!parseResult.success || !parseResult.data) {
        store.setError(parseResult.error ?? 'Card parse failed');
        return;
      }

      store.setReady(parseResult.data.metadata);
      await nextTick();

      const mountResult = await cardService.renderParsedCard(parseResult.data, contentRef.value!);

      if (!mountResult.success) {
        store.setError(mountResult.error ?? 'Card render failed');
      }
    } catch (err) {
      store.setError((err as Error).message);
    }
  }
}

// ========== 快捷键 ==========

function handleKeyDown(e: KeyboardEvent): void {
  const isCtrl = e.ctrlKey || e.metaKey;

  if (isCtrl && e.key === 'o') {
    e.preventDefault();
    handleOpenFile();
  } else if (isCtrl && e.key === 'w') {
    e.preventDefault();
    handleCloseCard();
  } else if (isCtrl && e.key === '=') {
    e.preventDefault();
    store.zoomIn();
  } else if (isCtrl && e.key === '-') {
    e.preventDefault();
    store.zoomOut();
  } else if (isCtrl && e.key === '0') {
    e.preventDefault();
    store.zoomReset();
  } else if (e.key === 'F11') {
    e.preventDefault();
    window.electronAPI?.window.fullscreen();
  }
}

// ========== iframe 滚轮穿透 ==========

/**
 * 将 iframe 内部的滚轮事件转发到外层桌面滚动容器。
 *
 * 问题：每个基础卡片在独立 iframe 中渲染，iframe 会捕获滚轮事件。
 * 当鼠标位于 iframe 区域上方时，用户滚动滚轮无法滚动外层的卡片/桌面。
 *
 * 解决：监听 iframe 通过 postMessage 转发的滚轮事件，
 * 在宿主页面重新派发，使外层桌面容器正常滚动。
 */
const desktopRef = ref<HTMLElement | null>(null);

function handleIframeBridgeMessage(event: MessageEvent): void {
  const data = event.data;
  if (
    data &&
    typeof data === 'object' &&
    data.type === 'chips-card-wheel' &&
    typeof data.deltaY === 'number'
  ) {
    desktopRef.value?.scrollBy({
      top: data.deltaY,
      behavior: 'auto',
    });
    return;
  }

  if (
    data &&
    typeof data === 'object' &&
    data.type === 'chips-card-video-click' &&
    typeof data.src === 'string' &&
    data.src
  ) {
    void openDetachedVideoPlayerWindow({
      src: data.src,
      poster: typeof data.poster === 'string' ? data.poster : undefined,
      title: typeof data.title === 'string' && data.title.trim().length > 0 ? data.title : 'Video',
    });
  }
}

/**
 * 为已渲染的 iframe 注入滚轮转发脚本。
 *
 * 使用 MutationObserver 监听卡片容器中新增的 iframe 元素，
 * 在 iframe 加载完成后注入滚轮事件转发脚本。
 */
let iframeObserver: MutationObserver | null = null;

function injectWheelForward(iframe: HTMLIFrameElement): void {
  iframe.addEventListener('load', () => {
    try {
      const iframeDoc = iframe.contentDocument;
      if (!iframeDoc) return;

      const script = iframeDoc.createElement('script');
      script.textContent = `
        document.addEventListener('wheel', function(e) {
          window.parent.postMessage({
            type: 'chips-card-wheel',
            deltaX: e.deltaX,
            deltaY: e.deltaY,
            deltaMode: e.deltaMode
          }, '*');
        }, { passive: true });

        document.addEventListener('click', function(e) {
          var target = e.target;
          if (!(target instanceof Element)) return;

          var video = target.closest('video');
          if (!video) return;

          var src = video.currentSrc || video.src || '';
          if (!src) return;

          var isCoverState = video.paused && (video.currentTime || 0) < 0.2;
          if (!isCoverState) return;

          e.preventDefault();
          e.stopPropagation();

          window.parent.postMessage({
            type: 'chips-card-video-click',
            src: src,
            poster: video.poster || '',
            title: document.title || ''
          }, '*');
        }, true);
      `;
      iframeDoc.body.appendChild(script);
    } catch {
      // 跨域 iframe 无法注入，忽略
    }
  });
}

function setupIframeWheelObserver(): void {
  if (!contentRef.value) return;

  // 为已有的 iframe 注入
  const existingIframes = contentRef.value.querySelectorAll('iframe');
  existingIframes.forEach(iframe => injectWheelForward(iframe as HTMLIFrameElement));

  // 监听新增的 iframe
  iframeObserver = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node instanceof HTMLElement) {
          if (node.tagName === 'IFRAME') {
            injectWheelForward(node as HTMLIFrameElement);
          }
          // 子树中的 iframe
          const childIframes = node.querySelectorAll?.('iframe');
          childIframes?.forEach(iframe => injectWheelForward(iframe as HTMLIFrameElement));
        }
      }
    }
  });

  iframeObserver.observe(contentRef.value, { childList: true, subtree: true });
}

// ========== 生命周期 ==========

onMounted(() => {
  if (isVideoPlayerWindow) {
    void initializeDetachedVideoWindow();
    return;
  }

  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('message', handleIframeBridgeMessage);

  if (store.theme === 'system') {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (store.theme === 'system') applyTheme('system');
    });
  }

  // 渲染完成后设置 iframe 滚轮监听
  setupIframeWheelObserver();
});

onUnmounted(() => {
  if (isVideoPlayerWindow) {
    detachedVideoPlayer.value?.destroy();
    detachedVideoPlayer.value = null;
    return;
  }

  window.removeEventListener('keydown', handleKeyDown);
  window.removeEventListener('message', handleIframeBridgeMessage);
  iframeObserver?.disconnect();
  iframeObserver = null;
  cardService.destroy();
});
</script>

<template>
  <div class="viewer-root">
    <div v-if="isVideoPlayerWindow" class="detached-video-window">
      <header class="detached-video-window__header">
        <h1 class="detached-video-window__title">{{ detachedVideoTitle }}</h1>
        <Button @click="window.electronAPI?.window.close()">Close</Button>
      </header>
      <div class="detached-video-window__content">
        <div v-if="detachedVideoError" class="detached-video-window__error">
          {{ detachedVideoError }}
        </div>
        <div v-else ref="detachedVideoContainerRef" class="detached-video-window__player" />
      </div>
    </div>
    <div
      v-else
      class="viewer"
      :class="{ 'viewer--drag-over': isDragOver }"
      @dragover="handleDragOver"
      @dragleave="handleDragLeave"
      @drop="handleDrop"
    >
      <!-- 窗口拖拽区域（无框窗口的标题栏替代） -->
      <div class="viewer-drag-region" />

      <!-- 桌面背景 + 卡片容器 -->
      <main ref="desktopRef" class="viewer-desktop">
        <!--
          状态覆盖层（绝对定位在桌面上方）
          卡片容器始终保持在 DOM 中且参与布局，确保 iframe 渲染时能获得正确尺寸。
          状态覆盖层通过 z-index 遮盖在容器之上。
        -->

        <!-- 空状态覆盖层 -->
        <div v-if="store.isEmpty" class="viewer-overlay viewer-empty">
          <div class="chips-empty">
            <div class="chips-empty__image">
              <div class="viewer-empty__icon">
                <svg
                  width="64"
                  height="64"
                  viewBox="0 0 64 64"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <rect
                    x="8"
                    y="4"
                    width="48"
                    height="56"
                    rx="6"
                    stroke="currentColor"
                    stroke-width="2"
                    fill="none"
                    opacity="0.3"
                  />
                  <rect
                    x="14"
                    y="14"
                    width="36"
                    height="4"
                    rx="2"
                    fill="currentColor"
                    opacity="0.2"
                  />
                  <rect
                    x="14"
                    y="24"
                    width="28"
                    height="4"
                    rx="2"
                    fill="currentColor"
                    opacity="0.15"
                  />
                  <rect
                    x="14"
                    y="34"
                    width="32"
                    height="4"
                    rx="2"
                    fill="currentColor"
                    opacity="0.1"
                  />
                </svg>
              </div>
            </div>
            <div class="chips-empty__description">
              <div class="viewer-empty__content">
                <p class="viewer-empty__text">Open a .card file to view</p>
                <p class="viewer-empty__hint">
                  Drag &amp; drop a file here, or press Ctrl+O to open
                </p>
              </div>
            </div>
            <div class="chips-empty__footer">
              <Button type="primary" @click="handleOpenFile">Open File</Button>
            </div>
          </div>
        </div>

        <!-- 加载中覆盖层 -->
        <div v-if="store.isLoading" class="viewer-overlay viewer-loading">
          <div class="chips-loading">
            <div class="chips-loading__content">
              <span class="chips-loading__spinner" />
              <span class="chips-loading__text">Loading...</span>
            </div>
          </div>
        </div>

        <!-- 错误覆盖层 -->
        <div v-if="store.hasError" class="viewer-overlay viewer-error">
          <div class="viewer-error__container">
            <div class="viewer-error__icon">
              <svg
                width="48"
                height="48"
                viewBox="0 0 48 48"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <circle cx="24" cy="24" r="20" stroke="#e53e3e" stroke-width="2" fill="none" />
                <path d="M24 14v14" stroke="#e53e3e" stroke-width="2" stroke-linecap="round" />
                <circle cx="24" cy="34" r="1.5" fill="#e53e3e" />
              </svg>
            </div>
            <p class="viewer-error__text">{{ store.errorMessage }}</p>
            <div class="viewer-error__actions">
              <Button @click="handleCloseCard">Close</Button>
              <Button type="primary" @click="handleOpenFile">Open Another</Button>
            </div>
          </div>
        </div>

        <!-- 卡片展示区域 -->
        <div class="viewer-card-wrapper">
          <div ref="contentRef" class="viewer-card-container" :style="cardContainerStyle" />
        </div>
      </main>

      <!-- 拖拽悬停提示 -->
      <div v-if="isDragOver" class="viewer-drop-hint">
        <div class="viewer-drop-hint__content">
          <svg
            width="40"
            height="40"
            viewBox="0 0 40 40"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect
              x="4"
              y="4"
              width="32"
              height="32"
              rx="4"
              stroke="currentColor"
              stroke-width="2"
              stroke-dasharray="4 3"
              fill="none"
            />
            <path
              d="M20 12v16M12 20h16"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            />
          </svg>
          <p>Drop .card file here</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
/* ========== 全局重置 ========== */
*,
*::before,
*::after {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}
html,
body {
  height: 100%;
  overflow: hidden;
}
body {
  font-family:
    -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei',
    sans-serif;
  font-size: 14px;
  line-height: 1.5;
  color: var(--viewer-text-color);
  background-color: var(--viewer-desktop-bg);
  -webkit-font-smoothing: antialiased;
}
#app {
  height: 100%;
}

/* ========== CSS 变量 - 亮色主题 ========== */
:root {
  --viewer-primary-color: #4f7cff;
  --viewer-primary-color-hover: #6b93ff;
  --viewer-text-color: #333333;
  --viewer-text-color-secondary: #666666;
  --viewer-text-color-tertiary: #999999;
  --viewer-desktop-bg: #eef1f5;
  --viewer-card-bg: #ffffff;
  --viewer-card-shadow: 0 4px 24px rgba(0, 0, 0, 0.08);
  --viewer-card-radius: 16px;
  --viewer-card-max-width: 520px;
  --viewer-card-padding-x: 20px;
  --viewer-card-padding-y: 24px;
  --viewer-titlebar-height: 32px;
  --viewer-titlebar-bg: rgba(238, 241, 245, 0.75);
  --viewer-titlebar-border: rgba(0, 0, 0, 0.06);
  --viewer-border-color: #e5e7eb;
  --viewer-overlay-bg: rgba(238, 241, 245, 0.92);
  --viewer-drop-overlay-bg: rgba(79, 124, 255, 0.06);
  --viewer-drop-border-color: var(--viewer-primary-color);
}

/* ========== CSS 变量 - 暗色主题 ========== */
[data-theme='dark'] {
  --viewer-text-color: #e0e0e0;
  --viewer-text-color-secondary: #a0a0a0;
  --viewer-text-color-tertiary: #707070;
  --viewer-desktop-bg: #1e1e22;
  --viewer-card-bg: #2a2a2e;
  --viewer-card-shadow: 0 4px 24px rgba(0, 0, 0, 0.3);
  --viewer-titlebar-bg: rgba(30, 30, 34, 0.75);
  --viewer-titlebar-border: rgba(255, 255, 255, 0.06);
  --viewer-border-color: #3a3a3e;
  --viewer-overlay-bg: rgba(30, 30, 34, 0.92);
  --viewer-drop-overlay-bg: rgba(79, 124, 255, 0.08);
}

/* ========== 滚动条 ========== */
::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
::-webkit-scrollbar-track {
  background: transparent;
}
::-webkit-scrollbar-thumb {
  background: rgba(0, 0, 0, 0.15);
  border-radius: 3px;
}
::-webkit-scrollbar-thumb:hover {
  background: rgba(0, 0, 0, 0.25);
}
[data-theme='dark'] ::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.15);
}
[data-theme='dark'] ::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.25);
}

/* ========== 薯片组件库样式补充（无样式组件需要宿主提供基础样式） ========== */

/* 根容器 */
.viewer-root {
  height: 100%;
}

/* Empty 组件样式 */
.chips-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 40px 24px;
}

.chips-empty__image {
  color: var(--viewer-text-color-tertiary);
}

.chips-empty__description {
  text-align: center;
}

.chips-empty__footer {
  margin-top: 8px;
}

/* Button 组件样式 */
.chips-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 24px;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
  border: 1px solid var(--viewer-border-color);
  border-radius: 8px;
  background: var(--viewer-card-bg);
  color: var(--viewer-text-color);
  cursor: pointer;
  transition: all 0.2s ease;
  user-select: none;
  outline: none;
}

.chips-button:hover {
  border-color: var(--viewer-primary-color);
  color: var(--viewer-primary-color);
}

.chips-button:active {
  transform: scale(0.97);
}

.chips-button--primary {
  background: var(--viewer-primary-color);
  border-color: var(--viewer-primary-color);
  color: #ffffff;
}

.chips-button--primary:hover {
  background: var(--viewer-primary-color-hover);
  border-color: var(--viewer-primary-color-hover);
  color: #ffffff;
}

.chips-button--disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.chips-button--disabled:hover {
  transform: none;
}

/* Loading 组件样式 */
.chips-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
}

.chips-loading__content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}

.chips-loading__spinner {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* 默认 Loading 旋转动画（组件库无样式，需宿主提供） */
.chips-loading__spinner::after {
  content: '';
  display: block;
  width: 28px;
  height: 28px;
  border: 3px solid var(--viewer-border-color);
  border-top-color: var(--viewer-primary-color);
  border-radius: 50%;
  animation: viewer-spin 0.8s linear infinite;
}

@keyframes viewer-spin {
  to {
    transform: rotate(360deg);
  }
}

.chips-loading__text {
  color: var(--viewer-text-color-secondary);
  font-size: 14px;
}
</style>

<style scoped>
/* ========== 独立视频窗口 ========== */
.detached-video-window {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: #101216;
  color: #e5e7eb;
}

.detached-video-window__header {
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px 0 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  -webkit-app-region: drag;
}

.detached-video-window__title {
  font-size: 14px;
  font-weight: 600;
  max-width: calc(100% - 90px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detached-video-window__header :deep(.chips-button) {
  -webkit-app-region: no-drag;
  min-width: 72px;
}

.detached-video-window__content {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: stretch;
  justify-content: center;
  padding: 12px;
}

.detached-video-window__player {
  width: 100%;
  height: 100%;
  min-height: 240px;
}

.detached-video-window__error {
  margin: auto;
  max-width: 520px;
  text-align: center;
  color: #fca5a5;
}

/* ========== 根布局 ========== */
.viewer {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

/* ========== 窗口标题栏（无框窗口的拖拽区域） ========== */
.viewer-drag-region {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: var(--viewer-titlebar-height);
  -webkit-app-region: drag;
  z-index: 100;
  pointer-events: auto;
  /*
   * 半透明毛玻璃背景：
   * - 始终可见，让用户感知到标题栏的存在
   * - 毛玻璃效果让滚动内容在背后产生模糊层，视觉分层清晰
   * - 底部 1px 分隔线增强边界感
   */
  background: var(--viewer-titlebar-bg);
  backdrop-filter: saturate(180%) blur(12px);
  -webkit-backdrop-filter: saturate(180%) blur(12px);
  border-bottom: 1px solid var(--viewer-titlebar-border);
}

/* ========== 桌面背景区域 ========== */
.viewer-desktop {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  position: relative;
  background: var(--viewer-desktop-bg);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  /*
   * 顶部 padding 包含标题栏高度，确保内容不被窗口控制按钮遮挡。
   * 公式：标题栏高度 + 视觉间距
   */
  padding: calc(var(--viewer-titlebar-height) + 16px) 24px 40px;
}

/* ========== 状态覆盖层 ========== */
.viewer-overlay {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: var(--viewer-overlay-bg);
  backdrop-filter: blur(4px);
}

/* ========== 空状态 ========== */
.viewer-empty__icon {
  color: var(--viewer-text-color-tertiary);
  opacity: 0.6;
}

.viewer-empty__content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.viewer-empty__text {
  font-size: 16px;
  font-weight: 500;
  color: var(--viewer-text-color-secondary);
}

.viewer-empty__hint {
  font-size: 13px;
  color: var(--viewer-text-color-tertiary);
}

/* ========== 加载中 ========== */
.viewer-loading {
  gap: 16px;
}

/* ========== 错误状态 ========== */
.viewer-error__container {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  padding: 32px;
  max-width: 480px;
  text-align: center;
}

.viewer-error__icon {
  flex-shrink: 0;
}

.viewer-error__text {
  color: #e53e3e;
  font-size: 14px;
  word-break: break-word;
  line-height: 1.6;
}

.viewer-error__actions {
  display: flex;
  gap: 12px;
  margin-top: 4px;
}

/* ========== 卡片展示区域 ========== */
.viewer-card-wrapper {
  width: 100%;
  max-width: var(--viewer-card-max-width);
  /*
   * 最小高度 = 视口 - 标题栏 - 桌面上下 padding
   * 确保卡片在内容较少时也有足够的视觉高度
   */
  min-height: calc(100vh - var(--viewer-titlebar-height) - 72px);
  background: var(--viewer-card-bg);
  border-radius: var(--viewer-card-radius);
  box-shadow: var(--viewer-card-shadow);
  /*
   * 不能使用 overflow: hidden ！
   *
   * iframe 高度由 SDK 的 resize 脚本动态设置（通过 postMessage 通知宿主）。
   * 如果此处使用 overflow: hidden，iframe 内容会被截断，
   * 尤其是窄窗口 align-items: stretch 下，wrapper 高度被限制在
   * desktop 容器高度内，超出的内容直接被裁切，滚动失效。
   *
   * 正确做法：让内容自然撑开 wrapper 高度，
   * 滚动统一由外层 viewer-desktop（overflow-y: auto）负责。
   * 由于 padding >= 圆角半径，内容不会触碰圆角区域，无需裁切。
   */
  overflow: visible;
  position: relative;
  display: flex;
  flex-direction: column;
  /*
   * 内边距：
   * - 上下 padding 至少 >= 圆角半径，避免内容被圆角裁切
   * - 左右 padding 给内容与容器边缘留出呼吸空间
   */
  padding: var(--viewer-card-padding-y) var(--viewer-card-padding-x);
}

/* 卡片渲染容器 */
.viewer-card-container {
  width: 100%;
  flex: 1;
  /*
   * 防止 iframe 等子元素设置了自身 overflow 导致出现多余滚动条。
   * 所有滚动统一由外层 viewer-desktop 控制。
   */
  overflow: visible;
}

/* ========== 拖拽悬停提示 ========== */
.viewer-drop-hint {
  position: absolute;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--viewer-drop-overlay-bg);
  border: 2px dashed var(--viewer-drop-border-color);
  border-radius: 12px;
  margin: 8px;
  backdrop-filter: blur(8px);
  pointer-events: none;
}

.viewer-drop-hint__content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: var(--viewer-primary-color);
  font-size: 15px;
  font-weight: 500;
}

/* ========== 响应式设计 ========== */

/*
 * 响应式策略：
 * - 窄窗口（< 640px）：卡片铺满整个窗口，无桌面背景、无圆角、无阴影
 * - 中等窗口（640px ~ 900px）：显示桌面背景，卡片有圆角阴影，适当缩小间距
 * - 宽窗口（> 900px）：完整桌面背景体验，卡片居中显示
 */

/* 窄窗口：全屏卡片模式，无桌面背景 */
@media (max-width: 639px) {
  .viewer-desktop {
    /*
     * 窄窗口下卡片铺满窗口，无桌面间距。
     * 但顶部仍需保留标题栏高度，否则内容会被窗口控制按钮遮挡。
     *
     * 注意：不使用 align-items: stretch！
     * stretch 会让 flex 子项高度被限制在容器可视高度内，
     * 导致 iframe 内容无法撑开容器从而滚动失效。
     * 改用 align-items: flex-start，让 wrapper 宽度由自身 width:100% 控制。
     */
    padding: var(--viewer-titlebar-height) 0 0;
    align-items: flex-start;
  }

  .viewer-card-wrapper {
    max-width: 100%;
    /*
     * 窄窗口不设最小高度限制，让内容自然撑开。
     * 内容少时卡片高度由内容决定，内容多时自然超出可视区触发外层滚动。
     */
    min-height: auto;
    border-radius: 0;
    box-shadow: none;
    /*
     * 窄窗口无圆角，但仍保留上下内边距作为安全区。
     * 上方安全区也为标题栏区域下方提供视觉过渡。
     */
    padding: 12px var(--viewer-card-padding-x) var(--viewer-card-padding-y);
  }
}

/* 中等窗口 */
@media (min-width: 640px) and (max-width: 899px) {
  .viewer-desktop {
    padding: calc(var(--viewer-titlebar-height) + 8px) 16px 24px;
  }

  .viewer-card-wrapper {
    min-height: calc(100vh - var(--viewer-titlebar-height) - 32px);
  }
}

/* 宽窗口 */
@media (min-width: 900px) {
  .viewer-desktop {
    padding: calc(var(--viewer-titlebar-height) + 16px) 32px 40px;
  }

  .viewer-card-wrapper {
    min-height: calc(100vh - var(--viewer-titlebar-height) - 56px);
  }
}
</style>
