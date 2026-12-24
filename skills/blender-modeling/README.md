# Blender 建模知识包

这是一份供开发者审阅的知识包。入口为 [SKILL.md](SKILL.md)，各篇可按[知识目录](references/foundation/README.md)单独阅读。文中的示例不需要旧工程、外部测量脚本或指定品类的工具。纸面算例用于复核推理，没有对用户场景做过测量。

## 试读

把整个 `blender-modeling` 目录放进隔离的测试环境，保留文件间的相对位置。也可从本地副本执行 `bash install.sh <测试配置的技能目录>`。目标中已有同名目录时安装器会停止。不要覆盖正在使用的同名技能。重新加载后核对入口来源和标题“眼前要解决什么”。

- 取一张斜拍照片，只给一个平面的已知宽度。沿“照片与灰模对不上”读完，检查能否区分相机误差与轮廓偏差，指出哪些尺寸仍未知。
- 把展示用的开口薄片改为打印交付，沿“旧工程或交付复核”阅读。相同的边界记录应引出不同的检查要求。
- 把一排栅条换成可调搁板，沿“数量或间距可调”复算。先辨认端部与间距的定义发生了什么变化，再选择公式。

这是独立的内容分支。安装知识包不会增加算子、启用预设、签发授权或提供持久账本。针对实际运行时请先查可用能力。只有在相应宿主完成安装和实际读回后才能确认接入。

For reviewers, start with [the entry](SKILL.md) and follow one task at a time. These documents do not provide a runtime, automatic approval, or a host integration test.

[许可](LICENSE) · [来源](NOTICE.md)
