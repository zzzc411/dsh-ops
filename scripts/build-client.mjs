#!/usr/bin/env node
/**
 * 打包 ops-sentinel 的浏览器半区为 lib/client.js。
 *
 * 产物形态必须与 DSH 的共享 tsdown 预设一致（packages/client/tsdown.client.ts）：
 * **closure-factory**——bundle 调用 window.__ModuleLoader__.load({id, factory})，
 * factory 接收 loader 注入的 require，用 CommonJS 风格取外部模块。
 *
 * 为什么不是普通 ESM：combo 路由把 client.js 当注册脚本执行，普通 ESM 模块
 * 没有注册调用，加载后什么都不发生——第一版踩过这个坑，侧边栏静默不出现。
 *
 * 外部化的模块由宿主 module table（web/src/platform.ts 的 PLATFORM_MODULES）
 * 提供：React、cordis 与静态 client 库都是单实例共享，不能各自内联。
 *
 * 用法：node scripts/build-client.mjs
 */
import { build } from 'esbuild'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PKG = join(ROOT, 'packages', 'ops', 'ops-sentinel')
const OUTDIR = join(PKG, 'lib')
const PKG_NAME = '@zzzc411/ops-sentinel'

mkdirSync(OUTDIR, { recursive: true })

const raw = await build({
  entryPoints: [join(PKG, 'src', 'client', 'index.ts')],
  // 先出裸 CJS 到内存再包壳：esbuild 直接写文件，所以写到临时名再改写。
  outfile: join(OUTDIR, 'client.tmp.js'),
  bundle: true,
  format: 'cjs',
  platform: 'neutral',
  target: 'es2022',
  jsx: 'automatic',
  external: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/cordis/client',
    'react',
    'react/jsx-runtime',
    '@deepseek-ai/dsh-client-locale/client',
    '@deepseek-ai/dsh-client-ui-renderer/client',
    '@deepseek-ai/dsh-client-ui-sidebar/client',
    '@deepseek-ai/dsh-client-ui-layout/client',
    '@deepseek-ai/dsh-client-ui-slots/client',
    '@deepseek-ai/dsh-client-store',
  ],
  minify: false,
  sourcemap: false,
  logLevel: 'silent',
})

const body = readFileSync(join(OUTDIR, 'client.tmp.js'), 'utf8')
// CJS 输出里 esbuild 保留 require("...") 调用；loader 注入的 require 正好吃这个形态。
const wrapped = `window.__ModuleLoader__.load({id:${JSON.stringify(PKG_NAME)},factory:require=>{
var module={exports:{}};var exports=module.exports;
${body}
return module.exports;
}});\n`
writeFileSync(join(OUTDIR, 'client.js'), wrapped)
import { unlinkSync } from 'node:fs'
unlinkSync(join(OUTDIR, 'client.tmp.js'))
console.log('✓ 已生成 lib/client.js（closure-factory 形态）')
