浏览器离线单文件版，双击即开，不需要安装、不需要联网。

本文件是 1204-beta 版本的构建产物，由仓库源码经 `node tools/build.mjs` 打包而来。仓库里的源码经过换行符归一化（LF），从源码重建出的文件与原构建文件只有换行符差异，SHA256 会不同，功能完全一致。

## 内容

- Yoshida 四阶辛积分（默认 16 子步、3× 时间倍率、10000× 引力倍率）
- 任意增删天体（上限 64 颗）、上帝之手拖动
- 完全非弹性并合、黑洞形成、潮汐撕裂、弱场 1PN 相对论修正
- 三种初始预设、纪元与文明演示、14000 颗背景星
- 内置背景音乐《Day One (Interstellar Theme)》，默认 50% 音量

完整功能说明、操作速查表和源码结构见 [README](https://github.com/mengzddnb/three-body-simulation#readme)。

## 背景音乐

仓库里不存放 `assets/background-music.mp3`（版权原因，`.gitignore` 已忽略）。本附件已经把整首《Day One (Interstellar Theme)》内联进 HTML，双击即可播放；从源码重建时如果没有这个音频文件，构建仍然成功，只是没有声音。

> 提示：从 v1206 起，新构建的成品默认不再内联音乐；已发布的 v1206 附件仍内联整首曲子。

## 校验

```
SHA256 96CA7E5239CF4F1EB283ED43A8BCCD262CC2D3A51961E6C8E025D56963B286A3
大小   12,787,558 字节
```

## 构建

```bash
node tools/build.mjs   # 生成单文件版 三体模拟.html
```
