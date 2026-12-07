/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { viteStaticCopy } from 'vite-plugin-static-copy';

const FFMPEG_ASSETS = 'ffmpeg';

export default defineConfig({
	base: './',
	root: 'src',
	plugins: [
		viteSingleFile(),
		viteStaticCopy({
			targets: [
				{
					src: '../node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js',
					dest: FFMPEG_ASSETS,
					rename: { stripBase: true }
				},
				{
					src: '../node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm',
					dest: FFMPEG_ASSETS,
					rename: { stripBase: true }
				}
			]
		})
	],
	optimizeDeps: {
		// The worker URL inside @ffmpeg/ffmpeg must resolve against the package
		// itself, so it is served unbundled during development.
		exclude: ['@ffmpeg/ffmpeg']
	},
	build: {
		target: 'esnext',
		cssCodeSplit: false,
		outDir: '../dist',
		emptyOutDir: true,
		minify: false
	},
	test: {
		// Vite's root is src/, so Vitest would otherwise resolve its default
		// cache path against the source folder and create a stray
		// src/node_modules/.vite tree. The suite is fast, so disable caching.
		cache: false
	}
});
