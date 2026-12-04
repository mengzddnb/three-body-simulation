# 1203 stable 源码快照

对应发布附件：`v1203_stable` → `三体模拟_1203.html`
- 大小：12,750,363 字节
- SHA256：`93619c2b988a4adb747c3e6139b777a52490c450f8c4cb450f035af5e4c7ff00`

## 为什么这份快照是「还原」出来的

原始的 1203 源码夹里缺了 `styles.css`、`epochs.js`、`assets/`、`tools/`，而且留下的
`physics.js` / `app.js` 与真正打进成品里的版本也不一致（改动过大，重建出来的文件对不上）。
所以本快照的 `styles.css`、`physics.js`、`epochs.js`、`renderer.js`、`app.js` 与 `index.html`
全部从**成品 HTML 的内联代码反向拆出**，再由 `tools/build.mjs` 重建回来验证。

## 逐字节验证

仓库里不存放 `assets/background-music.mp3`（版权原因），重建前要先把它放回去：

```
git show 82e4ea1:assets/background-music.mp3 > assets/background-music.mp3
# 校验：sha256 应为 ec1a1a7e71ba2c86af8a0a4da9f64b1f924f6b2d9f10527883c9d7d570310703
node tools/build.mjs
# 输出 ../三体模拟.html，应满足：
#   size   = 12750363
#   sha256 = 93619c2b988a4adb747c3e6139b777a52490c450f8c4cb450f035af5e4c7ff00
```

没有这个音频文件时 `node tools/build.mjs` 照样成功，只是成品里不含音乐。

用 1204 的同名文件直接补缺，重建出来是 12,742,380 字节（SHA256 `a9bb0127…`），
与成品不同；本快照可以达到逐字节一致。

## 与 1204 的关系

- 背景音乐：本分支不再存放 `assets/background-music.mp3`（原文件与 1204 完全相同，SHA256 `ec1a1a7e71ba2c86af8a0a4da9f64b1f924f6b2d9f10527883c9d7d570310703`），需要时按上面「逐字节验证」里给出的命令从历史提交 82e4ea1 取回。
- `README.md` / `IMPLEMENTATION.md` / `tests/` 取自 1203 源码夹原件，未随内联代码还原；
  若与还原出的 JS 有出入，以成品 HTML 为准。
- `tools/build.mjs` 是 1204 构建脚本的变体：这个快照的 `index.html` 每个 script 标签独占一行，
  因此移除标签时连同行尾换行一起移除，才能重建出原始字节。
