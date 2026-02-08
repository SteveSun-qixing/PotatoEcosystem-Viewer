import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'path';

/**
 * 薯片组件库源码根目录
 *
 * 开发阶段直接引用组件库源码而非构建产物，
 * 组件库内部使用 @/ 路径别名指向自身 src/，需要在此统一映射。
 */
const componentsLibSrc = resolve(__dirname, '../Chips-ComponentLibrary/src');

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
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/index.html'),
      },
    },
    resolve: {
      alias: [
        /* 薯片组件库包名 → 源码入口 */
        { find: '@chips/components', replacement: resolve(componentsLibSrc, 'index.ts') },
        /**
         * 组件库内部 @/ 别名 → 组件库 src/
         * 使用正则精确匹配，避免与 npm scope 包名（@xxx/yyy）冲突
         */
        { find: /^@\//, replacement: componentsLibSrc + '/' },
        /* Viewer 自身路径别名 */
        { find: '@renderer', replacement: resolve(__dirname, 'src/renderer') },
      ],
    },
  },
});
