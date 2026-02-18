import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'path';

const foundationVideoPlayerEntry = resolve(
  __dirname,
  '../Chips-Foundation/src/media/video-player/index.ts'
);
const componentsLibraryEntry = resolve(
  __dirname,
  '../Chips-ComponentLibrary/packages/component-library/dist/index.js'
);

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'dist-electron/main',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'dist-electron/preload',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/preload/index.ts'),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [vue()],
    server: {
      fs: {
        allow: [resolve(__dirname, '..')],
      },
    },
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/index.html'),
      },
    },
    resolve: {
      alias: [
        /* 组件库构建产物入口 */
        { find: '@chips/components', replacement: componentsLibraryEntry },
        /* Foundation 视频模块入口 */
        { find: '@chips/foundation-video-player', replacement: foundationVideoPlayerEntry },
        /* Viewer 自身路径别名 */
        { find: '@renderer', replacement: resolve(__dirname, 'src/renderer') },
      ],
    },
  },
});
