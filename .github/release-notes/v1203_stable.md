1203 版本的成品快照，浏览器离线单文件版，双击即开。

## 源码

1203 的源码现在放在分支 `1203-stable` 里：https://github.com/mengzddnb/three-body-simulation/tree/1203-stable

当时的源码目录缺了 `styles.css`、`epochs.js`、`assets/`、`tools/`，而留下的 `physics.js` / `app.js` 也和打进成品的版本对不上（直接用 1204 的同名文件补，重建出来是 12,742,380 字节，和成品不一致）。所以这份快照是从成品 HTML 的内联代码反向还原出来的，并且验证过能逐字节重建本附件：

```
git clone --branch 1203-stable git@github.com:mengzddnb/three-body-simulation.git
cd three-body-simulation
node tools/build.mjs     # 生成 ../三体模拟.html
```

主分支 `main` 上的源码对应 1204-beta 版本。

背景音乐同理：仓库里不存放 `assets/background-music.mp3`，本附件里已内联；要逐字节重建需要先把这个音频放回 `assets/`（做法见分支里的 `SNAPSHOT.md`）。

## 校验

```
SHA256 93619C2B988A4ADB747C3E6139B777A52490C450F8C4CB450F035AF5E4C7FF00
大小   12,750,363 字节
```
